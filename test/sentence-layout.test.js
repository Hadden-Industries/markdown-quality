// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "../src/analysis.js";
import { processLogicalDocument } from "../src/quality.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";
import { replaceFirst } from "./helpers.js";

const kinds = (text) =>
  auditSentenceLayout(text, parse(text)).map(({ line, rule }) => [line, rule]);

for (const [input, expected] of [
  ["Use („term“). Next idea.\n", "Use („term“).\nNext idea.\n"],
  [
    "Compare „one“ and „two” today. Next idea.\n",
    "Compare „one“ and „two” today.\nNext idea.\n",
  ],
  [
    "Read\nthis OP_0...OP_16 today. Next step.\n",
    "Read this OP_0...OP_16 today.\nNext step.\n",
  ],
  [
    "Compare\nNODE_3...NODE_9 first. Then stop.\n",
    "Compare NODE_3...NODE_9 first.\nThen stop.\n",
  ],
  [
    "Read\nthis ⌊e·(N−1)!⌋ today. Next step.\n",
    "Read this ⌊e·(N−1)!⌋ today.\nNext step.\n",
  ],
  [
    "- A\n\n  <!-- test -->\n\n  Read\n  this today. Next sentence.\n",
    "- A\n\n  <!-- test -->\n\n  Read this today.\n  Next sentence.\n",
  ],
  [
    "- A\n  - B\n\n    <!-- test\n    note -->\n\n    Read\n    this today. Next sentence.\n",
    "- A\n  - B\n\n    <!-- test\n    note -->\n\n    Read this today.\n    Next sentence.\n",
  ],
]) {
  test(
    "accepted open-document boundary: " + JSON.stringify(input),
    async () => {
      assert.equal(formatSentences(input, parse(input)), expected);
      assert.equal(formatSentences(expected, parse(expected)), expected);
      assert.ok(
        auditSentenceLayout(input, parse(input)).some(
          (d) => d.severity === "error",
        ),
      );
      assert.deepEqual(
        auditSentenceLayout(expected, parse(expected)).filter(
          (d) => d.severity === "error",
        ),
        [],
      );
      let text = input;
      for (const mode of ["format", "check", "format"]) {
        const report = await processLogicalDocument({
          root: fileURLToPath(new URL("../", import.meta.url)),
          path: "docs/sentence-example.md",
          mode,
          content: Buffer.from(text),
        });
        assert.deepEqual(report.errors, []);
        assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
        text = Buffer.from(report.document.contentBase64, "base64").toString();
        assert.equal(text, expected);
      }
    },
  );
}

for (const [label, input, expected = input, printed = expected] of [
  [
    "authored HTML context 1",
    "<div><!--\n\nExample: <!--x--> <pre>**first\nsecond**</pre>\n",
  ],
  [
    "authored HTML context 2",
    "<div\n\nExample: <code>**first\nsecond**</code>\n",
  ],
  [
    "authored HTML context referenced footnote",
    "[^a]: <div><!--\n\nExample: <code>**first\nsecond**</code>[^a]\n",
  ],
  [
    "authored HTML context 4",
    "Example: <textarea>**see <code>first\nsecond</code> here**</textarea>\n",
  ],
  [
    "authored HTML context 10",
    "**Say “<code>Stop!</code>”\n[^1] <code>Next</code> now.**\n\n[^1]: Note.\n",
  ],
  [
    "authored HTML context standalone textarea",
    "Example: <textarea>**first\nsecond**</textarea>\n",
  ],
  [
    "authored HTML context prose after an open footnote literal",
    "[^a]: Example: <pre>one\n    two\n\nOutside. Next.[^a]\n",
  ],
  [
    "authored HTML context footnote close",
    "Example: <pre>start\n\n[^a]: </pre>\n\n**one\ntwo**\n\n</pre>\n\nOutside. Next.[^a]\n",
  ],
  [
    "continuation review 1",
    "Example: <pre>start\n\n<div><!--\n\n<div></pre></div>\n--></div>\n\n**first\nsecond**\n\n</pre>\n",
  ],
  [
    "continuation review 2",
    "Example: <textarea>*x</textarea>* <pre>**first\nsecond**</pre>\n",
  ],
  [
    "continuation review 3",
    "<div><svg><title/></svg></div>\n\nExample: <code>**first\nsecond**\n\n</code>\n",
  ],
  [
    "continuation review 7",
    "**I paid $5 and said “Stop!&rdquo;\nNext I paid 6$.**\n",
  ],
  ["continuation review 8", "**Say “Stop!”\n<code>Next</code> now.**\n"],
  ["continuation review 9", "**He said “Stop!”\n``Next!''**\n"],
  [
    "continuation review nested close in block attribute",
    'Example: <pre>start\n\n<div title="\n\n<div></pre></div>\n"></div>\n\n**first\nsecond**\n\n</pre>\n',
  ],
  [
    "continuation review decoded dollar stop",
    "**I paid $5 and said “Stop&#33;”\nNext I paid 6$.**\n",
  ],
  [
    "continuation review HTML code before a comment",
    "**Say <code>Stop!</code><!--x-->\nNext.**\n",
  ],
  [
    "continuation review HTML code title",
    "**Say “Title”\n<code>Next</code> now.**\n",
    "**Say “Title” <code>Next</code> now.**\n",
  ],
  ["continuation review numeric TeX", "**He said “Stop!”\n``2 items!''**\n"],
  [
    "continuation review nested visible code",
    "**Say “Stop!”\n<code><em>Next</em></code> now.**\n",
  ],
  [
    "continuation review empty literal title continuation",
    "**A short title\n<code>value</code> now.**\n",
    "**A short title <code>value</code> now.**\n",
  ],
  [
    "displayed boundary block slash opener",
    "Example: <pre>start\n\n<pre/>\n\n</pre>\n\n**first\nsecond**\n\n</pre>\n",
  ],
  [
    "displayed boundary indented code close",
    "Example: <code>**first\nsecond**\n\n  </code>\n",
  ],
  [
    "displayed boundary indented pre close",
    "Example: <pre>**first\nsecond**\n\n  </pre>\n\nNew sentence. More text.\n",
  ],
  [
    "displayed boundary block tag with apparent close in attributes",
    'Example: <pre>start\n\n<div title="</pre>">text</div>\n\n**first\nsecond**\n\n</pre>\n\nAfter. More.\n',
  ],
  [
    "displayed boundary multiple block-level tags",
    "Example: <pre>start\n\n<div><pre/></div>\n\n</pre>\n\n**first\nsecond**\n\n</pre>\n",
  ],
  [
    "displayed boundary declined ordered marker",
    "**Say “*Stop!*”\n        1. next**\n",
    undefined,
    "**Say “*Stop!*”\n    1. next**\n",
  ],
  [
    "displayed boundary encoded closing quotation",
    "**Say “Stop!&#8221;<!--x-->\nNext.**\n",
  ],
  [
    "displayed boundary encoded terminal and closer",
    "**Say “Stop&#33;&rdquo;<!--x-->\nNext.**\n",
  ],
  ["displayed boundary inline code starter", "**Say “Stop!”\n`Next` now.**\n"],
  [
    "displayed boundary code before comment",
    "**Say `Stop!`<!--x-->\nNext.**\n",
  ],
  [
    "displayed boundary empty inline line",
    "**Say “Stop!”\n<span></span>\nNext.**\n",
  ],
  [
    "displayed boundary wrapped title",
    "**Say “Title”\n`Next` now.**\n",
    "**Say “Title” `Next` now.**\n",
  ],
  [
    "displayed boundary encoded lowercase title",
    "**Say “Title&rdquo;<!--x-->\nmore.**\n",
    "**Say “Title&rdquo;<!--x--> more.**\n",
  ],
  [
    "source-aware literal across closing emphasis",
    "Example: **<code>first**\nsecond</code>\n",
  ],
  [
    "source-aware literal across opening emphasis",
    "Example: <code>first\n**second</code>**.\n",
  ],
  [
    "source-aware unclosed pre through the last paragraph",
    "Before. More.\n\nExample: <pre>**first\nsecond**<pre/></pre>\n\nIndependent. More.\n",
    "Before.\nMore.\n\nExample: <pre>**first\nsecond**<pre/></pre>\n\nIndependent. More.\n",
  ],
  [
    "source-aware pre that only a later block closes",
    "Example: <pre>first\nsecond\n\nStill here. More.\n\n</pre>\n\nAfter. More.\n",
  ],
  [
    "source-aware completed sentence before a line break element",
    "One thing happened. <br>\nIt was followed by another.\n",
  ],
  [
    "source-aware nested slash tag",
    "Example: <pre>**first\nsecond**<pre/></pre>\n",
  ],
  [
    "source-aware nested code and slash",
    'Example: <code>**first\nsecond**<code data-x="/" /></code>\n',
  ],
  [
    "source-aware crossed literal tags",
    "Example: <pre>**first\nsecond**<code></pre>**third\nfourth**</code>\n",
  ],
  ["source-aware marker after nested emphasis", "**Say “*Stop!*”\n2. next**\n"],
  [
    "source-aware unresolved speech before marker",
    "Use ``red'' and “blue then „green\n        - more\n",
    undefined,
    "Use ``red'' and “blue then „green\n    - more\n",
  ],
  ["source-aware closing HTML inside quotation", "„<em>Stop!</em>“\nNext.\n"],
  [
    "source-aware comment nested in emphasis",
    "**Say *„Stop!“<!--x-->*\nNext.**\n",
  ],
  ["source-aware padding before closer", "**<em>«Stop! »</em>\nNext.**\n"],
  [
    "source-aware recovered list possessive",
    "- [Contact\n  a@b.org][]'s addresses. Next item.\n",
    "- [Contact a@b.org][]'s addresses.\n  Next item.\n",
  ],
  [
    "source-aware recovered numbered list possessive",
    "10. [Contact\n    a@b.org][]'s addresses. Next item.\n",
    "10. [Contact a@b.org][]'s addresses.\n    Next item.\n",
  ],
  ["source-aware empty anchor", '<em>Stop!</em><a id="end"></a>\nNext.\n'],
  [
    "source-aware title control",
    "**Say “*Namex*”\n2. next**\n",
    "**Say “*Namex*” 2. next**\n",
  ],
  [
    "source-aware word in anchor",
    '<em>Stop!</em><a id="end">word</a>\nnext.\n',
    '<em>Stop!</em><a id="end">word</a> next.\n',
  ],
  [
    "source-aware independent prose after nested literal",
    "Example: <pre>**first\nsecond**<pre/></pre></pre>\n\n**first\nsecond**\n",
    "Example: <pre>**first\nsecond**<pre/></pre></pre>\n\n**first second**\n",
  ],
  [
    "quoted title before invisible comment",
    "Read the [“A title”][ref]<!--x-->\nsection now.\n\n[ref]: https://example.com\n",
    "Read the [“A title”][ref]<!--x--> section now.\n\n[ref]: https://example.com\n",
  ],
  [
    "quoted sentence before invisible comment",
    "Read [“It ends!”][ref]<!--x-->\nNext.\n\n[ref]: https://example.com\n",
  ],
  [
    "visible text protected by closing HTML",
    "<ins>How is this done?</ins>\nWe explain below.\n",
  ],
  [
    "nonvoid pre tag",
    'Example: <pre class="sample" />**first\nsecond**</pre>\n',
  ],
  [
    "self-closing spelling of a nonvoid code tag",
    "Use <code/>**first\nsecond**</code> here.\n",
  ],
  ["protected indented marker", "**one<br>\n    - more**\n"],
  ["protected numeric marker", "**„Stop!“\n2. next**\n"],
  [
    "backward Czech pair",
    "First one. Second one uses ``red'' and “blue then „green.\n",
  ],
  ["nested speech and invisible comment", "**Say *„Stop!“*<!--x-->\nNext.**\n"],
  [
    "badge in strikethrough",
    "**~~[![Build](b.svg)](a)~~\n~~[![Docs](d.svg)](b)~~**\n",
  ],
  [
    "recovered sibling in list",
    "- See [the site at\n  https://example.com] for details.\n",
    "- See [the site at https://example.com] for details.\n",
  ],
  [
    "unresolved inline HTML label",
    "[<em>Label</em>][]'s addresses. Next item.\n",
    "[<em>Label</em>][]'s addresses.\nNext item.\n",
  ],
  ["HTML stop before a styled break", "**<em>Stop!</em>\nNext.**\n"],
  ["stop before a closing HTML element", "<em>Stop!</em>\nNext.\n"],
  ["nested HTML and comments", "**<b>Stop!</b><!--x--><!--y-->\nNext.**\n"],
  ["protected numeric continuation before digits", "Stop!\n2. next\n"],
  [
    "wrapped sentence in separate styles",
    "**Say *hello*<!--x-->\nmore.**\n",
    "**Say *hello*<!--x--> more.**\n",
  ],
  [
    "inline link stop before a comment",
    "**[Stop!](https://example.com)<!--x-->\nNext.**\n",
  ],
  [
    "unresolved label with bracket in an attribute",
    "[<em title=']'>Label</em>][]'s addresses. Next item.\n",
    "[<em title=']'>Label</em>][]'s addresses.\nNext item.\n",
  ],
  [
    "closing quote with a digit after a comment",
    "**Say *„Stop!“*<!--x-->\n2 items.**\n",
  ],
  ["closing HTML and commentary", "<em>Stop!</em><!--x-->\nNext.\n"],
  [
    "quoted mixed pairs",
    "First one. Second one uses ``red'' and „blue“ plus “green”.\n",
    "First one.\nSecond one uses ``red'' and „blue“ plus “green”.\n",
  ],
  ["preformatted HTML", "Example: <pre>**first\nsecond**</pre>\n"],
  [
    "code with a trailing attribute slash",
    "Use <code data-dir=/tmp/>**first\nsecond**</code> here.\n",
  ],
  ["numeric split chain", "[Label][]'s addresses. 2. 3. test.\n"],
  ["line break tag", "**one<br>\ntwo**\n"],
  ["invisible comment", "**Stop!<!--x-->\nNext.**\n"],
  ["badge links", "**[![Build](build.svg)](a)\n[![Docs](docs.svg)](b)**\n"],
  ["Czech stop", "**„Stop!“\nNext.**\n"],
  [
    "balanced speech",
    "First one. Second one uses ``red'' and „blue“.\n",
    "First one.\nSecond one uses ``red'' and „blue“.\n",
  ],
  ["unclosed speech", "First one. Second one uses ``red'' and „blue.\n"],
  ["explicit quote marker", "> Some text\n>     - more text\n"],
  [
    "lazy quote marker",
    "> Some text\n    - more text\n",
    "> Some text - more text\n",
    "> Some text\n>     - more text\n",
  ],
  [
    "lazy quote number",
    "> Some text\n    2. more text\n",
    "> Some text 2. more text\n",
    "> Some text\n> 2. more text\n",
  ],
  [
    "recovered list continuation",
    "- See [https://example.com] and\n  **review**.\n",
    "- See [https://example.com] and **review**.\n",
  ],
  [
    "styled unresolved possessive",
    "[*Label*][]'s addresses. Next item.\n",
    "[*Label*][]'s addresses.\nNext item.\n",
  ],
  [
    "numeric quote marker",
    "> Some text\n>     2. more text\n",
    undefined,
    "> Some text\n> 2. more text\n",
  ],
  ["heading quote marker", "> A\n>     # text\n"],
  [
    "recovered list continuation before code",
    "- See [https://example.com] and\n  `read`.\n",
    "- See [https://example.com] and `read`.\n",
  ],
  ["long numeric split chain", "First line. 2. 3. 4. 5. test.\n"],
  [
    "nested code and tags",
    "Use <CODE data-dir='/tmp/'>**first\nsecond**</CODE> here.\n",
  ],
  ["ordinary styled wrap", "**one\ntwo**\n", "**one two**\n"],
  [
    "ordinary styled comment wrap",
    "**one<!--x-->\ntwo**\n",
    "**one<!--x--> two**\n",
  ],
  [
    "ordinary paired speech",
    "First one. Second one uses ``red'' and “blue”.\n",
    "First one.\nSecond one uses ``red'' and “blue”.\n",
  ],
]) {
  test("protected and editable continuations in " + label, async () => {
    assert.equal(formatSentences(input, parse(input)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
    const audit = auditSentenceLayout(expected, parse(expected));
    assert.deepEqual(
      audit.filter((d) => d.severity === "error"),
      [],
    );
    let text = input;
    for (const mode of ["format", "check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        mode,
        content: Buffer.from(text),
      });
      assert.deepEqual(report.errors, []);
      assert.deepEqual(
        report.diagnostics.filter(
          (d) =>
            ["sentence", "formatter"].includes(d.source) &&
            d.severity === "error",
        ),
        [],
      );
      text = Buffer.from(report.document.contentBase64, "base64").toString();
      assert.equal(text, printed);
    }
  });
}

test("source-aware protected gaps survive combinations of wrappers and padding", () => {
  const wrappers = [
    (s) => s,
    (s) => "<em>" + s + "</em>",
    (s) => "*" + s + "*",
    (s) => s + "<!--x-->",
    (s) => "<a id='x'></a>" + s + "<!--y-->",
  ];
  for (const outer of wrappers)
    for (const inner of wrappers)
      for (const pad of ["", " "]) {
        const body = outer("„" + inner("Stop!") + pad + "“");
        const raw = "Say " + body + "\nNext.\n";
        assert.equal(formatSentences(raw, parse(raw)), raw, raw);
      }
});

test("a container with an open literal gives one notice for all its prose", async () => {
  const input =
    "> Alpha!Beta.\n>\n".repeat(1001) + "> Example: <pre>start\n>\n> </pre>\n";
  const notices = auditSentenceLayout(input, parse(input), undefined, {
    includeHolds: true,
  });
  assert.deepEqual(
    notices.map((d) => [d.line, d.rule, d.severity]),
    [[1, "held", "info"]],
  );
  const report = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/limit.md",
    mode: "format",
    content: Buffer.from(input),
  });
  assert.deepEqual(report.errors, []);
  assert.equal(
    Buffer.from(report.document.contentBase64, "base64").toString(),
    input,
  );
});

