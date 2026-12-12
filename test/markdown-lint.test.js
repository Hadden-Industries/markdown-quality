// SPDX-License-Identifier: AGPL-3.0-only
// The installed language plugin is a development oracle only. These expected
// locations are separately specified in the authored Markdown source.
import assert from "node:assert/strict";
import test from "node:test";
import { ESLint } from "eslint";
import markdown from "@eslint/markdown";
import { parse } from "../src/analysis.js";
import { lintDocument } from "../src/markdown-lint.js";
import { markdownRuleDescriptions } from "../src/markdown-rule-descriptions.js";
import { packageConfigurationDefaults } from "../src/preset.js";

const examples = [
  ["fenced-code-language", "```\nx\n```\n", 1, 1],
  ["fenced-code-meta", "```js\nx\n```\n", 1, 1],
  ["heading-increment", "# A\n\n### C\n", 3, 1],
  ["no-bare-urls", "Visit https://example.test.\n", 1, 7],
  ["no-duplicate-definitions", "[a]: /one\n[a]: /two\n", 2, 1],
  ["no-duplicate-headings", "# Name\n\n## Name\n", 3, 1],
  ["no-empty-definitions", "[a]: <>\n", 1, 1],
  ["no-empty-images", "![Photo]()\n", 1, 1],
  ["no-empty-links", "[Empty](#)\n", 1, 1],
  ["no-html", "Inline <span>x</span>.\n", 1, 8],
  ["no-invalid-label-refs", "Here [label][   ].\n", 1, 13],
  ["no-missing-atx-heading-space", "##Heading\n", 1, 1],
  ["no-missing-label-refs", "🗺️ [Label][missing]\n", 1, 13],
  ["no-missing-link-fragments", "[Here](#missing)\n", 1, 1],
  ["no-multiple-h1", "# A\n\n<h1>B</h1>\n", 3, 1],
  ["no-reference-like-urls", "[Label](source)\n\n[source]: /one\n", 1, 1],
  ["no-reversed-media-syntax", "See (Label)[url].\n", 1, 5],
  ["no-space-in-emphasis", "See * bad* text.\n", 1, 5],
  ["no-unused-definitions", "No reference.\n\n[old]: /resource\n", 3, 1],
  ["require-alt-text", "Here ![](x.png)\n", 1, 6],
  ["table-column-count", "| A | B |\n| - | - |\n| 1 |\n", 3, 5],
];
const lint = {
  ...packageConfigurationDefaults.lint,
  ...Object.fromEntries(
    examples.map(([name]) => ["markdown/" + name, "error"]),
  ),
};
const config = { ...packageConfigurationDefaults, lint };
const reference = new ESLint({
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
        examples.map(([name]) => {
          const options = {
            "fenced-code-language": { required: [] },
            "heading-increment": { frontmatterTitle: "(?!)" },
            "no-multiple-h1": { frontmatterTitle: "(?!)" },
            "no-missing-label-refs": {
              allowLabels: [
                "!NOTE",
                "!TIP",
                "!IMPORTANT",
                "!WARNING",
                "!CAUTION",
              ],
            },
            "no-missing-link-fragments": { ignoreCase: true, allowPattern: "" },
            "table-column-count": { checkMissingCells: true },
          };
          for (const rule of [
            "no-duplicate-definitions",
            "no-empty-definitions",
            "no-unused-definitions",
          ])
            options[rule] = {
              allowDefinitions: ["//"],
              allowFootnoteDefinitions: [],
              checkFootnoteDefinitions: true,
            };
          return [
            "markdown/" + name,
            options[name] ? ["error", options[name]] : "error",
          ];
        }),
      ),
    },
  ],
});
const tuples = (items) =>
  items
    .map(({ rule, line, column }) => [line, column, rule])
    .sort(
      (a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2], "en"),
    );
