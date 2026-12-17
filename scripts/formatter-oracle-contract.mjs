// SPDX-License-Identifier: AGPL-3.0-only
// Approved expectations and runtime observations enter the evaluator separately.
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
  if (!isDeepStrictEqual(observed.diagnostics, initial))
    failures.push("check-diagnostics");
  if (!isDeepStrictEqual(observed.repeatedDiagnostics, residual))
    failures.push("repeat-diagnostics");
  if (item.literal && !observed.output?.includes(item.literal))
    failures.push("literal-bytes");
  if (item.after && !observed.output?.endsWith("''\n" + item.after))
    failures.push("exterior-break");
  return failures;
}

/** Grade actual logical SDK operations against the declared sentence contract. */
export function assessPublicObservation(item, observed) {
  const { check, format, repeat, recheck } = observed;
  const failed = [];
  const changed = item.input !== item.target;
  const residual = item.line ? [["fused", item.line]] : [];
  for (const [label, result, output, diagnostics] of [
    ["check", check, item.input, changed ? [["layout", 1]] : residual],
    ["format", format, item.target, residual],
    ["repeat", repeat, format?.output, residual],
    ["recheck", recheck, format?.output, residual],
  ]) {
    if (!result || result.status !== "completed") {
      failed.push(label + "-unavailable");
      continue;
    }
    if (result.output !== output) failed.push(label + "-bytes");
    if (!isDeepStrictEqual(result.diagnostics, diagnostics))
      failed.push(label + "-diagnostics");
    if (result.exitCode !== Number(diagnostics.length > 0))
      failed.push(label + "-exit");
    if (!isDeepStrictEqual(result.errors, [])) failed.push(label + "-errors");
    if (!isDeepStrictEqual(result.writes, [])) failed.push(label + "-writes");
  }
  return failed;
}

/** Project the SDK result only after establishing that its analysis ran. */
export function projectLogicalObservation(result, path) {
  const { selection, document, documentResults, exitCode } = result;
  const exactAnalysis =
    isDeepStrictEqual(selection?.files, [path]) &&
    isDeepStrictEqual(selection?.omissions, []) &&
    documentResults?.length === 1 &&
    documentResults[0].path === path &&
    documentResults[0].analysisStatus === "completed" &&
    typeof document?.contentBase64 === "string";
  return {
    status:
      exactAnalysis && (exitCode === 0 || exitCode === 1)
        ? "completed"
        : "incomplete",
    output:
      typeof document?.contentBase64 === "string"
        ? Buffer.from(document.contentBase64, "base64").toString("utf8")
        : null,
    selection,
    documentResults,
    diagnostics: result.diagnostics.map(({ rule, line }) => [rule, line]),
    exitCode,
    errors: result.errors,
    writes: result.writtenPaths,
  };
}
