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

const [cli, root, limits, config, workerPath, packageRoot, packageVersion] =
  process.argv.slice(2);
const admitted = performancePackage(packageRoot, packageVersion);
const { entry, owner } = performanceEntry(cli, admitted, "Resolved CLI");
let workers = 0;
if (workerPath) process.on("worker", () => workers++);
const installed = await performanceSdk(entry, owner);
if (root === "--validate-result") {
  const result = JSON.parse(readFileSync(limits, "utf8"));
  installed.validateQualityResult(result);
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
    if (typeof identities[key] !== "string" || result[key] !== identities[key])
      throw new Error(`Generated ${key} differs from the installed package.`);
  const { reportedResourcePolicy, resolveResourcePolicy } =
    await import("../src/resource-controls.js");
  const { effectivePolicy } = await import("../src/preset.js");
  if (!isDeepStrictEqual(result.policy, effectivePolicy(result.configuration)))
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
} else {
  const result = await installed.runQuality({
    root,
    mode: "check",
    analyzerLimits: JSON.parse(limits),
    config,
    // Generated roots have no tracked inventory, even under a Git checkout.
    reconciliationInventory: [],
  });
  if (workerPath)
    writeFileSync(workerPath, JSON.stringify({ workers }) + "\n", {
      flag: "wx",
    });
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.exitCode;
}
