// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { decodeMarkdown } from "./character-references.js";
import { parse } from "./analysis.js";
import { rawTokens } from "./html-fragment.js";
import { scanInlineMath } from "./inline-math.js";
import { diagnosticPosition } from "./markdown-inlines.js";
import {
  canContinueWithHtml,
  contentStart,
  continuationStart,
  taskSeparator,
} from "./markdown-parser.js";
export {
  scanInlineMath as dollarLayout,
  scanInlineMath as inlineExpressions,
  expressionCandidates,
} from "./inline-math.js";
import { fail } from "./contracts.js";
import {
  continuingEllipsis,
  sentenceCloser,
  terminalMarks,
} from "./sentence-policy.js";

/** Does this paragraph stay as written because Markdown reaches into one of its
 * formulas? A site can read formulas before Markdown does, so their characters
 * and the lines of a display formula must stay. No math renderer takes part. */
export function isLiteralParagraph(source, node) {
  return node.type === "paragraph" && exposesFormula(source, node);
}

const doubleDollar = /(?<![\\$])\$\$(?!\$)/gu;

// Put the children on a stack that visits them in order. A paragraph can have
// more children than one call can take arguments.
function pushChildren(stack, { children }) {
  for (let i = (children?.length ?? 0) - 1; i >= 0; i--)
    stack.push(children[i]);
}

// Every pass asks about the same nodes, so keep each answer.
const exposures = new WeakMap();
function exposesFormula(source, block) {
  let exposed = exposures.get(block);
  if (exposed === undefined)
    exposures.set(block, (exposed = findExposedFormula(source, block)));
  return exposed;
}

/** Find each formula that a site could read in the text of one paragraph. It
 * reads past every line break, even where the layout rules end a formula. */
function readableFormulas(text) {
  const anyLineBreak = (_, start) => ({ start, end: start + 1 });
  return scanInlineMath(text, 0, text.length, anyLineBreak);
}

// Markdown's rules for emphasis, links and other inlines cannot reach a formula
// that lies within one text node. A pair of double dollars is a display formula,
// and its line breaks matter too.
function findExposedFormula(source, block) {
  const { children } = block;
  const from = block.position.start.offset,
    to = block.position.end.offset;
  if (!/\$[^$]*\$/u.test(source.slice(from, to))) return false;
  const leaves = [],
    pieces = [];
  let cursor = from;
  const pending = [];
  pushChildren(pending, block);
  while (pending.length) {
    const node = pending.pop();
    const range = diagnosticPosition(node);
    if (node.children) pushChildren(pending, node);
    else if (range) {
      const { start, end } = range;
      if (node.type === "text") leaves.push([start.offset, end.offset]);
      else {
        // Code, HTML and images hold no formula. Keep every offset.
        const blank = "\uFFFC".repeat(end.offset - start.offset);
        pieces.push(source.slice(cursor, start.offset), blank);
        cursor = end.offset;
      }
    }
  }
  const text = pieces.join("") + source.slice(cursor, to);
  if (text.match(doubleDollar)?.length > 1) return true;
  if (children.length === 1 && children[0].type === "text") return false;
  let leaf = 0;
  for (const pair of readableFormulas(text)) {
    while (leaves[leaf]?.[1] < from + pair.end) leaf++;
    if (!(leaves[leaf]?.[0] <= from + pair.start)) return true;
  }
  return false;
}

export function isLineBreak(value) {
  return /^<br(?=[ \t\r\n/>])/iu.test(value);
}

/** Match one complete comment, excluding any surrounding visible HTML. */
export function isStandaloneHtmlComment(value) {
  const raw = value.trim();
  return raw.startsWith("<!--") && raw.indexOf("-->", 4) === raw.length - 3;
}

const inlineParents = new Set([
  "paragraph",
  "heading",
  "tableCell",
  "strong",
  "emphasis",
  "delete",
  "link",
  "linkReference",
]);

const tagNames = (list) => new Set(list.split(" "));
// A browser reads these as text up to their end tag. A renderer that filters
// them reads their content as HTML. Both agree when the content has no tags.
const textTags = tagNames(
  "iframe noembed noframes noscript script style textarea title xmp",
);
// These keep whitespace or switch to another language.
const literalTags = new Set([...textTags, ...tagNames("code math pre svg")]);
// Only these can stand between the two tags of a literal element. None of
// them can end it, move it or keep its end tag from being recognized.
const inlineTags = tagNames(
  "a abbr b bdi bdo big br cite data del dfn em font i img ins kbd mark q s samp small span strike strong sub sup time tt u var wbr",
);

