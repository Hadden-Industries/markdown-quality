// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  dollarTokens,
  readDollarTokens,
  readDollarPair,
  expressionEvidence,
} from "../src/inline-expressions.js";
import { inlineExpressions } from "../src/literal-protection.js";

test("term extents include attached arguments, postfixes and powers", () => {
  for (const term of [
    "f(2x)→∞",
    "a/b(x) = c",
    "2 + 3! + x^2",
    "sin  2x = 0",
    "3! + (x+1)^{2}",
    "𝟜 + \\sqrt{x}",
  ]) {
    const text = term + ". Extra terms";
    const { math } = readDollarPair(text, false, false);
    assert.equal(math.end, term.length, text);
    assert.equal(math.kind, "expression", text);
  }
  for (const term of ["x =", "2 + ", "(", "x + (y"]) {
    assert.equal(readDollarPair(term, true, false).math.kind, "partial", term);
  }
  for (const unit of ["m/s", "m/s²", "m/s^2", "m/s^{-2}", "cm^2", "cm²"]) {
    const text = unit + ". Next. I paid 5";
    const info = readDollarPair(text, false, false);
    assert.equal(info.kind, "unit", text);
    assert.equal(info.money.end, unit.length, text);
    assert.equal(info.money.right, text.length - 1, text);
  }
});

test("a currency label cannot supply the interior of a bracketed interval", () => {
  for (const body of ["]0, 1[", "]0,5; 1,5[", "]-1, \\sqrt{2}]"])
    assert.equal(
      expressionEvidence(body, "", "", false, true).strong,
      true,
      body,
    );
  for (const body of ["]0,[", "]price,unit charge[", "]0,1,2[", ") total: 4"])
    assert.equal(
      expressionEvidence(body, "", "", false, true),
      undefined,
      body,
    );
});

test("term and price walks stay bounded as complete and incomplete groups grow", () => {
  for (const source of [
    (n) => "(".repeat(n) + "x" + ")".repeat(n) + "!  +  2",
    (n) => "x + ".repeat(n) + "(",
    (n) => "2 | " + "word ".repeat(n) + ": x",
    (n) => "10 (incl. " + "tax ".repeat(n) + "). I paid 5",
    (n) => "{} ".repeat(n) + "\\sqrt{3}",
  ]) {
    for (const n of [64, 512, 4096]) {
      const raw = source(n);
      const tokens = dollarTokens(raw);
      assert.ok(tokens.length <= raw.length);
      let end = 0;
      for (const [i, t] of tokens.entries()) {
        assert.ok(t.start >= end && t.end > t.start && t.end <= raw.length);
        assert.ok(t.next > i && t.next <= tokens.length);
        end = t.end;
      }
      let visits = 0;
      const watched = {
        length: tokens.length,
        get(index) {
          visits++;
          return tokens.get(index);
        },
      };
      readDollarTokens(watched, true);
      assert.ok(visits > 0);
      assert.ok(
        visits <= 40 * tokens.length + 40,
        visits + " visits for " + tokens.length + " tokens",
      );
    }
  }
});

test("numeric tokens take the longest complete decimal or grouped spelling", () => {
  for (const number of [
    "0.1234",
    "0,1234",
    "1.234567890",
    "5,000.00",
    "1,000,000",
    "1\u202f000,25",
    "𝟘.𝟙𝟚𝟛𝟜",
  ]) {
    const [token, ...rest] = dollarTokens(number);
    assert.deepEqual(rest, [], number);
    assert.equal(token.kind, "number");
    assert.equal(token.end, number.length);
  }
});

test("term ends are independent of annotations and unfinished continuations", () => {
  const expressions = [
    "2|x:(y+1)|  =  4",
    "2|a:b!|  ≡  1 mod 5",
    "2|x:(y+1)|^2  =  4",
    "2|x:(y+1)|!  =  4",
    "sin  x  =  c mod 5",
    "2  +  3! mod 5",
    "2  +  n! mod 5",
    "2 + (x)",
    "x",
    "x^2",
    "x!",
    "x = (2+y)",
  ];
  for (const expression of expressions) {
    for (const tail of [
      "",
      ". Case 2",
      ". See Eq. 3",
      " +",
      " =",
      " + (y",
      " + (y +)",
    ]) {
      const text = expression + tail;
      const info = readDollarPair(text, true, false);
      assert.equal(info.math.end, expression.length, text);
      assert.equal(info.math.kind === "partial", tail.startsWith(" "), text);
      if (tail.startsWith(" ")) {
        const evidence = expressionEvidence(text, "", "", true, false);
        assert(!evidence?.credible && !evidence?.independent, text);
      }
    }
  }
  for (const body of ["]0, 1[", "]0, (1 + x)[", "]0, 1]"]) {
    const pair = readDollarPair(body, false, true);
    assert.equal(pair.math.kind, "interval");
    assert.equal(pair.math.end, body.length);
  }
  for (const body of ["]0, (1 +)[", "]0, ((x +))[", "]0, (x ^)["])
    assert.equal(
      expressionEvidence(body, "", "", false, true),
      undefined,
      body,
    );
});

