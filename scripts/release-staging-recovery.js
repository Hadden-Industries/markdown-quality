// SPDX-License-Identifier: AGPL-3.0-only
/** Attribute a partial recovery to original staging before the candidate has a complete public archive. */
import { repository } from "./release-identity.js";
import {
  releaseContract,
  recordedReleaseChannel,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { native, producerNpmCommand } from "./commands.js";
import { hash } from "./release-bytes.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import { verifyReleaseProvenance } from "./provenance.js";
import { readStagingJournal } from "./release-staging-evidence.js";
import { readPackageTags } from "./release-labels.js";
import { verifyNoPendingStages } from "./release-stage-guards.js";
import { stagingStepNames } from "./publication-steps.js";
import { validatePublicationOrigins } from "./publication-origins.js";

/** npm owns tarball integrity and cryptographic provenance verification; no candidate code executes. */
export function verifyPublishedStageOrigins(
  manifest,
  origins,
  archives,
  command = producerNpmCommand,
) {
  const directory = mkdtempSync(
    join(tmpdir(), "markdown-quality-stage-reconciliation-"),
  );
  try {
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        private: true,
        name: "stage-reconciliation",
        version: "1.0.0",
        dependencies: Object.fromEntries(
          archives.map((archive) => [archive.package, manifest.version]),
        ),
      }),
    );
    command(
      [
        "install",
        "--force",
        "--ignore-scripts",
        "--no-audit",
        "--fund=false",
        "--registry=https://registry.npmjs.org/",
      ],
      { cwd: directory },
    );
    const lock = JSON.parse(readFileSync(join(directory, "package-lock.json")));
    for (const archive of archives)
      assert.equal(
        lock.packages[`node_modules/${archive.package}`].integrity,
        archive.integrity,
      );
    const raw = command(
      ["audit", "signatures", "--json", "--include-attestations"],
      { cwd: directory },
    );
    const audit = JSON.parse(raw);
    verifyReleaseProvenance(audit, archives, {
      version: manifest.version,
      source: manifest.source.head,
      publicationOrigins: origins,
    });
    return {
      audit,
      auditSha256: hash(Buffer.from(raw)),
      lockSha256: hash(readFileSync(join(directory, "package-lock.json"))),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** An already public one-core stage can be retained without issuing another npm request. */
export async function authenticatePublishedCoreStage(
  entry,
  { release, map, review },
  {
    gh,
    publicBytes,
    publicProof = verifyPublishedStageOrigins,
    tags = readPackageTags,
    latestStageWriteAt,
  },
) {
  verifyReleaseManifestMembership(release, release.version);
  assert.equal(releaseContract(release.version).kind, "core-only");
  const [archive] = release.archives;
  const [retained] = map.records;
  assert.equal(retained.state, "retained");
  assert.equal(map.recovery.run, String(entry.run.id));
  assert.equal(map.recovery.attempt, String(entry.attempt));
  assert.equal(retained.run, map.recovery.run);
  assert.equal(retained.attempt, map.recovery.attempt);
  assert.equal(retained.source, entry.run.head_sha);
  assert.equal(entry.run.path, ".github/workflows/publish.yml");
  assert.equal(entry.run.event, "workflow_dispatch");
  assert.equal(entry.run.head_branch, "main");
  assert.equal(entry.run.actor.login.toLowerCase(), "maksymshostak");
  assert.equal(entry.run.status, "completed");
  assert.equal(entry.job.name, "stage");
  assert.equal(entry.job.status, "completed");
  assert.equal(entry.job.run_id, entry.run.id);
  assert.equal(entry.job.run_attempt, entry.attempt);
  assert.equal(entry.job.head_sha, entry.run.head_sha);
  const [stage] = stagingStepNames(entry.job, release.version);
  const steps = entry.job.steps.filter(({ name }) => name === stage);
  assert.equal(steps.length, 1, "Missing original core request step");
  assert.equal(steps[0].status, "completed");
  assert.ok(
    ["failure", "cancelled", "timed_out"].includes(steps[0].conclusion),
    "Recover the actual uncertain core request",
  );
  const file = (name) => {
    const original = entry.files[name];
    assert.ok(original, "Missing original stage evidence for " + name);
    const bytes = Buffer.from(original.base64, "base64");
    assert.equal(hash(bytes), original.sha256);
    return bytes;
  };
  const manifest = file("frozen-release/release-manifest.json");
  assert.equal(hash(manifest), map.manifestSha);
  assert.deepEqual(JSON.parse(manifest), release);
  const originalMap = file("frozen-release/publication-origins.json");
  assert.equal(hash(originalMap), map.recovery.originsSha256);
  const originals = JSON.parse(originalMap);
  validatePublicationOrigins(
    originals,
    {
      version: release.version,
      artifactSource: release.source.head,
      manifestSha: map.manifestSha,
      candidateRun: map.candidateRun,
      controlSource: entry.run.head_sha,
      run: retained.run,
      attempt: retained.attempt,
      recovery: originals.recovery,
      decision: originals.decision,
    },
    release.archives,
  );
  const [origin] = originals.records;
  assert.equal(originals.schemaVersion, 2);
  assert.equal(originals.manifestSha, map.manifestSha);
  assert.equal(originals.version, release.version);
  assert.equal(originals.controlSource, entry.run.head_sha);
  assert.equal(String(originals.run), map.recovery.run);
  assert.equal(String(originals.attempt), map.recovery.attempt);
  assert.deepEqual(retained, { ...origin, state: "retained" });
  assert.equal(origin.state, "planned");
  assert.equal(origin.package, archive.package);
  const priorReview = verifyReleaseAcceptance(
    file("provider/release-review.json"),
    originals.decision.reviewSha256,
    release,
    map.manifestSha,
    "review",
  );
  assert.equal(priorReview.controller, origin.source);
  assert.equal(priorReview.operationId, review.operationId);
  const originalChannel = verifyRecordedReleaseChannel(
    priorReview.channel,
    originals.decision.channel,
  );
  assert.equal(originalChannel, review.channel);
  const journal = file("staging-journal/core.jsonl");
  assert.equal(journal.at(-1), 10, "Incomplete original core staging journal");
  assert.deepEqual(
    review.retainedStage,
    {
      run: retained.run,
      attempt: retained.attempt,
      job: String(entry.job.id),
      journalSha256: hash(journal),
    },
    "Retaining an uncertain core stage requires the owner's exact original journal approval",
  );
  const [request, result] = readStagingJournal(journal, archive, origin, {
    decision: originals.decision,
    channel: originalChannel,
  });
  assert.deepEqual(request.origin, origin);
  assert.deepEqual(request.decision, originals.decision);
  if (result) {
    assert.equal(result.state, "outcome-unknown");
    assert.deepEqual(result.origin, origin);
    assert.deepEqual(result.decision, originals.decision);
  }
  verifyNoPendingStages(review.stageInventory, {
    version: release.version,
    latestStageWriteAt,
  });
  const expectedLatest =
    review.channel === "latest"
      ? release.version
      : priorReview.guards.defaults[archive.package];
  assert.equal(review.guards.selectedLabels[archive.package], release.version);
  assert.equal(review.guards.defaults[archive.package], expectedLatest);
  assert.equal(review.guards.githubLatest, priorReview.guards.githubLatest);
  const aliases = tags(archive.package);
  assert.equal(
    aliases[review.channel] ?? null,
    release.version,
    "The original stage is not publicly visible",
  );
  assert.equal(
    aliases.latest ?? null,
    expectedLatest,
    "The prior npm default changed",
  );
  let latest;
  try {
    latest = JSON.parse(
      gh(["api", "repos/" + repository + "/releases/latest"]),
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
    if (code !== 404 || review.guards.githubLatest !== null) throw error;
    latest = null;
  }
  assert.equal(
    latest,
    review.guards.githubLatest,
    "GitHub latest changed before core recovery",
  );
  await publicBytes(release);
  const provenance = await publicProof(release, originals, [archive]);
  return {
    kind: "original-core-stage-published",
    ...review.retainedStage,
    version: release.version,
    package: archive.package,
    channel: review.channel,
    integrity: archive.integrity,
    sha256: archive.sha256,
    manifestSha256: map.manifestSha,
    ...provenance,
  };
}

/** Original provider metadata has already been authenticated by collectWriterHistory. */
export async function authenticateStagingRecovery(
  entry,
  operation,
  {
    gh = (args) => native("gh", args),
    verifyTag = verifyReleaseTag,
    publicProof = verifyPublishedStageOrigins,
  } = {},
) {
  assert.equal(entry.job.name, "stage");
  assert.equal(entry.run.path, ".github/workflows/publish.yml");
  assert.equal(entry.run.event, "workflow_dispatch");
  assert.equal(entry.run.head_branch, "main");
  assert.equal(entry.run.status, "completed");
  assert.equal(entry.job.run_id, entry.run.id);
  assert.equal(entry.job.run_attempt, entry.attempt);
  assert.equal(entry.job.head_sha, entry.run.head_sha);
  assert.equal(entry.job.status, "completed");
  assert.equal(entry.run.actor.login.toLowerCase(), "maksymshostak");
  const file = (name) => {
    const retained = entry.files[name];
    assert.ok(retained, `Missing original staging member: ${name}`);
    const bytes = Buffer.from(retained.base64, "base64");
    assert.equal(hash(bytes), retained.sha256);
    return bytes;
  };
  const manifestBytes = file("frozen-release/release-manifest.json"),
    manifest = JSON.parse(manifestBytes);
  const contract = releaseContract(manifest.version);
  if (contract.kind === "core-only")
    verifyReleaseManifestMembership(manifest, manifest.version);
  assert.equal(
    hash(manifestBytes),
    operation.affectedManifestSha256,
    "Bind the affected candidate separately from recovery target qualification",
  );
  const reviewBytes = file("provider/release-review.json");
  const review = verifyReleaseAcceptance(
    reviewBytes,
    operation.originalDecisionSha256,
    manifest,
    hash(manifestBytes),
    "review",
  );
  assert.equal(review.schemaVersion, contract.kind === "core-only" ? 3 : 2);
  assert.equal(review.controller, entry.run.head_sha);
  assert.equal(review.operationId, operation.originalOperationId);
  const origins = JSON.parse(file("frozen-release/publication-origins.json"));
  const channel = verifyRecordedReleaseChannel(
    review.channel,
    contract.kind === "native" && origins.schemaVersion === 1
      ? recordedReleaseChannel()
      : origins.decision?.channel,
  );
  assert.equal(channel, operation.label);
  assert.equal(origins.manifestSha, hash(manifestBytes));
  const api = (path) => JSON.parse(gh(["api", `repos/${repository}/${path}`]));
  const reference = api(`git/ref/tags/v${manifest.version}`);
  verifyTag(reference, api(`git/tags/${reference.object.sha}`), manifest);
  try {
    const release = api(`releases/tags/v${manifest.version}`);
    assert.ok(
      !(release.immutable && !release.draft && release.prerelease === false),
      "Completed stable releases require a whole-family restore",
    );
  } catch (error) {
    if (error.httpStatus !== 404) throw error;
  }
  assert.deepEqual(
    Object.keys(operation.originalJournals).sort(),
    [...operation.scope.npm].sort(),
  );
  const archives = manifest.archives.filter((archive) =>
    operation.scope.npm.includes(archive.package),
  );
  assert.equal(archives.length, operation.scope.npm.length);
  assert.ok(archives.length > 0);
  const effects = [],
    journals = [];
  for (const archive of archives) {
    assert.equal(archive.package, contract.members[archive.name]);
    const bytes = file(`staging-journal/${archive.name}.jsonl`);
    assert.equal(hash(bytes), operation.originalJournals[archive.package]);
    journals.push(bytes);
    const records = bytes
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(records[0].state, "attempted");
    assert.ok(records.length <= 2);
    for (const record of records) {
      for (const name of ["package", "version", "sha256", "integrity"])
        assert.equal(record[name], archive[name]);
      assert.equal(record.tag, operation.label);
      assert.deepEqual(record.decision, origins.decision);
      assert.equal(record.origin.run, String(entry.run.id));
      assert.equal(record.origin.attempt, String(entry.attempt));
      assert.equal(record.origin.source, entry.run.head_sha);
    }
    assert.equal(operation.priors[archive.package], manifest.version);
    assert.equal(
      operation.targets[archive.package],
      review.guards.selectedLabels[archive.package],
    );
    effects.push({
      provider: "npm",
      subject: archive.package,
      prior: review.guards.selectedLabels[archive.package],
      target: manifest.version,
      outcome: "acknowledged",
    });
  }
  assert.equal(hash(journals[0]), operation.originalJournalSha256);
  const observation = await publicProof(manifest, origins, archives);
  return {
    entry: {
      ...entry,
      files: {
        ...entry.files,
        "operation.json": {
          sha256: hash(reviewBytes),
          base64: reviewBytes.toString("base64"),
        },
      },
    },
    bytes: journals[0],
    context: {
      operationId: review.operationId,
      decisionSha256: hash(reviewBytes),
      manifestSha256: hash(manifestBytes),
      channel,
    },
    effects,
    observation,
  };
}
