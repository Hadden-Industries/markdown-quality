// SPDX-License-Identifier: AGPL-3.0-only
import { pairedReleaseFixture } from "./paired-release-fixture.js";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { verifyStagedTarballCheck } from "../scripts/verify-staged-tarball.js";
import { archiveDigests, hash } from "../scripts/release-bytes.js";
import { directoryIdentity } from "../src/private-directory.js";
import { createEffectJournal } from "../scripts/release-effects.js";
import { verifyPublicRegistryArchives } from "../scripts/github-release.js";
import { verifyTagMetadata } from "../scripts/verify-release-tag.js";
import {
  corePackage,
  nativeReleasePackages,
  repository,
  rollbackRelease,
} from "../scripts/release-identity.js";
import { releaseContract } from "../scripts/release-coordinates.js";
import { nodeSupport } from "../scripts/node-matrix.js";
import {
  releaseMaterialPaths,
  releaseReportNames,
} from "../scripts/release-assets.js";
import {
  inactiveQualificationJobs,
  registryJobNames,
  releaseQualificationJobNames,
} from "../scripts/release-qualification.js";
import {
  captureRetirementInventory,
  executeCompanionRetirement,
  planCompanionRetirement,
  reconcileManualRetirement,
  verifyRetainedArchives,
  writeRetirementPreview,
} from "../scripts/companion-retirement.js";

const history = JSON.parse(
  readFileSync(
    new URL("../scripts/legacy-companion-inventory.json", import.meta.url),
  ),
);
const materialPins = JSON.parse(
  readFileSync(new URL("../scripts/release-materials.json", import.meta.url)),
);
const retainedRestoreEvidence = JSON.parse(
  readFileSync(
    new URL("../scripts/retained-restore-evidence.json", import.meta.url),
  ),
);
const legacyOriginals = JSON.parse(
  gunzipSync(
    readFileSync(
      new URL("./fixtures/legacy-restore-originals.json.gz", import.meta.url),
    ),
  ),
);
const stableVersion = "4.0.0";
const legacyVersion = "3.0.4";
// The simulated historical manifest and host must describe the archived
// report bytes. A new producer pin must never relabel the originals.
const restorePolicy = {
  ...nodeSupport,
  reference: JSON.parse(legacyOriginals.results.check).runtime.node,
};
const backendBody = Buffer.from("disposable WASM core");
const backendDigests = archiveDigests(backendBody);
const historyRef = "release-history-disposable-retirement";
const versionCommit = { "3.0.4": "3".repeat(40), "4.0.0": "4".repeat(40) };
const message =
  "Use Markdown Quality 4.0.0 for WebAssembly. Pinned legacy versions keep their matching companion.";
const bytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const witness = hash("disposable pinned original");
const sha = (file) => hash(readFileSync(file));
const registry = "https://registry.npmjs.org/@hadden-industries/";

function retirementCachePath(
  path,
  platform,
  local = process.platform + "-" + process.arch,
) {
  if (platform === local) return path;
  const name = (local.startsWith("win32-") ? win32 : posix).basename(path);
  return platform === "win32-x64"
    ? win32.join("C:\\rehearsal", name)
    : posix.join("/tmp/rehearsal", name);
}

test("retirement fixtures keep native paths and name foreign caches for their recorded platform", () => {
  const windows = "D:\\fixture root\\fresh cache windows";
  const ubuntu = "/tmp/fixture root/offline cache ubuntu";
  assert.equal(retirementCachePath(windows, "win32-x64", "win32-x64"), windows);
  assert.equal(retirementCachePath(ubuntu, "linux-x64", "linux-x64"), ubuntu);
  assert.equal(
    retirementCachePath(windows, "linux-x64", "win32-x64"),
    "/tmp/rehearsal/fresh cache windows",
  );
  assert.equal(
    retirementCachePath(ubuntu, "win32-x64", "linux-x64"),
    "C:\\rehearsal\\offline cache ubuntu",
  );
});

function archiveRows(version) {
  return Object.entries(releaseContract(version).members).map(([name, pkg]) => {
    const artifact = history.packages[pkg].versions[version] ?? backendDigests;
    return {
      name,
      package: pkg,
      version,
      filename: pkg.slice(1).replace("/", "-") + "-" + version + ".tgz",
      integrity: artifact.integrity,
      sha256: artifact.sha256,
    };
  });
}

function qualification(
  version,
  manifestSha256,
  reviewSha256,
  acceptanceSha256,
) {
  const wasm = version === stableVersion;
  const source = versionCommit[version];
  const matrix = {
    os: ["windows-latest", "ubuntu-26.04"],
    node: [restorePolicy.reference],
  };
  const names = releaseContract(version).members;
  const materials = Object.fromEntries(
    [
      ...Object.keys(releaseMaterialPaths(version)),
      (wasm ? materialPins.wasmSource : materialPins.nativeSource).filename,
    ].map((name) => [name, witness]),
  );
  const reports = Object.fromEntries(
    releaseReportNames(matrix).map((name) => [name, { sha256: witness }]),
  );
  const evidence = Object.fromEntries(
    [
      "distribution-sbom.cdx.json",
      "distribution-evidence.json",
      "security-evidence.json",
      "public-security-evidence.json",
      "staging-provider.json",
      "publication-history.json",
      "signed-tag.json",
      ...Object.keys(names).flatMap((role) => [
        "stage-" + role + ".jsonl",
        "stage-" + role + "-reconciliation.json",
      ]),
    ].map((name) => [name, witness]),
  );
  evidence["release-review.json"] = reviewSha256;
  evidence["release-acceptance.json"] = acceptanceSha256;
  return {
    schemaVersion: wasm ? 3 : 2,
    version,
    source,
    manifestSha256,
    originsSha256: witness,
    archives: archiveRows(version),
    materials,
    reports,
    evidence,
    ...(wasm
      ? {
          wasm: {
            schemaVersion: 3,
            source: { commit: "a".repeat(40) },
            engine: {
              backend: "wasm",
              wasm: { sha256: witness },
              glue: { sha256: witness },
            },
          },
          toolManifestSha256: witness,
        }
      : {
          native: {
            source: "a".repeat(40),
            buildSource: "a".repeat(40),
            buildRun: "44",
          },
        }),
    candidate: {
      run: "61",
      attempt: "1",
      source,
      matrix,
      qualificationMode: "reused",
      workflow: ".github/workflows/release-qualification.yml",
      event: "workflow_dispatch",
      jobs: releaseQualificationJobNames(matrix, undefined, "reused", version),
      ...(wasm && {
        skippedJobs: inactiveQualificationJobs("reused", version),
      }),
    },
    publication: {
      run: "62",
      attempt: "1",
      source,
      workflow: ".github/workflows/release-registry.yml",
      event: "workflow_dispatch",
      jobs: registryJobNames(matrix),
    },
  };
}

