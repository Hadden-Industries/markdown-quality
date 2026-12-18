// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { verifyStagingContinuation } from "../scripts/release-continuation.js";
import { acquirePublicationArtifact } from "../scripts/publication-artifact.js";
import { publicationUploadAcknowledgment } from "../scripts/publication-upload.js";
import { bindStagingReconciliation } from "../scripts/release-staging-evidence.js";
import { stageReleaseArchive } from "../scripts/stage-release-package.js";
import { createRepositoryReader } from "../scripts/github-evidence.js";
import { readEvidenceBytes } from "../scripts/download-evidence.js";
import { producerNpmCommand } from "../scripts/commands.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { consumer } from "./helpers.js";
import { qualificationZip } from "./native-upload-fixture.js";
import { stagedUpload } from "./publication-history-fixture.js";
import { publicTupleArguments } from "../scripts/verify-public-tuple.js";
import { releaseQualificationJobNames } from "../scripts/release-qualification.js";
import {
  archiveDigests,
  hash,
  verifyArchiveBytes,
} from "../scripts/release-bytes.js";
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
                  status: "completed",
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

function coreOnlyFixture() {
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
    conclusion: "success",
  }));
  input.candidate.jobs.total_count = input.candidate.jobs.jobs.length;
  input.review = {
    candidate: { run: String(input.candidate.run.id), attempt: "1" },
  };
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
  jobs.splice(1, 3);
  input.stage.jobs.total_count = jobs.length;
  jobs.at(-1).steps[0].name = "Stage core-only archive under reviewed channel";
  return input;
}

test("the core-only first stage admits its one original effect with no companion recovery", () => {
  const input = coreOnlyFixture();
  const result = verifyStagingContinuation(input);
  assert.deepEqual(
    result.origins.records,
    JSON.parse(input.origins.bytes).records,
  );
  assert.equal(result.staging.skippedJobs, undefined);
  assert.ok(
    !publicTupleArguments("fixture", result).includes("--recovery-run"),
  );
  input.stage.jobs.jobs.push({ ...input.stage.jobs.jobs[0], name: "retained" });
  input.stage.jobs.total_count++;
  assert.throws(
    () => verifyStagingContinuation(input),
    /Unexpected or omitted release jobs/u,
  );
});

test("core-only continuation keeps the owner-reviewed qualification attempt", () => {
  const input = coreOnlyFixture();
  assert.equal(verifyStagingContinuation(input).qualification.attempt, "1");
  input.candidate.run.run_attempt = 2;
  for (const job of input.candidate.jobs.jobs) job.run_attempt = 2;
  assert.throws(
    () => verifyStagingContinuation(input),
    /qualification attempt differs from owner review/u,
  );
});

