// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import { printMarkdown } from "../src/markdown-printer.js";

const fence = "\x60".repeat(3);
const layout = (text, options) => printMarkdown(text, parse(text), options);

test("the printer leaves a break before a marker to the sentence pass", () => {
  for (const words of ["Stop!", "Title"]) {
    const text = "**Say “*" + words + "*”\n2. next**\n";
    assert.equal(layout(text), text);
  }
});

test("a marker that continues styled prose keeps its paragraph and four columns", () => {
  for (const marker of ["1.", "1)", "001.", "000000001)", "-", "#"]) {
    for (const indent of ["    ", "        ", "\t"]) {
      const printed = layout(
        "**Say “*Stop!*”\n" + indent + marker + " next**\n",
      );
      assert.equal(printed, "**Say “*Stop!*”\n    " + marker + " next**\n");
      assert.deepEqual(
        parse(printed).children.map((c) => c.type),
        ["paragraph"],
      );
      assert.equal(layout(printed), printed);
    }
  }
});

test("tabs, recovered links, dollars and a preceding inline do not change the four columns", () => {
  for (const [input, expected] of [
    ["- **Say “Stop!”\n\t  1. next**\n", "- **Say “Stop!”\n      1. next**\n"],
    ["- **Say “Stop!”\n\t  - next**\n", "- **Say “Stop!”\n      - next**\n"],
    ["-  **Say “Stop!”\n\t\t1. next**\n", "- **Say “Stop!”\n      1. next**\n"],
    [
      "**[a@b.org] Say “Stop!”\n        1. next**\n",
      "**[a@b.org] Say “Stop!”\n    1. next**\n",
    ],
    [
      "**[https://example.com] Say “Stop!”\n        - next**\n",
      "**[https://example.com] Say “Stop!”\n    - next**\n",
    ],
    ["**I paid $5\n        - next 6$**\n", "**I paid $5\n    - next 6$**\n"],
    // The break is the first character of the text after the emphasis.
    ["*Why?*\n    - One.\n    - Two.\n", "*Why?*\n    - One.\n    - Two.\n"],
    ["Use \x60a\x60\n     > b\n", "Use \x60a\x60\n    > b\n"],
    // The rest of the line decides whether a dash is a marker.
    ["One\n     - *two*\n", "One\n    - *two*\n"],
    ["One\n     -*two*\n", "One\n-*two*\n"],
  ]) {
    const printed = layout(input);
    assert.equal(printed, expected);
    assert.equal(layout(printed), expected);
    const blocks = parse(printed).children;
    assert.equal(blocks.length, 1);
    if (blocks[0].type === "list")
      assert.equal(blocks[0].children[0].children.length, 1);
  }
});

test("a line gets four columns only if it could become the second row of a table", () => {
  for (const row of ["--- | ---", "|---|", ":-:", "| :- | -: |"]) {
    const input = "One | two | three\n" + row + "\n";
    const printed = layout(input);
    assert.equal(printed, "One | two | three\n    " + row + "\n");
    assert.equal(layout(printed), printed);
  }
  // Admonitions close with three colons, which indentation would break.
  for (const line of [":::", ":", "|", "::: tip", "]"]) {
    const input = "::: note\nOne\n" + line + "\n";
    assert.equal(layout(input), input);
  }
  assert.equal(layout("See [one\n](u) now.\n"), "See [one\n](u) now.\n");
});

test("the printer keeps four columns before a line that could start a block, and never joins", () => {
  for (const [source, expected] of [
    ["Some text\n        - more text\n", "Some text\n    - more text\n"],
    ["Some text\n\t1. more text\n", "Some text\n    1. more text\n"],
    ["Some text\n     # more text\n", "Some text\n    # more text\n"],
    ["Some text\n    ===\n", "Some text\n    ===\n"],
    ["one\n    > two\n", "one\n    > two\n"],
    ["a | b\n    - | -\n", "a | b\n    - | -\n"],
    ["> a\n    - b\n", "> a\n>     - b\n"],
    ["- a\n===\n", "- a\n      ===\n"],
    ["- [ ] Stop.\n        - more\n", "- [ ] Stop.\n          - more\n"],
    ["> $a +\n    > b$ and\n", "> $a +\n>     > b$ and\n"],
    // These look like markers but start nothing.
    ["Some text\n        #tag\n        -word\n", "Some text\n#tag\n-word\n"],
  ]) {
    const printed = layout(source);
    assert.equal(printed, expected);
    assert.equal(layout(printed), expected);
    assert.deepEqual(
      parse(printed).children.map(({ type }) => type),
      parse(source).children.map(({ type }) => type),
    );
  }
});

