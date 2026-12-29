// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  performanceEntry,
  performancePackage,
  performanceSdk,
} from "./performance-package-identity.mjs";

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
  packageRoot,
  packageVersion,
] = process.argv.slice(2);
const admitted = packageRoot
  ? performancePackage(packageRoot, packageVersion)
  : undefined;
const { entry, owner } = performanceEntry(cli, admitted, "Resolved CLI");
let workers = 0;
if (workerPath) process.on("worker", () => workers++);
const installed = await performanceSdk(entry, owner);
if (root === "--validate-result") {
  const result = JSON.parse(readFileSync(limits, "utf8"));
  installed.validateQualityResult(result);
  if (config && backend === "first-party" && owner.version.startsWith("5.")) {
    // The observer runs validation with the same interpreter as the producer.
    const { runtimeIdentity } = await import("../src/result-construction.js");
    if (!isDeepStrictEqual(result.runtime, runtimeIdentity()))
      throw new Error("Generated runtime differs from the producer.");
    // Generated checks have one invocation override and no execution profile.
    // Resolve the trusted defaults outside the measured package process.
    const { entry: configuration } = performanceEntry(
      join(owner.directory, "src", "configuration.js"),
      owner,
      "Resolved configuration",
    );
    const identities = await import(pathToFileURL(configuration));
    for (const key of [
      "defaultConfigurationSha256",
      "policyResolverInputsSha256",
    ])
      if (
        typeof identities[key] !== "string" ||
        result[key] !== identities[key]
      )
        throw new Error(`Generated ${key} differs from the installed package.`);
    const { reportedResourcePolicy, resolveResourcePolicy } =
      await import("../src/resource-controls.js");
    const { effectivePolicy } = await import("../src/preset.js");
    if (
      !isDeepStrictEqual(result.policy, effectivePolicy(result.configuration))
    )
      throw new Error(
        "Generated policy differs from the effective configuration.",
      );
    const resources = resolveResourcePolicy([
      {
        origin: "invocation",
        analyzerLimits: { maxDocumentDiagnostics: null },
      },
    ]);
    const expected = reportedResourcePolicy({
      ...resources,
      executionProfile: {
        kind: "absent",
        path: ".markdown-quality-execution.json",
        bytesSha256: null,
      },
    });
    if (
      !isDeepStrictEqual(result.resourcePolicy, expected) ||
      !isDeepStrictEqual(
        result.configuration.analyzerLimits,
        resources.analyzerLimits,
      )
    )
      throw new Error("Generated resource policy differs from the invocation.");
  }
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
    // Generated roots have no tracked inventory, even under a Git checkout.
    // Historical corpora supply an admitted absolute Git executable.
    ...(gitExecutablePath === "" && config && backend === "first-party"
      ? { reconciliationInventory: [] }
      : { gitExecutablePath }),
  });
  if (workerPath)
    writeFileSync(workerPath, JSON.stringify({ workers }) + "\n", {
      flag: "wx",
    });
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.exitCode;
}
