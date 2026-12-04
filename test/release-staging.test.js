// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageReleaseArchive } from "../scripts/stage-release-package.js";
import { publicationContext } from "../scripts/publication-context.js";
import { verifyTagMetadata as verifyReleaseTag } from "../scripts/verify-release-tag.js";
import { bindStagingReconciliation } from "../scripts/release-staging-evidence.js";
import {
  verifyPublicationHistory,
  attemptedPublicationJobs,
  readPublicationHistory,
} from "../scripts/publication-history.js";
import { stagingSteps } from "../scripts/publication-origins.js";
import { publicationHistoryFixture } from "./publication-history-fixture.js";

test("an unsigned source tag cannot authorize staging", () => {
  const release = { version: "2.0.0", source: { head: "a".repeat(40) } };
  const reference = {
    ref: "refs/tags/v2.0.0",
    object: { type: "tag", sha: "b".repeat(40) },
  };
  const annotation = {
    sha: "b".repeat(40),
    tag: "v2.0.0",
    object: { type: "commit", sha: release.source.head },
    verification: { verified: true, reason: "valid" },
  };
  verifyReleaseTag(reference, annotation, release);
  annotation.verification = { verified: false, reason: "unsigned" };
  assert.throws(() => verifyReleaseTag(reference, annotation, release));
});

for (const [outcome, selectedChannel] of [
  ["returned"],
  ["timeout"],
  ["wrong-integrity"],
  ["missing-stage-id"],
  ["returned", "pilot"],
]) {
  const expectedChannel = selectedChannel ?? "latest";
  test(
    "a current " +
      expectedChannel +
      " request retains a durable " +
      outcome +
      " result and cannot replay",
    (t) => {
      const directory = mkdtempSync(join(tmpdir(), "release-stage-"));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      const archive = {
        name: "core",
        package: "@hadden-industries/markdown-quality",
        version: "4.0.0",
        sha256: createHash("sha256").update("approved").digest("hex"),
        integrity: `sha512-${createHash("sha512").update("approved").digest("base64")}`,
      };
      const path = join(directory, "archive.tgz");
      writeFileSync(path, "approved");
      const journalDirectory = join(directory, "journal");
      let calls = 0;
      // json-identity-contract: bytes; owner: stage-request fixture; reason: Bind the exact owner review transport bytes used by publicationContext.
      const review = JSON.stringify({
        version: archive.version,
        operationId: "fixture-stage",
        ...(selectedChannel && { channel: selectedChannel }),
      });
      const { decision } = publicationContext({
        GITHUB_ACTOR: "maksymshostak",
        REVIEW_JSON: review,
        REVIEW_SHA: createHash("sha256").update(review).digest("hex"),
      });
      const input = {
        archive,
        path,
        journalDirectory,
        origin: {
          source: "a".repeat(40),
          run: "123",
          attempt: "2",
          reviewSha256: decision.reviewSha256,
        },
        decision,
        command(args) {
          calls++;
          assert.deepEqual(args, [
            "stage",
            "publish",
            path,
            "--ignore-scripts",
            "--access=public",
            "--tag=" + expectedChannel,
            "--provenance",
            "--json",
            "--registry=https://registry.npmjs.org/",
          ]);
          assert.equal(
            JSON.parse(
              readFileSync(join(journalDirectory, "core.jsonl"), "utf8").trim(),
            ).state,
            "attempted",
            "Intent is durable before the external effect",
          );
          if (outcome === "timeout")
            throw new Error("provider outcome unknown");
          return JSON.stringify({
            [archive.package]: {
              name: archive.package,
              version: archive.version,
              integrity:
                outcome === "wrong-integrity" ? "different" : archive.integrity,
              ...(outcome === "missing-stage-id"
                ? {}
                : { stageId: "provider-stage-123" }),
            },
          });
        },
      };
      if (outcome === "returned")
        assert.equal(stageReleaseArchive(input).state, "staged-awaiting-owner");
      else assert.throws(() => stageReleaseArchive(input));
      assert.equal(calls, 1);
      const original = readFileSync(join(journalDirectory, "core.jsonl"));
      const qualification = {
        channel: expectedChannel,
        decision,
        publication: { run: "999", attempt: "1" },
        reports: {
          "registry.json": {
            qualification: "public registry",
            sha256: "b".repeat(64),
          },
        },
      };
      const reconciliation = bindStagingReconciliation(
        original,
        archive,
        input.origin,
        qualification,
      );
      assert.equal(
        reconciliation.journalSha256,
        createHash("sha256").update(original).digest("hex"),
      );
      assert.equal(reconciliation.origin.run, "123");
      assert.throws(() =>
        bindStagingReconciliation(
          original,
          { ...archive, integrity: "replaced" },
          input.origin,
          qualification,
        ),
      );
      const journal = readFileSync(join(journalDirectory, "core.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        journal.map(({ state }) => state),
        [
          "attempted",
          outcome === "returned" ? "staged-awaiting-owner" : "outcome-unknown",
        ],
      );
      assert.throws(() => stageReleaseArchive(input));
      assert.equal(calls, 1);
    },
  );
}

test("a replaced archive is rejected before any registry stage request", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "release-stage-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const archive = {
    name: "win32-x64",
    package: "@hadden-industries/markdown-quality-win32-x64",
    version: "2.0.0",
    sha256: createHash("sha256").update("approved").digest("hex"),
    integrity: `sha512-${createHash("sha512").update("approved").digest("base64")}`,
  };
  const path = join(directory, "archive.tgz");
  writeFileSync(path, "replacement");
  let calls = 0;
  assert.throws(() =>
    stageReleaseArchive({
      archive,
      path,
      journalDirectory: join(directory, "journal"),
      origin: { source: "a".repeat(40), run: "123", attempt: "1" },
      command: () => {
        calls++;
        return "{}";
      },
    }),
  );
  assert.equal(calls, 0, "No stage effect is authorized for different bytes");
});

