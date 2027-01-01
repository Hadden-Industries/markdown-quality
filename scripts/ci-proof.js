// SPDX-License-Identifier: AGPL-3.0-only
// Admission structure adapted from Markdown Quality's ci-reuse.js; producing
// attempts follow OwlAPI's authenticated execution-identity correction.
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { nodeSupport } from "./node-matrix.js";
import { validateFrozenMatrix } from "./node-matrix.js";
import {
  sameJobExecution,
  originalExecution,
  readCompletedAttemptInventories,
} from "./github-job-execution.js";
import { acknowledgedArtifactReader } from "./artifact-upload-binding.js";
import { artifactLimits } from "./artifact-policy.js";
import { assertHostedPlatform } from "./ci-host.js";
import { budgets } from "./qualification-budgets.js";
import { consumerReleaseIdentity, validateConsumer } from "./ci-consumer.js";
import { downloadEvidence } from "./download-evidence.js";
import {
  installedLayoutContextBuilder,
  readInstalledLayoutEvidence,
} from "./installed-layout-evidence.js";
import { hash, releaseBytes, verifyArchiveBytes } from "./release-bytes.js";
import { readFrozenCoreInputs } from "./frozen-core-inputs.js";
import {
  releaseContract,
  requiresReleasePerformance,
  requiresCorpusMeasurements,
} from "./release-coordinates.js";
import { retainedArchivePerformance } from "./performance-reuse.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";

export { repository };
export const workflow = ".github/workflows/ci.yml";
export const acceptance = "CI / acceptance";
const qualificationWorkflow = ".github/workflows/qualification.yml";
const referenceProducer = "Product / Reference producer";
const laneProducer = ({ os, node }) => `Product / Qualify ${os} / Node ${node}`;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const sha = (value) =>
  typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const equal = (left, right, message) =>
  assert.ok(isDeepStrictEqual(left, right), message);
