// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { parse } from "../src/analysis.js";
import { processLogicalDocument } from "../src/quality.js";
import {
  formatSentences,
  auditSentenceLayout,
} from "../src/sentence-layout.js";
import Ajv from "ajv";
import { defaultAnalyzerLimits } from "../src/analyzer-limits.js";
import { configurationSchemaVersion } from "../src/preset.js";
import { resultSchemaVersion } from "../src/result-construction.js";
import { executionProfileSchemaVersion } from "../src/execution-profile.js";
import {
  checkGeneratedSchemas,
  schemaProjections,
} from "../scripts/generate-schemas.js";
import { consumer } from "./helpers.js";

const root = fileURLToPath(new URL("../", import.meta.url));
// These accepted names/defaults are independent expectations, not projected from the generator.
const expectedLimits = {
  maxDocumentBytes: 2097152,
  maxTotalDocumentBytes: 33554432,
  maxPathsPerSelectionStage: 10000,
  maxEnumeratedEntries: 100000,
  maxConfigurationBytes: 262144,
  sentenceFormatterTimeoutMs: 15000,
  maxSentenceFormatterOutputBytes: 8388608,
  maxTotalDiagnostics: 10000,
  maxDocumentDiagnostics: 1000,
  maxDiagnosticJsonBytes: 4194304,
  maxInventoryBytes: 4194304,
  documentAnalysisTimeoutMs: 30000,
  maxWorkerOldGenerationMiB: 128,
  workerStackMiB: 4,
  privateDirectoryAccessTimeoutMs: 5000,
  maxPrivateDirectoryCommandOutputBytes: 65536,
  maxPatternsPerList: 100,
  maxPatternCodePoints: 512,
  maxRuleOverrideCount: 60,
  maxReadDependencyDocuments: 10000,
  maxLinkDiagnosticCodePoints: 200,
  maxPathDiagnosticCodePoints: 300,
};
// Independently maintained execution ceiling names accepted by execution profiles.
const expectedExecutionCeilings = [
  "executionTimeoutMs",
  "maxOutputBytes",
  "maxRequestBytes",
  "maxNodeOldGenerationMiB",
  "maxProfileBytes",
  "maxRuntimeDeclarationBytes",
  "gitTimeoutMs",
  "runtimeProbeTimeoutMs",
  "maxRuntimeProbeOutputBytes",
  "maxQualificationSamples",
  "maxEvidenceInputBytes",
  "maxUnboundEvidenceSamples",
  "maxMemoParseBytes",
  "maxMemoLayoutBytes",
  "maxMemoEntriesPerStage",
  "cleanupTimeoutMs",
  "maxComparisonInputBytes",
  "maxGitInventoryOutputBytes",
  "maxGitTreeOutputBytes",
  "sampleTimeoutMs",
  "maxObservedMemoryBytes",
  "maxStagedDataBytes",
  "maxStagedEntries",
];
const ceilingValues = [
  1,
  Number.MAX_SAFE_INTEGER,
  null,
  0,
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
  "1",
];
const nullableAccepted = (value) =>
  value === null || value === 1 || value === Number.MAX_SAFE_INTEGER;

test("both execution engine projections require first-party engine fields across realms", () => {
  const schema = JSON.parse(
    readFileSync(join(root, "schemas", "execution.schema.json")),
  );
  const ajv = new Ajv({ strict: true });
  const parseForeign = runInNewContext("JSON.parse");
  for (const engine of [
    schema.properties.engine,
    schema.properties.trustedProducer.properties.engine,
  ]) {
    const validate = ajv.compile(engine);
    const current = {
      backend: "first-party",
      target: "node",
      version: "5.0.0",
      sourceSha256: "a".repeat(64),
    };
    assert.equal(validate(parseForeign(JSON.stringify(current))), true);
    for (const bad of [
      { backend: "wasm" },
      { target: "wasm32-unknown-unknown" },
      { version: "4.0.1" },
      { sourceSha256: "bad" },
      { wasmSha256: "a".repeat(64) },
    ])
      assert.equal(
        validate(parseForeign(JSON.stringify({ ...current, ...bad }))),
        false,
      );
  }
});

