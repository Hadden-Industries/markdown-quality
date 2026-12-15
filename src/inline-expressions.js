// SPDX-License-Identifier: AGPL-3.0-only
// One adjacent dollar pair. Evidence is derived from source tokens. The
// caller owns Markdown scopes, editable line endings and interval selection.
const simpleNumber = /(?:\p{Nd}+(?:[.,]\p{Nd}+)?|[.,]\p{Nd}+)/uy;
const decimal =
  /(?:\p{Nd}{1,3}([.,\u00a0\u202f])\p{Nd}{3}(?:\1\p{Nd}{3})*(?:[.,]\p{Nd}+)?|\p{Nd}+(?:[.,]\p{Nd}+)?|[.,]\p{Nd}+)/uy;
const identifier = /[\p{L}\p{M}][\p{L}\p{M}\p{N}]*/uy;
const control = /\\(?:[a-zA-Z]+|[^\s])/uy;
const whitespace = /\s+/uy;
const relation = /[<=>]+/uy;
const close = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
const signs = new Set(["+", "-", "−"]);
const unary = new Set(["+", "-", "−", "±", "¬", "∃", "∀", "∄"]);
const post = new Set(["!", "′", "'"]);
const stops = new Set([".", "!", "?"]);
const equations =
  /^(?:=+|<=>|=>|[≡≔≕\u2190-\u21ff\u27f0-\u27ff\u2900-\u297f])$/u;
function read(re, text, i) {
  re.lastIndex = i;
  return re.test(text) ? re.lastIndex : i;
}

// Forward offsets never move backwards. Resolve nested group extents here
// so both readers can skip a whole group in one step, without recursion.
export function dollarTokens(text) {
  const tokens = [],
    stack = [];
  let at = 0;
  while (at < text.length) {
    const start = read(whitespace, text, at);
    if (start === text.length) break;
    let end = Math.max(
        read(decimal, text, start),
        read(simpleNumber, text, start),
      ),
      kind = "number";
    if (end === start) {
      kind = "name";
      end = read(identifier, text, start);
    }
    if (end === start) {
      kind = "command";
      end = read(control, text, start);
    }
    if (end === start) {
      kind = "mark";
      end = read(relation, text, start);
    }
    if (end === start) {
      const c = String.fromCodePoint(text.codePointAt(start));
      end = start + c.length;
      if (/^\p{N}$/u.test(c)) kind = "quantity";
    }
    let value = text.slice(start, end);
    if (kind === "command" && /^\\[|+*/-]$/u.test(value)) {
      kind = "mark";
      value = value.slice(1);
    }
    const index = tokens.length;
    const token = {
      start,
      end,
      value,
      kind,
      space: start !== at,
      next: index + 1,
    };
    tokens.push(token);
    if (close.has(value)) {
      stack.push(index);
    } else if (
      stack.length &&
      close.get(tokens[stack.at(-1)].value) === value
    ) {
      const begin = stack.pop();
      const opening = tokens[begin];
      opening.next = index + 1;
      opening.kind = "group";
      opening.valid = validGroup(tokens, begin, index);
    }
    at = end;
  }
  return tokens;
}

function isNumber(t) {
  return t?.kind === "number";
}
function isName(t) {
  return t?.kind === "name";
}
function isMark(t) {
  return t?.kind === "mark" && /^(?:[=<>]+|[\p{Sm}^_*/-])$/u.test(t.value);
}
function isSymbol(t) {
  return (
    t?.kind === "mark" &&
    /^\p{Sm}$/u.test(t.value) &&
    !signs.has(t.value) &&
    t.value !== "|" &&
    !equations.test(t.value)
  );
}
function plainAtom(t) {
  return t && (t.kind === "group" ? t.valid : t.kind !== "mark" || isSymbol(t));
}
// Process the immediate children of each completed group exactly once.
// A closed pair is a source extent, not proof of a complete argument.
function validGroup(tokens, open, closeIndex) {
  let needed = true,
    bar = false;
  for (let i = open + 1; i < closeIndex; i = tokens[i].next) {
    const t = tokens[i];
    if (t.value === "|") {
      if (bar && !needed) {
        bar = false;
        continue;
      }
      if (needed) {
        bar = true;
        continue;
      }
    }
    if (needed && unary.has(t.value)) continue;
    if (!needed && post.has(t.value)) continue;
    if (!needed && (isMark(t) || [",", ":", ";"].includes(t.value))) {
      needed = true;
      continue;
    }
    if (!plainAtom(t)) return false;
    needed = false;
  }
  return !needed && !bar;
}

