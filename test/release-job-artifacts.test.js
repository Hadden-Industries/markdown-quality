// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acquireCandidateArchive } from "../scripts/download-release-archive.js";
import { releaseQualificationJobNames } from "../scripts/release-qualification.js";
import {
  nodeSupport,
  resolveQualificationMatrix,
} from "../scripts/node-matrix.js";
import { windowsRunner } from "../scripts/runner-policy.js";
import { fixtureJobLabels, nodeMatrixFixture } from "./node-matrix-fixture.js";
import {
  producedArtifacts,
  registryArtifactDimensions,
} from "../scripts/release-job-artifacts.js";
import {
  createQualificationEvidenceReader,
  createRepositoryReader,
  qualificationRequestLimit,
} from "../scripts/github-evidence.js";
import { consumer } from "./helpers.js";
import {
  acknowledgement,
  nativeCheck,
  qualificationArtifactProvider,
  qualificationZip,
} from "./native-upload-fixture.js";

function fixture() {
  const repo = { id: 77, full_name: "Hadden-Industries/markdown-quality" };
  const run = {
    id: 123,
    check_suite_id: 79,
    run_attempt: 2,
    repository: repo,
    head_repository: repo,
    head_sha: "a".repeat(40),
    head_branch: "main",
    event: "workflow_dispatch",
    status: "completed",
    path: ".github/workflows/release-registry.yml",
  };
  const rows = (attempt) =>
    ["admit", "registry (windows, 26)", "security"].map((name, i) => {
      const original = i === 0 ? 1 : attempt;
      return {
        id: attempt * 10 + i,
        check_run_url:
          "https://api.github.com/repos/" +
          repo.full_name +
          "/check-runs/" +
          (attempt * 10 + i + 700),
        name,
        run_id: 123,
        run_attempt: attempt,
        head_sha: run.head_sha,
        runner_id: original * 10 + i,
        started_at: `2026-11-01T00:0${original}:00Z`,
        completed_at: `2026-11-01T00:0${original}:10Z`,
        status: "completed",
        conclusion: "success",
        steps: [
          {
            name: "Retain recipient security inputs for this execution",
            status: "completed",
            conclusion: "success",
          },
        ],
      };
    });
  const earlier = { jobs: rows(1), total_count: 3 },
    latest = { jobs: rows(2), total_count: 3 };
  const assets = new Map([
    ["public-release-inputs-1", 100],
    ["recipient-windows-2", 101],
    ["public-release-security-2", 102],
  ]);
  const acquired = [],
    lookups = [];
  const fault = {};
  const digest = "sha256:" + "a".repeat(64);
  const completed = [earlier.jobs[0], latest.jobs[1], latest.jobs[2]];
  const roles = [
    "public-release-inputs",
    "recipient-windows",
    "public-release-security",
  ];
  const read = async (path) => {
    lookups.push(path);
    if (path === "/actions/runs/123/attempts/1/jobs?per_page=100")
      return earlier;
    if (path.startsWith("/check-runs/")) {
      const match = /check-runs\/(\d+)(\/annotations)?/u.exec(path);
      const slot = completed.findIndex((job) =>
        job.check_run_url.endsWith("/" + match[1]),
      );
      assert.ok(slot >= 0);
      const job = completed[slot];
      if (!match[2]) {
        const check = nativeCheck(run, job, fault.noAck ? 0 : 1);
        if (fault.crossJob)
          check.details_url = check.details_url.replace(/\d+$/u, "201");
        return check;
      }
      return [
        acknowledgement({
          run,
          job,
          id: slot + 100,
          digest,
          role: roles[slot],
          workflow: run.path,
        }),
      ];
    }
    if (path.startsWith("/actions/artifacts/")) {
      const id = Number(path.split("/").at(-1));
      if (fault.denial)
        throw Object.assign(new Error("Forbidden native artifact"), {
          httpStatus: 403,
        });
      const name = [...assets].find(([, value]) => value === id)?.[0];
      return {
        id: fault.submittedId ?? id,
        name,
        digest: fault.submittedDigest ?? digest,
        size_in_bytes: 43,
        expired: fault.expired ?? false,
        expires_at: "2099-12-03T00:00:00Z",
        // OwlAPI confirmed that a genuine upload can appear one second after
        // the original job, even when GitHub copies that job under a new ID.
        created_at:
          id === 100 ? "2026-11-01T00:01:11Z" : "2026-11-01T00:02:11Z",
        workflow_run: {
          id: run.id,
          repository_id: repo.id,
          head_repository_id: repo.id,
          head_sha: run.head_sha,
        },
      };
    }
    assert.fail("Unexpected historical artifact lookup: " + path);
  };
  const acquire = () =>
    producedArtifacts(
      { run, jobs: latest },
      {
        read,
        download: async (options) => {
          acquired.push([
            options.id,
            options.expectedArtifact.name,
            options.runId,
            options.headSha,
          ]);
        },
      },
    );
  return { run, earlier, latest, assets, acquired, acquire, lookups, fault };
}

