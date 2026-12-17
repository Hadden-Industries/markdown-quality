// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import {
  expandSnapperPilot,
  readSnapperPilot,
} from "../scripts/formatter-oracle/snapper-pilot.mjs";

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
  const conflictingScope = invalid();
  conflictingScope.later.profile = "Width 16 with safety checks on.";
  assert.throws(() => expandSnapperPilot(conflictingScope), /execution scope/u);
  const omittedLimits = invalid();
  omittedLimits.nativeExtraction.limits = [];
  assert.throws(() => expandSnapperPilot(omittedLimits), /execution scope/u);
  const falseFingerprint = invalid();
  falseFingerprint.verification.payloads.markdownMatrix.sha256 = "0".repeat(64);
  assert.throws(
    () => expandSnapperPilot(falseFingerprint),
    /Declared pilot fingerprints/u,
  );
  const missingFingerprints = invalid();
  delete missingFingerprints.verification;
  assert.throws(
    () => expandSnapperPilot(missingFingerprints),
    /Declared pilot fingerprints/u,
  );
  const truncatedWrapper = invalid();
  truncatedWrapper.matrix.wrappers[2] = "“”ignored";
  assert.throws(
    () => expandSnapperPilot(truncatedWrapper),
    /two-string delimiter pairs/u,
  );
  const invalidAxis = invalid();
  invalidAxis.matrix.prefixes[0] = [];
  assert.throws(
    () => expandSnapperPilot(invalidAxis),
    /string-valued matrix axis/u,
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
  // Snapper's glue keeps a module-level WASM instance.
  const worker = new Worker(
    new URL(
      "../scripts/formatter-oracle/snapper-pilot-worker.mjs",
      import.meta.url,
    ),
  );
  let report;
  worker.once("message", (value) => {
    report = value;
  });
  const [code] = await once(worker, "exit");
  assert.equal(code, 0);
  assert.deepEqual(report, { observations: 156 });
});

test("the verified pilot worker does not execute a substituted adapter helper", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, next) {
        const result = next(url, context);
        if (!url.endsWith("/src/wasm-tool.js")) return result;
        const code = String(result.source);
        const source = code.replace("version = glue.version();", "version = identity.version;");
        if (source === code) throw new Error("Missing helper substitution control");
        console.log("Unverified adapter helper loaded");
        return { ...result, source };
      },
    });
    console.log("Adapter helper substitution armed");
  `;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "data:text/javascript," + encodeURIComponent(hook),
      "--test",
      "--test-name-pattern=^checkout Snapper meets",
      "test/formatter-oracle-import.test.js",
    ],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env,
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Adapter helper substitution armed/u);
  assert.doesNotMatch(result.stdout, /Unverified adapter helper loaded/u);
});
