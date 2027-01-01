// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compileSchema } from "./schema-validation.js";
import { readBoundedFile } from "./consumer-root.js";
import { directoryIdentity } from "./private-directory.js";
import { admitKeys, decode, digest, fail } from "./contracts.js";
import { engineIdentity } from "./engine-identity.js";
import { defaultExecutionProfilePath } from "./execution-defaults.js";
import {
  bootstrapCeiling,
  executionLimitKeys,
  qualificationLimitKeys,
  rejectRetiredAnalyzerLimits,
  resolveResourcePolicy,
} from "./resource-controls.js";

const executionProfileSchema = JSON.parse(
  readFileSync(
    new URL("../schemas/execution.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = compileSchema(executionProfileSchema);
export { defaultExecutionProfilePath };
export const executionProfileSchemaVersion = 4;

/** Removed schema-1 spellings fail explicitly instead of silently restoring a default. */
const removedProfileKeys = Object.freeze({
  samples: "requiredConsecutiveSamples",
  checkerMs: "executionTimeoutMs",
  windowMs: "sampleTimeoutMs",
  memoryBytes: "maxObservedMemoryBytes",
  nodeOldSpaceMb: "maxNodeOldGenerationMiB",
  reportBytes: "maxOutputBytes",
  requestBytes: "maxRequestBytes",
  stagingBytes: "maxStagedDataBytes",
  stagingEntries: "maxStagedEntries",
  limits: "analyzerLimits",
});

function admitProfileValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("INVALID_PROFILE", "Execution profile must be a JSON object.");
  for (const [old, replacement] of Object.entries(removedProfileKeys))
    if (Object.hasOwn(value, old))
      fail(
        "INVALID_PROFILE",
        `Execution profile key ${old} was removed; use ${replacement}.`,
      );
  rejectRetiredAnalyzerLimits(value.analyzerLimits, "INVALID_PROFILE");
  if (Object.hasOwn(value.toolchain ?? {}, "nativeArchives"))
    fail(
      "INVALID_PROFILE",
      "Use a core-only toolchain and trustedProducer for first-party qualification.",
    );
  if (
    value.schemaVersion !== undefined &&
    value.schemaVersion !== executionProfileSchemaVersion
  )
    fail(
      "UNSUPPORTED_PROFILE_VERSION",
      "Execution profiles use schemaVersion 4. Regenerate the trusted producer profile for the installed first-party engine.",
    );
  if (!validate(value))
    fail(
      "INVALID_PROFILE",
      "Execution profile does not match schema version 4: " +
        JSON.stringify(validate.errors),
    );
  const declared = value.engine;
  const trusted = value.trustedProducer?.engine;
  if (declared && trusted && !isDeepStrictEqual(declared, trusted))
    fail(
      "INVALID_PROFILE",
      "The execution engine differs from the trusted producer.",
    );
  if (
    (declared || trusted) &&
    !isDeepStrictEqual(declared ?? trusted, engineIdentity)
  )
    fail(
      "INVALID_PROFILE",
      "The execution engine differs from the installed formatter.",
    );
  return value;
}

/** Project a sparse profile onto one resource-resolution layer. */
export function profileLayer(value, origin = "execution-profile") {
  const executionLimits = {};
  for (const key of executionLimitKeys)
    if (Object.hasOwn(value, key)) executionLimits[key] = value[key];
  return {
    origin,
    resourceLimitMode: value.resourceLimitMode,
    analyzerLimits: value.analyzerLimits,
    executionLimits,
  };
}

/** Load the ordinary sparse profile: an inline object, an explicit contained path, or
 * the exact default file at the root. Default-file absence keeps finite package
 * defaults; present malformed, unreadable, linked or incompatible input fails.
 */
export function loadExecutionProfile(
  { root, profile, invocation },
  checkpoint,
) {
  if (profile !== null && typeof profile === "object") {
    if (Array.isArray(profile))
      fail("INVALID_PROFILE", "Execution profile must be a JSON object.");
    let value;
    try {
      value = JSON.parse(JSON.stringify(profile));
    } catch {
      fail("INVALID_PROFILE", "Execution profile must be plain JSON data.");
    }
    return {
      origin: { kind: "inline", path: null, bytesSha256: null },
      value: admitProfileValue(value),
      observation: null,
    };
  }
  if (profile !== undefined && (typeof profile !== "string" || !profile))
    fail("INVALID_PROFILE", "Execution profile must be a path or an object.");
  const name = profile ?? defaultExecutionProfilePath;
  let input;
  try {
    input = readBoundedFile(
      root,
      name,
      bootstrapCeiling("maxProfileBytes", [invocation]),
      "PROFILE_LIMIT",
      "Execution profile exceeds its bootstrap admission ceiling.",
      { checkpoint },
    );
  } catch (error) {
    if (error.code === "ENOENT") {
      if (profile !== undefined)
        fail("MISSING_PROFILE", "Explicit execution profile is missing.");
      return {
        origin: {
          kind: "absent",
          path: defaultExecutionProfilePath,
          bytesSha256: null,
        },
        value: {},
        observation: {
          role: "profile",
          kind: "absent",
          root,
          rootIdentity: directoryIdentity(root),
          member: defaultExecutionProfilePath,
        },
      };
    }
    throw error;
  }
  checkpoint?.();
  const { bytes, observation } = input;
  let value;
  try {
    value = JSON.parse(decode(bytes));
  } catch (error) {
    if (error.code) throw error;
    fail("INVALID_PROFILE", "Execution profile must be JSON.");
  }
  return {
    origin: {
      kind: "file",
      path: observation.member,
      bytesSha256: observation.sha256,
    },
    value: admitProfileValue(value),
    observation: { role: "profile", kind: "file", ...observation },
  };
}

function readRuntimeDeclarations(root, runtimes, ceiling, checkpoint) {
  const declarations = {},
    observations = [],
    versions = {};
  for (const [name, reference] of Object.entries(runtimes ?? {})) {
    const { bytes: content, observation } = readBoundedFile(
      root,
      reference.file,
      ceiling,
      "PROFILE_LIMIT",
      "Runtime declaration exceeds its admission ceiling.",
      { checkpoint },
    );
    checkpoint?.();
    let version = decode(content).trim();
    if (reference.pointer !== undefined) {
      let parsed;
      try {
        parsed = JSON.parse(version);
      } catch {
        fail(
          "INVALID_RUNTIME",
          "Runtime declaration pointer target is not JSON.",
        );
      }
      for (const part of reference.pointer.slice(1).split("/")) {
        const key = part.replace(/~1/gu, "/").replace(/~0/gu, "~");
        if (
          parsed === null ||
          typeof parsed !== "object" ||
          !Object.hasOwn(parsed, key)
        )
          fail("INVALID_RUNTIME", "Runtime declaration pointer is missing.");
        parsed = parsed[key];
      }
      version = parsed;
    }
    if (
      typeof version !== "string" ||
      !/^\d+\.\d+(?:\.\d+)?$/u.test(version) ||
      (name === "node" && version.split(".").length !== 3)
    )
      fail(
        "INVALID_RUNTIME",
        "Runtime declarations require exact numeric versions.",
      );
    versions[name] = version;
    observations.push({ role: "profile", kind: "file", ...observation });
    declarations[name] = { ...reference, sha256: digest(content) };
  }
  return { versions, declarations, observations };
}

/** Resolve a profile's complete resource policy and contained data-only runtime
 * references. Qualification additionally requires its sample count, runtime and
 * staging/observation declarations; ordinary operations require none of them.
 */
export function readExecutionProfile(options) {
  return readProfileWithCheckpoint(options);
}

export function readProfileWithCheckpoint(options, checkpoint) {
  admitKeys(options, ["root", "profile", "invocation", "purpose"]);
  const {
    root: requestedRoot,
    profile,
    invocation,
    purpose = "ordinary",
  } = options;
  let root = requestedRoot;
  root = resolve(root);
  if (realpathSync(root) !== root || lstatSync(root).isSymbolicLink())
    fail("UNSAFE_ROOT", "Profile root must have no linked parents.");
  if (!["ordinary", "qualification"].includes(purpose))
    fail("INVALID_PROFILE", "Unknown execution profile purpose.");
  const loaded = loadExecutionProfile(
    { root, profile, invocation },
    checkpoint,
  );
  return resolveLoadedProfile(root, loaded, invocation, purpose, checkpoint);
}

/** Resolve the already admitted profile and retain its runtime file observations
 * on the private snapshot for worker and writer freshness checks.
 */
export function resolveLoadedProfile(
  root,
  loaded,
  invocation,
  purpose = "ordinary",
  checkpoint,
) {
  const policy = resolveResourcePolicy([
    profileLayer(loaded.value),
    invocation,
  ]);
  const limits = policy.executionLimits;
  const value = loaded.value;
  if (purpose === "qualification") {
    if (
      loaded.origin.kind !== "file" ||
      !Number.isSafeInteger(value.requiredConsecutiveSamples) ||
      !value.runtimes ||
      !value.toolchain ||
      !value.trustedProducer
    )
      fail(
        "INVALID_PROFILE",
        "Qualification requires a trusted profile file with requiredConsecutiveSamples, runtimes, toolchain and trustedProducer.",
      );
    for (const key of qualificationLimitKeys)
      if (policy.origins[key] === "undeclared")
        fail(
          "INVALID_PROFILE",
          `Qualification profiles must declare ${key} (a positive integer or null).`,
        );
  }
  if (
    value.requiredConsecutiveSamples !== undefined &&
    limits.maxQualificationSamples !== null &&
    value.requiredConsecutiveSamples > limits.maxQualificationSamples
  )
    fail(
      "INVALID_PROFILE",
      "requiredConsecutiveSamples exceeds maxQualificationSamples.",
    );
  if (
    limits.executionTimeoutMs !== null &&
    limits.sampleTimeoutMs !== null &&
    limits.executionTimeoutMs > limits.sampleTimeoutMs
  )
    fail(
      "INVALID_PROFILE",
      "executionTimeoutMs cannot exceed a finite sampleTimeoutMs.",
    );
  const { versions, declarations, observations } = readRuntimeDeclarations(
    root,
    value.runtimes,
    limits.maxRuntimeDeclarationBytes,
    checkpoint,
  );
  loaded.runtimeObservations = observations;
  return {
    schemaVersion: executionProfileSchemaVersion,
    engine: engineIdentity,
    resourceLimitMode: policy.resourceLimitMode,
    requiredConsecutiveSamples: value.requiredConsecutiveSamples ?? null,
    ...limits,
    analyzerLimits: policy.analyzerLimits,
    resourceOrigins: policy.origins,
    toolchain: value.toolchain ?? null,
    trustedProducer: value.trustedProducer ?? null,
    runtimes: versions,
    declarations,
    profileOrigin: loaded.origin.kind,
    profileSha256: loaded.origin.bytesSha256,
    profilePath: loaded.origin.path,
    sparseProfile: value,
  };
}