test("joint selection cannot borrow a complete term or its endpoints", () => {
  let count = 0;
  for (const atom of ["x", "2x", "f(y)", "(z + 1)"])
    for (const postfix of ["", "!", "^2"])
      for (const expression of [
        "2|r:" + atom + postfix + "|^2  =  4",
        "sin  " + atom + postfix + "  =  c mod 5",
        "a / " + atom + postfix + "  ≡  0 mod 3",
      ])
        for (const annotation of ["", ". Case 2"]) {
          const literal = "$" + expression + annotation + "$";
          assert.equal(
            readDollarPair(expression + annotation, true, false).math.end,
            expression.length,
            literal,
          );
          for (const before of ["Use ", "Rate $5/h. Use x="])
            for (const after of [".", "cm^2. Alpha!Beta. I paid 5$."]) {
              const input = before + literal + after + "\n";
              assert.deepEqual(
                [...inlineExpressions(input)].map((t) => [t.start, t.end]),
                [[before.length, before.length + literal.length]],
                input,
              );
              count++;
            }
        }
  assert.equal(count, 288);
});

test("mathematical and textual groups preserve the correct exclusive ends", () => {
  for (const body of [
    "2  ^  3!",
    "2  +  ⌊x⌋  =  3",
    "2  ∈  [1, 3)",
    "2  ∈  [1,3)",
    "2  ∈  (1, 3]",
    "2  +  \\frac{2|x|}{3}  =  4",
    "2  +  (x + {}\\sqrt{3}) =  4",
    "2 \\text{sq.  ft.}",
    "2  +  3  +  …  +  n",
    "2  +  3  +  ...  +  n",
  ]) {
    const pair = readDollarPair(body, false, false);
    assert.equal(pair.kind, "certain", body);
    assert.equal(pair.math.end, body.length, body);
  }
  for (const body of ["x = ⌊y +⌋", "x = (y + {})", "x = (y + …)", "x = [y +)"])
    assert.equal(readDollarPair(body, true, false).math.kind, "partial", body);
});

test("signed monetary openers cannot close a price passage", () => {
  for (const amount of ["-5", "+5", "−.50", "-𝟝", "-.𝟝𝟘"]) {
    const input = "Only $10! Alpha!Beta. Discount ($" + amount + ").";
    assert.deepEqual([...inlineExpressions(input)], [], input);
  }
});

test("token storage remains bounded across complete and unmatched groups", () => {
  for (const size of [2047, 2048, 2049, 16384]) {
    const raw = "(".repeat(size) + "x" + ")".repeat(size - 1);
    const tokens = dollarTokens(raw);
    assert.equal(tokens.length, raw.length);
    assert.equal(tokens.get(0).next, 1);
    assert.equal(tokens.get(1).next, raw.length);
    assert.equal(tokens.get(size).value, "x");
    assert.equal(tokens.get(1).valid, true);
    const bytes = tokens.pages.reduce(
      (n, page) => n + page.positions.byteLength + page.tags.byteLength,
      0,
    );
    assert.ok(bytes <= 13 * raw.length);
    assert.ok(tokens.cache.length <= 32);
  }
});