function completion(version, admission, operationName) {
  const qualified = admission.value;
  const targetIntegrities = Object.fromEntries(
    qualified.archives.map(({ package: name, integrity }) => [name, integrity]),
  );
  const targets = Object.fromEntries(
    Object.keys(targetIntegrities).map((name) => [name, version]),
  );
  const releaseId = version === stableVersion ? 91 : rollbackRelease.releaseId;
  const stable = version === stableVersion;
  const direct = operationName === "direct";
  const companions = Object.values(nativeReleasePackages);
  const operation = {
    schemaVersion: stable ? 2 : 1,
    operation: operationName,
    controller: "c".repeat(40),
    acceptedAt: stable ? "2026-12-03T11:00:00Z" : "2026-12-03T11:30:00Z",
    repository,
    owner: "maksymshostak",
    version,
    source: qualified.source,
    manifestSha256: qualified.manifestSha256,
    qualificationSha256: admission.pin,
    scope: { npm: direct ? [] : Object.keys(targets), github: true },
    ...(stable ? {} : { noops: companions }),
    priorGithubLatest: stable ? rollbackRelease.releaseId : 91,
    priorPrerelease: stable,
    targetPrerelease: false,
    operationId: operationName + "-" + version,
    label: "latest",
    releaseId,
    targetGithubLatest: releaseId,
    targetIntegrities,
    targets,
    priors: {
      [corePackage]: stable && !direct ? legacyVersion : stableVersion,
      ...(stable
        ? {}
        : Object.fromEntries(companions.map((name) => [name, legacyVersion]))),
    },
  };
  const context = {
    repository,
    controller: operation.controller,
    ...(stable && { version }),
    workflow: ".github/workflows/promote-release.yml",
    run: stable ? "71" : "72",
    attempt: "1",
    operationId: operation.operationId,
    source: operation.source,
    manifestSha256: operation.manifestSha256,
    decisionSha256: witness,
  };
  return {
    status: "complete",
    operation,
    operationId: operation.operationId,
    decisionSha256: witness,
    verifiedAt: stable ? "2026-12-03T11:15:00Z" : "2026-12-03T11:45:00Z",
    lastConfirmed: {
      npm: targets,
      github: {
        release: {
          id: releaseId,
          tag_name: "v" + version,
          immutable: true,
          draft: false,
          prerelease: false,
        },
        latest: { id: releaseId },
      },
    },
    originalWriters: {
      npm: { ...context, job: "npm" },
      github: { ...context, job: "github" },
    },
  };
}

function retainedWriter(
  service,
  context,
  jobId,
  started,
  completed,
  originals,
) {
  const repositoryAccount = { id: 501, full_name: repository };
  const entry = {
    attempt: Number(context.attempt),
    run: {
      id: Number(context.run),
      run_attempt: Number(context.attempt),
      head_sha: context.controller,
      path: context.workflow,
      event: "workflow_dispatch",
      head_branch: "main",
      status: "completed",
      conclusion: "success",
      repository: repositoryAccount,
      head_repository: repositoryAccount,
      actor: { login: "maksymshostak" },
    },
    job: {
      id: jobId,
      name: service,
      run_id: Number(context.run),
      run_attempt: Number(context.attempt),
      head_sha: context.controller,
      status: "completed",
      conclusion: "success",
      started_at: new Date(started).toISOString(),
      completed_at: new Date(completed).toISOString(),
    },
    files: Object.fromEntries(
      Object.entries(originals).map(([name, body]) => [
        name,
        { sha256: hash(body), base64: body.toString("base64") },
      ]),
    ),
    artifact: {
      id: jobId + 999,
      digest: "sha256:" + witness,
      name:
        (service === "Read-only release completion"
          ? "release-completion"
          : service + "-operation") +
        "-" +
        context.attempt,
      workflow_run: {
        id: Number(context.run),
        head_sha: context.controller,
        repository_id: repositoryAccount.id,
        head_repository_id: repositoryAccount.id,
      },
    },
  };
  entry.inventory = { total_count: 1, jobs: [entry.job] };
  return entry;
}

function sealedWriter(directory, record, service, archive, additional) {
  const operation = record.operation;
  const context = record.originalWriters[service];
  const operationBytes = bytes(operation);
  context.decisionSha256 = hash(operationBytes);
  const target = join(directory, operation.operationId + "-" + service);
  const journal = createEffectJournal(target, context);
  if (service === "npm")
    for (const name of operation.scope.npm) {
      if (operation.priors[name] === operation.targets[name]) continue;
      journal.write(
        {
          provider: "npm",
          subject: name,
          operation: "set-label",
          step: "npm/" + name,
          prior: operation.priors[name],
          target: operation.targets[name],
          integrity: operation.targetIntegrities[name],
        },
        () => "disposable npm readback",
      );
    }
  if (service === "github" && operation.scope.github)
    journal.write(
      {
        provider: "github",
        subject: operation.releaseId,
        operation: "classify-release",
        step: "github/classification",
        prior: {
          latest: operation.priorGithubLatest,
          prerelease: operation.priorPrerelease,
        },
        target: {
          latest: operation.targetGithubLatest,
          prerelease: operation.targetPrerelease,
        },
      },
      () => "disposable GitHub readback",
    );
  journal.seal(service, {
    operation,
    archive: { tagSha: archive.tagSha, inventory: archive.assets },
    ...additional,
  });
  return {
    "operation.json": operationBytes,
    "effects.jsonl": readFileSync(journal.path),
    [service + "-result.json"]: readFileSync(
      join(target, service + "-result.json"),
    ),
  };
}

function addProtectedCompletion(
  directory,
  record,
  archive,
  name,
  put,
  writers,
) {
  const context = record.originalWriters.npm;
  const start = Date.parse(record.verifiedAt) - 5 * 60_000;
  const npm = sealedWriter(directory, record, "npm", archive, {
    labels: record.operation.targets,
    qualificationSha256: record.operation.qualificationSha256,
  });
  const github = sealedWriter(directory, record, "github", archive, {
    npmResultSha256: hash(npm["npm-result.json"]),
  });
  record.decisionSha256 = context.decisionSha256;
  const completion = put(name, record);
  const last = Date.parse(record.verifiedAt);
  const resultContext = {
    ...context,
    attempt: record.originalWriters.github.attempt,
  };
  const id = Number(context.run) * 10;
  writers.push(
    retainedWriter("npm", context, id + 1, start, start + 60_000, npm),
    retainedWriter(
      "github",
      record.originalWriters.github,
      id + 2,
      start + 60_000,
      start + 120_000,
      github,
    ),
    retainedWriter(
      "Read-only release completion",
      resultContext,
      id + 3,
      last - 1_000,
      last + 1_000,
      { "completion.json": completion.body },
    ),
  );
  return completion;
}

