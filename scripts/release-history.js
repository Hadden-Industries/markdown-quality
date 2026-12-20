// SPDX-License-Identifier: AGPL-3.0-only
/** Retain native writer observations and original target qualification under owner-signed history refs. */
import {
  repository,
  rollbackRelease,
  releaseMemberNames,
} from "./release-identity.js";
import {
  releaseContract,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { bindStagingReconciliation } from "./release-staging-evidence.js";

import {
  assessMembers,
  readStagingJournal,
  validatePublicationOrigins,
  verifyRequest,
} from "./publication-history-verifier.js";
import {
  attemptedPublicationJobs,
  coreStagingRequest,
} from "./publication-attempts.js";
import {
  ownerDecisionSchemaVersions,
  verifyReleaseAcceptance,
  verifyReviewedCandidate,
} from "./release-acceptance.js";
import assert from "node:assert/strict";
import {
  decodeHistoryCheckpoint,
  historyTransportLimit,
} from "./release-history-format.js";
import {
  releaseCommit,
  releaseQualificationWorkflow,
  verifyReleaseQualificationJobs,
  verifyPromotion,
} from "./release-qualification.js";
import {
  inventoryIdentity,
  jobIdentity,
  sameJobExecution,
} from "./github-job-execution.js";
import { isDeepStrictEqual } from "node:util";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { native } from "./commands.js";
import { hash, releaseBytes } from "./release-bytes.js";
import { verifyOwnerTagSignature } from "./release-signature.js";
import { verifyQualification, verifyProvider } from "./release-assets.js";
import {
  verifyEffectJournal,
  verifyEffectSettlement,
  verifySettlementObservation,
  archiveEffectObserved,
  verifyArchiveUploadMembership,
} from "./release-effects.js";
import { acquireIndexedRelease } from "./release-archive-reader.js";
import { refreshReleaseSecurity } from "./qualify-release-security.js";
import { verifyPublicRegistryArchives } from "./github-release.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import {
  authenticatePinnedRollbackStage,
  authenticatePublishedCoreStage,
  verifyRecoveryPreflight,
  authenticateStagingRecovery,
} from "./release-staging-recovery.js";
import { createRepositoryReader } from "./github-evidence.js";
import { downloadEvidence } from "./download-evidence.js";
import { publicationUploadAcknowledgment } from "./publication-upload.js";
import { budgets } from "./qualification-budgets.js";
import {
  retainedObservationIdentity,
  retainedFileBytes,
} from "./release-retained-artifacts.js";
import {
  controllerVersion,
  mergeNonWriterRuns,
  outsideWriterRef,
  readScopedWriterRuns,
  sameWriterRun,
  verifyWriterInventory,
  writerJobs,
  writerWorkflow,
} from "./release-writer-inventory.js";
import {
  githubWriterRequired,
  matchesRecoveryTarget,
  operationPackages,
  retirementJournalVersion,
  resumesOperation,
  verifyCurrentReleaseOperation,
} from "./release-operation.js";

const key = (entry) =>
  `${entry.run.path}/${entry.run.id}/${entry.attempt}/${entry.job.id}`;
export { inventoryIdentity, jobIdentity };
export const writerObservationIdentity = retainedObservationIdentity;

const optionalReader = (name) =>
  [
    "admit",
    "Read-only release completion",
    "Read-only archive completion",
    "reconcile",
  ].includes(name);

/** Partial reruns copy completed jobs under new IDs. Require the first execution's journal. */
function originalExecution(job, executions) {
  if (
    job.status === "completed" &&
    job.runner_id === 0 &&
    !job.runner_name &&
    Array.isArray(job.steps) &&
    job.steps.length === 0
  )
    return false;
  if (
    job.conclusion === "skipped" ||
    (job.status === "queued" && !job.steps?.length)
  )
    return false;
  assert.equal(job.status, "completed", "Original writer is unresolved");
  sameJobExecution(job, job);
  const inherited = executions.find((prior) => sameJobExecution(prior, job));
  if (inherited) {
    assert.equal(job.conclusion, inherited.conclusion);
    assert.deepEqual(
      jobIdentity(job).steps,
      jobIdentity(inherited).steps,
      "Inherited writer execution changed",
    );
    return false;
  }
  executions.push(job);
  return true;
}

/** Overlap is a consistency check, never a preference for whichever record permits a write. */
export function mergeWriterHistory(...inventories) {
  const merged = new Map();
  for (const inventory of inventories)
    for (const entry of inventory) {
      const identity = key(entry),
        prior = merged.get(identity);
      assert.ok(
        !prior ||
          isDeepStrictEqual(
            writerObservationIdentity(prior),
            writerObservationIdentity(entry),
          ),
        "Conflicting live/checkpoint writer observations",
      );
      merged.set(identity, entry);
    }
  return [...merged.values()];
}

/** Merge exact observations of one Actions attempt from live and retained histories. */
export function mergeWriterAttempts(...inventories) {
  const attempts = new Map();
  for (const inventory of inventories)
    for (const entry of inventory) {
      const id = `${entry.run.id}/${entry.run.run_attempt}`;
      const prior = attempts.get(id);
      if (prior) {
        sameWriterRun(entry.run, prior.run);
        assert.equal(
          entry.run.status,
          prior.run.status,
          "Conflicting retained attempt status",
        );
        assert.equal(
          entry.run.conclusion,
          prior.run.conclusion,
          "Conflicting retained attempt conclusion",
        );
        assert.deepEqual(
          inventoryIdentity(entry.inventory),
          inventoryIdentity(prior.inventory),
          "Conflicting retained attempt inventory",
        );
      }
      attempts.set(id, entry);
    }
  return [...attempts.values()];
}

/**
 * The original qualified subjects a signed checkpoint retains, selected by its
 * actual format: schema 1 holds one target and schema 2 an explicit inventory
 * in which each subject is stored once and remains attributable by digest.
 */
export function checkpointTargets(checkpoint) {
  return checkpoint.schemaVersion === 2
    ? checkpoint.targetQualifications
    : [checkpoint.targetQualification];
}

function verifyWriterProducer(context, entry) {
  for (const [name, expected] of Object.entries({
    repository,
    controller: entry.run.head_sha,
    workflow: entry.run.path,
    run: String(entry.run.id),
    attempt: String(entry.attempt),
    job: entry.job.name,
  }))
    assert.equal(
      context[name],
      expected,
      "Journal identity differs from its original native producer",
    );
}

/** Bind the original provider release ID to this archive writer and approval. */
function readArchiveWriterIdentity(entry, context) {
  const original = entry.files["archive-identity.json"];
  assert.ok(original, "Original archive release ID is unproven");
  const identity = JSON.parse(retainedFileBytes(original));
  assert.ok(Number.isSafeInteger(identity.releaseId) && identity.releaseId > 0);
  assert.deepEqual(
    identity,
    {
      schemaVersion: 1,
      releaseId: identity.releaseId,
      tag: "v" + context.version,
      source: context.source,
      manifestSha256: context.manifestSha256,
      operationId: context.operationId,
    },
    "Original archive identity differs from its writer journal",
  );
  return identity.releaseId;
}

// The same assessment drives current authorization and historical settlement.
// A prior effect may be inspectable even when it cannot earn a reservation.
function verifyCandidateEvidence(release, map, review, runBytes, jobsBytes) {
  const run = runBytes === undefined ? undefined : JSON.parse(runBytes);
  const jobs = jobsBytes === undefined ? undefined : JSON.parse(jobsBytes);
  const source = releaseCommit(release);
  const id = Number(map.candidateRun);
  if (runBytes !== undefined) {
    assert.equal(
      run.id,
      id,
      "Candidate qualification run differs from publication map",
    );
    assert.equal(run.repository.full_name, repository);
    assert.ok(
      Number.isSafeInteger(run.repository.id) && run.repository.id > 0,
      "Invalid qualification repository ID",
    );
    assert.equal(
      run.head_repository?.id,
      run.repository.id,
      "Qualification head repository differs",
    );
    assert.equal(
      run.head_repository.full_name,
      repository,
      "Qualification head repository differs",
    );
    assert.equal(run.path, releaseQualificationWorkflow);
    assert.equal(run.event, "workflow_dispatch");
    assert.equal(run.head_branch, "main");
    assert.equal(run.head_sha, source);
    assert.equal(run.status, "completed");
    assert.equal(run.conclusion, "success");
    assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
    if (release.promotion) verifyPromotion(release, source);
  }
  // With jobs alone we can check their identities, not claim run success.
  const identity = run ?? {
    id,
    run_attempt: Number(
      review?.candidate?.attempt ?? jobs?.jobs?.[0]?.run_attempt,
    ),
    head_sha: source,
  };
  if (jobsBytes !== undefined) {
    assert.ok(
      Number.isSafeInteger(identity.run_attempt) && identity.run_attempt > 0,
      "Unavailable qualification attempt",
    );
    const seen = new Set();
    for (const job of jobs.jobs) {
      assert.ok(
        Number.isSafeInteger(job.id) && job.id > 0 && !seen.has(job.id),
        "Invalid or duplicate qualification job ID",
      );
      seen.add(job.id);
      assert.equal(
        job.run_attempt,
        identity.run_attempt,
        "Qualification job attempt differs",
      );
      assert.equal(job.run_id, identity.id, "Qualification job run differs");
      assert.equal(job.head_sha, source, "Qualification job source differs");
    }
    verifyReleaseQualificationJobs(identity, jobs, release);
  }
  if (review?.candidate && (run || jobs))
    verifyReviewedCandidate(review, identity, jobs);
}

export function verifyStageArtifact(
  job,
  manifestBytes,
  originsBytes,
  journal,
  approval,
  providerRun,
  providerJobs,
  journals = {},
) {
  const supplied = { ...journals };
  if (journal !== undefined) supplied.core = journal;
  if (!attemptedPublicationJobs({ total_count: 1, jobs: [job] }).length) {
    assert.ok(
      Object.keys(supplied).length === 0,
      "A skipped stage cannot contain a request journal",
    );
    return { effect: "none", members: [] };
  }
  assert.ok(
    manifestBytes,
    "Missing original stage evidence for frozen-release/release-manifest.json",
  );
  const release = JSON.parse(manifestBytes);
  const { version } = release;
  assert.equal(typeof version, "string", "Missing producer version");
  const contract = verifyReleaseManifestMembership(release, version, {
    allowUnversionedNative: true,
  });
  const core = coreStagingRequest(job, version);
  if (core.conclusion !== "skipped" && contract.kind === "core-only")
    assert.ok(journal, "Missing original core request journal");
  const current = contract.backend === "first-party";
  assert.ok(
    originsBytes,
    "Missing original stage evidence for frozen-release/publication-origins.json",
  );
  const map = JSON.parse(originsBytes);
  const manifestSha = hash(manifestBytes);
  let review, authorization;
  if (current || approval !== undefined) {
    assert.ok(approval, "Missing original stage review");
    const digest = hash(approval);
    review = verifyReleaseAcceptance(
      approval,
      digest,
      release,
      manifestSha,
      "review",
      { historical: true },
    );
    if (contract.kind === "native")
      assert.equal(
        review.schemaVersion,
        map.schemaVersion,
        "Native review schema must match its origin map",
      );
    if (review.schemaVersion !== 1) {
      assert.equal(review.controller, job.head_sha);
      const channel = verifyRecordedReleaseChannel(
        review.channel,
        map.decision.channel,
      );
      authorization = {
        candidateRun: review.candidate.run,
        decision: {
          channel,
          operationId: review.operationId,
          reviewSha256: digest,
        },
      };
    }
  }
  verifyCandidateEvidence(release, map, review, providerRun, providerJobs);
  const members = assessMembers(job, release, map, supplied);
  for (const member of members) {
    if (member.name !== "core" && supplied[member.name]) {
      readStagingJournal(supplied[member.name], member.archive, member.origin, {
        channel: map.decision?.channel,
        decision: map.decision,
      });
    }
  }
  if (
    core.conclusion === "skipped" ||
    (!journal && contract.kind === "native")
  ) {
    assert.ok(
      !journal,
      "A skipped stage cannot contain a core request journal",
    );
    validatePublicationOrigins(
      map,
      {
        version,
        artifactSource: release.source.head,
        manifestSha,
        candidateRun: authorization?.candidateRun ?? map.candidateRun,
        controlSource: job.head_sha,
        run: String(job.run_id),
        attempt: String(job.run_attempt),
        recovery: map.recovery,
        decision: authorization?.decision,
      },
      release.archives,
    );
    return {
      members,
      effect: core.conclusion === "skipped" ? "companion" : "historical",
      release,
    };
  }
  const records = verifyRequest(
    {
      version,
      manifestSha256: manifestSha,
      originsSha256: hash(originsBytes),
      journalBase64: journal.toString("base64"),
      journalSha256: hash(journal),
    },
    job,
    manifestBytes,
    originsBytes,
    authorization,
  );
  return {
    effect: "core",
    members,
    release,
    records,
    decision: authorization?.decision,
  };
}

