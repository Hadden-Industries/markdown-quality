// SPDX-License-Identifier: AGPL-3.0-only
/** Shared staging evidence checks for producer and archived observations. */
import assert from "node:assert/strict";
import { sameWriterRun } from "./release-writer-inventory.js";
import { hash } from "./release-bytes.js";
import {
  releaseVersion,
  releaseContract,
  verifyReleaseManifestMembership,
  releaseChannel,
  recordedReleaseChannel,
} from "./release-coordinates.js";
import { inventoryIdentity, sameJobExecution } from "./github-job-execution.js";
import { publicationUploadStep } from "./publication-upload.js";
import { stagingStepNames } from "./publication-steps.js";

import {
  attemptedPublicationJobs,
  authenticatePublicationAttempts,
  coreStagingRequest,
  verifyCompletedCoreStage,
  verifyFirstStagingAttempt,
  verifyPrewriteAttempt,
  unallocatedJob,
} from "./publication-attempts.js";

const keys = (value, expected) => {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort());
};
const oid = (value) => assert.match(value, /^[a-f0-9]{40}$/u);
const id = (value) => assert.match(String(value), /^[1-9]\d{0,15}$/u);
export function validatePublicationOrigins(map, expected, archives) {
  keys(map, [
    "schemaVersion",
    "version",
    "artifactSource",
    "manifestSha",
    "candidateRun",
    "controlSource",
    "run",
    "attempt",
    "recovery",
    "records",
    ...(map.schemaVersion === 2 ? ["decision"] : []),
  ]);
  assert.ok([1, 2].includes(map.schemaVersion));
  if (map.schemaVersion === 2) {
    keys(map.decision, ["channel", "reviewSha256", "operationId"]);
    releaseChannel(map.decision.channel);
    assert.match(map.decision.reviewSha256, /^[a-f0-9]{64}$/u);
    assert.match(
      map.decision.operationId,
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u,
    );
    if (expected.decision !== undefined)
      assert.deepEqual(map.decision, expected.decision);
  }
  for (const name of [
    "version",
    "artifactSource",
    "manifestSha",
    "candidateRun",
    "controlSource",
    "run",
    "attempt",
  ])
    assert.equal(
      String(map[name]),
      String(expected[name]),
      `Publication map ${name} mismatch`,
    );
  oid(map.artifactSource);
  oid(map.controlSource);
  assert.match(map.manifestSha, /^[a-f0-9]{64}$/u);
  for (const name of ["candidateRun", "run", "attempt"]) id(map[name]);
  assert.deepEqual(map.recovery, expected.recovery);
  if (map.recovery !== null) {
    keys(map.recovery, ["run", "attempt", "originsSha256"]);
    id(map.recovery.run);
    id(map.recovery.attempt);
    assert.notEqual(String(map.recovery.run), String(map.run));
    assert.match(map.recovery.originsSha256, /^(?:|[a-f0-9]{64})$/u);
  }
  assert.ok(Array.isArray(map.records));
  assert.equal(map.records.length, archives.length);
  assert.deepEqual(
    map.records.map((record) => record.package),
    archives.map((archive) => archive.package),
  );
  for (const record of map.records) {
    keys(record, [
      "package",
      "source",
      "run",
      "attempt",
      "state",
      ...(map.schemaVersion === 2 ? ["reviewSha256"] : []),
    ]);
    if (map.schemaVersion === 2)
      assert.match(record.reviewSha256, /^[a-f0-9]{64}$/u);
    oid(record.source);
    id(record.run);
    id(record.attempt);
    assert.ok(["planned", "retained"].includes(record.state));
    if (record.state === "planned") {
      assert.equal(record.source, map.controlSource);
      assert.equal(String(record.run), String(map.run));
      assert.equal(String(record.attempt), String(map.attempt));
      if (map.schemaVersion === 2)
        assert.equal(record.reviewSha256, map.decision.reviewSha256);
    } else {
      assert.ok(
        map.recovery,
        "Ordinary publication cannot admit mixed origins",
      );
      assert.notEqual(String(record.run), String(map.run));
    }
  }
  return map;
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
      // Older native journals may omit these fields. A retained request was
      // originally issued as planned, under its original owner's review.
      for (const key of ["package", "state", "reviewSha256"])
        if (Object.hasOwn(record.origin, key))
          assert.equal(
            record.origin[key],
            key === "state" ? "planned" : origin[key],
            "Original staging origin differs",
          );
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

export function publicationSummary({
  run,
  jobs,
  attempts,
  manifestBytes,
  journalBytes,
  originsBytes,
  uploadReceipt,
}) {
  const uploaded = originsBytes ? JSON.parse(originsBytes) : null;
  return {
    run,
    jobs,
    attempts,
    version: manifestBytes ? JSON.parse(manifestBytes).version : null,
    manifestBase64: manifestBytes?.toString("base64"),
    journalBase64: journalBytes?.toString("base64"),
    journalSha256: journalBytes ? hash(journalBytes) : undefined,
    originsBase64: originsBytes?.toString("base64"),
    uploadReceipt,
    uploadAttempt: uploaded?.attempt ?? null,
    uploadRecovery: uploaded?.recovery ?? null,
    manifestSha256: manifestBytes ? hash(manifestBytes) : null,
    originsSha256: originsBytes ? hash(originsBytes) : null,
  };
}

export function historySchema(version) {
  return releaseContract(version).backend === "first-party" ? 2 : 1;
}

// Follow only links authenticated by the preceding upload. Independently
// observed attempts outside this chain are checked for competing writes.
export function recoveryPath(
  history,
  currentRun,
  origin,
  recovery,
  manifestSha256,
  version,
  continuing,
  artifacts = new Set(),
  memberDigests = new Map(),
) {
  const seen = new Set([String(currentRun)]);

  const path = [];
  let link = recovery;
  for (;;) {
    assert.ok(
      link && !seen.has(String(link.run)),
      "Missing or cyclic publication recovery link",
    );
    seen.add(String(link.run));
    const writer =
      origin.state === "retained" && String(link.run) === String(origin.run);
    const row = uniquePublication(
      history,
      link.run,
      writer
        ? "Missing or ambiguous original staging history"
        : "Missing or ambiguous recovery publication history",
    );
    assert.equal(row.manifestSha256, manifestSha256);
    if (row.manifestBase64 !== undefined) {
      const bytes = optionalMember(row.manifestBase64);
      assert.equal(
        hash(bytes),
        manifestSha256,
        "Selected publication manifest changed",
      );
      assert.equal(
        JSON.parse(bytes).version,
        version,
        "Selected publication version changed",
      );
    }
    assert.equal(
      row.originsSha256,
      link.originsSha256,
      "Recovery origin-map digest differs from archived history",
    );
    if (
      !writer ||
      historySchema(version) === 2 ||
      Object.hasOwn(row, "uploadAttempt")
    )
      assert.equal(
        row.uploadAttempt,
        link.attempt,
        "Missing or inconsistent upload attempt",
      );
    if (historySchema(version) === 2 || row.originsBase64 !== undefined) {
      assert.ok(row.originsBase64, "Unavailable original publication map");
      const bytes = optionalMember(row.originsBase64);
      assert.equal(hash(bytes), link.originsSha256);
      const map = JSON.parse(bytes);
      assert.equal(map?.schemaVersion, 2);
      validatePublicationOrigins(
        map,
        {
          version,
          artifactSource: continuing.artifactSource,
          candidateRun: continuing.candidateRun,
          run: link.run,
          attempt: link.attempt,
          controlSource: row.run.head_sha,
          manifestSha: manifestSha256,
          recovery: row.uploadRecovery,
          decision: {
            ...continuing.decision,
            reviewSha256: writer
              ? origin.reviewSha256
              : map.decision.reviewSha256,
          },
        },
        [origin],
      );
      assert.equal(map?.run, link.run);
      assert.equal(map.attempt, link.attempt);
      assert.equal(map.controlSource, row.run.head_sha);
      assert.equal(map.version, version);
      assert.equal(map.manifestSha, manifestSha256);
      assert.deepEqual(map.recovery, row.uploadRecovery);
      if (origin.state === "planned")
        assert.equal(map.records[0].state, "planned");
      else
        assert.deepEqual(map.records, [
          { ...origin, state: writer ? "planned" : "retained" },
        ]);
    }
    path.push(row);
    const selected = writer
      ? row.attempts[Number(link.attempt) - 1]
      : verifyPrewriteAttempt(row, {
          run: link.run,
          attempt: link.attempt,
          source: row.run.head_sha,
        });
    if (row.journalBase64 !== undefined || row.journalSha256 !== undefined) {
      assert.ok(writer, "No-write predecessor has a request journal");
      assert.ok(
        row.manifestBase64 && row.originsBase64,
        "Unavailable originals for supplied request journal",
      );
      verifyRequest(
        row,
        row.jobs.jobs[0],
        optionalMember(row.manifestBase64),
        optionalMember(row.originsBase64),
      );
    }
    if (historySchema(version) === 2 || row.uploadReceipt !== undefined) {
      verifyUpload(row, selected, writer, artifacts, memberDigests);
    }
    if (writer) {
      assert.equal(link.attempt, origin.attempt);
      return path;
    }
    link = row.uploadRecovery;
    if (origin.state === "planned" && link === null) return path;
  }
}

function verifyUpload(row, selected, writer, artifacts, memberDigests) {
  const link = {
    run: String(row.run.id),
    attempt: String(selected.run.run_attempt),
    originsSha256: row.originsSha256,
  };
  const { manifestSha256 } = row;
  const receipt = row.uploadReceipt;
  assert.ok(
    receipt && Number.isSafeInteger(receipt.id) && receipt.id > 0,
    "Missing original upload receipt",
  );
  assert.match(receipt.digest, /^sha256:[a-f0-9]{64}$/u);
  assert.match(manifestSha256, /^[a-f0-9]{64}$/u);
  assert.match(link.originsSha256, /^[a-f0-9]{64}$/u);
  assert.ok(
    !artifacts.has(receipt.id),
    "Upload artifact reused across publication runs",
  );
  artifacts.add(receipt.id);
  bindUploadDigest(
    memberDigests,
    receipt.digest,
    link.run,
    link.attempt,
    manifestSha256,
    link.originsSha256,
  );
  const job = selected.jobs.jobs.find((item) => item.id === receipt.job);
  if (writer)
    assert.equal(
      job?.id,
      row.jobs.jobs[0].id,
      "Writer receipt must identify the original stage",
    );
  assert.ok(
    job && ["admit", "stage"].includes(job.name),
    "Missing original upload execution for selected attempt",
  );
  const step = publicationUploadStep(job);
  assert.ok(
    ["success", "failure", "cancelled", "timed_out"].includes(job.conclusion),
    "Uploader did not execute",
  );
  assert.ok(sameJobExecution(job, job));
  assert.ok(
    job.status === "completed" &&
      step?.status === "completed" &&
      ["success", "failure"].includes(step.conclusion),
    "Unconfirmed upload",
  );
  const prefix =
    job.name === "admit"
      ? "publication-admission-"
      : "publication-source-and-manifest-";
  assert.deepEqual(receipt, {
    id: receipt.id,
    digest: receipt.digest,
    name: prefix + link.attempt,
    job: job.id,
    run: link.run,
    attempt: link.attempt,
    source: row.run.head_sha,
    manifestSha256,
    originsSha256: link.originsSha256,
  });
  for (const prior of row.attempts.slice(0, Number(link.attempt) - 1))
    for (const other of prior.jobs.jobs)
      if (
        other.name === job.name &&
        other.conclusion !== "skipped" &&
        !unallocatedJob(other)
      )
        assert.ok(
          !sameJobExecution(other, job),
          "Inherited job cannot prove a new upload",
        );
}

export function bindUploadDigest(
  inventory,
  digest,
  run,
  attempt,
  manifest,
  origins,
) {
  const identity = [String(run), String(attempt), manifest, origins];
  if (inventory.has(digest))
    assert.deepEqual(
      inventory.get(digest),
      identity,
      "Inconsistent members for the same upload ZIP digest",
    );
  inventory.set(digest, identity);
}

// A job can attempt a native member without ever starting the core request.
export function assessMembers(job, release, map, journals = {}) {
  const steps = stagingStepNames(job, release.version);
  const members = release.archives.map((archive, index) => {
    const [step] = job.steps.filter((item) => item.name === steps[index]);
    assert.ok(step && step.status === "completed", "Unresolved member request");
    const origin = map.records[index];
    const attempted = step.conclusion !== "skipped";
    if (attempted) {
      assert.equal(origin.package, archive.package);
      assert.equal(
        origin.state,
        "planned",
        "The original request must belong to this staging producer",
      );
      assert.equal(String(origin.run), String(job.run_id));
      assert.equal(String(origin.attempt), String(job.run_attempt));
      assert.equal(origin.source, job.head_sha);
      if (map.decision)
        assert.equal(origin.reviewSha256, map.decision.reviewSha256);
    }
    return { name: archive.name, attempted, archive, origin };
  });
  for (const name of Object.keys(journals))
    assert.ok(
      members.some((m) => m.name === name && m.attempted),
      "A skipped stage cannot contain a request journal",
    );
  return members;
}

export function verifyRequest(entry, effect, manifest, bytes, authorization) {
  const subject = JSON.parse(manifest),
    map = JSON.parse(bytes);
  assert.equal(typeof subject.version, "string", "Missing producer version");
  releaseVersion(subject.version);
  assert.equal(hash(manifest), entry.manifestSha256);
  assert.equal(hash(bytes), entry.originsSha256);
  assert.equal(subject.version, entry.version);
  assert.equal(map.version, subject.version, "Publication map version changed");
  const contract = verifyReleaseManifestMembership(subject, entry.version, {
    allowUnversionedNative: true,
  });
  const core = coreStagingRequest(effect, entry.version);
  assert.notEqual(
    core.conclusion,
    "skipped",
    "Request journal without a core request",
  );
  if (contract.kind === "core-only") assert.equal(map.schemaVersion, 2);
  validatePublicationOrigins(
    map,
    {
      version: entry.version,
      manifestSha: entry.manifestSha256,
      artifactSource: subject.source.head,
      candidateRun: authorization?.candidateRun ?? map.candidateRun,
      decision: authorization?.decision,
      controlSource: effect.head_sha,
      run: String(effect.run_id),
      attempt: String(effect.run_attempt),
      recovery: map.recovery,
    },
    subject.archives,
  );
  const request = map.records.find(
    (record) => record.package === contract.members.core,
  );
  assessMembers(effect, subject, map);
  const archive = subject.archives.find((item) => item.name === "core");
  assert.match(archive.sha256, /^[a-f0-9]{64}$/u);
  assert.match(archive.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/u);
  assert.equal(
    request.state,
    "planned",
    "The original request must belong to this staging producer",
  );
  assert.ok(entry.journalBase64, "Unavailable original request journal");
  const journal = optionalMember(entry.journalBase64);
  assert.equal(hash(journal), entry.journalSha256, "Journal digest mismatch");
  return readStagingJournal(journal, archive, request, {
    channel: map.decision?.channel,
    decision: map.decision,
  });
}

function optionalMember(encoded) {
  if (encoded === undefined) return undefined;
  assert.ok(
    typeof encoded === "string" && encoded.length > 0,
    "Invalid publication member",
  );
  const bytes = Buffer.from(encoded, "base64");
  assert.equal(bytes.toString("base64"), encoded);
  return bytes;
}

function verifyUnrelatedEffect(
  entry,
  effect,
  origin,
  artifacts,
  memberDigests,
) {
  const manifest = optionalMember(entry.manifestBase64);
  if (manifest) {
    assert.equal(hash(manifest), entry.manifestSha256);
    const subject = JSON.parse(manifest);
    assert.equal(
      subject.version,
      entry.version,
      "Publication manifest version changed",
    );
    verifyReleaseManifestMembership(subject, entry.version, {
      allowUnversionedNative: true,
    });
  }
  const bytes = optionalMember(entry.originsBase64);
  if (bytes) {
    assert.equal(hash(bytes), entry.originsSha256);
    const map = JSON.parse(bytes);
    if (map.version !== undefined || historySchema(entry.version) === 2)
      assert.equal(
        map.version,
        entry.version,
        "Publication map version changed",
      );
    assert.equal(
      map.manifestSha,
      entry.manifestSha256,
      "Publication manifest differs from map",
    );
    assert.equal(String(map.run), String(entry.run.id));
    assert.equal(String(map.attempt), String(effect.run_attempt));
    assert.equal(map.controlSource, entry.run.head_sha);
    assert.ok(map.records.some((item) => item.package === origin.package));
  }
  const current = historySchema(entry.version) === 2;
  if (
    current ||
    entry.journalBase64 !== undefined ||
    entry.journalSha256 !== undefined
  ) {
    assert.ok(bytes, "Missing original publication map for competing effect");
    assert.ok(
      manifest,
      "Unavailable original publication manifest for competing effect",
    );
    verifyRequest(entry, effect, manifest, bytes);
  }
  if (current || entry.uploadReceipt !== undefined) {
    verifyUpload(
      entry,
      entry.attempts[effect.run_attempt - 1],
      true,
      artifacts,
      memberDigests,
    );
  }
  if (!current)
    assert.ok(
      manifest || (bytes && JSON.parse(bytes).version === entry.version),
      "Unavailable historical version evidence",
    );
}

export function uniqueSnapshot(snapshot) {
  assert.equal(
    new Set(snapshot.history.map((row) => String(row.run.id))).size,
    snapshot.history.length,
    "Duplicate publication snapshot",
  );
}

// Completed executions are immutable. Later attempts can extend the inventory.
export function matchCompletedAttempt(
  prior,
  latest,
  reason = "Publication execution changed",
) {
  assert.ok(latest, "Incomplete refreshed history");
  sameWriterRun(prior.run, latest.run);
  assert.equal(prior.run.status, "completed");
  assert.equal(latest.run.status, prior.run.status);
  assert.equal(
    latest.run.conclusion,
    prior.run.conclusion,
    "Completed publication outcome changed",
  );
  assert.equal(latest.run.run_attempt, prior.run.run_attempt);
  assert.deepEqual(
    inventoryIdentity(latest.jobs),
    inventoryIdentity(prior.jobs),
    reason,
  );
}

export function matchCompletedPrefix(previous, row) {
  authenticatePublicationAttempts(previous.run, previous.attempts);
  sameWriterRun(previous.run, row.run);
  assert.equal(previous.run.status, "completed");
  assert.ok(
    row.attempts.length >= previous.attempts.length,
    "Incomplete refreshed history",
  );
  for (const [index, attempt] of previous.attempts.entries())
    matchCompletedAttempt(attempt, row.attempts[index]);
}

// Only planned records move when a stage-only rerun reuses admission.
export function admissionMap(origins, attempt) {
  return {
    ...origins,
    attempt,
    records: origins.records.map((record) =>
      record.state === "planned" ? { ...record, attempt } : record,
    ),
  };
}

export function verifyHistoryRefresh(snapshot, history, map) {
  uniqueSnapshot(snapshot);
  assert.equal(snapshot.schemaVersion, historySchema(map.version));
  assert.equal(snapshot.run, map.run);
  assert.equal(snapshot.manifestSha256, map.manifestSha);
  for (const previous of snapshot.history) {
    const id = String(previous.run.id);
    if (id === map.run) continue;
    const row = uniquePublication(
      history,
      id,
      "Previously observed publisher missing or ambiguous",
    );
    matchCompletedPrefix(previous, row);
    if (!previous.uploadReceipt && row.uploadReceipt) {
      const effect = row.jobs.jobs[0];
      assert.ok(
        effect &&
          effect.run_attempt > previous.attempts.length &&
          row.uploadReceipt.job === effect.id &&
          row.uploadReceipt.attempt === String(effect.run_attempt),
        "Receipt does not belong to an appended publication",
      );
    } else
      assert.deepEqual(
        row.uploadReceipt,
        previous.uploadReceipt,
        "Admitted upload receipt changed",
      );
    if (previous.journalSha256 !== undefined)
      assert.equal(
        row.journalSha256,
        previous.journalSha256,
        "Original request journal changed",
      );
    if (previous.originsSha256 != null)
      assert.equal(row.originsSha256, previous.originsSha256);
    if (previous.manifestSha256 != null)
      assert.equal(row.manifestSha256, previous.manifestSha256);
  }
}

export function collectRetainedRunIds(map, recoveryRun) {
  const runs = map.records
    .filter((record) => record.state === "retained")
    .map((record) => record.run);
  return [...new Set([recoveryRun, ...runs].filter(Boolean).map(String))];
}

export function verifyActiveAdmission(entry, observed, completed, refreshed) {
  if (refreshed) {
    const producing = refreshed[entry.attempts.length - 1];
    if (producing) sameWriterRun(entry.run, producing.run);
    for (const [index, attempt] of entry.attempts.slice(0, -1).entries()) {
      const current = refreshed[index];
      assert.ok(current, "Missing prior admission attempt");
      matchCompletedAttempt(
        attempt,
        current,
        "Prior admission inventory changed",
      );
    }
  }
  assert.deepEqual(
    entry.jobs,
    observed.jobs,
    "Contradictory admission inventory",
  );
  const { jobs } = entry.attempts.at(-1);
  const admit = jobs.jobs.find((job) => job.name === "admit");
  assert.equal(admit?.status, "in_progress", "Expected an executing admission");
  assert.equal(admit.conclusion, null);
  if (completed) {
    assert.equal(
      admit.id,
      completed.id,
      "Admission snapshot must belong to the completed admission job",
    );
    assert.equal(
      admit.runner_id,
      completed.runner_id,
      "Admission runner changed",
    );
    assert.equal(
      admit.started_at,
      completed.started_at,
      "Admission start changed",
    );
  }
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
  const { admit, stage } = verifyCompletedCoreStage(
    run,
    jobs,
    version,
    origins.records[0].state === "retained",
  );
  const current = {
    run: String(run.id),
    attempt: String(run.run_attempt),
    controlSource: run.head_sha,
  };
  const admissionAttempt = String(admit.run_attempt);
  assert.equal(String(stage.run_attempt), current.attempt);
  assert.equal(snapshot.schemaVersion, historySchema(version));
  assert.equal(snapshot.run, current.run);
  assert.equal(snapshot.attempt, admissionAttempt);
  assert.equal(snapshot.manifestSha256, qualified.manifestSha256);
  assert.ok(Array.isArray(snapshot.history));
  uniqueSnapshot(snapshot);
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
  verifyActiveAdmission(admission, observed, admit, attempts);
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
    const admitted = admissionMap(origins, admissionAttempt);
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
  continuing,
  currentRun,
  origin,
  recovery,
  version,
  manifestSha256,
}) {
  const artifacts = new Set(),
    memberDigests = new Map();
  const noWriteReceipts = [];
  const writer =
    origin.state === "retained" &&
    uniquePublication(
      history,
      origin.run,
      "Missing or ambiguous original staging history",
    );
  if (writer) {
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
  }
  for (const entry of history) {
    if (String(entry.run.id) === String(currentRun)) {
      assert.equal(
        entry.uploadReceipt,
        undefined,
        "Admission cannot have its own eventual upload receipt",
      );
      assert.ok(
        entry.journalBase64 === undefined && entry.journalSha256 === undefined,
        "Admission cannot carry a request journal",
      );
      continue;
    }
    if (entry === writer) continue;
    const competing = completedPublicationEffects(entry);
    if (!competing.length) {
      if (entry.uploadReceipt !== undefined) noWriteReceipts.push(entry);
      assert.ok(
        entry.journalBase64 === undefined && entry.journalSha256 === undefined,
        "No-write run cannot carry a request journal",
      );
      continue;
    }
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
      "Competing publication effect: Prior stage attempt must be retained",
    );
    verifyUnrelatedEffect(
      entry,
      competing[0],
      origin,
      artifacts,
      memberDigests,
    );
  }
  if (recovery === null) assert.equal(origin.state, "planned");
  const path =
    recovery === null
      ? []
      : recoveryPath(
          history,
          currentRun,
          origin,
          recovery,
          manifestSha256,
          version,
          continuing,
          artifacts,
          memberDigests,
        );
  const selected = new Set(path);
  for (const entry of noWriteReceipts)
    assert.ok(
      selected.has(entry),
      "Unbound no-write upload outside the selected history",
    );
  return path;
}
