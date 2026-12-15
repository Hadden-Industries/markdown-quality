// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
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