test("the stock stage acknowledgement authenticates original ZIP bytes for registry continuation and archival", async (t) => {
  const input = coreOnlyFixture();
  const [core] = input.release.archives;
  const temporary = consumer(t, {
    "package/package.json": JSON.stringify({
      name: core.package,
      version: core.version,
    }),
  });
  const packageRoot = join(temporary, "package");
  const result = JSON.parse(
    producerNpmCommand(
      [
        "pack",
        "--offline",
        "--ignore-scripts",
        "--json",
        "--cache=" + join(temporary, "npm-cache"),
      ],
      { cwd: packageRoot },
    ),
  );
  const [packed] = Array.isArray(result) ? result : Object.values(result);
  const tarballPath = join(packageRoot, packed.filename);
  const tarball = readFileSync(tarballPath);
  Object.assign(core, {
    filename: packed.filename,
    ...archiveDigests(tarball),
  });
  const manifest = Buffer.from(
    // json-identity-contract: bytes; owner: stage transport fixture; reason: The authored manifest bytes are hashed and carried unchanged through the original stage ZIP.
    JSON.stringify(input.release),
  );
  input.manifestSha = hash(manifest);
  const map = JSON.parse(input.origins.bytes);
  map.manifestSha = input.manifestSha;
  const origins = Buffer.from(JSON.stringify(map));
  input.originsSha = hash(origins);
  const [origin] = map.records;
  const journalDirectory = join(temporary, "staging-journal");
  const staged = stageReleaseArchive({
    archive: core,
    path: tarballPath,
    journalDirectory,
    origin,
    channel: map.decision.channel,
    decision: map.decision,
    command: () =>
      JSON.stringify({
        [core.package]: {
          name: core.package,
          version: core.version,
          integrity: core.integrity,
          stageId: "10000000-0000-4000-8000-000000000001",
        },
      }),
  });
  const journal = readFileSync(join(journalDirectory, "core.jsonl"));
  const zip = qualificationZip(t, {
    "frozen-release/release-manifest.json": manifest,
    "frozen-release/publication-origins.json": origins,
    ["frozen-release/" + core.filename]: tarball,
    "staging-journal/core.jsonl": journal,
  });
  const run = input.stage.run;
  run.repository.id = 3;
  run.head_repository = { ...run.repository };
  const writer = input.stage.jobs.jobs.at(-1);
  Object.assign(writer, { id: 1100, completed_at: "2026-12-03T11:00:00Z" });
  const acknowledgement = {
    id: 710,
    name: "publication-source-and-manifest-1",
    digest: "sha256:" + hash(zip),
  };
  const upload = stagedUpload(writer, acknowledgement);
  writer.steps.push(upload.step);
  const original = {
    ...acknowledgement,
    size_in_bytes: zip.length,
    expired: false,
    workflow_run: {
      id: run.id,
      repository_id: 3,
      head_repository_id: 3,
      head_sha: run.head_sha,
    },
  };
  const attempt = "/actions/runs/11/attempts/1";
  const logs = "/actions/jobs/1100/logs";
  const artifact = "/actions/artifacts/710";
  const storage = "https://fixture.blob.core.windows.net/stage.zip";
  const provider = ({
    first = original,
    second = first,
    bytes = zip,
    log = upload.log,
  } = {}) => {
    let observations = 0;
    const calls = [];
    const read = createRepositoryReader({
      repository: run.repository.full_name,
      token: "fixture-token",
      fetchImpl: async (target, options) => {
        if (String(target) === storage) {
          calls.push("storage");
          assert.equal(options.headers, undefined);
          return new Response(bytes);
        }
        const url = new URL(target);
        assert.equal(url.origin, "https://api.github.com");
        const path =
          url.pathname.slice(("/repos/" + run.repository.full_name).length) +
          url.search;
        calls.push(path);
        if (path === attempt) return Response.json(run);
        if (path === attempt + "/jobs?per_page=100")
          return Response.json(input.stage.jobs);
        if (path === logs) return new Response(log);
        if (path === artifact)
          return Response.json(++observations === 1 ? first : second);
        assert.equal(path, artifact + "/zip");
        return new Response(null, {
          status: 302,
          headers: { Location: storage },
        });
      },
    });
    return { calls, read };
  };
  assert.deepEqual(
    await publicationUploadAcknowledgment(
      writer,
      original.name,
      provider().read,
    ),
    acknowledgement,
  );
  for (const phase of ["registry", "archive"]) {
    const destination = join(temporary, phase);
    const { read, calls } = provider();
    const retained = await acquirePublicationArtifact({
      runId: run.id,
      attempt: 1,
      destination,
      read,
    });
    assert.deepEqual(retained.artifact, { ...original, admissionOnly: false });
    assert.deepEqual(calls, [
      attempt,
      attempt + "/jobs?per_page=100",
      logs,
      artifact,
      artifact + "/zip",
      "storage",
      artifact,
    ]);
    const file = (name) => readFileSync(join(destination, name));
    const receivedManifest = file("frozen-release/release-manifest.json");
    assert.deepEqual(receivedManifest, manifest);
    const release = JSON.parse(receivedManifest);
    verifyArchiveBytes(
      file("frozen-release/" + core.filename),
      release.archives[0],
    );
    const continuation = verifyStagingContinuation({
      ...input,
      release,
      origins: { bytes: file("frozen-release/publication-origins.json") },
      stage: { ...input.stage, run: retained.run, jobs: retained.inventory },
    });
    assert.deepEqual(continuation.origins.records, [origin]);
    if (phase === "archive") {
      const observed = bindStagingReconciliation(
        file("staging-journal/core.jsonl"),
        core,
        origin,
        {
          channel: map.decision.channel,
          decision: map.decision,
          publication: { run: "12", attempt: "1" },
          reports: {
            "registry-proof.json": {
              qualification: "public registry",
              sha256: hash("fixture registry report"),
            },
          },
        },
      );
      assert.equal(observed.journalSha256, hash(journal));
      assert.equal(observed.requestState, staged.state);
    }
  }

  const wrongBody = Buffer.from(zip);
  wrongBody[0] ^= 0x01;
  for (const [invalid, diagnostic] of [
    [{ bytes: wrongBody }, /sha256/u],
    [
      { first: { ...original, size_in_bytes: zip.length + 1 } },
      /Expected values/u,
    ],
    [
      { second: { ...original, size_in_bytes: zip.length + 1 } },
      /Expected values/u,
    ],
    [
      {
        log: stagedUpload(writer, {
          ...acknowledgement,
          digest: "sha256:" + "0".repeat(64),
        }).log,
      },
      /digest differs from the original acknowledgment/u,
    ],
  ]) {
    const destination = join(temporary, "rejected");
    await assert.rejects(
      acquirePublicationArtifact({
        runId: run.id,
        attempt: 1,
        destination,
        read: provider(invalid).read,
      }),
      diagnostic,
    );
    assert.ok(!existsSync(destination));
  }
  const supplied = provider();
  await assert.rejects(
    readEvidenceBytes({
      id: original.id,
      expectedArtifact: { ...original, size_in_bytes: zip.length + 1 },
      read: supplied.read,
      runId: run.id,
      repositoryId: 3,
      headSha: run.head_sha,
    }),
    /size differs from the original acknowledgment/u,
  );
  assert.deepEqual(supplied.calls, [artifact]);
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
