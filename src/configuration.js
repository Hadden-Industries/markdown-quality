// SPDX-License-Identifier: AGPL-3.0-only
import { createOperationalObserver } from "./operational-boundaries.js";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compileSchema } from "./schema-validation.js";
import { validatePathPattern } from "./path-pattern.js";
import { markdownRuleDescriptions } from "./markdown-rule-descriptions.js";
import {
  canonicalJson,
  decode,
  deepFreeze,
  digest,
  exceeds,
  fail,
} from "./contracts.js";
import {
  packageConfigurationDefaults,
  presetIdentity,
  configurationSchemaVersion,
  qualityRuleDefaults,
} from "./preset.js";
import {
  discoverConsumerRoot,
  readBoundedFile,
  safePath,
} from "./consumer-root.js";
import { directoryIdentity } from "./private-directory.js";
import {
  bootstrapCeiling,
  rejectRetiredAnalyzerLimits,
  resolveResourcePolicy,
} from "./resource-controls.js";
import { loadExecutionProfile, profileLayer } from "./execution-profile.js";
import { defaultConfigurationPath } from "./execution-defaults.js";

const packaged = (name) => readFileSync(new URL(`../${name}`, import.meta.url));
const schema = JSON.parse(packaged("schemas/configuration.schema.json"));
const validate = compileSchema(schema);

export { defaultConfigurationPath };

// Versioned identity preimages. Changing a prefix or the canonical serializer is a
// contract change; equivalent absent, {} and explicit inputs share effective identity.
const effectiveIdentityPrefix = "markdown-quality:effective-configuration:3\n";
const defaultIdentityPrefix = "markdown-quality:default-configuration:3\n";
const resolverInputs = [
  "src/configuration.js",
  "src/schema-definition.js",
  "src/schema-validation.js",
  "src/path-pattern.js",
  "src/markdown-rule-descriptions.js",
  "src/preset.js",
  "src/analyzer-limits.js",
  "src/resource-controls.js",
  "src/execution-defaults.js",
  "schemas/configuration.schema.json",
  "schemas/effective-configuration.schema.json",
];
export const defaultConfigurationSha256 = digest(
  defaultIdentityPrefix + canonicalJson(packageConfigurationDefaults),
);
/** Identity of the maintained resolver/default/schema/preset input inventory. */
export const policyResolverInputsSha256 = digest(
  canonicalJson(
    resolverInputs.map((path) => ({ path, sha256: digest(packaged(path)) })),
  ),
);
export function effectiveConfigurationSha256(config) {
  return digest(effectiveIdentityPrefix + canonicalJson(config));
}

/** Old explicit markers and removed spellings fail with migration guidance. */
function admitInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("INVALID_CONFIG", "Configuration must be a JSON object.");
  rejectRetiredAnalyzerLimits(value.analyzerLimits, "INVALID_CONFIG");
  if (
    value.schemaVersion !== undefined &&
    value.schemaVersion !== configurationSchemaVersion
  )
    fail(
      "UNSUPPORTED_CONFIG_VERSION",
      `Configuration schemaVersion ${JSON.stringify(value.schemaVersion)} is not supported; omit it or use ${configurationSchemaVersion} with preset ${presetIdentity}, renaming limits to analyzerLimits and links.localFiles to links.checkLocalTargets.`,
    );
  if (value.preset !== undefined && value.preset !== presetIdentity)
    fail(
      "UNSUPPORTED_PRESET",
      `Preset ${JSON.stringify(value.preset)} is not supported; omit it or use ${presetIdentity}.`,
    );
  if (Object.hasOwn(value, "limits"))
    fail(
      "INVALID_CONFIG",
      "Configuration key limits was removed; use analyzerLimits.",
    );
  if (value.links && typeof value.links === "object") {
    if (Object.hasOwn(value.links, "localFiles"))
      fail(
        "INVALID_CONFIG",
        "Configuration key links.localFiles was removed; use links.checkLocalTargets.",
      );
    if (value.links.rootRelative === "root")
      fail(
        "INVALID_CONFIG",
        'links.rootRelative "root" was renamed to "consumer-root".',
      );
  }
  if (!validate(value))
    fail(
      "INVALID_CONFIG",
      "Configuration does not match schema version " +
        configurationSchemaVersion +
        ": " +
        JSON.stringify(validate.errors),
    );
  return value;
}

