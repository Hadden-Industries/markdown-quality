// SPDX-License-Identifier: AGPL-3.0-only
/** Capture or reopen the Ubuntu half of the pinned legacy restore rehearsal. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createPrivateDirectory,
  directoryIdentity,
} from "../src/private-directory.js";
import { artifactLimits } from "./artifact-policy.js";
import { native } from "./commands.js";
import { verifyLegacyInstallOriginals } from "./companion-retirement-evidence.js";
import { acquireCandidateArchive } from "./download-release-archive.js";
import { createRepositoryReader } from "./github-evidence.js";
import {
  acquireImmutableAsset,
  rollbackArchiveAssets,
} from "./release-archive-reader.js";
import { hash, releaseBytes, verifyArchiveBytes } from "./release-bytes.js";
import { verifyReleaseManifestMembership } from "./release-coordinates.js";
import {
  corePackage,
  nativeReleasePackages,
  releasePackages,
  repository,
  rollbackRelease,
} from "./release-identity.js";
import { releaseCommit } from "./release-qualification.js";
import inventory from "./legacy-companion-inventory.json" with { type: "json" };

const platform = "linux-x64";
const companion = nativeReleasePackages[platform];
const retained = Object.fromEntries(
  releasePackages.map((name) => [
    name,
    inventory.packages[name].versions[rollbackRelease.version],
  ]),
);
const registry = "https://registry.npmjs.org";
const flags = [
  "--engine-strict",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
];
const originalLimit = 8_388_608;
const write = (file, bytes) => writeFileSync(file, bytes, { flag: "wx" });
const writeJson = (file, value) =>
  write(file, JSON.stringify(value, null, 2) + "\n");
const originalName = (name) => `legacy-restore-${platform}-${name}`;
const manifestName = "release-manifest.json";
const legacyName = "legacy-qualification.json";
const receiptName = `legacy-restore-${platform}.json`;
const bindingName = "rehearsal-binding.json";

function qualificationSelection(run, attempt, manifestSha256) {
  assert.match(run, /^[1-9]\d*$/u);
  assert.ok(Number.isSafeInteger(Number(run)));
  assert.match(attempt, /^[1-8]$/u);
  assert.match(manifestSha256, /^[a-f0-9]{64}$/u);
  return { run: Number(run), attempt: Number(attempt), manifestSha256 };
}

function readCandidate(directory, selection) {
  const bytes = releaseBytes(join(directory, manifestName), 1_048_576);
  assert.equal(
    hash(bytes),
    selection.manifestSha256,
    "The candidate manifest digest differs",
  );
  const release = JSON.parse(bytes);
  assert.equal(
    verifyReleaseManifestMembership(release, release.version).kind,
    "core-only",
  );
  const [core] = release.archives;
  return {
    release,
    core,
    candidate: {
      version: release.version,
      source: release.source.head,
      manifestSha256: selection.manifestSha256,
      coreSha256: core.sha256,
      coreIntegrity: core.integrity,
    },
  };
}

function readLegacyQualification(bytes) {
  assert.equal(
    hash(bytes),
    rollbackRelease.qualificationSha256,
    "The pinned rollback qualification differs",
  );
  return JSON.parse(bytes);
}

function evidenceBinding(directory, selection) {
  const { release, candidate } = readCandidate(directory, selection);
  const legacy = readLegacyQualification(
    releaseBytes(join(directory, legacyName), 1_048_576),
  );
  const receipt = releaseBytes(join(directory, receiptName), 1_048_576);
  verifyLegacyInstallOriginals(
    directory,
    JSON.parse(receipt),
    platform,
    legacy,
    retained,
    release.runtimePolicy,
  );
  return {
    schemaVersion: 1,
    qualification: {
      run: selection.run,
      attempt: selection.attempt,
      releaseCommit: releaseCommit(release),
    },
    candidate,
    restore: {
      version: legacy.version,
      source: legacy.source,
      platform,
      receiptSha256: hash(receipt),
    },
  };
}

function runNode(args, cwd, env, expected = 0) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    shell: false,
    timeout: 240_000,
    maxBuffer: originalLimit,
  });
  assert.ifError(result.error);
  assert.equal(
    result.status,
    expected,
    result.stderr.toString("utf8").slice(-4000),
  );
  return result;
}

function captureRestore(directory, work, npmCli, legacy, policy) {
  const originals = {};
  const retain = (name, bytes) => {
    write(join(directory, originalName(name)), bytes);
    originals[name] = hash(bytes);
  };
  const retainJson = (name, value) =>
    retain(name, Buffer.from(JSON.stringify(value, null, 2) + "\n"));
  const freshDirectory = (name) => {
    const path = join(work, name);
    createPrivateDirectory(path);
    return path;
  };
  const npmEnv = {
    PATH: process.env.PATH,
    TMPDIR: freshDirectory("tmp"),
    NPM_CONFIG_USERCONFIG: join(work, "user.npmrc"),
    NPM_CONFIG_GLOBALCONFIG: join(work, "global.npmrc"),
    NPM_CONFIG_REGISTRY: registry + "/",
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_IGNORE_SCRIPTS: "true",
    NPM_CONFIG_AUDIT: "false",
    NPM_CONFIG_FUND: "false",
  };
  write(npmEnv.NPM_CONFIG_USERCONFIG, "");
  write(npmEnv.NPM_CONFIG_GLOBALCONFIG, "");
  const npm = (args, cwd, env = npmEnv) => runNode([npmCli, ...args], cwd, env);
  const npmVersion = npm(["--version"], work).stdout.toString("utf8").trim();
  assert.equal(process.version, "v" + policy.reference);
  assert.equal(npmVersion, policy.consumerNpm);
  retain("os-release", readFileSync("/etc/os-release"));
  retain(
    "machine-architecture.txt",
    native("uname", ["-m"], { encoding: null }),
  );

  const seed = freshDirectory("lock-source");
  const packageFile = join(seed, "package.json");
  writeJson(packageFile, {
    name: "markdown-quality-restore-consumer",
    version: "1.0.0",
    private: true,
    dependencies: { [corePackage]: legacy.version },
  });
  npm(
    [
      "install",
      "--package-lock-only",
      ...flags,
      "--cache",
      freshDirectory("lock-cache"),
    ],
    seed,
  );
  const lockFile = join(seed, "package-lock.json");
  const lock = releaseBytes(lockFile, originalLimit);
  retain("consumer-lock.json", lock);
  const { packages, lockfileVersion } = JSON.parse(lock);
  assert.equal(lockfileVersion, 3);
  for (const [name, archive] of Object.entries(retained)) {
    const item = packages["node_modules/" + name];
    assert.equal(item.version, legacy.version);
    assert.equal(
      item.resolved,
      archive.tarball,
      "The consumer lock changes a rollback archive URL",
    );
    assert.equal(
      item.integrity,
      archive.integrity,
      "The consumer lock changes a rollback archive integrity",
    );
  }
  const urls = [
    ...new Set(
      Object.values(packages)
        .map(({ resolved }) => resolved)
        .filter(Boolean),
    ),
  ];
  for (const resolved of urls) {
    const url = new URL(resolved);
    assert.equal(
      url.origin,
      registry,
      "Legacy dependencies must come from the public npm registry",
    );
    assert.ok(!url.username && !url.password);
  }
  const observeCache = (cache, cwd) => {
    const listed = new Set(
      npm(["cache", "ls", "--cache", cache], cwd)
        .stdout.toString("utf8")
        .trim()
        .split(/\r?\n/u),
    );
    const identity = directoryIdentity(cache);
    return {
      cachePath: cache,
      directoryIdentity: identity,
      cacheIdentitySha256: hash(identity),
      capturedAt: new Date().toISOString(),
      archiveUrls: urls.filter(
        (url) =>
          listed.has("make-fetch-happen:request-cache:" + url) ||
          listed.has("pacote:tarball:" + url),
      ),
    };
  };
  const offlineWork = freshDirectory("offline");
  for (const [mode, cwd] of [
    ["fresh", freshDirectory("fresh")],
    ["offline", offlineWork],
  ]) {
    const offline = mode === "offline";
    const cache = freshDirectory(mode + "-cache");
    copyFileSync(packageFile, join(cwd, "package.json"));
    copyFileSync(lockFile, join(cwd, "package-lock.json"));
    if (offline)
      for (let index = 0; index < urls.length; index += 30)
        npm(
          [
            "cache",
            "add",
            ...urls.slice(index, index + 30),
            "--cache",
            cache,
            "--ignore-scripts",
          ],
          cwd,
        );

    const before = mode + "-cache.json";
    const after = mode + "-cache-after.json";
    retainJson(before, observeCache(cache, cwd));
    const argv = [
      "ci",
      ...flags,
      "--cache",
      cache,
      ...(offline ? ["--offline"] : []),
    ];
    const startedAt = new Date().toISOString();
    const install = npm(argv, cwd);
    const completedAt = new Date().toISOString();
    const installedLock = releaseBytes(
      join(cwd, "package-lock.json"),
      originalLimit,
    );
    retain(mode + "-lock.json", installedLock);
    retainJson(after, observeCache(cache, cwd));
    const graphArgv = ["ls", "--all", "--json"];
    const graph = npm(graphArgv, cwd, { ...npmEnv, NPM_CONFIG_CACHE: cache });
    retainJson(mode + "-install.json", {
      argv,
      startedAt,
      completedAt,
      cachePreimageSha256: originals[before],
      cachePostimageSha256: originals[after],
      lockSha256: hash(installedLock),
      exitCode: install.status,
      offline,
      lifecycleScripts: "disabled",
      graph: JSON.parse(graph.stdout),
      graphArgv,
      graphExitCode: graph.status,
    });
  }

  const cli = realpathSync(
    join(offlineWork, "node_modules", ".bin", "markdown-quality"),
  );
  const document = "fused.md";
  write(
    join(offlineWork, document),
    "# Rehearsal\n\nOne\n<br />\nAnother one.  \n\n\n",
  );
  for (const [name, operation, status, extra] of [
    ["check", "check", 1, []],
    ["format", "format", 0, ["--write"]],
    ["recheck", "check", 0, []],
  ]) {
    const result = runNode(
      [
        cli,
        operation,
        "--root",
        offlineWork,
        "--json",
        ...extra,
        "--",
        document,
      ],
      offlineWork,
      npmEnv,
      status,
    );
    retain(name + ".json", result.stdout);
  }
  writeJson(join(directory, receiptName), {
    schemaVersion: 1,
    source: legacy.source,
    version: legacy.version,
    platform,
    host: {
      node: process.version,
      npm: npmVersion,
      platform: process.platform,
      architecture: process.arch,
    },
    archives: Object.fromEntries(
      [corePackage, companion].map((name) => [
        name,
        {
          sha256: retained[name].sha256,
          integrity: retained[name].integrity,
        },
      ]),
    ),
    document,
    originals,
  });
}

async function capture(directory, selection, npmCli) {
  assert.equal(process.platform + "-" + process.arch, platform);
  createPrivateDirectory(directory);
  const work = mkdtempSync(
    join(realpathSync(tmpdir()), "markdown-quality-ubuntu-restore-"),
  );
  const candidateDirectory = join(work, "candidate");
  const read = createRepositoryReader({
    repository,
    token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
  });
  await acquireCandidateArchive(selection.run, candidateDirectory, read, {
    attempt: selection.attempt,
  });
  const { release, core } = readCandidate(candidateDirectory, selection);
  verifyArchiveBytes(
    releaseBytes(
      join(candidateDirectory, core.filename),
      artifactLimits.payloadBytes,
    ),
    core,
  );
  copyFileSync(
    join(candidateDirectory, manifestName),
    join(directory, manifestName),
  );

  const published = await read(`/releases/${rollbackRelease.releaseId}`);
  assert.equal(published.id, rollbackRelease.releaseId);
  assert.equal(published.tag_name, "v" + rollbackRelease.version);
  assert.equal(published.immutable, true);
  const qualification = published.assets.find(
    ({ name }) => name === "qualification.json",
  );
  assert.equal(qualification?.id, rollbackRelease.qualificationAssetId);
  assert.equal(
    qualification.digest,
    "sha256:" + rollbackRelease.qualificationSha256,
  );
  const gh = (args) => native("gh", args);
  const original = acquireImmutableAsset(
    published,
    work,
    "qualification.json",
    gh,
  );
  const legacy = readLegacyQualification(original);
  rollbackArchiveAssets(published, legacy);
  write(join(directory, legacyName), original);
  for (const archive of legacy.archives.filter(
    ({ package: name }) => name === corePackage || name === companion,
  )) {
    const bytes = acquireImmutableAsset(published, work, archive.filename, gh);
    verifyArchiveBytes(bytes, archive);
    if (archive.package === corePackage)
      for (const [member, name] of [
        ["package/package.json", "legacy-core-package.json"],
        ["package/schemas/result.schema.json", "legacy-result.schema.json"],
      ])
        write(
          join(directory, name),
          native("tar", ["-xOf", join(work, archive.filename), member], {
            encoding: null,
            maxBuffer: 1_048_576,
          }),
        );
  }
  captureRestore(directory, work, npmCli, legacy, release.runtimePolicy);
  const binding = evidenceBinding(directory, selection);
  writeJson(join(directory, bindingName), binding);
  return binding;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const [command, output, run, attempt, manifestSha256, npmCli, ...extra] =
    process.argv.slice(2);
  assert.ok(
    output &&
      extra.length === 0 &&
      ((command === "capture" && npmCli) || (command === "verify" && !npmCli)),
    "Usage: ubuntu-restore-rehearsal.js capture|verify EVIDENCE RUN ATTEMPT MANIFEST_SHA256 [NPM_CLI]",
  );
  const directory = resolve(output);
  const selection = qualificationSelection(run, attempt, manifestSha256);
  const binding =
    command === "capture"
      ? await capture(directory, selection, resolve(npmCli))
      : evidenceBinding(directory, selection);
  if (command === "verify")
    assert.deepEqual(
      JSON.parse(releaseBytes(join(directory, bindingName), 1_048_576)),
      binding,
    );
  console.log(JSON.stringify(binding));
}
