// SPDX-License-Identifier: AGPL-3.0-only
/** Compose native inventories of exact package bytes; native CycloneDX owns schema validation. */
import assert from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { reportCiResult } from "./ci-result.js";
import { validateMarkdownStream } from "../src/events.js";
import { native, npmCliPath, npmCommand } from "./commands.js";
import { hash, readJson, regularBytes } from "./release-assets.js";
import { ubuntuRunner, windowsRunner } from "./runner-policy.js";
import { verifyArchiveBytes } from "./release-bytes.js";
import {
  nativeReleasePackages,
  nativeReleasePlatforms,
} from "./release-identity.js";
import { nodeSupport } from "./node-matrix.js";
import { readOwned } from "./dependency-graph.js";
import { readDistributionRecipientOrigins } from "./distribution-recipient-origin.js";
import {
  verifyArchivedSourceNpmSbom,
  verifyRecipientNpmSbom,
  recipientBomPackage,
} from "./source-npm-sbom.js";
import {
  releaseContract,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import {
  bindNativeSbom,
  bindRecipientSbom,
  bindCoreSbom,
  reconcileFirstPartySboms,
  reconcileMergedSbom,
  verifyRecipientSbom,
} from "./distribution-sbom.js";
import {
  bundleInventoryPath,
  verifyCoreShipment,
  verifyFirstPartyArchiveInventory,
} from "./bundled-dependencies.js";

const tools = readJson(new URL("./release-sbom-tools.json", import.meta.url));
const pacote = createRequire(npmCliPath())("pacote");

const platform = `${process.platform}-${process.arch}`;
const receiptOriginalNames = ["rust-audit-info-build.json", "syft-build.json"];
const formatterTransport = [
  "build-evidence.json",
  "embedded-components.json",
  "logs/rust-audit-final.stdout",
  "notice-originals/COPYRIGHT-library.html",
  "notice-originals/cargo-notices.json",
];

/** Bind the read-only verifier transfer to the admitted candidate source. */
export function admitWasmVerifierTransport(directory, source) {
  const syft = readJson(new URL("./snapper-wasm-syft.json", import.meta.url));
  const rust = readJson(
    new URL("./snapper-rust-audit-info.json", import.meta.url),
  );
  const descriptionBytes = regularBytes(
    join(directory, "verifier-transport.json"),
  );
  const description = JSON.parse(descriptionBytes);
  const syftPin = syft.executables["linux-x64"];
  const rustPin = rust.executables["linux-x64"];
  assert.equal(description.schemaVersion, 1);
  assert.match(source, /^[a-f0-9]{40}$/u);
  assert.equal(
    description.source,
    source,
    "Verifier transport is from a different source",
  );
  assert.deepEqual(description.linux, {
    [syftPin.file]: syftPin.sha256,
    [rustPin.file]: rustPin.sha256,
  });
  assert.deepEqual(
    Object.keys(description.originals).sort(),
    receiptOriginalNames,
  );
  assert.deepEqual(
    Object.keys(description.formatter).sort(),
    formatterTransport,
  );
  const original = {};
  for (const name of receiptOriginalNames) {
    original[name] = readOwned(directory, name);
    assert.equal(
      hash(original[name]),
      description.originals[name],
      "Changed verifier receipt: " + name,
    );
  }
  const syftBuild = JSON.parse(original["syft-build.json"]);
  const rustBuild = JSON.parse(original["rust-audit-info-build.json"]);
  assert.equal(syftBuild.version, syft.version);
  assert.equal(syftBuild.upstreamSource, syft.baseSource);
  assert.equal(syftBuild.patchSha256, syft.patchSha256);
  assert.equal(syftBuild.executables["linux-x64"].sha256, syftPin.sha256);
  assert.equal(syftBuild.executables["linux-x64"].file, syftPin.file);
  assert.equal(rustBuild.version, rust.version);
  assert.equal(rustBuild.lockSha256, rust.lockSha256);
  assert.equal(rustBuild.target, rustPin.target);
  assert.equal(rustBuild.executable.sha256, rustPin.sha256);
  assert.equal(rustBuild.executable.file, rustPin.file);
  const formatter = {};
  for (const name of formatterTransport) {
    formatter[name] = readOwned(directory, "formatter/" + name);
    assert.equal(
      hash(formatter[name]),
      description.formatter[name],
      "Changed transported formatter original: " + name,
    );
  }
  return {
    syft: join(directory, syftPin.file),
    extractor: join(directory, rustPin.file),
    extractorPin: { ...rustPin, version: rust.version },
    formatter,
    sha256: hash(descriptionBytes),
  };
}

/** Obtain exact reviewed release assets with gh; never run a downloaded install script. */
function acquireTools(scratch, wasmSyftExecutable, cyclonedxExecutable) {
  assert.ok(nativeReleasePlatforms.includes(platform));
  const result = {};
  for (const name of ["syft", "cyclonedx"]) {
    if (name === "syft" && wasmSyftExecutable !== undefined) {
      const pin = readJson(
        new URL("./snapper-wasm-syft.json", import.meta.url),
      );
      const expected = pin.executables[platform];
      const bytes = regularBytes(resolve(wasmSyftExecutable), 120_000_000);
      assert.equal(
        hash(bytes),
        expected.sha256,
        "WASM Syft executable identity mismatch",
      );
      const executable = join(scratch, expected.file);
      writeFileSync(executable, bytes, { flag: "wx", mode: 0o755 });
      const version = native(executable, ["version"]);
      const reported = Object.fromEntries(
        version
          .trim()
          .split(/\r?\n/u)
          .map((line) => {
            const separator = line.indexOf(":");
            return [line.slice(0, separator), line.slice(separator + 1).trim()];
          }),
      );
      assert.equal(reported.Version, pin.version);
      assert.equal(reported.GitCommit, pin.baseSource);
      result.syft = {
        executable,
        version,
        executableSha256: expected.sha256,
        pin: {
          source: pin.baseSource,
          patchSha256: pin.patchSha256,
          version: pin.version,
        },
      };
      continue;
    }
    const tool = tools[name],
      asset = tool[platform];
    const directory = join(scratch, name);
    mkdirSync(directory);
    const path = join(directory, asset.asset);
    if (name === "cyclonedx" && cyclonedxExecutable) {
      const provided = regularBytes(cyclonedxExecutable, 120_000_000);
      assert.equal(
        hash(provided),
        asset.sha256,
        "CycloneDX executable identity mismatch",
      );
      writeFileSync(path, provided, { flag: "wx" });
    } else {
      native("gh", [
        "release",
        "download",
        tool.tag,
        "--repo",
        tool.repository,
        "--pattern",
        asset.asset,
        "--dir",
        directory,
      ]);
      assert.equal(
        hash(regularBytes(path, 120_000_000)),
        asset.sha256,
        "SBOM tool asset digest mismatch",
      );
    }
    if (name === "syft")
      native("tar", ["-xf", path, "-C", directory, asset.executable]);
    const executable = join(directory, asset.executable);
    if (process.platform !== "win32") chmodSync(executable, 0o755);
    const version = native(executable, [
      name === "syft" ? "version" : "--version",
    ]);
    assert.ok(
      version.includes(tool.tag.slice(1)) && version.includes(tool.source),
      "SBOM tool identity mismatch",
    );
    result[name] = {
      executable,
      version,
      executableSha256: hash(readFileSync(executable)),
    };
  }
  return result;
}

/** Verify complete extracted membership against the packer's independently retained inventory. */
function verifyExtractedArchive(root, archive) {
  const files = [];
  const walk = (relative) => {
    const path = join(root, relative),
      stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), "Linked extracted release member");
    if (stat.isDirectory())
      for (const name of readdirSync(path))
        walk(relative ? `${relative}/${name}` : name);
    else {
      assert.ok(stat.isFile());
      files.push({
        path: relative,
        size: stat.size,
        sha256: hash(readFileSync(path)),
      });
    }
  };
  walk("");
  assert.deepEqual(
    files.sort((a, b) => a.path.localeCompare(b.path)),
    archive.files
      .map(({ path, size, sha256 }) => ({ path, size, sha256 }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  );
}

/** Admit the actual installed or extracted core once, before any recipient tool reads it. */
export function verifyCoreTree(root, archive, release) {
  const { backend, kind } = releaseContract(release.version);
  verifyExtractedArchive(root, archive);
  const metadata = JSON.parse(readOwned(root, "package.json"));
  assert.equal(metadata.name, archive.package);
  assert.equal(metadata.version, release.version);
  const inventory = verifyCoreShipment(
    root,
    archive.files,
    metadata,
    release.source.lockSha256,
  );
  if (backend === "wasm") {
    const toolManifest = readOwned(root, "assets/tool-manifest.json");
    assert.equal(hash(toolManifest), release.toolManifestSha256);
    assert.deepEqual(JSON.parse(toolManifest), release.wasm);
  }
  if (backend === "first-party")
    verifyFirstPartyArchiveInventory(release, archive.files);
  if (kind === "core-only") {
    assert.deepEqual(
      JSON.parse(readOwned(root, "assets/source-identity.json")),
      release.source,
      "Core source provenance differs from the frozen archive manifest",
    );
  }
  return inventory;
}

function readWasmEvidence(directory, release) {
  const material = readJson(
    new URL("./release-materials.json", import.meta.url),
  ).wasmSource;
  assert.deepEqual(
    Object.keys(release.wasmEvidence).sort(),
    [...material.archivalEvidence].sort(),
  );
  const evidence = {};
  for (const name of material.archivalEvidence) {
    evidence[name] = readOwned(directory, name);
    assert.equal(
      hash(evidence[name]),
      release.wasmEvidence[name],
      "Changed WASM producer evidence: " + name,
    );
  }
  const buildOriginal = evidence["wasm-build-evidence.json"];
  const build = JSON.parse(buildOriginal);
  assert.equal(
    build.qualifiedArtifacts,
    true,
    "Only the frozen producer may supply WASM evidence",
  );
  assert.equal(build.sbomChainPassed, true);
  const { engine, source, snapperVersion } = release.wasm;
  assert.equal(build.sourceCommit, source.commit);
  assert.equal(build.snapperVersion, snapperVersion);
  assert.equal(build.target, engine.target);
  assert.deepEqual(build.files.module, engine.wasm);
  assert.deepEqual(build.files.glue, engine.glue);
  assert.deepEqual(
    build.files.compactRustNotices,
    engine.notices["THIRD_PARTY_RUST_NOTICES.txt"],
  );
  assert.deepEqual(
    build.noticeOriginals["LICENSE.snapper"],
    engine.notices["LICENSE.snapper"],
  );
  const unpack = (name, record) => {
    assert.ok(
      Number.isSafeInteger(record.bytes) &&
        record.bytes > 0 &&
        record.bytes <= 32_000_000,
    );
    const bytes = gunzipSync(evidence[name], { maxOutputLength: record.bytes });
    assert.equal(bytes.length, record.bytes);
    assert.equal(hash(bytes), record.sha256);
    return bytes;
  };
  const notices = unpack(
    "wasm-cargo-notices.json.gz",
    build.noticeOriginals["cargo-notices.json"],
  );
  const copyright = evidence["wasm-COPYRIGHT-library.html"];
  assert.equal(
    hash(copyright),
    build.noticeOriginals["COPYRIGHT-library.html"].sha256,
  );
  const components = evidence["wasm-embedded-components.json"];
  assert.equal(hash(components), build.files.componentRecords.sha256);
  const auditOriginal = unpack(
    "wasm-embedded-rust-audit.json.gz",
    build.files.rustAudit,
  );
  return {
    manifest: release.wasm,
    build,
    buildOriginal,
    auditOriginal,
    embedded: JSON.parse(auditOriginal),
    components: JSON.parse(components),
    originals: {
      "build-evidence.json": buildOriginal,
      "embedded-components.json": components,
      "logs/rust-audit-final.stdout": auditOriginal,
      "notice-originals/cargo-notices.json": notices,
      "notice-originals/COPYRIGHT-library.html": copyright,
    },
  };
}

/** Authenticate the explicitly declared original source npm census before a complete run. */
export function readDeclaredSourceSbom(directory, release) {
  assert.equal(release.sbom.filename, "source-sbom.cdx.json");
  const original = readOwned(directory, release.sbom.filename);
  assert.equal(
    hash(original),
    release.sbom.sha256,
    "The original source SBOM digest differs",
  );
  return JSON.parse(original);
}

function sourcePackage(directory, release, originalPath) {
  const retained = join(directory, "build-package.json");
  const bytes = originalPath
    ? regularBytes(originalPath, 1_048_576)
    : existsSync(retained)
      ? readOwned(directory, "build-package.json")
      : native(
          "git",
          [
            "--no-replace-objects",
            "show",
            release.source.head + ":package.json",
          ],
          { encoding: "buffer", maxBuffer: 1_048_576 },
        );
  assert.equal(
    hash(bytes),
    release.sourcePackageDigest,
    "The original source package metadata digest differs",
  );
  return bytes;
}

function windowsVerifier(producerDirectory, syft, wasm) {
  assert.ok(producerDirectory, "Provide MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY");
  const original = readOwned(producerDirectory, "build-evidence.json");
  assert.ok(
    original.equals(wasm.buildOriginal),
    "Windows extractor receipt differs from the exact packaged producer original",
  );
  const policy = readJson(
    new URL("./snapper-rust-audit-info.json", import.meta.url),
  );
  const pin = policy.executables["win32-x64"];
  const executable = "candidate-target/release/" + pin.file;
  const bytes = readOwned(producerDirectory, executable);
  const sha256 = wasm.build.tools[pin.buildEvidenceTool];
  assert.match(sha256, /^[a-f0-9]{64}$/u);
  assert.equal(hash(bytes), sha256, "Windows Rust extractor identity mismatch");
  return {
    syft,
    extractorBytes: bytes,
    extractorPin: { file: pin.file, version: policy.version, sha256 },
  };
}

async function qualifyWindowsRecipients({
  recipientDirectory,
  output,
  scratch,
  release,
  archive,
  archiveBytes,
  shippedMetadata,
  consumerCache,
  consumerLockSha256,
  validate,
}) {
  assert.ok(
    consumerCache && lstatSync(consumerCache).isDirectory(),
    "Provide the original offline npm cache",
  );
  const pkg = readOwned(recipientDirectory, "package.json");
  const lock = readOwned(recipientDirectory, "package-lock.json");
  assert.match(consumerLockSha256, /^[a-f0-9]{64}$/u);
  assert.equal(
    hash(lock),
    consumerLockSha256,
    "Windows recipient lock differs from the admitted bytes",
  );
  const metadata = JSON.parse(pkg);
  const resolution = JSON.parse(lock);
  const spec = "file:archives/" + archive.filename;
  const dependency = { [archive.package]: spec };
  assert.deepEqual(metadata.dependencies, dependency);
  for (const key of [
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
    "scripts",
    "workspaces",
  ])
    assert.equal(
      metadata[key],
      undefined,
      "Unrequested recipient metadata: " + key,
    );
  assert.equal(resolution.lockfileVersion, 3);
  assert.deepEqual(resolution.packages[""].dependencies, dependency);
  const locked = resolution.packages["node_modules/" + archive.package];
  assert.equal(locked.version, release.version);
  assert.equal(locked.integrity, archive.integrity);
  assert.equal(locked.resolved, spec);
  const companions = Object.values(nativeReleasePackages);
  for (const [name, record] of Object.entries(resolution.packages)) {
    assert.ok(
      !companions.some((companion) =>
        name.endsWith("node_modules/" + companion),
      ),
      "A frozen core recipient lock has a historical companion",
    );
    assert.ok(
      !record.link && !record.inBundle,
      "Unrequested linked or bundled dependency: " + name,
    );
    if (!name || name === "node_modules/" + archive.package) continue;
    assert.match(record.resolved, /^https:\/\//u);
    assert.match(record.integrity, /^sha(?:256|384|512)-/u);
  }
  const npmCache = join(scratch, "recipient-npm-cache");
  cpSync(consumerCache, npmCache, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter(path) {
      assert.ok(
        !lstatSync(path).isSymbolicLink(),
        "Linked offline cache entry",
      );
      return true;
    },
  });
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(?:npm_config_|node_options$)/iu.test(name),
      ),
    ),
    npm_config_cache: npmCache,
    npm_config_userconfig: join(scratch, "recipient-user.npmrc"),
    npm_config_globalconfig: join(scratch, "recipient-global.npmrc"),
    npm_config_offline: "true",
    npm_config_ignore_scripts: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
  };
  const npmVersion = npmCommand(["--version"], { cwd: scratch, env }).trim();
  assert.equal(npmVersion, (release.runtimePolicy ?? nodeSupport).consumerNpm);
  const runner = windowsRunner(release.runtimePolicy ?? nodeSupport);
  const verified = {};
  for (const layout of ["root", "isolated"]) {
    const root = join(scratch, "recipient-" + layout);
    const install =
      layout === "root" ? root : join(root, "tooling", "markdown");
    const archives = join(install, "archives");
    mkdirSync(archives, { recursive: true });
    const copied = join(archives, archive.filename);
    writeFileSync(copied, archiveBytes, { flag: "wx" });
    writeFileSync(join(install, "package.json"), pkg, { flag: "wx" });
    writeFileSync(join(install, "package-lock.json"), lock, { flag: "wx" });
    npmCommand(
      [
        "ci",
        "--offline",
        "--ignore-scripts",
        "--omit=optional",
        "--no-audit",
        "--no-fund",
        "--engine-strict",
      ],
      { cwd: install, env },
    );
    assert.ok(readOwned(install, "package-lock.json").equals(lock));
    assert.ok(
      readOwned(install, "archives/" + archive.filename).equals(archiveBytes),
    );
    const installed = join(install, "node_modules", archive.package);
    verifyCoreTree(installed, archive, release);
    for (const companion of companions)
      assert.ok(
        !existsSync(join(install, "node_modules", companion)),
        "A core recipient installed a historical companion",
      );

    const runtimeEnv = Object.fromEntries(
      ["SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"]
        .filter((name) => process.env[name])
        .map((name) => [name, process.env[name]]),
    );
    const document = join(root, "sample.md");
    const before = "One sentence. Another sentence.\n";
    const after = "One sentence.\nAnother sentence.\n";
    writeFileSync(document, before, { flag: "wx" });
    const cli = join(installed, "src/cli.js");
    const current = releaseContract(release.version).backend === "first-party";
    const ran = (command, extra = []) =>
      native(
        process.execPath,
        [
          cli,
          command,
          "--root",
          root,
          ...(current ? ["--ndjson", "--request-id", "recipient"] : ["--json"]),
          ...extra,
          "--",
          "sample.md",
        ],
        {
          cwd: install,
          env: runtimeEnv,
          encoding: "buffer",
          timeout: 30_000,
          maxBuffer: 1_048_576,
        },
      );
    const formatted = ran("format", ["--write"]);
    assert.equal(readFileSync(document, "utf8"), after);
    const checked = ran("check");
    assert.equal(readFileSync(document, "utf8"), after);
    for (const [operation, emitted] of [
      ["format", formatted],
      ["check", checked],
    ]) {
      if (current) {
        // native() returns bytes only after a normal exit with status zero.
        const events = validateMarkdownStream(emitted, {
          status: 0,
          complete: true,
          requestId: "recipient",
          operation,
          files: ["sample.md"],
        });
        const opening = events[0];
        const final = events.at(-1);
        assert.deepEqual(opening.engine, release.engine);
        assert.equal(opening.engine.version, release.version);
        assert.equal(opening.completeRepositoryCheck, false);
        assert.deepEqual(
          events
            .filter((e) => e.type === "source")
            .map((e) => [e.path, e.sha256]),
          [["sample.md", hash(operation === "format" ? before : after)]],
        );
        assert.equal(
          final.type,
          operation === "format" ? "write-terminal" : "selection-terminal",
        );
        assert.equal(final.findingCount, "0");
        assert.equal(final.contractSatisfied, true);
        assert.deepEqual(
          events
            .filter((e) => e.type === "written")
            .map((e) => [e.path, e.sha256]),
          operation === "format" ? [["sample.md", hash(after)]] : [],
        );
      } else {
        const result = JSON.parse(emitted);
        assert.equal(result.exitCode, 0);
        assert.equal(result.package.version, release.version);
        assert.equal(result.engine.wasmSha256, release.wasm.engine.wasm.sha256);
        assert.equal(result.engine.glueSha256, release.wasm.engine.glue.sha256);
        assert.deepEqual(result.selection.files, ["sample.md"]);
      }
    }
    const prefix = "consumer-" + runner + "-" + layout;
    const bomPackage = recipientBomPackage(metadata);
    const needsReportingRoot = !metadata.name || !metadata.version;
    const manifestPath = join(install, "package.json");
    let nativeBom;
    try {
      if (needsReportingRoot)
        writeFileSync(manifestPath, JSON.stringify(bomPackage) + "\n");
      nativeBom = npmCommand(["sbom", "--sbom-format=cyclonedx"], {
        cwd: install,
        env,
      });
    } finally {
      if (needsReportingRoot) writeFileSync(manifestPath, pkg);
    }
    assert.ok(readOwned(install, "package.json").equals(pkg));
    assert.ok(readOwned(install, "package-lock.json").equals(lock));
    const bom = JSON.parse(nativeBom);
    const ref = bom.components
      .find(({ name }) => name === archive.package)
      ?.externalReferences.filter(({ type }) => type === "distribution");
    assert.equal(
      ref?.length,
      1,
      "Ambiguous Windows recipient archive reference",
    );
    if (ref[0].url === spec) ref[0].url = "file:" + copied;
    bindRecipientSbom(bom, release, "win32-x64", archives);
    verified[layout] = await verifyRecipientNpmSbom(
      bom,
      lock,
      archive,
      shippedMetadata,
    );
    const location = join(output, prefix + ".cdx.json");
    writeFileSync(location, JSON.stringify(bom, null, 2) + "\n", {
      flag: "wx",
    });
    validate(location, "v1_5");
    for (const [suffix, bytes] of [
      ["-native-sbom.cdx.json", nativeBom],
      ["-package-lock.json", lock],
      [current ? "-format.ndjson" : "-format.json", formatted],
      [current ? "-check.ndjson" : "-check.json", checked],
      [
        "-receipt.json",
        JSON.stringify(
          {
            schemaVersion: 1,
            layout,
            platform,
            source: release.source.head,
            lockSha256: consumerLockSha256,
            archiveSha256: archive.sha256,
            archiveIntegrity: archive.integrity,
            npm: npmVersion,
            node: process.version,
            lifecycleScripts: "disabled",
            formatAndCheck: "observed",
            ...(needsReportingRoot && {
              reportingRoot: {
                name: bomPackage.name,
                version: bomPackage.version,
              },
            }),
          },
          null,
          2,
        ) + "\n",
      ],
    ])
      writeFileSync(join(output, prefix + suffix), bytes, { flag: "wx" });
  }
  return verified;
}

