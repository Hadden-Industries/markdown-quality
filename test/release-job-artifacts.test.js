// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  producedArtifacts,
  registryArtifactDimensions,
} from "../scripts/release-job-artifacts.js";
import { usesNativeUploadBinding } from "../scripts/artifact-upload-binding.js";
import {
  createQualificationEvidenceReader,
  qualificationRequestLimit,
} from "../scripts/github-evidence.js";
import { consumer } from "./helpers.js";
import {
  acknowledgement,
  fixtureBlob,
  historicalUploadBlob,
  nativeCheck,
  qualificationArtifactProvider,
  qualificationZip,
} from "./native-upload-fixture.js";

function fixture({ modern = false } = {}) {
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
    ["recipient-windows", 103],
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
    if (path.startsWith("/contents/"))
      return modern
        ? fixtureBlob(run.path, "modern checked-in workflow bytes")
        : historicalUploadBlob(path, "3.0.4");
    if (modern && path.startsWith("/check-runs/")) {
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
    if (modern && path.startsWith("/actions/artifacts/")) {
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
    const name = new URL(path, "https://api.github.com").searchParams.get(
      "name",
    );
    if (!assets.has(name)) return { total_count: 0, artifacts: [] };
    return {
      total_count: 1,
      artifacts: [
        {
          name,
          id: assets.get(name),
          expired: false,
          digest: "sha256:" + "a".repeat(64),
          created_at:
            name === "public-release-inputs-1"
              ? "2026-11-01T00:01:04Z"
              : "2026-11-01T00:02:04Z",
        },
      ],
    };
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
  await acquire("admit", "public-release-inputs", "frozen");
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
  const f = fixture({ modern: true });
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
  const f = fixture({ modern: true });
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
    const f = fixture({ modern: true });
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

test("the original two successful legacy uploads keep their historic recipient name", async () => {
  const f = fixture();
  const steps = Array.from({ length: 2 }, () => ({
    name: "Run actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    status: "completed",
    conclusion: "success",
  }));
  f.latest.jobs[1].steps = steps;
  await f.acquire()("registry (windows, 26)", "recipient-windows", "inputs", {
    recipient: true,
  });
  assert.equal(f.acquired[0][0], 103);
  steps.pop();
  await assert.rejects(
    f.acquire()("registry (windows, 26)", "recipient-windows", "inputs", {
      recipient: true,
    }),
    /Unrecognized/u,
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
  const platforms = ["ubuntu-26.04", "windows-2025-vs2026"];
  const runtimes = ["22.13.0", "22.23.4", "24.22.2", "26.14.0"];
  const reference = runtimes.at(-1);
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
    provider.source.set(
      `/contents/${path}?ref=${run.head_sha}`,
      fixtureBlob(path, "current workflow"),
    );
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
  const immutable = `/contents/${registryWorkflow}?ref=${registry.run.head_sha}`;
  for (let i = alreadyRead; i < limit; i++) await read(immutable);
  await assert.rejects(read(immutable), { code: "LOOKUP_LIMIT_EXCEEDED" });
  assert.equal(provider.requests.length, limit);
});

test("only actual historical native workflow blobs can select the historical reader", async () => {
  for (const [
    version,
    name,
    source = "a".repeat(40),
    fixtureVersion = version,
  ] of [
    ["3.0.2", "ci", "39d80c30df1a19869f7cdb7fc0109eb3111d790b"],
    [
      "3.0.2",
      "release-qualification",
      "39d80c30df1a19869f7cdb7fc0109eb3111d790b",
    ],
    ["3.0.2", "release-registry", "39d80c30df1a19869f7cdb7fc0109eb3111d790b"],
    [
      "3.0.3",
      "release-registry",
      "59b866298df78995db91a72fcf98be131be447af",
      "3.0.3-continuation",
    ],
    ["3.0.3", "ci"],
    ["3.0.3", "release-registry"],
    ["2.0.0", "release-registry"],
    ["3.0.1", "release-qualification"],
  ]) {
    const path = ".github/workflows/" + name + ".yml";
    const original = readFileSync(
      new URL(
        "./fixtures/native-artifact-history/" +
          name +
          "-" +
          fixtureVersion +
          ".yml",
        import.meta.url,
      ),
    );
    const run = { head_sha: source, path };
    const reader = (candidate, version) => async (key) => {
      if (key === "/contents/package.json?ref=" + source)
        return fixtureBlob("package.json", JSON.stringify({ version }));
      assert.equal(key, `/contents/${path}?ref=${source}`);
      return fixtureBlob(path, candidate);
    };
    assert.equal(
      await usesNativeUploadBinding(run, reader(original, version)),
      false,
    );
    assert.equal(
      await usesNativeUploadBinding(run, reader(original, version), {
        evaluatedWorkflow: "1".repeat(40),
      }),
      true,
    );
    assert.equal(
      await usesNativeUploadBinding(
        run,
        reader(Buffer.concat([original, Buffer.from("\n")]), version),
      ),
      true,
    );
    await assert.rejects(
      usesNativeUploadBinding(run, reader(original, "4.0.0")),
      /historical native workflow/u,
    );
  }
});
