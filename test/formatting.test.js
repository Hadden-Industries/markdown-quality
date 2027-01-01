// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { digest, OperationError } from "../src/contracts.js";
import { parse } from "../src/analysis.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { defaultAnalyzerLimits } from "../src/analyzer-limits.js";
import { fileURLToPath } from "node:url";
import { comparePages } from "../scripts/real-documents.mjs";
import { firstHarm } from "../scripts/search-pages.mjs";
import { formatDocument, prepareFormattedDocument } from "../src/formatting.js";
import { packageConfigurationDefaults } from "../src/preset.js";
import { processLogicalDocument } from "../src/quality.js";
import { auditSentenceLayout } from "../src/sentence-layout.js";
import {
  damagedBoxes,
  damagedCommands,
  damagedFormulas,
  showsSamePage,
} from "./page-check.js";
import {
  bindSentenceCheck,
  matchesSentenceCheck,
} from "../src/sentence-checks.js";
import { replaceFirst } from "./helpers.js";

const tool = {
  identity: {
    backend: "first-party",
    target: "node",
    version: "5.0.0",
    sourceSha256: "1".repeat(64),
    sentencePolicySha256: "3".repeat(64),
  },
};
const clean = { wouldReformat: false, diagnostics: [] };

for (const [input, expected] of [
  ["- One\n\n  More text.\n- Two\n", "- One\n\n  More text.\n\n- Two\n"],
  ["Choose one **_or_** the other.\n", "Choose one **_or_** the other.\n"],
  ["__*or*__ and ***more***\n", "**_or_** and ***more***\n"],
  ...[
    "- more text",
    "+ more text",
    "* more text",
    "# Heading",
    "=",
    "-",
    "===",
    "---",
    "~~~sh",
    "\x60\x60\x60js",
  ].map((marker) => [
    "Some text\n        " + marker + "\n",
    "Some text " + marker + "\n",
  ]),
  // Four columns keep a line that could start a block inside its paragraph.
  ["Stop.\n        - more text\n", "Stop.\n    - more text\n"],
  ["> a\n    - b\n", "> a\n>     - b\n"],
  ["- a\n===\n", "- a ===\n"],
  ["one\n    > two\n", "one > two\n"],
  ["- [ ] Stop.\n        - more\n", "- [ ] Stop.\n          - more\n"],
]) {
  test("safe layout avoids holding " + JSON.stringify(input), async () => {
    const config = {
      layout: { endOfLine: "lf", tabWidth: 2 },
      analyzerLimits: defaultAnalyzerLimits,
    };
    const engine = createSentenceRuntime(resolveEngineTool(), config);
    const format = (text) =>
      prepareFormattedDocument(
        text,
        { config },
        { admitsPrecheck: () => false, format: engine.format },
      );
    const first = await format(input);
    assert.equal(first.held, undefined);
    assert.equal(first.output, expected);
    assert.equal(comparePages(input, expected), "same");
    const second = await format(first.output);
    assert.equal(second.held, undefined);
    assert.equal(second.output, expected);
  });
}

async function formatPublicly(input) {
  const report = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/example.md",
    mode: "format",
    content: Buffer.from(input),
  });
  assert.deepEqual(report.errors, []);
  return {
    output: Buffer.from(report.document.contentBase64, "base64").toString(),
    diagnostics: report.diagnostics,
    held: report.diagnostics.filter((d) => d.rule === "held"),
  };
}

test("formatting stops where raw HTML leaves a literal, a tag or a comment open", async () => {
  for (const input of [
    // Each opening is unfinished, so a browser reads on into the next block.
    "> <!DOCTYPE html\n\nUse <code>first\nsecond</code> here.\n",
    "> <![CDATA[ x\n\nUse <code>first\nsecond</code> here.\n",
    '> <div title="x\n\n[l](u) <code>first\nsecond</code> here.\n',
    // The attribute takes the end tag as its value, so the element stays open.
    "<pre><a title= </pre>\n\nfirst\nsecond\n",
    // A browser opens the element again in every paragraph that follows.
    "Use <code> here.\n\nfirst\nsecond\n",
    "Use <code/> here.\n\nfirst\nsecond\n",
    "<code>\n\n#   Name\n\n</code>\n",
    // GitHub filters the outer tag, and the inner one then opens an element.
    "<script><pre></script>\n\nfirst\nsecond\n",
    "<svg><foreignObject><textarea/>\n\nfirst\nsecond\n\n</foreignObject></svg>\n",
    "<plaintext>\n\nfirst\nsecond\n",
    '<div style="white-space: pre">\n\nfirst\nsecond\n\n</div>\n',
    // Footnotes follow the body, however early their definitions stand.
    "[^1]: first\n    second\n\nUse[^1] <pre> here.\n",
    "- [^1]: first\n      second\n\nUse[^1] <pre> here.\n",
  ]) {
    const { output, held } = await formatPublicly(input);
    assert.equal(output, input);
    assert.ok(held.length >= 1, input);
    assert.ok(held.every(({ severity }) => severity === "info"));
  }
});

test("formatting goes on where raw HTML leaves nothing open", async () => {
  for (const [input, expected] of [
    [
      "Use <code>first\nsecond</code> now. Then stop.\n",
      "Use <code>first\nsecond</code> now.\nThen stop.\n",
    ],
    [
      '<div title="a > b">\n\nfirst\nsecond\n',
      '<div title="a > b">\n\nfirst second\n',
    ],
    [
      "<pre>\na  b\n</pre>\n\nfirst\nsecond\n",
      "<pre>\na  b\n</pre>\n\nfirst second\n",
    ],
    ["Press <kbd>A\nB</kbd> now.\n", "Press <kbd>A B</kbd> now.\n"],
    // Code that shows a tag opens nothing.
    [
      "Use \x60<pre>\x60 here.\n\nfirst\nsecond\n",
      "Use \x60<pre>\x60 here.\n\nfirst second\n",
    ],
  ]) {
    const { output, held } = await formatPublicly(input);
    assert.equal(output, expected);
    assert.deepEqual(held, []);
  }
});

