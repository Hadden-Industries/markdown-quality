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

// Read the first clause at its own depth. A stop in a price note
// belongs to the note. An operator inside a group is arithmetic evidence.
function firstClause(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (!depth) return;
      depth--;
    } else if (depth) {
      if (/[\p{Sm}^_*/\\]/u.test(ch)) return;
    } else if (/[.!?]/u.test(ch) && /\s/u.test(text[i + 1])) {
      const after = skip(text, i + 1);
      if (ch === "!") {
        const operation = continuation(text, after);
        // A signed charge can begin a separate phrase after a price.
        // Leave that reading open unless the right-hand term supplies
        // evidence for a continued expression.
        if (
          definition(text, after) ||
          (operation &&
            (!/^[+−-]$/u.test(operation.sign) ||
              operation.right.role !== "word" ||
              text[operation.right.end] === "("))
        )
          continue;
      }
      return {
        head: text.slice(0, i).trim(),
        stop: ch,
        rest: text.slice(after),
      };
    }
  }
  if (!depth) return { head: text.trim(), rest: "" };
}

// A field owns only its own value. A paired bar with an immediate
// relation can instead enclose one operand such as a ratio.
function priceField(text) {
  const match = /^\|\s*[\p{L}\p{M}][\p{L}\p{M}\p{N} \t_-]*[:：]/u.exec(text);
  if (!match || definition(text, match[0].length)) return false;
  // A definition can begin with its own operand. Test only that
  // operand, never an operator in a subsequent field.
  const value = operand(text, match[0].length);
  if (!value) return true;
  const end = afterPostfix(text, value.end);
  if (text[end] === "|") {
    // A norm holds a single ratio. An intervening phrase leaves
    // the later bar available as a column separator.
    if (
      value.end === end &&
      !/\s/u.test(text[1]) &&
      !/\s/u.test(match[0].slice(1).trim()) &&
      definition(text, end + 1)
    )
      return false;
  } else if (definition(text, end) || continuation(text, end)) return false;
  return true;
}

function chargeClause(text) {
  let at = skip(text, read(word, text, 0));
  if (text[at] === "|") return priceField(text.slice(at));
  if (text[at] === "/") {
    const start = skip(text, at + 1);
    const end = read(word, text, start);
    if (end === start) return false;
    at = skip(text, end);
  }
  if (text[at] === "!") at = skip(text, at + 1);
  if (/^[+−-]$/u.test(text[at] ?? "")) at = skip(text, at + 1);
  // A note follows a gap. A function applied to a group is one term.
  if (/[\p{L}\p{N}\p{M}]\(/u.test(text)) return false;
  // Surcharges, annotations and surrounding prose. A relation,
  // exponent or TeX control would leave the clause unexplained.
  return /^(?:\\?\$)?[\p{L}\p{M}\p{N}%.,\s()]*$/u.test(text.slice(at));
}

// Read grouping separators only between whole groups of three digits.
// The ordinary single-separator spelling stays identical to decimal.
function amountEnd(text, start) {
  const end = read(decimal, text, start);
  if (end === start || !/[.,\u00a0\u202f]/u.test(text[end] ?? "")) return end;
  return Math.max(
    end,
    read(
      /\p{Nd}{1,3}([.,\u00a0\u202f])\p{Nd}{3}(?:\1\p{Nd}{3})*(?:[.,]\p{Nd}+)?/uy,
      text,
      start,
    ),
  );
}

// A monetary endpoint uses the same signed operand and decimal rules
// on either side. Read one token at a time, never retry a numeric suffix.
function endsInAmount(text) {
  let at = 0;
  while (at < text.length) {
    const end = amountEnd(text, at);
    if (end === at) {
      at++;
      continue;
    }
    if (end === text.length) {
      let before = at;
      if (/[+−-]/u.test(text[before - 1])) before--;
      if (!before) return true;
      if (!/[\s:：]/u.test(text[before - 1])) return false;
      const label = text.slice(0, before).trimEnd();
      if (before !== at && /[=\p{Sm}]\s*[\p{L}\p{M}\p{N}]+$/u.test(label))
        return false;
      return /(?:^|[^\p{L}\p{M}\\])[\p{L}\p{M}]+[:：]?$/u.test(label);
    }
    at = end;
  }
  return false;
}

function monetaryReading(body, first) {
  if (first.start && !/^[+−-]\s*$/u.test(body.slice(0, first.start))) return;
  const end =
    first.role === "number" ? amountEnd(body, first.start) : first.end;
  const suffix = body
    .slice(end)
    .replace(/\\([+\-*/|])/gu, "$1")
    .trim();
  if (first.role === "word") {
    // A unit ratio can introduce ordinary prose without a full stop.
    if (suffix[0] !== "/") return;
    const denominator = operand(suffix, 1);
    if (!denominator || denominator.role !== "word") return;
    const next = afterPostfix(suffix, denominator.end);
    if (
      definition(suffix, next) ||
      (continuation(suffix, next) && suffix[next] !== "|")
    )
      return;
    if (endsInAmount(suffix)) return "possible";
    return;
  }
  if (priceField(suffix)) return endsInAmount(suffix) ? "pair" : "possible";
  const clause = firstClause(suffix);
  if (!clause?.rest || !chargeClause(clause.head)) return;
  if (clause.stop === "!") {
    const infix = read(word, clause.rest, 0);
    if (infix && infix < clause.rest.length && /\s/u.test(clause.rest[infix])) {
      const value = operand(clause.rest, infix);
      if (
        value?.role === "number" &&
        amountEnd(clause.rest, value.start) === clause.rest.length
      )
        return;
    }
  }
  return endsInAmount(clause.rest) ? "pair" : "possible";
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
  if (monetaryReading(body, first)) return "provisional";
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
function expressionRole(body, interval, opens) {
  if (interval) return "formula";
  const first = operand(body, 0);
  if (!first) return body[0] === "!" && operand(body, 1) ? "formula" : "plain";
  if (first.role === "number") {
    const role = numericRole(body, first);
    if (!role) return;
    const monetary = monetaryReading(body, first);
    if (monetary === "pair") return;
    // A provisional charge can only preempt a formula on the right
    // when the second delimiter can actually open that formula.
    return monetary === "possible" && opens ? "provisional" : role;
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

// A symbolic product can have implicit multiplication. Require
// complete terms before assigning evidence to an otherwise plain span.
function symbolicTerms(text, at) {
  while (at < text.length) {
    const next = skip(text, at);
    const end = read(word, text, next);
    if (end === next) return Boolean(continuation(text, next));
    at = end;
  }
  return true;
}

export function expressionEvidence(body, before, after, opens, bracketed) {
  const interval = intervalBody(body);
  const kind = expressionRole(body, interval, opens);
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
    // Only affirmative operands can win the secondary comparison.
    // Prose, a possible charge and a dangling operator get no bonus.
    const symbolic =
      kind === "plain" &&
      complete &&
      atom?.role === "word" &&
      symbolicTerms(body, atom.end);
    return { strong, credible, independent: credible || symbolic };
  }
}
