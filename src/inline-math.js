// SPDX-License-Identifier: AGPL-3.0-only
const number = /^[+−-]?[.,]?\p{Nd}/u;

/** Visit each adjacent single-dollar pair in one positioned Markdown text leaf.
 * The callback owns CRLF and the full indentation of editable continuations.
 */
export function* expressionCandidates(
  text,
  start = 0,
  end = text.length,
  softGap,
) {
  let left = -1,
    joins;
  for (let i = start; i < end; i++) {
    const c = text[i];
    if (c === "\\" && i + 1 < end && !/[\r\n]/u.test(text[i + 1])) {
      i++;
      continue;
    }
    if (c === "\n" || c === "\r") {
      const gap = softGap?.(text, i, end);
      if (gap) {
        if (left >= 0) (joins ??= []).push(gap);
        i = gap.end - 1;
      } else {
        left = -1;
        if (c === "\r" && i + 1 < end && text[i + 1] === "\n") i++;
      }
      continue;
    }
    if (c !== "$") continue;
    if (i + 1 < end && text[i + 1] === "$") {
      while (i + 1 < end && text[i + 1] === "$") i++;
      left = -1;
      continue;
    }
    const before = text.slice(Math.max(start, i - 2), i);
    const after = text.slice(i + 1, Math.min(end, i + 6));
    const singleton =
      (before.endsWith("(") && after.startsWith(")")) ||
      (before.endsWith("[") &&
        after.startsWith("]") &&
        !(before === "\\[" && /^\][\p{N}\\+−-]/u.test(after))) ||
      (before.endsWith("{") && after.startsWith("}"));
    const opens =
      after.length > 0 &&
      !/^\s/u.test(after) &&
      !/^[\p{L}\p{N}]$/u.test(
        before.slice(/[\uDC00-\uDFFF]/u.test(before.at(-1)) ? -2 : -1),
      ) &&
      !singleton;
    if (
      left >= 0 &&
      !singleton &&
      i > left + 1 &&
      !/\s$/u.test(before) &&
      !/^[.,]?\p{Nd}/u.test(after) &&
      !(opens && number.test(after))
    )
      yield { start: left, end: i + 1, joins };
    left = opens ? i : -1;
    joins = undefined;
  }
}

// A stop, optional closing marks, a gap and a capital: prose, not math.
const boundary = /[.!?…][)\]}"'”’»]*\s+["'“‘«([{]*\p{Lu}|[。！？]/u;

const operator =
  /[=<>^_+−×÷±∓√∑∏∫∂∇∞≤≥≠≈≡∈∉⊂⊆⊃⊇→←↔⇒⇔∀∃¬·⋅⁰¹²³⁴-⁹₀-₉]|\\[A-Za-z]|\s[-*/]\s/u;

/** 0: no sentence end inside. 1: one after a math operator. 2: any other. */
function level(text, { start, end }) {
  const body = text.slice(start + 1, end - 1);
  const stop = body.search(boundary);
  if (stop < 0) return 0;
  return operator.test(body.slice(0, stop)) ? 1 : 2;
}

/** Neighbors share a dollar. Prefer a better level, then more pairs, then
 * fewer that start with a number, then the earliest. */
function* choose(chain, text) {
  const n = chain.length;
  if (n === 1) return yield chain[0];
  const levels = Uint8Array.from(chain, (pair) => level(text, pair));
  const taken = new Uint8Array(n + 2);
  const take = new Uint8Array(n);
  for (let at = 0; at < 3; at++) {
    let next = [0, 0],
      later = next;
    for (let k = n - 1; k >= 0; k--) {
      take[k] = 0;
      const best = next;
      if (levels[k] === at && !taken[k] && !taken[k + 2]) {
        const { start } = chain[k];
        const digit = number.test(text.slice(start + 1, start + 5)) ? 1 : 0;
        const gain = [later[0] + 1, later[1] + digit];
        if (gain[0] > next[0] || (gain[0] === next[0] && gain[1] <= next[1])) {
          take[k] = 1;
          next = gain;
        }
      }
      later = best;
    }
    for (let k = 0; k < n; k++) if (take[k]) taken[++k] = 1;
  }
  for (let k = 0; k < n; k++) if (taken[k + 1]) yield chain[k];
}

/** Protect every pair that could be math. Two pairs cannot share a dollar. */
export function* scanInlineMath(text, start = 0, end = text.length, softGap) {
  let chain = [];
  for (const pair of expressionCandidates(text, start, end, softGap)) {
    if (chain.length && chain.at(-1).end !== pair.start + 1) {
      yield* choose(chain, text);
      chain = [];
    }
    chain.push(pair);
  }
  if (chain.length) yield* choose(chain, text);
}
