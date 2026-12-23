// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { parse } from "./analysis.js";
import { authoredHtmlTags } from "./html-fragment.js";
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

function* literalTags(node, inline, state) {
  // An inline HTML node is already one complete Markdown token. Never
  // search inside a comment, declaration or processing instruction.
  if (inline && !/^<\/?[a-z]/iu.test(node.value)) return;
  for (const tag of authoredHtmlTags(node.value, state)) {
    if (tag.name === "pre" || tag.name === "code") yield tag;
    if (inline) return;
  }
}

// Inline HTML can cross Markdown parents and even block boundaries. An
// unmatched pre still owns whitespace after the last inner close. Bound
// uncertain spans in source order and merge overlapping ranges once.
export function literalBlocks(text, tree) {
  const held = new Set();
  if (!/<(?:pre|code)(?=[ \t\r\n\f/>])/iu.test(text)) return held;
  const state = {};
  const open = { pre: [], code: [] };
  const ranges = new Map();
  function hold(first, last) {
    ranges.set(first, Math.max(last, ranges.get(first) ?? first));
  }
  for (const [index, block] of tree.children.entries()) {
    const pending = [{ node: block, parent: tree }];
    while (pending.length) {
      const { node, parent } = pending.pop();
      if (node.type !== "html") {
        for (let i = (node.children?.length ?? 0) - 1; i >= 0; i--)
          pending.push({ node: node.children[i], parent: node });
        continue;
      }
      const inline = inlineParents.has(parent.type);
      // Each block owns its payload, even when two blocks share a parent.
      // Use the original node positions for holds, never cooked HTML offsets.
      const owner = inline ? parent : node;
      for (const { kind, name } of literalTags(node, inline, state)) {
        const stack = open[name];
        if (kind === "start") {
          // A standalone code block cannot capture other Markdown blocks.
          // Inside inline code it still consumes its own matching close.
          if (inline || name === "pre" || stack.length)
            stack.push({ index, owner });
        } else if (stack.length) {
          const start = stack.pop();
          if (start.owner !== owner) hold(start.index, index);
          if (stack.length) stack[0].nested = true;
        }
      }
    }
  }
  if (open.pre.length) hold(open.pre[0].index, tree.children.length - 1);
  if (open.code[0]?.nested) hold(open.code[0].index, tree.children.length - 1);
  let through = -1;
  for (let i = 0; i < tree.children.length; i++) {
    through = Math.max(through, ranges.get(i) ?? -1);
    if (i <= through) held.add(i);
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
    if (children.length < 2 || !inlineParents.has(parent.type)) return children;
    const state = {};
    let code, pre;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.type !== "html" || !child.position) continue;
      // Neither element is void. Even an apparent self-closing slash
      // cannot release the following content before a matching end tag.
      for (const { kind, name } of literalTags(child, true, state)) {
        const stack = name === "code" ? (code ??= []) : (pre ??= []);
        if (kind === "start") stack.push(i);
        else if (stack.length) {
          // A nested opener can consume the only closer. Keep the outer
          // interval through the last available close, even in that case.
          (pairs ??= new Map()).set(stack[0], i);
          stack.pop();
        }
      }
    }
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
  // Closing punctuation can follow a sentence stop before the physical
  // break. Inspect only the two runs adjoining the gap, never a later word.
  let stop = left;
  while (stop > 0 && sentenceCloser.test(text[stop - 1])) stop--;
  if (stop < left && stop > 0) {
    if (/[。！？]/u.test(text[stop - 1])) return;
    let word = next;
    while (word < end && /["'“„‘«‹「『（【([{]/u.test(text[word])) word++;
    if (
      (terminalMarks.test(text[stop - 1]) || text[stop - 1] === "…") &&
      /^[\p{Lu}\p{N}]/u.test(text.slice(word, Math.min(end, word + 2)))
    )
      return;
  }
  if (text[left - 1] === "…") return;
  let first = left;
  while (first > 0 && terminalMarks.test(text[first - 1])) first--;
  if (
    first < left &&
    !continuingEllipsis(text.slice(first, left), text.slice(next, next + 2))
  )
    return;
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
  const first = /[^\s"'„“‘«‹「『（【([{*_~]/u.exec(value)?.[0];
  let end = value.length;
  let closed = false;
  while (end) {
    const point = value[end - 1];
    if (sentenceCloser.test(point) || /[*_~]/u.test(point)) closed = true;
    else if (!/\s/u.test(point))
      return {
        first,
        stopped: terminalMarks.test(point) || point === "…",
        closed,
      };
    end--;
  }
  return { first, closed };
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