function fixture(t, changes = {}) {
  const directory = mkdtempSync(join(tmpdir(), "mq-retirement-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const evidenceDirectory = join(directory, "evidence");
  mkdirSync(evidenceDirectory);
  const proof = {};
  const put = (name, value, approvalPins = true) => {
    const body = Buffer.isBuffer(value) ? value : bytes(value);
    const pin = hash(body);
    writeFileSync(join(evidenceDirectory, name), body);
    if (approvalPins) proof[name] = pin;
    return { value, pin, body };
  };
  put(
    "legacy-result.schema.json",
    Buffer.from(legacyOriginals.schema, "utf8"),
    false,
  );
  put(
    "legacy-core-package.json",
    Buffer.from(legacyOriginals.metadata, "utf8"),
    false,
  );
  const packuments = Object.fromEntries(
    Object.entries(history.packages).map(([name, item]) => [
      name,
      {
        name,
        "dist-tags": { latest: legacyVersion, preserved: "1.0.0" },
        versions: Object.fromEntries(
          Object.entries(item.versions).map(([version, artifact]) => [
            version,
            {
              dist: {
                integrity: artifact.integrity,
                tarball: artifact.tarball,
              },
              deprecated: artifact.originalDeprecation,
            },
          ]),
        ),
      },
    ]),
  );
  packuments[corePackage].versions[stableVersion] = {
    dist: {
      integrity: backendDigests.integrity,
      tarball: registry + "markdown-quality/-/markdown-quality-4.0.0.tgz",
    },
    deprecated: null,
  };
  if (!changes.noStable)
    packuments[corePackage]["dist-tags"].latest = stableVersion;
  const capture = captureRetirementInventory(packuments);
  const request = { action: "deprecate", stableVersion, message, capture };
  const plan = planCompanionRetirement(request);

  const archives = {
    complete: true,
    records: Object.entries(history.packages).flatMap(([name, { versions }]) =>
      Object.entries(versions).map(([version, asset]) => ({
        name,
        version,
        bytes: asset.size,
        url: asset.tarball,
        integrity: asset.integrity,
        sha256: asset.sha256,
      })),
    ),
  };
  const archiveReadback = put("retained-archive-readback.json", archives);
  const qualifiedLegacy = JSON.parse(legacyOriginals.qualification);
  if (changes.legacySha) qualifiedLegacy.archives[0].sha256 = "a".repeat(64);
  const legacy = {
    ...put(
      "legacy-qualification.json",
      changes.legacySha
        ? qualifiedLegacy
        : Buffer.from(legacyOriginals.qualification),
    ),
    value: qualifiedLegacy,
  };
  const restoration = completion(legacyVersion, legacy, "restore");
  const signedWriters = [];
  const legacyArchive = {
    releaseId: rollbackRelease.releaseId,
    immutable: true,
    tagSha: rollbackRelease.tagSha,
    assets: changes.missingPinnedArchive
      ? legacyOriginals.assets.slice(1)
      : legacyOriginals.assets,
  };
  if (changes.restorePreimage)
    restoration.operation.priors[corePackage] = legacyVersion;
  if (changes.restoreScope) restoration.operation.scope.npm = [corePackage];
  if (changes.restoreSchema) restoration.operation.schemaVersion = 2;
  if (changes.restoreGithubExcluded) restoration.operation.scope.github = false;
  if (changes.foreignWriter)
    restoration.originalWriters.npm.workflow = ".github/workflows/ci.yml";
  if (changes.restoreBeforeStable)
    restoration.operation.acceptedAt = "2026-12-03T11:14:00Z";
  if (changes.continueRestore) {
    const parentWriter = { run: "75", attempt: "2", job: "76" };
    const parent = structuredClone(restoration);
    Object.assign(parent.originalWriters.npm, {
      run: parentWriter.run,
      attempt: parentWriter.attempt,
    });
    const files = sealedWriter(directory, parent, "npm", legacyArchive, {
      labels: parent.operation.targets,
      qualificationSha256: parent.operation.qualificationSha256,
    });
    const original = files["operation.json"];
    const journalSha256 = hash(files["effects.jsonl"]);
    const time = Date.parse(parent.operation.acceptedAt);
    signedWriters.push(
      retainedWriter(
        "npm",
        parent.originalWriters.npm,
        Number(parentWriter.job),
        time + 30_000,
        time + 60_000,
        files,
      ),
    );
    restoration.operation = {
      ...restoration.operation,
      operation: "continue",
      acceptedAt: "2026-12-03T11:35:00Z",
      originalOperationId: restoration.operation.operationId,
      originalWriter: parentWriter,
      originalJournalSha256: journalSha256,
      originalDecisionSha256: hash(original),
      operationId: "restore-continuation",
      scope: { npm: [], github: true },
      priors: restoration.operation.targets,
    };
    restoration.operationId = restoration.operation.operationId;
    for (const writer of Object.values(restoration.originalWriters))
      writer.operationId = restoration.operationId;
    restoration.continuation = [
      {
        writer: {
          ...parentWriter,
          workflow: ".github/workflows/promote-release.yml",
          service: "npm",
        },
        journalSha256,
        operationBase64: original.toString("base64"),
      },
    ];
    if (changes.invalidContinuation)
      restoration.continuation[0].writer.attempt = "3";
  }
  const restore = addProtectedCompletion(
    directory,
    restoration,
    legacyArchive,
    "legacy-restore-completion.json",
    put,
    signedWriters,
  );
  const rootArchives = archiveRows(legacyVersion);
  const legacyProofs = Object.fromEntries(
    Object.entries(nativeReleasePackages).map(([platform, companion]) => {
      const lockBytes = Buffer.from(legacyOriginals.lock, "utf8");
      const lock = JSON.parse(lockBytes);
      const prefix = "legacy-restore-" + platform + "-";
      const add = (name, value) => [name, put(prefix + name, value, false).pin];
      const actualLockSha256 = hash(lockBytes);
      const activeWindows = platform === "win32-x64";
      const captureCache = (name) => {
        const path = realpathSync(
          mkdtempSync(join(directory, `${name} cache `)),
        );
        const identity = directoryIdentity(path);
        return {
          cachePath: retirementCachePath(path, platform),
          directoryIdentity: identity,
          cacheIdentitySha256: hash(identity),
        };
      };
      const freshCache = captureCache("fresh");
      const offlineCache =
        activeWindows && changes.sameCache
          ? freshCache
          : captureCache("offline");
      const archiveUrls = [
        ...new Set(
          Object.values(lock.packages).flatMap(({ resolved }) =>
            resolved ? [resolved] : [],
          ),
        ),
      ];
      const snapshot = (identity, capturedAt, urls) => ({
        ...identity,
        capturedAt,
        archiveUrls: urls,
      });
      const before = "2026-12-03T08:30:00Z";
      const after = "2026-12-03T08:33:00Z";
      const fresh = add("fresh-cache.json", snapshot(freshCache, before, []));
      const freshAfter = add(
        "fresh-cache-after.json",
        snapshot(
          activeWindows && changes.replacedCache
            ? { ...offlineCache, cachePath: freshCache.cachePath }
            : freshCache,
          after,
          archiveUrls,
        ),
      );
      const replay = add(
        "offline-cache.json",
        snapshot(
          offlineCache,
          before,
          activeWindows && changes.emptyOfflineCache ? [] : archiveUrls,
        ),
      );
      const replayAfter = add(
        "offline-cache-after.json",
        snapshot(offlineCache, after, archiveUrls),
      );
      const foreign = Object.values(nativeReleasePackages).find(
        (name) => name !== companion,
      );
      const observe = (offline, preimage, postimage) => {
        const graph = JSON.parse(legacyOriginals.graph);
        const core = graph.dependencies[corePackage];
        const node = lock.packages[`node_modules/${companion}`];
        core.dependencies[companion] = {
          version: node.version,
          resolved: node.resolved,
          overridden: false,
        };
        core.dependencies[foreign] = changes.foreignCompanion
          ? { version: legacyVersion }
          : {};
        const eslint = core.dependencies.eslint;
        if (changes.truncatedGraph) delete eslint.dependencies;
        if (changes.invalidGraph)
          eslint.dependencies["@eslint/core"].invalid = "fixture";
        if (changes.alteredGraph)
          eslint.dependencies["@eslint/core"].version = "99.0.0";
        if (changes.graphProblems)
          graph.problems = ["fixture npm ls dependency error"];
        const cachePath = offline
          ? offlineCache.cachePath
          : freshCache.cachePath;
        return {
          exitCode: 0,
          offline,
          lifecycleScripts: "disabled",
          lockSha256: actualLockSha256,
          cachePreimageSha256: preimage,
          cachePostimageSha256: postimage,
          startedAt: "2026-12-03T08:31:00Z",
          completedAt: "2026-12-03T08:32:00Z",
          argv: [
            "ci",
            "--engine-strict",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            ...(offline ? ["--offline"] : []),
            ...(activeWindows && changes.defaultCache
              ? []
              : [
                  "--cache",
                  activeWindows && changes.swappedCache
                    ? offlineCache.cachePath
                    : cachePath,
                ]),
            ...(activeWindows && changes.ambiguousCache
              ? ["--cache=" + offlineCache.cachePath]
              : []),
          ],
          graphArgv: ["ls", "--all", "--json"],
          graphExitCode: changes.graphFailed ? 1 : 0,
          graph,
        };
      };
      const result = (name) => {
        const raw = Buffer.from(legacyOriginals.results[name], "utf8");
        if (!changes.fakeLegacyReport || platform !== "win32-x64") return raw;
        const {
          schemaVersion,
          package: product,
          operation,
          operationStatus,
          exitCode,
          writtenPaths,
          selection,
        } = JSON.parse(raw);
        return {
          schemaVersion,
          package: product,
          operation,
          operationStatus,
          exitCode,
          writtenPaths,
          selection,
        };
      };
      const originals = Object.fromEntries([
        add(
          "consumer-lock.json",
          changes.rewrittenLegacyLock && platform === "win32-x64"
            ? { ...lock, differentPreimage: true }
            : lockBytes,
        ),
        add("fresh-lock.json", lockBytes),
        add(
          "offline-lock.json",
          changes.legacyLock && platform === "win32-x64"
            ? { ...lock, unexpected: true }
            : lockBytes,
        ),
        fresh,
        freshAfter,
        replay,
        replayAfter,
        add("fresh-install.json", observe(false, fresh[1], freshAfter[1])),
        add("offline-install.json", observe(true, replay[1], replayAfter[1])),
        add("check.json", result("check")),
        add("format.json", result("format")),
        add("recheck.json", result("recheck")),
        ...(platform === "linux-x64"
          ? [
              add(
                "os-release",
                Buffer.from(
                  `ID=${changes.debianHost ? "debian" : "ubuntu"}\nVERSION_ID="${changes.oldUbuntu ? "24.04" : "26.04"}"\n`,
                ),
              ),
              add("machine-architecture.txt", Buffer.from("x86_64\n")),
            ]
          : []),
      ]);
      return [
        platform,
        {
          freshInstall: true,
          offlineLockReplay: true,
          checkAndFormat: true,
          originalsSha256: put(
            "legacy-restore-" + platform + ".json",
            {
              schemaVersion: 1,
              platform,
              source: qualifiedLegacy.source,
              version: legacyVersion,
              host: {
                node: "v" + restorePolicy.reference,
                npm: restorePolicy.consumerNpm,
                platform: platform.split("-")[0],
                architecture: "x64",
              },
              archives: Object.fromEntries(
                rootArchives
                  .filter(({ package: name }) =>
                    [corePackage, companion].includes(name),
                  )
                  .map(({ package: name, integrity, sha256 }) => [
                    name,
                    { integrity, sha256 },
                  ]),
              ),
              document: "fused.md",
              originals,
            },
            false,
          ).pin,
        },
      ];
    }),
  );
  const manifest = put("stable-release-manifest.json", {
    schemaVersion: 2,
    version: stableVersion,
    source: { head: versionCommit[stableVersion], clean: true },
    runtimePolicy: restorePolicy,
    archives: archiveRows(stableVersion),
  });
  const gates = pairedReleaseFixture();
  const measured = {
    schemaVersion: 1,
    passed: true,
    candidateCommit: versionCommit[stableVersion],
    candidateManifestSha256: manifest.pin,
    laneEvidenceSha256: {
      "windows-x64": witness,
      "ubuntu-26.04-x64": hash("Ubuntu evidence"),
    },
    workloads: { "windows-x64": gates, "ubuntu-26.04-x64": gates },
  };
  if (changes.noUbuntu) delete measured.laneEvidenceSha256["ubuntu-26.04-x64"];
  const performance = put("performance-admission.json", measured);
  const decision = {
    schemaVersion: 3,
    repository,
    owner: "maksymshostak",
    operationId: "stage-fixture",
    controller: "c".repeat(40),
    controllerDeltaSha256: witness,
    candidate: { run: "61", attempt: "1" },
    acceptedAt: "2026-12-03T10:00:00Z",
    version: stableVersion,
    source: versionCommit[stableVersion],
    manifestSha256: manifest.pin,
    ...(changes.omitDirectChannel
      ? {}
      : {
          channel: changes.initialDirect
            ? (changes.directReviewChannel ?? "latest")
            : "pilot",
        }),
    guards: {
      selectedLabels: {
        [corePackage]: changes.initialDirect ? legacyVersion : null,
      },
      defaults: { [corePackage]: legacyVersion },
      githubLatest: rollbackRelease.releaseId,
    },
  };
  const accepted = {
    outcome: "accepted",
    reviewer: "fixture reviewer",
    rationale: "A fixture owns this explicit accepted result.",
    evidence: [
      { url: "https://example.test/disposable/report", sha256: witness },
    ],
    independent: true,
  };
  const subject = {
    version: stableVersion,
    source: versionCommit[stableVersion],
    manifestSha256: manifest.pin,
    coreSha256: backendDigests.sha256,
    coreIntegrity: backendDigests.integrity,
  };
  const rehearsal = put(
    "legacy-restore-rehearsal.json",
    {
      schemaVersion: 1,
      kind: changes.retainedRestore
        ? "pre-stage-restore-readback"
        : "pre-stage-restore-rehearsal",
      candidate: subject,
      observedAt: changes.lateRehearsal
        ? "2026-12-03T10:01:00Z"
        : "2026-12-03T09:00:00Z",
      restoreSource: qualifiedLegacy.source,
      restoreVersion: legacyVersion,
      assignments: restoration.operation.targets,
      ...(!changes.retainedRestore && { platforms: legacyProofs }),
    },
    false,
  );
  const review = put("stable-review.json", {
    ...decision,
    phase: "review",
    decisions: {
      semver: accepted,
      security: accepted,
      wasmRights: accepted,
      retention: accepted,
    },
    readiness: {
      artifact: subject,
      performanceAdmission: performance.body.toString("utf8"),
      performanceAdmissionSha256: performance.pin,
      restore: {
        version: legacyVersion,
        originalIntegrities: restoration.operation.targetIntegrities,
        observedAssignmentsSha256: changes.chronologyCycle
          ? restore.pin
          : rehearsal.pin,
        ...(changes.retainedRestore
          ? {
              kind: "retained-restore-waiver",
              evidence: retainedRestoreEvidence,
              observedAssignments: rehearsal.body.toString("utf8"),
              rationale: "The pinned rollback archives are unchanged.",
            }
          : { originalsSha256: witness, platforms: legacyProofs }),
      },
    },
  });
  let stagedTarballCheck;
  if (changes.initialDirect) {
    const [archive] = manifest.value.archives;
    const acknowledgment = {
      state: "staged-awaiting-owner",
      stageId: "10000000-0000-4000-8000-000000000001",
      tag: "latest",
    };
    stagedTarballCheck = {
      status: "verified",
      stageId: acknowledgment.stageId,
      tag: acknowledgment.tag,
      member: "core",
      package: corePackage,
      version: stableVersion,
      manifestSha256: { expected: manifest.pin, observed: hash(manifest.body) },
      expected: { sha256: archive.sha256, integrity: archive.integrity },
      observed: archiveDigests(backendBody),
      checkedAt: "2026-12-03T10:30:00Z",
    };
    verifyStagedTarballCheck(
      stagedTarballCheck,
      archive,
      manifest.pin,
      acknowledgment,
    );
  }
  const acceptance = put("stable-acceptance.json", {
    ...decision,
    phase: "acceptance",
    ...(stagedTarballCheck && {
      acceptedAt: "2026-12-03T10:55:00Z",
      stagedTarballCheck,
    }),
    ...(changes.directAcceptanceChannel && {
      channel: changes.directAcceptanceChannel,
    }),
    decisions: {},
    reviewSha256: review.pin,
    publicQualificationRun: changes.initialDirect ? "62" : "63",
    publicQualificationAttempt: "1",
    immutabilityObservation: {},
  });
  const qualifiedStable = qualification(
    stableVersion,
    manifest.pin,
    review.pin,
    acceptance.pin,
  );
  if (changes.initialDirect)
    Object.assign(qualifiedStable, {
      channel: "latest",
      decision: {
        channel: "latest",
        reviewSha256: changes.wrongDirectReviewPin ? witness : review.pin,
        operationId: review.value.operationId,
      },
    });
  const stable = put("stable-qualification.json", qualifiedStable);
  const stableArchive = {
    releaseId: 91,
    immutable: true,
    tagSha: "8".repeat(40),
    assets: [
      {
        id: 920,
        name: "release-manifest.json",
        size: manifest.body.length,
        digest: "sha256:" + manifest.pin,
      },
      {
        id: 921,
        name: "qualification.json",
        size: stable.body.length,
        digest: "sha256:" + stable.pin,
      },
    ],
  };
  addProtectedCompletion(
    directory,
    completion(
      stableVersion,
      stable,
      changes.initialDirect ? "direct" : "promote",
    ),
    stableArchive,
    "stable-completion.json",
    put,
    signedWriters,
  );
  if (!changes.missingRepromotion) {
    const repromotion = completion(stableVersion, stable, "promote");
    repromotion.operation.operationId = "repromote-qualified-core";
    repromotion.operationId = repromotion.operation.operationId;
    repromotion.operation.acceptedAt = changes.repromotionBeforeRestore
      ? "2026-12-03T11:44:00Z"
      : "2026-12-03T11:50:00Z";
    repromotion.verifiedAt = "2026-12-03T11:59:00Z";
    if (changes.unconfirmedRepromotion)
      repromotion.status = "completion-unconfirmed";
    if (changes.repromotionWrongPrior)
      repromotion.operation.priorGithubLatest = 92;
    for (const writer of Object.values(repromotion.originalWriters))
      Object.assign(writer, {
        run: "73",
        operationId: repromotion.operationId,
      });
    if (changes.mismatchedWriters)
      repromotion.originalWriters.github.run = "74";
    addProtectedCompletion(
      directory,
      repromotion,
      stableArchive,
      "stable-repromotion-completion.json",
      put,
      signedWriters,
    );
  }
  const signedHistory = [
    {
      schemaVersion: 2,
      writers: signedWriters,
      targetQualifications: [
        {
          qualified: stable.value,
          qualificationSha256: stable.pin,
          archive: stableArchive,
        },
      ],
    },
  ];
  const approval = bytes({
    schemaVersion: 3,
    repository,
    owner: "maksymshostak",
    action: "deprecate",
    planSha256: hash(bytes(plan)),
    evidence: proof,
    historyRefs: [historyRef],
  });
  const env = {
    GITHUB_ACTOR: "maksymshostak",
    RETIREMENT_APPROVAL_JSON: approval.toString("utf8"),
    RETIREMENT_APPROVAL_SHA: hash(approval),
  };
  const state = structuredClone(capture);
  const calls = [];
  const writes = [];
  const unrelated = {
    tags: { latest: "1.0.2" },
    message: "Other product",
    integrity: witness,
  };
  const provider = {
    inventory: async () => {
      calls.push("inventory");
      return structuredClone(state);
    },
    deprecate: async (name, version, deprecation) => {
      calls.push("deprecate");
      writes.push([name, version, deprecation]);
      state[name].versions[version].deprecation = deprecation;
    },
    retainedArchiveReadback: async () => ({
      bytes: archiveReadback.body,
      sha256: archiveReadback.pin,
    }),
    unpublish: async () => assert.fail("Unpublish must never be reached"),
  };
  const liveRelease = {
    id: stableArchive.releaseId,
    tag_name: "v" + stableVersion,
    immutable: true,
    draft: false,
    prerelease: false,
    assets: stableArchive.assets,
  };
  const tagRef = {
    ref: "refs/tags/v" + stableVersion,
    object: { type: "tag", sha: stableArchive.tagSha },
  };
  const publicState = {
    latest: {
      ...liveRelease,
      ...(changes.githubNotRepromoted && { id: legacyArchive.releaseId }),
    },
    release: liveRelease,
    reference: tagRef,
    coreBytes: backendBody,
  };
  const readHistory = (refs) => {
    assert.deepEqual(refs, [historyRef]);
    return structuredClone(signedHistory);
  };
  const stableReadback = {
    github: async (path) => {
      if (path === "releases/latest") return publicState.latest;
      if (path === "releases/91") return publicState.release;
      if (path === "git/ref/tags/v4.0.0") return publicState.reference;
      assert.equal(path, "git/tags/" + stableArchive.tagSha);
      return {
        sha: stableArchive.tagSha,
        tag: "v" + stableVersion,
        object: { sha: stable.value.source, type: "commit" },
        verification: { verified: true, reason: "valid" },
      };
    },
    npmTags: async () => ({ ...state[corePackage].distTags }),
    verifyTag: verifyTagMetadata,
    publicBytes: async (qualified) =>
      verifyPublicRegistryArchives(qualified, {
        request: async (url) => {
          const { integrity, tarball } =
            state[corePackage].versions[stableVersion];
          if (url === tarball) return new Response(publicState.coreBytes);
          assert.equal(
            url,
            "https://registry.npmjs.org/" +
              encodeURIComponent(corePackage) +
              "/" +
              stableVersion,
          );
          return new Response(
            bytes({
              name: corePackage,
              version: stableVersion,
              dist: { integrity, tarball },
            }),
          );
        },
      }),
  };
  const args = {
    plan,
    env,
    evidenceDirectory,
    directory,
    provider,
    readHistory,
    stableReadback,
  };
  return {
    args,
    provider,
    directory,
    evidenceDirectory,
    calls,
    writes,
    state,
    unrelated,
    request,
    archiveReadback,
    publicState,
  };
}

test("dry run enumerates the 24 exact targets and all 36 immutable bytes without a provider call", (t) => {
  const f = fixture(t, { noStable: true });
  const result = writeRetirementPreview(f.args.plan, f.directory);
  const targets = f.args.plan.targets.map(
    ({ package: name, version }) => name + "@" + version,
  );
  const reviewed = Object.values(nativeReleasePackages).flatMap((name) =>
    Object.keys(history.packages[name].versions).map(
      (version) => name + "@" + version,
    ),
  );
  assert.deepEqual(targets, reviewed);
  assert.equal(result.stableLatestObserved, false);
  assert.equal(result.targetCount, 24);
  assert.equal(targets.filter((name) => name.includes("-alpha.")).length, 6);
  assert.equal(
    verifyRetainedArchives(f.archiveReadback.body, f.archiveReadback.pin)
      .archiveCount,
    36,
  );
  assert.deepEqual(f.calls, []);
});

test("unpublish refuses before a provider read or write", async (t) => {
  const f = fixture(t);
  const altered = { ...f.args.plan, action: "unpublish" };
  assert.throws(
    () => planCompanionRetirement({ ...f.request, action: "unpublish" }),
    /only exact deprecations/u,
  );
  await assert.rejects(
    executeCompanionRetirement({ ...f.args, plan: altered }),
    /only exact deprecations/u,
  );
  assert.deepEqual(f.calls, []);
});

test("all historical SRI, URL and actual-byte entries remain bound", (t) => {
  const f = fixture(t);
  for (const [index, original] of f.archiveReadback.value.records.entries()) {
    const altered = structuredClone(f.archiveReadback.value);
    altered.records[index].sha256 = "e".repeat(64);
    const body = bytes(altered);
    assert.throws(
      () => verifyRetainedArchives(body, hash(body)),
      /Original tarball bytes differ/u,
    );
    const changed = structuredClone(f.request.capture);
    changed[original.name].versions[original.version].integrity =
      backendDigests.integrity;
    assert.throws(
      () => planCompanionRetirement({ ...f.request, capture: changed }),
      /Changed original SRI/u,
    );
  }
  assert.deepEqual(f.calls, []);
});

test("missing Ubuntu, stable readback, or genuine cross-shape restore prevents any provider request", async (t) => {
  for (const options of [
    { noUbuntu: true },
    { noStable: true },
    { restorePreimage: true },
  ]) {
    const f = fixture(t, options);
    await assert.rejects(executeCompanionRetirement(f.args));
    assert.deepEqual(f.calls, []);
  }
  const f = fixture(t);
  writeFileSync(
    join(f.evidenceDirectory, "stable-completion.json"),
    '{"status":"complete"}\n',
  );
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Retirement original differs/u,
  );
  f.args.env.GITHUB_ACTOR = "unauthorized-fixture";
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /authenticated owner/u,
  );
  assert.deepEqual(f.calls, []);
});