test("registry evidence selects the original immutable artifact for each latest successful job", async () => {
  const f = fixture(),
    acquire = f.acquire();
  let original;
  await acquire("admit", "public-release-inputs", "frozen", {
    onOriginalJob: (job) => {
      original = job;
    },
  });
  assert.equal(original.id, f.earlier.jobs[0].id);
  assert.equal(original.run_attempt, 1);
  await acquire("registry (windows, 26)", "recipient-windows", "inputs", {
    recipient: true,
  });
  await acquire("security", "public-release-security", "security");
  assert.deepEqual(
    f.acquired.map((a) => a.slice(0, 2)),
    [
      [100, "public-release-inputs-1"],
      [101, "recipient-windows-2"],
      [102, "public-release-security-2"],
    ],
  );
  assert.ok(f.acquired.every((a) => a[2] === 123 && a[3] === f.run.head_sha));
});

test("an absent modern recipient artifact cannot fall back to a stale legacy name", async () => {
  const f = fixture();
  f.fault.noAck = true;
  await assert.rejects(
    f.acquire()("registry (windows, 26)", "recipient-windows", "unused", {
      recipient: true,
    }),
    /Missing native upload acknowledgement/u,
  );
  assert.equal(f.acquired.length, 0);
  assert.ok(f.lookups.every((path) => !path.includes("artifacts?name")));
});

test("the genuine late artifact remains bound to the copied job's original check", async () => {
  const f = fixture();
  await f.acquire()("admit", "public-release-inputs", "frozen");
  assert.deepEqual(f.acquired[0].slice(0, 2), [100, "public-release-inputs-1"]);
  assert.ok(f.lookups.includes("/check-runs/710"));
  assert.ok(!f.lookups.includes("/check-runs/720"));
});

test("native producers reject cross-job notices, wrong digests, expiry and ordinary denial", async () => {
  for (const [fault, value, message] of [
    ["crossJob", true, /another job execution/u],
    ["submittedId", 701, /Expected values/u],
    ["submittedDigest", "sha256:" + "b".repeat(64), /digest differs/u],
    ["expired", true, /expired/u],
    ["denial", true, /Forbidden native artifact/u],
  ]) {
    const f = fixture();
    f.fault[fault] = value;
    await assert.rejects(
      f.acquire()("admit", "public-release-inputs", "unused"),
      message,
    );
    assert.deepEqual(f.acquired, []);
    assert.ok(f.lookups.every((path) => !path.includes("artifacts?name")));
  }
});

test("a relabelled success cannot obscure an intervening failed execution", async () => {
  const f = fixture();
  const third = structuredClone(f.latest);
  for (const job of third.jobs) job.run_attempt = 3;
  const failed = f.latest.jobs[0];
  failed.conclusion = "failure";
  failed.runner_id++;
  const acquire = producedArtifacts(
    { run: { ...f.run, run_attempt: 3 }, jobs: third },
    {
      read: async (path) => {
        if (path.endsWith("/attempts/1/jobs?per_page=100")) return f.earlier;
        if (path.endsWith("/attempts/2/jobs?per_page=100")) return f.latest;
        assert.fail("Superseded job cannot authorize an artifact read");
      },
    },
  );
  await assert.rejects(
    acquire("admit", "public-release-inputs", "unused"),
    /superseded/u,
  );
});

