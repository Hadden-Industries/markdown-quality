// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  dollarTokens,
  readDollarTokens,
  readDollarPair,
  expressionEvidence,
} from "./dollar-reader.js";
import {
  dollarCases,
  expressionCases,
  monetaryCases,
  mixedCases,
} from "./dollar-grammar-cases.js";

test("the two readers distinguish complete expressions from independent amounts", () => {
  for (const { id, input, spans } of [
    ...dollarCases,
    ...expressionCases(),
    ...monetaryCases(),
    ...mixedCases,
  ]) {
    if (spans.length) {
      for (const [a, b] of spans) {
        const body = input.slice(a + 1, b - 1);
        const info = readDollarPair(body, true, false);
        assert.ok(info.kind === "certain" || info.kind === "possible", id);
        assert.ok(info.math.end > 0 && info.math.end <= body.length, id);
      }
    } else {
      const body = input.slice(input.indexOf("$") + 1, input.lastIndexOf("$"));
      assert.equal(readDollarPair(body, false, false).kind, undefined, id);
    }
  }
});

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
  for (const unit of ["m/s", "m/s²", "m/s^2", "m/s^{-2}"]) {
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
      const watched = new Proxy(tokens, {
        get(target, key) {
          if (typeof key === "string" && /^\d+$/u.test(key)) visits++;
          return target[key];
        },
      });
      readDollarTokens(watched, true);
      assert.ok(
        visits <= 40 * tokens.length + 40,
        visits + " visits for " + tokens.length + " tokens",
      );
    }
  }
});
