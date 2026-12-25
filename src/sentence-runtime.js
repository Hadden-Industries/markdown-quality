// SPDX-License-Identifier: AGPL-3.0-only
import { parse } from "./analysis.js";
import { exceeds, fail, OperationError } from "./contracts.js";
import { admitEngineTool } from "./engine-identity.js";
import { auditSentenceLayout, formatSentences } from "./sentence-layout.js";

/** Each worker checks the same immutable syntax and layout policy on all calls. */
export function createSentenceRuntime(claim, config = {}) {
  const identity = admitEngineTool(claim);
  const options = { endOfLine: config.layout?.endOfLine ?? "preserve" };
  function limit(value, ceiling) {
    const bytes = Buffer.byteLength(value);
    if (exceeds(bytes, ceiling))
      fail(
        "NATIVE_FAILURE",
        "Sentence output exceeds the selected size limit.",
      );
    return bytes;
  }
  return {
    identity,
    format(
      text,
      budgets,
      memo,
      inlineHtml,
      restore,
      inlineEndings,
      onVerifiedEdits,
    ) {
      const tree = memo?.parse(text, false) ?? parse(text, config.syntax);
      const output = formatSentences(text, tree, {
        ...options,
        inlineHtml,
        inlineEndings,
        onVerifiedEdits,
        restore,
        parseCandidate: (source) =>
          memo?.parse(source) ?? parse(source, config.syntax),
        maximumBytes: budgets.maxSentenceFormatterOutputBytes,
      });
      limit(output, budgets.maxSentenceFormatterOutputBytes);
      return output;
    },
    check(
      text,
      budgets,
      remainingBytes = budgets.maxSentenceFormatterOutputBytes,
    ) {
      if (exceeds(Buffer.byteLength(text), budgets.maxDocumentBytes))
        fail(
          "DOCUMENT_LIMIT",
          "Sentence input exceeds the selected size limit.",
        );
      const tree = parse(text, config.syntax);
      // Raw reports include tentative findings that a layout pass can repair.
      // Bound them by the remaining formatter output, then apply the public
      // diagnostic policy to the findings that survive verification.
      let diagnostics, wouldReformat;
      try {
        diagnostics = auditSentenceLayout(
          text,
          tree,
          {
            maxDocumentDiagnostics: null,
            maxDiagnosticJsonBytes: remainingBytes,
          },
          {
            ...options,
            maximumBytes: budgets.maxSentenceFormatterOutputBytes,
            parseCandidate: (source) => parse(source, config.syntax),
            includeHolds: true,
            onDecision: (changed) => {
              wouldReformat = changed;
            },
          },
        );
      } catch (error) {
        if (!(
          error instanceof OperationError && error.code === "DIAGNOSTIC_LIMIT"
        ))
          throw error;
        fail(
          "NATIVE_FAILURE",
          "Sentence output exceeds the selected size limit.",
        );
      }
      const report = { wouldReformat, diagnostics };
      const bytes = limit(JSON.stringify(report), remainingBytes);
      return { report, bytes };
    },
  };
}
