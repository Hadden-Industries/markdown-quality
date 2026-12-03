// SPDX-License-Identifier: AGPL-3.0-only
/** Admit the performance and restore facts bound by an authenticated owner review. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { corePackage, nativeReleasePackages } from "./release-identity.js";
import { hash } from "./release-bytes.js";

const workloadLimits = JSON.parse(
  readFileSync(new URL("./paired-performance-workloads.json", import.meta.url)),
);
const workloadNames = Object.keys(workloadLimits).sort();
const performanceLanes = ["ubuntu-26.04-x64", "windows-x64"];
const platforms = ["win32-x64", "linux-x64"];
const historicalIntegrities = Object.freeze({
  [corePackage]:
    "sha512-2YVWxoVT08deFuheG4GvmGPZYNs88sKl3cCarFYRHCEinvAM+KckfttubbMEN3plLzJJuTJ55MHy/nakHlytcg==",
  [nativeReleasePackages["win32-x64"]]:
    "sha512-/+fATMKrmf4guf5GAKEsL6Cs+swwn1UP4DzSHw6ojiYbcUrCmaBCE2iF+Tf66uyUPimQQY5T0C1sCfiKq34bgA==",
  [nativeReleasePackages["linux-x64"]]:
    "sha512-v/B5yLiMVhBSGBoUV5Y+xyOB7LY6BhZyeYRO08/NUPwDXcyMs0oJuCMUKLKtkbZGsyf/wrHz62DwiJO/30TkkQ==",
});

function digest(value) {
  assert.match(value, /^[a-f0-9]{64}$/u);
}

/** Require a measured Q1 pass everywhere and a rehearsal of the exact native restore. */
export function verifyWasmReleaseReadiness(readiness, release, manifestSha256) {
  const [core] = release.archives;
  assert.equal(core?.package, corePackage);
  assert.deepEqual(readiness?.artifact, {
    version: release.version,
    source: release.source.head,
    manifestSha256,
    coreSha256: core.sha256,
    coreIntegrity: core.integrity,
  });
  const performance = Buffer.from(readiness.performanceAdmission, "utf8");
  assert.ok(
    performance.length <= 65_536,
    "Performance admission exceeds its bound",
  );
  digest(readiness.performanceAdmissionSha256);
  assert.equal(hash(performance), readiness.performanceAdmissionSha256);
  const admitted = JSON.parse(performance);
  assert.equal(admitted.schemaVersion, 1);
  assert.equal(admitted.passed, true);
  assert.equal(admitted.candidateCommit, release.source.head);
  assert.equal(
    admitted.candidateManifestSha256,
    release.promotion?.buildManifestSha256 ?? manifestSha256,
  );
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
    for (const [name, limit] of Object.entries(workloadLimits)) {
      const result = workloads[name];
      assert.equal(
        result.workload,
        name,
        `Wrong paired workload identity for ${lane}`,
      );
      assert.equal(
        result.limit,
        limit,
        `Wrong paired workload threshold for ${lane}: ${name}`,
      );
      assert.equal(
        result.status,
        limit === null ? "recorded" : "passed",
        `Incomplete paired workload gate for ${lane}: ${name}`,
      );
    }
  }
  assert.notEqual(
    admitted.laneEvidenceSha256[performanceLanes[0]],
    admitted.laneEvidenceSha256[performanceLanes[1]],
  );
  const restore = readiness.restore;
  assert.equal(restore.version, "3.0.4");
  assert.deepEqual(restore.originalIntegrities, historicalIntegrities);
  assert.deepEqual(
    Object.keys(restore.platforms).sort(),
    [...platforms].sort(),
  );
  for (const result of Object.values(restore.platforms)) {
    assert.equal(result.freshInstall, true);
    assert.equal(result.offlineLockReplay, true);
    assert.equal(result.checkAndFormat, true);
    digest(result.originalsSha256);
  }
  digest(restore.observedAssignmentsSha256);
}
