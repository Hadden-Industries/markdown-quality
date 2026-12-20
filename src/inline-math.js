// SPDX-License-Identifier: AGPL-3.0-only
import { selectExpressions } from "./sentence-policy.js";

// Only lexical structure counts. Neither a currency label nor the meaning
// of the surrounding prose is available to this scanner.
const numeric = /^[+−-]?[.,]?\p{Nd}/u;
// Sticky token readers never copy the body. The caller has already
// established the flanking signs and admitted any physical line breaks.
const digits = /[.,]?\p{Nd}+(?:[.,]\p{Nd}+)*/uy;
const atom = /[\p{Nl}\p{No}∞]/uy;
const stop = /[.?!…。！？]/u;
const decimalStart = /[.,]\p{Nd}/uy;
const name = /(?:(?!\p{Lm})\p{L}\p{M}*)+/uy;
const letter = /\p{L}\p{M}*/uy;
const decoration = /[\p{Lm}^_'′″⁰¹²³⁴-⁹₀-₉]/uy;
const operator = /[\p{Sm}*/·⋅-]/uy;
// Token separators include mathematical spaces. This never grants an edit.
const gap = /[\p{Zs}\t\r\n]+/uy;
const control = /\\[A-Za-z]+/y;
const opener = /(?:[+\-−][\p{Zs}\t\r\n]*)?[\p{L}\p{N}\\({[|⌊⌈\p{Sm}]/uy;
const referenceNumber = /\p{Nd}+(?:[.,−-]\p{Nd}+)*/uy;
// An attached capital after a bang can be the start of fused prose.
// Only symbolic continuations can follow the factorial without a gap.
const factorialArgument =
  /(?:[ \t\r\n]*[\p{Sm}*/\\({[-]|[ \t\r\n]+\p{L}+[ \t\r\n]*(?:\p{N}|!|\())/uy;
const caption = /\p{Lu}\p{L}+\s+\p{Nd}+(?=\$)/uy;

function read(pattern, text, i) {
  pattern.lastIndex = i;
  return pattern.test(text) ? pattern.lastIndex : i;
}

// A pending binary operator becomes evidence only at its right operand.
// Unary signs, grouping and an intermediate ellipsis keep it pending.
// A stop ends the evidence-bearing core, even if an annotation follows.
function rank(text, start, end) {
  const number = numeric.test(text.slice(start, Math.min(start + 5, end)));
  const endsNumber = /\p{Nd}$/u.test(text.slice(Math.max(start, end - 2), end));
  let depth = 0,
    bar = -1,
    operand = false,
    pending = false,
    binary = false,
    structural = false,
    symbol = false,
    crossed = false,
    multiple = false,
    wordGap = false,
    relation = false,
    outerOperation = false,
    division = false,
    numericArgument = false,
    terminalDecimal = false,
    charge = false,
    rate = false,
    itemized = false,
    escapedAmount = false,
    addingAmount = false,
    sumEnd = -1,
    amountStop = false,
    lastNumber = false,
    unboundName = false,
    phrase = false,
    lastWord = false,
    lastOperator = false;
  for (let i = start; i < end;) {
    const at = i;
    i = read(gap, text, i);
    const spaced = i !== at;
    const c = text[i];
    const decimal = (c === "." || c === ",") && read(decimalStart, text, i) > i;
    if (!depth && !decimal && stop.test(c)) {
      const after = i + (text.startsWith("...", i) ? 3 : 1);
      const next = read(gap, text, after);
      // Only a bang attached to the actual second amount can end this
      // sum. A currency token elsewhere in an equation has no such role.
      if (
        c === "!" &&
        i === sumEnd &&
        next > after &&
        read(name, text, next) > next
      )
        amountStop = true;
      if (
        pending &&
        (c === "…" || after === i + 3) &&
        read(operator, text, next) > next
      ) {
        i = next;
        continue;
      }
      if (
        c === "!" &&
        !amountStop &&
        (i === start ||
          (read(factorialArgument, text, after) > after &&
            read(caption, text, next) === next))
      ) {
        if (!crossed && lastNumber) structural = true;
        i++;
        continue;
      }
      if (next !== after || /\p{Lu}/u.test(text[after])) {
        if (
          crossed &&
          !(c === "." && lastWord && read(referenceNumber, text, next) === end)
        )
          multiple = true;
        crossed = true;
        lastWord = false;
        i = next;
        continue;
      }
    }
    const wordEnd = read(name, text, i);
    const word = wordEnd > i;
    const long = word && wordEnd > read(letter, text, i);
    wordGap ||= long && spaced && read(gap, text, wordEnd) > wordEnd;
    // An annotation can disqualify an overlapping prose reading. Its
    // operands and operators cannot supply evidence to the previous clause.
    if (crossed) {
      lastWord = word;
      if (c === "\\") i = Math.max(i + 2, read(control, text, i));
      else if ("([{".includes(c)) {
        depth++;
        i++;
      } else if (depth && ")]}".includes(c)) {
        depth--;
        i++;
      } else i = word ? wordEnd : i + 1;
      continue;
    }
    const mark = read(decoration, text, i);
    const n =
      word || mark > i
        ? i
        : Math.max(read(digits, text, i), read(atom, text, i));
    const amountEnd =
      c === "\\" && text[i + 1] === "$" ? read(digits, text, i + 2) : i;
    const escaped = amountEnd > i + 2;
    if (word || n > i || escaped) {
      if (word) {
        phrase ||= lastWord && spaced && long && !depth;
        unboundName = long && !depth && text[wordEnd] !== "(";
        if (!long || (lastNumber && !spaced)) symbol = true;
        if (
          long &&
          lastOperator &&
          text[at - 1] === "/" &&
          !symbol &&
          !relation &&
          !depth
        )
          rate = true;
        // A label must be free at the outer level. A name bound to a
        // call or inside a grouped operand cannot label a currency atom.
        charge =
          !depth &&
          long &&
          text[wordEnd] !== "(" &&
          (escapedAmount || (pending && !symbol));
      } else {
        if (escaped && addingAmount && lastOperator) sumEnd = amountEnd;
        if (c === "∞") structural = true;
        terminalDecimal = decimal && spaced && !pending && n === end;
        if (lastWord && spaced) symbol = true;
        if (depth || pending) numericArgument = true;
        escapedAmount ||= escaped;
        if (!depth || escaped) charge = false;
      }
      binary ||= pending;
      pending = false;
      operand = true;
      lastNumber = !word;
      lastWord = word;
      lastOperator = false;
      i = word ? wordEnd : escaped ? amountEnd : n;
      continue;
    }
    lastWord = lastNumber = lastOperator = unboundName = false;
    const op = read(operator, text, i);
    if (c === "\\") {
      structural = true;
      if (read(control, text, i) > i && operand) pending = true;
      operand = true;
      i = Math.max(i + 2, read(control, text, i));
      continue;
    } else if (mark > i) {
      structural = true;
      i = mark;
      continue;
    } else if (c === "|") {
      if (bar >= 0 && i > bar + 1) structural = true;
      bar = i;
    } else if ("([{⌊⌈".includes(c)) {
      depth++;
      operand = false;
      if (c === "⌊" || c === "⌈") structural = true;
    } else if (")]}⌋⌉".includes(c)) {
      if (depth) depth--;
      operand = true;
    } else if (c === "!") {
      structural ||= operand;
    } else if (op > i) {
      addingAmount =
        number &&
        c === "+" &&
        !depth &&
        operand &&
        !structural &&
        !symbol &&
        !binary;
      if (!"+−*/-".includes(c)) structural = relation = true;
      if (!depth && operand) {
        if (c === "/") division = true;
        else outerOperation = true;
      }
      if (operand || relation) pending = true;
      lastOperator = true;
      operand = false;
      i = op;
      continue;
    } else if (c !== "°" && c !== "%") {
      if (!depth && c === "," && rate) itemized = true;
      operand = false;
      pending = false;
    }
    i++;
  }
  const expression = structural || binary;
  if (number && !expression) return;
  // Distinguish an unbound charge label and a rate with an itemized
  // total from a symbolic operand beside an escaped amount.
  if (
    number &&
    crossed &&
    endsNumber &&
    (multiple ||
      (charge && !structural) ||
      (!structural && !symbol && !numericArgument && !outerOperation) ||
      (itemized && escapedAmount && !symbol) ||
      (!structural && !symbol && !operand))
  )
    return;
  const prose = /[.?!…。！？),;:]/u.test(text[start]) && !number && !structural;
  const incomplete =
    text[start] !== "]" &&
    (/[({[=:]/u.test(text[end - 1]) ||
      (number && crossed && /[\p{Sm}^*/—-]/u.test(text[end - 1])));
  const trailingAmount =
    endsNumber && !number && wordGap && !outerOperation && !relation;
  const suffix =
    endsNumber &&
    !number &&
    (multiple || terminalDecimal || (trailingAmount && !division));
  // Keep a standalone operator literal, but it cannot request a handoff
  // or displace complete expressions on both sides of the shared signs.
  const connector =
    (!operand && !symbol && !depth && !crossed && !binary) || lastOperator;
  const credible = !prose && !suffix && !incomplete && !connector;
  // A rate followed by a prompt can be protected in isolation, but
  // supplies no independent right endpoint against a complete formula.
  // An isolated quotient plus a caption can also be the suffix of a
  // preceding expression followed by prose and a price. Keep it eligible
  // against a bare rate, without giving it priority over that expression.
  const prompt = number && crossed && !endsNumber;
  const weak =
    amountStop ||
    (number && text[end - 1] === ",") ||
    (prompt && (multiple || rate || bar >= 0 || !outerOperation || phrase));
  const ambiguous = prompt && unboundName && !relation;
  return {
    strong:
      credible &&
      !weak &&
      !ambiguous &&
      !trailingAmount &&
      (!crossed || expression),
    credible,
    independent: credible && !weak && !trailingAmount,
    number,
    opener: read(opener, text, start) > start && (!trailingAmount || crossed),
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
      const evidence = rank(text, left + 1, i);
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
