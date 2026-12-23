// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { inlineExpressions } from "../src/literal-protection.js";

// Observe complete source spans. The lexical scanner protects delimited
// notation without deciding whether its internal grammar is well formed.
function assertLiteral(body) {
  const prefix = "Use ";
  const literal = "$" + body + "$";
  const input = prefix + literal + ". Next.";
  assert.deepEqual(
    [...inlineExpressions(input)].map(({ start, end }) => [start, end]),
    [[prefix.length, prefix.length + literal.length]],
    input,
  );
}

test("attached arguments, postfixes and powers keep exact delimiters", () => {
  for (const term of [
    "f(2x)→∞",
    "a/b(x) = c",
    "2 + 3! + x^2",
    "sin  2x = 0",
    "3! + (x+1)^{2}",
    "𝟜 + \\sqrt{x}",
  ])
    assertLiteral(term);
});

test("interval notation stays distinct from a singleton currency label", () => {
  for (const body of [
    "]0, 1[",
    "]0,5; 1,5[",
    "]-1, \\sqrt{2}]",
    "]0, (1 + x)[",
    "]0, 1]",
  ])
    assertLiteral(body);
  for (const label of ["($)", "[$]", "{$}"]) {
    const input = "Price " + label + " total: 4$.";
    assert.deepEqual([...inlineExpressions(input)], [], input);
  }
});

test("a unit after a formula cannot borrow its closer for a later amount", () => {
  for (const unit of ["m/s", "m/s²", "m/s^2", "m/s^{-2}", "cm^2", "cm²"]) {
    const literal = "$x  =  2$";
    const input = literal + unit + ". Next. I paid 5$.";
    assert.deepEqual(
      [...inlineExpressions(input)].map(({ start, end }) => [start, end]),
      [[0, literal.length]],
      input,
    );
  }
});

test("numeric spellings form isolated pairs alone and in equations", () => {
  for (const number of [
    "0.1234",
    "0,1234",
    "1.234567890",
    "5,000.00",
    "1,000,000",
    "1\u202f000,25",
    "𝟘.𝟙𝟚𝟛𝟜",
  ]) {
    const price = "$" + number + "$";
    assert.deepEqual(
      [...inlineExpressions(price)].map(({ start, end }) => [start, end]),
      [[0, price.length]],
      price,
    );
    for (const text of ["\\" + price, price.slice(0, -1) + "\\$"])
      assert.deepEqual([...inlineExpressions(text)], [], text);
    assertLiteral(number + "  =  x");
  }
});

test("mathematical annotations belong to the delimited span", () => {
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
  for (const expression of expressions)
    for (const tail of ["", ". Case 2", ". See Eq. 3"])
      assertLiteral(expression + tail);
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
  ])
    assertLiteral(body);
});

test("signed monetary openers cannot close a price passage", () => {
  for (const amount of ["-5", "+5", "−.50", "-𝟝", "-.𝟝𝟘"]) {
    const input = "Only $10! Alpha!Beta. Discount ($" + amount + ").";
    assert.deepEqual([...inlineExpressions(input)], [], input);
  }
});

test("a stop-free unit pair wins a numeric tie after a closing parenthesis", () => {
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
          // Only the interval ends with punctuation. Its final dollar
          // can reopen before cm, which has no sentence end or digit start.
          const unit = body.endsWith(")") && suffix.startsWith("cm");
          const end = prefix.length + literal.length;
          assert.deepEqual(
            [...inlineExpressions(text)].map((t) => [t.start, t.end]),
            unit
              ? [[end - 1, text.lastIndexOf("$") + 1]]
              : [[prefix.length, end]],
            text,
          );
        }
  assert.equal(seen.size, 243);
});

// Keep the mixed notation as a lexical check. Also exercise the author's
// unambiguous forms without relying on what any particular price word means.
function assertPriceMarkers(input) {
  const marker = input.lastIndexOf("$");
  assert(marker > 0);
  const escaped = input.slice(0, marker) + "\\" + input.slice(marker);
  const prefix = input.replace(/([.]?\p{Nd}+)\$(?=\.\n$)/u, "$$$1");
  assert.notEqual(prefix, input);
  assert.deepEqual(
    [...inlineExpressions(input)].map(({ start, end }) => [start, end]),
    [[0, marker + 1]],
    input,
  );
  for (const text of [escaped, prefix])
    assert.deepEqual([...inlineExpressions(text)], [], text);
}

test("counts and annotations stay inside a mixed price pair", () => {
  for (const amount of ["$10", "$.50", "$-2"])
    for (const note of [
      " (2 adults)",
      " (3 rooms)",
      " + tax (per ticket)",
      "（税込）",
    ])
      for (const ending of ["I paid 5$.", "Total: 𝟝$."]) {
        const text = amount + note + ". Alpha!Beta. " + ending + "\n";
        assertPriceMarkers(text);
      }
});
test("nested absolute values preserve their full span", () => {
  for (const n of [1, 2, 3, 16, 128]) {
    const bars = "|".repeat(n);
    assertLiteral("x! + " + bars + "-1" + bars);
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

test("charge qualifiers preserve the span between mixed price signs", () => {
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
        assertPriceMarkers(input);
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

test("measurements and alternatives stay inside a mixed price pair", () => {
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
        assertPriceMarkers(input);
      }
});
