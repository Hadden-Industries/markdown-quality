// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  formatterReferencePins,
  observeFormatterStage,
} from "../compare-formatters.mjs";
import {
  assessObservation,
  gradePublicObservation,
} from "../formatter-oracle-contract.mjs";
import { defaultAnalyzerLimits } from "../../src/analyzer-limits.js";
import { resolveSnapperTool } from "../../src/snapper-tool.js";
import { createSnapperRuntime } from "../../src/wasm-tool.js";

function formatterCase(item) {
  return { ...item, stage: "sentence", expected: { output: item.target } };
}

export function gradeRawMeasurement(item, measured, source = "sentence") {
  if (measured.status !== "completed")
    return { complete: false, failures: [], error: measured.error };
  const { first, repeat, preserved } = measured;
  return {
    complete: true,
    failures: assessObservation(
      item,
      {
        input: item.input,
        output: first.output,
        repeat: repeat.output,
        wouldReformat: first.wouldReformat,
        repeatWouldReformat: repeat.wouldReformat,
        diagnostics: first.diagnostics,
        repeatedDiagnostics: repeat.diagnostics,
        preserved,
      },
      source,
    ),
  };
}

export async function checkoutReference() {
  const tool = resolveSnapperTool();
  assert.deepEqual(
    [tool.version, tool.wasmSha256, tool.glueSha256, tool.sentencePolicySha256],
    [
      formatterReferencePins.snapper,
      formatterReferencePins.wasmSha256,
      formatterReferencePins.glueSha256,
      formatterReferencePins.sentencePolicySha256,
    ],
  );
  const runtime = await createSnapperRuntime(tool);
  return (item) =>
    observeFormatterStage(formatterCase(item), (input) => ({
      ...runtime.check(
        input,
        defaultAnalyzerLimits,
        defaultAnalyzerLimits.maxSentenceFormatterOutputBytes,
      ).report,
      output: runtime.format(input, defaultAnalyzerLimits),
    }));
}

export function historicalCategory({ raw, sdk, reference }) {
  if (!raw.complete || !sdk.complete || !reference.complete)
    return "unavailable";
  if (raw.failures.length) {
    if (reference.failures.length) return "shared-miss";
    return raw.failures.includes("exact-output")
      ? "raw-bytes"
      : "raw-diagnostics";
  }
  if (sdk.failures.length && !reference.failures.length) return "sdk-only";
  return "unclassified";
}

/** Reassess the original measurements without reading the author-supplied verdict. */
export async function gradeHistoricalCase(
  item,
  recorded,
  observeReference,
  configuration,
) {
  for (const observation of Object.values(recorded.public)) {
    assert.equal(
      observation.configuration,
      configuration,
      "Historical effective policy differs",
    );
  }
  const measured = [recorded.raw.first, recorded.raw.repeat];
  const archived = await observeFormatterStage(formatterCase(item), () =>
    measured.shift(),
  );
  const raw = gradeRawMeasurement(item, archived);
  const sdk = gradePublicObservation(item, recorded.public, { configuration });
  const reference = gradeRawMeasurement(
    item,
    await observeReference(item),
    "snapper",
  );
  return {
    raw,
    sdk,
    reference,
    category: historicalCategory({ raw, sdk, reference }),
  };
}
