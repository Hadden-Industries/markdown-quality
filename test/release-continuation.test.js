// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { verifyStagingContinuation } from "../scripts/release-continuation.js";
import { publicTupleArguments } from "../scripts/verify-public-tuple.js";
import { releaseQualificationJobNames } from "../scripts/release-qualification.js";
import { hash } from "../scripts/release-bytes.js";
import { nodeSupport } from "../scripts/node-matrix.js";
import { ubuntuRunner, windowsRunner } from "../scripts/runner-policy.js";
import { fixtureJobLabels, nodeMatrixFixture } from "./node-matrix-fixture.js";

function fixture() {
  const source = "a".repeat(40),
    control = "b".repeat(40),
    manifestSha = "c".repeat(64);
  const matrix = nodeMatrixFixture();
  const controlUbuntu =
    ubuntuRunner() === "ubuntu-24.04" ? "ubuntu-26.04" : "ubuntu-24.04";
  const archives = ["win32-x64", "linux-x64", "core"].map((name) => ({
    name,
    package:
      "@hadden-industries/markdown-quality" +
      (name === "core" ? "" : `-${name}`),
  }));
  const release = {
    version: "2.0.0",
    source: { head: source, clean: true },
    qualificationMatrix: matrix,
    runtimePolicy: nodeSupport,
    archives,
  };
  const provider = (id, path, head, names) => ({
    run: {
      id,
      run_attempt: 1,
      head_sha: head,
      path,
      event: "workflow_dispatch",
      head_branch: "main",
      status: "completed",
      conclusion: "success",
      repository: { full_name: "Hadden-Industries/markdown-quality" },
    },
    jobs: {
      total_count: names.length,
      jobs: names.map((name) => ({
        name,
        run_id: id,
        run_attempt: 1,
        head_sha: head,
        labels: fixtureJobLabels(name),
        status: "completed",
        conclusion: name === "candidate / shared" ? "skipped" : "success",
        steps:
          name === "stage"
            ? [
                {
                  name: "Stage coherent core under pilot",
                  conclusion: "success",
                },
              ]
            : [],
      })),
    },
  });
  const map = {
    schemaVersion: 1,
    version: release.version,
    artifactSource: source,
    manifestSha,
    candidateRun: "10",
    controlSource: control,
    run: "11",
    attempt: "1",
    recovery: { run: "9", attempt: "1", originsSha256: "d".repeat(64) },
    records: archives.map(({ package: packageName }, index) => ({
      package: packageName,
      source: index === 2 ? control : source,
      run: index === 2 ? "11" : "9",
      attempt: "1",
      state: index === 2 ? "planned" : "retained",
    })),
  };
  const bytes = Buffer.from(JSON.stringify(map));
  return {
    release,
    manifestSha,
    origins: { bytes },
    originsSha: hash(bytes),
    candidate: provider(
      10,
      ".github/workflows/release-qualification.yml",
      source,
      releaseQualificationJobNames(matrix, nodeSupport),
    ),
    stage: {
      ...provider(11, ".github/workflows/publish.yml", control, [
        "admit",
        "review",
        `retained (${windowsRunner()})`,
        `retained (${controlUbuntu})`,
        "stage",
      ]),
      runnerPolicy: {
        source: control,
        ubuntu: controlUbuntu,
        windows: windowsRunner(),
      },
    },
  };
}

test("public qualification admits the original source through a later reviewed core continuation", () => {
  const input = fixture(),
    result = verifyStagingContinuation(input);
  assert.equal(result.qualification.source, "a".repeat(40));
  assert.equal(result.staging.source, "b".repeat(40));
  assert.ok(
    result.staging.jobs.includes(
      `retained (${input.stage.runnerPolicy.ubuntu})`,
    ),
  );
  assert.notEqual(
    input.stage.runnerPolicy.ubuntu,
    ubuntuRunner(input.release.runtimePolicy),
  );
  assert.deepEqual(
    result.origins.records.map(({ run }) => run),
    ["9", "9", "11"],
  );
});

test("the core-only first stage admits its one original effect with no companion recovery", () => {
  const input = fixture();
  const core = { ...input.release.archives.at(-1), version: "4.0.0" };
  input.release = {
    ...input.release,
    schemaVersion: 2,
    version: "4.0.0",
    archives: [core],
  };
  const candidateTemplate = input.candidate.jobs.jobs[0];
  input.candidate.jobs.jobs = releaseQualificationJobNames(
    input.release.qualificationMatrix,
    nodeSupport,
    "fresh",
    input.release.version,
  ).map((name) => ({
    ...candidateTemplate,
    name,
    labels:
      name === "wasm-verifiers / verifiers"
        ? [windowsRunner()]
        : fixtureJobLabels(name),
    conclusion: name === "fresh / native" ? "skipped" : "success",
  }));
  input.candidate.jobs.total_count = input.candidate.jobs.jobs.length;
  const map = JSON.parse(input.origins.bytes);
  const review = {
    channel: "pilot",
    reviewSha256: "e".repeat(64),
    operationId: "fixture-modern-stage",
  };
  const subjects = {
    ...map,
    schemaVersion: 2,
    version: input.release.version,
    recovery: null,
    decision: review,
    records: [{ ...map.records.at(-1), reviewSha256: review.reviewSha256 }],
  };
  input.origins.bytes = Buffer.from(JSON.stringify(subjects));
  input.originsSha = hash(input.origins.bytes);
  const jobs = input.stage.jobs.jobs;
  jobs[1].name = "decision";
  jobs.splice(2, 2, {
    ...jobs[2],
    name: "retained",
    labels: [],
    conclusion: "skipped",
  });
  input.stage.jobs.total_count = jobs.length;
  jobs.at(-1).steps[0].name = "Stage core-only archive under reviewed channel";
  const result = verifyStagingContinuation(input);
  assert.deepEqual(result.origins.records, subjects.records);
  assert.deepEqual(result.staging.skippedJobs, ["retained"]);
  assert.ok(
    !publicTupleArguments("fixture", result).includes("--recovery-run"),
  );
  jobs[2].steps.push({ name: "Unattributed stage", conclusion: "success" });
  assert.throws(
    () => verifyStagingContinuation(input),
    /Skipped prerequisite contained/u,
  );
});