test("multiplication next to a factorial keeps multiline formula spacing", () => {
  for (const op of ["*", "+", "/"]) {
    const text = "**Compute $n! " + op + "\nX  +  y$ now.**\n";
    assert.equal(layout(text), text);
  }
});

for (const [label, source, expected] of [
  [
    "only-child emphasis retains its nesting while neighboring emphasis becomes canonical",
    "Choose **_one_** or **another _one_ here** with _care_. __*or*__ ***more***\n",
    "Choose **_one_** or **another *one* here** with *care*. **_or_** ***more***\n",
  ],
  [
    "indented paragraph markers stay in prose but real list markers stay structural",
    "Some text\n        - more text\n\n- first\n- second\n",
    "Some text\n    - more text\n\n- first\n- second\n",
  ],
  [
    "a line of indented equals signs is prose and a real underline still creates a heading",
    "A title\n===\n\nSome text\n    ===\n",
    "# A title\n\nSome text\n    ===\n",
  ],
  [
    "ordinary continuations that resemble markers retain soft breaks",
    "Some text\n        #tag\n        ####### heading\n        -word\n        ===no\n        \x60\x60\x60a\x60b\n",
    "Some text\n#tag\n####### heading\n-word\n===no\n\x60\x60\x60a\x60b\n",
  ],
  [
    "deeply indented markers before styled text and at the end of a paragraph",
    "Some text\n        - *something*\n\nOne\n\t# Hi\n\nTwo\n    #\n",
    "Some text\n    - *something*\n\nOne\n    # Hi\n\nTwo\n    #\n",
  ],
  [
    "ATX and Setext titles, authored emphasis, and paragraph spacing",
    "#   Title   ####\n\nNormal   lone  words\tand\n  line.\n\nSetext\n---\n\n_x_ and __strong__.\n",
    "# Title\n\nNormal lone words and\nline.\n\n## Setext\n\n*x* and **strong**.\n",
  ],
  [
    "ordered widths, continuation indentation, and lowercase tasks",
    "9) First\n9) Next\n   Continued\n\n* [X] Done\n* [ ] Left\n",
    "9. First\n10. Next\n    Continued\n\n- [x] Done\n- [ ] Left\n",
  ],
  [
    "blank lines remain local within mixed tight and loose list items",
    "- a\n- b\n\n  paragraph\n- c\n- d\n",
    "- a\n- b\n\n  paragraph\n\n- c\n- d\n",
  ],
  [
    "task continuation follows its label while later blocks follow the list marker",
    "- [X] One\n  Continuation\n\n  Paragraph\n- [ ] Two\n",
    "- [x] One\n      Continuation\n\n  Paragraph\n\n- [ ] Two\n",
  ],
  [
    "tight nested lists and quotation markers",
    ">text\n>\n> >x\n>\n> * inline\n>   - nested\n",
    "> text\n>\n> > x\n>\n> - inline\n>   - nested\n",
  ],
  [
    "adjacent authored unordered lists remain separate",
    "- one\n+ two\n* three\n",
    "- one\n\n* two\n\n- three\n",
  ],
  [
    "protected markup, link titles, and balanced destinations",
    "[Photo](<path with spaces.md> 'title') ![alt](foo(bar))\n\n[x](https://example.test/hello?foo&quot\\;bar)\n\nAlpha <em data-x=\"&amp;\">x</em>.\n",
    '[Photo](<path with spaces.md> "title") ![alt](<foo(bar)>)\n\n[x](https://example.test/hello?foo\\&quot;bar)\n\nAlpha <em data-x="&amp;">x</em>.\n',
  ],
  [
    "one-line definitions and multiline footnotes",
    "[X Y]:   <https://example.test/a%20x>  'title once'\n\n[^note]: First line.\n    Second\n\n    - nested\n    - another\n",
    '[X Y]: https://example.test/a%20x "title once"\n\n[^note]:\n    First line.\n    Second\n\n    - nested\n    - another\n',
  ],
  [
    "a fence widens around a literal shorter fence",
    "~~~~text meta here\n first  \n" + fence + "\n \n~~~~\n",
    fence +
      "\x60text meta here\n first  \n" +
      fence +
      "\n \n" +
      fence +
      "\x60\n",
  ],
  [
    "indented code becomes a fence without trimming its payload",
    "    code  \n\n    second  \n",
    fence + "\ncode  \n\nsecond  \n" + fence + "\n",
  ],
  [
    "raw HTML and front matter retain their authored rows",
    "---\ntitle: A  \n---\n\n<div>\n  raw  \n</div>\n",
    "---\ntitle: A  \n---\n\n<div>\n  raw  \n</div>\n",
  ],
  [
    "GFM table alignment counts display cells and preserves escaped pipes",
    "| a\\|b | \x60a\\|b\x60 |\n| - | - |\n| 界 | c |\n",
    "| a\\|b | \x60a\\|b\x60 |\n| ---- | ------ |\n| 界   | c      |\n",
  ],
  [
    "right and centre table alignment",
    "|a| bb |\n|-:| :-:|\n| 🙂| é |\n",
    "|   a | bb  |\n| --: | :-: |\n|  🙂 |  é  |\n",
  ],
]) {
  test("layout canonicalizes " + label, () => {
    assert.equal(layout(source), expected);
    assert.equal(layout(expected), expected);
  });
}

