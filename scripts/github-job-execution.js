// SPDX-License-Identifier: AGPL-3.0-only
// From OwlAPI 2f2dc35d974f31a7098895b9b8cbc22fb1ec6bc4 (source register).
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { artifactLimits } from "./artifact-policy.js";

const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const executionIdentity = (job) => {
  const started = Date.parse(job?.started_at);
  const completed = Date.parse(job?.completed_at);
  return job &&
    typeof job.name === "string" &&
    job.name.length > 0 &&
    positiveId(job.run_id) &&
    /^[a-f0-9]{40}$/u.test(job.head_sha ?? "") &&
    positiveId(job.runner_id) &&
    Number.isFinite(started) &&
    Number.isFinite(completed) &&
    completed >= started
    ? [job.name, job.run_id, job.head_sha, job.runner_id, started, completed]
    : null;
};

/** Compare authenticated job executions, not GitHub's mutable attempt/job/check
 * labels: partial reruns can copy retained jobs with new IDs and attempt labels.
 * Missing execution identity throws, so inequality cannot turn an unknown
 * execution into proof of a new producer. Callers must separately authenticate
 * complete inventories, success and the claimed producing attempt.
 */
export const sameJobExecution = (first, second) => {
  const identity = executionIdentity(first);
  const other = executionIdentity(second);
  if (identity === null || other === null)
    throw new Error("Native job execution identity is unavailable.");
  return isDeepStrictEqual(identity, other);
};

/** Retain job and step execution fields independently of Actions presentation metadata. */
export const jobIdentity = (job) =>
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
    ].map((name) => [
      name,
      name === "steps" && Array.isArray(job.steps)
        ? job.steps.map(
            ({
              name,
              number,
              status,
              conclusion,
              started_at,
              completed_at,
            }) => ({
              name,
              number,
              status,
              conclusion,
              started_at,
              completed_at,
            }),
          )
        : job[name],
    ]),
  );

/** Compare original job inventories by identity rather than provider ordering. */
export const inventoryIdentity = (inventory) => ({
  total_count: inventory.total_count,
  jobs: inventory.jobs.map(jobIdentity).sort((a, b) => a.id - b.id),
});

const attemptReaders = new WeakSet();

/** Share settled original attempt inventories. Lists that are still registering remain live. */
export function readCompletedAttemptInventories(read) {
  if (attemptReaders.has(read)) return read;
  const completed = new Map();
  const cachedRead = async (path, options) => {
    const match =
      /^\/actions\/runs\/([1-9]\d*)\/attempts\/([1-9]\d*)\/jobs\?per_page=100$/u.exec(
        path,
      );
    if (!match || options?.raw) return read(path, options);
    if (options?.refresh) completed.delete(path);
    if (options?.registration) return read(path, options);
    if (completed.has(path)) return completed.get(path);
    const value = await read(path, options);
    const rows = value?.jobs;
    if (
      Array.isArray(rows) &&
      rows.length > 0 &&
      value.total_count === rows.length &&
      new Set(rows.map(({ name }) => name)).size === rows.length &&
      rows.every(
        (job) =>
          job.status === "completed" &&
          job.conclusion &&
          job.run_id === Number(match[1]) &&
          job.run_attempt === Number(match[2]),
      ) &&
      completed.size < 2 * artifactLimits.releaseAttempts
    )
      completed.set(path, value);
    return value;
  };
  if (read.deadline !== undefined)
    Object.defineProperty(cachedRead, "deadline", { value: read.deadline });
  attemptReaders.add(cachedRead);
  return cachedRead;
}

export async function originalExecution(job, run, read) {
  let producer;
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    const inventory = await read(
      `/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`,
    );
    assert.equal(inventory.total_count, inventory.jobs.length);
    assert.equal(
      new Set(inventory.jobs.map((value) => value.name)).size,
      inventory.jobs.length,
    );
    assert.ok(
      inventory.jobs.every(
        (value) =>
          value.run_id === run.id &&
          value.head_sha === run.head_sha &&
          value.run_attempt === attempt,
      ),
    );
    const original = inventory.jobs.find((value) => value.name === job.name);
    if (!original) continue;
    if (original.conclusion === "skipped") {
      assert.ok(!producer, "A later skipped job superseded this execution");
      continue;
    }
    if (sameJobExecution(original, job)) {
      assert.equal(original.status, "completed");
      assert.equal(original.conclusion, "success");
      producer ??= {
        runAttempt: attempt,
        job: Object.fromEntries(
          [
            "name",
            "run_id",
            "head_sha",
            "runner_id",
            "started_at",
            "completed_at",
          ].map((key) => [key, original[key]]),
        ),
      };
    } else assert.ok(!producer, "A later job superseded this execution");
  }
  if (producer) return producer;
  throw new Error("No authenticated original job execution");
}
