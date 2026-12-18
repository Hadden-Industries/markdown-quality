// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { formatLayout } from "./literal-layout.js";
import { parse } from "./analysis.js";
import { checkProse } from "./prose-diagnostics.js";
import { normalizeTrailingWhitespace } from "./whitespace.js";
import { fail } from "./contracts.js";
import { formatterDefaults } from "./preset.js";
import {
  canonicalizeEmphasis,
  canonicalizePolicy,
} from "./policy-formatting.js";
import { protectOpaqueLiterals } from "./literal-protection.js";
import { createDocumentMemo } from "./document-memo.js";
import { sourceOwnership } from "./source-ownership.js";
function semantic(node) {
  const value = {};
  for (const [key, item] of Object.entries(node)) {
    if (key === "position") continue;
    if (key === "children") value.children = item.map(semantic);
    else if (key === "value" && node.type === "text")
      value.value = item.replace(/[ \t\r\n]+/gu, " ");
    // CommonMark code spans turn each line ending into one space. The parser
    // already strips delimiter padding; preserve all other literal characters.
    else if (key === "value" && node.type === "inlineCode")
      value.value = item.replace(/\r\n|\r|\n/gu, " ");
    else if (
      key === "value" &&
      ["code", "html", "yaml", "toml", "json"].includes(node.type)
    )
      value.value = item.replace(/\r\n|\r/gu, "\n");
    else value[key] = item;
  }
  return value;
}
/** Prepare guarded candidate bytes; callers must independently verify prose before admission. */
export async function prepareFormattedDocument(
  text,
  context,
  engine,
  memo,
  precheck,
) {
  memo ??= createDocumentMemo(context.config.syntax);
  const tree = (source) =>
    memo ? memo.parse(source) : parse(source, context.config.syntax);
  const normalized = normalizeTrailingWhitespace(text, memo);
  // A lint violation is not authority to erase literal content (inline code or
  // raw HTML) or accidentally create a hard break by trimming beside a slash.
  // Return the original for reporting; batch validation will prevent all writes.
  if (
    normalized !== text &&
    !isDeepStrictEqual(semantic(tree(text)), semantic(tree(normalized)))
  )
    return { output: text };
  const endOfLine =
    context.config.layout.endOfLine === "preserve"
      ? text.includes("\r\n")
        ? "crlf"
        : "lf"
      : context.config.layout.endOfLine;
  const options = {
    ...formatterDefaults,
    endOfLine,
    tabWidth: context.config.layout.tabWidth,
    plugins: [],
  };
  const protect = (source) => protectOpaqueLiterals(source, memo, endOfLine);
  const ownershipFor = (source) => sourceOwnership(source, tree(source));
  async function layoutPolicy(protectedLiterals, ownership) {
    return canonicalizePolicy(
      protectedLiterals.restore(
        await formatLayout(protectedLiterals.text, options, memo, ownership),
      ),
      memo,
    );
  }
  async function sentencePolicy(layoutView, ownership) {
    const protectedLiterals = layoutView.sentenceView?.() ?? layoutView;
    const source = protectedLiterals.text;
    const plan = ownership?.project(source, tree(source));
    const output = protectedLiterals.restore(
      await engine.format(
        protectedLiterals.text,
        context.config.analyzerLimits,
        memo,
        protectedLiterals.inlineHtml,
        protectedLiterals.restore,
        protectedLiterals.inlineEndings,
        plan,
      ),
    );
    const next = protect(normalizeTrailingWhitespace(output, memo));
    return layoutPolicy(next, plan?.project(next.text, tree(next.text)));
  }
  // Equal-width emphasis repairs can avoid a second full printer pass. Admit
  // them only when parsed meaning agrees; list/fence/heading edits stay after
  // printing because their source spans can change container indentation.
  let layoutInput = canonicalizeEmphasis(normalized, memo);
  if (
    layoutInput !== normalized &&
    !isDeepStrictEqual(semantic(tree(normalized)), semantic(tree(layoutInput)))
  )
    layoutInput = normalized;
  const protectedLayout = protect(layoutInput);
  const sourcePlan = ownershipFor(text)?.project(
    protectedLayout.text,
    tree(protectedLayout.text),
  );
  const layout = await layoutPolicy(protectedLayout, sourcePlan);
  const sentenceInput =
    layout === layoutInput ? protectedLayout : protect(layout);
  if (
    layout === text &&
    engine.admitsPrecheck(text, precheck) &&
    sentenceInput.text === text &&
    precheck.report.wouldReformat === false
  )
    // Both layout and the actual sentence input have exact byte identity. The
    // admitted raw check still supplies prose findings and list rechecks.
    return { output: text, prechecked: true };
  const result = await sentencePolicy(sentenceInput, sourcePlan);
  // Byte identity proves preservation and an observed fixed point of the entire
  // deterministic formatter pipeline. The independent prose check still runs.
  if (result === text) return { output: result };
  if (!isDeepStrictEqual(semantic(tree(text)), semantic(tree(result))))
    fail("PRESERVATION", "Formatting changed parsed meaning or a literal.");
  if (endOfLine === "lf" && result.includes("\r"))
    fail("PRESERVATION", "LF output contains a physical carriage return.");
  const repeat = protect(result);
  const second = await sentencePolicy(repeat, ownershipFor(result));
  if (result !== second)
    fail("CONVERGENCE", "Formatter pipeline did not converge.");
  return { output: result };
}

/** Format one document with its independent prose check, for ungrouped callers. */
export async function formatDocument(text, context, engine, memo) {
  const formatted = await prepareFormattedDocument(text, context, engine, memo);
  return {
    ...formatted,
    diagnostics: await checkProse(
      engine,
      formatted.output,
      context.config.syntax,
      context.config.analyzerLimits,
    ),
  };
}