test("new dispatches cannot omit prior requests, replace bytes or reuse stale core recovery", () => {
  const release = {
    version: "2.0.0",
    archives: ["win32-x64", "linux-x64", "core"].map((name) => ({
      package: name,
      sha256: "a".repeat(64),
      integrity: "original",
    })),
  };
  const map = {
    attempt: "1",
    run: "11",
    controlSource: "b".repeat(40),
    records: release.archives.map(({ package: name }) => ({
      package: name,
      source: "b".repeat(40),
      run: "10",
      attempt: "1",
      state: "retained",
    })),
  };
  const run = {
    id: 10,
    run_number: 1,
    head_sha: "b".repeat(40),
    status: "completed",
    event: "workflow_dispatch",
    path: ".github/workflows/publish.yml",
    head_branch: "main",
    repository: { full_name: "Hadden-Industries/markdown-quality" },
  };
  const job = {
    name: "stage",
    run_id: 10,
    run_attempt: 1,
    head_sha: run.head_sha,
    status: "completed",
    conclusion: "failure",
    steps: stagingSteps.map((name) => ({
      name,
      status: "completed",
      conclusion: "failure",
    })),
  };
  const current = publicationHistoryFixture(1);
  const history = [
    current,
    {
      run,
      jobs: { total_count: 1, jobs: [job] },
      manifestBytes: Buffer.from(JSON.stringify(release)),
    },
  ];
  verifyPublicationHistory(release, map, history);
  for (const index of [0, 1, 2]) {
    const changed = structuredClone(map);
    changed.records[index].state = "planned";
    assert.throws(
      () => verifyPublicationHistory(release, changed, history),
      /replay/u,
    );
    changed.records[index] = { ...map.records[index], run: "9" };
    assert.throws(
      () => verifyPublicationHistory(release, changed, history),
      /origin/u,
    );
  }
  assert.throws(
    () =>
      verifyPublicationHistory(release, map, [
        current,
        { ...history[1], manifestBytes: null },
      ]),
    /Missing prior/u,
  );
  assert.throws(
    () => attemptedPublicationJobs({ total_count: 2, jobs: [job] }),
    /Truncated/u,
  );
  verifyPublicationHistory(release, map, [
    current,
    {
      run: { ...run, event: "push", head_branch: "old-branch" },
      jobs: { total_count: 0, jobs: [] },
    },
  ]);
  verifyPublicationHistory(release, map, [
    current,
    { run: { ...run, status: "queued" }, jobs: { total_count: 0, jobs: [] } },
  ]);
  assert.throws(
    () =>
      verifyPublicationHistory(release, map, [
        current,
        {
          run: { ...run, status: "in_progress" },
          jobs: { total_count: 0, jobs: [] },
        },
      ]),
    /still execute/u,
  );
  const changed = structuredClone(release);
  changed.archives[2].sha256 = "c".repeat(64);
  assert.throws(
    () => verifyPublicationHistory(changed, map, history),
    /change bytes/u,
  );
  job.steps.forEach((step) => {
    step.conclusion = "skipped";
  });
  verifyPublicationHistory(
    release,
    {
      ...map,
      records: map.records.map((record) => ({ ...record, state: "planned" })),
    },
    history,
  );
});

test("native workflow inventory must be complete before any history can authorize effects", async () => {
  await assert.rejects(
    () =>
      readPublicationHistory("11", () =>
        JSON.stringify([
          { total_count: 2, workflow_runs: [{ id: 11, run_number: 2 }] },
        ]),
      ),
    /Incomplete/u,
  );
});

