// SPDX-License-Identifier: AGPL-3.0-only
/** Read-only independent observations for an owner's exact unknown original effect. */
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "./commands.js";
import { hash, releaseBytes } from "./release-bytes.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import { readFamilyLabelSets, readFamilyLabels } from "./release-labels.js";
import {
  operationPackages,
  retirementGuardPackages,
  retirementJournalVersion,
  verifyCurrentReleaseOperation,
} from "./release-operation.js";
import { releaseContract, releaseVersion } from "./release-coordinates.js";
import { isDeepStrictEqual } from "node:util";
import {
  npmRequestStep,
  npmRequestRejected,
  verifyEffectJournal,
} from "./release-effects.js";
import {
  authenticateArtifact,
  restoreRetainedFiles,
} from "./release-retained-artifacts.js";
import {
  checkpointTargets,
  isPinnedNpmRollback,
  readSignedHistoryRefs,
} from "./release-history.js";
import { releaseCommit } from "./release-qualification.js";
import { downloadEvidence } from "./download-evidence.js";
import { createRepositoryReader } from "./github-evidence.js";
import { verifyReleaseCompletion } from "./release-readback.js";
import { budgets } from "./qualification-budgets.js";
import { verifyReleaseTag } from "./verify-release-tag.js";

export function reconciliationSelection(env, currentOnly = false) {
  const operation = JSON.parse(
    ownerDispatchBytes({
      ...env,
      REVIEW_JSON: env.OPERATION_JSON,
      REVIEW_SHA: env.OPERATION_SHA,
    }),
  );
  assert.equal(operation.repository, repository);
  for (const name of ["source", "controller"])
    assert.match(operation[name], /^[a-f0-9]{40}$/u);
  assert.match(operation.manifestSha256, /^[a-f0-9]{64}$/u);
  assert.match(operation.qualificationSha256, /^[a-f0-9]{64}$/u);
  releaseVersion(operation.version);
  assert.ok(["latest", "pilot"].includes(operation.label));
  assert.ok(
    Number.isSafeInteger(operation.releaseId) && operation.releaseId > 0,
  );
  if (currentOnly) verifyCurrentReleaseOperation(operation);
  assert.ok(Buffer.byteLength(env.CONTINUATION_JSON ?? "") <= 4096);
  const selected = JSON.parse(env.CONTINUATION_JSON);
  assert.deepEqual(
    Object.keys(selected).sort(),
    [
      "artifactId",
      "writerRun",
      "writerAttempt",
      "service",
      "sequence",
      "journalSha256",
    ].sort(),
  );
  for (const name of ["artifactId", "writerRun", "writerAttempt", "sequence"])
    assert.match(String(selected[name]), /^[1-9]\d{0,15}$/u);
  assert.ok(["npm", "github"].includes(selected.service));
  assert.match(selected.journalSha256, /^[a-f0-9]{64}$/u);
  return {
    operation,
    selected,
    expected: {
      repository,
      controller: operation.controller,
      run: String(selected.writerRun),
      attempt: String(selected.writerAttempt),
      workflow: ".github/workflows/promote-release.yml",
      job: selected.service,
      name: `${selected.service}-operation-${selected.writerAttempt}`,
      allowFailedJob: true,
    },
  };
}

const reconciliationBudgetMs = 300_000;

function reconciliationHistory(
  env,
  gh,
  deadline,
  readHistory,
  suppliedCheckpoints,
) {
  let authenticated = suppliedCheckpoints;
  return () =>
    (authenticated ??= readHistory(
      JSON.parse(env.HISTORY_CHECKPOINT || "[]"),
      gh,
      { deadline },
    ));
}

export async function acquireReconciliation(
  output,
  { env = process.env, currentOnly = false } = {},
) {
  const { selected, expected } = reconciliationSelection(env, currentOnly);
  const deadline = Date.now() + reconciliationBudgetMs;
  const read = createRepositoryReader({
    repository,
    token: env.GH_TOKEN ?? env.GITHUB_TOKEN,
    budgetMs: budgets.collection,
    deadline,
  });
  const checkpoints = reconciliationHistory(
    env,
    undefined,
    deadline,
    readSignedHistoryRefs,
  );
  const original = await authenticateArtifact(selected.artifactId, expected, {
    api: (path) => read(`/${path}`),
    checkpoints,
  });
  if (original.artifact.expired)
    restoreRetainedFiles(output, original.retained);
  else
    await downloadEvidence({
      id: Number(selected.artifactId),
      destination: output,
      read,
      runId: Number(selected.writerRun),
      repositoryId: original.run.repository.id,
      headRepositoryId: original.run.head_repository.id,
      headSha: expected.controller,
      deadline,
    });
}