test("public continuation keeps the build source distinct from the qualified landed commit", () => {
  const input = fixture();
  const landed = "c".repeat(40);
  input.release.source.tree = "d".repeat(40);
  input.release.promotion = {
    schemaVersion: 1,
    buildCommit: input.release.source.head,
    releaseCommit: landed,
    tree: input.release.source.tree,
    parents: ["e".repeat(40), "f".repeat(40)],
    buildManifestSha256: "1".repeat(64),
    proofSha256: "2".repeat(64),
    run: 71,
    attempt: 1,
    pullRequest: 17,
  };
  input.candidate.run.head_sha = landed;
  const template = input.candidate.jobs.jobs[0];
  input.candidate.jobs.jobs = [
    "resolve",
    "fresh",
    "security",
    "distribution",
    "qualified",
  ].map((name) => ({
    ...template,
    name,
    head_sha: landed,
    conclusion: name === "fresh" ? "skipped" : "success",
  }));
  input.candidate.jobs.total_count = input.candidate.jobs.jobs.length;
  const result = verifyStagingContinuation(input);
  assert.equal(result.qualification.source, landed);
  assert.equal(result.qualification.qualificationMode, "reused");
  assert.equal(result.origins.artifactSource, input.release.source.head);
});

test("ordinary CI, skipped gates, missing core requests and substituted origins cannot qualify public release", () => {
  for (const change of [
    (f) => (f.candidate.run.event = "push"),
    (f) =>
      (f.candidate.jobs.jobs.find(
        ({ name }) => name === "security",
      ).conclusion = "skipped"),
    (f) =>
      (f.stage.jobs.jobs.find(
        ({ name }) => name === "stage",
      ).steps[0].conclusion = "skipped"),
    (f) => (f.stage.jobs.jobs[1].head_sha = "f".repeat(40)),
    (f) =>
      (f.stage.jobs.jobs.find(({ name }) => name === "review").conclusion =
        "skipped"),
    (f) => (f.originsSha = "e".repeat(64)),
    (f) => (f.stage.run.status = "in_progress"),
    (f) => (f.stage.runnerPolicy.source = "f".repeat(40)),
    (f) => (f.stage.runnerPolicy.ubuntu = ubuntuRunner()),
  ]) {
    const input = fixture();
    change(input);
    assert.throws(() => verifyStagingContinuation(input));
  }
});

test("an expected Ubuntu job name cannot conceal a different GitHub runner", () => {
  for (const key of ["candidate", "stage"]) {
    const input = fixture();
    const job = input[key].jobs.jobs.find(({ labels }) =>
      labels.some((label) => label.startsWith("ubuntu-")),
    );
    assert.ok(job);
    job.labels = [
      key === "candidate" ? input.stage.runnerPolicy.ubuntu : ubuntuRunner(),
    ];
    assert.throws(
      () => verifyStagingContinuation(input),
      /runner labels differ/u,
    );
  }
});

test("staging binds the Windows retained lane to its original controller", () => {
  const input = fixture();
  const retained = input.stage.jobs.jobs.find(({ name }) =>
    name.startsWith("retained (windows-"),
  );
  const original = retained.name;
  retained.name = "retained (windows-latest)";
  retained.labels = ["windows-latest"];
  assert.throws(
    () => verifyStagingContinuation(input),
    /Missing or duplicate required job/u,
  );
  input.stage.runnerPolicy.windows = "windows-2025";
  assert.ok(
    verifyStagingContinuation(input).staging.jobs.includes(retained.name),
  );
  retained.name = original;
  assert.throws(
    () => verifyStagingContinuation(input),
    /Missing or duplicate required job/u,
  );
});

test("a Visual Studio lane rejects a provider reporting a different Windows image label", () => {
  for (const key of ["candidate", "stage"]) {
    const input = fixture();
    const job = input[key].jobs.jobs.find(({ labels }) =>
      labels.includes(windowsRunner()),
    );
    assert.ok(job);
    job.labels = ["windows-2025"];
    assert.throws(
      () => verifyStagingContinuation(input),
      /runner labels differ/u,
    );
  }
});

test("a successful reconciliation retains an already approved core without staging it again", () => {
  const input = fixture();
  const map = JSON.parse(input.origins.bytes);
  map.records[2] = { ...map.records[2], state: "retained", run: "9" };
  input.origins.bytes = Buffer.from(JSON.stringify(map));
  input.originsSha = hash(input.origins.bytes);
  const effect = input.stage.jobs.jobs.find(({ name }) => name === "stage");
  effect.steps[0].conclusion = "skipped";
  assert.equal(verifyStagingContinuation(input).origins.records[2].run, "9");
  effect.steps[0].conclusion = "success";
  assert.throws(() => verifyStagingContinuation(input), /retained/u);
});
