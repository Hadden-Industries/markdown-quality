// SPDX-License-Identifier: AGPL-3.0-only
// Run just this gate with node --test test/formatter-oracle.test.js.
// For machine-readable observations use node scripts/compare-formatters.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { OperationError } from "../src/contracts.js";
import { literalInputs } from "../scripts/formatter-oracle-literals.mjs";
import { sentenceExamples } from "../scripts/formatter-oracle-sentences.mjs";
import {
  assessFixture,
  compareCase,
  distinctInputs,
  summarizeComparison,
  compareFormatters,
} from "../scripts/compare-formatters.mjs";
import { replaceFirst } from "./helpers.js";

test("the pinned formatting stages match the reviewed fixture inventory", async (t) => {
  const report = await compareFormatters();
  for (const item of report.cases) {
    await t.test(
      item.stage + " / " + item.id + " / " + item.classification,
      () => {
        assert.notEqual(
          item.classification,
          "regression",
          inspect(item, { depth: null }),
        );
      },
    );
  }
  const { comparison } = report;
  const incumbent = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/formatter-oracle/incumbent-wins.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const [ids, field, stage] of [
    [incumbent.sentence, "exact", "sentence"],
    [incumbent.preservation, "preserved", undefined],
  ]) {
    const observed = comparison.cases.filter(
      (row) =>
        (!stage || row.stage === stage) &&
        row.candidate[field] === true &&
        row.reference[field] === false,
    );
    assert.deepEqual(
      observed.map(({ id }) => id),
      ids,
    );
  }
  assert.deepEqual(comparison.inventory, { layout: 60, sentence: 634 });
  assert.equal(comparison.cases.length, 694);
  assert.deepEqual(comparison.referenceOnly, []);
  assert.deepEqual(comparison.failures, []);
  for (const [name, both, candidateOnly] of [
    ["preservation", 652, 42],
    ["stability", 694, 0],
    ["sentenceOutput", 339, 295],
  ]) {
    assert.deepEqual(comparison[name], {
      both,
      candidateOnly,
      referenceOnly: 0,
      neither: 0,
      unavailable: 0,
    });
  }
  assert.equal(
    comparison.cases.filter(
      (c) => c.id.startsWith("literal-") && c.options?.endOfLine === "crlf",
    ).length,
    4,
  );
  for (const row of comparison.cases.filter((item) =>
    item.id.startsWith("review-3ba/"),
  )) {
    const changed = row.input !== row.expected;
    const line =
      row.id === "review-3ba/scope-01-control"
        ? 3
        : row.id === "review-3ba/04"
          ? 2
          : 1;
    assert.deepEqual(
      row.candidate.first.diagnostics,
      changed ? [["fused", line]] : [],
      row.id,
    );
    assert.deepEqual(row.candidate.repeat.diagnostics, [], row.id);
  }
  for (const key of [
    "follow-up/01",
    "follow-up/03",
    "follow-up/04",
    "follow-up/05",
    "follow-up/06",
    "follow-up/07",
    "selected-review/01",
    "selected-review/02",
    "selected-review/02-isolated",
    "selected-review/03",
    "selected-review/04",
    "selected-review/07",
    "selected-review/08",
    ...["02a", "02b", "08", "10", "11", "12"].flatMap((id) => [
      "follow-up/" + id,
      "follow-up/" + id + "-isolated",
    ]),
  ]) {
    const fused = comparison.cases.find((item) => item.id === key);
    const authored = comparison.cases.find(
      (item) => item.id === key + "-authored",
    );
    assert.equal(authored.input, fused.expected, key);
    assert.equal(authored.expected, fused.expected, key);
    assert.deepEqual(fused.candidate.first.diagnostics, [["fused", 1]], key);
    assert.deepEqual(authored.candidate.first.diagnostics, [], key);
    for (const row of [fused, authored]) {
      assert.equal(row.candidate.first.output, fused.expected, key);
      assert.equal(row.candidate.repeat.output, fused.expected, key);
      assert.deepEqual(row.candidate.repeat.diagnostics, [], key);
    }
  }
  for (const key of ["selected-review/05", "selected-review/06"]) {
    const row = comparison.cases.find((item) => item.id === key);
    assert.equal(row.input, row.expected, key);
    assert.equal(row.candidate.first.output, row.expected, key);
    assert.equal(row.candidate.repeat.output, row.expected, key);
    assert.deepEqual(row.candidate.first.diagnostics, [], key);
    assert.deepEqual(row.candidate.repeat.diagnostics, [], key);
  }
  for (const id of ["possessive", "title"]) {
    const required =
      id === "possessive"
        ? "Run 'export VAR=' to reset users' settings.\nThen restart.\n"
        : "The rule 'Suffix'[s](./) applies.\nSet suffix=' ms' for latency.\n";
    for (const key of [id, id + "-authored"]) {
      const row = comparison.cases.find((item) => item.id === key);
      assert.equal(row.stage, "sentence");
      assert.equal(
        row.input,
        key === id ? replaceFirst(required, "\n", " ") : required,
      );
      assert.equal(row.expected, required);
      for (const engine of [row.reference, row.candidate]) {
        assert.equal(engine.first.output, required);
        assert.equal(engine.repeat.output, required);
        assert.deepEqual(engine.repeat.diagnostics, []);
        assert.deepEqual(
          engine.first.diagnostics,
          key === id ? [["fused", 1]] : [],
        );
        assert.equal(engine.preserved, true);
        assert.equal(engine.stable, true);
      }
    }
  }
  assert.equal(report.cases.filter((c) => c.stage === "layout").length, 18);
  assert.equal(report.cases.filter((c) => c.stage === "sentence").length, 16);
  assert.deepEqual(report.counts, {
    equivalent: 24,
    improved: 3,
    "intentional-divergence": 7,
    regression: 0,
  });
});