test("coefficient, group and unit roles survive adjacent instructions", () => {
  const seen = new Set();
  for (const variable of ["x", "𝑛", "θ"])
    for (const body of [
      "2  " + variable + "^2  =  8. Extra terms",
      "2 + " + variable + "! mod 5",
      "2" + variable + "!!  +  3",
      "2  +  f (" + variable + "^2). Case 2",
      "2  +  f(" + variable + "),  " + variable + " ∈ (0, 1)",
      "2" + variable + "  +  ½" + variable + ". Case 2",
      "2" + variable + "^2  +  \\$5  -  \\$3. Case 2",
      "2  +  \\sqrt{" + variable + "! z}  =  4",
      "2  +  \\frac{|" + variable + ":y|}{3}  =  4",
    ])
      for (const prefix of ["Use ", "Rate $5/h. Use x=", "Price: $10 |"])
        for (const suffix of [
          ".",
          "cm for a one-time fee of 5$.",
          "V/Hz^{1/2}. Alpha!Beta. I paid 5$.",
        ]) {
          const literal = "$" + body + "$";
          const text = prefix + literal + suffix + "\n";
          seen.add(text);
          assert.deepEqual(
            [...inlineExpressions(text)].map((t) => [t.start, t.end]),
            [[prefix.length, prefix.length + literal.length]],
            text,
          );
        }
  assert.equal(seen.size, 243);
});
test("counts and annotations do not confer arithmetic evidence on their own", () => {
  for (const amount of ["$10", "$.50", "$-2"])
    for (const note of [
      " (2 adults)",
      " (3 rooms)",
      " + tax (per ticket)",
      "（税込）",
    ])
      for (const ending of ["I paid 5$.", "Total: 𝟝$."]) {
        const text = amount + note + ". Alpha!Beta. " + ending + "\n";
        assert.deepEqual([...inlineExpressions(text)], [], text);
      }
});
test("nested absolute values require every closer at each depth", () => {
  for (const n of [1, 2, 3, 16, 128]) {
    const bars = "|".repeat(n);
    const formula = "x! + " + bars + "-1" + bars;
    const complete = readDollarPair(formula, true, false);
    assert.equal(complete.math.end, formula.length, formula);
    assert.equal(complete.kind, "certain", formula);
    assert.equal(
      readDollarPair(formula.slice(0, -1), true, false).math.kind,
      "partial",
      formula,
    );
  }
});

test("an isolated mathematical cue need not resolve all notation to keep the literal", () => {
  for (const body of [
    "2  +  x = 4,",
    "2  +  x^2|_{x=3}  =  11",
    "2x-y.  Extra terms",
    "2^2  ||  12",
    "2（|x|,  |y|）. Case 2",
  ]) {
    const literal = "$" + body + "$";
    const input = "Compute " + literal + ".\n";
    assert.deepEqual(
      [...inlineExpressions(input)].map((t) => input.slice(t.start, t.end)),
      [literal],
      body,
    );
  }
  for (const body of ["2 +", "x |", "x = (y +)"])
    assert(!expressionEvidence(body, "", "x", true, false)?.independent, body);
});

test("ordinary costs cannot borrow a following mathematical opener", () => {
  const seen = new Set();
  for (const price of [
    "It costs $10 a month + tax.",
    "Price: $10 + ½hr of labor.",
    "Only $10 + \\$5!",
    "Price: $10 (per m^2) + \\$5 shipping.",
    "Rate $5/h.",
  ])
    for (const variable of ["x", "y", "𝑛"])
      for (const term of [
        "2  " + variable + "^2  =  8. Extra terms",
        "2  +  f (2" + variable + "). Case 2",
        "2  /  " + variable + "^{1/2}. Case 2",
        "2  +  " + variable + "^2|_{" + variable + "=3}  =  11",
        "2^2  ||  12" + variable,
        "\\boxed{2 | " + variable + "  :⇔  " + variable + " \\bmod 2 = 0}",
        "2  +  " + variable + " = 4,",
      ])
        for (const suffix of [".", "cm. Alpha!Beta. I paid 5$."]) {
          const header = price + " Use (1)";
          const literal = "$" + term + "$";
          const input = header + literal + suffix + "\n";
          assert.deepEqual(
            [...inlineExpressions(input)].map((t) => [t.start, t.end]),
            [[header.length, header.length + literal.length]],
            input,
          );
          seen.add(input);
        }
  assert.equal(seen.size, 210);
});

test("complete products keep their own endpoints after prices and before units", () => {
  const seen = new Set();
  for (const start of [
    "It costs $10 / month. Use (1)",
    "Price: $10 (24h access). Alpha!Beta. Use (1)",
    "Rate $5/h,",
    "I bought a $10 T-shirt. Alpha!Beta. Use (1)",
  ])
    for (const name of ["x", "a", "θ"])
      for (const term of [
        "2  " + name + " y^2  =  8. Extra terms",
        "2" + name + "y!  +  3. Case 2",
        "2" + name + "  +  ½yz. Case 2",
        "2  || " + name + " ||",
        "2  +  f (2|" + name + ":b| = 4). Case 2",
        "2 + ½" + name + " + \\$5 - \\$3. Case 2",
      ])
        for (const tail of [".", "cm. Alpha!Beta. I paid 5$."]) {
          const literal = "$" + term + "$",
            input = start + literal + tail + "\n";
          seen.add(input);
          assert.deepEqual(
            [...inlineExpressions(input)].map((c) => [c.start, c.end]),
            [[start.length, start.length + literal.length]],
            input,
          );
        }
  assert.equal(seen.size, 144);
});

