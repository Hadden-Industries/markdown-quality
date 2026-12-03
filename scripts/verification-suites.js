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
  "generated-contracts",
  "generated-windows-job",
  "github-release",
  "node-projections",
  "node-support",
  "npm-acquisition",
  "npm-label-request",
  "packaging",
  "pack-retry",
  "qualification-cache",
  "packed-qualification",
  "publication",
  "publication-attempts",
  "python-runtime",
  "registry-readback",
  "release-continuation",
  "release-entrypoints",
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
export function testFiles(runtimeOnly = false) {
  return readdirSync(new URL("../test/", import.meta.url))
    .filter((name) => name.endsWith(".test.js"))
    .filter((name) => !runtimeOnly || !producerOnly.has(name.slice(0, -8)))
    .map((name) => `test/${name}`);
}
