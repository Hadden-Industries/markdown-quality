// SPDX-License-Identifier: AGPL-3.0-only

/** Project an approved rule and physical line into the complete finding. */
export function expectedOracleDiagnostic(
  rule,
  line,
  source,
  path,
  severity = "error",
) {
  return {
    ...(path === undefined ? {} : { path }),
    rule,
    line,
    column: 1,
    source: rule === "layout" ? "formatter" : source,
    severity,
    message:
      rule === "layout"
        ? "Document requires formatting."
        : "Sentence layout: " + rule + ".",
  };
}
