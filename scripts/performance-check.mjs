// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// The retained corpus oracles predate the analyzerLimits vocabulary.
const commonLimits = {
  fileBytes: "maxDocumentBytes",
  totalBytes: "maxTotalDocumentBytes",
  files: "maxPathsPerSelectionStage",
  entries: "maxEnumeratedEntries",
  configBytes: "maxConfigurationBytes",
  diagnostics: "maxTotalDiagnostics",
  documentDiagnostics: "maxDocumentDiagnostics",
  diagnosticBytes: "maxDiagnosticJsonBytes",
  selectionBytes: "maxInventoryBytes",
  analysisMs: "documentAnalysisTimeoutMs",
  workerHeapMb: "maxWorkerOldGenerationMiB",
  workerStackMb: "workerStackMiB",
  patterns: "maxPatternsPerList",
  patternLength: "maxPatternCodePoints",
  lintRules: "maxRuleOverrideCount",
};
const backendLimits = {
  native: {
    nativeMs: "nativeInvocationTimeoutMs",
    nativeOutputBytes: "maxNativeOutputBytes",
    stagingMs: "nativeStagingAccessTimeoutMs",
    stagingOutputBytes: "maxNativeStagingCommandOutputBytes",
  },
  "first-party": {
    nativeMs: "sentenceFormatterTimeoutMs",
    nativeOutputBytes: "maxSentenceFormatterOutputBytes",
    stagingMs: "privateDirectoryAccessTimeoutMs",
    stagingOutputBytes: "maxPrivateDirectoryCommandOutputBytes",
  },
  wasm: {
    nativeMs: "sentenceFormatterTimeoutMs",
    nativeOutputBytes: "maxSentenceFormatterOutputBytes",
    stagingMs: "privateDirectoryAccessTimeoutMs",
    stagingOutputBytes: "maxPrivateDirectoryCommandOutputBytes",
  },
};

const [
  cli,
  root,
  limits,
  gitExecutablePath,
  config,
  backend = "first-party",
  workerPath,
] = process.argv.slice(2);
let workers = 0;
if (workerPath) process.on("worker", () => workers++);
const require = createRequire(pathToFileURL(cli));
const installed = await import(
  pathToFileURL(require.resolve("@hadden-industries/markdown-quality"))
);
if (root === "--validate-result") {
  installed.validateQualityResult(JSON.parse(readFileSync(limits, "utf8")));
} else {
  if (!Object.hasOwn(backendLimits, backend))
    throw new Error("Unrecognized corpus formatter backend.");
  const aliases = { ...commonLimits, ...backendLimits[backend] };
  const analyzerLimits = Object.create(null);
  for (const [key, value] of Object.entries(JSON.parse(limits))) {
    const target = Object.hasOwn(aliases, key) ? aliases[key] : key;
    if (Object.hasOwn(analyzerLimits, target))
      throw new Error(
        "Duplicate analyzer limit in corpus invocation: " + target,
      );
    analyzerLimits[target] = value;
  }
  const result = await installed.runQuality({
    root,
    mode: "check",
    analyzerLimits,
    ...(config ? { config } : {}),
    gitExecutablePath,
  });
  if (workerPath)
    writeFileSync(workerPath, JSON.stringify({ workers }) + "\n", {
      flag: "wx",
    });
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.exitCode;
}
