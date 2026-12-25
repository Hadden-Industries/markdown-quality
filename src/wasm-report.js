// SPDX-License-Identifier: AGPL-3.0-only
// Reader for historical v4 adapter tests only.
import { fail } from "./contracts.js";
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
