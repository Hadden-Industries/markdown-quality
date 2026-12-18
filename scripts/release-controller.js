// SPDX-License-Identifier: AGPL-3.0-only
/** Read-only admission, isolated writers, and independently rerunnable family completion. */
import assert from "node:assert/strict";
import { releaseCommit } from "./release-qualification.js";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { native, producerNpmCommand } from "./commands.js";
import {
  hash,
  readJson,
  regularBytes,
  repository,
  materializeReleaseBundle,
  verifyInventory,
} from "./release-assets.js";
import { gitSource, verifyPublicRegistryArchives } from "./github-release.js";
import { requireManualControl } from "./release-continuation.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import {
  githubWriterRequired,
  matchesRecoveryTarget,
  operationPackages,
  retirementGuardPackages,
  retirementJournalVersion,
  readReleaseOperation,
  verifyCurrentReleaseOperation,
} from "./release-operation.js";
import { readFamilyLabels, readFamilyLabelSets } from "./release-labels.js";
import { createEffectJournal } from "./release-effects.js";
import { admitServiceArtifact } from "./promotion-handoff.js";
import { executeFamilyLabels } from "./family-labels.js";
import { verifyReleaseCompletion } from "./release-readback.js";
import { refreshReleaseSecurity } from "./qualify-release-security.js";
import {
  createRepositoryReader,
  createReleaseCollectionReader,
} from "./github-evidence.js";
import { budgets } from "./qualification-budgets.js";
import { releaseContract } from "./release-coordinates.js";
import { rollbackRelease } from "./release-identity.js";
import { rollbackArchiveAssets } from "./release-archive-reader.js";
import { verifyNoPendingStages } from "./release-stage-guards.js";
import {
  admitPriorReleaseEffects,
  authorizePromotionRetry,
  admitRetiredQualification,
  isPinnedNpmRollback,
  readSignedHistoryRefs,
} from "./release-history.js";
import {
  retainedArtifact,
  verifyRetainedFiles,
  assertRetainedArtifactIdentity,
  authenticateArtifact,
} from "./release-retained-artifacts.js";

/** The provider interface keeps fixture transports outside the authorization and effect decisions. */
export function nativeReleaseProvider(
  env = process.env,
  {
    readHistory = readSignedHistoryRefs,
    admitHistory = admitPriorReleaseEffects,
  } = {},
) {
  let retained;
  const checkpoints = (deadline = Date.now() + budgets.read) =>
    (retained ??= readHistory(
      JSON.parse(env.HISTORY_CHECKPOINT || "[]"),
      (args, options = {}) => {
        const remaining = deadline - Date.now();
        assert.ok(
          remaining > 0,
          "Completion deadline exhausted reading signed history",
        );
        return native("gh", args, { ...options, timeout: remaining });
      },
      { deadline },
    ));
  const readers = new Map();
  const api = (path, deadline = Date.now() + budgets.read) => {
    let reader = readers.get(deadline);
    if (!reader) {
      reader = createRepositoryReader({
        repository,
        token: env.GH_TOKEN ?? env.GITHUB_TOKEN,
        budgetMs: budgets.collection,
        deadline,
      });
      readers.set(deadline, reader);
    }
    return reader(`/${path}`);
  };
  return {
    api,
    gh: (args, options) => native("gh", args, options),
    npm: producerNpmCommand,
    labels: (label, deadline, packages) =>
      readFamilyLabels(label, { deadline, now: Date.now, packages }),
    labelSets: (labels, deadline, packages) =>
      readFamilyLabelSets(labels, { deadline, now: Date.now, packages }),
    retired: (operation, admitted, deadline) =>
      admitRetiredQualification(operation, {
        admitted,
        checkpoints: checkpoints(deadline),
        api: (path) => api(path, deadline),
        verifyTag: verifyReleaseTag,
      }),
    verifyTag: verifyReleaseTag,
    security: refreshReleaseSecurity,
    publicBytes: verifyPublicRegistryArchives,
    // Admission authenticates the selected immutable checkpoints once for the
    // retired subject and prior effects, under the admission's collection budget.
    history: (operation, checkpoint, admittedTarget) =>
      admitHistory(operation, {
        env,
        checkpoint,
        admittedTarget,
        checkpoints: checkpoints(Date.now() + budgets.collection),
      }),
    authorizeRetry: (service, admission, npmAttempt, deadline) => {
      const read = createReleaseCollectionReader(
        env.GH_TOKEN ?? env.GITHUB_TOKEN,
        { deadline },
      );
      return authorizePromotionRetry(service, admission, npmAttempt, env, {
        api: (path) => read(`/${path}`),
        gh: (args) => {
          const timeout = Math.floor(deadline - Date.now());
          assert.ok(
            timeout > 0,
            "Promotion writer admission deadline exhausted",
          );
          return native("gh", args, { timeout });
        },
      });
    },
    checkpoints,
    service: (service, directory, id, expected, gh, deadline) =>
      admitServiceArtifact(service, directory, id, expected, gh, {
        checkpoints: checkpoints(deadline),
      }),
  };
}

