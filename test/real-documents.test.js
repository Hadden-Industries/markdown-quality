// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  compareBreaks,
  heldBack,
  observeDocument,
  comparePages,
  sampleBreaks,
} from "../scripts/real-documents.mjs";
import {
  damagedBoxes,
  damagedCommands,
  damagedFormulas,
  showsSamePage,
} from "./page-check.js";
import { replaceFirst } from "./helpers.js";

test("the sealed partition depends on the path alone", () => {
  // SHA-256 prefixes 09, 18, 2a, c8 and f9 respectively.
  assert.deepEqual(
    ["two.md", "eight.md", "1.md", "one.md", "seven.md"].map(heldBack),
    [true, true, true, false, false],
  );
});

test("the comparison retains the origin of each break, including repeated text", () => {
  const source = "One. Two. One. Two.\r\nNext\r\n  word. Last.";
  const snapper = "One. Two. One.\nTwo.\nNext word. Last.";
  const candidate = "One. Two. One. Two. Next\nword.\nLast.";
  assert.deepEqual(compareBreaks(source, snapper, candidate), [
    { kind: "snapperSplit", offset: 14 },
    { kind: "authoredRemoval", offset: 19 },
    { kind: "snapperJoin", offset: 25 },
    { kind: "candidateSplit", offset: 34 },
  ]);
  assert.throws(() => compareBreaks("a b", "a\nc", "a b"), /align/u);
});

test("real coordinator observations distinguish holds, refusals and fixed points", async () => {
  const clean = await observeDocument("One. Two.\n");
  assert.equal(clean.refusal, undefined);
  assert.equal(clean.wholeHold, false);
  assert.equal(clean.repeat, false);
  assert.equal(clean.errors, 0);
  assert.equal(clean.page, "same");
  const held = await observeDocument("Alpha!Beta.\n\nFirst one. Second one.\n");
  assert.equal(held.wholeHold, false);
  assert.equal(held.errors, 0);
  const isolated = await observeDocument("- item\n</example>\n");
  assert.equal(isolated.refusal, undefined);
  assert.equal(isolated.heldBlocks, 1);
  assert.equal(isolated.errors, 0);
  const unsafe = await observeDocument("Alpha.\\ \nBeta.\n");
  assert.equal(unsafe.heldBlocks, 1);
  assert.equal(unsafe.errors, 0);
  const interaction = await observeDocument("1. First\n\n1) Second\n");
  assert.equal(interaction.documentHeld, true);
  assert.equal(isolated.documentHeld, false);
  const list = await observeDocument(
    "- Write the review to\n  " + "\x60out.md\x60 in the folder.\n",
  );
  assert.equal(list.refusal, undefined);
  assert.equal(list.referenceRefusal, undefined);
  assert.equal(list.page, "same");
  assert.equal(list.repeat, false);
  assert.equal(list.errors, 0);
  assert.deepEqual(list.events, []);
});

test("page comparison collapses soft prose spaces and retains literal and structural changes", () => {
  const unexpected = () => assert.fail("Unnecessary second render");
  assert.equal(comparePages("one two", "one\ntwo", unexpected), "same");
  assert.equal(comparePages("one", "one\n", unexpected), "same");
  assert.equal(comparePages("_甲）_。乙", "*甲）*。乙\n", unexpected), "same");
  const changed = () => ["<p>old</p>", "<p>new</p>"];
  assert.equal(comparePages("a **b**", "a**b**", changed), "changed");
  assert.equal(
    comparePages("<pre>x</pre>", "<pre>x\n</pre>", changed),
    "changed",
  );
  assert.equal(comparePages("[x](a)", "[x](b)", changed), "changed");
  assert.equal(comparePages("    a  b", "    a b", changed), "changed");
  assert.equal(
    comparePages("A", "B", () => ["<p>a</p>", "<p>a</p>"]),
    "disputed",
  );
  assert.throws(
    () =>
      comparePages("A", "B", () => {
        throw new Error("failed renderer");
      }),
    /failed renderer/u,
  );
});