export function matrixLanes(matrix) {
  validateFrozenMatrix(matrix, nodeSupport);
  return matrix.os.flatMap((os) => matrix.node.map((node) => ({ os, node })));
}
export function jobNames(matrix, version) {
  return [
    "Candidate policy",
    "Dependencies",
    "Distribution",
    "CodeQL / Validate Actions approval model",
    "CodeQL / Scan actions",
    "CodeQL / Scan javascript-typescript",
    "CodeQL / Scan python",
    referenceProducer,
    ...matrixLanes(matrix).map(laneProducer),
    "Product / Complete runtime qualification",
    ...(releaseContract(version).backend === "wasm"
      ? ["wasm-verifiers / verifiers"]
      : []),
    acceptance,
  ];
}
export function requireResults(needs, version) {
  assert.equal(
    releaseContract(version).kind,
    "core-only",
    "Current CI requires the core-only package",
  );
  equal(
    Object.keys(needs).sort(),
    ["dependencies", "policy", "product", "codeql", "distribution"].sort(),
    "Incomplete mandatory predecessor graph",
  );
  for (const [name, value] of Object.entries(needs))
    assert.equal(
      value.result,
      "success",
      `Unexpected predecessor outcome: ${name}`,
    );
}
function context(ctx) {
  assert.equal(ctx.repository, repository);
  assert.ok(
    positive(ctx.repositoryId) &&
      positive(ctx.runId) &&
      positive(ctx.runAttempt),
  );
  for (const key of ["commit", "tree", "workflow"])
    assert.ok(sha(ctx.snapshot?.[key]));
  assert.equal(ctx.snapshot.commit, ctx.sha);
  assert.ok(
    Array.isArray(ctx.snapshot.parents) && ctx.snapshot.parents.every(sha),
  );
}
function pull(pr, ctx, sameRepository = true) {
  assert.ok(positive(pr.number));
  assert.equal(pr.base.ref, "main");
  for (const side of sameRepository ? ["base", "head"] : ["base"]) {
    assert.equal(pr[side].repo.full_name, repository);
    assert.equal(pr[side].repo.id, ctx.repositoryId);
  }
  assert.ok(positive(pr.head.repo.id));
  assert.match(pr.head.repo.full_name, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u);
  equal(
    ctx.snapshot.parents,
    [pr.base.sha, pr.head.sha],
    "Candidate parents changed",
  );
}
function runIdentity(
  run,
  ctx,
  headRepository = { id: ctx.repositoryId, full_name: repository },
) {
  assert.ok(
    positive(run.id) &&
      positive(run.run_attempt) &&
      run.run_attempt <= artifactLimits.ciAttempts,
  );
  assert.equal(run.repository.full_name, repository);
  assert.equal(run.repository.id, ctx.repositoryId);
  assert.equal(run.head_repository.id, headRepository.id);
  assert.equal(run.head_repository.full_name, headRepository.full_name);
  assert.equal(run.event, "pull_request");
  assert.equal(run.path, workflow);
}
function inventory(value, run, expected, complete = true, registering = false) {
  assert.ok(Array.isArray(value.jobs));
  assert.equal(
    value.total_count,
    value.jobs.length,
    "Incomplete provider job pagination",
  );
  const names = value.jobs.map((job) => job.name);
  assert.equal(new Set(names).size, names.length, "Duplicated source jobs");
  assert.ok(
    names.every((name) => expected.includes(name)),
    "Extra source jobs",
  );
  if (!registering)
    equal(names.sort(), [...expected].sort(), "Missing source jobs");
  for (const job of value.jobs) {
    assert.ok(positive(job.id));
    assert.equal(job.run_id, run.id);
    assert.equal(job.head_sha, run.head_sha);
    if (!complete && job.name === acceptance) continue;
    if (registering && ["queued", "in_progress"].includes(job.status)) {
      assert.equal(job.conclusion, null);
      continue;
    }
    assert.equal(job.status, "completed");
    assert.equal(
      job.conclusion,
      "success",
      `${job.name} has an unexpected provider result`,
    );
  }
  return value.jobs;
}
/** Native needs are already successful; wait only for their API registration. */
async function receiptJobs(run, names, read, sleep) {
  const latestPath = `/actions/runs/${run.id}/jobs?filter=latest&per_page=100`;
  const attemptPath = `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
  const expected = names.length;
  for (let observation = 0; observation < 3; observation++) {
    const latest = inventory(await read(latestPath), run, names, false, true);
    const attempt = inventory(
      await read(attemptPath, { refresh: true, registration: true }),
      run,
      names,
      false,
      true,
    );
    assert.ok(attempt.every((job) => job.run_attempt === run.run_attempt));
    const settled = (jobs) =>
      jobs.length === expected &&
      jobs.every(
        (job) => job.name === acceptance || job.status === "completed",
      );
    if (settled(latest) && settled(attempt)) return latest;
    assert.ok(
      observation < 2,
      "Native job registration did not settle within its observation bound",
    );
    const delayMs = budgets.read / 4;
    console.error(
      JSON.stringify({
        phase: "native-job-registration",
        state: "pending",
        observation: observation + 1,
        latestJobs: latest.length,
        attemptJobs: attempt.length,
        expectedJobs: expected,
        delayMs,
      }),
    );
    await sleep(delayMs);
  }
}
export async function verifyProducingAttempt(job, attempt, run, read) {
  assert.ok(positive(attempt) && attempt <= run.run_attempt);
  const original = await read(
    `/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`,
  );
  assert.equal(original.total_count, original.jobs.length);
  assert.equal(
    new Set(original.jobs.map((value) => value.name)).size,
    original.jobs.length,
  );
  assert.ok(
    original.jobs.every(
      (value) =>
        value.run_id === run.id &&
        value.head_sha === run.head_sha &&
        value.run_attempt === attempt,
    ),
  );
  const first = original.jobs.find((value) => value.name === job.name);
  assert.equal(first?.status, "completed");
  assert.equal(first?.conclusion, "success");
  assert.ok(
    sameJobExecution(first, job),
    "Claimed producer differs from latest authenticated execution",
  );
  if (attempt > 1) {
    const previous = await read(
      `/actions/runs/${run.id}/attempts/${attempt - 1}/jobs?per_page=100`,
    );
    assert.equal(previous.total_count, previous.jobs.length);
    assert.ok(
      previous.jobs.every(
        (value) =>
          value.run_id === run.id &&
          value.head_sha === run.head_sha &&
          value.run_attempt === attempt - 1,
      ),
    );
    const earlier = previous.jobs.find((value) => value.name === job.name);
    assert.ok(
      !earlier ||
        earlier.conclusion === "skipped" ||
        !sameJobExecution(first, earlier),
      "Retained job was relabelled as a new producer",
    );
  }
}
const artifactFields = [
  "id",
  "name",
  "digest",
  "size_in_bytes",
  "workflow_run",
];

function verifyTransport(transport, ctx) {
  assert.ok(positive(transport.id) && positive(transport.size_in_bytes));
  assert.match(transport.digest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(transport.workflow_run.id, ctx.runId);
  assert.equal(transport.workflow_run.repository_id, ctx.repositoryId);
  assert.equal(
    transport.workflow_run.head_repository_id,
    ctx.eventName === "pull_request"
      ? ctx.event.pull_request.head.repo.id
      : ctx.repositoryId,
  );
}

async function readOriginalRelease(records, ctx, read) {
  assert.ok(records.length);
  const input = records[0];
  const scratch = mkdtempSync(
    join(realpathSync(tmpdir()), "markdown-quality-ci-origin-"),
  );
  const archives = join(scratch, "archives");
  const unpack = async (transport, destination) => {
    verifyTransport(transport, ctx);
    await downloadEvidence({
      id: transport.id,
      expectedArtifact: transport,
      destination,
      read,
      runId: ctx.runId,
      repositoryId: ctx.repositoryId,
      headRepositoryId: transport.workflow_run.head_repository_id,
      headSha: transport.workflow_run.head_sha,
    });
  };
  try {
    await unpack(input.transport, archives);
    const manifestBytes = releaseBytes(
      join(archives, "release-manifest.json"),
      1_048_576,
    );
    const manifest = JSON.parse(manifestBytes);
    const release = consumerReleaseIdentity(manifest, hash(manifestBytes));
    assert.equal(
      releaseContract(release.version).kind,
      "core-only",
      "Current proof requires a core-only archive",
    );
    assert.equal(
      release.source,
      ctx.sha,
      "Original archive manifest identifies different source",
    );
    for (const archive of manifest.archives) {
      assert.equal(
        archive.filename,
        archive.package.slice(1).replace("/", "-") +
          "-" +
          archive.version +
          ".tgz",
      );
      verifyArchiveBytes(
        releaseBytes(join(archives, archive.filename), 20_000_000),
        archive,
      );
    }
    const consumer = join(scratch, "consumer");
    await unpack(input.consumerTransport, consumer);
    const {
      release: manifestInput,
      core,
      receipt,
    } = readFrozenCoreInputs(archives, consumer);
    const frozen = { release: manifestInput, core, receipt };
    const missingPerformance =
      releaseContract(release.version).backend === "wasm" &&
      requiresReleasePerformance(release.version) &&
      records.some(
        ({ lane, consumer }) =>
          lane.node === nodeSupport.reference &&
          consumer.performance === undefined,
      );
    const retainedPerformance = missingPerformance
      ? retainedArchivePerformance(archives, release.core).comparison
      : undefined;
    return {
      release,
      lockSha256: receipt.lockSha256,
      retainedPerformance,
      readInstalled: (transport, lane) =>
        readOriginalInstallation(transport, lane, frozen),
    };
  } finally {
    if (realpathSync(scratch) === scratch)
      rmSync(scratch, { recursive: true, force: true });
  }
}

async function readOriginalInstallation(transport, { os, node }, frozen) {
  const directory = mkdtempSync(
    join(realpathSync(tmpdir()), "markdown-quality-ci-installed-"),
  );
  try {
    await downloadEvidence({ ...transport, destination: directory });
    const context = installedLayoutContextBuilder(
      frozen,
      directory,
      `v${node}`,
      os.startsWith("windows") ? "win32-x64" : "linux-x64",
    );
    const observations = new Map(
      ["root", "isolated"].map((layout) => [
        layout,
        readInstalledLayoutEvidence(layout, context),
      ]),
    );
    return (layout) => observations.get(layout);
  } catch (error) {
    if (error.code === "ENOENT" && error.path)
      throw new Error(
        "Missing installed original: " +
          relative(directory, error.path).replaceAll("\\", "/"),
      );
    throw error;
  } finally {
    if (realpathSync(directory) === directory)
      rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyOriginalTransports(
  records,
  executions,
  run,
  read,
  acknowledged,
  { release, lockSha256, retainedPerformance, readInstalled },
) {
  const match = async (job, role, transport) => {
    const execution = executions.find((value) => value.job.name === job);
    assert.ok(execution, "Missing original transport producer: " + job);
    const artifact = await acknowledged({
      execution,
      role,
      workflow: qualificationWorkflow,
      name: new RegExp(
        `^${role.replaceAll(".", "\\.")}-${execution.runAttempt}(?:-recovery-[23])?\\.zip$`,
        "u",
      ),
    });
    equal(
      Object.fromEntries(artifactFields.map((key) => [key, artifact[key]])),
      transport,
      `Transport differs from the native upload acknowledgement: ${role}`,
    );
    return artifact;
  };
  await match(referenceProducer, "qualified-producer", records[0].transport);
  await match(
    referenceProducer,
    "qualified-consumer",
    records[0].consumerTransport,
  );
  for (const record of records) {
    const { os, node } = record.lane;
    const artifact = await match(
      laneProducer(record.lane),
      `installed-${os}-${node}`,
      record.installedTransport,
    );
    const origin = {
      read,
      runId: run.id,
      repositoryId: run.repository.id,
      headRepositoryId: run.head_repository.id,
      headSha: run.head_sha,
    };
    const readInstallation = await readInstalled(
      {
        ...origin,
        id: artifact.id,
        expectedArtifact: artifact,
      },
      record.lane,
    );
    assert.equal(
      typeof readInstallation,
      "function",
      "Missing installed original reader",
    );
    // The full measurement stays in the original job's ZIP, outside the compact proof.
    const validation = {
      source: record.snapshot.commit,
      ...record.lane,
      release,
      lockSha256,
      requireInstalled: true,
      readInstallation,
      host: record.host,
      readRetainedPerformance: () => retainedPerformance,
    };
    if (
      releaseContract(release.version).backend === "first-party" &&
      node === nodeSupport.reference &&
      (requiresCorpusMeasurements(release.version) ||
        record.consumer.performance !== undefined)
    ) {
      const execution = executions.find(
        (item) => item.job.name === laneProducer(record.lane),
      );
      assert.equal(
        execution.runAttempt,
        record.runAttempt,
        "Performance upload belongs to another lane attempt",
      );
      const role = "performance-" + os;
      const upload = await acknowledged({
        execution,
        role,
        name: role,
        workflow: qualificationWorkflow,
      });
      const directory = mkdtempSync(
        join(realpathSync(tmpdir()), "markdown-quality-ci-measurements-"),
      );
      try {
        await downloadEvidence({
          ...origin,
          id: upload.id,
          expectedArtifact: upload,
          destination: directory,
        });
        validateConsumer(record.consumer, {
          ...validation,
          readMeasuredCorpusEvidence: () =>
            releaseBytes(
              join(directory, "qualification.json"),
              64 * 1024 * 1024,
            ),
          readMeasuredCorpusSampleBytes: (name, maximum) =>
            releaseBytes(join(directory, name), maximum),
        });
      } finally {
        if (realpathSync(directory) === directory)
          rmSync(directory, { recursive: true, force: true });
      }
    } else validateConsumer(record.consumer, validation);
  }
}

function lanes(records, ctx, matrix, { release, lockSha256 }) {
  assert.equal(
    records.length,
    matrixLanes(matrix).length,
    "Incomplete consumer receipts",
  );
  return matrixLanes(matrix).map((lane) => {
    const matches = records.filter((value) =>
      isDeepStrictEqual(value.lane, lane),
    );
    assert.equal(matches.length, 1, "Missing or duplicate consumer receipt");
    const record = matches[0];
    assert.equal(record.schemaVersion, 2);
    assert.equal(record.status, "passed");
    assert.equal(record.repositoryId, ctx.repositoryId);
    assert.equal(record.runId, ctx.runId);
    assert.ok(
      positive(record.runAttempt) && record.runAttempt <= ctx.runAttempt,
    );
    equal(
      record.snapshot,
      ctx.snapshot,
      "Consumer ran different source, JSON, policy, generated or native inputs",
    );
    assert.equal(record.host.node, lane.node);
    assert.equal(record.host.npm, nodeSupport.consumerNpm);
    assertHostedPlatform(record.host, lane.os);
    assert.match(record.consumer.archiveSha256, /^[a-f0-9]{64}$/u);
    assert.equal(
      record.consumer.archiveSha256,
      release.manifestSha256,
      "CI archive alias differs from the original manifest",
    );
    if (releaseContract(release.version).backend === "first-party") {
      assert.equal(release.buildSource.tree, ctx.snapshot.tree);
      assert.equal(release.buildSource.head, ctx.sha);
    }
    if (lane.node === nodeSupport.reference)
      for (const evidence of [
        record.consumer.performance,
        record.consumer.corpusCorrectness,
      ])
        if (evidence)
          assert.equal(
            evidence.python,
            record.host.python,
            "Corpus interpreter differs from the recorded lane interpreter",
          );
    verifyTransport(record.transport, ctx);
    assert.match(lockSha256, /^[a-f0-9]{64}$/u);
    verifyTransport(record.consumerTransport, ctx);
    verifyTransport(record.installedTransport, ctx);
    equal(
      record.consumerTransport,
      records[0].consumerTransport,
      "Lanes did not consume the single frozen consumer lock artifact",
    );
    assert.equal(
      record.consumerTransport.workflow_run.head_sha,
      record.transport.workflow_run.head_sha,
    );
    assert.equal(
      record.installedTransport.workflow_run.head_sha,
      record.transport.workflow_run.head_sha,
    );
    if (records[0]) {
      equal(
        record.transport,
        records[0].transport,
        "Lanes did not consume the single frozen producer artifact",
      );
      assert.equal(
        record.consumer.archiveSha256,
        records[0].consumer.archiveSha256,
      );
      assert.equal(record.consumer.version, records[0].consumer.version);
    }
    return record;
  });
}
/** Read each compact lane from the actual successful producer, including copied attempts. */
async function readAcknowledgedLaneRecords({
  run,
  matrix,
  jobs,
  read,
  readRaw,
  acknowledged,
}) {
  const records = [];
  for (const { os, node } of matrixLanes(matrix)) {
    const name = laneProducer({ os, node });
    const job = jobs.find((value) => value.name === name);
    assert.ok(
      job &&
        job.run_attempt === run.run_attempt &&
        job.status === "completed" &&
        job.conclusion === "success",
      "Missing successful native compact-lane producer",
    );
    const execution = await originalExecution(job, run, read);
    const role = `ci-lane-${os}-${node}`;
    const prefix = `${role}-${run.id}-${execution.runAttempt}`;
    const artifact = await acknowledged({
      execution,
      role,
      workflow: qualificationWorkflow,
      name: new RegExp(
        `^${prefix.replaceAll(".", "\\.")}(?:-recovery-[23])?\\.json$`,
        "u",
      ),
      maximum: artifactLimits.proofBytes,
    });
    const observed = await readRaw(artifact, read);
    assert.equal(observed.runAttempt, execution.runAttempt);
    equal(
      observed.lane,
      { os, node },
      "Compact receipt disagrees with its native producer coordinate",
    );
    records.push(observed);
  }
  return records;
}

export async function createReceipt({
  ctx,
  matrix,
  records,
  version: sourceVersion,
  readRaw,
  needs,
  read,
  now = Date.now(),
  sleep = delay,
  readRelease = readOriginalRelease,
}) {
  context(ctx);
  assert.equal(ctx.eventName, "pull_request");
  pull(ctx.event.pull_request, ctx, false);
  const run = await read(`/actions/runs/${ctx.runId}`);
  runIdentity(run, ctx, ctx.event.pull_request.head.repo);
  assert.equal(run.run_attempt, ctx.runAttempt);
  assert.equal(run.head_sha, ctx.event.pull_request.head.sha);
  const provider = readCompletedAttemptInventories(read);
  const acknowledged = acknowledgedArtifactReader(provider, run, {
    now: () => now,
  });
  let registeredJobs;
  let observations = records;
  if (!observations) {
    requireResults(needs, sourceVersion);
    registeredJobs = await receiptJobs(
      run,
      jobNames(matrix, sourceVersion),
      provider,
      sleep,
    );
    observations = await readAcknowledgedLaneRecords({
      run,
      matrix,
      jobs: registeredJobs,
      read: provider,
      readRaw,
      acknowledged,
    });
  }
  const original = await readRelease(observations, ctx, provider);
  const version = original.release.version;
  assert.equal(
    releaseContract(version).kind,
    "core-only",
    "Current receipt requires a core-only archive",
  );
  if (sourceVersion !== undefined)
    assert.equal(
      version,
      sourceVersion,
      "Original archive version differs from the authenticated source",
    );
  requireResults(needs, version);
  const expected = jobNames(matrix, version);
  const executed = lanes(observations, ctx, matrix, original);
  assert.equal(executed[0].transport.workflow_run.head_sha, run.head_sha);
  const jobs =
    registeredJobs ?? (await receiptJobs(run, expected, provider, sleep));
  const executions = [];
  for (const job of jobs.filter(({ name }) => name !== acceptance))
    executions.push(await originalExecution(job, run, provider));
  const producer = executions.find(
    (value) => value.job.name === referenceProducer,
  );
  assert.ok(
    new RegExp(
      `^qualified-producer-${producer.runAttempt}(?:-recovery-[23])?\\.zip$`,
      "u",
    ).test(executed[0].transport.name),
    "Archive name differs from original producing attempt",
  );
  for (const record of executed) {
    const name = laneProducer(record.lane);
    await verifyProducingAttempt(
      jobs.find((value) => value.name === name),
      record.runAttempt,
      run,
      provider,
    );
  }
  await verifyOriginalTransports(
    executed,
    executions,
    run,
    provider,
    acknowledged,
    original,
  );
  return {
    schemaVersion: 2,
    mode: "FULL",
    repository,
    repositoryId: ctx.repositoryId,
    runId: ctx.runId,
    runAttempt: ctx.runAttempt,
    pullRequest: ctx.event.number,
    recordedAt: new Date(now).toISOString(),
    snapshot: ctx.snapshot,
    matrix,
    jobs: expected,
    lanes: executed,
    executions,
  };
}
export async function selectProof({ ctx, read, now = Date.now() }) {
  context(ctx);
  assert.equal(ctx.eventName, "push");
  assert.equal(ctx.event.ref, "refs/heads/main");
  assert.equal(ctx.event.after, ctx.sha);
  assert.equal(ctx.event.repository.id, ctx.repositoryId);
  assert.equal(ctx.event.repository.full_name, repository);
  assert.equal(ctx.event.repository.default_branch, "main");
  for (const flag of ["forced", "created", "deleted"])
    assert.equal(ctx.event[flag], false);
  assert.equal(ctx.snapshot.parents.length, 2);
  assert.equal(ctx.snapshot.parents[0], ctx.event.before);
  const candidates = await read(`/commits/${ctx.sha}/pulls?per_page=100`);
  assert.ok(Array.isArray(candidates) && candidates.length < 100);
  // API 2026-03-10 omits merge_commit_sha. Like OwlAPI, bind the exact
  // commit's associated merged PR to both Git parents and repository IDs.
  const matching = candidates.filter(
    (pr) =>
      pr.merged_at &&
      pr.state === "closed" &&
      pr.base?.ref === "main" &&
      pr.base.sha === ctx.snapshot.parents[0] &&
      pr.head?.sha === ctx.snapshot.parents[1] &&
      [pr.base, pr.head].every(
        (side) =>
          side.repo?.id === ctx.repositoryId &&
          side.repo.full_name === repository,
      ),
  );
  assert.equal(matching.length, 1, "No unique ordinary merged PR");
  const pr = await read(`/pulls/${matching[0].number}`);
  pull(pr, ctx);
  assert.equal(pr.number, matching[0].number);
  assert.equal(pr.state, "closed");
  assert.ok(pr.merged_at);
  assert.equal(pr.merged, true);
  const runs = await read(
    `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=100`,
  );
  assert.equal(runs.total_count, runs.workflow_runs.length);
  assert.ok(runs.total_count > 0 && runs.total_count < 100);
  const run = [...runs.workflow_runs].sort((a, b) => b.id - a.id)[0];
  runIdentity(run, ctx);
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "success");
  assert.equal(run.head_sha, pr.head.sha);
  const current = await read(
    `/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  assert.equal(current.total_count, current.jobs.length);
  const matches = current.jobs.filter(({ name }) => name === acceptance);
  assert.equal(
    matches.length,
    1,
    "Missing or ambiguous compact-proof producer",
  );
  const [job] = matches;
  assert.equal(job.run_attempt, run.run_attempt);
  assert.equal(job.status, "completed");
  assert.equal(job.conclusion, "success");
  const execution = await originalExecution(job, run, read);
  const name = new RegExp(
    `^ci-proof-${run.id}-${execution.runAttempt}(?:-recovery-[23])?\\.json$`,
    "u",
  );
  const artifact = await acknowledgedArtifactReader(read, run, {
    now: () => now,
  })({
    execution,
    role: "ci-proof",
    workflow,
    name,
    maximum: artifactLimits.proofBytes,
  });
  return { pr, run, artifact, proofAttempt: execution.runAttempt };
}
export async function verifyProof({
  ctx,
  matrix,
  hosts,
  selection,
  receipt,
  expectedVersion,
  read,
  now = Date.now(),
  readRelease = readOriginalRelease,
}) {
  context(ctx);
  const readAttempt = readCompletedAttemptInventories(read);
  const selected = await selectProof({ ctx, read: readAttempt, now });
  equal(selected, selection, "Provider selection changed during admission");
  const { run, pr } = selected;
  assert.equal(receipt.schemaVersion, 2);
  assert.equal(receipt.mode, "FULL");
  const { proofAttempt } = selected;
  assert.ok(
    Number.isFinite(Date.parse(receipt.recordedAt)),
    "Invalid receipt diagnostic timestamp",
  );
  for (const [key, value] of Object.entries({
    repository,
    repositoryId: ctx.repositoryId,
    runId: run.id,
    runAttempt: proofAttempt,
    pullRequest: pr.number,
  }))
    assert.equal(receipt[key], value);
  equal(receipt.matrix, matrix, "Resolved runtime inputs changed");
  equal(
    { ...receipt.snapshot, commit: ctx.sha },
    ctx.snapshot,
    "Source tree, parents or workflow changed",
  );
  const tested = await read(`/git/commits/${receipt.snapshot.commit}`);
  assert.equal(tested.sha, receipt.snapshot.commit);
  assert.equal(tested.tree.sha, ctx.snapshot.tree);
  equal(
    tested.parents.map((value) => value.sha),
    ctx.snapshot.parents,
  );
  const proofContext = {
    ...ctx,
    sha: receipt.snapshot.commit,
    snapshot: receipt.snapshot,
    runId: run.id,
    runAttempt: proofAttempt,
  };
  const original = await readRelease(receipt.lanes, proofContext, read);
  const version = original.release.version;
  assert.equal(
    releaseContract(version).kind,
    "core-only",
    "Current proof requires a core-only archive",
  );
  if (expectedVersion !== undefined) assert.equal(version, expectedVersion);
  const expected = jobNames(matrix, version);
  equal(
    receipt.jobs,
    expected,
    "Receipt job inventory differs from the original release version",
  );
  const records = lanes(receipt.lanes, proofContext, matrix, original);
  const jobs = inventory(
    await read(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`),
    run,
    expected,
  );
  // Completed attempt inventories are shared by all jobs in this admission.
  // Mutable run and artifact observations below still use fresh native reads.
  assert.ok(Array.isArray(receipt.executions));
  equal(
    receipt.executions.map((value) => value.job.name).sort(),
    expected.filter((name) => name !== acceptance).sort(),
    "Incomplete original execution inventory",
  );
  for (const execution of receipt.executions) {
    const latest = jobs.find((job) => job.name === execution.job.name);
    assert.ok(
      sameJobExecution(execution.job, latest),
      "Original execution changed",
    );
    await verifyProducingAttempt(
      latest,
      execution.runAttempt,
      run,
      readAttempt,
    );
  }
  await verifyOriginalTransports(
    records,
    receipt.executions,
    run,
    readAttempt,
    acknowledgedArtifactReader(readAttempt, run, { now: () => now }),
    original,
  );
  assert.equal(hosts.length, matrix.os.length);
  for (const lane of matrix.os) {
    const matches = hosts.filter((host) => host.lane === lane);
    assert.equal(
      matches.length,
      1,
      "Missing or duplicate hosted platform probe",
    );
    assertHostedPlatform(matches[0], lane);
    for (const original of records.filter((record) => record.lane.os === lane))
      assert.equal(
        matches[0].python,
        original.host.python,
        "Python runtime changed",
      );
  }
  // Each original lane already met the same platform/runtime contract above.
  // A newly allocated observer need not share its incidental image build.
  for (const record of records) {
    await verifyProducingAttempt(
      jobs.find((job) => job.name === laneProducer(record.lane)),
      record.runAttempt,
      run,
      readAttempt,
    );
  }
  const final = await read(`/actions/runs/${run.id}`);
  assert.equal(final.run_attempt, run.run_attempt);
  assert.equal(final.conclusion, "success");
  const artifact = await read(`/actions/artifacts/${selection.artifact.id}`);
  assert.equal(artifact.expired, false);
  assert.equal(artifact.digest, selection.artifact.digest);
  assert.equal(artifact.name, selection.artifact.name);
  return {
    mode: "REUSED",
    sourceRun: run.id,
    sourceAttempt: proofAttempt,
    sourceCommit: receipt.snapshot.commit,
    json: "REUSED",
    artifactId: selection.artifact.id,
    artifactDigest: selection.artifact.digest,
  };
}
