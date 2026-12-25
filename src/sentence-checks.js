// SPDX-License-Identifier: AGPL-3.0-only
import { digest, fail } from "./contracts.js";
import { isDeepStrictEqual } from "node:util";

/** Bind the check to its input, the complete engine, and the sentence policy. */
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
    fail("TOOL_IDENTITY", "Cached sentence check has a stale engine identity.");
  return (
    check.inputSha256 === digest(input) &&
    typeof check.report?.wouldReformat === "boolean" &&
    Array.isArray(check.report.diagnostics)
  );
}

/** Charge the JSON-serialized reports and the exact bytes of their array framing.
 * Each call receives only the remaining group budget before returning a JS string.
 */
export function checkSentences(engine, inputs, observer, budgets) {
  if (!inputs.length) return [];
  let remaining = budgets.maxSentenceFormatterOutputBytes;
  if (remaining !== null) remaining -= 2 + (inputs.length - 1);
  return inputs.map((text, index) => {
    if (remaining !== null && remaining <= 0)
      fail(
        "NATIVE_FAILURE",
        "sentence check group exhausted its output limit.",
      );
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
