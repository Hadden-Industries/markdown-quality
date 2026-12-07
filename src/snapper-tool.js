// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { sentencePolicySha256 } from "./sentence-policy.js";
import { deepFreeze, fail } from "./contracts.js";

/** Resolve tool metadata only. Document workers admit and instantiate the artifacts. */
export const manifest = deepFreeze(
  JSON.parse(
    readFileSync(
      new URL("../assets/tool-manifest.json", import.meta.url),
      "utf8",
    ),
  ),
);

const unavailableSnapperVersion = "unavailable";
const isDeclaredVersion = (value) =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.trim() !== unavailableSnapperVersion;

/** An admission failure can report the surviving declaration without trusting it. */
export const provisionalSnapperVersion = isDeclaredVersion(
  manifest.engine.version,
)
  ? manifest.engine.version
  : isDeclaredVersion(manifest.snapperVersion)
    ? manifest.snapperVersion
    : unavailableSnapperVersion;

/** Refuse conflicting display and engine versions before using package metadata. */
export function admitSnapperVersion() {
  const version = manifest.engine.version;
  if (!isDeclaredVersion(version) || manifest.snapperVersion !== version)
    fail("TOOL_VERSION", "Snapper manifest and engine versions disagree.");
  return version;
}

export function resolveSnapperTool() {
  const version = admitSnapperVersion();
  const linux =
    process.platform === "linux" &&
    process.report.getReport().header.glibcVersionRuntime;
  if (process.arch !== "x64" || (process.platform !== "win32" && !linux))
    fail(
      "UNSUPPORTED_PLATFORM",
      "Only Windows x64 and glibc Linux x64 are supported.",
    );
  return deepFreeze({
    key: process.platform + "-" + process.arch,
    backend: manifest.engine.backend,
    target: manifest.engine.target,
    sentencePolicySha256,
    version,
    wasmSha256: manifest.engine.wasm.sha256,
    glueSha256: manifest.engine.glue.sha256,
  });
}

/** A worker never attributes verified bytes to the caller's claimed identity. */
export function admitSnapperTool(claim) {
  const actual = resolveSnapperTool();
  if (claim?.version !== actual.version)
    fail("TOOL_VERSION", "Stale Snapper worker version.");
  if (!isDeepStrictEqual(claim, actual))
    fail("TOOL_IDENTITY", "Stale Snapper worker identity.");
  return actual;
}

/** Project the exact runtime identity from an admitted tool manifest. */
export function snapperEngineIdentityFor({ engine, source }) {
  return {
    backend: engine.backend,
    target: engine.target,
    wasmSha256: engine.wasm.sha256,
    glueSha256: engine.glue.sha256,
    sourceCommit: source.commit,
    patchSha256: engine.patchSha256,
    build: {
      rustVersion: engine.build.rustVersion,
      rustCommit: engine.build.rustCommit,
      wasmBindgenVersion: engine.build.wasmBindgenVersion,
      cargoAuditableVersion: engine.build.cargoAuditableVersion,
      cargoLockSha256: engine.build.cargoLockSha256,
      profile: engine.build.profile,
      cargoFeatures: engine.build.cargoFeatures,
    },
  };
}

export const snapperEngineIdentity = deepFreeze(
  snapperEngineIdentityFor(manifest),
);

const sha256 = { type: "string", pattern: "^[a-f0-9]{64}$" };
const commitId = { type: "string", pattern: "^[a-f0-9]{40}$" };
const version = { type: "string", pattern: "^[0-9]+\\.[0-9]+\\.[0-9]+$" };
const closed = (properties) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

/** Shared closed shape; the installed validator separately binds exact values. */
export const snapperEngineIdentitySchema = deepFreeze(
  closed({
    backend: { const: "wasm" },
    target: { const: "wasm32-unknown-unknown" },
    wasmSha256: sha256,
    glueSha256: sha256,
    sourceCommit: commitId,
    patchSha256: sha256,
    build: closed({
      rustVersion: version,
      rustCommit: commitId,
      wasmBindgenVersion: version,
      cargoAuditableVersion: version,
      cargoLockSha256: sha256,
      profile: { const: "release" },
      // Scalar const avoids constructor-sensitive equality for an entire array.
      cargoFeatures: {
        type: "array",
        minItems: 1,
        maxItems: 1,
        items: { const: "wasm" },
      },
    }),
  }),
);
