// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "../src/analysis.js";
import {
  inlineExpressions,
  protectOpaqueLiterals,
} from "../src/literal-protection.js";
import { printMarkdown } from "../src/markdown-printer.js";
import { processLogicalDocument } from "../src/quality.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";

import { createHash } from "node:crypto";
import { distinctInputs } from "../scripts/compare-formatters.mjs";
import { fixtures } from "../scripts/formatter-oracle-cases.mjs";
import { literalInputs } from "../scripts/formatter-oracle-literals.mjs";
import { sentenceExamples } from "../scripts/formatter-oracle-sentences.mjs";
import { fromMarkdown } from "mdast-util-from-markdown";
import {
  dollarCases,
  expressionCases,
  monetaryCases,
  mixedCases,
} from "./dollar-grammar-cases.js";

const root = fileURLToPath(new URL("../", import.meta.url));

test("the dollar grammar has a consistent independent inventory", () => {
  const ids = new Set(),
    sources = new Set();
  for (const [items, total] of [
    [dollarCases, 15],
    [expressionCases(), 720],
    [monetaryCases(), 96],
    [mixedCases, 8],
  ]) {
    const previous = ids.size;
    for (const { id, input, target, blocked, spans } of items) {
      assert(!ids.has(id), id);
      assert(!sources.has(input), input);
      ids.add(id);
      sources.add(input);
      assert(input.endsWith("\n") && target.endsWith("\n"));
      assert.equal(target.replace(/\n/gu, " "), input.replace(/\n/gu, " "), id);
      let prose = input;
      for (const [start, end] of spans) {
        assert.ok(start >= 0 && end > start && end <= input.length, id);
        const expression = input.slice(start, end);
        assert.match(expression, /^\$\S(?:.*\S)?\$$/u, id);
        assert.equal(target.slice(start, end), expression, id);
        prose =
          prose.slice(0, start) + " ".repeat(end - start) + prose.slice(end);
      }
      assert.equal(/\p{L}!\p{L}/u.test(prose), blocked, id);
      if (blocked) assert.equal(target, input, id);
    }
    assert.equal(ids.size - previous, total);
  }
});

test("approved price edits keep the Markdown paragraph and all non-gap content", () => {
  for (const { id, input, target } of [...dollarCases, ...mixedCases]) {
    if (input === target) continue;
    for (const source of [input, target]) {
      const nodes = fromMarkdown(source).children;
      assert.deepEqual(
        nodes.map((n) => n.type),
        ["paragraph"],
        id,
      );
      assert.deepEqual(
        nodes[0].children.map((n) => [n.type, n.value?.replace(/\n/gu, " ")]),
        [["text", input.trimEnd()]],
        id,
      );
    }
  }
});

test("coefficient and group evidence survives the complete document pipeline", async () => {
  for (const [id, input, blocked, target = input] of [
    ["01", "Solve $2  x^2  =  8. Extra terms$.\n", false],
    ["02", "Tickets cost $10 (2 adults). Alpha!Beta. I paid 5$.\n", false],
    ["03", "Use $2  +  f(x),  x ∈ (0, 1)$cm. Alpha!Beta. I paid 5$.\n", true],
    ["04", "Price: $10 |$E  =  mc^2$|.\n", false],
    [
      "05",
      "Use $2  +  ln x. See f(x)$cm for a one-time fee of 5$.\n",
      false,
      "Use $2 + ln x.\nSee f(x)$cm for a one-time fee of 5$.\n",
    ],
    [
      "06",
      "Use $2  +  ln x. See f(x)$V/Hz^{1/2}. Alpha!Beta. I paid 5$.\n",
      false,
      "Use $2 + ln x.\nSee f(x)$V/Hz^{1/2}. Alpha!Beta. I paid 5$.\n",
    ],
    ["07", "Compute $2  +  f (x^2). Case 2$.\n", false],
    ["08", "Compute $2  +  𝑛! mod 5$.\n", false],
    ["09a", "Compute $2  +  \\sqrt{n! x}  =  4$.\n", false],
    ["09b", "Compute $2  +  \\frac{|x:y|}{3}  =  4$.\n", false],
    ["10a", "Compute $2  +  3!. Case 2$.\n", false],
    ["10b", "Use $2n!!  +  3$.\n", false],
    ["11", "Compute $2x  +  ½y. Case 2$.\n", false],
    ["12", "Compute $2x^2  +  \\$5  -  \\$3. Case 2$.\n", false],
    ["13", "Price: $10（税込）. Alpha!Beta. I paid 5$.\n", false],
  ])
    await verifyDollarCase({ id, input, target, blocked });
});