const original = { output: "First.\nSecond.\n", diagnostics: [["fused", 1]] };
const fixture = {
  id: "control",
  stage: "sentence",
  input: "First. Second.\n",
  expected: original,
};
const stable = { output: original.output, diagnostics: [] };

function rejects(item, reference, candidate, repeat, issue) {
  const result = assessFixture(item, reference, candidate, repeat);
  assert.equal(result.classification, "regression");
  assert.ok(result.problems.includes(issue), inspect(result));
}

test("the same incorrect answer from both engines is still a regression", () => {
  const drift = { output: fixture.input, diagnostics: [] };
  rejects(fixture, drift, drift, drift, "Unexpected first-party result");
  rejects(fixture, drift, original, stable, "Reference drift");
  rejects(fixture, original, stable, stable, "Unexpected first-party result");
  rejects(fixture, original, original, drift, "Unstable second pass");
  rejects(
    fixture,
    original,
    original,
    { output: original.output },
    "Unexpected second-pass diagnostics",
  );
  rejects(
    fixture,
    original,
    original,
    original,
    "Unexpected second-pass diagnostics",
  );
});

test("even an approved byte expectation cannot authorize lost content", () => {
  for (const [input, output] of [
    ["~~~txt\ncode  \n~~~\n", "~~~txt\ncode\n~~~\n"],
    ["First.\u00a0Second.\n", "First.\nSecond.\n"],
    ["Wait  \nhere.\n", "Wait here.\n"],
    ["[link](one)\n", "[link](two)\n"],
    ["---\ntitle: Foo  Bar\n---\n", "---\ntitle: Foo Bar\n---\n"],
    ["<div>Keep  this</div>\n", "<div>Keep this</div>\n"],
  ]) {
    const changed = { output };
    rejects(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
      "Changed Markdown meaning",
    );
  }
});

