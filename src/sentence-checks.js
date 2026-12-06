// SPDX-License-Identifier: AGPL-3.0-only
import { digest, fail } from "./contracts.js";
import { isDeepStrictEqual } from "node:util";

const diagnosticKinds = new Set(["fused", "wrap", "long"]);

/** Reject malformed, unattributed or duplicate findings before they reach policy. */
export function validateSentenceReport(raw, text) {
  let report;
  try {
    report = JSON.parse(raw);
  } catch {
    fail("NATIVE_REPORT", "Malformed Snapper JSON.");
  }
  if (
    !report ||
    Object.keys(report).length !== 2 ||
    typeof report.wouldReformat !== "boolean" ||
    !Array.isArray(report.diagnostics)
  )
    fail("NATIVE_REPORT", "Invalid Snapper report.");
  const sourceLines =
    text === "" ? 0 : text.split("\n").length - Number(text.endsWith("\n"));
  const seen = new Set();
  const diagnostics = [];
  for (const diagnostic of report.diagnostics) {
    if (
      !diagnostic ||
      Object.keys(diagnostic).length !== 3 ||
      !diagnosticKinds.has(diagnostic.kind) ||
      !Number.isSafeInteger(diagnostic.line) ||
      diagnostic.line < 1 ||
      diagnostic.line > sourceLines ||
      typeof diagnostic.excerpt !== "string" ||
      [...diagnostic.excerpt].length > 203
    )
      fail("NATIVE_REPORT", "Invalid or unknown Snapper diagnostic.");
    const key = diagnostic.kind + ":" + diagnostic.line;
    if (seen.has(key)) fail("NATIVE_REPORT", "Duplicate Snapper diagnostic.");
    seen.add(key);
    // Snapper's advisory line length is independent of the wrapping policy.
    if (diagnostic.kind !== "long")
      diagnostics.push({
        source: "snapper",
        rule: diagnostic.kind,
        line: diagnostic.line,
        column: 1,
        message: "Sentence layout: " + diagnostic.kind + ".",
        severity: "error",
      });
  }
  return { wouldReformat: report.wouldReformat, diagnostics };
}

/** Bind the check to its input, both deployed artifacts, and the sentence policy. */
export function bindSentenceCheck(engine, input, report) {
  return {
    inputSha256: digest(input),
    toolIdentity: engine.identity,
    report,
  };
}

export function matchesSentenceCheck(engine, input, check) {
  if (!check) return false;
  if (!isDeepStrictEqual(check.toolIdentity, engine.identity))
    fail("TOOL_IDENTITY", "Cached Snapper check has a stale engine identity.");
  return (
    check.inputSha256 === digest(input) &&
    typeof check.report?.wouldReformat === "boolean" &&
    Array.isArray(check.report.diagnostics)
  );
}

/** Charge the Rust-serialized reports and the exact bytes of their array framing.
 * Each call receives only the remaining group budget before returning a JS string.
 */
export function checkSentences(engine, inputs, observer, budgets) {
  if (!inputs.length) return [];
  let remaining = budgets.maxSentenceFormatterOutputBytes;
  if (remaining !== null) remaining -= 2 + (inputs.length - 1);
  return inputs.map((text, index) => {
    if (remaining !== null && remaining <= 0)
      fail("NATIVE_FAILURE", "Snapper check group exhausted its output limit.");
    observer?.start([index]);
    const start = performance.now();
    try {
      const { report, bytes } = engine.check(text, budgets, remaining);
      if (remaining !== null) remaining -= bytes;
      return report;
    } finally {
      observer?.finish([index], performance.now() - start);
    }
  });
}
