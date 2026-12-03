// SPDX-License-Identifier: AGPL-3.0-only
/** Admit independently retained S005 evidence before any companion effects. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { hash, releaseBytes } from "./release-bytes.js";
import { corePackage, repository } from "./release-identity.js";
import { verifyQualification } from "./release-assets.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { verifyReleaseManifestMembership } from "./release-coordinates.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";

const sha256 = /^[a-f0-9]{64}$/u;
const platforms = ["win32-x64", "linux-x64"];
const q1Lanes = ["ubuntu-26.04-x64", "windows-x64"];
const originalNames = [
  "legacy-qualification.json",
  "legacy-restore-completion.json",
  "performance-admission.json",
  "retained-archive-readback.json",
  "stable-acceptance.json",
  "stable-completion.json",
  "stable-qualification.json",
  "stable-release-manifest.json",
  "stable-review.json",
];

function readPinned(directory, name, pin) {
  assert.match(pin, sha256, "The owner decision must bind each original");
  const bytes = releaseBytes(join(directory, name), 32 * 1024 * 1024);
  assert.equal(hash(bytes), pin, "Retirement original differs: " + name);
  return { bytes, value: JSON.parse(bytes) };
}

/** The protected owner dispatch authenticates both exact preimages and evidence pins. */
export function readRetirementApproval(env, planSha256) {
  const bytes = ownerDispatchBytes({
    ...env,
    REVIEW_JSON: env.RETIREMENT_APPROVAL_JSON,
    REVIEW_SHA: env.RETIREMENT_APPROVAL_SHA,
  });
  return verifyRetirementApprovalBytes(
    bytes,
    env.RETIREMENT_APPROVAL_SHA,
    planSha256,
  );
}

/** Read-only operator imports use the independently authenticated decision digest. */
export function verifyRetirementApprovalBytes(
  bytes,
  approvalSha256,
  planSha256,
) {
  assert.match(approvalSha256, sha256);
  assert.equal(
    hash(bytes),
    approvalSha256,
    "The authenticated approval bytes changed",
  );
  const approval = JSON.parse(bytes);
  assert.deepEqual(Object.keys(approval).sort(), [
    "action",
    "evidence",
    "owner",
    "planSha256",
    "repository",
    "schemaVersion",
  ]);
  assert.equal(approval.schemaVersion, 2);
  assert.equal(approval.owner, "maksymshostak");
  assert.equal(approval.repository, repository);
  assert.equal(approval.action, "deprecate");
  assert.equal(
    approval.planSha256,
    planSha256,
    "Retirement plan differs from the owner decision",
  );
  assert.deepEqual(Object.keys(approval.evidence).sort(), originalNames);
  return { approval, approvalSha256 };
}

function qualifiedArchives(qualified) {
  return Object.fromEntries(
    qualified.archives.map(({ package: name, integrity }) => [name, integrity]),
  );
}

function readCompletion({
  record,
  qualified,
  qualificationSha256,
  operations,
}) {
  const { operation, status, lastConfirmed, originalWriters } = record;
  assert.equal(
    status,
    "complete",
    "The protected release readback must have completed",
  );
  assert.ok(
    operations.includes(operation.operation),
    "Unexpected release operation",
  );
  assert.equal(operation.repository, repository);
  assert.equal(operation.owner, "maksymshostak");
  assert.equal(operation.version, qualified.version);
  assert.equal(operation.source, qualified.source);
  assert.equal(operation.manifestSha256, qualified.manifestSha256);
  assert.equal(operation.qualificationSha256, qualificationSha256);
  assert.equal(operation.label, "latest");
  assert.equal(record.operationId, operation.operationId);
  assert.match(record.decisionSha256, sha256);
  const archives = qualifiedArchives(qualified);
  const targets = Object.fromEntries(
    Object.keys(archives).map((name) => [name, qualified.version]),
  );
  assert.deepEqual(operation.targets, targets);
  assert.deepEqual(operation.targetIntegrities, archives);
  assert.deepEqual(
    lastConfirmed.npm,
    targets,
    "Completed provider labels differ from the qualified family",
  );
  const { release, latest } = lastConfirmed.github;
  assert.ok(Number.isSafeInteger(release.id) && release.id > 0);
  assert.equal(release.id, operation.releaseId);
  assert.equal(release.id, operation.targetGithubLatest);
  assert.equal(release.id, latest.id);
  assert.equal(release.tag_name, "v" + qualified.version);
  assert.equal(release.draft, false);
  assert.equal(release.immutable, true);
  assert.equal(release.prerelease, false);
  assert.ok(originalWriters.npm, "Missing original npm writer");
  if (operation.scope.github)
    assert.ok(originalWriters.github, "Missing original GitHub writer");
  for (const writer of Object.values(originalWriters).filter(Boolean)) {
    assert.equal(writer.repository, repository);
    assert.equal(writer.operationId, operation.operationId);
    assert.equal(writer.source, qualified.source);
    assert.equal(writer.manifestSha256, qualified.manifestSha256);
    assert.equal(writer.decisionSha256, record.decisionSha256);
  }
  return record.operationId;
}

