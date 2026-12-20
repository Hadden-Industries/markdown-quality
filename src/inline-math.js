// SPDX-License-Identifier: AGPL-3.0-only
import { selectExpressions } from "./sentence-policy.js";

// Only lexical structure counts. Neither a currency label nor the meaning
// of the surrounding prose is available to this scanner.
const numeric = /^[+−-]?[.,]?\p{Nd}/u;
// Sticky token readers never copy the body. The caller has already
// established the flanking signs and admitted any physical line breaks.
const digits = /[.,]?\p{Nd}+(?:[.,]\p{Nd}+)*/uy;
const atom = /[\p{Nl}\p{No}∞∅]/uy;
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
const referenceNumber =
  /\p{Nd}+(?:[.,−\p{Pd}]\p{Nd}+)*(?:[\p{Zs}\t\r\n]+\p{L}+[\p{Zs}\t\r\n]+\p{Nd}+)*/uy;
// Distinguish the lexical state of a term from the evidence that a
// complete clause has produced. Only the core reader can commit a role.
// An annotation never feeds tokens back into that state machine.
// The relation between a name and a following group is resolved only
// when that group closes. A spaced scalar alone can also be a count.
const noCall = 0,
  possibleCall = 1,
  detachedCount = 2,
  boundCall = 3;
const needTerm = 0,
  haveTerm = 1,
  needRight = 2,
  afterCommand = 3;
const bare = 0,
  formula = 1,
  ratePrefix = 2,
  amountSum = 3,
  quotient = 4;