test("unexpected versions, external labels, or preexisting message changes stop writes", async (t) => {
  const f = fixture(t);
  const target = f.args.plan.targets.at(-1);
  const store = f.state[target.package];
  store.versions["4.1.0"] = { ...store.versions[target.version] };
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Unexpected companion version/u,
  );
  delete store.versions["4.1.0"];
  store.distTags.preserved = "1.0.1";
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  store.distTags.preserved = "1.0.0";
  store.versions[target.version].deprecation = "Unreviewed text";
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  assert.deepEqual(f.writes, []);
});

test("ambiguous request reconciles by current state before the next write", async (t) => {
  const f = fixture(t);
  const authorizeWrite = f.provider.deprecate;
  f.provider.deprecate = async (...args) => {
    await authorizeWrite(...args);
    throw new Error("Ambiguous disposable response");
  };
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Ambiguous disposable response/u,
  );
  assert.equal(f.writes.length, 1);
  f.provider.deprecate = authorizeWrite;
  const receipt = await executeCompanionRetirement(f.args);
  assert.equal(receipt.state, "complete");
  assert.equal(receipt.archiveCount, 36);
  assert.equal(receipt.targetCount, 24);
  assert.deepEqual(
    f.writes,
    f.args.plan.targets.map((target) => [
      target.package,
      target.version,
      message,
    ]),
  );
  assert.deepEqual(f.state[corePackage], f.args.plan.preimages[corePackage]);
  assert.deepEqual(f.unrelated, {
    tags: { latest: "1.0.2" },
    message: "Other product",
    integrity: witness,
  });
  const journal = join(f.directory, "retirement-journal");
  assert.equal(
    JSON.parse(readFileSync(join(journal, "00-committed.json"))).state,
    "reconciled",
  );
  assert.equal(readdirSync(journal).length, 49);
  const original = sha(join(journal, "authorization.json"));
  assert.equal((await executeCompanionRetirement(f.args)).state, "complete");
  assert.equal(f.writes.length, 24);
  assert.equal(sha(join(journal, "authorization.json")), original);
});

