// SPDX-License-Identifier: AGPL-3.0-only
// The document model and replay have no generator dependency.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse } from "../../src/analysis.js";
import {
  isLiteralParagraph,
  expressionCandidates,
  expressionGap,
  inlineExpressions,
} from "../../src/literal-protection.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../../src/sentence-layout.js";
import { expectedOracleDiagnostic } from "./diagnostic.mjs";

export function renderGeneratedCase({
  amount,
  expression,
  frame: [prefix, suffix],
  separator = ".\n",
}) {
  const pricePrefix = "Price: ";
  const before = pricePrefix + amount + separator + prefix;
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

// Preserve the production text-node boundary even when a promoted document
// includes multiple paragraphs, inline wrappers, hard breaks or displays.
function* formulaRanges(input, tree, scan) {
  const pending = [{ node: tree, quoted: false, heading: false }];
  while (pending.length) {
    const { node, quoted, heading } = pending.pop();
    if (isLiteralParagraph(input, node)) continue;
    // GFM autolink recovery can split decoded text into synthetic leaves.
    // Only scan authored ranges, including siblings of a recovered link.
    if (node.type === "text" && node.position) {
      yield* scan(
        input,
        node.position.start.offset,
        node.position.end.offset,
        quoted || heading ? undefined : expressionGap,
      );
    }
    for (let i = (node.children?.length ?? 0) - 1; i >= 0; i--)
      pending.push({
        node: node.children[i],
        quoted: quoted || node.type === "blockquote",
        heading: heading || node.type === "heading",
      });
  }
}

export function observeGeneratedCase({ input }) {
  const tree = parse(input);
  const output = formatSentences(input, tree);
  return {
    spans: [...formulaRanges(input, tree, inlineExpressions)].map(
      ({ start, end }) => [start, end],
    ),
    diagnostics: auditSentenceLayout(input, tree),
    output,
    repeat: formatSentences(output, parse(output)),
  };
}

export function hasCompetingEndpoints(document) {
  const [amountStart] = document.amount;
  const [start, end] = document.expression;
  let priceEdge = false;
  for (const edge of formulaRanges(
    document.input,
    parse(document.input),
    expressionCandidates,
  )) {
    if (edge.start === amountStart && edge.end === start + 1) priceEdge = true;
    if (edge.start === start && edge.end === end) return priceEdge;
  }
  return false;
}

export function generatedDiagnostic({ mandatory: { rule, line } }, path) {
  // Every promoted model retains the unspaced Alpha!Beta. paragraph.
  return expectedOracleDiagnostic(rule, line, "sentence", path, "info");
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
  if (
    !isDeepStrictEqual(observation.diagnostics, [generatedDiagnostic(document)])
  )
    failures.push("diagnostic-list");
  if (observation.output !== document.target) failures.push("target");
  if (observation.repeat !== observation.output) failures.push("convergence");
  return failures;
}

export function shortenGeneratedEndpoint(document) {
  const [start, end] = document.expression;
  return {
    spans: [[start, end - 1]],
    diagnostics: [generatedDiagnostic(document)],
    output: document.target,
    repeat: document.target,
  };
}

export function generatedIdentity(value) {
  // json-identity-contract: digest; owner: formatter oracle; reason: Ordered JSON model, provenance and expected facts form the promoted identity.
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const approvedWitnesses = {
  1: "3689b68db0a87d8e2b2f69014ec22b77cc19848f537acad87a454fc57f459f29",
  2: "8c6b56aaeda52b1a39c831c1093457a4d67abd259ffb87da11ce281824ea46fe",
};
const approvedCorpora = {
  1: "deebb76788454a8f1ac2c54069580a7f37da203232e580ac214de9d39451377a",
  2: "49fcf5fcb3aff6466f719ff73eb313fcbed92cb37838b0ee5c037c7cb8489233",
};

export function replayGeneratedWitness(witness) {
  assert.equal(
    generatedIdentity(witness),
    approvedWitnesses[witness.schemaVersion],
    "Unrecognized promoted witness identity",
  );
  const minimized = replayWitnessCase(witness, witness.injectedFault);
  if (!witness.original) return minimized;
  return {
    ...minimized,
    original: replayWitnessCase(witness.original, witness.injectedFault),
  };
}

function replayWitnessCase({ model, document }, injectedFault) {
  const expected = renderGeneratedCase(model);
  assert.deepEqual(expected, document, "Stored witness belongs to this model");
  const observation = observeGeneratedCase(expected);
  const failures = generatedFaults(expected, observation);
  if (model.competing && !hasCompetingEndpoints(expected))
    failures.push("candidate-overlap");
  const mutation = shortenGeneratedEndpoint(expected);
  const injected = generatedFaults(expected, mutation);
  assert.deepEqual(injected, [injectedFault], "Stored injected failure");
  return { observation, failures, injected, injectedSpans: mutation.spans };
}

function renderedCohortIdentity(rows, schemaVersion) {
  return generatedIdentity(
    schemaVersion === 1
      ? rows.map(
          ({ document: { input, target, expression, amount, mandatory } }) => [
            input,
            target,
            expression,
            amount,
            mandatory.rule,
            mandatory.line,
          ],
        )
      : rows,
  );
}

export function replayGeneratedCorpus(fixture) {
  assert.equal(
    generatedIdentity(fixture),
    approvedCorpora[fixture.schemaVersion],
    "Unrecognized promoted corpus identity",
  );
  const cases = [];
  const cohortDigests = [];
  for (const { models, sha256 } of [fixture.training, fixture.challenge]) {
    const rendered = models.map((stored) => {
      const model = Array.isArray(stored)
        ? { amount: stored[0], expression: stored[1], frame: stored[2] }
        : stored;
      return { model, document: renderGeneratedCase(model) };
    });
    const digest = renderedCohortIdentity(rendered, fixture.schemaVersion);
    assert.equal(digest, sha256, "Rendered corpus identity changed");
    cohortDigests.push(digest);
    for (const { model, document } of rendered) {
      const failures = generatedFaults(
        document,
        observeGeneratedCase(document),
      );
      const competing = hasCompetingEndpoints(document);
      if (model.competing !== undefined && model.competing !== competing)
        failures.push("candidate-overlap");
      cases.push({ ...document, competing, failures });
    }
  }
  const witness = replayGeneratedWitness(fixture.witness);
  const failures = cases.filter((row) => row.failures.length);
  return {
    cases: cases.length,
    cohortDigests,
    competing: cases.filter((row) => row.competing).length,
    failures,
    witness,
  };
}
