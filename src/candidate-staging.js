// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import {
  lstatSync,
  realpathSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  writeSync,
  closeSync,
  fstatSync,
} from "node:fs";
import { resolve, dirname, join, relative, sep } from "node:path";
import { isCanonicalRelativePath } from "./canonical-path.js";
import { visitDirectoryEntries } from "./directory-entries.js";
import { safePath } from "./consumer-root.js";
import { loadConfiguration } from "./configuration.js";
import { reportedResourcePolicy } from "./resource-controls.js";
import { readExecutionProfile } from "./execution-profile.js";
import {
  admitKeys,
  canonicalJson,
  digest,
  exceeds,
  fail,
} from "./contracts.js";
import {
  operationalDirectories as operational,
  trustedStagingDirectory as reserved,
} from "./operational-boundaries.js";
import { fingerprint } from "./stat-fingerprint.js";
import { openRegularFile, statRegularFile } from "./regular-file.js";
import {
  createPrivateDirectory,
  directoryIdentity,
  verifyPrivateDirectory,
} from "./private-directory.js";
import { writeQualificationFile } from "./qualification-files.js";

export const stagedPolicyPath = reserved + "/policy.json";

function tree(root, profile, strip = false, checkpoint) {
  const records = [];
  let bytes = 0,
    entries = 0;
  function visit(directory) {
    const names = [];
    visitDirectoryEntries(directory, checkpoint, ({ name }) => {
      if (exceeds(++entries, profile.maxStagedEntries))
        fail("STAGING_LIMIT", "Candidate exceeds the staged entry bound.");
      names.push(name);
    });
    for (const name of names.sort()) {
      checkpoint?.();
      // Check physical components before converting native separators. A
      // literal backslash on POSIX must never alias a nested directory.
      if (!isCanonicalRelativePath(name) || !name.isWellFormed())
        fail("UNSAFE_STAGING", "Candidate entry has a noncanonical name.");
      const path = join(directory, name),
        stat = lstatSync(path),
        logical = relative(root, path).split(sep).join("/");
      if (strip && logical === reserved)
        fail(
          "RESERVED_PATH",
          "Candidate collides with reserved trusted inputs.",
        );
      if (
        strip &&
        operational.has(name) &&
        stat.isDirectory() &&
        !stat.isSymbolicLink()
      )
        continue;
      if (stat.isSymbolicLink() || !contained(root, realpathSync(path)))
        fail("UNSAFE_STAGING", "Candidate contains linked or escaping data.");
      if (stat.isDirectory()) {
        records.push({ path: logical, type: "directory" });
        visit(path);
      } else {
        if (!stat.isFile() || stat.nlink !== 1)
          fail(
            "UNSAFE_STAGING",
            "Candidate requires regular singly linked data files.",
          );
        let observed;
        try {
          observed = statRegularFile(path);
        } catch {
          fail("UNSAFE_STAGING", "Candidate file changed during admission.");
        }
        bytes += observed.size;
        if (exceeds(bytes, profile.maxStagedDataBytes))
          fail("STAGING_LIMIT", "Candidate exceeds the staged byte bound.");
        records.push({
          path: logical,
          type: "file",
          size: observed.size,
          fingerprint: fingerprint(observed),
        });
      }
    }
  }
  visit(root);
  return { records, bytes, entries };
}

/** Metadata admission shared by exact checkout verification and staging. */
export function inspectCandidateData(root, profile, checkpoint) {
  return tree(root, profile, true, checkpoint);
}

/** Stream a bounded exact staged-data identity; includes non-Markdown link targets. */
export function stagedDataDigest(root, profile) {
  return stagedIdentity(root, profile, false).stagedDataSha256;
}

/** Complete upload inventory including hidden paths and empty directories.
 * Uses qualification's streamed identity without retaining payload bytes.
 */
export function stagedDataManifest(root, profile, checkpoint) {
  return stagedIdentity(root, profile, true, checkpoint);
}

