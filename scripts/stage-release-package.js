// SPDX-License-Identifier: AGPL-3.0-only
/** Stage one frozen archive; the registry's owner approval remains a separate action. */
import { native, producerNpmCommand } from "./commands.js";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseBytes, verifyArchiveBytes } from "./release-bytes.js";
import { publicationContext } from "./publication-context.js";
import {
  preparePublicationEnvironment,
  verifyCurrentPublicationRef,
} from "./prepare-publication-environment.js";
import { createHash } from "node:crypto";
import {
  releaseContract,
  releaseStageChannel,
  verifyRecordedReleaseChannel,
  releaseVersion,
} from "./release-coordinates.js";
import {
  ownerDecisionSchemaVersions,
  verifyReleaseAcceptance,
} from "./release-acceptance.js";
import { verifyStageGuards } from "./release-stage-guards.js";
import { admitPriorReleaseEffects } from "./release-history.js";

/** Persist intent before a single native request; any ambiguous result forbids replay. */
export function stageReleaseArchive({
  archive,
  path,
  journalDirectory,
  origin,
  channel,
  decision,
  command = producerNpmCommand,
  now = Date.now,
}) {
  const tag = releaseStageChannel(
    archive.version,
    channel === undefined ? decision?.channel : channel,
  );
  if (decision) verifyRecordedReleaseChannel(tag, decision.channel);
  verifyArchiveBytes(releaseBytes(path, 20_000_000), archive);
  const { kind, members } = releaseContract(archive.version);
  assert.ok(Object.hasOwn(members, archive.name));
  assert.equal(archive.package, members[archive.name]);
  assert.match(origin.source, /^[a-f0-9]{40}$/u);
  for (const value of [origin.run, origin.attempt])
    assert.match(String(value), /^[1-9]\d{0,15}$/u);
  mkdirSync(journalDirectory, { recursive: true });
  const journal = join(journalDirectory, `${archive.name}.jsonl`);
  const subject = {
    package: archive.package,
    version: archive.version,
    sha256: archive.sha256,
    integrity: archive.integrity,
    tag,
    origin,
    ...(decision ? { schemaVersion: 2, decision } : {}),
  };
  writeFileSync(
    join(journalDirectory, `${archive.name}-startup.json`),
    JSON.stringify({ state: "startup", ...subject }) + "\n",
    { flag: "wx", flush: true },
  );
  // Exclusive creation prevents an Actions rerun from replaying a local request.
  // A new run must additionally reconcile the prior provider step and origin map.
  writeFileSync(
    journal,
    JSON.stringify({ state: "attempted", ...subject }) + "\n",
    { flag: "wx", flush: true },
  );
  try {
    const raw = command([
      "stage",
      "publish",
      path,
      "--ignore-scripts",
      "--access=public",
      `--tag=${tag}`,
      "--provenance",
      "--json",
      "--registry=https://registry.npmjs.org/",
    ]);
    writeFileSync(join(journalDirectory, `${archive.name}-npm.json`), raw, {
      flag: "wx",
    });
    const response = JSON.parse(raw);
    assert.deepEqual(Object.keys(response), [archive.package]);
    const staged = response[archive.package];
    assert.equal(staged.name, archive.package);
    assert.equal(staged.version, archive.version);
    assert.equal(staged.integrity, archive.integrity);
    assert.ok(
      typeof staged.stageId === "string" &&
        staged.stageId.length > 0 &&
        staged.stageId.length <= 256 &&
        !/[\r\n]/u.test(staged.stageId),
      "npm did not return an inspectable stage identity",
    );
    const result = {
      state: "staged-awaiting-owner",
      ...subject,
      stageId: staged.stageId,
      ...(kind === "core-only" && {
        acknowledgedAt: new Date(now()).toISOString(),
      }),
    };
    appendFileSync(journal, JSON.stringify(result) + "\n", { flush: true });
    return result;
  } catch (error) {
    appendFileSync(
      journal,
      JSON.stringify({
        state: "outcome-unknown",
        ...subject,
        message:
          "Inspect the retained native response and npm stage inventory; do not repeat this request.",
      }) + "\n",
      { flush: true },
    );
    throw error;
  }
}

