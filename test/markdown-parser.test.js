// SPDX-License-Identifier: AGPL-3.0-only
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/markdown-parser.js";
import { referenceMatters } from "../scripts/reference-frontmatter.mjs";

function reference(text, syntax) {
  const matters = referenceMatters(syntax);
  return fromMarkdown(text, {
    extensions: [gfm({ singleTilde: true }), frontmatter(matters)],
    mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(matters)],
  });
}

// Compare whole nodes including line, column, offset, labels, alignment, list
// spread and task padding. Keep the executable reference in development only.
const examples = [
  [
    "ASCII HTML block delimiters and link labels",
    [
      "<ſcript>\n\n[x](missing.md)\n",
      "<SCRIPT>\n</ſcript>\n\n[hidden](missing.md)\n</ScRiPt>\n\n[x](missing.md)\n",
      "<ſection>\n[visible](missing.md)\n",
      "> - ~~~\n>   example\n  [outside](missing.md)\n",
      "[^n ](missing.md)\n\n[^n]: A note.\n",
    ],
  ],
  [
    "HTML blocks that end only at one exact text",
    [
      "<!-- a --!>\n\n[hidden](missing.md)\nb --> c\n[x](missing.md)\n",
      "<? a >\n\n[hidden](missing.md)\nb ?> c\n[x](missing.md)\n",
      "<!DOCTYPE a\n\n[hidden](missing.md)\nb > c\n[x](missing.md)\n",
      "<![CDATA[ a ]>\n\n[hidden](missing.md)\nb ]]> c\n[x](missing.md)\n",
      "- <!-- a\n\n  [hidden](missing.md)\n  --> b\n  [x](missing.md)\n",
      "> <!-- a --> b\n> [x](missing.md)\n",
    ],
  ],
  [
    "a number alone on a line, which cannot start a list inside a paragraph",
    [
      "See item\n1.\nNext.\n",
      "See item\n38.\n    Next.\n",
      "- See item\n  1.\n    Next.\n",
      "> 1. See item\n>    2.\n>    Next.\n",
      "1. See item\n2.\n",
    ],
  ],
  [
    "a table header takes precedence over a definition-like row",
    [
      "note\n[r]: missing.md\n|---|\n\n[r]\n",
      "> note\n[r]: missing.md\n> |---|\n\n[r]\n",
      "[a]: path\n|---|\n\n[a]\n",
      "[r]:\nfoo\n|---|\n\n[r]\n",
      '[x]: f\n "Title"\n|---|\n',
      "> > para\n> q\n> > |---|\n    [l](x)\n",
    ],
  ],
  [
    "multiline definitions before underlines and indented follow-up blocks",
    [
      "> [r]: ok.md\n[s]: other.md\n> ===\n    [link](missing.md)\n",
      "> [r]: ok.md\n'Nice'\n> ===\n    [link](missing.md)\n",
      "> [r]:\nother.md\n> --\n    [link](missing.md)\n",
      "> - [a]: ok.md\n    [b]: missing.md\n\n[b]\n",
      "> hi\n<span>\n    code1\n    code2\n",
    ],
  ],
  [
    "a lazy HTML opener and a delimiter cannot turn raw content into prose",
    [
      "[r]: https://example.net\n<i>\n|---|\nCafe\u0301\n</i>\n\n[r]\n",
      "> [r]: url\nTitle\n> ===\noutside\n>     Cafe\u0301\n",
      "> hi\n<span>\n> raw\n[visible](missing.md)\n",
      "> [r]: url\nh\n> |---|\n    Cafe\u0301\n",
      "> [r]: url\n> <i>\n> |---|\n> Cafe\u0301\noutside\n",
      "- hi\n<span>\n  raw\n[visible](missing.md)\n",
    ],
  ],
  [
    "a lazy header and its adjacent explicit delimiter",
    [
      "> note\nlazy\n> |---|\n    [visible](bad)\n",
      "- [r]: url\nh\n  |---|\noutside\n",
      "> [r]: url\nh|b\n> ---|---\n    visible\n",
    ],
  ],
  [
    "a completed definition cannot interrupt its own content block",
    [
      "[r]: url\n2. more\n",
      "> [r]: url\n> 2. ~~~\nCafe\u0301\n",
      "> [r]: url\n> -\n<foo>\n",
      "> > hi\n> 2. test\n    >     Cafe\u0301\n",
    ],
  ],
  [
    "a missing outer prefix cannot supply an inner list indent",
    [
      "> - item\n    ~~~md\n[visible](missing.md)\n\nNext.\n",
      "> - item\n    ~~~md\n[visible](missing.md)\n>   ~~~\n",
      "> - [r]: url\n  <i>\n>     Cafe\u0301\n",
      "> > hi\n>     <i>\n    [visible](missing.md)\n",
    ],
  ],
  [
    "blank list endings and ineligible table headers",
    [
      "> -\n>\n>     foo\noutside\n>     Cafe\u0301\n",
      "> note\n>     a|b\n> ---|---\n    [visible](missing.md)\n",
      "> a|b\nlazy\n> ---|---\n    [visible](missing.md)\n",
      "> [r]: url\n> --\n    [visible](missing.md)\n",
      '> [x]: missing.md "first\n--\nlast"\n\nSee [x].\n',
    ],
  ],
  [
    "physical tab stops across container boundaries",
    [
      "- p <!-- x\n\t \tfoo--> tail\n",
      "> p <!-- x\n> \tfoo--> tail\n",
      "> p \x60x\n>\t \tfoo\x60 tail\n",
      '- p <span id="one\n\t \tfoo"> tail\n\n[link](#one%0A%09foo)\n',
    ],
  ],
  [
    "competing list starts and continued definition blocks",
    [
      "> text\n>     more\n2. ~~~md\n   Cafe\u0301\n   ~~~\n",
      "> left\n+\n",
      "> first\n2) second\n",
      "> hi\n<custom>\n",
      "> [r]: url\n> ===\noutside\n",
      "> [r]: url\n> <i>\noutside\n",
      "> [x\n =\nfoo]: path\n",
    ],
  ],
  [
    "lazy continuation tracks the innermost open block",
    [
      "> - ~~~md\n>   hidden\n[visible](missing.md)\n",
      "- > \x60\x60\x60\n  > content\n[visible](missing.md)\n",
      "- - ~~~\n    code\n[visible](missing.md)\n",
      "> - <div>\n>   raw\n[visible](missing.md)\n",
      "> h | i\n> --- | ---\n> a | b\noutside\n",
      "- | p | q |\n  | --- | --- |\n  | a | b |\nnext\n",
      "> Title\n> ===\nafter\n",
      "- a\n  - title\n    ===\noutside\n",
      "- line\n  more\n      indented\nlazy\n",
      "> line\n> <mark>\nnew\n",
      "name | value\n- | -\nnot a table\n",
    ],
  ],
  [
    "definitions stop before interrupting blocks and retain legitimate footnote bodies",
    [
      "[ref]:\n---\n\n[ref]\n",
      "[ref]:\n\x60\x60\x60js\nCafe\u0301\n\x60\x60\x60\n",
      "[id]:\n<!--n-->\n\n[id]\n",
      "[x]: file\n 'title\n## After\nend'\n",
      "[x\n# heading]: target\n",
      '[x]: file ""\n',
      "[^note]:\n\n    [nested](missing.md)\n",
      "[^code]:      [label](doc.md)\n",
      "- [\t] unchecked\n- [ ]  \n  another\n",
    ],
  ],
  [
    "unfinished literals, definition continuations and sibling containers",
    [
      "> ~~~text\n> body\nnext\n",
      "> ~~~text\n> body\n",
      "- first\n  ~~~\n  example\nnext\n",
      "- ~~~\n  body\n\n- b\n",
      "- a\n  - ~~~\n    nested\n",
      "> > ~~~text\n- other\n",
      "> - <script>\n1. next\n",
      "- <script>\n  hello\n- item\n",
      "> <div>\n> text\nnext\n",
      "> [^a]: alpha\n    body\n",
      "[note]: /id\n    body\n",
    ],
  ],
  [
    "containers",
    [
      "   1. a\n      one\n   2. b\n",
      "> - [ ] Hi\n>   there\n>\n> Some \x60code\x60\n",
      "- [x] \x60x\x60\n- [ ] **word**\n- [ ]\n  word\n",
      "- [x] [A](b)\n- [ ] ![image](a)\n- [ ]   \x60abc\x60\n",
      ">>- one\n>>\n  >  > two\n",
      "* a\n*\n\n* c\n",
      "* foo\n  * bar\n\n  baz\n",
      "  > aaa\ncontinuation\n> > ### deep\n",
      "- a\n  1. nested\n  2. next\n\n  tail\n\n- b\n",
    ],
  ],
  [
    "literal and heading ranges",
    [
      "    foo\n    \n\n",
      " # 🎉 Cafe\u0301 ##  \n\n\tfoo\n",
      "  ~~~-js meta\n    code\n  ~~~\n",
      "\x60\x60\x60\n  console.log(0)\n",
      '<style\n  type="text/css">\n\nfoo\n',
      "foo <!--> foo -->\n\nfoo <!---> foo -->\n",
      "  <div> \n    body\n  </div>\n",
      "### title     ###\n\n##\n\n# #  \n",
      "  a\n   bar\n----\n",
    ],
  ],
  [
    "tables and labels",
    [
      "| a  | b |\n| :-- | --: |\n|1 |2 |\n",
      "  a | b\n --|--\nx| y\n",
      "| a\\|b | \x60x\\|y\x60 |\n| :-: | :- |\n| a | npm@12.0.2 |\n",
      "a|b\n---|---\nx|\n|||\n|\n",
      "Before [link][foo].\n\n[foo]: <a b> 'Title'\n",
      "[foo]: /url\nbar\n===\n[foo]\n",
      "[foo\n bar]:\n  <a b>\n  'll \n  mm'\n\n[foo bar]\n",
      "[^a]: Here\n    More\n\nSee[^a]\n",
      "## @scope/http-client@4.4.0\n\nmail@foo.example\n",
    ],
  ],
];
for (const [family, items] of examples) {
  test("authored GFM preserves " + family, () => {
    for (const item of items)
      for (const eol of ["\n", "\r", "\r\n"]) {
        const text = item.replaceAll("\n", eol);
        assert.deepEqual(parse(text), reference(text), JSON.stringify(text));
      }
  });
}
test("front matter is opaque only for the selected marker at the beginning", () => {
  for (const mode of ["yaml", "toml", "json", false]) {
    for (const text of [
      "---\na: >\n\n---\n",
      "---\n{}\n---\n",
      "+++\r\na=1\r\n+++\r\n",
      "## x\n\n---\ny\n---\n",
      "---\n---\n",
      "---\nabc\n...\n",
    ]) {
      const syntax = { frontmatter: mode };
      assert.deepEqual(parse(text, syntax), reference(text, syntax));
    }
  }
});
test("deep quote prefixes use an explicit container stack", () => {
  const depth = 2000;
  let node = parse((">".repeat(depth) + " x\n").repeat(32) + "lazy\n");
  for (let i = 0; i < depth; i++) {
    node = node.children[0];
    assert.equal(node.type, "blockquote");
  }
  assert.equal(node.children[0].children[0].value, "x\n".repeat(32) + "lazy");
});
