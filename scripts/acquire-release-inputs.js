// SPDX-License-Identifier: AGPL-3.0-only
/** Acquire original Actions inputs, or an immutable target backed by complete signed recovery evidence. */
import { repository, rollbackRelease } from "./release-identity.js";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "./commands.js";
import { hash } from "./release-bytes.js";
import { downloadEvidence } from "./download-evidence.js";
import { createRepositoryReader } from "./github-evidence.js";
import {
  checkpointTargets,
  inventoryIdentity,
  jobIdentity,
  readSignedHistoryRefs,
} from "./release-history.js";
import {
  acquireImmutableAsset,
  acquireIndexedRelease,
  archiveAssetIdentities,
  rollbackArchiveAssets,
} from "./release-archive-reader.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import { verifyCurrentReleaseOperation } from "./release-operation.js";
import { sameWriterRun, writerWorkflow } from "./release-writer-inventory.js";
import { budgets } from "./qualification-budgets.js";
import { artifactLimits } from "./artifact-policy.js";
import { regularBytes, verifyProvider } from "./release-assets.js";
import {
  originalExecution,
  readCompletedAttemptInventories,
} from "./github-job-execution.js";
import { publicationUploadAcknowledgment } from "./publication-upload.js";
import { assertRetainedArtifactIdentity } from "./release-retained-artifacts.js";

/** Read the same qualified subject from any number of identical signed originals. */
export function signedArchiveTarget(checkpoints, qualificationSha256) {
  const targets = checkpoints
    .flatMap(checkpointTargets)
    .filter((target) => target.qualificationSha256 === qualificationSha256);
  for (const other of targets.slice(1))
    assert.deepEqual(other, targets[0], "Conflicting retained subjects");
  return targets[0];
}

/** The completed target belongs to exactly the archive attempt named at dispatch. */
export function assertArchiveSelection(archival, env) {
  assert.ok(archival, "Original archive preparation was not authenticated");
  assert.equal(
    String(archival.run.id),
    env.ARCHIVE_RUN,
    "Original archive run differs",
  );
  assert.equal(
    String(archival.attempt),
    env.ARCHIVE_ATTEMPT,
    "Original archive attempt differs",
  );
  assert.equal(archival.run.run_attempt, archival.attempt);
}