test("the page check sees spacing exactly where a browser keeps it", () => {
  for (const [before, after] of [
    ["One <b>two</b>\nthree<br>\nfour.\n", "One <b>two</b> three<br> four.\n"],
    ["- [ ] one\n  two\n", "- [ ] one two\n"],
    [
      "Use <pre>one</pre>.\n\ntwo\nthree\n",
      "Use <pre>one</pre>.\n\ntwo three\n",
    ],
  ])
    assert.equal(showsSamePage(before, after), true, before);
  for (const start of [
    "Use <code> here.",
    "Use <pre> here.",
    "<div>\n<textarea>\n</div>",
    "<plaintext>",
    '<div style="white-space: pre">',
    // The attribute takes the end tag as its value.
    "<pre><a title= </pre>",
    '<div style="white\\2d space: pre">',
    // The section ends the apparent end tag only within the graphic.
    "<pre><svg><![CDATA[> </svg></pre>]]></svg>",
    // GitHub filters the outer tag, and the inner one then opens an element.
    "Use <script><pre></script> here.",
  ])
    assert.equal(
      showsSamePage(start + "\n\none\ntwo\n", start + "\n\none two\n"),
      false,
      start,
    );
  for (const [before, after] of [
    // A footnote follows the body, however early its definition stands.
    [
      "[^1]: one\n    two\n\nUse[^1] <pre> here.\n",
      "[^1]: one two\n\nUse[^1] <pre> here.\n",
    ],
    ["one&nbsp;two\n", "one two\n"],
    ["one **two**\n", "one**two**\n"],
    ["    one  two\n", "    one two\n"],
  ])
    assert.equal(showsSamePage(before, after), false, before);
});

test("the formula check sees what a site that reads formulas first would lose", () => {
  for (const [before, after] of [
    ["Let $a  +\nb$ be.\n", "Let $a + b$ be.\n"],
    ["Costs $$ here. More $5.\n", "Costs $$ here.\nMore $5.\n"],
    ["Pay $5 or _ten_ $ now.\n", "Pay $5 or *ten* $ now.\n"],
    ["Use `$_a_$` and _b_.\n", "Use `$_a_$` and *b*.\n"],
    ["- [ ]\n  $$\n  a\n  $$\n", "- [ ] $$\n      a\n      $$\n"],
    ["> $$\n> a\n>   +b\n> $$\n", ">   $$\n> a\n> +b\n> $$\n"],
    ["Let $a\n    > b$ be.\n", "Let $a > b$ be.\n"],
    // The parser puts the paragraph after an empty task box inside its line end.
    ["$$\n- [x] \r\n\t$$\n", "$$\n- [x] \n\t$$\n"],
    [
      "$$\n- [ ] \r\n  \u00a0\n> $$a\n$a$\n",
      "$$\n- [ ] \n  \u00a0\n> $$a\n$a$\n",
    ],
    // A quote marker with nothing behind it ends the first formula.
    ["> $$\n> \n$$\na\n$$\n", "> $$\n>\n$$\na\n$$\n"],
    // Markdown reads this formula as a table. The text starts a line, too.
    ["\n$$\n|-\n$$\n", "$$\n|-\n$$\n"],
  ])
    assert.deepEqual(damagedFormulas(before, after), [], before);
  for (const [before, after] of [
    [
      "$\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$\n",
      "$\\{a\\}*{k=1}^n$ and $\\{b\\}*{k=1}^n$\n",
    ],
    ["$$\na\n=\nb\n$$\n", "# $$ a\n\nb $$\n"],
    ["$$\n1. & a\n4. & b\n$$\n", "$$\n\n1. & a\n2. & b\n   $$\n"],
    ["The sum is\n$$\na\n$$\n", "The sum is $$\na\n$$\n"],
    ["$$\na\n$$\nMore.\n", "$$\na\n$$ More.\n"],
    ["$$\na\n- b\n$$\n", "$$\na\n\n- b\n$$\n"],
    // An even run of backslashes escapes no dollar.
    ["$$\n_a_\\\\$$\n", "$$\n*a*\\\\$$\n"],
    ["$$\na\n>\nb\n$$\n", "$$\na\nb\n$$\n"],
    // This sign means greater than, although Markdown reads a quote.
    ["- $$\n  a\n  >\n  b\n  =\n  c\n  $$\n", "- $$ a\n  >\n  # b\n  c $$\n"],
    // No line break ends a formula, whatever stands next to it.
    ["Let $a!\n_u_ b$ be.\n", "Let $a!\n*u* b$ be.\n"],
    ["Let $a\\\n_u_ b$ be.\n", "Let $a\\\n*u* b$ be.\n"],
  ])
    assert.notDeepEqual(damagedFormulas(before, after), [], before);
});