test("configured line endings preserve hard breaks and inline literal meaning", () => {
  const source = "First  \r\nSecond\r\n\r\n\x60 code  \x60\r\n";
  const expected = "First\\\r\nSecond\r\n\r\n\x60code \x60\r\n";
  assert.equal(layout(source, { endOfLine: "preserve" }), expected);
  assert.equal(layout(expected, { endOfLine: "crlf" }), expected);
  assert.equal(layout(source), expected.replaceAll("\r\n", "\n"));
});

test("adjacent ordered lists with different delimiters are refused before merging", () => {
  assert.throws(() => layout("1) first\n\n1. second\n"), {
    code: "PRESERVATION",
  });
});

test("list padding stays valid even at the largest configured tab width", () => {
  for (const tabWidth of [2, 3, 4, 5, 6, 7, 8]) {
    for (const bullets of [
      "- One\n- Two\n",
      "1. First\n2. Last\n",
      "- ***\n",
    ]) {
      assert.equal(layout(bullets, { tabWidth }), bullets);
    }
    const indent = " ".repeat(Math.min(5, tabWidth));
    for (const section of ["***", "- subitem"]) {
      const result = layout("- foo\n  " + section + "\n", { tabWidth });
      assert.equal(result, "- foo\n" + indent + section + "\n");
      assert.equal(layout(result, { tabWidth }), result);
    }
  }
});
test("a leading list code block uses the marker width on all its rows", () => {
  for (const [marker, width] of [
    ["-", 2],
    ["10.", 4],
  ]) {
    const content = " ".repeat(width);
    const later = " ".repeat(width + 2);
    const source = `${marker} ~~~text\n${content}  literal  \n${content}~~~\n\n${content}Following paragraph.\n`;
    const expected = `${marker} ${fence}text\n${content}  literal  \n${content}${fence}\n\n${later}Following paragraph.\n`;
    const formatted = layout(source, { tabWidth: width + 2 });
    assert.equal(formatted, expected);
    assert.equal(layout(formatted, { tabWidth: width + 2 }), expected);
  }
});

