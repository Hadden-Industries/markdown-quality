// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { gradePublicObservation } from "../scripts/formatter-oracle-contract.mjs";
import { sourceObservation } from "../scripts/formatter-oracle/consumer-observation.mjs";
import { expectedOracleDiagnostic } from "../scripts/formatter-oracle/diagnostic.mjs";
import { observeGeneratedCase } from "../scripts/formatter-oracle/generated-corpus.mjs";
import { parse } from "../src/analysis.js";
import {
  inlineExpressions,
  expressionGap,
  expressionCandidates,
} from "../src/literal-protection.js";
import { printMarkdown } from "../src/markdown-printer.js";
import {
  formatSentences,
  auditSentenceLayout,
} from "../src/sentence-layout.js";

const spans = (input) =>
  [...inlineExpressions(input, 0, input.length, expressionGap)].map(
    ({ start, end }) => input.slice(start, end),
  );

// Keep the original annotations and spelling variants separate. Each
// constructor supplies the expected literal independently of the scanner.
function unchanged(id, literal, prefix = "Compute ", suffix = ".") {
  const input = prefix + literal + suffix + "\n";
  return { id, input, target: input, literals: [literal], line: 0 };
}

function adjacent(id, price, literal) {
  const prompt = "Use f(x)" + literal + ".\n";
  return {
    id,
    input: price + " " + prompt,
    target: price + "\n" + prompt,
    literals: [literal],
    line: 0,
  };
}

function connected(
  id,
  left,
  right,
  connector = "+",
  prefix = "Compute ",
  suffix = ".",
) {
  const input = prefix + left + connector + right + suffix + "\n";
  // In these fixtures a closing parenthesis or combining mark permits
  // a bridge. With an annotated right side, the bridge beats a numeric
  // or annotated left side before the lower level is even considered.
  if (
    (left.endsWith(")$") || left.endsWith("\u0304$")) &&
    right.includes(". ") &&
    (left.startsWith("$2") || left.includes(". "))
  ) {
    const printed = input.replace(/ +/gu, " ");
    const split = (text) =>
      text.replace(/\. (?=Case|Equation|See|Eq\.)/gu, ".\n");
    return {
      id,
      input,
      printed,
      raw: split(input),
      target: split(printed),
      literals: ["$" + connector + "$"],
      line: 0,
    };
  }
  return { id, input, target: input, literals: [left, right], line: 0 };
}

