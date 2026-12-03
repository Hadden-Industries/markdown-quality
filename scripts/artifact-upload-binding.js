// SPDX-License-Identifier: AGPL-3.0-only
/** Match retained artifacts to the native upload acknowledgement of the original job. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { artifactLimits } from "./artifact-policy.js";
import { repository } from "./release-identity.js";
import { sameJobExecution } from "./github-job-execution.js";
import { hash } from "./release-bytes.js";
import { releaseContract } from "./release-coordinates.js";

const noticeTitle = "markdown-quality-native-artifact-v1";
const workflows = new Set([
  ".github/workflows/ci.yml",
  ".github/workflows/qualification.yml",
  ".github/workflows/release-qualification.yml",
  ".github/workflows/release-registry.yml",
]);
// Original released v3 controllers. Treat every other workflow revision as
// acknowledged, even when the approved package itself is a historical v3.
const historical = new Map([
  [
    ".github/workflows/ci.yml",
    "87b2aa07a1f2ada15ae3fa73c2a99ef3e385920e6e3efffe40796f35ed89a202",
  ],
  [
    ".github/workflows/release-qualification.yml",
    "c8d3cca45431afa3862c03c48b3da040ca4bfd2ea9618e8749e361b31d6706c3",
  ],
  [
    ".github/workflows/release-registry.yml",
    "d9c41e5913ce454779da94eb56ed69d963c3f73768ac0978c8e6bc92ce5fdbdb",
  ],
]);
const typedDigest = /^sha256:[a-f0-9]{64}$/u;
const objectId = /^[a-f0-9]{40}$/u;
const roleName = /^[a-z0-9][a-z0-9.-]{0,150}$/u;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const checkPrefix = `https://api.github.com/repos/${repository}/check-runs/`;

function numeric(text) {
  assert.match(text, /^[1-9]\d{0,15}$/u);
  const number = Number(text);
  assert.ok(positive(number));
  return number;
}

export function uploadNotice(environment) {
  const { PRODUCER_ARTIFACT_ROLE: role, PRODUCER_WORKFLOW: path } = environment;
  assert.ok(workflows.has(path));
  assert.match(role, roleName);
  const raw = environment.PRODUCER_ARTIFACT_DIGEST;
  assert.match(raw, /^(?:sha256:)?[a-f0-9]{64}$/u);
  const pointer = {
    artifactDigest: raw.startsWith("sha256:") ? raw : "sha256:" + raw,
    artifactId: numeric(environment.PRODUCER_ARTIFACT_ID),
    attempt: numeric(environment.GITHUB_RUN_ATTEMPT),
    checkRunId: numeric(environment.PRODUCER_CHECK_RUN_ID),
    role,
    runId: numeric(environment.GITHUB_RUN_ID),
  };
  return `::notice file=${path},line=1,title=${noticeTitle}::${JSON.stringify(pointer)}`;
}

const gitBlob = (bytes) =>
  createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");

async function sourceBytes(read, path, source) {
  assert.match(source, objectId);
  const original = await read(`/contents/${path}?ref=${source}`);
  assert.equal(original.path, path);
  assert.equal(original.type, "file");
  assert.equal(original.encoding, "base64");
  assert.match(original.sha, objectId);
  assert.ok(positive(original.size) && original.size <= 1024 * 1024);
  const encoded = original.content.replace(/[\r\n]+/gu, "");
  const bytes = Buffer.from(encoded, "base64");
  assert.equal(bytes.toString("base64"), encoded);
  assert.equal(bytes.length, original.size);
  assert.equal(
    gitBlob(bytes),
    original.sha,
    "Unexpected authenticated Git blob bytes",
  );
  return bytes;
}

export async function usesNativeUploadBinding(
  run,
  read,
  { evaluatedWorkflow } = {},
) {
  assert.ok(workflows.has(run.path));
  const owner = await sourceBytes(read, run.path, run.head_sha);
  if (
    hash(owner) !== historical.get(run.path) ||
    (evaluatedWorkflow !== undefined && gitBlob(owner) !== evaluatedWorkflow)
  )
    return true;
  const { version } = JSON.parse(
    await sourceBytes(read, "package.json", run.head_sha),
  );
  assert.equal(
    releaseContract(version).kind,
    "native",
    "Historical upload selection is only valid for an authenticated historical native workflow",
  );
  return false;
}

async function readOriginalExecution(run, execution, read) {
  const attempt = execution.runAttempt;
  assert.ok(positive(attempt) && attempt <= run.run_attempt);
  const inventory = await read(
    `/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`,
  );
  assert.equal(inventory.total_count, inventory.jobs.length);
  assert.equal(
    new Set(inventory.jobs.map(({ name }) => name)).size,
    inventory.jobs.length,
  );
  const job = inventory.jobs.find(({ name }) => name === execution.job.name);
  assert.ok(
    job && sameJobExecution(job, execution.job),
    "Native upload is from another job execution",
  );
  assert.equal(job.run_id, run.id);
  assert.equal(job.run_attempt, attempt);
  assert.equal(job.head_sha, run.head_sha);
  assert.equal(job.status, "completed");
  assert.equal(job.conclusion, "success");
  assert.ok(positive(job.id));
  assert.ok(job.check_run_url?.startsWith(checkPrefix));
  return { job, checkId: numeric(job.check_run_url.slice(checkPrefix.length)) };
}

async function checkNotices(run, job, checkId, read) {
  const check = await read(`/check-runs/${checkId}`);
  assert.ok(positive(run.check_suite_id));
  assert.deepEqual(
    [
      check.id,
      check.app?.id,
      check.check_suite?.id,
      check.head_sha,
      check.details_url,
      check.status,
      check.conclusion,
    ],
    [
      checkId,
      15368,
      run.check_suite_id,
      job.head_sha,
      `https://github.com/${repository}/actions/runs/${run.id}/job/${job.id}`,
      "completed",
      "success",
    ],
    "Native artifact check belongs to another job execution",
  );
  const count = check.output.annotations_count;
  assert.ok(Number.isSafeInteger(count) && count >= 0 && count <= 1000);
  const notices = [];
  for (let offset = 0; offset < count; offset += 100) {
    const rows = await read(
      `/check-runs/${checkId}/annotations?per_page=100&page=${offset / 100 + 1}`,
    );
    assert.ok(
      Array.isArray(rows) && rows.length === Math.min(100, count - offset),
      "Incomplete original check annotation roster",
    );
    notices.push(...rows.filter(({ title }) => title === noticeTitle));
  }
  return notices;
}

function readExpectedNotice(notice, run, job, checkId, workflow) {
  assert.equal(notice.annotation_level, "notice");
  assert.equal(notice.path, workflow);
  assert.equal(notice.start_line, 1);
  assert.equal(notice.end_line, 1);
  assert.equal(notice.start_column ?? null, null);
  assert.equal(notice.end_column ?? null, null);
  assert.ok(typeof notice.message === "string" && notice.message.length <= 640);
  const pointer = JSON.parse(notice.message);
  assert.deepEqual(Object.keys(pointer).sort(), [
    "artifactDigest",
    "artifactId",
    "attempt",
    "checkRunId",
    "role",
    "runId",
  ]);
  assert.equal(notice.message.match(/"\s*:/gu)?.length, 6);
  assert.match(pointer.artifactDigest, typedDigest);
  assert.match(pointer.role, roleName);
  assert.ok(positive(pointer.artifactId));
  assert.deepEqual(
    [pointer.runId, pointer.attempt, pointer.checkRunId],
    [run.id, job.run_attempt, checkId],
    "Native upload acknowledgement names another run, attempt or check",
  );
  return pointer;
}

/** A native check selects its exact ID even if the run has other same-name artifacts.
 * The caller must independently verify the downloaded bytes.
 */