const relationMark = /[=<>≤≥≠≈≡∈∉⊂⊆⊃⊇→←↔⇔⇒]/u;
const factorialArgument = /[\p{L}\p{M}]+[\p{Zs}\t\r\n]*(?:\p{N}|!|\()/uy;
const caption = /\p{Lu}\p{L}+[\p{Zs}\t\r\n]+\p{Nd}+(?=\$)/uy;

function read(pattern, text, i) {
  pattern.lastIndex = i;
  return pattern.test(text) ? pattern.lastIndex : i;
}

function stopWidth(text, i, start, end, pending, priceEnd) {
  const c = text[i];
  if (!stop.test(c) || read(decimalStart, text, i) > i) return 0;
  const after = i + (text.startsWith("...", i) ? 3 : 1);
  const next = read(gap, text, after);
  if (
    pending &&
    (c === "…" || after === i + 3) &&
    read(operator, text, next) > next
  )
    return 0;
  if (
    c === "!" &&
    (i === start ||
      (!priceEnd &&
        (read(operator, text, next) > next ||
          "\\({[".includes(text[next]) ||
          (next > after &&
            read(factorialArgument, text, next) > next &&
            read(caption, text, next) === next))))
  )
    return 0;
  return next < end && (next > after || /\p{Lu}/u.test(text[after]))
    ? next - i
    : 0;
}

// A control word, escaped punctuation and balanced argument are each
// internal to the annotation. Only tentative readings need this scan.
function annotation(text, start, end) {
  let words = false,
    depth = 0,
    lastWord = false;
  for (let i = start; i < end;) {
    const at = i;
    i = read(gap, text, i);
    if (i >= end) break;
    const c = text[i];
    if (!depth && stop.test(c)) {
      const width = stopWidth(text, i, start, end, false, false);
      if (
        width &&
        !(
          c === "." &&
          lastWord &&
          read(referenceNumber, text, i + width) === end
        )
      )
        return { multiple: true, words };
    }
    const next = read(name, text, i);
    lastWord = next > i && /\p{Lu}/u.test(text.slice(i, Math.min(next, i + 2)));
    if (next > i) {
      words ||=
        i > at && next > read(letter, text, i) && read(gap, text, next) > next;
      i = next;
    } else if (c === "\\") i = Math.max(i + 2, read(control, text, i));
    else {
      if ("([{".includes(c)) depth++;
      else if (depth && ")]}".includes(c)) depth--;
      i++;
    }
  }
  return { multiple: false, words };
}

// Read a maximal core without copying or normalizing its body. The cursor
// stops at the first ungrouped prose boundary. Keep only the outer call
// and grouping depth, even for arbitrarily deep arithmetic.
function readCore(text, start, end, number) {
  let state = needTerm,
    depth = 0,
    bar = -1,
    lastWord = false,
    lastNumber = false,
    lastOperator = false,
    binary = false,
    structural = false,
    symbol = false,
    relation = false,
    hasOperation = false,
    division = false,
    numericArgument = false,
    terminalDecimal = false,
    charge = false,
    rate = false,
    itemized = false,
    escapedAmount = false,
    addingAmount = false,
    sumEnd = -1,
    unboundName = false,
    phrase = false,
    wordGap = false;
  let call = noCall,
    callContent = -1,
    application = noCall;
  let annotationStart = end,
    amountStop = false,
    texOperation = false;
  for (let i = start; i < end;) {
    const at = i;
    i = read(gap, text, i);
    if (i >= end) break;
    const spaced = i !== at;
    const c = text[i];
    const pending = state === needRight || state === afterCommand;
    const operand = state === haveTerm || state === afterCommand;
    if (!depth && stop.test(c)) {
      const priceEnd =
        i === sumEnd ||
        (number &&
          division &&
          !structural &&
          !hasOperation &&
          lastWord &&
          /\p{Lu}/u.test(text[read(gap, text, i + 1)]));
      const width = stopWidth(text, i, start, end, pending, priceEnd);
      if (width) {
        annotationStart = i + width;
        amountStop = priceEnd;
        break;
      }
      if (pending && (c === "…" || text.startsWith("...", i))) {
        i += c === "…" ? 1 : 3;
        continue;
      }
      if (c === "!") {
        if (lastNumber) structural = true;
        i++;
        continue;
      }
    }
    const wordEnd = read(name, text, i);
    const word = wordEnd > i;
    const long = word && wordEnd > read(letter, text, i);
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
        const after = read(gap, text, wordEnd);
        const attached = text[wordEnd] === "(";
        wordGap ||= long && spaced && after > wordEnd;
        phrase ||= lastWord && spaced && long && !depth;
        unboundName = long && !depth && !attached;
        if (!long || (lastNumber && !spaced)) symbol = true;
        if (
          !depth &&
          text[after] === "(" &&
          !phrase &&
          (attached || !lastNumber || spaced)
        ) {
          callContent = read(gap, text, after + 1);
          call = attached || !long ? boundCall : possibleCall;
        }
        if (
          depth &&
          call !== noCall &&
          (!long || (i === callContent && text[after] === ")"))
        )
          call = boundCall;
        if (
          long &&
          lastOperator &&
          text[at - 1] === "/" &&
          !symbol &&
          !relation &&
          !depth
        )
          rate = true;
        if (!depth)
          charge = long && !attached && (escapedAmount || (pending && !symbol));
      } else {
        if (escaped && addingAmount && lastOperator) sumEnd = amountEnd;
        if (c === "∞" || c === "∅") structural = true;
        terminalDecimal =
          read(decimalStart, text, i) > i && spaced && !pending && n === end;
        if (lastWord && spaced) symbol = true;
        if (
          depth === 1 &&
          call === possibleCall &&
          i === callContent &&
          !escaped &&
          text[read(gap, text, n)] === ")"
        )
          call = detachedCount;
        if (!depth) unboundName = false;
        if (depth || pending) numericArgument = true;
        escapedAmount ||= escaped;
        if (!depth || escaped) charge = false;
      }
      binary ||= pending;
      state = haveTerm;
      lastNumber = !word;
      lastWord = word;
      lastOperator = false;
      i = word ? wordEnd : escaped ? amountEnd : n;
      continue;
    }
    lastWord = lastNumber = lastOperator = unboundName = false;
    const assignment = text.startsWith(":=", i);
    const op = assignment ? i + 2 : read(operator, text, i);
    if (c === "\\") {
      structural = true;
      const next = read(control, text, i);
      if (next > i && !depth && (operand || text[next] === "{"))
        texOperation = true;
      state = next > i && operand ? afterCommand : haveTerm;
      if (depth && call !== noCall) call = boundCall;
      i = Math.max(i + 2, next);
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
      if (!pending) state = needTerm;
      if (c === "⌊" || c === "⌈") structural = true;
    } else if (")]}⌋⌉".includes(c)) {
      if (depth && --depth === 0 && call !== noCall) {
        if (c === ")" && call >= detachedCount && i > callContent) {
          application = Math.max(application, call);
          charge = false;
          if (call === boundCall) rate = false;
        }
        call = noCall;
      }
      state = haveTerm;
    } else if (c === "!") {
      structural ||= operand;
    } else if (op > i) {
      if (depth && call !== noCall && operand) call = boundCall;
      addingAmount =
        number &&
        c === "+" &&
        !depth &&
        operand &&
        !structural &&
        !symbol &&
        !binary;
      if (!"+−*/-".includes(c)) structural = true;
      if ((assignment || relationMark.test(c)) && operand && !depth)
        relation = true;
      if (!depth && operand) {
        if (c === "/") division = true;
        else hasOperation = true;
      }
      if (operand || pending) state = needRight;
      lastOperator = true;
      i = op;
      continue;
    } else if (c !== "°" && c !== "%") {
      if (!depth && c === "," && rate && !relation) itemized = true;
      state = needTerm;
    }
    i++;
  }

  const expression = structural || binary;
  const complete = state === haveTerm && !depth;
  const annotated = annotationStart < end;
  const arithmetic =
    binary &&
    ((hasOperation && !unboundName && !escapedAmount) ||
      (number && division && numericArgument && !rate));
  // A top-level price column or itemization cannot borrow a relation
  // from a later field. An earlier complete relation prevents itemization.
  const detached = number && (bar >= 0 || itemized || phrase);
  const bound =
    complete &&
    !detached &&
    (relation ||
      texOperation ||
      (!charge &&
        (application === boundCall ||
          (arithmetic && application !== detachedCount))));
  const priceDetail =
    (charge && !structural) || (itemized && escapedAmount && !symbol);
  const numericBody =
    symbol ||
    structural ||
    numericArgument ||
    hasOperation ||
    application === boundCall;
  const prompt = number && annotated;
  let kind;
  if (bound) kind = formula;
  else if (amountStop) kind = amountSum;
  else if (prompt && (rate || bar >= 0 || !hasOperation || phrase))
    kind = ratePrefix;
  else if (division && !hasOperation && !relation) kind = quotient;
  else kind = bare;
  return {
    kind,
    annotationStart,
    expression,
    structural,
    complete,
    priceDetail,
    numericBody,
    wordGap,
    unboundName,
    hasOperation,
    terminalDecimal,
    lastOperator,
    connector: !complete && !symbol && !depth && !annotated && !binary,
  };
}