test("a terminal operation cannot borrow an adjacent monetary delimiter", () => {
  const seen = new Set();
  for (const rate of [
    "$5/h,",
    "$10 (12oz). Use (1)",
    "$10 + tax for ½hr. Use (1)",
    "$10 a T-shirt + tax. Use (1)",
  ])
    for (const variable of ["x", "z", "𝑛"])
      for (const term of [
        "2  /  " + variable + "! mod 5",
        "2" + variable + "-yz.  Extra terms",
        "2 + f (2" + variable + " y). Case 2",
        "2  +  ½" + variable + " y. Case 2",
        "2^2  ||  12. Case 2",
        "2  +  f (" + variable + " || y). Case 2",
        "2/" + variable + "  =  sin(30°)",
        "2/" + variable + "  =  4,",
        "2/" + variable + "  +  y,",
        "2" + variable + "′.  Case 2",
      ])
        for (const tail of [".", "cm. Alpha!Beta. I paid 5$."]) {
          const head = "Price: " + rate,
            literal = "$" + term + "$",
            input = head + literal + tail + "\n";
          if (seen.has(input)) continue;
          seen.add(input);
          assert.deepEqual(
            [...inlineExpressions(input)].map((t) => [t.start, t.end]),
            [[head.length, head.length + literal.length]],
            input,
          );
        }
  assert.equal(seen.size, 224);
});

test("charge qualifiers cannot hide a separate amount", () => {
  for (const amount of ["$10", "$.50", "$-2"])
    for (const note of [
      " (24h)",
      " (12oz)",
      " + tax for ½hr",
      " a T-shirt + tax",
      " + \\$5 per ½h",
      " + tax (per m^2) + \\$5 shipping",
    ])
      for (const cost of ["5$.", "Total: 𝟝$.", "I paid .50$."]) {
        const input = amount + note + ". Alpha!Beta. " + cost + "\n";
        assert.deepEqual([...inlineExpressions(input)], [], input);
      }
});

test("an independent clause following a rate cannot take the next expression's opener", () => {
  const seen = new Set();
  for (const prefix of [
    "Rate: $10/month (tax included),",
    "Price: $10 (24h a day). Alpha!Beta. Use (1)",
    "Rate $5/h. Alpha!Beta. Use (1)",
  ])
    for (const name of ["x", "z", "π"])
      for (const term of [
        "2/" + name + ",  " + name + "  ≡  1 mod 5",
        "-2  +  ½" + name + ". See f(" + name + ")",
        "2  " + name + "-yz  =  0",
        "2  ⌊3" + name + "⌋. Case 2",
        "2  +  f (2" + name + "r). Case 2",
        "2  +  sin ½" + name + ". Case 2",
        "2  +  sin (" + name + "^2)  +  \\$5. Case 2",
      ])
        for (const tail of [".", "cm. Alpha!Beta. I paid 5$."]) {
          const literal = "$" + term + "$",
            input = prefix + literal + tail + "\n";
          assert(!seen.has(input), input);
          seen.add(input);
          assert.deepEqual(
            [...inlineExpressions(input)].map((t) => [t.start, t.end]),
            [[prefix.length, prefix.length + literal.length]],
            input,
          );
        }
  assert.equal(seen.size, 126);
});

test("measurement and alternative phrases remain local to the price", () => {
  for (const amount of ["$10", "$.50", "$-2"])
    for (const note of [
      " (24h a day)",
      " (cash|credit card)",
      " (cash|card)",
      " (0°-90°)",
      " (12oz / 350ml)",
      " (tax included)! Save 5% today",
    ])
      for (const ending of ["Total: 𝟝$.", "I paid .50$."]) {
        const input = amount + note + ". Alpha!Beta. " + ending + "\n";
        assert.deepEqual([...inlineExpressions(input)], [], input);
      }
});

test("a trailing bar remains incomplete without an operand", () => {
  for (const body of ["10 |", "x |", "x + |"]) {
    const reading = readDollarPair(body, true, false);
    assert.equal(reading.math.kind, "partial", body);
    assert.ok(reading.math.end < body.length, body);
    assert.ok(
      !expressionEvidence(body, "", "E", true, false)?.independent,
      body,
    );
  }
});