// Whitespace after this token can matter until the end of the document.
function staysOpen({ kind, name, attrs }) {
  return (
    kind === "unfinished" ||
    (kind === "start" &&
      (name === "plaintext" || /white-space/iu.test(attrs.get("style") ?? "")))
  );
}

/** Find the first top-level block where raw HTML leaves the meaning of later
 * whitespace open. A literal element must end in the block or inline parent
 * that starts it. Returns the block count when every element does. */
function openLiteral(tree) {
  for (const [index, block] of tree.children.entries()) {
    const open = [];
    const pending = [{ node: block, parent: tree }];
    while (pending.length) {
      const { node, parent, leave } = pending.pop();
      if (leave && open.at(-1)?.parent === node) return index;
      if (leave) continue;
      if (node.type !== "html") {
        if (!node.children) continue;
        pending.push({ node, leave: true });
        for (let i = node.children.length - 1; i >= 0; i--)
          pending.push({ node: node.children[i], parent: node });
        continue;
      }
      const inline = inlineParents.has(parent.type);
      const owner = inline ? parent : node;
      for (const token of rawTokens(node.value)) {
        const { kind, name } = token;
        const last = open.at(-1);
        if (staysOpen(token)) return index;
        if (kind === "end" && last?.name === name) {
          if (last.parent !== owner) return index;
          open.pop();
        } else if (last && textTags.has(last.name)) return index;
        else if (kind === "start" && literalTags.has(name))
          open.push({ name, parent: owner });
        else if (last && name && !inlineTags.has(name)) return index;
      }
      if (!inline && open.length) return index;
    }
  }
  return tree.children.length;
}

const textBlocks = new Set(["heading", "paragraph", "tableCell"]);
// The destination of a link definition can hold the dollars of a formula.
const formulaBlocks = new Set([...textBlocks, "definition"]);

// Visit each block of these types with its top-level block.
function* eachBlock({ children }, types) {
  for (const [index, block] of children.entries()) {
    const pending = [block];
    while (pending.length) {
      const node = pending.pop();
      if (types.has(node.type)) yield { node, index };
      else pushChildren(pending, node);
    }
  }
}

// Pair the double dollars within one block. Return the offset of the one left
// over, which can open or close a display formula across blocks.
function unpairedDisplay(source, block) {
  let open;
  const pending = [block];
  while (pending.length) {
    const node = pending.pop();
    pushChildren(pending, node);
    if (["text", "definition"].includes(node.type) && node.position) {
      const { start, end } = node.position;
      for (const { index } of source
        .slice(start.offset, end.offset)
        .matchAll(doubleDollar))
        open = open === undefined ? start.offset + index : undefined;
    }
  }
  return open;
}

function startsLine(source, offset, block) {
  let at = offset;
  while (at && /[ \t>]/u.test(source[at - 1])) at--;
  return at <= contentStart(block) || /[\r\n]/u.test(source[at - 1]);
}

/** Find the top-level blocks with a formula that Markdown takes apart. A display
 * formula can contain a line that reads as a heading, a list or another block,
 * but no blank line. A heading and a table have no literal form of their own. */
function* splitFormulaBlocks(source, tree) {
  const blankLine = /(?:\r\n|\r(?!\n)|\n)[ \t>]*[\r\n]/u;
  let first, start;
  for (const { node, index } of eachBlock(tree, formulaBlocks)) {
    if (
      !["definition", "paragraph"].includes(node.type) &&
      exposesFormula(source, node)
    )
      yield index;
    const unpaired = unpairedDisplay(source, node);
    if (unpaired === undefined) continue;
    const { offset } = node.position.end;
    if (first !== undefined && !blankLine.test(source.slice(start, offset))) {
      for (; first <= index; first++) yield first;
      first = undefined;
    } else {
      start = unpaired;
      first = startsLine(source, unpaired, node) ? index : undefined;
    }
  }
}

// Jekyll, Hugo and similar tools replace such a command before Markdown reads the
// page, and kramdown reads its attribute lists the same way.
const commandEnds = { "{%": "%}", "{{": "}}", "{#": "#}", "{:": "}" };

/** List the template commands in a text. Each one ends at the first closer, but
 * not behind a line of colons, which starts or ends a box in any case. Behind any
 * line break it can only end if the lines do not count one by one. */
