// SPDX-License-Identifier: AGPL-3.0-only
/** Bind an unchanged request journal to the independently verified public tuple. */
import assert from "node:assert/strict";
import { hash } from "./release-bytes.js";
import {
  recordedReleaseChannel,
  releaseChannel,
  releaseContract,
} from "./release-coordinates.js";
import { stagingStepNames } from "./publication-steps.js";
import { publicationUploadStep } from "./publication-upload.js";
import {
  attemptedPublicationJobs,
  authenticatePublicationAttempts,
  coreStagingRequest,
  verifyCompletedCoreStage,
  verifyFirstStagingAttempt,
} from "./publication-attempts.js";

function uniquePublication(history, run, missing) {
  const entries = history.filter(
    (entry) => String(entry.run.id) === String(run),
  );
  assert.equal(entries.length, 1, missing);
  return entries[0];
}

function retainedAdmission(origins, qualified, version, provider, snapshot) {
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
  verifyFirstStagingAttempt(admission, {
    publicationRun: current.run,
    publicationAttempt: admissionAttempt,
    head: current.controlSource,
  });
  assert.equal(
    admission.attempts.at(-1).jobs.jobs.find(({ name }) => name === "admit")
      ?.id,
    admit.id,
    "Admission snapshot must belong to the completed admission job",
  );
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
  assert.equal(entry.run.head_branch, "main");
  assert.equal(entry.run.event, "workflow_dispatch");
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

function verifyRetainedWriter(history, origin, version, manifestSha256) {
  const entry = uniquePublication(
    history,
    origin.run,
    "Missing or ambiguous original staging history",
  );
  const effects = completedPublicationEffects(entry);
  const writers = effects.filter(
    (job) =>
      job.name === "stage" &&
      String(job.run_attempt) === String(origin.attempt),
  );
  assert.equal(
    writers.length,
    1,
    "Missing or ambiguous original core staging effect",
  );
  assert.equal(
    writers[0].head_sha,
    origin.source,
    "Original staging source differs from retained origin",
  );
  assert.notEqual(
    coreStagingRequest(writers[0], version).conclusion,
    "skipped",
  );
  assert.equal(entry.manifestSha256, manifestSha256);
}

function verifyRetainedPredecessor(history, recovery, version, manifestSha256) {
  const entry = uniquePublication(
    history,
    recovery.run,
    "Missing or ambiguous recovery publication history",
  );
  const effects = completedPublicationEffects(entry);
  if (effects.length) {
    assert.equal(
      effects.length,
      1,
      "Recovery requires its exact prior staging effect",
    );
    assert.equal(String(effects[0].run_attempt), recovery.attempt);
    coreStagingRequest(effects[0], version);
    assert.equal(entry.manifestSha256, manifestSha256);
    assert.equal(
      entry.originsSha256,
      recovery.originsSha256,
      "Recovery origin-map digest differs from archived history",
    );
  } else {
    const attempt = entry.attempts.find(
      ({ run }) => String(run.run_attempt) === recovery.attempt,
    );
    const stage = attempt?.jobs.jobs.find(({ name }) => name === "stage");
    assert.ok(stage, "Missing skipped recovery staging job");
    assert.equal(coreStagingRequest(stage, version).conclusion, "skipped");
    // A no-write summary can omit the predecessor map. The immutable final
    // map supplies the link and the writer supplies the original effect.
    if (entry.manifestSha256 !== null)
      assert.equal(entry.manifestSha256, manifestSha256);
    if (entry.originsSha256 !== null)
      assert.equal(entry.originsSha256, recovery.originsSha256);
  }
}

export function verifyRetainedStageHistory(
  origins,
  qualified,
  version,
  { stagingProvider, publicationHistory },
) {
  const [origin] = origins.records;
  assert.equal(
    origin.state,
    "retained",
    "Original review requires a retained staging origin",
  );
  assert.ok(
    origins.recovery,
    "Ordinary publication cannot admit mixed origins",
  );
  assert.match(origins.recovery.originsSha256, /^[a-f0-9]{64}$/u);
  assert.ok(stagingProvider, "Missing archived staging provider");
  assert.ok(publicationHistory, "Missing archived publication history");
  const current = retainedAdmission(
    origins,
    qualified,
    version,
    stagingProvider,
    publicationHistory,
  );
  const { history } = publicationHistory;
  verifyRetainedWriter(history, origin, version, qualified.manifestSha256);
  verifyRetainedPredecessor(
    history,
    origins.recovery,
    version,
    qualified.manifestSha256,
  );
  return current;
}

/** Validate the original request independently of later public reconciliation. */
export function readStagingJournal(journal, archive, origin, qualified) {
  const current = releaseContract(archive.version).kind === "core-only";
  const channel = current
    ? releaseChannel(qualified.channel)
    : recordedReleaseChannel(qualified.channel);
  let originalOrigin, originalDecision;
  if (current) {
    assert.equal(
      journal.at(-1),
      10,
      "Incomplete original core staging journal",
    );
    assert.ok(qualified.decision, "Core staging decision is required");
    originalOrigin =
      origin.state === "retained" ? { ...origin, state: "planned" } : origin;
    originalDecision = {
      channel,
      reviewSha256: origin.reviewSha256,
      operationId: qualified.decision.operationId,
    };
  }
  const records = journal
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(
    records.length === 1 || records.length === 2,
    "Invalid staging journal length",
  );
  assert.equal(records[0].state, "attempted");
  if (records.length === 2)
    assert.ok(
      ["outcome-unknown", "staged-awaiting-owner"].includes(records[1].state),
    );
  for (const record of records) {
    for (const key of ["package", "version", "sha256", "integrity"])
      assert.equal(
        record[key],
        archive[key],
        `Staging journal ${key} mismatch`,
      );
    assert.equal(record.tag, channel);
    if (current) {
      assert.equal(record.schemaVersion, 2);
      assert.deepEqual(
        record.origin,
        originalOrigin,
        "Original staging origin differs",
      );
      assert.deepEqual(
        record.decision,
        originalDecision,
        "Original staging decision differs",
      );
    } else {
      if (qualified.decision) {
        assert.equal(record.decision.reviewSha256, origin.reviewSha256);
        assert.equal(
          record.decision.operationId,
          qualified.decision.operationId,
        );
        assert.equal(record.decision.channel, qualified.channel);
      }
      for (const key of ["source", "run", "attempt"])
        assert.equal(String(record.origin[key]), String(origin[key]));
    }
    if (record.state === "staged-awaiting-owner")
      assert.ok(
        typeof record.stageId === "string" &&
          record.stageId.length > 0 &&
          record.stageId.length <= 256 &&
          !/[\r\n]/u.test(record.stageId),
      );
  }
  return records;
}

/** A failed native-only stage may carry completed effects solely after the upload boundary. */
export function verifyFailedNativeStage({
  run,
  jobs,
  release,
  origins,
  journalFor,
}) {
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "failure");
  assert.equal(jobs.total_count, jobs.jobs.length);
  assert.equal(
    origins.recovery,
    null,
    "Expected the original native staging dispatch",
  );
  const roles = [
    "admit",
    origins.schemaVersion === 2 ? "decision" : "review",
    "retained",
    "stage",
  ];
  assert.deepEqual(jobs.jobs.map(({ name }) => name).sort(), roles.sort());
  for (const job of jobs.jobs) {
    assert.equal(job.run_id, run.id);
    assert.equal(job.run_attempt, run.run_attempt);
    assert.equal(job.head_sha, run.head_sha);
    assert.equal(job.status, "completed");
    if (job.name === "retained") {
      assert.equal(job.conclusion, "skipped");
      assert.ok(
        !job.steps?.length,
        "Skipped retained job cannot contain effects",
      );
    } else if (job.name !== "stage") assert.equal(job.conclusion, "success");
  }
  const stage = jobs.jobs.find(({ name }) => name === "stage");
  assert.equal(stage.conclusion, "failure");
  const upload = publicationUploadStep(stage);
  assert.ok(upload, "Original staging evidence upload is missing");
  assert.equal(
    upload.conclusion,
    "failure",
    "Stage failed for a reason other than evidence upload",
  );
  const failedAfterRequests = stage.steps.indexOf(upload);
  const steps = stagingStepNames(stage).map((name, index) => {
    const matches = stage.steps.filter((step) => step.name === name);
    assert.equal(matches.length, 1, "Incomplete native request steps");
    assert.equal(matches[0].conclusion, index < 2 ? "success" : "skipped");
    assert.ok(stage.steps.indexOf(matches[0]) < failedAfterRequests);
    return matches[0];
  });
  assert.ok(stage.steps.indexOf(steps[0]) < stage.steps.indexOf(steps[1]));
  for (const step of stage.steps) {
    assert.equal(step.status, "completed");
    assert.ok(
      step === upload || ["success", "skipped"].includes(step.conclusion),
    );
  }
  assert.equal(origins.artifactSource, release.source.head);
  assert.equal(origins.version, release.version);
  assert.equal(origins.controlSource, run.head_sha);
  assert.equal(String(origins.run), String(run.id));
  assert.equal(String(origins.attempt), String(run.run_attempt));
  const ids = new Set();
  for (const archive of release.archives.slice(0, 2)) {
    const origin = origins.records.find(
      ({ package: name }) => name === archive.package,
    );
    assert.equal(origin?.state, "planned");
    assert.equal(origin.source, run.head_sha);
    assert.equal(String(origin.run), String(run.id));
    assert.equal(String(origin.attempt), String(run.run_attempt));
    if (origins.decision)
      assert.equal(origin.reviewSha256, origins.decision.reviewSha256);
    const journal = journalFor?.(archive.name);
    assert.ok(
      journal?.at(-1) === 10,
      `Missing complete original native receipt for ${archive.name}`,
    );
    const records = readStagingJournal(journal, archive, origin, {
      decision: origins.decision,
      channel: origins.decision?.channel,
    });
    assert.equal(
      records[1]?.state,
      "staged-awaiting-owner",
      "Native staging request is unresolved",
    );
    assert.ok(
      !ids.has(records[1].stageId),
      "Duplicate native staging receipt ID",
    );
    ids.add(records[1].stageId);
  }
}