const reviewed = [
  unchanged("spaced count as argument", "$2  +  log (2). Case 2$"),
  unchanged("compound quotient annotation", "$2  /  3. See Eqs. 2 and 3$"),
  unchanged("coefficient and multi-reference", "$2x  +  \\$5 y. See Eq. 2–3$"),
  unchanged(
    "detached count before a second prose clause",
    "$10 + tax (1). Wait a sec. 5$",
    "Price: ",
    " deposit.",
  ),
  {
    id: "escaped detached count",
    input: "Price: \\$10 + tax (1). Wait a sec. 5$ deposit.\n",
    target: "Price: \\$10 + tax (1).\nWait a sec. 5$ deposit.\n",
    literals: [],
    line: 0,
  },
  adjacent(
    "punctuated function",
    "Rate: $5/h.",
    "$f(x  +  y). See Equation 2$",
  ),
  adjacent("empty set", "Rate: $5/h.", "$A  =  ∅$"),
  unchanged("abbreviated decimal", "$2x  =  1. Approx. .5$"),
  {
    ...unchanged(
      "independent fused by empty set",
      "$A = ∅$",
      "Rate: $5/h. Hurry!Next. Use (",
      ").",
    ),
    line: 1,
  },
  {
    ...unchanged(
      "independent fused by TeX group",
      "$\\frac{x  +  y}{z}. See Equation 2$",
      "Rate: $5/h. Wait!Next. Use (",
      ").",
    ),
    line: 1,
  },
  adjacent("period after escaped amount", "Price: $10 + \\$5.", "$x  +  y$"),
  adjacent("question after escaped amount", "Price: $10 + \\$5?", "$x  +  y$"),
  unchanged("grouped divisor", "$2  /  log(AB). Case 2$"),
  adjacent(
    "annotated TeX relation",
    "Rate: $5/h.",
    "$x  \\le  .5. See Equation 2$",
  ),
  unchanged("factorial with thin spaces", "$2!\u2009×\u20093  =  6$"),
  unchanged("spaced call", "$2  +  log (2+3). Case 2$"),
  unchanged("qualified equation", "$2/xy  =  \\$5,  xy  >  0. Case 2$"),
  unchanged("reference list", "$2x  =  4. See Eqs. 2 and 3$"),
  unchanged("reference range", "$2x  =  4. See Eq. 2–3$"),
  connected("exact-1", "$(2  +  3). Eq. (1)$", "$(4  +  5). Eq. (2)$"),
  unchanged("exact-3", "$2x  +  \\$5 y. See Eq. 2$"),
  adjacent("exact-4a", "Rate: $5/h.", "$-(x  +  y)$"),
  adjacent("exact-4b", "Rate: $5/h.", "$-∞  <  x  <  +∞$"),
  adjacent("range-2a", "Price: $5/h.", "$x  ≤  .5$"),
  adjacent("range-2b", "Price: $5/h.", "$x  ≈  0. Case 2$"),
  unchanged("range-3", "$2  \\text{sq. ft. per sec.}  =  4$"),
  unchanged("range-4", "$2  +  xⁿ. Equation 2$"),
  unchanged("range-5", "$2x  +  \\$5 y. Equation 2$"),
  unchanged("range-6a", "$2  *  -  3$", "", ""),
  unchanged("range-6b", "$1  +  …  +  n$", "", ""),
  unchanged("E01", "$2  +  (ab + 3). Case 2$"),
  connected("E02", "$2  +  f(x)$", "$y  =  3. Case 2$", "+ x +"),
  {
    ...unchanged("E03", "$∇f = 0$", "Price: $10/month. Hurry!Next. Use f(x)"),
    line: 1,
  },
  unchanged("E06", "$2  =  10/xy  -  \\$5. Case 2$"),
  adjacent("E07", "Price: $5/h.", "$x  :=  .5$"),
  adjacent("E07-prime", "Price: $5/h.", "$x'  =  .5$"),
  unchanged("E08-C07", "$2  +  x\u0304. Equation 2$"),
  unchanged("E09", "$2  f(∞). Case 2$"),
  unchanged("E10", "$2x  =  4. n!  =  2$"),
  unchanged("E11", "$2x  =  4. x\\! y = 2$"),
  unchanged("E11-dot", "$2x  =  4. Eq\\. 2$"),
  connected("C01", "$2  +  f(x)$", "$t  +  u$", "m/", "Use ", "s."),
  unchanged("C02", "$2/xy  =  \\$5. Case 2$"),
  unchanged("C03", "$2  +  log(2+3). Case 2$"),
  adjacent("C05", "Rate: $5/h.", "$x+y. See Equation 2$"),
  adjacent("annotated-quotient", "Rate: $5/h.", "$x/y. See Equation 2$"),
  adjacent("C06", "Rate: $5/h.", "$x  \\le  .5$"),
  unchanged("C08", "$2  (0,  ∞)$"),
  unchanged("C09", "$2x  =  4. See Eq. 2-1$"),
  unchanged("C10", "$2\u2009+\u2009x. Equation 2$"),
];

