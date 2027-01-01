// SPDX-License-Identifier: AGPL-3.0-only
/** Check an owner's downloaded stage and its guarded public defaults before approval. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { validatePublicationOrigins } from "./publication-origins.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { readStagingJournal } from "./release-staging-evidence.js";
import {
  verifyStageGithubGuard,
  verifyStageTagGuard,
} from "./release-stage-guards.js";
import { readPackageTags } from "./release-labels.js";
import {
  archiveDigests,
  hash,
  releaseBytes,
  verifyArchiveDigests,
} from "./release-bytes.js";

function inspectOriginalStage(
  { directory, originsSha, release, manifestSha, archive, stageId, channel },
  { read, tags, gh },
) {
  const raw = read(
    join(directory, "frozen-release/publication-origins.json"),
    1_048_576,
  );
  assert.equal(
    hash(raw),
    originsSha,
    "The original staging origin map differs",
  );
  const map = JSON.parse(raw);
  assert.equal(map.schemaVersion, 2);
  verifyRecordedReleaseChannel(channel, map.decision.channel);
  validatePublicationOrigins(
    map,
    {
      ...map,
      version: release.version,
      artifactSource: release.source.head,
      manifestSha,
    },
    release.archives,
  );
  const [origin] = map.records;
  assert.equal(
    origin.state,
    "planned",
    "Use the original producing stage artifact",
  );
  const journal = read(join(directory, "staging-journal/core.jsonl"), 65536);
  const acknowledgement = readStagingJournal(journal, archive, origin, {
    channel: map.decision.channel,
    decision: map.decision,
  }).at(-1);
  assert.equal(
    acknowledgement.state,
    "staged-awaiting-owner",
    "The private request has no acknowledged stage ID",
  );
  assert.equal(
    stageId,
    acknowledgement.stageId,
    "Private stage ID differs from the original acknowledgement",
  );
  const review = verifyReleaseAcceptance(
    read(join(directory, "provider/release-review.json"), 48 * 1024),
    origin.reviewSha256,
    release,
    manifestSha,
    "review",
  );
  assert.equal(review.controller, origin.source);
  assert.equal(review.operationId, map.decision.operationId);
  assert.equal(String(review.candidate.run), map.candidateRun);
  verifyRecordedReleaseChannel(review.channel, map.decision.channel);
  const observed = tags(archive.package, {
    allowAbsentPackage:
      review.guards.defaults[archive.package] === null &&
      review.guards.selectedLabels[archive.package] === null,
  });
  const selected = observed[channel] ?? null;
  verifyStageTagGuard(review, archive.package, channel, {
    selected,
    latest: observed.latest ?? null,
  });
  assert.notEqual(
    selected,
    release.version,
    "The reviewed core is already public on the selected channel",
  );
  verifyStageGithubGuard(review, gh);
  return { acknowledgement, approvedAt: review.acceptedAt };
}

function verifyTime(checkedAt, ...earliest) {
  const time = Date.parse(checkedAt);
  assert.ok(Number.isFinite(time), "Missing private stage inspection time");
  for (const bound of earliest)
    if (bound !== undefined)
      assert.ok(
        time >= Date.parse(bound),
        "Private inspection predates the authenticated review or stage acknowledgement",
      );
}

/** Reopen the accepted receipt with the independently retained original acknowledgement. */
export function verifyStagedTarballCheck(
  check,
  archive,
  manifestSha,
  acknowledgement,
  approvedAt,
) {
  assert.equal(
    acknowledgement?.state,
    "staged-awaiting-owner",
    "The private request has no acknowledged stage ID",
  );
  assert.equal(
    check?.status,
    "verified",
    "Missing the owner's private staged tarball check",
  );
  assert.equal(
    check.stageId,
    acknowledgement.stageId,
    "Private stage ID differs from the original acknowledgement",
  );
  assert.equal(check.tag, acknowledgement.tag);
  assert.equal(check.member, archive.name);
  assert.equal(check.package, archive.package);
  assert.equal(check.version, archive.version);
  assert.deepEqual(check.manifestSha256, {
    expected: manifestSha,
    observed: manifestSha,
  });
  const digests = { sha256: archive.sha256, integrity: archive.integrity };
  assert.deepEqual(check.expected, digests);
  assert.deepEqual(check.observed, digests);
  verifyTime(check.checkedAt, approvedAt, acknowledgement.acknowledgedAt);
}