test("an unresolved early intent cannot be retried or skipped", async (t) => {
  const f = fixture(t);
  f.provider.deprecate = async (name, version) => {
    f.writes.push([name, version]);
    throw new Error("No settlement");
  };
  await assert.rejects(executeCompanionRetirement(f.args), /No settlement/u);
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /owner reconciliation/u,
  );
  assert.equal(f.writes.length, 1);
});

test("a provider-side tag change stops after the first attributable request", async (t) => {
  const f = fixture(t);
  const write = f.provider.deprecate;
  f.provider.deprecate = async (...args) => {
    await write(...args);
    f.state[corePackage].distTags.preserved = "1.0.1";
  };
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  assert.equal(f.writes.length, 1);
});

function manualSnapshot(f, name, capturedAt, retained = false) {
  const directory = join(f.directory, name);
  mkdirSync(directory);
  const files = {
    [corePackage]: "packument.json",
    ...Object.fromEntries(
      Object.entries(nativeReleasePackages).map(([role, pkg]) => [
        pkg,
        "packument-" + role + ".json",
      ]),
    ),
  };
  const packuments = {};
  for (const [pkg, file] of Object.entries(files)) {
    const current = f.state[pkg];
    const raw = bytes({
      name: pkg,
      "dist-tags": current.distTags,
      versions: Object.fromEntries(
        Object.entries(current.versions).map(([version, audit]) => [
          version,
          {
            dist: { integrity: audit.integrity, tarball: audit.tarball },
            deprecated: audit.deprecation,
          },
        ]),
      ),
    });
    writeFileSync(join(directory, file), raw);
    packuments[file] = hash(raw);
  }
  if (retained)
    writeFileSync(
      join(directory, "retained-byte-readback.json"),
      f.archiveReadback.body,
    );
  const original = bytes({
    schemaVersion: 1,
    capturedAt,
    packuments,
    ...(retained && { archiveReadbackSha256: f.archiveReadback.pin }),
  });
  writeFileSync(join(directory, "registry-snapshot.json"), original);
  return { snapshotDirectory: directory, snapshotSha256: hash(original) };
}