// A connector can itself form a pair. The price frames instead
// have one independently authored formula and an exterior sentence gap.
function endpointCases() {
  const bridges = [],
    rates = [];
  for (const right of ["$y  =  3. Case 2$", "$t  +  u$", "$∇f  =  0$"]) {
    for (const left of [
      "$2  +  f(x)$",
      "$x  +  f(y)$",
      "$2  =  g(t)$",
      "$(a  +  b)$",
    ])
      for (const connector of ["+", "/", "+ x +", "m/"])
        bridges.push(
          connected("bridge-" + bridges.length, left, right, connector, "Use "),
        );
    for (const price of ["Rate: $5/h.", "Rate: $10/month."])
      rates.push(adjacent("rate-" + rates.length, price, right));
  }
  assert.equal(bridges.length, 48);
  assert.equal(rates.length, 6);
  const rows = [...bridges, ...rates];
  assert.equal(new Set(rows.map(({ input }) => input)).size, rows.length);
  return rows;
}

const contrasts = [
  ...["", "$x  +  y$", "$\\boxed{2 | x  :⇔  x \\bmod 2 = 0}$"].map(
    (literal, i) => {
      const input = "Only $10 + \\$5! Use (1)" + literal + ".\n";
      return {
        id: "escaped-charge-" + i,
        input,
        target: input.replace("! Use", "!\nUse"),
        literals: literal ? [literal] : [],
        line: 0,
      };
    },
  ),
  connected("symbolic", "$2  +  f(x)$", "$y  =  3. Case 2$"),
  unchanged("operator-alone", "$+$"),
  unchanged("escaped-operand", "$2x  +  \\$5. See Eq. 2$"),
  adjacent("signed-variable", "Rate: $5/h.", "$-x  +  2$"),
  adjacent("equality", "Price: $5/h.", "$x  =  .5$"),
  unchanged("tex-argument", "$2  \\text{length}  =  4$"),
  unchanged("digit-power", "$2  +  x². Equation 2$"),
  unchanged("negative-group", "$2  *  (-3)$", "", ""),
  unchanged("series-equality", "$1  +  …  +  n  =  n(n+1)/2$", "", ""),
  {
    id: "two-prices",
    input: "Price: $5/h. Save $2.\n",
    target: "Price: $5/h.\nSave $2.\n",
    literals: [],
    line: 0,
  },
  {
    id: "escaped-fee",
    input: "Price: $10 + \\$5 fee. Save $2.\n",
    target: "Price: $10 + \\$5 fee.\nSave $2.\n",
    literals: [],
    line: 0,
  },
  {
    id: "price-refusal",
    input: "Price: $5/h. Hurry!Next. Save $5.\n",
    target: "Price: $5/h. Hurry!Next. Save $5.\n",
    literals: [],
    line: 1,
  },
];

// Named cases report each stage independently. A generated failure instead
// propagates directly to fast-check so the generator can shrink its inputs.
async function assertDelivery(observer, item, stage) {
  const { input, literals, target, line, printed = input, raw = target } = item;
  await stage("intervals and first print", () => {
    assert.equal(printMarkdown(input, parse(input)), printed);
    for (const source of [input, printed, raw, target]) {
      const expected = literals.map((literal) => {
        const start = source.indexOf(literal);
        assert(start >= 0);
        return [start, start + literal.length];
      });
      assert.deepEqual(observeGeneratedCase({ input: source }).spans, expected);
      assert.deepEqual(spans(source), literals);
    }
  });
  await stage("raw check, format and repeat", async () => {
    const finding = expectedOracleDiagnostic(
      "fused",
      1,
      "sentence",
      undefined,
      line && input === raw ? "info" : "error",
    );
    const result = await observer.observeRaw({ ...item, target: raw });
    assert.deepEqual(result.first, {
      output: raw,
      wouldReformat: input !== raw,
      diagnostics: line || input !== raw ? [finding] : [],
    });
    assert.deepEqual(result.repeat, {
      output: raw,
      wouldReformat: false,
      diagnostics: line
        ? [
            expectedOracleDiagnostic(
              "fused",
              line,
              "sentence",
              undefined,
              "info",
            ),
          ]
        : [],
    });
  });
  await stage("coordinator and restored bytes", async () => {
    const { output, observed } = await observer.observeCoordinator(input);
    assert.equal(output, target);
    assert.equal(observed[0].prepared, printed);
    assert.equal(observed[0].restored, target);
  });
  await stage("SDK check, format, repeat and recheck", async () => {
    const report = await observer.observeLogical(item);
    assert.deepEqual(gradePublicObservation(item, report, observer.context), {
      complete: true,
      failures: [],
      knownRepeatInput: true,
    });
    for (const [pass, record] of Object.entries(report)) {
      assert.equal(record.operationStatus, "completed");
      assert.equal(
        record.exitCode,
        Number(pass === "check" && input !== target),
      );
      assert.deepEqual(record.writes, []);
      assert.deepEqual(record.errors, []);
    }
  });
}

