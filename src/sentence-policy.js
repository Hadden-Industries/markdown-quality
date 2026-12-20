// SPDX-License-Identifier: AGPL-3.0-only
import { digest } from "./contracts.js";

export const terminalMarks = /^[.!?．․﹒。！？｡؟։።।॥‼⁇⁈⁉﹗﹖]+$/u;
export const lowering = /^\p{Lowercase}/u;
// Only Mkhedruli and Mtavruli act as caseless prose in this policy.
export const georgianInitial =
  /^[\u10d0-\u10fa\u10fd-\u10ff\u1c90-\u1cba\u1cbd-\u1cbf]/u;

export function sentenceLower(value) {
  return lowering.test(value) && !georgianInitial.test(value);
}

export function continuingEllipsis(mark, next) {
  return mark === "..." && sentenceLower(next);
}
/** The same Markdown and unlimited-width sentence policy for check and format. */
export const sentenceDefaults = Object.freeze({
  format: "markdown",
  max_width: 0,
  clause_breaks: false,
});

export const sentencePolicySha256 = digest(JSON.stringify(sentenceDefaults));

// These numbered references keep the abbreviation's period within its phrase.
export const numberedReferenceAbbreviations = Object.freeze([
  "Ch",
  "ch",
  "Fig",
  "fig",
  "Figs",
  "figs",
  "No",
  "Nos",
  "nos",
  "Ref",
  "ref",
  "Refs",
  "refs",
  "Eq",
  "eq",
  "Eqs",
  "eqs",
  "Sec",
  "sec",
  "Vol",
  "vol",
]);

// Only adjacent candidates share a delimiter. Maximize the number of
// independent, strong spans over the entire path, then reconstruct once.
export function* selectChain(chain) {
  const keep = new Uint8Array(chain.length);
  let suffix = [0, 0, 0, 0],
    nonadjacent = suffix;
  for (let i = chain.length - 1; i >= 0; i--) {
    const item = chain.at(i);
    const previous = suffix;
    const score = [
      nonadjacent[0] + Number(item.strong),
      nonadjacent[1] + Number(item.credible),
      nonadjacent[2] + Number(item.independent === true),
      nonadjacent[3] + 1,
    ];
    const differing = score.findIndex((value, j) => value !== suffix[j]);
    // Break only an equal-score tie, and only for a weak numeric reading
    // next to an eligible right expression. A later choice cannot remove
    // the better disjoint path through the current interval.
    const handoff =
      differing < 0 &&
      !item.strong &&
      item.number &&
      keep[i + 1] &&
      chain.at(i + 1).opener &&
      chain.at(i + 1).credible;
    if (!handoff && (differing < 0 || score[differing] > suffix[differing])) {
      keep[i] = 1;
      suffix = score;
    }
    nonadjacent = previous;
  }
  for (let i = 0; i < chain.length; i++) if (keep[i]) yield chain.at(i++, true);
}

// Store only the ends and lexical flags of a shared-delimiter path.
// The next span starts at the preceding closing sign. Singletons need
// no buffer and dense runs do not retain an object per dollar.
export function* selectExpressions(candidates) {
  let first, last, data, joins;
  const path = {
    length: 0,
    at(i, emit) {
      if (i === 0) return first;
      const bits = data[i * 2 + 1];
      const item = {
        start: data[2 * i - 2] - 1,
        end: data[2 * i],
        strong: !!(bits & 1),
        credible: !!(bits & 2),
        independent: !!(bits & 16),
        number: !!(bits & 4),
        opener: !!(bits & 8),
      };
      if (emit) item.joins = joins?.get(i);
      return item;
    },
  };
  for (const item of candidates) {
    if (first && last !== item.start + 1) {
      if (path.length === 1) yield first;
      else yield* selectChain(path);
      first = joins = undefined;
    }
    if (!first) {
      first = item;
      path.length = 1;
    } else {
      const i = path.length++;
      data ??= new Uint32Array(16);
      if (i === 1) data[0] = first.end;
      if (i * 2 === data.length) {
        const grown = new Uint32Array(data.length * 2);
        grown.set(data);
        data = grown;
      }
      data[i * 2] = item.end;
      data[i * 2 + 1] =
        Number(item.strong) +
        2 * Number(item.credible) +
        4 * Number(item.number === true) +
        8 * Number(item.opener === true) +
        16 * Number(item.independent === true);
      if (item.joins) (joins ??= new Map()).set(i, item.joins);
    }
    last = item.end;
  }
  if (path.length === 1) yield first;
  else if (first) yield* selectChain(path);
}