export function requestJournals(read) {
  const files = {};
  for (const name of releaseMemberNames) {
    const value = read("staging-journal/" + name + ".jsonl");
    if (value !== undefined) files[name] = value;
  }
  return files;
}

function checkRequestJournal(entry) {
  if (entry.job.name !== "stage") return;
  const file = (name) =>
    Object.hasOwn(entry.files, name)
      ? retainedFileBytes(entry.files[name])
      : undefined;
  return verifyStageArtifact(
    entry.job,
    file("frozen-release/release-manifest.json"),
    file("frozen-release/publication-origins.json"),
    file("staging-journal/core.jsonl"),
    file("provider/release-review.json"),
    file("provider/run.json"),
    file("provider/jobs.json"),
    requestJournals(file),
  );
}

function verifyCurrentWriterFiles(
  entry,
  version,
  reservedDecisions,
  verifiedStage,
) {
  if (entry.job.name === "stage") {
    if (verifiedStage.effect === "none") return;
    assert.ok(
      verifiedStage.decision,
      "Attempted current stage requires verified approval",
    );
    const { release, decision } = verifiedStage;
    assert.equal(release.version, version);
    assert.equal(release.source.clean, true);
    assert.ok(
      reservedDecisions.includes(decision.reviewSha256),
      "Original stage review differs from the protected reservation",
    );
    return decision.reviewSha256;
  }
  if (writerNeverRequested(entry.job)) return;
  const job = entry.job.name;
  const decisionFile = {
    archive: "release-acceptance.json",
    npm: "operation.json",
    github: "operation.json",
  }[job];
  if (!decisionFile) return;
  const file = (name) => {
    assert.ok(
      entry.files[name],
      `Missing original current writer file: ${name}`,
    );
    return retainedFileBytes(entry.files[name]);
  };
  const approval = file(decisionFile);
  const digest = hash(approval);

  const journal = file("effects.jsonl");
  const { context } = JSON.parse(journal.toString("utf8").split("\n", 1)[0]);
  verifyWriterProducer(context, entry);
  assert.equal(
    digest,
    context.decisionSha256,
    job === "archive"
      ? "Archive acceptance differs from the original writer journal"
      : "Original operation differs from its writer journal",
  );
  assert.ok(
    reservedDecisions.includes(digest),
    "Original writer decision differs from the protected reservation",
  );
  const effects = verifyEffectJournal(journal, context);
  if (job === "archive") {
    const acceptance = JSON.parse(approval);
    assert.equal(
      acceptance.schemaVersion,
      ownerDecisionSchemaVersions(acceptance.version).at(-1),
    );
    assert.equal(acceptance.phase, "acceptance");
    assert.equal(releaseContract(acceptance.version).kind, "core-only");
    assert.equal(acceptance.repository, repository);
    assert.equal(acceptance.owner, "maksymshostak");
    for (const name of ["version", "source", "manifestSha256", "operationId"])
      assert.equal(
        context[name],
        acceptance[name],
        "Journal differs from the original archive acceptance",
      );
    const followups = effects.filter(({ operation }) => operation !== "create");
    if (
      followups.length ||
      Object.hasOwn(entry.files, "archive-identity.json")
    ) {
      const releaseId = readArchiveWriterIdentity(entry, context);
      assert.ok(
        followups.every((effect) => effect.releaseId === releaseId),
        "Archive request differs from the original release ID",
      );
    }
    if (
      effects.some(
        ({ operation, target }) =>
          operation === "edit" && target.includes("--latest"),
      )
    )
      assert.equal(
        verifyRecordedReleaseChannel(
          acceptance.channel,
          acceptance.stagedTarballCheck?.tag,
        ),
        "latest",
        "A pilot archive cannot classify the default release",
      );
    return digest;
  }

  const operation = JSON.parse(approval);
  const core = releaseContract(operation.version).kind === "core-only";
  assert.equal(operation.schemaVersion, core ? 2 : 1);
  verifyCurrentReleaseOperation(operation);
  assert.equal(operation.repository, repository);
  assert.equal(operation.owner, "maksymshostak");
  assert.equal(operation.controller, entry.run.head_sha);
  for (const name of ["source", "manifestSha256", "operationId"])
    assert.equal(
      context[name],
      operation[name],
      "Journal differs from the original operation context",
    );
  assert.equal(context.version, core ? operation.version : undefined);
  assert.equal(context.retiredVersion, retirementJournalVersion(operation));
  for (const effect of effects) {
    assert.equal(effect.provider, job);
    if (job === "npm") {
      assert.ok(
        operation.scope.npm.includes(effect.subject),
        "Effect exceeds the original npm operation scope",
      );
      const target = operation.targets[effect.subject];
      assert.equal(effect.target, target);
      assert.equal(effect.prior, operation.priors[effect.subject]);
      assert.equal(
        effect.integrity,
        operation.targetIntegrities[effect.subject],
      );
      assert.equal(
        effect.operation,
        target === null ? "delete-label" : "set-label",
      );
    } else {
      assert.equal(operation.scope.github, true);
      assert.equal(effect.operation, "classify-release");
      assert.equal(effect.subject, operation.releaseId);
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
  return digest;
}

/** Signed Git authenticates exact checkpoint bytes and permits no self-asserted signer identity. */
export function verifySignedCheckpoint(
  bytes,
  { reference, annotation, command = native, signerPolicy } = {},
) {
  assert.ok(
    bytes.length <= historyTransportLimit,
    "Signed checkpoint exceeds the bounded Git transport",
  );
  assert.match(reference.ref, /^refs\/tags\/release-history-[A-Za-z0-9._-]+$/u);
  assert.equal(reference.object.type, "tag");
  assert.equal(reference.object.sha, annotation.sha);
  assert.equal(annotation.tag, reference.ref.slice("refs/tags/".length));
  assert.equal(annotation.object.type, "commit");
  verifyOwnerTagSignature(annotation, signerPolicy, command);
  const original = command(
    "git",
    ["show", `${annotation.object.sha}:release-history.json`],
    { encoding: null },
  );
  assert.ok(
    Buffer.from(original).equals(bytes),
    "Checkpoint bytes differ from the signed history commit",
  );
  const checkpoint = decodeHistoryCheckpoint(bytes);
  assert.ok(
    [1, 2].includes(checkpoint.schemaVersion),
    "Unknown signed checkpoint format",
  );
  assert.equal(checkpoint.repository, repository);
  assert.equal(
    checkpoint.complete,
    true,
    "Incomplete checkpoint cannot authorize recovery",
  );
  const validatedDecisions = {};
  const currentWriter = checkpoint.currentWriter;
  if (Object.hasOwn(checkpoint, "currentWriter")) {
    assert.equal(checkpoint.schemaVersion, 2);
    assert.ok(currentWriter && typeof currentWriter === "object");
    assert.ok(
      currentWriter.decisions &&
        typeof currentWriter.decisions === "object" &&
        !Array.isArray(currentWriter.decisions),
    );
    assert.match(currentWriter.run, /^[1-9]\d{0,15}$/u);
    assert.match(currentWriter.attempt, /^[1-9]\d?$/u);
    const count = Number(currentWriter.attempt);
    assert.ok(count <= 50);
    assert.equal(releaseContract(currentWriter.version).kind, "core-only");
    assert.equal(
      controllerVersion(currentWriter.controller, command),
      currentWriter.version,
    );
    assert.equal(
      checkpoint.writerAttempts?.length,
      count,
      "Exact current writer attempt inventory is incomplete",
    );
    const attempts = [...checkpoint.writerAttempts].sort(
      (a, b) => a.run.run_attempt - b.run.run_attempt,
    );
    for (const [index, { run }] of attempts.entries()) {
      writerWorkflow(run);
      assert.equal(String(run.id), currentWriter.run);
      assert.equal(run.head_sha, currentWriter.controller);
      assert.equal(run.run_attempt, index + 1);
      assert.equal(run.status, "completed");
      sameWriterRun(run, attempts[0].run);
    }
    assert.ok(
      checkpoint.writers?.every(
        ({ run, attempt }) =>
          String(run.id) === currentWriter.run &&
          run.head_sha === currentWriter.controller &&
          Number.isSafeInteger(attempt) &&
          attempt >= 1 &&
          attempt <= count,
      ),
      "Unexpected writer outside the exact retained scope",
    );
  } else assert.ok(checkpoint.writers?.length > 0, "Writer history is missing");
  if (checkpoint.schemaVersion === 1)
    assert.equal(checkpoint.targetQualifications, undefined);
  else {
    assert.equal(
      checkpoint.targetQualification,
      undefined,
      "An extended checkpoint lists every subject in targetQualifications",
    );
    assert.ok(
      Array.isArray(checkpoint.targetQualifications) &&
        (currentWriter
          ? checkpoint.targetQualifications.length === 0
          : checkpoint.targetQualifications.length > 0),
      "Original target qualification is missing",
    );
    assert.equal(
      new Set(
        checkpoint.targetQualifications.map(
          (target) => target?.qualificationSha256,
        ),
      ).size,
      checkpoint.targetQualifications.length,
      "Each retained subject is stored once",
    );
  }
  for (const target of checkpointTargets(checkpoint))
    verifyTargetQualification(target);
  for (const entry of checkpoint.writers) {
    if (currentWriter)
      sameWriterRun(
        entry.run,
        checkpoint.writerAttempts.find(
          ({ run }) => run.run_attempt === entry.attempt,
        ).run,
      );
    const workflow = writerWorkflow(entry.run);
    assert.ok(writerJobs[workflow].includes(entry.job.name));
    assert.equal(entry.run.run_attempt, entry.attempt);
    assert.equal(entry.run.head_sha, entry.job.head_sha);
    assert.equal(entry.job.run_id, entry.run.id);
    assert.equal(entry.job.run_attempt, entry.attempt);
    assert.equal(entry.job.status, "completed");
    assert.ok(entry.files && entry.artifact?.digest);
    const verifiedStage = checkRequestJournal(entry);
    if (currentWriter) {
      const digest = verifyCurrentWriterFiles(
        entry,
        currentWriter.version,
        [currentWriter.decisions[entry.attempt]],
        verifiedStage,
      );
      if (digest) validatedDecisions[entry.attempt] = digest;
    }
    for (const [name, file] of Object.entries(entry.files)) {
      if (file.encoding !== undefined)
        assert.equal(name, "provider/staging-history.json");
      retainedFileBytes(file);
    }
  }
  const executions = new Map();
  for (const { run, inventory } of [...(checkpoint.writerAttempts ?? [])].sort(
    (a, b) => a.run.run_attempt - b.run.run_attempt,
  )) {
    const roles = writerJobs[writerWorkflow(run)];
    const prior = executions.get(run.id) ?? [];
    executions.set(run.id, prior);
    assert.equal(inventory.total_count, inventory.jobs.length);
    assert.equal(
      new Set(inventory.jobs.map((job) => job.id)).size,
      inventory.jobs.length,
    );
    const actual = checkpoint.writers.filter(
      (entry) => entry.run.id === run.id && entry.attempt === run.run_attempt,
    );
    for (const job of inventory.jobs) {
      assert.equal(job.run_id, run.id);
      assert.equal(job.run_attempt, run.run_attempt);
      assert.equal(job.head_sha, run.head_sha);
      if (
        roles.includes(job.name) &&
        originalExecution(job, prior) &&
        !optionalReader(job.name) &&
        !writerNeverRequested(job)
      )
        assert.ok(
          actual.some((entry) => entry.job.id === job.id),
          "Signed attempt inventory lacks its original writer evidence",
        );
    }
    for (const entry of actual) {
      sameWriterRun(run, entry.run);
      const job = inventory.jobs.find((job) => job.id === entry.job.id);
      assert.ok(job);
      assert.deepEqual(jobIdentity(job), jobIdentity(entry.job));
      assert.deepEqual(
        inventoryIdentity(inventory),
        inventoryIdentity(entry.inventory),
      );
    }
  }
  if (currentWriter)
    assert.deepEqual(currentWriter.decisions, validatedDecisions);
  for (const run of checkpoint.nonWriterRuns ?? [])
    assert.ok(outsideWriterRef(run));
  return checkpoint;
}

/**
 * Validate one retained original qualified subject: its exact qualification
 * bytes, archival producer, both original providers and artifacts, immutable
 * archive identity, recipient lock identities and every bound member file.
 */
function verifyTargetQualification(target) {
  assert.ok(target, "Original target qualification is missing");
  const { qualified, files, archive } = target;
  verifyQualification(qualified);
  const qualificationBytes = Buffer.from(target.qualificationBase64, "base64");
  assert.equal(hash(qualificationBytes), target.qualificationSha256);
  assert.deepEqual(JSON.parse(qualificationBytes), qualified);
  if (target.archival) {
    const original = target.archival;
    assert.equal(original.run.repository.full_name, repository);
    assert.equal(original.run.path, ".github/workflows/github-release.yml");
    assert.equal(original.run.event, "workflow_dispatch");
    assert.equal(original.run.head_branch, "main");
    assert.equal(
      original.inventory.total_count,
      original.inventory.jobs.length,
    );
    const jobs = original.inventory.jobs.filter(
      (job) => job.name === "prepare",
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].conclusion, "success");
    assert.equal(jobs[0].run_attempt, original.attempt);
    assert.equal(jobs[0].run_id, original.run.id);
    assert.equal(jobs[0].head_sha, original.run.head_sha);
    let producerAttempt = original.attempt;
    if (original.prepare !== undefined) {
      const { attempt, job } = original.prepare;
      assert.equal(writerWorkflow(original.run), "github-release");
      assert.ok(
        Number.isSafeInteger(original.artifact.id) && original.artifact.id > 0,
      );
      assert.ok(
        Number.isSafeInteger(original.artifact.size_in_bytes) &&
          original.artifact.size_in_bytes > 0,
      );
      assert.equal(original.run.run_attempt, original.attempt);
      assert.equal(original.run.status, "completed");
      assert.equal(original.run.conclusion, "success");
      assert.equal(jobs[0].status, "completed");
      assert.ok(
        Number.isSafeInteger(attempt) &&
          attempt > 0 &&
          attempt <= original.attempt,
      );
      assert.ok(Number.isSafeInteger(job.id) && job.id > 0);
      assert.equal(job.name, "prepare");
      assert.equal(job.run_attempt, attempt);
      assert.equal(job.run_id, original.run.id);
      assert.equal(job.head_sha, original.run.head_sha);
      assert.equal(job.status, "completed");
      assert.equal(job.conclusion, "success");
      assert.ok(
        sameJobExecution(jobs[0], job),
        "Archive prepare execution differs from the original",
      );
      assert.equal(
        original.artifact.workflow_run.repository_id,
        original.run.repository.id,
      );
      assert.equal(
        original.artifact.workflow_run.head_repository_id,
        original.run.head_repository.id,
      );
      producerAttempt = attempt;
    }
    assert.equal(original.artifact.name, `archive-inputs-${producerAttempt}`);
    assert.equal(original.artifact.workflow_run.id, original.run.id);
    assert.equal(
      original.artifact.workflow_run.head_sha,
      original.run.head_sha,
    );
    assert.match(original.artifact.digest, /^sha256:[a-f0-9]{64}$/u);
  }
  assert.equal(target.providers.length, 2);
  for (const [index, expected] of [
    qualified.candidate,
    qualified.publication,
  ].entries()) {
    const provider = target.providers[index];
    verifyProvider(provider, expected);
    assert.ok(
      provider.artifacts.length > 0,
      "Original qualification artifacts are missing",
    );
    for (const artifact of provider.artifacts) {
      assert.equal(artifact.workflow_run.id, Number(expected.run));
      assert.equal(artifact.workflow_run.head_sha, expected.source);
      assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/u);
    }
  }
  assert.ok(
    Number.isSafeInteger(archive.releaseId) &&
      archive.releaseId > 0 &&
      archive.immutable === true,
  );
  assert.ok(Array.isArray(archive.assets) && archive.assets.length > 0);
  const locks =
    qualified.schemaVersion !== 1
      ? qualified.candidate.matrix.os.flatMap((platform) =>
          ["root", "isolated"].map(
            (layout) =>
              `public-recipient-${platform}-${layout}-package-lock.json`,
          ),
        )
      : [];
  for (const name of locks)
    assert.match(
      qualified.evidence[name],
      /^[a-f0-9]{64}$/u,
      "Missing retained recipient lock identity",
    );
  for (const name of [
    "release-manifest.json",
    "publication-origins.json",
    "signed-tag.json",
    ...Object.keys(qualified.reports),
    ...locks,
  ]) {
    assert.ok(files[name], `Missing original qualification member: ${name}`);
    const raw = Buffer.from(files[name].base64, "base64");
    assert.equal(raw.toString("base64"), files[name].base64);
    assert.equal(hash(raw), files[name].sha256);
    const expected =
      qualified.reports[name]?.sha256 ??
      qualified.evidence[name] ??
      (name === "release-manifest.json"
        ? qualified.manifestSha256
        : name === "publication-origins.json"
          ? qualified.originsSha256
          : null);
    if (expected) assert.equal(hash(raw), expected);
  }
}