/** Bounded entry admission happens before any merge or traversal work. */
function admitEntries(value, budgets, authored) {
  const include = authored.include ? value.include : [];
  const exclude = authored.exclude ? value.exclude : [];
  if (
    exceeds(include.length, budgets.maxPatternsPerList) ||
    exceeds(exclude.length, budgets.maxPatternsPerList) ||
    exceeds(authored.lintCount, budgets.maxRuleOverrideCount) ||
    [...include, ...exclude].some((pattern) =>
      exceeds([...pattern].length, budgets.maxPatternCodePoints),
    )
  )
    fail(
      "CONFIG_LIMIT",
      "Configuration entries exceed the selected resource limits.",
    );
  for (const rule of Object.keys(value.lint ?? {}))
    if (
      !Object.hasOwn(markdownRuleDescriptions, rule) &&
      !Object.hasOwn(qualityRuleDefaults, rule)
    )
      fail("INVALID_RULE", "Unknown Markdown rule: " + rule);
  // Validate both complete lists before early exits, discovery or the first
  // write. A malformed exclusion must never silently expand a repair set.
  for (const list of ["include", "exclude"])
    for (const [index, pattern] of (value[list] ?? []).entries())
      validatePathPattern(pattern, `${list}[${index}]`);
}

/** Resolve sparse input into one separately owned immutable effective snapshot.
 * Known maps merge by key, supplied lists replace defaults, and mandatory
 * operational boundaries are not configuration entries.
 */
export function resolveEffectiveConfiguration(value, analyzerLimits) {
  const defaults = packageConfigurationDefaults;
  return deepFreeze({
    schemaVersion: configurationSchemaVersion,
    preset: presetIdentity,
    include: [...(value.include ?? defaults.include)],
    exclude: [...(value.exclude ?? defaults.exclude)],
    lint: { ...defaults.lint, ...value.lint },
    syntax: { ...defaults.syntax, ...value.syntax },
    links: { ...defaults.links, ...value.links },
    layout: { ...defaults.layout, ...value.layout },
    analyzerLimits: { ...analyzerLimits },
  });
}

/** Only an ENOENT observation of the expected default member is proven absence. */
function readConfigurationInput(root, config, ceiling, snapshot, checkpoint) {
  if (config === undefined) {
    const path = join(root, defaultConfigurationPath);
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return {
        origin: {
          kind: "default-absent",
          path: defaultConfigurationPath,
          source: null,
        },
        bytes: null,
        observation: {
          role: "configuration",
          kind: "absent",
          root,
          rootIdentity: directoryIdentity(root),
          member: defaultConfigurationPath,
        },
      };
    }
    if (stat.isSymbolicLink())
      fail("UNSAFE_PATH", "Symbolic links and junctions are not supported.");
    config = defaultConfigurationPath;
  }
  if (typeof config !== "string" || !config)
    fail("INVALID_CONFIG", "Configuration path must be a nonempty string.");
  let input;
  try {
    input = readBoundedFile(
      root,
      config,
      ceiling,
      "CONFIG_LIMIT",
      "Configuration exceeds its admission ceiling.",
      { checkpoint },
    );
  } catch (error) {
    if (error.code === "ENOENT")
      fail("MISSING_CONFIG", "Explicit configuration file is missing.");
    throw error;
  }
  const { bytes, observation } = input;
  const relativePath = observation.member;
  return {
    origin: snapshot
      ? { kind: "trusted-snapshot", path: relativePath, source: snapshot }
      : { kind: "file", path: relativePath, source: null },
    bytes,
    observation: {
      role: "configuration",
      kind: "file",
      ...observation,
    },
  };
}

/** Independently bind CLI reports to the files admitted before dispatch.
 * Keep only observations, never a second retained copy of the input bytes.
 */
export function observeCliPolicies(
  { root, config },
  profile,
  invocation,
  checkpoint,
) {
  const ceiling = bootstrapCeiling("maxConfigurationBytes", [
    profileLayer(profile.value),
    invocation,
  ]);
  return (config === undefined ? [undefined] : [config, undefined]).map(
    (path) =>
      readConfigurationInput(root, path, ceiling, undefined, checkpoint)
        .observation,
  );
}

/** Resolve root, execution profile and configuration once. Inputs are snapshotted
 * with their observations so callers can refuse stale success before results or writes.
 * `internal` is supplied only by trusted package transports, never by SDK callers.
 */
