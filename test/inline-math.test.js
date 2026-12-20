// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { observeGeneratedCase } from "../scripts/formatter-oracle/generated-corpus.mjs";
import { parse } from "../src/analysis.js";
import { inlineExpressions, expressionGap } from "../src/literal-protection.js";
import { printMarkdown } from "../src/markdown-printer.js";
import {
  formatSentences,
  auditSentenceLayout,
} from "../src/sentence-layout.js";

const spans = (input) =>
  [...inlineExpressions(input, 0, input.length, expressionGap)].map(
    ({ start, end }) => input.slice(start, end),
  );

test("the printer protects lexical formulas in every inline container", () => {
  const formula = "$2h^2  +  3. Total: 11$";
  for (const body of [
    "*X*",
    "**X**",
    "~~X~~",
    "[X](./)",
    "# X",
    "| Cell |\n| --- |\n| X |",
  ]) {
    const text = body.replace("X", "For h = 2: " + formula) + "\n";
    assert.ok(printMarkdown(text, parse(text)).includes(formula), text);
  }
  const input = "First $x +\ny$. For h = 2: " + formula + ".\n";
  assert.equal(
    formatSentences(input, parse(input)),
    input.replace("+\ny$", "+ y$").replace(". For", ".\nFor"),
  );
});
test("shared signs leave complete right expressions and signed amounts available", () => {
  for (const expression of [
    "$-x  +  2$",
    "$m  n  =  2$",
    "$\\sqrt{3}  +  y$",
    "$x  +  y$",
  ]) {
    for (const price of ["$10 (S/M/L)", "$10k + tax", "$10", "$.50/day"]) {
      const input = price + ". Use f(x)" + expression + ".";
      assert.deepEqual(spans(input), [expression], input);
    }
  }
  for (const expr of [
    "$2  +  x1. Equation 2$",
    "$2  x₁. Equation 2$",
    "$2  (x + y). Total: 6$",
    "$2  +  erf 2x  +  erfc 3y + \\sqrt{2}. Case 2$",
    "$2 + (x + y) + x + \\$5. Case 2$",
    "$2  +  (x + y) + x₁ + x₂. Case 2$",
  ]) {
    assert.deepEqual(spans("Use only " + expr + " each time."), [expr]);
  }
  for (const text of [
    "Price: $10 | n: n ∈ S. Hurry!Enter '$-5'.",
    "Rate: $10/night, 2 × \\$10 = \\$20… Hurry!Next. Save 5$.",
  ]) {
    assert.deepEqual(spans(text), []);
    assert.deepEqual(
      auditSentenceLayout(text, parse(text)).map((d) => [d.rule, d.line]),
      [["fused", 1]],
    );
  }
});
test("long identifiers, unpaired delimiters and dense adjacent formulas stay bounded", () => {
  for (const body of ["a".repeat(150000), "⌊".repeat(150000)]) {
    const literal = "$" + body + "$";
    assert.deepEqual(spans(literal), [literal]);
  }
  const source = "$+".repeat(200000) + "$";
  let count = 0;
  for (const span of inlineExpressions(source)) {
    assert.equal(span.start, count * 4);
    assert.equal(span.end, span.start + 3);
    count++;
  }
  assert.equal(count, 100000);
});
test("dollar runs and escapes respect scalar boundaries and soft gaps", () => {
  for (const input of [
    "$5. Next item costs $10.",
    "$10k and $20k",
    "$5. Next item costs $.99.",
    "$2-3$𝟜",
    "$2+3$,𝟜",
    "𝒜$x$",
    "($) a 5$",
    "$a $$ b$",
    "\\$x$",
    "$x. \ny$",
    "$x…\ny$",
    "$x  \ny$",
    "$x\\\ny$",
  ])
    assert.deepEqual(spans(input), [], input);
  assert.deepEqual(spans("$a  +\r\n b$ $x$"), ["$a  +\r\n b$", "$x$"]);
});

test("the oracle uses the same text-node scopes as the printer", () => {
  const formula = "$2h^2  +  3. Total: 11$";
  const input = "*" + formula + "* and $a `code` b$.\n\n$$x$$\n";
  assert.deepEqual(observeGeneratedCase({ input }).spans, [
    [1, 1 + formula.length],
  ]);
  assert.ok(printMarkdown(input, parse(input)).includes(formula));
});
