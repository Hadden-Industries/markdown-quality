// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { ESLint } from "eslint";
import markdown from "@eslint/markdown";
import { parse } from "../src/analysis.js";
import { createInlineRules } from "../src/markdown-inline-rules.js";
import { lintDefaults, packageConfigurationDefaults } from "../src/preset.js";

const names = [
  "no-bare-urls",
  "no-invalid-label-refs",
  "no-missing-label-refs",
  "no-reversed-media-syntax",
  "no-space-in-emphasis",
  "no-missing-atx-heading-space",
  "no-reference-like-urls",
];
const oracle = new ESLint({
  overrideConfigFile: true,
  ignore: false,
  overrideConfig: [
    {
      files: [() => true],
      plugins: { markdown },
      language: "markdown/gfm",
      languageOptions: { frontmatter: "yaml" },
      linterOptions: { noInlineConfig: true },
      rules: Object.fromEntries(
        names.map((name) => {
          const rule = "markdown/" + name;
          return [rule, lintDefaults[rule]];
        }),
      ),
    },
  ],
});

function direct(text) {
  const tree = parse(text);
  const findings = [];
  const rules = createInlineRules({
    text,
    tree,
    config: packageConfigurationDefaults,
    emit(name, offset) {
      const rows = text.slice(0, offset).split(/\r\n|\r|\n/u);
      findings.push(["markdown/" + name, rows.length, rows.at(-1).length + 1]);
    },
  });
  const work = [[tree, undefined]];
  while (work.length) {
    const [node, parent] = work.pop();
    rules.visit(node, parent);
    for (let index = (node.children?.length ?? 0) - 1; index >= 0; index--)
      work.push([node.children[index], node]);
  }
  rules.finish();
  return findings.sort();
}

for (const [family, examples] of [
  [
    "label references",
    [
      "[x]",
      "[x][]",
      "[][target]",
      "[][ ]",
      "][ ]",
      "[*label*][ ]",
      "🗺️ [Label][missing]",
      "[x][ ][]",
      "[ x ]\n\n[x]: /root",
      "[LINK]\n\n[link]: /root",
      "> [!WARNING]\n> Alert body.",
      "[a\\[b][\\]x]",
      "a [x][ \r\n ] b",
    ],
  ],
  [
    "reversed media",
    [
      "(_label_)[url]",
      "(![Photo](img.png))[url]",
      "prefix (one (two))[url]",
      "(outer (inside)[id])[url]",
      "(outer (inside (deeper)))[url]",
      "(a)[x](b)",
      "(a)(b)[c]",
      "(a)[x(y)]",
      "!(alt)[path]",
      "\\(x\\)[y]",
      "((x\\\n))[a]",
    ],
  ],
  [
    "emphasis and heading openings",
    [
      "See ** bad** and *bad *.",
      "See __ bad__ and _bad _.",
      "See ~~ bad ~~.",
      "See \\***foo***.",
      "One **** abc****",
      "See * ![x](id) *.",
      "##Heading\r\n#Another",
      "There\n##Heading",
      "> ##Heading",
      "> Word\n> ##Heading",
      "#######Skip",
      "## End##",
    ],
  ],
  [
    "bare URLs and resource destinations",
    [
      "Visit https://example.test.",
      "<span>https://example.test</span>",
      "<span>https://example.test",
      "Use *https://example.test*.",
      "https://example.test and a@b.test.",
      "<https://example.test>",
      "<b><i>a.test www.example.test</i></b>",
      "<br>https://example.test<br>",
      "| www.example.test |\n| --- |",
      "[x](id)\n\n[id]: /other",
      '[Guide](doc\n"Read this")\n\n[doc]: /other',
      '[Guide](doc\r\n"Read this")\r\n\r\n[doc]: /other',
      '![Guide](doc\n "Read this")\n\n[doc]: /other',
      "[x](<id>)\n\n[id]: /other",
      "[x](<id>)\n\n[<id>]: /other",
      "[x](ID)\n\n[id]: /other",
      "![x](id)\n\n[id]: /other",
      '[x](id "tit\\"le")\n\n[id]: /other',
      "[x](id(a))\n\n[id(a)]: /other",
      '[x](id\n"title")\n\n[id]: /other',
      '[x](id\n "title")\n\n[id]: /other',
      "[x](i&amp;d)\n\n[i&amp;d]: /other",
      "[nested [x]](id)\n\n[id]: /other",
    ],
  ],
]) {
  test("inline rule coordinates agree for " + family, async () => {
    for (const body of examples) {
      const text = body + "\n";
      const [reference] = await oracle.lintText(text, {
        filePath: "inline.md",
      });
      assert.deepEqual(
        direct(text),
        reference.messages
          .map(({ ruleId, line, column }) => [ruleId, line, column])
          .sort(),
        JSON.stringify(body),
      );
    }
  });
}