const contextFor = (job, operation, env, origin = {}) => {
  const retiredVersion = retirementJournalVersion(operation);
  return {
    repository,
    ...(releaseContract(operation.version).kind === "core-only"
      ? { version: operation.version }
      : {}),
    ...(retiredVersion ? { retiredVersion } : {}),
    controller: operation.controller,
    source: operation.source,
    workflow: ".github/workflows/promote-release.yml",
    run: String(origin.run ?? env.GITHUB_RUN_ID),
    attempt: String(origin.attempt ?? env.GITHUB_RUN_ATTEMPT),
    job,
    operationId: operation.operationId,
    manifestSha256: operation.manifestSha256,
    decisionSha256: env.OPERATION_SHA,
  };
};

async function artifactIdentity(
  provider,
  id,
  name,
  job,
  context,
  directory,
  deadline,
) {
  return authenticateArtifact(
    id,
    { ...context, name, job },
    {
      api: (path) => provider.api(path, deadline),
      checkpoints: provider.checkpoints?.(deadline) ?? [],
      directory,
    },
  );
}

async function unchangedArchive(provider, admission, deadline) {
  const reference = await provider.api(
    `git/ref/tags/v${admission.operation.version}`,
    deadline,
  );
  assert.equal(
    reference.object.sha,
    admission.archive.tagSha,
    "Signed tag identity changed after admission",
  );
  const release = await provider.api(
    `releases/${admission.operation.releaseId}`,
    deadline,
  );
  assert.equal(release.id, admission.operation.releaseId);
  assert.equal(release.immutable, true);
  assert.equal(release.draft, false);
  assert.equal(release.tag_name, `v${admission.operation.version}`);
  const pinned =
    admission.operation.qualificationSha256 ===
    rollbackRelease.qualificationSha256;
  const expected = new Set(admission.archive.inventory.map(({ name }) => name));
  const assets = pinned
    ? release.assets.filter(({ name }) => expected.has(name))
    : release.assets;
  if (pinned) assert.ok(assets.every(({ state }) => state === "uploaded"));
  assert.deepEqual(
    assets.map(({ id, name, size, digest }) => ({
      id,
      name,
      size,
      digest,
    })),
    admission.archive.inventory,
  );
  return release;
}

/**
 * Observe the operation's selected label family. Pilot retirement reads the
 * stable `latest` family from the same native responses and stops before
 * returning when it differs from the owner's frozen guard.
 */
async function selectedFamily(provider, operation, deadline) {
  const packages = operationPackages(operation);
  if (operation.operation !== "retire-pilot")
    return provider.labels(operation.label, deadline, packages);
  const families = await provider.labelSets(
    [operation.label, "latest"],
    deadline,
    retirementGuardPackages(operation),
  );
  assert.deepEqual(
    families.latest,
    operation.guards.latest,
    "Stable latest family changed; stop before another pilot request",
  );
  return Object.fromEntries(
    packages.map((name) => [name, families[operation.label][name]]),
  );
}

/** Retirement and rollback keep the approved GitHub preimage until the npm phase finishes. */
async function verifyStableGithubLatest(provider, operation, deadline) {
  const rollback =
    operation.qualificationSha256 === rollbackRelease.qualificationSha256;
  if (operation.operation !== "retire-pilot" && !rollback) return;
  const latest = await latestRelease(provider, false, deadline);
  assert.equal(
    latest?.id,
    operation.priorGithubLatest,
    "GitHub latest changed after the owner approved the npm operation",
  );
  if (rollback) verifyRollbackGithubPrior(operation, latest);
}

