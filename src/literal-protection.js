// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { decodeMarkdown } from "./character-references.js";
import { parse } from "./analysis.js";
import { rawTokens } from "./html-fragment.js";
import { canContinueWithHtml, contentStart } from "./markdown-parser.js";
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

/** Keep a standalone dollar-delimited display literal outside line layout.
 * This only recognizes its source boundary. No math renderer is involved.
 */
export function displayLiteral(source, node) {
  if (node.type !== "paragraph") return false;
  const start = contentStart(node);
  if (!source.startsWith("$$", start)) return false;
  const raw = source
    .slice(start, node.position.end.offset)
    .replace(/[ \t]+$/u, "");
  if (raw.length < 4 || !raw.endsWith("$$")) return false;
  return !raw.slice(2, -2).includes("$$");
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

/** Hold everything from the first open literal to the end of the document.
 * Footnotes are displayed after the body, so an open literal reaches them. */
export function literalBlocks(text, tree) {
  const { children } = tree;
  const held = new Set();
  const first = openLiteral(tree);
  if (first < children.length)
    for (const [index, { type }] of children.entries())
      if (index >= first || type === "footnoteDefinition") held.add(index);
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

// The payload may supply a visible word or stop. Never expose its source
// gaps to an edit, including when a mask replaces several inline nodes.
function literalEdges(children, first, last) {
  const pending = [],
    pieces = [];
  for (let i = last - 1; i > first; i--) pending.push(children[i]);
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "text" || node.type === "inlineCode")
      pieces.push(node.value);
    else if (node.children)
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i]);
  }
  return displayedEdges(pieces.join(""));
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
        edges: literalEdges(children, i, close),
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
  if (next >= end || /\s/u.test(text[next])) return;
  let left = start;
  while (left > 0 && /[ \t]/u.test(text[left - 1])) left--;
  // Decode only for classification. Source offsets still own the gap.
  // A line contributes its ending once. Look ahead only after a stop,
  // through opener-only lines, so the next stop always ends the search.
  if (/[\p{L}\p{N}]/u.test(text[left - 1] ?? ""))
    return { start: left, end: next };
  let from = left;
  while (from && !/[\r\n$]/u.test(text[from - 1])) from--;
  const before = decodeMarkdown(text.slice(from, left));
  const { stop, closed } = displayedEnding(before);
  const mark = before[stop - 1];
  if (terminalMarks.test(mark) || mark === "…") {
    if (closed) {
      if (/[。！？]/u.test(mark)) return;
      for (let at = next; at < end;) {
        let to = at;
        while (to < end && !/[\r\n]/u.test(text[to])) to++;
        const { first } = displayedEdges(decodeMarkdown(text.slice(at, to)));
        if (first) {
          if (/[\p{Lu}\p{N}]/u.test(first)) return;
          break;
        }
        at = to + (text.startsWith("\r\n", to) ? 2 : 1);
      }
    } else {
      let first = stop;
      while (first && terminalMarks.test(before[first - 1])) first--;
      const marks = before.slice(first, stop);
      if (marks !== "...") return;
      let to = next;
      while (to < end && !/[\r\n]/u.test(text[to])) to++;
      if (!continuingEllipsis(marks, decodeMarkdown(text.slice(next, to))))
        return;
    }
  }
  return { start: left, end: next };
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

// A masked span can hide arbitrarily long padding and closing runs. Keep
// the same bounded display evidence for code and decoded prose. An absent
// stop decision means the entire run can follow a preceding stop.
export function displayedEdges(value) {
  const first = /[^\s"'\x60„“‘«‹「『（【([{*_~]/u.exec(value)?.[0];
  const { stop, closed } = displayedEnding(value);
  if (!stop) return { first, closed };
  const point = value[stop - 1];
  return { first, stopped: terminalMarks.test(point) || point === "…", closed };
}

function displayedEnding(value) {
  let stop = value.length;
  let closed = false;
  while (stop) {
    const point = value[stop - 1];
    // The parser already removed style delimiters from text leaves.
    // A freestanding operator in a possible formula is visible data.
    if (sentenceCloser.test(point)) closed = true;
    else if (!/\s/u.test(point)) break;
    stop--;
  }
  return { stop, closed };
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
    edges: displayedEdges(value),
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
      displayLiteral(text, node) ||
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
        edges: node.edges,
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
        ...(record.edges && { edges: record.edges }),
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