test("the development supplement freezes exact bytes without requiring a private corpus", () => {
  function digest(rows) {
    // json-identity-contract: digest; owner: formatter oracle; reason: SHA-256 binds the ordered fixture strings including escapes, line endings and authored controls.
    const bytes = JSON.stringify(rows);
    return createHash("sha256").update(bytes).digest("hex");
  }
  assert.equal(literalInputs.length, 42);
  assert.equal(sentenceExamples.length, 618);
  assert.equal(
    digest(literalInputs),
    "974c86a3ed97243b23e57418a4f6241b5ba8f95c05e0930e6dfba7cbd1e1c2be",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(0, 254)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "2979ab3d2b4840f480153bfb1bb1a8cd33401212172364fd34b83acd9c5b2dd7",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(254, 278)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "251e90af621f75fb498f8c311bcc10327fc37a8ec84e651b864cff1f17c4b3a1",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(278, 306)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "de0fb6de70b0fcafbc7b4eea0fca51ed632938825b28f12ebf20eae0c0f7bee2",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(306, 331)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "a340ae0f416f51150a7c213a80d902ab0b412e255e640a61d106a41a243454ea",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(331, 349)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "44923c05c8b3299afcd437bda0cdb4df4237adc58f38377ebc2f3028fb95cc59",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(349, 356)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "7d66292d8f215bdd5a02305227dc027a4edd55d0a73860c139adcf759e5f503e",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(356, 410)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "f32ab027839c3516ee854cc0f38a0ad128eba41a1cbe5bf2b66a026ec8b40911",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(410, 431)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "1d08859a9798babe877a42ac80cc2b0d5aa8c46de15bc31bd2887ad42020a79b",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(431, 455)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "cb175ced5dbdaaf5199ce2f7449342e8c567bda1d6a4ebd5ca7c152ee85420fe",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(455, 481)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "f7ccc1152bbb1a2adbfdc1f31de1e26627f077813bb17d79191795eb2b5115b7",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(481, 505)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "7911c1aacaaa1f5c432395af44dbceb4967206d6bd77f83efde28c3c0a7e27f8",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(505, 531)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "8c0c1da4ee2db9a1365040c7c723a1b800c8c042a8ea3297cb09618ebbcf0c83",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(531, 555)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "31c97f503398c84bb272fec4bc94698c698039115964167894fbea4a9c4a9231",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(555, 591)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "67dada8cce2585afdb6028f56e4c5aa112f8711b560d17b1c7221b5d110f6425",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(591, 597)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "bb5b8dbc3fea0a0650f39d367727a88da34def321f71c7a88c7edb08f789e629",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(597, 605)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "7aa048fae7d318ef96829bf01a0f2ae5c3259464a23c0fc0cddae01e2a2acc6c",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(605, 609)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "fab555c020000d777004245eb7fa30181028f02b4544e623fb15d7edccaa7958",
  );
  assert.equal(
    digest(
      sentenceExamples
        .slice(609)
        .map(({ id, input, expected }) => [id, input, expected.output]),
    ),
    "8cde0e4feeb8847b26a463db85e59d554ea2adc09e29fe94b9bc37c4b4f6c02b",
  );
});

test("deduplication respects stage, exact line endings and conflicting expectations", () => {
  const duplicate = { ...fixture, id: "alias" };
  const crlf = {
    ...fixture,
    id: "windows",
    input: "First. Second.\r\n",
    expected: { output: "First.\r\nSecond.\r\n" },
  };
  const layout = { id: "prose", stage: "layout", input: fixture.input };
  assert.deepEqual(distinctInputs([fixture, duplicate, layout, crlf]), [
    fixture,
    layout,
    crlf,
  ]);
  assert.throws(
    () =>
      distinctInputs([
        fixture,
        { ...duplicate, expected: { output: fixture.input } },
      ]),
    /Conflicting fixtures/u,
  );
  assert.deepEqual(distinctInputs([fixture, fixture]), [fixture]);
  const collision = { ...layout, id: duplicate.id };
  for (const entries of [
    [fixture, duplicate, collision],
    [collision, fixture, duplicate],
  ]) {
    assert.throws(() => distinctInputs(entries), /Duplicate fixture ID/u);
  }
  assert.throws(
    () => distinctInputs([fixture, { ...layout, id: fixture.id }]),
    /Duplicate fixture ID/u,
  );
});

test("layout style never earns credit and both engines must preserve literals", async () => {
  const same = (output) => async () => ({ output });
  const style = { id: "style", stage: "layout", input: "*word*\n" };
  const item = await compareCase(style, same("_word_\n"), same(style.input));
  assert.equal(item.sameOutput, false);
  assert.equal(item.candidate.exact, undefined);
  assert.deepEqual(summarizeComparison([item]).failures, []);
  const literal = {
    id: "literal",
    stage: "layout",
    input: "~~~text\nx  \n~~~\n",
  };
  const changed = literal.input.replace("x  ", "x");
  for (const side of ["reference", "candidate"]) {
    const row = await compareCase(
      literal,
      same(side === "reference" ? changed : literal.input),
      same(side === "candidate" ? changed : literal.input),
    );
    assert.equal(row[side].preserved, false);
    assert.deepEqual(
      summarizeComparison([row]).failures,
      side === "candidate" ? ["literal"] : [],
    );
  }
});

test("one historical win blocks the comparison even with more first-party wins", async () => {
  const pass = () => stable;
  const miss = () => ({ output: fixture.input });
  const report = summarizeComparison([
    await compareCase(fixture, pass, miss),
    await compareCase({ ...fixture, id: "other" }, miss, pass),
    await compareCase({ ...fixture, id: "another" }, miss, pass),
    await compareCase({ ...fixture, id: "neither" }, miss, miss),
  ]);
  assert.equal(report.sentenceOutput.candidateOnly, 2);
  assert.equal(report.sentenceOutput.neither, 1);
  assert.deepEqual(report.referenceOnly, [fixture.id]);
  assert.deepEqual(report.failures, [fixture.id, "neither"]);
});

