// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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
const packageName = "@hadden-industries/markdown-quality";

function packageIdentity(entry) {
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    const manifest = join(directory, "package.json");
    if (existsSync(manifest)) {
      const { name, version } = JSON.parse(readFileSync(manifest, "utf8"));
      if (version === "4.0.1")
        throw new Error("Live 4.0.1 corpus measurements are retired.");
      return { directory, name, version };
    }
    if (directory === dirname(directory))
      throw new Error("No package manifest owns the corpus driver entry.");
  }
}

const cliEntry = realpathSync.native(cli);
const intended = packageIdentity(cliEntry);
const require = createRequire(pathToFileURL(cliEntry));
const sdkEntry = realpathSync.native(require.resolve(packageName));
const selected = packageIdentity(sdkEntry);
if (
  intended.name !== packageName ||
  selected.name !== intended.name ||
  typeof intended.version !== "string" ||
  intended.version.length === 0 ||
  selected.version !== intended.version ||
  selected.directory !== intended.directory
)
  throw new Error("Resolved SDK does not belong to the intended CLI package.");
let workers = 0;
if (workerPath) process.on("worker", () => workers++);
const installed = await import(pathToFileURL(sdkEntry));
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