/** The owner independently checks the pending provider stage with npm stage view. */
export function checkStagedTarball(
  args,
  {
    read = releaseBytes,
    tags = readPackageTags,
    gh,
    now = Date.now,
    report = (result) => console.log(JSON.stringify(result, null, 2)),
  } = {},
) {
  const [
    manifestPath,
    manifestSha256,
    member,
    stageId,
    channel,
    tarballPath,
    directory,
    originsSha,
  ] = args;
  const result = { status: "refused", stageId, tag: channel, member };
  try {
    assert.ok(
      args.length === 6 || args.length === 8,
      "Usage: verify-staged-tarball.js MANIFEST MANIFEST_SHA256 MEMBER STAGE_ID CHANNEL DOWNLOADED_TGZ [ORIGINAL_STAGE ORIGINS_SHA256]",
    );
    assert.ok(
      ["pilot", "latest"].includes(channel),
      "Unknown reviewed channel",
    );
    assert.ok(
      typeof stageId === "string" &&
        stageId.length > 0 &&
        stageId.length <= 256 &&
        !/[\r\n]/u.test(stageId),
      "Expected the original journal's stage ID",
    );
    assert.match(manifestSha256, /^[a-f0-9]{64}$/u);
    const manifestBytes = read(
      manifestPath,
      1_048_576,
      "Expected a bounded regular qualification manifest",
    );
    result.manifestSha256 = {
      expected: manifestSha256,
      observed: hash(manifestBytes),
    };
    assert.equal(
      result.manifestSha256.observed,
      manifestSha256,
      "Qualification manifest SHA-256 mismatch",
    );
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    const contract = verifyReleaseManifestMembership(
      manifest,
      manifest.version,
      { allowUnversionedNative: true },
    );
    assert.ok(Object.hasOwn(contract.members, member));
    const entries = manifest.archives.filter(
      (archive) => archive.name === member,
    );
    assert.equal(entries.length, 1, "Expected exactly one manifest member");
    const archive = entries[0];
    assert.equal(archive.package, contract.members[member]);
    assert.equal(typeof manifest.version, "string");
    assert.equal(archive.version, manifest.version);
    result.package = archive.package;
    result.version = archive.version;
    result.expected = { sha256: archive.sha256, integrity: archive.integrity };
    const bytes = read(
      tarballPath,
      20_000_000,
      "Expected a bounded regular downloaded tarball",
    );
    result.observed = archiveDigests(bytes);
    verifyArchiveDigests(result.observed, result.expected);
    if (contract.backend === "first-party")
      verifyFirstPartyArchiveInventory(manifest, archive.files);
    if (contract.kind === "core-only") {
      assert.equal(
        args.length,
        8,
        "Supply the original acknowledged stage and its origin-map digest",
      );
      const { acknowledgement, approvedAt } = inspectOriginalStage(
        {
          directory,
          originsSha,
          release: manifest,
          manifestSha: manifestSha256,
          archive,
          stageId,
          channel,
        },
        { read, tags, gh },
      );
      result.checkedAt = new Date(now()).toISOString();
      verifyTime(result.checkedAt, approvedAt, acknowledgement.acknowledgedAt);
    } else assert.equal(args.length, 6);
    result.status = "verified";
  } catch (error) {
    result.reason = error.message;
  }
  report(result);
  return result.status === "verified" ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = checkStagedTarball(process.argv.slice(2));
