// SPDX-License-Identifier: AGPL-3.0-only
/** Attribute a partial recovery to original staging before the candidate has a complete public archive. */
import {
  corePackage,
  repository,
  rollbackRelease,
} from "./release-identity.js";
import {
  releaseContract,
  recordedReleaseChannel,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { inventoryIdentity, jobIdentity } from "./github-job-execution.js";
import {
  admissionMap,
  bindUploadDigest,
  publicationSummary,
  historySchema,
  verifyHistoryRefresh,
  verifyActiveAdmission,
  uniqueSnapshot,
  verifyRetainedHistoryChain,
} from "./publication-history-verifier.js";
import {
  publicationWorkflow,
  authenticatePublicationAttempts,
  attemptedPublicationJobs,
  verifyFirstStagingAttempt,
} from "./publication-attempts.js";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { native, producerNpmCommand } from "./commands.js";
import { hash } from "./release-bytes.js";
import {
  ownerDecisionSchemaVersions,
  verifyReleaseAcceptance,
} from "./release-acceptance.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import { verifyReleaseProvenance } from "./provenance.js";
import { readStagingJournal } from "./release-staging-evidence.js";
import { readPackageTags } from "./release-labels.js";
import { verifyNoPendingStages } from "./release-stage-guards.js";
import { stagingStepNames } from "./publication-steps.js";
import { validatePublicationOrigins } from "./publication-origins.js";
import {
  githubWriterRequired,
  verifyCurrentReleaseOperation,
} from "./release-operation.js";
import { retainedFileBytes } from "./release-retained-artifacts.js";

/** npm owns tarball integrity and cryptographic provenance verification; no candidate code executes. */
export function verifyPublishedStageOrigins(
  manifest,
  origins,
  archives,
  command = producerNpmCommand,
) {
  const directory = mkdtempSync(
    join(tmpdir(), "markdown-quality-stage-reconciliation-"),
  );
  try {
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        private: true,
        name: "stage-reconciliation",
        version: "1.0.0",
        dependencies: Object.fromEntries(
          archives.map((archive) => [archive.package, manifest.version]),
        ),
      }),
    );
    command(
      [
        "install",
        "--force",
        "--ignore-scripts",
        "--no-audit",
        "--fund=false",
        "--registry=https://registry.npmjs.org/",
      ],
      { cwd: directory },
    );
    const lock = JSON.parse(readFileSync(join(directory, "package-lock.json")));
    for (const archive of archives)
      assert.equal(
        lock.packages[`node_modules/${archive.package}`].integrity,
        archive.integrity,
      );
    const raw = command(
      ["audit", "signatures", "--json", "--include-attestations"],
      { cwd: directory },
    );
    const audit = JSON.parse(raw);
    verifyReleaseProvenance(audit, archives, {
      version: manifest.version,
      source: manifest.source.head,
      publicationOrigins: origins,
    });
    return {
      audit,
      auditSha256: hash(Buffer.from(raw)),
      lockSha256: hash(readFileSync(join(directory, "package-lock.json"))),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Read the exact uncertain core request from an authenticated writer artifact. */
function readUncertainCoreStage(entry) {
  const file = (name) => {
    const original = entry.files[name];
    assert.ok(original, "Missing original stage evidence for " + name);
    return retainedFileBytes(original);
  };
  const manifest = file("frozen-release/release-manifest.json");
  const manifestSha = hash(manifest);
  const release = JSON.parse(manifest);
  verifyReleaseManifestMembership(release, release.version);
  assert.equal(releaseContract(release.version).kind, "core-only");
  const [archive] = release.archives;
  assert.equal(entry.run.path, ".github/workflows/publish.yml");
  assert.equal(entry.run.event, "workflow_dispatch");
  assert.equal(entry.run.head_branch, "main");
  assert.equal(entry.run.actor.login.toLowerCase(), "maksymshostak");
  assert.equal(entry.run.status, "completed");
  assert.equal(entry.job.name, "stage");
  assert.equal(entry.job.status, "completed");
  assert.equal(entry.job.run_id, entry.run.id);
  assert.equal(entry.job.run_attempt, entry.attempt);
  assert.equal(entry.job.head_sha, entry.run.head_sha);
  const [stage] = stagingStepNames(entry.job, release.version);
  const steps = entry.job.steps.filter(({ name }) => name === stage);
  assert.equal(steps.length, 1, "Missing original core request step");
  assert.equal(steps[0].status, "completed");
  assert.ok(
    ["failure", "cancelled", "timed_out"].includes(steps[0].conclusion),
    "Recover the actual uncertain core request",
  );
  const originalMap = file("frozen-release/publication-origins.json");
  const originals = JSON.parse(originalMap);
  assert.equal(originals.schemaVersion, 2);
  const priorReview = verifyReleaseAcceptance(
    file("provider/release-review.json"),
    originals.decision.reviewSha256,
    release,
    manifestSha,
    "review",
    { historical: true },
  );
  assert.equal(priorReview.controller, entry.run.head_sha);
  assert.equal(priorReview.operationId, originals.decision.operationId);
  const channel = verifyRecordedReleaseChannel(
    priorReview.channel,
    originals.decision.channel,
  );
  validatePublicationOrigins(
    originals,
    {
      version: release.version,
      artifactSource: release.source.head,
      manifestSha,
      candidateRun: priorReview.candidate.run,
      controlSource: entry.run.head_sha,
      run: entry.run.id,
      attempt: entry.attempt,
      recovery: originals.recovery,
      decision: originals.decision,
    },
    release.archives,
  );
  const [origin] = originals.records;
  assert.equal(origin.state, "planned");
  assert.equal(origin.package, archive.package);
  const journal = file("staging-journal/core.jsonl");
  const [, result] = readStagingJournal(journal, archive, origin, {
    decision: originals.decision,
    channel,
  });
  if (result) assert.equal(result.state, "outcome-unknown");
  return {
    release,
    archive,
    manifestSha,
    priorReview,
    originals,
    origin,
    channel,
    originsSha256: hash(originalMap),
    journalIdentity: {
      run: String(entry.run.id),
      attempt: String(entry.attempt),
      job: String(entry.job.id),
      journalSha256: hash(journal),
    },
  };
}

function verifyOriginalWriter(entry, writer, { map, review, release }) {
  const [origin] = map.records;
  assert.equal(String(entry.run.id), origin.run);
  assert.equal(String(entry.attempt), origin.attempt);
  assert.equal(entry.run.head_sha, origin.source);
  const manifest = retainedFileBytes(
    entry.files["frozen-release/release-manifest.json"],
  );
  assert.equal(hash(manifest), map.manifestSha);
  const original = verifyReleaseAcceptance(
    retainedFileBytes(entry.files["provider/release-review.json"]),
    origin.reviewSha256,
    release,
    map.manifestSha,
    "review",
    { historical: true },
  );
  assert.equal(original.operationId, review.operationId);
  assert.equal(original.controller, origin.source);
  verifyRecordedReleaseChannel(original.channel, review.channel);
  assert.equal(String(original.candidate.run), String(map.candidateRun));
  assert.equal(String(original.candidate.run), String(review.candidate.run));
  assert.equal(
    String(original.candidate.attempt),
    String(review.candidate.attempt),
    "Candidate qualification attempt changed",
  );
  const selected = writer.attempts[entry.attempt - 1];
  if (review.retainedStage !== undefined)
    assert.deepEqual(
      review.retainedStage,
      {
        run: origin.run,
        attempt: origin.attempt,
        job: String(entry.job.id),
        journalSha256: hash(
          retainedFileBytes(entry.files["staging-journal/core.jsonl"]),
        ),
      },
      "Retaining a stage requires the exact original journal approval",
    );
  assert.deepEqual(
    inventoryIdentity(selected.jobs),
    inventoryIdentity(entry.inventory),
  );
  assert.deepEqual(jobIdentity(writer.jobs.jobs[0]), jobIdentity(entry.job));
  readStagingJournal(
    retainedFileBytes(entry.files["staging-journal/core.jsonl"]),
    release.archives[0],
    origin,
    { decision: map.decision, channel: review.channel },
  );
  assert.equal(
    writer.originsSha256,
    hash(
      retainedFileBytes(entry.files["frozen-release/publication-origins.json"]),
    ),
  );
}

/** Recheck the admitted graph before first writes and retained settlements alike. */
export function verifyRecoveryPreflight(entry, continuation, observed) {
  const { map, release, publicationHistory } = continuation;
  const [origin] = map.records;
  assert.ok(publicationHistory, "Missing recovery admission history");
  const history = publicationHistory.history;
  uniqueSnapshot(publicationHistory);
  const active = history.find((row) => String(row.run.id) === map.run);
  assert.ok(active, "Missing current admission snapshot");
  const producing = publicationHistory.attempt;
  assert.ok(
    Number(producing) <= Number(map.attempt) &&
      producing === String(active.run.run_attempt),
    "Invalid admission attempt",
  );
  const admitted = verifyFirstStagingAttempt(active, {
    publicationRun: map.run,
    publicationAttempt: producing,
    head: map.controlSource,
  });
  const before = observed.writerAttempts
    .filter(({ run }) => String(run.id) === map.run)
    .sort((a, b) => a.run.run_attempt - b.run.run_attempt);
  assert.equal(
    before.length,
    Number(map.attempt) - 1,
    "Incomplete prior same-run writer inventory",
  );
  for (const [index, { run, inventory }] of before.entries()) {
    assert.equal(run.run_attempt, index + 1);
    assert.equal(run.head_sha, map.controlSource);
    assert.equal(run.status, "completed");
    assert.equal(
      attemptedPublicationJobs(inventory).length,
      0,
      "Prior same-run stage attempted publication",
    );
  }
  const attemptsBefore = before.map(({ run, inventory }) => ({
    run,
    jobs: inventory,
  }));
  const prefix =
    before.length &&
    authenticatePublicationAttempts(before.at(-1).run, attemptsBefore);
  let completed;
  if (producing !== map.attempt) {
    completed = prefix.jobs.jobs.find((job) => job.name === "admit");
    assert.equal(
      String(completed?.run_attempt),
      producing,
      "Superseded admission snapshot",
    );
    assert.equal(
      completed?.conclusion,
      "success",
      "Missing producing admission attempt",
    );
  }
  verifyActiveAdmission(active, admitted, completed, attemptsBefore);
  const admittedMap = admissionMap(map, producing);
  assert.equal(
    hash(Buffer.from(JSON.stringify(admittedMap, null, 2) + "\n")),
    publicationHistory.originsSha256,
    "Admission map digest differs",
  );
  const graph = (continuing, rows) =>
    verifyRetainedHistoryChain({
      continuing,
      history: rows,
      currentRun: map.run,
      origin: continuing.records[0],
      recovery: map.recovery,
      version: release.version,
      manifestSha256: map.manifestSha,
    });
  graph(admittedMap, history);
  const digests = new Map();
  for (const previous of history) {
    if (previous.uploadReceipt) {
      verifyObservedUpload(previous, observed.writers);
      const { digest, run, attempt, manifestSha256, originsSha256 } =
        previous.uploadReceipt;
      bindUploadDigest(
        digests,
        digest,
        run,
        attempt,
        manifestSha256,
        originsSha256,
      );
    }
  }
  for (const writer of observed.writers) {
    if (writer.job.name !== "stage" || !writer.artifact) continue;
    bindUploadDigest(
      digests,
      writer.artifact.digest,
      writer.run.id,
      writer.attempt,
      writer.files["frozen-release/release-manifest.json"]?.sha256,
      writer.files["frozen-release/publication-origins.json"]?.sha256,
    );
  }
  const refreshed = [];
  const grouped = new Map();
  for (const { run, inventory } of observed.writerAttempts) {
    if (run.path !== publicationWorkflow || String(run.id) === map.run)
      continue;
    const id = String(run.id);
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push({ run, jobs: inventory });
  }
  for (const [id, attempts] of grouped) {
    attempts.sort((a, b) => a.run.run_attempt - b.run.run_attempt);
    const run = attempts.at(-1).run;
    const { executions } = authenticatePublicationAttempts(run, attempts);
    const effects = attemptedPublicationJobs({
      total_count: executions.length,
      jobs: executions,
    });
    const snapshot = history.find((row) => String(row.run.id) === id);
    const row = {
      ...(effects.length ? undefined : snapshot),
      run,
      attempts,
      jobs: { total_count: effects.length, jobs: effects },
    };
    if (effects.length) {
      assert.equal(effects.length, 1, "Competing publication effect");
      const [effect] = effects;
      const producer = observed.writers.find(
        (other) =>
          String(other.run.id) === id &&
          other.job.id === effect.id &&
          other.attempt === effect.run_attempt,
      );
      assert.ok(producer, "Missing authenticated publication effect");
      assert.deepEqual(jobIdentity(producer.job), jobIdentity(effect));
      const bytes = retainedFileBytes(
        producer.files["frozen-release/release-manifest.json"],
      );
      const file = producer.files["frozen-release/publication-origins.json"];
      const originsBytes = file && retainedFileBytes(file);
      const receipt =
        (historySchema(JSON.parse(bytes).version) === 2 ||
          snapshot?.uploadReceipt) &&
        producer.artifact &&
        originsBytes
          ? {
              id: producer.artifact.id,
              name: producer.artifact.name,
              digest: producer.artifact.digest,
              job: effect.id,
              run: id,
              attempt: String(effect.run_attempt),
              source: producer.run.head_sha,
              manifestSha256: hash(bytes),
              originsSha256: hash(originsBytes),
            }
          : undefined;
      Object.assign(
        row,
        publicationSummary({
          ...row,
          manifestBytes: bytes,
          journalBytes:
            producer.files["staging-journal/core.jsonl"] &&
            retainedFileBytes(producer.files["staging-journal/core.jsonl"]),
          originsBytes,
          uploadReceipt: receipt,
        }),
      );
    }
    refreshed.push(row);
  }
  const path = graph(map, refreshed);
  verifyHistoryRefresh(publicationHistory, refreshed, map);
  const writer = origin.state === "retained" ? path.at(-1) : undefined;
  for (const row of refreshed)
    if (row.uploadReceipt) verifyObservedUpload(row, observed.writers);
  if (writer) verifyOriginalWriter(entry, writer, continuation);
  for (const other of observed.writers) {
    if (other.job.name !== "stage") continue;
    const sameRun = String(other.run.id) === map.run;
    const inventories = sameRun
      ? [
          {
            run: other.run,
            attempts: before.map(({ inventory, run }) => ({
              jobs: inventory,
              run,
            })),
          },
        ]
      : refreshed;
    if (!writerJobInInventory(other, inventories))
      assert.fail("Missing or contradictory writer inventory");
    const upload = path.find(
      (row) =>
        row.run.id === other.run.id &&
        String(other.attempt) === row.uploadAttempt,
    );
    if (
      upload &&
      upload !== writer &&
      (!upload.uploadReceipt ||
        upload.uploadReceipt.name ===
          "publication-admission-" + upload.uploadAttempt)
    ) {
      for (const [file, digest] of [
        ["publication-origins.json", upload.originsSha256],
        ["release-manifest.json", upload.manifestSha256],
      ]) {
        const retained = other.files["frozen-release/" + file];
        assert.ok(retained, "Missing predecessor upload bytes");
        assert.equal(
          hash(retainedFileBytes(retained)),
          digest,
          "Predecessor upload changed",
        );
      }
    }
    if (
      String(other.run.id) === map.recovery?.run &&
      map.recovery.run !== origin.run
    )
      assert.equal(
        attemptedPublicationJobs({ total_count: 1, jobs: [other.job] }).length,
        0,
        "Predecessor subsequently attempted publication",
      );
  }
}

export function verifyObservedUpload(row, writers) {
  const receipt = row.uploadReceipt;
  if (receipt)
    for (const other of writers)
      if (other.artifact?.id === receipt.id)
        assert.ok(
          String(other.run.id) === receipt.run &&
            String(other.attempt) === receipt.attempt &&
            other.job.id === receipt.job &&
            other.artifact.name === receipt.name &&
            other.artifact.digest === receipt.digest,
          "Upload artifact conflicts with an observed writer",
        );
  if (!receipt || receipt.name === "publication-admission-" + receipt.attempt)
    return;
  const selected = writers.filter(
    (other) =>
      other.job.name === "stage" &&
      String(other.run.id) === receipt.run &&
      String(other.attempt) === receipt.attempt,
  );
  assert.equal(
    selected.length,
    1,
    "Missing or ambiguous predecessor stage upload",
  );
  const [other] = selected;
  assert.equal(other.job.id, receipt.job);
  assert.equal(other.run.head_sha, receipt.source);
  assert.ok(other.artifact, "Missing original stage artifact");
  for (const key of ["name", "id", "digest"])
    assert.equal(
      other.artifact[key],
      receipt[key],
      "Stage artifact differs from selected upload",
    );
  for (const [file, digest] of [
    ["publication-origins.json", row.originsSha256],
    ["release-manifest.json", row.manifestSha256],
  ]) {
    const retained = other.files["frozen-release/" + file];
    assert.ok(retained, "Missing predecessor upload bytes");
    assert.equal(
      hash(retainedFileBytes(retained)),
      digest,
      "Predecessor upload changed",
    );
  }
}

function writerJobInInventory(entry, history) {
  const row = history.find((item) => item.run.id === entry.run.id);
  const inventory = row?.attempts[entry.attempt - 1]?.jobs;
  return (
    inventory &&
    inventory.jobs.some(
      (job) =>
        job.id === entry.job.id &&
        job.name === "stage" &&
        isDeepStrictEqual(jobIdentity(job), jobIdentity(entry.job)),
    ) &&
    isDeepStrictEqual(
      inventoryIdentity(inventory),
      inventoryIdentity(entry.inventory),
    )
  );
}

/** An already public one-core stage can be retained without issuing another npm request. */
export async function authenticatePublishedCoreStage(
  entry,
  { release, map, review, publicationHistory },
  {
    gh,
    publicBytes,
    publicProof = verifyPublishedStageOrigins,
    tags = readPackageTags,
    latestStageWriteAt,
  },
) {
  const original = readUncertainCoreStage(entry);
  const { archive, channel, origin, priorReview, journalIdentity } = original;
  assert.deepEqual(original.release, release);
  assert.equal(original.manifestSha, map.manifestSha);
  assert.equal(original.originals.candidateRun, map.candidateRun);
  assert.equal(
    String(priorReview.candidate.attempt),
    String(review.candidate.attempt),
    "Candidate qualification attempt changed",
  );
  if (map.recovery?.run === journalIdentity.run) {
    assert.equal(map.recovery.attempt, journalIdentity.attempt);
    assert.equal(map.recovery.originsSha256, original.originsSha256);
  } else {
    assert.ok(
      map.recovery && publicationHistory,
      "Missing transitive publication history",
    );
    const lookup = (run) => {
      const entries = publicationHistory.history.filter(
        (row) => String(row.run.id) === run,
      );
      assert.equal(entries.length, 1);
      assert.equal(entries[0].manifestSha256, map.manifestSha);
      return entries[0];
    };
    const predecessor = lookup(map.recovery.run);
    assert.equal(predecessor.uploadAttempt, map.recovery.attempt);
    assert.equal(predecessor.originsSha256, map.recovery.originsSha256);
    assert.equal(
      lookup(journalIdentity.run).originsSha256,
      original.originsSha256,
    );
  }
  assert.deepEqual(map.records, [{ ...origin, state: "retained" }]);
  assert.equal(priorReview.operationId, review.operationId);
  assert.equal(channel, review.channel);
  assert.deepEqual(
    review.retainedStage,
    journalIdentity,
    "Retaining an uncertain core stage requires the owner's exact original journal approval",
  );
  verifyNoPendingStages(review.stageInventory, {
    version: release.version,
    latestStageWriteAt,
  });
  const expectedLatest =
    review.channel === "latest"
      ? release.version
      : priorReview.guards.defaults[archive.package];
  assert.equal(review.guards.selectedLabels[archive.package], release.version);
  assert.equal(review.guards.defaults[archive.package], expectedLatest);
  assert.equal(review.guards.githubLatest, priorReview.guards.githubLatest);
  return readPublishedCoreStage(
    original,
    expectedLatest,
    review.guards.githubLatest,
    {
      gh,
      tags,
      publicBytes,
      publicProof,
    },
  );
}

async function readPublishedCoreStage(
  original,
  expectedLatest,
  githubLatest,
  { gh, tags, publicBytes, publicProof },
) {
  const { release, archive, channel, originals, journalIdentity, manifestSha } =
    original;
  const aliases = tags(archive.package);
  assert.equal(
    aliases[channel] ?? null,
    release.version,
    "The original stage is not publicly visible",
  );
  assert.equal(
    aliases.latest ?? null,
    expectedLatest,
    "The prior npm default changed",
  );
  let latest;
  try {
    latest = JSON.parse(
      gh(["api", "repos/" + repository + "/releases/latest"]),
    ).id;
  } catch (error) {
    let code = error.httpStatus;
    if (code === undefined) {
      try {
        code = Number(JSON.parse(error.stdout).status);
      } catch {
        throw error;
      }
    }
    if (code !== 404 || githubLatest !== null) throw error;
    latest = null;
  }
  assert.equal(
    latest,
    githubLatest,
    "GitHub latest changed before core recovery",
  );
  await publicBytes(release);
  const provenance = await publicProof(release, originals, [archive]);
  return {
    kind: "original-core-stage-published",
    ...journalIdentity,
    version: release.version,
    package: archive.package,
    channel,
    integrity: archive.integrity,
    sha256: archive.sha256,
    manifestSha256: manifestSha,
    ...provenance,
  };
}

/** Use the original latest-stage evidence when restoring the pinned npm cutover. */
export async function authenticatePinnedRollbackStage(
  entry,
  operation,
  {
    gh,
    publicBytes,
    publicProof = verifyPublishedStageOrigins,
    tags = readPackageTags,
    verifyTag = verifyReleaseTag,
  },
) {
  assert.equal(operation.operation, "restore");
  assert.equal(verifyCurrentReleaseOperation(operation), true);
  assert.equal(githubWriterRequired(operation), false);
  assert.equal(operation.priorGithubLatest, rollbackRelease.releaseId);
  assert.equal(operation.priorPrerelease, false);
  assert.ok(operation.scope.npm.includes(corePackage));
  assert.equal(operation.targets[corePackage], rollbackRelease.version);
  const original = readUncertainCoreStage(entry);
  const { release, priorReview } = original;
  assert.equal(release.version, operation.priors[corePackage]);
  assert.equal(release.source.clean, true);
  assert.equal(original.channel, operation.label);
  assert.equal(
    priorReview.guards.selectedLabels[corePackage],
    rollbackRelease.version,
  );
  assert.equal(
    priorReview.guards.defaults[corePackage],
    rollbackRelease.version,
  );
  assert.equal(priorReview.guards.githubLatest, operation.priorGithubLatest);
  verifyStagedSource(release, gh, verifyTag);
  return readPublishedCoreStage(
    original,
    release.version,
    operation.priorGithubLatest,
    {
      gh,
      tags,
      publicBytes,
      publicProof,
    },
  );
}

/** Confirm the signed source and exclude an already completed stable archive. */
function verifyStagedSource(manifest, gh, verifyTag) {
  const api = (path) => JSON.parse(gh(["api", `repos/${repository}/${path}`]));
  const reference = api(`git/ref/tags/v${manifest.version}`);
  verifyTag(reference, api(`git/tags/${reference.object.sha}`), manifest);
  try {
    const release = api(`releases/tags/v${manifest.version}`);
    assert.ok(
      !(release.immutable && !release.draft && release.prerelease === false),
      "Completed stable releases require a whole-family restore",
    );
  } catch (error) {
    if (error.httpStatus !== 404) throw error;
  }
}

/** Original provider metadata has already been authenticated by collectWriterHistory. */
export async function authenticateStagingRecovery(
  entry,
  operation,
  {
    gh = (args) => native("gh", args),
    verifyTag = verifyReleaseTag,
    publicProof = verifyPublishedStageOrigins,
  } = {},
) {
  assert.equal(entry.job.name, "stage");
  assert.equal(entry.run.path, ".github/workflows/publish.yml");
  assert.equal(entry.run.event, "workflow_dispatch");
  assert.equal(entry.run.head_branch, "main");
  assert.equal(entry.run.status, "completed");
  assert.equal(entry.job.run_id, entry.run.id);
  assert.equal(entry.job.run_attempt, entry.attempt);
  assert.equal(entry.job.head_sha, entry.run.head_sha);
  assert.equal(entry.job.status, "completed");
  assert.equal(entry.run.actor.login.toLowerCase(), "maksymshostak");
  const file = (name) => {
    const retained = entry.files[name];
    assert.ok(retained, `Missing original staging member: ${name}`);
    const bytes = Buffer.from(retained.base64, "base64");
    assert.equal(hash(bytes), retained.sha256);
    return bytes;
  };
  const manifestBytes = file("frozen-release/release-manifest.json"),
    manifest = JSON.parse(manifestBytes);
  const contract = releaseContract(manifest.version);
  if (contract.kind === "core-only")
    verifyReleaseManifestMembership(manifest, manifest.version);
  assert.equal(
    hash(manifestBytes),
    operation.affectedManifestSha256,
    "Bind the affected candidate separately from recovery target qualification",
  );
  const reviewBytes = file("provider/release-review.json");
  const review = verifyReleaseAcceptance(
    reviewBytes,
    operation.originalDecisionSha256,
    manifest,
    hash(manifestBytes),
    "review",
    { historical: true },
  );
  assert.equal(
    review.schemaVersion,
    ownerDecisionSchemaVersions(manifest.version).at(-1),
  );
  assert.equal(review.controller, entry.run.head_sha);
  assert.equal(review.operationId, operation.originalOperationId);
  const origins = JSON.parse(file("frozen-release/publication-origins.json"));
  const channel = verifyRecordedReleaseChannel(
    review.channel,
    contract.kind === "native" && origins.schemaVersion === 1
      ? recordedReleaseChannel()
      : origins.decision?.channel,
  );
  assert.equal(channel, operation.label);
  assert.equal(origins.manifestSha, hash(manifestBytes));
  verifyStagedSource(manifest, gh, verifyTag);
  assert.deepEqual(
    Object.keys(operation.originalJournals).sort(),
    [...operation.scope.npm].sort(),
  );
  const archives = manifest.archives.filter((archive) =>
    operation.scope.npm.includes(archive.package),
  );
  assert.equal(archives.length, operation.scope.npm.length);
  assert.ok(archives.length > 0);
  const effects = [],
    journals = [];
  for (const archive of archives) {
    assert.equal(archive.package, contract.members[archive.name]);
    const bytes = file(`staging-journal/${archive.name}.jsonl`);
    assert.equal(hash(bytes), operation.originalJournals[archive.package]);
    journals.push(bytes);
    const records = bytes
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(records[0].state, "attempted");
    assert.ok(records.length <= 2);
    for (const record of records) {
      for (const name of ["package", "version", "sha256", "integrity"])
        assert.equal(record[name], archive[name]);
      assert.equal(record.tag, operation.label);
      assert.deepEqual(record.decision, origins.decision);
      assert.equal(record.origin.run, String(entry.run.id));
      assert.equal(record.origin.attempt, String(entry.attempt));
      assert.equal(record.origin.source, entry.run.head_sha);
    }
    assert.equal(operation.priors[archive.package], manifest.version);
    assert.equal(
      operation.targets[archive.package],
      review.guards.selectedLabels[archive.package],
    );
    effects.push({
      provider: "npm",
      subject: archive.package,
      prior: review.guards.selectedLabels[archive.package],
      target: manifest.version,
      outcome: "acknowledged",
    });
  }
  assert.equal(hash(journals[0]), operation.originalJournalSha256);
  const observation = await publicProof(manifest, origins, archives);
  return {
    entry: {
      ...entry,
      files: {
        ...entry.files,
        "operation.json": {
          sha256: hash(reviewBytes),
          base64: reviewBytes.toString("base64"),
        },
      },
    },
    bytes: journals[0],
    context: {
      operationId: review.operationId,
      decisionSha256: hash(reviewBytes),
      manifestSha256: hash(manifestBytes),
      channel,
    },
    effects,
    observation,
  };
}
