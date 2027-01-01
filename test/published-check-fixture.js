// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const packageName = "@hadden-industries/markdown-quality";

export function readPublishedResultSchema(version) {
  return JSON.parse(
    readFileSync(
      new URL(`../schemas/published/${version}.json`, import.meta.url),
    ),
  );
}

export function capturedInputManifest(path, content) {
  return [
    {
      path,
      bytes: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex"),
    },
  ];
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
export function createPublishedCheckReport(
  version,
  generation,
  files = ["guide.md"],
) {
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
      selection: { mode: "explicit", files: [...files], exclusions: [] },
      outcome: "clean",
      written: [],
      unchanged: [...files],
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
  const documentResults = files.map((path) => ({
    path,
    analysisStatus: "completed",
    writeStatus: "not-requested",
    ...(generation >= 5 ? { candidate: null } : {}),
  }));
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
      files: [...files],
      omissions: [],
      reconciliationDecisions: [],
      readDependencies: [],
    },
    operationStatus: "completed",
    qualityStatus: "clean",
    qualityBasis: "input",
    documentResults,
    writtenPaths: [],
    proposedChanges: [],
    anchorChanges: [],
    backlinkCoverage: null,
    refusals: [],
  };
}
