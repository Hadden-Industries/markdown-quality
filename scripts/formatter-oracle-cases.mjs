// SPDX-License-Identifier: AGPL-3.0-only
// Reviewed examples for individual formatting stages, independent of the
// release corpus. Always specify the output. Never bless a candidate run.
// A differential exception binds BOTH outputs and the reason for the change.

function layout(id, input, output, options = {}, difference) {
  return {
    id,
    stage: "layout",
    input,
    options,
    expected: { output },
    ...difference,
  };
}

function sentence(id, input, output, diagnostics, difference) {
  return {
    id,
    stage: "sentence",
    input,
    expected: { output, diagnostics },
    ...difference,
  };
}

const fused = [["fused", 1]];
const retainedFused = [["fused", 1, "info"]];
const image = "\n\n![Logo.svg]\n\n[Logo.svg]: /logo.svg\n";

export const fixtures = [
  layout(
    "heading-spacing",
    "#   Hello   ###\nBody   words.\n",
    "# Hello\n\nBody words.\n",
  ),
  layout(
    "task-markers",
    "- [X] Done\n- [ ] Wait\n",
    "- [x] Done\n- [ ] Wait\n",
  ),
  layout("bullets", "* One\n* Two\n", "- One\n- Two\n"),
  layout(
    "blockquote",
    "> First   line.\n> Second  line.\n",
    "> First line.\n> Second line.\n",
  ),
  layout("wide-indent", "- foo\n  - bar\n", "- foo\n     - bar\n", {
    tabWidth: 8,
  }),
  layout(
    "crlf-layout",
    "#  Head\n\nText   goes.\n",
    "# Head\r\n\r\nText goes.\r\n",
    { endOfLine: "crlf" },
  ),
  layout(
    "table-alignment",
    "| A|B |\n|:-|--:|\n| x| y |\n",
    "| A   |   B |\n| :-- | --: |\n| x   |   y |\n",
  ),
  layout(
    "code-and-pipes",
    "| a\\|b | \x60a\\|b\x60 |\n| - | - |\n| 界 | c |\n",
    "| a\\|b | \x60a\\|b\x60 |\n| ---- | ------ |\n| 界   | c      |\n",
  ),
  layout(
    "quoted-link",
    "[Photo](<path with spaces.md> 'title') ![alt](foo(bar))\n",
    '[Photo](<path with spaces.md> "title") ![alt](<foo(bar)>)\n',
  ),
  layout("encoded-title", '[x](url "&amp;copy;")\n', '[x](url "\\&copy;")\n'),
  layout(
    "inline-literal",
    "## Top\n\n\x60x  y\x60  and   more.\n",
    "## Top\n\n\x60x  y\x60 and more.\n",
  ),
  layout(
    "front-matter",
    "---\ntitle: Café\n---\n#  Title\n",
    "---\ntitle: Café\n---\n\n# Title\n",
  ),
  layout(
    "setext",
    "Hello\n=====\n\nSubtopic\n---\n",
    "# Hello\n\n## Subtopic\n",
    {},
    {
      classification: "intentional-divergence",
      reference: { output: "Hello\n=====\n\nSubtopic\n---\n" },
      reason:
        "The project uses ATX headings while preserving each heading level.",
    },
  ),
  layout(
    "emphasis",
    "**A**   _B_ and __C__.\n",
    "**A** *B* and **C**.\n",
    {},
    {
      classification: "intentional-divergence",
      reference: { output: "**A** _B_ and **C**.\n" },
      reason: "The project uses asterisks for emphasis and strong emphasis.",
    },
  ),
  layout(
    "ordered-list",
    "1) One\n1) Two\n1) Three\n",
    "1. One\n2. Two\n3. Three\n",
    {},
    {
      classification: "intentional-divergence",
      reference: { output: "1. One\n1. Two\n1. Three\n" },
      reason:
        "The printer numbers list items sequentially from the authored start.",
    },
  ),
  layout(
    "hard-break",
    "Before  \nAfter.\n",
    "Before\\\nAfter.\n",
    {},
    {
      classification: "intentional-divergence",
      reference: { output: "Before  \nAfter.\n" },
      reason: "The printer spells a hard break with a backslash.",
    },
  ),
  layout(
    "fenced-code-spaces",
    "~~~text\n  a  \n~~~\n",
    "\x60\x60\x60text\n  a  \n\x60\x60\x60\n",
    {},
    {
      classification: "improved",
      reference: { output: "\x60\x60\x60text\n  a\n\x60\x60\x60\n" },
      reason: "The literal code line retains its two trailing spaces.",
    },
  ),
  layout(
    "indented-code-spaces",
    "    code  \n\n    second  \n",
    "\x60\x60\x60\ncode  \n\nsecond  \n\x60\x60\x60\n",
    {},
    {
      classification: "improved",
      reference: { output: "    code\n\n    second\n" },
      reason: "Both indented code lines retain their trailing spaces.",
    },
  ),
  sentence("ordinary", "First. Second.\n", "First.\nSecond.\n", fused),
  sentence("stable", "First.\nSecond.\n", "First.\nSecond.\n", []),
  sentence(
    "decimal",
    "Version 3.14 is ready. Next step.\n",
    "Version 3.14 is ready.\nNext step.\n",
    fused,
  ),
  sentence(
    "abbreviation",
    "Dr. Vale arrived. She sat down.\n",
    "Dr. Vale arrived.\nShe sat down.\n",
    fused,
  ),
  sentence("soft-wrap", "First\ncontinues here.\n", "First continues here.\n", [
    ["wrap", 2],
  ]),
  sentence(
    "crlf-sentences",
    "First. Second.\r\n",
    "First.\r\nSecond.\r\n",
    fused,
  ),
  sentence(
    "quote-prefix",
    "> First. Second.\n",
    "> First.\n> Second.\n",
    fused,
  ),
  sentence(
    "list-continuation",
    "- First. Second.\n",
    "- First.\n  Second.\n",
    fused,
  ),
  sentence(
    "inline-code",
    "Use \x60x. y\x60 now. Next.\n",
    "Use \x60x. y\x60 now.\nNext.\n",
    fused,
  ),
  sentence(
    "link-label",
    "[See here.](https://example.com) Next.\n",
    "[See here.](https://example.com)\nNext.\n",
    fused,
  ),
  sentence(
    "non-latin",
    "你好。 世界！ 然后呢？\n",
    "你好。\n世界！\n然后呢？\n",
    fused,
  ),
  sentence("uneditable", "First!Next.\n", "First!Next.\n", retainedFused, {
    classification: "intentional-divergence",
    reference: { output: "First!Next.\n", diagnostics: fused },
    reason:
      "The fused boundary has no safe edit, so only Snapper reports an error.",
  }),
  sentence(
    "two-paragraphs",
    "Start. A sentence.\n\nNext. One.\n",
    "Start.\nA sentence.\n\nNext.\nOne.\n",
    [
      ["fused", 1],
      ["fused", 3],
    ],
  ),
  sentence(
    "nonbreaking-space",
    "One.\u00a0Two.\n",
    "One.\u00a0Two.\n",
    retainedFused,
    {
      classification: "improved",
      reference: { output: "One.\nTwo.\n", diagnostics: fused },
      reason:
        "A nonbreaking separator survives even when the audit reports a fused line.",
    },
  ),
  sentence(
    "opaque-image",
    "One. Two.\n\nDone! ![Logo](x)\n",
    "One.\nTwo.\n\nDone! ![Logo](x)\n",
    fused,
    {
      classification: "intentional-divergence",
      reference: {
        output: "One.\nTwo.\n\nDone!\n![Logo](x)\n",
        diagnostics: [
          ["fused", 1],
          ["fused", 3],
        ],
      },
      reason:
        "An image description cannot supply the opening word of a new sentence.",
    },
  ),
  sentence("shortcut-image", "One. Two." + image, "One.\nTwo." + image, fused, {
    classification: "intentional-divergence",
    reference: {
      output: "One. Two." + image,
      diagnostics: [
        ["fused", 1],
        ["fused", 3],
      ],
    },
    reason:
      "Punctuation in a shortcut image label cannot block edits elsewhere.",
  }),
];