function decoratedEnd(tokens, at) {
  while (at < tokens.length) {
    const t = tokens[at];
    if (post.has(t.value)) {
      at++;
      continue;
    }
    if (!["^", "_"].includes(t.value)) break;
    let exponent = at + 1;
    if (signs.has(tokens[exponent]?.value)) exponent++;
    if (!plainAtom(tokens[exponent])) break;
    at = tokens[exponent].next;
  }
  return at;
}

function base(tokens, start) {
  let at = start;
  while (
    unary.has(tokens[at]?.value) ||
    (tokens[at]?.value === "{" && tokens[at].next === at + 2)
  )
    at = tokens[at].next;
  const t = tokens[at];
  if (!plainAtom(t)) return;
  let end = t.next;
  let formal =
    t.kind === "group" ||
    t.kind === "command" ||
    t.kind === "quantity" ||
    isSymbol(t) ||
    tokens[start].value === "±" ||
    tokens[start].value === "{";
  for (;;) {
    const next = decoratedEnd(tokens, end);
    if (next > end && !post.has(tokens[next - 1].value)) formal = true;
    end = next;
    const v = tokens[end];
    if (!v) break;
    if (
      (v.kind === "group" && v.valid) ||
      (v.kind === "command" && !isEquation(v))
    ) {
      formal = true;
      end = v.next;
      continue;
    }
    if (isName(v) && !v.space && isNumber(tokens[end - 1])) {
      end = v.next;
      continue;
    }
    break;
  }
  return { atom: at, end, formal };
}

const commandRelation =
  /^\\(?:iff|implies|equiv|Leftrightarrow|Rightarrow|Leftarrow|leq?|geq?|ne[q]?|in|to)$/u;
function isEquation(t) {
  return (
    t &&
    (equations.test(t.value) ||
      commandRelation.test(t.value) ||
      /^(?:∃|∀|∄)$/u.test(t.value))
  );
}
function definition(tokens, at) {
  return Boolean(isEquation(tokens[at]) && base(tokens, at + 1));
}

// A reversed bracket pair denotes an interval only with two endpoints.
// Use a semicolon when a comma belongs to a decimal.
function interval(text) {
  if (text[0] !== "]" || !["[", "]"].includes(text.at(-1))) return false;
  const inside = text.slice(1, -1);
  const parts = inside.split(inside.includes(";") ? ";" : ",");
  return (
    parts.length === 2 &&
    parts.every((part) => {
      const tokens = dollarTokens(part);
      let at = 0;
      for (;;) {
        const term = base(tokens, at);
        if (!term) return false;
        if (term.end === tokens.length) return true;
        if (!isMark(tokens[term.end])) return false;
        at = term.end + 1;
      }
    })
  );
}

// The first value in a column and the right operand of a ratio occupy
// the same position. Look for an equation at that exact term boundary.
function barRole(tokens, at) {
  if (tokens[at]?.value !== "|") return;
  let i = at + 1;
  while (
    i < tokens.length &&
    (isName(tokens[i]) ||
      isNumber(tokens[i]) ||
      tokens[i].value === "-" ||
      tokens[i].value === "_")
  )
    i++;
  if (i === at + 1 || ![":", "："].includes(tokens[i]?.value)) return;
  // A leading field comparison such as "=5" has no left operand.
  // An equivalence or quantifier after the colon can introduce a
  // definition. In all cases read the right side before accepting it.
  const start = i + 1;
  const lead = tokens[start];
  if (lead && !/^[=<>]+$/u.test(lead.value) && definition(tokens, start))
    return { kind: "definition", right: start + 1 };
  const value = base(tokens, start);
  if (value && definition(tokens, value.end))
    return { kind: "definition", right: value.end + 1 };
  if (
    value &&
    tokens[value.end]?.value === "|" &&
    !tokens[at + 1].space &&
    !tokens[value.end].space &&
    i === at + 2
  ) {
    const end = decoratedEnd(tokens, value.end + 1);
    if (definition(tokens, end)) return { kind: "norm", right: end + 1 };
  }
  return { kind: "column" };
}

