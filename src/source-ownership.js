// SPDX-License-Identifier: AGPL-3.0-only
import { fail } from "./contracts.js";
import { dollarLayout, expressionGap } from "./literal-protection.js";
import {
  eligibleSourceGap,
  OffsetTable,
  paragraphs,
  printableText,
  sourceLines,
} from "./source-positions.js";
import { footnoteContinuation } from "./markdown-parser.js";

const white = /[ \t\r\n]/u;

export function continuationPrefix(text, paragraph, lineStarts, code = false) {
  const { start } = paragraph.position;
  const prefix = footnoteContinuation(
    text.slice(lineStarts[start.line - 1], start.offset),
  );
  if (!code) return prefix.replace(/[^> \t]/gu, " ");
  const quote = /^(?:[ \t]*>[ \t]?)+/u.exec(prefix);
  if (quote) return quote[0];
  return prefix.replace(/\[[ xX]\][ \t]+$/u, "").replace(/[^> \t]/gu, " ");
}

// Keep one parser context per paragraph and three scalar fields per
// proposed edit. Replacement bytes are verified against the candidate.
export function mappedEdits() {
  const values = new OffsetTable();
  const scopes = [];
  return {
    get length() {
      return values.length;
    },
    add(kind, gap, paragraph, quotes) {
      if (scopes.at(-1)?.paragraph !== paragraph)
        scopes.push({ paragraph, quotes });
      const tag =
        (scopes.length - 1) * 4 +
        Number(kind === "join") +
        Number(Boolean(gap.code)) * 2;
      values.add(gap.start, gap.end, tag);
    },
    *[Symbol.iterator]() {
      for (let at = 0; at < values.length; at++) {
        const tag = values.at(at, 2);
        yield {
          ...scopes[Math.floor(tag / 4)],
          kind: tag & 1 ? "join" : "split",
          code: Boolean(tag & 2),
          start: values.at(at, 0),
          end: values.at(at, 1),
        };
      }
    },
  };
}

function shaped(tree) {
  const locations = new Map();
  for (const paragraph of paragraphs(tree)) {
    const { node, slot } = paragraph;
    const leaves = node.children
      .filter((child) => child.type === "text" && child.position)
      .map(({ position }) => ({
        start: position.start.offset,
        end: position.end.offset,
      }));
    // Protected inline wrappers can be represented by several adjacent
    // opaque nodes. Preserve the presence of the boundary, and ordered
    // text occurrence, regardless of that mask's private representation.
    const atoms = node.children
      .map((child) => (child.type === "text" ? "t" : "a"))
      .join("")
      .replace(/a+/gu, "a");
    locations.set(slot, { ...paragraph, leaves, atoms });
  }
  return locations;
}

// Relate corresponding markup-free text leaves only. Repeated copies
// of one expression cannot furnish one another's source offsets.
function align(source, output) {
  const changed = new OffsetTable();
  let i = 0,
    j = 0;
  while (i < source.length || j < output.length) {
    if (white.test(source[i] ?? "") || white.test(output[j] ?? "")) {
      const start = i,
        mappedStart = j;
      while (i < source.length && white.test(source[i])) i++;
      while (j < output.length && white.test(output[j])) j++;
      if (i - start !== j - mappedStart) changed.add(start, i, j);
    } else {
      if (source[i] !== output[j]) return;
      i++;
      j++;
    }
  }
  return changed;
}

function position(regions, offset, reverse = false) {
  if (offset === undefined) return;
  const from = reverse ? 2 : 1,
    to = reverse ? 1 : 2;
  let low = 0,
    high = regions.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (regions.at(mid, from) < offset) low = mid + 1;
    else high = mid;
  }
  const displacement =
    low === 0 ? 0 : regions.at(low - 1, 2) - regions.at(low - 1, 1);
  if (low < regions.length) {
    const start = regions.at(low, 0),
      mapped = start + displacement;
    const began = reverse ? mapped : start;
    if (offset === began) return reverse ? start : mapped;
    if (offset === regions.at(low, from)) return regions.at(low, to);
    if (offset > began) return;
  }
  return offset + (reverse ? -displacement : displacement);
}

