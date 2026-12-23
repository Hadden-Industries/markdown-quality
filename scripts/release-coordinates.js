// SPDX-License-Identifier: AGPL-3.0-only
/** Npm version and channel validation shared by release workflows. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { npmCliPath } from "./commands.js";
import { corePackage, releaseMembers } from "./release-identity.js";

export { releasePackages } from "./release-identity.js";
export const releaseSemver = createRequire(npmCliPath())("semver");

/** npm owns SemVer parsing; reject aliases and metadata npm would normalize away. */
export function releaseVersion(version, { stable = false } = {}) {
  assert.equal(typeof version, "string");
  assert.equal(
    releaseSemver.valid(version),
    version,
    "Noncanonical npm release version",
  );
  if (stable)
    assert.equal(
      releaseSemver.prerelease(version),
      null,
      "A stable target is required",
    );
  return version;
}

const nativeContract = Object.freeze({
  kind: "native",
  backend: "native",
  manifestSchemaVersion: 1,
  consumerReportSchemaVersion: 1,
  qualificationSchemaVersions: Object.freeze([1, 2]),
  qualificationDirectory: "dist/json-qualification",
  members: releaseMembers,
});
const wasmContract = Object.freeze({
  kind: "core-only",
  backend: "wasm",
  manifestSchemaVersion: 2,
  consumerReportSchemaVersion: 2,
  qualificationSchemaVersions: Object.freeze([3]),
  qualificationDirectory: "dist/json-qualification-v4",
  members: Object.freeze({ core: corePackage }),
});
const firstPartyContract = Object.freeze({
  kind: "core-only",
  backend: "first-party",
  manifestSchemaVersion: 3,
  consumerReportSchemaVersion: 3,
  qualificationSchemaVersions: Object.freeze([4]),
  qualificationDirectory: "dist/json-qualification-v5",
  members: wasmContract.members,
});

/** Select archive membership from the authenticated npm release version. */
export function releaseContract(version) {
  const major = releaseSemver.major(releaseVersion(version));
  if (major < 4) return nativeContract;
  if (major === 4) return wasmContract;
  assert.equal(major, 5, "Unsupported release family");
  return firstPartyContract;
}

/** Packed corpus measurements remain mandatory for the first major release
 * in each core family, even when there is no eligible paired predecessor. */
export function requiresCorpusMeasurements(version) {
  const { kind } = releaseContract(version);
  const { minor, patch } = releaseSemver.parse(version);
  return kind === "native" || (minor === 0 && patch === 0);
}

/** Paired release admission applies only to the earlier backends.
 * The first-party family establishes its own measured baseline. */
export function requiresReleasePerformance(version) {
  return (
    releaseContract(version).backend !== "first-party" &&
    requiresCorpusMeasurements(version)
  );
}

/** Keep each release family's producers in its original cache domain. */
export function releaseQualificationDirectory(version) {
  return releaseContract(version).qualificationDirectory;
}

/** Bind a producer manifest to the trusted version and its ordered archive roles. */
export function verifyReleaseManifestMembership(
  manifest,
  version,
  { allowUnversionedNative = false } = {},
) {
  const contract = releaseContract(version);
  assert.equal(manifest.version, version);
  if (!(
    allowUnversionedNative &&
    contract.kind === "native" &&
    manifest.schemaVersion === undefined
  ))
    assert.equal(manifest.schemaVersion, contract.manifestSchemaVersion);
  assert.deepEqual(
    manifest.archives.map((archive) => [
      archive.name,
      archive.package,
      archive.version,
    ]),
    Object.entries(contract.members).map(([name, packageName]) => [
      name,
      packageName,
      version,
    ]),
    "Release archive membership differs from the versioned contract",
  );
  return contract;
}

/** Validate an explicit release channel. */
export function releaseChannel(channel) {
  assert.ok(["pilot", "latest"].includes(channel), "Unknown release channel");
  return channel;
}

/** Historic journals recorded an omitted channel as pilot. */
export function recordedReleaseChannel(channel = "pilot") {
  return releaseChannel(channel);
}

/** A new stage defaults to latest under the current owner policy. */
export function releaseStageChannel(version, channel = "latest") {
  releaseContract(version);
  return releaseChannel(channel);
}

/** Only a core-only latest release requires the direct approval checks. */
export function isCoreLatest(version, channel) {
  return channel === "latest" && releaseContract(version).kind === "core-only";
}

/** A reviewed channel must agree with the authenticated origin. */
export function verifyRecordedReleaseChannel(channel, recorded) {
  const selected = releaseChannel(recorded);
  if (channel !== undefined)
    assert.equal(
      channel,
      selected,
      "Recorded release channel differs from the owner decision",
    );
  return selected;
}
