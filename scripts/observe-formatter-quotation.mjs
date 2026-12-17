// SPDX-License-Identifier: AGPL-3.0-only
// Development entry for the approved TeX quotation witnesses.
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { processLogicalDocument } from "../src/quality.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { compareCase } from "./compare-formatters.mjs";
import {
  assessObservation,
  assessPublicObservation,
  projectLogicalObservation,
  quotationCases,
} from "./formatter-oracle-contract.mjs";

const runtime = createSentenceRuntime(resolveEngineTool());
const path = "docs/sentence-example.md";
const root = process.argv[2] ?? process.cwd();

async function observe(input) {
  const { report } = runtime.check(
    input,
    limits,
    limits.maxSentenceFormatterOutputBytes,
  );
  return {
    output: runtime.format(input, limits),
    wouldReformat: report.wouldReformat,
    diagnostics: report.diagnostics.map(({ rule, line }) => [rule, line]),
  };
}

async function observeSdk(mode, input) {
  const result = await processLogicalDocument({
    root,
    path,
    mode,
    content: Buffer.from(input),
  });
  return projectLogicalObservation(result, path);
}

const cases = [];
for (const item of quotationCases) {
  // Use the existing independent Markdown meaning comparison.
  const measurement = await compareCase(
    { ...item, stage: "sentence", expected: { output: item.target } },
    async () => ({ output: item.target }),
    observe,
  );
  const { candidate } = measurement;
  if (candidate.status !== "completed") {
    cases.push({ ...item, status: candidate.status, error: candidate.error });
    continue;
  }
  const observation = {
    input: item.input,
    output: candidate.first.output,
    repeat: candidate.repeat.output,
    diagnostics: candidate.first.diagnostics,
    repeatedDiagnostics: candidate.repeat.diagnostics,
    wouldReformat: candidate.first.wouldReformat,
    repeatWouldReformat: candidate.repeat.wouldReformat,
    preserved: candidate.preserved,
  };
  const check = await observeSdk("check", item.input);
  const format =
    check.status === "completed"
      ? await observeSdk("format", item.input)
      : null;
  const repeat =
    format?.status === "completed"
      ? await observeSdk("format", format.output)
      : null;
  const recheck =
    format?.status === "completed"
      ? await observeSdk("check", format.output)
      : null;
  const logical = { check, format, repeat, recheck };
  cases.push({
    ...item,
    status: Object.values(logical).some(
      (operation) => operation?.status !== "completed",
    )
      ? "incomplete"
      : candidate.status,
    observation,
    logical,
    failures: [
      ...assessObservation(item, observation).map((fault) => "raw/" + fault),
      ...assessPublicObservation(item, logical).map((fault) => "sdk/" + fault),
    ],
  });
}
const complete = cases.every(({ status }) => status === "completed");
const passes = complete && cases.every(({ failures }) => failures.length === 0);
console.log(JSON.stringify({ complete, passes, cases }, null, 2));
process.exitCode = !complete ? 2 : passes ? 0 : 1;
