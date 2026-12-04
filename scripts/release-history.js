// SPDX-License-Identifier: AGPL-3.0-only
/** Retain native writer observations and original target qualification under owner-signed history refs. */
import { repository } from "./release-identity.js";
import { releaseContract } from "./release-coordinates.js";
import { bindStagingReconciliation } from "./release-staging-evidence.js";
import assert from "node:assert/strict";
import {
  decodeHistoryCheckpoint,
  historyTransportLimit,
} from "./release-history-format.js";
import { releaseCommit } from "./release-qualification.js";
import { sameJobExecution } from "./github-job-execution.js";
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
} from "./release-effects.js";
import { acquireIndexedRelease } from "./release-archive-reader.js";
import { refreshReleaseSecurity } from "./qualify-release-security.js";
import { verifyPublicRegistryArchives } from "./github-release.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import {
  authenticatePublishedCoreStage,
  authenticateStagingRecovery,
} from "./release-staging-recovery.js";
import { createRepositoryReader } from "./github-evidence.js";
import { downloadEvidence } from "./download-evidence.js";
import { publicationUploadAcknowledgment } from "./publication-upload.js";
import { budgets } from "./qualification-budgets.js";
import {
  retainedObservationIdentity,
  retainedFileBytes,
  retainPublicationSnapshot,
} from "./release-retained-artifacts.js";
import {
  protectedControllerHistory,
  legacyRunClosed,
  outsideWriterRef,
  readWriterIntents,
  sameWriterRun,
  verifyWriterInventory,
  writerJobs,
  writerWorkflow,
} from "./release-writer-inventory.js";
import {
  legacyPublicationSteps,
  stagingStepNames,
} from "./publication-steps.js";
import {
  githubWriterRequired,
  operationPackages,
  retirementJournalVersion,
  resumesOperation,
} from "./release-operation.js";
import { canOmitPublicationSnapshot } from "./publication-subjects.js";
import {
  createLegacyProvenanceResolver,
  LEGACY_RECOVERY_SOURCE,
  verifyRecoveredProvenanceWriter,
} from "./release-provenance-recovery.js";

const key = (entry) =>
  `${entry.run.path}/${entry.run.id}/${entry.attempt}/${entry.job.id}`;
const jobIdentity = (job) =>
  Object.fromEntries(
    [
      "id",
      "name",
      "run_id",
      "run_attempt",
      "head_sha",
      "status",
      "conclusion",
      "runner_id",
      "started_at",
      "completed_at",
      "steps",
    ].map((name) => [name, job[name]]),
  );
const inventoryIdentity = (inventory) => ({
  total_count: inventory.total_count,
  jobs: inventory.jobs.map(jobIdentity).sort((a, b) => a.id - b.id),
});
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
      job.steps,
      inherited.steps,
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
  assert.ok(checkpoint.writers?.length > 0, "Writer history is missing");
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
        checkpoint.targetQualifications.length > 0,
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
    const workflow = writerWorkflow(entry.run);
    assert.ok(writerJobs[workflow].includes(entry.job.name));
    assert.equal(entry.run.run_attempt, entry.attempt);
    assert.equal(entry.run.head_sha, entry.job.head_sha);
    assert.equal(entry.job.run_id, entry.run.id);
    assert.equal(entry.job.run_attempt, entry.attempt);
    assert.equal(entry.job.status, "completed");
    assert.ok(entry.files && entry.artifact?.digest);
    for (const [name, file] of Object.entries(entry.files)) {
      if (file.encoding !== undefined)
        assert.equal(name, "provider/staging-history.json");
      retainedFileBytes(file);
    }
    verifyRecoveredProvenanceWriter(entry);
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
  for (const run of checkpoint.nonWriterRuns ?? [])
    assert.ok(outsideWriterRef(run));
  for (const { run, observedAt } of checkpoint.closedWriterRuns ?? []) {
    writerWorkflow(run);
    assert.ok(
      legacyRunClosed(run, observedAt) &&
        observedAt <= Date.parse(checkpoint.preparedAt),
    );
  }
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
    assert.equal(original.artifact.name, `archive-inputs-${original.attempt}`);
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