export function loadConfiguration(options = {}, internal = {}, admittedPolicy) {
  const invocation = {
    origin: "invocation",
    resourceLimitMode: options.resourceLimitMode,
    analyzerLimits: options.analyzerLimits,
    executionLimits: options.executionLimits,
  };
  const { root, method } = internal.raw
    ? {}
    : discoverConsumerRoot(options.root, {
        gitExecutablePath: options.gitExecutablePath,
        gitTimeoutMs: bootstrapCeiling("gitTimeoutMs", [invocation]),
        maxGitOutputBytes: bootstrapCeiling("maxInventoryBytes", [invocation]),
      });
  const profile =
    internal.profileSnapshot ??
    loadExecutionProfile({
      root,
      profile: options.executionProfile,
      invocation,
    });
  const executionLayer = profileLayer(profile.value);
  const input = internal.raw
    ? { origin: null, bytes: null }
    : readConfigurationInput(
        root,
        options.config,
        bootstrapCeiling("maxConfigurationBytes", [executionLayer, invocation]),
        internal.trustedPolicy?.source,
        internal.checkpoint,
      );
  // Reject changed CLI inputs before parsing or reporting their provenance.
  if (admittedPolicy && !isDeepStrictEqual(input.observation, admittedPolicy))
    fail("CONFIG_CHANGED", "CLI policy inputs changed after admission.");
  // Only the identical, bounded snapshot can reuse the sparse policy facts.
  // Its generated defaults are still subject to schema and semantic validation.
  if (
    internal.trustedPolicy &&
    input.observation?.sha256 !== internal.trustedPolicy.sha256
  )
    fail("CONFIG_CHANGED", "Trusted policy snapshot changed before analysis.");
  let value = {};
  if (input.bytes) {
    try {
      value = JSON.parse(decode(input.bytes));
    } catch (error) {
      if (error.code) throw error;
      fail("INVALID_CONFIG", "Configuration must be JSON.");
    }
    admitInput(value);
  }
  const authored = internal.trustedPolicy?.authored ?? {
    include: Object.hasOwn(value, "include"),
    exclude: Object.hasOwn(value, "exclude"),
    lintCount: Object.keys(value.lint ?? {}).length,
    analyzerLimits: value.analyzerLimits,
  };
  const resources = resolveResourcePolicy([
    { origin: "configuration", analyzerLimits: authored.analyzerLimits },
    executionLayer,
    invocation,
  ]);
  if (
    input.bytes &&
    exceeds(input.bytes.length, resources.analyzerLimits.maxConfigurationBytes)
  )
    fail("CONFIG_LIMIT", "Configuration exceeds the selected size limit.");
  admitEntries(value, resources.analyzerLimits, authored);
  const config = resolveEffectiveConfiguration(value, resources.analyzerLimits);
  return {
    root,
    rootDiscovery: method,
    authored,
    raw: internal.raw,
    config,
    provenance: deepFreeze({
      configurationOrigin: input.origin,
      configurationBytesSha256: input.observation?.sha256 ?? null,
      defaultConfigurationSha256,
      policyResolverInputsSha256,
      effectiveConfigurationSha256: effectiveConfigurationSha256(config),
    }),
    resources: deepFreeze({
      ...resources,
      executionProfile: internal.profileOrigin ?? {
        kind: profile.origin.kind,
        path: profile.origin.path,
        bytesSha256: profile.origin.bytesSha256,
      },
    }),
    profile,
    observations: [
      input.observation,
      profile.observation,
      ...(profile.runtimeObservations ?? []),
    ].filter(Boolean),
  };
}

/** Refuse stale success: absent inputs must remain absent and files must keep their
 * exact admitted bytes and unlinked regular identity. This is a cooperative
 * observation window, not protection against arbitrary same-user races.
 */
export function recheckObservations(
  observations,
  admitDirectory,
  checkpoint,
  operationalObserver = createOperationalObserver(),
) {
  // Only filesystem failures become changed-input errors. Keep the caller's
  // original failure if its synchronous checkpoint interrupts a digest read.
  let inCheckpoint = false;
  function checkRead() {
    inCheckpoint = true;
    checkpoint();
    inCheckpoint = false;
  }
  for (const observation of observations) {
    checkpoint?.();
    const code =
      observation.role === "configuration"
        ? "CONFIG_CHANGED"
        : observation.role === "profile"
          ? "PROFILE_CHANGED"
          : "DEPENDENCY_CHANGED";
    try {
      const { root, member } = observation;
      if (observation.kind === "absent") {
        if (directoryIdentity(root) !== observation.rootIdentity)
          fail(code, "The root of an absent policy input changed.");
        try {
          safePath(root, member, { file: true });
        } catch (error) {
          if (error.code === "ENOENT") continue;
          throw error;
        }
        fail(code, "An absent policy input appeared during the operation.");
      }
      readBoundedFile(
        root,
        member,
        observation.maxBytes,
        code,
        "A policy or dependency input changed size.",
        {
          allowHardLinks: observation.allowHardLinks,
          document: observation.document,
          operationalObserver,
          expected: observation,
          admitDirectory: observation.document ? admitDirectory : undefined,
          checkpoint: checkpoint && checkRead,
        },
      );
    } catch (error) {
      if (
        inCheckpoint ||
        error.code === "SELECTION_LIMIT" ||
        error.code === code
      )
        throw error;
      fail(code, "A policy or dependency input became unreadable.");
    }
  }
}

export { safePath, contained } from "./consumer-root.js";
export { resolveConsumerRoot, discoverConsumerRoot } from "./consumer-root.js";