test("literal ranges, diagnostic obligations and approved targets are frozen", () => {
  for (const [cases, expected] of [
    [
      dollarCases,
      "1bd05569c54b23a6cb183088bf92db1e290f8f62fcacdbeb0cc71a6ab22c1e90",
    ],
    [
      mixedCases,
      "8cd379e8743a68cba087242b74c0cda742db94a4937944c5e11b4f2f8c74b835",
    ],
    [
      expressionCases(),
      "89e97cb337637b247a9d55d592fb4a19d22a9346a96577e41c864ef5b238b0ac",
    ],
    [
      monetaryCases(),
      "bda39440f94c95b0f437a4345bec19e27a2158a031632cb0b2c177c14b000055",
    ],
  ]) {
    const tuples = Array.from(
      cases,
      ({ id, input, target, blocked, spans }) => [
        id,
        input,
        target,
        blocked,
        spans,
      ],
    );
    // json-identity-contract: digest; owner: formatter oracle; reason: SHA-256 binds exact inputs, targets, block obligations and source ranges.
    const bytes = JSON.stringify(tuples);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
  }
});

test("dollar case IDs and source expectations are compatible with the historical inventory", () => {
  const existing = [
    ...fixtures,
    ...sentenceExamples,
    ...literalInputs.map((input, i) => ({
      stage: "layout",
      input,
      id: "literal-" + (i + 1),
    })),
  ];
  const additions = [
    ...dollarCases,
    ...expressionCases(),
    ...monetaryCases(),
    ...mixedCases,
  ].map(({ id, input, target }) => ({
    id,
    input,
    stage: "sentence",
    expected: { output: target },
  }));
  const merged = distinctInputs([...existing, ...additions]);
  assert.equal(merged.length, 694 + 839);
});

// Keep the signed-off historical tuples separate from the closed rule.
// Every price-only row has one prefix and one suffix sign in the same leaf.
function closedCase(row) {
  const { input, spans, id } = row;
  if (!spans.length)
    return {
      ...row,
      target: input,
      blocked: false,
      spans: [[input.indexOf("$"), input.lastIndexOf("$") + 1]],
    };
  // Two operators before their respective stops, or two stop-free
  // alternatives. The nonnumeric unit wins the tie.
  if (id === "03" || /\$2x(?:!|\^2)?→∞\$m\/s² for/u.test(input))
    return {
      ...row,
      spans: [[spans[0][1] - 1, input.lastIndexOf("$") + 1]],
      target: id === "03" ? input.replace(". See", ".\nSee") : input,
      blocked: id !== "03",
    };
  return row;
}

test("selected dollar spans preserve literal spelling and unrelated findings", () => {
  for (const { id, input, target, blocked, spans } of [
    ...dollarCases,
    ...expressionCases(),
    ...monetaryCases(),
    ...mixedCases,
  ].map(closedCase)) {
    const tree = parse(input);
    assert.deepEqual(
      [...inlineExpressions(input)].map((t) => [t.start, t.end]),
      spans,
      id,
    );
    const printed = printMarkdown(input, tree);
    for (const [a, b] of spans) assert(printed.includes(input.slice(a, b)), id);
    assert.deepEqual(
      auditSentenceLayout(input, tree).map((t) => [t.rule, t.line]),
      blocked || input !== target ? [["fused", 1]] : [],
      id,
    );
    const view = protectOpaqueLiterals(input, undefined, "lf");
    const marked = view.sentenceView?.() ?? view;
    assert.equal(
      marked.restore(formatSentences(marked.text, parse(marked.text), marked)),
      target,
      id,
    );
    assert.equal(formatSentences(input, tree), target, id);
    assert.equal(formatSentences(target, parse(target)), target, id);
  }
});

test("dollar review examples have exact check, format and repeat behavior through the SDK", async () => {
  for (const example of [...dollarCases, ...mixedCases]) {
    const row = closedCase(example);
    // The SDK also prints the unprotected arithmetic before sentence layout.
    if (row.id === "03")
      row.target = "Use $2 + ln x.\nSee f(x)$m/s^2. Alpha!Beta. I paid 5$.\n";
    await verifyDollarCase(row);
  }
});

