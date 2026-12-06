// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { hash } from "../scripts/release-bytes.js";
import { repository } from "../scripts/release-identity.js";
import { acquireReleaseInputs } from "../scripts/acquire-release-inputs.js";
import { readEvidenceBytes } from "../scripts/download-evidence.js";
import { prepareReleaseHistory } from "../scripts/prepare-release-history.js";
import { decodeHistoryCheckpoint } from "../scripts/release-history-format.js";
import {
  checkpointTargets,
  mergeWriterHistory,
} from "../scripts/release-history.js";
import { consumer } from "./helpers.js";
import { publicationHistoryFixture } from "./publication-history-fixture.js";

test("signed writer history merges display-only changes without admitting a changed step", () => {
  const { run, job: makeJob } = publicationHistoryFixture(1);
  const job = makeJob(1);
  const writer = {
    run,
    attempt: 1,
    job,
    inventory: { total_count: 1, jobs: [job] },
    artifact: { id: 70 },
    files: {},
  };
  const live = structuredClone(writer);
  live.job.steps[0].html_url = "https://example.invalid/step";
  assert.deepEqual(mergeWriterHistory([writer], [live]), [live]);
  live.job.steps[0].conclusion = "failure";
  assert.throws(
    () => mergeWriterHistory([writer], [live]),
    /Conflicting live\/checkpoint writer observations/u,
  );
});

test("the hosted writer export requires the selected originals without an archive or new owner decision", async (t) => {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url)),
  );
  const root = consumer(t);
  const archive = join(root, "no-completed-archive");
  const output = join(root, "history");
  const journal = Buffer.from('{"state":"attempted"}\n');
  const file = {
    sha256: hash(journal),
    base64: journal.toString("base64"),
  };
  const currentWriter = {
    run: "74",
    attempt: "2",
    version,
    controller: "b".repeat(40),
  };
  const observed = {
    currentWriter,
    writers: [{ artifact: {}, files: { "staging-journal/core.jsonl": file } }],
    writerAttempts: [],
    nonWriterRuns: [],
    missing: [],
  };
  const settings = {
    env: { ARCHIVE_RUN: "74", ARCHIVE_ATTEMPT: "2", QUALIFICATION_SHA: "" },
    gh: () => assert.fail("Writer history must never acquire a public release"),
    history: ({ only }) => {
      assert.deepEqual(only, { run: "74", attempt: "2" });
      return observed;
    },
  };
  observed.missing = [{ reason: "missing-original-writer-artifact" }];
  await assert.rejects(
    prepareReleaseHistory(archive, output, settings),
    /Missing original writer evidence/u,
  );
  assert.equal(existsSync(output), false);
  observed.missing = [];
  observed.currentWriter = { ...currentWriter, attempt: "1" };
  await assert.rejects(prepareReleaseHistory(archive, output, settings));
  assert.equal(existsSync(output), false);
  observed.currentWriter = currentWriter;

  const summary = await prepareReleaseHistory(archive, output, settings);
  const original = readFileSync(join(output, "release-history.json"));
  const checkpoint = decodeHistoryCheckpoint(original);
  assert.equal(summary.checkpointSha256, hash(original));
  assert.equal(summary.complete, true);
  assert.equal(summary.immediateArchiveVerified, false);
  assert.deepEqual(summary.targets, []);
  assert.equal(checkpoint.schemaVersion, 2);
  assert.deepEqual(checkpoint.currentWriter, currentWriter);
  assert.deepEqual(checkpointTargets(checkpoint), []);
  assert.deepEqual(checkpoint.writers, observed.writers);
  assert.equal(existsSync(archive), false);
});