function verifyRollbackGithubPrior(operation, latest) {
  const unchanged = latest?.id === rollbackRelease.releaseId;
  assert.equal(
    latest?.tag_name,
    unchanged ? "v" + rollbackRelease.version : "v4.0.0",
    "Unexpected GitHub prior for the cutover rollback",
  );
  assert.equal(latest.immutable, true);
  assert.equal(latest.draft, false);
  assert.equal(latest.prerelease, false);
  if (unchanged && operation.scope.github)
    assert.equal(
      operation.githubNoop,
      true,
      "The unchanged rollback GitHub release needs explicit approval",
    );
}

/** An older retired subject keeps its admitted signed tag and immutable release classification. */
async function verifyUnchangedRetiredRelease(provider, admission, deadline) {
  const retired = admission.retired;
  if (retired.releaseId === admission.operation.releaseId) return;
  const reference = await provider.api(
    `git/ref/tags/v${retired.version}`,
    deadline,
  );
  assert.equal(
    reference.object.sha,
    retired.tagSha,
    "Retired tag identity changed after admission",
  );
  const release = await provider.api(`releases/${retired.releaseId}`, deadline);
  assert.equal(release.immutable, true);
  assert.equal(release.draft, false);
  assert.equal(
    release.prerelease,
    retired.prerelease,
    "Retired release classification changed after admission",
  );
}

async function latestRelease(provider, expectedAbsence, deadline) {
  try {
    return await provider.api("releases/latest", deadline);
  } catch (error) {
    if (expectedAbsence && error.httpStatus === 404) return null;
    throw error;
  }
}

/** Admission is the only phase that parses/audits the full logical archive. Writers recheck its immutable identity. */
/** Use historical readback only for a core archive named by the partial recovery. */
export function primaryRecoveryArchiveOptions(
  operation,
  qualified,
  qualificationSha256,
  release,
  bundle,
) {
  assert.equal(release.tag_name, `v${qualified.version}`);
  assert.equal(release.immutable, true);
  assert.equal(release.draft, false);
  if (operation.operation !== "partial") return { historical: false };
  assert.equal(
    release.id,
    operation.releaseId,
    "Primary recovery archive ID differs from owner approval",
  );
  if (releaseContract(qualified.version).kind !== "core-only")
    return { historical: false };

  const affected =
    qualified.manifestSha256 ===
    (operation.affectedManifestSha256 ?? operation.manifestSha256);
  const target = operation.scope.npm.some((name) =>
    matchesRecoveryTarget(operation, name, { qualified, qualificationSha256 }),
  );
  if (!affected && !target) return { historical: false };

  assert.equal(qualificationSha256, operation.qualificationSha256);
  const bytes = regularBytes(join(bundle, "qualification.json"));
  const assets = release.assets.filter(
    ({ name }) => name === "qualification.json",
  );
  assert.equal(
    assets.length,
    1,
    "Missing or duplicate immutable qualification asset",
  );
  const [asset] = assets;
  assert.equal(asset.state, "uploaded");
  assert.equal(asset.size, bytes.length);
  assert.equal(
    hash(bytes),
    qualificationSha256,
    "Archived qualification differs from owner approval",
  );
  assert.equal(asset.digest, `sha256:${qualificationSha256}`);
  return { historical: true };
}

