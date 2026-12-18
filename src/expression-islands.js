// SPDX-License-Identifier: AGPL-3.0-only
// Consume mathematical terms on the same tokens used by the monetary reader.
// A term can contribute evidence only after its complete source extent.
import { amountScale, signs } from "./dollar-ownership.js";

const symbol = /^\p{L}\p{M}*(?:[\u2080-\u2089]+)?$/u;
const multiply = /^[*/×÷·⋅]$/u;
const add = /^[+−\-]$/u;
const relation = /^(?:≤|≥|≠|≈|[=<>]+|→|∈|∉|≡)$/u;
const unary = /^[+−\-±¬]$/u;
const script = /^[\^_]$/u;
const postfix = /^(?:[!′°]|[¹²³⁰⁴-⁹]+)$/u;

function frame() {
  return {
    need: true,
    operand: null,
    terms: 0,
    operators: 0,
    outerOperators: 0,
    symbols: 0,
    groups: 0,
    application: false,
    attachedPostfix: false,
    powered: false,
    related: false,
    binder: false,
  };
}

function variable(token) {
  return token?.kind === "name" && symbol.test(token.value);
}

function argument(tokens, at, symbolHost, knownApplication) {
  const part = tokens.get(at);
  if (!part) return false;
  if (part.kind === "group") return part.valid;
  if (variable(part)) return true;
  if (part.kind !== "number") return false;
  const factor = tokens.get(at + 1);
  return (
    (variable(factor) && !factor.space) || (symbolHost && knownApplication)
  );
}

/** Return the first complete, source-ranged core. A typed annotation is
 * admitted separately. Invalid or incomplete operators claim no range. */
export function completeMathCore(tokens, isKnownApplication = () => false) {
  let current = frame();
  const levels = [];
  let at = 0;
  while (at < tokens.length) {
    const token = tokens.get(at);
    const group = levels.at(-1);
    if (group?.end === at) {
      if (
        current.need ||
        !current.terms ||
        (current.binder && !current.related)
      )
        return;
      const child = current;
      current = levels.pop().parent;
      current.operators += child.operators;
      current.symbols += child.symbols;
      current.groups += child.groups + 1;
      current.powered ||= child.powered;
      current.operand = "group";
      current.attachedPostfix = false;
      current.need = false;
      current.terms++;
      at++;
      continue;
    }
    const value = token.value;
    if (!group && value === "." && !current.need) break;
    if (!current.need && (value === "," || value === ";")) {
      if (!(group || current.symbols || current.related)) return;
      current.need = true;
      at++;
      continue;
    }
    if (
      !group &&
      !current.need &&
      !current.binder &&
      value === "|" &&
      variable(tokens.get(at + 1)) &&
      tokens.get(at + 2)?.value === ":"
    ) {
      current.binder = true;
      current.symbols++;
      current.operators++;
      current.outerOperators++;
      current.need = true;
      at += 3;
      continue;
    }
    if (current.need && unary.test(value)) {
      at++;
      continue;
    }
    if (
      !current.need &&
      (add.test(value) ||
        multiply.test(value) ||
        relation.test(value) ||
        script.test(value))
    ) {
      current.powered ||= script.test(value);
      current.related ||= relation.test(value);
      current.operators++;
      current.outerOperators++;
      current.attachedPostfix = false;
      current.need = true;
      at++;
      continue;
    }
    if (!current.need && !token.space && postfix.test(value)) {
      current.operators++;
      current.outerOperators++;
      current.attachedPostfix = true;
      at++;
      continue;
    }
    const next = tokens.get(at + 1);
    if (
      token.kind === "name" &&
      ((next?.kind === "group" && next.valid && !next.space) ||
        (!variable(token) &&
          next?.space &&
          argument(tokens, at + 1, current.symbols, isKnownApplication(value))))
    ) {
      if (
        !current.need &&
        !(
          (current.operand === "symbol" || current.operand === "group") &&
          (current.attachedPostfix || next.kind === "group")
        )
      )
        return;
      current.need = true;
      const anchored =
        next.kind !== "group" ||
        !next.space ||
        next.mathematical ||
        next.symbolicGroup ||
        isKnownApplication(value);
      if (anchored) {
        current.symbols++;
        current.operators++;
        current.outerOperators++;
        current.application = true;
      }
      current.attachedPostfix = false;
      at++;
      continue;
    }
    if (token.kind === "group" && token.valid) {
      if (!current.need && current.operand !== "number" && token.space) return;
      levels.push({ end: token.next - 1, parent: current });
      current = frame();
      at++;
      continue;
    }
    if (
      current.need &&
      value === "\\$" &&
      next?.kind === "number" &&
      !next.space
    ) {
      // A labelled monetary operand in algebra has an established symbolic
      // host and an actual equality to a separately typed monetary operand.
      const label = tokens.get(at + 2);
      const eq = tokens.get(at + 3);
      if (
        current.symbols &&
        label?.kind === "name" &&
        label.space &&
        eq?.value === "=" &&
        tokens.get(at + 4)?.value === "\\$" &&
        tokens.get(at + 5)?.kind === "number"
      )
        at++;
      at += 2;
      current.terms++;
      current.need = false;
      current.operand = "amount";
      continue;
    }
    const isVariable = variable(token);
    const isNumber = token.kind === "number";
    const constant = value === "∞";
    if (
      (!isNumber && !isVariable && !constant) ||
      (!current.need &&
        !(isVariable && current.operand === "number" && !token.space))
    )
      return;
    if (isVariable || constant) current.symbols++;
    current.terms++;
    current.need = false;
    current.attachedPostfix = false;
    current.operand = isNumber ? "number" : "symbol";
    at++;
  }
  if (
    levels.length ||
    current.need ||
    !current.operators ||
    (current.binder && !current.related)
  )
    return;
  return { ...current, end: at };
}

export function amountAtom(tokens, at = 0) {
  const number = tokens.get(at + Number(signs.has(tokens.get(at)?.value)));
  if (number?.kind !== "number") return;
  let end = number.next;
  const scale = tokens.get(end);
  if (scale?.kind === "name" && !scale.space) {
    if (!amountScale.test(scale.value)) return;
    end++;
  }
  return end;
}