export function acknowledgedArtifactReader(read, run, { now = Date.now } = {}) {
  const attempts = new Map(),
    checks = new Map();
  const cached = async (path) => {
    if (!attempts.has(path)) attempts.set(path, read(path));
    return attempts.get(path);
  };
  return async ({
    execution,
    role,
    workflow,
    name,
    maximum = artifactLimits.payloadBytes,
  }) => {
    assert.ok(workflows.has(workflow));
    assert.match(role, roleName);
    const { job, checkId } = await readOriginalExecution(
      run,
      execution,
      cached,
    );
    if (!checks.has(checkId))
      checks.set(checkId, checkNotices(run, job, checkId, read));
    const bindings = (await checks.get(checkId)).map((notice) =>
      readExpectedNotice(notice, run, job, checkId, workflow),
    );
    assert.equal(
      new Set(bindings.map((value) => value.role)).size,
      bindings.length,
      "Conflicting native upload acknowledgement roles",
    );
    assert.equal(
      new Set(bindings.map((value) => value.artifactId)).size,
      bindings.length,
      "One native upload cannot acknowledge two artifact roles",
    );
    const selected = bindings.find((value) => value.role === role);
    assert.ok(selected, "Missing native upload acknowledgement for " + role);
    const artifact = await read(`/actions/artifacts/${selected.artifactId}`, {
      pendingArtifact: true,
    });
    assert.equal(artifact.id, selected.artifactId);
    assert.equal(
      artifact.digest,
      selected.artifactDigest,
      "Artifact digest differs from its native upload acknowledgement",
    );
    assert.ok(
      typeof name === "string"
        ? artifact.name === name
        : name.test(artifact.name),
      "Artifact name differs from the native producer role",
    );
    assert.ok(
      positive(artifact.size_in_bytes) &&
        artifact.size_in_bytes <= maximum + artifactLimits.envelopeBytes,
    );
    if (artifact.expired)
      throw Object.assign(new Error("The acknowledged artifact expired"), {
        code: "EVIDENCE_ARTIFACT_EXPIRED",
      });
    assert.equal(artifact.expired, false);
    assert.ok(Date.parse(artifact.expires_at) > now());
    assert.deepEqual(
      [
        artifact.workflow_run.id,
        artifact.workflow_run.repository_id,
        artifact.workflow_run.head_repository_id,
        artifact.workflow_run.head_sha,
      ],
      [run.id, run.repository.id, run.head_repository.id, job.head_sha],
      "Acknowledged artifact belongs to another run or repository",
    );
    return artifact;
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(uploadNotice(process.env));
