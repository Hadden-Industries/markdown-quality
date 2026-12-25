// SPDX-License-Identifier: AGPL-3.0-only
// Development entry for the approved quotation and foundation witnesses.
import { lstatSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { loadConfiguration } from "../src/configuration.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { processLogicalDocument } from "../src/quality.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { resolveSnapperTool } from "../src/snapper-tool.js";
import { createSnapperRuntime } from "../src/wasm-tool.js";
import { compareCase } from "./compare-formatters.mjs";
import {
  assessObservation,
  gradePublicObservation,
  foundationCases,
  hasApprovedCheck,
  oracleLogicalPath,
  oracleRequestId,
  oracleRunContext,
  projectLogicalObservation,
  quotationCases,
  summarizeQuotationRun,
} from "./formatter-oracle-contract.mjs";

const runFoundation = process.argv[2] === "--foundation";
const cohort = runFoundation ? foundationCases : quotationCases;
const path = oracleLogicalPath;
const root =
  process.argv[runFoundation ? 3 : 2] ??
  fileURLToPath(new URL("../", import.meta.url));
let runtime;
let referenceRuntime;
let runContext = {};
let configurationError;
try {
  runContext = oracleRunContext(loadConfiguration({ root }));
} catch (error) {
  configurationError = { code: error.code, message: error.message };
}

function observe(engine, input) {
  const { report } = engine.check(
    input,
    limits,
    limits.maxSentenceFormatterOutputBytes,
  );
  return {
    output: engine.format(input, limits),
    wouldReformat: report.wouldReformat,
    diagnostics: report.diagnostics,
  };
}

async function observeSdk(item, pass, mode, input) {
  const target = item.localTarget;
  if (target) {
    let present = false;
    try {
      const entry = lstatSync(resolve(root, target.path), {
        throwIfNoEntry: false,
      });
      const expectedKind =
        target.kind === "file" ? entry?.isFile() : entry?.isDirectory();
      present = expectedKind && readdirSync(root).includes(target.path);
    } catch {
      // The control requires a verified local destination.
    }
    if (!present)
      return {
        status: "incomplete",
        errors: [{ code: "ORACLE_FIXTURE_DEPENDENCY", path: target.path }],
      };
  }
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
    ...runContext,
  });
}

function observedRaw(item, measurement) {
  return {
    input: item.input,
    output: measurement.first.output,
    repeat: measurement.repeat.output,
    diagnostics: measurement.first.diagnostics,
    repeatedDiagnostics: measurement.repeat.diagnostics,
    wouldReformat: measurement.first.wouldReformat,
    repeatWouldReformat: measurement.repeat.wouldReformat,
    preserved: measurement.preserved,
  };
}

function classify(status, failures, reference) {
  if (status !== "completed") return "incomplete";
  if (!reference) return failures.length ? "adverse" : "pass";
  if (reference.failures.length)
    return failures.length ? "neither" : "candidate-only";
  return failures.length ? "reference-only" : "both";
}

const cases = [];
for (const item of cohort) {
  const measurement = await compareCase(
    { ...item, stage: "sentence", expected: { output: item.target } },
    runFoundation
      ? async (input) => {
          referenceRuntime ??= await createSnapperRuntime(resolveSnapperTool());
          return observe(referenceRuntime, input);
        }
      : async () => ({ output: item.target }),
    async (input) => {
      runtime ??= createSentenceRuntime(resolveEngineTool());
      return observe(runtime, input);
    },
  );
  const { candidate } = measurement;
  if (candidate.status !== "completed") {
    cases.push({
      ...item,
      status: candidate.status,
      error: candidate.error,
      classification: "incomplete",
    });
    continue;
  }
  const observation = observedRaw(item, candidate);
  const historical = measurement.reference;
  let reference;
  if (runFoundation) {
    reference = { status: historical.status, error: historical.error };
    if (historical.status === "completed") {
      reference.observation = observedRaw(item, historical);
      reference.failures = assessObservation(
        item,
        reference.observation,
        "snapper",
      );
    }
  }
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
  const sdk = gradePublicObservation(item, logical, runContext);
  const status =
    (runFoundation && reference.status !== "completed") || !sdk.complete
      ? "incomplete"
      : "completed";
  const failures = [
    ...assessObservation(item, observation).map((fault) => "raw/" + fault),
    ...sdk.failures.map((fault) => "sdk/" + fault),
  ];
  cases.push({
    ...item,
    status,
    classification: classify(status, failures, reference),
    observation,
    logical,
    ...(runFoundation ? { reference } : {}),
    knownChecks: {
      rawRepeat: hasApprovedCheck(item, observation.output),
      sdkRecheck: sdk.knownRepeatInput,
    },
    failures,
  });
}
const run = summarizeQuotationRun(
  cases,
  { ...runContext, requireReference: runFoundation },
  cohort,
);
console.log(JSON.stringify({ ...run, configurationError, cases }, null, 2));
const { complete, passes } = run;
process.exitCode = !complete ? 2 : passes ? 0 : 1;
