// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  literalBlocks,
  protectOpaqueLiterals,
} from "../src/literal-protection.js";
import { parse } from "../src/analysis.js";

test("tag ownership work scales with the source, including distinct unpaired code openers", () => {
  function measure(count) {
    const text =
      Array.from(
        { length: count },
        (_, i) =>
          "Alpha!Beta. <code id=" + String(i).padStart(4, "0") + ">\n\n",
      ).join("") + "Use <code>one\ntwo</code>.\n";
    const tree = parse(text);
    const get = Map.prototype.get;
    let reads = 0;
    try {
      Map.prototype.get = function (key) {
        if (key === "id") reads++;
        return get.call(this, key);
      };
      literalBlocks(text, tree);
    } finally {
      Map.prototype.get = get;
    }
    return reads;
  }
  const small = measure(500),
    large = measure(1000);
  assert.ok(large <= 2 * small + 1000, JSON.stringify({ small, large }));
});

test("a comment mask keeps the original block kind for list continuation checks", () => {
  for (const [html, expected] of [
    ["<!-- standalone -->", true],
    ["<!-- first\n  second -->", true],
    ["<div>text</div>", false],
    ["<!-- hidden -->after", false],
  ]) {
    const text = "- Text\n\n  " + html + "\n\n  Continue.\n";
    const view = protectOpaqueLiterals(text, undefined, "lf");
    const offset = view.text.indexOf("<!-- MQ_OPAQUE_");
    assert.ok(offset > 0);
    assert.equal(view.inlineHtml.get(offset)?.blockComment, expected, html);
    assert.equal(view.restore(view.text), text);
  }
});

test("many opaque spans preserve order, literal bytes and normalized physical endings", () => {
  const source =
    "---\r\ntitle: 'Raw  '\r\n---\r\n\r\n" +
    Array.from(
      { length: 1500 },
      (_, index) =>
        `- <a id="${index}"></a> Value ${index}.\r\n  Continue.\r\n`,
    ).join("\r\n") +
    "\r\n`literal \r\n bytes`\r\n";
  const protectedLiterals = protectOpaqueLiterals(source, undefined, "lf");
  const printed = protectedLiterals.text.replaceAll("\r\n", "\n");
  assert.equal(
    protectedLiterals.restore(printed),
    source.replaceAll("\r\n", "\n"),
  );
  assert.equal(
    protectedLiterals.restore(printed),
    source.replaceAll("\r\n", "\n"),
  );
  const markers = protectedLiterals.text.match(/MQ_OPAQUE_[a-f0-9]+_\d+/gu);
  assert.equal(markers.length, 3002);
  assert.equal(new Set(markers).size, markers.length);
  for (const changed of [
    printed.replace(markers[1], markers[2]),
    printed + markers[1],
    printed.replace(markers[1], "missing"),
    printed.replace(`data-mq="${markers[1]}"`, `changed="${markers[1]}"`),
  ]) {
    assert.throws(() => protectedLiterals.restore(changed), {
      code: "PRESERVATION",
    });
  }
});

test("only genuine inline opening tags supply break offsets after masking", () => {
  const source =
    '🪶 <!-- note --> <kbd>Next</kbd> <div\n id="block">Block</div> <br>\n';
  const masked = protectOpaqueLiterals(source, undefined, "lf");
  const wrappers = [...masked.text.matchAll(/<span data-mq=/gu)].map(
    (match) => match.index,
  );
  assert.equal(wrappers.length, 6);
  assert.deepEqual(
    [...masked.inlineHtml]
      .filter(([, kind]) => kind.canBreak)
      .map(([offset]) => offset),
    [wrappers[1], wrappers[5]],
  );
  assert.deepEqual(masked.inlineHtml.get(wrappers[0]), {
    comment: true,
    canBreak: false,
    hasWord: true,
    literal: false,
    end: wrappers[1] - 1,
  });
  assert.equal(masked.restore(masked.text), source);
});

test("opaque restoration rejects unowned protection markers", () => {
  const source = '<a id="first"></a> Alpha.\n';
  const protectedLiterals = protectOpaqueLiterals(source, undefined, "lf");
  const marker = protectedLiterals.text.match(/MQ_OPAQUE_[a-f0-9]+_\d+/u)[0];
  assert.throws(
    () =>
      protectedLiterals.restore(
        protectedLiterals.text + marker.replace(/_0$/u, "_999"),
      ),
    { code: "PRESERVATION" },
  );
});