const root = fileURLToPath(new URL("../", import.meta.url));

test("a sentence stop before closing punctuation ends a possible multiline pair", () => {
  for (const [stop, opening] of [
    ["!”", "Next"],
    [".)", "(Next"],
    ["?]", "Next"],
    ["。」", "次"],
  ]) {
    const text = "Use $10" + stop + "\n" + opening + " item 5$.";
    assert.deepEqual(spans(text), [], text);
  }
  const soft = "Use $x=(1)\n + y$.";
  assert.deepEqual(spans(soft), ["$x=(1)\n + y$"]);
});

test("the published pair order resolves the eight open math findings", async (t) => {
  const observer = sourceObservation(root);
  const examples = [
    unchanged("squared denominator", "$2  /  x². See eq. 2$"),
    unchanged("absolute value", "$2  =  |x|. See eq. 2$"),
    unchanged("signed argument", "$2  +  sin (-2). Case 2$"),
    unchanged("multiple arguments", "$2  /  max (2, 3). Case 2$"),
    unchanged("implicit coefficient", "$2  f(x). Case 2$"),
    {
      ...unchanged(
        "independent unsafe boundary",
        "$x  +  y$",
        "Rate: $10/month (US). Hurry!Next. Use f(x)",
      ),
      line: 1,
    },
    adjacent(
      "rate competing with power",
      "Rate: $5/h.",
      "$x  ^  2. See Equation 2$",
    ),
    adjacent(
      "escaped amount after subtraction",
      "Price: $10 - \\$5.",
      "$x  +  y$",
    ),
  ];
  for (const item of examples)
    await t.test(item.id, async (row) =>
      assertDelivery(observer, item, (name, run) => row.test(name, run)),
    );
});

test("an isolated pair wins even when its endpoints resemble two prices", () => {
  const mixed = "It costs $10/month. I paid 5$.\n";
  assert.deepEqual(spans(mixed), ["$10/month. I paid 5$"]);
  assert.equal(formatSentences(mixed, parse(mixed)), mixed);
  const escaped = "It costs \\$10/month. I paid 5$.\n";
  assert.deepEqual(spans(escaped), []);
  assert.equal(
    formatSentences(escaped, parse(escaped)),
    "It costs \\$10/month.\nI paid 5$.\n",
  );
});

test("reviewed arithmetic and price contrasts keep the same owners through delivery", async (t) => {
  const observer = sourceObservation(root);
  for (const item of [...reviewed, ...contrasts, ...endpointCases()])
    await t.test(item.id, (row) =>
      assertDelivery(observer, item, (name, run) => row.test(name, run)),
    );
});

test("operand, connector and annotation choices select outside pairs or the bridge", async () => {
  const observer = sourceObservation(root);
  const model = fc.record({
    operand: fc.constantFrom("x", "x\u0304", "(ab + 3)", "log(2+3)", "f(∞)"),
    padding: fc.constantFrom("", " ", "  ", "\u2009"),
    connector: fc.constantFrom("+", "/", "+ x +", "m/"),
    relation: fc.constantFrom("=", "≤", ":=", "\\le"),
    annotation: fc.constantFrom(
      "",
      ". Case 2",
      ". Equation 2",
      ". See Eq. 2-1",
    ),
  });
  await fc.assert(
    fc.asyncProperty(
      model,
      async ({ operand, padding, connector, relation, annotation }) => {
        const left = "$2" + padding + "+" + padding + operand + "$";
        const right = "$y  " + relation + "  .5" + annotation + "$";
        const item = connected("generated", left, right, connector, "Use ");
        await assertDelivery(observer, item, (_name, run) => run());
      },
    ),
    { seed: 84195, numRuns: 32 },
  );
});

