// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hash, releaseBytes } from "./release-bytes.js";
import {
  releaseContract,
  releaseSemver,
  releaseVersion,
} from "./release-coordinates.js";
import {
  corePackage,
  nativeReleasePackages,
  nativeReleasePlatforms,
  rollbackRelease,
} from "./release-identity.js";

export const retainedRestoreWaiverKind = "retained-restore-waiver";
const retained = JSON.parse(
  readFileSync(
    new URL("./retained-restore-evidence.json", import.meta.url),
    "utf8",
  ),
);
const integrities = Object.freeze({
  [corePackage]:
    "sha512-2YVWxoVT08deFuheG4GvmGPZYNs88sKl3cCarFYRHCEinvAM+KckfttubbMEN3plLzJJuTJ55MHy/nakHlytcg==",
  [nativeReleasePackages["win32-x64"]]:
    "sha512-/+fATMKrmf4guf5GAKEsL6Cs+swwn1UP4DzSHw6ojiYbcUrCmaBCE2iF+Tf66uyUPimQQY5T0C1sCfiKq34bgA==",
  [nativeReleasePackages["linux-x64"]]:
    "sha512-v/B5yLiMVhBSGBoUV5Y+xyOB7LY6BhZyeYRO08/NUPwDXcyMs0oJuCMUKLKtkbZGsyf/wrHz62DwiJO/30TkkQ==",
});
const assignments = Object.fromEntries(
  Object.keys(integrities).map((name) => [name, rollbackRelease.version]),
);

function verifyRetainedRestoreWaiver(restore, artifact, acceptedAt) {
  assert.deepEqual(Object.keys(restore).sort(), [
    "evidence",
    "kind",
    "observedAssignments",
    "observedAssignmentsSha256",
    "originalIntegrities",
    "rationale",
    "version",
  ]);
  assert.ok(
    typeof restore.rationale === "string" &&
      restore.rationale.trim().length >= 20,
    "Restore reuse requires a meaningful owner rationale",
  );
  assert.equal(retained.legacyQualification.version, rollbackRelease.version);
  assert.equal(
    retained.legacyQualification.sha256,
    rollbackRelease.qualificationSha256,
  );
  assert.deepEqual(
    restore.evidence,
    retained,
    "Retained restore evidence differs",
  );
  assert.equal(typeof restore.observedAssignments, "string");
  assert.equal(
    hash(Buffer.from(restore.observedAssignments, "utf8")),
    restore.observedAssignmentsSha256,
    "Restore assignment readback digest differs",
  );
  const readback = JSON.parse(restore.observedAssignments);
  assert.deepEqual(Object.keys(readback).sort(), [
    "assignments",
    "candidate",
    "kind",
    "observedAt",
    "restoreSource",
    "restoreVersion",
    "schemaVersion",
  ]);
  assert.equal(readback.schemaVersion, 1);
  assert.equal(readback.kind, "pre-stage-restore-readback");
  assert.ok(artifact && typeof artifact.version === "string");
  assert.deepEqual(
    readback.candidate,
    artifact,
    "Restore readback belongs to another archive",
  );
  assert.equal(readback.restoreSource, retained.legacyQualification.source);
  assert.equal(readback.restoreVersion, rollbackRelease.version);
  assert.deepEqual(readback.assignments, assignments);
  assert.ok(
    typeof readback.observedAt === "string" &&
      Date.parse(readback.observedAt) <= Date.parse(acceptedAt),
    "Restore assignment readback must precede owner review",
  );
  return readback;
}

/** Validate measured restore evidence or return the verified waiver readback. */
export function verifyRestoreReadiness(restore, artifact, acceptedAt) {
  assert.equal(restore.version, rollbackRelease.version);
  assert.deepEqual(restore.originalIntegrities, integrities);
  assert.match(restore.observedAssignmentsSha256, /^[a-f0-9]{64}$/u);
  if (restore.kind === retainedRestoreWaiverKind)
    return verifyRetainedRestoreWaiver(restore, artifact, acceptedAt);
  assert.deepEqual(
    Object.keys(restore.platforms).sort(),
    [...nativeReleasePlatforms].sort(),
  );
  for (const result of Object.values(restore.platforms)) {
    assert.equal(result.freshInstall, true);
    assert.equal(result.offlineLockReplay, true);
    assert.equal(result.checkAndFormat, true);
    assert.match(result.originalsSha256, /^[a-f0-9]{64}$/u);
  }
}

