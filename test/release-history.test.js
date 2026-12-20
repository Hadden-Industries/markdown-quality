// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { releaseFixture } from "./release-fixture.js";
import { stagedUpload } from "./publication-history-fixture.js";
import { reviewedChannelStagingSteps } from "../scripts/publication-steps.js";
import { releaseQualificationWorkflow } from "../scripts/release-qualification.js";
import { native } from "../scripts/commands.js";
import { archiveDigests, hash } from "../scripts/release-bytes.js";
import { rollbackRelease } from "../scripts/release-identity.js";
import { stageReleaseArchive } from "../scripts/stage-release-package.js";
import {
  encodeHistoryCheckpoint,
  decodeHistoryCheckpoint,
} from "../scripts/release-history-format.js";
import {
  readWriterIntents,
  writerWorkflowIds,
  readScopedWriterRuns,
} from "../scripts/release-writer-inventory.js";
import {
  verifySignedCheckpoint,
  mergeWriterHistory,
  verifyActiveOperations,
  collectWriterHistory,
  verifyStageArtifact,
  admitPriorReleaseEffects,
  authorizePromotionRetry,
  recoveryLineage,
  writerNeverRequested,
  checkpointTargets,
  admitRetiredQualification,
  latestPublicationWriteAt,
} from "../scripts/release-history.js";
import {
  retainedArtifact,
  restoreRetainedFiles,
  verifyRetainedFiles,
  assertRetainedArtifactIdentity,
  authenticateArtifact,
  retainedFileBytes,
  retainPublicationSnapshot,
} from "../scripts/release-retained-artifacts.js";
import {
  archiveRequestArgs,
  createEffectJournal,
  verifyArchiveUploadMembership,
  verifySettlementObservation,
} from "../scripts/release-effects.js";
import { planPublicationOrigins } from "../scripts/publication-origins.js";
import {
  readStageInventory,
  verifyNoPendingStages,
  verifyStageGuards,
} from "../scripts/release-stage-guards.js";
import { writerReviewFixture, stageInventory } from "./release-fixture.js";
import { consumer } from "./helpers.js";
import { verifyRecoveryAttribution } from "../scripts/release-history.js";
import {
  releaseContract,
  releasePackages,
} from "../scripts/release-coordinates.js";
import {
  readPublicationHistory,
  verifyPublicationHistory,
} from "../scripts/publication-history.js";
import {
  retainedCheckpointTarget,
  retainedQualificationFiles,
  prepareReleaseHistory,
} from "../scripts/prepare-release-history.js";

const priorSource = "4".repeat(40);
const currentSource = "e".repeat(40);
const absentSource = "3".repeat(40);
const operationSha = "c".repeat(64);

function currentHistoryFixture() {
  const repository = {
    id: 21,
    full_name: "Hadden-Industries/markdown-quality",
  };
  const makeRun = (workflow, id, number, head_sha, status = "completed") => ({
    id,
    run_number: number,
    run_attempt: 1,
    workflow_id: writerWorkflowIds[workflow],
    repository,
    head_repository: repository,
    head_sha,
    head_branch: "main",
    path: ".github/workflows/" + workflow + ".yml",
    event: "workflow_dispatch",
    status,
    conclusion: status === "completed" ? "success" : null,
    created_at: "2026-12-03T11:00:00Z",
  });
  const current = makeRun("publish", 108, 27, currentSource, "in_progress");
  const prior = makeRun("publish", 105, 25, priorSource);
  const runs = [current, prior, makeRun("github-release", 106, 6, priorSource)];
  const calls = [],
    annotations = new Map(),
    refs = [];
  const reserve = (
    version,
    run,
    prefix,
    source = run.head_sha,
    decision = operationSha,
  ) => {
    const workflow = run.path.split("/").at(-1).slice(0, -4);
    const tag =
      "release-history-intent-" +
      version +
      "_" +
      workflow +
      "-" +
      run.run_number +
      "-1-" +
      decision;
    const sha = prefix.repeat(40);
    annotations.set(sha, { sha, tag, object: { type: "commit", sha: source } });
    refs.push({ ref: "refs/tags/" + tag, object: { sha, type: "tag" } });
  };
  reserve("4.1.0", current, "a");
  reserve("4.0.0", prior, "b");
  const routes = new Map([
    ["actions/runs/108", current],
    [
      "actions/runs/108/attempts/1/jobs?per_page=100",
      { jobs: [], total_count: 0 },
    ],
  ]);
  const gh = (args) => {
    const route = args[1].slice(("repos/" + repository.full_name + "/").length);
    calls.push(route);
    const query = new URL("https://fixture.invalid/" + route);
    if (query.pathname === "/actions/runs") {
      const expected = query.searchParams;
      const matches = runs.filter((run) =>
        expected.has("head_sha")
          ? run.head_sha === expected.get("head_sha")
          : run.head_branch === expected.get("branch") &&
            run.status === expected.get("status"),
      );
      return JSON.stringify([
        { total_count: matches.length, workflow_runs: matches },
      ]);
    }
    if (route.startsWith("git/matching-refs/")) {
      const prefix = route.slice("git/matching-refs/".length).split("?")[0];
      assert.match(
        prefix,
        /^tags\/release-history-intent-4\.(1\.0_|0\.0_(publish|github-release)-\d+-)/u,
      );
      return JSON.stringify([
        refs.filter(({ ref }) => ref.startsWith("refs/" + prefix)),
      ]);
    }
    const annotation = annotations.get(route.slice("git/tags/".length));
    if (route.startsWith("git/tags/") && annotation)
      return JSON.stringify(annotation);
    assert.ok(
      routes.has(route),
      "Unavailable historical job, approval or artifact requested: " + route,
    );
    const value = routes.get(route);
    if (value instanceof Error) throw value;
    return JSON.stringify(value);
  };
  const command = (exe, args) => {
    assert.equal(exe, "git");
    assert.equal(args[0], "--no-replace-objects");
    if (args[1] === "rev-list")
      return [currentSource, priorSource, absentSource].join("\n");
    assert.equal(args[1], "show");
    return JSON.stringify({
      version: new Map([
        [currentSource, "4.1.0"],
        [priorSource, "4.0.0"],
        [absentSource, "3.0.4"],
      ]).get(args[2].split(":")[0]),
    });
  };
  const env = {
    GITHUB_SHA: currentSource,
    GITHUB_RUN_ID: "108",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_NUMBER: "27",
    OPERATION_SHA: operationSha,
    GITHUB_WORKFLOW_REF:
      repository.full_name + "/.github/workflows/publish.yml@refs/heads/main",
  };
  const verified = [];
  const options = {
    env,
    gh,
    command,
    verifyIntent: ({ object }) => verified.push(object.sha),
  };
  const qualify = (operation = {}, details = {}) =>
    admitPriorReleaseEffects(
      {
        operation: "stage",
        operationId: "current-stage",
        version: "4.1.0",
        ...operation,
      },
      {
        env,
        gh,
        ...details,
        collectHistory: (input) =>
          collectWriterHistory({ ...options, ...input, ...details.collection }),
      },
    );
  return {
    current,
    prior,
    runs,
    calls,
    env,
    options,
    routes,
    reserve,
    annotations,
    makeRun,
    qualify,
    verified,
  };
}

test("fresh 4.1 admission uses present 4.0 public state and never looks up an earlier completed writer", async (t) => {
  const f = currentHistoryFixture();
  assert.deepEqual((await f.qualify()).writers, []);
  assert.deepEqual(f.verified, [currentSource]);
  assert.deepEqual(
    (
      await readPublicationHistory("108", f.options.gh, undefined, f.options)
    ).map(({ run }) => run.id),
    [108],
  );
  assert.ok(
    !f.calls.some(
      (route) =>
        route.includes("4.0.0") ||
        /actions\/runs\/(101|105|106)(?:\/|$)/u.test(route),
    ),
  );
  const pkg = releasePackages.at(-1);
  const captured = stageInventory();
  captured.packages = { [pkg]: captured.packages[pkg] };
  const prior = {
    id: 14,
    tag_name: "v4.0.0",
    immutable: true,
    draft: false,
    prerelease: false,
  };
  const review = {
    stageInventory: captured,
    guards: {
      githubLatest: prior.id,
      selectedLabels: { [pkg]: "4.0.0" },
      defaults: { [pkg]: "4.0.0" },
    },
  };
  const archive = { name: "core", package: pkg };
  const checkPublic = (latest = "4.0.0") =>
    verifyStageGuards(
      review,
      { version: "4.1.0", archives: [archive] },
      archive,
      {
        run: "108",
        records: [{ package: pkg, state: "planned" }],
        decision: { channel: "latest" },
      },
      consumer(t),
      { tags: () => ({ latest }), gh: () => JSON.stringify(prior) },
    );
  checkPublic();
  assert.throws(() => checkPublic("4.0.1"), /Unexpected latest/u);
  const pending = Buffer.from(
    JSON.stringify([
      {
        id: "prior-private-stage",
        packageName: pkg,
        version: "4.0.0",
        status: "pending",
      },
    ]),
  );
  captured.packages[pkg] = { responseBytes: pending, sha256: hash(pending) };
  assert.throws(
    () => verifyNoPendingStages(captured, { version: "4.1.0" }),
    /Another npm stage can still move/u,
  );
});

test("current reservations cannot disappear or authorize an unrelated controller", async () => {
  const f = currentHistoryFixture();
  const missing = f.makeRun("publish", 109, 26, currentSource);
  f.reserve("4.1.0", missing, "d");
  await assert.rejects(f.qualify(), /Expected release run is missing/u);
  const proof = {
    writers: [],
    writerAttempts: [{ run: missing, inventory: { total_count: 0, jobs: [] } }],
  };
  assert.deepEqual((await f.qualify({}, { checkpoints: [proof] })).writers, []);
  const mismatched = currentHistoryFixture();
  mismatched.reserve("4.1.0", missing, "d", priorSource);
  await assert.rejects(mismatched.qualify(), /another controller version/u);
});

test("an earlier controller cannot have a live writer and current uncertain writes remain pending", async () => {
  const f = currentHistoryFixture();
  f.prior.status = "waiting";
  await assert.rejects(
    f.qualify(),
    /Another release operation can still execute/u,
  );
  f.prior.status = "completed";
  const run = f.makeRun("publish", 109, 26, currentSource);
  run.conclusion = "failure";
  f.runs.push(run);
  f.routes.set("actions/runs/109/attempts/1", run);
  f.routes.set("actions/runs/109/attempts/1/jobs?per_page=100", {
    total_count: 1,
    jobs: [
      {
        id: 209,
        name: "stage",
        run_id: 109,
        run_attempt: 1,
        head_sha: currentSource,
        runner_id: 9,
        started_at: run.created_at,
        completed_at: "2026-12-03T11:01:00Z",
        status: "completed",
        conclusion: "failure",
        steps: [
          {
            name: "Stage core-only archive under reviewed channel",
            status: "completed",
            conclusion: "failure",
          },
        ],
      },
    ],
  });
  f.routes.set("actions/runs/109/artifacts?per_page=100", [{ artifacts: [] }]);
  await assert.rejects(f.qualify(), /Original writer evidence expired/u);
});

test("a current recovery can reopen just its exact earlier signed reservation", () => {
  const f = currentHistoryFixture();
  f.routes.set("actions/runs/105", f.prior);
  const observe = () =>
    readScopedWriterRuns(f.env, { ...f.options, retainedRuns: ["105"] });
  const observed = observe();
  assert.deepEqual(
    observed.runs.get("publish").map(({ id }) => id),
    [108, 105],
  );
  assert.deepEqual(f.verified, [currentSource, priorSource]);
  assert.ok(
    f.calls.includes(
      "git/matching-refs/tags/release-history-intent-4.0.0_publish-25-?per_page=100",
    ),
  );
  const absent = currentHistoryFixture();
  absent.routes.set("actions/runs/105", { ...f.prior, run_number: 24 });
  assert.throws(
    () =>
      readScopedWriterRuns(absent.env, {
        ...absent.options,
        retainedRuns: ["105"],
      }),
    /Missing protected reservation/u,
  );
});

test("publication preflight reopens an expired named attempt from complete retained evidence", async () => {
  const f = currentHistoryFixture();
  f.prior.conclusion = "failure";
  const request = "actions/runs/105";
  f.routes.set(
    request,
    Object.assign(new Error("Original attempt expired"), { httpStatus: 404 }),
  );
  const retainedRuns = ["105"];
  const observe = (checkpoints) =>
    readPublicationHistory("108", f.options.gh, undefined, {
      ...f.options,
      retainedRuns,
      checkpoints,
    });
  await assert.rejects(observe([]), /Missing current retained writer/u);
  const proof = {
    writerAttempts: [{ run: f.prior, inventory: { total_count: 0, jobs: [] } }],
  };
  assert.deepEqual(
    (await observe([proof])).map(({ run }) => run.id),
    [108, 105],
  );
  const overlap = structuredClone(proof);
  overlap.writerAttempts[0].run.display_title = "Renamed retained run";
  const recovered = await observe([proof, overlap]);
  assert.deepEqual(
    recovered.map(({ run }) => run.id),
    [108, 105],
  );
  assert.equal(recovered[1].attempts.length, 1);
  overlap.writerAttempts[0].run.conclusion = "success";
  await assert.rejects(observe([proof, overlap]), /Conflicting/u);
  f.routes.set(
    request,
    Object.assign(new Error("Forbidden original"), { httpStatus: 403 }),
  );
  await assert.rejects(observe([proof]), /Forbidden original/u);
});