test("one contiguous literal is charged once under the diagnostic limit", async () => {
  const input =
    "Example: <pre>start\n\n" + "word\n\n".repeat(1001) + "</pre>\n";
  const notices = auditSentenceLayout(input, parse(input), undefined, {
    includeHolds: true,
  });
  assert.equal(notices.length, 1);
  assert.deepEqual(
    [notices[0].line, notices[0].rule, notices[0].severity],
    [1, "held", "info"],
  );
  assert.match(notices[0].message, /1–2005/u);
  for (const mode of ["format", "check", "format"]) {
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      mode,
      content: Buffer.from(input),
    });
    assert.deepEqual(report.errors, []);
    assert.equal(report.exitCode, 0);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      input,
    );
    assert.equal(report.diagnostics.filter((d) => d.rule === "held").length, 1);
  }
  // Formatting stops at the first open literal and does not resume.
  const two =
    "Example: <pre>one\n\nbody\n\n</pre>\n\nOutside. Next.\n\nExample: <pre>two\n\nbody\n\n</pre>\n";
  const findings = auditSentenceLayout(two, parse(two), undefined, {
    includeHolds: true,
  });
  assert.deepEqual(
    findings.map((d) => [d.rule, d.line]),
    [["held", 1]],
  );
  assert.match(findings[0].message, /1–13/u);
});

test("continuation review treats visible inline code ends like other closing markup", async () => {
  for (const ending of [
    "<code>Stop!</code>",
    "<code>Stop!<i></i></code>",
    "\x60Stop!\x60",
    "<code>value</code>",
  ]) {
    for (const style of ["", "**"]) {
      const input = style + ending + "\nNext." + style + "\n";
      const expected = ending.includes("value")
        ? replaceFirst(input, "\n", " ")
        : input;
      assert.equal(formatSentences(input, parse(input)), expected);
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        mode: "format",
        content: Buffer.from(input),
      });
      assert.deepEqual(report.errors, []);
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        expected,
      );
    }
  }
});

test("authored HTML context of an unused footnote cannot release body code", async () => {
  const input =
    "[^unused]: <div><!--\n\nExample: <code>**first\nsecond**</code>\n";
  assert.equal(formatSentences(input, parse(input)), input);
  const report = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/sentence-example.md",
    mode: "format",
    content: Buffer.from(input),
  });
  assert.equal(report.exitCode, 1);
  assert.ok(
    report.diagnostics.some((d) => d.rule === "markdown/no-unused-definitions"),
  );
  assert.equal(
    Buffer.from(report.document.contentBase64, "base64").toString(),
    input,
  );
});

test("literal punctuation cannot suppress the findings of the prose around it", () => {
  for (const punctuation of ["(", "[", "“", "{", "「"]) {
    const text = "Example: <pre>" + punctuation + "</pre> Alpha!Beta.\n";
    const rows = auditSentenceLayout(text, parse(text), undefined, {
      includeHolds: true,
    });
    assert.deepEqual(
      rows.map((d) => [d.line, d.rule, d.severity]),
      [[1, "fused", "info"]],
      punctuation,
    );
  }
  const many = "Example: <pre>(</pre> Alpha!Beta.\n\n".repeat(1001);
  assert.throws(
    () =>
      auditSentenceLayout(many, parse(many), undefined, { includeHolds: true }),
    { code: "DIAGNOSTIC_LIMIT" },
  );
});

test("all directional closing marks retain authored breaks before words and numbers", () => {
  for (const [open, close] of [
    "„“",
    "“”",
    "«»",
    "‹›",
    "「」",
    "『』",
    "（）",
    "【】",
    "()",
    "[]",
    "{}",
    "‘’",
  ]) {
    for (const next of ["Next.", "2 items."]) {
      const input = "**" + open + "Stop!" + close + "\n" + next + "**\n";
      assert.equal(formatSentences(input, parse(input)), input);
    }
  }
});

test("a list item formats the paragraph below HTML, a quotation or a comment", async () => {
  for (const block of ["<div>text</div>", "> Quoted.\n\n  <!-- note -->"]) {
    const start = "- A\n\n  " + block + "\n\n";
    const text = start + "  Read\n  this today. Next sentence.\n";
    const expected = start + "  Read this today.\n  Next sentence.\n";
    assert.equal(formatSentences(text, parse(text)), expected);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      mode: "format",
      content: Buffer.from(text),
    });
    assert.deepEqual(report.errors, []);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      expected,
    );
  }
});

test("invisible comments preserve the preceding sentence stop without blocking ordinary wraps", async () => {
  for (const [input, expected = input] of [
    ["Done. <!-- note -->\nNext.\n"],
    ["終了。<!-- note -->\n次です。\n"],
    ["終了。 <!-- note\n  -->\n次です。\n"],
    ["Done!<!-- a --><!-- b -->\nNext.\n"],
    ["Keep <!-- note -->\nworking.\n", "Keep <!-- note --> working.\n"],
  ]) {
    assert.equal(formatSentences(input, parse(input)), expected);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      mode: "format",
      content: Buffer.from(input),
    });
    assert.deepEqual(report.errors, []);
    assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      expected,
    );
  }
});

for (const [input, expected = input] of [
  ["The owner chose **“Accept the limit.”**\nThe note records that choice.\n"],
  ["He asked “Why?”\nand left.\n"],
  [
    "The run ends with a Q&A. A later step sends the notes.\n",
    "The run ends with a Q&A.\nA later step sends the notes.\n",
  ],
  [
    "The export uses PROV-O. Each record has a source.\n",
    "The export uses PROV-O.\nEach record has a source.\n",
  ],
  [
    "The essay is by J.-P. Martin. It is long.\n",
    "The essay is by J.-P. Martin.\nIt is long.\n",
  ],
  ["He said “``Use 12” boards. Read “Chapter 2” now!''”\nNext.\n"],
  ...["«", "「", "（"].map((mark) => [
    "He said ``Wait! Type " + mark + " here.''\nNext.\n",
  ]),
  ["He said `` Wait! Do it! ''\nThen he left.\n"],
  ["He said `` Wait! Do it! '' Then he left.\n"],
  ["He said ``Wait! Type « here.'' [a@b.org]\nNext.\n"],
  ["Use **“Leave it.”**\n2026 was different.\n"],
]) {
  test("quotation and initial policy: " + JSON.stringify(input), async () => {
    assert.equal(formatSentences(input, parse(input)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
    const errors = (text) =>
      auditSentenceLayout(text, parse(text)).filter(
        (d) => d.severity === "error",
      );
    assert.deepEqual(errors(expected), []);
    assert.equal(errors(input).length, Number(input !== expected));
    for (const mode of ["format", "check"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        mode,
        content: Buffer.from(mode === "format" ? input : expected),
      });
      assert.deepEqual(report.errors, []);
      assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        expected,
      );
    }
  });
}

test("paired substitutions and formulas can carry a possessive or ordinal without opening speech", () => {
  for (const owner of [
    "{% data x %}'s",
    "{% endif %}'s",
    "{% if enabled %}'s",
    "$t$'s",
    "$k$'th",
    "$i$'st",
    "$j$'nd",
    "$z$'rd",
  ]) {
    const text = owner + " step. Next item.\n";
    const expected = owner + " step.\nNext item.\n";
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
    assert.deepEqual(kinds(expected), []);
  }
  for (const host of ["{% data x %}", "$k$"]) {
    const text = host + "'stay here. Wait.' Next item.\n";
    assert.equal(
      formatSentences(text, parse(text)),
      host + "'stay here. Wait.'\nNext item.\n",
    );
  }
});

test("independently proved text gaps survive GFM recovery without changing the recovered target", async () => {
  for (const suffix of [
    "Next [https://example.com] here.",
    "Next item. Contact [a@b.org][info].",
    'Next item.\n![a](https://example.com/a.jpg" width="380" height="280")',
  ]) {
    const text = "First item. " + suffix + "\n";
    const expected =
      "First item.\n" +
      suffix.replace("item. Contact", "item.\nContact") +
      "\n";
    const first = formatSentences(text, parse(text));
    assert.equal(first, expected);
    assert.equal(formatSentences(first, parse(first)), first);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      mode: "format",
      content: Buffer.from(text),
    });
    assert.deepEqual(report.errors, []);
    assert.equal(
      report.documentResults[0].candidate.outputBytes,
      Buffer.byteLength(expected),
    );
    assert.equal(
      report.documentResults[0].candidate.outputSha256,
      (await import("../src/contracts.js")).digest(expected),
    );
  }
});

test("recovered links preserve the quotation or bracket containing them", () => {
  for (const [source, expected] of [
    [
      'First item. He said "See [https://example.com] here. Wait." Then.\n',
      'First item.\nHe said "See [https://example.com] here. Wait."\nThen.\n',
    ],
    [
      "First item. [See a@b.org here. Next item.] Last one.\n",
      "First item.\n[See a@b.org here. Next item.] Last one.\n",
    ],
  ]) {
    assert.equal(formatSentences(source, parse(source)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
  }
  const escaped =
    'He said "See &amp; [https://example.com] here. Wait." Then.\n';
  assert.equal(
    formatSentences(escaped, parse(escaped)),
    escaped.replace('" Then.', '"\nThen.'),
  );
});

test("a retained finding follows the bytes reported by each operation", async () => {
  for (const [mode, line] of [
    ["check", 3],
    ["format", 4],
  ]) {
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      mode,
      content: Buffer.from("First one. Second one.\n\nHurry!Sale.\n"),
    });
    assert.deepEqual(report.errors, []);
    assert.deepEqual(
      report.diagnostics
        .filter((d) => d.source === "sentence")
        .map((d) => [d.rule, d.line, d.severity]),
      [["fused", line, "info"]],
    );
    assert.equal(report.exitCode, mode === "check" ? 1 : 0);
  }
});

test("a number starting a list-like continuation cannot leave an error after printing", async () => {
  for (const [input, expected] of [
    ["Hello. 2. test.\n", "Hello. 2. test.\n"],
    ["- Hello. 2) Test.\n", "- Hello. 2) Test.\n"],
    ["Hello. 2) Test. Done.\n", "Hello. 2) Test.\nDone.\n"],
    ["Hello. 1949. Test.\n", "Hello.\n1949.\nTest.\n"],
  ]) {
    let text = input;
    for (const mode of ["format", "check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        mode,
        content: Buffer.from(text),
      });
      assert.deepEqual(report.errors, []);
      assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
      text = Buffer.from(report.document.contentBase64, "base64").toString();
      assert.equal(text, expected);
      if (expected.startsWith("Hello. ") || expected.startsWith("- Hello.")) {
        assert.ok(
          report.diagnostics.some(
            (d) => d.rule === "fused" && d.severity === "info",
          ),
        );
      }
    }
  }
});

for (const [source, expected, finding] of [
  [
    "Alpha!Beta.\n\nFirst one. Second one.\n",
    "Alpha!Beta.\n\nFirst one.\nSecond one.\n",
    "fused",
  ],
  [
    "- item\n</example>\n\nFirst one. Second one.\n",
    "- item\n</example>\n\nFirst one.\nSecond one.\n",
    "held",
  ],
  [
    "> A long sentence that the author\n> wrapped by hand.\n",
    undefined,
    "wrap",
  ],
  ["これは文です。次の文です。\n", undefined, "fused"],
  ["9. Test\n1. [x]\n   $$\n       > 0\n   $$\n", undefined, "held"],
]) {
  test(
    "local holds keep unrelated edits and report only information on repeat: " +
      source.split("\n")[0],
    async () => {
      let text = source;
      for (const mode of ["format", "check", "format"]) {
        const report = await processLogicalDocument({
          root: fileURLToPath(new URL("../", import.meta.url)),
          path: "docs/sentence-example.md",
          content: Buffer.from(text),
          mode,
        });
        assert.deepEqual(report.errors, []);
        assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
        const findings = report.diagnostics.filter((d) =>
          ["sentence", "formatter"].includes(d.source),
        );
        assert.ok(
          findings.some((d) => d.rule === finding),
          JSON.stringify(findings),
        );
        assert.ok(findings.every((d) => d.severity === "info"));
        if (finding === "held") {
          const held = findings.filter(
            (d) => d.source === "formatter" && d.rule === "held",
          );
          assert.equal(held.length, 1);
          assert.equal(held[0].line, 1);
          assert.match(
            held[0].message,
            source.startsWith("-") ? /1[-–]2/u : /1[-–]5/u,
          );
        }
        if (mode === "format") {
          text = Buffer.from(
            report.document.contentBase64,
            "base64",
          ).toString();
          assert.equal(text, expected ?? source);
        }
      }
    },
  );
}

test("the same edit decision sets the severity of each sentence finding", () => {
  const input = "Alpha!Beta.\n\nFirst one. Second one.\n";
  assert.equal(
    formatSentences(input, parse(input)),
    "Alpha!Beta.\n\nFirst one.\nSecond one.\n",
  );
  assert.deepEqual(
    auditSentenceLayout(input, parse(input))
      .filter((d) => d.source === "sentence")
      .map((d) => [d.line, d.rule, d.severity]),
    [
      [1, "fused", "info"],
      [3, "fused", "error"],
    ],
  );
});

test("a possessive on an unresolved bracketed reference keeps the next sentence independent", () => {
  for (const host of ["[Label]", "[Label][]", "[Label][source]"]) {
    const text = host + "'s addresses. Next item.\n";
    const expected = host + "'s addresses.\nNext item.\n";
    assert.deepEqual(
      parse(text).children[0].children.map((node) => node.type),
      ["text"],
    );
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
    assert.deepEqual(kinds(text), [[1, "fused"]]);
    assert.deepEqual(kinds(expected), []);
  }
});

test("a bracket before quoted speech does not turn its opening into a possessive", () => {
  for (const speech of ["'stay here. Wait.'", " 's turn. Wait.'"]) {
    const text = "[Label][]" + speech + " Next item.\n";
    const expected = "[Label][]" + speech + "\nNext item.\n";
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.deepEqual(kinds(expected), []);
  }
});

test("stray, empty and escaped brackets cannot host a possessive", () => {
  for (const host of [
    "Label]",
    "[]",
    "\\[Label\\]",
    "\\[Label]",
    "[Label\\]",
  ]) {
    const text = host + "'s turn. Wait.' Next item.\n";
    const expected = host + "'s turn. Wait.'\nNext item.\n";
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.deepEqual(kinds(expected), []);
  }
});

