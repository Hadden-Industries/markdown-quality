// SPDX-License-Identifier: AGPL-3.0-only
/** Admit independently retained S005 evidence before any companion effects. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { hash, releaseBytes } from "./release-bytes.js";
import {
  corePackage,
  nativeReleasePackages,
  repository,
} from "./release-identity.js";
import { verifyQualification } from "./release-assets.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { verifyReleaseManifestMembership } from "./release-coordinates.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import {
  githubWriterRequired,
  readReleaseOperation,
} from "./release-operation.js";
import { nodeSupport } from "./node-matrix.js";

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

const promotionWorkflow = ".github/workflows/promote-release.yml";
const providerId = /^[1-9]\d{0,15}$/u;

function observedTime(value, message) {
  const time = Date.parse(value);
  assert.ok(Number.isFinite(time), message);
  return time;
}

function originalOperation(record, qualified, qualificationSha256, operations) {
  let operation = record.operation;
  const ancestry = record.continuation ?? [];
  assert.ok(Array.isArray(ancestry) && ancestry.length <= 50);
  for (const ancestor of ancestry) {
    assert.equal(operation.operation, "continue");
    assert.deepEqual(ancestor.writer, {
      workflow: promotionWorkflow,
      run: String(operation.originalWriter.run),
      attempt: String(operation.originalWriter.attempt),
      job: String(operation.originalWriter.job),
      service: "npm",
    });
    for (const field of ["run", "attempt", "job"])
      assert.match(ancestor.writer[field], providerId);
    assert.equal(ancestor.journalSha256, operation.originalJournalSha256);
    assert.match(ancestor.journalSha256, sha256);
    const original = Buffer.from(ancestor.operationBase64, "base64");
    assert.equal(original.toString("base64"), ancestor.operationBase64);
    const decisionSha256 = operation.originalDecisionSha256;
    assert.equal(hash(original), decisionSha256);
    const { operation: parent } = readReleaseOperation(
      {
        GITHUB_ACTOR: "maksymshostak",
        OPERATION_JSON: original.toString("utf8"),
        OPERATION_SHA: decisionSha256,
        QUALIFICATION_SHA: qualificationSha256,
      },
      qualified,
      { allowHistoricalController: true },
    );
    assert.equal(parent.operationId, operation.originalOperationId);
    assert.equal(parent.releaseId, operation.releaseId);
    assert.deepEqual(parent.targets, operation.targets);
    assert.deepEqual(parent.targetIntegrities, operation.targetIntegrities);
    assert.ok(
      observedTime(parent.acceptedAt) <= observedTime(operation.acceptedAt),
    );
    operation = parent;
  }
  assert.ok(
    operations.includes(operation.operation),
    "Unexpected release operation or incomplete original lineage",
  );
  return operation;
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
  const original = originalOperation(
    record,
    qualified,
    qualificationSha256,
    operations,
  );
  const introduced = observedTime(
    original.acceptedAt,
    "Missing original release decision time",
  );
  const verifiedAt = observedTime(
    record.verifiedAt,
    "Missing verified provider completion time",
  );
  assert.ok(
    verifiedAt >= observedTime(operation.acceptedAt),
    "Completion predates its authorized decision",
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
  const names = Object.keys(archives).sort();
  for (const name of operation.scope.npm) assert.ok(names.includes(name));
  assert.equal(new Set(operation.scope.npm).size, operation.scope.npm.length);
  if (original.operation === "restore" || original.operation === "promote")
    assert.deepEqual(
      [...original.scope.npm].sort(),
      names,
      "Incomplete authorized npm writer scope",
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
  if (githubWriterRequired(operation))
    assert.ok(originalWriters.github, "Missing original GitHub writer");
  else assert.equal(originalWriters.github, null);
  for (const [service, writer] of Object.entries(originalWriters)) {
    if (writer === null) continue;
    assert.equal(writer.repository, repository);
    assert.equal(writer.workflow, promotionWorkflow);
    if (qualified.schemaVersion === 3 || writer.version !== undefined)
      assert.equal(writer.version, qualified.version);
    assert.equal(writer.job, service);
    assert.match(writer.run, providerId);
    assert.match(writer.attempt, providerId);
    assert.equal(writer.controller, operation.controller);
    assert.equal(writer.operationId, operation.operationId);
    assert.equal(writer.source, qualified.source);
    assert.equal(writer.manifestSha256, qualified.manifestSha256);
    assert.equal(writer.decisionSha256, record.decisionSha256);
  }
  assert.deepEqual(Object.keys(originalWriters).sort(), ["github", "npm"]);
  return {
    operationId: record.operationId,
    releaseId: release.id,
    original,
    introduced,
    verifiedAt,
  };
}

export function verifyLegacyInstallOriginals(
  directory,
  receipt,
  platform,
  legacy,
  retained,
) {
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.platform, platform);
  assert.equal(receipt.version, legacy.version);
  assert.equal(receipt.source, legacy.source);
  assert.deepEqual(receipt.host, {
    node: "v" + nodeSupport.reference,
    npm: nodeSupport.consumerNpm,
    platform: platform.split("-")[0],
    architecture: "x64",
  });
  const installed = [corePackage, nativeReleasePackages[platform]];
  assert.deepEqual(
    receipt.archives,
    Object.fromEntries(
      installed.map((name) => [
        name,
        {
          sha256: retained[name].sha256,
          integrity: retained[name].integrity,
        },
      ]),
    ),
  );
  const prefix = "legacy-restore-" + platform + "-";
  const names = [
    "check.json",
    "format.json",
    "fresh-install.json",
    "fresh-lock.json",
    "offline-install.json",
    "offline-lock.json",
    "recheck.json",
  ];
  assert.deepEqual(Object.keys(receipt.originals).sort(), names);
  const get = (name) =>
    readPinned(directory, prefix + name, receipt.originals[name]);
  const freshLock = get("fresh-lock.json");
  assert.ok(
    freshLock.bytes.equals(get("offline-lock.json").bytes),
    "The legacy offline install changed the original lock bytes",
  );
  assert.equal(freshLock.value.lockfileVersion, 3);
  for (const [name, expected] of Object.entries(retained)) {
    const item = freshLock.value.packages["node_modules/" + name];
    assert.equal(item.version, legacy.version);
    assert.equal(item.integrity, expected.integrity);
    assert.equal(item.resolved, expected.tarball);
  }
  for (const [mode, offline] of [
    ["fresh", false],
    ["offline", true],
  ]) {
    const result = get(mode + "-install.json").value;
    assert.equal(result.exitCode, 0);
    assert.equal(result.offline, offline);
    assert.equal(result.lifecycleScripts, "disabled");
    assert.equal(result.lockSha256, hash(freshLock.bytes));
    const core = result.graph.dependencies[corePackage];
    assert.equal(core.version, legacy.version);
    for (const [role, name] of Object.entries(nativeReleasePackages))
      if (role === platform)
        assert.equal(core.dependencies[name].version, legacy.version);
      else assert.ok(!Object.hasOwn(core.dependencies, name));
  }
  assert.equal(receipt.document, "fused.md");
  for (const [name, command, status, writes] of [
    ["check", "check", 1, []],
    ["format", "format", 0, [receipt.document]],
    ["recheck", "check", 0, []],
  ]) {
    const result = get(name + ".json").value;
    assert.equal(result.schemaVersion, 5);
    assert.equal(result.package.name, corePackage);
    assert.equal(result.package.version, legacy.version);
    assert.equal(result.operation, command);
    assert.equal(result.operationStatus, "completed");
    assert.equal(result.exitCode, status);
    assert.deepEqual(result.selection.files, [receipt.document]);
    assert.deepEqual(result.writtenPaths, writes);
  }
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
  assert.deepEqual(
    Object.keys(qualifiedArchives(legacy)).sort(),
    Object.keys(retainedArchives).sort(),
  );
  for (const { package: name, sha256, integrity } of legacy.archives) {
    assert.equal(
      sha256,
      retainedArchives[name].sha256,
      `Original native SHA-256 differs: ${name}`,
    );
    assert.equal(
      integrity,
      retainedArchives[name].integrity,
      `Original native SRI differs: ${name}`,
    );
  }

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
    restoreOperation.original.priors[corePackage],
    stableVersion,
    "The restore must exercise the qualified core-only to native boundary",
  );
  assert.equal(
    restoreOperation.original.priorGithubLatest,
    stableOperation.releaseId,
  );
  assert.ok(
    restoreOperation.introduced > stableOperation.verifiedAt,
    "Actual restore was authorized before the stable completion",
  );
  const rehearsal = readPinned(
    directory,
    "legacy-restore-rehearsal.json",
    review.readiness.restore.observedAssignmentsSha256,
  ).value;
  assert.equal(rehearsal.schemaVersion, 1);
  assert.equal(rehearsal.kind, "pre-stage-restore-rehearsal");
  assert.deepEqual(rehearsal.candidate, review.readiness.artifact);
  assert.equal(rehearsal.restoreSource, legacy.source);
  assert.equal(rehearsal.restoreVersion, legacy.version);
  assert.deepEqual(
    rehearsal.assignments,
    Object.fromEntries(
      legacy.archives.map(({ package: name }) => [name, legacy.version]),
    ),
  );
  assert.deepEqual(rehearsal.platforms, review.readiness.restore.platforms);
  assert.ok(
    observedTime(rehearsal.observedAt) <= observedTime(review.acceptedAt),
    "Restore rehearsal postdates the pre-stage review",
  );
  assert.ok(
    observedTime(review.acceptedAt) <= stableOperation.introduced,
    "Stable promotion predates the pre-stage review",
  );
  assert.deepEqual(
    review.readiness.restore.originalIntegrities,
    qualifiedArchives(legacy),
  );
  for (const platform of platforms) {
    const source = review.readiness.restore.platforms[platform];
    const receipt = readPinned(
      directory,
      "legacy-restore-" + platform + ".json",
      source.originalsSha256,
    ).value;
    verifyLegacyInstallOriginals(
      directory,
      receipt,
      platform,
      legacy,
      retainedArchives,
    );
  }
  return {
    version: stable.version,
    source: stable.source,
    coreIntegrity: core.integrity,
    performanceAdmissionSha256: pins["performance-admission.json"],
    stableOperation: stableOperation.operationId,
    restoreOperation: restoreOperation.operationId,
  };
}
