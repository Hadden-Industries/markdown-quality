// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import {
  diagnosticPosition,
  normalizeIdentifier,
  parseInlines,
} from "../src/markdown-inlines.js";

function oracle(text) {
  return fromMarkdown(text, {
    extensions: [gfm({ singleTilde: true })],
    mdastExtensions: [gfmFromMarkdown()],
  });
}

function point(source, offset) {
  const lines = source.slice(0, offset).split(/\r\n|\r|\n/u);
  return { line: lines.length, column: lines.at(-1).length + 1, offset };
}

function inlines(value, options = {}) {
  return parseInlines(value, {
    position: (start, end) => ({
      start: point(value, start),
      end: point(value, end),
    }),
    ...options,
  });
}

const definitions = new Set(["id", "a&amp;", "\\!", "*a*"]);
const footnotes = new Set(["note"]);
const suffix =
  "\n\n[id]: /route\n[A&amp;]: /entity\n[\\!]: /punctuation\n[*a*]: /emphasis\n\n[^note]: Footnote.\n";

test("active labels retain inline syntax and unresolved labels recover bare autolinks", () => {
  for (const value of [
    "[person@example.test]",
    "[prefix person@example.test] suffix",
    "[prefix http://origin.test] suffix",
    "[prefix http://origin.test",
    "[prefix http://origin.test/\x60code\x60]",
    "[prefix *http://origin.test*]",
    "[http://origin.test/\x60code\x60](target)",
    "[www.origin.test/*emphasis*](target)",
    "[http://origin.test/![alt](img)](target)",
    "[www.origin.test/![alt](img)](target)",
    "path/person@example.test trailing prose",
    "'person@example.test'",
    '"person@example.test"',
    "(person@example.test)",
    "Be advised;person@example.test",
    "prefix/https://origin.test",
  ]) {
    assert.deepEqual(inlines(value), oracle(value).children[0].children, value);
  }
});

test("recovered autolinks distinguish authored label boundaries from URL characters", () => {
  for (const value of [
    "https\\://example.com/list?ids[0]=1",
    "[See https\\://example.com/list?ids[0]=1] yes",
    "[https\\://e.test/a\\]b]",
    "[https\\://example.com/list?ids[0]=1](target)",
    "[See http://intranet.] then",
    "[See http://intranet]",
    "path/_support@example.test",
  ]) {
    assert.deepEqual(inlines(value), oracle(value).children[0].children, value);
  }
});

test("empty titles and invalid footnote IDs keep the pinned AST shape", () => {
  for (const value of [
    "[link](url \"\") and ![alt](img '')",
    "[^ note] [^note ] [^note x] [^note]",
    "![^note](a.png) ![^note] [^note]",
  ]) {
    assert.deepEqual(
      inlines(value, { definitions, footnotes }),
      oracle(value + suffix).children[0].children,
      value,
    );
  }
});

test("declarations, tabbed HTML indentation, and astral emphasis retain authored spans", () => {
  for (const value of [
    "a <!doctype html> x",
    "a <!FOO> b",
    "a <!FOO=bar> x",
    "a <! foo> x",
    "a <!foo\n\tbar> x",
    "a <i attr='one\n\t  two'> x",
    "a <i attr='one\n \t two'> x",
    "a <i attr='one\n\t\ttwo'> x",
    "a <!--a\n\t  b-->",
    "a*😀*b",
    "😀_foo_😀",
    "a*✓*b",
  ]) {
    assert.deepEqual(inlines(value), oracle(value).children[0].children, value);
  }
});