test("breaks use observed terminal classes, case, and source spelling", () => {
  const cases = [
    ["Alpha. Beta.\n", "Alpha.\nBeta.\n"],
    [
      "History refs. A valid signature. Next.\n",
      "History refs. A valid signature.\nNext.\n",
    ],
    ["See fig. Two and ref. A.\n", "See fig. Two and ref. A.\n"],
    ["Alpha. beta.\n", "Alpha. beta.\n"],
    ["Alpha.Beta\n", "Alpha.Beta\n"],
    ["Alpha? beta.\n", "Alpha?\nbeta.\n"],
    ["Wait... Then go.\n", "Wait...\nThen go.\n"],
    ["Wait… Then go.\n", "Wait… Then go.\n"],
    ["On No. 5. Next.\n", "On No. 5.\nNext.\n"],
    ["Pi is 3.14. Next.\n", "Pi is 3.14.\nNext.\n"],
    [
      "Dr. Vale met A. Hart. Then left.\n",
      "Dr. Vale met A. Hart.\nThen left.\n",
    ],
    ["We saw dr. Next witness.\n", "We saw dr.\nNext witness.\n"],
    ["The U.S. Army came. Then left.\n", "The U.S.\nArmy came.\nThen left.\n"],
    ["Hold, e.g. this case. Next.\n", "Hold, e.g. this case.\nNext.\n"],
    ["Alpha. Éclair.\n", "Alpha.\nÉclair.\n"],
    ["Alpha. άνθρωπος.\n", "Alpha. άνθρωπος.\n"],
    ["你好。 世界！ 然后继续？\n", "你好。\n世界！\n然后继续？\n"],
    ["مرحبا؟ نعم. وبعدها.\n", "مرحبا؟\nنعم.\nوبعدها.\n"],
    ["Alpha&#46; Beta.\n", "Alpha&#46; Beta.\n"],
    ["Alpha\\. Beta.\n", "Alpha\\.\nBeta.\n"],
    ["Alpha. \uE200ref\uE201 Beta.\n", "Alpha. \uE200ref\uE201 Beta.\n"],
    ["Alpha. 🧭 Beta.\n", "Alpha.\n🧭 Beta.\n"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(formatSentences(input, parse(input)), expected, input);
    assert.equal(formatSentences(expected, parse(expected)), expected, input);
    assert.deepEqual(kinds(expected), [], input);
  }
});

test("joins and fusions have independent diagnostics", () => {
  const cases = [
    ["Alpha!Beta.\n", "Alpha!Beta.\n", [[1, "fused"]]],
    ["你好。世界！\n", "你好。世界！\n", [[1, "fused"]]],
    ["Alpha. ~beta~.\n", "Alpha. ~beta~.\n", [[1, "fused"]]],
    ["Alpha\nContinues here.\n", "Alpha Continues here.\n", []],
    ["Alpha\ncontinues here.\n", "Alpha continues here.\n", [[2, "wrap"]]],
    ["Alpha;\nthen here.\n", "Alpha; then here.\n", []],
    ["Alpha\nand continues.\n", "Alpha and continues.\n", []],
    ["Alpha.\nthen here.\n", "Alpha.\nthen here.\n", []],
    [
      "Alpha\ncontinues. Beta.\n",
      "Alpha continues.\nBeta.\n",
      [
        [2, "fused"],
        [2, "wrap"],
      ],
    ],
    ["One. Two. Three.\n", "One.\nTwo.\nThree.\n", [[1, "fused"]]],
  ];
  for (const [input, expected, diagnostics] of cases) {
    assert.equal(formatSentences(input, parse(input)), expected, input);
    assert.deepEqual(kinds(input), diagnostics, input);
  }
  assert.deepEqual(auditSentenceLayout(cases[0][0], parse(cases[0][0])), [
    {
      column: 1,
      line: 1,
      message: "Sentence layout: fused.",
      rule: "fused",
      severity: "info",
      source: "sentence",
    },
  ]);
});

test("an uneditable sentence boundary holds only its own paragraph", () => {
  const editable = "Bonjour à tous. Ça va bien!\n\n";
  const formatted = "Bonjour à tous.\nÇa va bien!\n\n";
  const cases = [
    [
      "漢字です。次の文です。\n",
      true,
      [
        [1, "fused"],
        [3, "fused"],
      ],
    ],
    [
      "漢字です。 次の文です。\n",
      false,
      [
        [1, "fused"],
        [3, "fused"],
      ],
    ],
    [
      "Did it work?Yes.\n",
      true,
      [
        [1, "fused"],
        [3, "fused"],
      ],
    ],
    [
      "Gamma. 1) Something.\n",
      true,
      [
        [1, "fused"],
        [3, "fused"],
      ],
    ],
    ["Alpha.Beta.\n", false, [[1, "fused"]]],
    ["Wait!_.\n", false, [[1, "fused"]]],
  ];
  for (const [body, hold, findings] of cases) {
    const text = editable + body;
    const tree = parse(text);
    const placed = body.replace("。 次", "。\n次");
    assert.equal(
      formatSentences(text, tree),
      formatted + (hold ? body : placed),
    );
    assert.equal(formatSentences(text, tree, { detectionOnly: true }), null);
    assert.deepEqual(kinds(text), findings);
  }
});

test("tight boundaries through punctuation and mixed scripts preserve diagnostics and authored bytes", () => {
  const prose = "Alpha. Beta.\n\n";
  const formatted = "Alpha.\nBeta.\n\n";
  const cases = [
    ['"Gamma!Delta."', true, false],
    ['Alice said "Gamma!Delta." End.', true, true],
    ['"Gamma! Delta."', false, false],
    ["(Gamma!Delta.)", true, false],
    ["[Gamma!Delta.]", false, false],
    ["OK?[Delta].", true, false],
    ["OK?(Delta).", true, false],
    ["OK?（Delta）.", true, true],
    ["OK? (Delta).", false, true, "OK?\n(Delta)."],
    ["OK? [Delta].", false, true, "OK?\n[Delta]."],
    ["OK?[ Delta].", false, false],
    ["OK?[] Delta.", false, true, "OK?[]\nDelta."],
    ["OK?() lower.", false, true, "OK?()\nlower."],
    ["OK?（ Delta）.", false, true, "OK?（\nDelta）."],
    ["Alpha!（） lower.", false, true, "Alpha!（）\nlower."],
    ["Test.『English』", true, true],
    ["Alpha![] 🌏", false, false],
    ["Alpha! 👋.", false, false],
    ["Alpha! 🌏 The end.", false, true, "Alpha!\n🌏 The end."],
    ["Alpha. [lower.] Second.", false, true, "Alpha.\n[lower.] Second."],
    ["Alpha. [lower] Next.", false, false],
    ["Alpha.[Word.] After.", true, true],
    ["Alpha.[word.] After.", true, true],
    ["[Gamma!Delta.] Then.", false, false],
    ["「Gamma!Delta.」", true, true],
    ["「First. Next.」", false, true, "「First.\nNext.」"],
    ["English.[中文](./word.md)。", true, true],
    ["中文.[word](./path.md)。", true, true],
    ["English.*中文*。", true, true],
    ["English.\x60中文\x60。", true, true],
    ["Dr.[Link](url).", false, false],
    ["ქართული.ტექსტი.", true, true],
    ["ᲜᲔᲢᲘ.English.", true, true],
    ["ႠႡ.English.", false, false],
    ["ⴀⴁ.ႠႡ.", false, false],
    ["ႠႡ. ⴀⴁ.", false, false],
    ["სხვა. მეორე.", false, true, "სხვა.\nმეორე."],
    ["漢字です.次の文です。", true, true],
    ["English.漢字。", true, true],
    ["A.中文。", true, false],
    ["தமிழ்.தொடர்ச்சி.", true, true],
    ["中文.12.", false, false],
    ["Éclair.À la fin.", false, false],
    ["3.14.", false, false],
  ];
  for (const [body, hold, fused, candidate = body] of cases) {
    const text = prose + body + "\n";
    const tree = parse(text);
    assert.equal(
      formatSentences(text, tree),
      formatted + (hold ? body : candidate) + "\n",
      body,
    );
    assert.equal(
      formatSentences(text, tree, { detectionOnly: true }),
      null,
      body,
    );
    assert.deepEqual(
      kinds(text),
      fused
        ? [
            [1, "fused"],
            [3, "fused"],
          ]
        : [[1, "fused"]],
      body,
    );
  }
});

test("a closing square bracket can preserve a line break without introducing one", () => {
  for (const [source, expected = source, findings = []] of [
    ["He wrote [Yes.]\nNext sentence.\n"],
    ["He wrote [Yes.] Next sentence.\n"],
    ["[Testing!]\nnext example.\n"],
    ["A [label]\ncontinues.\n", "A [label] continues.\n"],
    [
      "An unmatched bracket.] Next sentence.\n",
      "An unmatched bracket.]\nNext sentence.\n",
      [[1, "fused"]],
    ],
    ["An unmatched bracket.]\nNext sentence.\n"],
  ]) {
    assert.equal(formatSentences(source, parse(source)), expected);
    assert.deepEqual(kinds(source), findings);
  }
});

test("punctuation and inline labels retain independent word and edit decisions", () => {
  const cases = [
    ["Ready! __filename is local.", "Ready!\n__filename is local."],
    ["Ready. __filename is local."],
    ["Ready! ___name", "Ready!\n___name"],
    ["Use $5.20. Another.", "Use $5.20.\nAnother."],
    ["Ready. $5.20", "Ready.\n$5.20"],
    ["Ready. ~5 minutes left."],
    ["Ready. ~5", null],
    ["Ready. ~old~ New release.", null],
    ["Ready.~old~ New release."],
    ["Ready.~Alpha~", null],
    ["Ready. (*word*)", "Ready.\n(*word*)"],
    ["Ready.~~old~~ New release.", null],
    ["Ready.[](https://example.com)"],
    ["Ready. [text](page.md)", "Ready.\n[text](page.md)"],
    ["Ready.[text](page.md)", null],
    ["Ready. /a/file"],
    ["Welcome!🇨🇦"],
    ["Ready! ☐"],
    ["Great!±"],
    ["Ready! ✓"],
    ["Ready! []"],
    ["The operation finished!🎉. Next.", "The operation finished!🎉.\nNext."],
  ];
  for (const [body, placed] of cases) {
    const text = "Alpha. Beta.\n\n" + body + "\n";
    const expected = "Alpha.\nBeta.\n\n" + (placed ?? body) + "\n";
    const tree = parse(text);
    assert.equal(formatSentences(text, tree), expected, body);
    assert.equal(
      formatSentences(text, tree, { detectionOnly: true }),
      null,
      body,
    );
    assert.deepEqual(
      kinds(text),
      placed === undefined
        ? [[1, "fused"]]
        : [
            [1, "fused"],
            [3, "fused"],
          ],
      body,
    );
  }
});

test("shortcut citations keep their label semantics beside a terminal", () => {
  const suffix = "\n\n[ref]: https://example.com\n";
  for (const [body, hold, fused, expected = body] of [
    ["See this.[ref]", false, false],
    ["See this. [ref]", false, false],
    ["See this.[Ref]", true, false],
    ["See this. [Ref]", false, true, "See this.\n[Ref]"],
    ["See this.[ref][]", true, true],
    ["See this.[label][ref]", true, true],
    ["See this![ref]", false, false],
    ["See this![label][ref]", false, false],
    ["See this.[](https://example.com)", false, false],
  ]) {
    const text = "One. Two.\n\n" + body + suffix;
    assert.equal(
      formatSentences(text, parse(text)),
      "One.\nTwo.\n\n" + (hold ? body : expected) + suffix,
      body,
    );
    assert.deepEqual(
      kinds(text),
      fused
        ? [
            [1, "fused"],
            [3, "fused"],
          ]
        : [[1, "fused"]],
      body,
    );
  }
});

test("footnote labels keep their case and shortcut images stay opaque", () => {
  for (const [body, expected, fused] of [
    ["See this. [^ref]", "See this. [^ref]", false],
    ["See this. [^Ref]", "See this.\n[^Ref]", true],
    ["See this![x.]", "See this![x.]", false],
  ]) {
    const tail = "\n\n[^ref]: Explanation.\n\n[x.]: img.png\n";
    assert.equal(
      formatSentences(body + tail, parse(body + tail)),
      expected + tail,
    );
    assert.deepEqual(kinds(body + tail), fused ? [[1, "fused"]] : []);
  }
});

test("adjacent words after quotes, nested operators and option markers use their own boundaries", () => {
  for (const [body, placed = body, fused = false] of [
    ["This applies if (x != y)."],
    ["This applies if (x!=y)."],
    ["This applies if (x!+y)."],
    ["[**Please** proceed.]\nNext sentence."],
    ["Select one.( ) 1 ( ) 2"],
    ["Select one.( )\n1 ( ) 2", "Select one.( ) 1 ( ) 2"],
    ["Select one.( ) 1) First"],
    ["Select one.() Next.", "Select one.()\nNext.", true],
    ["Select one.( ) Next.", "Select one.( )\nNext.", true],
    ["Next.( )Next.", null, true],
    ["**Hi.**中文。"],
    ["小明笑了。“好！”他说。", null, true],
    ["小明笑了。“好！”", null],
    ["“Hi.”Hello.", null, true],
    ["“Hi.”hello."],
    ["“Hi!”hello.", null],
    ["「よし。」 hello.", "「よし。」\nhello.", true],
  ]) {
    const text = "Alpha. Beta.\n\n" + body + "\n";
    const expected = "Alpha.\nBeta.\n\n" + (placed ?? body) + "\n";
    assert.equal(formatSentences(text, parse(text)), expected, body);
    assert.deepEqual(
      kinds(text),
      fused
        ? [
            [1, "fused"],
            [3, "fused"],
          ]
        : [[1, "fused"]],
      body,
    );
  }
});

test("formatting sees through joinable soft breaks and stops at inline boundaries", async () => {
  for (const [source, expected] of [
    ["Great! 🎉\nNext step.", "Great!\n🎉 Next step."],
    ["Ready. (\n<https://example.com>)", "Ready.\n( <https://example.com>)"],
    ["She said “Hi!” (\n*details*)", "She said “Hi!”\n( *details*)"],
    ["She asked “What?” 🔗 `details`", "She asked “What?”\n🔗 `details`"],
    ["Great! 🎉 <kbd>Next</kbd> step.", "Great!\n🎉 <kbd>Next</kbd> step."],
    ["Ready. 🎉 <kbd>Next</kbd> step.", "Ready. 🎉 <kbd>Next</kbd> step."],
    ["Ready. 🎉 <!-- detached -->", "Ready.\n🎉 <!-- detached -->"],
    [
      "**Ready.** 🔗 [details](https://example.com)",
      "**Ready.** 🔗 [details](https://example.com)",
    ],
    ["First. (\nShe wrote)", "First.\n( She wrote)"],
    ["First. (\nshe wrote)", "First. ( she wrote)"],
    ["She said “Hi!” (\nshe wrote)", "She said “Hi!”\n( she wrote)"],
    ["First. (\n*details*)", "First.\n( *details*)"],
    ["First. (\n`code`)", "First.\n( `code`)"],
    ["First! (\\\nShe wrote)", "First! (\\\nShe wrote)"],
    ["First! (\n\nShe wrote)", "First! (\n\nShe wrote)"],
    ["Ready. 🎉\nnext step.", "Ready. 🎉 next step."],
    ["Ready. 🎉  \nNext step.", "Ready. 🎉  \nNext step."],
    ["Ready. 🎉\n\nNext step.", "Ready. 🎉\n\nNext step."],
    [
      "Ready. 🔗 [details](https://example.com)",
      "Ready.\n🔗 [details](https://example.com)",
    ],
    ["Ready. 🔗 *details*", "Ready.\n🔗 *details*"],
    ["Ready. 🔗 `details`", "Ready.\n🔗 `details`"],
    ["Ready. 🔗 details", "Ready. 🔗 details"],
  ]) {
    const text = source + "\n";
    const printed = formatSentences(text, parse(text));
    assert.equal(printed, expected + "\n");
    assert.equal(formatSentences(printed, parse(printed)), printed);
  }
  const content = Buffer.from("Great! 🎉\nNext step.\n");
  assert.deepEqual(kinds(content.toString()), []);
  for (const mode of ["check", "format"]) {
    const result = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content,
      mode,
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.exitCode, mode === "format" ? 0 : 1);
    if (mode === "format")
      assert.equal(
        Buffer.from(result.document.contentBase64, "base64").toString(),
        "Great!\n🎉 Next step.\n",
      );
  }
});

test("label punctuation and shortcut images respect enclosing prose", () => {
  const refs =
    "\n\n[1]: https://example.com\n\n[guide.md]: https://example.com\n\n[^smith.2020]: Note.\n\n[🚀 Launch]: icon\n\n[Logo.svg]: icon\n";
  for (const [body, hold, fused, expected = body] of [
    ["Read this. [guide.md]", false, true, "Read this.\n[guide.md]"],
    ["Read this.[guide.md]", true, true],
    ["Read this. [^smith.2020]", false, true, "Read this.\n[^smith.2020]"],
    ["She wrote “See this.[1]”", true, false],
    ["She said “Hi!'Yes'”", true, false],
    ["She said “Hi![[text]]”", false, false],
    ["(See ![x.y])", false, false],
    ["![🚀 Launch]", false, false],
    ["(See ![Logo.svg])", false, false],
    ["![Logo.svg]", false, false],
    ["Done. [](https://example.com) Next step.", false, false],
    ["Done.[](https://example.com) Next step.", false, false],
  ]) {
    const text = "One. Two.\n\n" + body + refs;
    assert.equal(
      formatSentences(text, parse(text)),
      "One.\nTwo.\n\n" + (hold ? body : expected) + refs,
      body,
    );
    assert.deepEqual(
      kinds(text),
      fused
        ? [
            [1, "fused"],
            [3, "fused"],
          ]
        : [[1, "fused"]],
      body,
    );
  }
});

