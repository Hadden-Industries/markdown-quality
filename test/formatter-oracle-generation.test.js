// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import {
  generatePilot,
  reduceEndpointWitness,
} from "../scripts/formatter-oracle/generate-pilot.mjs";
import {
  generatedIdentity,
  hasCompetingEndpoints,
  renderGeneratedCase,
} from "../scripts/formatter-oracle/generated-case.mjs";

const { supplierVersion, training, challenge, witness } = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/formatter-oracle/generated-interactions.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const amounts = ["$10/month", "$.50/day", "$10k/year"];
const trainingFamilies = ["sine", "ratio", "limit", "conditional", "addition"];
const challengeFamilies = ["radical-balance", "bar-relation"];

test("fixed seeds preserve distinct derivations and the promoted cohort", async () => {
  assert.equal(supplierVersion, "5.0.0");
  assert.equal(training.seed, 0x5e17c0de);
  assert.equal(challenge.seed, training.seed + 2);
  assert.equal(witness.seed, training.seed);
  const a = await generatePilot(training.seed);
  assert.deepEqual(await generatePilot(training.seed), a);
  assert.notDeepEqual(await generatePilot(training.seed + 1), a);
  const b = await generatePilot(challenge.seed, { challenge: true });
  const seenInputs = new Set();
  const trainedEquations = new Set(
    training.models.map(({ expression }) => expression),
  );
  assert(
    challenge.models.every(
      ({ expression }) => !trainedEquations.has(expression),
    ),
  );
  for (const [run, promoted, families] of [
    [a, training, trainingFamilies],
    [b, challenge, challengeFamilies],
  ]) {
    assert.equal(run.sampled, 80);
    assert.deepEqual(run.filled, promoted.filled);
    assert.deepEqual(
      run.models.map(({ model }) => model),
      promoted.models,
    );
    assert.equal(generatedIdentity(run.models), promoted.sha256);
    const required = families.flatMap((f) =>
      amounts.flatMap((a) =>
        ["isolated", "adjacent"].map((c) => [f, a, c].join("/")),
      ),
    );
    assert.deepEqual(run.required, required);
    assert.deepEqual(promoted.required, required);
    const covered = new Set();
    const competing = new Set();
    for (const { document, model } of run.models) {
      assert(!seenInputs.has(document.input), "Duplicate rendered source");
      seenInputs.add(document.input);
      const context = model.separator.includes("\n") ? "isolated" : "adjacent";
      const { children } = fromMarkdown(document.input);
      assert.deepEqual(
        children.map(({ type }) => type),
        ["paragraph", "paragraph"],
      );
      assert.equal(children[1].position.start.line, document.mandatory.line);
      assert(document.expression[1] <= children[0].position.end.offset);
      const cell = [model.family, model.amount, context].join("/");
      covered.add(cell);
      if (hasCompetingEndpoints(document)) competing.add(cell);
      assert.equal(
        hasCompetingEndpoints(document),
        model.competing,
        document.input,
      );
    }
    assert.deepEqual([...covered].sort(), required.toSorted());
    const possibleCompetition = required.filter(
      (cell) =>
        cell.endsWith("/adjacent") &&
        !/^(?:addition|conditional)\//u.test(cell),
    );
    assert.deepEqual([...competing].sort(), possibleCompetition.toSorted());
  }
});

test("endpoint reduction keeps an actual overlap, seed and canonical replay path", async () => {
  const reduced = await reduceEndpointWitness(witness.seed);
  assert.deepEqual(reduced, witness);
  assert(reduced.shrinks > 0);
  assert.deepEqual(
    await reduceEndpointWitness(witness.seed, witness.path),
    witness,
  );
  for (const attempted of ["1.5", "0::", "80", "0:00", "90000000", "0"]) {
    await assert.rejects(
      reduceEndpointWitness(witness.seed, attempted),
      /bounded (?:canonical campaign indices|seed campaign)/u,
    );
  }
  assert.notDeepEqual(reduced.original.model, witness.model);
  assert.equal(reduced.original.model.family, witness.model.family);
  for (const row of [reduced.original, reduced]) {
    assert.deepEqual(renderGeneratedCase(row.model), row.document);
    assert(hasCompetingEndpoints(row.document));
  }
});