test("the box check sees what a site that knows these boxes would lose", () => {
  const box = '!!! note "One"\n    Two.\n\n    Three.\n';
  for (const [before, after] of [
    [box + "\nFour\nfive.\n", box + "\nFour five.\n"],
    [
      "-   " + box.replaceAll("\n    ", "\n        "),
      "- " + box.replaceAll("\n    ", "\n      "),
    ],
    [":::note\n\nOne\ntwo.\n\n:::\n", ":::note\n\nOne two.\n\n:::\n"],
    ['===\n"a"\u00a0\nb c\n', '=== "a"\u00a0\nb c\n'],
    // Code can show a box without opening one.
    ["```\n!!! a\n```\n\n    :::\n", "```\n!!! a\n```\n\n```\n:::\n```\n"],
  ])
    assert.deepEqual(damagedBoxes(before, after), [], before);
  for (const [before, after] of [
    [box, box.replace("\n    Two", " Two")],
    [box, box.replace("    Two", "Two")],
    [box, box.replace("    Three.", "```\nThree.\n```")],
    ['=== "a"\n    ```\n    b\n    ```\n', '=== "a" ```\n    b\n    ```\n'],
    [":::note\nOne\n:::\n", ":::note One\n:::\n"],
    ["::: a.b\n    c:\n      d: e\n", "::: a.b\nc: d: e\n"],
    ["- one\n:::\n", "- one :::\n"],
    ["- one\n:::\n", "- one\n  :::\n"],
    ["|a|\n|-|\n:::\n", "| a |\n| - |\n| ::: |\n"],
    ["Stop. !!! note\n", "Stop.\n!!! note\n"],
  ])
    assert.notDeepEqual(damagedBoxes(before, after), [], before);
});

