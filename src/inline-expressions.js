// SPDX-License-Identifier: AGPL-3.0-only
// Read local lexical roles from one candidate. A role is evidence for
// pairing, never a request to render, evaluate or normalize its contents.
const space = /\s+/uy;
const decimal = /(?:\p{Nd}+(?:[.,]\p{Nd}+)?|[.,]\p{Nd}+)/uy;
const word = /[\p{L}\p{M}][\p{L}\p{M}\p{N}]*/uy;
const command = /\\(?:[a-zA-Z]+|[^\s])/uy;
const operator = /(?:[<=>]+|[\p{Sm}^_*/-])/uy;
const emptyGroup = /\{\s*\}/uy;
const definitions =
  /^(?:<=>|=>|=+|[≡≔≕\u2190-\u21ff\u27f0-\u27ff\u2900-\u297f])$/u;
function read(pattern, text, at) {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : at;
}
function skip(text, start) {
  return read(space, text, start);
}
function scalar(text, at) {
  return at < text.length ? String.fromCodePoint(text.codePointAt(at)) : "";
}

// Both numeric and symbolic continuations admit the same operand.
// Empty groups and unary signs do not satisfy the operand themselves.
function operand(text, at) {
  let start = skip(text, at);
  if (/^[+−±-]$/u.test(text[start] ?? "")) start = skip(text, start + 1);
  for (;;) {
    const next = read(emptyGroup, text, start);
    if (next === start) break;
    start = skip(text, next);
  }
  let end = read(decimal, text, start);
  if (end !== start) return { role: "number", start, end };
  end = read(word, text, start);
  if (end !== start) return { role: "word", start, end };
  end = read(command, text, start);
  if (end !== start) {
    if (text[start + 1] === "$") {
      const amount = read(decimal, text, end);
      if (amount > end) return { role: "currency", start, end: amount };
    }
    return { role: "command", start, end };
  }
  const first = scalar(text, start);
  if (/^\p{Ps}$/u.test(first)) {
    const next = scalar(text, skip(text, start + first.length));
    if (!next || /^\p{Pe}$/u.test(next)) return;
    return { role: "group", start, end: start + first.length };
  }
  if (/^\p{N}$/u.test(first))
    return { role: "numeric-symbol", start, end: start + first.length };
  if (/^\p{Sm}$/u.test(first))
    return { role: "symbol", start, end: start + first.length };
}

function continuation(text, at) {
  const start = skip(text, at);
  const escaped = text.startsWith("\\|", start);
  const end = escaped ? start + 2 : read(operator, text, start);
  if (end === start) return;
  const right = operand(text, end);
  if (right) return { sign: escaped ? "|" : text.slice(start, end), right };
}

// Read a complete relation before examining its value. Ordinary signs
// and comparisons on field values are not definition relations.
function definition(text, at) {
  const start = skip(text, at);
  if (/^\\[a-zA-Z]/u.test(text.slice(start, start + 2))) return true;
  if (/^[∃∀∄]$/u.test(text[start] ?? ""))
    return Boolean(operand(text, start + 1));
  const end = read(operator, text, start);
  return (
    definitions.test(text.slice(start, end)) && Boolean(operand(text, end))
  );
}

