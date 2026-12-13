// SPDX-License-Identifier: AGPL-3.0-only
// Run from the checkout with node scripts/compare-formatters.mjs.
// This read-only development comparison probes the two formatting stages
// separately. The published 4.0.1 package remains the release oracle.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { Worker, parentPort, workerData } from "node:worker_threads";
import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { parse, postprocess, preprocess } from "micromark";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";
import * as prettier from "prettier";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { formatLayout } from "../src/literal-layout.js";
import { formatterDefaults } from "../src/preset.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { resolveSnapperTool } from "../src/snapper-tool.js";
import { createSnapperRuntime } from "../src/wasm-tool.js";
import { fixtures } from "./formatter-oracle-cases.mjs";

// The local v4 snapshot and the issued v4.0.1 package report the same
// Snapper version but have different patches. Never interchange them.
const pins = {
  prettier: "3.10.2",
  snapper: "0.11.9",
  wasmSha256:
    "336241cb53be79a6ba4b7ee5a7b496ecb07fac63e6178ab809191bb5c7e27717",
  glueSha256:
    "48384231a723e8a5af88e92c5e4ee8bae7bef84264a453aa544d96174a9d209f",
  sentencePolicySha256:
    "75fa368d649844b5c2259b485bf7eed41607d87e2e637b89eae757336938e9cf",
};

// Preserve the historical Markdown options independently of current defaults.
const prettierOptions = {
  parser: "markdown",
  proseWrap: "preserve",
  embeddedLanguageFormatting: "off",
  endOfLine: "lf",
  tabWidth: 2,
  useTabs: false,
  printWidth: 80,
  singleQuote: false,
  trailingComma: "all",
  bracketSpacing: true,
  semi: true,
  arrowParens: "always",
  htmlWhitespaceSensitivity: "css",
  plugins: [],
};

// Use the development parser, independent of both printers and the v5
// preservation check. Fold soft ASCII gaps only in ordinary prose. Leave
// code, raw HTML, metadata, destinations and nonbreaking spaces intact.
function meaning(text) {
  const tree = fromMarkdown(text, {
    extensions: [gfm(), frontmatter(["yaml"])],
    mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(["yaml"])],
  });
  const pending = [tree];
  const headings = new GithubSlugger();
  const anchors = [];
  const formulas = displayPayloads(text);
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "heading") {
      // Preserve generated fragment identity before folding prose.
      const label = headingLabel(node);
      const custom = /\{#([^}\s]+)\}\s*$/u.exec(label);
      anchors.push(headings.slug(custom?.[1] ?? label));
    }
    delete node.position;
    if (node.type === "text")
      node.value = node.value.replace(/[ \t\r\n]+/gu, " ");
    else if (node.type === "inlineCode")
      node.value = node.value.replace(/\r\n?|\n/gu, " ");
    else if (["code", "html", "yaml"].includes(node.type))
      node.value = node.value.replace(/\r\n?/gu, "\n");
    if (node.children)
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i]);
  }
  return { tree, anchors, formulas };
}

// Use the parser's paragraph stream so BOM offsets, blockquote markers
// and list indentation cannot enter payload bytes. This policy protects
// a single display occupying the paragraph, not inline expressions.
function displayPayloads(text) {
  if (!text.includes("$$")) return [];
  const parser = parse({ extensions: [gfm(), frontmatter(["yaml"])] });
  const events = postprocess(
    parser.document().write(preprocess()(text, undefined, true)),
  );
  const tasks = new Map();
  const hardBreaks = new Set();
  for (const [kind, token, context] of events) {
    if (kind !== "enter") continue;
    if (token.type === "taskListCheck")
      tasks.set(token.start.offset, {
        width: context.sliceSerialize(token).length,
        end: token.end.offset,
      });
    if (token.type === "hardBreakTrailing" || token.type === "hardBreakEscape")
      hardBreaks.add(token.start.offset);
  }
  const values = [];
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  for (const [kind, token, context] of events) {
    if (kind !== "enter" || token.type !== "paragraph") continue;
    let raw = context.sliceSerialize(token).replace(/[ \t]+$/u, "");
    const marker = tasks.get(token.start.offset);
    // Strip only a soft task separator, in the same logical coordinates
    // as the paragraph. A hard break remains part of the parsed tree.
    if (marker && !hardBreaks.has(marker.end))
      raw = raw.slice(marker.width).replace(/^[ \t\r\n]+/u, "");
    if (
      raw.startsWith("$$") &&
      raw.length >= 4 &&
      raw.endsWith("$$") &&
      !raw.slice(2, -2).includes("$$")
    ) {
      // The parser replaces NUL with U+FFFD. Container prefixes cannot
      // contain either character, so their original order disambiguates
      // literal replacement characters without restoring indentation.
      const replacements = [];
      if (raw.includes("\uFFFD")) {
        const original = text.slice(
          token.start.offset + bom,
          token.end.offset + bom,
        );
        for (const point of original)
          if (point === "\0" || point === "\uFFFD") replacements.push(point);
      }
      values.push({ payload: raw.replace(/\r\n?/gu, "\n"), replacements });
    }
  }
  return values;
}

// Slug generation sees the parser's original values. Code equivalence
// in the tree comparison is a separate decision.
function headingLabel(node) {
  if (node.type === "html") return "";
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(headingLabel).join("");
}

