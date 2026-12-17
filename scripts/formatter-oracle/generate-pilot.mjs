// SPDX-License-Identifier: AGPL-3.0-only
// Explicit development generation and witness reduction. Ordinary replay uses generated-case.mjs.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { expressionCases } from "../../test/dollar-grammar-cases.js";
import { generatedFaults, renderGeneratedCase } from "./generated-case.mjs";

const amounts = ["$10/month", "$.50/day", "$10k/year"];
const trainingFrames = [
  ["Use ", "."],
  ["Compute (", ")."],
];
const challengeFrames = [
  ["Measure ", "."],
  ["Verify (", ")."],
];
const selectedEquations = [
  ...new Set(
    Array.from(expressionCases(), ({ input, spans: [[start, end]] }) =>
      input.slice(start, end),
    ),
  ),
];
export const seedSampleSize = 80;

function documentModel(challenge) {
  const frame = challenge ? challengeFrames : trainingFrames;
  return fc.record({
    amount: fc.constantFrom(...amounts),
    expression: fc.constantFrom(...selectedEquations),
    frame: fc.constantFrom(...frame),
  });
}

function requireSeed(seed) {
  assert(
    Number.isInteger(seed) && seed >= -0x80000000 && seed <= 0x7fffffff,
    "Use a signed 32-bit seed",
  );
}

export async function generatePilot(seed, { challenge = false } = {}) {
  requireSeed(seed);
  const models = await fc.sample(documentModel(challenge), {
    seed,
    numRuns: seedSampleSize,
  });
  return models.map((model) => ({
    model,
    document: renderGeneratedCase(model),
  }));
}

export async function reduceEndpointWitness(seed, path) {
  requireSeed(seed);
  const property = fc.property(documentModel(false), (model) => {
    const row = renderGeneratedCase(model);
    const [start, end] = row.expression;
    const mutated = {
      spans: [[start, end - 1]],
      diagnostics: [row.mandatory],
      output: row.target,
      repeat: row.target,
    };
    const failures = generatedFaults(row, mutated);
    return failures.length !== 1 || failures[0] !== "formula-endpoint";
  });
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
  assert(
    details?.failed && details.counterexample?.length === 1,
    "A minimized endpoint counterexample is required",
  );
  const [model] = details.counterexample;
  return {
    schemaVersion: 1,
    seed: details.seed,
    path: details.counterexamplePath,
    shrinks: details.numShrinks,
    injectedFault: "formula-endpoint",
    model,
    document: renderGeneratedCase(model),
  };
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
    console.log(JSON.stringify({ complete: false, error: error.message }));
    process.exitCode = 2;
  }
}
