// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { parentPort } from "node:worker_threads";
import { assessObservation } from "../formatter-oracle-contract.mjs";
import { readSnapperPilot } from "./snapper-pilot.mjs";
import { defaultAnalyzerLimits as limits } from "../../src/analyzer-limits.js";
import { checkoutSnapperRuntime } from "./pinned-snapper.mjs";

assert(parentPort, "The Snapper pilot requires a dedicated worker");
const runtime = await checkoutSnapperRuntime();
const { compareCase } = await import("../compare-formatters.mjs");
const { quotationPairs, authoredQuotationInputs } = readSnapperPilot();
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
