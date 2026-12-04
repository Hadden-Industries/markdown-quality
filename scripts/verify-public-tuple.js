// SPDX-License-Identifier: AGPL-3.0-only
/** Invoke the existing anonymous recipient/provenance qualifier with the retained stage origins. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./release-assets.js";
import { native } from "./commands.js";
import { budgets } from "./qualification-budgets.js";
import { isCoreLatest, releaseContract } from "./release-coordinates.js";
import { requireManualControl } from "./release-continuation.js";
import { requireReleaseOwner } from "./release-decision-transport.js";
import { registryWorkflow } from "./release-qualification.js";

export function publicTupleArguments(directory, context) {
  const map = context.origins;
  assert.equal(context.schemaVersion, 2);
  const args = [
    "scripts/qualify-public-registry.mjs",
    "--manifest",
    join(directory, "release-manifest.json"),
    "--provenance",
    "--layout-output",
    join(directory, "registry-layouts"),
    "--publication-origins",
    join(directory, "publication-origins.json"),
    "--publication-source",
    map.controlSource,
    "--publication-run",
    map.run,
    "--publication-attempt",
    map.attempt,
  ];
  if (map.recovery)
    args.push(
      "--recovery-run",
      map.recovery.run,
      "--recovery-attempt",
      map.recovery.attempt,
      "--recovery-origins-sha256",
      map.recovery.originsSha256,
    );
  else assert.equal(releaseContract(map.version).kind, "core-only");
  return args;
}

export function verifyPublicTuple(
  directory,
  output,
  { env = process.env, command = native } = {},
) {
  const context = readJson(join(directory, "continuation.json"));
  const args = publicTupleArguments(directory, context);
  if (env.RELEASE_SECURITY_OUTPUT)
    args.push("--security-output", env.RELEASE_SECURITY_OUTPUT);
  if (
    isCoreLatest(context.origins.version, context.origins.decision?.channel)
  ) {
    requireManualControl(env, registryWorkflow);
    requireReleaseOwner(env);
    assert.equal(env.GITHUB_JOB, "registry");
    assert.equal(env.MANIFEST_SHA, context.manifestSha256);
    assert.equal(env.ORIGINS_SHA, context.originsSha256);
    args.push("--latest-origins-sha", context.originsSha256);
  }
  command(process.execPath, [...args, output], {
    env: { ...env, CANDIDATE_RUN: context.origins.candidateRun },
    timeout: budgets.registry,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(
    process.argv.length,
    4,
    "Usage: verify-public-tuple.js ARCHIVES REPORT",
  );
  verifyPublicTuple(...process.argv.slice(2));
}
