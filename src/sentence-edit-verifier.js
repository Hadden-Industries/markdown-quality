// SPDX-License-Identifier: AGPL-3.0-only
import { fail } from "./contracts.js";
import {
  isLiteralParagraph,
  dollarLayout,
  expressionGap,
  literalBlocks,
} from "./literal-protection.js";
import { contentStart, footnoteContinuation } from "./markdown-parser.js";
import {
  eligibleSourceGap,
  leafEnd,
  sentencePosition,
  textLeaves,
  OffsetTable,
  paragraphs,
  sourceLines,
} from "./source-positions.js";

export function continuationPrefix(text, paragraph, lineStarts) {
  const { start } = paragraph.position;
  const prefix = footnoteContinuation(
    text.slice(lineStarts[start.line - 1], start.offset),
  );
  return prefix.replace(/[^> \t]/gu, " ");
}

function requireEdit(condition) {
  if (!condition)
    fail("PRESERVATION", "Sentence edits disagree with the parsed source.");
}

function validEdit(kind, start, end) {
  return (
    (kind === "join" || kind === "split") &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= 0xffffffff
  );
}

// Proposals carry no authority over their container or replacement. The
// verifier obtains both independently from the tree and the selected EOL.
class Proposals {
  offsets = new OffsetTable();
  get length() {
    return this.offsets.length;
  }
  add(kind, { start, end }) {
    requireEdit(validEdit(kind, start, end));
    this.offsets.add(start, end, Number(kind === "join"));
  }
  *[Symbol.iterator]() {
    for (let i = 0; i < this.length; i++)
      yield {
        kind: this.offsets.at(i, 2) ? "join" : "split",
        start: this.offsets.at(i, 0),
        end: this.offsets.at(i, 1),
      };
  }
}

export function mappedEdits() {
  return new Proposals();
}

// Merge ordered proposals with the actual paragraph leaves and their literal
// ranges. Keep only the current range and its joins unless a trace is wanted.
export function verifySentenceEdits(
  text,
  tree,
  edits,
  candidate,
  eol = "\n",
  record = false,
  literal = literalBlocks(text, tree),
) {
  requireEdit(eol === "\n" || eol === "\r\n");
  const trace = record ? { edits: [], ranges: [] } : undefined;
  const proposed = edits[Symbol.iterator]();
  let next = proposed.next();
  let previous = 0,
    cursor = 0,
    lines;
  for (const { node, quotes } of paragraphs(tree, literal)) {
    if (next.done && !record) break;
    if (isLiteralParagraph(text, node)) continue;
    let prefix;
    for (const { child, nested, sibling } of textLeaves(text, node)) {
      if (nested && quotes) continue;
      const position = sentencePosition(text, child, node);
      if (!position) continue;
      const left = child.position ? contentStart(child) : position.start.offset,
        right = quotes
          ? position.end.offset
          : leafEnd(text, position.end.offset, sibling);
      if (!record && (next.done || next.value.start >= right)) continue;
      const literals = dollarLayout(text, left, right, (source, at, limit) =>
        expressionGap(source, at, limit, quotes),
      );
      let literal = literals.next().value;
      let join = 0;
      while (!next.done && next.value.start < right) {
        const { kind, start, end } = next.value;
        requireEdit(
          validEdit(kind, start, end) &&
            (!nested || kind === "join") &&
            // Never scan back through a previously verified complete gap.
            eligibleSourceGap(
              text,
              start,
              end,
              quotes,
              Math.max(left, previous),
              right,
              node,
            ),
        );
        while (literal && literal.end <= start) {
          trace?.ranges.push({ start: literal.start, end: literal.end });
          literal = literals.next().value;
          join = 0;
        }
        if (literal && literal.start < end) {
          // A scanner-declared soft join is the sole editable part of a
          // multiline expression. Neighbouring formulae stay protected.
          const joins = literal.joins;
          requireEdit(kind === "join" && joins?.length);
          while (join < joins.length && joins[join].end <= start) join++;
          requireEdit(joins[join]?.start === start && joins[join].end === end);
        }
        const gap = text.slice(start, end);
        requireEdit(!quotes || kind !== "join" || !gap.includes(">"));
        requireEdit(
          kind === "join" ? /[\r\n]/u.test(gap) : !/[\r\n]/u.test(gap),
        );
        const replacement =
          kind === "join"
            ? " "
            : eol +
              (prefix ??= continuationPrefix(
                text,
                node,
                (lines ??= sourceLines(text)),
              ));
        requireEdit(
          edits instanceof Proposals || next.value.replacement === replacement,
        );
        requireEdit(candidate.startsWith(text.slice(previous, start), cursor));
        cursor += start - previous;
        requireEdit(candidate.startsWith(replacement, cursor));
        cursor += replacement.length;
        previous = end;
        trace?.edits.push({ kind, start, end, replacement });
        next = proposed.next();
      }
      if (record)
        while (literal) {
          trace.ranges.push({ start: literal.start, end: literal.end });
          literal = literals.next().value;
        }
    }
  }
  requireEdit(next.done && candidate.slice(cursor) === text.slice(previous));
  return trace;
}