test("independent products and exterior price stops follow adjacent-pair priority", async () => {
  const observations = [
    ["01a", "Solve $2  x y^2  =  8. Extra terms$.\n", false, 1],
    ["01b", "Solve $2 x y = N!M!$.\n", false, 1],
    [
      "02",
      "It costs $10 / month. Use (1)$E  =  mc^2$.\n",
      false,
      1,
      "It costs $10 / month.\nUse (1)$E  =  mc^2$.\n",
    ],
    ["03", "Use $2  || x ||$cm. Alpha!Beta. I paid 5$.\n", true, 1],
    ["04", "Price: $10 (24h access). Alpha!Beta. Use (1)$x$.\n", true, 1],
    ["05", "I bought a $10 T-shirt. Alpha!Beta. Use (1)$x$.\n", true, 1],
    ["06", "Compute $2  +  f (2|a:b| = 4). Case 2$.\n", false, 1],
    [
      "07",
      "Rate $5/h,$E  =  mc^2. Extra terms$.\n",
      false,
      1,
      "Rate $5/h,$E = mc^2.\nExtra terms$.\n",
    ],
    ["08a", "Compute $2πr^2/h. Case 2$.\n", false, 1],
    ["08b", "Compute $2xy!  +  3. Case 2$.\n", false, 1],
    ["09", "Compute $2x  +  ½yz. Case 2$.\n", false, 1],
    ["10", "Compute $2  +  ½x  +  \\$5  -  \\$3. Case 2$.\n", false, 1],
    ["11", "Compute $2  +  f (x^2)  +  \\$5  -  \\$3. Case 2$.\n", false, 1],
    ["12", "She said “Only $10!”\nAlpha!Beta. I paid 5$.\n", true, 2],
    ["13", "He said “Tickets cost $10+.”\nAlpha!Beta. Drinks (5$).\n", true, 2],
  ];
  for (const [id, input, blocked, line, target = input] of observations)
    await verifyDollarCase({ id, input, target, blocked, line });
});

test("established products and closed prices keep independent sentence outcomes", async () => {
  const observations = [
    ["01", "Price: $10 (12oz). Alpha!Beta. Use (1)$E  =  mc^2$.\n", true],
    ["02", "Compute $2  /  x! mod 5$.\n", false],
    ["03", "Compute $2x-yz.  Extra terms$.\n", false],
    ["04", "Parking costs $10 + \\$5 per ½h. Alpha!Beta. I paid 5$.\n", false],
    [
      "05",
      "Price: $10 + tax (per m^2) + \\$5 shipping. Alpha!Beta. I paid 5$.\n",
      false,
    ],
    ["06", "Parking costs $10 + tax for ½hr. Alpha!Beta. Use (1)$x$.\n", true],
    ["07", "I paid $10 a T-shirt + tax. Alpha!Beta. Use (1)$x$.\n", true],
    ["08a", "Compute $2  +  f (2x y). Case 2$.\n", false],
    ["08b", "Compute $2  +  ½x y. Case 2$.\n", false],
    ["09", "Check $2^2  ||  12. Case 2$.\n", false],
    ["10", "Compute $2  +  f (x || y). Case 2$.\n", false],
    ["11", "Compute $2/x  =  sin(30°)$ here.\n", false],
    [
      "12a",
      "Solve $2/x  =  4,$then pay 5$.\n",
      false,
      "Solve $2/x = 4,$then pay 5$.\n",
    ],
    [
      "12b",
      "Use $2/x  +  y,$then pay 5$.\n",
      false,
      "Use $2/x + y,$then pay 5$.\n",
    ],
    ["13", "Compute $2x′.  Case 2$.\n", false],
  ];
  for (const [id, input, blocked, target = input] of observations)
    await verifyDollarCase({ id, input, target, blocked });
});

