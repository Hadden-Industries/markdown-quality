// SPDX-License-Identifier: AGPL-3.0-only
/** Resolve the original reference producer, never a name-only or latest-attempt archive. */
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRepositoryReader } from "./github-evidence.js";
import { downloadEvidence } from "./download-evidence.js";
import {
  originalExecution,
  readCompletedAttemptInventories,
} from "./github-job-execution.js";
import { acknowledgedArtifactReader } from "./artifact-upload-binding.js";
import { releaseBytes } from "./release-bytes.js";
import { verifyReleaseManifestMembership } from "./release-coordinates.js";
import { join } from "node:path";
import { verifyReleaseQualificationJobs } from "./release-qualification.js";
export async function acquireCandidateArchive(
  runId,
  destination,
  reader,
  { attempt } = {},
) {
  assert.ok(Number.isSafeInteger(runId) && runId > 0);
  assert.ok(
    attempt === undefined || (Number.isSafeInteger(attempt) && attempt > 0),
  );
  const read = readCompletedAttemptInventories(reader);
  const path = `/actions/runs/${runId}`;
  const run = await read(
    attempt === undefined ? path : `${path}/attempts/${attempt}`,
  );
  assert.equal(run.id, runId);
  if (attempt !== undefined) assert.equal(run.run_attempt, attempt);
  assert.equal(run.repository.full_name, repository);
  assert.equal(run.head_repository.id, run.repository.id);
  assert.equal(run.path, ".github/workflows/release-qualification.yml");
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.head_branch, "main");
  assert.ok(run.run_attempt <= 8);
  // Within the active qualification run the consumers download the known ID
  // directly; cross-run release effects require a completed successful source.
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "success");
  const jobs = await read(
    attempt === undefined
      ? `${path}/jobs?filter=latest&per_page=100`
      : `${path}/attempts/${attempt}/jobs?per_page=100`,
  );
  assert.equal(jobs.total_count, jobs.jobs.length);
  const producer = jobs.jobs.filter(
    ({ name }) => name === "fresh / product / Reference producer",
  );
  // A reused run uploads unchanged archives from its successful trusted resolver.
  if (producer.length === 0)
    producer.push(...jobs.jobs.filter((job) => job.name === "resolve"));
  assert.equal(producer.length, 1);
  const execution = await originalExecution(producer[0], run, read);
  const name = new RegExp(
    `^qualified-producer-${execution.runAttempt}(?:-recovery-[23])?\\.zip$`,
    "u",
  );
  const artifact = await acknowledgedArtifactReader(
    read,
    run,
  )({
    execution,
    role: "qualified-producer",
    name,
    workflow:
      producer[0].name === "resolve"
        ? ".github/workflows/release-qualification.yml"
        : ".github/workflows/qualification.yml",
  });
  await downloadEvidence({
    id: artifact.id,
    expectedArtifact: artifact,
    destination,
    read,
    runId,
    repositoryId: run.repository.id,
    headSha: run.head_sha,
  });
  const release = JSON.parse(
    releaseBytes(join(destination, "release-manifest.json"), 1_048_576),
  );
  assert.equal(
    verifyReleaseManifestMembership(release, release.version).kind,
    "core-only",
  );
  if (!release.promotion) {
    assert.equal(
      release.source.clean,
      true,
      "Fresh candidate source must be clean",
    );
    assert.equal(
      release.source.head,
      run.head_sha,
      "Fresh candidate source differs from the qualification run",
    );
  }
  verifyReleaseQualificationJobs(run, jobs, release);
  return release;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.ok(
    [4, 5].includes(process.argv.length),
    "Usage: download-release-archive.js RUN ARCHIVES [ATTEMPT]",
  );
  const [run, destination, attempt] = process.argv.slice(2);
  const read = createRepositoryReader({
    repository,
    token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
  });
  await acquireCandidateArchive(Number(run), resolve(destination), read, {
    attempt: attempt === undefined ? undefined : Number(attempt),
  });
}