test("the signed consumed-slot note clears only the earlier completed off-main run", async () => {
  const f = currentHistoryFixture();
  const consumed = f.makeRun("publish", 109, 26, absentSource);
  consumed.head_branch = "topic";
  f.reserve("4.1.0", consumed, "d", currentSource);
  f.routes.set("actions/runs/109", consumed);
  await assert.rejects(f.qualify(), /Expected release run is missing/u);

  f.annotations.get("a".repeat(40)).verification = {
    payload: "Original signed reservation\n\nConsumed release run: 109\n",
  };
  assert.deepEqual((await f.qualify()).writers, []);
  assert.ok(f.calls.includes("actions/runs/109"));
  assert.ok(!f.calls.some((route) => route.includes("/109/")));
  assert.ok(
    !f.calls.some((route) =>
      /actions\/runs\/(101|105|106)(?:\/|$)/u.test(route),
    ),
  );
  const archive = f.makeRun("publish", 110, 28, currentSource);
  f.runs.push(archive);
  f.reserve("4.1.0", archive, "b");
  f.routes.set("actions/runs/110", archive);
  f.routes.set("actions/runs/110/attempts/1", archive);
  f.routes.set("actions/runs/110/attempts/1/jobs?per_page=100", {
    jobs: [],
    total_count: 0,
  });
  f.routes.set("actions/runs/110/artifacts?per_page=100", [{ artifacts: [] }]);
  const exported = await collectWriterHistory({
    ...f.options,
    env: {
      ...f.env,
      GITHUB_WORKFLOW_REF: `${archive.repository.full_name}/.github/workflows/release-history.yml@refs/heads/main`,
    },
    only: { run: "110", attempt: "1" },
  });
  assert.deepEqual(exported.nonWriterRuns, [consumed]);
  assert.deepEqual(exported.currentWriter, {
    run: "110",
    attempt: "1",
    controller: currentSource,
    version: "4.1.0",
    decisions: {},
  });
  f.routes.set("actions/runs/105", f.prior);
  await assert.rejects(
    collectWriterHistory({ ...f.options, only: { run: "105", attempt: "1" } }),
    /Hosted export requires the current writer version/u,
  );
  assert.ok(!f.calls.some((route) => route.includes("4.0.0_publish")));
  const route = "actions/runs/109";
  const expired = Object.assign(new Error("Named consumed run expired"), {
    httpStatus: 404,
  });
  f.routes.set(route, expired);
  const proof = (nonWriter) => [{ writers: [], nonWriterRuns: [nonWriter] }];
  const observe = (checkpoints) => f.qualify({}, { checkpoints });
  await assert.rejects(
    observe(proof({ ...consumed, id: 111 })),
    /Missing exact retained consumed reservation run/u,
  );
  await assert.rejects(
    observe(proof({ ...consumed, status: "in_progress" })),
    /earlier completed non-writer/u,
  );
  assert.deepEqual((await observe(proof(consumed))).writers, []);
  const latest = { ...consumed, run_attempt: 2, conclusion: "failure" };
  const recoverConsumed = (retained) =>
    readScopedWriterRuns(f.env, {
      ...f.options,
      retainedNonWriterRuns: () => retained,
    })
      .runs.get("publish")
      .find(({ id }) => id === consumed.id);
  for (const retained of [
    [consumed, latest],
    [latest, consumed],
  ])
    assert.deepEqual(recoverConsumed(retained), latest);
  assert.throws(
    () => recoverConsumed([latest, { ...latest, conclusion: "success" }]),
    /Conflicting non-writer run outcomes/u,
  );
  assert.throws(
    () => recoverConsumed([consumed, { ...latest, status: "in_progress" }]),
    /earlier completed non-writer/u,
  );
  f.routes.set(route, latest);
  const exportHistory = (retained) =>
    collectWriterHistory({
      ...f.options,
      only: { run: "110", attempt: "1" },
      checkpoints: proof(retained),
    });
  assert.deepEqual((await exportHistory(consumed)).nonWriterRuns, [
    consumed,
    latest,
  ]);
  await assert.rejects(
    exportHistory({ ...latest, conclusion: "success" }),
    /Conflicting non-writer run outcomes/u,
  );
  f.routes.set(route, expired);
  const publication = (nonWriter) =>
    readPublicationHistory("108", f.options.gh, undefined, {
      ...f.options,
      checkpoints: proof(nonWriter),
    });
  await assert.rejects(
    publication({ ...consumed, id: 111 }),
    /Missing exact retained consumed reservation run/u,
  );
  assert.deepEqual(
    (await publication(consumed)).map(({ run }) => run.id),
    [108, 110],
  );
  f.routes.set(
    route,
    Object.assign(new Error("Named consumed run forbidden"), {
      httpStatus: 403,
    }),
  );
  await assert.rejects(
    observe(proof(consumed)),
    /Named consumed run forbidden/u,
  );
  f.routes.set(route, consumed);
  consumed.head_branch = "main";
  await assert.rejects(f.qualify(), /earlier completed non-writer/u);
});