/**
 * Establish that one unknown npm request was refused. The evidence is npm's
 * structured 401 retained in the authenticated journal, the original writer
 * job and its request step failing with this as the final request, the time-
 * bounded native job log digest, and the prior still publicly visible. A
 * current value or error text alone never suffices; returns null otherwise.
 */
async function observeRejection({
  effect,
  effects,
  jobs,
  service,
  label,
  operation,
  initial,
  jobLog,
}) {
  if (
    effect.outcome !== "outcome-unknown" ||
    operation !== "retire-pilot" ||
    label !== "pilot" ||
    !npmRequestRejected(effect) ||
    effects.at(-1) !== effect ||
    effects.filter((value) => value.outcome === "outcome-unknown").length !==
      1 ||
    initial[effect.subject] !== effect.prior
  )
    return null;
  const writers = jobs?.jobs?.filter((job) => job.name === service) ?? [];
  if (writers.length !== 1) return null;
  const [job] = writers;
  const steps = (job.steps ?? []).filter(
    (step) => step.name === npmRequestStep,
  );
  if (
    job.status !== "completed" ||
    job.conclusion !== "failure" ||
    steps.length !== 1 ||
    steps[0].status !== "completed" ||
    steps[0].conclusion !== "failure" ||
    !Number.isFinite(Date.parse(steps[0].completed_at))
  )
    return null;
  // Logs expire with the run; retain only their digest, never the content.
  const log = await jobLog(job.id);
  assert.ok(Buffer.isBuffer(log) && log.length > 0, "Native job log missing");
  return {
    package: effect.subject,
    label,
    job: job.id,
    step: npmRequestStep,
    stepCompletedAt: steps[0].completed_at,
    diagnostic: effect.diagnostic,
    logSha256: hash(log),
    logBytes: log.length,
    observedPrior: initial[effect.subject],
  };
}