test("an authored line break stays after a sentence stop, whatever stands between them", async () => {
  const stops = [
    ..."!?．․﹒。！？｡؟։।॥‼⁇⁈⁉﹗﹖…",
    ".",
    "?!",
    "\\.",
    "&period;",
    "&#33;",
  ];
  const wrappers = [
    ["", ""],
    ["“", "”"],
    ["(", ")"],
    ["*", "*"],
    ["<em>", "</em>"],
    ["[", "](https://example.com/)"],
    ["", " <!-- note -->"],
    ["", '<a id="end"></a>'],
    ["", "[^1]"],
    ["", "&#32;"],
    ["“*", "*”[^1]<!-- note -->"],
  ];
  for (const follower of ["and came back.", "5 more came.", "† so."]) {
    const paragraphs = stops.flatMap((stop) =>
      wrappers.map(
        ([open, close]) => `He ${open}left${stop}${close}\n${follower}\n\n`,
      ),
    );
    const input = paragraphs.join("") + "[^1]: Note.\n";
    const { output, held } = await formatPublicly(input);
    assert.equal(output, input);
    assert.deepEqual(held, []);
  }
  for (const input of [
    // Closing marks can also have a line of their own.
    "He said “left.\n”\nand came back.\n",
    "Use \x60left.\x60\nand on.\n",
    "Use <code>left.</code>\nand on.\n",
    "“Wait...”\nand on.\n",
    "Wait...&nbsp;\nand on.\n",
    "He left.\u200b\nand came back.\n",
    "**He *left.*\nand came back.**\n",
    // A formula ends there too.
    "Use $x + y.\nz$ now.\n",
    "Use $(a!)\nx + y$ now.\n",
  ])
    assert.equal((await formatPublicly(input)).output, input);
});

test("a wrapped line joins where no sentence stops before the break", async () => {
  for (const input of [
    // Three periods can continue with a lowercase letter.
    "Wait...\nwhat happens next is unclear.\n",
    "**Wait...\nwhat happens** next.\n",
    "The setting is **off by\ndefault** here.\n",
    "He left “today”\nand came back.\n",
    "He left[^1]\nand came back.\n\n[^1]: Note.\n",
    "Use \x60a.b\x60\nnow.\n",
    "See [the guide](https://example.com/)\nnow.\n",
    "Use $x +\ny$ now.\n",
    // A number alone on its line gets no backslash.
    "The secret number is\n38.\n",
  ])
    assert.equal(
      (await formatPublicly(input)).output,
      replaceFirst(input, "\n", " "),
    );
});

test("a formula stays as written when Markdown reaches into it", async () => {
  const formulas = [
    // Markdown reads the text between the underscores as emphasis.
    "Let $\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$ be given.",
    "**Let $\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$ be given.**",
    "[Let $\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$](https://example.com/)",
    "Use $\\{a\\}_{i}  +\n\\{b\\}_{i}$ and *this*. Then _that_. More.",
    // The formula continues past a line break, whatever stands next to it.
    "Let $a +\n\u00a0_u_ b$ be given.",
    "Let $a!\n_u_ b$ be given.",
    "Let $a\u3002\u3000\n_u_ b$ be given.",
    "Let $a\\\n_u_ b$ be given.",
    "Let $a  \n_u_ b$ be given.",
    // It reads a link, and its destination would get an escape.
    "See $[u^k](\\sigma_f\\sigma_g)$ here.",
    // It reads a heading, a list or a quote inside a display formula.
    "$$\na\n=\nb\n$$",
    "$$\na\n---\nb\n$$",
    "$$\n1. & a\n4. & b\n$$",
    "The sum is\n$$\na\n- b\n+ c\n$$",
    "$$\na\n> b\n$$",
    "$$\na\n>\nb\n=\nc\n$$",
    // An even run of backslashes escapes no dollar.
    "$$\n\\{a\\}_{i} + \\{b\\}_{j}\\\\$$",
    // The first dollar behind a backslash is literal, and the next two are not.
    "$$x\\$$$\n$$y\\\\$$\n$$\na\n=\n\\{b\\}_{i} + \\{c\\}_{j}\n$$",
    // The lines of a display formula stay apart from the text around them.
    "The sum is\n$$\na\n$$\nand more.",
    "The sum is\n$$a + b$$\nand more.",
    "$$a$$\n$$b$$",
  ];
  const indent = (text, by) => text.replaceAll("\n", "\n" + by);
  for (const formula of formulas) {
    const input = formula + "\n";
    assert.equal((await formatPublicly(input)).output, input);
    const lines = await formatPublicly(input.replaceAll("\n", "\r\n"));
    assert.equal(lines.output.replaceAll("\r\n", "\n"), input);
    for (const nested of [
      "- " + indent(formula, "  ") + "\n",
      "- [ ] " + indent(formula, "  ") + "\n",
      "> " + indent(formula, "> ") + "\n",
      "> 1. " + indent(formula, ">    ") + "\n",
      "Use[^1] it.\n\n[^1]: " + indent(formula, "    ") + "\n",
    ]) {
      const { output } = await formatPublicly(nested);
      assert.deepEqual(damagedFormulas(nested, output), [], nested);
      assert.equal((await formatPublicly(output)).output, output);
    }
  }
});

