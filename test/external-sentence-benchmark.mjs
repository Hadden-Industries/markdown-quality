// SPDX-License-Identifier: AGPL-3.0-only
// Run with node test/external-sentence-benchmark.mjs to list differences.
// The Markdown pairs and linguistic labels are independent observations.
// They define neither our Markdown dialect nor a new formatting preset.
import { parentPort } from "node:worker_threads";
import { compareCase } from "../scripts/compare-formatters.mjs";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { resolveSnapperTool } from "../src/snapper-tool.js";
import { createSnapperRuntime } from "../src/wasm-tool.js";
import { externalCases } from "./external-sentence-corpus.js";

const snapper = await createSnapperRuntime(resolveSnapperTool());
const tool = resolveEngineTool();
const standard = createSentenceRuntime(tool);
const toml = createSentenceRuntime(tool, { syntax: { frontmatter: "toml" } });
const observe = (engine) => (text) => ({ output: engine.format(text, limits) });

// Compare line positions only where all three strings have the same
// non-whitespace characters. Report other edits separately (for example
// insertion of Markdown container markers). Never treat those as ties.
function gaps(text) {
  const breaks = new Set();
  let content = "";
  for (const ch of text) {
    if (ch === "\n") breaks.add(content.length);
    else if (!/[ \r\t]/u.test(ch)) content += ch;
  }
  breaks.delete(0);
  breaks.delete(content.length);
  return { content, breaks };
}

function compareBreaks(stats, row, oldText, newText) {
  const gold = gaps(row.expected.output),
    prior = gaps(oldText),
    now = gaps(newText);
  if (prior.content !== gold.content || now.content !== gold.content) {
    stats.unaligned.push(row.id);
    return;
  }
  for (const offset of gold.breaks)
    if (prior.breaks.has(offset) && !now.breaks.has(offset))
      stats.missing.push([row.id, offset]);
  for (const offset of now.breaks)
    if (!prior.breaks.has(offset) && !gold.breaks.has(offset))
      stats.additional.push([row.id, offset]);
}

const results = {};
const failures = [];
for (const row of externalCases()) {
  const { kind, id, input } = row;
  const stats = (results[kind] ??= {
    distinct: 0,
    occurrences: 0,
    both: 0,
    candidateOnly: [],
    referenceOnly: [],
    neither: [],
    missing: [],
    additional: [],
    unaligned: [],
  });
  stats.distinct++;
  stats.occurrences += row.origins.length;

  // Match the declared delimiter family instead of interpreting TOML as prose.
  const engine =
    kind === "markdown" && input.startsWith("+++\n") ? toml : standard;
  const { reference, candidate } = await compareCase(
    row,
    observe(snapper),
    observe(engine),
  );
  if (
    reference.status !== "completed" ||
    candidate.status !== "completed" ||
    !candidate.preserved ||
    !candidate.stable
  ) {
    failures.push({
      id,
      reference: reference.status,
      candidate: candidate.status,
      preserved: candidate.preserved,
      stable: candidate.stable,
    });
    continue;
  }
  compareBreaks(stats, row, reference.first.output, candidate.first.output);
  if (reference.exact && candidate.exact) stats.both++;
  else if (reference.exact) stats.referenceOnly.push(id);
  else if (candidate.exact) stats.candidateOnly.push(id);
  else stats.neither.push(id);
}
const report = { results, failures };
if (parentPort) parentPort.postMessage(report);
else {
  console.log(JSON.stringify(report, null, 2));
  if (
    failures.length ||
    Object.values(results).some(
      (x) => x.referenceOnly.length || x.missing.length,
    )
  )
    process.exitCode = 1;
}
