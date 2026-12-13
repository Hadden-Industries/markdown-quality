// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";

const kinds = (text) =>
  auditSentenceLayout(text, parse(text)).map(({ line, rule }) => [line, rule]);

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
      severity: "error",
      source: "sentence",
    },
  ]);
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

test("paired slash spans protect only their own authored line", () => {
  const cases = [
    ["Alpha a/b. Beta c/d. Gamma.\n", "Alpha a/b. Beta c/d.\nGamma.\n"],
    ["Alpha a/b. Beta /path.\n", "Alpha a/b.\nBeta /path.\n"],
    [
      "Alpha a/b.\nBeta a/b. Gamma c/d.\n",
      "Alpha a/b.\nBeta a/b. Gamma c/d.\n",
    ],
    [
      "Alpha a/b. Beta [road](https://a.example/road/map). Gamma ends. Delta e/f.\n",
      "Alpha a/b. Beta [road](https://a.example/road/map). Gamma ends. Delta e/f.\n",
    ],
    ["Alpha a/b. Beta \x60c/d\x60.\n", "Alpha a/b.\nBeta \x60c/d\x60.\n"],
  ];
  for (const [source, expected] of cases)
    assert.equal(formatSentences(source, parse(source)), expected, source);
});

test("the diagnostic collector enforces limits before result transfer", () => {
  const input = "One. Two.\n\nThree. Four.\n";
  assert.throws(
    () =>
      auditSentenceLayout(input, parse(input), { maxDocumentDiagnostics: 1 }),
    { code: "DIAGNOSTIC_LIMIT" },
  );
});
