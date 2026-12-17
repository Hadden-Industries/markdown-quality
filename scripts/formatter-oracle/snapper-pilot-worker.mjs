// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { assessObservation } from "../formatter-oracle-contract.mjs";
import { readSnapperPilot } from "./snapper-pilot.mjs";
import { defaultAnalyzerLimits as limits } from "../../src/analyzer-limits.js";
import { manifest, resolveSnapperTool } from "../../src/snapper-tool.js";

function pinnedSource(path, expected) {
  const bytes = readFileSync(new URL(path, import.meta.url));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    expected,
    path,
  );
  return bytes.toString("utf8");
}

assert(parentPort, "The Snapper pilot requires a dedicated worker");
const adapterPath = "../../src/wasm-tool.js";
const adapterUrl = new URL(adapterPath, import.meta.url).href;
const adapterSha256 =
  "b96943aed925449fc976aec7636d165280eef197c86a1e2e8d3b14376527ce98";
pinnedSource(adapterPath, adapterSha256);
assert.deepEqual(
  manifest,
  JSON.parse(
    pinnedSource(
      "../../assets/tool-manifest.json",
      "c0bdfb46bc46043216d8fe3fc13610624e0c26623a83ec09d068c12b08879f09",
    ),
  ),
  "Loaded Snapper build manifest",
);

const { createSnapperRuntime } = await import(adapterUrl);
pinnedSource(adapterPath, adapterSha256);
const { compareCase, formatterReferencePins } =
  await import("../compare-formatters.mjs");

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