async function compare(text) {
  const [legacy] = await reference.lintText(text, { filePath: "probe.md" });
  const expected = legacy.messages.map(({ ruleId, line, column }) => ({
    rule: ruleId ?? "parse",
    line,
    column,
  }));
  const current = lintDocument(text, parse(text), config);
  assert.deepEqual(tuples(current), tuples(expected), JSON.stringify(text));
  return current;
}
test("every supported rule reports the expected source position", async () => {
  assert.deepEqual(
    Object.keys(markdownRuleDescriptions).sort(),
    Object.keys(markdown.rules)
      .map((key) => "markdown/" + key)
      .sort(),
  );
  for (const [name, input, line, column] of examples) {
    const diagnostics = await compare(input);
    const finding = diagnostics.find((d) => d.rule === "markdown/" + name);
    assert.deepEqual(finding, {
      source: "markdown",
      rule: "markdown/" + name,
      line,
      column,
      message: markdown.rules[name].meta.docs.description,
      severity: "error",
    });
  }
  assert.deepEqual(
    await compare("# Title\n\n## Section\n\nA complete sentence.\n"),
    [],
  );
});

test("comments cannot suppress rules and severity remains an authored choice", async () => {
  const text = "<!-- eslint-disable -->\n\n# First\n\n### Skipped\n";
  const findings = await compare(text);
  assert.equal(findings[0].rule, "parse");
  assert.equal(findings[0].severity, "warning");
  assert.equal(findings[1].rule, "markdown/heading-increment");
  const tree = parse(text);
  for (const [level, expected] of [
    ["off", undefined],
    ["info", "info"],
    ["warn", "warning"],
    ["error", "error"],
  ]) {
    const results = lintDocument(text, tree, {
      ...config,
      lint: { ...lint, "markdown/heading-increment": level },
    });
    assert.equal(
      results.find((d) => d.rule === "markdown/heading-increment")?.severity,
      expected,
    );
  }
});

test("HTML tokens start at ASCII names and preserve unquoted ID slashes", async () => {
  const found = await compare('<div>We <3 <img src="logo.png"></div>\n');
  assert.ok(
    found.some(
      ({ rule, column }) =>
        rule === "markdown/require-alt-text" && column === 12,
    ),
  );
  for (const [tag, id] of [
    ['<x--panel id="ok">', "ok"],
    ["<br id=ok/>", "ok/"],
    ["<br id=ok />", "ok"],
    ['<br id="ok"/>', "ok"],
  ]) {
    const items = await compare(tag + "\n\n[Go](#" + id + ")\n");
    assert.ok(
      !items.some(({ rule }) => rule === "markdown/no-missing-link-fragments"),
    );
  }
  const items = await compare("<br id=ok/>\n\n[Go](#ok)\n");
  assert.ok(
    items.some(({ rule }) => rule === "markdown/no-missing-link-fragments"),
  );
});

test("multiline resource padding accepts every Markdown line ending", async () => {
  for (const ending of ["\r", "\n", "\r\n"]) {
    const items = await compare(
      [
        "[Docs](",
        "  README.md) and [docs][README.md].",
        "",
        "[README.md]: https://example.test/guide",
        "",
      ].join(ending),
    );
    assert.ok(
      items.some(({ rule }) => rule === "markdown/no-reference-like-urls"),
    );
  }
});

test("image exemptions and heading text have distinct lexical rules from authored IDs", async () => {
  for (const tag of [
    '<img src="divider.png" aria-hidden=true/>',
    "<img aria-hidden=true />",
    '<img aria-hidden="true"/>',
    '<img aria-hidden="true/"/>',
    "<img aria-hidden=false/>",
  ]) {
    await compare(tag + "\n");
  }
  for (const body of [
    "Title<x--badge/>",
    "Heading<x--icon />",
    "<x--badge>Title</x--badge>",
  ]) {
    await compare(
      "<h2>" +
        body +
        "</h2>\n\n[A](#titlex--badge) [B](#title) [C](#heading)\n",
    );
  }
});

test("comment masking precedes heading tag recognition and image exemptions require a boundary", async () => {
  const items = await compare(
    "<h2>I <3 <!--note-->JS</h2>\n\n[A](#i-js) [B](#i-3------------js)\n",
  );
  assert.deepEqual(
    items
      .filter((d) => d.rule === "markdown/no-missing-link-fragments")
      .map((d) => d.column),
    [1],
  );
  for (const prefix of [" =", " /", " data-", " x", " ", ""]) {
    const found = await compare(
      '<div><img src="pic.png"' + prefix + "aria-hidden=true/></div>\n",
    );
    assert.equal(
      found.some((d) => d.rule === "markdown/require-alt-text"),
      prefix !== " " && prefix !== "",
    );
  }
});

