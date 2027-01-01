// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";
import { readSnapperPilot } from "../scripts/formatter-oracle/snapper-pilot.mjs";
import { replaceFirst } from "./helpers.js";

const { quotationPairs, authoredQuotationInputs } = readSnapperPilot();
const backticks = String.fromCharCode(96).repeat(2);
const three = backticks + backticks[0];
const ordinary = "Hello world. How are you?";
const outside = " Then he left.\n";

function raw(input) {
  return formatSentences(input, parse(input));
}

test("all approved TeX speech targets and authored gaps remain stable", () => {
  for (const [input, target] of [
    ...quotationPairs,
    ...authoredQuotationInputs.map((input) => [input, input]),
  ]) {
    assert.equal(raw(input), target, input);
    assert.equal(raw(target), target, target);
  }
});

test("only balanced prose delimiters protect speech under Q1", () => {
  const cases = [
    [
      "He said " + backticks + ordinary + backticks + outside,
      "He said " + backticks + ordinary + backticks + "\nThen he left.\n",
    ],
    [
      "He said \\" + backticks + ordinary + "''" + outside,
      "He said \\" + backticks + "Hello world.\nHow are you?''" + outside,
    ],
    [
      "He said " + backticks + ordinary + "\\''" + outside,
      "He said " + backticks + "Hello world.\nHow are you?\\''" + outside,
    ],
    [
      "He said " + three + ordinary + "''" + outside,
      "He said " + three + "Hello world.\nHow are you?''" + outside,
    ],
    [
      "He said " + backticks + ordinary + "'''" + outside,
      "He said " + backticks + "Hello world.\nHow are you?'''" + outside,
    ],
    [
      "He said " + backticks + ordinary + outside,
      "He said " + backticks + "Hello world.\nHow are you?\nThen he left.\n",
    ],
    [
      "He said " + backticks + "Hello world.\\\nHow are you?''" + outside,
      "He said " + backticks + "Hello world.\\\nHow are you?''" + outside,
    ],
    [
      "He said " + backticks + ordinary + "'' he added.\n",
      "He said " + backticks + ordinary + "'' he added.\n",
    ],
    [
      "He said " +
        backticks +
        "Hello world. “Come in!” How are you?''" +
        outside,
      "He said " +
        backticks +
        "Hello world. “Come in!” How are you?''\nThen he left.\n",
    ],
    [
      "Use two backticks (" +
        backticks +
        ") to open. Use two apostrophes ('') to close. Then continue.\n",
      "Use two backticks (" +
        backticks +
        ") to open.\nUse two apostrophes ('') to close.\nThen continue.\n",
    ],
    [
      "He said " +
        backticks +
        "Use ('') for the empty string. Then run it!''" +
        outside,
      "He said " +
        backticks +
        "Use ('') for the empty string. Then run it!''\nThen he left.\n",
    ],
    [
      "He said " + backticks + "I am 6′2” tall. More news!''" + outside,
      "He said " + backticks + "I am 6′2” tall. More news!''\nThen he left.\n",
    ],
    [
      "He said (" + backticks + ordinary + "''). Then he left.\n",
      "He said (" + backticks + ordinary + "'').\nThen he left.\n",
    ],
    [
      "Use “" + backticks + "” and “''”. Then continue.\n",
      "Use “" + backticks + "” and “''”.\nThen continue.\n",
    ],
    [
      "He said " + backticks + "Use a “【” sign. Stop!''\nThen he left.\n",
      "He said " + backticks + "Use a “【” sign. Stop!''\nThen he left.\n",
    ],
    [
      "He said " +
        backticks +
        "Use “''” for the empty string. Then run it!''" +
        outside,
      "He said " +
        backticks +
        "Use “''” for the empty string. Then run it!''\nThen he left.\n",
    ],
  ];
  for (const [input, target] of cases) {
    assert.equal(raw(input), target, input);
    assert.equal(raw(target), target, target);
  }
});

test("accepted TeX delimiters participate in ordinary wrap and fused guards", () => {
  for (const input of [
    "He said " + backticks + "[Use *this* one.]''\nthen went home.\n",
    "Wait!" + backticks + "Stop!''\n",
  ]) {
    assert.equal(raw(input), input);
    assert.deepEqual(auditSentenceLayout(input, parse(input)), [], input);
  }
});

test("padded TeX closers can finish at punctuation outside the quotation", () => {
  for (const gap of [" ", "\n"]) {
    const speech = "He said " + backticks + "Come here. Bring the book";
    const target = speech + " ''.\nThen he left.\n";
    assert.equal(raw(speech + gap + "''." + outside), target);
    assert.equal(raw(target), target);
  }
  const speech = "He said " + backticks + "Check ''.length. Then try again!''";
  const target = speech + "\nThen he left.\n";
  assert.equal(raw(speech + outside), target);
  assert.equal(raw(target), target);
});

test("nested TeX quotations resolve curly word marks and measurements before their exterior gap", () => {
  for (const [prefix, close, body] of [
    ["‘", "’", "Don’t do this. Stay!"],
    ["‘", "’", "It is done. Move on!"],
    ["“", "”", "I am 6′2” tall. More news!"],
    ["“", "”", "The sign read 12” wide. Keep out!"],
    ["“", "”", "Use 12” boards. Type ('') here!"],
    ["“", "”", "Use 12” boards. Type \"''\" here!"],
    ["“", "”", "Use 12” boards. Type «''» here!"],
    ["“", "”", "The sign (12” wide) is here. Keep out!"],
    ["“", "”", 'Use 12” boards. Label them "large" for me!'],
    ['"', '"', 'The sign is 12" wide. Keep out!'],
  ]) {
    const speech = "He said " + prefix + backticks + body + "''" + close;
    const target = speech + "\nThen he left.\n";
    assert.equal(raw(speech + outside), target);
    assert.equal(raw(target), target);
    assert.deepEqual(auditSentenceLayout(target, parse(target)), []);
  }
  const prefix = "Type “" + backticks + "2” to begin.";
  const target = prefix + "\nEnd with ''.\nOr enter “''” to cancel.\n";
  assert.equal(
    raw(prefix + " End with ''. Or enter “''” to cancel.\n"),
    target,
  );
  assert.equal(raw(target), target);
  const separate = "Use “" + backticks + "v2” and “''”.";
  assert.equal(
    raw(separate + " Then continue.\n"),
    separate + "\nThen continue.\n",
  );
  const opening = 'Use "' + backticks + '" to open.';
  assert.equal(
    raw(opening + " Use \"''\" to close.\n"),
    opening + "\nUse \"''\" to close.\n",
  );
  const bare = "Use two backticks " + backticks + " to open.";
  assert.equal(
    raw(bare + " Use two apostrophes '' to close.\n"),
    bare + "\nUse two apostrophes '' to close.\n",
  );
  const wrapped = "He said " + backticks + "\nHello world. How are you?''";
  assert.equal(
    raw(wrapped + outside),
    replaceFirst(wrapped, "\n", " ") + "\nThen he left.\n",
  );
  const example =
    "He said " + backticks + "Use '' for the empty string. Then run it!''";
  assert.equal(raw(example + outside), example + "\nThen he left.\n");
});
