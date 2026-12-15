// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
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