for (const [family, examples] of [
  [
    "literal and line-break spans",
    [
      "a &amp; b\\* c",
      "a\0b",
      "a  \r\n b",
      "a \t  \r\nb",
      "\x60x\x60\r\n y",
      "a\\\r\nb",
      "a \x60x\r\n    y\x60",
      "a \x60 x  \x60",
      "a \x60\x60  \x60\x60",
      "a \x60 \n \x60",
      "a \\\x60 x \x60more\x60",
      "a \x60a\\\x60b\x60",
    ],
  ],
  [
    "links, images and references",
    [
      '[x](<hi there> "title")',
      "[x](\r\n u\r\n 't'\r\n)",
      "[**x**](a(b)c 'line\r\n z')",
      '[x](a\\(b\\) "t")',
      '[x]("title")',
      "[]() ![]() [ ]()",
      "[a [b]](outer)",
      "[outer [inner](i)](o)",
      "[outer https://example.test](o)",
      "[outer <https://x.test>](o)",
      "[a ![alt [ref](x)](img)](o)",
      "![a *b* \x60\x60c\x60\x60 <i>x</i> [d](x)](image)",
      "![a  \r\nb \\\r\nc](x)",
      "![inner ![alt](x)](outer)",
      "[Label][ ID ] [id][] [id] [id](broken",
      "[id][missing] [id][ ] [id][a [b]]",
      "[é][ A&amp; ] [&lt;][\\!] [*a*]",
      "[foo][ \r\n ID ]",
      "x [^note] and ![^note] and [^missing]",
      "[outer [^note]](o) ![t [^note]](x)",
    ],
  ],
  [
    "delimiters, HTML and autolinks",
    [
      "**bold _em_** ***x*** *a**b*",
      "_a __b__ c_ foo_bar_baz",
      "a [*inside*] b",
      "*[foo*](bar)",
      "~a~ ~~b~~ ~~~c~~~",
      "~~https://e.test~~",
      "alpha <!--a\r\nb--> <span attr='x'>end</span>",
      'a <span title="a\n    b">x</span>',
      "a <!--a\n    b-->",
      "<https://a.test?q&amp;b> <user@e.test> <x:a> <xx:a b>",
      "example www.x.test/path(a))? end",
      "x(a@example.test)x",
      "xwww.example.test",
      "http://x.test?q&amp;z",
      "[http://e.test] y",
      "a&copy;https://e.test x",
      "https://e.test?q=&copy; foo",
      "x https://e.test/a*bold* tail",
      "<foo\\+@bar.example.com>",
      "foo&#43;@bar.example.com",
      "*foo\\+@bar.example.com*",
      "[<foo\\+@bar.example.com>](x)",
      "http:\\/\\/example.com",
    ],
  ],
]) {
  test("inline AST parity for " + family, () => {
    for (const value of examples) {
      const expected = oracle(value + suffix).children[0].children;
      assert.deepEqual(
        inlines(value, { definitions, footnotes }),
        expected,
        JSON.stringify(value),
      );
    }
  });
}

test("inline code and hard breaks retain authored ranges across a removed quote prefix", () => {
  const physical = "> a  \r\n>   b \x60x\r\n>   y\x60";
  const logical = "a  \r\n  b \x60x\r\n  y\x60";
  const project = (offset, start) => {
    if (offset > 13 || (offset === 13 && start)) return offset + 6;
    if (offset > 5 || (offset === 5 && start)) return offset + 4;
    return offset + 2;
  };
  const children = inlines(logical, {
    position: (start, end) => ({
      start: point(physical, project(start, true)),
      end: point(physical, project(end, false)),
    }),
  });
  assert.deepEqual(children, oracle(physical).children[0].children[0].children);
  assert.equal(children.at(-1).value, "x\r\n  y");
  assert.equal(children[1].position.end.offset, 7);
});

test("table code spans process literal pipes without moving source positions", () => {
  const text = "| label |\n| - |\n| \x60a\\|b\x60 |";
  const value = "\x60a\\|b\x60";
  const start = text.indexOf(value);
  assert.deepEqual(
    inlines(value, {
      table: true,
      position: (from, to) => ({
        start: point(text, start + from),
        end: point(text, start + to),
      }),
    }),
    oracle(text).children[0].children[1].children[0].children,
  );
  assert.equal(inlines(value)[0].value, "a\\|b");
  assert.equal(normalizeIdentifier(" A&amp;\r\n B "), "a&amp; b");
});

test("escaped label punctuation keeps URL positions and bare GFM email accepts underscores", () => {
  for (const value of [
    "See \\[https://example.org\\]",
    "See \\[www.example.com\\]",
    "See \\[abc@example.com\\]",
    "Escaped http\\://localhost:3000",
    "<https\\://e.test/a[0]>",
    "https\\://example.com/a[0]=1}",
    "https\\://example.com/a[0]&",
    "https\\://a.com/path_",
    "Cafe\u0301 [http://host_.]",
    "See [https://example.рф/Cafe\u0301].",
    "See https\\://example.рф/Cafe\u0301.",
    "See https&#58;//example.рф/Cafe\u0301.",
    'See "www.example.рф/Cafe\u0301".',
    "http\\://intranet.",
    "[http://x.test/foo]bar",
    'See "www.example.com".',
    "help@my_server.example",
    "www.user@example.com",
    "[www.accounts@a.example]",
    "Contact [www.user_name@example.org]",
    "user@sample.co_test",
    "<help@my_server.example>",
    "a@b.-c",
    "a@b..test",
  ]) {
    assert.deepEqual(inlines(value), oracle(value).children[0].children, value);
  }
});

test("decoded link diagnostics use physical offsets across stripped and encoded indentation", () => {
  for (const padding of [
    "\t&Tab;",
    "   &#x20;",
    "  &#x20;aa &#x20;",
    "  &nbsp;",
  ]) {
    const prefix = "intro\r\n" + padding + "See ";
    const raw = "https\\://example.com/" + "y".repeat(140);
    const items = inlines(prefix + raw + ".");
    const link = items.find((n) => n.type === "link");
    assert.equal(link.position, undefined);
    assert.equal(diagnosticPosition(link)?.start.offset, prefix.length);
    assert.equal(
      diagnosticPosition(link)?.end.offset,
      prefix.length + raw.length,
    );
  }
});
