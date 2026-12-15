// SPDX-License-Identifier: AGPL-3.0-only
// One small document grammar, with independently marked literals and stops.
// The generated targets come from the components, never from a formatter.
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import { protectOpaqueLiterals } from "../src/literal-protection.js";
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
  "Price ($)10.",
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

function inspect(model) {
  const { price, expression, context, suffix, held } = model;
  const [left, right] = context ?? ["Use ", "."];
  const parts = [price, left + expression + right, suffix].filter(Boolean);
  const extra = held ? "\n\nAlpha!Beta." : "";
  const input = parts.join(" ") + extra + "\n";
  const target = held ? input : parts.join("\n") + "\n";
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
  let count = 0;
  for (let model of documents()) {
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
    assert.fail("case " + count + ", " + failure.error + "\n" + failure.input);
  }
  assert.equal(count, 28644);
});
