// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hash, releaseBytes, verifyArchiveBytes } from "./release-bytes.js";
import {
  releaseVersion,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { readComparisonCorePackage } from "./comparison-consumer-lock.js";
import { corePackage } from "./release-identity.js";

const supplemental = new Set([
  "package.json",
  "README.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
  "LICENSE",
  "NOTICE",
  "THIRD-PARTY-NOTICES.md",
  "LICENSES/MIT-universal-ontology.txt",
  "assets/node-support.json",
  "assets/source-identity.json",
  "assets/wasm/LICENSE.snapper",
  "assets/wasm/THIRD_PARTY_RUST_NOTICES.txt",
  "src/qualification-evidence.js",
]);
const contractFields = [
  "type",
  "main",
  "module",
  "browser",
  "exports",
  "imports",
  "bin",
  "engines",
  "os",
  "cpu",
  "libc",
  "types",
  "typings",
  "typesVersions",
  "sideEffects",
];

/** Match shipped code and its public loading contract across package versions. */
export function packagedImplementation(archive, metadata) {
  return {
    packageContract: Object.fromEntries(
      contractFields
        .filter((name) => Object.hasOwn(metadata, name))
        .map((name) => [name, metadata[name]]),
    ),
    files: Object.fromEntries(
      archive.files
        .filter(
          ({ path }) =>
            !supplemental.has(path) &&
            !(path.startsWith("docs/") && path.endsWith(".md")),
        )
        .map(({ path, sha256 }) => [path, sha256])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  };
}

export function retainedPerformanceComparison(archive, metadata) {
  assert.equal(archive.package, metadata.name);
  assert.equal(archive.version, metadata.version);
  // json-identity-contract: bytes; owner: performance reuse; reason: Property order in export and import conditions determines Node resolution.
  const implementation = JSON.stringify(
    packagedImplementation(archive, metadata),
  );
  const records = JSON.parse(
    readFileSync(
      new URL("./retained-performance-comparisons.json", import.meta.url),
      "utf8",
    ),
  );
  return records.find((record) => {
    // json-identity-contract: bytes; owner: performance reuse; reason: Compare the retained implementation in the same resolution order.
    return JSON.stringify(record.implementation) === implementation;
  })?.evidence;
}

/** Resolve reuse from the actual qualified tarball, independently of any lane claim. */
export function retainedArchivePerformance(directory, core) {
  assert.equal(core.package, corePackage);
  const filename = `${corePackage.slice(1).replace("/", "-")}-${releaseVersion(core.version)}.tgz`;
  assert.equal(core.filename, filename);
  const path = join(directory, filename);
  verifyArchiveBytes(releaseBytes(path, 20_000_000), core);
  const { value, bytes } = readComparisonCorePackage(core, path);
  return { bytes, comparison: retainedPerformanceComparison(core, value) };
}

export function verifyRetainedPerformanceWaiver(waiver, archive) {
  assert.deepEqual(Object.keys(waiver).sort(), [
    "candidateCommit",
    "candidateManifestSha256",
    "comparison",
    "kind",
    "packageJson",
    "rationale",
    "schemaVersion",
  ]);
  assert.ok(
    typeof waiver.rationale === "string" &&
      waiver.rationale.trim().length >= 20,
    "Performance reuse requires a meaningful owner rationale",
  );
  assert.equal(typeof waiver.packageJson, "string");
  const bytes = Buffer.from(waiver.packageJson, "utf8");
  const member = archive.files.find(({ path }) => path === "package.json");
  assert.equal(
    bytes.length,
    member?.size,
    "Performance waiver package.json size differs",
  );
  assert.equal(
    hash(bytes),
    member.sha256,
    "Performance waiver package.json differs",
  );
  const retained = retainedPerformanceComparison(
    archive,
    JSON.parse(waiver.packageJson),
  );
  assert.ok(
    retained,
    "No retained comparison matches the shipped implementation",
  );
  assert.deepEqual(
    waiver.comparison,
    retained,
    "Historical comparison identity differs",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [directory, rationale, ...extra] = process.argv.slice(2);
  assert.ok(
    directory && extra.length === 0,
    "Use performance-reuse.js ARCHIVES [RATIONALE]",
  );
  const manifestBytes = releaseBytes(
    join(directory, "release-manifest.json"),
    1_048_576,
  );
  const release = JSON.parse(manifestBytes);
  assert.equal(
    verifyReleaseManifestMembership(release, release.version).kind,
    "core-only",
  );
  const [core] = release.archives;
  const { comparison, bytes } = retainedArchivePerformance(directory, core);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${Boolean(comparison)}\n`);
  if (rationale === undefined) {
    console.log(JSON.stringify({ retainedComparison: comparison ?? null }));
  } else {
    const waiver = {
      schemaVersion: 1,
      kind: "retained-comparison-waiver",
      candidateCommit: release.source.head,
      candidateManifestSha256:
        release.promotion?.buildManifestSha256 ?? hash(manifestBytes),
      comparison,
      packageJson: bytes.toString("utf8"),
      rationale,
    };
    verifyRetainedPerformanceWaiver(waiver, core);
    console.log(JSON.stringify(waiver));
  }
}