// Each raw engine must account for the original lines, including a finding
// on a line that has no safe edit. Only the diagnostic source name differs.
function sentenceObservation(engine, source, input) {
  const output = engine.format(input, limits);
  const { report } = engine.check(
    input,
    limits,
    limits.maxSentenceFormatterOutputBytes,
  );
  assert.equal(
    report.wouldReformat,
    output !== input,
    "Check and format disagree",
  );
  const diagnostics = report.diagnostics.map((item) => {
    const { rule, line } = item;
    assert.deepEqual(item, {
      source,
      rule,
      line,
      column: 1,
      severity: "error",
      message: "Sentence layout: " + rule + ".",
    });
    return [rule, line];
  });
  return { output, diagnostics };
}

export function assessFixture(fixture, reference, candidate, repeat) {
  const { input, expected, reason } = fixture;
  const approved = fixture.reference ?? expected;
  const declared = fixture.classification ?? "equivalent";
  const original = meaning(input);
  const preserved = isDeepStrictEqual(original, meaning(candidate.output));
  const referencePreserved = isDeepStrictEqual(
    original,
    meaning(reference.output),
  );
  const same = isDeepStrictEqual(reference, candidate);
  const problems = [];
  if (!isDeepStrictEqual(reference, approved)) problems.push("Reference drift");
  if (!isDeepStrictEqual(candidate, expected))
    problems.push("Unexpected first-party result");
  if (!preserved) problems.push("Changed Markdown meaning");
  if (candidate.output !== repeat.output) problems.push("Unstable second pass");
  if (
    fixture.stage === "sentence" &&
    !isDeepStrictEqual(
      repeat.diagnostics,
      input === candidate.output
        ? expected.diagnostics
        : (fixture.repeatDiagnostics ?? []),
    )
  )
    problems.push("Unexpected second-pass diagnostics");

  // A style preference cannot establish an improvement. Even two identical
  // answers fail if they contradict the independently specified outcome.
  const observed = same
    ? "equivalent"
    : referencePreserved
      ? "intentional-divergence"
      : "improved";
  if (observed !== declared) problems.push("Unexpected classification");
  if (!same && !reason?.trim()) problems.push("Missing rationale");
  return {
    id: fixture.id,
    stage: fixture.stage,
    classification: problems.length ? "regression" : observed,
    reason,
    options: fixture.options,
    referencePreserved,
    preserved,
    input,
    reference,
    candidate,
    ...(problems.length ? { problems, expected, approved, repeat } : {}),
  };
}

async function observeFormatters() {
  const snapper = resolveSnapperTool();
  assert.deepEqual(
    {
      prettier: prettier.version,
      snapper: snapper.version,
      wasmSha256: snapper.wasmSha256,
      glueSha256: snapper.glueSha256,
      sentencePolicySha256: snapper.sentencePolicySha256,
    },
    pins,
    "Review the reference identity before changing the oracle",
  );
  const historical = await createSnapperRuntime(snapper);
  const current = createSentenceRuntime(resolveEngineTool());
  const cases = [];
  assert.ok(fixtures.length > 0, "The formatter oracle requires fixtures");
  assert.equal(
    new Set(fixtures.map((f) => f.id)).size,
    fixtures.length,
    "Duplicate fixture ID",
  );
  for (const fixture of fixtures) {
    const { stage, input, options } = fixture;
    try {
      let reference, candidate, repeat;
      if (stage === "layout") {
        const format = async (text) => ({
          output: await formatLayout(text, {
            ...formatterDefaults,
            ...options,
            plugins: [],
          }),
        });
        reference = {
          output: await prettier.format(input, {
            ...prettierOptions,
            ...options,
          }),
        };
        candidate = await format(input);
        repeat = await format(candidate.output);
      } else {
        assert.equal(stage, "sentence");
        reference = sentenceObservation(historical, "snapper", input);
        candidate = sentenceObservation(current, "sentence", input);
        repeat = sentenceObservation(current, "sentence", candidate.output);
      }
      cases.push(assessFixture(fixture, reference, candidate, repeat));
    } catch (error) {
      cases.push({
        id: fixture.id,
        stage,
        input,
        classification: "regression",
        problems: [error.message],
      });
    }
  }
  const counts = {
    equivalent: 0,
    improved: 0,
    "intentional-divergence": 0,
    regression: 0,
  };
  for (const item of cases) counts[item.classification]++;
  return {
    schemaVersion: 1,
    references: { ...pins, snapperOrigin: "checkout-v4", prettierOptions },
    candidate: current.identity,
    counts,
    cases,
  };
}

// The historical glue caches its first WebAssembly instance. Each
// comparison owns a fresh module cache and verifies the original memory
// identity, even when callers share a test process.
const workerTag = "markdown-quality:compare-formatters";

export function compareFormatters() {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: workerTag,
      execArgv: [],
    });
    let report;
    worker.once("message", (value) => {
      report = value;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0 || !report)
        reject(new Error("Formatter comparison did not return a report"));
      else resolve(report);
    });
  });
}

if (parentPort && workerData === workerTag) {
  parentPort.postMessage(await observeFormatters());
} else if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const report = await compareFormatters();
  console.log(JSON.stringify(report, null, 2));
  if (report.counts.regression) process.exitCode = 1;
}
