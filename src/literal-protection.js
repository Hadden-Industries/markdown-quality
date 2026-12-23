// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { decodeMarkdown } from "./character-references.js";
import { parse } from "./analysis.js";
import { literalTagStream } from "./html-fragment.js";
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

// The root pass rebuilds the pair map for each original inline parent.
// A child walk must not restart HTML parsing at a Markdown style boundary.
const inlinePairs = new WeakMap();

// Keep independent Markdown flows separate. In particular a footnote can
// appear anywhere in the source without sharing HTML state with the body.
// Project every HTML atom, including the end of a comment from a prior block.
function literalOwners(tree, text) {
  const scopes = [],
    entries = [];
  function flow(last, end) {
    const scope = {
      last,
      end,
      chunks: [],
      owners: [],
      length: 0,
      open: new Map(),
    };
    scopes.push(scope);
    return scope;
  }
  const body = flow(tree.children.length - 1, text.length);
  for (const [index, block] of tree.children.entries()) {
    const pending = [{ node: block, parent: tree, slot: index, scope: body }];
    while (pending.length) {
      const { node, parent, slot, scope } = pending.pop();
      if (node.type !== "html") {
        if (!node.children) continue;
        inlinePairs.delete(node);
        const childScope =
          node.type === "footnoteDefinition"
            ? flow(index, node.position.end.offset)
            : scope;
        for (let i = node.children.length - 1; i >= 0; i--)
          pending.push({
            node: node.children[i],
            parent: node,
            slot: i,
            scope: childScope,
          });
        continue;
      }
      const inline = inlineParents.has(parent.type);
      if (scope.chunks.length) {
        scope.chunks.push("\n");
        scope.length++;
      }
      const entry = {
        offset: scope.length,
        index,
        slot,
        inline,
        owner: inline ? parent : node,
        node,
        scope,
        tags: [],
      };
      scope.owners.push(entry);
      entries.push(entry);
      scope.chunks.push(node.value);
      scope.length += node.value.length;
    }
  }
  for (const { owners, chunks } of scopes) {
    if (!owners.length) continue;
    let cursor = 0;
    for (const { start, name, kind } of literalTagStream(chunks.join(""))) {
      while (cursor + 1 < owners.length && owners[cursor + 1].offset <= start)
        cursor++;
      owners[cursor].tags.push({ name, kind });
    }
  }
  return { scopes, entries };
}

// Keep source ordering across flows so overlapping intervals can be
// combined in one pass. An isolated Markdown code block is self-contained.
export function literalBlocks(text, tree, intervals) {
  const held = new Set();
  if (!/<[a-z]/iu.test(text)) return held;
  const { scopes, entries } = literalOwners(tree, text);
  const starts = [];
  for (const entry of entries) {
    const { open } = entry.scope;
    for (const { kind, name } of entry.tags) {
      let stack = open.get(name);
      if (kind === "start") {
        if (!entry.inline && name === "code" && !stack?.length) continue;
        if (!stack) open.set(name, (stack = []));
        const span = { entry };
        starts.push(span);
        stack.push(span);
      } else if (stack?.length) {
        const span = stack.pop();
        const first = span.entry;
        if (first.owner !== entry.owner) {
          span.last = entry.index;
          span.end = entry.node.position.end.offset;
        } else if (first.inline) {
          let pairs = inlinePairs.get(first.owner);
          if (!pairs) inlinePairs.set(first.owner, (pairs = new Map()));
          pairs.set(first.slot, entry.slot);
        }
        if (stack.length) stack[0].nested = true;
      }
    }
  }
  for (const { last, end, open } of scopes) {
    for (const [name, stack] of open) {
      const span = stack[0];
      if (!span || (name === "code" && !span.nested)) continue;
      span.last = last;
      span.end = end;
    }
  }
  // Start order is source order, including for overlapping pairs.
  let through = -1;
  for (const { entry, last, end } of starts) {
    if (last === undefined) continue;
    for (let i = Math.max(entry.index, through + 1); i <= last; i++)
      held.add(i);
    through = Math.max(through, last);
    if (intervals) {
      const start = entry.node.position.start.offset;
      const prior = intervals.at(-1);
      if (prior && prior.end >= start) prior.end = Math.max(prior.end, end);
      else intervals.push({ start, end });
    }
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

/** Present paired code and pre tags as one literal to layout and sentence consumers.
 * The parser owns tokenization, so apparent tags in quoted attributes, comments
 * or Markdown code spans cannot end a pair. Leave the public tree untouched. */
export function literalChildren(text, parent) {
  const children = parent.children ?? [];
  let pairs;
  if (parent.type === "root") {
    const held = literalBlocks(text, parent);
    if (!held.size) return children;
    pairs = new Map();
    let first;
    for (const index of held) {
      if (!held.has(index - 1)) first = index;
      pairs.set(first, index);
    }
  } else {
    pairs = inlinePairs.get(parent);
  }
  if (!pairs) return children;
  const result = [];
  for (let i = 0; i < children.length; i++) {
    let close = pairs.get(i);
    if (close === undefined) result.push(children[i]);
    else {
      // Merge crossed code/pre pairs before slicing. Each child inside
      // the union is visited once, even when another pair extends it.
      for (let j = i + 1; j < close; j++)
        close = Math.max(close, pairs.get(j) ?? close);
      const { start } = children[i].position,
        { end } = children[close].position;
      result.push({
        type: "html",
        literal: true,
        edges:
          parent.type === "root" ? undefined : literalEdges(children, i, close),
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