test("the command check sees what a template engine would lose", () => {
  for (const [before, after] of [
    ["Use {{  a }}\nhere. Two.\n", "Use {{  a }} here.\nTwo.\n"],
    ["One. {% a %}\n", "One.\n{% a %}\n"],
    ["*   a\n    {{ b }}\n", "- a\n  {{ b }}\n"],
    ["1. a\n  {{ b }}\n", "1. a\n{{ b }}\n"],
    ["One\n[a]: b\n", "One [a]: b\n"],
    ['One\n<i title="{{ a }}">\n', 'One <i title="{{ a }}">\n'],
    // An escaped tag is text, so its second row is no part of the first.
    ["[a]: {{ b }} \\<!-- c\nd -->\ne\n", "[a]: {{ b }} \\<!-- c\nd --> e\n"],
    ["```\n{% a %}\n{% b %}\n```\n", "```\n{% a %} {% b %}\n```\n"],
  ])
    assert.deepEqual(damagedCommands(before, after), [], before);
  for (const [before, after] of [
    ["One\n{% a %}\n", "One {% a %}\n"],
    ["{% a %}\n[b]: c\n[d]: e\n", "{% a %}\n[b]: c [d]: e\n"],
    ["{% a %}<!-- b > c -->\nOne\n", "{% a %}<!-- b > c --> One\n"],
    ["{% a\n  b %}\nOne\n", "{% a b %} One\n"],
    ["{% a\n  b %}\n[c]: d\n", "{% a\nb %}\n[c]: d\n"],
    ["Use {{  a }} here.\n", "Use {{ a }} here.\n"],
    [
      "{%- highlight a -%}\nb\nc\n{%- endhighlight -%}\n",
      "{%- highlight a -%}\nb c\n{%- endhighlight -%}\n",
    ],
    ['{{ "a }}\n\n- b" }}\n', '{{ "a }}\n\n* b" }}\n'],
    ["{{ \x60a }}\n\n- b\x60 }}\n", "{{ \x60a }}\n\n* b\x60 }}\n"],
    ["{{/* a }}\n- b */}}\n", "{{/* a }}\n\n- b */}}\n"],
    ["{# a }}\n- b #}\n", "{# a }}\n\n- b #}\n"],
    [
      "\x60{{ '\x60\n\n{{< a=\x60b {{c}}\n- d\x60 >}}\n",
      "\x60{{ '\x60\n\n{{< a=\x60b {{c}}\n\n- d\x60 >}}\n",
    ],
    ['{: a="{{ b }}"}\n- c d.\n', '{: a="{{ b }}"}\n\n- c d.\n'],
    ['# a\n{: b="c\\" d"}\n', '# a\n\n{: b="c\\" d"}\n'],
    ['[a](b "&#123;&#123; c &#125;&#125;")\n', '[a](b "{{ c }}")\n'],
    ['---\n---\n{{ "a  b" }}\n\n---\n', '---\n---\n{{ "a b" }}\n\n---\n'],
    [
      '---\na: "{{"\n---\n\n{{ "}}  b" }}\n',
      '---\na: "{{"\n---\n\n{{ "}} b" }}\n',
    ],
    ['{% a %}\n[b]:\n/c\n"D"\nE\n', '{% a %}\n[b]:\n/c\n"D" E\n'],
    // The destination and the title of a definition can stand below its label.
    ["{% a %}\n[b]:\nc\nd\n", "{% a %}\n[b]:\nc d\n"],
    ['{% a %}\n[b]: c\n"D"\ne\n', '{% a %}\n[b]: c\n"D" e\n'],
    ["[a]: {{ b }}\n[c]: {{ d }}\n", "[a]: {{ b }} [c]: {{ d }}\n"],
    ["1. a\n{{ b }}\n", "1. a\n   {{ b }}\n"],
    ["> a\n{{ b }}\n", "> a\n> {{ b }}\n"],
    ["|a|\n|-|\n{% b %}\n", "| a |\n| - |\n| {% b %} |\n"],
    ["{% a %}\n---\n", "## {% a %}\n"],
    ["Use {% a _b_ %}.\n", "Use {% a *b* %}.\n"],
    ['Use {{< a "B. C" >}}.\n', 'Use {{< a "B.\nC" >}}.\n'],
    ["# A\n{:.b}\n", "# A\n\n{:.b}\n"],
  ])
    assert.notDeepEqual(damagedCommands(before, after), [], before);
});

test("the approved possessive split matches Snapper with or without a definition", async () => {
  const source = "[Label][]'s addresses. Next item.\n";
  const result = await observeDocument(source);
  assert.equal(result.refusal, undefined);
  assert.equal(result.referenceRefusal, undefined);
  assert.deepEqual(result.events, []);
  const defined = await observeDocument(
    source + "\n[Label]: https://example.com/\n",
  );
  assert.deepEqual(defined.events, []);
});