/** Generate the archive family inventory alongside recipient npm resolutions. */
export async function qualifyDistributionSbom(
  directory,
  output,
  recipientDirectory,
  {
    wasmVerifierDirectory,
    wasmSyftExecutable,
    producerDirectory = process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY,
    expectedManifestSha256,
    sourcePackageOriginal,
    windowsLocal = false,
    consumerCache,
    consumerLockSha256,
    cyclonedxExecutable,
    version = readJson(new URL("../package.json", import.meta.url)).version,
  } = {},
) {
  const manifestBytes = regularBytes(
    join(directory, "release-manifest.json"),
    1_048_576,
  );
  const manifestSha256 = hash(manifestBytes);
  if (windowsLocal || expectedManifestSha256 !== undefined) {
    assert.match(expectedManifestSha256, /^[a-f0-9]{64}$/u);
    assert.equal(
      manifestSha256,
      expectedManifestSha256,
      "Unexpected release manifest SHA-256",
    );
  }
  const release = JSON.parse(manifestBytes);
  const contract = verifyReleaseManifestMembership(release, version);
  const coreOnly = contract.kind === "core-only";
  const firstParty = contract.backend === "first-party";
  if (firstParty) {
    verifyFirstPartyArchiveInventory(release, release.archives[0].files);
    assert.equal(
      wasmVerifierDirectory,
      undefined,
      "First-party coverage uses stock Syft",
    );
    assert.equal(
      wasmSyftExecutable,
      undefined,
      "First-party coverage rejects WASM verification inputs",
    );
  }
  if (windowsLocal) {
    assert.equal(
      platform,
      "win32-x64",
      "Windows recipient mode requires Windows x64",
    );
    assert.equal(
      coreOnly,
      true,
      "Windows local mode requires a core-only archive",
    );
    if (!firstParty)
      assert.ok(
        wasmSyftExecutable && !wasmVerifierDirectory,
        "Provide the pinned Windows WASM Syft executable",
      );
    assert.ok(
      consumerCache && consumerLockSha256,
      "Provide the admitted Windows consumer lock and its offline cache",
    );
  } else {
    assert.equal(
      wasmSyftExecutable,
      undefined,
      "Windows Syft requires explicit --windows-local",
    );
    if (coreOnly) {
      assert.equal(
        platform,
        "linux-x64",
        firstParty
          ? "Complete first-party distribution qualification runs on the approved Linux lane"
          : "Complete WASM distribution qualification runs on the approved Linux lane",
      );
      if (!firstParty)
        assert.ok(
          wasmVerifierDirectory,
          "Provide the pinned WASM verifier transport",
        );
    } else
      assert.equal(
        wasmVerifierDirectory,
        undefined,
        "Historical native coverage uses stock Syft",
      );
  }
  const wasm =
    contract.backend === "wasm"
      ? readWasmEvidence(directory, release)
      : undefined;
  let verifiers, sourceLock, sourceSbom, sourceMetadata;
  if (coreOnly) {
    assert.equal(
      release.source.clean,
      true,
      "Expected a clean core release source",
    );
    assert.match(release.source.head, /^[a-f0-9]{40}$/u);
    sourceLock = readOwned(directory, "build-package-lock.json");
    assert.equal(hash(sourceLock), release.source.lockSha256);
    sourceSbom = readDeclaredSourceSbom(directory, release);
    sourceMetadata = sourcePackage(directory, release, sourcePackageOriginal);
    if (wasm)
      verifiers = windowsLocal
        ? windowsVerifier(
            producerDirectory && resolve(producerDirectory),
            wasmSyftExecutable,
            wasm,
          )
        : admitWasmVerifierTransport(
            resolve(wasmVerifierDirectory),
            release.source.head,
          );
    if (wasm && !windowsLocal)
      for (const name of formatterTransport)
        assert.ok(
          verifiers.formatter[name].equals(wasm.originals[name]),
          "Transport differs from the exact release original: " + name,
        );
  }
  const policy = release.runtimePolicy ?? nodeSupport;
  const recipients = [windowsRunner(policy), ubuntuRunner(policy)];
  const layouts = ["root", "isolated"];
  const admittedRecipients = windowsLocal
    ? []
    : coreOnly
      ? readDistributionRecipientOrigins(recipientDirectory, {
          runners: recipients,
          platforms: nativeReleasePlatforms,
          release,
          manifestSha256,
          node: "v" + policy.reference,
          npm: policy.consumerNpm,
        })
      : recipients.flatMap((runner, index) =>
          layouts.map((layout) => ({
            runner,
            layout,
            platform: nativeReleasePlatforms[index],
            bomBytes: regularBytes(
              join(
                recipientDirectory,
                "recipient-" + runner,
                layout + "-sbom.cdx.json",
              ),
            ),
          })),
        );
  mkdirSync(output);
  const scratch = mkdtempSync(join(tmpdir(), "markdown-quality-distribution-"));
  try {
    const acquired = acquireTools(
      scratch,
      verifiers?.syft,
      cyclonedxExecutable,
    );
    if (verifiers) {
      const { extractor, extractorBytes, extractorPin } = verifiers;
      const bytes = extractorBytes ?? regularBytes(extractor, 8_000_000);
      assert.equal(
        hash(bytes),
        extractorPin.sha256,
        "Rust extractor identity mismatch",
      );
      const executable = join(scratch, extractorPin.file);
      writeFileSync(executable, bytes, { flag: "wx", mode: 0o755 });
      acquired.rustAuditInfo = {
        executable,
        version: extractorPin.version,
        executableSha256: extractorPin.sha256,
        pin: {
          platform,
          ...(extractorPin.target && { target: extractorPin.target }),
        },
      };
    }
    const validate = (path, version = "v1_7") =>
      native(acquired.cyclonedx.executable, [
        "validate",
        "--input-file",
        path,
        "--input-version",
        version,
        "--fail-on-errors",
      ]);
    const inputs = [];
    const coverage = [];
    let coreBytes, sourceGraph, shippedMetadata;
    for (const archive of release.archives) {
      assert.equal(
        archive.filename,
        archive.package.slice(1).replace("/", "-") +
          "-" +
          archive.version +
          ".tgz",
      );
      const bytes = regularBytes(join(directory, archive.filename), 20_000_000);
      verifyArchiveBytes(bytes, archive);
      const tarball = join(scratch, archive.filename);
      writeFileSync(tarball, bytes, { flag: "wx" });
      if (archive.name === "core") coreBytes = bytes;
      const extracted = join(scratch, `package-${archive.name}`);
      await pacote.extract(tarball, extracted, {
        ignoreScripts: true,
        cache: join(scratch, "npm-cache"),
      });
      const inventory =
        archive.name === "core"
          ? verifyCoreTree(extracted, archive, release)
          : verifyExtractedArchive(extracted, archive);
      if (archive.name === "core" && coreOnly) {
        shippedMetadata = JSON.parse(readOwned(extracted, "package.json"));
        try {
          sourceGraph = {
            complete: true,
            ...(await verifyArchivedSourceNpmSbom(
              sourceSbom,
              sourceLock,
              sourceMetadata,
              shippedMetadata,
            )),
          };
        } catch (error) {
          if (!windowsLocal || error.code !== "ERR_ASSERTION") throw error;
          sourceGraph = {
            complete: false,
            reason: error.message.split("\n")[0],
          };
        }
      }
      const raw = join(scratch, `${archive.name}-native.cdx.json`);
      native(
        acquired.syft.executable,
        [
          "scan",
          `dir:${extracted}`,
          ...(archive.name === "core"
            ? [
                "--select-catalogers",
                wasm
                  ? "+javascript-package-cataloger,+cargo-auditable-binary-cataloger"
                  : "+javascript-package-cataloger",
              ]
            : []),
          "--source-name",
          archive.package,
          "--source-version",
          release.version,
          "-o",
          `cyclonedx-json@1.7=${raw}`,
        ],
        { env: { ...process.env, SYFT_CHECK_FOR_APP_UPDATE: "false" } },
      );
      validate(raw);
      let bom = readJson(raw);
      if (archive.name === "core") {
        if (wasm) {
          const observed = native(
            acquired.rustAuditInfo.executable,
            [
              join(extracted, "assets/wasm/snapper_bg.wasm"),
              "16000000",
              "8388608",
            ],
            { encoding: "buffer", maxBuffer: 8_388_608 },
          );
          assert.ok(
            observed.equals(wasm.auditOriginal),
            "Recipient Rust inventory differs from the original audit bytes",
          );
          writeFileSync(
            join(output, "recipient-rust-audit.json.gz"),
            gzipSync(observed),
            { flag: "wx" },
          );
        }
        bom = bindCoreSbom(bom, {
          archive,
          inventory,
          wasm,
          engine: firstParty ? release.engine : undefined,
        });
        coverage.push({
          package: "core",
          bundledPackages: inventory?.packages.length ?? 0,
          ...(firstParty && { sourceSha256: release.engine.sourceSha256 }),
          ...(wasm && {
            runtimeCrates: wasm.embedded.packages.filter(
              ({ kind }) => kind !== "build",
            ).length,
            moduleSha256: wasm.manifest.engine.wasm.sha256,
            glueSha256: wasm.manifest.engine.glue.sha256,
          }),
          ...(inventory && {
            bundleInventorySha256: hash(
              readFileSync(join(extracted, bundleInventoryPath)),
            ),
          }),
        });
      } else {
        // Use only the native binary catalog for native coverage; package metadata
        // is supplied from the admitted npm archive below, not guessed by Syft.
        const embedded = readJson(
          join(extracted, "embedded-dependencies.json"),
        );
        bom = bindNativeSbom(bom, {
          archive,
          native: release.native,
          embedded,
          inventory: readJson(join(extracted, "component-inventory.json")),
          build: readJson(join(extracted, "build-evidence.json")),
        });
        coverage.push({
          platform: archive.name,
          runtimeCrates: embedded.packages.filter(
            (component) => component.kind !== "build",
          ).length,
          executableSha256: release.native.platforms[archive.name].sha256,
        });
      }
      const path = join(output, `${archive.name}-distribution.cdx.json`);
      const encoded = JSON.stringify(bom, null, 2) + "\n";
      // An unhandled absolute source path is a coverage/privacy defect, not
      // permission to strip arbitrary fields from scanner output.
      for (const privatePath of [scratch, homedir()]) {
        const posix = privatePath.replaceAll("\\", "/");
        for (const representation of [
          posix,
          posix.replace(
            /^([A-Za-z]):/u,
            (_, drive) => `/${drive.toLowerCase()}`,
          ),
          JSON.stringify(privatePath).slice(1, -1),
        ])
          assert.ok(
            !encoded.includes(representation),
            "Unmapped private path in distribution SBOM",
          );
      }
      writeFileSync(path, encoded, { flag: "wx" });
      validate(path);
      inputs.push(path);
    }
    const merged = join(output, "distribution-sbom.cdx.json");
    native(acquired.cyclonedx.executable, [
      "merge",
      "--input-files",
      ...inputs,
      "--output-file",
      merged,
      "--output-format",
      "json",
      "--output-version",
      "v1_7",
      "--hierarchical",
      "--group",
      "Hadden-Industries",
      "--name",
      "markdown-quality-distribution",
      "--version",
      release.version,
    ]);
    const composition = readJson(merged);
    const originals = inputs.map((path) => readJson(path));
    if (firstParty)
      reconcileFirstPartySboms(
        originals[0],
        composition,
        release.archives[0],
        release.engine,
      );
    else reconcileMergedSbom(composition, originals);
    const validation = validate(merged);
    writeFileSync(join(output, "cyclonedx-validation.txt"), validation, {
      flag: "wx",
    });
    const recipientGraphs = {};
    if (windowsLocal) {
      recipientGraphs[recipients[0]] = await qualifyWindowsRecipients({
        recipientDirectory,
        output,
        scratch,
        release,
        archive: release.archives[0],
        archiveBytes: coreBytes,
        shippedMetadata,
        consumerCache,
        consumerLockSha256,
        validate,
      });
    } else
      for (const {
        runner,
        layout,
        platform,
        bomBytes,
        lockBytes,
        original,
        originSha256,
      } of admittedRecipients) {
        const prefix = "consumer-" + runner + "-" + layout;
        const copied = join(output, prefix + ".cdx.json");
        const bom = JSON.parse(bomBytes);
        verifyRecipientSbom(bom, release, platform);
        if (coreOnly) {
          recipientGraphs[runner] ??= {};
          recipientGraphs[runner][layout] = {
            ...(await verifyRecipientNpmSbom(
              bom,
              lockBytes,
              release.archives[0],
              shippedMetadata,
            )),
            originSha256,
          };
          writeFileSync(
            join(output, prefix + "-package-lock.json"),
            lockBytes,
            { flag: "wx" },
          );
          writeFileSync(join(output, prefix + "-installation.json"), original, {
            flag: "wx",
          });
        }
        writeFileSync(copied, bomBytes, { flag: "wx" });
        validate(copied, "v1_5");
      }
    const payloads = readdirSync(output)
      .sort()
      .map((name) => ({
        name,
        sha256: hash(readFileSync(join(output, name))),
      }));
    const evidence = {
      schemaVersion: contract.manifestSchemaVersion,
      source: release.source.head,
      version: release.version,
      manifestSha256,
      ...(coreOnly && {
        releaseQualification: windowsLocal ? "incomplete" : "complete",
        sourceNpmGraph: { sha256: release.sbom.sha256, ...sourceGraph },
        recipientNpmGraphs: recipientGraphs,
        recipientCoverage: {
          required: recipients,
          verified: windowsLocal ? recipients.slice(0, 1) : recipients,
          missing: windowsLocal ? recipients.slice(1) : [],
        },
        ...(verifiers?.sha256 && { verifierTransportSha256: verifiers.sha256 }),
      }),
      coverage,
      tools: Object.fromEntries(
        Object.entries(acquired).map(([name, tool]) => [
          name,
          {
            ...(tool.pin ?? tools[name]),
            version: tool.version,
            executableSha256: tool.executableSha256,
          },
        ]),
      ),
      payloads,
      scope: firstParty
        ? "The distribution binds the shipped JavaScript engine. Recipient inventories describe the exact installed core and production lock on both supported platforms."
        : "Distribution inventories describe shipped archives and embedded runtime crates. Separate consumer SBOMs describe one observed lock resolution per tested layout/platform. Host OS libraries and future semver resolutions are outside those inventories.",
    };
    writeFileSync(
      join(
        output,
        windowsLocal
          ? "windows-distribution-evidence.json"
          : "distribution-evidence.json",
      ),
      JSON.stringify(evidence, null, 2) + "\n",
      { flag: "wx" },
    );
    return evidence;
  } finally {
    // mkdtemp owns this exact disposable tree; no caller-provided deletion target.
    assert.ok(
      scratch.startsWith(join(tmpdir(), "markdown-quality-distribution-")),
    );
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values, positionals } = parseArgs({
    options: {
      "windows-local": { type: "boolean" },
      "manifest-sha256": { type: "string" },
      "expected-version": { type: "string" },
      "source-package-original": { type: "string" },
      "consumer-lock-sha256": { type: "string" },
      "consumer-cache": { type: "string" },
      "cyclonedx-executable": { type: "string" },
    },
    allowPositionals: true,
  });
  const local = values["windows-local"] === true;
  assert.ok(
    local
      ? [3, 4].includes(positionals.length)
      : [2, 3, 4].includes(positionals.length),
    "Usage: qualify-distribution-sbom.js ARCHIVES OUTPUT [RECIPIENT_DIRECTORY] [WASM_VERIFIER_DIRECTORY] [--expected-version VERSION]; Windows local takes --windows-local ARCHIVES OUTPUT CONSUMER_DIRECTORY [WASM_SYFT_EXECUTABLE] and explicit manifest, lock and cache pins.",
  );
  const [archives, output, recipients = "recipient-security", verifier] =
    positionals;
  const evidence = await qualifyDistributionSbom(
    resolve(archives),
    resolve(output),
    resolve(recipients),
    {
      windowsLocal: local,
      version: values["expected-version"],
      sourcePackageOriginal: values["source-package-original"],
      wasmVerifierDirectory: local ? undefined : verifier,
      wasmSyftExecutable: local ? verifier : undefined,
      expectedManifestSha256: values["manifest-sha256"],
      consumerLockSha256: values["consumer-lock-sha256"],
      consumerCache:
        values["consumer-cache"] && resolve(values["consumer-cache"]),
      cyclonedxExecutable:
        values["cyclonedx-executable"] &&
        resolve(values["cyclonedx-executable"]),
    },
  );
  reportCiResult("Distribution SBOM qualification", {
    Status: local ? "incomplete (Ubuntu recipient evidence absent)" : "passed",
    Source: evidence.source,
    Version: evidence.version,
    "Retained evidence files": evidence.payloads.length,
    "Manifest SHA256": evidence.manifestSha256,
  });
}
