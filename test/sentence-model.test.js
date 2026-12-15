// SPDX-License-Identifier: AGPL-3.0-only
// One small document grammar, with independently marked literals and stops.
// The generated targets come from the components, never from a formatter.
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import {
  inlineExpressions,
  protectOpaqueLiterals,
} from "../src/literal-protection.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";
import { printMarkdown } from "../src/markdown-printer.js";

const expressions = [
  "$2/xy!  \\cdot  f(x)$",
  "$a  +  | x |$cm",
  "$E(X | Y)  +  |b|$cm",
  "$E = mc^2. Extra terms$",
  "$2  +  {}\\sqrt{3}. More$",
  "$2  +  ∞$",
  "$.5  <  x  <  1$",
  "$2x/ab!  +  f(x)$cm",
  "$2  +  |x|$",
  "$+∞$s",
  "$n!  +  2. More$",
  "$! p = ¬p$",
  "$2/xy!  +  z^{2}$%",
  "$2 | n  :⟷  ∃k ∈ ℤ, n = 2k$",
  "$a  +  2|x|$cm",
  "$]0,  1[$",
  "$]\\alpha,  \\beta[$",
  "$2  +  ( x + y ). More$",
  "$2x^2  +  y$",
  "$x  +  f(x)$cm",
  "$x + \\$y. More$",
  "$a  +  b$",
  "$2 | n  :\\iff  n \\bmod 2 = 0$",
  "$2 | n  :⇔  ∃k ∈ ℤ, n = 2k$",
  "$x  =  -1$",
  "$x  =  -.25$",
  "$2x  +  yz. See f(x)$m/s",
  "$2 | n  :⇔  0 = n \\bmod 2$",
  "$E(X|Y)  +  |b|$m/s",
  "$]0,  1]$",
  "$]0,5;  1,5[$",
  "$x  =  +.25$",
  "$x  +  {}\\sqrt{3}$",
  "$2  +  ln x. See f(x)$m/s²",
  "$2 | n  :<=>  n \\bmod 2 = 0$",
  "$a/b!  =  2$",
  "$]0,  1/2[$",
  "$]0,  \\sqrt{2}[$",
  "$|]0,  1[|$m/s²",
  "$2  +  ½. Extra terms$",
  "$x² + y²$",
  "$-2(x + 1)  =  4$",
  "$-2!  +  3$",
  "$2  ×  \\$5  =  \\$10$",
  "$x→∞$",
  "$x→+∞$",
  "$2 + ∞$m/s^2",
  "$2 | n  :  ∃k ∈ ℤ, n = 2k$",
  "$!(p  ∧  q)$",
  "$n  !  +  2$",
  "$x + 1$",
  "$2\\,x  +  3$",
  "$2\\! x$",
  "$2 + n! \\cdot x = 4$",
  "$2/x = 1. Set x = 2$",
  "$2 + x^2. Let x = 3$",
  "$2\\|A:B\\|  =  4$",
  "$-2/x. Extra terms$",
  "$a  +  | x |$m/s²",
  "$n! \\cdot x = 4$",
  "$n!/x  =  4$",
];
const prices = [
  "It costs $10/month.",
  "It costs $10k/month.",
  "It costs $.99/month.",
  "Price: $10 | Stock: <5.",
  "Price: $10 | Change: +5%.",
  "Price ($): 10.",
  "Tickets cost $10 + tax.",
  "It costs $5.50/month.",
  "It costs $10/month! + tax.",
  "Price \\($): 10.",
  "Price ($)10.",
  "It costs $10/month! + sales tax.",
  "Price: $10 | Change: +USD 5.",
  "Price \\[$]: 10.",
  "It costs $10k/month! + tax.",
  "It costs $10/month! + .50 tax.",
  "Tickets cost $10 + \\$5.",
  "Price: $10 | Stock: ≤5.",
  "Price: $10 \\| Stock: 4.",
  "Tickets cost $10 + tax.",
  "It costs $10 (tax included).",
  "It costs $10! + sales tax.",
  "Tickets cost $10 + ½% tax.",
];
const contexts = [
  ["Use x=", "."],
  ["Use x>=", "."],
  ["First |x|, then |", "|."],
  ["Use (", ")."],
  ["Use y=-", "."],
  ["Use x≠", "."],
  ["Use x<=", "."],
  ["Use x==", "."],
  ["Use x∈", "."],
  ["Use x + ", "."],
  ["Use ", "."],
  ["The formula—", "—is useful."],
];
function* documents() {
  // All combinations are small enough to exercise on every run.
  for (const price of prices)
    for (const context of contexts)
      for (const expression of expressions)
        for (const suffix of ["I paid 5$.", "Next.", "Tax ($): 5."])
          for (const held of [false, true])
            yield { price, context, expression, suffix, held };
}

// Construct terms independently of expression detection. A smaller
// operand replaces a whole nested term when reducing a failure.
function* operands() {
  const signs = ["-1", "+.5", "2", "z"];
  const wrappers = [
    (x) => "(" + x + ")",
    (x) => "\\sqrt{" + x + "}",
    (x) => "|" + x + "|",
    (x) => "y^{" + x + "}",
  ];
  for (const atom of signs)
    for (const outer of wrappers)
      for (const inner of wrappers) {
        yield [outer(inner(atom)), inner(atom), atom];
      }
}

