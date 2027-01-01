// SPDX-License-Identifier: AGPL-3.0-only
/** Admit first-party performance and restore evidence for the exact release. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hash } from "./release-bytes.js";
import {
  requiresReleasePerformance,
  releaseContract,
  releaseVersion,
} from "./release-coordinates.js";
import { corePackage } from "./release-identity.js";
import { verifyFirstPartyRestoreReadiness } from "./restore-reuse.js";

const policy = JSON.parse(
  readFileSync(new URL("./paired-performance-workloads.json", import.meta.url)),
);
const lanes = ["ubuntu-26.04-x64", "windows-x64"];
const sha256 = /^[a-f0-9]{64}$/u;

function verifyWorkload(result, workload, limit, lane) {
  const subject = lane + ": " + workload;
  assert.deepEqual(
    Object.keys(result).sort(),
    [
      "bootstrapResamples",
      "bootstrapSeed",
      "candidateMaxMs",
      "candidateMaxProcessMs",
      "candidateMaxTreeBytes",
      "limit",
      "lower95",
      "median",
      "pairs",
      "status",
      "upper95",
      "workload",
    ],
    "Incomplete first-party workload evidence for " + subject,
  );
  assert.equal(result.workload, workload);
  assert.equal(result.limit, limit);
  assert.ok(
    (limit === null
      ? [policy.firstPairs]
      : [policy.firstPairs, policy.extendedPairs]
    ).includes(result.pairs),
  );
  assert.equal(result.bootstrapResamples, policy.bootstrapResamples);
  assert.equal(
    result.bootstrapSeed,
    BigInt("0x" + hash(workload).slice(0, 16)),
  );
  for (const value of [
    result.lower95,
    result.median,
    result.upper95,
    result.candidateMaxMs,
    result.candidateMaxProcessMs,
  ])
    assert.ok(Number.isFinite(value) && value > 0, subject);
  assert.ok(
    result.lower95 <= result.median && result.median <= result.upper95,
    subject,
  );
  assert.ok(result.candidateMaxMs <= result.candidateMaxProcessMs, subject);
  assert.ok(
    Number.isSafeInteger(result.candidateMaxTreeBytes) &&
      result.candidateMaxTreeBytes > 0,
    subject,
  );
  assert.equal(result.status, limit === null ? "recorded" : "passed");
  if (limit !== null) {
    assert.ok(
      result.upper95 <= limit,
      "Performance interval exceeds bound for " + subject,
    );
    assert.ok(
      result.candidateMaxProcessMs <= policy.maxPublicMs &&
        result.candidateMaxTreeBytes <= policy.maxPublicBytes,
      "Public operation exceeds its absolute envelope for " + subject,
    );
  }
}

function verifyPerformance(readiness, release, previous) {
  assert.equal(typeof readiness.performanceAdmission, "string");
  const original = Buffer.from(readiness.performanceAdmission);
  assert.ok(original.length <= 65_536);
  assert.match(readiness.performanceAdmissionSha256, sha256);
  assert.equal(hash(original), readiness.performanceAdmissionSha256);
  const observed = JSON.parse(original, (key, value, context) => {
    if (key !== "bootstrapSeed") return value;
    assert.ok(
      typeof value === "number" &&
        /^(?:0|[1-9]\d{0,19})$/u.test(context.source),
    );
    return BigInt(context.source);
  });
  assert.deepEqual(Object.keys(observed).sort(), [
    "baseline",
    "candidate",
    "kind",
    "laneEvidenceSha256",
    "passed",
    "schemaVersion",
    "workloads",
  ]);
  assert.equal(observed.schemaVersion, 2);
  assert.equal(observed.kind, "paired-first-party-comparison");
  assert.equal(observed.passed, true);
  // The benchmark always measures the issued 4.0.1 core. Restoration
  // follows the stable tag, which may have advanced to a later release.
  assert.deepEqual(observed.baseline, policy.firstPartyBaseline);
  if (previous.version === policy.firstPartyBaseline.version)
    assert.deepEqual(observed.baseline, previous);
  assert.deepEqual(observed.candidate, {
    ...readiness.artifact,
    manifestSha256:
      release.promotion?.buildManifestSha256 ??
      readiness.artifact.manifestSha256,
  });
  assert.deepEqual(Object.keys(observed.laneEvidenceSha256).sort(), lanes);
  assert.deepEqual(Object.keys(observed.workloads).sort(), lanes);
  for (const lane of lanes) {
    assert.match(observed.laneEvidenceSha256[lane], sha256);
    assert.deepEqual(
      Object.keys(observed.workloads[lane]).sort(),
      Object.keys(policy.workloads).sort(),
    );
    for (const [name, limit] of Object.entries(policy.workloads))
      verifyWorkload(observed.workloads[lane][name], name, limit, lane);
  }
  assert.notEqual(
    observed.laneEvidenceSha256[lanes[0]],
    observed.laneEvidenceSha256[lanes[1]],
  );
}

export function verifyFirstPartyReleaseReadiness(
  { readiness, acceptedAt, guards },
  release,
  manifestSha256,
  { historical = false } = {},
) {
  assert.equal(releaseContract(release.version).backend, "first-party");
  const [core] = release.archives;
  assert.equal(core?.package, corePackage);
  assert.deepEqual(readiness?.artifact, {
    version: release.version,
    source: release.source.head,
    manifestSha256,
    coreSha256: core.sha256,
    coreIntegrity: core.integrity,
  });
  const previous = verifyFirstPartyRestoreReadiness(
    readiness.restore,
    readiness.artifact,
    acceptedAt,
    releaseVersion(guards.defaults[corePackage], { stable: true }),
  );
  const performance = Object.hasOwn(readiness, "performanceAdmission");
  assert.equal(
    performance,
    Object.hasOwn(readiness, "performanceAdmissionSha256"),
  );
  if (performance) {
    assert.ok(
      historical,
      "The 4.0.1 performance comparison is retired for new promotion. First-party releases use packed corpus measurements.",
    );
    verifyPerformance(readiness, release, previous);
  } else
    assert.ok(
      !requiresReleasePerformance(release.version),
      "Performance admission is required for this release",
    );
}
