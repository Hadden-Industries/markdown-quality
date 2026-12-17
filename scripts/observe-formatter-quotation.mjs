// SPDX-License-Identifier: AGPL-3.0-only
// Development entry for the approved TeX quotation witnesses.
import { parse } from "../src/analysis.js";
import { processLogicalDocument } from "../src/quality.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";
import { compareCase } from "./compare-formatters.mjs";
import {
  assessObservation,
  assessPublicObservation,
  quotationCases,
} from "./formatter-oracle-contract.mjs";

async function observe(input) {
  const tree = parse(input);
  return {
    output: formatSentences(input, tree),
    diagnostics: auditSentenceLayout(input, tree).map(({ rule, line }) => [
      rule,
      line,
    ]),
  };
}

async function observeSdk(mode, input) {
  const result = await processLogicalDocument({
    root: process.cwd(),
    path: "docs/sentence-example.md",
    mode,
    content: Buffer.from(input),
  });
  return {
    output: Buffer.from(result.document.contentBase64, "base64").toString(
      "utf8",
    ),
    diagnostics: result.diagnostics.map(({ rule, line }) => [rule, line]),
    exitCode: result.exitCode,
    errors: result.errors,
    writes: result.writtenPaths,
  };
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
    preserved: candidate.preserved,
  };
  const check = await observeSdk("check", item.input);
  const format = await observeSdk("format", item.input);
  const repeat = await observeSdk("format", format.output);
  const recheck = await observeSdk("check", format.output);
  const logical = { check, format, repeat, recheck };
  cases.push({
    ...item,
    status: Object.values(logical).some(({ exitCode }) => exitCode === 2)
      ? "failed"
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
