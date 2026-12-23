// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactLimits } from "./artifact-policy.js";
import { hash, releaseBytes, verifyArchiveBytes } from "./release-bytes.js";
import {
  releaseVersion,
  requiresReleasePerformance,
  requiresCorpusMeasurements,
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

export const retainedCorpusWaiverKind = "retained-comparison-corpus-waiver";

function retainedComparisons() {
  return JSON.parse(
    readFileSync(
      new URL("./retained-performance-comparisons.json", import.meta.url),
      "utf8",
    ),
  );
}

/** Identify the archive-bound measurements whose original reports can supply missing fields. */
export function matchesArchivedCorpusReport(
  release,
  manifestSha256,
  os,
  reportSha256,
) {
  const { run, attempt, proofSha256 } = release.promotion ?? {};
  return retainedComparisons().some(({ corpusReuse = [] }) =>
    corpusReuse.some(
      ({ qualifiedManifestSha256, ci }) =>
        qualifiedManifestSha256 === manifestSha256 &&
        ci.run === run &&
        ci.attempt === attempt &&
        ci.proofSha256 === proofSha256 &&
        Object.hasOwn(ci.reports, os) &&
        ci.reports[os] === reportSha256,
    ),
  );
}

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
  return retainedComparisons().find((record) => {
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

function verifyReuseRationale(rationale) {
  assert.ok(
    typeof rationale === "string" && rationale.trim().length >= 20,
    "Performance reuse requires a meaningful owner rationale",
  );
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
  verifyReuseRationale(waiver.rationale);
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

function retainedCorpusWaiver(release, manifestSha256, rationale) {
  const approvals = retainedComparisons()
    .flatMap(({ evidence, corpusReuse = [] }) =>
      corpusReuse.map((approval) => ({ ...approval, comparison: evidence })),
    )
    .filter(
      ({ qualifiedManifestSha256 }) =>
        qualifiedManifestSha256 === manifestSha256,
    );
  assert.equal(
    approvals.length,
    1,
    "No approved corpus performance reuse for this release manifest",
  );
  const [{ ci, comparison }] = approvals;
  const { run, attempt, proofSha256, buildManifestSha256 } =
    release.promotion ?? {};
  assert.deepEqual(
    { run, attempt, proofSha256 },
    { run: ci.run, attempt: ci.attempt, proofSha256: ci.proofSha256 },
    "Approved corpus evidence differs from the original CI qualification",
  );
  verifyReuseRationale(rationale);
  return {
    schemaVersion: 1,
    kind: retainedCorpusWaiverKind,
    candidateCommit: release.source.head,
    candidateManifestSha256: buildManifestSha256,
    qualifiedManifestSha256: manifestSha256,
    comparison,
    ci,
    rationale,
  };
}

/** An explicit owner exception applies only to the pinned qualified manifest and its original CI proof. */
export function verifyRetainedCorpusWaiver(waiver, release, manifestSha256) {
  assert.deepEqual(
    waiver,
    retainedCorpusWaiver(release, manifestSha256, waiver.rationale),
    "Corpus performance waiver differs from the approved evidence",
  );
}

function verifyCorpusReportFiles(directory, ci) {
  const proof = releaseBytes(
    join(directory, "build-qualification.json"),
    artifactLimits.proofBytes,
  );
  assert.equal(hash(proof), ci.proofSha256, "Original CI proof digest differs");
  const reports = JSON.parse(proof).lanes.filter(
    ({ consumer }) => consumer.performance,
  );
  assert.deepEqual(
    Object.fromEntries(
      reports.map(({ lane, consumer }) => [
        lane.os,
        consumer.performance.reportSha256,
      ]),
    ),
    ci.reports,
    "Corpus reports differ from the original CI qualification",
  );
  for (const [platform, expected] of Object.entries(ci.reports)) {
    const path = join(
      directory,
      "qualification-evidence",
      `performance-${platform}`,
      "qualification.json",
    );
    assert.equal(
      hash(releaseBytes(path, 64 * 1024 * 1024)),
      expected,
      `Original ${platform} corpus report differs`,
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const corpusReuseOption = "--accept-corpus-reuse";
  const [directory, rationale, option, ...extra] = process.argv.slice(2);
  assert.ok(
    directory &&
      extra.length === 0 &&
      rationale !== corpusReuseOption &&
      (option === undefined || option === corpusReuseOption),
    "Use performance-reuse.js ARCHIVES [RATIONALE [--accept-corpus-reuse]]",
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
  const manifestSha256 = hash(manifestBytes);
  const [core] = release.archives;
  const required = requiresCorpusMeasurements(release.version);
  const checkComparison =
    requiresReleasePerformance(release.version) || rationale !== undefined;
  const { comparison, bytes } = checkComparison
    ? retainedArchivePerformance(directory, core)
    : {};
  const corpusMode = !required
    ? "correctness"
    : comparison
      ? "retained"
      : "performance";
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `corpus-mode=${corpusMode}\n`);
  if (option === corpusReuseOption) {
    const waiver = retainedCorpusWaiver(release, manifestSha256, rationale);
    verifyCorpusReportFiles(directory, waiver.ci);
    console.log(JSON.stringify(waiver));
  } else if (rationale === undefined) {
    console.log(
      JSON.stringify({
        required,
        comparisonLookup: checkComparison ? "checked" : "skipped",
        ...(checkComparison && { retainedComparison: comparison ?? null }),
      }),
    );
  } else {
    const waiver = {
      schemaVersion: 1,
      kind: "retained-comparison-waiver",
      candidateCommit: release.source.head,
      candidateManifestSha256:
        release.promotion?.buildManifestSha256 ?? manifestSha256,
      comparison,
      packageJson: bytes.toString("utf8"),
      rationale,
    };
    verifyRetainedPerformanceWaiver(waiver, core);
    console.log(JSON.stringify(waiver));
  }
}
