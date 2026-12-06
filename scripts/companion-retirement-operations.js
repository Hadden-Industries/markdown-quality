// SPDX-License-Identifier: AGPL-3.0-only
/** Match protected release completions to original signed-history operations and writers. */
import assert from "node:assert/strict";
import { hash } from "./release-bytes.js";
import { repository } from "./release-identity.js";
import { readReleaseOperation } from "./release-operation.js";
import { retainedFileBytes } from "./release-retained-artifacts.js";
import { verifyEffectJournal } from "./release-effects.js";
import { verifyServiceResult } from "./promotion-handoff.js";

const promotionWorkflow = ".github/workflows/promote-release.yml";
const completionJob = "Read-only release completion";
const providerId = /^[1-9]\d{0,15}$/u;

export function observedTime(
  value,
  message = "Missing verified provider time",
) {
  const time = Date.parse(value);
  assert.ok(Number.isFinite(time), message);
  return time;
}

function originalFile(entry, name) {
  const file = entry.files[name];
  assert.ok(file, "Missing protected writer original " + name);
  return retainedFileBytes(file);
}

function protectedEntry(
  writers,
  predicate,
  role,
  { allowFailed = false } = {},
) {
  const matches = writers.filter(predicate);
  assert.equal(
    matches.length,
    1,
    "Missing exact protected " + role + " original",
  );
  const [entry] = matches;
  const { run, job, artifact, attempt } = entry;
  assert.equal(run.path, promotionWorkflow);
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.head_branch, "main");
  assert.equal(run.repository.full_name, repository);
  assert.equal(run.head_repository.full_name, repository);
  assert.equal(run.actor.login.toLowerCase(), "maksymshostak");
  assert.equal(run.run_attempt, attempt);
  assert.equal(job.run_id, run.id);
  assert.equal(job.run_attempt, attempt);
  assert.equal(entry.inventory.total_count, entry.inventory.jobs.length);
  const originalJob = entry.inventory.jobs.filter(
    (candidate) => candidate.id === job.id,
  );
  assert.deepEqual(
    originalJob,
    [job],
    "The protected job differs from its original attempt inventory",
  );
  assert.equal(job.head_sha, run.head_sha);
  assert.equal(job.status, "completed");
  assert.ok(
    (allowFailed
      ? ["success", "failure", "cancelled", "timed_out"]
      : ["success"]
    ).includes(job.conclusion),
  );
  assert.equal(
    artifact.name,
    (role === completionJob ? "release-completion" : role + "-operation") +
      "-" +
      attempt,
  );
  assert.equal(artifact.workflow_run.id, run.id);
  assert.equal(artifact.workflow_run.head_sha, run.head_sha);
  assert.equal(artifact.workflow_run.repository_id, run.repository.id);
  assert.equal(
    artifact.workflow_run.head_repository_id,
    run.head_repository.id,
  );
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/u);
  return entry;
}

function matchService(writers, service, context, jobId, allowFailed = false) {
  assert.equal(context.job, service);
  for (const field of ["run", "attempt"])
    assert.match(context[field], providerId);
  return protectedEntry(
    writers,
    (entry) =>
      entry.run.path === promotionWorkflow &&
      entry.job.name === service &&
      String(entry.run.id) === context.run &&
      String(entry.attempt) === context.attempt &&
      entry.run.head_sha === context.controller &&
      (jobId === undefined || String(entry.job.id) === jobId),
    service,
    { allowFailed },
  );
}

function parseOperation(
  bytes,
  qualificationSha256,
  qualified,
  digest,
  controller,
) {
  return readReleaseOperation(
    {
      GITHUB_ACTOR: "maksymshostak",
      GITHUB_SHA: controller,
      OPERATION_JSON: bytes.toString("utf8"),
      OPERATION_SHA: digest,
      QUALIFICATION_SHA: qualificationSha256,
    },
    qualified,
  ).operation;
}