// An operator following a postfix mark starts the next term even
// when padding separates the mark from its operand.
function afterPostfix(text, at) {
  return skip(text, read(/[!′']+/uy, text, skip(text, at)));
}

// Read the first clause as a possible charge, independently of its
// mathematical reading. Require a complete unit, field, note or charge.
// A relation, power or operation inside a group does not fit this grammar.
function chargeClause(text) {
  const unit = read(word, text, 0);
  let at = skip(text, unit);
  if (text[at] === "|") {
    const field = /^\|\s*[\p{L}\p{M}][\p{L}\p{M}\p{N} _-]*[:：]/u.exec(
      text.slice(at),
    );
    return Boolean(field && !definition(text, at + field[0].length));
  }
  if (text[at] === "/") {
    const start = skip(text, at + 1);
    const end = read(word, text, start);
    if (end === start) return false;
    at = skip(text, end);
  }
  if (at === text.length) return true;
  if (text[at] === "(")
    return /^\([\p{L}\p{M}\p{N}%.,\s]+\)$/u.test(text.slice(at));
  if (text[at] === "!") at = skip(text, at + 1);
  if (!/^[+−-]$/u.test(text[at] ?? "")) return false;
  const charge = skip(text, at + 1);
  return /^(?:\\?\$)?[\p{L}\p{N}\p{M}%.,\s]+$/u.test(text.slice(charge));
}

// A trailing amount needs its own introducer. A bare final digit or
// the last letters of a TeX command cannot establish a second price.
function endsInAmount(text) {
  const amount = /[\s:：]\p{Nd}+(?:[.,]\p{Nd}+)?$/u.exec(text);
  if (!amount) return false;
  const label = text.slice(0, amount.index).trimEnd();
  return /(?:^|[^\p{L}\p{M}\\])[\p{L}\p{M}]+[:：]?$/u.test(label);
}

function monetaryReading(body, first) {
  if (first.start) return;
  const stop = /[.!?]\s+(?=\S)/u.exec(body);
  if (!stop) return;
  const clause = body
    .slice(first.end, stop.index)
    .replace(/\\([+\-*/|])/gu, "$1")
    .trim();
  if (first.role === "word") {
    // A unit attached to a preceding expression can itself look like
    // division. Look only through the unit, before surrounding prose.
    if (
      !/^\/[\p{L}\p{M}][\p{L}\p{M}\p{N}^]*(?=$|[\s\p{Pe}\p{Pf}\p{Pd}|,])/u.test(
        clause,
      )
    )
      return;
  } else if (!chargeClause(clause)) return;
  const rest = body.slice(stop.index + stop[0].length);
  // A factorial followed by a single lowercase infix operation
  // has no independent prose clause identifying the final amount.
  if (
    body[stop.index] === "!" &&
    /^[\p{Ll}\p{Lo}][\p{L}\p{M}]*\s+\p{Nd}+(?:[.,]\p{Nd}+)?$/u.test(rest)
  )
    return;
  return endsInAmount(rest) ? "pair" : "possible";
}

function numericRole(body, first) {
  const end = read(word, body, first.end);
  const next = skip(body, end);
  const factor = operand(body, next);
  if (
    factor?.role === "group" ||
    (factor?.role === "command" && body[next + 1] !== "|")
  )
    return "formula";
  const step = continuation(body, afterPostfix(body, end));
  if (!step) return;
  if (
    step.right.role === "currency" &&
    !definitions.test(step.sign) &&
    !definition(body, step.right.end)
  )
    return;
  return operandRole(body, step);
}

function operandRole(body, step) {
  const right = step.right;
  if (right.role === "symbol" && right.end === body.length)
    return body.endsWith("|") ? "plain" : "terminal";
  return "formula";
}

function symbolRole(body, first) {
  if (first.role !== "word") return "formula";
  // An apparent unit can compete with a preceding expression, but
  // a symbolic numerator alone cannot establish a monetary opening.
  if (monetaryReading(body, first) === "pair") return "plain";
  const end = afterPostfix(body, first.end);
  if (end === body.length || /^[\\([{]/u.test(body[end])) return "formula";
  const step = continuation(body, end);
  return step ? operandRole(body, step) : "plain";
}

// Reversed brackets are interval notation only with two mathematical
// endpoints. A semicolon separates endpoints using decimal commas.
function intervalEndpoint(term) {
  if (!term) return false;
  let i = 0,
    needed = true;
  const groups = [];
  while (i < term.length) {
    i = skip(term, i);
    if (i === term.length) break;
    const ch = term[i];
    if (ch === "(" || ch === "{") {
      groups.push(ch === "(" ? ")" : "}");
      needed = true;
      i++;
      continue;
    }
    if (ch === ")" || ch === "}") {
      if (needed || groups.pop() !== ch) return false;
      i++;
      needed = false;
      continue;
    }
    if (!needed) {
      const next = read(operator, term, i);
      if (next > i) {
        needed = true;
        i = next;
        continue;
      }
      return false;
    }
    const value = operand(term, i);
    if (!value || value.role === "group") return false;
    needed = false;
    i = value.end;
  }
  return !needed && !groups.length;
}
function intervalBody(body) {
  if (!body.startsWith("]") || !["[", "]"].includes(body.at(-1))) return false;
  const inner = body.slice(1, -1);
  const split = inner.includes(";") ? ";" : ",";
  const at = inner.indexOf(split);
  return (
    at > 0 &&
    at === inner.lastIndexOf(split) &&
    intervalEndpoint(inner.slice(0, at).trim()) &&
    intervalEndpoint(inner.slice(at + 1).trim())
  );
}
function expressionRole(body, interval) {
  if (interval) return "formula";
  const first = operand(body, 0);
  if (!first) return body[0] === "!" && operand(body, 1) ? "formula" : "plain";
  if (first.role === "number") {
    const role = numericRole(body, first);
    if (!role) return;
    const monetary = monetaryReading(body, first);
    if (monetary === "pair") return;
    return monetary === "possible" ? "plain" : role;
  }
  if (/^[\p{Sm}%]*[.!?,;:]\s/u.test(body)) return "plain";
  return symbolRole(body, first);
}

// Consume each unescaped bar once, never reusing a complete pair.
function terminalBarCloses(body) {
  if (body.startsWith("|") && intervalBody(body.slice(1, -1))) return true;
  let open = false,
    depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\") {
      i++;
      continue;
    }
    // A group-local infix bar cannot participate in a later top-level pair.
    if (/\p{Ps}/u.test(body[i])) depth++;
    if (/\p{Pe}/u.test(body[i]) && depth) depth--;
    if (depth || body[i] !== "|") continue;
    if (i === body.length - 1) return open;
    if (open) {
      open = false;
      continue;
    }
    // An infix separator between operands does not start an absolute
    // value. Look through padding only to the adjacent symbol.
    let before = i - 1;
    while (before >= 0 && /\s/u.test(body[before])) before--;
    if (
      before < 0 ||
      (before === i - 1 &&
        /[\p{L}\p{N}\p{Pe}]$/u.test(body.slice(Math.max(0, i - 2), i)) &&
        !/\s/u.test(body[i + 1])) ||
      /[\p{Ps}\p{Sm},;:*/-]/u.test(body[before]) ||
      (/\s/u.test(body[i - 1]) && !/\s/u.test(body[i + 1]))
    )
      open = true;
  }
  return false;
}

export function expressionEvidence(body, before, after, opens, bracketed) {
  const interval = intervalBody(body);
  const kind = expressionRole(body, interval);
  if (kind && (!bracketed || interval)) {
    // Flank evidence ranks competing pairs only. A complete isolated
    // expression may start with a negation or open interval.

    const pairedBar = body.endsWith("|") && terminalBarCloses(body);
    const operatorEnd = /(?:[\p{Ps}\p{Pi}\p{Pd}\p{Sm}*/]|(?:^|\s)["'])$/u.test(
      before,
    );
    // A following sentence boundary closes the expression even when
    // its final operand is a symbol, as in an unbounded interval.
    const terminal = /^(?:[\p{Pe}\p{Pf}]|[.!?,;:](?:\s|$))/u.test(after);
    const symbolOperand =
      /[\p{Sm}^_*/-][ \t]+\p{Sm}$/u.test(body) && !body.endsWith("|");
    // An incomplete assignment, comparison or group before a new opener
    // does not supply independent evidence for the earlier interval.
    const atom = operand(body, 0);
    const symbol = atom?.role === "symbol" && atom.end === body.length;
    const complete =
      !opens ||
      pairedBar ||
      interval ||
      symbol ||
      symbolOperand ||
      !operatorEnd;
    const credible = kind === "terminal" || (kind === "formula" && complete);
    const strong =
      credible &&
      (kind === "terminal" ||
        !opens ||
        terminal ||
        pairedBar ||
        interval ||
        !operatorEnd);
    return { strong, credible };
  }
}
