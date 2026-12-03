// SPDX-License-Identifier: AGPL-3.0-only
/** Resolve the original reference producer, never a name-only or latest-attempt archive. */
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createRepositoryReader } from "./github-evidence.js";
import { downloadEvidence } from "./download-evidence.js";
import { originalExecution } from "./github-job-execution.js";
import {
  acknowledgedArtifactReader,
  usesNativeUploadBinding,
} from "./artifact-upload-binding.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyReleaseQualificationJobs } from "./release-qualification.js";
const read = createRepositoryReader({
  repository,
  token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
});
const runId = Number(process.argv[2]);
assert.ok(Number.isSafeInteger(runId) && runId > 0);
const run = await read(`/actions/runs/${runId}`);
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
  `/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
);
assert.equal(jobs.total_count, jobs.jobs.length);
const producer = jobs.jobs.filter((job) =>
  [
    "product / Reference producer",
    "fresh / product / Reference producer",
  ].includes(job.name),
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
let artifact;
if (await usesNativeUploadBinding(run, read)) {
  artifact = await acknowledgedArtifactReader(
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
} else {
  const inventory = await read(`/actions/runs/${runId}/artifacts?per_page=100`);
  assert.equal(inventory.total_count, inventory.artifacts.length);
  const selected = inventory.artifacts.filter((a) => name.test(a.name));
  assert.equal(selected.length, 1, "Missing or conflicting original archive");
  [artifact] = selected;
}
await downloadEvidence({
  id: artifact.id,
  expectedArtifact: artifact,
  destination: resolve(process.argv[3]),
  read,
  runId,
  repositoryId: run.repository.id,
  headSha: run.head_sha,
});
verifyReleaseQualificationJobs(
  run,
  jobs,
  JSON.parse(
    readFileSync(join(resolve(process.argv[3]), "release-manifest.json")),
  ),
);