test("a leading nested list keeps its own code fence and continuation columns", () => {
  const source = "- - ~~~js\n    a\n    ~~~\n\n    Inner.\n\n  After.\n";
  const printed = layout(source, { tabWidth: 4 });
  assert.equal(
    printed,
    `- - ${fence}js\n    a\n    ${fence}\n\n      Inner.\n\n  After.\n`,
  );
  assert.equal(layout(printed, { tabWidth: 4 }), printed);
});

test("a number alone on its line gets a backslash only outside a formula", () => {
  for (const [input, expected] of [
    ["See item\n2.\nNext.\n", "See item\n2\\.\nNext.\n"],
    ["Let $a\n2.\nb$ be.\n", "Let $a\n2.\nb$ be.\n"],
    [
      "Item\n1.\nLet $a\n2.\nb$ be, $c$ and\n3.\n",
      "Item\n1\\.\nLet $a\n2.\nb$ be, $c$ and\n3\\.\n",
    ],
  ]) {
    assert.equal(layout(input), expected);
    assert.equal(layout(expected), expected);
  }
});

test("destinations and titles round-trip when unwrapped text would change their meaning", () => {
  for (const [input, expected] of [
    ["[//]: <> (comment)", '[//]: <> "comment"'],
    ["[ref]: <https://example.org/a)b>", "[ref]: <https://example.org/a)b>"],
    ["[ref]: <x(y)>", "[ref]: x(y)"],
    ["[ref]: <a\\\\\\<b\\>c&amp;lt;>", "[ref]: <a\\\\\\<b\\>c\\&lt;>"],
    ['[x](<> "Hi")', '[x](<> "Hi")'],
    [
      '[x](https://example.org "Show &amp;copy;")',
      '[x](https://example.org "Show \\&copy;")',
    ],
    ['[r]: path "Show &amp;#65;"', '[r]: path "Show \\&#65;"'],
  ]) {
    assert.equal(layout(input), expected + "\n");
    assert.equal(layout(expected + "\n"), expected + "\n");
  }
});
test("cell content and recovered headings keep authored Unicode and omit heading delimiters", () => {
  assert.equal(
    layout("a | b\n--|--\nX | \u00a0\n"),
    "| a   | b   |\n| --- | --- |\n| X   | \u00a0   |\n",
  );
  for (const source of [
    "Contact [person@example.org]\n===\n",
    "# Contact [person@example.org] ###\n",
  ]) {
    assert.equal(layout(source), "# Contact [person@example.org]\n");
  }
  assert.equal(layout("- foo\n  ***\n  bar\n"), "- foo\n  ***\n  bar\n");
});

test("table destinations and titles keep literal pipes inside their cells", () => {
  for (const media of [
    "[link](https://example.test/a\\|b)",
    '[link](https://example.test/a "one\\|two")',
    "![image](https://example.test/a\\|b)",
    '[link](<https://example.test/a(b)\\|c> "one\\|two")',
  ]) {
    const source = "| A | B |\n|---|---|\n| " + media + " | x |\n";
    const printed = layout(source);
    assert.ok(printed.includes(media), printed);
    assert.equal(parse(printed).children[0].children[1].children.length, 2);
    assert.equal(layout(printed), printed);
  }
  assert.equal(
    layout("[link](https://example.test/a|b)\n"),
    "[link](https://example.test/a|b)\n",
  );
});

test("literal trailing hashes survive conversion to an ATX heading", () => {
  for (const [text, output] of [
    ["Issue #\n===\n", "# Issue \\#\n"],
    ["Issue ###\n---\n", "## Issue \\###\n"],
    ["> Issue ##\n> ===\n", "> # Issue \\##\n"],
    ["#######\n===\n", "# \\#######\n"],
    ["Issue \\#\n===\n", "# Issue \\#\n"],
    ["# Closing hashes ###\n", "# Closing hashes\n"],
    ["C#\n===\n", "# C#\n"],
  ]) {
    assert.equal(layout(text), output, text);
    assert.equal(layout(output), output);
    assert.equal(parse(output).children[0].type, parse(text).children[0].type);
  }
});