// A single, nonrecursive walk over complete terms. A sentence stop can
// introduce an annotation only after an established expression.
function expression(tokens) {
  let at = 0,
    terms = 0,
    operators = 0,
    formal = false,
    implicit = false,
    needed = true;
  let last = 0,
    relationSeen = false,
    equated = false;
  let bar = false,
    firstOperator;
  if (tokens[0]?.value === "!" && tokens[1]) {
    formal = true;
    at++;
  }
  while (at < tokens.length) {
    const t = tokens[at];
    if (t.value === "|") {
      const role = barRole(tokens, at);
      if (role?.kind === "column") break;
      if (role) {
        relationSeen = true;
        equated = true;
        needed = true;
        at = role.right;
        operators++;
        continue;
      }
      if (bar) {
        bar = false;
        at = decoratedEnd(tokens, at + 1);
        last = at;
        needed = false;
        continue;
      }
      if (needed || !t.space || !tokens[at + 1]?.space) {
        bar = true;
        at++;
        formal = true;
        continue;
      }
    }
    if (!needed && (isMark(t) || isEquation(t))) {
      if (isEquation(t)) {
        formal = true;
        equated = true;
      }
      firstOperator ??= t.value;
      operators++;
      needed = true;
      at++;
      continue;
    }
    const term = base(tokens, at);
    if (!term) break;
    if (!needed) implicit = true;
    if (
      operators > 0 &&
      firstOperator !== "/" &&
      post.has(tokens[term.end - 1].value) &&
      isMark(tokens[term.end])
    )
      formal = true;
    if (term.formal) formal = true;
    terms++;
    at = term.end;
    if (!bar) last = at;
    needed = false;
    if (
      tokens[at - 1].value === "!" &&
      isName(tokens[at]) &&
      tokens[at].space
    ) {
      const rhs = base(tokens, at + 1);
      const arithmetic = formal || (operators > 0 && firstOperator !== "/");
      if (rhs && isNumber(tokens[rhs.atom]) && arithmetic) formal = true;
      else break;
    }
  }
  if (
    !terms ||
    needed ||
    bar ||
    (tokens[at]?.kind === "group" && !tokens[at].valid)
  )
    return { end: last, kind: "partial" };
  if (relationSeen) return { end: last, kind: "relation" };
  if (equated) return { end: last, kind: "expression", equated: true };
  if (formal) return { end: at, kind: "expression" };
  if (operators) return { end: at, kind: "operation" };
  if (implicit) return { end: at, kind: "product" };
  return { end: at, kind: "atom" };
}

// The right amount must be a whole token. An argument in an equation
// or a subscript is not a new monetary endpoint.
function lastAmount(tokens) {
  const last = tokens.length - 1;
  if (!isNumber(tokens[last])) return;
  let at = last;
  if (signs.has(tokens[last - 1]?.value)) at--;
  if (at <= 0) return;
  const label = tokens[at - 1];
  if ([":", "："].includes(label.value)) return at;
  if (!tokens[at].space) return;
  if (stops.has(label.value)) {
    // A number following a reference inside an equation can be its
    // annotation. A separate amount starts a new clause.
    for (let i = at - 2; i > 0 && !stops.has(tokens[i].value); i--) {
      if (isEquation(tokens[i])) return;
    }
    return at;
  }
  if (!isName(label)) return;
  if (isEquation(tokens[at - 2])) return;
  return at;
}

// When the first token could be an attached unit, a later price can
// borrow a closing dollar. A denominator can carry a unit exponent.
// A call, relation or operation after it establishes a different reading.
function unitEnd(tokens, at) {
  if (!isName(tokens[at])) return;
  let end = at + 1;
  if (tokens[end]?.value === "^") {
    let power = end + 1;
    if (signs.has(tokens[power]?.value)) power++;
    const t = tokens[power];
    if (!isNumber(t) && !(t?.kind === "group" && t.valid)) return;
    end = t.next;
  }
  return end;
}
function unit(tokens) {
  let end = unitEnd(tokens, 0);
  if (!end) return;
  if (
    tokens[end]?.value === "/" &&
    !tokens[end].space &&
    !tokens[end + 1]?.space
  ) {
    end = unitEnd(tokens, end + 1);
    if (!end) return;
  }
  const next = tokens[end];
  if (
    !next ||
    next.kind === "group" ||
    next.kind === "command" ||
    (isMark(next) && next.value !== "|")
  )
    return;
  return end;
}