/** Explicit immutable ref selections are authenticated before any checkpoint fields are consumed. */
export function readSignedHistoryRefs(
  refs,
  gh = (args, options) => native("gh", args, options),
  { deadline = Date.now() + budgets.collection } = {},
) {
  assert.ok(Array.isArray(refs));
  const command = (executable, args, options = {}) => {
    const remaining = deadline - Date.now();
    assert.ok(remaining > 0, "Signed-history read budget exhausted");
    return native(executable, args, { ...options, timeout: remaining });
  };
  const read = (args) => {
    const remaining = deadline - Date.now();
    assert.ok(remaining > 0);
    return gh(args, { timeout: remaining });
  };
  return refs.map((ref) => {
    assert.match(ref, /^release-history-[A-Za-z0-9._-]+$/u);
    const reference = JSON.parse(
      read(["api", `repos/${repository}/git/ref/tags/${ref}`]),
    );
    const annotation = JSON.parse(
      read(["api", `repos/${repository}/git/tags/${reference.object.sha}`]),
    );
    const bytes = command(
      "git",
      ["show", `${annotation.object.sha}:release-history.json`],
      { encoding: null },
    );
    return verifySignedCheckpoint(bytes, { reference, annotation, command });
  });
}

function retainedFiles(root, previous) {
  const files = {};
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      assert.ok(!entry.isSymbolicLink());
      // The immutable release already retains these exact payloads. The native
      // readback receipts/inventory stay at the journal root; do not base64-copy
      // hundreds of megabytes of packages into a single Git evidence blob.
      if (name === "draft-readback" || name.startsWith("draft-readback/"))
        continue;
      if (entry.isDirectory()) visit(join(directory, entry.name), `${name}/`);
      else {
        const bytes = releaseBytes(
          join(directory, entry.name),
          64 * 1024 * 1024,
        );
        if (previous?.files[name]) {
          assert.equal(hash(bytes), previous.files[name].sha256);
          files[name] = previous.files[name];
        } else
          files[name] = {
            sha256: hash(bytes),
            base64: bytes.toString("base64"),
          };
      }
    }
  };
  visit(root);
  return files;
}

/** Only complete native skipped effect inventories prove a setup failure made no request. */
export function writerNeverRequested(job) {
  let names;
  if (job.name === "stage") {
    try {
      return (
        job.status === "completed" &&
        attemptedPublicationJobs({ total_count: 1, jobs: [job] }).length === 0
      );
    } catch {
      return false;
    }
  } else
    names = {
      archive: [
        "Verify evidence and publish immutable selected-channel archive",
      ],
      npm: ["Change only approved npm labels, natives first"],
      github: [
        "Authenticate the sealed npm result before the isolated GitHub effect",
      ],
    }[job.name];
  return (
    names?.every((name) => {
      const matches = job.steps?.filter((step) => step.name === name) ?? [];
      return (
        matches.length === 1 &&
        matches[0].status === "completed" &&
        matches[0].conclusion === "skipped"
      );
    }) ?? false
  );
}

/** Only admission recovers current writer evidence. A writer can reuse that decision
 * while other protected runs and their signed reservations still match it. */
export function promotionGuard(runs, intents, env, admittedAttempt) {
  const current = runs.filter((run) => String(run.id) === env.GITHUB_RUN_ID);
  assert.equal(current.length, 1);
  const run = current[0];
  assert.equal(writerWorkflow(run), "promote-release");
  assert.equal(run.head_sha, env.GITHUB_SHA);
  assert.equal(run.run_number, Number(env.GITHUB_RUN_NUMBER));
  assert.equal(run.run_attempt, Number(env.GITHUB_RUN_ATTEMPT));
  assert.equal(run.status, "in_progress");
  assert.ok(
    Number.isSafeInteger(admittedAttempt) &&
      admittedAttempt > 0 &&
      admittedAttempt <= run.run_attempt,
  );
  const ownIntent = (entry) =>
    entry.workflow === "promote-release" &&
    entry.number === run.run_number &&
    entry.controller === run.head_sha &&
    entry.decision === env.OPERATION_SHA;
  assert.equal(
    intents.filter(
      (entry) => ownIntent(entry) && entry.attempt === run.run_attempt,
    ).length,
    1,
    "Writer requires an owner-signed intent for this controller, decision and attempt",
  );
  const otherRuns = runs
    .filter((entry) => entry.id !== run.id && !outsideWriterRef(entry))
    .map((entry) => {
      writerWorkflow(entry);
      assert.equal(
        entry.status,
        "completed",
        "Another release workflow can still write",
      );
      return [
        entry.id,
        entry.workflow_id,
        entry.run_number,
        entry.run_attempt,
        entry.head_sha,
        entry.conclusion,
      ];
    })
    .sort((a, b) => a[0] - b[0]);
  const reservations = intents
    .filter(
      (entry) =>
        !(
          ownIntent(entry) &&
          entry.attempt > admittedAttempt &&
          entry.attempt <= run.run_attempt
        ),
    )
    .map((entry) => [
      entry.workflow,
      entry.number,
      entry.attempt,
      entry.controller,
      entry.decision,
      entry.consumedRun ?? null,
    ])
    .sort();
  return hash(Buffer.from(JSON.stringify([otherRuns, reservations])));
}

