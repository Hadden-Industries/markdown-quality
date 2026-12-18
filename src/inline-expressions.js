// SPDX-License-Identifier: AGPL-3.0-only
// One adjacent dollar pair. Evidence is derived from source tokens. The
// caller owns Markdown scopes, editable line endings and interval selection.
import { numberedReferenceAbbreviations } from "./sentence-policy.js";
import {
  amountScale,
  deriveDollarRoles,
  handoffAt,
  isChargeFrame,
  terminalAmount,
  resultCaption,
  signs,
} from "./dollar-ownership.js";
import { amountAtom, completeMathCore } from "./expression-islands.js";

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
  ["⌊", "⌋"],
  ["⌈", "⌉"],
  ["⟨", "⟩"],
  ["⟦", "⟧"],
  ["〈", "〉"],
  ["（", "）"],
  ["［", "］"],
  ["｛", "｝"],
]);
const unary = new Set(["+", "-", "−", "±", "¬", "∃", "∀", "∄"]);
const post = new Set(["!", "′", "'", "°"]);
const stops = new Set([".", "!", "?", "...", "…"]);
const periodOrEmphaticStop = /^[.!?。！？]+$/u;
const measurementUnit =
  /^(?:[µμmckMG]?(?:m|s|g|L|l|ℓ|Hz|W|Pa)|h|hr|hrs|min|d|ft|in|mi|yd|lb|oz)$/u;
const electricalUnit = /^(?:[µμmckMG]?(?:A|V|Ω|F|H|S))$/u;
const textualRateUnit = /^(?:day|week|month|year|hour)s?$/iu;
const namedApplication =
  /^(?:(?:a|arc)?(?:sin|cos|tan|cot|sec|csc)h?|ln|log|exp|sqrt)$/iu;
const numberedReferenceLabels = new Set([
  "Case",
  "Chapter",
  "Corollary",
  "Definition",
  "Equation",
  "Example",
  "Exercise",
  "Figure",
  "Lemma",
  "Proposition",
  "Reference",
  "Section",
  "Step",
  "Table",
  "Theorem",
]);
const equations =
  /^(?:=+|<=>|=>|[≡≔≕∈∉⊂⊆⊃⊇\u2190-\u21ff\u27f0-\u27ff\u2900-\u297f])$/u;
function read(re, text, i) {
  re.lastIndex = i;
  return re.test(text) ? re.lastIndex : i;
}

// Each page stores source offsets and one link per token. While a
// delimiter is open its link points to the enclosing opener. Once
// closed it jumps past the group. Unmatched delimiters remain marks.
// The cache bounds the number of retained objects and source slices.
const pageSize = 2048;
const types = ["mark", "number", "name", "command", "quantity", "group"];
const gapFlag = 8,
  validFlag = 16,
  escapeFlag = 32,
  mathFlag = 64,
  arithmeticFlag = 128;
// A token index fits below the high bit because every token consumes source.
const symbolicGroupFlag = 0x80000000;
const groupEndMask = 0x7fffffff;
class TokenTable {
  constructor(source) {
    this.source = source;
    this.pages = [];
    this.cache = [];
    this.length = 0;
  }
  append(start, end, kind, space, escaped, parent) {
    const i = this.length++;
    const slot = i % pageSize;
    if (!slot) {
      const size = Math.min(pageSize, this.source.length - i);
      this.pages.push({
        positions: new Uint32Array(3 * size),
        tags: new Uint8Array(size),
      });
    }
    const p = this.pages[this.pages.length - 1];
    p.positions[3 * slot] = start;
    p.positions[3 * slot + 1] = end;
    p.positions[3 * slot + 2] = parent + 1;
    p.tags[slot] =
      types.indexOf(kind) | (space ? gapFlag : 0) | (escaped ? escapeFlag : 0);
    return i;
  }
  join(open, { valid, math, arithmetic, symbolic }) {
    const p = this.pages[Math.floor(open / pageSize)];
    const slot = open % pageSize;
    const link = slot * 3 + 2;
    const previous = p.positions[link] - 1;
    p.positions[link] = this.length + (symbolic ? symbolicGroupFlag : 0);
    p.tags[slot] =
      types.indexOf("group") |
      (p.tags[slot] & gapFlag) |
      (valid ? validFlag : 0) |
      (math ? mathFlag : 0) |
      (arithmetic ? arithmeticFlag : 0);
    this.cache[open % 32] = undefined;
    return previous;
  }
  get(index) {
    if (!(index >= 0 && index < this.length)) return;
    const slot = index % 32;
    const recent = this.cache[slot];
    if (recent?.index === index) return recent;
    const p = this.pages[Math.floor(index / pageSize)];
    const j = index % pageSize,
      flags = p.tags[j],
      kind = types[flags & 7];
    const start = p.positions[j * 3],
      end = p.positions[j * 3 + 1],
      link = p.positions[j * 3 + 2];
    const token = {
      index,
      start,
      end,
      kind,
      space: Boolean(flags & gapFlag),
      valid: Boolean(flags & validFlag),
      mathematical: Boolean(flags & mathFlag),
      arithmetic: Boolean(flags & arithmeticFlag),
      symbolicGroup: Boolean(link & symbolicGroupFlag),
      value: this.source.slice(
        start + Number(Boolean(flags & escapeFlag)),
        end,
      ),
      next: kind === "group" ? link & groupEndMask : index + 1,
    };
    this.cache[slot] = token;
    return token;
  }
  *entries() {
    for (let i = 0; i < this.length; i++) yield [i, this.get(i)];
  }
  *[Symbol.iterator]() {
    for (let i = 0; i < this.length; i++) yield this.get(i);
  }
}

