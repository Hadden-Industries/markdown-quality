// SPDX-License-Identifier: AGPL-3.0-only
// Explicit source-aware NFC repair of the same prose population the checker reports.
// Edits are minimal nonoverlapping spans against the captured original text; every
// byte outside them, including EOL bytes and final-newline state, is preserved. The
// candidate is reparsed and must have the same Markdown structure with only the
// intended NFC prose changes; anything that cannot be proven is refused.
import { isDeepStrictEqual } from "node:util";
import { parse } from "./analysis.js";
import { collectAnchors } from "./anchors.js";
import { collectProse, proseValue, isNfc } from "./prose-runs.js";
import { digest } from "./contracts.js";

const asciiPunctuation = /[!-/:-@[-`{-~]/u;
const reference =
  /^&(?:#[xX]([0-9a-fA-F]{1,6});|#([0-9]{1,7});|([A-Za-z][A-Za-z0-9]{1,31});)/u;
const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });

/** Decode one character reference with the same parser that produced the prose,
 * used only to align decoded values with source; undefined when it is not one.
 */
function decodeReference(match) {
  const tree = parse(match[0], { frontmatter: false });
  const node = tree.children[0]?.children;
  return node?.length === 1 && node[0].type === "text"
    ? node[0].value
    : undefined;
}

/** Align a parser-decoded value with its source slice. Segments record literal,
 * escaped, reference and line-ending sources; container prefixes, indentation and
 * stripped line-end whitespace are skipped. Null means no proven alignment.
 */
export function alignProse(text, start, end, value) {
  const segments = [];
  let i = start,
    j = 0,
    lineStart = false;
  while (j < value.length) {
    if (i >= end) return null;
    const c = text[i];
    if (lineStart && (c === " " || c === "\t" || c === ">")) {
      i++;
      continue;
    }
    lineStart = false;
    if (
      c === "\\" &&
      i + 1 < end &&
      asciiPunctuation.test(text[i + 1]) &&
      value[j] === text[i + 1]
    ) {
      segments.push({
        from: i,
        to: i + 2,
        valueFrom: j,
        valueTo: j + 1,
        kind: "escape",
      });
      i += 2;
      j += 1;
      continue;
    }
    if (c === "&") {
      const match = reference.exec(text.slice(i, Math.min(end, i + 40)));
      const decoded = match && decodeReference(match);
      if (decoded !== undefined && decoded && value.startsWith(decoded, j)) {
        segments.push({
          from: i,
          to: i + match[0].length,
          valueFrom: j,
          valueTo: j + decoded.length,
          kind: "reference",
        });
        i += match[0].length;
        j += decoded.length;
        continue;
      }
    }
    if (c === value[j]) {
      const line = c === "\n" || c === "\r";
      segments.push({
        from: i,
        to: i + 1,
        valueFrom: j,
        valueTo: j + 1,
        kind: line ? "line" : "literal",
      });
      if (line && !(c === "\r" && text[i + 1] === "\n")) lineStart = true;
      i++;
      j++;
      continue;
    }
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    return null;
  }
  return segments;
}

/** Escape ASCII punctuation introduced by NFC so it cannot become Markdown syntax. */
const escapeProse = (value) =>
  [...value].map((c) => (asciiPunctuation.test(c) ? "\\" + c : c)).join("");

/** Plan NFC edits for one decoded value whose source is [start, end). */
function planValue(
  text,
  start,
  end,
  value,
  at,
  refuse,
  admitChange,
  checkpoint,
) {
  checkpoint?.();
  const normalized = value.normalize("NFC");
  if (normalized === value) return [];
  const segments = alignProse(text, start, end, value);
  if (!segments) {
    refuse(
      at,
      "UNMAPPABLE_PROSE",
      "Non-NFC prose cannot be mapped to its source safely.",
    );
    return [];
  }
  const changes = [];
  let offset = 0,
    rebuilt = "";
  for (const { segment } of graphemes.segment(value)) {
    checkpoint?.();
    const next = segment.normalize("NFC");
    if (next !== segment) {
      admitChange?.();
      changes.push({
        valueFrom: offset,
        valueTo: offset + segment.length,
        next,
      });
    }
    rebuilt += next;
    offset += segment.length;
  }
  if (rebuilt !== normalized) {
    refuse(
      at,
      "UNREPAIRABLE_NORMALIZATION_BOUNDARY",
      "NFC composition crosses a grapheme boundary that cannot be repaired locally.",
    );
    return [];
  }
  const edits = [];
  let segmentIndex = 0;
  for (const change of changes) {
    checkpoint?.();
    // Changes are ordered, disjoint graphemes. Walk the alignment once instead of
    // rescanning every source segment for every changed grapheme.
    while (
      segmentIndex < segments.length &&
      segments[segmentIndex].valueTo <= change.valueFrom
    )
      segmentIndex++;
    let segmentEnd = segmentIndex;
    while (
      segmentEnd < segments.length &&
      segments[segmentEnd].valueFrom < change.valueTo
    )
      segmentEnd++;
    const covering = segments.slice(segmentIndex, segmentEnd);
    if (
      !covering.length ||
      covering[0].valueFrom !== change.valueFrom ||
      covering.at(-1).valueTo !== change.valueTo ||
      covering.some(
        (segment, index) =>
          segment.kind === "line" ||
          (index && covering[index - 1].to !== segment.from),
      )
    ) {
      refuse(
        at,
        "UNREPAIRABLE_NORMALIZATION_BOUNDARY",
        "Non-NFC prose spans Markdown structure and cannot be repaired without moving markup.",
      );
      continue;
    }
    edits.push({
      start: covering[0].from,
      end: covering.at(-1).to,
      replacement: escapeProse(change.next),
    });
  }
  return edits;
}

/** Locate an image alternative's label source between `![` and its closing bracket. */
function labelSource(text, node) {
  const from = node.position.start.offset + 2;
  const end = node.position.end.offset;
  let depth = 1;
  for (let i = from; i < end; i++) {
    const c = text[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") {
      let run = 1;
      while (text[i + run] === "`") run++;
      const close = text.indexOf("`".repeat(run), i + run);
      if (close >= 0 && close < end) i = close + run - 1;
      else i += run - 1;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return { from, to: i };
  }
  return null;
}

function structureValue(item) {
  if (Array.isArray(item)) return Array.from(item, structureValue);
  if (item && typeof item === "object") return proseStructure(item, false);
  return item;
}

/** Positions-free structure; optionally with eligible prose replaced by its NFC form. */
export function proseStructure(node, normalize, destinations = null) {
  const value = {};
  const substitutedUrl =
    destinations?.size && ["link", "definition"].includes(node.type)
      ? destinations.get(node.position?.start.offset)
      : undefined;
  for (const [key, item] of Object.entries(node)) {
    if (key === "position") continue;
    if (key === "children")
      value.children = Array.from(item, (child) =>
        proseStructure(child, normalize, destinations),
      );
    else if (key === "url" && substitutedUrl !== undefined)
      value.url = substitutedUrl;
    else if (normalize && key === "value" && node.type === "text")
      value.value = item.normalize("NFC");
    else if (
      normalize &&
      key === "alt" &&
      ["image", "imageReference"].includes(node.type) &&
      typeof item === "string"
    )
      value.alt = item.normalize("NFC");
    else value[key] = structureValue(item);
  }
  if (substitutedUrl !== undefined && !Object.hasOwn(value, "url"))
    value.url = substitutedUrl;
  return value;
}

const lineBreak = /\r\n|\r|\n/gu;
function coordinates(text, index) {
  let line = 1,
    lineStart = 0;
  for (const match of text.slice(0, index).matchAll(lineBreak)) {
    line++;
    lineStart = match.index + match[0].length;
  }
  return { line, column: index - lineStart + 1 };
}

/** Prepare NFC normalization of one document. Returns the candidate text, original
 * UTF-16 edit spans and refusals; a refused document returns its original text.
 * Sample the invocation clock between prose runs, edits and parse passes.
 */
export function prepareNormalization(text, syntax, admitChange, checkpoint) {
  const tree = parse(text, syntax);
  const refusals = [];
  const refuse = (at, code, message) =>
    refusals.push({ code, message, line: at.line, column: at.column });
  const edits = [];
  checkpoint?.();
  for (const unit of collectProse(tree)) {
    checkpoint?.();
    const value = proseValue(unit);
    if (
      isNfc(value) &&
      (unit.kind === "alt" || unit.parts.every((part) => isNfc(part.value)))
    )
      continue;
    if (unit.blockStart) {
      refuse(
        unit.blockStart,
        "UNMAPPABLE_PROSE",
        "Recovered prose has no exact authored range.",
      );
      continue;
    }
    if (unit.kind === "alt") {
      const label = labelSource(text, unit.node);
      const at = unit.node.position.start;
      if (!label) {
        refuse(
          at,
          "UNMAPPABLE_PROSE",
          "Image alternative text cannot be located in source.",
        );
        continue;
      }
      const sub = parse(text.slice(label.from, label.to), syntax);
      const units = collectProse(sub);
      if (
        units.some((inner) => inner.blockStart) ||
        units.map(proseValue).join("") !== unit.node.alt
      ) {
        refuse(
          at,
          "UNMAPPABLE_PROSE",
          "Image alternative text cannot be mapped to its source safely.",
        );
        continue;
      }
      for (const inner of units)
        for (const part of inner.parts ?? [])
          edits.push(
            ...planValue(
              text,
              label.from + part.position.start.offset,
              label.from + part.position.end.offset,
              part.value,
              at,
              refuse,
              admitChange,
              checkpoint,
            ),
          );
      continue;
    }
    // Per-node repair must also make the joined rendered run NFC; otherwise a mark is
    // split from its base by formatting ownership and cannot be represented safely.
    const repaired = unit.parts
      .map((part) => part.value.normalize("NFC"))
      .join("");
    if (!isNfc(repaired)) {
      refuse(
        unit.parts[0].position.start,
        "UNREPAIRABLE_NORMALIZATION_BOUNDARY",
        "A combining sequence is split by inline formatting; normalize would have to move markup.",
      );
      continue;
    }
    for (const part of unit.parts)
      edits.push(
        ...planValue(
          text,
          part.position.start.offset,
          part.position.end.offset,
          part.value,
          part.position.start,
          refuse,
          admitChange,
          checkpoint,
        ),
      );
  }
  if (refusals.length) return { output: text, edits: [], refusals, tree };
  checkpoint?.();
  const applied = applyEdits(text, edits, checkpoint);
  if (applied.refusal)
    return { output: text, edits: [], refusals: [applied.refusal], tree };
  checkpoint?.();
  const candidate = verifyNormalization(tree, applied.output, syntax);
  if (!candidate)
    return {
      output: text,
      edits: [],
      refusals: [
        {
          code: "STRUCTURE_CHANGED",
          message:
            "Normalization would change Markdown structure, bindings or literals.",
          line: 1,
          column: 1,
        },
      ],
      tree,
    };
  return {
    output: applied.output,
    edits: applied.edits,
    refusals,
    tree,
    candidate,
  };
}

/** Apply nonoverlapping edits once against the original coordinate basis. */
export function applyEdits(text, edits, checkpoint) {
  const ordered = [...edits].sort((a, b) => a.start - b.start);
  for (let index = 1; index < ordered.length; index++)
    if (ordered[index].start < ordered[index - 1].end) {
      const at = coordinates(text, ordered[index].start);
      return {
        refusal: {
          code: "OVERLAPPING_EDITS",
          message: "Normalization edits overlap and cannot be applied safely.",
          line: at.line,
          column: at.column,
        },
      };
    }
  let output = "",
    cursor = 0;
  for (const edit of ordered) {
    checkpoint?.();
    output += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  return { output: output + text.slice(cursor), edits: ordered };
}

/** Reparse a candidate and prove identical structure, bindings, literals and
 * destinations, allowing only NFC prose and the admitted destination substitutions
 * (keyed by the original node's source offset). Returns the candidate tree or null.
 */
export function verifyNormalization(
  tree,
  output,
  syntax,
  destinations = new Map(),
) {
  const candidate = parse(output, syntax);
  return isDeepStrictEqual(
    proseStructure(tree, true, destinations),
    proseStructure(candidate, false),
  )
    ? candidate
    : null;
}

/** Index requested original UTF-16 offsets with one forward source scan. */
function sourcePositions(text, offsets) {
  const positions = new Map();
  let cursor = 0,
    line = 1,
    lineStart = 0,
    byteCursor = 0,
    bytes = 0;
  for (const offset of [...new Set(offsets)].sort((a, b) => a - b)) {
    while (cursor < offset) {
      const character = text[cursor];
      if (character === "\r") {
        line++;
        lineStart = cursor + 1;
      } else if (character === "\n") {
        if (cursor === 0 || text[cursor - 1] !== "\r") line++;
        lineStart = cursor + 1;
      }
      cursor++;
    }
    // Encode disjoint slices with Node's UTF-8 rules. A requested offset inside a
    // surrogate pair counts its dangling high surrogate as 3 bytes, but the next
    // slice must still encode the complete pair as 4 bytes.
    const splitsPair =
      offset > 0 &&
      text.charCodeAt(offset - 1) >= 0xd800 &&
      text.charCodeAt(offset - 1) <= 0xdbff &&
      text.charCodeAt(offset) >= 0xdc00 &&
      text.charCodeAt(offset) <= 0xdfff;
    const byteEnd = splitsPair ? offset - 1 : offset;
    bytes += Buffer.byteLength(text.slice(byteCursor, byteEnd));
    byteCursor = byteEnd;
    positions.set(offset, {
      byte: bytes + (splitsPair ? 3 : 0),
      line,
      column: offset - lineStart + 1,
    });
  }
  return positions;
}

/** Byte-exact proposed-change records for valid original UTF-16 edit spans.
 * Prefix bytes omitted by decoding affect offsets, not parser line or column.
 * Scan source positions once; retain caller order, UTF-8 spans and exact hashes.
 */
export function changeRecords(
  path,
  text,
  edits,
  kind = "prose-nfc",
  prefixBytes = 0,
) {
  const positions = sourcePositions(
    text,
    edits.map((edit) => edit.start),
  );
  return edits.map((edit) => {
    const before = Buffer.from(text.slice(edit.start, edit.end));
    const after = Buffer.from(edit.replacement);
    const at = positions.get(edit.start);
    const sourceByteStart = prefixBytes + at.byte;
    return {
      path,
      kind: edit.kind ?? kind,
      sourceByteStart,
      sourceByteEndExclusive: sourceByteStart + before.length,
      sourceLine: at.line,
      sourceColumn: at.column,
      beforeByteLength: before.length,
      afterByteLength: after.length,
      beforeSha256: digest(before),
      afterSha256: digest(after),
    };
  });
}

/** Old/new generated anchors for headings matched by preserved structural order. */
export function anchorChanges(path, tree, candidate) {
  const before = collectAnchors(tree).headings;
  const after = collectAnchors(candidate).headings;
  return before
    .map((heading, index) => ({ heading, next: after[index] }))
    .filter(({ heading, next }) => next && heading.anchor !== next.anchor)
    .map(({ heading, next }) => ({
      path,
      headingOrdinal: heading.ordinal,
      sourceLine: heading.line,
      sourceColumn: heading.column,
      oldAnchor: heading.anchor,
      newAnchor: next.anchor,
    }));
}