function* templateCommands(text, byLine = false) {
  const closers = new Map();
  const limits = byLine ? /[\r\n]/gu : /[\r\n][ \t>]*:{3}/gu;
  const nextLimit = () => limits.exec(text)?.index ?? text.length;
  let limit = nextLimit();
  let at = text.indexOf("{");
  while (at >= 0) {
    const start = at;
    while (limit < start) limit = nextLimit();
    const closer = commandEnds[text.slice(start, start + 2)];
    let end = closers.get(closer) ?? 0;
    // Search for a closer only once, because a text can hold many openers.
    if (closer && end >= 0 && end < start + 2) {
      end = text.indexOf(closer, start + 2);
      closers.set(closer, end);
    }
    const complete = closer && end >= 0 && end < limit;
    at = complete ? end + closer.length : start + 1;
    if (at > start + 1) yield { start, end: at };
    at = text.indexOf("{", at);
  }
}

// Put one character in the place of each range, and keep every offset.
function maskRanges(text, ranges, char) {
  const pieces = [];
  let cursor = 0;
  for (const { start, end } of ranges) {
    pieces.push(text.slice(cursor, start), char.repeat(end - start));
    cursor = end;
  }
  return pieces.join("") + text.slice(cursor);
}

/** Find the lines of a block that another tool reads on their own. Docusaurus,
 * VuePress and Pandoc start and end a box with a line of colons. A template
 * command can insert any text, so a line below it that looks like a link
 * definition can be one. Nothing joins or splits these lines, and a line outside
 * the containers of its paragraph stays outside. */