// Construct the intended owners before scanning. A model that never makes
// both intervals viable cannot test which one wins at a shared sign.
function expectFormula(source, start, literal, actual) {
  assert.deepEqual(
    actual.map(({ start, end }) => [start, end]),
    [[start, start + literal.length]],
    source,
  );
  assert.equal(source.slice(start, start + literal.length), literal);
}

test("price prompts exercise actual competition and preserve the authored right operand", () => {
  const coverage = new Set();
  let count = 0;
  for (const price of ["$10/month", "$5/h", "$10 + \\$5"])
    for (const stop of [".", "!", "?"])
      for (const prompt of ["Use ", "Use x=", "Use f(x)", "Use (1)"])
        for (const core of [
          "a  +  b",
          "x  =  .5",
          "x  ≤  .5",
          "x  \\le  .5",
          "x  /  log(AB)",
        ])
          for (const note of [
            "",
            ". Case 2",
            ". See Equation 2",
            ". See Eqs. 2 and 3",
            ". See Eq. 2–3",
          ]) {
            const head = "Price: " + price + stop;
            const literal = "$" + core + note + "$";
            const left = head + " " + prompt;
            const right = prompt + literal + ".\n";
            const input = head + " " + right;
            const edges = [...expressionCandidates(input)];
            const prior = edges.find((edge) => edge.end === left.length + 1);
            const next = edges.find((edge) => edge.start === left.length);
            assert.deepEqual(
              edges.map(({ start, end }) => [start, end]),
              [
                ...(prompt === "Use " ? [] : [[7, left.length + 1]]),
                [left.length, left.length + literal.length],
              ],
              input,
            );
            if (next)
              coverage.add(prior ? "competing " + price + stop : "uncontested");
            count++;
            expectFormula(input, left.length, literal, [
              ...inlineExpressions(input),
            ]);
            assert.equal(printMarkdown(input, parse(input)), input);
            assert.equal(
              formatSentences(input, parse(input)),
              head + "\n" + right,
              input,
            );
          }
  assert.equal(count, 900);
  assert(coverage.has("uncontested"));
  for (const price of ["$10/month", "$5/h", "$10 + \\$5"])
    for (const stop of [".", "!", "?"])
      assert(coverage.has("competing " + price + stop), price + stop);
});

test("complete calls and relations retain protection across token and annotation choices", () => {
  for (const argument of ["AB", "2+3", "x", "2"])
    for (const operator of ["+", "/"])
      for (const space of ["", " ", "\u2009"])
        for (const note of ["", ". Case 2", ". See Eq. 2–3"]) {
          const literal =
            "$2  " +
            operator +
            "  log" +
            space +
            "(" +
            argument +
            ")" +
            note +
            "$";
          const source = "Compute " + literal + ".\n";
          expectFormula(source, 8, literal, [...inlineExpressions(source)]);
          assert.equal(printMarkdown(source, parse(source)), source);
          assert.equal(formatSentences(source, parse(source)), source);
        }
  const literal = "$2  +  log(AB). Case 2$";
  const source = "Compute " + literal + ".\n";
  // A missing span or a shifted boundary must fail even when the candidate
  // would be stable on repeat. The expectation never calls the scanner.
  for (const wrong of [[], [{ start: 8, end: 8 + literal.length - 1 }]])
    assert.throws(
      () => expectFormula(source, 8, literal, wrong),
      assert.AssertionError,
    );
});