test("quoted stops retain their origin before symbols and annotations", () => {
  for (const [body, expected = body] of [
    ["「**完了。**」次へ。"],
    ["She asked “What?” @alex replied.", "She asked “What?”\n@alex replied."],
    ["She asked “What?” he said."],
    ["He wrote “Yes.”¹ and left."],
    ["He wrote “Yes.”1-2 hours."],
    ["Select one.( )\n“Yes” ( ) “No”"],
    ["Select one.( ) “Yes” ( ) “No”", "Select one.( )\n“Yes” ( ) “No”"],
  ]) {
    const text = "One. Two.\n\n" + body + "\n";
    const result = "One.\nTwo.\n\n" + expected + "\n";
    assert.equal(formatSentences(text, parse(text)), result, body);
    assert.equal(formatSentences(result, parse(result)), result, body);
    assert.deepEqual(
      kinds(text),
      expected === body
        ? [[1, "fused"]]
        : [
            [1, "fused"],
            [3, "fused"],
          ],
      body,
    );
  }
});

test("prefixed citations, quoted annotations and potential block openers retain their context", () => {
  const refs =
    "\n\n[guide.md]: https://example.com\n\n[ref]: b\n\n[^ref]: Note.\n\n[^smith.2020]: Bibliography.\n\n[🚀 Launch!]: image\n";
  for (const [body, hold, fused, expected = body] of [
    ["Ready. [^smith.2020]: Note.", true, true],
    [
      "Ready. [^smith.2020] : Note.",
      false,
      true,
      "Ready.\n[^smith.2020] : Note.",
    ],
    ["Use this. ``` *thing*", true, true],
    ["She wrote “See this.[guide.md]”", false, false],
    ["He wrote [**Yes.**] Next sentence.", false, false],
    ["He wrote [**Yes.**]\nNext sentence.", false, false],
    ["Ready. 🔗 [ref]", false, false],
    ["Ready. 🔗 [^ref]", false, false],
    ["Ready. 🔗 [guide.md]", false, true, "Ready.\n🔗 [guide.md]"],
    ["![🚀 Launch!]", false, false],
    ["They asked (“What?”)¹ and left.", true, true],
    ["Done. [](../README.md) Next step.", false, false],
    ["Done. [](<../path>) Next step.", false, false],
    ["He wrote “Yes.”¹ ქართული.", true, true],
  ]) {
    const text = "One. Two.\n\n" + body + refs;
    const candidate = "One.\nTwo.\n\n" + (hold ? body : expected) + refs;
    assert.equal(formatSentences(text, parse(text)), candidate, body);
    assert.equal(formatSentences(candidate, parse(candidate)), candidate, body);
    assert.deepEqual(
      kinds(text),
      fused
        ? [
            [1, "fused"],
            [3, "fused"],
          ]
        : [[1, "fused"]],
      body,
    );
  }
});

test("sentence edits keep explicit continuation markers and definition-shaped text intact", async () => {
  for (const body of [
    "Ready! [^†]: <span>Note</span>",
    "Ready! [^*]: <em>note</em>",
    "> Ready. (\n> *Next* sentence.)",
    "> Ready! 🎉\n> *Next* sentence.",
    "He wrote “[**Yes.**]”\nNext sentence.",
    "He wrote ([**Yes.**])\nNext sentence.",
  ]) {
    const text = body + "\n";
    assert.equal(formatSentences(text, parse(text)), text, body);
    for (const mode of ["check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(text),
        mode,
      });
      assert.deepEqual(report.errors, [], body);
      if (mode === "format")
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString(),
          text,
          body,
        );
    }
  }
});

test("symbol prefixes keep their own edit gap separate from labels and destinations", () => {
  for (const [body, expected = body] of [
    ["**Ready.** 🎉 <!-- detached -->"],
    ["Done. 🎉 <!-- -->"],
    ["Done. 🎉 <!-- ... -->"],
    ["Done. 🎉 <!-- --> More.", "Done.\n🎉 <!-- --> More."],
    ["Ready.🔗 [](https://example.org)"],
    ["Ready.🔗[](https://example.org)"],
    ["Done. [](./2025-report.md)"],
    ["Done. [](../2025/notes.md)"],
    ["Done. [](../2025/NOTES.md)"],
    ["Done.[](<HTTPS://example.org/foo(1)>)"],
    ["She asked “What?” 🔗 [](consumer-guide.md)"],
    ["She asked “What?” [](consumer-guide.md)"],
    ["She said “Hi.” [details](url)", "She said “Hi.”\n[details](url)"],
    ["“**Hi.**” [details](url)"],
    ["Fig.→[日本語]\n\n[日本語]: https://example.com"],
  ]) {
    const text = "One. Two.\n\n" + body + "\n";
    const candidate =
      expected === null ? text : "One.\nTwo.\n\n" + expected + "\n";
    assert.equal(formatSentences(text, parse(text)), candidate, body);
    assert.equal(formatSentences(candidate, parse(candidate)), candidate, body);
    assert.deepEqual(
      kinds(text),
      expected === body
        ? [[1, "fused"]]
        : [
            [1, "fused"],
            [3, "fused"],
          ],
      body,
    );
  }
});

test("an emphatic stop can break before inline HTML without turning protected markup into a block", async () => {
  for (const [body, expected = body] of [
    ["She asked “What?” <kbd>next</kbd>", "She asked “What?”\n<kbd>next</kbd>"],
    ["Ready! <kbd>next</kbd>", "Ready!\n<kbd>next</kbd>"],
    ["Ready. <kbd>next</kbd>"],
    ["Ready! <br>", "Ready!\n<br>"],
    ["Ready! <div>Next</div>"],
    ["Ready! <!-- detached -->"],
  ]) {
    const text = body + "\n";
    assert.equal(formatSentences(text, parse(text)), expected + "\n");
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(text),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], body);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      expected + "\n",
      body,
    );
  }
});

test("a break cannot complete a definition or replace nonbreaking whitespace", async () => {
  for (const body of [
    "[Status]: Ready! <kbd>Enter</kbd>",
    "[Status]: Ready! Next step.",
    "Ready!\u00a0<kbd>Enter</kbd>",
    "Ready! \u00a0Next.",
    "Ready!\u202fNext.",
  ]) {
    const text = body + "\n";
    assert.equal(formatSentences(text, parse(text)), text);
    for (const mode of ["check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(text),
        mode,
      });
      assert.deepEqual(report.errors, [], body);
      if (mode === "format")
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString(),
          text,
        );
    }
  }
});

test("wrapping and quoted starters respect the actual words and the original markup", () => {
  const suffix = "\n\n[^†]: Note.\n";
  for (const [body, expected = body] of [
    ["He wrote “[**Yes.**]”\nthen left."],
    [
      "Done. 🎉 <!-- --> <kbd>Next</kbd> step.",
      "Done.\n🎉 <!-- --> <kbd>Next</kbd> step.",
    ],
    [
      "Done. 🎉 <!-- --> <https://example.com>",
      "Done.\n🎉 <!-- --> <https://example.com>",
    ],
    ['Done. 🎉 <!-- --> <span title="no visible words"></span>'],
    ["Ready.🔗[](./1.md)"],
    ["Ready. [](../1.2/notes.md)"],
    ["Ready! [](./1.md)"],
    ["Ready! [](../README.md)"],
    ["Ready. [](./1/notes.md)"],
    ["She said “Hi.” [^†]"],
    ["She said “Hi.” [^†] Next.", "She said “Hi.”\n[^†] Next."],
    ["「完了。」 [](../README.md)"],
    ["“Finished.” alex@example.org replied."],
    ["“Finished.” www.example.org is down."],
    ["“Ready?” alex@example.org replied."],
    [
      "“Finished.” <alex@example.org> replied.",
      "“Finished.”\n<alex@example.org> replied.",
    ],
    ["“Finished.” [next](url)", "“Finished.”\n[next](url)"],
  ]) {
    const text = "One. Two.\n\n" + body + suffix;
    const result = "One.\nTwo.\n\n" + expected + suffix;
    assert.equal(formatSentences(text, parse(text)), result, body);
    assert.equal(formatSentences(result, parse(result)), result, body);
    assert.deepEqual(
      kinds(text),
      expected === body
        ? [[1, "fused"]]
        : [
            [1, "fused"],
            [3, "fused"],
          ],
      body,
    );
  }
});

test("footnote continuation indentation does not copy quote characters out of a label", () => {
  for (const prefix of ["", "> "]) {
    const text = prefix + "[^>]: She asked “What?” <i>straight</i>\n";
    const expected =
      prefix + "[^>]: She asked “What?”\n" + prefix + "    <i>straight</i>\n";
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
  }
});

test("a symbol-only label sees prose past a soft break only if that break joins", () => {
  // The visible dagger of a link follows the stop, so the line still joins.
  const linked = "\n\n[†]: https://example.com\n";
  for (const [text, expected] of [
    ["She said “Hi.” [†]\nNext.", "She said “Hi.”\n[†] Next."],
    ["She said “Hi.” [†]\nthen left.", "She said “Hi.” [†] then left."],
    ["Ready! [†]\n*Next*.", "Ready!\n[†] *Next*."],
  ]) {
    const input = text + linked,
      output = expected + linked;
    assert.equal(formatSentences(input, parse(input)), output);
    assert.equal(formatSentences(output, parse(output)), output);
    assert.deepEqual(kinds(input), []);
  }
  // A footnote does not count, so the break after it follows the stop.
  const noted = "\n\n[^†]: Note.\n";
  for (const text of [
    "She said “Hi.” [^†]\nNext.",
    "She said “Hi.” [^†]\nthen left.",
    "Ready! [^†]\n*Next*.",
    "Ready! <!-- note -->\nNext.",
  ]) {
    const input = text + noted;
    assert.equal(formatSentences(input, parse(input)), input);
    assert.deepEqual(kinds(input), []);
  }
  const joined = "She said “Hi.” [^†] Next." + noted;
  assert.equal(
    formatSentences(joined, parse(joined)),
    joined.replace(" [^†] Next", "\n[^†] Next"),
  );
  for (const [label, definition] of [
    ["[^†]", noted],
    ["[†]", linked],
  ]) {
    const quoted = "> Ready! " + label + "\n> Next." + definition;
    assert.equal(formatSentences(quoted, parse(quoted)), quoted);
    for (const stop of ["\\\n", "  \n", "\n\n"]) {
      const hard = "She said “Hi.” " + label + stop + "Next." + definition;
      assert.equal(formatSentences(hard, parse(hard)), hard);
    }
  }
});

test("sentence checks keep authored findings even when a gap cannot be edited", () => {
  const held = "Ready!\u00a0Next.\n\nAlpha!Beta.\n";
  assert.equal(formatSentences(held, parse(held)), held);
  assert.deepEqual(kinds(held), [
    [1, "fused"],
    [3, "fused"],
  ]);
  assert.deepEqual(kinds("This line\n\u00a0continues.\n"), [[2, "wrap"]]);
  // A break after a finished sentence stays, so it is no wrap to report.
  for (const q of ["«[**Yes.**]»", "「[**Yes.**]」"]) {
    assert.deepEqual(kinds("He wrote " + q + "\nthen left.\n"), []);
    const wrapped = "He wrote " + q.replace(".", "") + "\nthen left.\n";
    assert.deepEqual(kinds(wrapped), [[2, "wrap"]]);
  }
  for (const hold of [
    "Great! 🎉\n\u00a0Next step.",
    "Great! 🎉\u00a0\nNext step.",
  ]) {
    const text = hold + "\n";
    assert.equal(formatSentences(text, parse(text)), text);
  }
});

test("citation words use their authored lines and decoded text", () => {
  const suffix = "\n\n[^†]: Note.\n";
  for (const entity of ["&#10;", "&NewLine;"]) {
    const text = "Ready! [^†] " + entity + " Next." + suffix;
    assert.deepEqual(kinds(text), [[1, "fused"]]);
    assert.equal(formatSentences(text, parse(text)), text.replace("! ", "!\n"));
    assert.deepEqual(kinds("Ready! [^†] " + entity + suffix), []);
  }
});

test("quoted autolinks and task markers keep their sentence cues", () => {
  for (const [body, expected] of [
    [
      "“Ready?” 🔗 alex@example.org replied.",
      "“Ready?”\n🔗 alex@example.org replied.",
    ],
    [
      "- [x] [**Status**]: Done! Next task.",
      "- [x] [**Status**]: Done!\n      Next task.",
    ],
  ]) {
    const text = body + "\n";
    assert.equal(formatSentences(text, parse(text)), expected + "\n");
    assert.deepEqual(kinds(text), [[1, "fused"]]);
  }
  for (const target of [
    "./#installation",
    "./",
    "." + "/".repeat(32_768) + "1.md",
  ]) {
    const text = "Ready! [](" + target + ") Next.\n";
    assert.equal(formatSentences(text, parse(text)), text);
    assert.deepEqual(kinds(text), []);
  }
});

test("the public formatter sees the original comment and words after its protected wrapper", async () => {
  for (const [body, expected] of [
    [
      "Done. 🎉 <!-- --> <kbd>Next</kbd> step.",
      "Done.\n🎉 <!-- --> <kbd>Next</kbd> step.",
    ],
    ["Done. 🎉 <!-- detached -->", "Done.\n🎉 <!-- detached -->"],
    ["Done. 🎉 <!-- -->", "Done. 🎉 <!-- -->"],
    ["Great! 🎉\n\u00a0Next step.", "Great! 🎉\n\u00a0Next step."],
  ]) {
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(body + "\n"),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], body);
    assert.equal(report.exitCode, 0, body);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      expected + "\n",
      body,
    );
  }
});

test("sentence edits do not turn continued prose into a list or a table", async () => {
  for (const [body, formatted = body] of [
    ["Ready! 1. [^†] follow the link.\n\n[^†]: Note.\n"],
    // The row of dashes keeps four columns, so the text above it can split.
    [
      "A | Done. 🎉 <!-- note --> B | C.\n--- | ---\n",
      "A | Done.\n🎉 <!-- note --> B | C.\n    --- | ---\n",
    ],
    [
      "> A | Done. 🎉 <!-- note --> B | C.\n> --- | ---\n",
      "> A | Done.\n> 🎉 <!-- note --> B | C.\n>     --- | ---\n",
    ],
  ]) {
    assert.equal(formatSentences(body, parse(body)), body);
    assert.equal(
      formatSentences(body, parse(body), { detectionOnly: true }),
      body,
    );
    assert.equal(
      formatSentences(body, parse(body), {
        detectionOnly: true,
        maximumBytes: 1,
        parseCandidate() {
          assert.fail("Partial candidate reached the parser");
        },
      }),
      null,
    );
    for (const mode of ["check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(body),
        mode,
      });
      assert.deepEqual(report.errors, [], body);
      assert.deepEqual(report.writtenPaths, []);
      if (mode === "format")
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString(),
          formatted,
        );
    }
  }
});

test("prose lookahead observes opaque lines, escape spelling and empty-link destinations", () => {
  const suffix = "\n\n[^†]: Note.\n\n[guide.md]: https://example.com\n";
  for (const [body, expected = body, fused = expected !== body] of [
    ["Ready! [^†] <!--\n--> Next.", "Ready!\n[^†] <!--\n--> Next.", false],
    ["Ready! [^†] [](../README.md)"],
    ["Ready! [](./)"],
    ["Ready!🔗 [](./)"],
    ["Ready! [](./) then go."],
    ["“Finished.” 🔗 alex@example.org replied."],
    [
      "“Ready?” 🔗 alex@example.org replied.",
      "“Ready?”\n🔗 alex@example.org replied.",
    ],
    ["Ready! [^†] \\&NewLine;", "Ready!\n[^†] \\&NewLine;"],
    [
      "Done. [^†] [guide.md] explains this.",
      "Done.\n[^†] [guide.md] explains this.",
    ],
    [
      "Ready! [^†] .env contains settings.",
      "Ready!\n[^†] .env contains settings.",
    ],
    ["Ready! [^†] ./docs has files.", "Ready!\n[^†] ./docs has files."],
  ]) {
    const text = "One. Two.\n\n" + body + suffix;
    const result = "One.\nTwo.\n\n" + expected + suffix;
    assert.equal(formatSentences(text, parse(text)), result, body);
    assert.equal(formatSentences(result, parse(result)), result, body);
    assert.deepEqual(
      kinds(text),
      fused
        ? [
            [1, "fused"],
            [3, "fused"],
          ]
        : [[1, "fused"]],
      body,
    );
  }
});

