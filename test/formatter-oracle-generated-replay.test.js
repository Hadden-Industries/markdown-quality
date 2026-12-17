// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  generatedDiagnostic,
  generatedFaults,
  observeGeneratedCase,
  replayGeneratedCorpus,
  replayGeneratedWitness,
} from "../scripts/formatter-oracle/generated-case.mjs";
import { processLogicalDocument } from "../src/quality.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const readFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL("./fixtures/formatter-oracle/" + name, import.meta.url),
      "utf8",
    ),
  );
const legacy = readFixture("generated-pilot.json");
const current = readFixture("generated-interactions.json");
const { witness } = current;
const childEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(key),
  ),
);
const dataUrl = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

test("both promoted corpora replay in a process with the supplier blocked", () => {
  const loader = dataUrl(`export function resolve(specifier, context, next) {
    if (specifier === "fast-check") throw new Error("fast-check disabled");
    return next(specifier, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  const run = (script, ...args) =>
    spawnSync(
      process.execPath,
      ["--import", register, "scripts/formatter-oracle/" + script, ...args],
      {
        cwd: root,
        env: childEnvironment,
        encoding: "utf8",
        timeout: 15_000,
      },
    );
  const blocked = run("generate-pilot.mjs", "training", String(witness.seed));
  assert.ifError(blocked.error);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /fast-check disabled/u);
  for (const [name, cases, competing, span] of [
    ["generated-pilot.json", 155, 0, [22, 44]],
    ["generated-interactions.json", 135, 45, [27, 41]],
  ]) {
    const replay = run(
      "generated-case.mjs",
      "test/fixtures/formatter-oracle/" + name,
    );
    assert.ifError(replay.error);
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    const report = JSON.parse(replay.stdout);
    assert.equal(report.complete, true);
    assert.equal(report.cases, cases);
    assert.equal(report.competing, competing);
    const fixture = readFixture(name);
    assert.deepEqual(report.cohortDigests, [
      fixture.training.sha256,
      fixture.challenge.sha256,
    ]);
    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.witness.failures, []);
    assert.deepEqual(report.witness.observation.spans, [span]);
    assert.deepEqual(report.witness.injected, ["formula-endpoint"]);
    assert.deepEqual(report.witness.injectedSpans, [[span[0], span[1] - 1]]);
    if (fixture.witness.original) {
      const { document } = fixture.witness.original;
      const [start, end] = document.expression;
      const { original } = report.witness;
      assert.deepEqual(original.observation.spans, [[start, end]]);
      assert.equal(original.observation.output, document.target);
      assert.equal(original.observation.repeat, document.target);
      assert.deepEqual(original.observation.diagnostics, [
        generatedDiagnostic(document),
      ]);
      assert.deepEqual(original.failures, []);
      assert.deepEqual(original.injected, ["formula-endpoint"]);
      assert.deepEqual(original.injectedSpans, [[start, end - 1]]);
    }
  }
});

test("offline admission rejects substituted corpus and witness provenance", () => {
  const missing = structuredClone(current);
  missing.training.models.pop();
  assert.throws(() => replayGeneratedCorpus(missing), /corpus identity/u);
  assert.throws(
    () => replayGeneratedCorpus({ ...current, witness: legacy.witness }),
    /corpus identity/u,
  );
  const { seed, ...noSeed } = witness;
  assert.equal(seed, current.training.seed);
  assert.throws(() => replayGeneratedWitness(noSeed), /witness identity/u);
  const changed = structuredClone(witness);
  changed.model.amount = "";
  changed.document.amount[1] = changed.document.amount[0];
  assert.throws(() => replayGeneratedWitness(changed), /witness identity/u);
});

test("a correct mandatory finding does not excuse a duplicate or an unexpected finding", () => {
  const { document } = witness;
  const observed = observeGeneratedCase(document);
  assert.deepEqual(generatedFaults(document, observed), []);
  const expected = generatedDiagnostic(document);
  for (const finding of [expected, { ...expected, line: 1 }]) {
    assert.deepEqual(
      generatedFaults(document, {
        ...observed,
        diagnostics: [...observed.diagnostics, finding],
      }),
      ["diagnostic-list"],
    );
  }
  assert.deepEqual(
    generatedFaults(document, { ...observed, diagnostics: [] }),
    ["missing-finding", "diagnostic-list"],
  );
  for (const changed of [
    { column: 2 },
    { message: "Wrong" },
    { severity: "warning" },
    { source: "formatter" },
  ]) {
    assert.deepEqual(
      generatedFaults(document, {
        ...observed,
        diagnostics: [{ ...expected, ...changed }],
      }),
      ["diagnostic-list"],
    );
  }
});

for (const [label, { document }] of [
  ["legacy", legacy.witness],
  ["original adjacent", witness.original],
  ["minimized adjacent", witness],
])
  test(
    label + " witness preserves the mandatory public finding and refused bytes",
    async () => {
      const { input } = document;
      const path = "docs/sentence-example.md";
      for (const [pass, mode] of [
        ["check", "check"],
        ["format", "format"],
        ["repeat", "format"],
        ["recheck", "check"],
      ]) {
        const requestId =
          "generated-witness:" + label.replace(" ", "-") + ":" + pass;
        const report = await processLogicalDocument({
          root,
          path,
          mode,
          requestId,
          content: Buffer.from(input),
        });
        assert.equal(report.exitCode, 1);
        assert.equal(
          report.operationStatus,
          mode === "format" ? "refused" : "completed",
        );
        assert.equal(report.document.requestId, requestId);
        assert.equal(
          Buffer.from(report.document.contentBase64, "base64").toString("utf8"),
          input,
        );
        assert.deepEqual(report.writtenPaths, []);
        assert.deepEqual(report.diagnostics, [
          generatedDiagnostic(document, path),
        ]);
      }
    },
  );