export function separateLines(source, block) {
  const { start, end } = block.position;
  const raw = source.slice(start.offset, end.offset);
  const found = [];
  if (!/:::|\{[%{#:]/u.test(raw)) return found;
  // Mask the HTML and then the commands outside it, because both can go on in the
  // next line.
  const tags = [];
  const pending = [block];
  while (pending.length) {
    const node = pending.pop();
    pushChildren(pending, node);
    if (node.type === "html")
      tags.push({
        start: node.position.start.offset - start.offset,
        end: node.position.end.offset - start.offset,
      });
  }
  const text = maskRanges(raw, tags, "\u0001");
  // Each row of a table stands for itself.
  const commands = templateCommands(text, block.type === "table");
  const masked = maskRanges(text, commands, "\0");
  let definitions = false;
  for (const { index, 0: row } of masked.matchAll(/^.+$/gmu)) {
    const line = row.replace(/^[ \t>]+/u, "");
    const command = line.includes("\0");
    const alone = command && /^[\0\u0001 \t]+$/u.test(line);
    const label =
      (command || definitions) && /^\[((?:\\.|[^\]\\])+)\]:/u.exec(line);
    const definition = Boolean(label);
    definitions = alone || (definitions && definition);
    if (!alone && !definition && !line.startsWith(":::")) continue;
    const from = start.offset + index;
    const name = from + row.length - line.length + 1;
    // The text of an empty task box starts in the next line.
    const first = !index && !taskSeparator(block);
    found.push({
      start: from,
      end: from + row.length,
      first,
      outside: !first && continuationStart(block, from) === from,
      // The label of a possible definition, with its commands.
      label: label ? source.slice(name, name + label[1].length) : undefined,
    });
  }
  return found;
}

/** List the lines that a template command can turn into link definitions. */
export function templateDefinitions(source, tree) {
  const found = [];
  if (/\{[%{#:]/u.test(source))
    for (const { node } of eachBlock(tree, new Set(["paragraph"])))
      for (const line of separateLines(source, node))
        if (line.label !== undefined) found.push(line);
  return found;
}

const proseBlocks = new Set(["heading", "paragraph", "table"]);

/** Does a formatted text keep each template command? No character of it changes,
 * and no line breaks inside it. */
export function keepsTemplateCommands(before, beforeTree, after, afterTree) {
  if (!/\{[%{#:]/u.test(before)) return true;
  const list = (source, tree) =>
    Array.from(eachBlock(tree, proseBlocks), ({ node: { position } }) => {
      const raw = source.slice(position.start.offset, position.end.offset);
      return Array.from(templateCommands(raw), ({ start, end }) => {
        const rows = raw.slice(start, end).split(/\r\n?|\n/u);
        const value = rows.join(" ").replace(/[ \t>]+/gu, " ");
        return { value, breaks: rows.length };
      });
    }).flat();
  const [old, commands] = [list(before, beforeTree), list(after, afterTree)];
  return (
    old.length === commands.length &&
    old.every(
      ({ value, breaks }, i) =>
        value === commands[i].value && breaks >= commands[i].breaks,
    )
  );
}

/** Does a layout keep each line that another tool reads on its own? Such a line
 * can lose its indentation, but it cannot move into a container or a row. */
export function keepsSeparateLines(before, beforeTree, after, afterTree) {
  if (!/:::|\{[%{#:]/u.test(before)) return true;
  const list = (source, tree) =>
    Array.from(eachBlock(tree, proseBlocks), ({ node }) =>
      separateLines(source, node).map(({ start, end, first, outside }) => ({
        value: source
          .slice(start, end)
          .replace(/[\s>]+/gu, " ")
          .trim(),
        place: Number(!first) + Number(outside),
      })),
    ).flat();
  const [old, lines] = [list(before, beforeTree), list(after, afterTree)];
  return (
    old.length === lines.length &&
    old.every(
      ({ value, place }, i) =>
        value === lines[i].value && place <= lines[i].place,
    )
  );
}

// Python-Markdown and its extensions read this line as the title of a box or a
// tab. The lines below belong to it if they are indented by four more columns.
const indentedBox =
  /^[ \t>]*(?:(?:!!!|\?{3}\+?) ?(?:[\p{L}\p{N}_-]+(?: +[\p{L}\p{N}_-]+)*(?: +".*")?|".*")|={3}[+!]* +".*")[ \t]*$/mu;
// Split a line into its text and the column where the text starts.
function indentedText(line, marks) {
  const [prefix] = marks.exec(line);
  let column = 0;
  for (const char of prefix) column += char === "\t" ? 4 - (column % 4) : 1;
  return { text: line.slice(prefix.length), column };
}

// mkdocstrings reads the indented lines right below a line of colons, whatever
// block the last of them belongs to.
function opensIndentedBox(source, { position: { start, end } }) {
  const lines = source
    .slice(start.offset - start.column + 1)
    .split(/\r\n?|\n/u, end.line - start.line + 2);
  return lines.some((line, i) => {
    const colons = indentedText(
      line,
      /^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t]|\[[ xX]\][ \t])*/u,
    );
    const below = indentedText(lines[i + 1] ?? "", /^[ \t>]*/u);
    return (
      colons.text.startsWith(":::") &&
      below.text !== "" &&
      below.column >= colons.column + 4
    );
  });
}

/** Find the top-level blocks with a box or a tab whose indentation counts. GFM
 * reads its lines as prose, which would lose their indentation or join, and the
 * rest as an indented code block. */
function* boxBlocks(source, tree) {
  for (const { node, index } of eachBlock(tree, proseBlocks)) {
    const { start, end } = node.position;
    const raw = source.slice(start.offset, end.offset);
    if (
      !indentedBox.test(raw) &&
      !(raw.includes(":::") && opensIndentedBox(source, node))
    )
      continue;
    yield index;
    const next = tree.children[index + 1];
    if (
      next?.type === "code" &&
      /[ \t]/u.test(source[next.position.start.offset])
    )
      yield index + 1;
  }
}

const footnotes = new Set(["footnoteDefinition"]);

/** Hold the blocks whose layout can change a formula or a box, and everything
 * from the first open literal to the end of the document. Footnotes are displayed
 * after the body, so an open literal reaches them. */
export function literalBlocks(text, tree) {
  const { children } = tree;
  const held = new Set(
    text.includes("$") ? splitFormulaBlocks(text, tree) : [],
  );
  if (/!!!|\?{3}|={3}|:{3}/u.test(text))
    for (const index of boxBlocks(text, tree)) held.add(index);
  const first = openLiteral(tree);
  if (first < children.length) {
    for (let index = first; index < children.length; index++) held.add(index);
    for (const { index } of eachBlock(tree, footnotes)) held.add(index);
  }
  return held;
}

// Formatting and diagnostics share a single hold for adjacent literal
// blocks. Call only at the start of a run, then resume after its end.
export function literalRunEnd(blocks, first) {
  let last = first;
  while (blocks.has(last + 1)) last++;
  return last;
}

// Pair literal tags within one inline parent. A parent with any other tag
// order belongs to a held block, whose content no caller edits.
function literalPairs(parent) {
  let open, pairs;
  if (!inlineParents.has(parent.type)) return;
  for (const [index, child] of parent.children.entries()) {
    if (child.type !== "html") continue;
    for (const { kind, name } of rawTokens(child.value)) {
      if (!literalTags.has(name)) continue;
      if (kind === "start") (open ??= []).push({ name, index });
      else if (open?.at(-1)?.name === name) {
        const first = open.pop().index;
        if (!open.length) (pairs ??= new Map()).set(first, index);
      }
    }
  }
  return pairs;
}

// The payload can end with a visible stop. Never expose its source gaps to an
// edit, including when a mask replaces several inline nodes.
function literalEndsWithStop(children, first, last) {
  const pending = [],
    pieces = [];
  for (let i = last - 1; i > first; i--) pending.push(children[i]);
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "text" || node.type === "inlineCode")
      pieces.push(node.value);
    else pushChildren(pending, node);
  }
  return endsWithStop(pieces.join(""));
}

/** Present a paired literal element as one node to layout and sentence consumers.
 * The parser owns tokenization, so apparent tags in quoted attributes, comments
 * or Markdown code spans cannot end a pair. Leave the public tree untouched. */
export function literalChildren(text, parent) {
  const children = parent.children ?? [];
  const pairs = literalPairs(parent);
  if (!pairs) return children;
  const result = [];
  for (let i = 0; i < children.length; i++) {
    const close = pairs.get(i);
    if (close === undefined) result.push(children[i]);
    else {
      const { start } = children[i].position,
        { end } = children[close].position;
      result.push({
        type: "html",
        literal: true,
        stopped: literalEndsWithStop(children, i, close),
        position: { start, end },
        value: text.slice(start.offset, end.offset),
      });
      i = close;
    }
  }
  return result;
}

// Both stages assign ownership over the same editable gap. Explicit quote
// prefixes, hard breaks and sentence stops cannot join dollar operands.
export function expressionGap(text, start, end, quotes = 0) {
  // The printer puts a quote marker on every emitted continuation,
  // including a lazy line. Use that boundary in the source view too.
  if (quotes || text.slice(start - 2, start) === "  ") return;
  let escape = start;
  while (escape > 0 && text[escape - 1] === "\\") escape--;
  if ((start - escape) % 2) return;
  let next = start + (text.startsWith("\r\n", start) ? 2 : 1);
  while (next < end && /[ \t]/u.test(text[next])) next++;
  if (next >= end || /[\r\n]/u.test(text[next])) return;
  let left = start;
  while (left > 0 && /[ \t]/u.test(text[left - 1])) left--;
  // Most breaks follow a word. Only another ending needs its line decoded.
  if (/[\p{L}\p{N}]/u.test(text[left - 1] ?? ""))
    return { start: left, end: next };
  let row = left;
  while (row && !/[\r\n]/u.test(text[row - 1])) row--;
  const line = decodeMarkdown(text.slice(row, left));
  // A sentence stop before the break ends the formula, whatever closes it or
  // follows it. Only three periods can continue with a lowercase letter.
  const marks = isStop(line.at(-4)) ? undefined : line.slice(-3);
  if (
    endsWithStop(line) &&
    !continuingEllipsis(marks, text.slice(next, next + 2))
  )
    return;
  return { start: left, end: next };
}

/** Does this character end a sentence? */
export function isStop(point) {
  return point === "…" || terminalMarks.test(point ?? "");
}

/** Does this displayed text end with a sentence stop, apart from closing marks
 * and invisible characters? Text without any other character gives no answer. */
export function endsWithStop(value) {
  let end = value.length;
  while (
    end &&
    (sentenceCloser.test(value[end - 1]) || /[\s\p{Cf}]/u.test(value[end - 1]))
  )
    end--;
  return end ? isStop(value[end - 1]) : undefined;
}

// Read the element name of an already parsed inline HTML token.
// Attributes cannot contribute to a citation or a preceding word.
export function phrasingTag(value) {
  if (/^<wbr(?=[ \t\r\n/>])/iu.test(value)) return "word-break";
  if (/^<\/?a(?=[ \t\r\n/>])/iu.test(value))
    return value[1] === "/" ? "anchor-close" : "anchor-open";
  const match =
    /^<(\/?)(?:abbr|b|bdi|bdo|cite|code|data|del|dfn|em|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)(?=[ \t\r\n/>])/iu.exec(
      value,
    );
  return match ? (match[1] ? "close" : "open") : null;
}

// Three grouped digits, a decimal separator and one more digit.
// Keep protected code prefixes and authored text on the same bound.
export const adjacentWordLimit = 5;
export function endsOperand(value) {
  return /[\p{L}\p{M}\p{N}\p{Pc})\]]$/u.test(value);
}

function codeHints(value) {
  let prefix = "";
  let remaining = adjacentWordLimit;
  for (const point of value) {
    prefix += point;
    if (--remaining === 0) break;
  }
  return {
    prefix,
    stopped: endsWithStop(value),
    operand: endsOperand(value),
    word: finalWordCharacter(value),
    host: hostFragment(value, true),
    last: value.trimEnd().at(-1) ?? "",
  };
}

// A fixed-size summary suffices even for a long protected identifier.
// Numeric fragments can join across nodes. Any other continuation turns
// a single initial, pronoun or decimal run into an ordinary word.
export function hostFragment(value, code = false) {
  let kind,
    digits = 0;
  for (let i = value.length; i > 0;) {
    const end = i;
    if (/[\uDC00-\uDFFF]/u.test(value[--i]) && i > 0) i--;
    const point = value.slice(i, end);
    if (!/[\p{L}\p{N}\p{M}\p{Pc}]/u.test(point))
      return {
        kind,
        digits,
        boundary: true,
        ellipsis: value === "...",
        rangeEnd: kind === "number" && value.endsWith("...", i + 1),
        dotted:
          /^[.,．]$/u.test(point) &&
          !(
            (!code || !kind) &&
            value.endsWith("...", i + 1) &&
            !/[\p{N}.]$/u.test(value.slice(Math.max(0, i - 4), i - 2))
          ),
      };
    if (!kind && /^[iI]$/u.test(point)) kind = "pronoun";
    else if (!kind && /^\p{L}$/u.test(point)) kind = "initial";
    else if ((!kind || kind === "number") && /^\p{Nd}$/u.test(point)) {
      kind = "number";
      digits++;
    } else return { kind: "other", boundary: true };
  }
  return { kind, digits, boundary: false };
}

export function finalWordCharacter(value) {
  return /([\p{L}\p{N}])\p{M}*$/u.exec(value)?.[1] ?? "";
}

/** Keep opaque metadata/HTML and whitespace-sensitive code spans out of printers. */
export function protectOpaqueLiterals(
  text,
  memo,
  endOfLine,
  sentencePass = false,
) {
  const tree = memo ? memo.parse(text) : parse(text);
  const records = [];
  let maskedLabel = false;
  const seed = "MQ_OPAQUE_" + createHash("sha256").update(text).digest("hex");
  if (text.includes(seed))
    fail("PRESERVATION", "Literal protection collision.");
  function visit(node, inline = false, inHeading = false) {
    // Recovered GFM links have no independent authored span. They cannot
    // contain source literals and their surrounding block owns the bytes.
    if (!node.position && (node.type === "text" || node.type === "link"))
      return;
    // The sentence scanner treats links as atoms. It needs the authored
    // label both for reference lookup and for visible citation text.
    // Keep HTML and code protected for the independent layout pass.
    const link = node.type === "link" || node.type === "linkReference";
    if (link && sentencePass) return;
    const inlineContext =
      inline || ["paragraph", "heading", "tableCell"].includes(node.type);
    const start = contentStart(node),
      end = node.position.end.offset;
    const raw = text.slice(start, end);
    if (
      isLiteralParagraph(text, node) ||
      ["yaml", "toml", "json", "html"].includes(node.type) ||
      // The printer folds code within a Setext heading before emitting ATX.
      // Restoring a raw newline there would terminate the heading early.
      (!inHeading &&
        node.type === "inlineCode" &&
        /[ \t](?:\r\n|\r|\n)/u.test(raw))
    ) {
      const marker = seed + "_" + records.length;
      const replacement =
        node.type === "inlineCode" || node.type === "paragraph"
          ? `\`${marker}\``
          : node.type === "html"
            ? // A comment placeholder can become a block in a loose list and
              // split a continued paragraph. Keep inline HTML inline for printers.
              inline
              ? `<span data-mq="${marker}"></span>`
              : `<!-- ${marker} -->`
            : `${node.type === "toml" ? "+++" : "---"}\n${marker}\n${node.type === "toml" ? "+++" : "---"}`;
      records.push({
        start,
        end,
        marker,
        replacement,
        raw,
        inlineHtml: inline && node.type === "html",
        literal: node.literal === true,
        stopped: node.stopped,
        blockComment:
          !inline && node.type === "html"
            ? isStandaloneHtmlComment(raw)
            : undefined,
        code: node.type === "inlineCode" ? codeHints(node.value) : undefined,
        html: inline && node.type === "html" ? node.value : undefined,
      });
      return;
    }
    const before = records.length;
    for (const child of literalChildren(text, node))
      visit(child, inlineContext, inHeading || node.type === "heading");
    if (link && records.length !== before) maskedLabel = true;
  }
  visit(tree);
  // Source-order spans permit one assembly. Rebuilding a megabyte document per
  // inline HTML node made retained real corpora exceed the analysis deadline.
  const protectedPieces = [];
  // Keep the authored kind and comment visibility at the replacement
  // offset. Neither the wrapper's tag nor its marker is visible prose.
  const inlineHtml = new Map();
  const inlineEndings = new Map();
  let displacement = 0;
  let offset = 0;
  for (const record of records) {
    protectedPieces.push(text.slice(offset, record.start), record.replacement);
    // Both comments and other HTML blocks use comment-shaped masks. Only the
    // original kind is evidence that a list interruption is invisible.
    if (record.blockComment !== undefined)
      inlineHtml.set(record.start + displacement, {
        blockComment: record.blockComment,
      });
    const role = record.inlineHtml && phrasingTag(record.html);
    if (record.inlineHtml) {
      const { html } = record;
      inlineHtml.set(record.start + displacement, {
        canBreak: canContinueWithHtml(html),
        ...(role && { role }),
        end: record.start + displacement + record.replacement.length,
        literal: record.literal,
        ...(record.literal && { stopped: record.stopped }),
        comment: html.startsWith("<!--"),
        hasWord: /[\p{L}\p{N}]/u.test(html),
      });
    }
    // A replacement may cover multiple tokens. The bounded prefix and
    // ending describe the original without granting access to edit it.
    if (record.inlineHtml || record.code) {
      const start = record.start + displacement;
      inlineEndings.set(start + record.replacement.length, {
        start,
        ...record.code,
        lineBreak: record.inlineHtml && isLineBreak(record.html),
        closing: record.inlineHtml && record.html.startsWith("</"),
        literal: record.literal,
        role,
        comment: record.inlineHtml && record.html.startsWith("<!--"),
      });
    }
    displacement += record.replacement.length - record.raw.length;
    offset = record.end;
  }
  protectedPieces.push(text.slice(offset));
  return {
    text: protectedPieces.join(""),
    inlineHtml,
    inlineEndings,
    // The printer sees placeholders. A table lines up by the HTML that its cells
    // contain, and a paragraph can start with an attribute line.
    reveal: (value) =>
      value.replace(
        new RegExp(
          `<span data-mq="${seed}_(\\d+)"></span>|\`${seed}_(\\d+)\``,
          "gu",
        ),
        (_, html, literal) => records[html ?? literal].raw,
      ),
    sentenceView: maskedLabel
      ? () => protectOpaqueLiterals(text, memo, endOfLine, true)
      : undefined,
    restore(output) {
      const eol = endOfLine === "crlf" ? "\r\n" : "\n";
      const pieces = [],
        seen = new Set();
      let offset = 0;
      // Scan the collision-checked seed once; require every complete wrapper
      // exactly once, including markers a printer duplicated outside a wrapper.
      for (const match of output.matchAll(new RegExp(seed + "_(\\d+)", "gu"))) {
        const index = Number(match[1]);
        const record = records[index];
        if (!record || seen.has(index) || match[0] !== record.marker)
          fail("PRESERVATION", "Formatting changed opaque literal protection.");
        const needle = record.replacement.replace(/\r\n|\r|\n/gu, eol);
        const start = match.index - needle.indexOf(record.marker);
        const end = start + needle.length;
        if (start < offset || output.slice(start, end) !== needle)
          fail("PRESERVATION", "Formatting changed opaque literal protection.");
        seen.add(index);
        pieces.push(
          output.slice(offset, start),
          record.raw.replace(/\r\n|\r|\n/gu, eol),
        );
        offset = end;
      }
      if (seen.size !== records.length)
        fail("PRESERVATION", "Formatting changed opaque literal protection.");
      pieces.push(output.slice(offset));
      return pieces.join("");
    },
  };
}