test("block previews include joined marker padding, absorbed table rows and restored literal pipes", async () => {
  for (const [body, formatted = body] of [
    ["Ready! 1)\nNext step!🔗 [](./)\n"],
    [
      "- A | Ready! [^†] .env | C.\n  --- | ---\n  H | I\n  --- | ---\n\n[^†]: Note.\n",
      "- A | Ready!\n  [^†] .env | C.\n      --- | ---\n  | H   | I   |\n  | --- | --- |\n\n[^†]: Note.\n",
    ],
    [
      "A | B | Ready! [^†] .env <!-- | --> C.\n--- | ---\n\n[^†]: Note.\n",
      "A | B | Ready!\n[^†] .env <!-- | --> C.\n    --- | ---\n\n[^†]: Note.\n",
    ],
  ]) {
    assert.equal(formatSentences(body, parse(body)), body);
    for (const mode of ["check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(body),
        mode,
      });
      assert.deepEqual(report.errors, [], body);
      assert.deepEqual(report.writtenPaths, []);
      if (mode === "format")
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString(),
          formatted,
        );
    }
  }
});

test("lookahead distinguishes decoded labels, escaped stops and wordless relative destinations", () => {
  const suffix =
    "\n\n[^†]: Note.\n\n[🚀 launch]: link\n\n[system diagram]: image\n\n[guide .md]: guide\n";
  for (const [body, expected = body, fused = expected !== body] of [
    ["Done. [^†] [🚀 launch]"],
    ["Done. [^†] ![system diagram] Next."],
    ["Ready! [^†] \\!\nNext."],
    ["Done. [](./) Next."],
    ["Done. [^†] [](./) then go."],
    ['Ready! [^†] [](./ "here") then go.'],
    ["Ready! [^†] [](#_) Next."],
    ["Done. [](//𐐨.example.com/)"],
  ]) {
    const text = body + suffix;
    assert.equal(formatSentences(text, parse(text)), expected + suffix, body);
    assert.deepEqual(kinds(text), fused ? [[1, "fused"]] : [], body);
  }
  const multiline = "Alpha!Beta.\n\nDone. [^†] [guide\n.md]" + suffix;
  assert.deepEqual(kinds(multiline), [[1, "fused"]]);
});

test("image and empty-link metadata cannot withhold unrelated sentence edits", () => {
  const suffix =
    "\n\n[^†]: Note.\n\n[Status diagram]: https://example.com/diagram.png\n";
  for (const media of [
    "![Status diagram]",
    "![Status diagram][]",
    "![Diagram!](https://example.com/diagram.png)",
    "[![Diagram.](image.png)](https://example.com)",
    "[][Status diagram]",
    "[](./)",
    "[](../README.md)",
    "[](./#installation) Next.",
    '[](./ "here") then go.',
    "[](./) 5 more remain.",
    "[](#_) Next.",
    "[](\n<https://example.com>) Next.",
    "[](//𐐨.example.com/)",
  ]) {
    for (const prefix of ["Ready. ", "Ready! [^†] ", "Ready.🔗 "]) {
      const text = "One. Two.\n\n" + prefix + media + suffix;
      const expected = text.replace("One. Two.", "One.\nTwo.");
      assert.equal(formatSentences(text, parse(text)), expected, text);
      assert.equal(formatSentences(expected, parse(expected)), expected, text);
      assert.deepEqual(kinds(text), [[1, "fused"]], text);
    }
  }
});

test("the public SDK formats other prose beside shortcut images without reading their metadata as sentences", async () => {
  for (const label of ["Status diagram", "Logo.svg", "🚀 Launch!"]) {
    const body =
      "One. Two.\n\nReady. [^†] ![" +
      label +
      "]\n\n[^†]: Note.\n\n[" +
      label +
      "]: https://example.com/image.png\n";
    const root = fileURLToPath(new URL("../", import.meta.url));
    const { diagnostics, document, errors, writtenPaths, exitCode } =
      await processLogicalDocument({
        root,
        path: "docs/sentence-example.md",
        content: Buffer.from(body),
        mode: "format",
      });
    assert.deepEqual(errors, []);
    assert.equal(exitCode, 0, JSON.stringify(diagnostics));
    assert.deepEqual(writtenPaths, []);
    assert.equal(
      Buffer.from(document.contentBase64, "base64").toString(),
      body.replace("One. Two.", "One.\nTwo."),
    );
  }
});

test("shortcut label markup is interpreted as parsed and footnote identifiers retain their spelling", () => {
  for (const label of ["\x60npm\x60", "*npm*", "**npm**", "\x60&amp;\x60"]) {
    const text =
      "Install Node. [" +
      label +
      "] is included.\n\n[" +
      label +
      "]: https://example.com\n";
    assert.equal(
      formatSentences(text, parse(text)),
      text.replace("Node. ", "Node.\n"),
      text,
    );
    assert.deepEqual(kinds(text), [[1, "fused"]]);
  }
  for (const id of ["n&#46;1", "n&period;1", "n\\.1"]) {
    const text = "Read this.[^" + id + "]\n\n[^" + id + "]: Note.\n";
    assert.equal(formatSentences(text, parse(text)), text);
    assert.deepEqual(kinds(text), []);
  }
  for (const name of [".env", "\\.env", "./docs", "\\./docs"]) {
    const text = "Ready! [^†] " + name + " contains settings.\n\n[^†]: Note.\n";
    assert.equal(
      formatSentences(text, parse(text)),
      text.replace("Ready! ", "Ready!\n"),
    );
    assert.deepEqual(kinds(text), [[1, "fused"]]);
  }
});

test("the public formatter retains resolved reference labels through literal protection", async () => {
  for (const label of ["<kbd>Enter</kbd>", "<em>Return</em>"]) {
    const body =
      "Done. [" +
      label +
      "] is ready.\n\n[" +
      label +
      "]: https://example.com\n";
    const expected = body.replace("Done. ", "Done.\n");
    for (const content of [body, expected]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(content),
        mode: "format",
      });
      assert.deepEqual(report.errors, []);
      assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        expected,
      );
    }
  }
});

test("a shortcut label cannot borrow a word across a hard break or quote boundary", () => {
  for (const [paragraph, definition] of [
    ["> Ready.[†\n> *example*] continues.", "[† *example*]"],
    ["Ready.[†\\\nexample] Next.", "[†\\ example]"],
    ["Ready. [^†] [†\\\nexample] Next.", "[†\\ example]"],
  ]) {
    const suffix =
      "\n\n" + definition + ": https://example.com\n\n[^†]: Note.\n";
    const text = "One. Two.\n\n" + paragraph + suffix;
    const tree = parse(text);
    const nodes = tree.children.flatMap((n) =>
      n.type === "blockquote" ? n.children : n,
    );
    assert.ok(
      nodes.some((n) =>
        n.children?.some(
          (c) => c.type === "linkReference" && c.referenceType === "shortcut",
        ),
      ),
      paragraph,
    );
    assert.equal(
      formatSentences(text, tree),
      text.replace("One. Two.", "One.\nTwo."),
      paragraph,
    );
    assert.deepEqual(kinds(text), [[1, "fused"]], paragraph);
  }
});

test("opaque objects keep adjacent apostrophes and preceding numeric cues", () => {
  for (const media of [
    "![Acme](https://example.com/logo.svg)",
    "[](target)",
    "![Badge]",
  ]) {
    const suffix = "\n\n[Badge]: https://example.com/logo.svg\n";
    for (const [body, expected] of [
      [
        "Check " + media + "'s status. Next step.",
        "Check " + media + "'s status.\nNext step.",
      ],
      ["Done! $5 " + media, "Done!\n$5 " + media],
      ["Done. $5 " + media, "Done.\n$5 " + media],
    ]) {
      assert.equal(
        formatSentences(body + suffix, parse(body + suffix)),
        expected + suffix,
      );
      assert.deepEqual(kinds(body + suffix), [[1, "fused"]]);
      assert.equal(
        formatSentences(expected + suffix, parse(expected + suffix)),
        expected + suffix,
      );
    }
  }
});

test("symbol lookahead counts visible numbers before a blocked reference or image", () => {
  const image = "![Badge](https://example.com/image.jpg)";
  for (const space of ["&#160;", "&nbsp;", "&#xA0;", "\u00a0"]) {
    const text = "One. Two.\n\nDone!🎉" + space + image + "\n";
    assert.equal(
      formatSentences(text, parse(text)),
      text.replace("One. Two.", "One.\nTwo."),
      space,
    );
    assert.deepEqual(kinds(text), [[1, "fused"]], space);
  }
  for (const amount of ["$5", "$&#53;", "$&#x35;"]) {
    const text =
      "> Done! " +
      amount +
      " [★\n> plan] is available.\n\n[★ plan]: https://example.com\n";
    const expected = text.replace("Done! ", "Done!\n> ");
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.deepEqual(kinds(text), [[1, "fused"]]);
    assert.equal(formatSentences(expected, parse(expected)), expected);
  }
});

test("a trailing HTML child cannot conceal a quote boundary in a shortcut label", () => {
  const text =
    "One. Two.\n\n> Ready.[†<br\n> />] Next step.\n\n[†<br />]: https://example.com\n";
  const tree = parse(text);
  const ref = tree.children[1].children[0].children.find(
    (node) => node.type === "linkReference",
  );
  assert.equal(ref.referenceType, "shortcut");
  assert.equal(ref.children.at(-1).type, "html");
  assert.equal(
    formatSentences(text, tree),
    text.replace("One. Two.", "One.\nTwo."),
  );
  assert.deepEqual(kinds(text), [[1, "fused"]]);
});

test("balanced speech after an image or an empty link preserves its closing stop", async () => {
  for (const media of [
    "![Speaker](https://example.com/image.jpg)",
    "[](target)",
  ]) {
    for (const speech of ["'Hello.'", "'She spoke.'"]) {
      const text = media + speech + "\nNext.\n";
      assert.equal(formatSentences(text, parse(text)), text);
      assert.deepEqual(kinds(text), []);
    }
  }
  const text = "![Speaker](https://example.com/image.jpg)'Hello.'\nNext.\n";
  const report = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/sentence-example.md",
    mode: "format",
    content: Buffer.from(text),
  });
  assert.deepEqual(report.errors, []);
  assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
  assert.equal(
    Buffer.from(report.document.contentBase64, "base64").toString(),
    text,
  );
});

test("joining a soft line after an opening mark does not create emphasis from a literal marker", async () => {
  for (const [source, expected] of [
    ["Done! (\n*&#160;)", "Done! ( *&#160;)"],
    ["Ready! (\n*&nbsp;)", "Ready! ( *&nbsp;)"],
    ["Ready! (\n_&#xA0;)", "Ready! ( _&#xA0;)"],
    ["Ready. (\n*lowercase)", "Ready. ( *lowercase)"],
    ["Ready. (\n*lowercase*)", "Ready.\n( *lowercase*)"],
  ]) {
    const input = source + "\n";
    const output = expected + "\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, output);
    for (const mode of ["format", "check"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(input),
        mode,
      });
      assert.deepEqual(report.errors, [], input);
      if (mode === "format")
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString(),
          output,
          input,
        );
    }
  }
});

test("symbol cues stop at visible terminal punctuation", () => {
  for (const stop of ["&excl;", "&#33;", "&#x21;"]) {
    const text = "One. Two.\n\nReady.🎉" + stop + " Next.\n";
    const expected = text.replace("One. Two.", "One.\nTwo.");
    assert.equal(formatSentences(text, parse(text)), expected, text);
    assert.equal(formatSentences(expected, parse(expected)), expected, text);
    assert.deepEqual(kinds(text), [[1, "fused"]], text);
  }
});

test("symbols distinguish relative paths from terminal punctuation after a rendered space", () => {
  for (const space of [" ", "&nbsp;", "&#160;", "&#xA0;", "\u00a0"]) {
    for (const name of [".env", "\\.env", "./docs", "../docs"]) {
      const text = "Done! 🔧" + space + name + " contains settings.\n";
      const expected = text.replace("Done! ", "Done!\n");
      assert.equal(formatSentences(text, parse(text)), expected, text);
      assert.equal(formatSentences(expected, parse(expected)), expected, text);
      assert.deepEqual(kinds(text), [[1, "fused"]], text);
    }
  }
});

test("a wordless citation cannot erase the preceding amount", () => {
  for (const tail of ["[^†].", "[†].", "<!-- -->", "[^†] [†]."]) {
    for (const gap of [" ", "&nbsp;", "&#160;"]) {
      const input =
        "Done! $5" +
        gap +
        tail +
        "\n\n[^†]: Note.\n\n[†]: https://example.com\n";
      const output = input.replace("Done! ", "Done!\n");
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
});

test("numeric fallback respects the case of a visible word in a citation", () => {
  for (const [label, split] of [
    ["guide", false],
    ["Guide", true],
  ]) {
    const input =
      "Done. $5&nbsp;[" +
      label +
      "].\n\n[" +
      label +
      "]: https://example.com\n";
    const output = split ? input.replace("Done. ", "Done.\n") : input;
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), split ? [[1, "fused"]] : [], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("opaque objects keep contraction suffixes separate from quoted speech", async () => {
  for (const phrase of [
    "It'll",
    "They're",
    "I've",
    "He'd",
    "I'm",
    "Acme's",
    "Isn't",
  ]) {
    const input =
      replaceFirst(phrase, "'", "[](https://example.com)'") +
      " work. Next step.\n";
    const output = input.replace(". Next", ".\nNext");
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], input);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      output,
      input,
    );
  }
  for (const speech of ["'Hello.'", "'She spoke.'", "'See you soon.'"]) {
    const input = "![Speaker](speaker.png)" + speech + "\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), input);
    assert.deepEqual(kinds(input), []);
  }
});

test("a bracketed sentence sees only the soft lines available to layout", async () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const start of ["lowercase", "*lowercase", "_lowercase"]) {
      const first = "Ready. [" + start;
      const body = "text.]";
      const text = first + eol + body + eol;
      const expected = "Ready." + eol + "[" + start + " " + body + eol;
      const options = { endOfLine: "preserve" };
      assert.deepEqual(kinds(text), [[2, "wrap"]], text);
      assert.equal(formatSentences(text, parse(text), options), expected);
      assert.equal(
        formatSentences(expected, parse(expected), options),
        expected,
      );
      for (const mode of ["check", "format"]) {
        const report = await processLogicalDocument({
          root: fileURLToPath(new URL("../", import.meta.url)),
          path: "docs/sentence-example.md",
          content: Buffer.from(text),
          mode,
        });
        assert.deepEqual(report.errors, [], text);
        // The joined label lacks a definition. Preserve the authored
        // bytes when the independent rule rejects the proposed layout.
        assert.equal(report.exitCode, 1, text);
        assert.deepEqual(report.writtenPaths, []);
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString(),
          text,
        );
        assert.ok(
          report.diagnostics.some(
            ({ rule }) =>
              rule ===
              (mode === "format" ? "markdown/no-missing-label-refs" : "layout"),
          ),
          text,
        );
      }
    }
  }
  for (const text of [
    "> Ready. [lowercase\n> text.]\n",
    "Ready. [lowercase\\\ntext.]\n",
    "Ready. [lowercase  \ntext.]\n",
    "Ready. [lowercase.\nnext]\n",
  ]) {
    assert.equal(formatSentences(text, parse(text)), text, text);
    assert.equal(
      kinds(text).some(([, rule]) => rule === "fused"),
      false,
      text,
    );
  }
});