test("the boxes and tabs of other tools stay as written", async () => {
  const indent = (text, by) => text.replaceAll(/\n(?=.)/gu, "\n" + by);
  for (const box of [
    '!!! note "One. Two"\n    Three *four*. Five\n    six.\n\n    Seven. Eight.',
    "???+ warning\n\n    - One. Two\n      three.\n\n    ```js\n    a\n    ```",
    '??? "One. Two"\n    Three. Four.',
    '=== "C++"\n    ```cpp\n    a\n\n    b\n    ```\n\n=== "Python"\n    One. Two.',
    "::: a.b\n    options:\n      c: One. Two.",
  ]) {
    const text = "One. Two.\n\n" + box + "\n\nThree. Four.\n";
    const { output } = await formatPublicly(text);
    assert.equal(output, "One.\nTwo.\n\n" + box + "\n\nThree.\nFour.\n");
    assert.equal((await formatPublicly(output)).output, output);
    for (const nested of [
      "- One. Two.\n\n  " + indent(box, "  ") + "\n",
      "1.  " + indent(box, "    ") + "\n",
      "> " + indent(box.replaceAll("\n\n", "\n>\n"), "> ") + "\n",
      text.replaceAll("\n", "\r\n"),
    ]) {
      const result = (await formatPublicly(nested)).output;
      assert.deepEqual(damagedBoxes(nested, result), [], nested);
      assert.equal((await formatPublicly(result)).output, result);
    }
  }
});

test("a line of colons stays alone, and the text next to it is formatted", async () => {
  for (const [input, expected, blocks = 0] of [
    [
      ":::note[One. Two]\nThree. Four\nfive.\n:::\n",
      ":::note[One. Two]\nThree.\nFour five.\n:::\n",
    ],
    [
      "One\ntwo\n::: tip Three. Four\n*Five\nsix.*\n:::\nSeven. Eight.\n",
      "One two\n::: tip Three. Four\n*Five six.*\n:::\nSeven.\nEight.\n",
    ],
    // The title keeps every space.
    [
      ":::note[My  title]\nThree. Four.\n:::\n",
      ":::note[My  title]\nThree. Four.\n:::\n",
      1,
    ],
    // The styled text reaches across the end of the box.
    [
      ":::\nOne **two\n:::\nthree** four.\n",
      ":::\nOne **two\n:::\nthree** four.\n",
    ],
  ])
    for (const eol of ["\n", "\r\n"]) {
      const { output, held } = await formatPublicly(
        input.replaceAll("\n", eol),
      );
      assert.equal(output, expected);
      assert.equal(held.length, blocks);
      assert.equal((await formatPublicly(output)).output, output);
    }
});

test("a line with only template commands stays apart", async () => {
  for (const [input, expected] of [
    // The included text can define links, and so can the lines below it.
    [
      'One\ntwo\n{% include a.md %}\n{{ b }}\n[c d]: https://e.f/\n[g]: h "I. J"\nthree\nfour.\n',
      'One two\n{% include a.md %}\n{{ b }}\n[c d]: https://e.f/\n[g]: h "I. J"\nthree four.\n',
    ],
    [
      "[a]: {{ site.url }}/b\n[c]: {{ site.url }}/d\n",
      "[a]: {{ site.url }}/b\n[c]: {{ site.url }}/d\n",
    ],
    [
      "{%- if a -%}\nOne. *Two\nthree.*\n{%- endif -%}\n",
      "{%- if a -%}\nOne.\n*Two three.*\n{%- endif -%}\n",
    ],
    [
      'One\n{% include a b="C. D" %}\ntwo\n{{< e "F. G" >}}\nthree\n',
      'One\n{% include a b="C. D" %}\ntwo\n{{< e "F. G" >}}\nthree\n',
    ],
    [
      "One\n{% comment %}<!-- a > b -->{% endcomment %}\ntwo\n{# c #}\nthree\n",
      "One\n{% comment %}<!-- a > b -->{% endcomment %}\ntwo\n{# c #}\nthree\n",
    ],
    // An attribute line belongs to the block that it touches.
    [
      "# One\n{:.a}\n\nTwo\nthree\n{: #b}\n\n{:.c}\n## Four\n",
      "# One\n{:.a}\n\nTwo three\n{: #b}\n\n{:.c}\n## Four\n",
    ],
  ])
    for (const eol of ["\n", "\r\n"]) {
      const { output, held } = await formatPublicly(
        input.replaceAll("\n", eol),
      );
      assert.equal(output, expected);
      assert.deepEqual(held, []);
      assert.equal((await formatPublicly(output)).output, output);
    }
});

test("no character of a template command changes", async () => {
  const around = (block) => "One. Two.\n\n" + block + "\n\nThree. Four.\n";
  for (const block of [
    // A string can hold several spaces, line breaks, blank lines and Markdown.
    '{% if page.title == "A  B" %}\n[id]: https://example.com/\n{% endif %}',
    '{% assign text = "\n# __*hello*__\n" %}',
    'One\n{% include a\n  b="C. D" %}\ntwo',
    '{% include a.md\nb="One. Two\nthree"\n\nc="_four_\n- five" %}',
    "{{ a\n\n  | b }}\nOne. Two.",
    "{# One. Two\n\n* three #}",
    // These commands show the text between them as code.
    "{% highlight js %}\none. Two\n  three\n\n# _four_\n{% endhighlight %}",
    "{{< highlight go >}}\none. Two\n\n  three\n{{< /highlight >}}",
    "{{% highlight go %}}\none. Two\nthree\n{{% /highlight %}}",
    "{% highlight a %} _b_ {% endhighlight %}",
    // No Markdown code or tag limits a command.
    '\x60{{ a | default: "\x60__b__\x60" }}\x60',
    "Use \x60{{\x60 here.\nOne. Two.\n\nUse \x60}}\x60 there. Three.",
    "{% highlight markdown %}\n# __a__\n~~~text\n{% endhighlight %}\n~~~",
    // Jinja and Hugo skip a closer in quotation marks, and Hugo one in backticks.
    '{{ "one\n}}\n- two" }}',
    "{{ \x60one\n}}\n- two\x60 }}",
    "{{/* one }}\n- two */}}",
    // A backslash has no meaning in backticks.
    '{{< a b=\x60C:\\\x60 c=\x60{{d}}\x60\n\n  e="__f__" >}}',
    // An apostrophe is no quotation mark for Hugo.
    "{{< a\n\ndon't \x60{{ b }}\x60\n- c >}}",
    "{{ a\n\ndon't \x60{{ b }}\x60\n- c }}",
    // An example of an opener hides no command behind it.
    "Use \x60{{ '\x60 here.\n\n{{< a b=\x60c {{d}}\n- __e__\x60 >}}",
    "Use \x60{{<\x60 here.\n\n{{< a b=\x60c {{d}}\n- __e__\x60 >}}",
    "Use \x60{{ '\x60 and {{< a b=\x60c {{d}}\n- __e__\x60 >}}",
    // Only Jinja reads a comment here, so the assignment of Liquid counts, too.
    'Use \x60{#\x60 here.\n\n{% assign a = "#}\n- __b__" %}',
    // The printer would write the fence in another way.
    "~~~markdown\n{{ a\n  | b }}\n__c__\n~~~",
    '{% assign a =\n"b" %}\n{% assign c = "\n:::note\n- One\n:::" %}',
  ])
    for (const eol of ["\n", "\r\n"]) {
      const { output, held } = await formatPublicly(
        around(block).replaceAll("\n", eol),
      );
      assert.equal(output, "One.\nTwo.\n\n" + block + "\n\nThree.\nFour.\n");
      assert.equal(held.length, 1);
      assert.equal((await formatPublicly(output)).output, output);
    }
  // Without an end there is no command.
  const open = "{% highlight a\n\nOne. Two.\n";
  const { output, held } = await formatPublicly(open);
  assert.equal(output, "{% highlight a\n\nOne.\nTwo.\n");
  assert.deepEqual(held, []);
});

