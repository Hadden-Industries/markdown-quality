// SPDX-License-Identifier: AGPL-3.0-only
import { parse } from "./analysis.js";
import { exceeds, fail, OperationError } from "./contracts.js";
import { admitEngineTool } from "./engine-identity.js";
import { auditSentenceLayout, formatSentences } from "./sentence-layout.js";
import { sourceOwnership } from "./source-ownership.js";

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
      ownership,
      onVerifiedEdits,
    ) {
      const tree = memo?.parse(text, false) ?? parse(text, config.syntax);
      const output = formatSentences(text, tree, {
        ...options,
        inlineHtml,
        inlineEndings,
        ownership,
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
      const ownership = sourceOwnership(text, tree);
      // Raw reports include tentative findings that a layout pass can repair.
      // Bound them by the remaining formatter output, then apply the public
      // diagnostic policy to the findings that survive verification.
      let diagnostics;
      try {
        diagnostics = auditSentenceLayout(
          text,
          tree,
          {
            maxDocumentDiagnostics: null,
            maxDiagnosticJsonBytes: remainingBytes,
          },
          ownership,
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
      const wouldReformat =
        formatSentences(text, tree, {
          ...options,
          detectionOnly: true,
          ownership,
          maximumBytes: budgets.maxSentenceFormatterOutputBytes,
          parseCandidate: (source) => parse(source, config.syntax),
        }) !== text;
      const report = { wouldReformat, diagnostics };
      const bytes = limit(JSON.stringify(report), remainingBytes);
      return { report, bytes };
    },
  };
}
