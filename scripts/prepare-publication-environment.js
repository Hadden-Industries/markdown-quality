// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePublicationOrigins } from "./publication-origins.js";
import { verifyReleaseQualificationContext } from "./verify-publication.js";
import {
  releaseVersion,
  releaseContract,
  recordedReleaseChannel,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";

const boundedBytes = (path, maximum = 1_048_576) => releaseBytes(path, maximum);
const json = (path) => JSON.parse(boundedBytes(path).toString("utf8"));

export function verifyPublicationArchiveBytes(directory, release) {
  const { members } = releaseContract(release.version);
  for (const archive of release.archives) {
    assert.equal(archive.package, members[archive.name]);
    releaseVersion(archive.version);
    assert.equal(
      archive.filename,
      `${archive.package.slice(1).replace("/", "-")}-${archive.version}.tgz`,
    );
    const bytes = boundedBytes(join(directory, archive.filename), 20_000_000);
    verifyArchiveBytes(bytes, archive);
  }
}

function admittedEnvironment(directory, context) {
  const bytes = boundedBytes(join(directory, "release-manifest.json"));
  const sha = createHash("sha256").update(bytes).digest("hex");
  assert.equal(sha, process.env.MANIFEST_SHA);
  const release = JSON.parse(bytes);
  const values = preparePublicationEnvironment(
    release,
    sha,
    json(join(directory, "publication-origins.json")),
    context,
  );
  verifyPublicationArchiveBytes(directory, release);
  return values;
}

export function verifyCurrentPublicationRef(currentRef, context) {
  validatePublicationContext(context);
  assert.ok(
    ["natives", "core", "core-only"].includes(context.phase),
    "Choose an explicit staging phase",
  );
  assert.equal(currentRef.ref, "refs/heads/main");
  assert.equal(
    currentRef.object.sha,
    context.head,
    "Default branch advanced after admission",
  );
}

export function preparePublicationEnvironment(
  release,
  manifestSha,
  map,
  context,
) {
  validatePublicationContext(context);
  const contract = releaseContract(release.version);
  assert.ok(
    (contract.kind === "core-only"
      ? ["core-only"]
      : ["natives", "core"]
    ).includes(context.phase),
    "Choose the staging phase for the authenticated release family",
  );
  if (contract.kind === "core-only")
    verifyReleaseManifestMembership(release, release.version);
  releaseVersion(release.version);
  assert.deepEqual(
    release.archives.map((a) => a.name),
    Object.keys(contract.members),
  );
  const recovery = context.recoveryRun
    ? {
        run: String(context.recoveryRun),
        attempt: String(context.recoveryAttempt),
        originsSha256: context.recoveryOriginsSha ?? "",
      }
    : null;
  assert.ok(
    recovery || (!context.recoveryAttempt && !context.recoveryOriginsSha),
  );
  const channel = verifyRecordedReleaseChannel(
    context.decision?.channel,
    contract.kind === "native" && map.schemaVersion === 1
      ? recordedReleaseChannel()
      : map.decision?.channel,
  );
  validatePublicationOrigins(
    map,
    {
      version: release.version,
      artifactSource: release.source.head,
      manifestSha,
      candidateRun: String(context.runId),
      controlSource: context.head,
      run: String(context.publicationRun),
      attempt: String(context.publicationAttempt),
      recovery,
      ...(context.decision
        ? { decision: { ...context.decision, channel } }
        : {}),
    },
    release.archives,
  );
  const result = {
    RELEASE_VERSION: release.version,
    ...(contract.kind === "core-only" ? { RELEASE_FAMILY: contract.kind } : {}),
    RELEASE_CHANNEL: channel,
  };
  for (let index = 0; index < release.archives.length; index++) {
    const archive = release.archives[index];
    const packageName = contract.members[archive.name];
    assert.equal(archive.package, packageName);
    assert.equal(archive.version, release.version);
    assert.equal(
      archive.filename,
      `${packageName.slice(1).replace("/", "-")}-${release.version}.tgz`,
    );
    assert.match(archive.sha256, /^[a-f0-9]{64}$/u);
    assert.match(archive.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/u);
    const key = archive.name.replaceAll("-", "_").toUpperCase();
    result[`${key}_INTEGRITY`] = archive.integrity;
    result[`STAGE_${key}`] = String(
      map.records[index].state === "planned" &&
        (context.phase === "core" || context.phase === "core-only"
          ? archive.name === "core"
          : archive.name !== "core"),
    );
  }
  if (context.phase === "core") {
    assert.ok(recovery, "Core staging requires an explicit continuation");
    assert.ok(
      map.records.slice(0, 2).every((record) => record.state === "retained"),
      "Both native requests must be retained before core staging",
    );
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4);
  const context = publicationContext(process.env);
  if (process.argv[2] === "--candidate-context") {
    const candidate = verifyReleaseQualificationContext(
      json(join(process.argv[3], "run.json")),
      context,
    );
    assert.ok(process.env.GITHUB_OUTPUT);
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `artifact-source=${candidate.source}\ncandidate-attempt=${candidate.attempt}\n`,
    );
  } else if (process.argv[2] === "--current-ref") {
    verifyCurrentPublicationRef(json(process.argv[3]), context);
    admittedEnvironment("frozen-release", context);
  } else {
    assert.equal(process.argv[2], "--environment");
    const values = admittedEnvironment(process.argv[3], context);
    assert.ok(process.env.GITHUB_ENV);
    appendFileSync(
      process.env.GITHUB_ENV,
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  }
}

import { releaseBytes, verifyArchiveBytes } from "./release-bytes.js";

import {
  validatePublicationContext,
  publicationContext,
} from "./publication-context.js";
