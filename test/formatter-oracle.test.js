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
