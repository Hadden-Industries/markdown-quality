// SPDX-License-Identifier: AGPL-3.0-only
// Read local lexical roles from one candidate. A role is evidence for
// pairing, never a request to render, evaluate or normalize its contents.
const space = /\s+/uy;
const decimal = /(?:\p{Nd}+(?:[.,]\p{Nd}+)?|[.,]\p{Nd}+)/uy;
const word = /[\p{L}\p{M}][\p{L}\p{M}\p{Nd}]*/uy;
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
    if (text[start + 1] === "$" && read(decimal, text, end) > end) return;
    return { role: "command", start, end };
  }
  const first = scalar(text, start);
  if (/^\p{Ps}$/u.test(first)) {
    const next = scalar(text, skip(text, start + first.length));
    if (!next || /^\p{Pe}$/u.test(next)) return;
    return { role: "group", start, end: start + first.length };
  }
  if (/^\p{Sm}$/u.test(first))
    return { role: "symbol", start, end: start + first.length };
}

function continuation(text, at) {
  const start = skip(text, at);
  const end = read(operator, text, start);
  if (end === start) return;
  const right = operand(text, end);
  if (right) return { sign: text.slice(start, end), right };
}

// Read a complete relation before examining its value. Ordinary signs
// and comparisons on field values are not definition relations.
function definition(text, at) {
  const start = skip(text, at);
  if (/^\\[a-zA-Z]/u.test(text.slice(start, start + 2))) return true;
  const end = read(operator, text, start);
  return (
    definitions.test(text.slice(start, end)) && Boolean(operand(text, end))
  );
}

function numericRole(body, first) {
  let end = first.end;
  // A coefficient and a suffixed price share this spelling. The
  // competing end must still complete the current operand.
  end = read(word, body, end);
  const next = skip(body, end);
  if (read(command, body, next) > next) return "formula";
  const step = continuation(body, next);
  if (!step) return;
  if (step.sign === "|") {
    const field = /^\p{L}[\p{L}\p{M}\p{N} \t_-]*[:：]/u.exec(
      body.slice(step.right.start),
    );
    if (field && !definition(body, step.right.start + field[0].length)) return;
  }
  return "formula";
}

// A ratio ending in a sentence stop can be a unit following a real
// closing dollar. A factorial with a continuation is still an operand.
function symbolRole(body, first) {
  if (first.role !== "word") return "formula";
  const end = skip(body, read(/[!′']+/uy, body, first.end));
  if (end === body.length || /^[\\([{]/u.test(body[end])) return "formula";
  const step = continuation(body, end);
  if (!step) return "plain";
  if (step.sign === "/" && step.right.role === "word") {
    const rest = body.slice(step.right.end);
    if (
      /^[\p{N}\p{M}\p{Pe}|]*[.!?]\s/u.test(rest) &&
      /\s\p{Nd}+(?:[.,]\p{Nd}+)?$/u.test(body) &&
      !(body[step.right.end] === "!" && continuation(body, step.right.end + 1))
    )
      return "plain";
  }
  return "formula";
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
  if (!first) return /^[!¬]\s*\p{L}/u.test(body) ? "formula" : "plain";
  if (first.role === "number") return numericRole(body, first);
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
    const operatorEnd = /(?:[\p{Ps}\p{Pi}\p{Sm}*/-]|(?:^|\s)["'])$/u.test(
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
    const credible = kind === "formula" && complete;
    const strong =
      credible && (!opens || terminal || pairedBar || interval || !operatorEnd);
    return { strong, credible };
  }
}