/** Revalidate failed original native evidence at the downstream consumer. */
export function verifyNativeOriginArtifact({
  release,
  manifestSha,
  continued,
  original,
  file,
}) {
  const { run, inventory: jobs } = original;
  if (
    run.conclusion !== "failure" ||
    !jobs.jobs.some(({ name }) => name === "stage")
  )
    return;
  const origins = JSON.parse(file("frozen-release/publication-origins.json"));
  if (origins.recovery !== null) return;
  assert.equal(hash(file("frozen-release/release-manifest.json")), manifestSha);
  assert.equal(origins.manifestSha, manifestSha);
  assert.equal(String(origins.candidateRun), String(continued.candidateRun));
  verifyFailedNativeStage({
    run,
    jobs,
    release,
    origins,
    journalFor: (name) => file(`staging-journal/${name}.jsonl`),
  });
  for (const origin of origins.records.slice(0, 2))
    assert.deepEqual(
      continued.records.find(({ package: name }) => name === origin.package),
      { ...origin, state: "retained" },
      "Continuation replaced an original native origin",
    );
}

export function bindStagingReconciliation(
  journal,
  archive,
  origin,
  qualified,
  originalReview,
) {
  const records = readStagingJournal(journal, archive, origin, qualified);
  if (
    releaseContract(archive.version).kind === "core-only" &&
    origin.reviewSha256 !== qualified.decision.reviewSha256
  ) {
    assert.ok(
      typeof originalReview === "string" &&
        Buffer.byteLength(originalReview) <= 48 * 1024,
      "Missing original interrupted-stage review",
    );
    assert.equal(
      hash(originalReview),
      origin.reviewSha256,
      "Original interrupted-stage review differs",
    );
  } else assert.equal(originalReview, undefined);
  // Callers first verify the complete public reports and their successful native
  // provider jobs. This binding retains that proof without rewriting lost-response
  // history or implementing another signature verifier.
  const reports = Object.fromEntries(
    Object.entries(qualified.reports)
      .filter(([, report]) => report.qualification === "public registry")
      .map(([name, report]) => [name, report.sha256]),
  );
  assert.ok(
    Object.keys(reports).length > 0,
    "Public reconciliation evidence is required",
  );
  return {
    schemaVersion: 1,
    package: archive.package,
    version: archive.version,
    sha256: archive.sha256,
    integrity: archive.integrity,
    origin: {
      source: origin.source,
      run: String(origin.run),
      attempt: String(origin.attempt),
    },
    journalSha256: hash(journal),
    requestState: records.at(-1).state,
    ...(originalReview !== undefined && { originalReview }),
    publicQualification: qualified.publication,
    reports,
  };
}