test("the independent check sees each change inside a template command", () => {
  for (const [before, after] of [
    ['{% a "b  c" %}\n', '{% a "b c" %}\n'],
    ['{% a "b\nc" %}\n', '{% a "b c" %}\n'],
    ['{% a "\n\n_b_" %}\n', '{% a "\n\n*b*" %}\n'],
    ["{{ a\n\n- b }}\n", "{{ a\n\n* b }}\n"],
    [
      "{% highlight a %}\nb\nc\n{% endhighlight %}\n",
      "{% highlight a %}\nb c\n{% endhighlight %}\n",
    ],
  ]) {
    assert.notDeepEqual(damagedCommands(before, after), [], before);
    assert.deepEqual(damagedCommands(before, before), []);
  }
});

test("a block stays as written together with the definition it refers to", async () => {
  for (const text of [
    "First. [^1] below.\n\n[^1]: <code>\n",
    "**Done.[^1]\nNext.**\n\n[^1]: <code>\n",
    "First. [a] below.\n\n<code>\n\n[a]: https://b.c/\n",
    // The first note stays because of the second, and the paragraph with it.
    "First. [^1] below.\n\n[^1]: See[^2]. Next.\n\n[^2]: <code>\n",
  ]) {
    const input = "One. Two.\n\n" + text;
    const { output, held } = await formatPublicly(input);
    assert.equal(output, "One.\nTwo.\n\n" + text);
    assert.ok(held.length);
    const report = await processLogicalDocument({
      root: fileURLToPath(new URL("../", import.meta.url)),
      path: "docs/example.md",
      mode: "format",
      content: Buffer.from(input),
    });
    assert.deepEqual(
      report.diagnostics.filter(
        ({ severity, source }) =>
          severity === "error" && ["sentence", "formatter"].includes(source),
      ),
      [],
    );
  }
});

test("a new fence ends no command in a kept block", async () => {
  const text = "\x60{{\x60\n\n{{ a\nb }}\n\n~~~ {{ c }}\nd\n~~~\n";
  assert.equal((await formatPublicly(text)).output, text);
});

test("very many commands in one listing need no further reading each", async () => {
  const text =
    "\x60\x60\x60liquid\n" +
    "{{ a\n  | b }}\n".repeat(60_000) +
    "\x60\x60\x60\n";
  assert.equal((await formatPublicly(text)).output, text);
});

test("a character reference never becomes a template command", async () => {
  for (const text of [
    "[a](https://b.c/&#123;&#123;d&#125;&#125;)\n",
    '[a](https://b.c/ "&#123;&#123; d &#125;&#125;")\n',
    '![a](https://b.c/ "&#123;% d %&#125;")\n',
    '[a](https://b.c/ "\\{\\{ d \\}\\}")\n',
    '[a]: https://b.c/ "&lbrace;&lbrace; d &rbrace;&rbrace;"\n\nSee [a].\n',
    '{{ a }}\n\n[b](https://c.d/ "&#123;&#123; e &#125;&#125;")\n',
  ])
    assert.equal((await formatPublicly(text)).output, text);
});

test("the front matter starts no command", async () => {
  const text =
    '---\ntitle: "Use {{ here"\n---\n\nA: {% assign b = "}}  c" %}{{ b }}\n';
  assert.equal((await formatPublicly(text)).output, text);
});

test("an attribute can hold a brace in quotation marks", async () => {
  const text = 'One\n{: title="{"}\n';
  const { output, held } = await formatPublicly(text);
  assert.equal(output, text);
  assert.deepEqual(held, []);
});

test("an attribute line with a command inside stays next to its block", async () => {
  for (const text of [
    '{: a="{{ b }}"}\n- c {{ d\n  | e }} f.\n',
    '- a {{ b\n  | c }} d.\n{: e="{{ f }}"}\n',
    '{{ a\nb }}\n{: c="{{ d }}"}\n- e\n- f\n',
    '{: a="{{ b }}"}\n# c\n',
    "a\n{: .{{ b }} }\n",
    "{: #{{ a }}}\n- b {{ c\n}}\n",
    // The list can go on in the next line, and only CR and LF end a line.
    '# a\n{: .b\n   c="__d__"}\n',
    '{: .a\n   b="__c__"}\n- d\n',
    '# a\n{: .b\n   c="{{ d }} __e__"}\n',
    '# a\n{: b="c\u2028d"}\n',
  ])
    assert.equal((await formatPublicly(text)).output, text);
});

