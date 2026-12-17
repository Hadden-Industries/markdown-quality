// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  generatedFaults,
  observeGeneratedCase,
  renderGeneratedCase,
  replayGeneratedWitness,
} from "../scripts/formatter-oracle/generated-case.mjs";
import {
  generatePilot,
  reduceEndpointWitness,
} from "../scripts/formatter-oracle/generate-pilot.mjs";
import { processLogicalDocument } from "../src/quality.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixturePath = "test/fixtures/formatter-oracle/generated-pilot.json";
const childEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(key),
  ),
);
const { schemaVersion, supplierVersion, training, challenge, witness } =
  JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/formatter-oracle/generated-pilot.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

function renderTuple([amount, expression, frame]) {
  return renderGeneratedCase({ amount, expression, frame });
}

function corpusIdentity(documents) {
  // json-identity-contract: digest; owner: formatter oracle; reason: The promoted cohort binds ordered source and expectation tuples.
  const bytes = JSON.stringify(
    documents.map(({ input, target, expression, amount, mandatory }) => [
      input,
      target,
      expression,
      amount,
      mandatory.rule,
      mandatory.line,
    ]),
  );
  return createHash("sha256").update(bytes).digest("hex");
}

test("fixed seeds preserve independent training and challenge inputs", async () => {
  assert.equal(schemaVersion, 1);
  assert.equal(supplierVersion, "5.0.0");
  assert.equal(training.seed, 0x5e17c0de);
  assert.equal(challenge.seed, training.seed + 2);
  assert.equal(witness.seed, training.seed);
  const prior = await generatePilot(training.seed);
  const same = await generatePilot(training.seed);
  const changed = await generatePilot(training.seed + 1);
  assert.deepEqual(prior, same);
  assert.notDeepEqual(prior, changed);
  const heldOut = await generatePilot(challenge.seed, { challenge: true });
  const seen = new Set();
  for (const [cohort, samples] of [
    [training, prior],
    [challenge, heldOut],
  ]) {
    assert.equal(samples.length, cohort.sampled);
    const distinct = new Map();
    for (const { document } of samples) {
      if (distinct.has(document.input))
        assert.deepEqual(distinct.get(document.input), document);
      else distinct.set(document.input, document);
    }
    const expected = cohort.models.map(renderTuple);
    assert.deepEqual([...distinct.values()], expected);
    assert.equal(corpusIdentity(expected), cohort.sha256);
    for (const document of expected) {
      assert(
        !seen.has(document.input),
        "Training and challenge must be distinct",
      );
      seen.add(document.input);
    }
  }
});

test("the stored corpus replays against independent raw roles without generating", () => {
  for (const { models } of [training, challenge]) {
    const documents = models.map(renderTuple);
    for (const document of documents)
      assert.deepEqual(
        generatedFaults(document, observeGeneratedCase(document)),
        [],
        document.input,
      );
  }
  assert.deepEqual(replayGeneratedWitness(witness).failures, []);
});

test("the reducer keeps the endpoint fault and the independent amount", async () => {
  const reduced = await reduceEndpointWitness(witness.seed);
  assert.deepEqual(reduced, witness);
  assert(reduced.shrinks > 0);
  const repeated = await reduceEndpointWitness(witness.seed, witness.path);
  assert.deepEqual(repeated.document, witness.document);
  assert.deepEqual(repeated.model, witness.model);
  const observation = observeGeneratedCase(witness.document);
  const [start, end] = witness.document.expression;
  assert.deepEqual(
    generatedFaults(witness.document, {
      ...observation,
      spans: [[start, end - 1]],
    }),
    [witness.injectedFault],
  );
});

test("the nested commands expose deterministic generation and offline replay", () => {
  const run = (script, ...args) =>
    spawnSync(
      process.execPath,
      ["scripts/formatter-oracle/" + script, ...args],
      {
        cwd: root,
        env: childEnvironment,
        encoding: "utf8",
        timeout: 15_000,
      },
    );
  const generation = run(
    "generate-pilot.mjs",
    "witness",
    String(witness.seed),
    witness.path,
  );
  assert.ifError(generation.error);
  assert.equal(generation.status, 0, generation.stdout);
  assert.deepEqual(JSON.parse(generation.stdout).document, witness.document);
  const replay = run("generated-case.mjs", fixturePath);
  assert.ifError(replay.error);
  assert.equal(replay.status, 0, replay.stdout);
  assert.deepEqual(JSON.parse(replay.stdout).failures, []);
  const refused = run("generate-pilot.mjs", "witness", "invalid");
  assert.ifError(refused.error);
  assert.equal(refused.status, 2);
  assert.equal(JSON.parse(refused.stdout).complete, false);
});

test("the minimized witness preserves the mandatory public finding and refused bytes", async () => {
  const { input, mandatory } = witness.document;
  const path = "docs/sentence-example.md";
  for (const [pass, mode] of [
    ["check", "check"],
    ["format", "format"],
    ["repeat", "format"],
    ["recheck", "check"],
  ]) {
    const requestId = "generated-witness:" + pass;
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
    assert.deepEqual(
      report.diagnostics.map(({ rule, line }) => ({ rule, line })),
      [mandatory],
    );
  }
});
