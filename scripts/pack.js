// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import {
  mkdtempSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { native, producerNpmCommand, producerToolchain } from "./commands.js";
import { digest, metadata } from "../src/contracts.js";
import { nodeSupport, candidateJobNames } from "./node-matrix.js";
import { stageCore } from "./core-package-stage.js";
import { verifyBundledShipment } from "./bundled-dependencies.js";
import { checkGeneratedSchemas } from "./generate-schemas.js";
import { checkPackageVersions } from "./project-package-version.js";
import { git, readOwned } from "./dependency-graph.js";
import { repositoryPython } from "./python-target.js";
import {
  archiveDigests,
  releaseBytes,
  verifyArchiveBytes,
} from "./release-bytes.js";
import {
  releaseContract,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
const root = fileURLToPath(new URL("../", import.meta.url));

/** Reopen the private producer evidence before making its originals release assets. */
export function wasmBuildEvidence(directory, manifest) {
  if (!directory)
    throw new Error(
      "Provide MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY for the core-only producer",
    );
  const path = resolve(directory);
  const evidence = readOwned(path, "build-evidence.json");
  const build = JSON.parse(evidence);
  const paths = {
    "snapper-wasm-build.json": "scripts/snapper-wasm-build.json",
    "native-build.json": "assets/native-build.json",
    "snapper-wasm-syft.json": "scripts/snapper-wasm-syft.json",
    "snapper-wasm.patch": "scripts/snapper-wasm.patch",
    "snapper-wasm-bindings.mjs": "test/snapper-wasm-bindings.mjs",
    "build-wasm.py": "scripts/build-wasm.py",
    "wasm_build_support.py": "scripts/wasm_build_support.py",
  };
  const inputs = Object.fromEntries(
    Object.entries(paths).map(([name, path]) => [name, readOwned(root, path)]),
  );
  const inputDigests = Object.fromEntries(
    Object.entries(inputs).map(([name, bytes]) => [name, digest(bytes)]),
  );
  const pins = JSON.parse(inputs["snapper-wasm-build.json"]);
  const upstream = JSON.parse(inputs["native-build.json"]);
  const verifier = JSON.parse(inputs["snapper-wasm-syft.json"]);
  const { engine, source, snapperVersion } = manifest;
  const expectedBuild = {
    sourceCommit: upstream.sourceCommit,
    cargoLockSha256: upstream.lockSha256,
    rustVersion: upstream.rust,
    rustCommit: upstream.rustSourceCommit,
    wasmBindgenVersion: pins.wasmBindgen.version,
    cargoAuditableVersion: pins.cargoAuditable.version,
    profile: pins.profile,
    cargoFeatures: pins.features,
  };
  const { imports, exports, memory, auditableSectionSha256 } = engine;
  if (
    build.qualifiedArtifacts !== true ||
    build.sbomChainPassed !== true ||
    !isDeepStrictEqual(build.producerInputs, inputDigests) ||
    pins.patchSha256 !== inputDigests["snapper-wasm.patch"] ||
    engine.patchSha256 !== pins.patchSha256 ||
    manifest.schemaVersion !== 3 ||
    engine.backend !== "wasm" ||
    engine.version !== snapperVersion ||
    source.tag !== `v${snapperVersion}` ||
    source.commit !== expectedBuild.sourceCommit ||
    pins.sourceArchive.url !==
      `${source.repository.replace("github.com", "codeload.github.com")}/tar.gz/${source.commit}` ||
    !isDeepStrictEqual(engine.build, expectedBuild) ||
    build.cargoManifestSha256 !== upstream.manifestSha256 ||
    build.cargoLockSha256 !== upstream.lockSha256 ||
    build.target !== pins.target ||
    build.profile !== pins.profile ||
    !isDeepStrictEqual(build.features, pins.features) ||
    build.tools.syftWasm !== verifier.executables["win32-x64"].sha256 ||
    build.reproducibility?.mode !== "qualified" ||
    build.reproducibility.matched !== true ||
    build.reproducibility?.workDirectory !== pins.canonicalWorkDirectory ||
    !isDeepStrictEqual(
      build.reproducibility.observed,
      pins.reproducibleOutputs,
    ) ||
    build.sourceCommit !== source.commit ||
    build.snapperVersion !== snapperVersion ||
    build.target !== engine.target ||
    !isDeepStrictEqual(build.module, {
      imports,
      exports,
      memory,
      auditableSectionSha256,
    }) ||
    memory.maximumPages * 65_536 !== pins.maxMemoryBytes ||
    !isDeepStrictEqual(build.files.module, engine.wasm) ||
    !isDeepStrictEqual(build.files.glue, engine.glue) ||
    !isDeepStrictEqual(
      build.files.compactRustNotices,
      engine.notices["THIRD_PARTY_RUST_NOTICES.txt"],
    ) ||
    !isDeepStrictEqual(
      build.noticeOriginals["LICENSE.snapper"],
      engine.notices["LICENSE.snapper"],
    )
  )
    throw new Error("WASM producer originals differ from the staged engine");
  for (const [role, pin] of Object.entries({
    snapper: pins.sourceArchive,
    rustChannel: pins.rustChannel,
    wasmBindgen: pins.wasmBindgen,
    cargoAuditable: upstream.tools["win32-x64"]["cargo-auditable"],
  })) {
    const matches = build.originals.filter(
      (original) => original.role === role,
    );
    if (
      matches.length !== 1 ||
      matches[0].sha256 !== pin.sha256 ||
      matches[0].url !== pin.url
    )
      throw new Error(`WASM producer original input mismatch: ${role}`);
  }
  const originals = { "wasm-build-evidence.json": evidence };
  for (const [asset, name, record] of [
    [
      "wasm-embedded-components.json",
      "embedded-components.json",
      build.files.componentRecords,
    ],
    [
      "wasm-embedded-rust-audit.json.gz",
      "logs/rust-audit-final.stdout",
      build.files.rustAudit,
    ],
    [
      "wasm-cargo-notices.json.gz",
      "notice-originals/cargo-notices.json",
      build.noticeOriginals["cargo-notices.json"],
    ],
    [
      "wasm-COPYRIGHT-library.html",
      "notice-originals/COPYRIGHT-library.html",
      build.noticeOriginals["COPYRIGHT-library.html"],
    ],
  ]) {
    const bytes = readOwned(path, name);
    if (bytes.length !== record?.bytes || digest(bytes) !== record.sha256)
      throw new Error(`WASM producer original identity mismatch: ${name}`);
    originals[asset] = asset.endsWith(".gz") ? gzipSync(bytes) : bytes;
  }
  return originals;
}

function normalizedSourceSbom(sbom) {
  const graph = structuredClone(sbom);
  // npm issues a new CycloneDX document identity for every observation.
  delete graph.serialNumber;
  delete graph.metadata.timestamp;
  return graph;
}

/** A retry either accepts every original file or refuses the entire generation. */
function reopenPack(output, proposed, sourceSbom) {
  try {
    if (!lstatSync(output).isDirectory() || realpathSync(output) !== output)
      throw new Error("Expected a real output directory");
    verifyReleaseManifestMembership(proposed, proposed.version);
    const originals = proposed.wasmEvidence ?? {};
    for (const archive of proposed.archives)
      if (
        archive.filename !==
        `${archive.package.slice(1).replace("/", "-")}-${proposed.version}.tgz`
      )
        throw new Error("Unexpected producer archive filename");
    if (
      proposed.sbom.filename !== "source-sbom.cdx.json" ||
      Object.keys(originals).some(
        (name) => !/^wasm-[A-Za-z0-9._-]+$/u.test(name),
      )
    )
      throw new Error("Unexpected producer report filename");
    const expectedNames = [
      ...proposed.archives.map(({ filename }) => filename),
      "release-manifest.json",
      proposed.sbom.filename,
      "build-package-lock.json",
      ...Object.keys(originals),
    ].sort();
    if (!isDeepStrictEqual(readdirSync(output).sort(), expectedNames))
      throw new Error("Archive directory has incomplete or unrelated files");
    const read = (name) => releaseBytes(join(output, name), 20_000_000);
    const inventory = JSON.parse(read("release-manifest.json"));
    const { sbom, ...identity } = inventory;
    const { sbom: freshSbom, ...requested } = proposed;
    if (!isDeepStrictEqual(identity, requested))
      throw new Error("Retained manifest belongs to different producer inputs");
    for (const archive of proposed.archives)
      verifyArchiveBytes(read(archive.filename), archive);
    for (const [member, sha256] of Object.entries({
      "build-package-lock.json": proposed.source.lockSha256,
      ...originals,
    }))
      if (digest(read(member)) !== sha256)
        throw new Error(`Retained producer original differs: ${member}`);
    const original = read(freshSbom.filename);
    if (
      !isDeepStrictEqual(sbom, { ...freshSbom, sha256: digest(original) }) ||
      !isDeepStrictEqual(
        normalizedSourceSbom(JSON.parse(original)),
        normalizedSourceSbom(sourceSbom),
      )
    )
      throw new Error(
        "Retained source SBOM differs from its manifest or lock graph",
      );
    return inventory;
  } catch (cause) {
    throw new Error(`Refusing existing release output: ${cause.message}`, {
      cause,
    });
  }
}

/** Rotate only repository-owned generations. Retained ZIPs sit outside the active cache. */
function advanceQualificationCache(output, generation, proposed, sourceSbom) {
  const parent = dirname(output);
  const gate = join(parent, `${basename(output)}.advance`);
  mkdirSync(gate);
  const parked = join(gate, "original");
  const readback = join(gate, "readback");
  try {
    if (!lstatSync(output, { throwIfNoEntry: false })) {
      renameSync(generation, output);
      return proposed;
    }
    if (!lstatSync(output).isDirectory() || realpathSync(output) !== output)
      throw new Error("Expected a real qualification cache directory");
    const manifestName = "release-manifest.json";
    const original = releaseBytes(join(output, manifestName), 20_000_000);
    const previous = JSON.parse(original);
    const { head, tree, lockSha256 } = previous.source;
    if (head === proposed.source.head)
      return reopenPack(output, proposed, sourceSbom);
    if (
      previous.source.clean !== true ||
      previous.registry !== "not-published" ||
      previous.promotion ||
      !/^[a-f0-9]{40}$/u.test(head) ||
      git(root, ["rev-parse", "--verify", `${head}^{tree}`]).trim() !== tree ||
      digest(git(root, ["show", `${head}:package.json`], true)) !==
        previous.sourcePackageDigest ||
      digest(git(root, ["show", `${head}:package-lock.json`], true)) !==
        lockSha256
    )
      throw new Error(
        "Retained cache did not come from a known repository revision",
      );
    const graph = JSON.parse(
      releaseBytes(join(output, "source-sbom.cdx.json"), 20_000_000),
    );
    reopenPack(output, previous, graph);
    const files = readdirSync(output);
    const history = mkdtempSync(join(parent, ".markdown-quality-retained-"));
    const archive = join(history, `${head}.zip`);
    const python = repositoryPython(root);
    mkdirSync(readback);
    for (const [command, source, target] of [
      ["pack-artifact.py", output, archive],
      ["extract-artifact.py", archive, readback],
    ])
      native(python, [
        "-I",
        "-B",
        join(root, "scripts", command),
        source,
        target,
        "64000000",
      ]);
    reopenPack(readback, previous, graph);
    if (
      !releaseBytes(join(readback, manifestName), 20_000_000).equals(original)
    )
      throw new Error(
        "Retained cache ZIP differs from the original generation",
      );
    renameSync(output, parked);
    try {
      reopenPack(parked, previous, graph);
      if (
        !releaseBytes(join(parked, manifestName), 20_000_000).equals(original)
      )
        throw new Error("Qualification cache changed before rotation");
      renameSync(generation, output);
    } catch (error) {
      if (!lstatSync(output, { throwIfNoEntry: false }))
        renameSync(parked, output);
      throw error;
    }
    for (const name of files) unlinkSync(join(parked, name));
    rmdirSync(parked);
    return proposed;
  } finally {
    if (
      lstatSync(readback, { throwIfNoEntry: false }) &&
      realpathSync(readback) === readback
    )
      rmSync(readback, { recursive: true });
    if (!readdirSync(gate).length) rmdirSync(gate);
  }
}

export function packRelease(
  output,
  qualificationMatrix,
  {
    wasmBuildDirectory = process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY,
    advanceCache = false,
  } = {},
) {
  const contract = releaseContract(metadata.version);
  if (contract.kind === "native")
    throw new Error(
      "Run the native producer from the historical release source revision.",
    );
  const toolManifest = readFileSync(join(root, "assets/tool-manifest.json"));
  const manifest = JSON.parse(toolManifest);
  const wasmOriginals = wasmBuildEvidence(wasmBuildDirectory, manifest);
  checkPackageVersions();
  checkGeneratedSchemas();
  checkWindowsJob();
  if (qualificationMatrix) candidateJobNames(qualificationMatrix);
  if (
    digest(readFileSync(join(root, "LICENSE"))) !==
    "8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef"
  )
    throw new Error("Original license identity changed");
  output = resolve(output);
  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  if (realpathSync(parent) !== parent)
    throw new Error("Release output requires a real parent directory");
  const stage = mkdtempSync(
    join(realpathSync(tmpdir()), "markdown-quality-pack-"),
  );
  let generation;
  try {
    const core = join(stage, "core");
    const { sourceIdentity, metadata: stagedMetadata } = stageCore(root, core);
    if (
      sourceIdentity.clean !== true ||
      !/^[a-f0-9]{40}$/u.test(sourceIdentity.head) ||
      !/^[a-f0-9]{40}$/u.test(sourceIdentity.tree)
    )
      throw new Error("A core-only release requires a clean source revision");
    // A sibling generation can be published by one rename on the target volume.
    generation = mkdtempSync(join(parent, ".markdown-quality-release-"));
    const response = JSON.parse(
      producerNpmCommand(
        [
          "pack",
          "--ignore-scripts",
          "--json",
          "--pack-destination",
          generation,
        ],
        { cwd: core },
      ),
    );
    const records = Array.isArray(response)
      ? response
      : Object.values(response);
    if (
      records.length !== 1 ||
      typeof records[0]?.filename !== "string" ||
      !Array.isArray(records[0]?.files)
    )
      throw new Error("Unexpected npm pack response");
    const [pack] = records;
    verifyBundledShipment(
      core,
      pack.files,
      stagedMetadata,
      sourceIdentity.lockSha256,
    );
    const tarball = readOwned(generation, pack.filename);
    const archives = [
      {
        name: "core",
        package: pack.name,
        version: pack.version,
        filename: pack.filename,
        ...archiveDigests(tarball),
        executableMode: null,
        files: pack.files.map((file) => ({
          path: file.path,
          size: file.size,
          sha256: digest(readFileSync(join(core, file.path))),
        })),
      },
    ];
    const sbom = JSON.parse(
      producerNpmCommand(
        [
          "sbom",
          "--sbom-format",
          "cyclonedx",
          "--package-lock-only",
          "--omit=dev",
        ],
        { cwd: root },
      ),
    );
    const sbomBytes = JSON.stringify(sbom, null, 2) + "\n";
    writeFileSync(join(generation, "source-sbom.cdx.json"), sbomBytes, {
      flag: "wx",
    });
    const producerLock = readFileSync(join(root, "package-lock.json"));
    if (digest(producerLock) !== sourceIdentity.lockSha256)
      throw new Error("Producer lock changed during packing");
    // Both fresh and promoted candidates audit this graph, never a later controller's graph.
    writeFileSync(join(generation, "build-package-lock.json"), producerLock, {
      flag: "wx",
    });
    for (const [name, bytes] of Object.entries(wasmOriginals))
      writeFileSync(join(generation, name), bytes, { flag: "wx" });
    const inventory = {
      schemaVersion: contract.manifestSchemaVersion,
      version: metadata.version,
      ...(qualificationMatrix
        ? { runtimePolicy: nodeSupport, qualificationMatrix }
        : {}),
      sourcePackageDigest: digest(readFileSync(join(root, "package.json"))),
      source: {
        ...sourceIdentity,
      },
      build: {
        node: native(producerToolchain().executable, ["--version"]).trim(),
        npm: producerNpmCommand(["--version"]).trim(),
        platform: process.platform,
        arch: process.arch,
        lifecycleScripts: "disabled",
        attestation: "not-issued",
      },
      sbom: {
        filename: "source-sbom.cdx.json",
        sha256: digest(Buffer.from(sbomBytes)),
        format: sbom.bomFormat,
        specVersion: sbom.specVersion,
        coverage:
          "source npm lock graph; compiled formatter coverage is recorded separately",
      },
      wasm: manifest,
      toolManifestSha256: digest(toolManifest),
      wasmEvidence: Object.fromEntries(
        Object.entries(wasmOriginals).map(([name, bytes]) => [
          name,
          digest(bytes),
        ]),
      ),
      archives,
      registry: "not-published",
    };
    verifyReleaseManifestMembership(inventory, metadata.version);
    writeFileSync(
      join(generation, "release-manifest.json"),
      JSON.stringify(inventory, null, 2) + "\n",
      { flag: "wx" },
    );
    if (advanceCache)
      return advanceQualificationCache(output, generation, inventory, sbom);
    if (!lstatSync(output, { throwIfNoEntry: false })) {
      try {
        renameSync(generation, output);
        generation = undefined;
        return inventory;
      } catch (error) {
        // A concurrent producer can win the publication. Its complete original
        // still has to match this invocation's inputs and freshly packed graph.
        if (!lstatSync(output, { throwIfNoEntry: false })) throw error;
      }
    }
    return reopenPack(output, inventory, sbom);
  } finally {
    if (
      generation &&
      lstatSync(generation, { throwIfNoEntry: false }) &&
      realpathSync(generation) === generation
    )
      rmSync(generation, { recursive: true, force: true });
    if (realpathSync(stage) === stage)
      rmSync(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3)
    throw new Error("Usage: node scripts/pack.js OUTPUT_DIRECTORY");
  process.stdout.write(JSON.stringify(packRelease(process.argv[2])) + "\n");
}

import { checkWindowsJob } from "./generate-windows-job.js";
