// SPDX-License-Identifier: AGPL-3.0-only
import { selectExpressions } from "./sentence-policy.js";

// Only lexical structure counts. Neither a currency label nor the meaning
// of the surrounding prose is available to this scanner.
const numeric = /^[+−-]?[.,]?\p{Nd}/u;
const structure = /\\[A-Za-z]+|(?![+−|])[\p{Sm}\p{Lm}^_·⋅′″⁰¹²³⁴-⁹₀-₉ₐ-ₜᵃ-ᶿ]/u;
const binary =
  /[\p{L}\p{N})\]}!|°%][ \t\r\n]*[+−*/-][ \t\r\n]*[+\-−]?(?:[.,]?\p{N}|[\p{L}\\({[|⌊⌈])/u;
const variable = /(?:^|[^\p{L}])\p{L}(?!\p{L})/u;
// Exclude decimal punctuation and postfix factorials with a continuing
// operator or argument. Only the first clause can supply numerical evidence.
const stop = /[.?!…。！？](?=[ \t\r\n]|\p{Lu})/gu;
function boundaryOf(body) {
  stop.lastIndex = 0;
  for (let hit; (hit = stop.exec(body));) {
    if (body[hit.index - 1] === "\\") continue;
    // An ellipsis between operators continues the arithmetic series.
    if (
      hit[0] === "…" ||
      body.slice(Math.max(0, hit.index - 2), hit.index + 1) === "..."
    ) {
      let at = hit.index - (hit[0] === "…" ? 0 : 2);
      while (at > 0 && body[at - 1] === " ") at--;
      if (
        /[+−*/-]/u.test(body[at - 1] ?? "") &&
        /^ *[+−*/-]/u.test(body.slice(hit.index + 1))
      )
        continue;
    }
    if (hit.index === 0 && hit[0] === "!") continue;
    if (
      hit[0] === "!" &&
      !/^[ \t]*\p{Lu}\p{L}+\s+\p{Nd}+$/u.test(body.slice(hit.index + 1)) &&
      /^(?:\s*[\p{Sm}*/\\({[-]|\s+\p{L}+\s*(?:\p{N}|!|\())/u.test(
        body.slice(hit.index + 1),
      )
    )
      continue;
    return hit.index;
  }
  return -1;
}

function rank(body) {
  // Match exactly the same lexical view before and after soft joins.
  body = body.replace(/[ \t\r\n]+/gu, " ");
  const number = numeric.test(body);
  const boundary = boundaryOf(body);
  const core = boundary < 0 ? body : body.slice(0, boundary);
  const explicit = structure.test(core);
  const opening = core.search(/[|⌊⌈]/u);
  const operation =
    binary.test(core) ||
    /\p{N}!/u.test(core) ||
    (opening >= 0 && /[|⌋⌉]/u.test(core.slice(opening + 2)));
  const symbol =
    /\p{L}\s+\p{N}/u.test(core) ||
    variable.test(core) ||
    /\p{N}\p{L}|\\[^\p{L}\s$]/u.test(core);
  const expression = explicit || operation || /\\[^\p{L}\s$]/u.test(core);
  if (number && !expression) return;
  const tail = boundary < 0 ? "" : body.slice(boundary + 1);
  const endsNumber = /\p{Nd}$/u.test(body);
  const multiple =
    boundaryOf(tail.replace(/\p{L}\.(?= *\p{Nd}+(?:[.,]\p{Nd}+)*$)/u, "")) >= 0;
  if (number && boundary >= 0 && endsNumber) {
    if (multiple) return;
    if (
      /^[+−-]?[.,]?\p{Nd}+(?:[.,]\p{Nd}+)*\p{L}? *[+−-] *\\\$\p{Nd}+ +\p{L}+$/u.test(
        core,
      )
    )
      return;
    if (
      /^[+−-]?[.,]?\p{Nd}+(?:[.,]\p{Nd}+)*[ \t]*[+−*/-][ \t]*(?:\\\$\p{Nd}+\s+)?\p{L}{2,}$/u.test(
        core,
      )
    )
      return;
    if (
      /^[+−-]?[.,]?\p{Nd}+\/\p{L}{2,},/u.test(core) &&
      /\\\$\p{Nd}/u.test(core) &&
      !variable.test(core)
    )
      return;
    // A bare divisor or surcharge word does not complete an arithmetic
    // expression across a sentence boundary.
    if (
      !explicit &&
      !symbol &&
      !/[\p{N}°%] *[+−*/-] *[+−-]?(?:[.,]?\p{N}|[([{])/u.test(core)
    )
      return;
  }
  const prose = /^[.?!…。！？),;:]/u.test(body) && !number && !explicit;
  const words = /\s\p{L}{2,}\s/u.test(body);
  const incomplete =
    !/^\]/u.test(body) &&
    (/[({[=:]\s*$/u.test(body) ||
      (number && boundary >= 0 && /[\p{Sm}^*/—-]$/u.test(body)));
  const suffix =
    endsNumber &&
    !number &&
    (multiple ||
      (words && !/[=≡<>→]|\s[+−*/-]\s/u.test(core)) ||
      (!/[=≡<>→+−*/-] *[.,]\p{Nd}+$/u.test(body) &&
        /\s[.,]\p{Nd}+$/u.test(body)));
  const credible = !prose && !suffix && !incomplete;
  return {
    strong: credible && (boundary < 0 || (expression && (symbol || explicit))),
    credible,
    independent: credible,
    number,
    opener: /^(?:[\p{L}\\]|[+−-][\p{L}\p{N}\\])/u.test(body),
  };
}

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
      !(opens && numeric.test(after))
    ) {
      const evidence = rank(text.slice(left + 1, i));
      if (evidence) yield { start: left, end: i + 1, joins, ...evidence };
    }
    left = opens ? i : -1;
    joins = undefined;
  }
}

/** The same lexical intervals reach the sentence, printer and oracle consumers. */
export function scanInlineMath(text, start = 0, end = text.length, softGap) {
  return selectExpressions(expressionCandidates(text, start, end, softGap));
}
