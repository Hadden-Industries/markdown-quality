// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { sourceObservation } from "../scripts/formatter-oracle/consumer-observation.mjs";
import { gradePublicObservation } from "../scripts/formatter-oracle-contract.mjs";
import { parse } from "../src/analysis.js";
import { printMarkdown } from "../src/markdown-printer.js";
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

const coordinator = sourceObservation(
  fileURLToPath(new URL("../", import.meta.url)),
);

async function checkAuthored(id, input, line = 0) {
  const tree = parse(input);
  const printed = printMarkdown(input, tree);
  const raw = formatSentences(input, tree);
  const combined = (await coordinator.observeCoordinator(input)).output;
  const item = { id, input, target: input, line };
  const passes = await coordinator.observeLogical(item);
  const findings = line ? [["fused", line, 1]] : [];
  assert.deepEqual(
    {
      printed,
      raw,
      repeat: formatSentences(raw, parse(raw)),
      combined,
      second: (await coordinator.observeCoordinator(combined)).output,
      diagnostics: auditSentenceLayout(input, tree).map(
        ({ rule, line, column }) => [rule, line, column],
      ),
      sdk: gradePublicObservation(item, passes, coordinator.context),
    },
    {
      printed: input,
      raw: input,
      repeat: input,
      combined: input,
      second: input,
      diagnostics: findings,
      sdk: { complete: true, failures: [], knownRepeatInput: true },
    },
    id,
  );
}

for (const [id, input, line] of [
  ["escaped-double", "He said ``Wait! Type \\\" to continue.''\nNext.\n"],
  [
    "siblings",
    "He said ``Wait! Read “Compare “Part 1” and “Part 2” now.”''\nNext.\n",
  ],
  ["literal-open", "He said ``Wait! Press ( now.''\nNext.\n"],
  ["pair-open", "He said ``Wait! Press (now).''\nNext.\n"],
  [
    "measure-times",
    "He said ``Tell 'em to cut a 12'' × 24'' board. Be careful!''\nNext.\n",
  ],
  ["escaped-close", "He said ``Go.''\nRead (this\\).\nWait!Next.\n", 3],
  ["escaped-after-code", "Set ``a`b=''``.\nRead (this\\).\nWait!Next.\n", 3],
  ["escaped-before", "Read (this\\).\nWait!Next.\nHe said ``Go.''\n", 2],
  [
    "nested-measure",
    "“He said “Cut a 12” board.” Then he repeated ``Stop!''”\nNext.\n",
  ],
  ["E04", "He wrote ``Wait! Read “Chapter 2” and tell 'em.''\nNext.\n"],
  ["E04-title", "He wrote ``Wait! Read “Chapter Two” and tell 'em.''\nNext.\n"],
  [
    "E04-pronoun",
    "He wrote ``Wait! Read “Chapter 2” and tell them.''\nNext.\n",
  ],
  ["E05", "“Read “Chapter 2” now.”\nWait!Next.\nHe said ``Go.''\n", 2],
  ["E05-title", "“Read “Chapter Two” now.”\nWait!Next.\nHe said ``Go.''\n", 2],
  [
    "E05-measure",
    "“Read “Cut a 12” board.” now.”\nWait!Next.\nHe said ``Go.''\n",
    2,
  ],
  ["E12", "He said ``Tell 'em to stop!''\nThe board is 12'' × 24''.\n"],
  [
    "E12-pronoun",
    "He said ``Tell them to stop!''\nThe board is 12'' × 24''.\n",
  ],
  ["C04", "He said ``Read “Chapter 2”. Tell 'em to stop!''\nNext.\n"],
  ["C04-title", "He said ``Read “Chapter Two”. Tell 'em to stop!''\nNext.\n"],
  ["C11", "He said ``Wait! Type \\( to continue.''\nNext.\n"],
  ["C11-balanced", "He said ``Wait! Type (x) to continue.''\nNext.\n"],
])
  test("authored quote boundaries " + id, () => checkAuthored(id, input, line));

test("sibling titles reserve distinct closers before outer speech ends", () => {
  for (const first of ["one", "1", "𝟙"])
    for (const second of ["two", "2", "𝟚"])
      for (const eol of ["\n", "\r\n"]) {
        const text =
          "He said ``Wait! Read “Compare “Part " +
          first +
          "” and “Part " +
          second +
          "” now.”''" +
          eol +
          "Next." +
          eol;
        check(text, text);
      }
});

test("title delimiters, numbers and elisions compose independently", async () => {
  const delimiters = ["“”", '""', "«»"];
  const numbers = ["2", "𝟚"];
  const elisions = ["them", "'em", "'80s and '90s"];
  const title = fc.record({
    pair: fc.constantFrom(...delimiters),
    number: fc.oneof(
      fc.constantFrom(...numbers),
      fc.integer({ min: 1, max: 999 }).map(String),
    ),
    object: fc.constantFrom(...elisions),
  });
  const examples = delimiters.flatMap((pair) =>
    numbers.flatMap((number) =>
      elisions.map((object) => [{ pair, number, object }]),
    ),
  );
  await fc.assert(
    fc.asyncProperty(title, async ({ pair, number, object }) => {
      const text =
        "He wrote ``Wait! Read " +
        pair[0] +
        "Chapter " +
        number +
        pair[1] +
        " and compare " +
        object +
        ".''\nNext.\n";
      await checkAuthored("title-contrast", text);
    }),
    { seed: 845843, numRuns: examples.length + 12, examples },
  );
});