test("the fixed sample records an open document and an explicit judgment for each break", async () => {
  const { readFile } = await import("node:fs/promises");
  const fixture = async (name) =>
    JSON.parse(
      await readFile(
        new URL("./fixtures/real-documents/" + name + ".json", import.meta.url),
        "utf8",
      ),
    );
  const { sources } = await fixture("manifest");
  const open = new Set(
    sources.flatMap((source) =>
      source.files
        .filter((file) => !heldBack(file.path))
        .map((file) => file.sha256),
    ),
  );
  const { sample, differences, separateLine } = await fixture(
    "accepted-differences",
  );
  assert.ok(separateLine.trim());
  assert.ok(sample.length >= 300);
  for (const entry of [...sample, ...differences]) {
    assert.ok(open.has(entry.id));
    for (const value of [entry.paragraph, entry.offset])
      assert.ok(Number.isSafeInteger(value) && value >= 0);
  }
  for (const { verdict, reason } of sample) {
    assert.ok(["right", "wrong", "taste"].includes(verdict));
    if (verdict === "wrong") assert.ok(reason.trim());
  }
  for (const { kind, reason } of differences) {
    assert.ok(
      ["snapperJoin", "snapperSplit", "authoredRemoval"].includes(kind),
    );
    assert.ok(reason.trim());
  }
});

test("sampling is deterministic across workers and never repeats a document", () => {
  const entries = Array.from({ length: 301 }, (_, i) => ({
    id: String(i),
    events: [
      { kind: "snapperJoin", offset: 1 },
      { kind: "candidateSplit", offset: 2 },
      { kind: "candidateSplit", offset: 8 },
    ],
  }));
  const sample = sampleBreaks(entries);
  assert.equal(sample.length, 300);
  assert.equal(new Set(sample.map((event) => event.id)).size, 300);
  assert.ok(sample.every((event) => [2, 8].includes(event.offset)));
  assert.deepEqual(sampleBreaks(entries.reverse()), sample);
  assert.equal(sampleBreaks(entries.slice(0, 299)).length, 299);
});

test("both partitions enforce every safety check with only anonymous totals for held-back documents", async () => {
  const { recordObservation, summarize } =
    await import("../scripts/real-documents.mjs");
  const open = await recordObservation(
    { path: "one.md", sha256: "test" },
    async () => ({
      events: [{ kind: "candidateSplit", offset: 1, paragraph: 1 }],
    }),
  );
  const records = Array.from({ length: 300 }, (_, i) => ({
    ...open,
    id: String(i),
  }));
  const accepted = {
    differences: [],
    sample: sampleBreaks(records).map((item) => ({
      ...item,
      verdict: "right",
    })),
  };
  assert.equal(summarize(records, accepted).passed, true);
  for (const failure of [
    "changed",
    "damagedFormulas",
    "damagedBoxes",
    "damagedCommands",
    "refusals",
    "repeat",
    "errors",
    "incomplete",
  ]) {
    const anonymous = { counts: { ...open.counts, [failure]: 1 } };
    const result = summarize([...records, anonymous], accepted);
    assert.equal(result.heldBack[failure], 1);
    assert.deepEqual(result.failures, []);
    assert.equal(result.passed, false, failure);
  }
});

test("authored removal detection recognizes the supported stops and closers", () => {
  for (const ending of [
    "Stop!</em>",
    "<em>Stop!</em>",
    "<span><i>Stop!</i></span>",
    "„<em>Stop!</em>“",
    "„Stop!“",
    "Stop।",
    "Stop॥",
    "Stop？",
    "Stop؟",
    "Stop!”",
    "Stop。」",
    "Stop…",
  ]) {
    const source = ending + "\nNext.";
    assert.deepEqual(
      compareBreaks(source, source, ending + " Next."),
      [{ kind: "authoredRemoval", offset: ending.length }],
      ending,
    );
  }
  assert.deepEqual(
    compareBreaks("„word“\nnext", "„word“\nnext", "„word“ next"),
    [],
  );
});

