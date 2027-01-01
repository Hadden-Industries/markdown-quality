// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import GithubSlugger from "github-slugger";
import { parse } from "../src/analysis.js";
import { collectAnchors } from "../src/anchors.js";
import { createHeadingAnchorAllocator } from "../src/heading-slug.js";

test("Markdown and HTML headings share source-order suffix allocation", () => {
  const tree = parse(
    [
      "# Top",
      "# Café_One",
      "# Café_One-1",
      "",
      "<h2>Café_One</h2>",
      "",
      "# Café_One-2",
      "# Display name {#Café_One}",
      "# !!!",
      "# ???",
      "",
      '<span id="Café_One"></span>',
      "",
    ].join("\n"),
  );
  const anchors = collectAnchors(tree);
  assert.deepEqual(anchors.generated, [
    "top",
    "café_one",
    "café_one-1",
    "café_one-2",
    "café_one-2-1",
    "café_one-3",
    "",
    "-1",
  ]);
  assert.deepEqual(anchors.explicit, [["Café_One", 1]]);
  assert.deepEqual(
    anchors.headings.map(({ anchor }) => anchor),
    ["top", "café_one", "café_one-1", "café_one-2-1", "café_one-3", "", "-1"],
  );
  assert.deepEqual(collectAnchors(tree), anchors);
});

test("heading text preserves Unicode 13 character classes and space semantics", () => {
  const cases = [
    ["É  A_B-C", "é--a_b-c"],
    ["[A] ‘B’ C!? @D=E", "a-b-c-de"],
    ["Ｘ—Y‿Z", "ｘy‿z"],
    ["A\u00a0B\tC\u2028D\u2029E", "abcde"],
    ["A\u200dB\u0378C\ue000D", "abcd"],
    ["²٣ⅣⒶ", "٣ⅳⓐ"],
    ["Ι\u0308 𐐀汉", "ι\u0308-𐐨汉"],
    ["𖩰A😀🫠B𐐀", "ab𐐨"],
  ];
  for (const [heading, expected] of cases) {
    const anchors = collectAnchors(parse(`# ${heading}\n`));
    assert.deepEqual(anchors.generated, ["top", expected], heading);
  }
});

test("generated heading anchors agree with the development oracle", () => {
  const headings = [
    "NOTE-1",
    "Note",
    "NOTE",
    "Note-2",
    "Note-2-1",
    "Note-2",
    "Note",
    "__proto__",
    "__proto__",
    "Constructor",
    "Constructor",
    "!!!",
    "???",
    "-1",
    "...",
    "Établir  une règle",
    "👩\u200d🔬 Ⓐ Ⅷ ²",
    "𐐀 𝔼 𖩰 𠀀",
    "ΣΙΣ İ e\u0301",
    "A\u034fB\u00a0C\u200dD",
    "A\ud800B\udfffC",
    ...Array.from(
      { length: 32 },
      (_, index) =>
        `Rune ${String.fromCodePoint(0x16a60 + index)} ${String.fromCodePoint(0x10420 + index)}`,
    ),
  ];
  const oracle = new GithubSlugger();
  const allocateHeadingAnchor = createHeadingAnchorAllocator();
  for (const heading of headings)
    assert.equal(allocateHeadingAnchor(heading), oracle.slug(heading), heading);
});
