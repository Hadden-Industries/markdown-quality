// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import markdown from "@eslint/markdown";
import { parse } from "../src/analysis.js";
import { collectAnchors, createFragmentResolver } from "../src/anchors.js";

const parserViews = [
  ["product", parse],
  [
    "lint plugin",
    (text, syntax) => {
      const result = markdown.languages.gfm.parse(
        { path: "fixture.md", body: text },
        { languageOptions: syntax },
      );
      assert.equal(result.ok, true);
      return result.ast;
    },
  ],
];

function assertSpan(node, start, end) {
  const coordinates = ({ line, column, offset }) => [line, column, offset];
  assert.deepEqual(coordinates(node.position.start), start);
  assert.deepEqual(coordinates(node.position.end), end);
}

for (const [view, parseView] of parserViews) {
  test(`${view} preserves opaque front matter and resumes at the original position`, () => {
    const cases = [
      ["yaml", "---", "# Hidden", 16, 18],
      ["toml", "+++", 'title = "# Hidden"', 26, 28],
      ["json", "---", '{"title":"[Opaque][id]"}', 32, 34],
    ];
    for (const [
      frontmatter,
      fence,
      value,
      metadataEnd,
      headingStart,
    ] of cases) {
      const input = `${fence}\n${value}\n${fence}\n\n# Visible\n`;
      const { children } = parseView(input, { frontmatter });
      assert.deepEqual(
        children.map((node) => node.type),
        [frontmatter, "heading"],
      );
      const [metadata, heading] = children;
      assert.equal(metadata.value, value);
      assertSpan(metadata, [1, 1, 0], [3, 4, metadataEnd]);
      assertSpan(heading, [5, 1, headingStart], [5, 10, headingStart + 9]);
      assert.equal(heading.children[0].value, "Visible");
    }

    // The same YAML-looking input exposes a real heading when recognition is off.
    const { children } = parseView("---\n# Hidden\n---\n\n# Visible\n", {
      frontmatter: false,
    });
    assert.deepEqual(
      children.map((node) => node.type),
      ["thematicBreak", "heading", "thematicBreak", "heading"],
    );
    assertSpan(children[1], [2, 1, 4], [2, 9, 12]);
    assert.equal(children[1].children[0].value, "Hidden");
  });

  test(`${view} preserves GFM nodes, reference identities and source positions`, () => {
    const input = [
      "# Routes 🧭",
      "",
      "> - [x] ~stale~ [Map][ Route ]",
      "",
      "| A | B |",
      "| - | - |",
      "| x | y |",
      "",
      "[^note]: See https://example.com.",
      "",
      "[Route]: ./map.md#trail",
      "",
      "Footnote[^note].",
      "",
    ].join("\r\n");
    const { children } = parseView(input, { frontmatter: false });
    assert.deepEqual(
      children.map((node) => node.type),
      [
        "heading",
        "blockquote",
        "table",
        "footnoteDefinition",
        "definition",
        "paragraph",
      ],
    );
    const [heading, quote, table, note, definition, lastParagraph] = children;
    assertSpan(heading, [1, 1, 0], [1, 12, 11]);
    const item = quote.children[0].children[0];
    assert.equal(item.type, "listItem");
    assert.equal(item.checked, true);
    const [deletion, , reference] = item.children[0].children;
    assert.equal(deletion.type, "delete");
    assertSpan(deletion, [3, 9, 23], [3, 16, 30]);
    assert.equal(reference.type, "linkReference");
    assert.equal(reference.referenceType, "full");
    assert.equal(reference.identifier, "route");
    assertSpan(reference, [3, 17, 31], [3, 31, 45]);
    assert.equal(definition.identifier, "route");
    assert.equal(definition.url, "./map.md#trail");
    assertSpan(definition, [11, 1, 121], [11, 24, 144]);
    assert.deepEqual(
      table.children.map((row) =>
        row.children.map((cell) => cell.children[0].value),
      ),
      [
        ["A", "B"],
        ["x", "y"],
      ],
    );
    assertSpan(table, [5, 1, 49], [7, 10, 80]);
    assert.equal(note.identifier, "note");
    const autolink = note.children[0].children[1];
    assert.equal(autolink.type, "link");
    assert.equal(autolink.url, "https://example.com");
    assertSpan(autolink, [9, 14, 97], [9, 33, 116]);
    const footnote = lastParagraph.children[1];
    assert.equal(footnote.type, "footnoteReference");
    assert.equal(footnote.identifier, "note");
    assertSpan(footnote, [13, 9, 156], [13, 16, 163]);

    // An offset-only change must be visible even when the line and column agree.
    const shifted = structuredClone(reference);
    shifted.position.start.offset++;
    assert.throws(() => assertSpan(shifted, [3, 17, 31], [3, 31, 45]), {
      code: "ERR_ASSERTION",
    });
  });
}

test("parsed anchors allocate around collisions and retain explicit ambiguity", () => {
  const input = [
    "# Note",
    "# Note-1",
    "# Note",
    "# `Label` {#Note}",
    "",
    '<a id="note"></a>',
    "",
    '<a name="note"></a>',
    "",
    '<a id="Exact"></a>',
    "",
    "<h2>Note</h2>",
    "",
  ].join("\n");
  const anchors = collectAnchors(parse(input));
  assert.deepEqual(anchors, {
    generated: ["top", "note", "note-1", "note-2", "note-3", "note-4"],
    explicit: [
      ["note", 2],
      ["Exact", 1],
    ],
    headings: [
      { ordinal: 1, line: 1, column: 1, anchor: "note" },
      { ordinal: 2, line: 2, column: 1, anchor: "note-1" },
      { ordinal: 3, line: 3, column: 1, anchor: "note-2" },
      { ordinal: 4, line: 4, column: 1, anchor: "note-3" },
    ],
  });
  const resolve = createFragmentResolver(anchors);
  assert.equal(resolve("note"), "ambiguous");
  assert.equal(resolve("NOTE"), "resolved");
  assert.equal(resolve("Exact"), "resolved");
  assert.equal(resolve("exact"), "missing");
  assert.equal(resolve("label"), "missing");
});