function stagedIdentity(root, profile, includeManifest, checkpoint) {
  const inventory = tree(root, profile, false, checkpoint);
  const hash = createHash("sha256"),
    chunk = Buffer.alloc(65536);
  const records = [];
  for (const record of inventory.records) {
    checkpoint?.();
    hash.update(
      // json-identity-contract: digest; owner: candidate staging; reason: Existing ordered record encoding binds staged bytes and remains unchanged.
      JSON.stringify([record.type, record.path, record.size ?? null]) + "\n",
    );
    if (record.type !== "file") {
      if (includeManifest)
        records.push({ path: record.path, type: record.type });
      continue;
    }
    const fileHash = includeManifest ? createHash("sha256") : null;
    const path = safePath(root, record.path, { file: true });
    const { descriptor: fd, stat } = openRegularFile(path);
    try {
      if (fingerprint(stat) !== record.fingerprint)
        fail("STAGED_DATA_CHANGED", "Data changed during identity capture.");
      let offset = 0,
        size;
      while (
        (size = readSync(
          fd,
          chunk,
          0,
          Math.min(chunk.length, record.size - offset + 1),
          offset,
        )) > 0
      ) {
        checkpoint?.();
        if (size > record.size - offset)
          fail("STAGED_DATA_CHANGED", "Data grew during identity capture.");
        hash.update(chunk.subarray(0, size));
        fileHash?.update(chunk.subarray(0, size));
        offset += size;
      }
      if (
        offset !== record.size ||
        fingerprint(fstatSync(fd)) !== record.fingerprint
      )
        fail("STAGED_DATA_CHANGED", "Data changed during identity capture.");
    } finally {
      closeSync(fd);
    }
    if (includeManifest)
      records.push({
        path: record.path,
        type: "file",
        size: record.size,
        sha256: fileHash.digest("hex"),
      });
  }
  return {
    stagedDataSha256: hash.digest("hex"),
    records,
    bytes: inventory.bytes,
    entries: inventory.entries,
  };
}

/** Resolve from the trusted checkout and the admitted profile, independently
 * of any staged files or observer receipts. */
export function resolveTrustedPolicy(
  trustedRoot,
  profile,
  invocation,
  config,
  checkpoint,
) {
  checkpoint?.();
  // The trusted profile owns analyzer resources; candidate data has no authority.
  const trusted = loadConfiguration(
    {
      root: trustedRoot,
      config,
      analyzerLimits: invocation.analyzerLimits,
      resourceLimitMode: invocation.resourceLimitMode,
      executionLimits: invocation.executionLimits,
    },
    {
      checkpoint,
      profileSnapshot: {
        origin: {
          kind: "file",
          path: profile.profilePath,
          bytesSha256: profile.profileSha256,
        },
        value: profile.sparseProfile,
        observation: null,
      },
    },
  );
  const { kind, path } = trusted.provenance.configurationOrigin;
  const configurationSource = {
    kind,
    path,
    bytesSha256: trusted.provenance.configurationBytesSha256,
  };
  const snapshot = Buffer.from(canonicalJson(trusted.config) + "\n");
  if (exceeds(snapshot.length, profile.analyzerLimits.maxConfigurationBytes))
    fail(
      "CONFIG_LIMIT",
      "Trusted policy snapshot exceeds its admission bound.",
    );
  checkpoint?.();
  const resourcePolicy = reportedResourcePolicy(trusted.resources);
  resourcePolicy.executionProfile.kind = "trusted-request";
  return {
    configurationSource,
    snapshot,
    resourcePolicy,
    authored: trusted.authored,
    config: trusted.config,
  };
}

/** Stage candidate data under an independently read trusted profile and policy.
 * Trusted absence of a configuration resolves package defaults in the trusted checkout,
 * never in the candidate; the effective result is materialized as an owned snapshot
 * whose source origin is bound separately from the snapshot bytes. Preflight rejects
 * overlap and unsafe/oversized inputs before creating output. Candidate scripts,
 * dependency graphs and candidate policy are never executed.
 */
export function stageCandidateData(options) {
  return stageTrustedCandidate(options).staging;
}
/** Keep authored policy facts private to the observer and its bounded worker.
 * The public staging record binds the source and expanded snapshot separately.
 */
