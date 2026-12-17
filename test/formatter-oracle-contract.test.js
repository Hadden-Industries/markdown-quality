// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assessObservation,
  assessPublicObservation,
  quotationCases,
  replayCases,
} from "../scripts/formatter-oracle-contract.mjs";

test("the detector locates independent raw and public failures", () => {
  for (const id of ["A/01", "E/01", "E/12"]) {
    const item = replayCases.find((entry) => entry.id === id);
    const findings = item.line ? [["fused", item.line]] : [];
    const baseline = {
      input: item.input,
      output: item.target,
      repeat: item.target,
      diagnostics: findings,
      repeatedDiagnostics: findings,
      preserved: true,
    };
    const good = {
      output: item.target,
      diagnostics: findings,
      exitCode: Number(findings.length > 0),
      errors: [],
      writes: [],
    };
    const publicResult = {
      check: good,
      format: good,
      repeat: good,
      recheck: good,
    };
    assert.deepEqual(assessObservation(item, baseline), [], id);
    assert.deepEqual(assessPublicObservation(item, publicResult), [], id);
    if (id === "A/01") {
      const output = item.target.replace(". Extra", ".\nExtra");
      assert.deepEqual(
        assessObservation(item, { ...baseline, output, repeat: output }),
        ["exact-output"],
      );
    } else if (id === "E/01") {
      assert.deepEqual(
        assessPublicObservation(item, {
          ...publicResult,
          format: { ...good, output: good.output.replace("  ", " ") },
        }),
        ["format-bytes"],
      );
    } else {
      const missing = { ...good, diagnostics: [], exitCode: 0 };
      assert.deepEqual(
        assessPublicObservation(item, { ...publicResult, recheck: missing }),
        ["recheck-diagnostics", "recheck-exit"],
      );
    }
  }
});

test("the historical detector panel preserves bytes, IDs and requirements", () => {
  const panel = readFileSync(
    new URL("./fixtures/formatter-oracle/history.jsonl", import.meta.url),
  );
  assert.equal(panel.byteLength, 4612);
  assert.equal(
    createHash("sha256").update(panel).digest("hex"),
    "56d64d75a0a2a1b8af7c54e1ab8b0e6066a5362ec4c9565f13bf662079e6329b",
  );
  assert.equal(replayCases.length, 72);
  assert.equal(new Set(replayCases.map(({ id }) => id)).size, 72);
  assert.equal(replayCases.filter(({ line }) => line > 0).length, 23);
  assert.equal(
    replayCases.filter(({ input, target }) => input !== target).length,
    5,
  );
});

test("identical output cannot compensate for a missing mandatory diagnostic", () => {
  const item = replayCases.find(({ id }) => id === "A/03");
  const observation = {
    input: item.input,
    output: item.target,
    repeat: item.target,
    diagnostics: [["fused", 1]],
    repeatedDiagnostics: [["fused", 1]],
    preserved: true,
  };
  assert.deepEqual(assessObservation(item, observation), []);
  assert.deepEqual(
    assessObservation(item, { ...observation, diagnostics: [] }),
    ["check-diagnostics"],
  );
  assert.deepEqual(
    assessObservation(item, {
      ...observation,
      repeatedDiagnostics: [["fused", 2]],
    }),
    ["repeat-diagnostics"],
  );
});

test("a stable edit inside a protected quote cannot compensate for a correct exterior break", () => {
  const [item] = quotationCases.filter(({ id }) => id === "q1/interior/fused");
  const altered = item.target.replace("world. How", "world.\nHow");
  const observation = {
    input: item.input,
    output: altered,
    repeat: altered,
    diagnostics: [["fused", 1]],
    repeatedDiagnostics: [],
    preserved: true,
  };
  assert.ok(assessObservation(item, observation).includes("literal-bytes"));
  assert.ok(!assessObservation(item, observation).includes("exterior-break"));
  assert.equal(quotationCases.length, 4);
});
