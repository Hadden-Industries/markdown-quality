// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { parentPort } from "node:worker_threads";
import {
  compareCase,
  formatterReferencePins,
} from "../scripts/compare-formatters.mjs";
import { assessObservation } from "../scripts/formatter-oracle-contract.mjs";
import { readSnapperPilot } from "../scripts/formatter-oracle/snapper-pilot.mjs";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { resolveSnapperTool } from "../src/snapper-tool.js";
import { createSnapperRuntime } from "../src/wasm-tool.js";

const { quotationPairs, authoredQuotationInputs } = readSnapperPilot();
const tool = resolveSnapperTool();
const { snapper, glueSha256, wasmSha256, sentencePolicySha256 } =
  formatterReferencePins;
assert.deepEqual(
  [tool.version, tool.glueSha256, tool.wasmSha256, tool.sentencePolicySha256],
  [snapper, glueSha256, wasmSha256, sentencePolicySha256],
  "Checkout Snapper reference identity",
);
const runtime = await createSnapperRuntime(tool);
const cases = quotationPairs.concat(
  authoredQuotationInputs.map((input) => [input, input]),
);
const measure = (text) => ({
  ...runtime.check(text, limits, limits.maxSentenceFormatterOutputBytes).report,
  output: runtime.format(text, limits),
});
for (const [index, [input, target]] of cases.entries()) {
  const item = { id: String(index + 1), input, target, line: 0 };
  const { candidate } = await compareCase(
    { ...item, stage: "sentence", expected: { output: target } },
    () => ({ output: target }),
    measure,
  );
  assert.equal(candidate.status, "completed", item.id);
  assert.deepEqual(
    assessObservation(
      item,
      {
        input,
        output: candidate.first.output,
        repeat: candidate.repeat.output,
        wouldReformat: candidate.first.wouldReformat,
        diagnostics: candidate.first.diagnostics,
        repeatedDiagnostics: candidate.repeat.diagnostics,
        repeatWouldReformat: candidate.repeat.wouldReformat,
        preserved: candidate.preserved,
      },
      "snapper",
    ),
    [],
    "pilot input " + item.id,
  );
}
parentPort.postMessage({ observations: cases.length });
