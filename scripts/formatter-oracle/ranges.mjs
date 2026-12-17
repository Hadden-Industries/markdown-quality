// SPDX-License-Identifier: AGPL-3.0-only
// Approved source offsets are independent of all observed stage outputs.
function editable(code) {
  return code === 32 || code === 9 || code === 13 || code === 10;
}
function skipGaps(source, cursor) {
  while (editable(source.charCodeAt(cursor))) cursor++;
  return cursor;
}

function scalarBoundary(text, offset) {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return !(
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  );
}

/**
 * Measure only approved ranges, preserving ordinal identity for repeated
 * text. Literal endpoints are oriented inward; a gap retains both sides
 * even if its length on either side is zero.
 */
export function measureOracleRanges(input, output, ranges) {
  if (
    ranges.some(
      ({ kind, start, end }) =>
        (kind !== "literal" && kind !== "gap") ||
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end < start ||
        end > input.length ||
        (kind === "literal" && start === end) ||
        !scalarBoundary(input, start) ||
        !scalarBoundary(input, end),
    )
  )
    return { aligned: false, reason: "invalid-source-range" };
  const starts = new Map(),
    ends = new Map(),
    gaps = new Map();
  const startsWanted = new Set(
    ranges.filter((r) => r.kind === "literal").map((r) => r.start),
  );
  const endsWanted = new Set(
    ranges.filter((r) => r.kind === "literal").map((r) => r.end),
  );
  const gapsWanted = new Map(
    ranges.filter((r) => r.kind === "gap").map((r) => [r.start, r.end]),
  );
  let i = 0,
    j = 0;
  while (i <= input.length) {
    const nextIn = skipGaps(input, i);
    const nextOut = skipGaps(output, j);
    if (input[nextIn] !== output[nextOut])
      return { aligned: false, reason: "non-whitespace-change" };
    if (startsWanted.has(nextIn)) starts.set(nextIn, nextOut);
    if (endsWanted.has(i)) ends.set(i, j);
    if (gapsWanted.get(i) === nextIn) gaps.set(i, output.slice(j, nextOut));
    if (nextIn === input.length) break;
    i = nextIn + 1;
    j = nextOut + 1;
  }
  return {
    aligned: true,
    ranges: ranges.map(({ id, kind, start, end }) => {
      const value =
        kind === "gap"
          ? gaps.get(start)
          : starts.has(start) && ends.has(end)
            ? output.slice(starts.get(start), ends.get(end))
            : undefined;
      return value === undefined
        ? { id, status: "unaligned" }
        : { id, status: "observed", bytes: value };
    }),
  };
}