test("independent pre-stage rehearsal and later completion preserve whole-family scope and continuation", async (t) => {
  const f = fixture(t, { continueRestore: true });
  const result = await executeCompanionRetirement(f.args);
  assert.equal(result.targetCount, 24);
  assert.equal(result.archiveCount, 36);
  for (const flags of [
    { chronologyCycle: true },
    { lateRehearsal: true },
    { restoreBeforeStable: true },
    { foreignWriter: true },
    { restoreScope: true },
    { legacySha: true },
    { missingPinnedArchive: true },
    { legacyLock: true },
    { continueRestore: true, invalidContinuation: true },
  ]) {
    const refused = fixture(t, flags);
    await assert.rejects(executeCompanionRetirement(refused.args));
    assert.deepEqual(refused.calls, []);
  }
});

test("the waiver requires the original receipt and protected re-promotion", async (t) => {
  const retained = fixture(t, { retainedRestore: true });
  writeFileSync(
    join(retained.evidenceDirectory, "retained-windows-restore.json"),
    "{}",
  );
  await assert.rejects(
    executeCompanionRetirement(retained.args),
    /Retirement original differs: retained-windows-restore\.json/u,
  );
  assert.deepEqual(retained.calls, []);

  const incomplete = fixture(t, {
    retainedRestore: true,
    missingRepromotion: true,
  });
  await assert.rejects(
    executeCompanionRetirement(incomplete.args),
    /both stable completions/u,
  );
  assert.deepEqual(incomplete.calls, []);
});

test("restore uses the actual old result schema, lock preimage, separate caches and Ubuntu host bytes", async (t) => {
  for (const [changes, reason] of [
    [{ fakeLegacyReport: true }, /authenticated 3.0.4 result schema/u],
    [{ foreignCompanion: true }, /Foreign native companion/u],
    [{ rewrittenLegacyLock: true }, /independent consumer lock bytes/u],
    [{ emptyOfflineCache: true }, /Missing primed offline archive/u],
    [{ debianHost: true }, /original Ubuntu host/u],
    [{ oldUbuntu: true }, /Ubuntu 26.04/u],
  ]) {
    const f = fixture(t, changes);
    await assert.rejects(executeCompanionRetirement(f.args), reason);
    assert.deepEqual(f.calls, []);
  }
});

test("legacy recovery binds the selected npm cache and the full observed npm ls closure", async (t) => {
  const good = fixture(t);
  const result = await executeCompanionRetirement(good.args);
  assert.equal(result.targetCount, 24);
  assert.equal(result.archiveCount, 36);
  for (const [changes, reason] of [
    [{ defaultCache: true }, /explicitly select one cache/u],
    [{ ambiguousCache: true }, /explicitly select one cache/u],
    [{ swappedCache: true }, /selected a different cache/u],
    [{ sameCache: true }, /separate caches/u],
    [{ replacedCache: true }, /cache directory changed/u],
    [{ truncatedGraph: true }, /missing a locked dependency/u],
    [{ alteredGraph: true }, /npm ls version differs from the lock/u],
    [{ invalidGraph: true }, /npm ls reported invalid/u],
    [{ graphProblems: true }, /npm ls reported dependency problems/u],
    [{ graphFailed: true }, /native npm ls command failed/u],
  ]) {
    const f = fixture(t, changes);
    await assert.rejects(executeCompanionRetirement(f.args), reason);
    assert.deepEqual(f.calls, []);
  }
});