// Forward offsets never move backwards. Resolve nested group extents here
// so both readers can skip a whole group in one step, without recursion.
export function dollarTokens(text) {
  const tokens = new TokenTable(text);
  let at = 0,
    open = -1;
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
    if (kind === "mark" && text.startsWith("...", start)) end = start + 3;
    let value = text.slice(start, end);
    if (kind === "command" && /^\\[|+*/-]$/u.test(value)) {
      kind = "mark";
      value = value.slice(1);
    }
    const index = tokens.append(
      start,
      end,
      kind,
      start !== at,
      end - start !== value.length,
      open,
    );
    if (close.has(value)) open = index;
    else if (open >= 0 && isClosure(tokens.get(open).value, value)) {
      open = tokens.join(open, groupInfo(tokens, open, index));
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
function proseHyphen(tokens, at) {
  const t = tokens.get(at);
  if (!t) return false;
  return (
    t.value === "-" &&
    !t.space &&
    isName(tokens.get(at - 1)) &&
    isName(tokens.get(at + 1)) &&
    !tokens.get(at + 1).space &&
    // A numeric coefficient attached to the left name supplies
    // subtraction evidence that a prose compound lacks.
    !(isNumber(tokens.get(at - 2)) && !tokens.get(at - 1).space) &&
    !(variable(tokens.get(at - 1)) && variable(tokens.get(at + 1)))
  );
}
function variable(t) {
  return isName(t) && /^\p{L}\p{M}*$/u.test(t.value);
}
function variableFactor(t) {
  return isName(t) && /^\p{L}\p{M}*[₀-₉]*$/u.test(t.value);
}
function plainAtom(t) {
  return t && (t.kind === "group" ? t.valid : t.kind !== "mark" || isSymbol(t));
}
function isClosure(left, right) {
  return (
    close.get(left) === right ||
    (left === "[" && right === ")") ||
    (left === "(" && right === "]")
  );
}

// Process each immediate child with the same expression reader used at
// top level. Completed children jump over their contents, so nested
// delimiters do not require recursion or repeated scans of a suffix.
function groupInfo(tokens, open, end) {
  const first = tokens.get(open),
    last = tokens.get(end);
  if (
    first.value === "{" &&
    /^\\(?:text(?:rm|sf|it|bf|tt)?|mbox|operatorname)$/u.test(
      tokens.get(open - 1)?.value ?? "",
    )
  )
    return { valid: true, math: true };
  const mixed = close.get(first.value) !== last.value;
  // Inside a half-open numeric interval, one compact comma can also
  // separate the two endpoints. Decimal commas use a semicolon.
  const compactInterval =
    end === open + 2 && /^\p{Nd}+,\p{Nd}+$/u.test(tokens.get(open + 1).value);
  const result = expression(tokens, open + 1, end);
  if (
    result.kind === "partial" ||
    result.end !== end ||
    (mixed && result.separators !== 1 && !compactInterval)
  )
    return { valid: false, math: false };
  return {
    valid: true,
    math: result.explicit,
    arithmetic: result.operators > 0 || result.compound,
    symbolic: result.symbolic || result.symbolicGroup,
  };
}

function decoratedEnd(tokens, at) {
  let power = false;
  while (at < tokens.length) {
    const t = tokens.get(at);
    if (post.has(t.value)) {
      at++;
      continue;
    }
    if (!["^", "_"].includes(t.value)) break;
    let exponent = at + 1;
    if (signs.has(tokens.get(exponent)?.value)) exponent++;
    if (!plainAtom(tokens.get(exponent))) break;
    power = true;
    at = tokens.get(exponent).next;
  }
  return { end: at, power };
}

function base(tokens, start) {
  let at = start;
  while (
    unary.has(tokens.get(at)?.value) ||
    (tokens.get(at)?.value === "{" && tokens.get(at).next === at + 2)
  )
    at = tokens.get(at).next;
  const t = tokens.get(at);
  if (!plainAtom(t)) return;
  let end = t.next;
  let powered = false,
    coefficient = false,
    postfixed = false,
    compound = t.arithmetic,
    symbolic = variableFactor(t),
    symbolicGroup = t.symbolicGroup,
    scaled = false,
    explicit = t.mathematical || t.kind === "command";
  let formal =
    t.kind === "group" ||
    t.kind === "command" ||
    t.kind === "quantity" ||
    isSymbol(t) ||
    tokens.get(start).value === "±" ||
    tokens.get(start).value === "{";
  for (;;) {
    const decorated = decoratedEnd(tokens, end);
    if (decorated.power) {
      powered = true;
      formal = true;
      explicit = true;
    }
    if (decorated.end > end && post.has(tokens.get(decorated.end - 1).value))
      postfixed = true;
    end = decorated.end;
    const v = tokens.get(end);
    if (!v) break;
    if (
      (v.kind === "group" && v.valid) ||
      (v.kind === "command" && !isEquation(v))
    ) {
      formal = true;
      compound ||= v.arithmetic;
      symbolicGroup ||= v.symbolicGroup;
      if (v.mathematical || v.kind === "command") explicit = true;
      end = v.next;
      continue;
    }
    if (
      isName(v) &&
      !v.space &&
      (isNumber(tokens.get(end - 1)) || tokens.get(end - 1).kind === "quantity")
    ) {
      // A suffix is ambiguous on its own. A following word can
      // complete a measurement phrase, while a script or the end
      // of the factor supports an implicit symbolic product.
      const following = tokens.get(v.next);
      coefficient = !(
        following?.space &&
        isName(following) &&
        !variable(following)
      );
      symbolic ||= coefficient && !measurementUnit.test(v.value);
      scaled ||= amountScale.test(v.value);
      // A quantity with a unit alone is still a valid price note.
      // An actual product or postfix can independently supply evidence.
      if (coefficient) explicit = true;
      end = v.next;
      continue;
    }
    break;
  }
  return {
    atom: at,
    end,
    formal,
    explicit,
    powered,
    coefficient,
    postfixed,
    compound,
    symbolic,
    symbolicGroup,
    scaled,
  };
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
  return Boolean(isEquation(tokens.get(at)) && base(tokens, at + 1));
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
        if (!isMark(tokens.get(term.end))) return false;
        at = term.end + 1;
      }
    })
  );
}

// The first value in a column and the right operand of a ratio occupy
// the same position. Look for an equation at that exact term boundary.
function barRole(tokens, at) {
  if (tokens.get(at)?.value !== "|") return;
  let i = at + 1;
  while (
    i < tokens.length &&
    (isName(tokens.get(i)) ||
      isNumber(tokens.get(i)) ||
      tokens.get(i).value === "-" ||
      tokens.get(i).value === "_")
  )
    i++;
  if (i === at + 1 || ![":", "："].includes(tokens.get(i)?.value)) return;
  // A leading field comparison such as "=5" has no left operand.
  // An equivalence or quantifier after the colon can introduce a
  // definition. In all cases read the right side before accepting it.
  const start = i + 1;
  const lead = tokens.get(start);
  if (
    lead &&
    (!/^[=<>]+$/u.test(lead.value) || lead.value === "<=>") &&
    definition(tokens, start)
  )
    return { kind: "definition", right: start + 1 };
  const value = base(tokens, start);
  let scopedBinder = false;
  if (
    value &&
    isNumber(tokens.get(signs.has(tokens.get(0)?.value) ? 1 : 0)) &&
    /^[∈∉⊂⊆⊃⊇]$/u.test(tokens.get(value.end)?.value ?? "")
  ) {
    // A field value cannot establish a relation across the amount.
    // A local binder or a completed evaluation bar supplies its own host.
    const binder = tokens.get(at + 1);
    const bound =
      i === at + 2 &&
      variable(binder) &&
      binder.value === tokens.get(value.atom).value;
    const member = base(tokens, value.end + 1);
    const closing = tokens.get(member?.end);
    const tail = closing?.value === "|" && decoratedEnd(tokens, closing.next);
    if (!(tail && (tail.power || definition(tokens, tail.end)))) {
      if (!bound) return { kind: "column" };
      scopedBinder = true;
    }
  }
  if (value && definition(tokens, value.end))
    return { kind: "definition", right: value.end + 1, scopedBinder };
  if (
    value &&
    tokens.get(value.end)?.value === "|" &&
    !tokens.get(at + 1).space &&
    !tokens.get(value.end).space &&
    i === at + 2
  ) {
    const { end } = decoratedEnd(tokens, value.end + 1);
    if (definition(tokens, end)) return { kind: "norm", right: end + 1 };
  }
  return { kind: "column" };
}