test("comment masking is independent of quotes and custom element names", async () => {
  const items = await compare(
    '<h2>A<x--tag title="<!--x-->"/>B</h2>\n\n[A](#ax--tag-title--------b) [B](#ax--tag-titleb)\n',
  );
  assert.equal(
    items.filter((d) => d.rule === "markdown/no-missing-link-fragments").length,
    1,
  );
  for (const tag of ["x-tag", "x--tag", "span"]) {
    for (const [body, width] of [
      ["<!--a-->", 8],
      ["<!--🎉--><!--b-->", 17],
      ["<!--a-->\n<!--c-->", 16],
    ]) {
      const slug = "ax--tag-title" + "-".repeat(width) + "b";
      const findings = await compare(
        "<h2>A<" +
          tag +
          ' title="' +
          body +
          '"/>B</h2>\n\n[A](#ab) [B](#' +
          slug +
          ")\n",
      );
      assert.deepEqual(
        findings
          .filter((d) => d.rule === "markdown/no-missing-link-fragments")
          .map((d) => d.column),
        [tag === "x--tag" ? 1 : 10],
      );
    }
  }
});

test("comment spans can cross a heading delimiter before lexical extraction", async () => {
  const source =
    '<h2 title="<!--"><code data-open=\'<!--\' data-close="-->">Comments</code></h2>\n\n[A](#comments) [B](#wrong)\n';
  const findings = await compare(source);
  assert.deepEqual(
    findings
      .filter((d) => d.rule === "markdown/no-missing-link-fragments")
      .map((d) => d.column),
    [16],
  );
});

test("masked markup never hides a following authored image or heading", async () => {
  for (const before of [
    "<x a=\"<!--\">text</x><x b='-->'></x>",
    "<x a='<!--'>text</x><x b=\"-->\"></x>",
    "<div title=\"<!--\"><b title='-->'></b>",
    "<!-- regular -->",
    "<x title='unterminated>",
  ]) {
    const prefix = "<div>" + before;
    const items = await compare(prefix + '<img src="diagram.png"></div>\n');
    assert.ok(
      items.some(
        (d) =>
          d.rule === "markdown/require-alt-text" &&
          d.column === prefix.length + 1,
      ),
    );
    await compare(prefix + "<h2>Section</h2></div>\n\n[Go](#section)\n");
  }
});

test("each lexical rule sees the complete masked source independently", async () => {
  for (const markup of [
    '<div data-open="<!--" data-close=\'-->\'><img src="photo.png"></div>',
    '<h1 data-open="<!--" data-close=\'-->\' id="there">Title</h1>',
    '<div title="<!--"><!-- note --><img src="photo.png"></div>',
    "<h1>Title</h1><h2><i>Section</i></h2>",
    "<div title='<img src=photo.png>' id=there></div>",
    '<div><img data-no-alt=" alt" src=a><img alt="" src=b></div>',
    '<h1 title=">">Title</h1>',
    "<h1 id=wrong id=there>Heading</h1>",
  ]) {
    await compare(
      "# Page\n\n" + markup + "\n\n[Go](#title) [Also](#there) [No](#wrong)\n",
    );
  }
});

test("a full-size comment preserves the following diagnostic offset", () => {
  const suffix = '--><img src="a.png"></div>';
  const text = "<div><!--" + "x".repeat(2_097_152 - suffix.length - 9) + suffix;
  const items = lintDocument(text, parse(text), config);
  const at = text.indexOf("<img");
  assert.equal(
    items.find((d) => d.rule === "markdown/require-alt-text").column,
    at + 1,
  );
});

test("overlapping HTML names use the last populated spelling", async () => {
  for (const markup of [
    '<div id="home" title="example name= id=home"></div>',
    '<div id="home" data-x=" name=<!-- -->id=home"></div>',
    "<div id= id=home></div>",
    '<div name=home id=""></div>',
    "<div name=next id=home></div>",
  ]) {
    const items = await compare(markup + "\n\n[A](#home) [B](#id=home)\n");
    assert.deepEqual(
      items
        .filter((d) => d.rule === "markdown/no-missing-link-fragments")
        .map((d) => d.column),
      [12],
    );
  }
});

test("a directive inside a crossing comment refers to the first opener", async () => {
  const items = await compare(
    '<div title="<!--">\n<!-- eslint-disable markdown/no-html -->\n</div>\n',
  );
  const warnings = items.filter((d) => d.rule === "parse");
  assert.deepEqual(
    warnings.map((d) => [d.line, d.column]),
    [[1, 13]],
  );
});
