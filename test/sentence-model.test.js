// SPDX-License-Identifier: AGPL-3.0-only
// One small document grammar, with independently marked literals and stops.
// The generated targets come from the components, never from a formatter.
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import {
  expressionCandidates,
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

  // Both spans have an operator before the stop. Only the unit starts
  // with a non-number, so it owns the final amount and the intervening gap.
  if (expression === "$2  +  ln x. See f(x)$m/s²" && suffix === "I paid 5$.") {
    const target =
      (price ? price + "\n" : "") +
      left +
      (left === "Use (" ? expression : "$2  +  ln x.\nSee f(x)$m/s²") +
      right +
      " " +
      suffix +
      extra +
      "\n";
    return {
      input,
      target,
      expression: "$m/s²" + right + " I paid 5$",
      held,
      printedBody: "$2 + ln x. See f(x)",
    };
  }
  const target = parts.join("\n") + extra + "\n";
  return { input, target, expression, held };
}
function inspect(model) {
  const { input, target, expression, held, printedBody } = render(model);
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
  if (
    !printed.includes(expression) ||
    !first.includes(expression) ||
    (printedBody && !printed.includes(printedBody))
  )
    return { ...result, error: "literal" };
  if (first !== masked) return { ...result, error: "projection" };
  if (first !== target) return { ...result, error: "boundary" };
  if (
    held &&
    !diagnostics.some(
      (d) => d.line === 3 && d.rule === "fused" && d.severity === "info",
    )
  )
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

// An escaped final sign or a bracketed singleton leaves the refusal
// visible. Emphasis also divides the Markdown leaves used by layout.
function assertMixedPrices(input, line) {
  const marker = input.lastIndexOf("$");
  const start = input.indexOf("$");
  assert(marker > start && start >= 0);
  const escaped = input.slice(0, marker) + "\\" + input.slice(marker);
  for (const source of [input, escaped]) {
    const paired = source === input && !/[(\[]/u.test(input[start - 1]);
    const tree = parse(source);
    assert.deepEqual(
      [...inlineExpressions(source)].map(({ start, end }) => [start, end]),
      paired ? [[start, marker + 1]] : [],
      source,
    );
    assert.deepEqual(
      auditSentenceLayout(source, tree).map((t) => [t.rule, t.line]),
      paired && !source.includes("*Alpha*") ? [] : [["fused", line]],
      source,
    );
    assert.equal(formatSentences(source, tree), source, source);
  }
}

test("mixed prices span prose within a single leaf until escaped", () => {
  let count = 0;
  for (const price of prices)
    for (const clause of ["Alpha!Beta.", "*Alpha*!Beta.", "Alph&#97;!Beta."])
      for (const amount of ["5$", "5.50$", "5,50$", "𝟝$"]) {
        const input = price + " " + clause + " I paid " + amount + ".\n";
        assertMixedPrices(input, 1);
        count++;
      }
  assert.equal(count, 276);
});

// Calculate the span from independent components. No expression parser
// or formatting result participates in the expectation.
test("numeric equation openers cannot close an earlier price", () => {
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
      assertMixedPrices(prose, 1);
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

// Cover actual competing intervals. The numeric coefficient matrix
// above exercises different admission rules, since a dollar directly
// followed by a digit cannot close the preceding candidate.
test("symbolic starts and attached units exercise both shared endpoints", () => {
  const sources = new Set();
  const reached = { neither: 0, left: 0, right: 0, both: 0 };
  for (const price of [
    "",
    "It costs $10 (tax included). ",
    "Rate: $5/h. ",
    "Offer $-10.00 (per ticket). ",
    "Rate: $3/n. ",
    "Rate: $8/x. ",
  ])
    for (const prefix of ["Use (", "Use x=", "Calculate 2^"])
      for (const formula of [
        "$sin  x  =  0$",
        "$x  +  y$",
        "$\\sqrt{a  +  b}$",
        "$(x  +  1)$",
        "$n  +  1$",
        "$a  b$",
        "$2  +  ln x. See f(x)$",
      ])
        for (const suffix of [
          "",
          "m/s for 5$",
          "m/s² for .50$",
          "m/s. I paid 5$",
        ]) {
          const head = price + prefix;
          const input =
            head +
            formula +
            suffix +
            (prefix.endsWith("(") ? ")." : ".") +
            "\n";
          assert(!sources.has(input), input);
          sources.add(input);
          const start = head.length,
            end = start + formula.length;
          const candidates = [...expressionCandidates(input, 0, input.length)];
          const left = candidates.some((c) => c.end - 1 === start);
          const right = candidates.some((c) => c.start === end - 1);
          assert(
            candidates.some((c) => c.start === start && c.end === end),
            input,
          );
          assert.equal(
            left,
            Boolean(price) && !formula.startsWith("$2"),
            input,
          );
          assert.equal(
            right,
            Boolean(suffix) && /[)}]\$$/u.test(formula),
            input,
          );
          reached[
            left ? (right ? "both" : "left") : right ? "right" : "neither"
          ]++;
          // The numeric formula loses to either stop-free unit tail.
          const unitWins =
            formula.startsWith("$2") && suffix && !suffix.includes(". ");
          assert.deepEqual(
            [...inlineExpressions(input)].map((c) => [c.start, c.end]),
            unitWins ? [[end - 1, end + suffix.length]] : [[start, end]],
            input,
          );
        }
  assert.equal(sources.size, 336 + 168);
  // Left: 5 prices × 3 prefixes × 6 symbolic starts × 4 tails.
  // Right: 6 frames × 3 prefixes × 3 closing groups × 3 unit tails.
  // Both: 5 prices × 3 prefixes × 2 symbolic groups × 3 unit tails.
  assert.deepEqual(reached, { neither: 72, left: 270, right: 72, both: 90 });
});

test("currency amounts and note scopes preserve the original diagnostic line", () => {
  for (const price of [
    "$10/month today.",
    "$10 (incl. tax).",
    "$10 (incl. tax (local)).",
    "$-10.00 (per ticket).",
    "$.50 (local).",
    "$10 | Unit\tprice: 4.",
    "$10 | Unit price: 4.",
  ])
    for (const amount of ["5$", "5.00$", ".50$", "0.50$", "-.50$", "1,000.00$"])
      for (const intro of ["I paid ", "Total: "]) {
        const source =
          "Details\n\nPrice: " +
          price +
          " Alpha!Beta. " +
          intro +
          amount +
          ".\n";
        assertMixedPrices(source, 3);
      }
});

test("a later amount can share a closing mark with a numeric formula", () => {
  const inputs = new Set();
  for (const formula of expressions) {
    for (const prefix of [
      "Use ",
      "Pay $10/month. Use (",
      "Price: $5 (tax included). Try x=",
    ]) {
      const head = prefix + formula + (prefix.endsWith("(") ? ")" : "");
      for (const tail of [
        ". Alpha!Beta. I paid 5$.",
        ". Alpha!Beta. Total: 5$.",
        " and pay 5$. Alpha!Beta.",
        ", then pay 5$. Alpha!Beta.",
        " for 5$. Alpha!Beta.",
        ". Alpha!Beta. I paid .50$.",
        ". Alpha!Beta. I paid 0.50$.",
      ]) {
        const text = head + tail + "\n";
        inputs.add(text);
        const expected = [
          prefix.length,
          prefix.length + formula.lastIndexOf("$") + 1,
        ];
        // Only a group or symbol before the sign can let it reopen.
        // A stop-free tail ties a stop-free numeric formula, or wins
        // outright over a formula with a stop. A raised ² ties its +.
        const unit = formula.slice(formula.lastIndexOf("$") + 1);
        const inside = prefix.endsWith("(");
        const continuous =
          !tail.startsWith(".") && (inside || unit || tail.startsWith(","));
        const unitWins =
          formula === "$2  +  ln x. See f(x)$m/s²" ||
          (continuous &&
            /^\$[+−-]?[.,]?\d/u.test(formula) &&
            /[^\p{L}\p{N}]$/u.test(formula.slice(0, formula.lastIndexOf("$"))));
        assert.deepEqual(
          [...inlineExpressions(text)].map((c) => [c.start, c.end]),
          unitWins
            ? [[expected[1] - 1, text.lastIndexOf("$") + 1]]
            : [expected],
          text,
        );
        assert.ok(
          auditSentenceLayout(text, parse(text)).some(
            (d) => d.rule === "fused" && d.line === 1,
          ),
          text,
        );
        const hidden = unitWins && tail.startsWith(".");
        assert.equal(
          formatSentences(text, parse(text)),
          hidden
            ? text
                .replace(". Use", ".\nUse")
                .replace(". Try", ".\nTry")
                .replace(". See", inside ? ". See" : ".\nSee")
            : text,
          text,
        );
      }
    }
  }
  assert.equal(inputs.size, 1281);
});

test("operator before the first stop beats punctuation-led prose", () => {
  const source = "Use $2  +  ln x. See f(x)$. Alpha!Beta. I paid 5$.\n";
  const choices = [...expressionCandidates(source, 0, source.length)];
  assert.equal(choices.length, 2);
  assert.equal(choices[0].end - 1, choices[1].start);
  assert.equal(
    source.slice(choices[1].start, choices[1].end),
    "$. Alpha!Beta. I paid 5$",
  );
  assert.deepEqual([...inlineExpressions(source)], [choices[0]]);
});