/** Recheck native requests and signed reservations without acquiring any package in the writer. */
export async function authorizePromotionRetry(
  service,
  admission,
  npmAttempt,
  env,
  { gh, api, intents, approvedControllers, command },
) {
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  assert.ok(Number.isSafeInteger(attempt) && attempt > 1 && attempt <= 50);
  const original = admission.operation.originalWriter;
  const retainedRuns =
    admission.history.originalWriterRuns ??
    (original ? [String(original.run)] : []);
  const observed = readScopedWriterRuns(env, {
    gh,
    intents,
    approvedControllers,
    command,
    retainedRuns,
    retainedNonWriterRuns: () => admission.history.nonWriterRuns ?? [],
    retainedAttempts: () => {
      const expected = [
        original,
        ...(admission.history.continuation ?? []).map(({ writer }) => writer),
      ].filter((writer) => writer && retainedRuns.includes(String(writer.run)));
      const records = (admission.history.originalWriterAttempts ?? []).filter(
        ({ run }) => retainedRuns.includes(String(run.id)),
      );
      assert.ok(
        expected.every((writer) =>
          records.some(
            ({ run, inventory }) =>
              String(run.id) === String(writer.run) &&
              String(run.run_attempt) === String(writer.attempt) &&
              inventory.jobs.some(
                (job) => String(job.id) === String(writer.job),
              ),
          ),
        ),
        "Missing exact admitted original writer attempt",
      );
      return records;
    },
  });
  assert.equal(
    promotionGuard(
      [...observed.runs.values()].flat(),
      observed.intents,
      env,
      Number(admission.context.attempt),
    ),
    admission.history.promotionGuard,
    "Release activity changed; refresh read-only admission before retrying a writer",
  );
  const path = `actions/runs/${env.GITHUB_RUN_ID}/attempts/`;
  const earlier = [];
  for (let n = 1; n < attempt; n++)
    earlier.push({
      run: await api(path + n),
      inventory: await api(`${path}${n}/jobs?per_page=100`),
    });
  firstPromotionWrite(earlier, env, service, npmAttempt);
  const current = await api(`${path}${attempt}/jobs?per_page=100`);
  assert.equal(current.total_count, current.jobs.length);
  const own = current.jobs.filter((job) => job.name === service);
  assert.ok(
    own.length === 1 &&
      own[0].run_id === Number(env.GITHUB_RUN_ID) &&
      own[0].head_sha === env.GITHUB_SHA &&
      own[0].run_attempt === attempt &&
      own[0].status === "in_progress",
    "Outside the current protected promotion writer",
  );
}

/** A prior sealed npm success may precede the first GitHub write. Other possible writes block. */
export function firstPromotionWrite(writerAttempts, env, service, npmAttempt) {
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  assert.ok(["npm", "github"].includes(service) && env.GITHUB_JOB === service);
  assert.ok(Number.isSafeInteger(attempt) && attempt > 1 && attempt <= 50);
  for (let n = 1; n < attempt; n++) {
    const matches = writerAttempts.filter(
      ({ run }) =>
        String(run.id) === env.GITHUB_RUN_ID && run.run_attempt === n,
    );
    assert.equal(
      matches.length,
      1,
      "Missing or ambiguous original promotion attempt",
    );
    const { run, inventory } = matches[0];
    assert.equal(writerWorkflow(run), "promote-release");
    assert.equal(run.head_sha, env.GITHUB_SHA);
    assert.equal(run.run_number, Number(env.GITHUB_RUN_NUMBER));
    assert.equal(run.status, "completed");
    const jobs = inventory.jobs;
    assert.ok(
      Array.isArray(jobs) &&
        jobs.length > 0 &&
        jobs.length === inventory.total_count,
    );
    assert.equal(new Set(jobs.map((job) => job.name)).size, jobs.length);
    assert.equal(new Set(jobs.map((job) => job.id)).size, jobs.length);
    for (const job of jobs) {
      assert.ok(Number.isSafeInteger(job.id) && job.id > 0);
      assert.equal(job.run_id, run.id);
      assert.equal(job.run_attempt, n);
      assert.equal(job.head_sha, run.head_sha);
      assert.equal(job.status, "completed");
    }
    for (const role of ["npm", "github"]) {
      const writer = jobs.find((job) => job.name === role);
      if (!writer) {
        const prerequisites = role === "npm" ? ["admit"] : ["admit", "npm"];
        assert.ok(
          jobs.some(
            (job) =>
              prerequisites.includes(job.name) &&
              ["failure", "skipped", "cancelled", "timed_out"].includes(
                job.conclusion,
              ),
          ),
          "Missing promotion writer without an unsuccessful prerequisite",
        );
      } else if (writer.conclusion === "skipped") {
        assert.ok(
          (writer.steps ?? []).every(
            (step) =>
              step.status === "completed" && step.conclusion === "skipped",
          ),
          "Skipped writer contains a possible request",
        );
      } else if (
        service === "github" &&
        role === "npm" &&
        n >= Number(npmAttempt) &&
        writer.conclusion === "success"
      ) {
        const original = writerAttempts
          .find(({ run }) => run.run_attempt === Number(npmAttempt))
          ?.inventory.jobs.find((job) => job.name === "npm");
        assert.ok(
          original?.conclusion === "success" &&
            sameJobExecution(original, writer) &&
            isDeepStrictEqual(
              jobIdentity(original).steps,
              jobIdentity(writer).steps,
            ),
          "Unexpected earlier npm execution before GitHub promotion",
        );
      } else {
        assert.ok(
          writerNeverRequested(writer),
          "A prior possible promotion write requires verification or owner reconciliation",
        );
      }
    }
  }
}

