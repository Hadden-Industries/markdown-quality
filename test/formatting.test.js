// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { digest, OperationError } from "../src/contracts.js";
import { formatDocument, prepareFormattedDocument } from "../src/formatting.js";
import {
  bindSentenceCheck,
  matchesSentenceCheck,
} from "../src/sentence-checks.js";

const tool = {
  identity: {
    backend: "wasm",
    target: "wasm32-unknown-unknown",
    version: "0.11.9",
    wasmSha256: "1".repeat(64),
    glueSha256: "2".repeat(64),
    sentencePolicySha256: "3".repeat(64),
  },
};
const clean = { wouldReformat: false, diagnostics: [] };

// The injected engine controls only sentence calls. Real Markdown layout and the
// preservation/convergence decisions are still exercised here.
async function observeFormatting(
  input,
  behavior = "identity",
  replacement = null,
  precheck = null,
) {
  const calls = [];
  const engine = {
    ...tool,
    async format(text) {
      calls.push("format");
      if (replacement) return text.replace(...replacement);
      if (behavior === "literal-mutation")
        return text.replace("first", "changed");
      return behavior === "sentence-layout"
        ? text.replace("Alpha. Beta.", "Alpha.\nBeta.")
        : text;
    },
    async checkGroup(texts) {
      calls.push("check");
      if (behavior === "failed-check")
        throw new OperationError("NATIVE_FAILURE", "Independent check failed.");
      const diagnostics =
        behavior === "finding"
          ? [
              {
                source: "snapper",
                rule: "fused",
                line: 1,
                column: 1,
                severity: "error",
                message: "Sentence layout: fused.",
              },
            ]
          : [];
      return texts.map(() => ({ wouldReformat: false, diagnostics }));
    },
    admitsPrecheck(text, check) {
      return matchesSentenceCheck(this, text, check);
    },
  };
  const context = { config: { layout: { endOfLine: "lf", tabWidth: 2 } } };
  try {
    const result = await (precheck ? prepareFormattedDocument : formatDocument)(
      input,
      context,
      engine,
      undefined,
      precheck,
    );
    return { calls, result };
  } catch (failure) {
    return { calls, error: { code: failure.code, message: failure.message } };
  }
}

test("check-first byte identity avoids formatting only for the exact admitted Snapper snapshot", async () => {
  const input = "# Stable\n\nAlpha.\n";
  const precheck = bindSentenceCheck(tool, input, clean);
  const stable = await observeFormatting(input, "identity", null, precheck);
  assert.equal(stable.result.output, input);
  assert.equal(stable.result.prechecked, true);
  assert.deepEqual(stable.calls, []);
  const opaque = 'Alpha <span title="two  spaces">Beta</span>.\n';
  const protectedInput = await observeFormatting(
    opaque,
    "identity",
    null,
    bindSentenceCheck(tool, opaque, clean),
  );
  assert.equal(protectedInput.result.output, opaque);
  assert.equal(protectedInput.result.prechecked, undefined);
  assert.deepEqual(protectedInput.calls, ["format"]);
  for (const changed of [
    { ...precheck, inputSha256: digest("Earlier.\n") },
    { ...precheck, report: { wouldReformat: true, diagnostics: [] } },
    { ...precheck, report: { wouldReformat: null, diagnostics: [] } },
  ]) {
    const fallback = await observeFormatting(input, "identity", null, changed);
    assert.equal(fallback.result.prechecked, undefined);
    assert.deepEqual(fallback.calls, ["format"]);
  }
  for (const stale of [
    { ...tool.identity, wasmSha256: "4".repeat(64) },
    { ...tool.identity, sentencePolicySha256: "5".repeat(64) },
  ]) {
    const mismatch = await observeFormatting(input, "identity", null, {
      ...precheck,
      toolIdentity: stale,
    });
    assert.equal(mismatch.error.code, "TOOL_IDENTITY");
    assert.deepEqual(mismatch.calls, []);
  }
  const changedLayout = "#   Stable\n";
  const layoutChanged = await observeFormatting(
    changedLayout,
    "identity",
    null,
    bindSentenceCheck(tool, changedLayout, clean),
  );
  assert.equal(layoutChanged.result.prechecked, undefined);
  assert.ok(layoutChanged.calls.includes("format"));
});

test("an already stable document needs one Snapper formatting pass and its independent check", async () => {
  const input = "# Stable\n\nAlpha.\n";
  const observed = await observeFormatting(input);
  assert.equal(observed.result.output, input);
  assert.deepEqual(observed.result.diagnostics, []);
  assert.deepEqual(observed.calls, ["format", "check"]);
});

test("byte identity never suppresses independent prose findings or check failures", async () => {
  const finding = await observeFormatting("Alpha.\n", "finding");
  assert.equal(finding.result.diagnostics[0].rule, "fused");
  const failed = await observeFormatting("Alpha.\n", "failed-check");
  assert.equal(failed.error.code, "NATIVE_FAILURE");
});

test("changed sentence layout still requires convergence and the independent check", async () => {
  const observed = await observeFormatting("Alpha. Beta.\n", "sentence-layout");
  assert.equal(observed.result.output, "Alpha.\nBeta.\n");
  assert.deepEqual(observed.calls, ["format", "format", "check"]);
});

test("literal layout repair retains the independent semantic preservation guard", async () => {
  const observed = await observeFormatting(
    "```diff\n first\n \n second\n```\n",
    "literal-mutation",
  );
  assert.equal(observed.error.code, "PRESERVATION");
});

test("inline code compares CommonMark line-ending semantics without collapsing literal whitespace", async () => {
  for (const lineEnding of ["\n", "\r\n", "\r"]) {
    const accepted = await observeFormatting("`first second`\n", "identity", [
      "first second",
      "first" + lineEnding + "second",
    ]);
    assert.equal(accepted.error, undefined, JSON.stringify(accepted));
    assert.equal(accepted.result.output, "`first\nsecond`\n");
    assert.deepEqual(accepted.calls, ["format", "format", "check"]);
  }

  for (const [input, replacement] of [
    ["`first  second`\n", ["first  second", "first second"]],
    ["`first\tsecond`\n", ["first\tsecond", "first second"]],
    ["`first\u00a0second`\n", ["first\u00a0second", "first second"]],
    ["`first second`\n", ["first second", "changed second"]],
    ["```text\nfirst\nsecond\n```\n", ["first\nsecond", "first second"]],
  ]) {
    const rejected = await observeFormatting(input, "identity", replacement);
    assert.equal(
      rejected.error?.code,
      "PRESERVATION",
      JSON.stringify(rejected),
    );
  }
});