test("history includes later dispatches because concurrency does not guarantee dispatch order", async () => {
  const calls = [];
  const current = publicationHistoryFixture(1);
  const later = { ...current.run, id: 12, status: "queued" };
  const history = await readPublicationHistory("11", (args) => {
    calls.push(args);
    if (args[1].includes("workflows/publish.yml/runs"))
      return JSON.stringify([
        {
          total_count: 2,
          workflow_runs: [
            { ...current.run, run_number: 2 },
            { ...later, run_number: 3 },
          ],
        },
      ]);
    if (args[1].includes("/jobs?"))
      return JSON.stringify({ total_count: 0, jobs: [] });
    return JSON.stringify(args[1].endsWith("/12") ? later : current.run);
  });
  assert.deepEqual(
    history.map(({ run }) => run.id),
    [11, 12],
  );
  assert.ok(
    calls
      .filter((args) => args[1].includes("/jobs?"))
      .every((args) => args[1].includes("/attempts/1/jobs?per_page=100")),
  );
});

test("reviewed no-request recovery keeps original failed staging evidence without reserving an unissued package request", async () => {
  const current = publicationHistoryFixture(1);
  const prior = {
    ...current.run,
    id: 10,
    run_number: 1,
    status: "completed",
    conclusion: "failure",
  };
  const job = { ...current.job(1, "failure"), run_id: prior.id };
  job.steps.slice(1).forEach((step) => {
    step.conclusion = "skipped";
  });
  const manifest = Buffer.from('{"version":"3.0.3"}\n');
  const artifact = {
    id: 200,
    name: "publication-source-and-manifest-1",
    digest: "sha256:" + "c".repeat(64),
  };
  const attestation = {
    run: prior.id,
    attempt: 1,
    job: job.id,
    controller: prior.head_sha,
    artifactId: artifact.id,
    artifactDigest: artifact.digest,
    manifestSha256: createHash("sha256").update(manifest).digest("hex"),
  };
  const collect = (record, response = artifact, withIntent = false) =>
    readPublicationHistory(
      "11",
      (args) => {
        if (args[1].includes("workflows/publish.yml/runs"))
          return JSON.stringify([
            {
              total_count: 2,
              workflow_runs: [{ ...current.run, run_number: 2 }, prior],
            },
          ]);
        const original = args[1].includes("/10");
        if (args[1].includes("/jobs?"))
          return JSON.stringify(
            original
              ? { total_count: 1, jobs: [job] }
              : { total_count: 0, jobs: [] },
          );
        return JSON.stringify(original ? prior : current.run);
      },
      async ({ destination }) => {
        mkdirSync(join(destination, "frozen-release"), { recursive: true });
        writeFileSync(
          join(destination, "frozen-release/release-manifest.json"),
          manifest,
        );
        if (withIntent) {
          mkdirSync(join(destination, "staging-journal"));
          writeFileSync(
            join(destination, "staging-journal/win32-x64-startup.json"),
            "{}",
          );
        }
        return { artifact: response };
      },
      { baseline: { publish: { noRequestAttempts: [record] } } },
    );
  const history = await collect(attestation);
  const original = history.find(({ run }) => run.id === prior.id);
  assert.equal(
    original.jobs.jobs.length,
    0,
    "No unissued stage request is reserved",
  );
  assert.equal(
    original.attempts[0].jobs.jobs[0].conclusion,
    "failure",
    "Original failure remains inspectable",
  );
  assert.equal(
    original.manifestBytes,
    undefined,
    "A settled no-request snapshot does not duplicate the original manifest",
  );
  for (const key of [
    "job",
    "controller",
    "artifactId",
    "artifactDigest",
    "manifestSha256",
  ])
    await assert.rejects(
      () => collect({ ...attestation, [key]: "changed" }),
      /reviewed no-request/u,
    );
  await assert.rejects(
    () =>
      collect(attestation, { ...artifact, digest: "sha256:" + "d".repeat(64) }),
    /reviewed no-request/u,
  );
  await assert.rejects(() => collect(attestation, artifact, true), /intent/u);
  await assert.rejects(
    () => collect(attestation, null),
    /reviewed no-request/u,
  );
  job.steps[0].conclusion = "success";
  await assert.rejects(() => collect(attestation), /reviewed no-request/u);
  job.steps[0].conclusion = "failure";
  const unreviewed = await collect({ ...attestation, run: 99 });
  assert.equal(
    unreviewed.find(({ run }) => run.id === prior.id).jobs.jobs.length,
    1,
  );
});

test("public consumer lanes keep their Node runtime while provenance uses compatible pinned tooling", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/release-registry.yml", import.meta.url),
    "utf8",
  );
  const steps = workflow.slice(
    workflow.indexOf("  registry:\n"),
    workflow.indexOf("  security:\n"),
  );
  const tool = steps.indexOf("- id: provenance-tool");
  const consumer = steps.indexOf("node-version: ${{ matrix.node }}");
  assert.ok(tool > 0 && consumer > tool);
  assert.ok(
    steps
      .slice(0, tool)
      .includes("node-version: ${{ needs.admit.outputs.reference }}"),
  );
  assert.ok(steps.indexOf("verify-public-tuple.js") > consumer);
  assert.ok(
    steps.includes(
      "PROVENANCE_NODE: ${{ steps.provenance-tool.outputs.node-executable }}",
    ),
  );
});