test("an attribute list with several lines keeps its characters", async () => {
  for (const text of [
    '> A\n> {: a="b"\n> c="__d__"}\n',
    "A\n{: a='b'\n\nc='__d__'}\n",
  ])
    assert.equal((await formatPublicly(text)).output, text);
});

test("an attribute line that stays keeps the block right below it", async () => {
  for (const text of [
    '{: title="[^1]"}\n# Heading\n\n[^1]: <code>\n',
    "One[^1]\n{:.a}\n# Two\n\n[^1]: <code>\n",
  ])
    assert.equal((await formatPublicly(text)).output, text);
});

test("many blocks that stay as written do not use up the limit for findings", async () => {
  for (const [text, last] of [
    ["See [^1].\n\nOK.\n\n".repeat(1000) + "[^1]: <code>\n", 4001],
    [":::note[a  b]\nc.\n:::\n\n".repeat(1001), 4003],
    ["{% a\nb %}\n\nc\n\n".repeat(1001), 5002],
    ['!!! a "b"\n    c\n\nd\n\n'.repeat(1001), 5002],
    ["$$\na\n- b\n$$\n\nc\n\n".repeat(1001), 7004],
  ]) {
    const { output, held } = await formatPublicly(text);
    assert.equal(output, text.trimEnd() + "\n");
    assert.equal(held.length, 100);
    assert.match(held.at(-1).message, /^Kept \d+ more places in lines /u);
    assert.ok(held.at(-1).message.includes(`–${last} as written.`));
  }
});

test("a definition below a command stays as written unless one line completes it", async () => {
  // The site of such a file has to switch this rule off.
  const lint = { "markdown/no-missing-label-refs": "off" };
  const config = {
    ...packageConfigurationDefaults,
    lint: { ...packageConfigurationDefaults.lint, ...lint },
    analyzerLimits: defaultAnalyzerLimits,
  };
  const runtime = createSentenceRuntime(resolveEngineTool(), config);
  const engine = {
    admitsPrecheck: () => false,
    format: (...args) => runtime.format(...args),
  };
  for (const block of [
    '{% a %}\n[b]:\nc "D\nE"\nNext\nline.',
    "{% a %}\n[b]:\n<c  d>\nNext\nline.",
    '{% a %}\n[b]: c\n"D"\nNext\nline.',
    '{% a %}\n[b]: c "D\nE"\nNext\nline.',
    "{% a %}\n[b]: <c  d>\nNext\nline.",
  ]) {
    const { output } = await prepareFormattedDocument(
      "One. Two.\n\n" + block + "\n",
      { config },
      engine,
    );
    assert.deepEqual(
      damagedCommands(block + "\n", output.slice("One.\nTwo.\n\n".length)),
      [],
      block,
    );
    assert.ok(output.startsWith("One.\nTwo.\n\n"));
  }
});

test("raw HTML with a hidden end or a hidden style stops formatting", async () => {
  for (const block of [
    "<pre><svg><![CDATA[> </svg></pre>]]></svg>\n\n**first\nsecond**\n\n</pre>",
    '<div style="white\\2d space:pre">\n\n**first\nsecond**\n\n</div>',
  ]) {
    const { output, held } = await formatPublicly(
      "One. Two.\n\n" + block + "\n",
    );
    assert.equal(output, "One.\nTwo.\n\n" + block + "\n");
    assert.equal(held.length, 1);
    const joined = block.replace("first\nsecond", "first second");
    assert.equal(showsSamePage(block, joined), false);
  }
});

test("unfinished HTML at the end of a list leaves no error behind", async () => {
  for (const eol of ["\n", "\r\n"]) {
    const input = "- <?x<a>\n> One. Two.\n";
    const { output, held } = await formatPublicly(input.replaceAll("\n", eol));
    assert.equal(output.replaceAll("\r\n", "\n"), input);
    assert.equal(held.length, 1);
  }
  assert.equal(await firstHarm("- <?x<a>\n> One. Two.\n"), undefined);
});

test("format and check agree about a command next to a comment with several lines", async () => {
  const start = "- One\n  two\n  {% comment %}<!-- a > b\n  c -->{%";
  const end = "endcomment %}\n  three\n  four\n";
  const input = start + " " + end;
  const output = input
    .replace("One\n  two", "One two")
    .replace("three\n  four", "three four");
  assert.equal((await formatPublicly(input)).output, output);
  // The line break inside the last command keeps the whole list.
  const kept = start + "\n  " + end;
  for (const text of [output, kept]) {
    assert.equal((await formatPublicly(text)).output, text);
    assert.deepEqual(auditSentenceLayout(text, parse(text)), []);
  }
});

test("a line of another tool stays outside the list or quote above it", async () => {
  for (const [input, expected] of [
    [
      "1. One\n   two\n{% data a %}\n{% data b %}\n1. Three. Four\n",
      "1. One two\n{% data a %}\n{% data b %}\n2. Three.\n   Four\n",
    ],
    ["* a\n  * b\n{% endif %}\n", "- a\n  - b\n{% endif %}\n"],
    ["1. a\n  {{ b }}\nc\n", "1. a\n{{ b }}\n   c\n"],
    ["- [ ] a\n{{ b }}\nc\n", "- [ ] a\n{{ b }}\n      c\n"],
    ["a\n   {{ b }}\n", "a\n{{ b }}\n"],
    [">a\n{{ b }}\n", "> a\n{{ b }}\n"],
    ["Use[^1] it.\n\n[^1]: a\n{{ b }}\n", "Use[^1] it.\n\n[^1]: a\n{{ b }}\n"],
    [":::tip\n\n* One\n  two\n:::\n", ":::tip\n\n- One two\n:::\n"],
    // An indented line belongs to the item.
    ["*   a\n    {{ b }}\n", "- a\n  {{ b }}\n"],
    [
      "1. a\n\n   :::tip\n   One\n   two\n   :::\n",
      "1. a\n\n   :::tip\n   One two\n   :::\n",
    ],
  ]) {
    // A short footnote would move to the line of its label.
    const { output, held } = await formatPublicly(input);
    assert.equal(output, expected);
    assert.deepEqual(held, []);
    assert.equal((await formatPublicly(output)).output, output);
    const lines = await formatPublicly(input.replaceAll("\n", "\r\n"));
    assert.equal(lines.output, expected);
  }
});