test("a spaced expression does not allocate a normalized candidate on the JS heap", () => {
  // Flatten each ASCII input before collection. Measure immediately after
  // the first yield, before another collection can hide a temporary copy.
  const program = `
    import { inlineExpressions } from "${import.meta.resolve("../src/literal-protection.js")}";
    function measure(n) {
      const source = Buffer.from("$" + "x ".repeat(n) + "x$").toString();
      global.gc();
      const before = process.memoryUsage().heapUsed;
      const span = inlineExpressions(source).next().value;
      const delta = process.memoryUsage().heapUsed - before;
      return [source.length, span.start, span.end, delta];
    }
    measure(10000);
    console.log(JSON.stringify([measure(95000), measure(950000)]));
  `;
  const result = spawnSync(
    process.execPath,
    ["--expose-gc", "--input-type=module", "-e", program],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(key),
        ),
      ),
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const measurements = JSON.parse(result.stdout);
  assert.deepEqual(
    measurements.map(([length, start, end]) => [length, start, end]),
    [
      [190003, 0, 190003],
      [1900003, 0, 1900003],
    ],
  );
  // A fixed allowance for scanner bookkeeping, smaller than a single
  // one-byte copy of the large expression. This is not a process RSS cap.
  assert.deepEqual(
    measurements.filter(
      ([, , , delta]) => !Number.isSafeInteger(delta) || delta >= 1024 ** 2,
    ),
    [],
    "The scanner exceeded its fixed JS heap allowance",
  );
});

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
  const literal = "$10/night, 2 × \\$10 = \\$20… Hurry!Next. Save 5$";
  const mixed = "Rate: " + literal + ".";
  assert.deepEqual(spans(mixed), [literal]);
  assert.deepEqual(auditSentenceLayout(mixed, parse(mixed)), []);
  for (const text of [
    "Price: $10 | n: n ∈ S. Hurry!Enter '$-5'.",
    "Rate: \\" + literal + ".",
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
  // Only a blank line ends a formula, not a special space that starts a line.
  for (const space of ["\u00a0", "\u2003", "\u3000", "\f"]) {
    const formula = "$a +\n" + space + "b$";
    assert.deepEqual(spans(formula), [formula]);
  }
  for (const blank of ["\n\n", "\n \t\n", "\r\n\r\n"])
    assert.deepEqual(spans("$a +" + blank + "b$"), []);
});

test("the oracle uses the same text-node scopes as the printer", () => {
  const formula = "$2h^2  +  3. Total: 11$";
  // A formula with code in it keeps its whole paragraph out of both scopes.
  const input =
    "*" + formula + "* and `code`.\n\nUse $a  `code`  b$.\n\n$$x$$\n";
  assert.deepEqual(observeGeneratedCase({ input }).spans, [
    [1, 1 + formula.length],
  ]);
  assert.equal(printMarkdown(input, parse(input)), input);
});