/** Capture complete original inventories and authenticated artifact bytes before retention expires. */
export async function collectWriterHistory({
  env = process.env,
  checkpoints = [],
  gh = (args) => native("gh", args),
  download = downloadEvidence,
  readEvidence,
  approvedControllers,
  intents: providedIntents,
  verifyIntent,
  requireIntent = false,
  retainedRuns = [],
  command,
  admitSubject,
  only,
  capturePromotionGuard = false,
  selectedUploads = [],
} = {}) {
  const {
    runs: observedRuns,
    intents,
    approvedControllers: controllers,
    version,
    retains,
  } = readScopedWriterRuns(env, {
    gh,
    intents: providedIntents,
    verifyIntent,
    admitSubject,
    retainedRuns: only ? [...retainedRuns, only.run] : retainedRuns,
    currentRetainedOnly: Boolean(only),
    retainedAttempts: () =>
      checkpoints.flatMap((checkpoint) => checkpoint.writerAttempts ?? []),
    retainedNonWriterRuns: () =>
      checkpoints.flatMap((checkpoint) => checkpoint.nonWriterRuns ?? []),
    approvedControllers,
    command,
  });
  let currentWriter;
  if (only) {
    assert.match(only.run, /^[1-9]\d{0,15}$/u);
    assert.match(only.attempt, /^[1-9]\d?$/u);
    const selected = [...observedRuns.values()]
      .flat()
      .find((run) => String(run.id) === only.run);
    assert.ok(
      selected && Number(only.attempt) <= selected.run_attempt,
      "Missing exact current writer attempt",
    );
    const workflow = writerWorkflow(selected);
    assert.equal(
      controllerVersion(selected.head_sha, command),
      version,
      "Hosted export requires the current writer version",
    );
    assert.ok(
      intents.some(
        (intent) =>
          intent.workflow === workflow &&
          intent.number === selected.run_number &&
          intent.attempt === Number(only.attempt) &&
          intent.controller === selected.head_sha,
      ),
      "Owner-signed reservation for the selected writer attempt is missing",
    );
    currentWriter = {
      run: only.run,
      attempt: only.attempt,
      version,
      controller: selected.head_sha,
      decisions: {},
    };
  }
  const keep = ({ run }) =>
    only
      ? String(run.id) === only.run && run.run_attempt <= Number(only.attempt)
      : retains(run);
  const retained = mergeWriterHistory(
    ...checkpoints.map((checkpoint) => checkpoint.writers.filter(keep)),
  );
  const writerAttempts = checkpoints.flatMap((checkpoint) =>
    (checkpoint.writerAttempts ?? []).filter(keep),
  );
  const signedNonWriterRuns = checkpoints.flatMap(
    (record) => record.nonWriterRuns ?? [],
  );
  const observedNonWriterRuns = [];
  for (const { run } of [...retained, ...writerAttempts]) {
    writerWorkflow(run);
    assert.ok(
      controllers.has(run.head_sha),
      "Current writer is outside protected main history",
    );
  }
  const promotionRuns = [];
  const live = [],
    missing = [];
  const scratch = mkdtempSync(
    join(env.RUNNER_TEMP ?? tmpdir(), "markdown-quality-writer-history-"),
  );
  try {
    for (const [name, jobsForWorkflow] of Object.entries(writerJobs)) {
      const workflow = name + ".yml";
      const runs = observedRuns.get(name);
      if (capturePromotionGuard) promotionRuns.push(...runs);
      if (!only)
        verifyWriterInventory(
          name,
          runs,
          checkpoints,
          intents,
          env,
          requireIntent,
        );
      for (const run of runs) {
        const executions = [];
        const attemptHistory = [];
        assert.equal(run.path, `.github/workflows/${workflow}`);
        if (outsideWriterRef(run)) {
          if (
            intents.some(
              (intent) =>
                intent.workflow === name && intent.number === run.run_number,
            )
          )
            observedNonWriterRuns.push(run);
          continue;
        }
        if (only && String(run.id) !== only.run) continue;
        const current = String(run.id) === String(env.GITHUB_RUN_ID);
        if (!current && !only)
          assert.equal(
            run.status,
            "completed",
            "Another release operation can still execute; stop/supersede and reconcile it first",
          );
        writerWorkflow(run);
        assert.ok(
          controllers.has(run.head_sha),
          "Writer source is outside protected main history",
        );
        assert.ok(
          Number.isInteger(run.run_attempt) &&
            run.run_attempt > 0 &&
            run.run_attempt <= 50,
        );
        const last = only
          ? Number(only.attempt)
          : current
            ? Number(env.GITHUB_RUN_ATTEMPT) - 1
            : run.run_attempt;
        for (let attempt = 1; attempt <= last; attempt++) {
          const retainedAttempt = retained.filter(
            (entry) =>
              String(entry.run.id) === String(run.id) &&
              entry.attempt === attempt,
          );
          for (const entry of retainedAttempt) sameWriterRun(entry.run, run);
          const signedAttempt = writerAttempts.find(
            (entry) =>
              entry.run.id === run.id && entry.run.run_attempt === attempt,
          );
          if (signedAttempt) sameWriterRun(signedAttempt.run, run);
          const readOriginal = (args, fallback) => {
            try {
              return JSON.parse(gh(args));
            } catch (error) {
              if (![404, 410].includes(error.httpStatus)) throw error;
              assert.ok(
                retainedAttempt.length || signedAttempt,
                "Deleted original attempt requires complete signed history",
              );
              assert.ok(
                retainedAttempt.every(
                  (entry) =>
                    entry.run.head_sha === run.head_sha &&
                    entry.run.path === run.path,
                ),
              );
              return fallback(retainedAttempt);
            }
          };
          const original = readOriginal(
            [
              "api",
              `repos/${repository}/actions/runs/${run.id}/attempts/${attempt}`,
            ],
            (entries) => signedAttempt?.run ?? entries[0].run,
          );
          writerWorkflow(original);
          sameWriterRun(original, run);
          assert.equal(original.run_attempt, attempt);
          if (only)
            assert.equal(
              original.status,
              "completed",
              "Wait for the selected writer attempt to complete",
            );
          const jobs = readOriginal(
            [
              "api",
              `repos/${repository}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`,
            ],
            (entries) => signedAttempt?.inventory ?? entries[0].inventory,
          );
          assert.equal(jobs.total_count, jobs.jobs.length);
          attemptHistory.push({ run: original, jobs });
          const artifactPages = readOriginal(
            [
              "api",
              `repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`,
              "--paginate",
              "--slurp",
            ],
            (entries) => [
              {
                artifacts: entries.map((entry) => ({
                  ...entry.artifact,
                  expired: true,
                })),
              },
            ],
          );
          const artifacts = artifactPages.flatMap((page) => page.artifacts);
          for (const job of jobs.jobs.filter((entry) =>
            jobsForWorkflow.includes(entry.name),
          )) {
            assert.equal(job.run_id, original.id);
            assert.equal(job.run_attempt, attempt);
            assert.equal(job.head_sha, original.head_sha);
            if (!originalExecution(job, executions)) continue;
            const base = { run: original, attempt, job, inventory: jobs };
            const names =
              job.name === "stage"
                ? [`publication-source-and-manifest-${attempt}`]
                : job.name === "archive"
                  ? [`archive-journal-${attempt}`]
                  : job.name === "admit"
                    ? [`promotion-admission-${attempt}`]
                    : job.name === "reconcile"
                      ? [`release-reconciliation-${attempt}`]
                      : job.name === "Read-only release completion"
                        ? [`release-completion-${attempt}`]
                        : job.name === "Read-only archive completion"
                          ? [`archive-completion-${attempt}`]
                          : [
                              `${job.name}-operation-${attempt}`,
                              `${job.name}-promotion-journal-${attempt}`,
                            ];
            const matches = artifacts.filter((artifact) =>
              names.includes(artifact.name),
            );
            assert.ok(matches.length <= 1, "Ambiguous writer artifact");
            const old = retained.find((entry) => key(entry) === key(base));
            if (!matches.length && !old && job.name === "stage") {
              const known = selectedUploads.find(
                (receipt) =>
                  receipt.run === String(run.id) &&
                  receipt.attempt === String(attempt) &&
                  receipt.job === job.id &&
                  names.includes(receipt.name),
              );
              if (known) {
                const lookup =
                  readEvidence ??
                  createRepositoryReader({
                    repository,
                    token: env.GH_TOKEN ?? env.GITHUB_TOKEN,
                    budgetMs: budgets.collection,
                  });
                const exact = await lookup("/actions/artifacts/" + known.id, {
                  pendingArtifact: true,
                });
                for (const field of ["id", "name", "digest"])
                  assert.equal(
                    exact[field],
                    known[field],
                    "Selected artifact identity changed",
                  );
                matches.push(exact);
              }
            }
            if (!matches.length && !old && writerNeverRequested(job)) continue;
            if (
              optionalReader(job.name) &&
              (!matches.length || matches[0].expired) &&
              !old
            )
              continue;
            if (!matches.length || matches[0].expired) {
              assert.ok(
                !old ||
                  isDeepStrictEqual(
                    inventoryIdentity(old.inventory),
                    inventoryIdentity(jobs),
                  ),
                "Checkpoint original inventory changed",
              );
              if (old && matches.length)
                for (const name of [
                  "id",
                  "name",
                  "size_in_bytes",
                  "digest",
                  "workflow_run",
                ])
                  assert.deepEqual(
                    old.artifact[name],
                    matches[0][name],
                    "Checkpoint artifact identity changed",
                  );
              if (!old) {
                missing.push({
                  workflow: original.path,
                  run: run.id,
                  attempt,
                  job: job.id,
                  reason: "missing-original-writer-artifact",
                });
              }
              continue;
            }
            const artifact = matches[0],
              destination = join(scratch, `${run.id}-${attempt}-${job.id}`);
            assert.equal(artifact.workflow_run.id, run.id);
            assert.equal(
              artifact.workflow_run.repository_id,
              run.repository.id,
            );
            assert.equal(
              artifact.workflow_run.head_repository_id,
              run.head_repository.id,
            );
            assert.equal(artifact.workflow_run.head_sha, original.head_sha);
            const read =
              readEvidence ??
              createRepositoryReader({
                repository,
                token: env.GH_TOKEN ?? env.GITHUB_TOKEN,
                budgetMs: budgets.collection,
              });
            if (job.name === "stage") {
              let acknowledgment;
              try {
                acknowledgment = await publicationUploadAcknowledgment(
                  job,
                  artifact.name,
                  read,
                );
              } catch (error) {
                if (!old || ![404, 410].includes(error.httpStatus)) throw error;
                acknowledgment = old.artifact;
              }
              assert.ok(
                acknowledgment,
                "Original staging upload acknowledgment is unavailable",
              );
              for (const name of ["id", "name", "digest"])
                assert.equal(
                  artifact[name],
                  acknowledgment[name],
                  "Writer artifact differs from its original acknowledgment",
                );
            }
            await download({
              id: artifact.id,
              destination,
              read,
              runId: run.id,
              repositoryId: run.repository.id,
              headRepositoryId: run.head_repository.id,
              headSha: run.head_sha,
              expectedArtifact: artifact,
            });
            live.push({
              ...base,
              artifact,
              files: retainedFiles(destination, old),
            });
          }
          writerAttempts.push({
            run: original,
            inventory: jobs,
          });
        }
      }
    }
    const writers = mergeWriterHistory(retained, live);
    for (const entry of writers) {
      const verifiedStage = checkRequestJournal(entry);
      if (!currentWriter) continue;
      const reserved = intents
        .filter(
          (intent) =>
            intent.workflow === writerWorkflow(entry.run) &&
            intent.number === entry.run.run_number &&
            intent.attempt === entry.attempt &&
            intent.controller === entry.run.head_sha,
        )
        .map(({ decision }) => decision);
      const digest = verifyCurrentWriterFiles(
        entry,
        version,
        reserved,
        verifiedStage,
      );
      if (!digest) continue;
      const previous = currentWriter.decisions[entry.attempt];
      assert.ok(
        previous === undefined || previous === digest,
        "Conflicting decisions for the retained attempt",
      );
      currentWriter.decisions[entry.attempt] = digest;
    }
    return {
      writers,
      missing,
      writerAttempts: mergeWriterAttempts(writerAttempts),
      ...(capturePromotionGuard
        ? {
            promotionGuard: promotionGuard(
              promotionRuns,
              intents,
              env,
              Number(env.GITHUB_RUN_ATTEMPT),
            ),
          }
        : {}),
      nonWriterRuns: mergeNonWriterRuns(
        signedNonWriterRuns,
        observedNonWriterRuns,
      ),
      ...(currentWriter && { currentWriter }),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Follow authenticated parent decisions so a continuation cannot forget an earlier writer. */
export function recoveryLineage(
  operation,
  authenticated,
  { completed = false } = {},
) {
  const lineage = [],
    seen = new Set();
  let selected = operation;
  while (resumesOperation(selected)) {
    const key = `${selected.originalOperationId}/${selected.originalDecisionSha256}`;
    assert.ok(
      !seen.has(key) && seen.size < 50,
      "Cyclic or excessive recovery lineage",
    );
    seen.add(key);
    const parent = authenticated.find(
      (writer) =>
        writer.context.operationId === selected.originalOperationId &&
        writer.context.decisionSha256 === selected.originalDecisionSha256 &&
        String(writer.entry.run.id) === String(selected.originalWriter.run) &&
        String(writer.entry.attempt) ===
          String(selected.originalWriter.attempt) &&
        String(writer.entry.job.id) === String(selected.originalWriter.job) &&
        hash(writer.bytes) === selected.originalJournalSha256,
    );
    // A successful native partial completion already authenticated this terminal
    // staging root before its recovery effects. It is not a new authority to write.
    if (
      !parent &&
      completed &&
      selected.operation === "partial" &&
      selected.affectedManifestSha256 &&
      selected.originalJournals
    )
      break;
    assert.ok(parent, "Missing original recovery ancestor");
    const file = parent.entry.files["operation.json"];
    assert.equal(file?.sha256, selected.originalDecisionSha256);
    const decision = JSON.parse(Buffer.from(file.base64, "base64"));
    assert.equal(decision.operationId, selected.originalOperationId);
    lineage.push(parent);
    selected = decision;
  }
  return lineage;
}

/** Fresh operations refuse ambiguous predecessors; checkpoint fallback must carry both histories and qualification. */
export function verifyActiveOperations(
  operation,
  decisionSha256,
  writers,
  authenticated,
) {
  const completed = new Set(),
    recovered = new Set();
  const operationKey = (id, digest) => `${id}/${digest}`;
  const allowed = resumesOperation(operation)
    ? recoveryLineage(operation, authenticated)
    : [];
  for (const entry of writers) {
    if (entry.job.conclusion !== "success") continue;
    if (
      entry.job.name === "Read-only release completion" &&
      entry.files["completion.json"]
    ) {
      const record = JSON.parse(
        Buffer.from(entry.files["completion.json"].base64, "base64"),
      );
      if (record.status !== "complete") continue;
      const original = record.operation;
      assert.equal(original.operationId, record.operationId);
      // An npm-only retirement has no GitHub writer; every other completion
      // still names and authenticates both original writers.
      const services = githubWriterRequired(original)
        ? ["npm", "github"]
        : ["npm"];
      if (!services.includes("github"))
        assert.equal(record.originalWriters.github, null);
      for (const service of services) {
        const context = record.originalWriters[service];
        assert.ok(
          authenticated.some(
            (writer) =>
              writer.entry.job.name === service &&
              writer.context.operationId === record.operationId &&
              writer.context.decisionSha256 === record.decisionSha256 &&
              isDeepStrictEqual(writer.context, context),
          ),
          "Completion is missing its exact original writer",
        );
      }
      completed.add(operationKey(record.operationId, record.decisionSha256));
      if (resumesOperation(original)) {
        const key = operationKey(
          original.originalOperationId,
          original.originalDecisionSha256,
        );
        const destination =
          original.operation === "partial" ? recovered : completed;
        destination.add(key);
        for (const ancestor of recoveryLineage(original, authenticated, {
          completed: true,
        }))
          destination.add(
            operationKey(
              ancestor.context.operationId,
              ancestor.context.decisionSha256,
            ),
          );
      }
    }
    if (
      entry.job.name === "Read-only archive completion" &&
      entry.files["completion.json"]
    ) {
      const record = JSON.parse(
        Buffer.from(entry.files["completion.json"].base64, "base64"),
      );
      if (record.status === "complete") {
        const original = authenticated.find((writer) =>
          isDeepStrictEqual(writer.context, record.originalWriter),
        );
        assert.ok(original, "Archive completion lacks its original writer");
        completed.add(
          operationKey(
            original.context.operationId,
            original.context.decisionSha256,
          ),
        );
      }
    }
    if (
      entry.job.name === "reconcile" &&
      entry.files["provider-observation.json"]
    ) {
      const record = JSON.parse(
        Buffer.from(entry.files["provider-observation.json"].base64, "base64"),
      );
      if (
        record.wholeOperationComplete === true &&
        record.readerController === entry.run.head_sha
      ) {
        const original = authenticated.find(
          (writer) =>
            isDeepStrictEqual(writer.context, record.originalContext) &&
            hash(writer.bytes) === record.journalSha256,
        );
        assert.ok(
          original,
          "Whole-operation observation lacks its exact original writer",
        );
        completed.add(
          operationKey(
            original.context.operationId,
            original.context.decisionSha256,
          ),
        );
      }
    }
  }
  assert.ok(
    !recovered.has(operationKey(operation.operationId, decisionSha256)),
    "This interrupted operation was recovered; do not reactivate it",
  );
  for (const original of authenticated) {
    if (
      ![
        ".github/workflows/promote-release.yml",
        ".github/workflows/github-release.yml",
      ].includes(original.context.workflow) ||
      !original.effects.length
    )
      continue;
    const key = operationKey(
      original.context.operationId,
      original.context.decisionSha256,
    );
    if (completed.has(key) || recovered.has(key)) continue;
    if (original.context.operationId === operation.operationId) {
      assert.equal(original.context.decisionSha256, decisionSha256);
      continue;
    }
    assert.ok(
      allowed.some(
        (ancestor) =>
          ancestor.context.operationId === original.context.operationId &&
          ancestor.context.decisionSha256 === original.context.decisionSha256,
      ),
      "An earlier release operation awaits read-only completion, reconciliation or explicit recovery",
    );
  }
}

/** Accept the exact public reconciliation only from an already verified complete archive bundle. */
export function qualifiedCoreStage(entry, file, qualified) {
  if (
    !qualified ||
    releaseContract(qualified.version).kind !== "core-only" ||
    qualified.manifestSha256 !==
      entry.files["frozen-release/release-manifest.json"]?.sha256 ||
    qualified.evidence["stage-core.jsonl"] !== file.sha256
  )
    return false;
  const [archive] = qualified.archives;
  const [origin] = qualified.origins;
  assert.equal(archive.package, origin.package);
  assert.equal(origin.source, entry.run.head_sha);
  assert.equal(String(origin.run), String(entry.run.id));
  assert.equal(String(origin.attempt), String(entry.attempt));
  const bytes = Buffer.from(file.base64, "base64");
  assert.equal(hash(bytes), file.sha256);
  const binding = bindStagingReconciliation(
    bytes,
    { ...archive, version: qualified.version },
    origin,
    qualified,
    origin.reviewSha256 === qualified.decision.reviewSha256
      ? undefined
      : retainedFileBytes(entry.files["provider/release-review.json"]).toString(
          "utf8",
        ),
  );
  assert.equal(
    hash(Buffer.from(JSON.stringify(binding, null, 2) + "\n")),
    qualified.evidence["stage-core-reconciliation.json"],
    "The admitted public qualification does not settle the original core request",
  );
  return true;
}

export function isPinnedNpmRollback(operation) {
  return (
    operation?.operation === "restore" &&
    operation.version === rollbackRelease.version &&
    operation.qualificationSha256 === rollbackRelease.qualificationSha256 &&
    operation.githubNoop === true &&
    !githubWriterRequired(operation)
  );
}

/** Recover terminal credit only from the exact intent named by reconciliation. */
function reconciledPinnedRollback(candidate, writers) {
  const file = candidate.files["provider-observation.json"];
  if (!file) return;
  const record = JSON.parse(retainedFileBytes(file));
  const { originalAdmission: link, originalContext: npm } = record;
  if (
    !link ||
    record.kind !== "release-effect-observation" ||
    record.readerController !== candidate.run.head_sha ||
    record.wholeOperationComplete !== true ||
    record.completion?.status !== "complete" ||
    record.observedState !== "target-visible"
  )
    return;
  assert.equal(npm.job, "npm");
  const matches = writers.filter(
    (writer) =>
      String(writer.run.id) === npm.run &&
      String(writer.attempt) === npm.attempt &&
      writer.job.name === "npm" &&
      writer.artifact?.id === record.originalArtifactId &&
      writer.files["effects.jsonl"]?.sha256 === record.journalSha256,
  );
  if (!matches.length) return;
  assert.equal(matches.length, 1, "Ambiguous reconciled npm writer");
  const [writer] = matches;
  const approval = writer.files["operation.json"];
  assert.equal(approval?.sha256, npm.decisionSha256);
  const prior = JSON.parse(retainedFileBytes(approval));
  if (!isPinnedNpmRollback(prior)) return;
  verifyCurrentReleaseOperation(prior);
  verifyWriterProducer(npm, writer);
  assert.equal(npm.operationId, prior.operationId);
  assert.equal(npm.manifestSha256, prior.manifestSha256);
  const effects = verifyEffectJournal(
    retainedFileBytes(writer.files["effects.jsonl"]),
    npm,
  );
  const effect = effects.find(({ sequence }) => sequence === record.sequence);
  assert.deepEqual(effect, record.effect);
  assert.equal(effect.provider, "npm");
  assert.deepEqual(effect.originalAdmission, link);
  return { link, npm, prior, decisionSha256: npm.decisionSha256 };
}

/** Use the same authenticated admission binding for sealed and reconciled rollback. */
function matchesPinnedStagingReceipt(
  entry,
  journalSha256,
  writers,
  { link, npm, prior, decisionSha256 },
) {
  if (!link) return false;
  const admissions = writers.filter(
    (writer) =>
      String(writer.run.id) === link.context.run &&
      String(writer.attempt) === link.context.attempt &&
      writer.job.name === "admit" &&
      writer.job.conclusion === "success" &&
      writer.job.id === link.jobId &&
      writer.artifact?.id === link.artifactId &&
      writer.files["admission.json"]?.sha256 === link.sha256,
  );
  if (admissions.length === 0) return false;
  assert.equal(admissions.length, 1, "Ambiguous original rollback admission");
  const [admission] = admissions;
  assert.equal(link.context.run, npm.run);
  assert.ok(Number(link.context.attempt) <= Number(npm.attempt));
  const original = JSON.parse(
    retainedFileBytes(admission.files["admission.json"]),
  );
  verifyWriterProducer(original.context, admission);
  assert.deepEqual(original.context, link.context);
  assert.equal(original.schemaVersion, 1);
  assert.deepEqual(original.operation, prior);
  assert.equal(original.context.operationId, prior.operationId);
  assert.equal(original.context.decisionSha256, decisionSha256);
  assert.equal(original.decisionSha256, decisionSha256);
  assert.equal(
    original.qualificationSha256,
    rollbackRelease.qualificationSha256,
  );
  const manifestFile = entry.files["frozen-release/release-manifest.json"];
  const manifest = JSON.parse(retainedFileBytes(manifestFile));
  const [archive] = manifest.archives;
  return (original.history.stagingReconciliations ?? []).some(
    (receipt) =>
      receipt.kind === "original-core-stage-published" &&
      receipt.run === String(entry.run.id) &&
      receipt.attempt === String(entry.attempt) &&
      receipt.job === String(entry.job.id) &&
      receipt.journalSha256 === journalSha256 &&
      receipt.manifestSha256 === manifestFile.sha256 &&
      receipt.version === manifest.version &&
      receipt.version === prior.priors[archive.package] &&
      receipt.package === archive.package &&
      receipt.channel === prior.label &&
      receipt.integrity === archive.integrity &&
      receipt.sha256 === archive.sha256,
  );
}

export function completedStagingRecovery(entry, journalSha256, writers) {
  return writers.some((candidate) => {
    if (candidate.job.conclusion !== "success") return false;
    if (candidate.job.name === "reconcile") {
      const reconciliation = reconciledPinnedRollback(candidate, writers);
      return (
        !!reconciliation &&
        matchesPinnedStagingReceipt(
          entry,
          journalSha256,
          writers,
          reconciliation,
        )
      );
    }
    if (
      candidate.job.name !== "Read-only release completion" ||
      !candidate.files["completion.json"]
    )
      return false;
    const completion = JSON.parse(
      Buffer.from(candidate.files["completion.json"].base64, "base64"),
    );
    const prior = completion.operation;
    if (completion.status !== "complete") return false;
    if (isPinnedNpmRollback(prior)) {
      assert.equal(completion.operationId, prior.operationId);
      return matchesPinnedStagingReceipt(entry, journalSha256, writers, {
        link: completion.originalAdmission,
        npm: completion.originalWriters.npm,
        prior,
        decisionSha256: completion.decisionSha256,
      });
    }
    if (prior?.operation !== "partial" || !prior.affectedManifestSha256)
      return false;
    return (
      String(prior.originalWriter.run) === String(entry.run.id) &&
      String(prior.originalWriter.attempt) === String(entry.attempt) &&
      String(prior.originalWriter.job) === String(entry.job.id) &&
      prior.affectedManifestSha256 ===
        entry.files["frozen-release/release-manifest.json"]?.sha256 &&
      prior.originalDecisionSha256 ===
        entry.files["provider/release-review.json"]?.sha256 &&
      Object.values(prior.originalJournals).includes(journalSha256)
    );
  });
}

/** A missing original timestamp must never erase a newer writer observation. */
export function latestPublicationWriteAt(writers) {
  let latest;
  for (const entry of writers) {
    if (entry.run.path !== ".github/workflows/publish.yml") continue;
    const raw = entry.run.updated_at;
    const observed = typeof raw === "string" ? Date.parse(raw) : NaN;
    assert.ok(
      Number.isFinite(observed),
      "Original publication writer timestamp is missing or invalid",
    );
    latest = latest === undefined ? observed : Math.max(latest, observed);
  }
  return latest === undefined ? undefined : new Date(latest).toISOString();
}

function retainedArchiveContinuation(
  operation,
  observation,
  original,
  checkpoints,
  decisionSha256,
) {
  if (!original) return undefined;
  assert.equal(operation.operation, "archive");
  const release = observation?.archive;
  assert.ok(
    Number.isSafeInteger(original.releaseId) &&
      original.releaseId > 0 &&
      release?.id === original.releaseId &&
      release.tag_name === "v" + operation.version &&
      (release.draft === true ||
        (release.immutable === true && release.prerelease === true)),
    "Archive continuation requires the original live draft or pending classification",
  );
  const matches = mergeWriterHistory(
    ...checkpoints
      .filter(
        ({ currentWriter }) =>
          currentWriter?.run === String(original.run) &&
          currentWriter?.attempt === String(original.attempt),
      )
      .map(({ writers }) =>
        writers.filter(
          ({ run, attempt, job }) =>
            String(run.id) === String(original.run) &&
            String(attempt) === String(original.attempt) &&
            String(job.id) === String(original.job) &&
            job.name === "archive",
        ),
      ),
  );
  assert.equal(
    matches.length,
    1,
    "Missing exact signed original archive writer",
  );
  const [entry] = matches;
  const journal = retainedFileBytes(entry.files["effects.jsonl"]);
  const acceptance = retainedFileBytes(entry.files["release-acceptance.json"]);
  assert.equal(hash(journal), original.journalSha256);
  assert.equal(hash(acceptance), original.decisionSha256);
  assert.equal(original.decisionSha256, decisionSha256);
  const { context } = JSON.parse(journal.toString("utf8").split("\n", 1)[0]);
  verifyWriterProducer(context, entry);
  assert.equal(context.decisionSha256, original.decisionSha256);
  assert.equal(context.version, operation.version);
  assert.equal(context.manifestSha256, operation.manifestSha256);
  assert.equal(context.operationId, operation.operationId);
  assert.ok(
    verifyEffectJournal(journal, context).length,
    "Original archive writer made no request",
  );
  assert.equal(readArchiveWriterIdentity(entry, context), original.releaseId);
  return String(original.run);
}

/** Include the original runs named by already signed parents before scoping live history. */
function retainedRecoveryRuns(operation, checkpoints) {
  if (!operation.originalWriter) return [];
  const runs = [];
  const seen = new Set();
  let selected = operation;
  do {
    const { run, attempt, job } = selected.originalWriter;
    const identity = `${run}/${attempt}/${job}`;
    assert.ok(
      !seen.has(identity) && seen.size < 50,
      "Cyclic or excessive recovery lineage",
    );
    seen.add(identity);
    runs.push(String(run));
    if (!resumesOperation(selected)) break;
    const parents = mergeWriterHistory(
      ...checkpoints.map(({ writers }) =>
        writers.filter(
          (entry) =>
            String(entry.run.id) === String(run) &&
            String(entry.attempt) === String(attempt) &&
            String(entry.job.id) === String(job),
        ),
      ),
    );
    assert.ok(parents.length <= 1, "Ambiguous signed recovery ancestor");
    const [parent] = parents;
    const decision = parent?.files["operation.json"];
    if (!decision) break;
    assert.equal(
      parent.files["effects.jsonl"]?.sha256,
      selected.originalJournalSha256,
    );
    assert.equal(decision.sha256, selected.originalDecisionSha256);
    const original = JSON.parse(retainedFileBytes(decision));
    assert.equal(original.operationId, selected.originalOperationId);
    selected = original;
  } while (resumesOperation(selected));
  return runs;
}

/**
 * Authenticate every prior writer effect before another release effect.
 * `checkpoint` names the owner-selected signed refs; a caller that already
 * authenticated exactly those refs in this operation may pass them as
 * `checkpoints` so the same immutable bytes are not read and verified again.
 */
export async function admitPriorReleaseEffects(
  operation,
  {
    env = process.env,
    checkpoint,
    checkpoints: authenticatedCheckpoints,
    gh = (args) => native("gh", args),
    admittedTarget,
    archiveObservation,
    archiveContinuation,
    stageContinuation,
    stageQualification,
    collectHistory = collectWriterHistory,
    verifyPublishedStage = authenticatePublishedCoreStage,
    verifyRollbackStage = authenticatePinnedRollbackStage,
  } = {},
) {
  const checkpoints =
    authenticatedCheckpoints ??
    readSignedHistoryRefs(checkpoint ? JSON.parse(checkpoint) : [], gh);
  const priorArchive = retainedArchiveContinuation(
    operation,
    archiveObservation,
    archiveContinuation,
    checkpoints,
    env.OPERATION_SHA,
  );
  const workflow =
    operation.operation === "stage"
      ? "publish"
      : operation.operation === "archive"
        ? "github-release"
        : "promote-release";
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    `${repository}/.github/workflows/${workflow}.yml@refs/heads/main`,
  );
  const recoveryRuns = retainedRecoveryRuns(operation, checkpoints);
  const stageOrigin = stageContinuation?.map.records[0];
  const retained = stageOrigin?.state === "retained" ? stageOrigin : undefined;
  const observed = await collectHistory({
    env,
    checkpoints,
    gh,
    requireIntent: true,
    admitSubject: (version) => {
      if (operation.version === version) return;
      if (
        operation.version === rollbackRelease.version &&
        verifyCurrentReleaseOperation(operation)
      )
        return;
      const retainedStage =
        operation.operation === "stage" &&
        stageContinuation?.map.version === operation.version &&
        stageContinuation.map.recovery?.run &&
        stageContinuation.map.records[0]?.state === "retained";
      const resumedOperation =
        resumesOperation(operation) && operation.originalWriter?.run;
      assert.ok(
        releaseContract(operation.version).kind === "core-only" &&
          (retainedStage || resumedOperation || priorArchive),
        "Fresh release subject must match the protected controller version",
      );
    },
    retainedRuns: [
      ...recoveryRuns,
      String(stageContinuation?.map.recovery?.run ?? ""),
      ...(retained ? [String(retained.run)] : []),
      ...(stageContinuation?.publicationHistory?.history ?? [])
        .filter((row) => String(row.run.id) !== String(env.GITHUB_RUN_ID))
        .map((row) => String(row.run.id)),
      priorArchive,
    ],
    capturePromotionGuard: workflow === "promote-release",
    selectedUploads:
      stageContinuation?.publicationHistory?.history.flatMap((row) =>
        row.uploadReceipt ? [row.uploadReceipt] : [],
      ) ?? [],
  });
  assert.equal(
    observed.missing.length,
    0,
    "Original writer evidence expired; retain complete signed history and qualification before continuing",
  );
  const settled = {},
    settledGithub = [];
  const authenticated = [];
  const stagingReconciliations = [];
  const stages = new Map(
    observed.writers
      .filter((entry) => entry.job.name === "stage")
      .map((entry) => [entry, checkRequestJournal(entry)]),
  );
  const latestStageWriteAt = latestPublicationWriteAt(
    observed.writers.filter((entry) => stages.get(entry)?.effect !== "none"),
  );
  if (
    stageContinuation?.review &&
    (retained || releaseContract(operation.version).backend === "first-party")
  ) {
    const writers =
      retained &&
      observed.writers.filter(
        (entry) =>
          entry.job.name === "stage" &&
          String(entry.run.id) === retained.run &&
          String(entry.attempt) === retained.attempt,
      );
    if (retained)
      assert.equal(writers.length, 1, "Missing or ambiguous retained writer");
    verifyRecoveryPreflight(writers?.[0], stageContinuation, observed);
  }
  const pinnedNpmRollback = isPinnedNpmRollback(operation);
  let rollbackStageReconciled = false;
  const settlements = [...(operation.settlements ?? [])];
  let archiveProofs;
  const readArchiveProofs = () =>
    (archiveProofs ??= [
      archiveObservation,
      ...checkpoints.flatMap(checkpointTargets).map((target) => ({
        qualified: target.qualified,
        archive: {
          ...target.archive,
          id: target.archive.releaseId,
          tag_name: `v${target.qualified.version}`,
          draft: false,
        },
        expectedAssets: target.archive.assets,
        latestId: target.archive.latestId,
      })),
    ]);
  for (const entry of observed.writers) {
    const file = entry.files["operation.json"],
      journal = entry.files["effects.jsonl"];
    if (!file || !journal) continue;
    const context = JSON.parse(
      Buffer.from(journal.base64, "base64").toString("utf8").split("\n")[0],
    ).context;
    assert.equal(file.sha256, context.decisionSha256);
    const decision = JSON.parse(Buffer.from(file.base64, "base64"));
    assert.equal(decision.operationId, context.operationId);
    settlements.push(...(decision.settlements ?? []));
  }
  for (const entry of observed.writers) {
    if (
      [
        "admit",
        "Read-only release completion",
        "Read-only archive completion",
        "reconcile",
      ].includes(entry.job.name)
    )
      continue;
    if (
      operation.operation === "partial" &&
      entry.job.name === "stage" &&
      String(entry.run.id) === String(operation.originalWriter?.run) &&
      String(entry.attempt) === String(operation.originalWriter.attempt) &&
      String(entry.job.id) === String(operation.originalWriter.job)
    ) {
      const original = await authenticateStagingRecovery(entry, operation, {
        gh,
      });
      authenticated.push(original);
      stagingReconciliations.push(original.observation);
      continue;
    }
    const journal = entry.files["effects.jsonl"];
    if (!journal) {
      if (
        stages.has(entry)
          ? stages.get(entry).effect === "none"
          : writerNeverRequested(entry.job)
      )
        continue;
      assert.equal(
        entry.job.name,
        "stage",
        "Current writer lacks its original effect journal",
      );
      const file = entry.files["staging-journal/core.jsonl"];
      assert.ok(file, "Current stage is missing its original request journal");
      const records = retainedFileBytes(file)
        .toString("utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.ok(
        records.length === 1 || records.length === 2,
        "Incomplete core staging journal",
      );
      assert.equal(records[0].state, "attempted");
      if (records[1]?.state === "staged-awaiting-owner") continue;
      if (records[1]) assert.equal(records[1].state, "outcome-unknown");
      const settled =
        completedStagingRecovery(entry, file.sha256, observed.writers) ||
        qualifiedCoreStage(
          entry,
          file,
          stageQualification ?? admittedTarget?.qualified,
        ) ||
        checkpoints
          .flatMap(checkpointTargets)
          .some(({ qualified }) => qualifiedCoreStage(entry, file, qualified));
      if (
        !settled &&
        operation.operation === "stage" &&
        retained?.run === String(entry.run.id) &&
        retained.attempt === String(entry.attempt)
      ) {
        stagingReconciliations.push(
          await verifyPublishedStage(entry, stageContinuation, {
            gh,
            publicBytes: verifyPublicRegistryArchives,
            latestStageWriteAt,
          }),
        );
      } else if (!settled && pinnedNpmRollback) {
        assert.ok(
          !rollbackStageReconciled,
          "Multiple uncertain staging requests block pinned cutover rollback",
        );
        stagingReconciliations.push(
          await verifyRollbackStage(entry, operation, {
            gh,
            publicBytes: verifyPublicRegistryArchives,
          }),
        );
        rollbackStageReconciled = true;
      } else
        assert.ok(
          settled,
          "A current unknown stage requires its exact public reconciliation",
        );
      continue;
    }
    const bytes = retainedFileBytes(journal);
    const first = JSON.parse(bytes.toString("utf8").split("\n")[0]);
    assert.equal(
      first.schemaVersion,
      2,
      "Current writer evidence must include the typed effect journal",
    );
    const effects = verifyEffectJournal(bytes, first.context);
    if (first.context.retiredVersion !== undefined) {
      const decision = entry.files["operation.json"];
      assert.equal(decision?.sha256, first.context.decisionSha256);
      const approved = JSON.parse(Buffer.from(decision.base64, "base64"));
      assert.equal(
        first.context.retiredVersion,
        retirementJournalVersion(approved),
      );
      assert.equal(first.context.version, approved.version);
      assert.ok(
        effects.every(({ subject }) => approved.scope.npm.includes(subject)),
      );
    }
    if (
      first.context.workflow === ".github/workflows/github-release.yml" &&
      effects.length
    ) {
      const releaseId = readArchiveWriterIdentity(entry, first.context);
      for (const effect of effects) {
        if (effect.operation === "create") effect.releaseId = releaseId;
        else assert.equal(effect.releaseId, releaseId);
      }
      if (
        operation.operation === "archive" &&
        operation.manifestSha256 === first.context.manifestSha256
      )
        assert.equal(
          archiveObservation?.archive.id,
          releaseId,
          "Original archive draft was displaced or disappeared",
        );
    }
    verifyWriterProducer(first.context, entry);
    for (const effect of effects)
      if (effect.outcome !== "acknowledged") {
        if (
          readArchiveProofs().some((proof) =>
            archiveEffectObserved(effect, first.context, proof),
          )
        ) {
          effect.outcome = "acknowledged";
          continue;
        }
        const candidates = settlements.filter(
          (value) =>
            value.journalSha256 === hash(bytes) &&
            value.sequence === effect.sequence,
        );
        const settlement = candidates[0];
        for (const candidate of candidates)
          assert.deepEqual(
            candidate,
            settlement,
            "Conflicting retained effect settlements",
          );
        assert.ok(
          settlement,
          "An unknown prior effect must be reconciled before another request",
        );
        verifyEffectSettlement(settlement, bytes, first.context);
        for (const evidence of settlement.providerEvidence) {
          const proof = observed.writers.find(
            (candidate) =>
              candidate.job.id !== entry.job.id &&
              candidate.job.name === "reconcile" &&
              evidence.url ===
                `https://github.com/${repository}/actions/runs/${candidate.run.id}/job/${candidate.job.id}` &&
              candidate.files["provider-observation.json"]?.sha256 ===
                evidence.sha256,
          );
          assert.ok(
            proof,
            "Settlement observations must survive in authenticated original provider artifacts",
          );
          verifySettlementObservation(
            settlement,
            effect,
            first.context,
            JSON.parse(
              Buffer.from(
                proof.files["provider-observation.json"].base64,
                "base64",
              ),
            ),
            proof,
          );
        }
        effect.outcome =
          settlement.disposition === "applied"
            ? "acknowledged"
            : settlement.disposition === "rejected"
              ? "settled-rejected"
              : "settled-not-applied";
      }
    authenticated.push({ entry, bytes, context: first.context, effects });
    for (const effect of effects) {
      if (effect.provider !== "github" || effect.outcome !== "acknowledged")
        continue;
      if (effect.operation === "upload")
        verifyArchiveUploadMembership(
          effect,
          first.context,
          readArchiveProofs(),
        );
      settledGithub.push(effect);
    }
    if (first.context.operationId === operation.operationId) {
      assert.equal(first.context.decisionSha256, env.OPERATION_SHA);
      for (const effect of effects)
        if (effect.provider === "npm" && effect.outcome === "acknowledged")
          settled[effect.subject] = effect.target;
    }
  }
  let ancestors = [];
  if (resumesOperation(operation)) {
    ancestors = verifyRecoveryAttribution(operation, authenticated);
    if (operation.operation === "partial")
      await admitRecoveryTargets(operation, checkpoints, gh, admittedTarget);
  }
  verifyActiveOperations(
    operation,
    env.OPERATION_SHA,
    observed.writers,
    authenticated,
  );
  const originalWriterRuns = new Set([
    ...recoveryRuns,
    ...ancestors.map(({ entry }) => String(entry.run.id)),
  ]);
  return {
    writers: observed.writers.map((entry) => ({
      workflow: entry.run.path,
      run: entry.run.id,
      attempt: entry.attempt,
      job: entry.job.id,
      artifact: entry.artifact,
    })),
    ...(operation.operation === "continue" && {
      continuation: ancestors.map((writer) => ({
        writer: {
          workflow: writer.entry.run.path,
          run: String(writer.entry.run.id),
          attempt: String(writer.entry.attempt),
          job: String(writer.entry.job.id),
          service: writer.entry.job.name,
        },
        journalSha256: hash(writer.bytes),
        operationBase64: writer.entry.files["operation.json"].base64,
      })),
    }),
    settled,
    settledGithub,
    stagingReconciliations,
    latestStageWriteAt,
    ...(observed.promotionGuard
      ? {
          promotionGuard: observed.promotionGuard,
          nonWriterRuns: observed.nonWriterRuns,
        }
      : {}),
    ...(observed.promotionGuard &&
      operation.originalWriter && {
        originalWriterRuns: [...originalWriterRuns],
        originalWriterAttempts: observed.writerAttempts.filter(({ run }) =>
          originalWriterRuns.has(String(run.id)),
        ),
      }),
  };
}

/** Verify the recovery scope and return its exact authenticated writer lineage. */
export function verifyRecoveryAttribution(operation, authenticated) {
  const originals = authenticated.filter(
    ({ entry, bytes, context }) =>
      String(entry.run.id) === String(operation.originalWriter.run) &&
      String(entry.attempt) === String(operation.originalWriter.attempt) &&
      String(entry.job.id) === String(operation.originalWriter.job) &&
      hash(bytes) === operation.originalJournalSha256 &&
      context.operationId === operation.originalOperationId &&
      context.decisionSha256 === operation.originalDecisionSha256,
  );
  assert.equal(
    originals.length,
    1,
    "Missing exact original writer and journal",
  );
  const original = originals[0];
  const decision = original.entry.files["operation.json"];
  assert.equal(
    decision?.sha256,
    operation.originalDecisionSha256,
    "Original decision bytes are required",
  );
  const approved = JSON.parse(Buffer.from(decision.base64, "base64"));
  assert.equal(approved.operationId, operation.originalOperationId);
  assert.equal(
    operation.label,
    original.entry.job.name === "stage"
      ? (original.context.channel ?? approved.channel)
      : approved.label,
    "Recovery must preserve the original npm label",
  );
  assert.equal(
    approved.manifestSha256,
    operation.affectedManifestSha256 ?? operation.manifestSha256,
  );
  if (operation.operation === "retire-pilot")
    return verifyRetirementResumption(operation, approved, authenticated);
  const classified = ({ effects }) =>
    effects.some(
      (effect) =>
        effect.provider === "github" &&
        effect.outcome === "acknowledged" &&
        (effect.target?.prerelease === false ||
          effect.target?.includes?.("--prerelease=false")),
    );
  if (operation.operation === "partial") {
    const completed = authenticated.some(
      (writer) =>
        (writer.context.operationId === approved.operationId ||
          writer.context.manifestSha256 ===
            (operation.affectedManifestSha256 ?? operation.manifestSha256)) &&
        classified(writer),
    );
    assert.ok(
      !completed &&
        !(
          operation.priorGithubLatest === approved.releaseId &&
          operation.priorPrerelease === false
        ),
      "Completed stable releases require a whole-family restore",
    );
    for (const name of operation.scope.npm) {
      const matches = original.effects.filter(
        (effect) =>
          effect.provider === "npm" &&
          effect.subject === name &&
          effect.outcome === "acknowledged",
      );
      assert.equal(
        matches.length,
        1,
        "Partial scope is not attributable to the interrupted operation",
      );
      assert.equal(operation.priors[name], matches[0].target);
      assert.equal(
        operation.targets[name],
        matches[0].prior,
        "Partial recovery must restore the originally observed prior",
      );
    }
  } else {
    assert.equal(original.entry.job.name, "npm");
    const ancestors = recoveryLineage(operation, authenticated),
      allEffects = ancestors.flatMap((parent) => parent.effects);
    assert.ok(
      allEffects.every(
        (effect) =>
          effect.provider === "npm" && effect.outcome === "acknowledged",
      ),
      "Outstanding npm effects must be reconciled before continuation",
    );
    for (const name of Object.keys(operation.targets)) {
      assert.equal(approved.targets[name], operation.targets[name]);
      assert.equal(
        approved.targetIntegrities[name],
        operation.targetIntegrities[name],
      );
      const priorEffects = allEffects.filter(
        (effect) => effect.provider === "npm" && effect.subject === name,
      );
      if (operation.scope.npm.includes(name)) {
        assert.equal(
          priorEffects.length,
          0,
          "Continuation cannot repeat a requested effect",
        );
        assert.ok(!approved.noops?.includes(name));
        assert.ok(approved.scope.npm.includes(name));
        assert.equal(operation.priors[name], approved.priors[name]);
        continue;
      }
      assert.ok(
        approved.noops?.includes(name) ||
          allEffects.some(
            (effect) =>
              effect.provider === "npm" &&
              effect.subject === name &&
              effect.outcome === "acknowledged" &&
              effect.target === operation.targets[name],
          ),
      );
    }
    // A restore can put a previously classified release behind the current
    // default. Only a classification in this continuation's lineage settles it.
    const lineageClassified = authenticated.some(
      (writer) =>
        ancestors.some(
          ({ context }) =>
            writer.context.operationId === context.operationId &&
            writer.context.decisionSha256 === context.decisionSha256,
        ) && classified(writer),
    );
    assert.ok(
      !lineageClassified,
      "The original GitHub effect already succeeded; run verification only",
    );
    return ancestors;
  }
  return recoveryLineage(operation, authenticated);
}

/**
 * A resumed retirement may request only removals that its authenticated
 * ancestors did not acknowledge. An acknowledged removal becomes an approved
 * no-op; a refused request is repeated only when this decision names that
 * exact rejection settlement; any other unresolved request blocks. The
 * retired subject, stable guards and unrequested priors stay unchanged.
 */
function verifyRetirementResumption(operation, approved, authenticated) {
  assert.equal(approved.operation, "retire-pilot");
  assert.deepEqual(
    approved.retired,
    operation.retired,
    "Resumption must retire the original subject",
  );
  assert.deepEqual(approved.guards, operation.guards);
  const ancestors = recoveryLineage(operation, authenticated);
  for (const name of operationPackages(operation)) {
    const requests = ancestors.flatMap((parent) =>
      parent.effects
        .filter(
          (effect) => effect.provider === "npm" && effect.subject === name,
        )
        .map((effect) => ({ parent, effect })),
    );
    for (const { parent, effect } of requests) {
      assert.ok(
        ["acknowledged", "settled-rejected"].includes(effect.outcome),
        "Outstanding retirement requests must be settled before resumption",
      );
      if (effect.outcome === "settled-rejected")
        assert.ok(
          operation.settlements?.some(
            (settlement) =>
              settlement.disposition === "rejected" &&
              settlement.journalSha256 === hash(parent.bytes) &&
              settlement.sequence === effect.sequence,
          ),
          "A refused request is repeated only by a decision naming its rejection settlement",
        );
    }
    const removed = requests.some(
      ({ effect }) => effect.outcome === "acknowledged",
    );
    if (removed) {
      assert.equal(
        operation.priors[name],
        null,
        "Retirement cannot repeat an acknowledged removal",
      );
      assert.ok(operation.noops?.includes(name));
    } else
      assert.equal(
        operation.priors[name],
        approved.priors[name],
        "Resumed retirement changed a prior it did not remove",
      );
  }
  return ancestors;
}

async function admitRecoveryTargets(
  operation,
  checkpoints,
  gh,
  admittedTarget,
) {
  const admitted = new Map();
  for (const name of operation.scope.npm) {
    if (operation.targets[name] === null) continue;
    const expected = operation.targetQualifications[name];
    if (matchesRecoveryTarget(operation, name, admittedTarget)) continue;
    const target = checkpoints
      .flatMap(checkpointTargets)
      .find(
        (candidate) =>
          candidate.qualified.version === operation.targets[name] &&
          candidate.qualificationSha256 === expected,
      );
    assert.ok(
      target,
      "Recovery target lacks signed original public qualification",
    );
    const { qualified, archive } = target;
    assert.equal(
      qualified.archives.find((entry) => entry.package === name).integrity,
      operation.targetIntegrities[name],
    );
    if (admitted.has(expected)) continue;
    const scratch = mkdtempSync(
      join(tmpdir(), "markdown-quality-recovery-target-"),
    );
    try {
      const release = await verifyRetainedReleaseIdentity(qualified, archive, {
        api: (path) => JSON.parse(gh(["api", `repos/${repository}/${path}`])),
        verifyTag: verifyReleaseTag,
      });
      const acquired = acquireIndexedRelease(release, scratch, gh, {
        historical: true,
        retainedQualification: qualified,
      });
      assert.deepEqual(acquired.qualified, qualified);
      refreshReleaseSecurity(qualified, acquired.logical, { gh });
      await verifyPublicRegistryArchives(qualified);
      admitted.set(expected, true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

/**
 * Authenticate the current immutable identity of a signed checkpoint target:
 * its signed source tag, release ID and asset IDs/names/sizes/digests must be
 * the ones retained when that subject was qualified. Returns the live release.
 */
export async function verifyRetainedReleaseIdentity(
  qualified,
  archive,
  { api, verifyTag },
) {
  const reference = await api(`git/ref/tags/v${qualified.version}`);
  assert.equal(
    reference.object.sha,
    archive.tagSha,
    "Retained tag identity changed",
  );
  verifyTag(reference, await api(`git/tags/${reference.object.sha}`), {
    version: qualified.version,
    source: { head: releaseCommit(qualified) },
  });
  const release = await api(`releases/${archive.releaseId}`);
  assert.equal(release.id, archive.releaseId);
  assert.equal(release.immutable, true);
  assert.equal(release.draft, false);
  const identity = (assets) =>
    assets
      .map(({ id, name, size, digest }) => ({ id, name, size, digest }))
      .sort((a, b) => a.id - b.id);
  assert.deepEqual(
    identity(release.assets),
    identity(archive.assets),
    "Retained release assets changed",
  );
  return release;
}

/**
 * Admit the subject named by a pilot retirement. When it is the admitted
 * stable subject, the caller's verified stable evidence is reused. An older
 * subject must match one authenticated signed checkpoint's original accepted
 * qualification and its current immutable identity; its retired code is not
 * executed or audited again. Returns the retired identity with its tag object.
 */
export async function admitRetiredQualification(
  operation,
  { admitted, checkpoints, api, verifyTag = verifyReleaseTag },
) {
  const retired = operation.retired;
  if (retired.qualificationSha256 === admitted.qualificationSha256) {
    assert.equal(retired.version, admitted.qualified.version);
    assert.equal(retired.source, admitted.qualified.source);
    assert.equal(retired.manifestSha256, admitted.qualified.manifestSha256);
    return { ...retired, tagSha: admitted.tagSha };
  }
  const matches = checkpoints
    .flatMap(checkpointTargets)
    .filter(
      (target) =>
        target.qualificationSha256 === retired.qualificationSha256 &&
        target.qualified.version === retired.version,
    );
  assert.ok(
    matches.length > 0,
    "The retired pilot lacks signed original qualification",
  );
  const { qualified, archive } = matches[0];
  for (const other of matches)
    assert.deepEqual(other.archive, archive, "Conflicting retained subjects");
  assert.equal(qualified.source, retired.source);
  assert.equal(qualified.manifestSha256, retired.manifestSha256);
  assert.equal(archive.releaseId, retired.releaseId);
  assert.equal(archive.immutable, true);
  const release = await verifyRetainedReleaseIdentity(qualified, archive, {
    api,
    verifyTag,
  });
  assert.equal(
    release.prerelease,
    retired.prerelease,
    "Retired release classification differs from owner approval",
  );
  return { ...retired, tagSha: archive.tagSha };
}
