// SPDX-License-Identifier: AGPL-3.0-only
import { digest } from "./contracts.js";

export const terminalMarks = /^[.!?．․﹒。！？｡؟։።।॥‼⁇⁈⁉﹗﹖]+$/u;
export const sentenceCloser = /[)\]}"'“”’»›」』）】]/u;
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