export async function acquireReleaseInputs(
  output,
  {
    env = process.env,
    gh = (args) => native("gh", args),
    download = downloadEvidence,
    read: suppliedRead,
    readCheckpoints = readSignedHistoryRefs,
  } = {},
) {
  assert.match(env.QUALIFICATION_SHA, /^[a-f0-9]{64}$/u);
  const rollback =
    env.OPERATION_JSON &&
    verifyCurrentReleaseOperation(
      JSON.parse(
        ownerDispatchBytes({
          ...env,
          REVIEW_JSON: env.OPERATION_JSON,
          REVIEW_SHA: env.OPERATION_SHA,
        }),
      ),
    );
  const read = readCompletedAttemptInventories(
    suppliedRead ??
      createRepositoryReader({
        repository,
        token: env.GH_TOKEN ?? env.GITHUB_TOKEN,
        budgetMs: budgets.collection,
      }),
  );
  if (rollback) {
    assert.ok(
      !env.ARCHIVE_RUN && !env.ARCHIVE_ATTEMPT,
      "Pinned rollback does not use a historical Actions run",
    );
    assert.equal(env.QUALIFICATION_SHA, rollbackRelease.qualificationSha256);
    const release = await read(`/releases/${rollbackRelease.releaseId}`);
    assert.equal(release.id, rollbackRelease.releaseId);
    assert.equal(release.immutable, true);
    assert.equal(release.draft, false);
    assert.equal(release.tag_name, "v" + rollbackRelease.version);
    const original = release.assets.find(
      ({ name }) => name === "qualification.json",
    );
    assert.equal(original?.id, rollbackRelease.qualificationAssetId);
    assert.equal(
      original.digest,
      "sha256:" + rollbackRelease.qualificationSha256,
    );
    mkdirSync(output);
    const bytes = acquireImmutableAsset(
      release,
      output,
      "qualification.json",
      gh,
    );
    rollbackArchiveAssets(release, JSON.parse(bytes));
    return { source: "pinned-rollback-release", releaseId: release.id };
  }
  for (const key of ["ARCHIVE_RUN", "ARCHIVE_ATTEMPT"])
    assert.match(env[key], /^[1-9]\d{0,15}$/u);
  assert.ok(Number(env.ARCHIVE_ATTEMPT) <= artifactLimits.releaseAttempts);
  const checkpoints = readCheckpoints(
    JSON.parse(env.HISTORY_CHECKPOINT || "[]"),
    gh,
  );
  const target = signedArchiveTarget(checkpoints, env.QUALIFICATION_SHA);
  const original = target?.archival;
  if (target) {
    assertArchiveSelection(original, env);
    assert.equal(writerWorkflow(original.run), "github-release");
  }
  const jobPath = (attempt) =>
    `/actions/runs/${env.ARCHIVE_RUN}/attempts/${attempt}/jobs?per_page=100`;
  try {
    const run = await read(
      `/actions/runs/${env.ARCHIVE_RUN}/attempts/${env.ARCHIVE_ATTEMPT}`,
    );
    assert.equal(writerWorkflow(run), "github-release");
    assert.equal(String(run.id), env.ARCHIVE_RUN);
    assert.equal(String(run.run_attempt), env.ARCHIVE_ATTEMPT);
    assert.equal(run.status, "completed");
    assert.equal(run.conclusion, "success");
    if (original) sameWriterRun(run, original.run);
    const inventory = await read(jobPath(env.ARCHIVE_ATTEMPT));
    verifyProvider(
      { run, jobs: inventory },
      {
        run: env.ARCHIVE_RUN,
        attempt: env.ARCHIVE_ATTEMPT,
        source: run.head_sha,
        workflow: run.path,
        event: "workflow_dispatch",
        jobs: ["prepare", "archive", "Read-only archive completion"],
      },
    );
    if (original)
      assert.deepEqual(
        inventoryIdentity(inventory),
        inventoryIdentity(original.inventory),
        "Live and signed archive inventories disagree",
      );
    const visible = inventory.jobs.find(({ name }) => name === "prepare");
    const { runAttempt } = await originalExecution(visible, run, read);
    const originalJobs = await read(jobPath(runAttempt));
    const job = originalJobs.jobs.find(({ name }) => name === "prepare");
    const prepare = { attempt: runAttempt, job };
    if (original) {
      const retainedPrepare = original.prepare ?? {
        attempt: original.attempt,
        job: original.inventory.jobs.find(({ name }) => name === "prepare"),
      };
      assert.equal(
        prepare.attempt,
        retainedPrepare.attempt,
        "Live and signed prepare attempts disagree",
      );
      assert.deepEqual(
        jobIdentity(prepare.job),
        jobIdentity(retainedPrepare.job),
        "Live and signed prepare executions disagree",
      );
    }
    const name = `archive-inputs-${runAttempt}`;
    const acknowledgment = await publicationUploadAcknowledgment(
      job,
      name,
      read,
    );
    assert.ok(
      acknowledgment,
      "Original archive preparation upload acknowledgment is missing",
    );
    if (original)
      for (const field of ["id", "name", "digest"])
        assert.deepEqual(
          acknowledgment[field],
          original.artifact[field],
          "Original upload acknowledgment conflicts with signed archive input",
        );
    const metadataPath = `/actions/artifacts/${acknowledgment.id}`;
    let metadata;
    const artifact = await download({
      id: acknowledgment.id,
      destination: output,
      read: async (path, options) => {
        const value = await read(path, options);
        if (path === metadataPath) {
          if (original) assertRetainedArtifactIdentity(value, original);
          if (metadata)
            assertRetainedArtifactIdentity(value, { artifact: metadata });
          metadata = value;
        }
        return value;
      },
      runId: run.id,
      repositoryId: run.repository.id,
      headRepositoryId: run.head_repository.id,
      headSha: run.head_sha,
      expectedArtifact: acknowledgment,
    });
    return {
      source: "original-actions-artifact",
      artifact: artifact.id,
      checkpoints,
      archivalInput: {
        run,
        attempt: run.run_attempt,
        inventory,
        prepare,
        artifact,
      },
    };
  } catch (error) {
    const unavailable =
      error.httpStatus === undefined
        ? error.code === "EVIDENCE_ARTIFACT_EXPIRED"
        : [404, 410].includes(error.httpStatus);
    if (!unavailable) throw error;
    assert.ok(
      target,
      "Expired source artifacts need complete signed original qualification and writer history",
    );
  }
  const release = JSON.parse(
    gh(["api", `repos/${repository}/releases/${target.archive.releaseId}`]),
  );
  assert.equal(release.id, target.archive.releaseId);
  assert.deepEqual(
    archiveAssetIdentities(release.assets),
    archiveAssetIdentities(target.archive.assets),
    "Original immutable assets changed",
  );
  mkdirSync(output);
  const acquired = acquireIndexedRelease(release, output, gh, {
    materialize: false,
    retainedQualification: target.qualified,
  });
  assert.deepEqual(acquired.qualified, target.qualified);
  const bytes = Buffer.from(target.qualificationBase64, "base64");
  assert.equal(hash(bytes), env.QUALIFICATION_SHA);
  if (release.assets.some(({ name }) => name === "qualification.json"))
    assert.ok(
      regularBytes(join(acquired.directory, "qualification.json")).equals(
        bytes,
      ),
      "Live qualification bytes differ from the signed original",
    );
  writeFileSync(join(output, "qualification.json"), bytes, { flag: "wx" });
  renameSync(acquired.directory, join(output, "bundle"));
  return {
    source: "signed-original-history-and-qualification",
    releaseId: release.id,
    artifact: original.artifact.id,
    retainedTarget: target,
    checkpoints,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(
    process.argv.length,
    3,
    "Usage: acquire-release-inputs.js NEW_OUTPUT",
  );
  assert.ok(
    process.env.OPERATION_JSON,
    "Current acquisition requires a fresh owner operation",
  );
  const { source, releaseId, artifact } = await acquireReleaseInputs(
    resolve(process.argv[2]),
  );
  process.stdout.write(JSON.stringify({ source, releaseId, artifact }) + "\n");
}