export function stageTrustedCandidate(options, analyzerLimits) {
  admitKeys(
    options,
    [
      "candidateRoot",
      "trustedRoot",
      "outputRoot",
      "profile",
      "config",
      "resourceLimitMode",
      "executionLimits",
    ],
    { sourceRoot: "candidateRoot" },
  );
  const invocation = resourceInvocation(options);
  if (analyzerLimits !== undefined) invocation.analyzerLimits = analyzerLimits;
  let { candidateRoot, trustedRoot, outputRoot } = options;
  const { profile: profilePath, config } = options;
  candidateRoot = resolve(candidateRoot);
  trustedRoot = resolve(trustedRoot);
  outputRoot = resolve(outputRoot);
  for (const root of [candidateRoot, trustedRoot])
    if (
      realpathSync(root) !== root ||
      !lstatSync(root).isDirectory() ||
      lstatSync(root).isSymbolicLink()
    )
      fail(
        "UNSAFE_STAGING",
        "Inputs require real directories without linked parents.",
      );
  if (
    contained(candidateRoot, trustedRoot) ||
    contained(trustedRoot, candidateRoot) ||
    contained(candidateRoot, outputRoot) ||
    contained(outputRoot, candidateRoot) ||
    contained(trustedRoot, outputRoot) ||
    contained(outputRoot, trustedRoot) ||
    existsSync(outputRoot)
  )
    fail(
      "UNSAFE_STAGING",
      "Candidate, trusted and fresh staging roots must be disjoint.",
    );
  const parent = dirname(outputRoot);
  if (realpathSync(parent) !== parent || lstatSync(parent).isSymbolicLink())
    fail("UNSAFE_STAGING", "Staging parent must have no linked parents.");
  const profile = readExecutionProfile({
    root: trustedRoot,
    profile: profilePath,
    purpose: "qualification",
    invocation,
  });
  const policy = resolveTrustedPolicy(trustedRoot, profile, invocation, config);
  const { configurationSource, snapshot } = policy;
  const inventory = tree(candidateRoot, profile, true);
  if (
    exceeds(inventory.bytes + snapshot.length, profile.maxStagedDataBytes) ||
    exceeds(inventory.entries + 2, profile.maxStagedEntries)
  )
    fail(
      "STAGING_LIMIT",
      "Trusted overlay exceeds the staged admission bound.",
    );
  const outputIdentity = createPrivateDirectory(
    outputRoot,
    profile.analyzerLimits,
  );
  const directories = new Map([[outputRoot, outputIdentity]]);
  const chunk = Buffer.alloc(65536);
  for (const record of inventory.records) {
    const destination = join(outputRoot, record.path);
    const parent = dirname(destination);
    verifyPrivateDirectory(parent, directories.get(parent));
    if (record.type === "directory") {
      mkdirSync(destination, { mode: 0o700 });
      directories.set(destination, directoryIdentity(destination));
      continue;
    }
    const source = safePath(candidateRoot, record.path, { file: true });
    const { descriptor: input, stat } = openRegularFile(source);
    let output;
    try {
      if (fingerprint(stat) !== record.fingerprint)
        fail("CANDIDATE_CHANGED", "Candidate changed after staging admission.");
      output = openSync(destination, "wx", 0o600);
      let offset = 0,
        size;
      while (
        (size = readSync(
          input,
          chunk,
          0,
          Math.min(chunk.length, record.size - offset + 1),
          offset,
        )) > 0
      ) {
        offset += size;
        if (offset > record.size)
          fail("CANDIDATE_CHANGED", "Candidate grew during staging.");
        let written = 0;
        while (written < size)
          written += writeSync(output, chunk, written, size - written);
      }
      if (
        offset !== record.size ||
        fingerprint(fstatSync(input)) !== record.fingerprint
      )
        fail("CANDIDATE_CHANGED", "Candidate changed during staging.");
    } finally {
      closeSync(input);
      if (output !== undefined) closeSync(output);
    }
  }
  verifyPrivateDirectory(outputRoot, outputIdentity);
  mkdirSync(join(outputRoot, reserved), { mode: 0o700 });
  const configPath = stagedPolicyPath;
  writeQualificationFile(outputRoot, configPath, snapshot);
  const staging = {
    configPath,
    configurationSource,
    profile,
    trustedConfigurationSnapshotSha256: digest(snapshot),
    // Pre-overlay candidate population; the staged identity below includes the overlay.
    candidateEntryCount: inventory.entries,
    candidateFileBytes: inventory.bytes,
    stagedDataSha256: stagedDataDigest(outputRoot, profile),
  };
  return {
    staging,
    policy,
    trustedPolicy: {
      source: configurationSource,
      sha256: staging.trustedConfigurationSnapshotSha256,
      authored: policy.authored,
    },
  };
}

import { resourceInvocation } from "./resource-controls.js";

import { contained } from "./path-containment.js";
