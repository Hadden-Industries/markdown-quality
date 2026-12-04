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
import { checkpointTargets, readSignedHistoryRefs } from "./release-history.js";
import {
  acquireImmutableAsset,
  acquireIndexedRelease,
  rollbackArchiveAssets,
} from "./release-archive-reader.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import { verifyCurrentReleaseOperation } from "./release-operation.js";
import { sameWriterRun, writerWorkflow } from "./release-writer-inventory.js";
import { budgets } from "./qualification-budgets.js";
import { artifactLimits } from "./artifact-policy.js";
import { verifyProvider } from "./release-assets.js";
import {
  originalExecution,
  readCompletedAttemptInventories,
} from "./github-job-execution.js";
import { publicationUploadAcknowledgment } from "./publication-upload.js";
import { assertRetainedArtifactIdentity } from "./release-retained-artifacts.js";

export async function acquireReleaseInputs(
  output,
  {
    env = process.env,
    gh = (args) => native("gh", args),
    download = downloadEvidence,
    read: suppliedRead,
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
  const jobPath = (attempt) =>
    `/actions/runs/${env.ARCHIVE_RUN}/attempts/${attempt}/jobs?per_page=100`;
  let run, inventory, prepare, acknowledgment, metadata;
  try {
    run = await read(
      `/actions/runs/${env.ARCHIVE_RUN}/attempts/${env.ARCHIVE_ATTEMPT}`,
    );
    assert.equal(writerWorkflow(run), "github-release");
    assert.equal(String(run.id), env.ARCHIVE_RUN);
    assert.equal(String(run.run_attempt), env.ARCHIVE_ATTEMPT);
    assert.equal(run.status, "completed");
    assert.equal(run.conclusion, "success");
    inventory = await read(jobPath(env.ARCHIVE_ATTEMPT));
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
    const visible = inventory.jobs.find(({ name }) => name === "prepare");
    const { runAttempt } = await originalExecution(visible, run, read);
    const originalJobs = await read(jobPath(runAttempt));
    const job = originalJobs.jobs.find(({ name }) => name === "prepare");
    prepare = { attempt: runAttempt, job };
    const name = `archive-inputs-${runAttempt}`;
    acknowledgment = await publicationUploadAcknowledgment(job, name, read);
    assert.ok(
      acknowledgment,
      "Original archive preparation upload acknowledgment is missing",
    );
    const metadataPath = `/actions/artifacts/${acknowledgment.id}`;
    const artifact = await download({
      id: acknowledgment.id,
      destination: output,
      read: async (path, options) => {
        const value = await read(path, options);
        if (path === metadataPath) {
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
      archivalInput: {
        run,
        attempt: run.run_attempt,
        inventory,
        prepare,
        artifact,
      },
    };
  } catch (error) {
    if (
      ![404, 410].includes(error.httpStatus) &&
      error.code !== "EVIDENCE_ARTIFACT_EXPIRED"
    )
      throw error;
  }
  const checkpoints = readSignedHistoryRefs(
    JSON.parse(env.HISTORY_CHECKPOINT || "[]"),
    gh,
  );
  // A subject may be retained by several signed checkpoints; every copy must
  // be the same original record before its archival provenance is reused.
  const matches = checkpoints
    .flatMap(checkpointTargets)
    .filter((target) => target.qualificationSha256 === env.QUALIFICATION_SHA);
  assert.ok(
    matches.length > 0,
    "Expired source artifacts need complete signed original qualification and writer history",
  );
  for (const other of matches)
    assert.deepEqual(other, matches[0], "Conflicting retained subjects");
  const target = matches[0];
  const original = target.archival;
  assert.ok(
    original,
    "Signed fallback must retain the original archival provider and input artifact",
  );
  assert.equal(String(original.run.id), env.ARCHIVE_RUN);
  assert.equal(String(original.attempt), env.ARCHIVE_ATTEMPT);
  assert.equal(writerWorkflow(original.run), "github-release");
  assert.equal(String(original.run.run_attempt), env.ARCHIVE_ATTEMPT);
  if (run) sameWriterRun(run, original.run);
  if (inventory) assert.deepEqual(inventory, original.inventory);
  if (prepare)
    assert.deepEqual(
      prepare,
      original.prepare ?? {
        attempt: original.attempt,
        job: original.inventory.jobs.find(({ name }) => name === "prepare"),
      },
      "Live and signed prepare executions disagree",
    );
  if (acknowledgment)
    for (const field of ["id", "name", "digest"])
      assert.deepEqual(
        acknowledgment[field],
        original.artifact[field],
        "Original upload acknowledgment conflicts with signed archive input",
      );
  if (metadata) assertRetainedArtifactIdentity(metadata, original);
  const release = JSON.parse(
    gh(["api", `repos/${repository}/releases/${target.archive.releaseId}`]),
  );
  assert.equal(release.id, target.archive.releaseId);
  assert.deepEqual(
    release.assets.map(({ id, name, size, digest }) => ({
      id,
      name,
      size,
      digest,
    })),
    target.archive.assets.map(({ id, name, size, digest }) => ({
      id,
      name,
      size,
      digest,
    })),
  );
  mkdirSync(output);
  const acquired = acquireIndexedRelease(release, output, gh, {
    materialize: false,
    retainedQualification: target.qualified,
  });
  assert.deepEqual(acquired.qualified, target.qualified);
  const bytes = Buffer.from(target.qualificationBase64, "base64");
  assert.equal(hash(bytes), env.QUALIFICATION_SHA);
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