// Price grammar. Partition columns after a complete amount, rate or
// note. Do not treat arithmetic embedded in an annotation as an
// operation on the price itself.
function price(tokens) {
  const right = lastAmount(tokens);
  const first = signs.has(tokens[0]?.value) ? 1 : 0;
  if (!isNumber(tokens[first])) {
    const end = unit(tokens);
    return end && right > end ? { kind: "unit", end, right } : { kind: "none" };
  }
  let end = first + 1;
  if (isName(tokens[end]) && !tokens[end].space)
    end = unitEnd(tokens, end) ?? end + 1;
  let rate = false;
  if (tokens[end]?.value === "/") {
    const denominator = unitEnd(tokens, end + 1);
    if (denominator) {
      end = denominator;
      rate = true;
    }
  }
  let at = end,
    qualified = rate;
  if (tokens[at]?.value === "!" && signs.has(tokens[at + 1]?.value)) at++;
  const charge = signs.has(tokens[at]?.value);
  if (charge) at++;
  while (at < tokens.length) {
    const t = tokens[at];
    if (t.value === "|") {
      if (barRole(tokens, at)?.kind === "column")
        return { kind: "column", end, right };
      break;
    }
    if (t.kind === "group") {
      if (!t.space || (charge && t.valid)) return { kind: "none" };
      qualified = true;
      at = t.next;
      continue;
    }
    if (stops.has(t.value) && tokens[at + 1]?.space) {
      // A reference number in a mathematical annotation is not an
      // independent amount. A standalone amount after a rate is valid.
      const reference =
        right > at &&
        stops.has(tokens[right - 1].value) &&
        charge &&
        !qualified;
      return {
        kind: rate ? "rate" : "price",
        end,
        right: right > at && !reference ? right : undefined,
        stop: at,
        qualified,
      };
    }
    if (t.value === "%" || t.value === "\\$") qualified = true;
    if (!(
      isName(t) ||
      isNumber(t) ||
      t.kind === "quantity" ||
      ["%", ",", "&", "\\$"].includes(t.value)
    ))
      break;
    at++;
  }
  return { kind: "none", end };
}

// Give an explicit mathematical construction priority over an apparent
// price. An operator or a column separator alone does not qualify.
function classify(tokens, math, money, opens) {
  const t = tokens[0];
  if (!t) return;
  const signed = signs.has(t.value) ? 1 : 0;
  const numeric = isNumber(tokens[signed]);
  // The remaining order is significant. Independent mathematical
  // relations win over a field prefix. Verified prices with two
  // endpoints are excluded. Incomplete alternatives cannot preempt
  // a complete formula on the other side of a shared dollar.
  if (math.kind === "relation" || math.equated) return "certain";
  if (money.kind === "unit") return "unit";
  if (money.kind === "column") return money.right ? undefined : "tentative";
  if (numeric) {
    const cue = tokens[signed + 1];
    const op = isName(cue) && !cue.space ? tokens[signed + 2] : cue;
    const looks =
      isMark(op) ||
      op?.kind === "group" ||
      op?.kind === "command" ||
      post.has(op?.value);
    if (!looks) return;
    if (cue?.value === "|")
      return math.kind === "partial" ? "tentative" : "certain";
    if (
      math.kind === "expression" &&
      (!money.qualified || (!money.right && !opens))
    )
      return "certain";
    if (money.right) return;
    if (math.kind === "partial") return opens ? "tentative" : undefined;
    if (money.stop !== undefined && opens) {
      const tail = tokens.at(-1);
      if (
        isMark(tail) ||
        close.has(tail.value) ||
        (tail.kind === "mark" && !/^[\p{Pe}\p{Pf}]$/u.test(tail.value))
      )
        return "tentative";
      return "possible";
    }
    if (math.kind !== "operation" && math.kind !== "product") return;
    if (tokens[math.end - 1]?.value === "\\$") return;
  }
  if (math.kind === "partial") return "tentative";
  if (math.kind === "atom" && math.end < tokens.length) return "possible";
  if (math.kind === "product" && math.end < tokens.length) return "possible";
  return "certain";
}

export function readDollarPair(body, opens, bracketed) {
  const reversed =
    interval(body) ||
    (body.startsWith("|") && body.endsWith("|") && interval(body.slice(1, -1)));
  if (bracketed && !reversed) return { kind: undefined };
  return readDollarTokens(dollarTokens(body), opens, reversed);
}

export function readDollarTokens(tokens, opens, reversed = false) {
  const math = reversed
    ? { kind: "interval", end: tokens.length }
    : expression(tokens);
  const money = price(tokens);
  const kind = reversed ? "certain" : classify(tokens, math, money, opens);
  // Both walks return exclusive token ends. Convert to source offsets
  // only after arbitration. An unfinished term never points past EOF.
  const position = (at) =>
    at === undefined ? undefined : (tokens[at - 1]?.end ?? 0);
  return {
    kind,
    math: { kind: math.kind, end: position(math.end) },
    money: {
      kind: money.kind,
      end: position(money.end),
      right: tokens[money.right]?.start,
    },
    count: tokens.length,
  };
}

export function expressionEvidence(body, _before, _after, opens, bracketed) {
  const { kind } = readDollarPair(body, opens, bracketed);
  if (!kind) return;
  return {
    strong: kind === "certain",
    credible: kind === "certain" || kind === "possible",
    independent: kind !== "tentative",
  };
}