test("each completed operand or annotation preserves its original spacing", () => {
  for (const literal of [
    "$2! (n - 2)! = 4$",
    "$2 \\cdot 10^{3}. See Eq. 2.1$",
    "$2/ab,  b = 1. Case 2$",
    "$2x  =  y. Eq. 1.1$",
    "$2/xy,  xy = 4. Case 2$",
    "$2  *  (-3). Case 2$",
    "$2  +  .5. Case 2$",
    "$1 + ... + n  =  n(n+1)/2$",
    "$1 + … + n  =  n(n+1)/2$",
    "$2ⁿ  (x)$",
    "$2ⁱ  (x)$",
    "$2ᵀ  (x)$",
  ]) {
    const input = "Compute " + literal + ".\n";
    assert.deepEqual(spans(input), [literal], input);
    assert.equal(printMarkdown(input, parse(input)), input);
    assert.equal(formatSentences(input, parse(input)), input);
    assert.deepEqual(auditSentenceLayout(input, parse(input)), []);
  }
});
test("a stop-free connector beats a numeric pair before an annotated pair", () => {
  for (const op of ["+", "/", "-", "="]) {
    const left = "$2  +  f(x)$",
      right = "$y  =  3. Case 2$";
    const input = "Compute " + left + op + right + ".\n";
    assert.deepEqual(spans(input), ["$" + op + "$"], input);
    assert.equal(
      formatSentences(input, parse(input)),
      input.replace(". Case", ".\nCase"),
    );
    assert.equal(
      printMarkdown(input, parse(input)),
      input.replace(/ +/gu, " "),
    );
  }
});
test("a decimal operand cannot transfer a closing mark to a price", () => {
  for (const amount of ["$10/month", "$5/h"])
    for (const operand of [".5", "0.5", "-.5", "−.5"]) {
      const formula = "$x  =  " + operand + "$";
      const input = "Price: " + amount + ". Use f(x)" + formula + ".\n";
      assert.deepEqual(spans(input), [formula]);
      assert.equal(printMarkdown(input, parse(input)), input);
      assert.equal(
        formatSentences(input, parse(input)),
        input.replace(". Use", ".\nUse"),
      );
    }
});
test("soft joins have one lexical reading and terminal ellipses stay boundaries", () => {
  for (const eol of ["\n", "\r\n"]) {
    const format = (text) =>
      formatSentences(text, parse(text), { endOfLine: "preserve" });
    for (const name of ["xy", "yz"]) {
      const literal = "$2x +" + eol + name + ". Case 2$";
      const source = "Compute " + literal + "." + eol;
      const target = source.replace(eol, " ");
      assert.deepEqual(spans(source), [literal]);
      assert.deepEqual(spans(target), [literal.replace(eol, " ")]);
      assert.equal(format(source), target);
      assert.equal(format(target), target);
    }
    const input = "Use $x+y…" + eol + "Then f(x)$x  =  2. Case 3$." + eol;
    assert.equal(format(input), input);
    assert.deepEqual(spans(input), ["$x  =  2. Case 3$"]);
  }
});
test("Unicode whitespace cannot flank an inline expression", () => {
  for (const space of ["\u00a0", "\u2009", "\u202f"]) {
    const source =
      "Tickets cost $" + space + "10. Parking ($" + space + "5) is extra.\n";
    assert.deepEqual(spans(source), []);
    assert.deepEqual(spans("$x" + space + "$"), []);
    assert.equal(
      formatSentences(source, parse(source)),
      source.replace(". Parking", ".\nParking"),
    );
  }
});

// RD-04 reference for short leaves. Tokenize escapes and whole runs first,
// then inspect consecutive tokens without carrying any open delimiter state.
function referencePairs(text, gaps) {
  const signs = Array.from(text.matchAll(/\\[^\r\n]|\$+/gu))
    .filter(([token]) => token.startsWith("$"))
    .map(({ 0: token, index }) => {
      const prefix = text.slice(0, index);
      const suffix = text.slice(index + 1);
      const bracket = prefix.at(-1) + suffix.charAt(0);
      const interval =
        prefix.endsWith("\\[") && /^\][\p{N}\\+−-]/u.test(suffix);
      const literal =
        token !== "$" ||
        bracket === "()" ||
        bracket === "{}" ||
        (bracket === "[]" && !interval);
      const numeric = /^[+−-]?[.,]?\p{Nd}/u.test(suffix);
      const opens =
        !literal && /^\S/u.test(suffix) && !/[\p{L}\p{N}]$/u.test(prefix);
      const closes =
        !literal &&
        /\S$/u.test(prefix) &&
        !/^[.,]?\p{Nd}/u.test(suffix) &&
        !(opens && numeric);
      return { index, opens, closes, numeric };
    });

  const pairs = [];
  for (const [i, left] of signs.entries()) {
    const right = signs[i + 1];
    if (!left.opens || !right?.closes) continue;
    const start = left.index;
    const end = right.index + 1;
    const body = text.slice(start + 1, end - 1);
    const joins = Array.from(body.matchAll(/\r\n?|\n/gu), (match) =>
      gaps.get(start + 1 + match.index),
    );
    if (joins.includes(undefined)) continue;
    const stop = body.search(
      /[.!?…][)\]}"'”’»]*\s+["'“‘«([{]*\p{Lu}|[。！？]/u,
    );
    const math =
      /[=<>^_+−×÷±∓√∑∏∫∂∇∞≤≥≠≈≡∈∉⊂⊆⊃⊇→←↔⇒⇔∀∃¬·⋅⁰¹²³⁴-⁹₀-₉]|\\[A-Za-z]|\s[-*/]\s/u;
    const level = stop < 0 ? 0 : math.test(body.slice(0, stop)) ? 1 : 2;
    pairs.push({ start, end, joins, level, numeric: left.numeric });
  }
  return pairs;
}