function readArchiveQualification(release, { gh, now, deadline }) {
  const directory = mkdtempSync(
    join(tmpdir(), "markdown-quality-reconcile-qualification-"),
  );
  const call = (args) => {
    const timeout = Math.floor(deadline - now());
    assert.ok(
      timeout > 0,
      "Reconciliation deadline exhausted during archive readback",
    );
    return gh(args, { timeout });
  };
  try {
    call([
      "release",
      "download",
      release.tag_name,
      "--repo",
      repository,
      "--pattern",
      "qualification.json",
      "--dir",
      directory,
    ]);
    const path = join(directory, "qualification.json");
    const bytes = releaseBytes(path, 4 * 1024 * 1024);
    call([
      "release",
      "verify-asset",
      release.tag_name,
      path,
      "--repo",
      repository,
      "--format",
      "json",
    ]);
    return bytes;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function reconcileArchivedCommit(
  operation,
  release,
  { readQualification, checkpoints = [] },
) {
  assert.equal(release.id, operation.releaseId);
  assert.equal(release.tag_name, `v${operation.version}`);
  assert.equal(release.immutable, true);
  assert.equal(release.draft, false);
  assert.ok(
    release.assets.some(
      (asset) =>
        asset.name === "release-manifest.json" &&
        asset.digest === `sha256:${operation.manifestSha256}`,
    ),
  );
  const originals = release.assets.filter(
    ({ name }) => name === "qualification.json",
  );
  assert.ok(
    originals.length <= 1,
    "The immutable archive must have a unique qualification original",
  );
  const [original] = originals;
  let qualified;
  if (original) {
    assert.equal(original.digest, `sha256:${operation.qualificationSha256}`);
    const bytes = readQualification(release);
    assert.ok(Buffer.isBuffer(bytes) && bytes.length === original.size);
    assert.equal(
      hash(bytes),
      operation.qualificationSha256,
      "Archived qualification differs from the original owner-approved bytes",
    );
    qualified = JSON.parse(bytes);
  } else {
    qualified = checkpoints
      .flatMap(checkpointTargets)
      .find(
        (target) =>
          target.archive.releaseId === operation.releaseId &&
          target.qualificationSha256 === operation.qualificationSha256,
      )?.qualified;
    if (!qualified) {
      // Original flat native releases can predate a qualification asset.
      // Their signed tag is still required to identify the approved build commit.
      assert.equal(
        releaseContract(operation.version).kind,
        "native",
        "Core-only reconciliation requires its immutable qualification original",
      );
      return operation.source;
    }
  }
  assert.equal(qualified.version, operation.version);
  assert.equal(qualified.source, operation.source);
  assert.equal(qualified.manifestSha256, operation.manifestSha256);
  const commit = releaseCommit(qualified);
  if (qualified.promotion)
    assert.equal(
      qualified.promotion.buildCommit,
      qualified.source,
      "The archived landed subject must preserve the admitted build source",
    );
  assert.match(commit, /^[a-f0-9]{40}$/u);
  return commit;
}

export async function reconcileReleaseEffect(
  input,
  output,
  {
    env = process.env,
    now = Date.now,
    sleep,
    random,
    labels: suppliedLabels,
    labelSets: suppliedLabelSets,
    readQualification = readArchiveQualification,
    checkpoints: suppliedCheckpoints,
    readHistory = readSignedHistoryRefs,
    api: suppliedApi,
    authenticate,
    verifyTag = verifyReleaseTag,
    gh = (args, options) => native("gh", args, options),
    jobLog,
    currentOnly = false,
  } = {},
) {
  const { operation, selected, expected } = reconciliationSelection(
      env,
      currentOnly,
    ),
    deadline = now() + reconciliationBudgetMs;
  const checkpoints = reconciliationHistory(
    env,
    gh,
    deadline,
    readHistory,
    suppliedCheckpoints,
  );
  const contract = releaseContract(operation.version);
  const packages = operationPackages(operation);
  const labels = async (label, end) => {
    if (operation.operation !== "retire-pilot")
      return suppliedLabels
        ? suppliedLabels(label, end, packages)
        : readFamilyLabels(label, { deadline: end, now, packages });
    const guarded = retirementGuardPackages(operation);
    const current = suppliedLabelSets
      ? await suppliedLabelSets([label, "latest"], end, guarded)
      : readFamilyLabelSets([label, "latest"], {
          deadline: end,
          now,
          packages: guarded,
        });
    assert.deepEqual(
      current.latest,
      operation.guards.latest,
      "Stable latest family changed during reconciliation",
    );
    return Object.fromEntries(
      packages.map((name) => [name, current[label][name]]),
    );
  };
  const read =
    suppliedApi ??
    createRepositoryReader({
      repository,
      token: env.GH_TOKEN ?? env.GITHUB_TOKEN,
      deadline,
      budgetMs: budgets.collection,
    });
  const api = (path) => read(path.startsWith("/") ? path : `/${path}`);
  // The authenticated original attempt inventory supplies the writer job and
  // step evidence that a rejection observation requires.
  const original = authenticate
    ? await authenticate()
    : await authenticateArtifact(selected.artifactId, expected, {
        api,
        checkpoints,
        directory: input,
      });
  const bytes = releaseBytes(join(input, "effects.jsonl"), 16 * 1024 * 1024);
  assert.equal(hash(bytes), selected.journalSha256);
  const context = JSON.parse(bytes.toString("utf8").split("\n")[0]).context;
  if (contract.kind === "core-only")
    assert.equal(context.version, operation.version);
  assert.equal(context.retiredVersion, retirementJournalVersion(operation));
  for (const [name, value] of Object.entries({
    repository,
    controller: operation.controller,
    source: operation.source,
    workflow: expected.workflow,
    run: expected.run,
    attempt: expected.attempt,
    job: selected.service,
    operationId: operation.operationId,
    decisionSha256: env.OPERATION_SHA,
    manifestSha256: operation.manifestSha256,
  }))
    assert.equal(context[name], value);
  const effects = verifyEffectJournal(bytes, context);
  const effect = effects.find(
    (record) => record.sequence === Number(selected.sequence),
  );
  assert.ok(["outcome-unknown", "acknowledged"].includes(effect?.outcome));
  assert.equal(effect.provider, selected.service);
  if (effect.provider === "npm") {
    assert.ok(
      packages.includes(effect.subject) &&
        operation.scope.npm.includes(effect.subject),
    );
    assert.ok(
      isDeepStrictEqual(effect.prior, operation.priors[effect.subject]) &&
        isDeepStrictEqual(effect.target, operation.targets[effect.subject]),
    );
  }
  const release = await api(`/releases/${operation.releaseId}`);
  const tagCommit = reconcileArchivedCommit(operation, release, {
    checkpoints: release.assets.some(
      ({ name }) => name === "qualification.json",
    )
      ? []
      : checkpoints(),
    readQualification: (current) =>
      readQualification(current, { gh, now, deadline }),
  });
  const reference = await api(`/git/ref/tags/v${operation.version}`);
  verifyTag(reference, await api(`/git/tags/${reference.object.sha}`), {
    version: operation.version,
    source: { head: tagCommit },
  });
  assert.ok(now() < deadline);
  gh(
    [
      "release",
      "verify",
      `v${operation.version}`,
      "--repo",
      repository,
      "--format",
      "json",
    ],
    { timeout: Math.max(1, deadline - now()) },
  );
  const initial = await labels(operation.label, deadline);
  if (operation.operation === "retire-pilot") {
    const latest = await api("/releases/latest");
    assert.equal(
      latest?.id ?? null,
      operation.priorGithubLatest,
      "GitHub latest changed during pilot reconciliation",
    );
  }
  assert.deepEqual(Object.keys(initial).sort(), packages.toSorted());
  for (const name of packages)
    assert.ok(
      [operation.priors[name], operation.targets[name]].includes(initial[name]),
      "Unexpected provider value during reconciliation",
    );
  const rejection = await observeRejection({
    effect,
    effects,
    jobs: original?.jobs,
    service: selected.service,
    label: operation.label,
    operation: operation.operation,
    initial,
    jobLog:
      jobLog ??
      ((id) =>
        read(`/actions/jobs/${id}/logs`, {
          raw: true,
          maximumBytes: 16 * 1024 * 1024,
        })),
  });
  if (rejection) {
    const record = {
      schemaVersion: 1,
      kind: "release-effect-observation",
      readerController: env.GITHUB_SHA,
      observedAt: new Date().toISOString(),
      originalContext: context,
      journalSha256: hash(bytes),
      sequence: effect.sequence,
      effect,
      observation: { npm: initial },
      observedState: "rejected",
      rejection,
      wholeOperationComplete: false,
      completion: null,
    };
    mkdirSync(output);
    writeFileSync(
      join(output, "provider-observation.json"),
      JSON.stringify(record, null, 2) + "\n",
      { flag: "wx" },
    );
    return record;
  }
  const observedOperation = {
    ...operation,
    targets:
      effect.provider === "npm"
        ? { ...initial, [effect.subject]: effect.target }
        : operation.targets,
    targetGithubLatest:
      effect.provider === "npm"
        ? operation.priorGithubLatest
        : operation.targetGithubLatest,
    targetPrerelease:
      effect.provider === "npm"
        ? operation.priorPrerelease
        : operation.targetPrerelease,
  };
  const result = await verifyReleaseCompletion({
    operation: observedOperation,
    now,
    sleep,
    random,
    deadline,
    readFamily: (end) => labels(operation.label, end),
    readGithub: async () => {
      const release = await api(`/releases/${operation.releaseId}`);
      assert.ok(
        release.assets.some(
          (asset) =>
            asset.name === "release-manifest.json" &&
            asset.digest === `sha256:${operation.manifestSha256}`,
        ),
      );
      let latest;
      try {
        latest = await api("/releases/latest");
      } catch (error) {
        if (
          error.httpStatus !== 404 ||
          (operation.priorGithubLatest !== null &&
            operation.targetGithubLatest !== null)
        )
          throw error;
        latest = null;
      }
      return { release, latest };
    },
  });
  const observation = result.lastConfirmed;
  const targetVisible =
    effect.provider === "npm"
      ? observation.npm?.[effect.subject] === effect.target
      : observation.github?.release.prerelease === effect.target.prerelease &&
        (observation.github.latest?.id ?? null) === effect.target.latest;
  const wholeOperationComplete =
    packages.every(
      (name) => observation.npm?.[name] === operation.targets[name],
    ) &&
    observation.github?.release.prerelease === operation.targetPrerelease &&
    (observation.github.latest?.id ?? null) === operation.targetGithubLatest;
  const record = {
    schemaVersion: 1,
    kind: "release-effect-observation",
    readerController: env.GITHUB_SHA,
    observedAt: new Date().toISOString(),
    originalContext: context,
    journalSha256: hash(bytes),
    sequence: effect.sequence,
    effect,
    observation,
    observedState: targetVisible ? "target-visible" : "completion-unconfirmed",
    wholeOperationComplete,
    completion: result,
    ...(wholeOperationComplete &&
      result.status === "complete" &&
      effect.provider === "npm" &&
      isPinnedNpmRollback(operation) &&
      effect.originalAdmission && {
        originalAdmission: effect.originalAdmission,
        originalArtifactId: Number(selected.artifactId),
      }),
  };
  mkdirSync(output);
  writeFileSync(
    join(output, "provider-observation.json"),
    JSON.stringify(record, null, 2) + "\n",
    { flag: "wx" },
  );
  return record;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "acquire")
    await acquireReconciliation(resolve(process.argv[3]), {
      currentOnly: true,
    });
  else {
    assert.equal(
      process.argv.length,
      4,
      "Usage: reconcile-release-effect.js INPUT NEW_OUTPUT",
    );
    await reconcileReleaseEffect(
      resolve(process.argv[2]),
      resolve(process.argv[3]),
      { currentOnly: true },
    );
  }
}