test("comparison refuses documents above the public diagnostic count limit", async () => {
  const { processLogicalDocument } = await import("../src/quality.js");
  const { fileURLToPath } = await import("node:url");
  const input = Array(1001).fill("Alpha!Beta.").join("\n\n") + "\n";
  const report = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/limit.md",
    mode: "format",
    content: Buffer.from(input),
  });
  assert.equal(report.errors[0]?.code, "DIAGNOSTIC_LIMIT");
  const observed = await observeDocument(input);
  assert.equal(observed.refusal, report.errors[0].code);
});

test("comparison budgets all document findings together after applying holds", async () => {
  const { processLogicalDocument } = await import("../src/quality.js");
  const { fileURLToPath } = await import("node:url");
  const input = "Alpha!Beta.\n\n".repeat(1000) + "1. First\n\n1) Second\n";
  const report = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/limit.md",
    mode: "format",
    content: Buffer.from(input),
  });
  assert.equal(report.errors[0]?.code, "DIAGNOSTIC_LIMIT");
  assert.equal((await observeDocument(input)).refusal, report.errors[0].code);
});

test("a block-looking prefix cannot conceal an inline removal", () => {
  const source = "<div> <em>Stop!</em>\nNext.";
  assert.deepEqual(
    compareBreaks(source, source, replaceFirst(source, "\n", " ")),
    [{ kind: "authoredRemoval", offset: 20 }],
  );
});

test("the projected paragraph distinguishes authored markup from the same displayed spelling", async () => {
  const { prose } = await import("../scripts/real-documents.mjs");
  for (const [raw, offset] of [
    ["&lt;div&gt; <em>Stop!</em>\nNext.", 20],
    ["🙂 &lt;div&gt; <em>Stop!</em>\nNext.", 23],
    ["Stop!&lt;/em&gt;\nNext.", null],
    ["Stop!\\</em>\nNext.", null],
    ["Stop!<a title='>'></a>\nNext.", 22],
  ]) {
    const [{ text, ranges }] = prose(raw);
    const candidate = replaceFirst(text, "\n", " ");
    assert.deepEqual(
      compareBreaks(text, text, candidate, ranges),
      offset === null ? [] : [{ kind: "authoredRemoval", offset }],
      raw,
    );
  }
});

test("synthetic inline delimiters preserve removal offsets and original text identity", async () => {
  const { prose } = await import("../scripts/real-documents.mjs");
  for (const [raw, offset] of [
    ["Say “\x60Stop!\x60”<!--x-->\nNext.", 13],
    ["Stop!*<!--x-->*\nNext.", 7],
    ["Stop!\x60word\x60\nNext.", null],
    ["Stop!\\[\\]\nNext.", null],
    ["Stop!\\\x60\nNext.", null],
  ]) {
    const [{ text, ranges }] = prose(raw);
    assert.deepEqual(
      compareBreaks(text, text, replaceFirst(text, "\n", " "), ranges),
      offset === null ? [] : [{ kind: "authoredRemoval", offset }],
      raw,
    );
  }
});

test("decoded nonbreaking quote padding keeps removal evidence at the projected offset", async () => {
  const { prose } = await import("../scripts/real-documents.mjs");
  for (const space of ["&nbsp;", "&#160;", "\u202f"]) {
    const [{ text, ranges }] = prose("«\x60Stop!\x60" + space + "»\nNext.");
    assert.deepEqual(
      compareBreaks(text, text, replaceFirst(text, "\n", " "), ranges),
      [{ kind: "authoredRemoval", offset: 10 }],
    );
  }
});

test("the independent comparison sees empty markup without shifting UTF-16 offsets", () => {
  for (const prefix of ["", "🙂 "]) {
    for (const wrapper of [
      '<a id="end"></a>',
      '<a title=">"><i></i></a><!--x-->',
      '<!--x--><span id="end"></span>',
    ]) {
      const ending = prefix + "<em>Stop!</em>" + wrapper;
      const source = ending + "\nNext.";
      assert.deepEqual(compareBreaks(source, source, ending + " Next."), [
        { kind: "authoredRemoval", offset: ending.length },
      ]);
    }
  }
  const words = '<em>Stop!</em><a id="end">word</a>\nNext.';
  assert.deepEqual(
    compareBreaks(words, words, replaceFirst(words, "\n", " ")),
    [],
  );
});