function manualArgs(f) {
  return {
    input: f.args.plan,
    directory: join(f.directory, "manual-journal"),
    approvalBytes: Buffer.from(f.args.env.RETIREMENT_APPROVAL_JSON, "utf8"),
    approvalSha256: f.args.env.RETIREMENT_APPROVAL_SHA,
    evidenceDirectory: f.evidenceDirectory,
    readHistory: f.args.readHistory,
    stableReadback: f.args.stableReadback,
  };
}

test("the completed restore and current npm move do not authorize retirement before protected re-promotion", async (t) => {
  for (const [changes, refusal] of [
    [{ missingRepromotion: true }, /both stable completions/u],
    [{ unconfirmedRepromotion: true }, /protected release readback/u],
    [{ repromotionBeforeRestore: true }, /before the actual restore/u],
    [{ repromotionWrongPrior: true }, /historical GitHub restore/u],
    [{ mismatchedWriters: true }, /same protected operation run/u],
    [{ restoreGithubExcluded: true }, /Expected values/u],
    [{ restoreSchema: true }, /Expected values/u],
    [{ githubNotRepromoted: true }, /not current GitHub latest/u],
  ]) {
    const f = fixture(t, changes);
    assert.equal(f.state[corePackage].distTags.latest, stableVersion);
    await assert.rejects(executeCompanionRetirement(f.args), refusal);
    assert.deepEqual(f.writes, []);
    assert.ok(!existsSync(join(f.directory, "retirement-journal")));
  }
  const f = fixture(t);
  const setup = manualArgs(f);
  const snapshot = manualSnapshot(
    f,
    "post-repromotion",
    "2026-12-03T12:00:00Z",
  );
  const now = () => new Date("2026-12-03T12:00:01Z");
  const early = manualSnapshot(
    f,
    "before-repromotion-verification",
    "2026-12-03T11:58:59Z",
  );
  await assert.rejects(
    reconcileManualRetirement({ ...setup, ...early, now }),
    /predates the completed stable re-promotion/u,
  );
  const originalRef = f.publicState.reference;
  f.publicState.reference = {
    ...originalRef,
    object: { ...originalRef.object, sha: "9".repeat(40) },
  };
  await assert.rejects(
    reconcileManualRetirement({ ...setup, ...snapshot, now }),
    /Retained tag identity changed/u,
  );
  assert.ok(!existsSync(setup.directory));
  f.publicState.reference = originalRef;
  f.publicState.coreBytes = Buffer.from("another apparent WASM core");
  await assert.rejects(
    reconcileManualRetirement({ ...setup, ...snapshot, now }),
  );
  assert.ok(!existsSync(setup.directory));
  f.publicState.coreBytes = backendBody;
  const admitted = await reconcileManualRetirement({
    ...setup,
    ...snapshot,
    now,
  });
  assert.equal(admitted.state, "ready-for-owner-request");
  assert.equal(
    admitted.stablePublicReadback.repromotionOperation,
    "repromote-qualified-core",
  );
  assert.equal(admitted.stablePublicReadback.releaseId, 91);
  assert.equal(admitted.stablePublicReadback.coreSha256, backendDigests.sha256);
  assert.deepEqual(f.writes, []);
});

test("direct latest staging needs no pilot alias before the protected restore and re-promotion", async (t) => {
  const snapshot = (f) =>
    manualSnapshot(f, "after-repromotion", "2026-12-03T12:00:00Z");
  const now = () => new Date("2026-12-03T12:00:01Z");
  for (const omitDirectChannel of [false, true]) {
    const valid = fixture(t, { initialDirect: true, omitDirectChannel });
    for (const phase of ["review", "acceptance"]) {
      const original = JSON.parse(
        readFileSync(join(valid.evidenceDirectory, `stable-${phase}.json`)),
      );
      assert.equal(Object.hasOwn(original, "channel"), !omitDirectChannel);
      if (phase === "acceptance")
        assert.equal(original.stagedTarballCheck.status, "verified");
    }
    assert.equal(valid.state[corePackage].distTags.latest, stableVersion);
    assert.notEqual(valid.state[corePackage].distTags.pilot, stableVersion);
    const completion = JSON.parse(
      readFileSync(join(valid.evidenceDirectory, "stable-completion.json")),
    );
    assert.equal(completion.operation.operation, "direct");
    assert.deepEqual(completion.operation.scope, { npm: [], github: true });
    const admitted = await reconcileManualRetirement({
      ...manualArgs(valid),
      ...snapshot(valid),
      now,
    });
    assert.equal(admitted.state, "ready-for-owner-request");
    assert.equal(
      admitted.stablePublicReadback.repromotionOperation,
      "repromote-qualified-core",
    );
    assert.deepEqual(valid.writes, []);
  }

  for (const [changes, refusal] of [
    [{ missingRepromotion: true }, /both stable completions/u],
    [{ wrongDirectReviewPin: true }, /original latest staging decision/u],
    [{ directReviewChannel: "pilot" }, /Recorded release channel differs/u],
    [
      { omitDirectChannel: true, directAcceptanceChannel: "pilot" },
      /Recorded release channel differs/u,
    ],
  ]) {
    const denied = fixture(t, { initialDirect: true, ...changes });
    const input = manualArgs(denied);
    await assert.rejects(
      reconcileManualRetirement({
        ...input,
        ...snapshot(denied),
        now,
      }),
      refusal,
    );
    assert.ok(!existsSync(input.directory));
    assert.deepEqual(denied.writes, []);
  }
});

test("a manual intent only reconciles from a later authenticated snapshot", async (t) => {
  const f = fixture(t);
  const args = manualArgs(f);
  const snapshot = manualSnapshot(f, "before", "2026-12-03T12:00:00Z");
  const now = () => new Date("2026-12-03T12:00:01Z");
  const ready = await reconcileManualRetirement({ ...args, ...snapshot, now });
  assert.equal(ready.state, "ready-for-owner-request");
  assert.deepEqual(ready.target, f.args.plan.targets[0]);
  assert.equal(ready.message, message);
  await assert.rejects(
    async () =>
      await reconcileManualRetirement({
        ...args,
        ...snapshot,
        intentSha256: ready.intentSha256,
      }),
    /Capture fresh registry originals/u,
  );
  const newer = manualSnapshot(f, "after-no-write", "2026-12-03T12:00:02Z");
  await assert.rejects(
    async () =>
      await reconcileManualRetirement({
        ...args,
        ...newer,
        intentSha256: "0".repeat(64),
      }),
    /Authenticated prior intent differs/u,
  );
  assert.equal(
    (await reconcileManualRetirement({ ...args, ...newer })).state,
    "reconciliation-required",
  );
  assert.equal(
    (
      await reconcileManualRetirement({
        ...args,
        ...newer,
        intentSha256: ready.intentSha256,
      })
    ).state,
    "unresolved",
  );
  assert.equal(readdirSync(args.directory).length, 2);

  const observed = f.state[ready.target.package].versions[ready.target.version];
  observed.deprecation = message;
  const applied = manualSnapshot(
    f,
    "after-fixture-write",
    "2026-12-03T12:00:03Z",
  );
  assert.equal(
    (
      await reconcileManualRetirement({
        ...args,
        ...applied,
        intentSha256: ready.intentSha256,
      })
    ).state,
    "reconciled",
  );
  assert.equal(readdirSync(args.directory).length, 3);
  assert.deepEqual(f.calls, []);
});