test("symbolic division and postfix notation protect mixed dollars until currency is disambiguated", async () => {
  // Keep the historical bytes and price targets. A single-symbol divisor
  // and a factorial followed by an infix name and operand (as in 10! mod 5)
  // are both mathematical readings without interpreting an English verb.
  const ambiguous = [
    {
      id: "02a",
      input: "Only $10 / h! Save 5$.\n",
      target: "Only $10 / h!\nSave 5$.\n",
    },
    {
      id: "10a",
      input: "Only $10! save 5$.\n",
      target: "Only $10!\nsave 5$.\n",
    },
  ];
  for (const { id, input } of ambiguous) {
    assert.deepEqual(
      [...inlineExpressions(input)].map(({ start, end }) => [start, end]),
      [["Only ".length, input.length - ".\n".length]],
    );
    assert.equal(formatSentences(input, parse(input)), input);
    assert.deepEqual(auditSentenceLayout(input, parse(input)), []);
    await verifyDollarCase({ id, input, target: input, blocked: false });
  }

  // Escaping or moving the suffix removes the only eligible closer.
  for (const row of [
    ...ambiguous,
    dollarCases.find(({ id }) => id === "11a"),
    mixedCases.find(({ id }) => id === "dollar-mixed/imperative"),
  ]) {
    for (const ending of ["\\$", "prefix"]) {
      const disambiguate = (text) =>
        text.replace(/(\d+)\$(?=\.\n$)/u, (_, number) =>
          ending === "prefix" ? "$" + number : number + ending,
        );
      const source = disambiguate(row.input);
      const expected = disambiguate(row.target);
      assert.notEqual(source, row.input);
      assert.notEqual(expected, row.target);
      assert.deepEqual([...inlineExpressions(source)], [], source);
      assert.equal(formatSentences(source, parse(source)), expected);
      await verifyDollarCase({
        id: row.id + "/" + ending,
        input: source,
        target: expected,
        blocked: false,
      });
    }
  }
});

test("complete annotations and monetary endpoints produce correct diagnostics and exact bytes", async () => {
  const observations = [
    ["01", "Compute $2/x,  x  ≡  1 mod 5$.\n", false],
    [
      "02b",
      "Only $10 (tax included)! Save 5% today. Alpha!Beta. I paid 5$.\n",
      false,
    ],
    ["03", "Rate $5/h. Alpha!Beta. Use (1)$-2  +  ½x. See f(x)$.\n", true],
    ["04", "Price: $10 (24h a day). Alpha!Beta. Use (1)$x  +  y$.\n", true],
    ["05", "Rate: $10/month (tax included),$x  +  y$.\n", false],
    ["06", "Compute $2  x-yz  =  0$.\n", false],
    ["07", "Only $10!—today only. Alpha!Beta. I paid 5$.\n", false],
    ["08", "Compute $2  ⌊3x⌋. Case 2$.\n", false],
    ["09", "Compute $2  +  f (2πr). Case 2$.\n", false],
    ["10", "Compute $2  +  sin ½x. Case 2$.\n", false],
    ["11", "Compute $2  +  sin (x^2)  +  \\$5. Case 2$.\n", false],
    ["12", "Price: $10 (cash|card). Alpha!Beta. I paid 5$.\n", false],
    ["13", "Adjustable stand: $10 (0°-90°). Alpha!Beta. I paid 5$.\n", false],
  ];
  for (const [id, input, blocked, target = input] of observations)
    await verifyDollarCase({ id, input, target, blocked });
});

async function verifyDollarCase({ id, input, target, blocked, line = 1 }) {
  const expected = blocked ? [["fused", line, "info"]] : [];
  for (const [mode, content] of [
    ["check", input],
    ["format", input],
    ["format", target],
    ["check", target],
  ]) {
    const changed = content !== target;
    const result = await processLogicalDocument({
      root,
      mode,
      path: "docs/sentence-example.md",
      content: Buffer.from(content),
    });
    assert.deepEqual(result.errors, [], id);
    assert.deepEqual(result.writtenPaths, [], id);
    const pending = mode === "check" && changed;
    assert.equal(result.exitCode, Number(pending), id);
    assert.deepEqual(
      result.diagnostics.map((t) => [t.rule, t.line, t.severity]),
      pending ? [["layout", 1, "error"]] : expected,
      id,
    );
    assert.equal(
      Buffer.from(result.document.contentBase64, "base64").toString("utf8"),
      mode === "check" ? content : target,
      id,
    );
  }
}

