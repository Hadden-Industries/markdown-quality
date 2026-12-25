// SPDX-License-Identifier: AGPL-3.0-only
/** Bind release admission to original qualification or verified artifact promotion. */
import assert from "node:assert/strict";
import { candidateJobNames } from "./node-matrix.js";
import { assertMatrixJobLabel, windowsRunner } from "./runner-policy.js";
import { releaseContract } from "./release-coordinates.js";

export const releaseQualificationWorkflow =
  ".github/workflows/release-qualification.yml";
export const registryWorkflow = ".github/workflows/release-registry.yml";
export const registryJobNames = (matrix) => [
  "admit",
  ...matrix.os.flatMap((os) =>
    matrix.node.map((node) => `registry (${os}, ${node})`),
  ),
  "security",
  "qualified",
];

/** Names belong to the caller and reusable workflows at the same source commit. */
export function releaseQualificationJobNames(
  matrix,
  policy,
  mode = "legacy",
  version,
) {
  assert.ok(matrix, "Release qualification requires a frozen runtime matrix");
  const contract = version === undefined ? undefined : releaseContract(version);
  const coreOnly = contract?.kind === "core-only";
  const wasm = contract?.backend === "wasm";
  if (mode === "reused")
    return [
      "resolve",
      "fresh",
      ...(wasm ? ["wasm-verifiers"] : []),
      "security",
      "distribution",
      "qualified",
    ];
  if (mode === "fresh")
    return [
      "resolve",
      ...(wasm ? ["wasm-verifiers / verifiers"] : []),
      ...releaseQualificationJobNames(matrix, policy)
        .filter(
          (name) =>
            !["security", "distribution"].includes(name) &&
            (!coreOnly || !name.startsWith("native /")),
        )
        .map((name) => `fresh / ${name}`),
      "security",
      "distribution",
      "qualified",
    ];
  assert.equal(mode, "legacy");
  assert.equal(
    coreOnly,
    false,
    "Core-only releases require the versioned qualification workflow",
  );
  const candidates = candidateJobNames(matrix, policy);
  return [
    "resolve",
    "dependencies",
    "native / Validate win32-x64",
    "native / Validate linux-x64",
    ...candidates.map((name) => `product / ${name}`),
    "scans / Validate Actions approval model",
    ...["actions", "javascript-typescript", "python"].map(
      (language) => `scans / Scan ${language}`,
    ),
    "security",
    "distribution",
    "qualified",
  ];
}

export function inactiveQualificationJobs(mode, version) {
  const wasm = releaseContract(version).backend === "wasm";
  if (mode === "reused") return wasm ? ["fresh", "wasm-verifiers"] : ["fresh"];
  return [];
}

/** GitHub retains the separate manual-fixture branch as one inactive job. */
export function verifyReleaseQualificationJob(run, job) {
  assert.equal(job.status, "completed");
  assert.equal(
    job.conclusion,
    "success",
    `Unexpected release gate result: ${job.name}`,
  );
  assert.equal(job.head_sha, run.head_sha);
  assert.equal(job.run_id, run.id);
  assert.equal(job.run_attempt, run.run_attempt);
  assertMatrixJobLabel(job);
}

/** Reject omitted, skipped, duplicate, stale-attempt and wrong-source gate evidence. */
export function verifyReleaseQualificationJobs(run, jobs, release) {
  const mode = qualificationMode(release, jobs);
  if (mode === "reused") verifyPromotion(release, run.head_sha);
  const expected = releaseQualificationJobNames(
    release.qualificationMatrix,
    release.runtimePolicy,
    mode,
    release.version,
  );
  assert.equal(jobs.total_count, expected.length, "Incomplete release gates");
  assert.equal(jobs.jobs.length, expected.length, "Truncated release gates");
  assert.deepEqual(jobs.jobs.map((job) => job.name).sort(), expected.sort());
  for (const job of jobs.jobs) {
    if (inactiveQualificationJobs(mode, release.version).includes(job.name)) {
      assert.equal(job.status, "completed");
      assert.equal(job.conclusion, "skipped");
      assert.equal(job.head_sha, run.head_sha);
      assert.equal(job.run_id, run.id);
      assert.equal(job.run_attempt, run.run_attempt);
      assert.ok(
        !job.steps?.length,
        "Skipped release gate handled no provider effects",
      );
    } else {
      verifyReleaseQualificationJob(run, job);
      if (job.name === "wasm-verifiers / verifiers")
        assert.ok(job.labels.includes(windowsRunner(release.runtimePolicy)));
    }
  }
}

/** Old records retain their original graph; new records distinguish both routes. */
export function qualificationMode(release, jobs) {
  return release.promotion
    ? "reused"
    : jobs.jobs.some(({ name }) => name === "fresh / resolve")
      ? "fresh"
      : "legacy";
}

/** A promotion identifies a later authorization without rewriting the original build. */
export function verifyPromotion(release, releaseCommit) {
  const p = release.promotion;
  assert.equal(p.schemaVersion, 1);
  for (const key of ["buildCommit", "releaseCommit", "tree"])
    assert.match(p[key], /^[a-f0-9]{40}$/u);
  for (const key of ["buildManifestSha256", "proofSha256"])
    assert.match(p[key], /^[a-f0-9]{64}$/u);
  assert.equal(p.buildCommit, release.source.head);
  assert.equal(p.releaseCommit, releaseCommit);
  assert.equal(p.tree, release.source.tree);
  assert.equal(release.source.clean, true);
  assert.equal(p.parents.length, 2);
  for (const parent of p.parents) assert.match(parent, /^[a-f0-9]{40}$/u);
  for (const key of ["run", "attempt", "pullRequest"])
    assert.ok(Number.isSafeInteger(p[key]) && p[key] > 0);
}

/** Signed release tags identify the landed commit, package provenance the build commit. */
export const releaseCommit = (release) =>
  release.promotion?.releaseCommit ?? release.source?.head ?? release.source;