test("an older successful producer cannot replace missing, failed, ambiguous or foreign release evidence", async () => {
  for (const fault of [
    "missing",
    "failed",
    "duplicate",
    "foreign",
    "truncated",
    "unobservable",
  ]) {
    const f = fixture();
    if (fault === "missing") f.latest.jobs.splice(2, 1);
    if (fault === "failed") f.latest.jobs[2].conclusion = "failure";
    if (fault === "duplicate") {
      f.latest.jobs.push(f.latest.jobs[2]);
      f.latest.total_count++;
    }
    if (fault === "foreign") f.latest.jobs[2].head_sha = "b".repeat(40);
    if (fault === "truncated") f.earlier.total_count++;
    if (fault === "unobservable") delete f.latest.jobs[2].runner_id;
    await assert.rejects(async () =>
      f.acquire()("security", "public-release-security", "unused"),
    );
    assert.equal(f.acquired.length, 0);
  }
});

test("the archival acquisition opens all 26 artifacts of a fresh 2×4 matrix within one production budget", async (t) => {
  const owns = { id: 77, full_name: "Hadden-Industries/markdown-quality" };
  const { os: platforms, node: runtimes } = resolveQualificationMatrix();
  const { reference } = nodeSupport;
  const registryWorkflow = ".github/workflows/release-registry.yml";
  const qualificationWorkflow = ".github/workflows/release-qualification.yml";
  const lanes = platforms.flatMap((os) => runtimes.map((node) => [os, node]));
  const provider = qualificationArtifactProvider();
  const expectedContents = "verified redirected release artifact\n";
  const bytes = qualificationZip(t, { "record.txt": expectedContents });
  const register = (id, path, names) => {
    const run = {
      id,
      path,
      repository: owns,
      head_repository: owns,
      head_sha: "a".repeat(40),
      check_suite_id: id + 40,
      event: "workflow_dispatch",
      head_branch: "main",
      run_attempt: 4,
      status: "completed",
      conclusion: "success",
    };
    const original = names.map((name, index) => {
      const job = id * 100 + index;
      return {
        id: job,
        name,
        run_id: id,
        run_attempt: 1,
        head_sha: run.head_sha,
        runner_id: job,
        status: "completed",
        conclusion: "success",
        started_at: "2026-12-03T11:00:00Z",
        completed_at: "2026-12-03T11:15:00Z",
        check_run_url:
          "https://api.github.com/repos/" +
          owns.full_name +
          "/check-runs/" +
          (job + 6000),
      };
    });
    let latest;
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const jobs =
        attempt === 1
          ? original
          : original.map((job) => ({
              ...job,
              id: job.id + 100 * attempt,
              run_attempt: attempt,
              check_run_url:
                "https://api.github.com/repos/" +
                owns.full_name +
                "/check-runs/" +
                (job.id + 6000 + 100 * attempt),
            }));
      latest = { total_count: jobs.length, jobs };
      provider.source.set(
        `/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`,
        latest,
      );
    }
    return { run, jobs: latest, original };
  };
  const registry = register(101, registryWorkflow, [
    "admit",
    ...lanes.map(([os, node]) => `registry (${os}, ${node})`),
    "security",
  ]);
  const candidate = register(102, qualificationWorkflow, [
    ...lanes.map(
      ([os, node]) => `fresh / product / Qualify ${os} / Node ${node}`,
    ),
    "security",
    "distribution",
  ]);
  const tasks = [];
  const retain = (owner, jobName, stem, options = {}) => {
    const job = owner.original.find(({ name }) => name === jobName);
    const name = options.fixedName ? stem : stem + "-1";
    provider.add({
      run: owner.run,
      job,
      role: stem,
      name,
      workflow: options.producerWorkflow ?? owner.run.path,
      pad: stem === "public-release-inputs" ? 100 : 0,
      bytes,
    });
    tasks.push({ owner, jobName, stem, options });
  };
  retain(registry, "admit", "public-release-inputs");
  for (const [os, node] of lanes) {
    const job = `fresh / product / Qualify ${os} / Node ${node}`;
    const source = {
      fixedName: true,
      producerWorkflow: ".github/workflows/qualification.yml",
    };
    retain(
      candidate,
      job,
      node === reference ? "candidate-" + os : `candidate-${os}-${node}`,
      source,
    );
    retain(registry, `registry (${os}, ${node})`, `registry-${os}-${node}`);
    if (node === reference) {
      retain(candidate, job, "recipient-" + os, source);
      retain(candidate, job, "performance-" + os, source);
      retain(registry, `registry (${os}, ${node})`, "recipient-" + os, {
        recipient: true,
      });
    }
  }
  retain(candidate, "distribution", "release-distribution");
  retain(candidate, "security", "release-security");
  retain(registry, "security", "public-release-security");
  const dimensions = registryArtifactDimensions(registry.jobs);
  assert.deepEqual(dimensions, { platforms: 2, runtimes: 4 });
  assert.equal(tasks.length, 26);
  assert.equal(provider.checks.size, 20);
  const read = createQualificationEvidenceReader(
    "fixture-token",
    "archive",
    dimensions,
    { fetchImpl: provider.fetchImpl },
  );
  const directory = consumer(t);
  const readers = new Map([
    [registry, producedArtifacts(registry, { read })],
    [candidate, producedArtifacts(candidate, { read })],
  ]);
  for (const [index, { owner, jobName, stem, options }] of tasks.entries()) {
    const result = await readers.get(owner)(
      jobName,
      stem,
      join(directory, "artifact-" + index),
      options,
    );
    assert.equal(
      readFileSync(join(result, "record.txt"), "utf8"),
      expectedContents,
    );
  }
  const reopens = provider.requests.filter((key) =>
    /^\/actions\/artifacts\/\d+$/u.test(key),
  );
  assert.equal(reopens.length, 26 * 3);
  assert.ok(
    [...new Set(reopens)].every(
      (url) => reopens.filter((key) => key === url).length === 3,
    ),
  );
  assert.equal(
    provider.requests.filter((key) => key.startsWith("redirect:")).length,
    26,
  );
  assert.equal(
    provider.requests.filter((key) => key.includes("/annotations?")).length,
    21,
  );
  const observed = provider.requests.length;
  const limit = qualificationRequestLimit("archive", dimensions);
  assert.ok(observed > 146 && observed <= limit);
  t.diagnostic(
    `Fresh 2×4 archival opened 26 ZIPs, 20 distinct checks and 21 annotation pages over ${observed} requests (limit ${limit})`,
  );

  const alreadyRead = provider.requests.length;
  const immutable = `/actions/runs/${registry.run.id}/attempts/1/jobs?per_page=100`;
  for (let i = alreadyRead; i < limit; i++) await read(immutable);
  await assert.rejects(read(immutable), { code: "LOOKUP_LIMIT_EXCEEDED" });
  assert.equal(provider.requests.length, limit);
});