// A single, nonrecursive walk over complete terms. A sentence stop can
// introduce an annotation only after an established expression.
function expression(tokens, start = 0, limit = tokens.length) {
  let separators = 0,
    explicit = false,
    infixWidth = 0;
  let at = start,
    terms = 0,
    operators = 0,
    formal = false,
    implicit = false,
    needed = true;
  // Only the top-level walk records which factors it can independently explain.
  const ownership =
    start === 0 && limit === tokens.length ? new Uint8Array(limit) : null;
  let qualifiedOperand = false;
  let poweredOperand = false;
  let last = start,
    relationSeen = false,
    equated = false;
  let leadingPower = false,
    compound = false,
    symbolic = false,
    symbolicGroup = false,
    symbolicMultiplier = false,
    fractional = false,
    algebraic = false,
    bars = 0,
    firstOperator;
  if (tokens.get(start)?.value === "!" && start + 1 < limit) {
    formal = true;
    at++;
  }
  while (at < limit) {
    const t = tokens.get(at);
    if (
      !needed &&
      ((start > 0 && [",", ";", ":"].includes(t.value)) ||
        ((formal || operators > 0) && [",", ";"].includes(t.value)))
    ) {
      if (start === 0 && at + 1 === limit) {
        last = ++at;
        break;
      }
      separators++;
      needed = true;
      at++;
      continue;
    }
    if (
      needed &&
      operators &&
      ["...", "…"].includes(t.value) &&
      isMark(tokens.get(at + 1))
    ) {
      needed = false;
      last = ++at;
      formal = true;
      continue;
    }
    if (t.value === "|") {
      const role = !bars ? barRole(tokens, at) : undefined;
      if (start === 0 && role?.kind === "column") break;
      if (role && role.kind !== "column") {
        relationSeen = true;
        explicit = true;
        equated = true;
        needed = true;
        at = role.right;
        operators++;
        continue;
      }
      if (bars && !needed) {
        bars--;
        explicit = true;
        at = decoratedEnd(tokens, at + 1).end;
        if (!bars) last = at;
        needed = false;
        continue;
      }
      // A script on an evaluation bar qualifies the previous term.
      if (!bars && !needed) {
        const script = decoratedEnd(tokens, at + 1);
        if (script.power) {
          explicit = true;
          formal = true;
          last = at = script.end;
          continue;
        }
      }
      if (needed || !t.space || !tokens.get(at + 1)?.space) {
        // Consecutive opening bars can wrap a second norm. Only
        // the outermost one can also be a binary separator.
        // Give a complete norm the first claim. A run between two
        // terms can be a binary operator only if no closing run
        // appeared by the end of the scope.
        if (!bars)
          infixWidth = needed
            ? 0
            : tokens.get(at + 1)?.value === "|" && !tokens.get(at + 1).space
              ? 2
              : 1;
        bars++;
        needed = true;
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
      const hyphenated = proseHyphen(tokens, at);
      if (!hyphenated) {
        explicit = true;
        firstOperator ??= t.value;
        operators++;
      }
      needed = true;
      at++;
      continue;
    }
    const term = base(tokens, at);
    if (!term) break;
    if (!needed) implicit = true;
    if (!terms && term.powered) leadingPower = true;
    if (!terms && term.coefficient) symbolicMultiplier = term.symbolic;
    const atom = tokens.get(term.atom);
    const factor = term.coefficient || isNumber(atom) || variable(atom);
    if (ownership) {
      poweredOperand ||= term.powered;
      const predecessor = tokens.get(at - 1);
      const argument = tokens.get(term.end);
      const application =
        isName(atom) &&
        term.end === term.atom + 1 &&
        argument?.space &&
        isMark(predecessor) &&
        (variableFactor(argument) ||
          (namedApplication.test(atom.value) &&
            (isNumber(argument) || argument.kind === "quantity")));
      if (
        application ||
        (isName(atom) && term.powered && variableFactor(atom))
      ) {
        ownership[term.atom] = 1;
        qualifiedOperand = true;
      }
      for (let owned = term.atom; owned < term.end;) {
        const part = tokens.get(owned);
        if (part.kind === "group" && part.valid && part.mathematical)
          ownership[owned] = 2;
        owned = part.next;
      }
    }
    const factorial =
      term.postfixed &&
      factor &&
      ((operators > 0 && firstOperator !== "/") ||
        (term.coefficient && isMark(tokens.get(term.end))));
    if (
      factorial ||
      (term.coefficient &&
        (term.powered || (atom.kind === "quantity" && !implicit)))
    )
      algebraic = true;
    if (
      term.coefficient &&
      atom.kind === "quantity" &&
      (!implicit || (isName(tokens.get(at - 1)) && isMark(tokens.get(at - 2))))
    )
      fractional = true;
    if (term.formal || algebraic) formal = true;
    if (term.explicit || factorial) explicit = true;
    compound ||= term.compound;
    symbolic ||= term.symbolic;
    symbolicGroup ||= term.symbolicGroup;
    terms++;
    at = term.end;
    if (!bars) last = at;
    needed = false;
    if (
      start === 0 &&
      tokens.get(at - 1).value === "!" &&
      isName(tokens.get(at)) &&
      tokens.get(at).space
    ) {
      // Two complete postfix factors have a mathematical reading even
      // with no intervening operator. A bare word after a bang does not.
      if (
        variableFactor(tokens.get(at)) &&
        tokens.get(at + 1)?.value === "!" &&
        (at + 2 === limit ||
          isMark(tokens.get(at + 2)) ||
          isEquation(tokens.get(at + 2)))
      ) {
        formal = true;
        algebraic = true;
        continue;
      }
      const rhs = base(tokens, at + 1);
      // A word between a completed factorial and an operand must
      // itself have an infix role. An imperative can also take a number.
      const arithmetic = /^(?:mod(?:ulo)?|div|rem)$/iu.test(
        tokens.get(at).value,
      );
      const relation = tokens.get(rhs?.end);
      const conclusion = relation && base(tokens, rhs.end + 1);
      const value = tokens.get(conclusion?.atom);
      const callArgument = tokens.get((conclusion?.atom ?? -2) + 1);
      const continuingEquation =
        rhs &&
        (isEquation(relation) || /^[≈≠]$/u.test(relation?.value ?? "")) &&
        (isNumber(value) ||
          variableFactor(value) ||
          value?.kind === "group" ||
          value?.kind === "command" ||
          (namedApplication.test(value?.value ?? "") &&
            (variableFactor(callArgument) ||
              isNumber(callArgument) ||
              (callArgument?.kind === "group" &&
                callArgument.valid &&
                callArgument.next <= conclusion.end)))) &&
        ((operators > 0 &&
          variableFactor(atom) &&
          (variableFactor(tokens.get(at)) ||
            namedApplication.test(tokens.get(at).value))) ||
          (term.coefficient &&
            rhs.coefficient &&
            (variableFactor(tokens.get(at)) ||
              namedApplication.test(tokens.get(at).value) ||
              (term.symbolic &&
                !term.scaled &&
                rhs.symbolic &&
                /^\p{Ll}/u.test(tokens.get(at).value))))) &&
        isNumber(tokens.get(rhs.atom));
      if (
        (rhs && isNumber(tokens.get(rhs.atom)) && arithmetic) ||
        continuingEquation
      ) {
        formal = true;
        algebraic = true;
      } else break;
    }
  }
  if (
    bars &&
    bars === infixWidth &&
    !needed &&
    (at === limit || stops.has(tokens.get(at)?.value))
  ) {
    last = at;
    bars = 0;
    operators++;
    explicit = true;
  }
  if (
    !terms ||
    needed ||
    bars ||
    (tokens.get(at)?.kind === "group" && !tokens.get(at).valid)
  )
    return { end: last, kind: "partial" };
  const kind = relationSeen
    ? "relation"
    : equated || formal
      ? "expression"
      : operators
        ? "operation"
        : implicit
          ? "product"
          : "atom";
  return {
    end: last,
    kind,
    separators,
    explicit,
    equated,
    algebraic,
    leadingPower,
    fractional,
    operators,
    compound,
    symbolic,
    symbolicGroup,
    symbolicMultiplier,
    firstOperator,
    ownership,
    qualifiedOperand,
    poweredOperand,
  };
}

// The right amount must be a whole token. An argument in an equation
// or a subscript is not a new monetary endpoint.
function lastAmount(tokens, column = false) {
  const last = tokens.length - 1;
  if (!isNumber(tokens.get(last))) return;
  let at = last;
  if (signs.has(tokens.get(last - 1)?.value)) at--;
  if (at <= 0) return;
  const label = tokens.get(at - 1);
  if ([":", "："].includes(label.value)) return at;
  if (close.has(label.value) && label.space) return at;
  if (!tokens.get(at).space) return;
  if (stops.has(label.value)) {
    if (column) return at;
    if (column) return at;
    // A number following a reference inside an equation can be its
    // annotation. A separate amount starts a new clause.
    for (let i = at - 2; i > 0 && !stops.has(tokens.get(i).value); i--) {
      if (isEquation(tokens.get(i))) return;
    }
    return at;
  }
  if (!isName(label)) return;
  if (!column && isEquation(tokens.get(at - 2))) return;
  return at;
}

// When the first token could be an attached unit, a later price can
// borrow a closing dollar. A denominator can carry a unit exponent.
// A call, relation or operation after it establishes a different reading.
function unitEnd(tokens, at) {
  if (!isName(tokens.get(at))) return;
  let end = at + 1;
  if (tokens.get(end)?.value === "^") {
    let power = end + 1;
    if (signs.has(tokens.get(power)?.value)) power++;
    const t = tokens.get(power);
    if (!isNumber(t)) {
      if (t?.kind !== "group" || !t.valid) return;
      const exponent =
        power + 1 + Number(signs.has(tokens.get(power + 1)?.value));
      if (!isNumber(tokens.get(exponent))) return;
      const rational =
        tokens.get(exponent + 1)?.value === "/" &&
        isNumber(tokens.get(exponent + 2));
      if (exponent + (rational ? 4 : 2) !== t.next) return;
    }
    end = t.next;
  }
  return end;
}
function unit(tokens) {
  let end = unitEnd(tokens, 0);
  if (!end) return;
  if (
    tokens.get(end)?.value === "/" &&
    !tokens.get(end).space &&
    !tokens.get(end + 1)?.space
  ) {
    end = unitEnd(tokens, end + 1);
    if (!end) return;
  }
  const next = tokens.get(end);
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
// Read note items in their own scope. Each alternative or range
// endpoint must be a word phrase or a quantity with its own unit.
function noteItems(tokens, at, end) {
  let hasItem = false,
    substantive = false,
    alternative = false,
    measured = true,
    measurements = 0;
  while (at < end) {
    const t = tokens.get(at);
    if (isNumber(t)) {
      const unit = tokens.get(at + 1);
      const notation = ["°", "%"].includes(unit?.value);
      if (!isName(unit) && !notation) return;
      measured &&=
        !hasItem &&
        (notation ||
          measurementUnit.test(unit.value) ||
          electricalUnit.test(unit.value));
      if (measured) measurements++;
      substantive = true;
      hasItem = true;
      at += 2;
      const scale = tokens.get(at);
      if (
        at < end &&
        unit.value === "°" &&
        !scale.space &&
        /^[CF]$/u.test(scale.value)
      )
        at++;
      continue;
    }
    if (isName(t) && !(t.value === "or" && hasItem && substantive)) {
      measured = false;
      // A substantive price note may list a single-letter size after
      // its explicit alternative separator.
      if (!variable(t) || alternative) substantive = true;
      hasItem = true;
      at++;
      continue;
    }
    if (
      !hasItem ||
      !substantive ||
      !["|", "/", ",", "-", "−", "–", "or"].includes(t.value)
    )
      return;
    hasItem = false;
    substantive = false;
    alternative = t.value === "or";
    at++;
  }
  if (hasItem && substantive)
    return measured && measurements > 1 ? "measured" : "text";
}

function priceNote(tokens, at, afterAmount, afterCharge) {
  const opening = tokens.get(at);
  if (!["(", "（"].includes(opening.value)) return;
  if (!opening.space && !(afterAmount && opening.value === "（")) return;
  // A group immediately after a binary operator is the operand.
  if (afterCharge && signs.has(tokens.get(at - 1)?.value)) return;
  if (afterAmount) {
    const note = noteItems(tokens, at + 1, opening.next - 1);
    if (note) return note;
  }
  if (!opening.mathematical) return "text";
  // A unit in a textual note can precede a second explicit fee.
  // A call argument has no intervening unit description.
  const first = tokens.get(at + 1),
    second = tokens.get(at + 2);
  if (
    isName(first) &&
    !variable(first) &&
    isName(second) &&
    second.space &&
    signs.has(tokens.get(opening.next)?.value) &&
    tokens.get(opening.next + 1)?.value === "\\$"
  )
    return "text";
}

function itemizedRateEnd(tokens, start) {
  if (!/^[,;]$/u.test(tokens.get(start)?.value ?? "")) return;
  const count = tokens.get(start + 1);
  const multiplication = tokens.get(start + 2);
  const costCurrency = tokens.get(start + 3);
  const cost = tokens.get(start + 4);
  const equality = tokens.get(start + 5);
  const totalCurrency = tokens.get(start + 6);
  const total = tokens.get(start + 7);
  if (
    isNumber(count) &&
    /^[×*]$/u.test(multiplication?.value ?? "") &&
    costCurrency?.value === "\\$" &&
    isNumber(cost) &&
    equality?.value === "=" &&
    totalCurrency?.value === "\\$" &&
    isNumber(total) &&
    periodOrEmphaticStop.test(tokens.get(start + 8)?.value ?? "")
  )
    return start + 8;
}

function price(tokens) {
  const right = lastAmount(tokens);
  const first = signs.has(tokens.get(0)?.value) ? 1 : 0;
  if (!isNumber(tokens.get(first))) {
    const end = unit(tokens);
    return end && right > end ? { kind: "unit", end, right } : { kind: "none" };
  }
  let end = first + 1;
  if (isName(tokens.get(end)) && !tokens.get(end).space)
    end = unitEnd(tokens, end) ?? end + 1;
  let rate = false,
    rateUnit = false;
  if (tokens.get(end)?.value === "/") {
    const spaced = tokens.get(end).space || tokens.get(end + 1)?.space;
    const denominator =
      spaced && tokens.get(end + 2)?.value === "^"
        ? undefined
        : unitEnd(tokens, end + 1);
    if (denominator) {
      const spelling = tokens.get(end + 1).value;
      rateUnit =
        measurementUnit.test(spelling) || textualRateUnit.test(spelling);
      end = denominator;
      rate = true;
    }
  }
  let at = end,
    qualified = rate,
    measuredNote = false,
    amountNote,
    escapedCharge = false,
    chargeLabel = false,
    monetaryTotal = false;
  const itemized = rate ? itemizedRateEnd(tokens, at) : undefined;
  if (itemized !== undefined) {
    at = itemized;
    monetaryTotal = true;
    escapedCharge = true;
  }
  if (tokens.get(at)?.value === "!" && signs.has(tokens.get(at + 1)?.value))
    at++;
  const charge = signs.has(tokens.get(at)?.value);
  if (charge) at++;
  while (at < tokens.length) {
    const t = tokens.get(at);
    if (qualified && !charge && [",", ";"].includes(t.value))
      return { kind: "rate-break", end, right, rateUnit, rateHost: rate };
    if (t.value === "|") {
      const role = barRole(tokens, at);
      if (role?.kind === "column" || role?.scopedBinder)
        return {
          kind: "column",
          end,
          right: lastAmount(tokens, true),
          scopedBinder: role.scopedBinder,
          rateHost: rate,
          rateUnit,
        };
      break;
    }
    if (t.kind === "group") {
      const note = priceNote(tokens, at, at === end, charge);
      if (!note) return { kind: "none", end, escapedCharge };
      if (at === end) {
        amountNote = note;
        measuredNote = note === "measured";
      }
      qualified = true;
      at = t.next;
      continue;
    }
    if (
      signs.has(t.value) &&
      tokens.get(at + 1)?.value === "\\$" &&
      isNumber(tokens.get(at + 2))
    ) {
      qualified = true;
      escapedCharge = true;
      chargeLabel = false;
      at += 3;
      continue;
    }
    if (
      t.value === "=" &&
      chargeLabel &&
      tokens.get(at + 1)?.value === "\\$" &&
      isNumber(tokens.get(at + 2)) &&
      stops.has(tokens.get(at + 3)?.value)
    ) {
      monetaryTotal = true;
      at += 3;
      continue;
    }
    if (
      stops.has(t.value) ||
      (monetaryTotal && periodOrEmphaticStop.test(t.value))
    ) {
      const chargeStop = at;
      while (stops.has(tokens.get(at + 1)?.value)) at++;
      while (/^[\p{Pe}\p{Pf}"']$/u.test(tokens.get(at + 1)?.value ?? "")) at++;
      if (/^\p{Pd}$/u.test(tokens.get(at + 1)?.value ?? "")) at++;
      if (
        !tokens.get(at + 1)?.space &&
        !/^\p{Pd}$/u.test(tokens.get(at)?.value ?? "")
      ) {
        if (monetaryTotal)
          return {
            kind: "none",
            end,
            right,
            charge,
            escapedCharge,
            monetaryTotal,
            rateHost: rate,
            rateUnit,
            attachedChargeStop: chargeStop,
          };
        break;
      }
      // A reference number in a mathematical annotation is not an
      // independent amount. A standalone amount after a rate is valid.
      const reference =
        right > at &&
        stops.has(tokens.get(right - 1).value) &&
        charge &&
        !qualified;
      return {
        kind: rate ? "rate" : "price",
        end,
        right: right > at && !reference ? right : undefined,
        stop: at,
        charge,
        qualified,
        measuredNote,
        amountNote,
        rateHost: rate,
        rateUnit,
        escapedCharge,
        monetaryTotal,
      };
    }
    if (t.value === "\\$" && isNumber(tokens.get(at + 1))) {
      escapedCharge = true;
      chargeLabel = false;
    }
    if (charge && escapedCharge && isName(t) && t.space && !variableFactor(t))
      chargeLabel = true;
    if (
      t.value === "%" ||
      t.value === "\\$" ||
      (charge &&
        t.kind === "quantity" &&
        isName(tokens.get(at + 1)) &&
        (isName(tokens.get(at - 1)) ||
          tokens.get(at + 1).space ||
          (isName(tokens.get(at + 2)) && tokens.get(at + 2).space)))
    )
      qualified = true;
    if (!(
      proseHyphen(tokens, at) ||
      /^[\p{Pe}\p{Pf}]$/u.test(t.value) ||
      isName(t) ||
      isNumber(t) ||
      t.kind === "quantity" ||
      ["%", ",", "&", "\\$"].includes(t.value)
    ))
      break;
    at++;
  }
  return { kind: "none", end, escapedCharge };
}

// A competing opener can be consumed only after a completed term or a
// bounded annotation. In particular a rate followed by an unmatched
// closing bracket or a pending assignment cannot own the next opener.
function rightEdge(tokens, math) {
  if (math.kind === "partial") return false;
  if (math.end === tokens.length) return true;
  if (
    !stops.has(tokens.get(math.end)?.value) &&
    !stops.has(tokens.get(math.end - 1)?.value)
  )
    return false;
  const last = tokens.get(tokens.length - 1);
  return (
    last.kind !== "mark" ||
    post.has(last.value) ||
    /^[\p{Pe}\p{Pf}]$/u.test(last.value)
  );
}

// Price descriptions contain ordinary words and qualifiers. A word
// immediately applied to a variable or coefficient can be a function.
function monetaryProsePrefix(tokens, end, ownership) {
  let words = 0;
  for (let at = 0; at < end; at++) {
    const token = tokens.get(at);
    if (ownership?.[at] === 2) {
      at = token.next - 1;
      continue;
    }
    if (ownership?.[at] === 1) continue;
    if (
      token.kind === "command" &&
      tokens.get(at + 1)?.kind === "group" &&
      !tokens.get(at + 1).space
    ) {
      at = tokens.get(at + 1).next - 1;
      continue;
    }
    if (
      !isName(token) ||
      (variable(token) && !/\p{Script=Han}/u.test(token.value))
    )
      continue;
    const argument = tokens.get(at + 1);
    const coefficient = tokens.get(at + 2);
    const previous = tokens.get(at - 1);
    const knownCall = namedApplication.test(token.value);
    const application = knownCall;
    if (
      (argument?.kind === "group" &&
        argument.valid &&
        !argument.space &&
        (!isName(previous) ||
          (!words && variable(previous)) ||
          (knownCall && namedApplication.test(previous.value)))) ||
      (application &&
        (variable(argument) ||
          (isNumber(argument) && variable(coefficient) && !coefficient.space)))
    )
      continue;
    if (++words === 2) return true;
  }
  const qualifier = tokens.get(1);
  return (
    words === 1 &&
    qualifier?.kind === "group" &&
    !qualifier.mathematical &&
    qualifier.next === end
  );
}

// An attached stop in a later prose clause cannot be consumed by an
// earlier price. Read top-level tokens only, preserving grouped operands.
const capitalizedProse = /^\p{Lu}[\p{Ll}\p{M}]+$/u;

function fusedNoteProse(tokens, end) {
  const punctuation = tokens.get(end);
  const next = tokens.get(end + 1);
  return (
    (/^[!?]$/u.test(punctuation?.value ?? "") &&
      !punctuation.space &&
      next &&
      !next.space &&
      capitalizedProse.test(next.value)) ||
    laterProseStop(tokens, end)
  );
}

function laterProseStop(tokens, end) {
  let afterStop = false;
  for (let at = end; at < tokens.length;) {
    const token = tokens.get(at);
    if (token.kind === "group") {
      at = token.next;
      continue;
    }
    const next = tokens.get(at + 1);
    if (stops.has(token.value) && next?.space) afterStop = true;
    if (afterStop && /^[!?]$/u.test(next?.value ?? "") && !next.space) {
      const following = tokens.get(at + 2);
      if (
        capitalizedProse.test(token.value) &&
        !following?.space &&
        capitalizedProse.test(following?.value ?? "")
      )
        return true;
    }
    at++;
  }
  return false;
}

function formulaAnnotation(tokens, math) {
  const end = math.end;
  if (
    !["expression", "relation", "operation"].includes(math.kind) ||
    !math.explicit ||
    tokens.get(end)?.value !== "."
  )
    return;
  const number = tokens.get(tokens.length - 1);
  if (!isNumber(number) || !number.space) {
    // An attached argument disambiguates a reference to a mathematical
    // call from the opening of a separate instruction.
    for (let at = end + 1; at < tokens.length; at++) {
      const name = tokens.get(at);
      if (!isName(name) || !name.space) break;
      const argument = tokens.get(at + 1);
      if (
        at > end + 1 &&
        (variable(name) || namedApplication.test(name.value)) &&
        argument?.kind === "group" &&
        argument.valid &&
        !argument.space &&
        argument.next === tokens.length
      )
        return "call";
    }
    return;
  }
  const abbreviation = tokens.get(tokens.length - 2)?.value === ".";
  const stop = tokens.length - 1 - Number(abbreviation);
  if (stop <= end + 1) return;
  for (let at = end + 1; at < stop; at++) {
    const label = tokens.get(at);
    if (!label.space || !isName(label)) return;
  }
  const marker = tokens.get(stop - 1).value;
  if (abbreviation)
    return numberedReferenceAbbreviations.includes(marker)
      ? "abbreviated"
      : undefined;
  if (marker === "Equation") return "reference";
  if (numberedReferenceLabels.has(marker))
    return stop === end + 2 ? "reference" : "reference-phrase";
  if (stop === end + 2 && /^\p{Lu}/u.test(marker)) return "caption";
}

const amountContinuation =
  /^[^\S\r\n]+(?:each|extra|off|per|total|deposit|discount|credit|fee|today)\b/iu;

// Give an explicit mathematical construction priority over an apparent
// price. An operator or a column separator alone does not qualify.
function equationReference(tokens, annotation) {
  if (!["reference", "abbreviated"].includes(annotation)) return false;
  const marker = tokens.get(
    tokens.length - (annotation === "abbreviated" ? 3 : 2),
  );
  return marker?.value === "Eq" || marker?.value === "Equation";
}

function classify(tokens, math, money, opens, after, amountField) {
  const t = tokens.get(0);
  if (!t) return;
  const signed = signs.has(t.value) ? 1 : 0;
  const numeric = isNumber(tokens.get(signed));
  const annotation = numeric && formulaAnnotation(tokens, math);
  const monetaryPrefix = numeric && monetaryProsePrefix(tokens, math.end);
  const outerProse =
    numeric && monetaryProsePrefix(tokens, math.end, math.ownership);
  const equationNote = equationReference(tokens, annotation);
  const quotientFormula = equationNote && math.poweredOperand && math.symbolic;
  const establishedRate = money.rateHost && money.rateUnit;
  const labeledRate = amountField && money.rateHost;
  const resultReference =
    annotation === "caption" &&
    resultCaption.test(tokens.get(math.end + 1)?.value ?? "");
  const numberedRelation =
    math.equated &&
    ["reference", "reference-phrase", "abbreviated"].includes(annotation);
  const measuredPrice =
    money.measuredNote &&
    !math.symbolicMultiplier &&
    ((!resultReference && !["reference", "abbreviated"].includes(annotation)) ||
      amountContinuation.test(after));
  const completedPrice =
    (!numberedRelation || monetaryPrefix || money.escapedCharge) &&
    ((money.monetaryTotal && money.right) ||
      (money.escapedCharge &&
        !math.symbolicMultiplier &&
        (monetaryPrefix || (money.kind !== "none" && amountField))) ||
      (money.right &&
        (establishedRate || monetaryPrefix || measuredPrice) &&
        (measuredPrice ||
          (!quotientFormula && amountContinuation.test(after)))) ||
      (money.kind === "column" &&
        money.right &&
        (amountField || establishedRate)));
  const mathematicalHost =
    math.equated ||
    quotientFormula ||
    (math.qualifiedOperand && math.operators > 1) ||
    (math.compound && math.symbolicMultiplier) ||
    (math.symbolicGroup && (math.compound || math.operators > 0)) ||
    (math.symbolic && math.operators > Number(math.firstOperator === "/"));
  if (annotation && !completedPrice) {
    const numbered = annotation === "reference" || annotation === "abbreviated";
    const completeHost = mathematicalHost && (!outerProse || math.equated);
    if (completeHost || (numbered && math.compound && !monetaryPrefix)) {
      // An independently parsed right-hand formula outranks a possible
      // reference on a rate or a labeled field. A unit need not be named
      // in a vocabulary to leave the completed left interval eligible.
      if (
        opens &&
        (establishedRate ||
          labeledRate ||
          money.measuredNote ||
          (amountField && money.scopedBinder))
      )
        return "possible";
      return "certain";
    }
  }
  if (money.kind === "rate-break" && opens && math.end < tokens.length)
    return money.right ? undefined : "tentative";
  if (
    monetaryPrefix &&
    (laterProseStop(tokens, math.end) ||
      (stops.has(tokens.get(math.end)?.value) &&
        lastAmount(tokens) > math.end + 1))
  )
    return;
  if (
    annotation &&
    !monetaryPrefix &&
    !opens &&
    !completedPrice &&
    money.kind !== "column" &&
    !(money.qualified && money.right)
  )
    return "certain";
  if (annotation && completedPrice) return;
  // The remaining order is significant. Independent mathematical
  // relations win over a field prefix. Verified prices with two
  // endpoints are excluded. Incomplete alternatives cannot preempt
  // a complete formula on the other side of a shared dollar.

  if (money.kind === "column") {
    if (money.scopedBinder && math.end === tokens.length) return "certain";
    return money.right ? undefined : "tentative";
  }
  if (
    money.kind === "rate-break" &&
    !math.equated &&
    !(math.operators > 1 && math.end === tokens.length)
  )
    return money.right ? undefined : "tentative";
  if (numeric) {
    const cue = tokens.get(signed + 1);
    // A separated identifier needs an attached mathematical operation.
    // Later operators in ordinary prose cannot establish this cue.
    let next = signed + 1;
    if (isName(cue) && !cue.space) next++;
    while (
      variable(tokens.get(next)) ||
      (variableFactor(tokens.get(next)) &&
        (math.operators > 0 ||
          decoratedEnd(tokens, next + 1).power ||
          (math.end === tokens.length &&
            post.has(tokens.get(next + 1)?.value))))
    )
      next++;
    const op = tokens.get(next);
    const looks =
      isMark(op) ||
      op?.kind === "group" ||
      op?.kind === "command" ||
      post.has(op?.value);
    if (!looks || (proseHyphen(tokens, next) && !math.equated)) return;
    // A separated currency charge is positive evidence even when its
    // other end competes with a fresh expression. An established
    // equation or powered leading term retains its own operands.
    if (
      money.escapedCharge &&
      !math.equated &&
      !math.leadingPower &&
      !math.fractional
    ) {
      if (money.right) return;
      if (opens) return "tentative";
    }
    // Only the leading mathematical clause has been established.
    // Its unconsumed prose cannot beat a neighboring whole expression.
    if (
      opens &&
      math.end < tokens.length &&
      money.stop !== undefined &&
      !money.right &&
      !math.algebraic &&
      !math.equated
    )
      return rightEdge(tokens, math) ? "possible" : "tentative";
    if (opens && !rightEdge(tokens, math))
      return money.right ? undefined : "tentative";
    if (
      math.kind === "relation" ||
      math.equated ||
      ((math.algebraic || math.fractional) && math.kind !== "partial")
    )
      return "certain";
    if (cue?.value === "|")
      return math.kind === "partial" ? "tentative" : "certain";
    if (
      math.kind === "expression" &&
      (!money.qualified || (!money.right && !opens))
    )
      return "certain";
    if (money.right) return;
    if (math.kind === "partial") {
      // A delimited formula with an admitted cue can use notation
      // outside this reader. Failure to parse gives it no priority.
      return opens ||
        (money.kind === "none" && lastAmount(tokens) === undefined)
        ? "tentative"
        : undefined;
    }
    if (money.stop !== undefined && opens) {
      const tail = tokens.get(tokens.length - 1);
      if (
        isMark(tail) ||
        close.has(tail.value) ||
        (tail.kind === "mark" && !/^[\p{Pe}\p{Pf}]$/u.test(tail.value))
      )
        return "tentative";
      return "possible";
    }
    // An isolated delimited span with the required local cue can be
    // literal without complete notation support. Do not treat this as
    // affirmative evidence when two intervals share a mark.
    if (math.kind !== "operation" && math.kind !== "product")
      return money.kind === "none" ? "tentative" : undefined;
    if (tokens.get(math.end - 1)?.value === "\\$") return;
  }
  if (math.kind === "relation" || math.equated) return "certain";
  if (
    money.kind === "unit" &&
    !(
      math.end === tokens.length &&
      math.operators > 0 &&
      math.firstOperator !== "/"
    )
  )
    return "unit";
  if (math.kind === "partial") return "tentative";
  if (math.kind === "atom" && math.end < tokens.length) return "possible";
  if (math.kind === "product" && math.end < tokens.length) return "possible";
  return "certain";
}

export function readDollarPair(
  body,
  opens,
  bracketed,
  after = "",
  amountField = false,
) {
  const reversed = reversedInterval(body);
  if (bracketed && !reversed) return { kind: undefined };
  return readDollarTokens(
    dollarTokens(body),
    opens,
    reversed,
    after,
    amountField,
  );
}

function reversedInterval(body) {
  return (
    interval(body) ||
    (body.startsWith("|") && body.endsWith("|") && interval(body.slice(1, -1)))
  );
}

export function readDollarTokens(
  tokens,
  opens,
  reversed = false,
  after = "",
  amountField = false,
) {
  const { math, money } = pairTerms(tokens, reversed);
  const kind = reversed
    ? "certain"
    : classify(tokens, math, money, opens, after, amountField);
  // Both walks return exclusive token ends. Convert to source offsets
  // only after arbitration. An unfinished term never points past EOF.
  const position = (at) =>
    at === undefined ? undefined : (tokens.get(at - 1)?.end ?? 0);
  return {
    kind,
    math: { kind: math.kind, end: position(math.end) },
    money: {
      kind: money.kind,
      end: position(money.end),
      right: tokens.get(money.right)?.start,
    },
    count: tokens.length,
  };
}

function pairTerms(tokens, reversed) {
  return {
    math: reversed
      ? { kind: "interval", end: tokens.length }
      : expression(tokens),
    money: price(tokens),
  };
}

export function expressionEvidence(
  body,
  _before,
  after,
  opens,
  bracketed,
  amountField,
) {
  const { kind } = readDollarPair(body, opens, bracketed, after, amountField);
  return protectionEvidence(kind, opens, after);
}

function protectionEvidence(kind, opens, after) {
  if (
    !kind ||
    (kind === "tentative" && opens && /^[+−-][.,]?\p{Nd}/u.test(after))
  )
    return;
  return {
    strong: kind === "certain",
    credible: kind === "certain" || kind === "possible",
    independent: kind !== "tentative",
  };
}

// An unbound symbol at the end of a charge may be an operand. A short
// label inside a complete description belongs to that description.
function chargeDescription(tokens, start, end) {
  let descriptive = false;
  for (let at = start; at < end; at++) {
    const token = tokens.get(at);
    if (!isName(token)) return false;
    if (variableFactor(token)) {
      if (
        !descriptive ||
        at + 1 === end ||
        !isName(tokens.get(at + 1)) ||
        variableFactor(tokens.get(at + 1))
      )
        return false;
    } else descriptive = true;
  }
  return descriptive;
}

function numericalDetail(tokens, group) {
  const start = group.index + 1;
  const end = group.next - 1;
  return (
    isNumber(tokens.get(start)) &&
    tokens.get(start + 1)?.value === "/" &&
    isNumber(tokens.get(start + 2)) &&
    tokens.get(start + 3)?.space &&
    chargeDescription(tokens, start + 3, end)
  );
}

// An independent transaction owns a completed charge or rate before the
// stop. Its receipt can identify a second amount without owning the
// intervening sentence content.
function monetaryClause(tokens, price, amount, prefix, field) {
  if (!amount || price.end < amount) return;
  const chargeFrame = isChargeFrame(prefix);
  const itemized = price.rateHost && price.monetaryTotal;
  const knownRate = price.rateHost && price.rateUnit;
  const grouped = tokens.get(amount);
  const directCharge =
    tokens.get(amount + 1)?.value === "\\$" && isNumber(tokens.get(amount + 2));
  const completeCharge =
    price.end === amount && price.charge && (chargeFrame || directCharge);
  const detailEnd =
    grouped?.kind === "group" &&
    grouped.valid &&
    grouped.space &&
    periodOrEmphaticStop.test(tokens.get(grouped.next)?.value ?? "")
      ? grouped.next
      : undefined;
  const measuredNote =
    detailEnd !== undefined && (price.stop === detailEnd || chargeFrame);
  const describedCharge =
    price.kind === "price" &&
    price.end === amount &&
    price.charge &&
    price.stop !== undefined &&
    chargeDescription(tokens, amount + 1, price.stop);
  const describedNote =
    detailEnd !== undefined &&
    (price.amountNote === "measured" || numericalDetail(tokens, grouped));
  const describedDetail = describedCharge || describedNote;
  if (
    !completeCharge &&
    !knownRate &&
    !measuredNote &&
    !itemized &&
    !describedDetail
  )
    return;
  let stop =
    measuredNote || describedNote
      ? detailEnd
      : (price.stop ?? price.attachedChargeStop);
  if (stop === undefined && knownRate && (field || chargeFrame)) {
    stop = price.end;
    while (
      stop < tokens.length &&
      !periodOrEmphaticStop.test(tokens.get(stop).value)
    )
      stop = tokens.get(stop).next;
    if (stop === tokens.length) return;
  }
  if (stop === undefined) return;
  return {
    stop,
    completeCharge,
    measuredNote,
    describedDetail,
    knownRate,
    itemized,
    rateEndsClause: knownRate && stop === price.end,
  };
}

function independentTerminalAmount(tokens, text, { stop }, following) {
  let terminal = stop;
  for (let at = stop + 1; at < tokens.length;) {
    const token = tokens.get(at);
    if (periodOrEmphaticStop.test(token.value) && tokens.get(token.next)?.space)
      terminal = at;
    at = token.next;
  }
  const action = terminalAmount(tokens, text, terminal);
  if (action !== undefined) return action;
  const label = tokens.get(terminal + 1);
  const number = tokens.get(terminal + 2);
  if (
    number?.next === tokens.length &&
    isNumber(number) &&
    number.space &&
    capitalizedProse.test(label.value) &&
    amountContinuation.test(following)
  )
    return number.start;
}

function admittedAnnotation(tokens, core, following) {
  if (core.end === tokens.length) return true;
  const annotation = formulaAnnotation(tokens, {
    end: core.end,
    kind: "expression",
    explicit: true,
  });
  if (annotation === "call") return /^[-\p{Pd}][\p{L}\p{M}]+/u.test(following);
  if (annotation === "caption")
    return resultCaption.test(tokens.get(core.end + 1)?.value ?? "");
  if (annotation === "abbreviated") {
    const label = tokens.get(tokens.length - 3);
    return (
      label.index === core.end + 1 ||
      equationReference(tokens, annotation) ||
      core.related
    );
  }
  if (annotation) return true;
  const label = tokens.get(core.end + 1);
  return (
    (core.powered || core.related) &&
    tokens.get(core.end)?.value === "." &&
    label?.kind === "name" &&
    label.space &&
    tokens.get(core.end + 2)?.value === ":" &&
    isNumber(tokens.get(core.end + 3)) &&
    tokens.get(core.end + 3).space &&
    core.end + 4 === tokens.length
  );
}

function ownsMeasuredDetail(tokens, scope, head, core, money, roles) {
  const group = tokens.get(head);
  if (
    money.amountNote !== "measured" ||
    group?.kind !== "group" ||
    !group.space ||
    group.next !== core?.end ||
    core.end !== money.stop ||
    core.outerOperators > 0
  )
    return false;
  if (roles?.kind === "formula")
    return roles.start === scope.start && roles.end === scope.end;
  if (roles?.kind !== "unresolved") return false;
  const before = tokens.get(core.end);
  const after = tokens.get(core.end + 1);
  // A generic promotion borrows the same child operation as the price
  // reading. Retain the exact pre-existing decision at the shared gap.
  return (
    roles.start === scope.start + 1 + before.end &&
    roles.end === scope.start + 1 + after.start
  );
}

function resolveSourceIsland(
  tokens,
  scope,
  { after, opens, money, amountField, roles },
) {
  const core = completeMathCore(tokens, (name) => namedApplication.test(name));
  const complete = core?.symbols > 0 && admittedAnnotation(tokens, core, after);
  if (
    roles?.kind === "amounts" &&
    roles.detailEnd !== undefined &&
    core?.end === roles.detailEnd &&
    core.outerOperators === 0
  ) {
    // The complete price owns the whole child detail. Its inner operation
    // is unavailable as proof of a competing outer formula.
    return {
      kind: "amounts",
      amounts: [roles.leading, roles.terminal].map(([start, end]) => ({
        start,
        end,
        kind: "amount",
      })),
    };
  }
  const head = amountAtom(tokens);
  if (ownsMeasuredDetail(tokens, scope, head, core, money, roles)) return;
  const price = monetaryClause(tokens, money, head, scope.prefix, amountField);
  if (price) {
    const first = {
      start: scope.start,
      end: scope.start + 1 + tokens.get(head - 1).end,
      kind: "amount",
    };
    const followingAmount = independentTerminalAmount(
      tokens,
      scope.raw,
      price,
      after,
    );
    const outerOperand =
      core && (core.end !== price.stop || core.outerOperators > 0);
    const ownsCharge =
      price.completeCharge ||
      price.itemized ||
      price.knownRate ||
      price.describedDetail ||
      (price.measuredNote && isChargeFrame(scope.prefix));
    if (ownsCharge && !complete && followingAmount !== undefined)
      return {
        kind: "amounts",
        amounts: [
          first,
          {
            start: scope.start + 1 + followingAmount,
            end: scope.end,
            kind: "amount",
          },
        ],
      };
    if (
      price.completeCharge &&
      !complete &&
      opens &&
      /^[+−-][.,]?\p{Nd}/u.test(after) &&
      /^['"\u2018\u201c]$/u.test(tokens.get(tokens.length - 1)?.value ?? "")
    )
      return { kind: "amounts", amounts: [first] };
    if (
      opens &&
      handoffAt(tokens, price.stop) &&
      (!outerOperand || !complete) &&
      (price.measuredNote || price.completeCharge || price.describedDetail)
    )
      return { kind: "handoff", amounts: [first] };
  }
  if (
    complete &&
    (!price ||
      !(price.itemized || price.rateEndsClause || price.completeCharge))
  )
    return { kind: "formula" };
}

// Keep terminal evidence separate from the rank when the next interval
// actually claims the shared endpoint. Both use the same local term walk.
export function expressionAlternatives(
  body,
  after,
  opens,
  bracketed,
  amountField,
  scope,
) {
  const reversed = reversedInterval(body);
  if (bracketed && !reversed) return {};
  const tokens = dollarTokens(scope?.raw ?? body);
  const { math, money } = pairTerms(tokens, reversed);
  // An incomplete left span cannot claim a signed amount's opening
  // dollar, even if the amount does not belong to another expression.
  if (opens && /^[+−-][.,]?\p{Nd}/u.test(after) && !rightEdge(tokens, math))
    return {};
  const annotation = formulaAnnotation(tokens, math);
  const roles =
    scope &&
    !reversed &&
    deriveDollarRoles(tokens, {
      math,
      price: money,
      annotation,
      equationNote: equationReference(tokens, annotation),
      body: scope.raw,
      prefix: scope.prefix,
      field: amountField,
      start: scope.start,
      end: scope.end,
      opens,
      readUnit: (index) => unitEnd(tokens, index),
      exteriorAmountQualifier: amountContinuation.test(after),
      readNote: (group) => noteItems(tokens, group.index + 1, group.next - 1),
      monetaryNote: (extent) => monetaryProsePrefix(tokens, extent),
      isProse: (extent) => monetaryProsePrefix(tokens, extent, math.ownership),
      fusedNoteProse: (extent) => fusedNoteProse(tokens, extent),
    });
  const island =
    scope?.islands &&
    resolveSourceIsland(tokens, scope, {
      after,
      opens,
      money,
      amountField,
      roles,
    });
  if (island?.kind === "amounts") return { amounts: island.amounts };
  if (island?.kind === "formula") {
    const strong = {
      ...protectionEvidence("certain", false, after),
      complete: true,
    };
    return { isolated: strong, competing: strong };
  }
  const amountLead = island?.kind === "handoff" ? island.amounts[0] : undefined;
  if (roles?.kind === "amounts") return {};
  if (roles?.kind === "formula") {
    const rank = {
      start: roles.start,
      end: roles.end,
      ...protectionEvidence("certain", false, after),
    };
    return { isolated: rank, competing: rank, amountLead };
  }
  if (roles?.kind === "unresolved") {
    const hold = { hold: roles };
    return { isolated: hold, competing: hold, amountLead };
  }
  const evidence = (competes) =>
    protectionEvidence(
      reversed
        ? "certain"
        : classify(tokens, math, money, competes, after, amountField),
      competes,
      after,
    );
  const isolated = evidence(false);
  return {
    isolated,
    competing:
      roles?.kind === "handoff" ? undefined : opens ? evidence(true) : isolated,
    amountLead,
  };
}