test("a block stays as written where Markdown reaches into a line of another tool", async () => {
  for (const block of [
    "|a|\n|-|\n|b|\n:::",
    "|a|\n|-|\n{% if b %}\n|c|\n{% endif %}",
    "{% if a %}\n---",
    "- [ ]\n{% if a %}\n- b",
    "- [ ]\n  {{ a }}",
    "- a\n:::\n    b",
    "|a|\n|-|\n::: b\n    c",
    '{% assign a = "_b_" %}\nOne. Two.',
    "One. Use {% link _a_.md %} here.",
    "- One. Two.\n  {{ _a_ }}",
    '|a|\n|-|\n!!! note "One"\n\n    Two.',
  ]) {
    const input = "One. Two.\n\n" + block + "\n\nThree. Four.\n";
    const { output, held } = await formatPublicly(input);
    assert.equal(output, "One.\nTwo.\n\n" + block + "\n\nThree.\nFour.\n");
    assert.equal(held.length, 1);
    assert.equal((await formatPublicly(output)).output, output);
  }
});

test("a paragraph that stays as written keeps its attribute line below a heading", async () => {
  const input = 'One\n===\n{:.a}\n{% b "_c_" %}\n\nTwo\nthree\n';
  for (const eol of ["\n", "\r\n"]) {
    const { output, held } = await formatPublicly(input.replaceAll("\n", eol));
    assert.equal(output, '# One\n{:.a}\n{% b "_c_" %}\n\nTwo three\n');
    assert.equal(held.length, 1);
    assert.equal((await formatPublicly(output)).output, output);
  }
});

test("text that only resembles a template command is formatted as before", async () => {
  for (const [input, expected] of [
    [
      "Use {{ a }}\nand {% b %} here. Two.\n",
      "Use {{ a }} and {% b %} here.\nTwo.\n",
    ],
    ["One\n{{ a }} two\nthree\n", "One {{ a }} two three\n"],
    ["One\n{{ a\ntwo\n{ % b % }\nthree\n", "One {{ a two { % b % } three\n"],
    ["One\n{a: b}\n{}\ntwo\n", "One {a: b} {} two\n"],
    // This command belongs to the tag, which can stand anywhere in the text.
    ['One\n<br title="{{ a }}">\ntwo\n', 'One <br title="{{ a }}"> two\n'],
    [
      "One\n[a]: b\ntwo\n\n[a]: https://c.d/\n",
      "One [a]: b two\n\n[a]: https://c.d/\n",
    ],
  ]) {
    const { output, held } = await formatPublicly(input);
    assert.equal(output, expected);
    assert.deepEqual(held, []);
  }
});

test("a sentence break cannot turn the rest of a line into a tab", async () => {
  const { output, held } = await formatPublicly(
    'One. Two.\n\nStop. === "Tab"\n\nThree. Four.\n',
  );
  assert.equal(output, 'One.\nTwo.\n\nStop. === "Tab"\n\nThree.\nFour.\n');
  assert.equal(held.length, 1);
});

test("text that only resembles a box is formatted as before", async () => {
  for (const [input, expected] of [
    // Blank lines keep these markers apart, so the text between them is prose.
    [":::note\n\nOne. Two.\n\n:::\n", ":::note\n\nOne.\nTwo.\n\n:::\n"],
    ["!!! STOP !!! One. Two.\n", "!!!\nSTOP !!!\nOne.\nTwo.\n"],
    ["Use a:::b\nhere. Two.\n", "Use a:::b here.\nTwo.\n"],
    ["One\n===\n\nTwo. Three.\n", "# One\n\nTwo.\nThree.\n"],
    [
      "One. Two.\n\n```text\n!!! note\n    code\n```\n",
      "One.\nTwo.\n\n```text\n!!! note\n    code\n```\n",
    ],
    // A line below text cannot start a list so far to the right.
    ["One\n    - !!! note\n", "One - !!!\nnote\n"],
  ]) {
    const { output, held } = await formatPublicly(input);
    assert.equal(output, expected);
    assert.deepEqual(held, []);
  }
});

test("a heading or table with such a formula stays as written as a whole", async () => {
  for (const input of [
    "##   Let $\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$\n",
    "| a | $\\{a\\}_{k}$ and $\\{b\\}_{k}$ |\n| - | - |\n| long cell | $$x$$ |\n",
  ]) {
    const { output, held } = await formatPublicly(input);
    assert.equal(output, input);
    assert.equal(held.length, 1);
  }
});

test("text without such a formula is formatted as before", async () => {
  for (const [input, expected] of [
    [
      "$$\na\n=\nb\n$$\n\nAfter. More text.\n",
      "$$\na\n=\nb\n$$\n\nAfter.\nMore text.\n",
    ],
    // These dollars stand in different paragraphs and form no pair.
    [
      "Costs $$ here.\n\nOther text. More text.\n\nAnd $$ too.\n",
      "Costs $$ here.\n\nOther text.\nMore text.\n\nAnd $$ too.\n",
    ],
    ["Use $x$ and _this_. Then go.\n", "Use $x$ and *this*.\nThen go.\n"],
    // Underscores within a word start no emphasis.
    ["Use $a_i  + b_i$. Then go.\n", "Use $a_i  + b_i$.\nThen go.\n"],
    ["Pay $5 for _this_. Then go.\n", "Pay $5 for *this*.\nThen go.\n"],
    ["Use \x60$_a_$\x60. Then go.\n", "Use \x60$_a_$\x60.\nThen go.\n"],
    ["## Use $x$ and _this_\n", "## Use $x$ and *this*\n"],
    ["Price $$. Then go.\n", "Price $$.\nThen go.\n"],
  ])
    assert.equal((await formatPublicly(input)).output, expected);
});