test("current candidate acquisition requires its reference producer acknowledgement", async (t) => {
  const repository = {
    id: 77,
    full_name: "Hadden-Industries/markdown-quality",
  };
  const matrix = nodeMatrixFixture();
  const version = "4.0.0";
  const run = {
    id: 91,
    run_attempt: 1,
    check_suite_id: 47,
    path: ".github/workflows/release-qualification.yml",
    repository,
    head_repository: repository,
    head_sha: "b".repeat(40),
    head_branch: "main",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
  };
  const release = {
    schemaVersion: 2,
    version,
    source: { head: run.head_sha, clean: true },
    archives: [
      { name: "core", package: "@hadden-industries/markdown-quality", version },
    ],
    qualificationMatrix: matrix,
    runtimePolicy: nodeSupport,
  };
  const prepare = (manifest, mode = "fresh") => {
    const producerName =
      mode === "fresh" ? "fresh / product / Reference producer" : "resolve";
    const members = releaseQualificationJobNames(
      matrix,
      nodeSupport,
      mode,
      version,
    );
    const jobs = members.map((name, offset) => ({
      name,
      id: 100 + offset,
      run_id: run.id,
      run_attempt: 1,
      head_sha: run.head_sha,
      runner_id: 200 + offset,
      status: "completed",
      conclusion: ["fresh", "wasm-verifiers"].includes(name)
        ? "skipped"
        : "success",
      started_at: "2026-12-03T11:00:00Z",
      completed_at: "2026-12-03T11:15:00Z",
      labels:
        name === "wasm-verifiers / verifiers"
          ? [windowsRunner()]
          : fixtureJobLabels(name),
      check_run_url:
        "https://api.github.com/repos/" +
        repository.full_name +
        "/check-runs/" +
        (300 + offset),
    }));
    const producer = jobs.find(({ name }) => name === producerName);
    const bytes = qualificationZip(t, {
      "release-manifest.json": JSON.stringify(manifest),
    });
    const provider = qualificationArtifactProvider();
    provider.source.set("/actions/runs/91", run);
    const inventory = { total_count: jobs.length, jobs };
    provider.source.set(
      "/actions/runs/91/jobs?filter=latest&per_page=100",
      inventory,
    );
    provider.source.set(
      "/actions/runs/91/attempts/1/jobs?per_page=100",
      inventory,
    );
    const original = provider.add({
      run,
      job: producer,
      role: "qualified-producer",
      name: "qualified-producer-1.zip",
      workflow:
        mode === "fresh" ? ".github/workflows/qualification.yml" : run.path,
      bytes,
    });
    const read = () =>
      createRepositoryReader({
        repository: repository.full_name,
        token: "fixture-token",
        fetchImpl: provider.fetchImpl,
      });
    return { provider, read, original, producer };
  };
  const directory = consumer(t);
  const admitted = join(directory, "admitted");
  const { provider, original, producer, read } = prepare(release);
  assert.deepEqual(
    await acquireCandidateArchive(run.id, admitted, read()),
    release,
  );
  assert.deepEqual(
    JSON.parse(readFileSync(join(admitted, "release-manifest.json"))),
    release,
  );
  const pinned = prepare(release);
  pinned.provider.source.set("/actions/runs/91/attempts/1", run);
  pinned.provider.source.set("/actions/runs/91", {
    ...run,
    run_attempt: 2,
    conclusion: "failure",
  });
  assert.deepEqual(
    await acquireCandidateArchive(
      run.id,
      join(directory, "pinned"),
      pinned.read(),
      {
        attempt: 1,
      },
    ),
    release,
  );
  assert.ok(!pinned.provider.requests.includes("/actions/runs/91"));

  const reused = {
    ...release,
    source: { head: "c".repeat(40), tree: "d".repeat(40), clean: true },
    promotion: {
      schemaVersion: 1,
      buildCommit: "c".repeat(40),
      releaseCommit: run.head_sha,
      tree: "d".repeat(40),
      parents: ["e".repeat(40), "f".repeat(40)],
      proofSha256: "1".repeat(64),
      buildManifestSha256: "2".repeat(64),
      run: 71,
      attempt: 1,
      pullRequest: 17,
    },
  };
  assert.deepEqual(
    await acquireCandidateArchive(
      run.id,
      join(directory, "reused"),
      prepare(reused, "reused").read(),
    ),
    reused,
  );
  for (const [label, source, refusal] of [
    [
      "foreign",
      { ...release.source, head: "c".repeat(40) },
      /source differs from the qualification run/u,
    ],
    ["dirty", { ...release.source, clean: false }, /source must be clean/u],
  ]) {
    const fixture = prepare({ ...release, source });
    await assert.rejects(
      acquireCandidateArchive(run.id, join(directory, label), fixture.read()),
      refusal,
    );
  }

  provider.source.set("/actions/runs/91/artifacts?per_page=100", {
    total_count: 1,
    artifacts: [original],
  });
  provider.annotations.get(
    Number(producer.check_run_url.split("/").at(-1)),
  ).length = 0;
  const rejected = join(directory, "rejected");
  await assert.rejects(
    acquireCandidateArchive(run.id, rejected, read()),
    /Missing native upload acknowledgement/u,
  );
  assert.throws(() => readFileSync(join(rejected, "release-manifest.json")), {
    code: "ENOENT",
  });
  assert.equal(
    provider.requests.filter((key) => key.startsWith("redirect:")).length,
    1,
  );
  assert.ok(
    !provider.requests.includes("/actions/runs/91/artifacts?per_page=100"),
  );
});
