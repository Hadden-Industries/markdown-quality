// SPDX-License-Identifier: AGPL-3.0-only
/** One test inventory. Unknown additions retain runtime coverage until classified. */
import { readdirSync } from "node:fs";
const producerOnly = new Set([
  "affected-tests",
  "architecture",
  "bundled-dependencies",
  "ci-observation",
  "ci-result",
  "ci-consumer",
  "ci-lane",
  "codeql-model",
  "dependency-graph",
  "dependency-impact-cleanup",
  "distribution-sbom",
  "qualify-distribution-sbom",
  "dry-impact",
  "dry-tooling",
  "first-party-release",
  "formatter-oracle-qualification",
  "generated-contracts",
  "generated-corpus-evidence",
  "generated-windows-job",
  "github-release",
  "node-projections",
  "node-support",
  "npm-acquisition",
  "npm-label-request",
  "pack-retry",
  "qualification-cache",
  "publication",
  "publication-attempts",
  "python-runtime",
  "registry-readback",
  "rehearse-markdown-consumer",
  "release-continuation",
  "release-entrypoints",
  "release-history-export",
  "release-payload",
  "release-membership",
  "release-promotion",
  "release-security",
  "release-staging",
  "release-runtime",
  "release-reuse",
  "source-policy",
  "source-npm-sbom",
  "shared-qualification-admission",
  "test-outcomes",
  "verification-inputs",
  "ci-proof",
  "evidence-transport",
  "workflows",
  "wasm-distribution-graph",
  "governance",
]);
const installedOnly = new Set(["packaging", "packed-qualification"]);

export function qualificationTestPartitions(files = testFiles()) {
  const parts = { producer: [], runtime: [], installed: [] };
  for (const file of files) {
    const name = file.slice("test/".length, -".test.js".length);
    const partition = installedOnly.has(name)
      ? "installed"
      : producerOnly.has(name)
        ? "producer"
        : "runtime";
    parts[partition].push(file);
  }
  return parts;
}

export function testFiles(runtimeOnly = false) {
  const files = readdirSync(new URL("../test/", import.meta.url))
    .filter((name) => name.endsWith(".test.js"))
    .map((name) => `test/${name}`);
  return runtimeOnly ? qualificationTestPartitions(files).runtime : files;
}
