// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { runOracleCli } from "./command-failure.mjs";
import { encodeObservationBatch } from "./observation-batch.mjs";
import {
  observeLogicalCli,
  sourceObservation,
} from "./consumer-observation.mjs";
import { foundationIdentity, foundationItems } from "./foundation-subject.mjs";

await runOracleCli(import.meta, async () => {
  const [mode, caseId] = process.argv.slice(2);
  assert.equal(process.argv.length, 4, "Supply the mode and case ID");
  assert(["strict", "progress"].includes(mode), "Unrecognized assessment mode");
  const item = foundationItems.get(caseId);
  assert(item, "Unknown foundation case");
  const root = process.cwd();
  const source = sourceObservation(root);
  const identity = foundationIdentity(mode, item, source.context.configuration);
  const records = [
    { key: "raw", observation: await source.observeRaw(item) },
    {
      key: "coordinator",
      observation: await source.observeCoordinator(item.input),
    },
    { key: "sdk", observation: await source.observeLogical(item) },
    {
      key: "cli",
      observation: observeLogicalCli({
        executable: process.execPath,
        script: fileURLToPath(new URL("../../src/cli.js", import.meta.url)),
        root,
        item,
      }),
    },
  ];
  return {
    report: { batch: encodeObservationBatch(identity, records) },
    exitCode: 0,
  };
});
