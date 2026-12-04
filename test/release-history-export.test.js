// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { hash } from "../scripts/release-bytes.js";
import { prepareReleaseHistory } from "../scripts/prepare-release-history.js";
import { decodeHistoryCheckpoint } from "../scripts/release-history-format.js";
import { checkpointTargets } from "../scripts/release-history.js";
import { consumer } from "./helpers.js";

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