test("archive input custody follows its original prepare execution across a partial rerun", async (t) => {
  const head_sha = "b".repeat(40);
  const account = { id: 21, full_name: repository };
  const run = {
    id: 13,
    run_number: 13,
    run_attempt: 2,
    workflow_id: 387091669,
    repository: account,
    head_repository: account,
    head_sha,
    head_branch: "main",
    path: ".github/workflows/github-release.yml",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
  };
  const upload = {
    name: "Run actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-03T00:02:30Z",
    completed_at: "2026-12-03T00:02:45Z",
  };
  const prepare = {
    id: 50,
    name: "prepare",
    run_id: 13,
    run_attempt: 1,
    head_sha,
    runner_id: 210,
    status: "completed",
    conclusion: "success",
    steps: [upload],
    started_at: "2026-12-03T00:02:00Z",
    completed_at: "2026-12-03T00:02:50Z",
  };
  const copied = { ...prepare, id: 55, run_attempt: 2 };
  const inventory = {
    total_count: 3,
    jobs: [
      copied,
      { ...copied, id: 56, name: "archive", steps: [] },
      { ...copied, id: 57, name: "Read-only archive completion", steps: [] },
    ],
  };
  const bytes = Buffer.from("independent archive transport fixture");
  const digest = hash(bytes);
  const artifact = {
    id: 104,
    name: "archive-inputs-1",
    size_in_bytes: bytes.length,
    digest: "sha256:" + digest,
    workflow_run: {
      id: 13,
      repository_id: 21,
      head_repository_id: 21,
      head_sha,
    },
    expired: false,
  };
  const refs = ["release-history-completed", "release-history-writer"];
  const qualified = "c".repeat(64);
  const acquire = ({
    conflict = false,
    checkpoints = [],
    attempt = "2",
    refusal,
    liveInventory = inventory,
    livePrepare = prepare,
  } = {}) => {
    let metadataReads = 0;
    return acquireReleaseInputs(join(consumer(t), "archive-inputs"), {
      env: {
        ARCHIVE_RUN: "13",
        ARCHIVE_ATTEMPT: attempt,
        QUALIFICATION_SHA: qualified,
        HISTORY_CHECKPOINT: JSON.stringify(refs),
      },
      readCheckpoints(selected) {
        assert.deepEqual(selected, refs);
        return checkpoints;
      },
      async read(path) {
        switch (path) {
          case "/actions/runs/13/attempts/2":
            if (refusal) throw refusal;
            return run;
          case "/actions/runs/13/attempts/2/jobs?per_page=100":
            return liveInventory;
          case "/actions/runs/13/attempts/1/jobs?per_page=100":
            return { total_count: 1, jobs: [livePrepare] };
          case "/actions/jobs/50/logs":
            return Buffer.from(
              [
                "2026-12-03T00:02:32Z ##[group]" + upload.name,
                "2026-12-03T00:02:34Z SHA256 digest of uploaded artifact is " +
                  digest,
                "2026-12-03T00:02:35Z Artifact archive-inputs-1 successfully finalized. Artifact ID 104",
              ].join("\n"),
            );
          case "/actions/artifacts/104":
            metadataReads++;
            return conflict && metadataReads === 2
              ? { ...artifact, size_in_bytes: artifact.size_in_bytes + 1 }
              : artifact;
          case "/actions/artifacts/104/zip":
            return bytes;
          default:
            assert.fail("Unexpected metadata or copied upload job: " + path);
        }
      },
      download: async (options) => (await readEvidenceBytes(options)).metadata,
    });
  };
  const accepted = await acquire();
  assert.deepEqual(accepted.archivalInput, {
    run,
    attempt: 2,
    inventory,
    prepare: { attempt: 1, job: prepare },
    artifact,
  });
  await assert.rejects(
    acquire({ conflict: true }),
    /artifact identities disagree/u,
  );

  const retained = {
    qualificationSha256: qualified,
    archival: accepted.archivalInput,
  };
  const combined = [
    { schemaVersion: 1, targetQualification: retained },
    {
      schemaVersion: 2,
      targetQualifications: [],
      currentWriter: { run: "75", attempt: "1" },
    },
  ];
  const mixed = await acquire({ checkpoints: combined });
  assert.equal(mixed.source, "original-actions-artifact");
  assert.deepEqual(mixed.checkpoints, combined);
  const liveInventory = {
    ...inventory,
    jobs: inventory.jobs.toReversed().map((job) => ({
      ...job,
      html_url: "https://example.invalid/job",
      steps: job.steps.map((step) => ({ ...step, html_url: "updated" })),
    })),
  };
  const livePrepare = {
    ...prepare,
    runner_name: "a different display name",
    steps: [{ ...upload, html_url: "updated" }],
  };
  const refreshed = await acquire({
    checkpoints: combined,
    liveInventory,
    livePrepare,
  });
  assert.equal(refreshed.source, "original-actions-artifact");
  assert.deepEqual(refreshed.archivalInput.artifact, artifact);
  await assert.rejects(
    acquire({
      checkpoints: combined,
      livePrepare: {
        ...livePrepare,
        steps: [{ ...upload, conclusion: "failure" }],
      },
    }),
    /Live and signed prepare executions disagree/u,
  );
  await assert.rejects(
    acquire({ checkpoints: combined, attempt: "1" }),
    /Original archive attempt differs/u,
  );
  combined.push({ targetQualification: structuredClone(retained) });
  const duplicate = await acquire({ checkpoints: combined });
  assert.deepEqual(duplicate.checkpoints, combined);
  combined.at(-1).targetQualification.archival.artifact.id++;
  await assert.rejects(
    acquire({ checkpoints: combined }),
    /Conflicting retained subjects/u,
  );
  combined.pop();
  for (const httpStatus of [401, 403, 503]) {
    const refusal = Object.assign(new Error("Original archive read refused"), {
      httpStatus,
    });
    await assert.rejects(
      acquire({ checkpoints: combined, refusal }),
      (error) => error === refusal,
    );
  }
  const changed = structuredClone(retained);
  changed.archival.artifact.size_in_bytes++;
  await assert.rejects(
    acquire({ checkpoints: [{ targetQualification: changed }] }),
    /Live and signed artifact identities disagree/u,
  );
});