// Enumerate every disjoint subset. Finish all tie breaks at a given
// level before considering even the number of lower priority pairs.
function exhaustiveSelection(pairs) {
  const sets = [[]];
  for (const pair of pairs) {
    const compatible = sets.filter(
      (set) => !set.length || set.at(-1).end <= pair.start,
    );
    for (const set of compatible) sets.push([...set, pair]);
  }
  function score(set) {
    return [0, 1, 2].flatMap((level) => {
      const group = set.filter((pair) => pair.level === level);
      return [
        -group.length,
        group.filter((pair) => pair.numeric).length,
        ...group.map((pair) => pair.start),
      ];
    });
  }
  const ranked = sets.map((set) => ({ set, key: score(set) }));
  ranked.sort((a, b) => {
    for (const [i, value] of a.key.entries()) {
      if (value !== b.key[i]) return value - b.key[i];
    }
    return 0;
  });
  return ranked[0].set;
}

function checkDollarLeaf(text) {
  // Supply the scanner with a controlled mix of soft and hard breaks.
  // Only indented continuations are editable in this synthetic leaf.
  const gaps = new Map();
  for (const match of text.matchAll(/(?:\r\n?|\n)[ \t]+(?=\S)/gu)) {
    const start = match.index;
    gaps.set(start, { start, end: start + match[0].length });
  }
  const gap = (_, index) => gaps.get(index);
  const position = ({ start, end, joins = [] }) => ({ start, end, joins });
  const expected = referencePairs(text, gaps);
  assert.deepEqual(
    Array.from(expressionCandidates(text, 0, text.length, gap), position),
    expected.map(position),
  );
  assert.deepEqual(
    Array.from(inlineExpressions(text, 0, text.length, gap), position),
    exhaustiveSelection(expected).map(position),
  );
}

test("RD-04 matches exhaustive selection on short dollar leaves", () => {
  const token = fc.constantFrom(..."$\\a2.!=+()[]{} \n$A,−", "\r\n", "$");
  const leaf = fc
    .array(token, { maxLength: 32 })
    .map((tokens) => tokens.join(""));
  return fc.assert(fc.property(leaf, checkDollarLeaf), {
    seed: 40104,
    numRuns: 2000,
  });
});

test("RD-04 resolves shared dollars by level, count, numeric starts and source order", () => {
  // Each body ends with punctuation so its closer can open the next pair.
  const body = fc.constantFrom(
    "a+",
    "a=",
    "a. A+",
    "a=2! A+",
    "a! A=+",
    "a。+",
    "a²。+",
    "a / b. A+",
    "\\a. A+",
    "a\\$+",
    "a\n  b+",
    "a\r\n b\n  c+",
    "a\nb+",
  );
  const chain = fc
    .tuple(
      fc.constantFrom("", "2", "-2", "+.2", "−,2"),
      fc.array(body, { minLength: 2, maxLength: 10 }),
    )
    .map(([prefix, bodies]) => "$" + prefix + bodies.join("$") + "$");
  return fc.assert(fc.property(chain, checkDollarLeaf), {
    seed: 40105,
    numRuns: 1000,
  });
});