function retainedFiles(root, owner, previous) {
  const files = {};
  const snapshot = "provider/staging-history.json";
  const manifestPath = join(root, "frozen-release/release-manifest.json");
  // Existing signed file maps are immutable. New receipts can omit a recursive
  // snapshot only after the actual cold subject consumer proves it redundant.
  const omitSnapshot =
    !previous?.files[snapshot] &&
    existsSync(join(root, snapshot)) &&
    existsSync(manifestPath) &&
    canOmitPublicationSnapshot(
      root,
      owner,
      releaseBytes(manifestPath, 1_048_576),
    );
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      assert.ok(!entry.isSymbolicLink());
      // The immutable release already retains these exact payloads. The native
      // readback receipts/inventory stay at the journal root; do not base64-copy
      // hundreds of megabytes of packages into a single Git evidence blob.
      if (name === "draft-readback" || name.startsWith("draft-readback/"))
        continue;
      if (omitSnapshot && name === snapshot) continue;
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
          files[name] =
            name === snapshot
              ? retainPublicationSnapshot(bytes)
              : { sha256: hash(bytes), base64: bytes.toString("base64") };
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
      names = stagingStepNames(job);
    } catch {
      return false;
    }
  } else
    names = {
      publish: legacyPublicationSteps,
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

function listWriterRuns(name, gh) {
  const pages = JSON.parse(
    gh([
      "api",
      `repos/${repository}/actions/workflows/${name}.yml/runs?per_page=100`,
      "--paginate",
      "--slurp",
    ]),
  );
  const runs = pages.flatMap((page) => page.workflow_runs);
  assert.ok(
    pages.length && pages.every((page) => page.total_count === runs.length),
    "Incomplete workflow run inventory",
  );
  assert.equal(new Set(runs.map((run) => run.id)).size, runs.length);
  assert.ok(runs.every((run) => run.path === `.github/workflows/${name}.yml`));
  return runs;
}

/** Only admission recovers historical archives. A writer can reuse that decision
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
  { gh, api, intents = readWriterIntents(gh) },
) {
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  assert.ok(Number.isSafeInteger(attempt) && attempt > 1 && attempt <= 50);
  const runs = Object.keys(writerJobs).flatMap((name) =>
    listWriterRuns(name, gh),
  );
  assert.equal(
    promotionGuard(runs, intents, env, Number(admission.context.attempt)),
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
            isDeepStrictEqual(original.steps, writer.steps),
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

/** Recognize only a failed first preflight GET, whose exact argv cannot select a write method. */
function legacyArchiveStoppedAtImmutabilityRead(entry) {
  if (
    entry.run.path !== ".github/workflows/github-release.yml" ||
    entry.job.conclusion !== "failure"
  )
    return false;
  const journal = entry.files["effects.jsonl"];
  if (!journal) return false;
  try {
    const records = Buffer.from(journal.base64, "base64")
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    // Legacy call() records each request before invoking gh. This complete
    // two-record journal therefore proves the writer stopped before any effect.
    return (
      records.length === 2 &&
      isDeepStrictEqual(records[0], {
        id: 1,
        state: "attempted",
        args: ["api", `repos/${repository}/immutable-releases`],
      }) &&
      isDeepStrictEqual(Object.keys(records[1]).sort(), [
        "id",
        "message",
        "state",
      ]) &&
      records[1].id === 1 &&
      records[1].state === "failed-or-unknown" &&
      typeof records[1].message === "string"
    );
  } catch {
    return false;
  }
}

/** Require the exact signed writer and either a no-effect preflight or complete native immutable proof. */
export function legacyArchiveSettled(entry, checkpoints) {
  if (entry.job.name !== "archive") return false;
  const records = Object.values(entry.files).flatMap((file) => {
    try {
      const value = JSON.parse(Buffer.from(file.base64, "base64"));
      return value && typeof value === "object" && !Array.isArray(value)
        ? [value]
        : [];
    } catch {
      return [];
    }
  });
  const assets = (items) =>
    items
      .map((asset) => ({
        name: asset.name,
        size: asset.size,
        digest: asset.digest ?? `sha256:${asset.sha256}`,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  return checkpoints.some((checkpoint) => {
    const original = checkpoint.writers.some(
      (writer) =>
        key(writer) === key(entry) &&
        isDeepStrictEqual(
          writerObservationIdentity(writer),
          writerObservationIdentity(entry),
        ),
    );
    if (original && legacyArchiveStoppedAtImmutabilityRead(entry)) return true;
    return (
      original &&
      checkpointTargets(checkpoint).some((target) => {
        const tag = `v${target.qualified.version}`;
        if (target.archive.immutable !== true) return false;
        const qualificationSha256 = hash(
          Buffer.from(
            // Historical terminal receipts hash this exact serialized qualification envelope.
            JSON.stringify(target.qualified),
          ),
        );
        const summary = records.some(
          (record) =>
            record.nativeReleaseAndEveryAssetVerified === true &&
            record.immutable === true &&
            record.source === target.qualified.source &&
            record.tag === tag &&
            record.releaseId === target.archive.releaseId &&
            record.qualificationSha256 === qualificationSha256 &&
            isDeepStrictEqual(
              assets(record.assets),
              assets(target.archive.assets),
            ),
        );
        const nativeRelease = records.some(
          (record) =>
            record.id === target.archive.releaseId &&
            record.tag_name === tag &&
            record.draft === false &&
            record.immutable === true &&
            Array.isArray(record.assets) &&
            isDeepStrictEqual(
              assets(record.assets),
              assets(target.archive.assets),
            ) &&
            record.assets.some(
              (asset) =>
                asset.name === "release-manifest.json" &&
                asset.digest === `sha256:${target.qualified.manifestSha256}`,
            ),
        );
        const nativeTag = records.some(
          (record) =>
            record.tag === tag &&
            record.object?.sha === releaseCommit(target.qualified) &&
            record.object.type === "commit" &&
            record.verification?.verified === true &&
            record.verification.reason === "valid",
        );
        return summary || (nativeRelease && nativeTag);
      })
    );
  });
}

/** Capture complete original inventories and authenticated artifact bytes before retention expires. */
export async function collectWriterHistory({
  env = process.env,
  checkpoints = [],
  gh = (args) => native("gh", args),
  download = downloadEvidence,
  readEvidence,
  approvedControllers = protectedControllerHistory(env.GITHUB_SHA),
  intents = readWriterIntents(gh),
  requireIntent = false,
  capturePromotionGuard = false,
  baseline,
  npm,
  readPackument,
  recoverProvenance,
} = {}) {
  const retained = mergeWriterHistory(
    ...checkpoints.map((checkpoint) => checkpoint.writers),
  );
  const writerAttempts = checkpoints.flatMap(
    (checkpoint) => checkpoint.writerAttempts ?? [],
  );
  const closedWriterRuns = new Map(
    checkpoints
      .flatMap((record) => record.closedWriterRuns ?? [])
      .map((record) => [record.run.id, record]),
  );
  const nonWriterRuns = new Map(
    checkpoints
      .flatMap((record) => record.nonWriterRuns ?? [])
      .map((run) => [run.id, run]),
  );
  for (const { run } of [...retained, ...writerAttempts]) {
    writerWorkflow(run);
    assert.ok(
      approvedControllers.has(run.head_sha),
      "Historical controller is outside protected main history",
    );
  }
  const promotionRuns = [];
  const live = [],
    missing = [];
  const scratch = mkdtempSync(
    join(env.RUNNER_TEMP ?? tmpdir(), "markdown-quality-writer-history-"),
  );
  const recoverWriter =
    recoverProvenance ??
    createLegacyProvenanceResolver({
      repository,
      baseline,
      gh,
      npm,
      readPackument,
      tempRoot: env.RUNNER_TEMP ?? tmpdir(),
    }).recoverWriter;
  try {
    for (const [name, jobsForWorkflow] of Object.entries(writerJobs)) {
      const workflow = name + ".yml";
      const observedAt = Date.now();
      const runs = listWriterRuns(name, gh);
      if (capturePromotionGuard) promotionRuns.push(...runs);
      verifyWriterInventory(
        name,
        runs,
        checkpoints,
        intents,
        env,
        requireIntent,
        baseline,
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
            nonWriterRuns.set(run.id, run);
          continue;
        }
        if (
          run.event !== "workflow_dispatch" &&
          !(name === "publish" && run.event === "push")
        )
          continue;
        writerWorkflow(run);
        assert.ok(
          approvedControllers.has(run.head_sha),
          "Historical controller is outside protected main history",
        );
        assert.ok(
          Number.isInteger(run.run_attempt) &&
            run.run_attempt > 0 &&
            run.run_attempt <= 50,
        );
        const current = String(run.id) === String(env.GITHUB_RUN_ID);
        if (!current && legacyRunClosed(run, observedAt))
          closedWriterRuns.set(run.id, { run, observedAt });
        if (!current)
          assert.equal(
            run.status,
            "completed",
            "Another release operation can still execute; stop/supersede and reconcile it first",
          );
        const last = current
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
              if (error.httpStatus !== 404) throw error;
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
              job.name === "stage" || job.name === "publish"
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
              if (old && matches.length) {
                if (
                  old.artifact.source === LEGACY_RECOVERY_SOURCE &&
                  matches[0].expired === true &&
                  matches[0].source !== LEGACY_RECOVERY_SOURCE
                ) {
                  assert.equal(matches[0].name, old.artifact.name);
                  assert.equal(
                    matches[0].workflow_run?.id,
                    old.artifact.workflow_run.id,
                  );
                } else {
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
                }
              }
              if (!old) {
                const recovered = await recoverWriter({
                  run: original,
                  attempt,
                  job,
                  inventory: jobs,
                  observedAt,
                  publishRuns: runs,
                });
                if (recovered) {
                  live.push(recovered);
                  continue;
                }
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
              files: retainedFiles(
                destination,
                { run: original, attempt, attempts: attemptHistory },
                old,
              ),
            });
          }
          writerAttempts.push({
            run: original,
            inventory: jobs,
          });
        }
      }
    }
    const attempts = new Map();
    for (const entry of writerAttempts) {
      const id = `${entry.run.id}/${entry.run.run_attempt}`;
      const prior = attempts.get(id);
      if (prior) {
        sameWriterRun(entry.run, prior.run);
        assert.deepEqual(
          inventoryIdentity(entry.inventory),
          inventoryIdentity(prior.inventory),
        );
      }
      attempts.set(id, entry);
    }
    return {
      writers: mergeWriterHistory(retained, live),
      missing,
      writerAttempts: [...attempts.values()],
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
      closedWriterRuns: [...closedWriterRuns.values()],
      nonWriterRuns: [...nonWriterRuns.values()],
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

export function completedStagingRecovery(entry, journalSha256, writers) {
  return writers.some((candidate) => {
    if (
      candidate.job.name !== "Read-only release completion" ||
      candidate.job.conclusion !== "success" ||
      !candidate.files["completion.json"]
    )
      return false;
    const completion = JSON.parse(
        Buffer.from(candidate.files["completion.json"].base64, "base64"),
      ),
      prior = completion.operation;
    if (
      completion.status !== "complete" ||
      prior?.operation !== "partial" ||
      !prior.affectedManifestSha256
    )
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
    stageContinuation,
    stageQualification,
    collectHistory = collectWriterHistory,
    verifyPublishedStage = authenticatePublishedCoreStage,
  } = {},
) {
  const checkpoints =
    authenticatedCheckpoints ??
    readSignedHistoryRefs(checkpoint ? JSON.parse(checkpoint) : [], gh);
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
  const observed = await collectHistory({
    env,
    checkpoints,
    gh,
    requireIntent: true,
    capturePromotionGuard: workflow === "promote-release",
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
  const settlements = [...(operation.settlements ?? [])];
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
    if (verifyRecoveredProvenanceWriter(entry)) continue;
    const journal = entry.files["effects.jsonl"];
    if (!journal) {
      // Historical staging retains its original narrower format. Unknown
      // responses remain inspection/reconciliation cases, never synthetic success.
      for (const [name, file] of Object.entries(entry.files))
        if (name.endsWith(".jsonl")) {
          const records = Buffer.from(file.base64, "base64")
            .toString("utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
          if (
            records.some((record) =>
              ["outcome-unknown", "failed-or-unknown"].includes(record.state),
            ) ||
            (entry.job.name === "stage" &&
              /^staging-journal\/(?:core|win32-x64|linux-x64)\.jsonl$/u.test(
                name,
              ) &&
              records.at(-1)?.state === "attempted")
          ) {
            const completedPartial = completedStagingRecovery(
              entry,
              file.sha256,
              observed.writers,
            );
            let publishedStage;
            if (
              operation.operation === "stage" &&
              stageContinuation?.map.recovery &&
              stageContinuation.map.records.length === 1 &&
              stageContinuation.map.records[0].state === "retained" &&
              name === "staging-journal/core.jsonl" &&
              String(entry.run.id) === stageContinuation.map.recovery.run &&
              String(entry.attempt) === stageContinuation.map.recovery.attempt
            ) {
              publishedStage = await verifyPublishedStage(
                entry,
                stageContinuation,
                {
                  gh,
                  publicBytes: verifyPublicRegistryArchives,
                  latestStageWriteAt: latestPublicationWriteAt(
                    observed.writers,
                  ),
                },
              );
              stagingReconciliations.push(publishedStage);
            }
            const reconciled =
              completedPartial ||
              publishedStage ||
              (name === "staging-journal/core.jsonl" &&
                qualifiedCoreStage(
                  entry,
                  file,
                  stageQualification ?? admittedTarget?.qualified,
                )) ||
              checkpoints.flatMap(checkpointTargets).some((target) =>
                Object.entries(target.files).some(([proofName, proof]) => {
                  if (!proofName.endsWith("-reconciliation.json")) return false;
                  const record = JSON.parse(
                    Buffer.from(proof.base64, "base64"),
                  );
                  return (
                    record.journalSha256 === file.sha256 &&
                    record.publicQualification?.run ===
                      target.qualified.publication.run &&
                    Object.keys(record.reports ?? {}).length > 0 &&
                    Object.keys(record.reports).length ===
                      Object.keys(target.qualified.reports).filter((value) =>
                        value.startsWith("registry-"),
                      ).length &&
                    Object.entries(record.reports).every(
                      ([reportName, digest]) =>
                        target.qualified.reports[reportName]?.sha256 === digest,
                    )
                  );
                }),
              );
            assert.ok(
              reconciled,
              "A historical writer needs exact independent public reconciliation retained in a complete signed checkpoint",
            );
          }
        }
      continue;
    }
    const bytes = Buffer.from(journal.base64, "base64");
    const first = JSON.parse(bytes.toString("utf8").split("\n")[0]);
    if (first.schemaVersion !== 2) {
      if (entry.job.conclusion !== "success") {
        const records = bytes
          .toString("utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.ok(
          entry.job.name === "archive" &&
            checkpoints.some((checkpoint) =>
              // Each retained subject is judged alone, so the settled archive
              // and the requested tag must belong to the same subject.
              checkpointTargets(checkpoint).some(
                (target) =>
                  legacyArchiveSettled(entry, [
                    {
                      ...checkpoint,
                      schemaVersion: 2,
                      targetQualifications: [target],
                    },
                  ]) &&
                  records.every(
                    (record) =>
                      !record.args ||
                      record.args.includes(`v${target.qualified.version}`) ||
                      record.args[0] === "api",
                  ),
              ),
            ),
          "Legacy failed writer requires independently verified immutable evidence in complete signed history",
        );
      }
      continue;
    }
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
      const file = entry.files["archive-identity.json"];
      assert.ok(
        file,
        "Original archive release ID is unproven; preserve the original receipt and reconcile its native identity before recovery",
      );
      const identity = JSON.parse(Buffer.from(file.base64, "base64"));
      assert.equal(identity.operationId, first.context.operationId);
      assert.equal(identity.source, first.context.source);
      assert.equal(identity.manifestSha256, first.context.manifestSha256);
      assert.ok(Number.isSafeInteger(identity.releaseId));
      for (const effect of effects) {
        if (effect.operation === "create")
          effect.releaseId = identity.releaseId;
        else assert.equal(effect.releaseId, identity.releaseId);
      }
      if (
        operation.operation === "archive" &&
        operation.manifestSha256 === first.context.manifestSha256
      )
        assert.equal(
          archiveObservation?.archive.id,
          identity.releaseId,
          "Original archive draft was displaced or disappeared",
        );
    }
    for (const [name, expected] of Object.entries({
      repository,
      controller: entry.run.head_sha,
      workflow: entry.run.path,
      run: String(entry.run.id),
      attempt: String(entry.attempt),
      job: entry.job.name,
    }))
      assert.equal(
        first.context[name],
        expected,
        "Journal identity differs from its original native producer",
      );
    for (const effect of effects)
      if (effect.outcome !== "acknowledged") {
        const proofs = [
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
        ];
        if (
          proofs.some((proof) =>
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
    for (const effect of effects)
      if (effect.provider === "github" && effect.outcome === "acknowledged")
        settledGithub.push(effect);
    if (first.context.operationId === operation.operationId) {
      assert.equal(first.context.decisionSha256, env.OPERATION_SHA);
      for (const effect of effects)
        if (effect.provider === "npm" && effect.outcome === "acknowledged")
          settled[effect.subject] = effect.target;
    }
  }
  if (resumesOperation(operation)) {
    verifyRecoveryAttribution(operation, authenticated);
    if (operation.operation === "partial")
      await admitRecoveryTargets(operation, checkpoints, gh, admittedTarget);
  }
  verifyActiveOperations(
    operation,
    env.OPERATION_SHA,
    observed.writers,
    authenticated,
  );
  return {
    writers: observed.writers.map((entry) => ({
      workflow: entry.run.path,
      run: entry.run.id,
      attempt: entry.attempt,
      job: entry.job.id,
      artifact: entry.artifact,
    })),
    ...(operation.operation === "continue" && {
      continuation: recoveryLineage(operation, authenticated).map((writer) => ({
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
    latestStageWriteAt: latestPublicationWriteAt(observed.writers),
    ...(observed.promotionGuard
      ? { promotionGuard: observed.promotionGuard }
      : {}),
  };
}

/** A recovery scope is derived from authenticated original effects, never from matching live defaults alone. */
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
  const completed = authenticated.some(
    ({ context, effects }) =>
      (context.operationId === approved.operationId ||
        context.manifestSha256 ===
          (operation.affectedManifestSha256 ?? operation.manifestSha256)) &&
      effects.some(
        (effect) =>
          effect.provider === "github" &&
          effect.outcome === "acknowledged" &&
          (effect.target?.prerelease === false ||
            effect.target?.includes?.("--prerelease=false")),
      ),
  );
  if (operation.operation === "partial") {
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
    assert.ok(
      !completed,
      "The original GitHub effect already succeeded; run verification only",
    );
  }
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
    if (
      admittedTarget?.qualificationSha256 === expected &&
      admittedTarget.qualified.version === operation.targets[name]
    ) {
      assert.equal(
        admittedTarget.qualified.archives.find(
          (entry) => entry.package === name,
        ).integrity,
        operation.targetIntegrities[name],
      );
      continue;
    }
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