test("an ambiguous preformatted region can continue past a blank line", async () => {
  const first = "Example: <pre>**first\nsecond**<pre/></pre>";
  const body = "\n\nIndependent. More.\n";
  for (const close of ["", "</pre>"]) {
    const input = first + close + body;
    const observation = await observeDocument(input);
    assert.equal(observation.refusal, undefined);
    assert.equal(observation.page, "same");
    assert.equal(observation.repeat, false);
    assert.equal(observation.errors, 0);
    assert.equal(observation.heldBlocks, close ? 0 : 1);
  }
});

test("the public manifest freezes distinct upstream documents without text", async () => {
  const { readFile } = await import("node:fs/promises");
  const { sources } = JSON.parse(
    await readFile(
      new URL("./fixtures/real-documents/manifest.json", import.meta.url),
      "utf8",
    ),
  );
  const documents = new Set();
  const sha256 = /^[a-f0-9]{64}$/u;
  assert.ok(sources.some((source) => source.package));
  assert.ok(sources.some((source) => source.repository));
  for (const source of sources) {
    assert.match(source.sha256, sha256);
    if (source.repository) assert.match(source.commit, /^[a-f0-9]{40}$/u);
    else assert.match(source.version, /^\d+\.\d+\.\d+$/u);
    assert.ok(source.files.length);
    assert.equal(
      new Set(source.files.map((file) => file.path)).size,
      source.files.length,
    );
    for (const file of source.files) {
      assert.deepEqual(Object.keys(file).sort(), ["path", "sha256"]);
      assert.match(file.sha256, sha256);
      assert.ok(!documents.has(file.sha256));
      documents.add(file.sha256);
    }
  }
  assert.ok(documents.size >= 5000);
});