test("a display formula can start behind a list marker or a task box", async () => {
  for (const start of ["- ", "-   ", "- [x] ", "- [x]   ", "- [ ]\n  "]) {
    const input = start + "$$\n# a\n$$\n";
    const { output, held } = await formatPublicly(input);
    assert.equal(output, input);
    assert.equal(held.length, 1);
  }
});

test("a sentence break never creates a display formula", async () => {
  // A split after the stop would put the first dollars at the start of a line.
  const input = "one\n- [ ] 9. $$ \x60y\nz\x60\n- [ ] one\n$$\n\none\n";
  const { output, held } = await formatPublicly(input);
  assert.equal(output, input.replace("one\n", "one\n\n"));
  assert.equal(held.length, 1);
  assert.equal((await formatPublicly(output)).output, output);
});

test("a table with HTML lines up by its source text", async () => {
  const input = [
    "| Key | Note |",
    "| - | -: |",
    "| <kbd>A</kbd> | one<br>two |",
    "| b | <!-- c --> \u6587 |",
    '| <img src="d.png" alt="e"> | `f` |',
    "",
  ];
  const expected = [
    "| Key                       |          Note |",
    "| ------------------------- | ------------: |",
    "| <kbd>A</kbd>              |    one<br>two |",
    "| b                         | <!-- c --> \u6587 |",
    '| <img src="d.png" alt="e"> |           `f` |',
    "",
  ];
  for (const eol of ["\n", "\r\n"]) {
    const { output, held } = await formatPublicly(input.join(eol));
    assert.equal(output, expected.join("\n"));
    assert.deepEqual(held, []);
  }
  assert.equal(
    (await formatPublicly(expected.join("\n"))).output,
    expected.join("\n"),
  );
});

test("inserting a blank line into a genuinely tight list still trips preservation", async () => {
  for (const [tight, end] of [
    ["- One\n- Two\n", 2],
    ["- One\n  - x\n\n  - y\n- Two\n", 5],
  ]) {
    const attack = await observeFormatting(tight, "identity", [
      "\n- Two",
      "\n\n- Two",
    ]);
    assert.equal(attack.result.output, tight);
    assert.deepEqual(attack.result.held, [{ start: 1, end }]);
  }
});

// The injected engine controls only sentence calls. Real Markdown layout and the
// preservation/convergence decisions are still exercised here.
async function observeFormatting(
  input,
  behavior = "identity",
  replacement = null,
  precheck = null,
) {
  const calls = [];
  const engine = {
    ...tool,
    async format(text) {
      calls.push("format");
      if (replacement) return text.replace(...replacement);
      if (behavior === "literal-mutation")
        return text.replace("first", "changed");
      return behavior === "sentence-layout"
        ? text.replace("Alpha. Beta.", "Alpha.\nBeta.")
        : text;
    },
    async checkGroup(texts) {
      calls.push("check");
      if (behavior === "failed-check")
        throw new OperationError("NATIVE_FAILURE", "Independent check failed.");
      const diagnostics =
        behavior === "finding"
          ? [
              {
                source: "sentence",
                rule: "fused",
                line: 1,
                column: 1,
                severity: "error",
                message: "Sentence layout: fused.",
              },
            ]
          : [];
      return texts.map(() => ({ wouldReformat: false, diagnostics }));
    },
    admitsPrecheck(text, check) {
      return matchesSentenceCheck(this, text, check);
    },
  };
  const context = { config: { layout: { endOfLine: "lf", tabWidth: 2 } } };
  try {
    const result = await (precheck ? prepareFormattedDocument : formatDocument)(
      input,
      context,
      engine,
      undefined,
      precheck,
    );
    return { calls, result };
  } catch (failure) {
    return { calls, error: { code: failure.code, message: failure.message } };
  }
}

test("check-first byte identity avoids formatting only for the exact admitted Snapper snapshot", async () => {
  const input = "# Stable\n\nAlpha.\n";
  const precheck = bindSentenceCheck(tool, input, clean);
  const stable = await observeFormatting(input, "identity", null, precheck);
  assert.equal(stable.result.output, input);
  assert.equal(stable.result.prechecked, true);
  assert.deepEqual(stable.calls, []);
  const opaque = 'Alpha <span title="two  spaces">Beta</span>.\n';
  const protectedInput = await observeFormatting(
    opaque,
    "identity",
    null,
    bindSentenceCheck(tool, opaque, clean),
  );
  assert.equal(protectedInput.result.output, opaque);
  assert.equal(protectedInput.result.prechecked, undefined);
  assert.deepEqual(protectedInput.calls, ["format"]);
  for (const changed of [
    { ...precheck, inputSha256: digest("Earlier.\n") },
    { ...precheck, report: { wouldReformat: true, diagnostics: [] } },
    { ...precheck, report: { wouldReformat: null, diagnostics: [] } },
  ]) {
    const fallback = await observeFormatting(input, "identity", null, changed);
    assert.equal(fallback.result.prechecked, undefined);
    assert.deepEqual(fallback.calls, ["format"]);
  }
  for (const stale of [
    { ...tool.identity, sourceSha256: "4".repeat(64) },
    { ...tool.identity, sentencePolicySha256: "5".repeat(64) },
  ]) {
    const mismatch = await observeFormatting(input, "identity", null, {
      ...precheck,
      toolIdentity: stale,
    });
    assert.equal(mismatch.error.code, "TOOL_IDENTITY");
    assert.deepEqual(mismatch.calls, []);
  }
  const changedLayout = "#   Stable\n";
  const layoutChanged = await observeFormatting(
    changedLayout,
    "identity",
    null,
    bindSentenceCheck(tool, changedLayout, clean),
  );
  assert.equal(layoutChanged.result.prechecked, undefined);
  assert.ok(layoutChanged.calls.includes("format"));
});