test("the reviewed reader keeps exact mathematical spellings and price refusals", async () => {
  const examples = [
    [
      "01a",
      "Compute $0.1234  +  x = 0$.\n",
      "Compute $0.1234  +  x = 0$.\n",
      false,
    ],
    [
      "01b",
      "It costs $10/month. Alpha!Beta. I paid 0.1234$.\n",
      "It costs $10/month. Alpha!Beta. I paid 0.1234$.\n",
      false,
    ],
    [
      "02",
      "Use $2|x:(y+1)| = 4 +$a  +  b$.\n",
      "Use $2|x:(y+1)| = 4 +$a  +  b$.\n",
      false,
    ],
    [
      "03",
      "It costs $10/month. Alpha!Beta. Use (1)$sin  x  =  c mod 5$.\n",
      "It costs $10/month. Alpha!Beta. Use (1)$sin  x  =  c mod 5$.\n",
      true,
    ],
    [
      "04",
      "Price: $10 | Discount: \\$5. Alpha!Beta. I paid 5$.\n",
      "Price: $10 | Discount: \\$5. Alpha!Beta. I paid 5$.\n",
      false,
    ],
    [
      "05",
      "Price: $10 | Stock: =5. Alpha!Beta. Use x=$a  +  b$.\n",
      "Price: $10 | Stock: =5. Alpha!Beta. Use x=$a  +  b$.\n",
      true,
    ],
    [
      "06a",
      "Price: $10/month | Stock: <=5. Alpha!Beta. Use x=$a  +  b$.\n",
      "Price: $10/month | Stock: <=5. Alpha!Beta. Use x=$a  +  b$.\n",
      true,
    ],
    [
      "06b",
      "Price: $10 (tax included) | Note: Alpha!Beta | Discount -5$.\n",
      "Price: $10 (tax included) | Note: Alpha!Beta | Discount -5$.\n",
      false,
    ],
    [
      "07a",
      "Price: $10/m^2. Alpha!Beta. Use x=$a  +  b$.\n",
      "Price: $10/m^2. Alpha!Beta. Use x=$a  +  b$.\n",
      true,
    ],
    [
      "07b",
      "Price: $10/m^2. Alpha!Beta. I paid 5$.\n",
      "Price: $10/m^2. Alpha!Beta. I paid 5$.\n",
      false,
    ],
    [
      "08",
      "Use $2  +  ln x. See f(x)$cm^2. Alpha!Beta. I paid 5$.\n",
      "Use $2 + ln x.\nSee f(x)$cm^2. Alpha!Beta. I paid 5$.\n",
      false,
    ],
    [
      "09",
      "Price: $10 (non-refundable). Alpha!Beta. Use x=$a  +  b$.\n",
      "Price: $10 (non-refundable). Alpha!Beta. Use x=$a  +  b$.\n",
      true,
    ],
    [
      "10b",
      "Compute $2  +  3! mod 5. See Eq. 3$.\n",
      "Compute $2  +  3! mod 5. See Eq. 3$.\n",
      false,
    ],
    [
      "11",
      "Compute $2  +  ln x. See Eq. 3$.\n",
      "Compute $2  +  ln x. See Eq. 3$.\n",
      false,
    ],
    [
      "12",
      "Use $2  +  (x). Extra terms$.\n",
      "Use $2  +  (x). Extra terms$.\n",
      false,
    ],
    [
      "13a",
      "Compute $2|x:(y+1)|^2  =  4. Case 2$.\n",
      "Compute $2|x:(y+1)|^2  =  4. Case 2$.\n",
      false,
    ],
    [
      "13b",
      "Compute $2|x:(y+1)|!  =  4. Case 2$.\n",
      "Compute $2|x:(y+1)|!  =  4. Case 2$.\n",
      false,
    ],
    [
      "15",
      "Rate $5/h. Use x=$-2  +  ln x. See f(x)$cm. Alpha!Beta. I paid 5$.\n",
      "Rate $5/h. Use x=$-2  +  ln x. See f(x)$cm. Alpha!Beta. I paid 5$.\n",
      true,
    ],
  ];
  for (const [id, input, target, blocked] of examples)
    await verifyDollarCase({ id, input, target, blocked });
});