test("corrupt cached and downloaded source bytes cannot reach the formatter", async (t) => {
  const { mkdtempSync, writeFileSync, rmSync, readFileSync } =
    await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { archiveBytes } = await import("../scripts/real-documents.mjs");
  const cache = mkdtempSync(join(tmpdir(), "markdown-quality-corpus-"));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  // SHA-256("abc")
  const source = {
    package: "test",
    version: "1.0.0",
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  const corrupted = async () => new Response("abd");
  await assert.rejects(archiveBytes(source, cache, corrupted), /digest/u);
  const bytes = await archiveBytes(source, cache, async (url) => {
    assert.equal(url, "https://registry.npmjs.org/test/-/test-1.0.0.tgz");
    return new Response("abc");
  });
  assert.equal(bytes.toString(), "abc");
  const file = join(cache, source.sha256 + ".tgz");
  assert.deepEqual(readFileSync(file), bytes);
  writeFileSync(file, "bad");
  await assert.rejects(
    archiveBytes(source, cache, () => assert.fail("Unexpected retry")),
    /digest/u,
  );
});

test("only aggregate totals leave the sealed partition, including on failure", async () => {
  const { recordObservation, summarize } =
    await import("../scripts/real-documents.mjs");
  const observed = {
    page: "changed",
    damagedFormulas: 2,
    errors: 1,
    wholeHold: true,
    repeat: true,
    events: [
      { kind: "candidateSplit", offset: 111, paragraph: 555 },
      { kind: "snapperJoin", offset: 222, paragraph: 123 },
    ],
  };
  const item = { path: "two.md", sha256: "hidden-identifier" };
  const hidden = await recordObservation(item, async () => observed);
  const failed = await recordObservation(item, async () => {
    throw new Error("private message");
  });
  const visible = await recordObservation(
    { path: "one.md", sha256: "visible" },
    async () => observed,
  );
  const report = summarize([hidden, failed, visible], {
    differences: [],
    sample: [],
  });
  assert.equal(report.heldBack.documents, 2);
  assert.equal(report.heldBack.snapperJoin, 1);
  assert.equal(report.heldBack.incomplete, 1);
  assert.equal(report.open.documents, 1);
  assert.equal(report.open.changed, 1);
  assert.equal(report.open.damagedFormulas, 2);
  assert.equal(report.open.wholeHold, 1);
  assert.equal(report.open.repeat, 1);
  assert.equal(report.open.errors, 1);
  assert.equal(report.sample.length, 1);
  assert.equal(report.differences.length, 1);
  assert.equal(report.differences[0].id, "visible");
  assert.equal(report.passed, false);
  assert.doesNotMatch(
    JSON.stringify([hidden, failed, report]),
    /hidden-identifier|two\.md|private message/u,
  );
  assert.ok(!("events" in hidden));
});

test("invisible comments cannot hide an authored sentence break", async () => {
  assert.deepEqual(
    compareBreaks("Stop!\nNext.", "Stop!\nNext.", "Stop! Next."),
    [{ kind: "authoredRemoval", offset: 5 }],
  );
  const result = await observeDocument("Stop!<!--x-->\nNext.\n");
  assert.deepEqual(result.events, []);
  assert.equal(result.errors, 0);
  assert.equal(result.page, "same");
});

test("the reference splits inside paired Czech speech but keeps equivalent high quotes together", async () => {
  for (const [open, close, inside] of [
    ["„", "“", true],
    ["„", "”", true],
    ["“", "”", false],
    ['"', '"', false],
  ]) {
    const text = "She said " + open + "One. Two." + close + " Then left.\n";
    const result = await observeDocument(text);
    assert.equal(result.page, "same");
    assert.equal(result.repeat, false);
    assert.equal(result.errors, 0);
    assert.equal(result.refusal, undefined);
    assert.equal(result.referenceRefusal, undefined);
    assert.deepEqual(
      result.events.filter((event) => event.kind === "snapperSplit"),
      inside
        ? [
            {
              paragraph: 0,
              kind: "snapperSplit",
              offset: text.indexOf(" Two."),
            },
          ]
        : [],
    );
  }
});

test("one reason covers the lines that another tool reads on their own, and no others", async () => {
  const { observeDocument, recordObservation, summarize } =
    await import("../scripts/real-documents.mjs");
  const { events } = await observeDocument(
    "One\n{% include a.md %}\n[b]: c\ntwo\nthree\n\n:::note\nFour\n",
  );
  assert.deepEqual(
    events.map(({ kind, paragraph }) => [kind, paragraph]),
    [
      ["separateLine", 0],
      ["separateLine", 0],
      ["separateLine", 0],
      ["separateLine", 1],
    ],
  );
  const visible = await recordObservation(
    { path: "one.md", sha256: "id" },
    async () => ({ events }),
  );
  const accepted = { differences: [], sample: [], separateLine: "A reason." };
  assert.equal(summarize([visible], accepted).unaccepted, 0);
  delete accepted.separateLine;
  assert.equal(summarize([visible], accepted).unaccepted, 4);
});

test("an accepted reason belongs only to its own occurrence and its observed kind", async () => {
  const { recordObservation, summarize } =
    await import("../scripts/real-documents.mjs");
  const events = [
    { kind: "snapperJoin", paragraph: 1, offset: 8 },
    { kind: "snapperJoin", paragraph: 2, offset: 8 },
  ];
  const visible = await recordObservation(
    { path: "one.md", sha256: "id" },
    async () => ({ events }),
  );
  const accepted = {
    differences: [{ id: "id", ...events[0], reason: "One badge per line." }],
    sample: [],
  };
  const report = summarize([visible], accepted);
  assert.equal(report.unaccepted, 1);
  assert.equal(report.differences[1].reason, undefined);
  assert.equal(report.passed, false);
  accepted.differences[0].kind = "snapperSplit";
  assert.equal(summarize([visible], accepted).unaccepted, 2);
});
