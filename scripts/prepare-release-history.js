// SPDX-License-Identifier: AGPL-3.0-only
/** Prepare a complete public-safe checkpoint; the owner signs a fresh history ref separately. */
import assert from "node:assert/strict";
import { releaseCommit } from "./release-qualification.js";
import { releaseContract } from "./release-coordinates.js";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "./commands.js";
import {
  hash,
  regularBytes,
  readJson,
  repository,
  materializeReleaseBundle,
  verifyInventory,
  verifyProvider,
} from "./release-assets.js";
import { gitSource } from "./github-release.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import { acquireReleaseInputs } from "./acquire-release-inputs.js";
import { writerWorkflow } from "./release-writer-inventory.js";
import {
  checkpointTargets,
  collectWriterHistory,
  readSignedHistoryRefs,
} from "./release-history.js";
import { requireManualControl } from "./release-continuation.js";
import { encodeHistoryCheckpoint } from "./release-history-format.js";

/** Preserve the prior representation of the exact current immutable target. */
export function retainedCheckpointTarget(current, checkpoints) {
  const previous = checkpoints
    .flatMap(checkpointTargets)
    .filter(
      (target) => target.qualificationSha256 === current.qualificationSha256,
    );
  for (const other of previous)
    assert.deepEqual(other, previous[0], "Conflicting retained subjects");
  if (previous.length) {
    const original = previous[0];
    assert.equal(original.qualificationBase64, current.qualificationBase64);
    assert.deepEqual(original.qualified, current.qualified);
    for (const name of ["releaseId", "tagSha", "immutable"])
      assert.deepEqual(
        original.archive[name],
        current.archive[name],
        "Original immutable target changed",
      );
    const assetIdentity = (assets) =>
      assets
        .map((asset) => ({
          id: asset.id,
          name: asset.name,
          size: asset.size,
          digest: asset.digest ?? `sha256:${asset.sha256}`,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    assert.deepEqual(
      assetIdentity(original.archive.assets),
      assetIdentity(current.archive.assets),
      "Original immutable assets changed",
    );
    if (original.archival && current.archival) {
      assert.equal(original.archival.run.id, current.archival.run.id);
      assert.equal(original.archival.attempt, current.archival.attempt);
      assert.equal(
        original.archival.artifact.digest,
        current.archival.artifact.digest,
      );
    }
  }
  return previous[0] ?? current;
}

/** Immutable assets keep verbose logs and build outputs; history retains admission receipts. */
export function retainedQualificationFiles(qualified, directory) {
  const names = new Set([
    "release-manifest.json",
    "publication-origins.json",
    "signed-tag.json",
    ...Object.keys(qualified.reports),
    ...Object.keys(qualified.evidence ?? {}).filter(
      (name) =>
        name.endsWith("-package-lock.json") ||
        name.endsWith("-reconciliation.json") ||
        [
          "release-review.json",
          "release-acceptance.json",
          "security-evidence.json",
          "distribution-evidence.json",
          "native-build.json",
          "native-rights.json",
        ].includes(name),
    ),
  ]);
  const files = {};
  for (const name of readdirSync(directory)) {
    if (!names.has(name)) continue;
    const bytes = regularBytes(join(directory, name));
    files[name] = { sha256: hash(bytes), base64: bytes.toString("base64") };
  }
  return files;
}

function completedArchive(
  input,
  version,
  { env, gh, verifyTag, archiveInputId },
) {
  const qualifiedBytes = regularBytes(join(input, "qualification.json"));
  assert.equal(hash(qualifiedBytes), env.QUALIFICATION_SHA);
  const qualified = JSON.parse(qualifiedBytes);
  assert.equal(
    qualified.version,
    version,
    "Hosted export requires the current release qualification",
  );
  const scratch = mkdtempSync(join(tmpdir(), "markdown-quality-checkpoint-"));
  try {
    const logical = join(scratch, "logical");
    const assets = materializeReleaseBundle(
      qualified,
      join(input, "bundle"),
      logical,
      gitSource(qualified, process.cwd()),
    );
    const api = (path) =>
      JSON.parse(gh(["api", `repos/${repository}/${path}`]));
    const reference = api(`git/ref/tags/v${qualified.version}`);
    verifyTag(reference, api(`git/tags/${reference.object.sha}`), {
      version: qualified.version,
      source: { head: releaseCommit(qualified) },
    });
    const release = api(`releases/tags/v${qualified.version}`);
    assert.equal(release.immutable, true);
    assert.equal(release.draft, false);
    verifyInventory(release, assets);
    gh([
      "release",
      "verify",
      `v${qualified.version}`,
      "--repo",
      repository,
      "--format",
      "json",
    ]);
    for (const asset of assets)
      gh([
        "release",
        "verify-asset",
        `v${qualified.version}`,
        join(input, "bundle", asset.name),
        "--repo",
        repository,
        "--format",
        "json",
      ]);
    const providers = [];
    for (const expected of [qualified.candidate, qualified.publication]) {
      const path = `actions/runs/${expected.run}/attempts/${expected.attempt}`;
      const provider = {
        run: api(path),
        jobs: api(`${path}/jobs?per_page=100`),
      };
      verifyProvider(provider, expected);
      const pages = JSON.parse(
        gh([
          "api",
          `repos/${repository}/actions/runs/${expected.run}/artifacts?per_page=100`,
          "--paginate",
          "--slurp",
        ]),
      );
      const artifacts = pages.flatMap((page) => page.artifacts);
      assert.ok(artifacts.length > 0);
      for (const artifact of artifacts) {
        assert.equal(artifact.workflow_run.id, Number(expected.run));
        assert.equal(artifact.workflow_run.head_sha, expected.source);
        assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/u);
      }
      providers.push({ ...provider, artifacts });
    }
    const archiveRun = api(
      `actions/runs/${env.ARCHIVE_RUN}/attempts/${env.ARCHIVE_ATTEMPT}`,
    );
    const archiveJobs = api(
      `actions/runs/${env.ARCHIVE_RUN}/attempts/${env.ARCHIVE_ATTEMPT}/jobs?per_page=100`,
    );
    assert.equal(writerWorkflow(archiveRun), "github-release");
    verifyProvider(
      { run: archiveRun, jobs: archiveJobs },
      {
        run: env.ARCHIVE_RUN,
        attempt: env.ARCHIVE_ATTEMPT,
        source: archiveRun.head_sha,
        workflow: archiveRun.path,
        event: "workflow_dispatch",
        jobs: ["prepare", "archive", "Read-only archive completion"],
      },
    );
    const archivePages = JSON.parse(
      gh([
        "api",
        `repos/${repository}/actions/runs/${env.ARCHIVE_RUN}/artifacts?per_page=100`,
        "--paginate",
        "--slurp",
      ]),
    );
    const archiveInputs = archivePages
      .flatMap((page) => page.artifacts)
      .filter(
        (artifact) => artifact.name === `archive-inputs-${env.ARCHIVE_ATTEMPT}`,
      );
    assert.equal(archiveInputs.length, 1);
    const [artifact] = archiveInputs;
    if (archiveInputId !== undefined)
      assert.equal(
        artifact.id,
        archiveInputId,
        "Original archive input changed",
      );
    assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(artifact.workflow_run.id, archiveRun.id);
    assert.equal(artifact.workflow_run.head_sha, archiveRun.head_sha);
    assert.equal(artifact.workflow_run.repository_id, archiveRun.repository.id);
    assert.equal(
      artifact.workflow_run.head_repository_id,
      archiveRun.head_repository.id,
    );
    const archival = {
      run: archiveRun,
      attempt: Number(env.ARCHIVE_ATTEMPT),
      inventory: archiveJobs,
      artifact,
    };
    const files = retainedQualificationFiles(qualified, logical);
    return {
      archival,
      qualified,
      qualificationBase64: qualifiedBytes.toString("base64"),
      qualificationSha256: hash(qualifiedBytes),
      providers,
      files,
      archive: {
        prerelease: release.prerelease,
        latestId: (() => {
          try {
            return api("releases/latest").id;
          } catch (error) {
            if (error.httpStatus !== 404) throw error;
            return null;
          }
        })(),
        releaseId: release.id,
        immutable: true,
        tagSha: reference.object.sha,
        assets: release.assets,
      },
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Retain selected writer originals separately from any completed target qualification. */
export async function prepareReleaseHistory(
  input,
  output,
  {
    env = process.env,
    gh = (args) => native("gh", args),
    history = collectWriterHistory,
    verifyTag = verifyReleaseTag,
    readCheckpoints = readSignedHistoryRefs,
    archiveInputId,
  } = {},
) {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url)),
  );
  assert.equal(releaseContract(version).kind, "core-only");
  const current = env.QUALIFICATION_SHA
    ? completedArchive(input, version, { env, gh, verifyTag, archiveInputId })
    : undefined;
  const only = current
    ? undefined
    : { run: env.ARCHIVE_RUN, attempt: env.ARCHIVE_ATTEMPT };
  if (only)
    for (const value of Object.values(only))
      assert.match(value, /^[1-9]\d{0,15}$/u);
  const checkpoints = readCheckpoints(
    JSON.parse(env.HISTORY_CHECKPOINT || "[]"),
    gh,
  );
  const observed = await history({
    env,
    gh,
    checkpoints,
    ...(only && { only }),
  });
  if (only) {
    assert.ok(observed.currentWriter, "Missing current protected writer");
    for (const field of ["run", "attempt"])
      assert.equal(observed.currentWriter[field], only[field]);
    assert.equal(observed.currentWriter.version, version);
    assert.match(observed.currentWriter.controller, /^[0-9a-f]{40}$/u);
    assert.deepEqual(observed.missing, [], "Missing original writer evidence");
  }
  const targetQualification = current
    ? retainedCheckpointTarget(current, checkpoints)
    : undefined;
  const providers = current?.providers ?? [];
  const missing = [...observed.missing];
  for (const provider of providers)
    for (const artifact of provider.artifacts)
      if (artifact.expired)
        missing.push({
          artifact: artifact.id,
          reason: "original-qualification-artifact-expired",
        });
  const checkpoint = {
    schemaVersion: only ? 2 : 1,
    repository,
    complete: missing.length === 0,
    preparedAt: new Date().toISOString(),
    writers: observed.writers,
    writerAttempts: observed.writerAttempts,
    nonWriterRuns: observed.nonWriterRuns,
    ...(only
      ? { currentWriter: observed.currentWriter, targetQualifications: [] }
      : { targetQualification }),
    missing,
  };
  const bytes = encodeHistoryCheckpoint(checkpoint);
  mkdirSync(output);
  writeFileSync(join(output, "release-history.json"), bytes, { flag: "wx" });
  const expiries = [
    ...observed.writers.map((writer) => writer.artifact),
    ...providers.flatMap((provider) => provider.artifacts),
  ]
    .map((artifact) => artifact.expires_at)
    .filter((value) => Number.isFinite(Date.parse(value)))
    .sort();
  const summary = {
    checkpointSha256: hash(bytes),
    transportEncoding: "gzip+base64",
    checkpointBytes: bytes.length,
    complete: checkpoint.complete,
    missing,
    targets: targetQualification
      ? [
          {
            version,
            qualificationSha256: targetQualification.qualificationSha256,
          },
        ]
      : [],
    ...(only && { currentWriter: observed.currentWriter }),
    earliestExpiry: expiries[0] ?? null,
    immediateArchiveVerified: targetQualification !== undefined,
    recoveryAfterExpiry: "unproven-until-owner-signs-a-complete-checkpoint",
  };
  writeFileSync(
    join(output, "summary.json"),
    JSON.stringify(summary, null, 2) + "\n",
    { flag: "wx" },
  );
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(
    process.argv.length,
    4,
    "Usage: prepare-release-history.js ARCHIVE_INPUTS NEW_OUTPUT",
  );
  requireManualControl(process.env, ".github/workflows/release-history.yml");
  assert.ok(
    !process.env.OPERATION_JSON,
    "History export does not accept a writer decision",
  );
  const input = resolve(process.argv[2]);
  const acquired = process.env.QUALIFICATION_SHA
    ? await acquireReleaseInputs(input)
    : undefined;
  const result = await prepareReleaseHistory(input, resolve(process.argv[3]), {
    archiveInputId: acquired?.artifact,
  });
  process.stdout.write(JSON.stringify(result) + "\n");
  if (!result.complete) process.exitCode = 1;
}
