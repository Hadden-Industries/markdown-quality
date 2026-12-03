// SPDX-License-Identifier: AGPL-3.0-only
/** Admit the owner's private latest-stage inspection and independently verify the public transition. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "./commands.js";
import {
  corePackage,
  releasePackages,
  repository,
} from "./release-identity.js";
import { hash, releaseBytes } from "./release-bytes.js";
import {
  releaseContract,
  releaseVersion,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { readPackageTags } from "./release-labels.js";
import { validatePublicationOrigins } from "./publication-origins.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { readStageInventory } from "./release-stage-guards.js";
import { readStagingJournal } from "./release-staging-evidence.js";
import { checkStagedTarball } from "./verify-staged-tarball.js";

export const latestStageEvidenceNames = {
  approval: "stage-core-approval.json",
  originalReview: "stage-core-original-review.json",
  readback: "stage-core-default-readback.json",
};

export function requiresLatestStageApproval(release, channel) {
  return (
    releaseContract(release.version).kind === "core-only" &&
    channel === "latest"
  );
}

function stageCoordinates({
  package: name,
  source,
  run,
  attempt,
  reviewSha256,
}) {
  return { package: name, source, run, attempt, reviewSha256 };
}

function checkDefaults(observation) {
  const time = Date.parse(observation.observedAt);
  assert.ok(Number.isFinite(time), "Missing provider observation time");
  assert.ok(
    observation.githubLatest === null ||
      (Number.isSafeInteger(observation.githubLatest) &&
        observation.githubLatest > 0),
  );
  assert.deepEqual(
    Object.keys(observation.npm).sort(),
    releasePackages.toSorted(),
  );
  for (const tags of Object.values(observation.npm)) {
    assert.ok(tags && typeof tags === "object" && !Array.isArray(tags));
    for (const version of Object.values(tags)) releaseVersion(version);
  }
  return time;
}

/** All provider reads are unauthenticated npm reads or the caller's read-only GitHub role. */
export function observeLatestDefaults({
  tags = readPackageTags,
  gh = (args, options) => native("gh", args, options),
  now = Date.now,
} = {}) {
  const deadline = now() + 300000;
  const npm = Object.fromEntries(
    releasePackages.map((name) => [
      name,
      tags(name, { deadline, now, allowAbsentPackage: true }),
    ]),
  );
  const remaining = deadline - now();
  assert.ok(remaining > 0, "Default observation deadline exhausted");
  let githubLatest;
  try {
    githubLatest = JSON.parse(
      gh(["api", "repos/" + repository + "/releases/latest"], {
        timeout: remaining,
      }),
    ).id;
  } catch (error) {
    let code = error.httpStatus;
    if (code === undefined) {
      try {
        code = Number(JSON.parse(error.stdout).status);
      } catch {
        throw error;
      }
    }
    if (code !== 404) throw error;
    githubLatest = null;
  }
  const observation = {
    observedAt: new Date(now()).toISOString(),
    npm,
    githubLatest,
  };
  checkDefaults(observation);
  return observation;
}

/** Reopen the private stage selection against the exact authenticated original request. */
export function verifyLatestStageApproval(
  approval,
  { release, manifestSha, origin, decision, reviewBytes, journal },
) {
  assert.ok(requiresLatestStageApproval(release, decision.channel));
  verifyReleaseManifestMembership(release, release.version);
  assert.equal(approval.schemaVersion, 1);
  assert.equal(approval.repository, repository);
  assert.equal(approval.version, release.version);
  assert.equal(approval.source, release.source.head);
  assert.equal(approval.manifestSha256, manifestSha);
  assert.deepEqual(approval.origin, stageCoordinates(origin));
  assert.equal(
    approval.journalSha256,
    hash(journal),
    "Stage inspection does not bind the exact original staging journal",
  );
  const review = verifyReleaseAcceptance(
    reviewBytes,
    origin.reviewSha256,
    release,
    manifestSha,
    "review",
  );
  assert.equal(review.controller, origin.source);
  assert.equal(review.operationId, decision.operationId);
  verifyRecordedReleaseChannel(review.channel, decision.channel);
  const ownDecision = { ...decision, reviewSha256: origin.reviewSha256 };
  const [request, result] = readStagingJournal(
    journal,
    release.archives[0],
    origin,
    {
      decision: ownDecision,
      channel: ownDecision.channel,
    },
  );
  assert.deepEqual(stageCoordinates(request.origin), stageCoordinates(origin));
  assert.deepEqual(request.decision, ownDecision);
  if (result) {
    assert.deepEqual(stageCoordinates(result.origin), stageCoordinates(origin));
    assert.deepEqual(result.decision, ownDecision);
  }
  const { stageId } = approval.stage;
  if (result?.state === "staged-awaiting-owner")
    assert.equal(result.stageId, stageId);
  assert.match(
    stageId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
  );

  const [core] = release.archives;
  const digests = { sha256: core.sha256, integrity: core.integrity };
  assert.deepEqual(
    approval.stage,
    {
      status: "verified",
      stageId,
      tag: "latest",
      member: core.name,
      manifestSha256: { expected: manifestSha, observed: manifestSha },
      package: core.package,
      version: release.version,
      expected: digests,
      observed: digests,
    },
    "Private staged archive did not match the reviewed core and channel",
  );

  const checkedAt = checkDefaults(approval.before);
  assert.ok(
    checkedAt >= Date.parse(review.acceptedAt),
    "Stage inspection predates the original review",
  );
  const inventory = readStageInventory(approval.stageInventory, {
    version: release.version,
    now: checkedAt,
  });
  const pending = inventory[corePackage].filter(
    ({ status }) => !["approved", "published", "rejected"].includes(status),
  );
  assert.equal(
    pending.length,
    1,
    "The approved stage must be the only pending core stage",
  );
  const [stage] = pending;
  assert.equal(stage.status, "pending");
  assert.equal(stage.id, stageId);
  assert.equal(stage.version, release.version);
  assert.equal(stage.tag, "latest");
  const createdAt = Date.parse(stage.createdAt);
  assert.ok(
    createdAt >= Date.parse(review.acceptedAt) &&
      createdAt <= Date.parse(approval.stageInventory.checkedAt),
    "Private stage chronology differs from the original review and inventory",
  );
  const prior = approval.before.npm[corePackage].latest ?? null;
  assert.equal(
    prior,
    review.guards.selectedLabels[corePackage],
    "Selected npm label changed before owner approval",
  );
  assert.equal(
    prior,
    review.guards.defaults[corePackage],
    "Npm latest changed before owner approval",
  );
  assert.notEqual(prior, release.version, "Core is already public on latest");
  assert.equal(
    approval.before.githubLatest,
    review.guards.githubLatest,
    "GitHub latest changed before owner approval",
  );
  return approval;
}

