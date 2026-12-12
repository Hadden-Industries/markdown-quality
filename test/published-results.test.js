// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import Ajv from "ajv";
import { compareCheckReports } from "../src/quality.js";

const packageName = "@hadden-industries/markdown-quality";
const path = "guide.md";
const source = "# Guide\n";
const inputs = [
  {
    path,
    bytes: Buffer.byteLength(source),
    sha256: createHash("sha256").update(source).digest("hex"),
  },
];

const releases = [
  [
    "1.0.3",
    1,
    [
      "0.1.0-alpha.2",
      "0.1.0-alpha.3",
      "0.1.0-alpha.4",
      "1.0.0",
      "1.0.1",
      "1.0.2",
      "1.0.3",
    ],
  ],
  ["2.0.0", 4, ["2.0.0"]],
  ["3.0.0", 5, ["3.0.0"]],
  ["3.0.1", 5, ["3.0.1", "3.0.3", "3.0.4"]],
  ["4.0.0", 6, ["4.0.0"]],
  ["4.0.1", 6, ["4.0.1"]],
];

function readSnapshot(file) {
  return JSON.parse(
    readFileSync(new URL(`../schemas/published/${file}.json`, import.meta.url)),
  );
}

const commonAnalyzerKeys = [
  "maxDocumentBytes",
  "maxTotalDocumentBytes",
  "maxPathsPerSelectionStage",
  "maxEnumeratedEntries",
  "maxConfigurationBytes",
  "maxTotalDiagnostics",
  "maxDocumentDiagnostics",
  "maxDiagnosticJsonBytes",
  "maxInventoryBytes",
  "documentAnalysisTimeoutMs",
  "maxWorkerOldGenerationMiB",
  "workerStackMiB",
  "maxPatternsPerList",
  "maxPatternCodePoints",
  "maxRuleOverrideCount",
  "maxReadDependencyDocuments",
];
const diagnosticKeys = [
  "maxLinkDiagnosticCodePoints",
  "maxPathDiagnosticCodePoints",
];
const nativeKeys = [
  "nativeInvocationTimeoutMs",
  "maxNativeOutputBytes",
  "nativeStagingAccessTimeoutMs",
  "maxNativeStagingCommandOutputBytes",
];
const wasmKeys = [
  "sentenceFormatterTimeoutMs",
  "maxSentenceFormatterOutputBytes",
  "privateDirectoryAccessTimeoutMs",
  "maxPrivateDirectoryCommandOutputBytes",
];
const executionKeys = [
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
const fill = (keys, value) =>
  Object.fromEntries(keys.map((key) => [key, value]));

/** Authored, complete read-only checks of one captured Markdown input. */
function checkReport(version, generation) {
  const report = {
    schemaVersion: generation,
    package: { name: packageName, version },
    tools: {
      prettier: "3.0.0",
      eslint: "9.0.0",
      eslintMarkdown: "7.0.0",
      snapper: "0.11.9",
    },
    operation: "check",
    diagnostics: [],
    exitCode: 0,
    errors: [],
  };
  if (generation === 1)
    return {
      ...report,
      preset: "authored-gfm@1",
      configDigest: null,
      configuration: null,
      selection: { mode: "explicit", files: [path], exclusions: [] },
      outcome: "clean",
      written: [],
      unchanged: [path],
      unprocessed: [],
    };

  const analyzerKeys = [
    ...commonAnalyzerKeys,
    ...(generation === 6 ? wasmKeys : nativeKeys),
  ];
  if (generation >= 5) analyzerKeys.push(...diagnosticKeys);
  if (generation === 5) analyzerKeys.push("nativeThreads");
  const analyzerLimits = fill(analyzerKeys, null);
  const preset = "authored-gfm@2";
  const documentResult = {
    path,
    analysisStatus: "completed",
    writeStatus: "not-requested",
  };
  if (generation >= 5) documentResult.candidate = null;
  if (generation === 6)
    report.engine = {
      backend: "wasm",
      target: "wasm32-unknown-unknown",
      wasmSha256: "1".repeat(64),
      glueSha256: "2".repeat(64),
      sourceCommit: "3".repeat(40),
      patchSha256: "4".repeat(64),
      build: {
        rustVersion: "1.90.0",
        rustCommit: "5".repeat(40),
        wasmBindgenVersion: "0.2.100",
        cargoAuditableVersion: "0.6.6",
        cargoLockSha256: "6".repeat(64),
        profile: "release",
        cargoFeatures: ["wasm"],
      },
    };
  return {
    ...report,
    preset,
    runtime: { node: "22.13.0", icu: "76.1", unicode: "16.0" },
    dryRun: false,
    updateLinks: false,
    root: null,
    configurationOrigin: {
      kind: "default-absent",
      path: ".markdown-quality.json",
      source: null,
    },
    configurationBytesSha256: null,
    defaultConfigurationSha256: "a".repeat(64),
    policyResolverInputsSha256: "b".repeat(64),
    effectiveConfigurationSha256: "c".repeat(64),
    configuration: {
      schemaVersion: generation === 6 ? 4 : 3,
      preset,
      include: ["**/*.md"],
      exclude: [],
      lint: {},
      syntax: { frontmatter: false },
      links: { checkLocalTargets: false, rootRelative: "reject" },
      layout: { endOfLine: "lf", tabWidth: 2 },
      analyzerLimits,
    },
    policy: {
      dialect: "gfm",
      frontmatter: false,
      eslintRules: {},
      formatter: { endOfLine: "lf", tabWidth: 2 },
      sentenceLayout: {
        format: "markdown",
        max_width: 0,
        clause_breaks: false,
      },
      analyzerLimits,
    },
    resourcePolicy: {
      resourceLimitMode: "unlimited",
      resourceLimitModeOrigin: "invocation",
      executionProfile: { kind: "absent", path: null, bytesSha256: null },
      executionLimits: fill(executionKeys, null),
      origins: fill(
        [
          ...analyzerKeys.map((key) => `analyzerLimits.${key}`),
          ...executionKeys,
        ],
        "invocation",
      ),
      externalConstraints: "unobserved",
    },
    strict: false,
    document: null,
    selection: {
      mode: "explicit",
      files: [path],
      omissions: [],
      reconciliationDecisions: [],
      readDependencies: [],
    },
    operationStatus: "completed",
    qualityStatus: "clean",
    qualityBasis: "input",
    documentResults: [documentResult],
    writtenPaths: [],
    proposedChanges: [],
    anchorChanges: [],
    backlinkCoverage: null,
    refusals: [],
  };
}

function assertSchemaAccepts(schema, report) {
  const validate = new Ajv({ strict: true, allErrors: true }).compile(schema);
  assert.equal(validate(report), true, JSON.stringify(validate.errors));
}

function comparisonWith(candidate, candidateSchema) {
  return {
    incumbent: checkReport("1.0.3", 1),
    incumbentSchema: readSnapshot("1.0.3"),
    incumbentInputs: inputs,
    candidate,
    candidateSchema,
    candidateInputs: inputs,
  };
}

for (const [file, generation, versions] of releases) {
  for (const version of versions) {
    test(`published ${version} admits its schema ${generation} check`, () => {
      const report = checkReport(version, generation);
      const schema = readSnapshot(file);
      assertSchemaAccepts(schema, report);
      const result = compareCheckReports(comparisonWith(report, schema));
      assert.deepEqual(result.candidate.package, {
        name: packageName,
        version,
      });
      assert.equal(result.candidate.reportSchemaVersion, generation);
      assert.deepEqual(result.added, []);
      assert.deepEqual(result.resolved, []);
    });
  }
}

for (const [generation, pair] of [
  [5, ["3.0.0", "3.0.1"]],
  [6, ["4.0.0", "4.0.1"]],
]) {
  for (const [index, version] of pair.entries()) {
    const other = pair[1 - index];
    test(`release ${version} rejects the structurally compatible ${other} snapshot`, () => {
      const report = checkReport(version, generation);
      const schema = readSnapshot(other);
      assertSchemaAccepts(schema, report);
      assert.throws(() => compareCheckReports(comparisonWith(report, schema)), {
        code: "INVALID_REPORT",
      });
    });
  }
}

test("published shape alone does not admit a wrong package name or an unpublished release", () => {
  const schema = readSnapshot("3.0.1");
  const wrongName = checkReport("3.0.1", 5);
  wrongName.package.name = "other-markdown-quality";
  for (const report of [wrongName, checkReport("3.0.2", 5)]) {
    assertSchemaAccepts(schema, report);
    assert.throws(() => compareCheckReports(comparisonWith(report, schema)), {
      code: "INVALID_REPORT",
    });
  }
});

test("historical schema versions 2 and 3 cannot be substituted for a published snapshot", () => {
  for (const version of [2, 3]) {
    const schema = readSnapshot("1.0.3");
    const report = checkReport("1.0.3", 1);
    schema.properties.schemaVersion.const = version;
    report.schemaVersion = version;
    assertSchemaAccepts(schema, report);
    assert.throws(() => compareCheckReports(comparisonWith(report, schema)), {
      code: "INVALID_REPORT",
    });
  }
});

test("a caller cannot reuse a previously accepted schema object after changing its value", () => {
  const schema = readSnapshot("1.0.3");
  const report = checkReport("1.0.3", 1);
  const request = comparisonWith(report, schema);
  assert.equal(compareCheckReports(request).candidate.reportSchemaVersion, 1);

  schema.required.reverse();
  assertSchemaAccepts(schema, report);
  assert.throws(() => compareCheckReports(request), { code: "INVALID_REPORT" });

  schema.required.reverse();
  assert.equal(compareCheckReports(request).candidate.reportSchemaVersion, 1);
});