test("directory prefixes never create sentence boundaries inside paths", () => {
  for (const prefix of ["./", "../", "\\./", "\\../"]) {
    for (const component of ["2026", "README", "κατάλογος"]) {
      const input =
        "One. Two.\n\nSee " + prefix + component + "[^†].\n\n[^†]: Note.\n";
      const output = input.replace("One. Two.", "One.\nTwo.");
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
  for (const prefix of ["./ ", "../ "]) {
    const input = "One. Two.\n\n" + prefix.repeat(2000) + "README\n";
    const tree = parse(input);
    assert.deepEqual(kinds(input), [[1, "fused"]]);
    assert.equal(
      formatSentences(input, tree),
      input.replace("One. Two.", "One.\nTwo."),
    );
  }
});

test("symbol cues read the rendered dots and slash of a relative path", () => {
  for (const prefix of [
    "&#46;&#46;/",
    ".&#46;/",
    "\\.\\./",
    ".\\./",
    "..&#47;",
    ".\\/",
    "&period;&period;&sol;",
  ]) {
    const text = "Done! 🔧 " + prefix + "docs contains settings.\n";
    const expected = text.replace("Done! ", "Done!\n");
    assert.deepEqual(kinds(text), [[1, "fused"]], text);
    assert.equal(formatSentences(text, parse(text)), expected, text);
    assert.equal(formatSentences(expected, parse(expected)), expected, text);
  }
});

test("single quotes around hyphenated words after images retain their closing stops", () => {
  for (const speech of [
    "'T-shirt or jacket?'",
    "'Re-enter now.'",
    "'Re: the report.'",
    "'T‑shirt or *jacket*?'",
    "'T-shirt or *jacket?*'",
  ]) {
    const text = "![Speaker](pic.png)" + speech + "\nNext.\n";
    assert.equal(formatSentences(text, parse(text)), text, speech);
    assert.deepEqual(kinds(text), [], speech);
  }
});

test("directory prefixes can begin a sentence without introducing stops inside it", () => {
  for (const prefix of [
    "./",
    "\\./",
    "../",
    "&#46;/",
    "..&sol;",
    "../../",
    "./../",
    "../&period;&period;/",
  ]) {
    for (const cue of ["", "🔧 ", "[^†] "]) {
      const input =
        "Done! " + cue + prefix + "README.md explains why.\n\n[^†]: Note.\n";
      const output = input.replace("Done! ", "Done!\n");
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
});

test("bracket punctuation cannot see through a retained closing stop", () => {
  for (const phrase of ["“Go.”", "'Go.'", "(Go.)", "(“Go.”)", "«Go.»"]) {
    const input = "Ready. [he said " + phrase + "\nThen he left.]\n";
    assert.equal(formatSentences(input, parse(input)), input, phrase);
    assert.deepEqual(kinds(input), [], phrase);
    const joined = input.replace("Go.", "Go");
    const result = joined
      .replace("Ready. ", "Ready.\n")
      .replace("\nThen", " Then");
    assert.equal(formatSentences(joined, parse(joined)), result, phrase);
    assert.equal(formatSentences(result, parse(result)), result, phrase);
  }
});

test("a quotation can contain opaque contractions and possessive compounds", () => {
  for (const phrase of [
    "It[](https://example.com)'ll work",
    "A bird[](./)'s-eye view",
    "A cat![icon](x)'s-eye lens",
  ]) {
    const quoted = "She said '" + phrase + ".'\nNext step.\n";
    assert.equal(formatSentences(quoted, parse(quoted)), quoted, quoted);
    assert.deepEqual(kinds(quoted), [], quoted);
    const input = phrase + ". Next step. Last step.\n";
    const output = phrase + ".\nNext step.\nLast step.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("paired speech after opaque objects keeps commas and nested closing punctuation", () => {
  for (const media of ["![Speaker](pic.png)", "[](https://example.com)"]) {
    for (const speech of [
      "'Re-enter now,' she said.",
      "'T-shirt or jacket,' he asked.",
      "'Re-enter *now*,' she said.",
      "'T-shirt' was the answer.",
    ]) {
      const input = media + speech + " Next.\n";
      const output = media + speech + "\nNext.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
    }
    const question = media + "'T-shirt (really?)'\nNext.\n";
    assert.equal(formatSentences(question, parse(question)), question);
    assert.deepEqual(kinds(question), []);
  }
  for (const phrase of [
    "It[](./)'ll work.",
    "A bird[](./)'s-eye view.",
    "The logo ![Icon](./pic.png)'s color.",
  ]) {
    const input = phrase + " Check the authors' notes.\n";
    assert.equal(
      formatSentences(input, parse(input)),
      phrase + "\nCheck the authors' notes.\n",
      input,
    );
  }
  const compound = "A bird[](./)'s-eye view. She said 'Go.'\n";
  assert.equal(
    formatSentences(compound, parse(compound)),
    compound.replace(". She", ".\nShe"),
  );
});

test("opaque suffixes honor the enclosing single quote below other delimiters", () => {
  for (const phrase of [
    "(it[](https://example.org)'s *late*)",
    "(the bird[](./)'s-eye view)",
    "(“he[](./)'ll *leave*”)",
  ]) {
    const input = "She said 'Go " + phrase + ".' Then she left.\n";
    const output = input.replace(" Then", "\nThen");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("later Markdown apostrophes cannot turn an earlier contraction into speech", () => {
  for (const later of [
    "Check the *authors*' notes.",
    "Check the author&#115;' notes.",
    "Check the authors\\' notes.",
    "Check the [authors](./)' notes.",
    "Check the authors' notes.",
    "Hear ![Speaker](pic.png)'*Go!*'\nNext.",
    "She shouted—'*Run!*'\nThen we ran.",
  ]) {
    const input = "It[](./)'ll work. " + later + "\n";
    const output = input.replace("work. ", "work.\n");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
  const input = "It[](./)'ll work. She shouted—'*Run!*' Then we ran.\n";
  const expected = "It[](./)'ll work.\nShe shouted—'*Run!*'\nThen we ran.\n";
  assert.equal(formatSentences(input, parse(input)), expected);
  assert.equal(formatSentences(expected, parse(expected)), expected);
  assert.deepEqual(kinds(input), [[1, "fused"]]);
});

test("hyphenated speech can nest inside an enclosing quotation", () => {
  for (const speech of [
    "'T-shirt or jacket?'",
    "'Re-enter now.'",
    "'T‑shirt or *jacket*?'",
    "'Re: the report.'",
    "'S-bend ahead?'",
    "'Re&#45;enter now.'",
  ]) {
    const text =
      "She said 'The caption reads “![Speaker](pic.png)" +
      speech +
      "”'\nThen she left.\n";
    assert.equal(formatSentences(text, parse(text)), text, text);
    assert.deepEqual(kinds(text), [], text);
    const input = text.replace("\nThen", " Then");
    assert.equal(formatSentences(input, parse(input)), text, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("the first visible letter after a hyphen can belong to adjacent markup", () => {
  for (const word of [
    "*shirt*",
    "**shirt**",
    "***shirt***",
    "~~shirt~~",
    "[shirt](https://example.com)",
    "[*shirt*](https://example.com)",
    "[shirt][clothing]",
  ]) {
    const input =
      "![Speaker](pic.png)'T-" +
      word +
      " or jacket?' Next.\n\n[clothing]: https://example.com\n";
    const output = input.replace(" Next.", "\nNext.");
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(output), [], input);
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("a rendered apostrophe in a character reference is not a source quotation delimiter", () => {
  for (const ref of ["&#39;", "&#x27;", "&apos;"]) {
    const input =
      "![Legend](pic.png)'D" + ref + " means diameter. Next step.\n";
    const output = input.replace(" Next", "\nNext");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("speech after an image can nest directly inside single quotes", () => {
  for (const speech of [
    "'T-shirt or jacket? Try both.'",
    "'Re-enter now. Try twice.'",
    "'Hello! Welcome.'",
  ]) {
    const input =
      "She said 'The caption reads ![Speaker](pic.png)" +
      speech +
      "' Then she left.\n";
    const output = input.replace(" Then", "\nThen");
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(output), [], input);
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("a bounded word can span sibling emphasis and the next text node", () => {
  for (const word of [
    "*T*-shirt",
    "**Re**-enter",
    "*T*-[shirt](./)",
    "[T](x)-*shirt*",
    "*R***e**-enter",
  ]) {
    const output = "![Speaker](x)'" + word + " or jacket? Try both.'\nNext.\n";
    assert.equal(formatSentences(output, parse(output)), output, word);
    assert.deepEqual(kinds(output), [], word);
    const input = output.replace("\nNext", " Next");
    assert.equal(formatSentences(input, parse(input)), output, word);
    assert.deepEqual(kinds(input), [[1, "fused"]], word);
  }
});

test("word-internal apostrophes survive decoded text and emphasis", () => {
  for (const word of [
    "D'Artagnan",
    "*D'Artagnan*",
    "D&#39;Artagnan",
    "D&apos;Artagnan",
    "**D&#39;Artagnan**",
    "D’Artagnan",
    "[D'Artagnan](target)",
  ]) {
    const input = "![Speaker](x)'" + word + " is here.' Next.\n";
    const output = input.replace(" Next", "\nNext");
    assert.equal(formatSentences(input, parse(input)), output, word);
    assert.equal(formatSentences(output, parse(output)), output, word);
    assert.deepEqual(kinds(input), [[1, "fused"]], word);
  }
  for (const word of ["*D*", "[D](./)", "**D**", "D"]) {
    const quoted = "![Legend](x)'" + word + "' means diameter. Next step.\n";
    const output = quoted.replace(" Next", "\nNext");
    assert.equal(formatSentences(quoted, parse(quoted)), output, quoted);
    assert.deepEqual(kinds(quoted), [[1, "fused"]], quoted);
  }
  const input = "![Legend](x)'D\\' means diameter. Next step.\n";
  assert.equal(
    formatSentences(input, parse(input)),
    input.replace(" Next", "\nNext"),
  );
  assert.deepEqual(kinds(input), [[1, "fused"]]);
});

test("a citation cannot reopen the preceding quote around an opaque object", () => {
  for (const citation of [
    "[1](https://example.com)",
    "[s](./)",
    "[1]",
    "[**1**](./)",
    "[^1]",
  ]) {
    const input =
      "She wrote 'See ![map](x)'" +
      citation +
      ". Next. Last.\n\n[1]: https://example.com\n\n[^1]: Note.\n";
    const output = input.replace(". Next. Last.", ".\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, citation);
    assert.equal(formatSentences(output, parse(output)), output, citation);
    assert.deepEqual(kinds(input), [[1, "fused"]], citation);
  }
});

test("word-internal quote decisions use visible letters on both sides", () => {
  for (const word of [
    "*D*'*Artagnan*",
    "D\\'Artagnan",
    "D'*Artagnan*",
    "[D](./)'Artagnan",
    "D'[Artagnan](./)",
    "D'&#65;rtagnan",
  ]) {
    const input = "![Speaker](x)'" + word + " is here.' Next.\n";
    const output = input.replace(" Next", "\nNext");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("linked words can start a nested quotation independently of citations", () => {
  for (const word of [
    "[Hello](./)",
    "[*Hello*](./)",
    "[Hello]",
    "[Hello][ref]",
  ]) {
    const input =
      "She said 'The caption reads ![Speaker](x)'" +
      word +
      "! Welcome.'' Then she left.\n\n[Hello]: ./\n\n[ref]: ./\n";
    const output = input.replace(" Then", "\nThen");
    assert.equal(formatSentences(input, parse(input)), output, word);
    assert.deepEqual(kinds(input), [[1, "fused"]], word);
    assert.equal(formatSentences(output, parse(output)), output, word);
  }
});

test("an opaque contraction can end at a closing quote or a numeric citation", () => {
  for (const phrase of [
    "She wrote 'don[](./)'*t*' twice.",
    "She wrote 'don[](./)'t' twice.",
    "She said 'I wouldn'[t<wbr>](./) stay.'",
    "She said 'I wouldn'[*t*<wbr />](./) stay.'",
    "They said he wouldn[](./)'*t*[1](./).",
    "They said he wouldn[](./)'t[**12**](./).",
    "They said he wouldn[](./)'t[1**2**](./).",
    "He[](./)'ll[2](./) arrive.",
  ]) {
    const input = phrase + " Next.\n";
    const output = phrase + "\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("marked inline names retain possessives and contractions", () => {
  for (const name of [
    "[Acme Inc.](./)",
    "*Acme Inc.*",
    "[Foo?](./)",
    "[**Foo?**](./)",
  ]) {
    for (const rest of ["'s stock rose.", "'ll recover."]) {
      const input = name + rest + " Next.\n";
      const output = input.replace(" Next", "\nNext");
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
});

test("citations and HTML comments are not the first half of a word", () => {
  for (const prefix of [
    "[1](./)",
    "[1**2**](./)",
    "[^1]",
    "<!-- -->",
    "<!--word-->",
  ]) {
    const input =
      "He wrote:" + prefix + "'*Hello* there.'\nNext.\n\n[^1]: Note.\n";
    assert.equal(formatSentences(input, parse(input)), input, input);
    assert.deepEqual(kinds(input), [], input);
    const fused = input.replace("\nNext.", " Next.");
    assert.equal(formatSentences(fused, parse(fused)), input, input);
    assert.deepEqual(kinds(fused), [[1, "fused"]], input);
  }
});

test("citation labels retain combining marks and omit invisible comments", async () => {
  for (const label of [
    "Q&#x301;",
    "**Q**&#x301;",
    "Q\u0301",
    "1<!-- -->",
    "1<!--hidden-->**2**",
  ]) {
    const input =
      "She wrote 'See map'[" + label + "](https://example.com). Next.\n";
    const output = input.replace(" Next", "\nNext");
    assert.equal(formatSentences(input, parse(input)), output, label);
    assert.equal(formatSentences(output, parse(output)), output, label);
    assert.deepEqual(kinds(input), [[1, "fused"]], label);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], label);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      output,
      label,
    );
  }
});

test("protected inline code keeps its original word ending in the public formatter", async () => {
  const input = "He wrote \x60key \nvalue:\x60'Hello.'\nNext.\n";
  assert.equal(formatSentences(input, parse(input)), input);
  assert.deepEqual(kinds(input), []);
  for (const mode of ["check", "format"]) {
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode,
    });
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.diagnostics, []);
    assert.equal(report.exitCode, 0);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      input,
    );
  }
});

test("visible word endings cross closing HTML tags and mark-only siblings", async () => {
  for (const prefix of [
    "[D<!--note-->](https://example.com)",
    "[**D**&#x301;](https://example.com)",
    "<em>D</em>",
    "<strong><em>D</em></strong>",
    "<span title='Other'>D</span>",
  ]) {
    const input = prefix + "'Artagnan. He waved.\n";
    const output = input.replace(" He", "\nHe");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], input);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      output,
      input,
    );
  }
  for (const prefix of ["<em></em>", "<em>:</em>", "<span title='D'></span>"]) {
    const input = "He wrote:" + prefix + "'Hello.'\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), input, input);
  }
});

test("speech after a citation or comment can nest directly in a quotation", () => {
  for (const separator of ["[1](./)", "<!-- -->", "[^1]"]) {
    const input =
      "She said 'He wrote:" +
      separator +
      "'Hello! Welcome.'' Then she left.\n\n[^1]: Note.\n";
    const output = input.replace(" Then", "\nThen");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(output), [], input);
  }
});

test("HTML presentation inside a citation contributes no label characters", () => {
  for (const label of [
    "<sup>1</sup>",
    "<span title='Other'>1</span>",
    "<b>1</b><i>2</i>",
  ]) {
    const input = "He wrote:[" + label + "](./)'Hello.'\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), input, label);
    assert.deepEqual(kinds(input), [], label);
  }
  const input = "[<span title='1'>D</span>](./)'Artagnan. He waved.\n";
  assert.equal(
    formatSentences(input, parse(input)),
    input.replace(" He", "\nHe"),
  );
});

test("protected inline roles match the source across both formatter passes", async () => {
  for (const [prefix, tail] of [
    ["Print 'key<!-- -->'\x60: \nvalue\x60.", "Next."],
    ["Print 'key<!-- -->'**\x60: \nvalue\x60**.", "Next."],
    [
      "She used '\x60echo \nhi!\x60'[ref](https://example.com) in users' guides.",
      "Next.",
    ],
    [
      "She used '**\x60echo \nhi!\x60**'[ref](https://example.com) in users' guides.",
      "Next.",
    ],
    ["> <em>D</em\n>     >'Artagnan.", "He waved."],
  ]) {
    const input = prefix + " " + tail + "\n";
    const output =
      prefix + (prefix.startsWith(">") ? "\n> " : "\n") + tail + "\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    for (const text of [input, output]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        content: Buffer.from(text),
        mode: "format",
      });
      assert.deepEqual(report.errors, [], text);
      assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        output,
        text,
      );
    }
  }
});

test("a quoted code expression is not an English suffix", async () => {
  for (const expression of [
    "s.trim()",
    "s.trim() \n.length",
    "re.test(value)",
    "t.toString()",
  ]) {
    const input = "He wrote:[1](./)'\x60" + expression + "\x60.'\nNext step.\n";
    assert.equal(formatSentences(input, parse(input)), input, input);
    assert.deepEqual(kinds(input), [], input);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], input);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      input,
      input,
    );
  }
});

test("marked code can precede nested speech or an attached reference", async () => {
  for (const code of ["say hello!", "say \nhello!"]) {
    const input = "She said 'Try \x60" + code + "\x60'Hello!''\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), input, input);
    assert.deepEqual(kinds(input), [], input);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], input);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      input,
      input,
    );
  }
});

test("a linked initial can continue a name across neighboring markup", () => {
  for (const label of [
    "[A<span>&#x301;</span>](./)ngelo",
    "[A](./)*ngelo*",
    "[A](./)ngelo",
  ]) {
    const output = "She said 'I met D'" + label + ". He waved.'\nNext.\n";
    assert.equal(formatSentences(output, parse(output)), output, label);
    assert.deepEqual(kinds(output), [], label);
    const input = output.replace("\nNext.", " Next.");
    assert.equal(formatSentences(input, parse(input)), output, label);
    assert.deepEqual(kinds(input), [[1, "fused"]], label);
  }
});

test("a numeric citation ends a word without hiding the closing quote", () => {
  for (const citation of ["[1<b>2</b>](./)", "[12](./)", "[**12**](./)"]) {
    const input =
      "![Legend](./)'D" + citation + "' means diameter. Next step.\n";
    const output = input.replace(". Next", ".\nNext");
    assert.equal(formatSentences(input, parse(input)), output, citation);
    assert.equal(formatSentences(output, parse(output)), output, citation);
    assert.deepEqual(kinds(input), [[1, "fused"]], citation);
  }
});

test("annotations and postpositions remain outside quoted terminal punctuation", () => {
  for (const [prefix, tail] of [
    ["He wrote '*Yes.*'¹ and left.", "Next."],
    ["Read 'x\u0304'¹.", "Next."],
    ["Read 'x&#x304;'¹.", "Next."],
    ["Disse 'Ci vediamo l'8 marzo.'", "Poi partì."],
    ["Read the owners'¹ manual.", "Next."],
    ["Read the *owners*'¹ manual.", "Next."],
    ["Read the owner&#115;'¹ manual.", "Next."],
    ["'*Go!*'라고 외쳤다.", "다음 문장이다."],
    ["He wrote '*Yes.*'**[ref](./)** and left.", "Next."],
    ["He wrote '*Yes.*'[*ref*](./) and left.", "Next."],
    ["He wrote 'Yes'[a](./)¹ and left.", "Next."],
    ["He wrote '*Yes.*'**[Ref](./)** and left.", "Next."],
  ]) {
    const input = prefix + " " + tail + "\n";
    const output = prefix + "\n" + tail + "\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("marked names keep linked contraction endings and citations between suffixes", () => {
  for (const [phrase, definition = ""] of [
    ["She said 'I think *Acme Inc.*'[ll](./) recover.'"],
    ["She said 'I think *Acme Inc.*'**[ll](./)** recover.'"],
    ["He<!-- -->'d[^1]'ve gone.", "\n[^1]: Note.\n"],
    ["He wouldn[1](./)'t[2](./)'ve tried."],
  ]) {
    const input = phrase + " Next.\n" + definition;
    const output = phrase + "\nNext.\n" + definition;
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("nested quotation pairs use the same visible words as apostrophe classification", async () => {
  for (const speech of [
    "D'Angelo!",
    "D'[A](./)ngelo!",
    "*D*'[A](./)ngelo!",
    "D'*Angelo*!",
    "[Stop](./)!",
    "**[Stop](./)**!",
    "[**Stop**](./)!",
  ]) {
    const input = "He said '*Wait!*'" + speech + "'' Next. Last.\n";
    const output = input.replace(" Next. Last.", "\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(output), [], input);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], input);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      output,
      input,
    );
  }
});

test("a closing quote pair belongs to its own enclosing delimiters", async () => {
  for (const reference of ["[ref](./)", "**[ref](./)**"]) {
    for (const example of [
      "('')",
      "(use '')",
      "(''Stop!' he cried.')",
      "“''Stop!' he cried.”",
      "''",
    ]) {
      const first = "He wrote '*Yes.*'" + reference + " and left.";
      const second = "Use two quotes " + example + " for a blank.";
      const input = first + " " + second + " Next.\n";
      const output = first + "\n" + second + "\nNext.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
  for (const speech of [
    "Wait (now!)",
    "He said (use '') and left.",
    "D'[A](./)ngelo (stop!)",
  ]) {
    const input = "He said '*Wait!*'" + speech + "'' Next.\n";
    const output = input.replace(" Next.", "\nNext.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
  const input =
    "He wrote '*Yes.*'[ref](https://example.com) and left. Use two quotes ('') for a blank. Next.\n";
  const output = input.replace(". Use", ".\nUse").replace(". Next", ".\nNext");
  for (const mode of ["check", "format"]) {
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode,
    });
    assert.deepEqual(report.errors, []);
    if (mode === "check") assert.equal(report.exitCode, 1);
    else
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        output,
      );
  }
});

test("quote ownership covers fullwidth brackets and quoted double-quoted examples", () => {
  for (const example of ["（''）", "【''】", "「''」", "『''』"]) {
    const input =
      "He wrote '*Yes.*'[ref](./) and left. Compare ('x') with " +
      example +
      ".\n";
    const output = input.replace(". Compare", ".\nCompare");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
  for (const [outer, nested] of [
    ['"', 'Say "hi".'],
    ["‘", "D’Angelo!"],
  ]) {
    const first =
      outer +
      "He said '*Wait!*'" +
      nested +
      "''" +
      (outer === "‘" ? "’" : outer);
    const input = first + " Next. Last.\n";
    const output = first + "\nNext.\nLast.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("a deeply nested series of quoted examples preserves the outer sentence", () => {
  const groups = 1024;
  const input =
    "He wrote '*Yes.*'[ref](./) and left. " +
    ("(".repeat(32) + "'x'").repeat(groups) +
    ")".repeat(32 * groups) +
    ". Next.\n";
  assert.equal(
    formatSentences(input, parse(input)),
    input.replace(". Next.", ".\nNext."),
  );
});

test("an unconfirmed quote leaves later and enclosing speech independent", async () => {
  const preceding = "He wrote '*Yes.*'[ref](./) in users' guides.\n";
  const speech = "He said '*Wait!*'Hello!''\nNext.\n";
  const nested =
    "He said '*Wait!*'Read ('*Yes.*'[ref](./)) again!''\nNext.\nLast.\n";
  for (const output of [
    speech,
    preceding + speech,
    nested,
    preceding + nested,
  ]) {
    const input = output
      .replace("\nNext.", " Next.")
      .replace("\nLast.", " Last.");
    assert.equal(formatSentences(output, parse(output)), output, output);
    assert.deepEqual(kinds(output), [], output);
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(
      kinds(input),
      [[output.startsWith(preceding) ? 2 : 1, "fused"]],
      input,
    );
  }
  for (const output of [preceding + speech, nested]) {
    const input = output
      .replaceAll("(./)", "(https://example.com)")
      .replace("\nNext.", " Next.")
      .replace("\nLast.", " Last.");
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(input),
      mode: "format",
    });
    assert.deepEqual(report.errors, [], input);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      output.replaceAll("(./)", "(https://example.com)"),
      input,
    );
  }
});

test("nested quotation evidence survives definite speech and visible typographic apostrophes", () => {
  for (const speech of [
    "Read [1](./)'Stop!' Then go.",
    "Read [1](./)'Stop! and go.' Then go.",
    "Read <!-- -->'Stop!' Then go.",
    "Read ![speaker](./)'Stop!' Then go.",
    "Read [1](./)'Stop!'",
  ]) {
    const output = "He said '*Wait!*'" + speech + "''\nNext.\nLast.\n";
    const input = output.replace("\nNext.\nLast.", " Next. Last.");
    assert.equal(formatSentences(output, parse(output)), output, output);
    assert.deepEqual(kinds(output), [], output);
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
  for (const apostrophe of ["'", "’"]) {
    for (const phrase of [
      "D" + apostrophe + "Angelo!",
      "*D*" + apostrophe + "Angelo!",
      "[D](./)" + apostrophe + "Angelo!",
      "I wouldn[](./)" + apostrophe + "t",
    ]) {
      const first =
        "‘He said '*Wait!*'" +
        phrase +
        "''’" +
        (phrase.endsWith("t") ? "." : "");
      const output = first + "\nNext.\nLast.\n";
      const input = first + " Next. Last.\n";
      assert.equal(formatSentences(output, parse(output)), output, output);
      assert.deepEqual(kinds(output), [], output);
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
    }
  }
});

test("attached initials distinguish word continuations from a trailing possessive", () => {
  for (const suffix of ["’s", "'s", "’S"]) {
    const input = "The film 'Up'[a](./)" + suffix + " score won. Next. Last.\n";
    const output = input.replace(" Next. Last.", "\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("typographic apostrophes distinguish linked endings and numeric annotations", () => {
  for (const contraction of ["can’t", "can’[t](./)", "can’*[t](./)*"]) {
    const input =
      "‘He said '*Wait!*'I " + contraction + " go!''’ Next. Last.\n";
    const output = input.replace(" Next. Last.", "\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
  for (const annotation of ["", "¹", "²", "[1](./)"]) {
    const input =
      "‘He wrote '*Yes.*'[ref](./)’" + annotation + ". Use name=''. Next.\n";
    const output = input
      .replace(". Use", ".\nUse")
      .replace(". Next.", ".\nNext.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("an unconfirmed attachment cannot keep its enclosing group open", () => {
  for (const intro of ["[1](./)", "<!-- -->", "![x](./)"]) {
    for (const [left, right] of [
      ["(", ")"],
      ["（", "）"],
      ["“", "”"],
    ]) {
      const first = "Read " + left + intro + "'*Stop!*'[ref](./)" + right + ".";
      const input = first + " Use name=''. Next.\n";
      const output = first + "\nUse name=''.\nNext.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
    }
  }
});

test("a possessive after an annotation is distinct from a link inside a double contraction", () => {
  for (const phrase of [
    "I wouldn'[t](./)'ve gone.",
    "I wouldn'[t](./)’ve gone.",
    "I wouldn'*t*'ve gone.",
  ]) {
    const input = "She said '" + phrase + "' Next.\n";
    const output = input.replace(" Next.", "\nNext.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("inner quote pairs cannot validate an older reference", () => {
  for (const prefix of ["", "He wrote '*Yes.*'[ref](./). "]) {
    const inner = "Read [1](./)'*Wait!*'Go!''";
    const input = prefix + inner + " Next.\n";
    const output = prefix.replace(". ", ".\n") + inner + "\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("numeric separators and possessives do not end confirmed speech", () => {
  for (const body of [
    "He said '*Wait!*'Pay 1’000 francs!''",
    "Read [1](./)'*Wait!*'Check the users’ notes!''",
    "Read [1](./)'*Wait!*'Check the *users*’ notes!''",
    "Read [1](./)'*Wait!*'Pay 1’000 francs!''",
  ]) {
    const input = "‘" + body + "’ Next. Last.\n";
    const output = input.replace(" Next. Last.", "\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
  for (const sample of ["name=''", "quotes ('')"]) {
    const input =
      "‘He wrote '*Yes.*'[ref](./).’[s](./) Use " + sample + ". Next.\n";
    assert.equal(
      formatSentences(input, parse(input)),
      input.replace(". Next.", ".\nNext."),
      input,
    );
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("an annotation followed by a contraction cannot attach to the quoted title", () => {
  for (const ending of ["’ll", "'ll", "’ve", "’s"]) {
    const input = "The film 'Up'[b](./)" + ending + " win. Next. Last.\n";
    const output = input.replace(" Next. Last.", "\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
  for (const host of ["can", "ca&#110;", "can[](./)", "ca*n*", "ca**n**"]) {
    const input =
      "‘He said '*Wait!*'I " + host + "’[t](./) go!''’ Next. Last.\n";
    const output = input.replace(" Next. Last.", "\nNext.\nLast.");
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("enclosing groups isolate every pending attachment and restore earlier speech", () => {
  const attachment = "[1](./)'*Yes.*'[ref](./)";
  for (const body of [
    attachment + " or " + attachment,
    attachment + " in users' guides",
    Array(12).fill(attachment).join(" or "),
  ]) {
    const first = "Read (" + body + ").";
    const input = first + " Use name=''. Next.\n";
    const output = first + "\nUse name=''.\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    const outer = "He said '*Wait!*'Read (" + body + ") again!'' Next.\n";
    const closed = outer.replace(" Next.", "\nNext.");
    assert.equal(formatSentences(outer, parse(outer)), closed, outer);
    assert.deepEqual(kinds(outer), [[1, "fused"]], outer);
    assert.equal(formatSentences(closed, parse(closed)), closed, outer);
  }
  const input =
    "Read ‘[1](./)'*Stop!*'[ref](./) today’[2](./). Use name=''. Next.\n";
  assert.equal(
    formatSentences(input, parse(input)),
    input.replace(". Use", ".\nUse").replace(". Next.", ".\nNext."),
  );
  assert.deepEqual(kinds(input), [[1, "fused"]]);
});

test("a whole contraction after a title annotation stays outside the quoted title", () => {
  for (const label of ["a", "b", "s", "d", "m", "t"]) {
    for (const suffix of ["’s", "’ll", "'s", "'ll"]) {
      const first = "The film 'Up'[" + label + "](./)" + suffix + " score won.";
      const input = first + " Next. Last.\n";
      const output = first + "\nNext.\nLast.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
});

test("definite speech protects the surrounding quotation until a real closing mark", () => {
  for (const [start, end, quote] of [
    ["‘", "’", "She can’t."],
    ['"', '"', 'Say "hi".'],
  ]) {
    const first =
      start + "He said '*Wait!*'Read [1](./)'" + quote + "' Then go.''" + end;
    const input = first + " Next. Last.\n";
    const output = first + "\nNext.\nLast.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("an empty value cannot confirm rejected attachments from an earlier clause", () => {
  const attachment = "[1](./)'*Yes.*'[ref](./)";
  for (const count of [1, 2, 4, 12]) {
    for (const [left, right] of [
      ["", " in users' guides"],
      ["‘", "’"],
      ["(", ")"],
    ]) {
      const first =
        "Read " +
        left +
        Array(count).fill(attachment).join(" or ") +
        right +
        ".";
      const input = first + " Use name=''. Next.\n";
      const output = first + "\nUse name=''.\nNext.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
    }
  }
});

test("a literal ampersand cannot contribute the last letter of a word", () => {
  for (const ref of ["&eacute;", "&#233;", "&#xe9;"]) {
    for (const n of [0, 2]) {
      const first = "Use '" + "\\".repeat(n) + ref + "'s value. More.'";
      const input = first + " Next.\n";
      const tree = parse(input);
      assert.ok(tree.children[0].children[0].value.includes("é"));
      const output = first + "\nNext.\n";
      assert.equal(formatSentences(input, tree), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
    for (const n of [1, 3]) {
      const input = "Use '" + "\\".repeat(n) + ref + "'s value. Next. Last.\n";
      const tree = parse(input);
      assert.ok(tree.children[0].children[0].value.includes(ref));
      const output = input.replace(" Next. Last.", "\nNext.\nLast.");
      assert.equal(formatSentences(input, tree), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
});

test("a linked ending uses the visible label independently of surrounding markup", () => {
  for (const label of [
    "t",
    "t<!--note-->",
    "<!--note-->t",
    "**t**",
    "<span>t</span>",
  ]) {
    for (const [prefix, ending] of [
      ["She said 'I wouldn'", "'ve gone.'"],
      ["‘He said '*Wait!*'I can’", "¹ go!''’"],
      ["‘He said '*Wait!*'I can’", "\x60 --help\x60!''’"],
    ]) {
      const first = prefix + "[" + label + "](./)" + ending;
      const input = first + " Next.\n";
      const output = first + "\nNext.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
});

test("a possessive sees the rendered space inside definite speech", () => {
  for (const gap of [" ", "&#32;", "&#x20;", "&nbsp;", "\u00a0"]) {
    const first = "‘Read [1](./)'*Wait!*'Check users’" + gap + "notes!''’";
    const input = first + " Next.\n";
    const output = first + "\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("only exact prose endings can combine with a linked initial", () => {
  for (const phrase of [
    "Use 'Option'[<sup>d</sup>](./)\x60've'.trim()\x60 here.",
    "Use 'Option'[\x60d\x60](./)'ve here.",
    "The authors of 'Up'[d&#x20DD;](./)'ve won.",
    "The authors of 'Up'[**d**&#x301;](./)'ve won.",
    "The authors of 'Up'[T&#x20DD;](./)’ve won.",
  ]) {
    const input = phrase + " Next.\n";
    const output = phrase + "\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("a closing quote stays outside the adjacent label and spacing", () => {
  for (const gap of [" ", "&nbsp;", "&#32;", "&#xA0;"]) {
    for (const ending of ["today", "*today*", "today&#x301;"]) {
      const first =
        "Read ‘[1](./)'*Stop!*'[ref](./) " + ending + "’" + gap + "in silence.";
      const input = first + " Use name=''. Next.\n";
      const output = first + "\nUse name=''.\nNext.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
      assert.equal(formatSentences(output, parse(output)), output, input);
    }
  }
  for (const hyphen of ["-", "&#45;", "‑"]) {
    const first =
      "Buy the ‘He said '*Stop!*'[ref](./)’[T](./)" + hyphen + "shirt.";
    const input = first + " Set name=''. Next.\n";
    const output = first + "\nSet name=''.\nNext.\n";
    assert.equal(formatSentences(input, parse(input)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
    assert.equal(formatSentences(output, parse(output)), output, input);
  }
});

test("numeric link padding and word-break opportunities do not introduce decimal elisions", () => {
  for (const [label, definition] of [
    ["[1<wbr>2](https://example.com)", ""],
    ["[1 ]", "\n[1]: https://example.com\n"],
    ["[ **1**<wbr />2 ](https://example.com)", ""],
  ]) {
    const input =
      "See 'Example'" + label + " for details. Next. Last.\n" + definition;
    const tree = parse(input);
    assert.ok(
      tree.children[0].children.some(
        (node) => node.type === (definition ? "linkReference" : "link"),
      ),
      label,
    );
    const output = input.replace(". Next. Last.", ".\nNext.\nLast.");
    assert.equal(formatSentences(input, tree), output, input);
    assert.equal(formatSentences(output, parse(output)), output, input);
    assert.deepEqual(kinds(input), [[1, "fused"]], input);
  }
});

test("word-break tags leave both linked initials and contraction letters visible", () => {
  for (const [initial, suffix] of [
    ["Q", "t"],
    ["Q<wbr>", "t<wbr>"],
    ["<wbr>Q", "<wbr>t"],
  ]) {
    const first = "See 'Example'[" + initial + "](./) for details.";
    for (const phrase of [
      first,
      "She said 'I wouldn'[" + suffix + "](./) stay.'",
      "She said 'I wouldn'[" + suffix + "](./)'ve stayed. We left.'",
    ]) {
      const input = phrase + " Next. Last.\n";
      const output = phrase + "\nNext.\nLast.\n";
      assert.equal(formatSentences(input, parse(input)), output, input);
      assert.equal(formatSentences(output, parse(output)), output, input);
      assert.deepEqual(kinds(input), [[1, "fused"]], input);
    }
  }
});

test("only complete prose atoms expose terminal punctuation", () => {
  const cases = [
    ['He said "one. Two." End.', 'He said "one. Two."\nEnd.'],
    ['He said "one. Two" End.', 'He said "one. Two" End.'],
    ['He asked "Why?" she left.', 'He asked "Why?" she left.'],
    ['Alpha." Beta.', 'Alpha." Beta.'],
    ["He said (one. Two.) End.", "He said (one. Two.)\nEnd."],
    ["[One.](./local.md) Next.", "[One.](./local.md)\nNext."],
    [
      "[label](https://a.example/path.) Next.",
      "[label](https://a.example/path.) Next.",
    ],
    [
      "[One.][ref] Next.\n\n[ref]: ./local.md\n",
      "[One.][ref] Next.\n\n[ref]: ./local.md\n",
    ],
    ["**One. Two.** Then left.", "**One. Two.**\nThen left."],
    ["**Alpha!** beta.", "**Alpha!** beta."],
    ["**Alpha.** \x60Beta\x60 goes.", "**Alpha.** \x60Beta\x60 goes."],
    ["Alpha. \x60Beta\x60 goes.", "Alpha.\n\x60Beta\x60 goes."],
    ["\x60Print. Now.\x60 Next.", "\x60Print. Now.\x60\nNext."],
  ];
  for (const [input, expected] of cases) {
    assert.equal(formatSentences(input, parse(input)), expected, input);
    assert.deepEqual(kinds(expected), [], input);
  }
});

test("sentence edits preserve hard breaks, blocks, and list or quote prefixes", () => {
  const literal = [
    "---",
    "title: One. Two.",
    "---",
    "",
    "# One. Two.",
    "",
    "<div>One. Two.</div>",
    "",
    "| One. Two. |",
    "| --- |",
    "| Three. Four. |",
    "",
    "\x60\x60\x60text",
    "One. Two.",
    "\x60\x60\x60",
    "",
    "Word.\\",
    "Next.",
    "",
  ].join("\n");
  assert.equal(formatSentences(literal, parse(literal)), literal);
  assert.deepEqual(kinds(literal), []);
  const cases = [
    ["- One. Two.\n- Three.\n", "- One.\n  Two.\n- Three.\n"],
    [
      "- [x] One. Two.\n- [ ] Three.\n",
      "- [x] One.\n      Two.\n- [ ] Three.\n",
    ],
    ["10. One. Two.\n11. Three.\n", "10. One.\n    Two.\n11. Three.\n"],
    ["> 1. One. Two.\n> 2. Three.\n", "> 1. One.\n>    Two.\n> 2. Three.\n"],
    ["> One\ncontinues. Next.\n", "> One continues.\n> Next.\n"],
    [
      "- One missing stop\n- two starts.\n",
      "- One missing stop\n- two starts.\n",
    ],
    ["Hello.\r\nTwo. Three.\r\n", "Hello.\r\nTwo.\r\nThree.\r\n"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(
      formatSentences(input, parse(input), { endOfLine: "preserve" }),
      expected,
      input,
    );
    assert.deepEqual(kinds(expected), [], expected);
  }
  const explicitQuote = "> One\n> continues. Next.\n";
  assert.equal(
    formatSentences(explicitQuote, parse(explicitQuote)),
    "> One\n> continues.\n> Next.\n",
  );
  assert.deepEqual(kinds(explicitQuote), [
    [2, "fused"],
    [2, "wrap"],
  ]);
  const htmlQuote = "> **Status:** Ready.<br>\n> **Next:** Continue.\n";
  assert.equal(formatSentences(htmlQuote, parse(htmlQuote)), htmlQuote);
  const quoteAlert = "> [!TIP]\n> Continue.\n";
  assert.equal(formatSentences(quoteAlert, parse(quoteAlert)), quoteAlert);
});

test("a list item formats each paragraph behind another block", async () => {
  const prose = "Alpha. Beta.\n\n";
  const cases = [
    "1. Item.\n   - Nested.\n\n   Go\n   on. Stop.\n",
    "1. Item.\n   - Nested.\n\n2. Go\n   on. Stop.\n",
    "- Item.\n\n  Go\n  on. Stop.\n",
    "- Item:\n  ~~~\n  ~~~\n  Go\n  on. Stop.\n",
    "- Item:\n  ~~~\n  ~~~\n\n  Go\n  on. Stop.\n",
    "- ~~~\n  ~~~\n\n  Go\n  on. Stop.\n",
    "- # Heading\n  Go\n  on. Stop.\n",
    "- # Heading\n\n  Go\n  on. Stop.\n",
    "- Item.\n\n  # Heading\n  Go\n  on. Stop.\n",
    "- Item.\n\n  [label]: target\n\n  Go\n  on. Stop.\n",
    "- Item.\n\n  | A |\n  | --- |\n\n  Go\n  on. Stop.\n",
    "- Item.\n  > Quoted.\n\n  Go\n  on. Stop.\n",
    "- Item.\n\n  ---\n  Go\n  on. Stop.\n",
    "> - Item.\n>   - Nested.\n>\n>   Go\n>   on. Stop.\n",
    "- [x] Item.\n  - Nested.\n\n  Go\n  on. Stop.\n",
    "- A.\n  - B.\n    ~~~\n    ~~~\n\n    Go\n    on. Stop.\n",
  ];
  for (const body of cases) {
    const text = prose + body;
    const [, gap, prefix] = /Go(\n([ >]*))on\. Stop\.\n$/u.exec(body);
    // An authored quotation mark keeps its line.
    const join = prefix.includes(">") ? gap : " ";
    const expected =
      "Alpha.\nBeta.\n\n" +
      body.replace(gap + "on. Stop.", join + "on.\n" + prefix + "Stop.");
    assert.equal(formatSentences(text, parse(text)), expected, body);
    assert.equal(formatSentences(expected, parse(expected)), expected, body);
    assert.deepEqual(
      kinds(expected).map(([, kind]) => kind),
      join === gap ? ["wrap"] : [],
      body,
    );
  }

  for (const body of [
    "1. Item.\n   - Nested.\n\n   Continue.\n",
    "- Item.\n\n  ~~~\n  sample\n  ~~~\n\n  Continue.\n",
  ]) {
    const checked = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/sentence-example.md",
      content: Buffer.from(prose + body),
      mode: "check",
    });
    assert.deepEqual(checked.errors, [], body);
    // No notice reports the last paragraph as kept.
    assert.deepEqual(
      checked.diagnostics.map(({ line, rule, severity }) => [
        line,
        rule,
        severity,
      ]),
      [[1, "layout", "error"]],
      body,
    );
  }
});

test("the dots of a name or a range neither end a sentence nor hold the paragraph", () => {
  for (const [input, expected] of [
    ["It uses .NET. It runs.\n", "It uses .NET.\nIt runs.\n"],
    [
      "Use C#/.NET or (.NET 10). It runs.\n",
      "Use C#/.NET or (.NET 10).\nIt runs.\n",
    ],
    [
      "In .NET they raise it. Pin the SDK.\n",
      "In .NET they raise it.\nPin the SDK.\n",
    ],
    [".NET\nis here. It runs.\n", ".NET is here.\nIt runs.\n"],
    ['Use ".NET" here. It runs.\n', 'Use ".NET" here.\nIt runs.\n'],
    [
      "Use “.NET” or **.NET** here. It runs.\n",
      "Use “.NET” or **.NET** here.\nIt runs.\n",
    ],
    ["Read CALs 0..N first. Then go.\n", "Read CALs 0..N first.\nThen go.\n"],
    ["Pick A..Z here. Then go.\n", "Pick A..Z here.\nThen go.\n"],
    ["Use [.NET](a.md) now. It runs.\n", "Use [.NET](a.md) now.\nIt runs.\n"],
  ]) {
    assert.equal(formatSentences(input, parse(input)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
    assert.deepEqual(kinds(expected), [], expected);
  }
  // A missing space after a real stop still keeps the paragraph and says so.
  for (const input of [
    "Stop!Then go. It runs.\n",
    "(Stop).Then go. It runs.\n",
    'Say "Stop".Then go. It runs.\n',
  ]) {
    assert.equal(formatSentences(input, parse(input)), input);
    assert.ok(kinds(input).some(([, kind]) => kind === "fused"));
  }
});

test("published Markdown sentence policy leaves ordinary slashes and underscores in prose", () => {
  const cases = [
    ["Alpha a/b. Beta c/d. Gamma.\n", "Alpha a/b.\nBeta c/d.\nGamma.\n"],
    ["Alpha a/b. Beta /path.\n", "Alpha a/b.\nBeta /path.\n"],
    [
      "Alpha a/b.\nBeta a/b. Gamma c/d.\n",
      "Alpha a/b.\nBeta a/b.\nGamma c/d.\n",
    ],
    [
      "Alpha a/b. Beta [road](https://a.example/road/map). Gamma ends. Delta e/f.\n",
      "Alpha a/b.\nBeta [road](https://a.example/road/map).\nGamma ends.\nDelta e/f.\n",
    ],
    ["Alpha a/b. Beta \x60c/d\x60.\n", "Alpha a/b.\nBeta \x60c/d\x60.\n"],
    ["Alpha a_b. Beta c_d.\n", "Alpha a_b.\nBeta c_d.\n"],
    [
      "Network I/O. Manager creation is local.\n",
      "Network I/O.\nManager creation is local.\n",
    ],
    [
      "Alpha \x60build\x60's exact suite. The final records preserve their result.\n",
      "Alpha \x60build\x60's exact suite.\nThe final records preserve their result.\n",
    ],
    [
      "Select orange/white. Read the [guide](./AGENTS.md).\n",
      "Select orange/white.\nRead the [guide](./AGENTS.md).\n",
    ],
  ];
  for (const [source, expected] of cases)
    assert.equal(formatSentences(source, parse(source)), expected, source);
  assert.deepEqual(kinds(cases.at(-1)[0]), [[1, "fused"]]);
});

test("the public SDK splits ordinary slash prose before a relative link", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const input = "Select orange/white. Read the [guide](./consumer-guide.md).\n";
  const options = {
    root,
    path: "docs/sentence-example.md",
    content: Buffer.from(input),
  };
  const checked = await processLogicalDocument({ ...options, mode: "check" });
  assert.ok(
    checked.diagnostics.some(
      ({ source, rule, line }) =>
        source === "formatter" && rule === "layout" && line === 1,
    ),
    JSON.stringify({
      errors: checked.errors,
      diagnostics: checked.diagnostics,
    }),
  );
  const formatted = await processLogicalDocument(options);
  assert.equal(formatted.exitCode, 0, JSON.stringify(formatted.errors));
  assert.equal(
    Buffer.from(formatted.document.contentBase64, "base64").toString("utf8"),
    "Select orange/white.\nRead the [guide](./consumer-guide.md).\n",
  );
  assert.deepEqual(formatted.writtenPaths, []);
});

test("sentence boundaries preserve attached notes, issue references and ordered markers", () => {
  const cases = [
    ["Is this correct?[^1] It is.\n\n[^1]: More details.\n", []],
    ["Done. #123 will fix it.\n", []],
    ["Alpha. 1) Something.\n", [[1, "fused"]]],
    ["Alpha. 01) Something.\n", [[1, "fused"]]],
    ["Alpha. 1. something.\n", [[1, "fused"]]],
  ];
  for (const [source, diagnostics] of cases) {
    assert.equal(formatSentences(source, parse(source)), source);
    assert.deepEqual(kinds(source), diagnostics);
  }
  for (const quote of ["'", '"']) {
    const source =
      "She paused. " + quote + "Please go," + quote + " she said.\n";
    assert.equal(
      formatSentences(source, parse(source)),
      source.replace(". ", ".\n"),
    );
    assert.deepEqual(kinds(source), [[1, "fused"]]);
  }
  const spaced = "Is this correct? [^1] It is.\n\n[^1]: More details.\n";
  assert.equal(
    formatSentences(spaced, parse(spaced)),
    spaced.replace("? ", "?\n"),
  );
});

test("task code operators retain their authored spaces and line endings", async () => {
  const examples = [
    [
      "- [ ] Verify \x60status != OK\x60.\n",
      "- [ ] Verify \x60status !=\n  OK\x60.\n",
    ],
    [
      "> - [ ] Verify \x60status != OK\x60.\n",
      "> - [ ] Verify \x60status !=\n> OK\x60.\n",
    ],
  ];
  for (const [single, multiline] of examples) {
    for (const source of [single, multiline]) {
      assert.equal(formatSentences(source, parse(source)), source);
      assert.deepEqual(kinds(source), []);
      // The printer removes container indentation inside the span and
      // retains the authored LF as a lazy continuation.
      const printed = source.replace(/!=\n(?:  |> )/u, "!=\n");
      let content = Buffer.from(source);
      for (const mode of ["check", "format", "format", "check"]) {
        const result = await processLogicalDocument({
          root: fileURLToPath(new URL("../", import.meta.url)),
          path: "docs/sentence-example.md",
          content,
          mode,
        });
        assert.deepEqual(result.errors, [], source);
        const layout = mode === "check" && content.toString() !== printed;
        assert.deepEqual(
          result.diagnostics.map(({ rule }) => rule),
          layout ? ["layout"] : [],
          source,
        );
        assert.deepEqual(result.writtenPaths, [], source);
        assert.equal(result.exitCode, layout ? 1 : 0, source);
        const output = Buffer.from(result.document.contentBase64, "base64");
        assert.deepEqual(
          output,
          mode === "check" ? content : Buffer.from(printed),
        );
        content = output;
      }
    }
    const exterior = single.trimEnd() + " Next.\n";
    const expected =
      single + (single.startsWith(">") ? ">       " : "      ") + "Next.\n";
    assert.deepEqual(kinds(exterior), [[1, "fused"]]);
    assert.equal(formatSentences(exterior, parse(exterior)), expected);
    assert.equal(formatSentences(expected, parse(expected)), expected);
    assert.deepEqual(kinds(expected), []);
  }
});

test("the diagnostic collector enforces limits before result transfer", () => {
  const input = "One. Two.\n\nThree. Four.\n";
  assert.throws(
    () =>
      auditSentenceLayout(input, parse(input), { maxDocumentDiagnostics: 1 }),
    { code: "DIAGNOSTIC_LIMIT" },
  );
});