/** Shared admission for protected preflight and the real stage job. */
export function preflightStageHistory(
  release,
  manifestSha,
  map,
  review,
  env,
  options = {},
) {
  return admitPriorReleaseEffects(
    {
      operation: "stage",
      operationId: review.operationId,
      version: release.version,
      manifestSha256: manifestSha,
      settlements: review.settlements ?? [],
    },
    {
      env: { ...env, OPERATION_SHA: env.REVIEW_SHA },
      checkpoint: env.HISTORY_CHECKPOINT,
      stageContinuation: {
        release,
        map,
        publicationHistory: options.publicationHistory,
        review: {
          ...review,
          channel: map.decision
            ? verifyRecordedReleaseChannel(review.channel, map.decision.channel)
            : releaseStageChannel(release.version, review.channel),
        },
      },
      ...options,
    },
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [name, directory, journalDirectory] = process.argv.slice(2);
  const preflight = name === "--preflight";
  assert.equal(
    process.argv.length,
    preflight ? 4 : 5,
    "Usage: stage-release-package.js PLATFORM ARCHIVES JOURNAL_DIRECTORY | --preflight ARCHIVES",
  );
  const manifestBytes = readFileSync(join(directory, "release-manifest.json"));
  const manifestSha = createHash("sha256").update(manifestBytes).digest("hex");
  assert.equal(manifestSha, process.env.MANIFEST_SHA);
  const release = JSON.parse(manifestBytes);
  assert.equal(
    releaseContract(release.version).kind,
    "core-only",
    "Current staging requires the core-only release",
  );
  assert.ok(preflight || name === "core");
  const map = JSON.parse(
    readFileSync(join(directory, "publication-origins.json")),
  );
  const context = publicationContext(process.env);
  const environment = preparePublicationEnvironment(
    release,
    manifestSha,
    map,
    context,
  );
  if (!preflight)
    assert.equal(
      environment[`STAGE_${name.replaceAll("-", "_").toUpperCase()}`],
      "true",
      "This package is not eligible for this staging phase",
    );
  const reviewBytes = releaseBytes("provider/release-review.json", 48 * 1024);
  assert.ok(
    reviewBytes.equals(Buffer.from(process.env.REVIEW_JSON ?? "")),
    "Staging review differs from authenticated dispatch",
  );
  const review = verifyReleaseAcceptance(
    reviewBytes,
    process.env.REVIEW_SHA,
    release,
    manifestSha,
    "review",
  );
  assert.equal(
    review.schemaVersion,
    ownerDecisionSchemaVersions(release.version).at(-1),
  );
  assert.equal(map.decision.reviewSha256, process.env.REVIEW_SHA);
  const admission = await preflightStageHistory(
    release,
    manifestSha,
    map,
    review,
    process.env,
    map.records[0].state === "retained" ||
      (map.recovery &&
        releaseContract(release.version).backend === "first-party")
      ? {
          publicationHistory: JSON.parse(
            readFileSync("provider/publication-history.json"),
          ),
        }
      : {},
  );
  if (!preflight) {
    const archive = release.archives.find(
      (candidate) => candidate.name === name,
    );
    verifyStageGuards(review, release, archive, map, journalDirectory, {
      // Admission already authenticated every original writer. Reuse its compact
      // freshness proof instead of reparsing the full retained history snapshot.
      latestStageWriteAt: admission.latestStageWriteAt,
    });
    // The branch can advance while registry checks and writer admission run.
    verifyCurrentPublicationRef(
      JSON.parse(
        native("gh", ["api", `repos/${context.repository}/git/ref/heads/main`]),
      ),
      context,
    );
    const result = stageReleaseArchive({
      archive,
      path: resolve(directory, archive.filename),
      journalDirectory,
      origin: map.records.find((record) => record.package === archive.package),
      channel: map.decision.channel,
      decision: map.decision,
    });
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `Staged ${result.package}@${result.version} under ${result.tag}. Recheck stage identity, digest, channel and current defaults before owner approval with 2FA. Public availability has not been established.\n`,
      );
  }
}