test("standalone shipped schemas preserve nullable analyzer and execution ceiling contracts", () => {
  assert.deepEqual(defaultAnalyzerLimits, expectedLimits);
  const schemas = {};
  for (const name of [
    "configuration",
    "effective-configuration",
    "result",
    "execution",
  ]) {
    schemas[name] = JSON.parse(
      readFileSync(join(root, "schemas", `${name}.schema.json`)),
    );
    // A consumer compiles each export alone, with no sibling schema registry.
    new Ajv({ strict: true }).compile(schemas[name]);
  }
  const config = new Ajv({ strict: true }).compile(schemas.configuration);
  const resultLimits = new Ajv({ strict: true }).compile(
    schemas.result.properties.policy.properties.analyzerLimits,
  );
  const execution = new Ajv({ strict: true }).compile(schemas.execution);
  const profileLimits = new Ajv({ strict: true }).compile(
    schemas.execution.properties.analyzerLimits,
  );
  // Sparse input: every key is optional, including the whole file contents.
  assert.equal(config({}), true);
  assert.equal(config({ analyzerLimits: false }), true);
  assert.equal(config({ analyzerLimits: {} }), true);
  assert.equal(config({ analyzerLimits: true }), false);
  assert.equal(execution({}), true);
  assert.equal(execution({ analyzerLimits: false }), true);
  assert.equal(profileLimits(false), true);
  // Resolved policy is complete and never the sparse disable switch.
  assert.equal(resultLimits(false), false);
  assert.equal(resultLimits(expectedLimits), true);
  assert.equal(
    resultLimits(
      Object.fromEntries(Object.keys(expectedLimits).map((key) => [key, null])),
    ),
    true,
  );
  for (const key of Object.keys(expectedLimits)) {
    const { [key]: _omitted, ...incomplete } = expectedLimits;
    assert.equal(resultLimits(incomplete), false, key);
    for (const value of ceilingValues) {
      const accepted = nullableAccepted(value);
      assert.equal(
        config({ analyzerLimits: { [key]: value } }),
        accepted,
        `${key}:${value}`,
      );
      assert.equal(
        resultLimits({ ...expectedLimits, [key]: value }),
        accepted,
        `${key}:${value}`,
      );
      assert.equal(
        profileLimits({ [key]: value }),
        accepted,
        `${key}:${value}`,
      );
    }
  }
  for (const key of expectedExecutionCeilings)
    for (const value of ceilingValues)
      assert.equal(
        execution({ [key]: value }),
        nullableAccepted(value),
        `${key}:${value}`,
      );
  assert.equal(config({ analyzerLimits: { unknown: 1 } }), false);
  assert.equal(profileLimits({ unknown: 1 }), false);
  assert.equal(execution({ unknownCeiling: 1 }), false);
  assert.equal(config({ limits: false }), false);
  assert.equal(config({ schemaVersion: 2 }), false);
  assert.equal(config({ schemaVersion: 3 }), false);
  assert.equal(config({ schemaVersion: 4 }), true);
  assert.equal(config({ analyzerLimits: { nativeThreads: null } }), false);
  assert.equal(profileLimits({ nativeThreads: null }), false);
  assert.equal(schemas.result.properties.schemaVersion.const, 7);
  assert.ok(schemas.result.required.includes("engine"));
  assert.equal(execution({ schemaVersion: 1 }), false);
});

test("canonical schema changes propagate and manual generated drift is rejected", (t) => {
  checkGeneratedSchemas();
  const fixture = consumer(t);
  mkdirSync(join(fixture, "scripts"));
  cpSync(
    join(root, "scripts/schema-sources"),
    join(fixture, "scripts/schema-sources"),
    { recursive: true },
  );
  cpSync(join(root, "schemas"), join(fixture, "schemas"), { recursive: true });
  checkGeneratedSchemas(fixture);
  const projected = schemaProjections(
    fixture,
    {
      ...expectedLimits,
      syntheticLimit: 7,
    },
    [...expectedExecutionCeilings, "syntheticCeiling"],
  );
  const ceiling = {
    type: ["integer", "null"],
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
  };
  for (const shape of [
    projected.configuration.properties.analyzerLimits.anyOf[1],
    projected["effective-configuration"].properties.analyzerLimits,
    projected.result.properties.policy.properties.analyzerLimits,
    projected.result.properties.configuration.anyOf[1].properties
      .analyzerLimits,
    projected.execution.properties.analyzerLimits.anyOf[1],
  ])
    assert.deepEqual(shape.properties.syntheticLimit, ceiling);
  assert.deepEqual(projected.execution.properties.syntheticCeiling, ceiling);
  assert.deepEqual(
    projected.result.properties.resourcePolicy.properties.executionLimits
      .properties.syntheticCeiling,
    ceiling,
  );
  const path = join(fixture, "schemas/execution.schema.json");
  const changed = JSON.parse(readFileSync(path));
  changed.properties.analyzerLimits.anyOf[1].properties.maxDocumentBytes.minimum = 0;
  writeFileSync(path, JSON.stringify(changed));
  assert.throws(() => checkGeneratedSchemas(fixture), /Stale generated schema/);
  // A second independently maintained limit shape is refused at the authoring seam.
  const source = join(fixture, "scripts/schema-sources/configuration.json");
  const duplicate = JSON.parse(readFileSync(source));
  duplicate.properties.analyzerLimits = { type: "object" };
  writeFileSync(source, JSON.stringify(duplicate));
  assert.throws(() => schemaProjections(fixture));
});