function* nested() {
  for (const price of [
    "It costs $10k/month! + tax.",
    "It costs $10/month! + .50 tax.",
    "Price: $10 | Stock: ≤5.",
  ])
    for (const left of ["x!", "2x", "x/y!"])
      for (const op of ["+", "=", "<="])
        for (const terms of operands()) {
          const wrap = (t) => "$" + left + "  " + op + "  " + t + "$cm";
          yield {
            price,
            context: ["Use x=", "."],
            expression: wrap(terms[0]),
            simpler: terms.slice(1).map(wrap),
            suffix: "I paid 5$.",
            held: false,
          };
        }
}

function render(model) {
  const { price, expression, context, suffix, held } = model;
  const [left, right] = context ?? ["Use ", "."];
  const parts = [price, left + expression + right, suffix].filter(Boolean);
  const extra = held ? "\n\nAlpha!Beta." : "";
  const input = parts.join(" ") + extra + "\n";
  const target = held ? input : parts.join("\n") + "\n";
  return { input, target, expression, held };
}
function inspect(model) {
  const { input, target, expression, held } = render(model);
  const tree = parse(input);
  const printed = printMarkdown(input, tree);
  const first = formatSentences(input, tree);
  const protectedView = protectOpaqueLiterals(input, undefined, "lf");
  const view = protectedView.sentenceView?.() ?? protectedView;
  const masked = view.restore(
    formatSentences(view.text, parse(view.text), view),
  );
  const diagnostics = auditSentenceLayout(input, tree);
  const result = { input, target, printed, first, masked, diagnostics };
  if (!printed.includes(expression) || !first.includes(expression))
    return { ...result, error: "literal" };
  if (first !== masked) return { ...result, error: "projection" };
  if (first !== target) return { ...result, error: "boundary" };
  if (held && !diagnostics.some((d) => d.line === 3 && d.rule === "fused"))
    return { ...result, error: "diagnostic" };
  if (formatSentences(first, parse(first)) !== first)
    return { ...result, error: "repeat" };
}

test("generated prices, expressions and neighboring stops retain their independent roles", () => {
  checkDocuments(documents(), 101016);
  checkDocuments(nested(), 1728);
});
function checkDocuments(examples, total) {
  let count = 0;
  const seen = new Set();
  for (let model of examples) {
    const { input } = render(model);
    assert.ok(!seen.has(input), input);
    seen.add(input);
    count++;
    let failure = inspect(model);
    if (!failure) continue;
    // Shrink in complete units, preserving the original failure category.
    for (const key of ["held", "suffix", "price", "context"]) {
      const smaller = { ...model, [key]: null };
      const observed = inspect(smaller);
      if (observed?.error === failure.error) {
        model = smaller;
        failure = observed;
      }
    }
    for (const expression of model.simpler ?? []) {
      const smaller = { ...model, expression };
      const observed = inspect(smaller);
      if (observed?.error === failure.error) {
        model = smaller;
        failure = observed;
      }
    }
    assert.fail("case " + count + ", " + failure.error + "\n" + failure.input);
  }
  assert.equal(count, total);
  assert.equal(seen.size, count);
}

test("ordinary prices cannot claim the independent sentence between two amounts", () => {
  let count = 0;
  for (const price of prices)
    for (const clause of ["Alpha!Beta.", "*Alpha*!Beta.", "Alph&#97;!Beta."])
      for (const amount of ["5$", "5.50$", "5,50$", "𝟝$"]) {
        const input = price + " " + clause + " I paid " + amount + ".\n";
        const tree = parse(input);
        assert.deepEqual([...inlineExpressions(input)], [], input);
        assert.ok(
          auditSentenceLayout(input, tree).some(
            (t) => t.rule === "fused" && t.line === 1,
          ),
          input,
        );
        assert.equal(formatSentences(input, tree), input);
        count++;
      }
  assert.equal(count, 276);
});

// Calculate the span from independent components. No expression parser
// or formatting result participates in the expectation.
test("independent price and equation clauses cannot borrow one another's delimiters", () => {
  const sources = new Set();
  for (const price of [
    "Rate: $5/h.",
    "Rate: $5/hour.",
    "Price: $10 | Stock: 4 | → Buy now.",
    "Tickets cost $10 \\+ tax.",
    "It costs $10 (tax included).",
    "Tickets cost $10 + tax.",
  ]) {
    for (const amount of ["Total: 5$", "Total:𝟝$", "I paid 5.50$"]) {
      const prose = price + " Alpha!Beta. " + amount + ".\n";
      assert.deepEqual([...inlineExpressions(prose)], [], prose);
      assert.deepEqual(
        auditSentenceLayout(prose, parse(prose)).map((d) => [d.rule, d.line]),
        [["fused", 1]],
        prose,
      );
      for (const prefix of ["Use ", "Calculate 2^", "Use f(", "Use x="])
        for (const coefficient of ["2", "3.5"])
          for (const pad of ["", "  "])
            for (const operand of [
              "(x  +  1)",
              "(y^2  -  1)",
              "((z  +  1) / 2)",
            ])
              for (const relation of ["=", "≤", "\\le"]) {
                const head = price + " " + prefix;
                const body =
                  "$" +
                  coefficient +
                  pad +
                  operand +
                  " " +
                  relation +
                  "  4. Extra terms$";
                const end = prefix.endsWith("(") ? "). " : ". ";
                const input = head + body + end + amount + ".\n";
                sources.add(input);
                assert.deepEqual(
                  [...inlineExpressions(input)].map((t) => [t.start, t.end]),
                  [[head.length, head.length + body.length]],
                  input,
                );
              }
    }
  }
  assert.equal(sources.size, 2592);
});
