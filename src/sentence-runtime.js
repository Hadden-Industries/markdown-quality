// SPDX-License-Identifier: AGPL-3.0-only
import { parse } from "./analysis.js";
import { exceeds, fail } from "./contracts.js";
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
    format(text, budgets, memo) {
      const tree = memo?.parse(text, false) ?? parse(text, config.syntax);
      const output = formatSentences(text, tree, {
        ...options,
        maximumBytes: budgets.maxSentenceFormatterOutputBytes,
      });
      limit(output, budgets.maxSentenceFormatterOutputBytes);
      return output;
    },
    check(text, budgets, remainingBytes) {
      if (exceeds(Buffer.byteLength(text), budgets.maxDocumentBytes))
        fail(
          "DOCUMENT_LIMIT",
          "Sentence input exceeds the selected size limit.",
        );
      const tree = parse(text, config.syntax);
      const diagnostics = auditSentenceLayout(text, tree, budgets);
      const wouldReformat =
        formatSentences(text, tree, { ...options, detectionOnly: true }) !==
        text;
      const report = { wouldReformat, diagnostics };
      const bytes = limit(JSON.stringify(report), remainingBytes);
      return { report, bytes };
    },
  };
}