test("the guide names the supported version of execution profiles", () => {
  const guide = readFileSync(join(root, "docs/consumer-guide.md"), "utf8");
  assert.ok(
    guide.includes(
      "Its \x60schemaVersion\x60, when present, must be \x60" +
        executionProfileSchemaVersion +
        "\x60.",
    ),
  );
});

test("the published sentence examples match the formatter and retained findings are informational", async () => {
  const guide = readFileSync(join(root, "docs/consumer-guide.md"), "utf8");
  const section = guide.slice(
    guide.indexOf("## Sentence layout"),
    guide.indexOf("## Selection, boundaries and omissions"),
  );
  for (const [text, output = text] of [
    ["It costs $10/month. I paid 5$."],
    [
      "The run ends with a Q&A. A later step sends the notes.",
      "The run ends with a Q&A.\nA later step sends the notes.",
    ],
    [
      "The export uses PROV-O. Each record has a source.",
      "The export uses PROV-O.\nEach record has a source.",
    ],
    ["Alpha!Beta."],
  ]) {
    assert.ok(section.includes(text), text);
    assert.equal(formatSentences(text, parse(text)), output);
  }
  // Each example of a layout rule, with a text that shows its effect.
  for (const [example, text, output = text] of [
    [
      "**off by\\ndefault**",
      "It is **off by\ndefault** here.\n",
      "It is **off by default** here.\n",
    ],
    ["Use <code> here.", "Use <code> here.\n\nOne\ntwo. Three.\n"],
    [
      "$\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$",
      "Let $\\{a\\}_{k=1}^n$ and $\\{b\\}_{k=1}^n$ be given.\n",
    ],
    ["- more text", "Stop.\n        - more text\n", "Stop.\n    - more text\n"],
    ['!!! note "Title"', '!!! note "Title"\n    One. Two.\n'],
    [
      "{% include file.md %}",
      "One\ntwo\n{% include file.md %}\n[a]: https://b.c/\n",
      "One two\n{% include file.md %}\n[a]: https://b.c/\n",
    ],
    ["{:.note}", "# One\n{:.note}\n"],
  ]) {
    assert.ok(section.includes("\x60" + example + "\x60"), example);
    const report = await processLogicalDocument({
      root,
      path: "docs/example.md",
      mode: "format",
      content: Buffer.from(text),
    });
    assert.deepEqual(report.errors, []);
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      output,
    );
  }
  const unsafe = "Alpha!Beta.";
  assert.deepEqual(
    auditSentenceLayout(unsafe, parse(unsafe)).map((d) => [d.rule, d.severity]),
    [["fused", "info"]],
  );
  assert.ok(section.includes("`formatter/held`"));
  assert.doesNotMatch(
    section,
    /A number at the start needs|throughout the document/u,
  );
  const advice = readFileSync(join(root, "CONTRIBUTING.md"), "utf8")
    .split("\n\n")
    .find((p) => p.includes("`sentence/fused`"));
  assert.match(advice, /`info`/u);
  assert.doesNotMatch(advice, /formatting refuses a write/u);
});

test("the current compatibility guide describes the actual exported schema versions", () => {
  const guide = readFileSync(
    join(root, "docs/centralized-contracts.md"),
    "utf8",
  );
  for (const [name, version] of [
    ["Configuration", configurationSchemaVersion],
    ["Result", resultSchemaVersion],
    ["Execution", executionProfileSchemaVersion],
  ])
    assert.match(
      guide,
      new RegExp(`\\|\\s+${name}\\s+\\|\\s+${version}\\s+\\|`),
    );
  const consumerGuide = readFileSync(
    join(root, "docs/consumer-guide.md"),
    "utf8",
  );
  assert.match(
    consumerGuide,
    new RegExp(`^## Result schema ${resultSchemaVersion} essentials$`, "mu"),
  );
  assert.match(
    consumerGuide,
    new RegExp(
      `configuration schema ${configurationSchemaVersion}, preset .* result schema ${resultSchemaVersion}\\.`,
    ),
  );
  assert.match(guide, /published result schemas 1, 4, 5 and 6/u);
  assert.ok(guide.includes("consumer-guide.md#published-report-comparison"));
  assert.doesNotMatch(guide, /check reports of schemas 1 through/u);
  const ciGuide = readFileSync(join(root, "docs/ci-trust.md"), "utf8");
  assert.ok(
    ciGuide.includes(
      `configuration schema ${configurationSchemaVersion} root policy`,
    ),
  );
  const support = readFileSync(
    join(root, "docs/support-and-release.md"),
    "utf8",
  );
  assert.ok(!support.includes("Configuration schema 1 remains loadable"));
  assert.ok(support.includes("centralized-contracts.md"));
});
