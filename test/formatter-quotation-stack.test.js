// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";

function check(input, target, findings = []) {
  const tree = parse(input);
  assert.equal(formatSentences(input, tree), target);
  assert.deepEqual(
    auditSentenceLayout(input, tree).map(({ rule, line, column }) => [
      rule,
      line,
      column,
    ]),
    findings,
  );
}

for (const [outer, inner, mark] of [
  ['""', "“”", '"'],
  ["“”", '""', "”"],
]) {
  test(
    "a numeric mark does not unwind a different quotation host " + outer,
    () => {
      for (const number of ["12", "𝟙𝟚"]) {
        const speech =
          "He said " +
          outer[0] +
          "She wrote " +
          inner[0] +
          "``Use " +
          number +
          mark +
          " boards. Do it!''" +
          inner[1] +
          outer[1];
        const target = speech + "\nThen he left.\n";
        check(speech + " Then he left.\n", target, [["fused", 1, 1]]);
        check(target, target);
      }
    },
  );
}

test("numeric double apostrophes cannot replace a speech closer", () => {
  const target =
    "He said ``Wait '', then left.\nHurry!Sale. The board is 12'' long.\n";
  check(target, target, [["fused", 2, 1]]);
  const editable = target.replace("Hurry!Sale.", "Hurry.");
  check(editable, editable.replace("Hurry. ", "Hurry.\n"), [["fused", 2, 1]]);
});

test("deep child scopes retire without losing the enclosing speech", () => {
  const nested = "(".repeat(2049) + "''" + ")".repeat(2049);
  const speech = "He said ``Use " + nested + " for a blank. Then continue!''";
  const target = speech + "\nNext.\n";
  check(speech + " Next.\n", target, [["fused", 1, 1]]);
  check(target, target);
});

test("empty speech and a hard break cannot hide an independent stop", () => {
  for (const first of ["He wrote `` ''.", "He wrote ``A.\\\nClose ''."]) {
    const target = first + "\nNext.\n";
    check(first + " Next.\n", target, [
      ["fused", first.includes("\n") ? 2 : 1, 1],
    ]);
    check(target, target);
  }
});

for (const tail of [
  "``Set name = '', then press Enter. Wait here ''.",
  "``Set name='', then press Enter. Wait here ''.",
  "``Check ''.length. Then try again!''",
  "`` Come here. Bring the book '', then left.",
  "``Come here. Bring the book ''[^1].",
  "``Come here. Bring the book ''[1].",
  "``Come here. Bring the book ''[1](./).",
]) {
  test("preserve the complete utterance in " + tail, () => {
    const speech = "He said " + tail;
    const target = speech + "\nNext.\n";
    check(speech + " Next.\n", target, [["fused", 1, 1]]);
    check(target, target);
  });
}