/** Reopen stable publication, the inherited Q1 admission and the cross-shape restore. */
export function verifyRetirementEvidence(
  directory,
  pins,
  stableVersion,
  retainedArchives,
) {
  const get = (name) => readPinned(directory, name, pins[name]);
  const stable = get("stable-qualification.json").value;
  const legacy = get("legacy-qualification.json").value;
  verifyQualification(stable);
  verifyQualification(legacy);
  assert.equal(stable.schemaVersion, 3);
  assert.equal(stable.version, stableVersion);
  assert.equal(legacy.schemaVersion, 2);
  assert.equal(legacy.version, "3.0.4");
  assert.deepEqual(qualifiedArchives(legacy), retainedArchives);

  const manifest = get("stable-release-manifest.json").value;
  assert.equal(stable.manifestSha256, pins["stable-release-manifest.json"]);
  verifyReleaseManifestMembership(manifest, stableVersion);
  assert.equal(manifest.source.head, stable.source);
  assert.equal(manifest.source.clean, true);
  const [core] = stable.archives;
  const [manifestCore] = manifest.archives;
  for (const name of ["package", "filename", "sha256", "integrity"])
    assert.equal(core[name], manifestCore[name]);

  const review = verifyReleaseAcceptance(
    get("stable-review.json").bytes,
    pins["stable-review.json"],
    manifest,
    stable.manifestSha256,
    "review",
  );
  const acceptance = verifyReleaseAcceptance(
    get("stable-acceptance.json").bytes,
    pins["stable-acceptance.json"],
    manifest,
    stable.manifestSha256,
    "acceptance",
  );
  assert.equal(
    stable.evidence["release-review.json"],
    pins["stable-review.json"],
  );
  assert.equal(
    stable.evidence["release-acceptance.json"],
    pins["stable-acceptance.json"],
  );
  assert.equal(acceptance.reviewSha256, pins["stable-review.json"]);
  const performance = get("performance-admission.json");
  assert.equal(
    review.readiness.performanceAdmissionSha256,
    pins["performance-admission.json"],
  );
  assert.equal(
    review.readiness.performanceAdmission,
    performance.bytes.toString("utf8"),
  );
  assert.equal(performance.value.schemaVersion, 1);
  assert.equal(performance.value.passed, true);
  assert.equal(performance.value.candidateCommit, stable.source);
  assert.equal(
    performance.value.candidateManifestSha256,
    manifest.promotion?.buildManifestSha256 ?? stable.manifestSha256,
  );
  assert.deepEqual(
    Object.keys(performance.value.laneEvidenceSha256).sort(),
    q1Lanes,
  );
  for (const value of Object.values(performance.value.laneEvidenceSha256))
    assert.match(value, sha256);

  const stableOperation = readCompletion({
    record: get("stable-completion.json").value,
    qualified: stable,
    qualificationSha256: pins["stable-qualification.json"],
    operations: ["direct", "promote"],
  });
  const restore = get("legacy-restore-completion.json").value;
  const restoreOperation = readCompletion({
    record: restore,
    qualified: legacy,
    qualificationSha256: pins["legacy-qualification.json"],
    operations: ["restore"],
  });
  assert.equal(
    restore.operation.priors[corePackage],
    stableVersion,
    "The restore must exercise the qualified core-only to native boundary",
  );
  assert.deepEqual(
    review.readiness.restore.originalIntegrities,
    retainedArchives,
  );
  assert.equal(
    review.readiness.restore.observedAssignmentsSha256,
    pins["legacy-restore-completion.json"],
  );
  for (const platform of platforms) {
    const source = review.readiness.restore.platforms[platform];
    readPinned(
      directory,
      "legacy-restore-" + platform + ".json",
      source.originalsSha256,
    );
  }
  return {
    version: stable.version,
    source: stable.source,
    coreIntegrity: core.integrity,
    performanceAdmissionSha256: pins["performance-admission.json"],
    stableOperation,
    restoreOperation,
  };
}
