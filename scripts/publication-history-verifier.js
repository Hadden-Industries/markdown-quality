// SPDX-License-Identifier: AGPL-3.0-only
/** Shared staging evidence checks for producer and archived observations. */
import assert from "node:assert/strict";
import { hash } from "./release-bytes.js";
import { releaseVersion } from "./release-coordinates.js";

import {
  attemptedPublicationJobs,
  authenticatePublicationAttempts,
  coreStagingRequest,
  verifyCompletedCoreStage,
  verifyFirstStagingAttempt,
  verifyPrewriteAttempt,
} from "./publication-attempts.js";

export function collectRetainedRunIds(map, recoveryRun) {
  const runs = map.records
    .filter((record) => record.state === "retained")
    .map((record) => record.run);
  return [...new Set([recoveryRun, ...runs].filter(Boolean).map(String))];
}

export function verifyActiveAdmission(entry, observed, completed) {
  assert.deepEqual(
    entry.jobs,
    observed.jobs,
    "Contradictory admission inventory",
  );
  const { jobs } = entry.attempts.at(-1);
  const admit = jobs.jobs.find((job) => job.name === "admit");
  assert.equal(admit?.status, "in_progress", "Expected an executing admission");
  assert.equal(admit.conclusion, null);
  if (completed)
    assert.equal(
      admit.id,
      completed.id,
      "Admission snapshot must belong to the completed admission job",
    );
  assert.equal(
    attemptedPublicationJobs(jobs).length,
    0,
    "Admission snapshot contains a possible publication",
  );
}

function uniquePublication(history, run, missing) {
  const entries = history.filter(
    (entry) => String(entry.run.id) === String(run),
  );
  assert.equal(entries.length, 1, missing);
  return entries[0];
}

export function verifyAdmissionSnapshot({
  origins,
  qualified,
  version,
  provider,
  snapshot,
}) {
  const { run, jobs, attempts } = authenticatePublicationAttempts(
    provider.run,
    provider.attempts,
  );
  assert.deepEqual(jobs, provider.jobs);
  assert.equal(run.head_branch, "main");
  assert.equal(run.event, "workflow_dispatch");
  const { admit, stage } = verifyCompletedCoreStage(run, jobs, version, true);
  const current = {
    run: String(run.id),
    attempt: String(run.run_attempt),
    controlSource: run.head_sha,
  };
  const admissionAttempt = String(admit.run_attempt);
  assert.equal(String(stage.run_attempt), current.attempt);
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.run, current.run);
  assert.equal(snapshot.attempt, admissionAttempt);
  assert.equal(snapshot.manifestSha256, qualified.manifestSha256);
  assert.ok(Array.isArray(snapshot.history));
  const admission = uniquePublication(
    snapshot.history,
    current.run,
    "Missing or ambiguous current publication history",
  );
  const observed = verifyFirstStagingAttempt(admission, {
    publicationRun: current.run,
    publicationAttempt: admissionAttempt,
    head: current.controlSource,
  });
  verifyActiveAdmission(admission, observed, admit);
  for (const prior of attempts.slice(0, -1))
    assert.equal(
      attemptedPublicationJobs(prior.jobs).length,
      0,
      "A prior staging effect precludes reusing admission",
    );
  if (admissionAttempt === current.attempt) {
    assert.equal(snapshot.originsSha256, qualified.originsSha256);
  } else {
    // Both producer paths serialize the origin map with the same indentation
    // and final LF. Only planned stages change their execution attempt.
    const bytes = (map) => Buffer.from(JSON.stringify(map, null, 2) + "\n");
    const admitted = {
      ...origins,
      attempt: admissionAttempt,
      records: origins.records.map((record) =>
        record.state === "planned"
          ? { ...record, attempt: admissionAttempt }
          : record,
      ),
    };
    assert.equal(hash(bytes(origins)), qualified.originsSha256);
    assert.equal(
      hash(bytes(admitted)),
      snapshot.originsSha256,
      "Rebound origin map differs from its admitted snapshot",
    );
  }
  return current;
}