test("an already stable document needs one Snapper formatting pass and its independent check", async () => {
  const input = "# Stable\n\nAlpha.\n";
  const observed = await observeFormatting(input);
  assert.equal(observed.result.output, input);
  assert.deepEqual(observed.result.diagnostics, []);
  assert.deepEqual(observed.calls, ["format", "check"]);
});

test("byte identity never suppresses independent prose findings or check failures", async () => {
  const finding = await observeFormatting("Alpha.\n", "finding");
  assert.equal(finding.result.diagnostics[0].rule, "fused");
  const failed = await observeFormatting("Alpha.\n", "failed-check");
  assert.equal(failed.error.code, "NATIVE_FAILURE");
});

test("changed sentence layout still requires convergence and the independent check", async () => {
  const observed = await observeFormatting("Alpha. Beta.\n", "sentence-layout");
  assert.equal(observed.result.output, "Alpha.\nBeta.\n");
  assert.deepEqual(observed.calls, ["format", "format", "check"]);
});

test("literal layout repair retains the independent semantic preservation guard", async () => {
  const source = "```diff\n first\n \n second\n```\n";
  const observed = await observeFormatting(source, "literal-mutation");
  assert.equal(observed.result.output, source);
  assert.deepEqual(
    observed.result.diagnostics.map(({ source, rule, severity }) => [
      source,
      rule,
      severity,
    ]),
    [["formatter", "held", "info"]],
  );
  assert.match(observed.result.diagnostics[0].message, /1–5/u);
});

test("a lazy list continuation gains indentation outside the inline code value", async () => {
  const input = "- Use `red\nblue`.\n- Leave this. Split here.\n";
  const expected = "- Use `red\n  blue`.\n- Leave this.\n  Split here.\n";
  for (const text of [input, expected]) {
    const item = parse(text).children[0].children[0];
    const code = item.children[0].children[1];
    assert.equal(code.type, "inlineCode");
    assert.equal(code.value, "red\nblue");
    const { output, diagnostics } = await formatPublicly(text);
    assert.deepEqual(diagnostics, []);
    assert.equal(output, expected);
    assert.equal(comparePages(text, output), "same");
  }
});

test("inline code compares CommonMark line-ending semantics without collapsing literal whitespace", async () => {
  for (const lineEnding of ["\n", "\r\n", "\r"]) {
    const accepted = await observeFormatting("`first second`\n", "identity", [
      "first second",
      "first" + lineEnding + "second",
    ]);
    assert.equal(accepted.error, undefined, JSON.stringify(accepted));
    assert.equal(accepted.result.output, "`first\nsecond`\n");
    assert.deepEqual(accepted.calls, ["format", "format", "check"]);
  }

  for (const [input, replacement] of [
    ["`first  second`\n", ["first  second", "first second"]],
    ["`first\tsecond`\n", ["first\tsecond", "first second"]],
    ["`first\u00a0second`\n", ["first\u00a0second", "first second"]],
    ["`first second`\n", ["first second", "changed second"]],
    ["```text\nfirst\nsecond\n```\n", ["first\nsecond", "first second"]],
  ]) {
    const rejected = await observeFormatting(input, "identity", replacement);
    assert.equal(rejected.result.output, input);
    assert.deepEqual(
      rejected.result.diagnostics.map(({ source, rule, severity }) => [
        source,
        rule,
        severity,
      ]),
      [["formatter", "held", "info"]],
    );
  }
});

test("one thousand independent failing blocks retain local ranges with linear work", async () => {
  const bad = "9. Test\n1. [x]\n   $$\n       > 0\n   $$\n";
  const config = {
    layout: { endOfLine: "lf", tabWidth: 2 },
    analyzerLimits: defaultAnalyzerLimits,
  };
  const engine = createSentenceRuntime(resolveEngineTool(), config);
  const work = [];
  for (const count of [250, 500, 1000]) {
    const blocks = Array.from({ length: count }, (_, i) =>
      (i % 2 ? "- Test\n</example>\n" : bad).replace(
        "Test",
        "Test" + String(i).padStart(4, "0"),
      ),
    );
    const prefix = blocks.join("\n") + "\n";
    const input = prefix + "First one. Second one.\n";
    assert.equal(parse(input).children.length, count + 1);
    let bytes = 0;
    const observed = await prepareFormattedDocument(
      input,
      { config },
      {
        admitsPrecheck: () => false,
        format(text, ...args) {
          bytes += Buffer.byteLength(text);
          return engine.format(text, ...args);
        },
      },
    );
    assert.equal(observed.output, prefix + "First one.\nSecond one.\n");
    assert.equal(observed.held.length, count);
    assert.deepEqual(
      observed.held.map((range) => range.start),
      blocks.map((_, i) => Math.floor(i / 2) * 9 + (i % 2 ? 7 : 1)),
    );
    work.push(bytes);
  }
  assert.ok(work[0] > 0);
  assert.ok(work[2] <= work[1] * 2.2 && work[1] <= work[0] * 2.2, String(work));
});

test("a corrupt block never grants permission to mutate a healthy sibling or a placeholder", async () => {
  const source = "<!--mdq-held-0-->\n\n`first  second`\n\n#   Safe\n";
  const result = await observeFormatting(source, "identity", [
    "first  second",
    "changed",
  ]);
  assert.equal(
    result.result.output,
    "<!--mdq-held-0-->\n\n`first  second`\n\n# Safe\n",
  );
  assert.deepEqual(
    result.result.diagnostics.map((d) => [d.line, d.rule, d.severity]),
    [[3, "held", "info"]],
  );
});