/** Qualification begins after the owner has approved the private stage. */
export function verifyLatestStageTransition(approval, observation) {
  assert.ok(
    checkDefaults(observation) >= checkDefaults(approval.before),
    "Public readback predates the private stage inspection",
  );
  assert.deepEqual(
    observation.npm,
    {
      ...approval.before.npm,
      [corePackage]: {
        ...approval.before.npm[corePackage],
        latest: approval.version,
      },
    },
    "Owner approval did not change exactly the reviewed npm latest label",
  );
  assert.equal(
    observation.githubLatest,
    approval.before.githubLatest,
    "GitHub latest changed before archival",
  );
  return observation;
}

export function verifyLatestStageReadback(approvalBytes, inputs, readback) {
  const approval = verifyLatestStageApproval(JSON.parse(approvalBytes), inputs);
  assert.equal(readback.schemaVersion, 1);
  assert.equal(readback.approvalSha256, hash(approvalBytes));
  return verifyLatestStageTransition(approval, readback.observation);
}

export function captureLatestStageApproval(
  args,
  { read = releaseBytes, observe = observeLatestDefaults } = {},
) {
  assert.equal(
    args.length,
    7,
    "Usage: latest-stage-approval.js ARCHIVES ORIGINAL_STAGE MANIFEST_SHA256 ORIGINS_SHA256 STAGE_ID DOWNLOADED_TGZ STAGE_INVENTORY_JSON",
  );
  const [
    directory,
    previous,
    manifestSha,
    originsSha,
    stageId,
    tarball,
    inventoryPath,
  ] = args;
  const manifestPath = join(directory, "release-manifest.json");
  const manifest = read(manifestPath, 1_048_576);
  assert.equal(hash(manifest), manifestSha);
  const release = JSON.parse(manifest);
  const originsBytes = read(
    join(previous, "frozen-release/publication-origins.json"),
    1_048_576,
  );
  assert.equal(hash(originsBytes), originsSha);
  assert.ok(
    read(
      join(previous, "frozen-release/release-manifest.json"),
      1_048_576,
    ).equals(manifest),
  );
  const map = JSON.parse(originsBytes);
  assert.equal(map.schemaVersion, 2);
  assert.ok(requiresLatestStageApproval(release, map.decision.channel));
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
    "Use the actual producing stage, not its later continuation",
  );
  const journal = read(join(previous, "staging-journal/core.jsonl"), 65536);
  const reviewBytes = read(
    join(previous, "provider/release-review.json"),
    48 * 1024,
  );
  const stageInventory = JSON.parse(read(inventoryPath, 48 * 1024));
  let stage;
  assert.equal(
    checkStagedTarball(
      [manifestPath, manifestSha, "core", stageId, "latest", tarball],
      {
        read,
        report: (checked) => {
          stage = checked;
        },
      },
    ),
    0,
    stage?.reason,
  );
  const approval = {
    schemaVersion: 1,
    repository,
    version: release.version,
    source: release.source.head,
    manifestSha256: manifestSha,
    origin: stageCoordinates(origin),
    journalSha256: hash(journal),
    stage,
    stageInventory,
    before: observe(),
  };
  return verifyLatestStageApproval(approval, {
    release,
    manifestSha,
    origin,
    decision: map.decision,
    reviewBytes,
    journal,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(
    JSON.stringify(captureLatestStageApproval(process.argv.slice(2)), null, 2),
  );