export async function runReleaseController({
  phase,
  input,
  output,
  env = process.env,
  provider = nativeReleaseProvider(env),
  currentOnly = false,
  now = Date.now,
  sleep,
  random,
}) {
  assert.ok(["admit", "npm", "github", "verify"].includes(phase));
  requireManualControl(env, ".github/workflows/promote-release.yml");
  const qualifiedBytes = regularBytes(join(input, "qualification.json"));
  assert.equal(hash(qualifiedBytes), env.QUALIFICATION_SHA);
  const qualified = JSON.parse(qualifiedBytes);
  const contract = releaseContract(qualified.version);
  assert.equal(
    qualified.schemaVersion,
    contract.qualificationSchemaVersions.at(-1),
  );
  const { operation, bytes: decisionBytes } = readReleaseOperation(
    env,
    qualified,
    { allowHistoricalController: phase === "verify" },
  );
  const rollback =
    operation.qualificationSha256 === rollbackRelease.qualificationSha256;
  if (currentOnly || rollback) verifyCurrentReleaseOperation(operation);
  const releasePackages = operationPackages(operation);
  const stageScope =
    operation.operation === "retire-pilot"
      ? { packages: retirementGuardPackages(operation) }
      : { version: operation.version };
  let writerEffects;
  if (["npm", "github"].includes(phase)) {
    writerEffects = createEffectJournal(
      output,
      contextFor(phase, operation, env),
    );
    writeFileSync(join(output, "operation.json"), decisionBytes, {
      flag: "wx",
      flush: true,
    });
    assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9]\d*$/u);
  }
  let deadline = now() + (phase === "admit" ? budgets.collection : 300000);
  const checkController = async () => {
    assert.equal(
      (await provider.api("git/ref/heads/main", deadline)).object.sha,
      env.GITHUB_SHA,
      "Control branch advanced after owner dispatch",
    );
  };
  if (phase === "admit") {
    const scratch = mkdtempSync(
      join(tmpdir(), "markdown-quality-release-admission-"),
    );
    try {
      const logical = join(scratch, "logical");
      const reference = await provider.api(
        `git/ref/tags/v${qualified.version}`,
        deadline,
      );
      if (rollback) assert.equal(reference.object.sha, rollbackRelease.tagSha);
      provider.verifyTag(
        reference,
        await provider.api(`git/tags/${reference.object.sha}`, deadline),
        {
          version: qualified.version,
          source: { head: releaseCommit(qualified) },
        },
      );
      const release = await provider.api(
        `releases/${operation.releaseId}`,
        deadline,
      );
      const bundle = join(input, "bundle");
      const reviewOptions = primaryRecoveryArchiveOptions(
        operation,
        qualified,
        env.QUALIFICATION_SHA,
        release,
        bundle,
      );
      const assets = rollback
        ? rollbackArchiveAssets(release, qualified)
        : materializeReleaseBundle(
            qualified,
            bundle,
            logical,
            gitSource(qualified, process.cwd()),
            reviewOptions,
          );
      if (!rollback) verifyInventory(release, assets);
      provider.gh([
        "release",
        "verify",
        `v${qualified.version}`,
        "--repo",
        repository,
        "--format",
        "json",
      ]);
      for (const asset of rollback ? [] : assets)
        provider.gh([
          "release",
          "verify-asset",
          `v${qualified.version}`,
          join(input, "bundle", asset.name),
          "--repo",
          repository,
          "--format",
          "json",
        ]);
      // An identical retired subject reuses this verified stable evidence; an
      // older one is read from signed history without executing retired code.
      const retired =
        operation.operation === "retire-pilot"
          ? await provider.retired(
              operation,
              {
                qualified,
                qualificationSha256: env.QUALIFICATION_SHA,
                tagSha: reference.object.sha,
              },
              deadline,
            )
          : undefined;
      const security = rollback
        ? undefined
        : provider.security(qualified, logical);
      await provider.publicBytes(qualified);
      const history = await provider.history(
        operation,
        env.HISTORY_CHECKPOINT,
        { qualified, qualificationSha256: env.QUALIFICATION_SHA },
      );
      if (rollback && operation.operation === "continue") {
        const origin = history.continuation?.at(-1);
        assert.ok(
          origin,
          "A rollback continuation requires the original current restore decision",
        );
        const original = JSON.parse(
          Buffer.from(origin.operationBase64, "base64"),
        );
        assert.equal(original.operation, "restore");
        verifyCurrentReleaseOperation(original);
      }
      verifyNoPendingStages(operation.stageInventory, {
        ...stageScope,
        latestStageWriteAt: history.latestStageWriteAt,
      });
      deadline = now() + 300000;
      await checkController();
      const latest = await latestRelease(
        provider,
        operation.priorGithubLatest === null,
        deadline,
      );
      assert.equal(
        latest?.id ?? null,
        operation.priorGithubLatest,
        "GitHub prior differs from owner approval",
      );
      if (rollback) verifyRollbackGithubPrior(operation, latest);
      assert.equal(release.prerelease, operation.priorPrerelease);
      const labels = await selectedFamily(provider, operation, deadline);
      for (const name of releasePackages) {
        const expected =
          operation.operation === "direct"
            ? operation.targets[name]
            : operation.priors[name];
        assert.ok(
          labels[name] === expected ||
            (history.settled?.[name] === operation.targets[name] &&
              labels[name] === operation.targets[name]),
          `Unapproved npm preimage for ${name}`,
        );
      }
      if (operation.operation === "direct") {
        assert.equal(
          qualified.decision.reviewSha256,
          qualified.evidence["release-review.json"],
        );
        assert.equal(qualified.channel, "latest");
      }
      mkdirSync(output);
      const admission = {
        schemaVersion: 1,
        operation,
        decisionSha256: hash(decisionBytes),
        qualificationSha256: hash(qualifiedBytes),
        context: contextFor("admit", operation, env),
        ...(security !== undefined && { security }),
        history,
        ...(retired ? { retired } : {}),
        archive: {
          tagSha: reference.object.sha,
          inventory: (rollback ? assets : release.assets).map(
            ({ id, name, size, digest }) => ({
              id,
              name,
              size,
              digest,
            }),
          ),
        },
      };
      writeFileSync(
        join(output, "admission.json"),
        JSON.stringify(admission, null, 2) + "\n",
        { flag: "wx" },
      );
      writeFileSync(join(output, "qualification.json"), qualifiedBytes, {
        flag: "wx",
      });
      return admission;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  const admissionBytes = regularBytes(
    join(env.ADMISSION_DIRECTORY ?? "promotion-admission", "admission.json"),
    16 * 1024 * 1024,
  );
  const admission = JSON.parse(admissionBytes);
  assert.deepEqual(admission.operation, operation);
  assert.equal(admission.decisionSha256, env.OPERATION_SHA);
  assert.equal(admission.qualificationSha256, env.QUALIFICATION_SHA);
  const admissionContext = contextFor(
    "admit",
    operation,
    env,
    admission.context,
  );
  assert.deepEqual(admission.context, admissionContext);
  const upperAttempt = Number(env.WRITER_ATTEMPT ?? env.GITHUB_RUN_ATTEMPT);
  assert.ok(
    Number.isSafeInteger(Number(admissionContext.attempt)) &&
      Number(admissionContext.attempt) > 0 &&
      Number(admissionContext.attempt) <= upperAttempt,
  );
  if (env.ADMISSION_ATTEMPT)
    assert.equal(admissionContext.attempt, env.ADMISSION_ATTEMPT);
  assert.equal(
    admission.context.run,
    String(env.WRITER_RUN ?? env.GITHUB_RUN_ID),
  );
  const admissionProducer = await artifactIdentity(
    provider,
    env.ADMISSION_ID,
    `promotion-admission-${admission.context.attempt}`,
    "admit",
    admissionContext,
    env.ADMISSION_DIRECTORY ?? "promotion-admission",
    deadline,
  );
  const originalAdmission = isPinnedNpmRollback(operation)
    ? {
        context: admissionContext,
        jobId: admissionProducer.jobs.jobs.find(({ name }) => name === "admit")
          .id,
        artifactId: admissionProducer.artifact.id,
        sha256: hash(admissionBytes),
      }
    : undefined;
  const serviceResult = (service, directory, id) => {
    const record = readJson(join(directory, `${service}-result.json`));
    const context = contextFor(service, operation, env, record.context);
    assert.equal(context.run, String(env.WRITER_RUN ?? env.GITHUB_RUN_ID));
    if (env.WRITER_RUN) {
      assert.equal(
        context.attempt,
        service === "npm"
          ? (env.NPM_RESULT_ATTEMPT ?? env.WRITER_ATTEMPT)
          : env.WRITER_ATTEMPT,
      );
    }
    assert.ok(
      Number(context.attempt) <=
        Number(env.WRITER_ATTEMPT ?? env.GITHUB_RUN_ATTEMPT),
    );
    return provider.service(
      service,
      directory,
      id,
      context,
      (args, options = {}) => {
        const remaining = Math.floor(deadline - now());
        assert.ok(
          remaining > 0,
          "Read-only completion budget exhausted during writer authentication",
        );
        return provider.gh(args, { ...options, timeout: remaining });
      },
      deadline,
    );
  };
  if (writerEffects && env.GITHUB_RUN_ATTEMPT !== "1")
    assert.ok(
      provider.authorizeRetry,
      "Writer reruns require authenticated first-write history",
    );
  const authorizeRetry = async (npmAttempt) => {
    if (env.GITHUB_RUN_ATTEMPT === "1") return;
    await provider.authorizeRetry(phase, admission, npmAttempt, deadline);
    assert.ok(
      now() < deadline,
      "Promotion writer admission deadline exhausted",
    );
  };
  if (phase === "npm") {
    await authorizeRetry();
    await checkController();
    verifyNoPendingStages(operation.stageInventory, {
      ...stageScope,
      latestStageWriteAt: admission.history.latestStageWriteAt,
    });
    await unchangedArchive(provider, admission, deadline);
    const effects = writerEffects;
    if (admission.retired)
      await verifyUnchangedRetiredRelease(provider, admission, deadline);
    const labels = await executeFamilyLabels({
      operation,
      // Each observation precedes a possible request, so every guard is
      // rechecked immediately before each native-first removal.
      readLabels: async (end) => {
        await checkController();
        verifyNoPendingStages(operation.stageInventory, {
          ...stageScope,
          latestStageWriteAt: admission.history.latestStageWriteAt,
        });
        await verifyStableGithubLatest(provider, operation, end);
        return selectedFamily(provider, operation, end);
      },
      command: provider.npm,
      write: (effect, request, options) =>
        effects.write(
          originalAdmission ? { ...effect, originalAdmission } : effect,
          request,
          options,
        ),
      now,
      sleep,
      random,
      settled: admission.history.settled ?? {},
      deadline,
    });
    return effects.seal("npm", {
      settled: admission.history.settled ?? {},
      operation,
      labels,
      archive: admission.archive,
      qualificationSha256: env.QUALIFICATION_SHA,
      ...(originalAdmission && { originalAdmission }),
    });
  }
  const npm = await serviceResult(
    "npm",
    env.NPM_DIRECTORY ?? "npm-operation",
    env.NPM_RESULT_ID,
  );
  assert.deepEqual(npm.record.operation, operation);
  assert.deepEqual(npm.record.archive, admission.archive);
  assert.equal(npm.record.qualificationSha256, env.QUALIFICATION_SHA);
  if (npm.record.originalAdmission !== undefined)
    assert.deepEqual(
      npm.record.originalAdmission,
      originalAdmission,
      "The selected admission differs from the original npm writer's admission",
    );
  assert.deepEqual(npm.record.labels, operation.targets);
  assert.ok(
    npm.effects.every((effect) => operation.scope.npm.includes(effect.subject)),
    "Unexpected npm effect outside approved scope",
  );
  for (const name of operation.scope.npm) {
    const writes = npm.effects.filter((effect) => effect.subject === name);
    assert.ok(
      writes.length === 1 ||
        (writes.length === 0 &&
          (operation.noops?.includes(name) ||
            admission.history.settled?.[name] === operation.targets[name])),
      "Missing or duplicate npm effect proof",
    );
    if (writes.length) {
      assert.equal(writes[0].prior, operation.priors[name]);
      assert.equal(writes[0].target, operation.targets[name]);
      assert.equal(writes[0].integrity, operation.targetIntegrities[name]);
      assert.equal(writes[0].step, `npm/${name}`);
      assert.equal(
        writes[0].operation,
        operation.targets[name] === null ? "delete-label" : "set-label",
      );
    }
  }
  if (phase === "github") {
    assert.ok(
      githubWriterRequired(operation),
      "This npm-only operation has no GitHub writer",
    );
    await authorizeRetry(npm.record.context.attempt);
    await checkController();
    verifyNoPendingStages(operation.stageInventory, {
      version: operation.version,
      latestStageWriteAt: admission.history.latestStageWriteAt,
    });
    assert.ok(
      !(admission.history.settledGithub ?? []).some(
        (effect) =>
          effect.context?.operationId === operation.operationId &&
          effect.context?.decisionSha256 === env.OPERATION_SHA &&
          effect.operation === "classify-release" &&
          effect.subject === operation.releaseId,
      ),
      "The GitHub effect was acknowledged; use read-only verification or reconciliation instead of another writer",
    );
    const preflight = await verifyReleaseCompletion({
      operation: {
        ...operation,
        targetGithubLatest: operation.priorGithubLatest,
        targetPrerelease: operation.priorPrerelease,
      },
      now,
      sleep,
      random,
      deadline,
      readFamily: (end) => selectedFamily(provider, operation, end),
      readGithub: async (end) => ({
        release: await unchangedArchive(provider, admission, end),
        latest: await latestRelease(
          provider,
          operation.priorGithubLatest === null,
          end,
        ),
      }),
    });
    if (preflight.status !== "complete") return preflight;
    const effects = writerEffects;
    if (
      operation.scope.github &&
      (operation.priorPrerelease !== operation.targetPrerelease ||
        operation.priorGithubLatest !== operation.targetGithubLatest)
    ) {
      await checkController();
      assert.equal(operation.targetGithubLatest, operation.releaseId);
      effects.write(
        {
          provider: "github",
          subject: operation.releaseId,
          operation: "classify-release",
          step: "github/classification",
          prior: {
            latest: operation.priorGithubLatest,
            prerelease: operation.priorPrerelease,
          },
          target: {
            latest: operation.targetGithubLatest,
            prerelease: operation.targetPrerelease,
          },
        },
        () =>
          provider.gh([
            "release",
            "edit",
            `v${operation.version}`,
            "--repo",
            repository,
            `--prerelease=${operation.targetPrerelease}`,
            "--latest",
          ]),
      );
    }
    return effects.seal("github", {
      operation,
      npmResultSha256: hash(
        regularBytes(
          join(env.NPM_DIRECTORY ?? "npm-operation", "npm-result.json"),
        ),
      ),
      archive: admission.archive,
    });
  }
  // The admitted operation decides whether a GitHub writer exists; an
  // npm-only retirement can neither omit a required writer nor borrow one.
  let github = null;
  if (githubWriterRequired(operation)) {
    github = await serviceResult(
      "github",
      env.RELEASE_GITHUB_DIRECTORY ?? "github-operation",
      env.RELEASE_GITHUB_RESULT_ID,
    );
    assert.deepEqual(github.record.operation, operation);
    assert.deepEqual(github.record.archive, admission.archive);
    const expectedGithubWrites =
      operation.scope.github &&
      (operation.priorPrerelease !== operation.targetPrerelease ||
        operation.priorGithubLatest !== operation.targetGithubLatest)
        ? 1
        : 0;
    assert.equal(
      github.effects.length,
      expectedGithubWrites,
      "Missing or additional GitHub effects",
    );
    if (expectedGithubWrites) {
      assert.equal(github.effects[0].subject, operation.releaseId);
      assert.equal(github.effects[0].operation, "classify-release");
      assert.deepEqual(github.effects[0].prior, {
        latest: operation.priorGithubLatest,
        prerelease: operation.priorPrerelease,
      });
      assert.deepEqual(github.effects[0].target, {
        latest: operation.targetGithubLatest,
        prerelease: operation.targetPrerelease,
      });
    }
    assert.equal(
      github.record.npmResultSha256,
      hash(
        regularBytes(
          join(env.NPM_DIRECTORY ?? "npm-operation", "npm-result.json"),
        ),
      ),
    );
  } else
    assert.ok(
      !env.RELEASE_GITHUB_RESULT_ID,
      "This npm-only operation has no GitHub writer to authenticate",
    );
  const result = await verifyReleaseCompletion({
    operation,
    now,
    sleep,
    random,
    deadline,
    readFamily: (end) => selectedFamily(provider, operation, end),
    readGithub: async (end) => ({
      release: await unchangedArchive(provider, admission, end),
      latest: await latestRelease(
        provider,
        operation.targetGithubLatest === null ||
          operation.priorGithubLatest === null,
        end,
      ),
    }),
  });
  mkdirSync(output);
  writeFileSync(
    join(output, "completion.json"),
    JSON.stringify(
      {
        ...result,
        operation,
        operationId: operation.operationId,
        decisionSha256: env.OPERATION_SHA,
        verifiedAt: new Date(now()).toISOString(),
        ...(admission.history.continuation && {
          continuation: admission.history.continuation,
        }),
        ...(npm.record.originalAdmission && { originalAdmission }),
        originalWriters: {
          npm: npm.record.context,
          github: github?.record.context ?? null,
        },
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  return result;
}
