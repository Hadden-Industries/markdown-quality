// SPDX-License-Identifier: AGPL-3.0-only
/** Admit the performance and restore facts bound by an authenticated owner review. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { corePackage } from "./release-identity.js";
import { hash } from "./release-bytes.js";
import { requiresReleasePerformance } from "./release-coordinates.js";
import {
  retainedCorpusWaiverKind,
  verifyRetainedCorpusWaiver,
  verifyRetainedPerformanceWaiver,
} from "./performance-reuse.js";
import { verifyRestoreReadiness } from "./restore-reuse.js";

const {
  firstPairs,
  extendedPairs,
  maxPublicMs,
  maxPublicBytes,
  bootstrapResamples,
  workloads: workloadLimits,
} = JSON.parse(
  readFileSync(new URL("./paired-performance-workloads.json", import.meta.url)),
);
const workloadNames = Object.keys(workloadLimits).sort();
const performanceLanes = ["ubuntu-26.04-x64", "windows-x64"];

function digest(value) {
  assert.match(value, /^[a-f0-9]{64}$/u);
}

function verifyWorkloadDecision(result, name, limit, lane) {
  const subject = `${lane}: ${name}`;
  assert.deepEqual(
    Object.keys(result).sort(),
    [
      "bootstrapResamples",
      "bootstrapSeed",
      "limit",
      "lower95",
      "median",
      "pairs",
      "status",
      "upper95",
      "wasmMaxMs",
      "wasmMaxProcessMs",
      "wasmMaxTreeBytes",
      "workload",
    ],
    `Incomplete measured decision for ${subject}`,
  );
  assert.equal(
    result.workload,
    name,
    `Wrong paired workload identity for ${subject}`,
  );
  assert.equal(
    result.limit,
    limit,
    `Wrong paired workload threshold for ${subject}`,
  );
  assert.ok(
    (limit === null ? [firstPairs] : [firstPairs, extendedPairs]).includes(
      result.pairs,
    ),
    `Unrecognized paired observation count for ${subject}`,
  );
  assert.equal(
    result.bootstrapResamples,
    bootstrapResamples,
    `Wrong bootstrap count for ${subject}`,
  );
  assert.equal(
    result.bootstrapSeed,
    BigInt("0x" + hash(name).slice(0, 16)),
    `Wrong bootstrap seed for ${subject}`,
  );
  for (const value of [
    result.lower95,
    result.median,
    result.upper95,
    result.wasmMaxMs,
    result.wasmMaxProcessMs,
  ])
    assert.ok(
      Number.isFinite(value) && value > 0,
      `Invalid measurement for ${subject}`,
    );
  assert.ok(
    result.lower95 <= result.median && result.median <= result.upper95,
    `Invalid confidence interval for ${subject}`,
  );
  assert.ok(
    result.wasmMaxMs <= result.wasmMaxProcessMs,
    `Process wall time does not cover the observed work for ${subject}`,
  );
  assert.ok(
    Number.isSafeInteger(result.wasmMaxTreeBytes) &&
      result.wasmMaxTreeBytes > 0,
    `Invalid process memory for ${subject}`,
  );
  assert.equal(
    result.status,
    limit === null ? "recorded" : "passed",
    `Incomplete paired workload gate for ${subject}`,
  );
  if (limit !== null) {
    assert.ok(
      result.upper95 <= limit,
      `Confidence interval exceeds the paired threshold for ${subject}`,
    );
    assert.ok(
      result.wasmMaxProcessMs <= maxPublicMs &&
        result.wasmMaxTreeBytes <= maxPublicBytes,
      `Public operation exceeds its absolute envelope for ${subject}`,
    );
  }
}

function verifyPerformanceAdmission(readiness, release, manifestSha256, core) {
  const performance = Buffer.from(readiness.performanceAdmission, "utf8");
  assert.ok(
    performance.length <= 65_536,
    "Performance admission exceeds its bound",
  );
  digest(readiness.performanceAdmissionSha256);
  assert.equal(hash(performance), readiness.performanceAdmissionSha256);
  // Python writes the exact unsigned 64-bit seed. Preserve its integer text
  // instead of comparing an IEEE 754 value that has already been rounded.
  const admitted = JSON.parse(performance, (name, value, context) => {
    if (name !== "bootstrapSeed") return value;
    assert.ok(
      typeof value === "number" &&
        /^(?:0|[1-9]\d{0,19})$/u.test(context.source),
      "Bootstrap seed must be a canonical unsigned integer",
    );
    return BigInt(context.source);
  });
  assert.equal(admitted.schemaVersion, 1);
  assert.equal(admitted.candidateCommit, release.source.head);
  assert.equal(
    admitted.candidateManifestSha256,
    release.promotion?.buildManifestSha256 ?? manifestSha256,
  );
  if (admitted.kind === "retained-comparison-waiver") {
    verifyRetainedPerformanceWaiver(admitted, core);
    return;
  }
  if (admitted.kind === retainedCorpusWaiverKind) {
    verifyRetainedCorpusWaiver(admitted, release, manifestSha256);
    return;
  }
  assert.deepEqual(Object.keys(admitted).sort(), [
    "candidateCommit",
    "candidateManifestSha256",
    "laneEvidenceSha256",
    "passed",
    "schemaVersion",
    "workloads",
  ]);
  assert.equal(admitted.passed, true);
  assert.deepEqual(
    Object.keys(admitted.laneEvidenceSha256).sort(),
    performanceLanes,
  );
  assert.deepEqual(Object.keys(admitted.workloads).sort(), performanceLanes);
  for (const lane of performanceLanes) {
    digest(admitted.laneEvidenceSha256[lane]);
    const workloads = admitted.workloads[lane];
    assert.deepEqual(
      Object.keys(workloads).sort(),
      workloadNames,
      `Incomplete paired workloads for ${lane}`,
    );
    for (const [name, limit] of Object.entries(workloadLimits))
      verifyWorkloadDecision(workloads[name], name, limit, lane);
  }
  assert.notEqual(
    admitted.laneEvidenceSha256[performanceLanes[0]],
    admitted.laneEvidenceSha256[performanceLanes[1]],
  );
}

/** Verify the exact archive, its performance decision and the native restore evidence. */
export function verifyWasmReleaseReadiness(
  { readiness, acceptedAt, guards },
  release,
  manifestSha256,
  { historical = false } = {},
) {
  const [core] = release.archives;
  assert.equal(core?.package, corePackage);
  assert.deepEqual(readiness?.artifact, {
    version: release.version,
    source: release.source.head,
    manifestSha256,
    coreSha256: core.sha256,
    coreIntegrity: core.integrity,
  });
  const hasPerformance = Object.hasOwn(readiness, "performanceAdmission");
  assert.equal(
    hasPerformance,
    Object.hasOwn(readiness, "performanceAdmissionSha256"),
    "Performance admission bytes and digest must be supplied together",
  );
  if (hasPerformance) {
    assert.ok(
      historical || release.version !== "4.0.1",
      "The 4.0.1 performance comparison is retired for new promotion.",
    );
    verifyPerformanceAdmission(readiness, release, manifestSha256, core);
  } else
    assert.ok(
      !requiresReleasePerformance(release.version),
      "Performance admission is required for this release",
    );
  const readback = verifyRestoreReadiness(
    readiness.restore,
    readiness.artifact,
    acceptedAt,
  );
  if (readback)
    assert.equal(
      readback.assignments[corePackage],
      guards.defaults[corePackage],
      "Restore assignment readback differs from the approved core default",
    );
}
