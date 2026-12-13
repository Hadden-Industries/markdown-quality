// SPDX-License-Identifier: AGPL-3.0-only
// Run just this gate with node --test test/formatter-oracle.test.js.
// For machine-readable observations use node scripts/compare-formatters.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import {
  assessFixture,
  compareFormatters,
} from "../scripts/compare-formatters.mjs";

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
  assert.equal(report.cases.filter((c) => c.stage === "layout").length, 18);
  assert.equal(report.cases.filter((c) => c.stage === "sentence").length, 16);
  assert.deepEqual(report.counts, {
    equivalent: 25,
    improved: 3,
    "intentional-divergence": 6,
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
