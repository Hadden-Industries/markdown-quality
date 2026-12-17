// SPDX-License-Identifier: AGPL-3.0-only
// Explicit development generation and witness reduction. Ordinary replay uses generated-case.mjs.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { expressionDerivations } from "../../test/dollar-grammar-cases.js";
import {
  generatedFaults,
  renderGeneratedCase,
  shortenGeneratedEndpoint,
} from "./generated-case.mjs";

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

function requireSeed(seed) {
  assert(
    Number.isInteger(seed) && seed >= -0x80000000 && seed <= 0x7fffffff,
    "Use a signed 32-bit seed",
  );
}

export async function generatePilot(seed, { challenge = false } = {}) {
  requireSeed(seed);
  const cells = modelsFor(challenge);
  const sample = await fc.sample(
    fc.oneof(
      ...cells.map(({ cell, models }) =>
        fc.constantFrom(...models.map((model) => ({ cell, model }))),
      ),
    ),
    {
      seed,
      numRuns: seedSampleSize,
    },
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
  return {
    sampled: sample.length,
    required: cells.map(({ cell }) => cell),
    filled: filled.map(({ cell }) => cell),
    models: [...selected.values()],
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
    seed,
    path,
    numRuns: seedSampleSize,
    ...(path === undefined ? {} : { endOnFailure: true }),
    noDefaultPlugins: true,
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

function reportCause(cause) {
  if (cause instanceof Error)
    return { type: cause.name, message: cause.message };
  if (cause === null) return { type: "null", value: null };
  const type = typeof cause;
  if (type === "string" || type === "boolean") return { type, value: cause };
  if (type === "number" || type === "bigint" || type === "symbol")
    return { type, value: String(cause) };
  return { type };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [mode, seedText, path] = process.argv.slice(2);
    assert(
      typeof seedText === "string" && /^-?\d+$/u.test(seedText),
      "Supply an integer seed",
    );
    const seed = Number(seedText);
    assert(
      process.argv.length <= 5 && (path === undefined || mode === "witness"),
      "Supply a path only when replaying a witness",
    );
    assert(
      ["training", "challenge", "witness"].includes(mode),
      "Choose training, challenge, or witness",
    );
    const result =
      mode === "witness"
        ? await reduceEndpointWitness(seed, path)
        : await generatePilot(seed, { challenge: mode === "challenge" });
    console.log(JSON.stringify(result));
  } catch (error) {
    const failure = reportCause(error);
    let cause = failure.message === undefined ? failure : undefined;
    if (error instanceof Error && Object.hasOwn(error, "cause"))
      cause = reportCause(error.cause);
    console.log(
      JSON.stringify({
        complete: false,
        error: failure.message ?? "Generator failed",
        cause,
      }),
    );
    process.exitCode = 2;
  }
}