test("both second passes, refusals and engine failures remain visible", async () => {
  const unstable = (text) => ({
    output: text === fixture.input ? stable.output : fixture.input,
  });
  const refusal = () => {
    throw new OperationError("PRESERVATION", "cannot preserve");
  };
  const failure = () => {
    throw new OperationError("NATIVE_FAILURE", "unavailable");
  };
  for (const side of ["reference", "candidate"]) {
    for (const [observe, status] of [
      [unstable, "completed"],
      [refusal, "refused"],
      [failure, "failed"],
    ]) {
      const pass = () => stable;
      const row = await compareCase(
        fixture,
        side === "reference" ? observe : pass,
        side === "candidate" ? observe : pass,
      );
      assert.equal(row[side].status, status);
      assert.equal(row[side].stable, observe === unstable ? false : null);
      assert.equal(
        row[side === "candidate" ? "reference" : "candidate"].stable,
        true,
      );
      const summary = summarizeComparison([row]);
      assert.equal(summary.stability.unavailable, observe === unstable ? 0 : 1);
      assert.deepEqual(
        summary.failures,
        side === "reference" && observe === unstable ? [] : [fixture.id],
      );
    }
  }
});

test("policy differences need a reason and preservation evidence determines improvement", () => {
  const reference = { output: "_Text_\n" };
  const expected = { output: "*Text*\n" };
  const delta = {
    id: "control",
    stage: "layout",
    input: reference.output,
    reference,
    expected,
  };
  rejects(
    { ...delta, classification: "intentional-divergence" },
    reference,
    expected,
    expected,
    "Missing rationale",
  );
  rejects(
    { ...delta, classification: "improved", reason: "Different style" },
    reference,
    expected,
    expected,
    "Unexpected classification",
  );
  const unexpected = { output: "*Text*\n\n" };
  rejects(
    {
      ...delta,
      classification: "intentional-divergence",
      reason: "Use asterisks",
    },
    reference,
    unexpected,
    unexpected,
    "Unexpected first-party result",
  );
});

test("a fresh historical instance supports repeat calls in the same process", async () => {
  const report = await compareFormatters();
  assert.equal(report.cases.length, 34);
  assert.equal(report.counts.regression, 0);
});

test("folding prose cannot conceal a changed formula or heading anchor", () => {
  for (const [input, output] of [
    ["$$\nx\t\nb\n$$\n", "$$\nx\nb\n$$\n"],
    ["# A  B\n\n[Jump](#a--b)\n", "# A B\n\n[Jump](#a--b)\n"],
  ]) {
    const changed = { output };
    rejects(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
      "Changed Markdown meaning",
    );
  }
});

test("literal line endings follow the Markdown value of each node", () => {
  for (const [input, output] of [
    ["\x60a != B\x60\n", "\x60a !=\nB\x60\n"],
    [
      "\x60\x60\x60text\r\na\r\nb\r\n\x60\x60\x60\r\n",
      "\x60\x60\x60text\na\nb\n\x60\x60\x60\n",
    ],
    ["$$\r\nx\t\r\nb\r\n$$\r\n", "$$\nx\t\nb\n$$\n"],
  ]) {
    const changed = { output };
    const result = assessFixture(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
    );
    assert.equal(result.classification, "equivalent", inspect(result));
  }
});

test("a remaining finding needs its own reviewed second-pass position", () => {
  const expected = {
    output: "One.\nNext.\n\n> First\n> continues.\n",
    diagnostics: [
      ["fused", 1],
      ["wrap", 4],
    ],
  };
  const item = {
    id: "control",
    stage: "sentence",
    input: "One. Next.\n\n> First\n> continues.\n",
    expected,
    repeatDiagnostics: [["wrap", 5]],
  };
  const repeat = { output: expected.output, diagnostics: [["wrap", 5]] };
  assert.equal(
    assessFixture(item, expected, expected, repeat).classification,
    "equivalent",
  );
  for (const diagnostics of [[], [["wrap", 4]]]) {
    rejects(
      item,
      expected,
      expected,
      { ...repeat, diagnostics },
      "Unexpected second-pass diagnostics",
    );
  }
});

