// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import {
  mkdtempSync,
  mkdirSync,
  cpSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { native, producerNpmCommand, producerToolchain } from "./commands.js";
import { digest, metadata } from "../src/contracts.js";
import { nodeSupport, candidateJobNames } from "./node-matrix.js";
import { stageCore } from "./core-package-stage.js";
import { verifyBundledShipment } from "./bundled-dependencies.js";
import { checkGeneratedSchemas } from "./generate-schemas.js";
import { checkPackageVersions } from "./project-package-version.js";
import { readOwned } from "./dependency-graph.js";
import {
  releaseContract,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
const root = fileURLToPath(new URL("../", import.meta.url));

/** Reopen the private producer evidence before making its originals release assets. */
function wasmBuildEvidence(directory, manifest) {
  if (!directory)
    throw new Error(
      "Provide MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY for the core-only producer",
    );
  const path = resolve(directory);
  const evidence = readOwned(path, "build-evidence.json");
  const build = JSON.parse(evidence);
  const recipe = readOwned(root, "scripts/snapper-wasm-build.json");
  const pins = JSON.parse(recipe);
  const { engine, source, snapperVersion } = manifest;
  if (
    build.qualifiedArtifacts !== true ||
    build.sbomChainPassed !== true ||
    build.producerInputs["snapper-wasm-build.json"] !== digest(recipe) ||
    build.reproducibility?.workDirectory !== pins.canonicalWorkDirectory ||
    !isDeepStrictEqual(
      build.reproducibility.observed,
      pins.reproducibleOutputs,
    ) ||
    build.sourceCommit !== source.commit ||
    build.snapperVersion !== snapperVersion ||
    build.target !== engine.target ||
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

export function packRelease(
  output,
  qualificationMatrix,
  {
    wasmBuildDirectory = process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY,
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
  mkdirSync(output, { recursive: true });
  const stage = mkdtempSync(join(tmpdir(), "markdown-quality-pack-"));
  try {
    const core = join(stage, "core");
    const { sourceIdentity, metadata: stagedMetadata } = stageCore(root, core);
    if (
      sourceIdentity.clean !== true ||
      !/^[a-f0-9]{40}$/u.test(sourceIdentity.head) ||
      !/^[a-f0-9]{40}$/u.test(sourceIdentity.tree)
    )
      throw new Error("A core-only release requires a clean source revision");
    const response = JSON.parse(
      producerNpmCommand(
        ["pack", "--ignore-scripts", "--json", "--pack-destination", output],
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
    const tarball = readFileSync(join(output, pack.filename));
    const archives = [
      {
        name: "core",
        package: pack.name,
        version: pack.version,
        filename: pack.filename,
        sha256: digest(tarball),
        integrity:
          "sha512-" + createHash("sha512").update(tarball).digest("base64"),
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
    writeFileSync(join(output, "source-sbom.cdx.json"), sbomBytes);
    const producerLock = readFileSync(join(root, "package-lock.json"));
    if (digest(producerLock) !== sourceIdentity.lockSha256)
      throw new Error("Producer lock changed during packing");
    // Both fresh and promoted candidates audit this graph, never a later controller's graph.
    writeFileSync(join(output, "build-package-lock.json"), producerLock);
    for (const [name, bytes] of Object.entries(wasmOriginals))
      writeFileSync(join(output, name), bytes, { flag: "wx" });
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
      join(output, "release-manifest.json"),
      JSON.stringify(inventory, null, 2) + "\n",
    );
    return inventory;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3)
    throw new Error("Usage: node scripts/pack.js OUTPUT_DIRECTORY");
  process.stdout.write(JSON.stringify(packRelease(process.argv[2])) + "\n");
}

import { checkWindowsJob } from "./generate-windows-job.js";
