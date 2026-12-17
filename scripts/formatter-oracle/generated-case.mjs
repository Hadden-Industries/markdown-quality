// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runOracleCli } from "./command-failure.mjs";

await runOracleCli(import.meta.url, async () => {
  assert.equal(process.argv.length, 3, "Supply a promoted corpus file");
  const fixture = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const { replayGeneratedCorpus } = await import("./generated-corpus.mjs");
  const result = replayGeneratedCorpus(fixture);
  const adverse =
    result.failures.length > 0 ||
    result.witness.failures.length > 0 ||
    (result.witness.original?.failures.length ?? 0) > 0;
  return { report: { complete: true, ...result }, exitCode: Number(adverse) };
});