function originalOperation(
  record,
  qualified,
  qualificationSha256,
  operations,
  writers,
) {
  let operation = record.operation;
  const ancestry = record.continuation ?? [];
  const seen = new Set([operation.operationId]);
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
    const selection = ancestor.writer;
    assert.match(selection.job, providerId);
    assert.equal(ancestor.journalSha256, operation.originalJournalSha256);
    const original = Buffer.from(ancestor.operationBase64, "base64");
    assert.equal(original.toString("base64"), ancestor.operationBase64);
    const decisionSha256 = operation.originalDecisionSha256;
    assert.equal(hash(original), decisionSha256);
    const controller = JSON.parse(original).controller;
    const entry = matchService(
      writers,
      "npm",
      { ...selection, job: "npm", controller },
      selection.job,
      true,
    );
    assert.ok(originalFile(entry, "operation.json").equals(original));
    const journal = originalFile(entry, "effects.jsonl");
    assert.equal(hash(journal), ancestor.journalSha256);
    const context = JSON.parse(
      journal.toString("utf8").split("\n", 1)[0],
    ).context;
    const parent = parseOperation(
      original,
      qualificationSha256,
      qualified,
      decisionSha256,
      entry.run.head_sha,
    );
    verifyWriter(context, parent, "npm", entry, decisionSha256);
    assert.ok(
      verifyEffectJournal(journal, context).every(
        ({ provider }) => provider === "npm",
      ),
    );
    assert.equal(parent.operationId, operation.originalOperationId);
    assert.ok(!seen.has(parent.operationId), "Cyclic protected continuation");
    seen.add(parent.operationId);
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

function verifyWriter(writer, operation, service, entry, decisionSha256) {
  assert.equal(writer.repository, repository);
  assert.equal(writer.workflow, promotionWorkflow);
  if (operation.schemaVersion === 2 || writer.version !== undefined)
    assert.equal(writer.version, operation.version);
  assert.equal(writer.job, service);
  assert.equal(writer.run, String(entry.run.id));
  assert.equal(writer.attempt, String(entry.attempt));
  assert.equal(writer.controller, operation.controller);
  assert.equal(writer.controller, entry.run.head_sha);
  assert.equal(writer.operationId, operation.operationId);
  assert.equal(writer.source, operation.source);
  assert.equal(writer.manifestSha256, operation.manifestSha256);
  assert.equal(writer.decisionSha256, decisionSha256);
}

function effectTargets(npmResultSha256, operation, npm, github) {
  assert.deepEqual(npm.record.operation, operation);
  assert.deepEqual(github.record.operation, operation);
  assert.deepEqual(npm.record.labels, operation.targets);
  assert.equal(npm.record.qualificationSha256, operation.qualificationSha256);
  assert.deepEqual(npm.record.archive, github.record.archive);
  assert.equal(github.record.npmResultSha256, npmResultSha256);
  const scope = operation.scope.npm;
  for (const name of scope) {
    const actual = npm.effects.filter(({ subject }) => subject === name);
    if (actual.length === 0)
      assert.ok(
        operation.noops?.includes(name) ||
          npm.record.settled?.[name] === operation.targets[name],
        "Missing protected npm effect",
      );
    else {
      assert.equal(actual.length, 1);
      const [effect] = actual;
      assert.equal(effect.step, "npm/" + name);
      assert.equal(effect.operation, "set-label");
      assert.equal(effect.prior, operation.priors[name]);
      assert.equal(effect.target, operation.targets[name]);
      assert.equal(effect.integrity, operation.targetIntegrities[name]);
    }
  }
  assert.ok(npm.effects.every(({ subject }) => scope.includes(subject)));
  const changes =
    operation.priorGithubLatest !== operation.targetGithubLatest ||
    operation.priorPrerelease !== operation.targetPrerelease;
  assert.equal(github.effects.length, changes ? 1 : 0);
  if (changes) {
    assert.equal(operation.scope.github, true);
    const [effect] = github.effects;
    assert.equal(effect.subject, operation.releaseId);
    assert.equal(effect.operation, "classify-release");
    assert.deepEqual(effect.prior, {
      latest: operation.priorGithubLatest,
      prerelease: operation.priorPrerelease,
    });
    assert.deepEqual(effect.target, {
      latest: operation.targetGithubLatest,
      prerelease: operation.targetPrerelease,
    });
  }
}

/** Reopen the original successful read-only job and both protected writer journals. */
export function readProtectedCompletion({
  bytes,
  qualified,
  qualificationSha256,
  operations,
  writers,
}) {
  const record = JSON.parse(bytes);
  const { operation: claimed, lastConfirmed, originalWriters } = record;
  assert.equal(
    record.status,
    "complete",
    "The protected release readback must have completed",
  );
  const completion = protectedEntry(
    writers,
    (entry) =>
      entry.run.path === promotionWorkflow &&
      entry.job.name === completionJob &&
      entry.files["completion.json"]?.sha256 === hash(bytes),
    completionJob,
  );
  assert.ok(originalFile(completion, "completion.json").equals(bytes));
  assert.deepEqual(Object.keys(originalWriters).sort(), ["github", "npm"]);
  const entries = {
    npm: matchService(writers, "npm", originalWriters.npm),
    github: matchService(writers, "github", originalWriters.github),
  };
  assert.equal(
    originalWriters.github.run,
    originalWriters.npm.run,
    "Completion writers must belong to the same protected operation run",
  );
  assert.ok(
    Number(originalWriters.npm.attempt) <=
      Number(originalWriters.github.attempt),
    "GitHub writer must follow its original npm writer",
  );
  if (completion.run.id === entries.github.run.id)
    assert.ok(completion.attempt >= entries.github.attempt);
  const originalBytes = originalFile(entries.npm, "operation.json");
  assert.ok(
    originalFile(entries.github, "operation.json").equals(originalBytes),
    "Protected writers used different owner decision bytes",
  );
  const operation = parseOperation(
    originalBytes,
    qualificationSha256,
    qualified,
    record.decisionSha256,
    entries.npm.run.head_sha,
  );
  assert.deepEqual(operation, claimed);
  assert.equal(operation.label, "latest");
  assert.equal(operation.operationId, record.operationId);
  const original = originalOperation(
    record,
    qualified,
    qualificationSha256,
    operations,
    writers,
  );
  const introduced = observedTime(original.acceptedAt);
  const verifiedAt = observedTime(record.verifiedAt);
  const finished = (entry) => observedTime(entry.job.completed_at);
  const started = (entry) => observedTime(entry.job.started_at);
  assert.ok(
    observedTime(operation.acceptedAt) <= started(entries.npm) &&
      finished(entries.npm) <= started(entries.github) &&
      finished(entries.github) <= started(completion) &&
      started(completion) <= verifiedAt &&
      verifiedAt < finished(completion) + 1_000,
    "Protected writers and independent verification do not establish chronological completion",
  );
  const services = {};
  for (const [service, entry] of Object.entries(entries)) {
    const context = originalWriters[service];
    verifyWriter(context, operation, service, entry, record.decisionSha256);
    services[service] = verifyServiceResult(
      service,
      originalFile(entry, service + "-result.json"),
      originalFile(entry, "effects.jsonl"),
      context,
    );
  }
  effectTargets(
    hash(originalFile(entries.npm, "npm-result.json")),
    operation,
    services.npm,
    services.github,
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
  assert.deepEqual(
    lastConfirmed.npm,
    operation.targets,
    "Completed provider labels differ from the qualified family",
  );
  return {
    operationId: operation.operationId,
    releaseId: release.id,
    original,
    introduced,
    verifiedAt,
    controller: operation.controller,
    writerArchive: services.npm.record.archive,
  };
}