test("the title of a box is no missing label", () => {
  for (const text of [
    ":::note[Title]\nText.\n:::\n",
    "One.\n\n> :::: tip[One two]\n> Text.\n> ::::\n",
    "One\r\n:::note[Title]{.wide}\r\nTwo\r\n",
  ])
    assert.deepEqual(direct(text), [], text);
  for (const [text, line, column] of [
    ["Use :::note[label] here.\n", 1, 13],
    [":::note [label]\n", 1, 10],
    [":::note[Title] and [label]\n", 1, 21],
    ["::note[label]\n", 1, 8],
  ])
    assert.deepEqual(direct(text), [
      ["markdown/no-missing-label-refs", line, column],
    ]);
});

test("many labels behind a long line need no search through that line", () => {
  // Looking back to the start of the document for each label took minutes.
  const text =
    "\x60" +
    "x".repeat(1_450_000) +
    "\x60\n\n{{ page.links }}\n[x]: https://example.com/\n\n" +
    "[x] ".repeat(140_000).trim() +
    "\n";
  assert.deepEqual(direct(text), []);
});

test("very many commands in one line need no argument list of that size", () => {
  assert.deepEqual(direct("{##}".repeat(500_000) + "\n"), []);
});

test("a link definition below a template command defines its label", () => {
  for (const text of [
    "See [b C][] and [e].\n\n{% include a.md %}\n[B  c]: https://d.e/\n[e]: f\n",
    "- [a]: {{ site.url }}/b\n  [c]: {{ d }} https://e.f/\n",
    "One\r\n{{ a }}\r\n[b]: <https://c.d/>\r\n",
    "{{ a }}\n[{{ b }} c\\]d]: https://e.f/\n",
    "{% a %}\n[b]: <https://c.d/e\\>f>\n[g]: {{ h }}\n\nSee [b] and [g].\n",
    // The next line can be a title, but the definition does not need one.
    '{% a %}\n[b]: c\n"D" e.\n\nSee [b].\n',
    '{% a %}\n[b]: c\n"D"\n[e]: f\n\nSee [b] and [e].\n',
    // The command above can have several lines, even with a blank one.
    '{% a\nb="c" %}\n[d]: https://e.f/\n[g]: h\n\nSee [d] and [g].\n',
    '{% a\n\nb="c" %}\n[d]: https://e.f/\n\nSee [d].\n',
    '{% a %}\n[b]: c "<code>d\ne</code>"\n[f]: g\n\nSee [b] and [f].\n',
  ])
    assert.deepEqual(direct(text), [], text);
  // A definition has to be complete in its own line.
  for (const text of [
    '{% assign a = "b" %}\n[c]:\n\nSee [c].\n',
    "{% a %}\n[c]: d e\n\nSee [c].\n",
    "{% a %}\n[c]: d_(e\n\nSee [c].\n",
    "{% a %}\n[c]:\n{{ d }}\nSee [c].\n",
    '{% a %}\n[c]: d "{{ e }}\nf"\nSee [c].\n',
  ])
    assert.deepEqual(direct(text), [
      ["markdown/no-missing-label-refs", 2, 2],
      ["markdown/no-missing-label-refs", 4, 6],
    ]);
  // Only a command can turn a line inside a paragraph into a definition.
  assert.deepEqual(direct("{{ a }}\nOne\n[b]: https://c.d/\n"), [
    ["markdown/no-bare-urls", 3, 6],
    ["markdown/no-missing-label-refs", 3, 2],
  ]);
  assert.deepEqual(direct("{{ a }}\n[{{ b[0] }}]: https://c.d/\n"), [
    ["markdown/no-missing-label-refs", 2, 7],
  ]);
  assert.deepEqual(direct("{{ a }}\n[b]: c\n\nhttps://d.e/ and [f]\n"), [
    ["markdown/no-bare-urls", 4, 1],
    ["markdown/no-missing-label-refs", 4, 19],
  ]);
});

test("inline rules retain authored positions through inline structure", () => {
  assert.deepEqual(direct("[*label*][ ]\n"), [
    ["markdown/no-invalid-label-refs", 1, 10],
    ["markdown/no-missing-label-refs", 1, 11],
  ]);
  assert.deepEqual(direct("🗺️ [Label][missing]\n"), [
    ["markdown/no-missing-label-refs", 1, 13],
  ]);
  assert.deepEqual(direct("(outer (inside)[id])[url]\n"), [
    ["markdown/no-missing-label-refs", 1, 17],
    ["markdown/no-missing-label-refs", 1, 22],
    ["markdown/no-reversed-media-syntax", 1, 1],
  ]);
});
