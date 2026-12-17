// SPDX-License-Identifier: AGPL-3.0-only
// The document model and replay have no generator dependency.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "../../src/analysis.js";
import { inlineExpressions } from "../../src/literal-protection.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../../src/sentence-layout.js";

export function renderGeneratedCase({
  amount,
  expression,
  frame: [prefix, suffix],
}) {
  const pricePrefix = "Price: ";
  const before = pricePrefix + amount + ".\n" + prefix;
  const beforeFinding = before + expression + suffix + "\n\n";
  const input = beforeFinding + "Alpha!Beta.\n";
  return {
    input,
    expression: [before.length, before.length + expression.length],
    amount: [pricePrefix.length, pricePrefix.length + amount.length],
    mandatory: { rule: "fused", line: beforeFinding.split("\n").length },
    target: input,
  };
}

export function observeGeneratedCase({ input }) {
  const tree = parse(input);
  const output = formatSentences(input, tree);
  return {
    spans: [...inlineExpressions(input)].map(({ start, end }) => [start, end]),
    diagnostics: auditSentenceLayout(input, tree).map(({ rule, line }) => ({
      rule,
      line,
    })),
    output,
    repeat: formatSentences(output, parse(output)),
  };
}

export function generatedFaults(document, observation) {
  const failures = [];
  const [start, end] = document.expression;
  const [amountStart, amountEnd] = document.amount;
  const [span] = observation.spans;
  if (observation.spans.length !== 1 || span[0] !== start || span[1] !== end)
    failures.push("formula-endpoint");
  if (
    observation.spans.some(
      ([left, right]) => left < amountEnd && right > amountStart,
    )
  )
    failures.push("amount-contained");
  if (
    !observation.diagnostics.some(
      ({ rule, line }) =>
        rule === document.mandatory.rule && line === document.mandatory.line,
    )
  )
    failures.push("missing-finding");
  if (observation.output !== document.target) failures.push("target");
  if (observation.repeat !== observation.output) failures.push("convergence");
  return failures;
}

export function replayGeneratedWitness(witness) {
  assert.equal(witness.schemaVersion, 1, "Generated witness schema");
  assert.equal(
    witness.injectedFault,
    "formula-endpoint",
    "Approved witness obligation",
  );
  const expected = renderGeneratedCase(witness.model);
  assert.deepEqual(
    expected,
    witness.document,
    "Stored witness belongs to this model",
  );
  const observation = observeGeneratedCase(expected);
  return { observation, failures: generatedFaults(expected, observation) };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    assert.equal(process.argv.length, 3, "Supply the recorded witness file");
    const fixture = JSON.parse(readFileSync(process.argv[2], "utf8"));
    assert.equal(fixture.schemaVersion, 1, "Generated pilot schema");
    const result = replayGeneratedWitness(fixture.witness);
    console.log(JSON.stringify({ complete: true, ...result }));
    process.exitCode = Number(result.failures.length > 0);
  } catch (error) {
    console.log(JSON.stringify({ complete: false, error: error.message }));
    process.exitCode = 2;
  }
}
