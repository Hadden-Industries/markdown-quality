// SPDX-License-Identifier: AGPL-3.0-only
// Explicit development generation and witness reduction. Ordinary replay uses generated-case.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { expressionDerivations } from "../../test/dollar-grammar-cases.js";
import {
  generatedIdentity,
  generatedFaults,
  renderGeneratedCase,
  shortenGeneratedEndpoint,
} from "./generated-corpus.mjs";

const amounts = ["$10/month", "$.50/day", "$10k/year"];
const contexts = {
  isolated: { separator: ".\n", frame: ["Compute ", "."] },
  adjacent: { separator: ", ", frame: ["compute (", ")."] },
};
const families = {
  training: ["sine", "ratio", "limit", "conditional", "addition"],
  challenge: ["radical-balance", "bar-relation"],
};

function challengeDerivations() {
  return ["y", "t", "z"].flatMap((atom) => [
    {
      family: "radical-balance",
      expression: `$g(${atom})  +  \\sqrt{${atom}^2 + 3}  =  0$`,
    },
    {
      family: "bar-relation",
      expression: `$|g((${atom}+1)/2)|  ≠  h(${atom})$`,
    },
  ]);
}

function modelsFor(challenge) {
  const derivations = challenge
    ? challengeDerivations()
    : [...expressionDerivations()];
  return families[challenge ? "challenge" : "training"].flatMap((family) =>
    amounts.flatMap((amount) =>
      Object.entries(contexts).map(([context, structure]) => ({
        cell: `${family}/${amount}/${context}`,
        models: derivations
          .filter((row) => row.family === family)
          .map((row) => ({
            ...row,
            amount,
            ...structure,
            frame: [...structure.frame],
            competing: context === "adjacent" && !/^\$\d/u.test(row.expression),
          })),
      })),
    ),
  );
}

export const seedSampleSize = 80;

function campaignProvenance(options, challenge, models) {
  const fingerprint = (path) =>
    createHash("sha256")
      .update(readFileSync(new URL(path, import.meta.url)))
      .digest("hex");
  const {
    seed,
    path,
    numRuns,
    verbose,
    maxSkipsPerRun,
    examples,
    endOnFailure,
    noDefaultPlugins,
    noGlobalPlugins,
  } = options;
  return {
    seed,
    mode: challenge ? "challenge" : "training",
    supplierVersion: fc.__version,
    parameters: {
      path,
      numRuns,
      verbose,
      maxSkipsPerRun,
      examples,
      endOnFailure,
      noDefaultPlugins,
      noGlobalPlugins,
      randomType: "supplier-default",
    },
    generatorSha256: fingerprint("./pilot-generation.mjs"),
    rendererSha256: fingerprint("./generated-corpus.mjs"),
    termsSha256: fingerprint("../../test/dollar-grammar-cases.js"),
    lockSha256: fingerprint("../../package-lock.json"),
    orderedCohortSha256: generatedIdentity(models),
  };
}

function campaignOptions(seed, path) {
  // fast-check merges caller options with the host's global settings.
  // Use the pinned supplier's default random generator and no host plugins.
  return {
    seed,
    randomType: undefined,
    path: path ?? "",
    numRuns: seedSampleSize,
    verbose: 0,
    maxSkipsPerRun: 100,
    examples: [],
    endOnFailure: path !== undefined,
    noDefaultPlugins: true,
    noGlobalPlugins: true,
    plugins: [],
  };
}

function requireSeed(seed) {
  assert(
    Number.isInteger(seed) && seed >= -0x80000000 && seed <= 0x7fffffff,
    "Use a signed 32-bit seed",
  );
}

export async function generatePilot(seed, { challenge = false } = {}) {
  requireSeed(seed);
  const cells = modelsFor(challenge);
  const options = campaignOptions(seed);
  const sample = await fc.sample(
    fc.oneof(
      ...cells.map(({ cell, models }) =>
        fc.constantFrom(...models.map((model) => ({ cell, model }))),
      ),
    ),
    options,
  );
  const covered = new Set(sample.map(({ cell }) => cell));
  const filled = cells.filter(({ cell }) => !covered.has(cell));
  // A limit with a numeric-leading term cannot also exercise endpoint
  // competition. The fixed first variant is nonnumeric for that family.
  const selected = new Map();
  for (const { model } of [
    ...cells.map(({ models }) => ({ model: models[0] })),
    ...sample,
  ]) {
    const document = renderGeneratedCase(model);
    selected.set(document.input, { model, document });
  }
  const models = [...selected.values()];
  return {
    provenance: campaignProvenance(options, challenge, models),
    sampled: sample.length,
    required: cells.map(({ cell }) => cell),
    filled: filled.map(({ cell }) => cell),
    models,
  };
}

export async function reduceEndpointWitness(seed, path) {
  requireSeed(seed);
  if (path !== undefined) {
    assert(
      typeof path === "string" &&
        path.length <= 64 &&
        /^(?:0|[1-9]\d*)(?::(?:0|[1-9]\d*))*$/u.test(path) &&
        path
          .split(":")
          .every((component) => Number.isSafeInteger(Number(component))) &&
        Number(path.split(":")[0]) < seedSampleSize,
      "Path must use bounded canonical campaign indices",
    );
  }
  const competitors = modelsFor(false)
    .flatMap(({ models }) => models)
    .filter(({ competing, family }) => competing && family === "sine");
  let original;
  let unrelatedFailure;
  const expectedFault = new Error("Injected formula endpoint fault");
  const property = fc.property(fc.constantFrom(...competitors), (model) => {
    try {
      const row = renderGeneratedCase(model);
      original ??= { model: structuredClone(model), document: row };
      const mutated = shortenGeneratedEndpoint(row);
      assert.deepEqual(generatedFaults(row, mutated), ["formula-endpoint"]);
    } catch (error) {
      // The final shrunk value can have the right fault even when an earlier
      // value failed for a different reason. Preserve the first cause.
      unrelatedFailure ??= { cause: error };
      throw error;
    }
    throw expectedFault;
  });
  async function measuredWitness(path) {
    let details;
    try {
      details = await runWitness(property, seed, path);
    } finally {
      if (unrelatedFailure)
        throw new Error(
          "Endpoint campaign failed for an unrelated reason",
          unrelatedFailure,
        );
    }
    assert(
      details?.failed &&
        details.errorInstance === expectedFault &&
        details.counterexample?.length === 1,
      "A minimized endpoint counterexample is required",
    );
    return details;
  }
  const details = await measuredWitness();
  if (path !== undefined) {
    assert.equal(
      path,
      details.counterexamplePath,
      "Path must match the bounded seed campaign",
    );
    const replay = await measuredWitness(path);
    assert.deepEqual(replay.counterexample, details.counterexample);
  }
  const [model] = details.counterexample;
  return {
    schemaVersion: 2,
    seed: details.seed,
    path: details.counterexamplePath,
    shrinks: details.numShrinks,
    injectedFault: "formula-endpoint",
    original,
    model,
    document: renderGeneratedCase(model),
  };
}

async function runWitness(property, seed, path) {
  let details;
  await fc.assert(property, {
    ...campaignOptions(seed, path),
    plugins: [
      () => ({
        onAllRunsComplete(result) {
          details = result;
        },
      }),
    ],
  });
  return details;
}