for (const terminalCode of ["EOTP", "E401"])
  test(`a definitive ${terminalCode} refusal permits a new monitored manual attempt, and stale snapshots never authorize one`, async (t) => {
    const f = fixture(t);
    const args = manualArgs(f);
    const now = (second) => () => new Date(`2026-12-03T12:00:${second}Z`);
    const initial = manualSnapshot(f, "initial", "2026-12-03T12:00:00Z");
    await assert.rejects(
      async () =>
        await reconcileManualRetirement({
          ...args,
          ...initial,
          now: () => new Date("2026-12-03T12:20:00Z"),
        }),
      /fresh registry snapshot/u,
    );
    assert.ok(!existsSync(args.directory));
    const ready = await reconcileManualRetirement({
      ...args,
      ...initial,
      now: now("01"),
    });
    const target = ready.target;
    const unchanged = manualSnapshot(
      f,
      "unchanged-after-refusal",
      "2026-12-03T12:00:03Z",
    );
    function refusalFor(
      code,
      { method = "PUT", earlier = "", withEndpoint = false, log = true } = {},
    ) {
      const uri = `https://registry.npmjs.org/${target.package.replaceAll("/", "%2f")}`;
      const response = bytes({
        error: {
          code,
          summary: withEndpoint
            ? `401 Unauthorized - PUT ${uri}`
            : "Unable to authenticate, your authentication token seems to be invalid.",
        },
      }).toString("utf8");
      const httpLog = `npm http fetch GET 200 ${uri}?write=true 25ms (cache miss)\n${earlier.replaceAll("{url}", uri)}npm http fetch ${method} 401 ${uri} 9ms\n`;
      const refusalBytes = bytes({
        schemaVersion: 1,
        owner: "maksymshostak",
        approvalSha256: args.approvalSha256,
        intentSha256: ready.intentSha256,
        planSha256: hash(bytes(args.input)),
        package: target.package,
        version: target.version,
        message,
        observedAt: "2026-12-03T12:00:02Z",
        response,
        responseSha256: hash(response),
        ...(log ? { httpLog, httpLogSha256: hash(httpLog) } : {}),
      });
      return { refusalBytes, refusalSha256: hash(refusalBytes) };
    }
    const pending = { ...args, ...unchanged, intentSha256: ready.intentSha256 };
    await assert.rejects(
      async () =>
        await reconcileManualRetirement({ ...pending, ...refusalFor("E503") }),
      /definitive npm authentication refusal/u,
    );
    await assert.rejects(
      () =>
        reconcileManualRetirement({
          ...pending,
          ...refusalFor("E401", { method: "GET" }),
        }),
      /one authenticated native request/u,
    );
    await assert.rejects(() =>
      reconcileManualRetirement({
        ...pending,
        ...refusalFor("E401", { withEndpoint: true, log: false }),
      }),
    );
    for (const code of ["E401", "EOTP"])
      await assert.rejects(
        () =>
          reconcileManualRetirement({
            ...pending,
            ...refusalFor(code, {
              withEndpoint: true,
              earlier:
                "npm http fetch PUT {url} attempt 1 failed with ETIMEDOUT\n",
            }),
          }),
        /ambiguous transport attempt|one authenticated native request/u,
      );
    await assert.rejects(
      () =>
        reconcileManualRetirement({
          ...pending,
          ...refusalFor("EOTP", {
            earlier: "npm http fetch PUT 401 {url} 1ms attempt #2\n",
          }),
        }),
      /ambiguous transport attempt/u,
    );
    assert.equal(
      (await reconcileManualRetirement(pending)).state,
      "unresolved",
    );
    assert.deepEqual(f.calls, []);
    assert.equal(
      (
        await reconcileManualRetirement({
          ...pending,
          ...refusalFor("E401", { withEndpoint: true }),
        })
      ).state,
      "refused",
    );
    await assert.rejects(
      async () =>
        await reconcileManualRetirement({
          ...args,
          ...initial,
          now: now("04"),
        }),
      /last settlement observation/u,
    );
    const retry = await reconcileManualRetirement({
      ...args,
      ...unchanged,
      now: now("04"),
    });
    assert.equal(retry.state, "ready-for-owner-request");
    assert.deepEqual(retry.target, target);
    assert.notEqual(retry.intentSha256, ready.intentSha256);
    assert.equal(
      (await reconcileManualRetirement({ ...args, ...unchanged })).state,
      "reconciliation-required",
    );
    const finalResponse = bytes({
      error: {
        code: terminalCode,
        summary:
          terminalCode === "EOTP"
            ? "This operation requires a one-time password from your authenticator."
            : "Unable to authenticate, your authentication token seems to be invalid.",
      },
    }).toString("utf8");
    const uri = `https://registry.npmjs.org/${target.package.replaceAll("/", "%2f")}`;
    const otp = JSON.parse(refusalFor("EOTP").refusalBytes);
    otp.intentSha256 = retry.intentSha256;
    otp.observedAt = "2026-12-03T12:00:05Z";
    otp.response = finalResponse;
    otp.responseSha256 = hash(finalResponse);
    otp.httpLog = `npm http fetch PUT 401 ${uri} 2ms\nnpm http fetch PUT 401 ${uri} 3ms\n`;
    otp.httpLogSha256 = hash(otp.httpLog);
    const otpBytes = bytes(otp);
    const afterOtp = manualSnapshot(f, "otp-refused", "2026-12-03T12:00:06Z");
    assert.equal(
      (
        await reconcileManualRetirement({
          ...args,
          ...afterOtp,
          intentSha256: retry.intentSha256,
          refusalBytes: otpBytes,
          refusalSha256: hash(otpBytes),
        })
      ).state,
      "refused",
    );
    const final = await reconcileManualRetirement({
      ...args,
      ...afterOtp,
      now: now("07"),
    });
    assert.equal(final.state, "ready-for-owner-request");
    assert.deepEqual(final.target, retry.target);
    f.state[target.package].versions[target.version].deprecation = message;
    const complete = manualSnapshot(
      f,
      "retry-observed",
      "2026-12-03T12:00:08Z",
    );
    assert.equal(
      (
        await reconcileManualRetirement({
          ...args,
          ...complete,
          intentSha256: final.intentSha256,
        })
      ).state,
      "reconciled",
    );
    const next = await reconcileManualRetirement({
      ...args,
      ...complete,
      now: now("09"),
    });
    assert.deepEqual(next.target, f.args.plan.targets[1]);
    assert.deepEqual(f.calls, []);
  });

test("manual completion requires a separately retained actual-byte snapshot", async (t) => {
  const f = fixture(t);
  const args = manualArgs(f);
  const stamp = (n) => new Date(Date.UTC(2026, 11, 3, 12, 0, n)).toISOString();
  let snapshot = manualSnapshot(f, "original-registry", stamp(0));
  for (let index = 0; index < f.args.plan.targets.length; index++) {
    const ready = await reconcileManualRetirement({
      ...args,
      ...snapshot,
      now: () => new Date(stamp(index * 2 + 1)),
    });
    assert.equal(ready.state, "ready-for-owner-request");
    assert.deepEqual(ready.target, f.args.plan.targets[index]);
    f.state[ready.target.package].versions[ready.target.version].deprecation =
      message;
    snapshot = manualSnapshot(f, "step-" + index, stamp(index * 2 + 2));
    assert.equal(
      (
        await reconcileManualRetirement({
          ...args,
          ...snapshot,
          intentSha256: ready.intentSha256,
        })
      ).state,
      "reconciled",
    );
  }
  assert.equal(
    (await reconcileManualRetirement({ ...args, ...snapshot })).state,
    "final-archive-readback-required",
  );
  const originals = manualSnapshot(f, "finished", stamp(50), true);
  const complete = await reconcileManualRetirement({ ...args, ...originals });
  assert.equal(complete.state, "complete");
  assert.equal(complete.targetCount, 24);
  assert.equal(complete.archiveCount, 36);
  assert.deepEqual(f.calls, []);
});