// Each contrast keeps the enclosing delimiters and the exterior stop fixed.
// The inner number or apostrophe alone must not decide the speech boundary.
for (const [id, first, next, authored] of [
  [
    "exact-5",
    "He said ``Stop '', then left.",
    "Tell 'em to enter '', then press Enter.",
  ],
  [
    "exact-5-pronoun",
    "He said ``Stop '', then left.",
    "Tell them to enter '', then press Enter.",
  ],
  [
    "exact-5-attached",
    "He said ``Use '', not NULL. Tell 'em to continue!''",
    "Then go.",
  ],
  [
    "exact-6",
    "He said “``Read “Cut a 12” board.” Now stop!''”",
    "Then go.",
    true,
  ],
  [
    "exact-6-title",
    "He said “``Read “Chapter 2”. Now stop!''”",
    "Then go.",
    true,
  ],
  [
    "exact-6-plain",
    "He said “``Read “Cut a board.” Now stop!''”",
    "Then go.",
    true,
  ],
  ["range-7", "He wrote ``Wait! Compare the '80s and '90s.''", "Next.", true],
  ["range-7-single", "He wrote ``Wait! Compare the '80s.''", "Next.", true],
  ["range-7-child", "He wrote ``Wait! Compare 'a' and 'b'.''", "Next.", true],
]) {
  test("confirmed quotation endpoints: " + id, async () => {
    const target = first + "\n" + next + "\n";
    const input = authored ? target : first + " " + next + "\n";
    const item = { id, input, target, line: 0 };
    check(input, target, authored ? [] : [["fused", 1, 1]]);
    check(target, target);
    assert.equal((await coordinator.observeCoordinator(input)).output, target);
    assert.equal((await coordinator.observeCoordinator(target)).output, target);
    assert.deepEqual(
      gradePublicObservation(
        item,
        await coordinator.observeLogical(item),
        coordinator.context,
      ),
      {
        complete: true,
        failures: [],
        knownRepeatInput: true,
      },
    );
  });
}
const pairedCases = [
  [
    "empty assignment",
    "He said ``Set name =\n''. Check again!'' Then go.",
    "He said ``Set name = ''. Check again!''\nThen go.",
    [["fused", 2, 1]],
  ],
  [
    "measurement continuation",
    "He wrote ``Wait '', then left. The board is 12''\nlong.",
    "He wrote ``Wait '', then left.\nThe board is 12'' long.",
    [
      ["fused", 1, 1],
      ["wrap", 2, 1],
    ],
  ],
  [
    "nested numeric title",
    "He said ``Read “Chapter 2”. Now stop!''\nThen he left.",
  ],
  [
    "directional numeric title",
    "He wrote ``Select “Version 2”. Try again!''\nNext.",
  ],
  [
    "straight numeric title",
    "He wrote ``Select \"Version 2\". Try again!''\nNext.",
  ],
  [
    "numeric measurement",
    "He said ``Cut it 12'' long ''. Next. Last.",
    "He said ``Cut it 12'' long ''.\nNext.\nLast.",
  ],
  [
    "exterior measurement",
    "He said ``Wait '', then left.\nThe board is 12'' long. Next.",
    "He said ``Wait '', then left.\nThe board is 12'' long.\nNext.",
    [["fused", 2, 1]],
  ],
  ["elision", "He said ``Stop! Get 'em!''\nThen he left."],
  ["confirmed child", "He said ``Stop! Get 'it' now!''\nThen he left."],
  [
    "measurement inside speech",
    "He said “``Use 12” boards. Do it!''”\nThen he left.",
  ],
  [
    "numeric ending",
    "He said ``Chapter 12'' followed by more prose ''. Next.",
    "He said ``Chapter 12'' followed by more prose ''.\nNext.",
  ],
  [
    "matched digit before punctuation",
    "He said ``Read 12''. Next.",
    "He said ``Read 12''.\nNext.",
  ],
  [
    "hard break",
    "He said ``Set name =\\\n''. Check again!''",
    "He said ``Set name =\\\n''.\nCheck again!''",
    [["fused", 2, 1]],
  ],
];
for (const [
  id,
  input,
  target = input,
  findings = input === target ? [] : [["fused", 1, 1]],
] of pairedCases) {
  test("quote scope and repeat: " + id, async () => {
    const expected = target + "\n";
    for (const eol of ["\n", "\r\n"]) {
      const source = (input + "\n").replaceAll("\n", eol);
      const raw = expected.replaceAll("\n", eol);
      assert.deepEqual(
        auditSentenceLayout(source, parse(source)).map(
          ({ rule, line, column }) => [rule, line, column],
        ),
        findings,
      );
      assert.equal(
        formatSentences(source, parse(source), { endOfLine: "preserve" }),
        raw,
      );
      assert.deepEqual(auditSentenceLayout(raw, parse(raw)), []);
      assert.equal(
        (await coordinator.observeCoordinator(source)).output,
        expected,
      );
    }
    check(expected, expected);
    assert.equal(
      (await coordinator.observeCoordinator(expected)).output,
      expected,
    );
  });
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

test("provisional marks survive stack growth and retire at their own speech end", () => {
  for (const count of [8, 128, 2048]) {
    const speech = "He wrote ``Wait! Compare" + " '80s".repeat(count) + ".''";
    const title =
      "He said “``Read “Cut" + " 12”".repeat(count) + " boards.” Now stop!''”";
    for (const first of [speech, title]) {
      const target = first + "\nNext.\n";
      check(first + " Next.\n", target, [["fused", 1, 1]]);
      check(target, target);
    }
  }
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