/** A first-party release rehearses the preceding qualified core installed
 * under its original lock. Keep historical native restore validation separate. */
export function verifyFirstPartyRestoreReadiness(
  restore,
  artifact,
  acceptedAt,
  priorVersion,
) {
  assert.deepEqual(Object.keys(restore).sort(), [
    "artifact",
    "kind",
    "observedAssignments",
    "observedAssignmentsSha256",
    "platforms",
  ]);
  assert.equal(restore.kind, "measured-core-restore");
  const prior = restore.artifact;
  assert.deepEqual(Object.keys(prior).sort(), [
    "coreIntegrity",
    "coreSha256",
    "manifestSha256",
    "source",
    "version",
  ]);
  releaseVersion(prior.version, { stable: true });
  assert.equal(prior.version, priorVersion);
  assert.equal(releaseContract(prior.version).kind, "core-only");
  assert.ok(releaseSemver.lt(prior.version, artifact.version));
  assert.match(prior.source, /^[a-f0-9]{40}$/u);
  for (const key of ["manifestSha256", "coreSha256"])
    assert.match(prior[key], /^[a-f0-9]{64}$/u);
  assert.match(prior.coreIntegrity, /^sha512-[A-Za-z0-9+/]{86}==$/u);

  assert.deepEqual(Object.keys(restore.platforms).sort(), [
    "linux-x64",
    "win32-x64",
  ]);
  for (const result of Object.values(restore.platforms)) {
    assert.deepEqual(Object.keys(result).sort(), [
      "checkAndFormat",
      "freshInstall",
      "offlineLockReplay",
      "originalsSha256",
    ]);
    assert.equal(result.freshInstall, true);
    assert.equal(result.offlineLockReplay, true);
    assert.equal(result.checkAndFormat, true);
    assert.match(result.originalsSha256, /^[a-f0-9]{64}$/u);
  }
  assert.notEqual(
    restore.platforms["linux-x64"].originalsSha256,
    restore.platforms["win32-x64"].originalsSha256,
  );
  assert.equal(typeof restore.observedAssignments, "string");
  const bytes = Buffer.from(restore.observedAssignments);
  assert.ok(bytes.length <= 65_536);
  assert.match(restore.observedAssignmentsSha256, /^[a-f0-9]{64}$/u);
  assert.equal(hash(bytes), restore.observedAssignmentsSha256);
  const readback = JSON.parse(bytes);
  const observed = Date.parse(readback.observedAt);
  assert.ok(Number.isFinite(observed) && observed <= Date.parse(acceptedAt));
  assert.deepEqual(readback, {
    schemaVersion: 2,
    kind: "pre-stage-core-restore-readback",
    observedAt: readback.observedAt,
    candidate: artifact,
    restore: prior,
    assignments: { [corePackage]: prior.version },
  });
  return prior;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [path, rationale, ...extra] = process.argv.slice(2);
  assert.ok(
    path && rationale && extra.length === 0,
    "Use restore-reuse.js READBACK RATIONALE",
  );
  const bytes = releaseBytes(resolve(path), 65_536);
  const observedAssignments = bytes.toString("utf8");
  const readback = JSON.parse(observedAssignments);
  const waiver = {
    version: rollbackRelease.version,
    originalIntegrities: integrities,
    kind: retainedRestoreWaiverKind,
    evidence: retained,
    observedAssignments,
    observedAssignmentsSha256: hash(bytes),
    rationale,
  };
  verifyRestoreReadiness(waiver, readback.candidate, new Date().toISOString());
  console.log(JSON.stringify(waiver));
}
