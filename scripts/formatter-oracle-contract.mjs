// SPDX-License-Identifier: AGPL-3.0-only
// Approved expectations and runtime observations enter the evaluator separately.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

export const replayCases = readFileSync(
  new URL("../test/fixtures/formatter-oracle/history.jsonl", import.meta.url),
  "utf8",
)
  .trimEnd()
  .split(/\r?\n/u)
  .map((text) => {
    const [id, line, input, target] = JSON.parse(text);
    return { id, line, input, target: target ?? input };
  });

const backticks = String.fromCharCode(96).repeat(2);
export const quotationCases = [
  ["stop", "Stop!"],
  ["interior", "Hello world. How are you?"],
].flatMap(([name, speech]) => {
  const literal = backticks + speech + "''";
  const before = "He said " + literal;
  const after = "Then he left.\n";
  const target = before + "\n" + after;
  return [
    {
      id: "q1/" + name + "/fused",
      input: before + " " + after,
      target,
      literal,
      after,
      line: 0,
    },
    {
      id: "q1/" + name + "/authored",
      input: target,
      target,
      literal,
      after,
      line: 0,
    },
  ];
});

function quotationFailures(item, output) {
  const failures = [];
  if (item.literal && !output?.includes(item.literal))
    failures.push("literal-bytes");
  if (item.after && !output?.endsWith("''\n" + item.after))
    failures.push("exterior-break");
  return failures;
}

function diagnosticsMatch(actual, expected, path) {
  const diagnosticRecords = expected.map(([rule, line]) => ({
    ...(path === undefined ? {} : { path }),
    rule,
    line,
    column: 1,
    source: rule === "layout" ? "formatter" : "sentence",
    severity: "error",
    message:
      rule === "layout"
        ? "Document requires formatting."
        : "Sentence layout: " + rule + ".",
  }));
  return isDeepStrictEqual(actual, diagnosticRecords);
}

/** Return individual failed obligations for one actual sentence-stage result. */
export function assessObservation(item, observed) {
  const failures = [];
  if (observed.input !== item.input) return ["input-identity"];
  if (observed.output !== item.target) failures.push("exact-output");
  if (observed.repeat !== observed.output) failures.push("convergence");
  if (observed.wouldReformat !== (item.input !== item.target))
    failures.push("check-would-reformat");
  if (observed.repeatWouldReformat !== false)
    failures.push("repeat-would-reformat");
  if (observed.preserved !== true) failures.push("meaning");
  const residual = item.line ? [["fused", item.line]] : [];
  const initial = item.input !== item.target ? [["fused", 1]] : residual;
  if (!diagnosticsMatch(observed.diagnostics, initial))
    failures.push("check-diagnostics");
  if (!diagnosticsMatch(observed.repeatedDiagnostics, residual))
    failures.push("repeat-diagnostics");
  return failures.concat(quotationFailures(item, observed.output));
}

/** Grade actual logical SDK operations against the declared sentence contract. */
export function assessPublicObservation(item, observed) {
  const { check, format, repeat, recheck } = observed;
  const failed = [];
  const changed = item.input !== item.target;
  const residual = item.line ? [["fused", item.line]] : [];
  const sourceFindings = changed ? [["layout", 1]] : residual;
  const firstOutput = format?.output;
  const recheckFindings =
    firstOutput === item.target
      ? residual
      : firstOutput === item.input
        ? sourceFindings
        : null;
  for (const [label, result, output, diagnostics] of [
    ["check", check, item.input, sourceFindings],
    ["format", format, item.target, residual],
    ["repeat", repeat, firstOutput, residual],
    ["recheck", recheck, firstOutput, recheckFindings],
  ]) {
    if (!result || result.status !== "completed") {
      failed.push(label + "-unavailable");
      continue;
    }
    if (result.output !== output) failed.push(label + "-bytes");
    if (diagnostics !== null) {
      if (!diagnosticsMatch(result.diagnostics, diagnostics, result.path))
        failed.push(label + "-diagnostics");
      if (result.exitCode !== Number(diagnostics.length > 0))
        failed.push(label + "-exit");
    }
    if (!isDeepStrictEqual(result.errors, [])) failed.push(label + "-errors");
    if (!isDeepStrictEqual(result.writes, [])) failed.push(label + "-writes");
  }
  if (format?.status === "completed")
    failed.push(
      ...quotationFailures(item, format.output).map(
        (fault) => "format-" + fault,
      ),
    );
  return failed;
}

function byteIdentity(bytes) {
  return [createHash("sha256").update(bytes).digest("hex"), bytes.length];
}

/** Project the SDK result only after establishing that its analysis ran. */
export function projectLogicalObservation(result, { path, input, mode }) {
  const { selection, document, documentResults, exitCode } = result;
  const delivered =
    typeof document?.contentBase64 === "string"
      ? Buffer.from(document.contentBase64, "base64")
      : null;
  const output = delivered?.toString("utf8") ?? null;
  const original = Buffer.from(input);
  const record = documentResults?.[0];
  const candidate = record?.candidate;
  const refused = mode === "format" && result.operationStatus === "refused";
  const issues = [];
  if (!(
    result.operation === mode &&
    result.dryRun === false &&
    (mode === "check"
      ? result.operationStatus === "completed" &&
        (exitCode === 0 || exitCode === 1)
      : mode === "format" &&
        ((result.operationStatus === "completed" && exitCode === 0) ||
          (refused && exitCode === 1)))
  ))
    issues.push("operation");
  if (!(
    document?.path === path &&
    document.decision === "selected" &&
    selection?.mode === "explicit" &&
    isDeepStrictEqual(selection?.files, [path]) &&
    isDeepStrictEqual(selection?.omissions, []) &&
    documentResults?.length === 1 &&
    record.path === path &&
    record.analysisStatus === "completed" &&
    record.writeStatus === "not-requested"
  ))
    issues.push("document");
  if (
    result.configuration?.layout?.endOfLine !== "lf" ||
    result.configuration?.syntax?.frontmatter !== "yaml" ||
    result.configuration?.preset !== "authored-gfm@2"
  )
    issues.push("policy");
  if (
    !delivered ||
    delivered.toString("base64") !== document.contentBase64 ||
    !delivered.equals(Buffer.from(output)) ||
    (!candidate && mode === "format") ||
    (mode === "format" &&
      !isDeepStrictEqual(byteIdentity(original), [
        candidate.inputSha256,
        candidate.inputBytes,
      ])) ||
    (mode === "format" &&
      !refused &&
      (!isDeepStrictEqual(byteIdentity(delivered), [
        candidate.outputSha256,
        candidate.outputBytes,
      ]) ||
        candidate.changed !== !original.equals(delivered))) ||
    ((mode === "check" || refused) && !original.equals(delivered))
  )
    issues.push("bytes");
  return {
    status: issues.length ? "incomplete" : "completed",
    issues,
    path,
    operation: result.operation,
    operationStatus: result.operationStatus,
    configuration: result.effectiveConfigurationSha256,
    output,
    selection,
    documentResults,
    diagnostics: result.diagnostics,
    exitCode,
    errors: result.errors,
    writes: result.writtenPaths,
  };
}