function completedPublicationEffects(entry) {
  assert.equal(entry.run.status, "completed");
  for (const { jobs } of entry.attempts) {
    for (const job of jobs.jobs)
      if (["stage", "publish"].includes(job.name))
        assert.equal(job.status, "completed", "Unresolved publisher job");
    attemptedPublicationJobs(jobs);
  }
  const { executions } = authenticatePublicationAttempts(
    entry.run,
    entry.attempts,
  );
  const effects = attemptedPublicationJobs({
    total_count: executions.length,
    jobs: executions,
  });
  assert.deepEqual(entry.jobs, { total_count: effects.length, jobs: effects });
  return effects;
}

export function verifyRetainedHistoryChain({
  history,
  currentRun,
  origin,
  recovery,
  version,
  manifestSha256,
}) {
  const writer = uniquePublication(
    history,
    origin.run,
    "Missing or ambiguous original staging history",
  );
  const effects = completedPublicationEffects(writer);
  assert.equal(writer.run.head_branch, "main");
  assert.equal(writer.run.event, "workflow_dispatch");
  if (writer.version !== undefined) assert.equal(writer.version, version);
  assert.equal(
    effects.length,
    1,
    "Missing or ambiguous original core staging effect",
  );
  const [effect] = effects;
  assert.equal(String(effect.run_attempt), String(origin.attempt));
  if (Object.hasOwn(writer, "uploadAttempt"))
    assert.equal(
      writer.uploadAttempt,
      String(effect.run_attempt),
      "Writer upload attempt differs from its effect",
    );
  assert.equal(
    effect.head_sha,
    origin.source,
    "Original staging source differs from retained origin",
  );
  assert.notEqual(coreStagingRequest(effect, version).conclusion, "skipped");
  assert.equal(writer.manifestSha256, manifestSha256);
  assert.match(writer.originsSha256, /^[a-f0-9]{64}$/u);
  for (const entry of history) {
    if (entry === writer || String(entry.run.id) === String(currentRun))
      continue;
    const competing = completedPublicationEffects(entry);
    if (!competing.length) continue;
    assert.equal(
      competing.length,
      1,
      "Multiple publication executions require reconciliation",
    );
    assert.equal(entry.run.head_branch, "main");
    assert.match(entry.manifestSha256, /^[a-f0-9]{64}$/u);
    assert.ok(
      typeof entry.version === "string" && entry.version.length,
      "Unavailable version for another publication effect",
    );
    assert.ok(
      releaseVersion(entry.version) !== version &&
        entry.manifestSha256 !== manifestSha256,
      "Competing publication effect",
    );
  }
  if (String(recovery.run) === String(origin.run)) {
    assert.equal(String(recovery.attempt), String(origin.attempt));
    assert.equal(
      writer.originsSha256,
      recovery.originsSha256,
      "Recovery origin-map digest differs from archived history",
    );
    return;
  }
  const entry = uniquePublication(
    history,
    recovery.run,
    "Missing or ambiguous recovery publication history",
  );
  verifyPrewriteAttempt(entry, {
    run: recovery.run,
    attempt: recovery.attempt,
    source: entry.run.head_sha,
  });
  assert.equal(
    entry.uploadAttempt,
    recovery.attempt,
    "Missing or inconsistent predecessor upload attempt",
  );
  assert.equal(entry.manifestSha256, manifestSha256);
  assert.equal(entry.originsSha256, recovery.originsSha256);
  assert.ok(entry.uploadRecovery, "Missing predecessor recovery link");
  if (String(entry.uploadRecovery.run) === String(origin.run))
    assert.deepEqual(
      entry.uploadRecovery,
      {
        run: origin.run,
        attempt: origin.attempt,
        originsSha256: writer.originsSha256,
      },
      "Predecessor recovery link differs from original writer",
    );
}