test("adjacent charges and symbolic coefficients agree with the closed rule", async () => {
  for (const [id, input, blocked, target = input] of [
    [
      "01",
      "It costs $10 a month + tax. Use (1)$E  =  mc^2$.\n",
      false,
      "It costs $10 a month + tax.\nUse (1)$E  =  mc^2$.\n",
    ],
    ["02a", "Only $10 + \\$5! Alpha!Beta. I paid 5$.\n", false, undefined],
    [
      "02b",
      "Only $10k! + \\$5 tax. Alpha!Beta. I paid 5$.\n",
      false,
      undefined,
    ],
    [
      "03",
      "Price: $10 (per m^2) + \\$5 shipping. Alpha!Beta. I paid 5$.\n",
      false,
      undefined,
    ],
    [
      "04",
      "Price: $10 + ½hr of labor. Use (1)$E  =  mc^2$.\n",
      false,
      "Price: $10 + ½hr of labor.\nUse (1)$E  =  mc^2$.\n",
    ],
    ["05", "Compute $2x-y.  Extra terms$.\n", false, undefined],
    ["06", "Use $2  +  f (2x). Case 2$.\n", false, undefined],
    ["07", "Compute $2  /  x^{1/2}. Case 2$.\n", false, undefined],
    ["08", "Compute $2  +  x = 4,$ where x is real.\n", false, undefined],
    ["09", "Compute $2  +  x^2|_{x=3}  =  11$.\n", false, undefined],
    [
      "10",
      "Rate $5/h. Use (1)$\\boxed{2 | n  :⇔  n \\bmod 2 = 0}$.\n",
      false,
      "Rate $5/h.\nUse (1)$\\boxed{2 | n  :⇔  n \\bmod 2 = 0}$.\n",
    ],
    ["11", "Check $2^2  ||  12$ for exact divisibility.\n", false, undefined],
    ["12", "Compute $2（|x|,  |y|）. Case 2$.\n", false, undefined],
  ])
    await verifyDollarCase({ id, input, target, blocked });
});

test("terminal ownership preserves complete formulas and exterior diagnostics", async () => {
  const literal = [
    "Use $2  (x + 1). Case 2$.\n",
    "Compute $2  /  x^{n+1}. Case 2$.\n",
    "Define $2 | n  :<=>  n \\bmod 2 = 0. Case 2$.\n",
    "Compute $2  ^  3!$.\n",
    "Compute $2  +  ⌊x⌋  =  3$.\n",
    "Compute $2  ∈  [1, 3)$ here.\n",
    "Use $2  +  \\frac{2|x|}{3}  =  4$.\n",
    "Compute $2  +  (x + {}\\sqrt{3}) =  4$.\n",
    "Use $2 \\text{sq.  ft.}$ per panel.\n",
    "Use $2  +  3  +  …  +  n$.\n",
    "Use $2  +  3  +  ...  +  n$.\n",
  ];
  const prices = [
    "The fee ($10/month) is final. Alpha!Beta. Use x=$a  +  b$.\n",
    "Tickets cost $10 + tax (per ticket). Alpha!Beta. I paid 5$.\n",
    "It costs $10/month. Alpha!Beta. Use (1)$sin  x  +  cos 2$.\n",
    "Price: $10 per ticket → Buy now. Alpha!Beta. I paid 5$.\n",
    "Only $10! Alpha!Beta. Discount ($-5).\n",
    "Only $10 + tax! Save 5% today. Alpha!Beta. I paid 5$.\n",
    "Tickets cost $10 + \\$5 shipping + \\$2 tax. Alpha!Beta. I paid 5$.\n",
    "Tickets cost $10/month!! Alpha!Beta. I paid 5$.\n",
    "Tickets cost $10/month... Alpha!Beta. I paid 5$.\n",
    "Price: $10 | Note: Alpha!Beta | Total = USD 5$.\n",
    "Entry costs $10 + ½ the usual fee. Alpha!Beta. I paid 5$.\n",
  ];
  for (const input of [...literal, ...prices]) {
    // A separate formula or a signed numeric opener leaves Alpha!Beta exposed.
    const blocked =
      prices.includes(input) &&
      (input.includes("Use ") || input.includes("Discount ($-5)"));
    await verifyDollarCase({ id: input, input, target: input, blocked });
  }
});

test("default document worker checks dense and deeply nested expressions without a higher heap limit", async () => {
  const n = 750_000;
  for (const body of [
    "x+".repeat(n) + "x",
    "x+".repeat(n),
    "(".repeat(n) + "x" + ")".repeat(n),
  ]) {
    const text = "Sum $" + body + "$.\n";
    assert.ok(Buffer.byteLength(text) < 2 * 1024 * 1024);
    for (let pass = 0; pass < 2; pass++) {
      const result = await processLogicalDocument({
        root,
        mode: "check",
        path: "docs/sentence-example.md",
        content: Buffer.from(text),
      });
      assert.deepEqual(result.errors, []);
      assert.equal(result.exitCode, 0);
      assert.deepEqual(result.writtenPaths, []);
      assert.deepEqual(
        result.diagnostics.map((t) => [t.rule, t.line]),
        [["quality/long-prose-line", 1]],
      );
      assert.ok(
        Buffer.from(result.document.contentBase64, "base64").equals(
          Buffer.from(text),
        ),
      );
    }
  }
});
