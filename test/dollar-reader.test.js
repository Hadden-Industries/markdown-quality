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
