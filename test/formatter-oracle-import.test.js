// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { compareCase } from "../scripts/compare-formatters.mjs";
import { assessObservation } from "../scripts/formatter-oracle-contract.mjs";
import {
  expandSnapperPilot,
  readSnapperPilot,
} from "../scripts/formatter-oracle/snapper-pilot.mjs";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { resolveSnapperTool } from "../src/snapper-tool.js";
import { createSnapperRuntime } from "../src/wasm-tool.js";

const fixtureUrl = new URL(
  "./fixtures/formatter-oracle/snapper-pilot.json",
  import.meta.url,
);

test("the portable pilot retains the six ordered input and expectation fingerprints", () => {
  const pilot = readSnapperPilot();
  assert.deepEqual(
    Object.values(pilot).map((rows) => rows.length),
    [864, 24, 7, 895, 96, 60],
  );
  const invalid = () => JSON.parse(readFileSync(fixtureUrl, "utf8"));
  const duplicate = invalid();
  duplicate.later.pairs[1] = duplicate.later.pairs[0];
  assert.throws(() => expandSnapperPilot(duplicate), /laterPairs identity/u);
  const reassigned = invalid();
  const [, second] = reassigned.direct.aliases;
  [second.test, reassigned.direct.aliases[0].test] = [
    reassigned.direct.aliases[0].test,
    second.test,
  ];
  assert.throws(
    () => expandSnapperPilot(reassigned),
    /provenance and alias identity/u,
  );
});

test("the nested pilot command propagates fixture admission failures", () => {
  const run = (args = []) =>
    spawnSync(
      process.execPath,
      ["scripts/formatter-oracle/snapper-pilot.mjs", ...args],
      {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        encoding: "utf8",
        timeout: 10_000,
      },
    );
  const healthy = run();
  assert.ifError(healthy.error);
  assert.equal(healthy.status, 0, healthy.stdout);
  assert.equal(JSON.parse(healthy.stdout).counts.allInputs, 895);
  const refused = run(["package.json"]);
  assert.ifError(refused.error);
  assert.equal(refused.status, 2);
  assert.equal(JSON.parse(refused.stdout).complete, false);
});

test("the source verification command rejects missing source roots", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = spawnSync(
    process.execPath,
    ["scripts/formatter-oracle/snapper-pilot-sources.mjs", "test", "test"],
    { cwd: root, encoding: "utf8", timeout: 10_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).complete, false);
});

test("checkout Snapper meets the raw quotation and authored controls", async () => {
  const { quotationPairs, authoredQuotationInputs } = readSnapperPilot();
  const tool = resolveSnapperTool();
  assert.equal(
    tool.wasmSha256,
    "336241cb53be79a6ba4b7ee5a7b496ecb07fac63e6178ab809191bb5c7e27717",
  );
  const runtime = await createSnapperRuntime(tool);
  const cases = quotationPairs.concat(
    authoredQuotationInputs.map((input) => [input, input]),
  );
  const measure = (text) => ({
    ...runtime.check(text, limits, limits.maxSentenceFormatterOutputBytes)
      .report,
    output: runtime.format(text, limits),
  });
  for (const [index, [input, target]] of cases.entries()) {
    const item = { id: String(index + 1), input, target, line: 0 };
    const { candidate } = await compareCase(
      { ...item, stage: "sentence", expected: { output: target } },
      () => ({ output: target }),
      measure,
    );
    assert.equal(candidate.status, "completed", item.id);
    assert.deepEqual(
      assessObservation(
        item,
        {
          input,
          output: candidate.first.output,
          repeat: candidate.repeat.output,
          wouldReformat: candidate.first.wouldReformat,
          diagnostics: candidate.first.diagnostics,
          repeatedDiagnostics: candidate.repeat.diagnostics,
          repeatWouldReformat: candidate.repeat.wouldReformat,
          preserved: candidate.preserved,
        },
        "snapper",
      ),
      [],
      "pilot input " + item.id,
    );
  }
});
