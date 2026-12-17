// SPDX-License-Identifier: AGPL-3.0-only
// Development entry for the approved TeX quotation witnesses.
import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { loadConfiguration } from "../src/configuration.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { processLogicalDocument } from "../src/quality.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { compareCase } from "./compare-formatters.mjs";
import {
  assessObservation,
  assessPublicObservation,
  hasApprovedCheck,
  oracleRequestId,
  projectLogicalObservation,
  quotationCases,
  summarizeQuotationRun,
} from "./formatter-oracle-contract.mjs";

const path = "docs/sentence-example.md";
const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
let runtime;
let configuration;
let configurationError;
try {
  configuration = loadConfiguration({ root }).provenance
    .effectiveConfigurationSha256;
} catch (error) {
  configurationError = { code: error.code, message: error.message };
}

async function observe(input) {
  runtime ??= createSentenceRuntime(resolveEngineTool());
  const { report } = runtime.check(
    input,
    limits,
    limits.maxSentenceFormatterOutputBytes,
  );
  return {
    output: runtime.format(input, limits),
    wouldReformat: report.wouldReformat,
    diagnostics: report.diagnostics,
  };
}

async function observeSdk(item, pass, mode, input) {
  try {
    if (lstatSync(resolve(root, path), { throwIfNoEntry: false }))
      return {
        status: "incomplete",
        errors: [{ code: "ORACLE_CONFLICTING_DOCUMENT", path }],
      };
  } catch (error) {
    return {
      status: "incomplete",
      errors: [{ code: error.code ?? "ORACLE_DOCUMENT_UNAVAILABLE", path }],
    };
  }
  const requestId = oracleRequestId(item, pass);
  const result = await processLogicalDocument({
    root,
    path,
    mode,
    requestId,
    content: Buffer.from(input),
  });
  return projectLogicalObservation(result, {
    path,
    input,
    mode,
    requestId,
    configuration,
  });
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
  const check = await observeSdk(item, "check", "check", item.input);
  const format =
    check.status === "completed"
      ? await observeSdk(item, "format", "format", item.input)
      : null;
  const repeat =
    format?.status === "completed"
      ? await observeSdk(item, "repeat", "format", format.output)
      : null;
  const recheck =
    format?.status === "completed"
      ? await observeSdk(item, "recheck", "check", format.output)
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
    knownChecks: {
      rawRepeat: hasApprovedCheck(item, observation.output),
      sdkRecheck:
        format?.status === "completed" && hasApprovedCheck(item, format.output),
    },
    failures: [
      ...assessObservation(item, observation).map((fault) => "raw/" + fault),
      ...assessPublicObservation(item, logical).map((fault) => "sdk/" + fault),
    ],
  });
}
const run = summarizeQuotationRun(cases, configuration);
console.log(JSON.stringify({ ...run, configurationError, cases }, null, 2));
const { complete, passes } = run;
process.exitCode = !complete ? 2 : passes ? 0 : 1;
