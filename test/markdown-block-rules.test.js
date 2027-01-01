// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import markdown from "@eslint/markdown";
import { ESLint } from "eslint";
import { parse } from "../src/analysis.js";
import { createBlockRules } from "../src/markdown-block-rules.js";
import { lintDefaults } from "../src/preset.js";

const names = [
  "fenced-code-language",
  "fenced-code-meta",
  "heading-increment",
  "no-duplicate-definitions",
  "no-duplicate-headings",
  "no-empty-definitions",
  "no-empty-images",
  "no-empty-links",
  "no-html",
  "no-missing-link-fragments",
  "no-multiple-h1",
  "no-unused-definitions",
  "require-alt-text",
  "table-column-count",
];
const lint = Object.fromEntries(
  names.map((name) => [`markdown/${name}`, "error"]),
);
const rules = Object.fromEntries(
  Object.keys(lint).map((id) => [
    id,
    Array.isArray(lintDefaults[id])
      ? ["error", ...lintDefaults[id].slice(1)]
      : "error",
  ]),
);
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
      rules,
    },
  ],
});

function locations(text) {
  const tree = parse(text);
  const findings = [];
  const blockRules = createBlockRules({
    text,
    tree,
    config: { lint },
    emit(name, at) {
      let line, column;
      if (typeof at === "number") {
        const lines = text.slice(0, at).split(/\r\n|[\r\n]/u);
        line = lines.length;
        column = lines.at(-1).length + 1;
      } else ({ line, column } = at);
      findings.push([
        name === "parse" ? name : `markdown/${name}`,
        line,
        column,
      ]);
    },
  });
  function visit(node, parent) {
    blockRules.visit(node, parent);
    for (const child of node.children ?? []) visit(child, node);
  }
  visit(tree, null);
  blockRules.finish();
  return findings;
}

const sortFindings = (items) =>
  items.sort(
    (a, b) => a[1] - b[1] || a[2] - b[2] || a[0].localeCompare(b[0], "en"),
  );

for (const [label, text] of [
  [
    "numeric text before an HTML image",
    '<div>I <3 <img src="heart.png"></div>\n',
  ],
  [
    "unquoted anchor retains its trailing slash",
    '<img alt="Chart" id=chart/>\n\n[Chart](#chart/)\n',
  ],
  [
    "indented, untagged and annotated fences",
    "    indented\n\n> ~~~\n> content\n> ~~~\n\n```js\ncode\n```\n\n```js title\ncode\n```\n",
  ],
  [
    "headings and front matter",
    "---\ntitle: Page\n---\n\n## First\n\n#### Jump\n\n## [First](/one)\n\n## [First](/two)\n\n# Main\n\n<h1>HTML main</h1>\n\n# Main\n",
  ],
  [
    "normalized definition IDs and empty footnotes",
    "[One][ID]\n\n[id]: /one\n[ID]: /two\n[//]: <>\n[blank]: #\n\nNote[^used].\n\n[^used]: Text.\n[^empty]: <!-- a remark -->\n[^used]: Repeated.\n",
  ],
  [
    "links, images and their references",
    "[Blank](#) ![Blank](#) ![](x.png) ![ ][ref]\n\n[ref]: x.png\n",
  ],
  [
    "HTML tag text and comments",
    "<div data-title=\">\">\n<!-- <img src='comment.png'> -->\n<P><img src='missing.png' /></P>\n<img alt> <img alt = ''> <img alt=hello> <img alt='  '> <img aria-hidden='true'>\n</div>\n",
  ],
  [
    "fragments, custom IDs and legacy HTML names",
    '# Page {#One}\n\n# Next\n\n# Next\n\n<h2>HTML <em>Title</em></h2>\n<div name=Other id=""></div>\n\n[A](#ONE) [B](#next-1) [C](#html-title) [D](#OTHER) [E](#L3C2-L4) [F](#bad%ZZ).\n\n[unused-fragment]: #missing\n',
  ],
  [
    "short, long and complete table rows",
    "| Column A | Column B |\n| --- | --- |\n| one |\n| one | two | three |\n| one | two |\n",
  ],
  [
    "recognized directives mixed with regular comments",
    "<!--eslint-disable-->\n\n> <div>\r\n> <!-- eslint-disable-line markdown/no-html -->\r\n> </div>\r\n\n<!-- eslint-disable-other -->\n\n<!-- eslint-env node -->\n\n<!-- eslint markdown/no-html: off -->\n",
  ],
]) {
  test(`structural Markdown rule parity for ${label}`, async () => {
    const [result] = await oracle.lintText(text, { filePath: "probe.md" });
    const expected = result.messages.map(({ ruleId, line, column }) => [
      ruleId ?? "parse",
      line,
      column,
    ]);
    assert.deepEqual(sortFindings(locations(text)), sortFindings(expected));
  });
}
