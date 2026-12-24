// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { formatLayout } from "./literal-layout.js";
import { taskSeparator } from "./markdown-parser.js";
import { checkProse } from "./prose-diagnostics.js";
import { normalizeTrailingWhitespace } from "./whitespace.js";
import { fail, OperationError } from "./contracts.js";
import { formatterDefaults } from "./preset.js";
import {
  canonicalizeEmphasis,
  canonicalizePolicy,
} from "./policy-formatting.js";
import {
  holdDependents,
  keepsSeparateLines,
  keepsTemplateCommands,
  literalBlocks,
  literalRunEnd,
  protectOpaqueLiterals,
} from "./literal-protection.js";
import { createDocumentMemo } from "./document-memo.js";
import { sourceLines } from "./source-positions.js";
function semantic(node, listSpread) {
  // A blank between items or between blocks of one item makes the entire
  // list loose. Keep that distinction independently for each nested list.
  const spread =
    node.type === "list"
      ? node.spread || node.children.some((item) => item.spread)
      : listSpread;
  const value = {};
  for (const [key, item] of Object.entries(node)) {
    if (key === "position") continue;
    if (key === "children")
      value.children = item.map((child) =>
        semantic(child, node.type === "list" ? spread : undefined),
      );
    else if (key === "spread" && spread !== undefined) value.spread = spread;
    else if (key === "value" && node.type === "text") {
      // The public task text includes only the LF half of a CRLF separator.
      // Exclude precisely that parser-owned fragment from the prose value.
      const separator = taskSeparator(node);
      const padding = separator
        ? separator.lineStart - node.position.start.offset
        : 0;
      value.value = item.slice(padding).replace(/[ \t\r\n]+/gu, " ");
    }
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
/** A strict run owns the semantic and fixed-point checks even on isolated blocks. */
async function guardedFormat(text, context, engine, memo, precheck) {
  const tree = (source) => memo.parse(source);
  const normalized = normalizeTrailingWhitespace(text, memo);
  // A lint violation is not authority to erase literal content (inline code or
  // raw HTML) or accidentally create a hard break by trimming beside a slash.
  if (
    normalized !== text &&
    !isDeepStrictEqual(semantic(tree(text)), semantic(tree(normalized)))
  )
    fail("PRESERVATION", "Trimming changed parsed meaning or a literal.");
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
  async function layoutPolicy(protectedLiterals) {
    return canonicalizePolicy(
      protectedLiterals.restore(
        await formatLayout(
          protectedLiterals.text,
          options,
          memo,
          protectedLiterals.reveal,
        ),
      ),
      memo,
    );
  }
  async function sentencePolicy(layoutView) {
    const protectedLiterals = layoutView.sentenceView?.() ?? layoutView;
    const output = protectedLiterals.restore(
      await engine.format(
        protectedLiterals.text,
        context.config.analyzerLimits,
        memo,
        protectedLiterals.inlineHtml,
        protectedLiterals.restore,
        protectedLiterals.inlineEndings,
      ),
    );
    const next = protect(normalizeTrailingWhitespace(output, memo));
    return layoutPolicy(next);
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
  const layout = await layoutPolicy(protectedLayout);
  // The sentence pass leaves these lines alone.
  if (!keepsSeparateLines(text, tree(text), layout, tree(layout)))
    fail("PRESERVATION", "The layout moved a line that another tool reads.");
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
  const result = await sentencePolicy(sentenceInput);
  // Byte identity proves preservation and an observed fixed point of the entire
  // deterministic formatter pipeline. The independent prose check still runs.
  if (result === text) return { output: result };
  if (!isDeepStrictEqual(semantic(tree(text)), semantic(tree(result))))
    fail("PRESERVATION", "Formatting changed parsed meaning or a literal.");
  // A new break can put double dollars or the title of a box at the start of a
  // line. A site then reads a display formula or a box there, and so does the
  // next format.
  if (literalBlocks(result, tree(result)).size)
    fail("PRESERVATION", "Formatting created a display formula or a box.");
  if (!keepsTemplateCommands(text, result))
    fail("PRESERVATION", "Formatting changed a template command.");
  if (endOfLine === "lf" && result.includes("\r"))
    fail("PRESERVATION", "LF output contains a physical carriage return.");
  const repeat = protect(result);
  const second = await sentencePolicy(repeat);
  if (result !== second)
    fail("CONVERGENCE", "Formatter pipeline did not converge.");
  return { output: result };
}

function requireRecoverable(error) {
  if (
    !(error instanceof OperationError) ||
    !["PRESERVATION", "CONVERGENCE"].includes(error.code)
  )
    throw error;
}

function linesOfBlock({ position: { start, end } }) {
  return {
    start: start.line,
    end: Math.max(start.line, end.line - Number(end.column === 1)),
  };
}

function holdDocument(text) {
  const lines = sourceLines(text);
  return {
    output: text,
    documentHeld: true,
    held: [
      {
        start: 1,
        end: Math.max(1, lines.length - Number(lines.at(-1) === text.length)),
      },
    ],
  };
}

// Each block is visited once. Allocate a distinct marker namespace before
// replacing whole physical lines, including any leading indentation.
async function formatAroundBlocks(text, context, engine, memo, literal) {
  const original = memo.parse(text);
  const starts = sourceLines(text);
  const occupied = new Set(
    Array.from(text.matchAll(/<!--mdq-held-(\d+)-/gu), (m) => m[1]),
  );
  let version = 0;
  while (occupied.has(String(version))) version++;
  const prefix = "<!--mdq-held-" + version + "-";
  const linesFrom = (first, last) => {
    const range = {
      start: linesOfBlock(original.children[first]).start,
      end: linesOfBlock(original.children[last]).end,
    };
    const start = starts[range.start - 1];
    let end = starts[range.end] ?? text.length;
    if (text[end - 1] === "\n") end--;
    if (text[end - 1] === "\r") end--;
    return { range, start, end, source: text.slice(start, end) };
  };
  const failed = new Set();
  for (const index of original.children.keys())
    if (!literal.has(index))
      try {
        const { source } = linesFrom(index, index);
        await guardedFormat(source, context, engine, memo);
      } catch (error) {
        requireRecoverable(error);
        failed.add(index);
      }
  // A run of literal blocks gives one notice, together with the blocks that depend
  // on it. Every other block stands for itself.
  const kept = holdDependents(text, original, new Set([...literal, ...failed]));
  const runs = new Set([...kept].filter((index) => !failed.has(index)));
  const pieces = [],
    blocks = [];
  let cursor = 0;
  const policy = context.config.layout.endOfLine;
  const eol =
    policy === "crlf" || (policy === "preserve" && text.includes("\r\n"))
      ? "\r\n"
      : "\n";
  for (let index = 0; index < original.children.length; index++) {
    const first = index;
    if (!kept.has(first)) continue;
    if (runs.has(first)) index = literalRunEnd(runs, first);
    const { range, start, end, source } = linesFrom(first, index);
    if (start < cursor) return holdDocument(text);
    pieces.push(text.slice(cursor, start), prefix + blocks.length + "-->");
    blocks.push({
      first,
      index,
      range,
      source: source.replace(/\r\n?|\n/gu, eol),
      // kramdown applies an attribute line to the block right above it.
      touches:
        /^[ \t]*\{:[^{}]*\}[ \t]*(?:[\r\n]|$)/u.test(source) &&
        original.children[first - 1]?.position.end.line === range.start - 1,
    });
    cursor = end;
  }
  if (!blocks.length) return holdDocument(text);
  pieces.push(text.slice(cursor));
  const masked = await guardedFormat(pieces.join(""), context, engine, memo);
  let next = 0;
  const output = masked.output.replace(
    new RegExp("((?<=\\n)\\r?\\n)?^" + prefix + "(\\d+)-->$", "gmu"),
    (_, blank = "", number) => {
      if (String(next) !== number || next >= blocks.length)
        fail("PRESERVATION", "A held block moved during formatting.");
      const { source, touches } = blocks[next++];
      return (touches ? "" : blank) + source;
    },
  );
  if (next !== blocks.length || (eol === "\n" && output.includes("\r")))
    return holdDocument(text);
  const restored = memo.parse(output);
  if (!isDeepStrictEqual(semantic(original), semantic(restored)))
    return holdDocument(text);
  return {
    output,
    held: blocks.map(({ first, index }) => ({
      start: linesOfBlock(restored.children[first]).start,
      end: linesOfBlock(restored.children[index]).end,
    })),
    originalHeld: blocks.map(({ range }) => range),
  };
}

async function attemptFormat(text, context, engine, memo, precheck) {
  const literal = literalBlocks(text, memo.parse(text));
  if (!literal.size) {
    try {
      return await guardedFormat(text, context, engine, memo, precheck);
    } catch (error) {
      requireRecoverable(error);
    }
  }
  try {
    return await formatAroundBlocks(text, context, engine, memo, literal);
  } catch (error) {
    requireRecoverable(error);
    return holdDocument(text);
  }
}

/** Recheck the fully restored document through the same bounded recovery path.
 * The independent prose check remains the caller's responsibility. */
export async function prepareFormattedDocument(
  text,
  context,
  engine,
  memo,
  precheck,
) {
  memo ??= createDocumentMemo(context.config.syntax);
  const result = await attemptFormat(text, context, engine, memo, precheck);
  if (result.held && result.output !== text) {
    const repeat = await attemptFormat(result.output, context, engine, memo);
    if (repeat.output !== result.output) return holdDocument(text);
  }
  return result;
}

/** Attribute retained findings only to the blocks that could not be formatted.
 * The public schema has a start location and a human-readable message. */
export function heldDiagnostics(diagnostics, ranges) {
  if (!ranges?.length) return diagnostics;
  const result = [];
  let current = 0;
  for (const finding of diagnostics) {
    while (current < ranges.length && ranges[current].end < finding.line)
      current++;
    const held = ranges[current]?.start <= finding.line;
    if (held && finding.source === "formatter" && finding.rule === "held")
      continue;
    result.push(held ? { ...finding, severity: "info" } : finding);
  }
  return result;
}

// Notices must not use up the limit for findings, however many blocks stay.
const maximumNotices = 100;

/** Name the lines that stay as written. The last notice sums up all further ones. */
export function holdNotices(ranges = []) {
  const notice = (line, message) => ({
    source: "formatter",
    rule: "held",
    line,
    column: 1,
    severity: "info",
    message,
  });
  const single = ({ start, end }) =>
    notice(start, `Kept lines ${start}–${end} as written.`);
  if (ranges.length <= maximumNotices) return ranges.map(single);
  const rest = ranges.slice(maximumNotices - 1);
  const { start } = rest[0],
    { end } = rest.at(-1);
  return [
    ...ranges.slice(0, maximumNotices - 1).map(single),
    notice(
      start,
      `Kept ${rest.length} more places in lines ${start}–${end} as written.`,
    ),
  ];
}

/** Format one document with its independent prose check, for ungrouped callers. */
export async function formatDocument(text, context, engine, memo) {
  const formatted = await prepareFormattedDocument(text, context, engine, memo);
  return {
    ...formatted,
    diagnostics: [
      ...holdNotices(formatted.held),
      ...heldDiagnostics(
        await checkProse(
          engine,
          formatted.output,
          context.config.syntax,
          context.config.analyzerLimits,
        ),
        formatted.held,
      ),
    ],
  };
}