function requireMapped(condition) {
  if (!condition)
    fail("PRESERVATION", "Formatting disagrees with the source ownership map.");
}

function measuredLeaf(authored, current, changed, text, original) {
  function project(range) {
    const oldStart = authored.view.fromSource(range.start),
      oldEnd = authored.view.fromSource(range.end);
    const start = current.view.toSource(position(changed, oldStart));
    const end = current.view.toSource(position(changed, oldEnd));
    requireMapped(
      start !== undefined &&
        end !== undefined &&
        original.slice(range.start, range.end).replace(/\r\n|\r/gu, "\n") ===
          text.slice(start, end).replace(/\r\n|\r/gu, "\n"),
    );
    return { ...range, start, end };
  }
  const unchanged = text === original;
  const ranges = unchanged ? authored.ranges : new OffsetTable();
  if (!unchanged)
    for (const originalRange of authored.ranges.values()) {
      const range = project(originalRange);
      ranges.add(range.start, range.end, Number(Boolean(range.authoredGap)));
    }
  const amounts = unchanged ? authored.amounts : authored.amounts.map(project);
  return {
    ...current,
    ranges,
    amounts,
    *printedRanges() {
      for (const range of ranges.values()) {
        const start = current.view.fromSource(range.start),
          end = current.view.fromSource(range.end);
        requireMapped(
          start !== undefined &&
            end !== undefined &&
            text.slice(range.start, range.end).replace(/\r\n|\r/gu, "\n") ===
              current.view.value.slice(start, end),
        );
        yield { ...range, start, end };
      }
    },
    originalOffset(offset) {
      return authored.view.toSource(
        position(changed, current.view.fromSource(offset), true),
      );
    },
  };
}

function plannedLeaf(text, leaf, quotes) {
  return { ...leaf, view: printableText(text, leaf.start, leaf.end, quotes) };
}