function originalStage(t, run, version, candidateRun = "1") {
  const archiveBytes = Buffer.from("The original core target.");
  const root = consumer(t, { "core.tgz": archiveBytes });
  const archive = {
    name: "core",
    package: releasePackages.at(-1),
    version,
    ...archiveDigests(archiveBytes),
  };
  const manifest = {
    schemaVersion: releaseContract(version).manifestSchemaVersion,
    version,
    source: { head: run.head_sha, clean: true },
    archives: [archive],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const manifestSha = hash(manifestBytes);
  const approval = writerReviewFixture(manifest, manifestSha, {
    controller: run.head_sha,
    candidate: { run: candidateRun, attempt: "1" },
    channel: "latest",
    operationId: "prior-stage",
  });
  const review = Buffer.from(JSON.stringify(approval));
  const decision = {
    channel: "latest",
    reviewSha256: hash(review),
    operationId: "prior-stage",
  };
  const origins = Buffer.from(
    JSON.stringify(
      planPublicationOrigins({
        release: manifest,
        manifestSha,
        candidateRun,
        context: {
          phase: "core-only",
          head: run.head_sha,
          publicationRun: String(run.id),
          publicationAttempt: "1",
          decision,
        },
      }),
    ),
  );
  const [origin] = JSON.parse(origins).records;
  let requests = 0;
  stageReleaseArchive({
    archive,
    path: join(root, "core.tgz"),
    origin,
    decision,
    journalDirectory: join(root, "journal"),
    command: () => {
      requests++;
      return JSON.stringify({
        [archive.package]: {
          name: archive.package,
          version,
          integrity: archive.integrity,
          stageId: "native-prior-stage",
        },
      });
    },
  });
  const job = {
    id: run.id + 100,
    name: "stage",
    run_id: run.id,
    run_attempt: 1,
    head_sha: run.head_sha,
    runner_id: 8,
    started_at: run.created_at,
    completed_at: new Date().toISOString(),
    status: "completed",
    conclusion: "success",
    steps: [
      {
        name: "Stage core-only archive under reviewed channel",
        status: "completed",
        conclusion: "success",
      },
    ],
  };
  const inventory = { total_count: 1, jobs: [job] };
  const raw = {
    "frozen-release/release-manifest.json": manifestBytes,
    "frozen-release/publication-origins.json": origins,
    "provider/release-review.json": review,
    "provider/run.json": Buffer.from(
      JSON.stringify({
        id: Number(candidateRun),
        run_attempt: 1,
        repository: run.repository,
        head_repository: run.head_repository,
        head_branch: "main",
        path: releaseQualificationWorkflow,
        event: "workflow_dispatch",
        head_sha: manifest.source.head,
        status: "completed",
        conclusion: "success",
      }),
    ),
    "staging-journal/core.jsonl": readFileSync(
      join(root, "journal", "core.jsonl"),
    ),
  };
  return {
    entry: {
      run,
      attempt: 1,
      job,
      inventory,
      artifact: {
        id: 29,
        name: "publication-source-and-manifest-1",
        digest: "sha256:" + hash(raw["staging-journal/core.jsonl"]),
      },
      files: Object.fromEntries(
        Object.entries(raw).map(([name, bytes]) => [
          name,
          { sha256: hash(bytes), base64: bytes.toString("base64") },
        ]),
      ),
    },
    manifest,
    origin,
    requests: () => requests,
    download: ({ destination }, { skipCore = false, members = raw } = {}) => {
      for (const [name, bytes] of Object.entries(members)) {
        if (skipCore && name === "staging-journal/core.jsonl") continue;
        const path = join(destination, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      }
    },
  };
}

test("native staging binds each executed companion to its own planned origin", async (t) => {
  const fixture = releaseFixture(t, true, "latest", "3.0.3");
  const read = (name) => readFileSync(join(fixture.input, name));
  const manifest = read("release-manifest.json");
  const review = read("release-review.json");
  const origin = {
    ...JSON.parse(read("publication-origins.json")),
    schemaVersion: 2,
    run: "11",
    attempt: "1",
    controlSource: fixture.qualified.source,
    recovery: null,
  };
  const job = {
    name: "stage",
    run_id: 11,
    run_attempt: 1,
    head_sha: origin.controlSource,
    status: "completed",
    conclusion: "success",
    steps: reviewedChannelStagingSteps.map((name, index) => ({
      name,
      status: "completed",
      conclusion: index === 2 ? "skipped" : "success",
    })),
  };
  const journals = Object.fromEntries(
    ["win32-x64", "linux-x64"].map((name) => [
      name,
      read("stage-" + name + ".jsonl"),
    ]),
  );
  const { run, jobs } = structuredClone(fixture.candidate.data);
  run.repository.id = 21;
  run.head_repository = { ...run.repository };
  jobs.jobs.forEach((job, index) => {
    job.id = 1000 + index;
  });
  const asBytes = (value) =>
    value === undefined ? undefined : Buffer.from(JSON.stringify(value));
  const verify = (map, approval = review, provider = run, inventory = jobs) =>
    verifyStageArtifact(
      job,
      manifest,
      asBytes(map),
      undefined,
      approval,
      asBytes(provider),
      asBytes(inventory),
      journals,
    );
  const recovery = {
    ...origin,
    recovery: { run: "9", attempt: "1", originsSha256: hash("prior map") },
  };
  for (const map of [origin, recovery]) {
    const result = verify(map);
    assert.equal(result.effect, "companion");
    assert.equal(result.decision, undefined);
    assert.deepEqual(
      result.members.map(({ name, attempted }) => [name, attempted]),
      [
        ["win32-x64", true],
        ["linux-x64", true],
        ["core", false],
      ],
    );
  }
  for (const [index, name] of ["win32-x64", "linux-x64"].entries())
    await t.test(
      name + " cannot borrow its producer from the prior operation",
      () => {
        const changed = structuredClone(recovery);
        Object.assign(changed.records[index], {
          state: "retained",
          run: "9",
          reviewSha256: hash("prior decision"),
        });
        assert.throws(() => verify(changed), /staging producer/u);
      },
    );
  await t.test("the candidate must come from the expected repository", () => {
    assert.throws(
      () =>
        verify(origin, review, {
          ...run,
          head_repository: { ...run.head_repository, id: 22 },
        }),
      /head repository/iu,
    );
  });
  await t.test(
    "each qualification job must have an independent provider ID",
    () => {
      const changed = structuredClone(jobs);
      changed.jobs[1].id = changed.jobs[0].id;
      assert.throws(
        () => verify(origin, review, run, changed),
        /duplicate qualification job ID/iu,
      );
    },
  );
  await t.test(
    "consistent jobs alone permit historical inspection without owner approval",
    () => {
      const inspect = (inventory) =>
        verifyStageArtifact(
          job,
          manifest,
          asBytes(origin),
          undefined,
          undefined,
          undefined,
          asBytes(inventory),
          journals,
        );
      const result = inspect(jobs);
      assert.equal(result.effect, "companion");
      assert.equal(result.decision, undefined);
      const changed = structuredClone(jobs);
      changed.jobs.at(-1).run_attempt = 2;
      assert.throws(() => inspect(changed), /job attempt/iu);
    },
  );
});

test("only attempted stages advance the owner inventory freshness boundary", async (t) => {
  const f = currentHistoryFixture();
  const at = Date.now();
  const timestamp = (seconds) => new Date(at + seconds * 1000).toISOString();
  const old = originalStage(
    t,
    {
      ...f.makeRun("publish", 109, 26, currentSource),
      updated_at: timestamp(-60),
    },
    "4.1.0",
  );
  const [archive] = old.manifest.archives;
  const captured = stageInventory();
  captured.checkedAt = timestamp(-30);
  captured.packages = { [archive.package]: captured.packages[archive.package] };
  const review = {
    stageInventory: captured,
    channel: "latest",
    guards: {
      githubLatest: 99,
      defaults: { [archive.package]: "4.0.0" },
      selectedLabels: { [archive.package]: "4.0.0" },
    },
  };
  const journals = consumer(t);
  const admit = (...writers) =>
    admitPriorReleaseEffects(
      { operation: "stage", version: "4.1.0", operationId: "next-stage" },
      {
        env: f.env,
        checkpoints: [],
        collectHistory: async () => ({
          writers,
          missing: [],
          writerAttempts: writers.map(({ run, inventory }) => ({
            run,
            inventory,
          })),
        }),
      },
    );
  const guard = ({ latestStageWriteAt }) =>
    verifyStageGuards(
      review,
      old.manifest,
      archive,
      { run: "108", records: [{ package: archive.package, state: "planned" }] },
      journals,
      {
        latestStageWriteAt,
        tags: () => ({ latest: "4.0.0" }),
        gh: () => JSON.stringify({ id: 99 }),
        command: assert.fail,
      },
    );
  const real = await admit(old.entry);
  assert.equal(real.latestStageWriteAt, old.entry.run.updated_at);
  guard(real);
  const newer = structuredClone(old.entry);
  newer.run.updated_at = timestamp(-10);
  const recent = await admit(newer);
  assert.equal(recent.latestStageWriteAt, newer.run.updated_at);
  assert.throws(() => guard(recent), /after the last publication/u);
  const nativeStage = releaseFixture(t, true, "latest", "3.0.3");
  for (const conclusion of ["skipped", "cancelled"]) {
    const run = f.makeRun("publish", 11, 25, nativeStage.qualified.source);
    run.updated_at = timestamp(-10);
    if (conclusion === "cancelled") run.conclusion = conclusion;
    const job = {
      ...old.entry.job,
      id: 210,
      run_id: run.id,
      head_sha: run.head_sha,
      runner_id: 0,
      started_at: null,
      completed_at: null,
      steps: [],
      conclusion,
    };
    const none = {
      run,
      attempt: 1,
      job,
      inventory: { total_count: 1, jobs: [job] },
      files: {},
    };
    for (const seconds of [-45, -10])
      await t.test(
        conclusion + " at inventory offset " + (seconds + 30) + " seconds",
        async () => {
          const result = await admit(old.entry, {
            ...none,
            run: { ...run, updated_at: timestamp(seconds) },
          });
          assert.deepEqual(
            result.writers.map((writer) => writer.job),
            [old.entry.job.id, job.id],
          );
          assert.deepEqual(result.stagingReconciliations, []);
          guard(result);
          assert.equal(result.latestStageWriteAt, real.latestStageWriteAt);
        },
      );
    for (const name of ["win32-x64", "linux-x64", "core"])
      await t.test(
        conclusion + " contradicts a " + name + " request journal",
        async () => {
          const journal = readFileSync(
            join(nativeStage.input, "stage-" + name + ".jsonl"),
          );
          const request = journal.subarray(0, journal.indexOf(10) + 1);
          assert.equal(JSON.parse(request).state, "attempted");
          const files = {
            ["staging-journal/" + name + ".jsonl"]: {
              sha256: hash(request),
              base64: request.toString("base64"),
            },
          };
          await assert.rejects(admit({ ...none, files }), /journal/iu);
        },
      );
  }
});

test("a v5 writer export requires the actual core request even when Windows staging succeeded", async (t) => {
  const f = currentHistoryFixture();
  const version = "5.1.0";
  const run = f.makeRun("publish", 109, 26, currentSource);
  run.updated_at = run.created_at;
  const { entry, download, origin } = originalStage(t, run, version);
  const { step, log } = stagedUpload(entry.job, entry.artifact);
  const [core] = entry.job.steps;
  const nativeSteps = reviewedChannelStagingSteps.map((name) => ({
    name,
    status: "completed",
    conclusion: "skipped",
  }));
  entry.job.steps.push(...nativeSteps, step);
  f.runs.push(run);
  f.routes.set("actions/runs/109", run);
  f.routes.set("actions/runs/109/attempts/1", run);
  f.routes.set(
    "actions/runs/109/attempts/1/jobs?per_page=100",
    entry.inventory,
  );
  f.routes.set("actions/runs/109/artifacts?per_page=100", [
    {
      artifacts: [
        {
          ...entry.artifact,
          workflow_run: {
            id: run.id,
            repository_id: run.repository.id,
            head_repository_id: run.head_repository.id,
            head_sha: run.head_sha,
          },
        },
      ],
    },
  ]);
  const collect = (
    writerOnly = true,
    members,
    checkpoints = [],
    decision = origin.reviewSha256,
    controllerVersion = version,
  ) =>
    collectWriterHistory({
      ...f.options,
      checkpoints,
      env: {
        ...f.env,
        GITHUB_WORKFLOW_REF:
          run.repository.full_name +
          "/.github/workflows/release-history.yml@refs/heads/main",
      },
      only: writerOnly ? { run: "109", attempt: "1" } : undefined,
      command: () => JSON.stringify({ version: controllerVersion }),
      approvedControllers: new Set([currentSource]),
      intents: [
        {
          workflow: "publish",
          number: run.run_number,
          attempt: 1,
          controller: currentSource,
          decision,
        },
      ],
      download: (options) => download(options, { members }),
      readEvidence: async (endpoint) => {
        assert.ok(endpoint.endsWith("/logs"));
        return log;
      },
    });
  const result = await collect();
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.currentWriter.decisions, { 1: origin.reviewSha256 });
  const completed = await collect(false);
  const h = signedCheckpointHarness(t);
  const reread = (history) =>
    h.verify(
      {
        ...h.checkpoint,
        writers: history.writers,
        writerAttempts: history.writerAttempts,
      },
      encodeHistoryCheckpoint,
    );
  assert.equal(reread(completed).writers.length, 1);
  assert.deepEqual(completed.missing, []);
  assert.equal(completed.currentWriter, undefined);
  assert.deepEqual(
    completed.writers.map((writer) => writer.job.id),
    [entry.job.id],
  );
  const manifestName = "frozen-release/release-manifest.json";
  const journalName = "staging-journal/core.jsonl";
  const mapName = "frozen-release/publication-origins.json";
  const missingJournal = structuredClone(completed);
  delete missingJournal.writers[0].files[journalName];
  const providerName = "provider/run.json";
  const provider = JSON.parse(
    retainedFileBytes(completed.writers[0].files[providerName]),
  );
  assert.equal(provider.run_attempt, 1);
  const changedProvider = (fields) => {
    const changed = structuredClone(completed);
    const bytes = Buffer.from(JSON.stringify({ ...provider, ...fields }));
    changed.writers[0].files[providerName] = {
      sha256: hash(bytes),
      base64: bytes.toString("base64"),
    };
    return changed;
  };
  const changedCandidate = structuredClone(completed);
  const files = changedCandidate.writers[0].files;
  const approved = JSON.parse(
    retainedFileBytes(files["provider/release-review.json"]),
  );
  const map = JSON.parse(retainedFileBytes(files[mapName]));
  assert.equal(approved.candidate.run, "1");
  assert.equal(map.candidateRun, approved.candidate.run);
  map.candidateRun = "99";
  const changedBytes = Buffer.from(JSON.stringify(map));
  files[mapName] = {
    sha256: hash(changedBytes),
    base64: changedBytes.toString("base64"),
  };
  const membersFor = (history) =>
    Object.fromEntries(
      Object.entries(history.writers[0].files).map(([name, value]) => [
        name,
        retainedFileBytes(value),
      ]),
    );
  const faults = [
    ["missing executed-stage journal", missingJournal, /journal/iu],
    [
      "candidate provider attempt different from the review",
      changedProvider({ run_attempt: 2 }),
      /candidate.*attempt/iu,
    ],
    [
      "failed candidate qualification",
      changedProvider({ conclusion: "failure" }),
      assert.AssertionError,
    ],
    [
      "candidate qualification for a different source",
      changedProvider({ head_sha: priorSource }),
      assert.AssertionError,
    ],
    [
      "candidate different from the retained review",
      changedCandidate,
      /candidate/iu,
    ],
  ];
  await t.test(
    "a historical 4.1.0 request without an approval is inspectable but cannot authorize a current writer",
    async (t) => {
      const legacy = originalStage(t, run, "4.1.0");
      delete legacy.entry.files["provider/release-review.json"];
      const members = membersFor({ writers: [legacy.entry] });
      const inspected = await collect(false, members);
      assert.deepEqual(inspected.missing, []);
      assert.equal(reread(inspected).writers.length, 1);
      for (const controller of ["4.1.0", version]) {
        await t.test("writer-only export on " + controller, async () => {
          await assert.rejects(
            collect(true, members, [], legacy.origin.reviewSha256, controller),
            /approval|review|decision|version/iu,
          );
        });
        await t.test("current signed checkpoint on " + controller, () => {
          assert.throws(
            () =>
              h.verify(
                {
                  schemaVersion: 2,
                  repository: run.repository.full_name,
                  complete: true,
                  writers: inspected.writers,
                  writerAttempts: inspected.writerAttempts,
                  targetQualifications: [],
                  currentWriter: {
                    ...result.currentWriter,
                    version: controller,
                    decisions: {},
                  },
                },
                encodeHistoryCheckpoint,
                () => JSON.stringify({ version: controller }),
              ),
            /approval|review|decision|version/iu,
          );
        });
      }
    },
  );
  for (const [reason, observed, rejection] of faults) {
    for (const writerOnly of [true, false]) {
      const mode = writerOnly ? "writer-only" : "completed";
      await t.test(mode + " export rejects " + reason, async () => {
        await assert.rejects(
          collect(writerOnly, membersFor(observed)),
          rejection,
        );
      });
    }
    await t.test("completed checkpoint rejects " + reason, () => {
      assert.throws(() => reread(observed), rejection);
    });
  }
  for (const [operation, workflow] of [
    ["archive", "github-release"],
    ["promote", "promote-release"],
  ]) {
    const admit = (observed) =>
      admitPriorReleaseEffects(
        { operation, version, operationId: "fixture-" + operation },
        {
          env: {
            ...f.env,
            GITHUB_WORKFLOW_REF:
              run.repository.full_name +
              "/.github/workflows/" +
              workflow +
              ".yml@refs/heads/main",
          },
          authenticatedCheckpoints: [],
          collectHistory: async () => observed,
        },
      );
    const accepted = await admit(completed);
    assert.equal(accepted.writers[0].job, entry.job.id);
    for (const [reason, observed, rejection] of faults)
      await t.test(operation + " rejects " + reason, async () => {
        await assert.rejects(admit(observed), rejection);
      });
    for (const [name, claimedVersion, nativeOnly] of [
      ["missing", undefined],
      ["missing (native-only request)", undefined, true],
      ["noncanonical", "v5.1.0"],
      ["contradictory", "5.1.1"],
    ])
      await t.test(
        operation + " rejects a " + name + " producer version",
        async () => {
          const observed = structuredClone(completed);
          const [writer] = observed.writers;
          if (nativeOnly) {
            for (const job of [
              writer.job,
              writer.inventory.jobs[0],
              observed.writerAttempts[0].inventory.jobs[0],
            ]) {
              for (const step of job.steps) {
                if (step.name === core.name) step.conclusion = "skipped";
                if (reviewedChannelStagingSteps.includes(step.name))
                  step.conclusion = "success";
              }
            }
          }
          const manifest = JSON.parse(
            retainedFileBytes(writer.files[manifestName]),
          );
          manifest.version = claimedVersion;
          const bytes = Buffer.from(JSON.stringify(manifest));
          writer.files[manifestName] = {
            sha256: hash(bytes),
            base64: bytes.toString("base64"),
          };
          await assert.rejects(admit(observed), /version/iu);
        },
      );
  }
  core.conclusion = "skipped";
  const skipped = await collect(false, membersFor(missingJournal));
  assert.deepEqual(skipped.missing, []);
  assert.equal(reread(skipped).writers.length, 1);
  assert.deepEqual(
    (await collect(true, membersFor(missingJournal))).currentWriter.decisions,
    {},
  );
  await assert.rejects(collect(), /skipped stage|core.*request/iu);
  nativeSteps[0].conclusion = "success";
  assert.throws(
    () =>
      reread({
        writers: [entry],
        writerAttempts: [{ run, inventory: entry.inventory }],
      }),
    /core-only|core.*request/iu,
  );
  await assert.rejects(collect(), /core-only|core.*request/iu);
  await t.test(
    "completed-release export rejects a Windows-only request with a core journal",
    async () => {
      await assert.rejects(collect(false), /core-only|core.*request/iu);
    },
  );
  for (const conclusion of ["skipped", "cancelled"]) {
    const empty = structuredClone(missingJournal.writers[0]);
    Object.assign(empty.job, {
      conclusion,
      steps: [],
      runner_id: 0,
      started_at: null,
      completed_at: null,
    });
    empty.inventory = { total_count: 1, jobs: [empty.job] };
    const blank = Buffer.from("{}");
    const digest = hash(blank);
    empty.files["provider/release-review.json"] = {
      sha256: digest,
      base64: blank.toString("base64"),
    };
    const retained = {
      schemaVersion: 2,
      repository: run.repository.full_name,
      complete: true,
      writers: [empty],
      writerAttempts: [{ run, inventory: empty.inventory }],
      targetQualifications: [],
    };
    const check = (decisions) =>
      h.verify(
        { ...retained, currentWriter: { ...result.currentWriter, decisions } },
        encodeHistoryCheckpoint,
        () => JSON.stringify({ version }),
      );
    await t.test(
      conclusion + " stage without steps cannot earn an exported decision",
      async () => {
        f.routes.set(
          "actions/runs/109/attempts/1/jobs?per_page=100",
          empty.inventory,
        );
        const observed = await collect(true, undefined, [retained], digest);
        assert.deepEqual(observed.currentWriter.decisions, {});
      },
    );
    await t.test(
      conclusion + " stage without steps cannot authenticate a signed decision",
      () => {
        assert.throws(() => check({ 1: digest }), assert.AssertionError);
        assert.deepEqual(check({}).currentWriter.decisions, {});
      },
    );
    await t.test(
      conclusion + " checkpoint remains usable without settling any request",
      async () => {
        const verified = check({});
        const admitted = await admitPriorReleaseEffects(
          { operation: "archive", version, operationId: "fixture-archive" },
          {
            env: {
              ...f.env,
              GITHUB_WORKFLOW_REF:
                run.repository.full_name +
                "/.github/workflows/github-release.yml@refs/heads/main",
            },
            checkpoints: [verified],
            collectHistory: async ({ checkpoints }) => {
              const observed = await collect(
                true,
                undefined,
                checkpoints,
                digest,
              );
              assert.deepEqual(observed.writers, verified.writers);
              assert.deepEqual(observed.currentWriter.decisions, {});
              return observed;
            },
          },
        );
        assert.deepEqual(verified.currentWriter.decisions, {});
        assert.deepEqual(
          admitted.writers.map((writer) => writer.job),
          [empty.job.id],
        );
        assert.deepEqual(admitted.settled, {});
        assert.deepEqual(admitted.stagingReconciliations, []);
      },
    );
  }
});

test("a skipped stage with a known receipt survives a lagging artifact listing", async (t) => {
  const f = currentHistoryFixture();
  const run = f.makeRun("publish", 109, 26, currentSource);
  const { entry, download } = originalStage(t, run, "4.1.0");
  entry.job.steps[0].conclusion = "skipped";
  const { step, log } = stagedUpload(entry.job, entry.artifact);
  entry.job.steps.push(step);
  f.runs.push(run);
  f.routes.set("actions/runs/109/attempts/1", run);
  f.routes.set(
    "actions/runs/109/attempts/1/jobs?per_page=100",
    entry.inventory,
  );
  f.routes.set("actions/runs/109/artifacts?per_page=100", [{ artifacts: [] }]);
  const receipt = {
    ...entry.artifact,
    run: "109",
    attempt: "1",
    job: entry.job.id,
  };
  const collect = () =>
    collectWriterHistory({
      ...f.options,
      selectedUploads: [receipt],
      download: (input) => download(input, { skipCore: true }),
      readEvidence: async (endpoint) => {
        if (endpoint.endsWith("/logs")) return log;
        assert.equal(endpoint, "/actions/artifacts/29");
        return {
          ...entry.artifact,
          workflow_run: {
            id: run.id,
            repository_id: run.repository.id,
            head_repository_id: run.head_repository.id,
            head_sha: run.head_sha,
          },
        };
      },
    });
  const observed = await collect();
  assert.equal(observed.writers.length, 1);
  assert.equal(observed.writers[0].artifact.id, 29);
  receipt.digest = "sha256:" + hash("substituted");
  await assert.rejects(collect(), /Selected artifact identity changed/u);
});

test("an absent current reserved stage with a signed original request still blocks replay", async (t) => {
  const f = currentHistoryFixture();
  const run = f.makeRun("publish", 109, 26, currentSource);
  run.updated_at = run.created_at;
  const staged = originalStage(t, run, "4.1.0");
  f.reserve("4.1.0", run, "d", run.head_sha, staged.origin.reviewSha256);
  const { entry } = staged;
  const h = signedCheckpointHarness(t);
  const scope = {
    run: "109",
    attempt: "1",
    version: "4.1.0",
    controller: currentSource,
    decisions: { 1: staged.origin.reviewSha256 },
  };
  const signed = {
    schemaVersion: 2,
    complete: true,
    repository: run.repository.full_name,
    currentWriter: scope,
    writers: [entry],
    writerAttempts: [{ run, inventory: entry.inventory }],
    targetQualifications: [],
  };
  const checkpoints = [
    h.verify(signed, encodeHistoryCheckpoint, f.options.command),
  ];
  const alternate = originalStage(t, run, "4.1.0", "2");
  assert.throws(
    () =>
      h.verify(
        { ...signed, writers: [alternate.entry] },
        encodeHistoryCheckpoint,
        f.options.command,
      ),
    /Original stage review differs from the protected reservation/u,
  );
  const rehashedOrigin = structuredClone(signed);
  const name = "frozen-release/publication-origins.json";
  const mapValue = JSON.parse(retainedFileBytes(entry.files[name]));
  mapValue.run = "205";
  const rawMap = Buffer.from(JSON.stringify(mapValue));
  rehashedOrigin.writers[0].files[name] = {
    base64: rawMap.toString("base64"),
    sha256: hash(rawMap),
  };
  assert.throws(
    () => h.verify(rehashedOrigin, encodeHistoryCheckpoint, f.options.command),
    /Publication map run mismatch/u,
  );
  const journalName = "staging-journal/core.jsonl";
  const complete = retainedFileBytes(entry.files[journalName]);
  const signedWithJournal = (bytes) => {
    const changed = structuredClone(signed);
    changed.writers[0].files[journalName] = {
      base64: bytes.toString("base64"),
      sha256: hash(bytes),
    };
    return h.verify(changed, encodeHistoryCheckpoint, f.options.command);
  };
  assert.throws(
    () => signedWithJournal(complete.subarray(0, -1)),
    /Incomplete original core staging journal/u,
  );
  const [intent, result] = complete.toString("utf8").trimEnd().split("\n");
  assert.deepEqual(
    checkpointTargets(signedWithJournal(Buffer.from(intent + "\n"))),
    [],
  );
  for (const [member, message] of [
    ["origin", /Original staging origin differs/u],
    ["decision", /Original staging decision differs/u],
  ]) {
    const changed = JSON.parse(result);
    changed[member].extra = "substituted record";
    assert.throws(
      () =>
        signedWithJournal(
          Buffer.from(intent + "\n" + JSON.stringify(changed) + "\n"),
        ),
      message,
    );
  }
  const observe = (retainedRuns = []) =>
    readPublicationHistory("108", f.options.gh, staged.download, {
      ...f.options,
      checkpoints,
      retainedRuns,
    });
  await assert.rejects(
    f.qualify({}, { checkpoints }),
    /unavailable reserved stage may have written/u,
  );
  await assert.rejects(
    observe(),
    /unavailable reserved stage may have written/u,
  );
  assert.equal(staged.requests(), 1);
  const gone = Object.assign(new Error("Original stage expired"), {
    httpStatus: 404,
  });
  for (const route of [
    "actions/runs/109",
    "actions/runs/109/attempts/1",
    "actions/runs/109/attempts/1/jobs?per_page=100",
    "actions/runs/109/artifacts?per_page=100",
  ])
    f.routes.set(route, gone);
  const recovered = await observe(["109"]);
  const map = {
    run: "108",
    attempt: "1",
    controlSource: currentSource,
    records: [{ ...staged.origin, state: "retained" }],
  };
  verifyPublicationHistory(staged.manifest, map, recovered);
  assert.throws(
    () =>
      verifyPublicationHistory(
        staged.manifest,
        { ...map, records: [staged.origin] },
        recovered,
      ),
    /omitting recovery cannot authorize replay/u,
  );
  await f.qualify(
    {},
    {
      checkpoints,
      stageContinuation: {
        map: {
          ...map,
          version: "4.1.0",
          recovery: { run: "109", attempt: "1" },
        },
      },
    },
  );
  assert.equal(staged.requests(), 1);
  assert.throws(
    () =>
      h.verify(
        { ...signed, writers: [] },
        encodeHistoryCheckpoint,
        f.options.command,
      ),
    /lacks its original writer evidence/u,
  );
});

test("signed promotion writers retain their exact original decision and effect context", (t) => {
  const f = currentHistoryFixture();
  const h = signedCheckpointHarness(t);
  const run = f.makeRun("promote-release", 120, 10, currentSource);
  const core = releasePackages.at(-1);
  const operation = {
    schemaVersion: 2,
    repository: run.repository.full_name,
    owner: "maksymshostak",
    controller: currentSource,
    source: currentSource,
    version: "4.1.0",
    operation: "promote",
    operationId: "approved-promotion",
    manifestSha256: hash("the reviewed manifest"),
    releaseId: 20,
    priorGithubLatest: 10,
    targetGithubLatest: 20,
    priorPrerelease: true,
    targetPrerelease: false,
    scope: { npm: [core], github: true },
    priors: { [core]: "4.0.0" },
    targets: { [core]: "4.1.0" },
    targetIntegrities: {
      [core]: archiveDigests(Buffer.from("the core archive")).integrity,
    },
  };
  const writes = {
    npm: {
      provider: "npm",
      subject: core,
      operation: "set-label",
      step: "npm/" + core,
      prior: "4.0.0",
      target: "4.1.0",
      integrity: operation.targetIntegrities[core],
    },
    github: {
      provider: "github",
      subject: 20,
      operation: "classify-release",
      step: "github/classification",
      prior: { latest: 10, prerelease: true },
      target: { latest: 20, prerelease: false },
    },
  };
  const step = {
    npm: "Change only approved npm labels, natives first",
    github:
      "Authenticate the sealed npm result before the isolated GitHub effect",
  };
  const produce = (job, decision, effect) => {
    const bytes = Buffer.from(JSON.stringify(decision));
    const digest = hash(bytes);
    const journal = createEffectJournal(join(consumer(t), "journal"), {
      repository: operation.repository,
      version: operation.version,
      controller: currentSource,
      source: operation.source,
      workflow: run.path,
      run: "120",
      attempt: "1",
      job,
      operationId: decision.operationId,
      manifestSha256: operation.manifestSha256,
      decisionSha256: digest,
    });
    journal.write(effect, () => "disposable acknowledged response");
    const files = Object.fromEntries(
      Object.entries({
        "operation.json": bytes,
        "effects.jsonl": readFileSync(journal.path),
      }).map(([name, raw]) => [
        name,
        { base64: raw.toString("base64"), sha256: hash(raw) },
      ]),
    );
    return { digest, files };
  };
  for (const [index, job] of ["npm", "github"].entries()) {
    const observed = {
      id: index + 221,
      name: job,
      run_id: 120,
      run_attempt: 1,
      head_sha: currentSource,
      runner_id: 9,
      started_at: run.created_at,
      completed_at: new Date().toISOString(),
      status: "completed",
      conclusion: "success",
      steps: [{ name: step[job], status: "completed", conclusion: "success" }],
    };
    const inventory = { total_count: 1, jobs: [observed] };
    const original = produce(job, operation, writes[job]);
    const entry = {
      run,
      job: observed,
      attempt: 1,
      inventory,
      artifact: {
        id: index + 321,
        name: job + "-operation-1",
        digest: "sha256:" + hash(job),
      },
      files: original.files,
    };
    const checkpoint = {
      schemaVersion: 2,
      complete: true,
      repository: operation.repository,
      currentWriter: {
        run: "120",
        attempt: "1",
        controller: currentSource,
        version: "4.1.0",
        decisions: { 1: original.digest },
      },
      writerAttempts: [{ run, inventory }],
      writers: [entry],
      targetQualifications: [],
    };
    const verify = (value) =>
      h.verify(value, encodeHistoryCheckpoint, f.options.command);
    assert.deepEqual(checkpointTargets(verify(checkpoint)), []);
    const alternate = produce(
      job,
      { ...operation, operationId: "another-approved-promotion" },
      writes[job],
    );
    assert.throws(
      () =>
        verify({
          ...checkpoint,
          writers: [{ ...entry, files: alternate.files }],
        }),
      /Original writer decision differs from the protected reservation/u,
    );
    const substituted = produce(job, operation, {
      ...writes[job],
      target: job === "npm" ? "4.1.1" : { latest: 21, prerelease: false },
    });
    assert.throws(() =>
      verify({
        ...checkpoint,
        writers: [{ ...entry, files: substituted.files }],
      }),
    );
  }
});

test("a fresh stage binds its target version and an exact retained stage may cross a controller bump", async (t) => {
  const f = currentHistoryFixture();
  await assert.rejects(
    f.qualify({ version: "4.0.0" }),
    /Fresh release subject must match/u,
  );
  assert.deepEqual(f.calls, []);
  const staged = originalStage(t, f.prior, "4.0.0");
  f.prior.updated_at = f.prior.created_at;
  const gone = Object.assign(new Error("Prior current writer expired"), {
    httpStatus: 404,
  });
  for (const route of [
    "actions/runs/105",
    "actions/runs/105/attempts/1",
    "actions/runs/105/attempts/1/jobs?per_page=100",
    "actions/runs/105/artifacts?per_page=100",
  ])
    f.routes.set(route, gone);
  const { entry } = staged;
  const checkpoints = [
    {
      writers: [entry],
      writerAttempts: [{ run: f.prior, inventory: entry.inventory }],
    },
  ];
  const recovery = (state) => ({
    checkpoints,
    stageContinuation: {
      map: {
        version: "4.0.0",
        recovery: { run: "105", attempt: "1" },
        records: [{ state, run: "105", attempt: "1" }],
      },
    },
  });
  await assert.rejects(
    f.qualify({ version: "4.0.0" }, recovery("planned")),
    /Fresh release subject must match/u,
  );
  assert.equal(
    (await f.qualify({ version: "4.0.0" }, recovery("retained"))).writers[0]
      .run,
    105,
  );
  assert.equal(staged.requests(), 1);
});

test("only the exact signed pending archive can continue after a controller bump", async (t) => {
  const f = currentHistoryFixture();
  const prior = f.runs.find(({ id }) => id === 106);
  const current = f.makeRun(
    "github-release",
    120,
    10,
    currentSource,
    "in_progress",
  );
  f.runs.push(current);
  f.current.status = "completed";
  f.current.conclusion = "failure";
  f.routes.set("actions/runs/108/attempts/1", f.current);
  f.routes.set("actions/runs/108/artifacts?per_page=100", [{ artifacts: [] }]);

  const operation = {
    operation: "archive",
    version: "4.0.0",
    operationId: "pending-archive",
    manifestSha256: hash("reviewed manifest"),
  };
  const draft = { id: 20, tag_name: "v4.0.0", draft: true };
  const context = {
    repository: prior.repository.full_name,
    version: operation.version,
    controller: priorSource,
    source: priorSource,
    workflow: prior.path,
    run: "106",
    attempt: "1",
    job: "archive",
    operationId: operation.operationId,
    manifestSha256: operation.manifestSha256,
  };
  const acceptance = {
    schemaVersion: 3,
    phase: "acceptance",
    channel: "pilot",
    stagedTarballCheck: { status: "verified", tag: "pilot" },
    owner: "maksymshostak",
    repository: context.repository,
    version: context.version,
    source: context.source,
    operationId: context.operationId,
    manifestSha256: context.manifestSha256,
  };
  const originalAcceptance = Buffer.from(JSON.stringify(acceptance));
  const decisionSha256 = hash(originalAcceptance);
  f.reserve("4.1.0", current, "e", currentSource, decisionSha256);
  f.reserve("4.0.0", prior, "d", priorSource, decisionSha256);
  const startArchive = (digest) => {
    const journal = createEffectJournal(join(consumer(t), "journal"), {
      ...context,
      decisionSha256: digest,
    });
    journal.write(
      {
        provider: "github",
        subject: draft.tag_name,
        operation: "create",
        step: "archive/create",
        prior: null,
        target: archiveRequestArgs("create", context.version, "notes.md").slice(
          2,
        ),
        releaseId: null,
      },
      () => draft,
    );
    return journal;
  };
  const effectBytes = readFileSync(startArchive(decisionSha256).path);
  const job = {
    id: 206,
    name: "archive",
    run_id: 106,
    run_attempt: 1,
    head_sha: priorSource,
    runner_id: 9,
    started_at: prior.created_at,
    completed_at: new Date().toISOString(),
    status: "completed",
    conclusion: "failure",
    steps: [
      {
        name: "Verify evidence and publish immutable selected-channel archive",
        status: "completed",
        conclusion: "failure",
      },
    ],
  };
  const inventory = { total_count: 1, jobs: [job] };
  const identity = {
    schemaVersion: 1,
    releaseId: draft.id,
    tag: draft.tag_name,
    source: context.source,
    manifestSha256: context.manifestSha256,
    operationId: context.operationId,
  };
  const originals = {
    "effects.jsonl": effectBytes,
    "release-acceptance.json": originalAcceptance,
    "archive-identity.json": Buffer.from(JSON.stringify(identity)),
  };
  const retain = (bytes) => ({
    base64: bytes.toString("base64"),
    sha256: hash(bytes),
  });
  const writer = {
    run: prior,
    attempt: 1,
    job,
    inventory,
    artifact: {
      id: 306,
      name: "archive-journal-1",
      digest: "sha256:" + hash(effectBytes),
    },
    files: Object.fromEntries(
      Object.entries(originals).map(([name, bytes]) => [name, retain(bytes)]),
    ),
  };
  const h = signedCheckpointHarness(t);
  const checkpoint = h.verify(
    {
      schemaVersion: 2,
      complete: true,
      repository: context.repository,
      currentWriter: {
        run: "106",
        attempt: "1",
        controller: priorSource,
        version: "4.0.0",
        decisions: { 1: decisionSha256 },
      },
      writers: [writer],
      writerAttempts: [{ run: prior, inventory }],
      targetQualifications: [],
    },
    encodeHistoryCheckpoint,
    f.options.command,
  );
  const verify = (packet) =>
    h.verify(packet, encodeHistoryCheckpoint, f.options.command);
  const unprovenCreate = structuredClone(checkpoint);
  delete unprovenCreate.writers[0].files["archive-identity.json"];
  assert.deepEqual(checkpointTargets(verify(unprovenCreate)), []);
  const misattributedCreate = structuredClone(checkpoint);
  misattributedCreate.writers[0].files["archive-identity.json"] = retain(
    Buffer.from(JSON.stringify({ ...identity, tag: "v4.0.1" })),
  );
  assert.throws(
    () => verify(misattributedCreate),
    /Original archive identity differs from its writer journal/u,
  );

  const classify = (channel, tag, original = checkpoint) => {
    const reviewed = Buffer.from(
      JSON.stringify({
        ...acceptance,
        channel,
        stagedTarballCheck: { ...acceptance.stagedTarballCheck, tag },
      }),
    );
    const digest = hash(reviewed);
    const journal = startArchive(digest);
    journal.write(
      {
        provider: "github",
        subject: draft.tag_name,
        operation: "edit",
        step: "archive/edit",
        prior: "verified-draft",
        target: [
          draft.tag_name,
          "--repo",
          context.repository,
          "--prerelease=false",
          "--latest",
        ],
        releaseId: draft.id,
      },
      () => "offline fixture acknowledgement",
    );
    const classified = structuredClone(original);
    classified.currentWriter.decisions[1] = digest;
    classified.writers[0].files["release-acceptance.json"] = retain(reviewed);
    classified.writers[0].files["effects.jsonl"] = retain(
      readFileSync(journal.path),
    );
    return verify(classified);
  };
  assert.deepEqual(checkpointTargets(classify(undefined, "latest")), []);
  assert.throws(
    () => classify(undefined, "latest", unprovenCreate),
    /Original archive release ID is unproven/u,
  );
  for (const channel of ["pilot", undefined])
    assert.throws(
      () => classify(channel, "pilot"),
      /A pilot archive cannot classify the default release/u,
    );
  assert.throws(
    () => classify("latest", "pilot"),
    /Recorded release channel differs from the owner decision/u,
  );
  const [startup, intent, acknowledgement] = effectBytes
    .toString("utf8")
    .trimEnd()
    .split("\n");
  for (const [changes, refusal] of [
    [
      {
        operation: "upload",
        step: "archive/upload",
        prior: "verified-draft",
        releaseId: draft.id,
        target: archiveRequestArgs(
          "upload",
          "4.0.1",
          "bundle/original.tgz",
        ).slice(2),
      },
      /Original archive request differs from the native writer command/u,
    ],
    [
      { operation: "delete", step: "archive/delete" },
      /Unknown native archive request/u,
    ],
    [
      {
        operation: "upload",
        step: "archive/upload",
        prior: "verified-draft",
        releaseId: draft.id + 1,
        target: archiveRequestArgs(
          "upload",
          context.version,
          "bundle/original.tgz",
        ).slice(2),
      },
      /Archive request differs from the original release ID/u,
    ],
  ]) {
    const replacement =
      JSON.stringify({ ...JSON.parse(intent), ...changes }) + "\n";
    const outcome =
      JSON.stringify({
        ...JSON.parse(acknowledgement),
        intentSha256: hash(replacement),
      }) + "\n";
    const bytes = Buffer.from(startup + "\n" + replacement + outcome);
    const changed = structuredClone(checkpoint);
    changed.writers[0].files["effects.jsonl"] = {
      base64: bytes.toString("base64"),
      sha256: hash(bytes),
    };
    assert.throws(
      () => h.verify(changed, encodeHistoryCheckpoint, f.options.command),
      refusal,
    );
  }
  const expired = Object.assign(new Error("Original archive writer expired"), {
    httpStatus: 404,
  });
  for (const route of [
    "actions/runs/106",
    "actions/runs/106/attempts/1",
    "actions/runs/106/artifacts?per_page=100",
  ])
    f.routes.set(route, expired);
  f.routes.set(
    "actions/runs/106/attempts/1/jobs?per_page=100",
    Object.assign(new Error("Original archive job inventory gone"), {
      httpStatus: 410,
    }),
  );
  const env = {
    ...f.env,
    GITHUB_RUN_ID: "120",
    GITHUB_RUN_NUMBER: "10",
    OPERATION_SHA: decisionSha256,
    GITHUB_WORKFLOW_REF: `${context.repository}/.github/workflows/github-release.yml@refs/heads/main`,
  };
  const continuation = {
    run: "106",
    attempt: "1",
    job: "206",
    decisionSha256,
    journalSha256: hash(effectBytes),
    releaseId: 20,
  };
  const observe = (archiveContinuation, archive = draft) =>
    f.qualify(operation, {
      env,
      checkpoints: [checkpoint],
      archiveContinuation,
      archiveObservation: { archive },
    });
  await assert.rejects(observe(), /Fresh release subject must match/u);
  await assert.rejects(
    observe(continuation, { ...draft, id: 21 }),
    /original live draft/u,
  );
  await assert.rejects(
    observe({ ...continuation, job: "207" }),
    /Missing exact signed original archive writer/u,
  );
  const continued = await observe(continuation);
  assert.deepEqual(
    continued.writers.map(({ run }) => run),
    [106],
  );
  assert.equal(continued.settledGithub[0].releaseId, draft.id);

  const upload = {
    provider: "github",
    subject: draft.tag_name,
    operation: "upload",
    step: "archive/upload",
    prior: "verified-draft",
    releaseId: draft.id,
    target: [
      draft.tag_name,
      "bundle/original.tgz",
      "--repo",
      context.repository,
    ],
  };
  const uploaded = startArchive(decisionSha256);
  uploaded.write(upload, () => "offline fixture acknowledgement");
  const observeUpload = (
    expectedAssets,
    { source = priorSource, journal = uploaded, retainedTargets = [] } = {},
  ) => {
    const receipt = retain(readFileSync(journal.path));
    const uploadCheckpoint = structuredClone(checkpoint);
    uploadCheckpoint.writers[0].files["effects.jsonl"] = receipt;
    return f.qualify(operation, {
      env,
      checkpoints: [verify(uploadCheckpoint), ...retainedTargets],
      archiveContinuation: {
        ...continuation,
        journalSha256: receipt.sha256,
      },
      archiveObservation: {
        archive: { ...draft, assets: expectedAssets },
        qualified: { ...operation, source },
        expectedAssets,
      },
    });
  };
  const authenticatedUpload = await observeUpload([{ name: "original.tgz" }]);
  assert.deepEqual(
    authenticatedUpload.settledGithub.map(({ operation }) => operation),
    ["create", "upload"],
  );
  await assert.rejects(
    observeUpload([{ name: "other.tgz" }]),
    /Original archive upload is outside the qualified bundle/u,
  );
  const unrelatedInventory = await observeUpload([{ name: "other.tgz" }], {
    source: currentSource,
  });
  assert.deepEqual(
    unrelatedInventory.settledGithub,
    authenticatedUpload.settledGithub,
  );

  const interrupted = startArchive(decisionSha256);
  assert.throws(
    () =>
      interrupted.write(upload, () => {
        throw new Error("Missing provider response");
      }),
    /Missing provider response/u,
  );
  const assets = [
    {
      name: "original.tgz",
      size: 12,
      digest: `sha256:${hash("archive fixture")}`,
    },
  ];
  assert.equal(
    (await observeUpload(assets, { journal: interrupted })).settledGithub.at(-1)
      .operation,
    "upload",
  );
  await assert.rejects(
    observeUpload(assets, {
      journal: interrupted,
      retainedTargets: [
        {
          schemaVersion: 1,
          writers: [],
          targetQualification: {
            qualified: { ...operation, source: priorSource },
            archive: { releaseId: draft.id, assets: [{ name: "other.tgz" }] },
          },
        },
      ],
    }),
    /Original archive upload is outside the qualified bundle/u,
  );
});

test("acknowledged archive uploads must belong to every matching inventory regardless of order", () => {
  const context = {
    workflow: ".github/workflows/github-release.yml",
    version: "4.0.0",
    source: priorSource,
    manifestSha256: hash("the qualified manifest"),
  };
  const effect = {
    operation: "upload",
    provider: "github",
    subject: "v4.0.0",
    releaseId: 20,
    target: ["v4.0.0", "bundle/original.tgz"],
    outcome: "acknowledged",
  };
  const inventory = (names) => ({
    qualified: context,
    archive: { id: 20, tag_name: "v4.0.0" },
    expectedAssets: names.map((name) => ({ name })),
  });
  const original = inventory(["original.tgz"]);
  const agreeing = inventory(["original.tgz", "additional.tgz"]);
  const conflicting = inventory(["other.tgz"]);
  assert.doesNotThrow(() =>
    verifyArchiveUploadMembership(effect, context, [original, agreeing]),
  );
  for (const proofs of [
    [original, conflicting],
    [conflicting, original],
  ])
    assert.throws(
      () => verifyArchiveUploadMembership(effect, context, proofs),
      /Original archive upload is outside the qualified bundle/u,
    );
});

test("the current promotion admission binds the fresh pinned rollback exception", async () => {
  const f = currentHistoryFixture();
  const run = f.makeRun(
    "promote-release",
    120,
    10,
    currentSource,
    "in_progress",
  );
  f.runs.splice(0, 1, run);
  const env = {
    ...f.env,
    GITHUB_RUN_ID: "120",
    GITHUB_RUN_NUMBER: "10",
    GITHUB_WORKFLOW_REF: `${run.repository.full_name}/.github/workflows/promote-release.yml@refs/heads/main`,
  };
  const collection = {
    intents: [
      {
        workflow: "promote-release",
        number: 10,
        attempt: 1,
        controller: currentSource,
        decision: operationSha,
      },
    ],
  };
  const operation = {
    ...rollbackRelease,
    operation: "restore",
    label: "latest",
    priors: { [releasePackages.at(-1)]: "4.0.0" },
  };
  assert.deepEqual(
    (await f.qualify(operation, { env, collection })).writers,
    [],
  );
  await assert.rejects(
    f.qualify({ ...operation, releaseId: 1 }, { env, collection }),
  );
});

test("current writer discovery rejects an incomplete scoped provider inventory", () => {
  const f = currentHistoryFixture();
  const gh = (args) =>
    args[1].includes("head_sha=")
      ? JSON.stringify([{ total_count: 2, workflow_runs: [f.current] }])
      : f.options.gh(args);
  assert.throws(
    () => readScopedWriterRuns(f.env, { ...f.options, gh }),
    /Incomplete or changed scoped workflow inventory/u,
  );
});

test("promotion retries retain the admitted deleted ancestors and concurrent writer guard", async (t) => {
  const f = currentHistoryFixture();
  const current = f.makeRun(
    "promote-release",
    120,
    10,
    currentSource,
    "in_progress",
  );
  f.runs.splice(0, 1, current);
  const env = {
    ...f.env,
    GITHUB_RUN_ID: "120",
    GITHUB_RUN_NUMBER: "10",
    GITHUB_JOB: "npm",
    GITHUB_WORKFLOW_REF: `${current.repository.full_name}/.github/workflows/promote-release.yml@refs/heads/main`,
  };
  const declared = (attempt) => ({
    workflow: "promote-release",
    number: 10,
    attempt,
    controller: currentSource,
    decision: env.OPERATION_SHA,
  });
  const ancestor = f.makeRun("publish", 119, 26, currentSource);
  const staged = originalStage(t, ancestor, "4.1.0");
  const earlier = f.makeRun("publish", 118, 24, currentSource);
  const earlierStage = originalStage(t, earlier, "4.1.0");
  const originalWriter = { run: "119", attempt: "1", job: "219" };
  const oldIntent = { ...declared(1), workflow: "publish", number: 26 };
  const earlierIntent = { ...oldIntent, number: 24 };
  const gone = Object.assign(new Error("Deleted admitted ancestor"), {
    httpStatus: 404,
  });
  for (const route of [
    "actions/runs/119",
    "actions/runs/119/attempts/1",
    "actions/runs/119/attempts/1/jobs?per_page=100",
    "actions/runs/119/artifacts?per_page=100",
    "actions/runs/118",
    "actions/runs/118/attempts/1",
    "actions/runs/118/attempts/1/jobs?per_page=100",
    "actions/runs/118/artifacts?per_page=100",
  ])
    f.routes.set(route, gone);
  const first = await collectWriterHistory({
    ...f.options,
    env,
    requireIntent: true,
    capturePromotionGuard: true,
    intents: [declared(1), oldIntent, earlierIntent],
    retainedRuns: ["119", "118"],
    checkpoints: [
      {
        writers: [staged.entry, earlierStage.entry],
        writerAttempts: [
          { run: ancestor, inventory: staged.entry.inventory },
          { run: earlier, inventory: earlierStage.entry.inventory },
        ],
      },
    ],
  });
  const retained = first.writerAttempts.filter(({ run }) =>
    [119, 118].includes(run.id),
  );
  const admission = {
    operation: { version: "4.1.0", originalWriter },
    context: { attempt: "1" },
    history: {
      promotionGuard: first.promotionGuard,
      originalWriterRuns: ["119", "118"],
      originalWriterAttempts: retained,
    },
  };
  current.run_attempt = 2;
  env.GITHUB_RUN_ATTEMPT = "2";
  const skipped = {
    id: 700,
    name: "npm",
    head_sha: currentSource,
    run_id: current.id,
    run_attempt: 1,
    status: "completed",
    conclusion: "skipped",
    steps: [],
  };
  const api = async (endpoint) => {
    if (endpoint === "actions/runs/120/attempts/1")
      return {
        ...current,
        run_attempt: 1,
        status: "completed",
        conclusion: "failure",
      };
    if (endpoint.endsWith("attempts/1/jobs?per_page=100"))
      return { total_count: 1, jobs: [skipped] };
    assert.ok(endpoint.endsWith("attempts/2/jobs?per_page=100"));
    return {
      total_count: 1,
      jobs: [
        {
          ...skipped,
          id: 701,
          run_attempt: 2,
          status: "in_progress",
          conclusion: null,
        },
      ],
    };
  };
  const retry = () =>
    authorizePromotionRetry("npm", admission, undefined, env, {
      gh: f.options.gh,
      api,
      command: f.options.command,
      intents: [declared(1), declared(2), oldIntent, earlierIntent],
    });
  await retry();
  admission.history.originalWriterAttempts = [];
  await assert.rejects(
    retry(),
    /Missing exact admitted original writer attempt/u,
  );
  admission.history.originalWriterAttempts = retained;
  f.routes.set(
    "actions/runs/119",
    Object.assign(new Error("Ancestor forbidden"), { httpStatus: 403 }),
  );
  await assert.rejects(retry(), /Ancestor forbidden/u);
  f.routes.set("actions/runs/119", gone);
  f.runs.push(f.makeRun("publish", 122, 28, currentSource, "in_progress"));
  await assert.rejects(retry(), /Another release workflow can still write/u);
});

test("the hosted history exporter rejects an archived subject before provider reads", async (t) => {
  const historical = Buffer.from('{"version":"3.0.4"}');
  const root = consumer(t, { "qualification.json": historical });
  await assert.rejects(
    prepareReleaseHistory(root, join(root, "checkpoint"), {
      env: { QUALIFICATION_SHA: hash(historical) },
      gh: () =>
        assert.fail(
          "Archived approvals are out of scope for the hosted exporter",
        ),
      history: () => assert.fail("Must stop before collecting writers"),
    }),
    /requires the current release qualification/u,
  );
});

test("a second interrupted continuation preserves ancestor requests and the active operation chain", async () => {
  const labels = (version) =>
    Object.fromEntries(releasePackages.map((name) => [name, version]));
  const approved = {
    operationId: "A",
    operation: "promote",
    label: "latest",
    manifestSha256: "a".repeat(64),
    priors: labels("1.0.1"),
    targets: labels("1.0.2"),
    targetIntegrities: labels("integrity"),
    scope: { npm: [...releasePackages], github: true },
  };
  const parent = (decision, run, name) => {
    const raw = Buffer.from(JSON.stringify(decision)),
      bytes = Buffer.from(`journal-${run}`);
    return {
      entry: {
        run: { id: run },
        attempt: 1,
        job: { id: run, name: "npm" },
        files: {
          "effects.jsonl": {
            sha256: hash(bytes),
            base64: bytes.toString("base64"),
          },
          "operation.json": {
            sha256: hash(raw),
            base64: raw.toString("base64"),
          },
        },
      },
      context: {
        operationId: decision.operationId,
        decisionSha256: hash(raw),
        workflow: ".github/workflows/promote-release.yml",
      },
      bytes,
      effects: [
        {
          provider: "npm",
          subject: name,
          prior: "1.0.1",
          target: "1.0.2",
          outcome: "acknowledged",
        },
      ],
    };
  };
  const a = parent(approved, 80, releasePackages[0]);
  const refs = (original) => ({
    originalWriter: {
      run: original.entry.run.id,
      attempt: 1,
      job: original.entry.job.id,
    },
    originalJournalSha256: hash(original.bytes),
    originalOperationId: original.context.operationId,
    originalDecisionSha256: original.context.decisionSha256,
  });
  const decisionB = {
    ...approved,
    operationId: "B",
    operation: "continue",
    ...refs(a),
    scope: { npm: releasePackages.slice(1), github: true },
    priors: { ...approved.priors, [releasePackages[0]]: "1.0.2" },
  };
  const b = parent(decisionB, 81, releasePackages[1]);
  const decisionC = {
    ...approved,
    operationId: "C",
    operation: "continue",
    ...refs(b),
    scope: { npm: releasePackages.slice(2), github: true },
    priors: { ...decisionB.priors, [releasePackages[1]]: "1.0.2" },
  };
  assert.equal(recoveryLineage(decisionC, [a, b]).length, 2);
  verifyRecoveryAttribution(decisionC, [a, b]);
  verifyActiveOperations(decisionC, "new-sha", [], [a, b]);
  assert.throws(
    () =>
      verifyRecoveryAttribution(
        { ...decisionC, scope: { npm: [...releasePackages], github: true } },
        [a, b],
      ),
    /cannot repeat/u,
  );
  assert.throws(() => recoveryLineage(decisionC, [b]), /Missing original/u);

  const classification = (context) => ({
    context: { ...context, manifestSha256: approved.manifestSha256 },
    entry: { run: { id: 82 }, attempt: 1, job: { id: 82, name: "github" } },
    effects: [
      {
        provider: "github",
        outcome: "acknowledged",
        target: { prerelease: false },
      },
    ],
  });
  assert.doesNotThrow(() =>
    verifyRecoveryAttribution(decisionC, [
      a,
      b,
      classification({
        operationId: "previous-promotion",
        decisionSha256: "b".repeat(64),
      }),
    ]),
  );
  for (const { context } of [a, b])
    assert.throws(
      () =>
        verifyRecoveryAttribution(decisionC, [a, b, classification(context)]),
      /The original GitHub effect already succeeded/u,
    );

  const stop = new Error("Writer scope verified");
  await assert.rejects(
    admitPriorReleaseEffects(decisionC, {
      env: {
        GITHUB_WORKFLOW_REF:
          "Hadden-Industries/markdown-quality/.github/workflows/promote-release.yml@refs/heads/main",
      },
      checkpoints: [{ writers: [a.entry] }, { writers: [b.entry] }],
      collectHistory(request) {
        assert.deepEqual(request.retainedRuns.filter(Boolean), ["81", "80"]);
        throw stop;
      },
    }),
    (error) => error === stop,
  );

  const name = releasePackages.at(-1);
  const retirement = {
    ...approved,
    operation: "retire-pilot",
    operationId: "retirement-A",
    label: "pilot",
    retired: { version: "4.0.0" },
  };
  const original = parent(retirement, 83, name);
  original.effects = [
    {
      provider: "npm",
      subject: name,
      outcome: "settled-rejected",
      sequence: 1,
    },
  ];
  const next = parent(
    { ...retirement, ...refs(original), operationId: "retirement-B" },
    84,
    name,
  );
  const resumed = {
    ...retirement,
    ...refs(next),
    operationId: "retirement-C",
    priors: { [name]: null },
    noops: [name],
    settlements: [
      {
        disposition: "rejected",
        journalSha256: hash(original.bytes),
        sequence: 1,
      },
    ],
  };
  assert.deepEqual(verifyRecoveryAttribution(resumed, [original, next]), [
    next,
    original,
  ]);
});

test("an archive with effects stays pending until its own read-only terminal proof", () => {
  const context = {
    operationId: "archive-A",
    decisionSha256: "a".repeat(64),
    workflow: ".github/workflows/github-release.yml",
  };
  const original = {
    context,
    entry: { job: { name: "archive" } },
    effects: [{ provider: "github" }],
  };
  const next = { operationId: "stage-B", operation: "stage" };
  assert.throws(
    () => verifyActiveOperations(next, "b".repeat(64), [], [original]),
    /earlier release operation/u,
  );
  const bytes = Buffer.from(
    JSON.stringify({ status: "complete", originalWriter: context }),
  );
  const completion = {
    job: { name: "Read-only archive completion", conclusion: "success" },
    files: { "completion.json": { base64: bytes.toString("base64") } },
  };
  verifyActiveOperations(next, "b".repeat(64), [completion], [original]);
});

test("a complete native skipped request inventory proves setup failed before effects", () => {
  const job = {
    name: "npm",
    steps: [
      {
        name: "Change only approved npm labels, natives first",
        status: "completed",
        conclusion: "skipped",
      },
    ],
  };
  assert.equal(writerNeverRequested(job), true);
  assert.equal(writerNeverRequested({ ...job, steps: [] }), false);
  assert.equal(
    writerNeverRequested({
      ...job,
      steps: [{ ...job.steps[0], conclusion: "failure" }],
    }),
    false,
  );
});

test("current stage freshness rejects missing or newer writer times", () => {
  const writer = (updated_at) => ({
    run: { path: ".github/workflows/publish.yml", updated_at },
  });
  const recent = new Date(Date.now() + 1000).toISOString();
  for (const bad of [undefined, "malformed"])
    assert.throws(
      () => latestPublicationWriteAt([writer(recent), writer(bad)]),
      /timestamp is missing/u,
    );
  assert.equal(latestPublicationWriteAt([]), undefined);
  const newest = latestPublicationWriteAt([
    writer("2026-01-01T00:10:00+03:00"),
    writer(recent),
  ]);
  assert.equal(newest, recent);
  assert.throws(
    () => readStageInventory(stageInventory(), { latestStageWriteAt: newest }),
    /last publication/u,
  );
});

test("signed compressed snapshots retain exact cold bytes and reject corrupt or unbounded representations", (t) => {
  const f = signedCheckpointHarness(t);
  const bytes = Buffer.from(
    // json-identity-contract: bytes; owner: signed snapshot fixture; reason: Exercise the exact byte digest and decompression size rather than semantic JSON equality.
    JSON.stringify([{ original: "retained".repeat(200000) }]),
  );
  const file = retainPublicationSnapshot(bytes);
  f.checkpoint.writers[0].files["provider/staging-history.json"] = file;
  const verified = f.verify(f.checkpoint, encodeHistoryCheckpoint);
  assert.deepEqual(
    retainedFileBytes(
      verified.writers[0].files["provider/staging-history.json"],
    ),
    bytes,
  );
  for (const change of [
    { encoding: "unknown" },
    { uncompressedBytes: bytes.length - 1 },
    { uncompressedBytes: bytes.length + 1 },
    { uncompressedBytes: 64 * 1024 * 1024 + 1 },
    { sha256: "0".repeat(64) },
    { base64: file.base64 + "\n" },
  ]) {
    const corrupt = structuredClone(f.checkpoint);
    Object.assign(
      corrupt.writers[0].files["provider/staging-history.json"],
      change,
    );
    assert.throws(() => f.verify(corrupt, encodeHistoryCheckpoint));
  }
  const wrongMember = structuredClone(f.checkpoint);
  wrongMember.writers[0].files["effects.jsonl"] = file;
  assert.throws(() => f.verify(wrongMember, encodeHistoryCheckpoint));
});

test("intent refs bind the protected tag name and exact annotated controller to the owner signature", () => {
  const controller = "a".repeat(40),
    tagSha = "b".repeat(40),
    digest = "c".repeat(64);
  const name = `release-history-intent-4.1.0_publish-17-1-${digest}`;
  const ref = {
    ref: `refs/tags/${name}`,
    object: { type: "tag", sha: tagSha },
  };
  const annotation = {
    tag: name,
    sha: tagSha,
    object: { type: "commit", sha: controller },
  };
  const read = (args) =>
    JSON.stringify(args[1].includes("/matching-refs/") ? [[ref]] : annotation);
  let verified = 0;
  assert.deepEqual(
    readWriterIntents(read, "4.1.0", (tag) => {
      assert.deepEqual(tag, annotation);
      verified++;
    }),
    [
      {
        workflow: "publish",
        number: 17,
        attempt: 1,
        decision: digest,
        controller,
      },
    ],
  );
  assert.equal(verified, 1);
  assert.throws(
    () =>
      readWriterIntents(read, "4.1.0", () => {
        throw Error("signature refused");
      }),
    /signature refused/u,
  );
  annotation.tag += "-other";
  assert.throws(() =>
    readWriterIntents(read, "4.1.0", () => assert.fail("Wrong tag identity")),
  );
});

test("deleted original artifacts, runs and jobs require exact signed evidence; ordinary denials and conflicts never fall back", async () => {
  const repository = "Hadden-Industries/markdown-quality",
    sha = "a".repeat(40);
  const run = {
    id: 80,
    run_attempt: 1,
    head_sha: sha,
    path: ".github/workflows/promote-release.yml",
    event: "workflow_dispatch",
    head_branch: "main",
    repository: { id: 1, full_name: repository },
    head_repository: { id: 1, full_name: repository },
  };
  const job = {
    id: 90,
    name: "npm",
    run_id: 80,
    run_attempt: 1,
    head_sha: sha,
    status: "completed",
    conclusion: "success",
  };
  const artifact = {
    id: 200,
    name: "npm-operation-1",
    size_in_bytes: 100,
    digest: `sha256:${"b".repeat(64)}`,
    workflow_run: {
      id: 80,
      head_sha: sha,
      repository_id: 1,
      head_repository_id: 1,
    },
  };
  const original = {
    run,
    attempt: 1,
    job,
    artifact,
    inventory: { total_count: 1, jobs: [job] },
    files: {},
  };
  const expected = {
    name: artifact.name,
    run: "80",
    attempt: "1",
    controller: sha,
    workflow: run.path,
    job: "npm",
  };
  const missing = async () => {
    throw Object.assign(new Error("missing"), { httpStatus: 404 });
  };
  const result = await authenticateArtifact(200, expected, {
    api: missing,
    checkpoints: [{ writers: [original] }],
  });
  assert.equal(result.artifact.expired, true);
  assert.equal(result.retained.job.id, 90);
  await assert.rejects(
    authenticateArtifact(200, expected, { api: missing }),
    /complete signed/u,
  );
  await assert.rejects(
    authenticateArtifact(200, expected, {
      api: async () => {
        throw Object.assign(new Error("denied"), { httpStatus: 403 });
      },
      checkpoints: [{ writers: [original] }],
    }),
    /denied/u,
  );
  await assert.rejects(
    authenticateArtifact(200, expected, {
      api: async () => ({
        ...artifact,
        expired: true,
        digest: `sha256:${"c".repeat(64)}`,
      }),
      checkpoints: [{ writers: [original] }],
    }),
    /identities disagree/u,
  );
});

test("a pending family operation blocks a new ID until authenticated completion or explicit recovery", () => {
  const context = {
    operationId: "old",
    decisionSha256: "old-sha",
    workflow: ".github/workflows/promote-release.yml",
  };
  const writers = ["npm", "github"].map((name) => ({
    context: { ...context, job: name },
    entry: { job: { name } },
    effects: name === "npm" ? [{}] : [],
  }));
  assert.throws(
    () =>
      verifyActiveOperations(
        { operationId: "new", operation: "promote" },
        "new-sha",
        [],
        writers,
      ),
    /earlier release operation/u,
  );
  assert.throws(() =>
    verifyActiveOperations(
      {
        operationId: "new",
        operation: "partial",
        originalOperationId: "old",
        originalDecisionSha256: "old-sha",
      },
      "new-sha",
      [],
      writers,
    ),
  );
  const completion = {
    status: "complete",
    operationId: "old",
    decisionSha256: "old-sha",
    operation: { operationId: "old", operation: "promote" },
    originalWriters: Object.fromEntries(
      writers.map((value) => [value.entry.job.name, value.context]),
    ),
  };
  const entry = {
    job: { name: "Read-only release completion", conclusion: "success" },
    files: {
      "completion.json": {
        base64: Buffer.from(JSON.stringify(completion)).toString("base64"),
      },
    },
  };
  verifyActiveOperations(
    { operationId: "new", operation: "promote" },
    "new-sha",
    [entry],
    writers,
  );
  assert.throws(() =>
    verifyActiveOperations(
      { operationId: "new", operation: "promote" },
      "new-sha",
      [{ ...entry, job: { ...entry.job, conclusion: "failure" } }],
      writers,
    ),
  );
});

test("an npm-only retirement completes without a GitHub writer while other operations still require theirs", () => {
  const context = {
    operationId: "retire",
    decisionSha256: "retire-sha",
    workflow: ".github/workflows/promote-release.yml",
    job: "npm",
  };
  const writers = [{ context, entry: { job: { name: "npm" } }, effects: [{}] }];
  const completed = (operation) => ({
    job: { name: "Read-only release completion", conclusion: "success" },
    files: {
      "completion.json": {
        base64: Buffer.from(
          JSON.stringify({
            status: "complete",
            operationId: "retire",
            decisionSha256: "retire-sha",
            operation: { operationId: "retire", operation },
            originalWriters: { npm: context, github: null },
          }),
        ).toString("base64"),
      },
    },
  });
  const next = { operationId: "next", operation: "promote" };
  verifyActiveOperations(
    next,
    "next-sha",
    [completed("retire-pilot")],
    writers,
  );
  assert.throws(
    () =>
      verifyActiveOperations(next, "next-sha", [completed("promote")], writers),
    /missing its exact original writer/u,
  );
});

test("settlements require a structured independent original-effect observation; public absence is not a negative receipt", () => {
  const effect = {
    provider: "npm",
    subject: "@hadden-industries/markdown-quality",
    operation: "set-label",
    step: "npm/core",
    prior: "3.0.1",
    target: "4.0.0",
    sequence: 1,
  };
  const context = { operationId: "original" },
    settlement = { disposition: "applied", journalSha256: "a".repeat(64) };
  const producer = {
    run: {
      path: ".github/workflows/promote-release.yml",
      event: "workflow_dispatch",
      head_branch: "main",
      head_sha: "b".repeat(40),
    },
    job: { name: "reconcile", status: "completed", conclusion: "success" },
  };
  const observation = {
    schemaVersion: 1,
    kind: "release-effect-observation",
    readerController: producer.run.head_sha,
    originalContext: context,
    journalSha256: settlement.journalSha256,
    sequence: 1,
    observedAt: new Date().toISOString(),
    effect,
    observedState: "target-visible",
    observation: { npm: { [effect.subject]: "4.0.0" } },
  };
  verifySettlementObservation(
    settlement,
    effect,
    context,
    observation,
    producer,
  );
  assert.throws(
    () =>
      verifySettlementObservation(
        { ...settlement, disposition: "not-applied" },
        effect,
        context,
        observation,
        producer,
      ),
    /cannot prove/u,
  );
  assert.throws(() =>
    verifySettlementObservation(settlement, effect, context, observation, {
      ...producer,
      job: { ...producer.job, name: "npm" },
    }),
  );
  assert.throws(() =>
    verifySettlementObservation(
      settlement,
      effect,
      context,
      { ...observation, originalContext: { operationId: "unrelated" } },
      producer,
    ),
  );
});

/** Build an owner-signed single-target checkpoint and its real signature verifier. */
function signedCheckpointHarness(t) {
  const f = releaseFixture(t),
    root = dirname(f.directory),
    key = join(root, "history-key");
  native("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  const policy = {
    principal: "history@example.test",
    activeKeys: [
      readFileSync(`${key}.pub`, "utf8")
        .trim()
        .split(/\s+/u)
        .slice(0, 2)
        .join(" "),
    ],
    historicalTags: {},
  };
  const file = (bytes) => ({
    base64: bytes.toString("base64"),
    sha256: hash(bytes),
  });
  const qualifiedBytes = Buffer.from(
    JSON.stringify(f.qualified, null, 2) + "\n",
  );
  const files = Object.fromEntries(
    readdirSync(f.input)
      .filter((name) => !name.endsWith(".tgz"))
      .map((name) => [name, file(readFileSync(join(f.input, name)))]),
  );
  const run = {
    id: 80,
    repository: { id: 1, full_name: "Hadden-Industries/markdown-quality" },
    head_repository: { id: 1, full_name: "Hadden-Industries/markdown-quality" },
    run_attempt: 1,
    run_number: 1,
    workflow_id: 387091671,
    head_branch: "main",
    event: "workflow_dispatch",
    head_sha: f.qualified.source,
    path: ".github/workflows/promote-release.yml",
  };
  const job = {
    id: 900,
    name: "npm",
    head_sha: run.head_sha,
    run_id: 80,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
  };
  const writer = {
    run,
    attempt: 1,
    job,
    inventory: { total_count: 1, jobs: [job] },
    artifact: {
      id: 200,
      name: "npm-operation-1",
      digest: `sha256:${"a".repeat(64)}`,
      size_in_bytes: 100,
    },
    files: { "effects.jsonl": file(Buffer.from("original writer bytes\n")) },
  };
  Object.assign(job, {
    runner_id: 77,
    started_at: "2026-11-10T00:00:00Z",
    completed_at: "2026-11-10T00:01:00Z",
    steps: [],
  });
  const checkpoint = {
    schemaVersion: 1,
    repository: run.repository.full_name,
    complete: true,
    writers: [writer],
    writerAttempts: [{ run, inventory: writer.inventory }],
    targetQualification: {
      qualified: f.qualified,
      qualificationBase64: qualifiedBytes.toString("base64"),
      qualificationSha256: hash(qualifiedBytes),
      files,
      archive: { releaseId: 70, immutable: true, assets: f.assets },
      providers: [f.candidate, f.publication].map(
        ({ data, expected }, index) => ({
          ...data,
          artifacts: [
            {
              id: 100 + index,
              digest: `sha256:${"b".repeat(64)}`,
              workflow_run: {
                id: Number(expected.run),
                head_sha: expected.source,
              },
            },
          ],
        }),
      ),
    },
  };
  const reference = {
    ref: "refs/tags/release-history-fixture",
    object: { type: "tag", sha: "c".repeat(40) },
  };
  const payload = `object ${"d".repeat(40)}\ntype commit\ntag release-history-fixture\ntagger History <history@example.test> 1 +0000\n\nRetained original evidence\n`;
  const annotation = {
    sha: reference.object.sha,
    tag: "release-history-fixture",
    object: { type: "commit", sha: "d".repeat(40) },
    verification: {
      verified: true,
      reason: "valid",
      payload,
      signature: native("ssh-keygen", ["-Y", "sign", "-f", key, "-n", "git"], {
        input: payload,
      }),
    },
  };
  const verify = (
    value,
    serialize = (record) => Buffer.from(JSON.stringify(record)),
    versionCommand,
  ) => {
    const bytes = serialize(value);
    return verifySignedCheckpoint(bytes, {
      reference,
      annotation,
      signerPolicy: policy,
      command: (executable, args, options) => {
        if (executable === "git" && args[0] === "show") return bytes;
        if (executable === "git" && versionCommand)
          return versionCommand(executable, args);
        assert.equal(executable, "ssh-keygen");
        return native(executable, args, options);
      },
    });
  };
  /** A complete original target record for another qualified fixture. */
  const target = (fixture) => {
    const bytes = Buffer.from(
      JSON.stringify(fixture.qualified, null, 2) + "\n",
    );
    return {
      qualified: fixture.qualified,
      qualificationBase64: bytes.toString("base64"),
      qualificationSha256: hash(bytes),
      files: Object.fromEntries(
        readdirSync(fixture.input)
          .filter((name) => !name.endsWith(".tgz"))
          .map((name) => [name, file(readFileSync(join(fixture.input, name)))]),
      ),
      archive: { releaseId: 60, immutable: true, assets: fixture.assets },
      providers: [fixture.candidate, fixture.publication].map(
        ({ data, expected }, index) => ({
          ...data,
          artifacts: [
            {
              id: 300 + index,
              digest: `sha256:${"b".repeat(64)}`,
              workflow_run: {
                id: Number(expected.run),
                head_sha: expected.source,
              },
            },
          ],
        }),
      ),
    };
  };
  return {
    f,
    root,
    policy,
    file,
    run,
    writer,
    checkpoint,
    reference,
    annotation,
    verify,
    target,
  };
}

test("compressed signed history admits the complete original target and writer evidence", (t) => {
  const h = signedCheckpointHarness(t);
  assert.deepEqual(
    h.verify(h.checkpoint, encodeHistoryCheckpoint),
    h.checkpoint,
  );
});

test("the signed checkpoint harness rejects a cryptographically invalid signature", (t) => {
  const h = signedCheckpointHarness(t);
  h.annotation.verification.payload += "altered after signing";
  assert.throws(
    () => h.verify(h.checkpoint, encodeHistoryCheckpoint),
    /ssh-keygen failed/u,
  );
});

test("history retains admission receipts and locks without copying immutable verbose evidence", (t) => {
  const h = signedCheckpointHarness(t);
  const directory = join(h.root, "retention-selection");
  mkdirSync(directory);
  const required = [
    "release-manifest.json",
    "publication-origins.json",
    "signed-tag.json",
    "registry-lane.json",
    "public-recipient-root-package-lock.json",
    "stage-core-reconciliation.json",
  ];
  const omitted = [
    "package.tgz",
    "source.tar",
    "performance-driver.stdout.txt",
    "performance-qualification.json",
  ];
  for (const name of [...required, ...omitted])
    writeFileSync(join(directory, name), name);
  const files = retainedQualificationFiles(
    {
      reports: { "registry-lane.json": {} },
      evidence: Object.fromEntries(
        [...required.slice(4), ...omitted].map((name) => [
          name,
          "a".repeat(64),
        ]),
      ),
    },
    directory,
  );
  assert.deepEqual(Object.keys(files).sort(), required.sort());
  for (const [name, file] of Object.entries(files))
    assert.equal(Buffer.from(file.base64, "base64").toString(), name);
});

test("expiry fallback requires a complete owner-signed history AND separate original target qualification", (t) => {
  const {
    f,
    root,
    policy,
    file,
    run,
    writer,
    checkpoint,
    reference,
    annotation,
    verify,
  } = signedCheckpointHarness(t);
  const admitted = verify(checkpoint);
  const original = retainedArtifact([admitted], 200, {
    name: "npm-operation-1",
    run: "80",
    attempt: "1",
    controller: run.head_sha,
    workflow: run.path,
    job: "npm",
  });
  const restored = join(root, "restored");
  restoreRetainedFiles(restored, original);
  verifyRetainedFiles(restored, original);
  assertRetainedArtifactIdentity({ ...writer.artifact, expired: true }, writer);
  assert.throws(() =>
    assertRetainedArtifactIdentity(
      { ...writer.artifact, digest: `sha256:${"c".repeat(64)}` },
      writer,
    ),
  );
  for (const mutate of [
    (value) => {
      delete value.targetQualification;
    },
    (value) => {
      value.writers = [];
    },
    (value) => {
      const second = { ...value.writers[0].job, id: 901, name: "github" };
      value.writerAttempts[0].inventory = {
        total_count: 2,
        jobs: [value.writers[0].job, second],
      };
      value.writers[0].inventory = value.writerAttempts[0].inventory;
    },
    (value) => {
      value.complete = false;
    },
    (value) => {
      delete value.targetQualification.files[
        Object.keys(value.targetQualification.qualified.evidence).find((name) =>
          name.endsWith("-package-lock.json"),
        )
      ];
    },
    (value) => {
      value.targetQualification.providers[0].jobs.jobs.pop();
    },
  ]) {
    const changed = structuredClone(checkpoint);
    mutate(changed);
    assert.throws(() => verify(changed), String(mutate));
  }
  assert.throws(() =>
    verifySignedCheckpoint(Buffer.from(JSON.stringify(checkpoint)), {
      reference,
      annotation,
      signerPolicy: { ...policy, activeKeys: [] },
      command: () => Buffer.from(JSON.stringify(checkpoint)),
    }),
  );
  const conflict = structuredClone(writer);
  conflict.files["effects.jsonl"] = file(Buffer.from("replacement snapshot\n"));
  assert.throws(() => mergeWriterHistory([writer], [conflict]), /Conflicting/u);
});

test("an extended checkpoint keeps distinct stable and retired subjects attributable and replays both after expiry", async (t) => {
  const h = signedCheckpointHarness(t);
  const older = releaseFixture(t, true, undefined, "1.0.1");
  const stable = h.checkpoint.targetQualification;
  const retired = h.target(older);
  retired.archive.tagSha = "9".repeat(40);
  const extended = structuredClone(h.checkpoint);
  delete extended.targetQualification;
  Object.assign(extended, {
    schemaVersion: 2,
    targetQualifications: [stable, retired],
  });
  const admitted = h.verify(extended);
  assert.deepEqual(
    checkpointTargets(admitted).map((target) => target.qualified.version),
    ["1.0.2", "1.0.1"],
  );
  assert.deepEqual(
    checkpointTargets(h.verify(h.checkpoint)).map(
      (target) => target.qualificationSha256,
    ),
    [stable.qualificationSha256],
    "Single-target checkpoints keep their original reader",
  );
  // Replay uses only signed bytes and current immutable identities: no
  // Actions artifact or run is read for the retired subject.
  const reads = [];
  const api = async (path) => {
    reads.push(path);
    if (path === "git/ref/tags/v1.0.1")
      return { object: { type: "tag", sha: "9".repeat(40) } };
    if (path.startsWith("git/tags/")) return {};
    if (path === "releases/60")
      return {
        id: 60,
        tag_name: "v1.0.1",
        immutable: true,
        draft: false,
        prerelease: false,
        assets: structuredClone(retired.archive.assets),
      };
    throw new Error(`Unexpected replay read: ${path}`);
  };
  const identity = await admitRetiredQualification(
    {
      retired: {
        version: "1.0.1",
        source: older.qualified.source,
        manifestSha256: older.qualified.manifestSha256,
        qualificationSha256: retired.qualificationSha256,
        releaseId: 60,
        prerelease: false,
      },
    },
    {
      admitted: {
        qualified: stable.qualified,
        qualificationSha256: stable.qualificationSha256,
      },
      checkpoints: [admitted],
      api,
      verifyTag: () => {},
    },
  );
  assert.equal(identity.tagSha, "9".repeat(40));
  assert.deepEqual(reads, [
    "git/ref/tags/v1.0.1",
    `git/tags/${"9".repeat(40)}`,
    "releases/60",
  ]);
  for (const [reason, mutate] of [
    [
      "a subject stored twice",
      (value) => (value.targetQualifications = [stable, stable]),
    ],
    [
      "a mixed single and extended format",
      (value) => (value.targetQualification = stable),
    ],
    ["an empty target inventory", (value) => (value.targetQualifications = [])],
    [
      "an incomplete retired subject",
      (value) =>
        delete value.targetQualifications[1].files["release-manifest.json"],
    ],
    ["an unknown checkpoint format", (value) => (value.schemaVersion = 3)],
  ]) {
    const changed = structuredClone(extended);
    mutate(changed);
    assert.throws(() => h.verify(changed), undefined, reason);
  }
});

test("signed completed archives retain the original prepare artifact across reruns", (t) => {
  const h = signedCheckpointHarness(t);
  const writer = h.checkpoint.writers[0];
  const run = {
    ...writer.run,
    id: 810,
    path: ".github/workflows/github-release.yml",
    workflow_id: writerWorkflowIds["github-release"],
    run_attempt: 2,
    status: "completed",
    conclusion: "success",
  };
  const prepare = {
    ...writer.job,
    id: 421,
    name: "prepare",
    run_id: 810,
    run_attempt: 1,
  };
  const copied = { ...prepare, id: 422, run_attempt: 2 };
  const artifact = {
    id: 519,
    name: "archive-inputs-1",
    digest: "sha256:" + hash("the archived input"),
    size_in_bytes: 420,
    workflow_run: {
      id: 810,
      head_sha: run.head_sha,
      repository_id: run.repository.id,
      head_repository_id: run.head_repository.id,
    },
  };
  const archival = {
    run,
    attempt: 2,
    inventory: { total_count: 1, jobs: [copied] },
    prepare: { attempt: 1, job: prepare },
    artifact,
  };
  const read = (original) =>
    h.verify({
      ...h.checkpoint,
      targetQualification: {
        ...h.checkpoint.targetQualification,
        archival: original,
      },
    }).targetQualification.archival;
  assert.deepEqual(read(archival), archival);
  assert.throws(() =>
    read({ ...archival, artifact: { ...artifact, name: "archive-inputs-2" } }),
  );
  assert.throws(
    () =>
      read({
        ...archival,
        prepare: { ...archival.prepare, job: { ...prepare, runner_id: 777 } },
      }),
    /Archive prepare execution differs/u,
  );
  const historical = {
    ...archival,
    artifact: { ...artifact, name: "archive-inputs-2" },
  };
  delete historical.prepare;
  assert.deepEqual(read(historical), historical);
});

test("re-export preserves an authenticated subject despite a smaller current receipt selection", (t) => {
  const h = signedCheckpointHarness(t);
  const original = h.checkpoint.targetQualification;
  const current = structuredClone(original);
  current.files = Object.fromEntries(
    Object.entries(current.files).filter(
      ([name]) =>
        [
          "release-manifest.json",
          "publication-origins.json",
          "signed-tag.json",
        ].includes(name) ||
        Object.hasOwn(current.qualified.reports, name) ||
        name.endsWith("-package-lock.json"),
    ),
  );
  const selected = retainedCheckpointTarget(current, [h.verify(h.checkpoint)]);
  assert.equal(
    hash(Buffer.from(JSON.stringify(selected))),
    hash(Buffer.from(JSON.stringify(original))),
  );
  const exported = h.verify({
    ...h.checkpoint,
    targetQualification: selected,
  });
  assert.deepEqual(exported.targetQualification, original);
  for (const mutate of [
    (value) => {
      value.qualificationBase64 += "AA==";
    },
    (value) => {
      value.archive.releaseId++;
    },
    (value) => {
      value.archive.assets = [];
    },
  ]) {
    const changed = structuredClone(current);
    mutate(changed);
    assert.throws(() =>
      retainedCheckpointTarget(changed, [h.verify(h.checkpoint)]),
    );
  }
});