test("formula preservation compares logical source inside Markdown containers", () => {
  for (const [input, output] of [
    ["$$a$$  and  $$b$$\n", "$$a$$ and $$b$$\n"],
    [">$$\n>x\n>$$\n", "> $$\n> x\n> $$\n"],
    ["-   $$\n    x\t\n    $$\n", "- $$\n  x\t\n  $$\n"],
    ["\uFEFF$$\nx\t\nb\n$$\n", "$$\nx\t\nb\n$$\n"],
  ]) {
    const changed = { output };
    const result = assessFixture(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
    );
    assert.equal(result.classification, "equivalent", inspect(result));
  }
  for (const [input, output] of [
    ["> $$\n>   x\t\n> $$\n", "> $$\n> x\t\n> $$\n"],
    ["- $$\n  x\t\n  $$\n", "- $$\n  x\n  $$\n"],
    ["\uFEFF$$\nx\t\nb\n$$\n", "\uFEFF$$\nx\nb\n$$\n"],
    ["\x60a\nb\x60\n===\n\n[Jump](#ab)\n", "# \x60a b\x60\n\n[Jump](#ab)\n"],
  ]) {
    const changed = { output };
    rejects(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
      "Changed Markdown meaning",
    );
  }
});

test("a repeat override cannot change the diagnostics for identical input", () => {
  const input = "First!Next.\n";
  const expected = { output: input, diagnostics: [["fused", 1]] };
  const item = {
    id: "control",
    stage: "sentence",
    input,
    expected,
    repeatDiagnostics: [],
  };
  rejects(
    item,
    expected,
    expected,
    { output: input, diagnostics: [] },
    "Unexpected second-pass diagnostics",
  );
  assert.equal(
    assessFixture(item, expected, expected, expected).classification,
    "equivalent",
  );
});

test("display boundaries follow the parsed task item and retain source characters", () => {
  for (const [input, output] of [
    ["$x  +  y$\n", "$x + y$\n"],
    ["[ ] $$a  b$$\n", "[ ] $$a b$$\n"],
    ["- [ ] \n  $$a b$$\n", "- [ ] $$a b$$\n"],
    ["- [\n  ] $$a b$$\n", "- [ ] $$a b$$\n"],
    ["> - [ ] $$\n>   x\t\n>   $$\n", "> - [ ] $$\n>   x\t\n>   $$\n"],
  ]) {
    const changed = { output };
    const result = assessFixture(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
    );
    assert.equal(result.classification, "equivalent", inspect(result));
  }
  for (const [input, output] of [
    ["$$\nx\t\n\\$5\n$$\n", "$$\nx\n\\$5\n$$\n"],
    ["- [ ] $$a  b$$\n", "- [ ] $$a b$$\n"],
    ["- [\n  ] $$a  b$$\n", "- [ ] $$a b$$\n"],
    ["- [ ]  \n  $$a b$$\n", "- [ ] $$a b$$\n"],
    ["> - [X] $$\n>   x\t\n>   $$\n", "> - [x] $$\n>   x\n>   $$\n"],
    ["$$\nx\0y\n$$\n", "$$\nx\uFFFDy\n$$\n"],
    ["\uFEFF> $$\n> \0\uFFFD\n> $$\n", "\uFEFF> $$\n> \uFFFD\0\n> $$\n"],
  ]) {
    const changed = { output };
    rejects(
      { id: "control", stage: "layout", input, expected: changed },
      changed,
      changed,
      changed,
      "Changed Markdown meaning",
    );
  }
});

test("the comparison parser honors disabled and JSON front matter on both sides", async () => {
  // The blank line prevents a Setext heading when metadata is disabled.
  const input = '---\n{"name": "a  b"}\n\n---\n\n$$\nx  + y\n$$\n';
  for (const frontmatter of [false, "json", "yaml", "toml"]) {
    const row = {
      id: "frontmatter",
      stage: "sentence",
      input,
      expected: { output: input },
      options: { syntax: { frontmatter } },
    };
    const identity = (output) => ({ output });
    const result = await compareCase(row, identity, identity);
    for (const side of [result.reference, result.candidate]) {
      assert.equal(side.status, "completed");
      assert.equal(side.preserved, true);
      assert.equal(side.stable, true);
    }
    const changed = await compareCase(
      row,
      (text) => ({ output: text.replace("x  + y", "x + y") }),
      (text) => ({ output: text.replace("a  b", "a b") }),
    );
    assert.equal(changed.reference.preserved, false);
    assert.equal(
      changed.candidate.preserved,
      frontmatter === false || frontmatter === "toml",
    );
  }
});