function planView(original, text, locations) {
  const scopes = new Map(),
    leaves = [],
    amounts = [];
  for (const [slot, authored] of original.scopes) {
    const current = locations.get(slot);
    requireMapped(
      current &&
        authored.quotes === current.quotes &&
        authored.task === current.task &&
        authored.atoms === current.atoms &&
        authored.leafCount === current.leaves.length,
    );
    const byStart = new Map();
    for (const [index, origin] of authored.leaves) {
      const leaf =
        text === original.text
          ? origin
          : plannedLeaf(text, current.leaves[index], current.quotes);
      const changed =
        text === original.text
          ? new OffsetTable()
          : align(origin.view.value, leaf.view.value);
      requireMapped(changed);
      const measured = measuredLeaf(origin, leaf, changed, text, original.text);
      leaves.push(measured);
      for (const amount of measured.amounts) amounts.push(amount);
      byStart.set(leaf.start, measured);
    }
    let quotationRead = false;
    const scope = {
      byStart,
      marks: undefined,
      quotation(discover) {
        if (!quotationRead) {
          this.marks = discover();
          quotationRead = true;
        }
        return this.marks;
      },
    };
    scopes.set(current.node.position.start.offset, scope);
  }
  const printedLeaves = new Map(leaves.map((leaf) => [leaf.start, leaf]));
  function* ranges() {
    for (const leaf of leaves) yield* leaf.ranges.values();
  }
  return {
    source: text,
    get ranges() {
      return [...ranges()];
    },
    forText(start, end) {
      const leaf = printedLeaves.get(start);
      if (leaf?.end === end) return leaf;
    },
    forParagraph(start) {
      return scopes.get(start);
    },
    project(output, tree) {
      if (output === text) return this;
      return planView(original, output, shaped(tree));
    },
    verify(edits, output, eol = "\n", record = true) {
      let previous = 0,
        cursor = 0,
        leafIndex = 0;
      const protectedRanges = ranges();
      let literal = protectedRanges.next().value;
      const mapped = [];
      const lines = edits.length ? sourceLines(text) : null;
      for (const edit of edits) {
        const { start, end, paragraph, quotes = 0, code } = edit;
        while (literal && literal.end <= start)
          literal = protectedRanges.next().value;
        while (leafIndex < leaves.length && leaves[leafIndex].end < end)
          leafIndex++;
        requireMapped(
          start >= previous &&
            end <= text.length &&
            (!literal || end <= literal.start) &&
            eligibleSourceGap(text, start, end, quotes),
        );
        const allowed =
          edit.kind === "join"
            ? " "
            : eol +
              (paragraph
                ? continuationPrefix(text, paragraph, lines, code)
                : "");
        const replacement = edit.replacement ?? allowed;
        requireMapped(allowed === replacement);
        const leaf = leaves[leafIndex];
        let originStart, originEnd;
        if (leaf && leaf.start <= start && end <= leaf.end) {
          originStart = leaf.originalOffset(start);
          originEnd = leaf.originalOffset(end);
          requireMapped(
            originStart !== undefined &&
              originEnd !== undefined &&
              eligibleSourceGap(original.text, originStart, originEnd, quotes),
          );
        } else if (text === original.text) {
          originStart = start;
          originEnd = end;
        }
        const prefix = text.slice(previous, start);
        requireMapped(output.startsWith(prefix, cursor));
        cursor += prefix.length;
        requireMapped(output.startsWith(replacement, cursor));
        cursor += replacement.length;
        if (record)
          mapped.push({
            kind: edit.kind,
            start,
            end,
            replacement,
            originStart,
            originEnd,
            authored:
              originStart === undefined
                ? undefined
                : original.text.slice(originStart, originEnd),
          });
        previous = end;
      }
      requireMapped(output.slice(cursor) === text.slice(previous));
      if (!record) return;
      const quotation = [];
      for (const scope of scopes.values())
        if (scope.marks) {
          const { start, marks } = scope.marks;
          for (let i = 0; i < marks.length; i++)
            if (marks[i])
              quotation.push({
                role: marks[i] === 1 ? "open" : "close",
                start: start + i,
              });
        }
      return { edits: mapped, ranges: [...ranges()], amounts, quotation };
    },
  };
}

export function sourceOwnership(text, tree) {
  if (
    !text.includes("$") &&
    !(text.includes("\x60\x60") && text.includes("''"))
  )
    return;
  const locations = shaped(tree);
  const scopes = new Map();
  for (const [slot, paragraph] of locations) {
    const { node, quotes, task, atoms, leaves } = paragraph;
    const { start, end } = node.position;
    const body = text.slice(start.offset, end.offset);
    const speech = body.includes("\x60\x60") && body.includes("''");
    const planned = new Map();
    for (const [index, leaf] of leaves.entries()) {
      if (!text.slice(leaf.start, leaf.end).includes("$") && !speech) continue;
      const claims = { amounts: [] };
      const ranges = new OffsetTable();
      let legacyJoins = false;
      for (const range of dollarLayout(
        text,
        leaf.start,
        leaf.end,
        (value, at, limit) => expressionGap(value, at, limit, quotes),
        claims,
      )) {
        if (range.joins?.length) {
          legacyJoins = true;
          break;
        }
        ranges.add(range.start, range.end, Number(Boolean(range.authoredGap)));
      }
      // Keep established joins inside multi-line formulae on their existing route.
      if (legacyJoins) continue;
      let at = 0;
      const amounts = claims.amounts
        .sort((a, b) => a.start - b.start)
        .filter((amount) => {
          while (
            at < ranges.length &&
            (ranges.at(at, 1) <= amount.start || ranges.at(at, 2))
          )
            at++;
          return at === ranges.length || ranges.at(at, 0) >= amount.end;
        });
      planned.set(index, {
        ...plannedLeaf(text, leaf, quotes),
        ranges,
        amounts,
      });
    }
    if (planned.size || speech)
      scopes.set(slot, {
        quotes,
        task,
        atoms,
        leafCount: leaves.length,
        leaves: planned,
      });
  }
  if (scopes.size) return planView({ text, scopes }, text, locations);
}