function rank(text, start, end) {
  const number = numeric.test(text.slice(start, Math.min(start + 5, end)));
  const core = readCore(text, start, end, number);
  if (number && !core.expression) return;
  const crossed = core.annotationStart < end;
  const endsNumber = /\p{Nd}$/u.test(text.slice(Math.max(start, end - 2), end));
  // A bound application or equation is already a formula. Its
  // annotation can never revoke that decision or supply a missing term.
  const committed = core.kind === formula;
  const tail =
    crossed && !committed
      ? annotation(text, core.annotationStart, end)
      : undefined;
  const multiple = tail?.multiple === true;
  if (
    !committed &&
    number &&
    crossed &&
    endsNumber &&
    (multiple ||
      core.priceDetail ||
      !core.numericBody ||
      (!core.structural && !core.complete))
  )
    return;
  const prose =
    /[.?!…。！？),;:]/u.test(text[start]) && !number && !core.structural;
  const incomplete =
    text[start] !== "]" &&
    (/[({[=:]/u.test(text[end - 1]) ||
      (number && crossed && /[\p{Sm}^*/—-]/u.test(text[end - 1])));
  const trailingAmount =
    !committed &&
    endsNumber &&
    !number &&
    (core.wordGap || tail?.words) &&
    !core.hasOperation;
  const suffix =
    !committed &&
    endsNumber &&
    !number &&
    (multiple ||
      core.terminalDecimal ||
      (trailingAmount && core.kind !== quotient));
  const credible =
    !prose && !suffix && !incomplete && !core.connector && !core.lastOperator;
  const prompt = number && crossed && !endsNumber;
  const weak =
    core.kind === amountSum ||
    (number && text[end - 1] === ",") ||
    (prompt && (multiple || core.kind === ratePrefix));
  const ambiguous = prompt && core.unboundName;
  return {
    strong:
      credible &&
      !weak &&
      !ambiguous &&
      !trailingAmount &&
      (!crossed || core.expression || committed),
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
