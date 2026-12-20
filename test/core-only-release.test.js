// SPDX-License-Identifier: AGPL-3.0-only
import { decodePairedReleaseFixture } from "./paired-release-fixture.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  corePackage,
  nativeReleasePackages,
  repository,
  rollbackRelease,
} from "../scripts/release-identity.js";
import { verifyReleaseAcceptance } from "../scripts/release-acceptance.js";
import { verifyRetainedStagedReview } from "../scripts/release-assets.js";
import { primaryRecoveryArchiveOptions } from "../scripts/release-controller.js";
import {
  publicationHistoryFixture,
  retainedCoreHistoryFixture,
  retainedStageRerunFixture,
  stagedUpload,
} from "./publication-history-fixture.js";
import { uploadReceipt } from "../scripts/publication-artifact.js";
import { authenticatePublicationAttempts } from "../scripts/publication-attempts.js";
import {
  admitStagingAttempt,
  publicationSnapshot,
  verifyPublicationHistory,
} from "../scripts/publication-history.js";
import { providerFor } from "../scripts/release-continuation.js";
import { admitOwnerDispatch } from "../scripts/release-decision-transport.js";
import { verifyStageTagGuard } from "../scripts/release-stage-guards.js";
import {
  matchesRecoveryTarget,
  readReleaseOperation,
} from "../scripts/release-operation.js";
import { executeFamilyLabels } from "../scripts/family-labels.js";
import { stagingStepNames } from "../scripts/publication-steps.js";
import {
  preflightStageHistory,
  stageReleaseArchive,
} from "../scripts/stage-release-package.js";
import { preparePublicationEnvironment } from "../scripts/prepare-publication-environment.js";
import { bindStagingReconciliation } from "../scripts/release-staging-evidence.js";
import {
  admitPriorReleaseEffects,
  completedStagingRecovery,
  verifyRecoveryAttribution,
} from "../scripts/release-history.js";
import {
  coreReviewFixture,
  coreReviewRestoreIntegrities as originalIntegrities,
  stageInventory,
  writerReviewFixture,
} from "./release-fixture.js";
import { checkStagedTarball } from "../scripts/verify-staged-tarball.js";
import { planPublicationOrigins } from "../scripts/publication-origins.js";
import { archiveDigests } from "../scripts/release-bytes.js";
import { consumer } from "./helpers.js";
import {
  archiveOperation,
  readArchiveFamily,
} from "../scripts/release-archive-state.js";
import { verifyReleaseCompletion } from "../scripts/release-readback.js";
import {
  createEffectJournal,
  verifyEffectJournal,
} from "../scripts/release-effects.js";
import {
  authenticatePinnedRollbackStage,
  authenticatePublishedCoreStage,
  authenticateStagingRecovery,
  verifyObservedUpload,
} from "../scripts/release-staging-recovery.js";
import { verifyDistributionRecipientCoverage } from "../scripts/release-reuse-evidence.js";
import { nodeSupport } from "../scripts/node-matrix.js";
import { npmCliPath } from "../scripts/commands.js";
import comparisons from "../scripts/retained-performance-comparisons.json" with { type: "json" };
import { matchesArchivedCorpusReport } from "../scripts/performance-reuse.js";
import retainedRestore from "../scripts/retained-restore-evidence.json" with { type: "json" };

const hash = (value) => createHash("sha256").update(value).digest("hex");
const source = "a".repeat(40);
const manifestSha256 = hash("fixture manifest");
const fixtureIntegrity = "sha512-" + Buffer.alloc(64, 4).toString("base64");
const platforms = ["win32-x64", "linux-x64"];
const core = {
  package: corePackage,
  sha256: hash("fixture core"),
  integrity: fixtureIntegrity,
};
const release = {
  version: "4.0.0",
  source: { head: source },
  archives: [core],
};

const review = () => coreReviewFixture(release, manifestSha256);

test("historical core review binds its writer, retained continuation and producing admission", async (t) => {
  const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
  const manifest = {
    ...release,
    schemaVersion: 2,
    archives: [
      {
        ...core,
        name: "core",
        version: release.version,
        filename: `hadden-industries-markdown-quality-${release.version}.tgz`,
      },
    ],
  };
  const manifestBytes = encode(manifest);
  const manifestSha = hash(manifestBytes);
  const approved = coreReviewFixture(manifest, manifestSha);
  const reviewBytes = Buffer.from(JSON.stringify(approved));
  const decision = {
    channel: approved.channel,
    operationId: approved.operationId,
    reviewSha256: hash(reviewBytes),
  };
  const originalContext = {
    phase: "core-only",
    head: approved.controller,
    publicationRun: "12",
    publicationAttempt: "1",
    decision,
  };
  const candidateRun = approved.candidate.run;
  const original = planPublicationOrigins({
    release: manifest,
    manifestSha,
    candidateRun,
    context: originalContext,
  });
  const originsBytes = encode(original);
  const originalHash = hash(originsBytes);
  const context = {
    ...originalContext,
    publicationRun: "13",
    decision: { ...decision, reviewSha256: hash("renewed owner review") },
    repository,
    event: "workflow_dispatch",
    ref: "refs/heads/main",
    workflowRef: repository + "/.github/workflows/publish.yml@refs/heads/main",
    runId: candidateRun,
    recoveryRun: original.run,
    recoveryAttempt: original.attempt,
    recoveryOriginsSha: originalHash,
  };
  const retained = {
    ...original,
    run: context.publicationRun,
    decision: context.decision,
    recovery: {
      run: original.run,
      attempt: original.attempt,
      originsSha256: originalHash,
    },
    records: [{ ...original.records[0], state: "retained" }],
  };
  const qualification = (map) => ({
    source,
    version: manifest.version,
    manifestSha256: manifestSha,
    candidate: { ...approved.candidate },
    decision: map.decision,
    originsSha256: hash(encode(map)),
    origins: map.records,
  });
  const fixture = (map) =>
    retainedCoreHistoryFixture(
      map,
      qualification(map).originsSha256,
      map.recovery.originsSha256,
    );
  const read = (map, evidence, qualified = qualification(map)) =>
    verifyRetainedStagedReview(reviewBytes, map, qualified, manifest, evidence);
  const archived = fixture(retained);
  const [, writer] = archived.publicationHistory.history;
  await t.test(
    "the current retained approval names the actual archived writer job and journal",
    () => {
      const journalSha256 = hash("original journal");
      const retainedStage = {
        run: original.run,
        attempt: original.attempt,
        job: String(writer.jobs.jobs[0].id),
        journalSha256,
      };
      assert.deepEqual(
        read(retained, { ...archived, retainedStage, journalSha256 }),
        approved,
      );
      for (const change of [{ job: "999" }, { journalSha256: hash("other") }]) {
        assert.throws(
          () =>
            read(retained, {
              ...archived,
              retainedStage: { ...retainedStage, ...change },
              journalSha256,
            }),
          /approval differs/u,
        );
      }
    },
  );
  const originalWriter = { ...writer, manifestBytes, originsBytes };
  const retainedPlan = planPublicationOrigins({
    release: manifest,
    manifestSha,
    candidateRun,
    context,
    previous: {
      run: writer.attempts[0].run,
      jobs: writer.jobs,
      manifestBytes,
      originsBytes,
    },
  });
  assert.deepEqual(retainedPlan, retained);
  assert.deepEqual(read(retained, archived), approved);

  await t.test("refuses a different original writer source", () => {
    const wrongSource = structuredClone(archived);
    const record = wrongSource.publicationHistory.history[1];
    for (const row of [
      record.run,
      ...record.attempts.map(({ run }) => run),
      ...record.jobs.jobs,
    ])
      row.head_sha = "c".repeat(40);
    assert.throws(() => read(retained, wrongSource));
  });

  for (const [field, value] of [
    ["run", "11"],
    ["attempt", "2"],
  ])
    await t.test("refuses a different retained writer " + field, () => {
      const map = structuredClone(retained);
      map.records[0][field] = value;
      assert.throws(() => read(map, fixture(map)));
    });

  await t.test("refuses a skipped original core step", () => {
    const wrongStep = structuredClone(archived);
    wrongStep.publicationHistory.history[1].jobs.jobs[0].steps[0].conclusion =
      "skipped";
    assert.throws(() => read(retained, wrongStep));
  });

  for (const mutation of ["missing-stage", "successful-core", "duplicate-core"])
    await t.test("rejects a completed provider with " + mutation, () => {
      const evidence = structuredClone(archived);
      const { jobs } = evidence.stagingProvider;
      const stage = jobs.jobs.find(({ name }) => name === "stage");
      if (mutation === "missing-stage") {
        jobs.jobs = jobs.jobs.filter(({ name }) => name !== "stage");
        jobs.total_count = jobs.jobs.length;
      } else if (mutation === "successful-core") {
        stage.steps[0].conclusion = "success";
      } else {
        stage.steps.push({ ...stage.steps[0], conclusion: "success" });
      }
      assert.throws(() => read(retained, evidence));
    });

  await t.test(
    "keeps the original staging writer across a no-write predecessor",
    () => {
      const predecessor = archived.stagingProvider;
      const next = planPublicationOrigins({
        release: manifest,
        manifestSha,
        candidateRun,
        context: {
          ...context,
          publicationRun: "14",
          recoveryRun: retained.run,
          recoveryOriginsSha: hash(encode(retained)),
        },
        previous: {
          run: predecessor.run,
          jobs: predecessor.jobs,
          manifestBytes,
          originsBytes: encode(retained),
        },
      });
      const evidence = fixture(next);
      const noWrite = {
        run: predecessor.run,
        attempts: predecessor.attempts,
        jobs: { total_count: 0, jobs: [] },
        manifestSha256: manifestSha,
        originsSha256: hash(encode(retained)),
        uploadAttempt: retained.attempt,
        uploadRecovery: retained.recovery,
      };
      const [active] = evidence.publicationHistory.history;
      evidence.publicationHistory.history = [active, noWrite, writer];
      verifyPublicationHistory(manifest, next, [
        active,
        { ...noWrite, manifestBytes, originsBytes: encode(retained) },
        originalWriter,
      ]);
      assert.deepEqual(read(next, evidence), approved);
      evidence.publicationHistory.history.pop();
      assert.throws(() => read(next, evidence));
    },
  );

  await t.test(
    "binds stage-only attempt 2 to its preserved attempt-1 admission",
    () => {
      const { running, completed } = retainedStageRerunFixture(archived);
      const rebound = admitStagingAttempt({
        release: manifest,
        map: retained,
        manifestSha,
        context: { ...context, job: "stage", publicationAttempt: "2" },
        history: [running, originalWriter],
        snapshot: archived.publicationHistory,
      });
      assert.equal(rebound.attempt, "2");
      const stagingProvider = authenticatePublicationAttempts(
        completed.run,
        completed.attempts,
      );
      providerFor(
        completed.run,
        stagingProvider.jobs,
        completed.run.path,
        ["admit", "stage"],
        stagingProvider.attempts,
      );
      const { publicationHistory } = archived;
      assert.equal(publicationHistory.attempt, "1");
      assert.equal(publicationHistory.originsSha256, hash(encode(retained)));
      assert.notEqual(publicationHistory.originsSha256, hash(encode(rebound)));
      assert.deepEqual(
        read(rebound, { stagingProvider, publicationHistory }),
        approved,
      );
      for (const originsSha256 of [
        hash(encode(rebound)),
        hash("substituted producing admission"),
      ])
        assert.throws(() =>
          read(rebound, {
            stagingProvider,
            publicationHistory: { ...publicationHistory, originsSha256 },
          }),
        );
    },
  );

  await t.test(
    "refuses another original candidate attempt of the same run",
    () => {
      const changed = structuredClone(approved);
      changed.candidate.attempt = "2";
      const changedBytes = Buffer.from(JSON.stringify(changed));
      const reviewSha256 = hash(changedBytes);
      const originalMap = {
        ...original,
        decision: { ...original.decision, reviewSha256 },
        records: [{ ...original.records[0], reviewSha256 }],
      };
      const map = {
        ...retained,
        recovery: {
          ...retained.recovery,
          originsSha256: hash(encode(originalMap)),
        },
        records: [{ ...originalMap.records[0], state: "retained" }],
      };
      assert.throws(() =>
        verifyRetainedStagedReview(
          changedBytes,
          map,
          qualification(map),
          manifest,
          fixture(map),
        ),
      );
    },
  );
});

function restoreWaiverReview({ changeReadback, changeRestore } = {}) {
  const record = review();
  const { artifact, restore } = record.readiness;
  const readback = {
    schemaVersion: 1,
    kind: "pre-stage-restore-readback",
    candidate: structuredClone(artifact),
    observedAt: new Date(Date.parse(record.acceptedAt) - 1000).toISOString(),
    restoreSource: retainedRestore.legacyQualification.source,
    restoreVersion: rollbackRelease.version,
    assignments: Object.fromEntries(
      Object.keys(restore.originalIntegrities).map((name) => [
        name,
        rollbackRelease.version,
      ]),
    ),
  };
  changeReadback?.(readback);
  const observedAssignments = JSON.stringify(readback);
  record.readiness.restore = {
    version: restore.version,
    originalIntegrities: restore.originalIntegrities,
    kind: "retained-restore-waiver",
    evidence: structuredClone(retainedRestore),
    rationale:
      "Accept the earlier offline restore evidence for the pinned legacy subject.",
    observedAssignments,
    observedAssignmentsSha256: hash(observedAssignments),
  };
  changeRestore?.(record.readiness.restore);
  return record;
}

function verifyCoreReview(record, candidate = release) {
  const bytes = Buffer.from(JSON.stringify(record));
  return verifyReleaseAcceptance(
    bytes,
    hash(bytes),
    candidate,
    manifestSha256,
    "review",
  );
}

test("the retained 4.0.1 performance decision cannot authorize a fresh Wasm review", () => {
  const candidate = { ...release, version: "4.0.1" };
  const record = coreReviewFixture(candidate, manifestSha256);
  const bytes = Buffer.from(JSON.stringify(record));
  assert.throws(
    () => verifyCoreReview(record, candidate),
    /4\.0\.1 performance comparison is retired/u,
  );
  assert.deepEqual(
    verifyReleaseAcceptance(
      bytes,
      hash(bytes),
      candidate,
      manifestSha256,
      "review",
      { historical: true },
    ),
    record,
  );
});

test("owner review may omit performance admission for minor and patch releases", () => {
  for (const version of ["4.0.1", "4.1.0", "4.0.0"]) {
    const candidate = { ...release, version };
    const record = coreReviewFixture(candidate, manifestSha256);
    const { performanceAdmission } = record.readiness;
    delete record.readiness.performanceAdmission;
    delete record.readiness.performanceAdmissionSha256;
    if (version === "4.0.0") {
      assert.throws(
        () => verifyCoreReview(record, candidate),
        /Performance admission is required/u,
      );
      continue;
    }
    assert.equal(verifyCoreReview(record, candidate).version, version);
    const invalidRestore = structuredClone(record);
    invalidRestore.readiness.restore.platforms["win32-x64"].offlineLockReplay =
      false;
    assert.throws(() => verifyCoreReview(invalidRestore, candidate), {
      code: "ERR_ASSERTION",
      actual: false,
      expected: true,
    });
    record.readiness.performanceAdmission = performanceAdmission;
    assert.throws(
      () => verifyCoreReview(record, candidate),
      /supplied together/u,
    );
    record.readiness.performanceAdmissionSha256 = hash(performanceAdmission);
    if (version === "4.0.1") {
      assert.throws(
        () => verifyCoreReview(record, candidate),
        /4\.0\.1 performance comparison is retired/u,
      );
      continue;
    }
    assert.equal(verifyCoreReview(record, candidate).version, version);
    record.readiness.performanceAdmissionSha256 = hash("wrong evidence");
    assert.throws(() => verifyCoreReview(record, candidate));
  }
});

test("corpus policy distinguishes a skipped comparison lookup from a miss", (t) => {
  const metadata = JSON.stringify({ name: corePackage, version: "4.0.0" });
  const root = consumer(t, { "package/package.json": metadata });
  const output = join(root, "workflow-output");
  const command = fileURLToPath(
    new URL("../scripts/performance-reuse.js", import.meta.url),
  );
  const qualification = (version, archive) => {
    writeFileSync(
      join(root, "release-manifest.json"),
      JSON.stringify({
        schemaVersion: 2,
        version,
        archives: [{ ...archive, package: corePackage, name: "core", version }],
      }),
    );
    writeFileSync(output, "");
    const result = spawnSync(process.execPath, [command, root], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: output },
      windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return {
      result: JSON.parse(result.stdout),
      output: readFileSync(output, "utf8"),
    };
  };
  for (const version of ["4.0.1", "4.1.0"]) {
    assert.deepEqual(qualification(version, core), {
      result: { required: false, comparisonLookup: "skipped" },
      output: "corpus-mode=correctness\n",
    });
  }
  const filename = "hadden-industries-markdown-quality-4.0.0.tgz";
  const file = join(root, filename);
  const tar = createRequire(npmCliPath())("tar");
  tar.c({ cwd: root, file, gzip: true, sync: true }, ["package/package.json"]);
  assert.deepEqual(
    qualification("4.0.0", {
      filename,
      ...archiveDigests(readFileSync(file)),
      files: [
        {
          path: "package.json",
          size: Buffer.byteLength(metadata),
          sha256: hash(metadata),
        },
      ],
    }),
    {
      result: {
        required: true,
        comparisonLookup: "checked",
        retainedComparison: null,
      },
      output: "corpus-mode=performance\n",
    },
  );
});

test("the owner can waive a new restore rehearsal for the pinned rollback target", () => {
  const admit = (changes) => verifyCoreReview(restoreWaiverReview(changes));
  assert.equal(admit().readiness.restore.kind, "retained-restore-waiver");
  assert.throws(
    () =>
      admit({
        changeReadback: (readback) =>
          (readback.candidate.coreSha256 = hash("different archive")),
      }),
    /another archive/u,
  );
  assert.throws(() =>
    admit({
      changeReadback: (readback) =>
        (readback.assignments[corePackage] = "3.0.3"),
    }),
  );
  assert.throws(
    () =>
      admit({
        changeReadback: (readback) =>
          (readback.observedAt = "2099-01-01T00:00:00Z"),
      }),
    /must precede owner review/u,
  );
  assert.throws(
    () =>
      admit({
        changeRestore: (restore) =>
          (restore.evidence.windowsRehearsal.receiptSha256 =
            hash("other trial")),
      }),
    /Retained restore evidence differs/u,
  );
  assert.throws(() =>
    admit({ changeRestore: (restore) => (restore.platforms = {}) }),
  );
});

test("the restore waiver assignment agrees with the approved core default", () => {
  const record = restoreWaiverReview();
  record.guards.defaults[corePackage] = "3.0.3";
  assert.throws(() => verifyCoreReview(record), /approved core default/u);
});

test("protected admission allows a delayed review of a readback after qualification", () => {
  const record = restoreWaiverReview();
  record.acceptedAt = "2026-12-05T00:00:00Z";
  const reviewJson = JSON.stringify(record);
  const candidate = {
    id: Number(record.candidate.run),
    run_attempt: Number(record.candidate.attempt),
    head_sha: source,
  };
  const qualified = {
    name: "qualified",
    status: "completed",
    conclusion: "success",
    head_sha: candidate.head_sha,
    run_id: candidate.id,
    run_attempt: candidate.run_attempt,
    completed_at: "2026-12-02T23:59:58Z",
  };
  const admit = (jobs) =>
    admitOwnerDispatch(
      {
        GITHUB_ACTOR: record.owner,
        GITHUB_SHA: record.controller,
        REVIEW_JSON: reviewJson,
        REVIEW_SHA: hash(reviewJson),
      },
      release,
      manifestSha256,
      candidate,
      {
        jobs: { jobs },
        command: () => Buffer.from("fixture controller delta"),
      },
    );

  const { decision } = admit([qualified]);
  assert.equal(decision.readiness.restore.kind, "retained-restore-waiver");
  assert.throws(
    () =>
      verifyStageTagGuard(decision, corePackage, decision.channel, {
        selected: null,
        latest: "3.0.3",
      }),
    /Unexpected npm default/u,
  );
  assert.throws(
    () => admit([{ ...qualified, completed_at: "2026-12-03T00:00:00Z" }]),
    /after candidate qualification completes/u,
  );
  assert.throws(() => admit([{ ...qualified, run_attempt: 2 }]));
  assert.throws(() => admit([]), /original completed qualification job/u);
});

test("an owner can reuse the retained comparison across versions with the same implementation", () => {
  const [retained] = comparisons;
  const version = "4.1.0";
  const metadata = {
    name: corePackage,
    version,
    ...retained.implementation.packageContract,
    dependencies: { prettier: "^3.10.2" },
  };
  function verify({ changePackage, changeFiles, changeWaiver } = {}) {
    const pkg = structuredClone(metadata);
    changePackage?.(pkg);
    const packageJson = JSON.stringify(pkg);
    const files = Object.entries(retained.implementation.files).map(
      ([path, sha256]) => ({ path, sha256 }),
    );
    changeFiles?.(files);
    files.push({
      path: "package.json",
      size: Buffer.byteLength(packageJson),
      sha256: hash(packageJson),
    });
    const proposed = {
      ...release,
      version,
      archives: [{ ...core, version, files }],
    };
    const decision = coreReviewFixture(proposed, manifestSha256);
    const waiver = {
      schemaVersion: 1,
      kind: "retained-comparison-waiver",
      candidateCommit: proposed.source.head,
      candidateManifestSha256: manifestSha256,
      comparison: structuredClone(retained.evidence),
      packageJson,
      rationale:
        "Accept the earlier Windows comparison and the dependency changes.",
    };
    changeWaiver?.(waiver);
    decision.readiness.performanceAdmission = JSON.stringify(waiver);
    decision.readiness.performanceAdmissionSha256 = hash(
      decision.readiness.performanceAdmission,
    );
    const bytes = Buffer.from(JSON.stringify(decision));
    return verifyReleaseAcceptance(
      bytes,
      hash(bytes),
      proposed,
      manifestSha256,
      "review",
    );
  }
  assert.equal(verify().version, version);
  assert.equal(
    verify({
      changeFiles: (files) =>
        files.push({
          path: "docs/migration-guide.md",
          sha256: hash("new guide"),
        }),
    }).version,
    version,
  );
  assert.throws(
    () =>
      verify({
        changeFiles: (files) =>
          (files.find(({ path }) => path === "src/cli.js").sha256 =
            hash("changed runtime")),
      }),
    /No retained comparison matches/u,
  );
  assert.throws(
    () =>
      verify({
        changePackage: (pkg) =>
          (pkg.bin["markdown-quality"] = "src/quality.js"),
      }),
    /No retained comparison matches/u,
  );
  assert.throws(
    () =>
      verify({
        changePackage: (pkg) => {
          const conditions = pkg.exports["."];
          pkg.exports["."] = { node: conditions.node, ...conditions };
        },
      }),
    /No retained comparison matches/u,
  );
  assert.throws(
    () => verify({ changeWaiver: (waiver) => (waiver.packageJson += " ") }),
    /waiver package\.json size differs/u,
  );
  assert.throws(
    () =>
      verify({
        changeWaiver: (waiver) =>
          (waiver.comparison.evidenceSha256 = hash("different run")),
      }),
    /Historical comparison identity differs/u,
  );
  assert.throws(() =>
    verify({ changeWaiver: (waiver) => (waiver.passed = true) }),
  );
});

test("archived corpus measurements require the pinned release, proof and lane report", () => {
  const { qualifiedManifestSha256, ci } = comparisons[0].corpusReuse[0];
  const [runner, reportSha256] = Object.entries(ci.reports)[0];
  const { run, attempt, proofSha256 } = ci;
  const release = {
    version: "4.0.0",
    promotion: { run, attempt, proofSha256 },
  };
  assert.equal(
    matchesArchivedCorpusReport(
      release,
      qualifiedManifestSha256,
      runner,
      reportSha256,
    ),
    true,
  );
  assert.equal(
    matchesArchivedCorpusReport(
      { version: release.version },
      qualifiedManifestSha256,
      runner,
      reportSha256,
    ),
    false,
  );
  assert.equal(
    matchesArchivedCorpusReport(
      { ...release, promotion: { run, attempt: attempt + 1, proofSha256 } },
      qualifiedManifestSha256,
      runner,
      reportSha256,
    ),
    false,
  );
  assert.equal(
    matchesArchivedCorpusReport(
      release,
      hash("another archive"),
      runner,
      reportSha256,
    ),
    false,
  );
  assert.equal(
    matchesArchivedCorpusReport(
      release,
      qualifiedManifestSha256,
      runner,
      hash("another lane report"),
    ),
    false,
  );
});

test("an owner can reuse a retained comparison with CI evidence for the approved release archive", () => {
  const approvedManifest =
    "67590047cb8bc63f6f352f36f6fd211cff0b61245d55dd80d6bc2cd7b75d3f14";
  const buildManifestSha256 = hash("CI build manifest fixture");
  const ci = {
    run: 47690937259,
    attempt: 1,
    proofSha256:
      "1e0f20fe0245c043fcb00aba5dfe3afa0a4793bfbc0458bb41551e80963641f6",
    reports: {
      "ubuntu-26.04":
        "a3b107b174a6921f235c148b00f493d6a13a618b0bb1180016c84a0ee01a6908",
      "windows-2025-vs2026":
        "50204bb2c1a1671ed03c1b34ebc1147a7cddd4a0277fb7317ea337736b0c235b",
    },
  };
  function verify({
    manifest = approvedManifest,
    changePromotion,
    changeWaiver,
  } = {}) {
    const promotion = {
      buildManifestSha256,
      run: ci.run,
      attempt: ci.attempt,
      proofSha256: ci.proofSha256,
    };
    changePromotion?.(promotion);
    const proposed = { ...release, promotion };
    const decision = coreReviewFixture(proposed, manifest);
    const waiver = {
      schemaVersion: 1,
      kind: "retained-comparison-corpus-waiver",
      candidateCommit: proposed.source.head,
      candidateManifestSha256: buildManifestSha256,
      qualifiedManifestSha256: manifest,
      comparison: structuredClone(comparisons[0].evidence),
      ci: structuredClone(ci),
      rationale:
        "Accept changed Windows path handling with the retained comparison and passing exact-archive corpus checks.",
    };
    changeWaiver?.(waiver);
    decision.readiness.performanceAdmission = JSON.stringify(waiver);
    decision.readiness.performanceAdmissionSha256 = hash(
      decision.readiness.performanceAdmission,
    );
    const bytes = Buffer.from(JSON.stringify(decision));
    return verifyReleaseAcceptance(
      bytes,
      hash(bytes),
      proposed,
      manifest,
      "review",
    );
  }

  assert.equal(verify().manifestSha256, approvedManifest);
  assert.throws(
    () => verify({ manifest: hash("a different qualification manifest") }),
    /No approved corpus performance reuse for this release manifest/u,
  );
  assert.throws(
    () => verify({ changePromotion: (promotion) => (promotion.attempt += 1) }),
    /Approved corpus evidence differs from the original CI qualification/u,
  );
  assert.throws(
    () =>
      verify({
        changeWaiver: (waiver) => delete waiver.ci.reports["ubuntu-26.04"],
      }),
    /Corpus performance waiver differs from the approved evidence/u,
  );
  assert.throws(
    () =>
      verify({
        changeWaiver: (waiver) => (waiver.comparison.lane = "ubuntu-26.04-x64"),
      }),
    /Corpus performance waiver differs from the approved evidence/u,
  );
});

test("the corpus performance waiver switch requires a separate owner rationale", () => {
  const command = fileURLToPath(
    new URL("../scripts/performance-reuse.js", import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    [command, "dist/json-qualification-v4", "--accept-corpus-reuse"],
    { encoding: "utf8" },
  );
  assert.equal(result.stdout, "");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Use performance-reuse\.js ARCHIVES/u);
});

test("the public-staging review requires the exact core and both platform gates", () => {
  const admit = (value) => {
    const bytes = Buffer.from(JSON.stringify(value));
    return verifyReleaseAcceptance(
      bytes,
      hash(bytes),
      release,
      manifestSha256,
      "review",
    );
  };
  const alteredPerformance = (change) => (value) => {
    const admission = decodePairedReleaseFixture(
      value.readiness.performanceAdmission,
    );
    change(admission);
    value.readiness.performanceAdmission = JSON.stringify(admission);
    value.readiness.performanceAdmissionSha256 = hash(
      value.readiness.performanceAdmission,
    );
  };
  assert.equal(admit(review()).schemaVersion, 3);
  for (const change of [
    alteredPerformance(
      (value) => delete value.laneEvidenceSha256["ubuntu-26.04-x64"],
    ),
    alteredPerformance((value) => delete value.workloads["windows-x64"].owlapi),
    alteredPerformance(
      (value) => (value.workloads["windows-x64"].webvowl.status = "recorded"),
    ),
    alteredPerformance(
      (value) =>
        (value.workloads["ubuntu-26.04-x64"]["direct-format"].status =
          "passed"),
    ),
    alteredPerformance((value) => (value.passed = false)),
    alteredPerformance(
      (value) =>
        (value.workloads["windows-x64"]["sdk-dirty-check-32"].status = "hold"),
    ),
    alteredPerformance(
      (value) =>
        (value.candidateManifestSha256 = hash("the wrong release manifest")),
    ),
    (value) => (value.readiness.performanceAdmission += " "),
    (value) =>
      (value.readiness.restore.platforms["win32-x64"].offlineLockReplay =
        false),
    (value) => (value.decisions.wasmRights.independent = false),
    (value) => (value.decisions.security.independent = false),
    (value) => (value.decisions.retention.outcome = "pending"),
  ]) {
    const value = review();
    change(value);
    assert.throws(() => admit(value));
  }
});

test("owner admission validates the canonical measured decision rather than its status label", () => {
  const inspect = (edit, reason) => {
    const record = review();
    const value = decodePairedReleaseFixture(
      record.readiness.performanceAdmission,
    );
    const lane = value.workloads["windows-x64"];
    edit(lane["sdk-dirty-check-32"], lane["direct-check"]);
    const original = JSON.stringify(value);
    record.readiness.performanceAdmission = original;
    record.readiness.performanceAdmissionSha256 = hash(original);
    const bytes = Buffer.from(JSON.stringify(record));
    const verify = () =>
      verifyReleaseAcceptance(
        bytes,
        hash(bytes),
        release,
        manifestSha256,
        "review",
      );
    if (reason) assert.throws(verify, reason);
    else assert.equal(verify().schemaVersion, 3);
  };
  inspect((gate) => {
    gate.pairs = 30;
  });
  inspect((_gate, direct) => {
    direct.wasmMaxProcessMs = 45_000;
  });
  inspect((gate) => {
    delete gate.wasmMaxMs;
  }, /Incomplete measured decision/u);
  inspect((gate) => {
    gate.pairs = 14;
  }, /observation count/u);
  inspect((_gate, direct) => {
    direct.pairs = 30;
  }, /observation count/u);
  inspect((gate) => {
    gate.wasmMaxMs = 5000;
  }, /Process wall time/u);
  inspect((gate) => {
    gate.wasmMaxProcessMs = 30_001;
  }, /absolute envelope/u);
  inspect((gate) => {
    gate.wasmMaxTreeBytes = 536_870_913;
  }, /absolute envelope/u);
  inspect((gate) => {
    gate.lower95 = 0.9;
  }, /Invalid confidence interval/u);
  inspect((gate) => {
    gate.upper95 = 0.96;
  }, /Confidence interval exceeds/u);
  inspect((gate) => {
    gate.upper95 = JSON.rawJSON("1e309");
  }, /Invalid measurement/u);
  inspect((gate) => {
    gate.bootstrapSeed = JSON.rawJSON(
      (BigInt(gate.bootstrapSeed.rawJSON) + 1n).toString(),
    );
  }, /Wrong bootstrap seed/u);
});

function operationFixture(kind, version, archives, priors) {
  const qualified = {
    version,
    source,
    manifestSha256,
    archives,
    schemaVersion: kind === "promote" ? 3 : 2,
  };
  const targets = Object.fromEntries(
    archives.map(({ package: name }) => [name, version]),
  );
  const decision = {
    schemaVersion: version.startsWith("4.") ? 2 : 1,
    repository,
    owner: "maksymshostak",
    controller: "b".repeat(40),
    operationId: `${kind}-fixture`,
    acceptedAt: "2026-12-03T00:00:00Z",
    version,
    source,
    manifestSha256,
    qualificationSha256: hash("qualified"),
    operation: kind,
    releaseId: 9,
    priorGithubLatest: 8,
    targetGithubLatest: 9,
    priorPrerelease: true,
    targetPrerelease: false,
    label: "latest",
    priors,
    targets,
    scope: { npm: Object.keys(targets), github: true },
    targetIntegrities: Object.fromEntries(
      archives.map(({ package: name, integrity }) => [name, integrity]),
    ),
    noops: Object.keys(priors).filter((name) => priors[name] === version),
  };
  const admit = (record = decision) => {
    const raw = JSON.stringify(record);
    return readReleaseOperation(
      {
        GITHUB_ACTOR: "maksymshostak",
        GITHUB_SHA: decision.controller,
        OPERATION_JSON: raw,
        OPERATION_SHA: hash(raw),
        QUALIFICATION_SHA: decision.qualificationSha256,
      },
      qualified,
    ).operation;
  };
  return { decision, admit };
}

test("retiring a historical pilot guards its observed native prerelease default", () => {
  const prior = "3.0.4";
  const { decision, admit } = operationFixture("promote", "4.0.0", [core], {
    [corePackage]: prior,
  });
  const win = nativeReleasePackages["win32-x64"];
  const linux = nativeReleasePackages["linux-x64"];
  const packages = [win, linux, corePackage];
  const absent = Object.fromEntries(packages.map((name) => [name, null]));
  const retirement = {
    ...decision,
    operation: "retire-pilot",
    label: "pilot",
    scope: { npm: packages, github: false },
    priorGithubLatest: decision.releaseId,
    priorPrerelease: false,
    priors: Object.fromEntries(packages.map((name) => [name, prior])),
    targets: absent,
    targetIntegrities: absent,
    approvedDeletions: packages.map((name) => ({
      package: name,
      current: prior,
      target: null,
    })),
    guards: {
      latest: {
        [win]: "3.0.4-rc.1",
        [linux]: null,
        [corePackage]: decision.version,
      },
    },
    retired: {
      version: prior,
      source: "e".repeat(40),
      manifestSha256: hash("native pilot manifest"),
      qualificationSha256: hash("native pilot qualification"),
      releaseId: 8,
      prerelease: true,
    },
  };
  assert.deepEqual(admit(retirement).guards.latest, retirement.guards.latest);
  assert.throws(
    () =>
      admit({
        ...retirement,
        guards: {
          latest: { ...retirement.guards.latest, [win]: "4.0.0-rc.1" },
        },
      }),
    /identify its historical release family/u,
  );
});

test("a core-only promotion and historical restore retain exact family scope", async () => {
  const modern = operationFixture("promote", "4.0.0", [core], {
    [corePackage]: "3.0.4",
  });
  const old = operationFixture(
    "restore",
    "3.0.4",
    Object.entries(originalIntegrities).map(([name, integrity]) => ({
      package: name,
      integrity,
    })),
    {
      [corePackage]: "4.0.0",
      [nativeReleasePackages["win32-x64"]]: "3.0.4",
      [nativeReleasePackages["linux-x64"]]: "3.0.4",
    },
  );
  assert.throws(() =>
    modern.admit({
      ...modern.decision,
      scope: {
        npm: [corePackage, nativeReleasePackages["win32-x64"]],
        github: true,
      },
    }),
  );
  assert.throws(
    () =>
      old.admit({
        ...old.decision,
        scope: { npm: [corePackage], github: true },
      }),
    /whole family/u,
  );
  const calls = [];
  for (const operation of [modern.admit(), old.admit()]) {
    const labels = { ...operation.priors };
    const observed = await executeFamilyLabels({
      operation,
      readLabels: async () => ({ ...labels }),
      command: (argv) => {
        calls.push(argv);
        labels[corePackage] = operation.version;
      },
    });
    assert.deepEqual(observed, operation.targets);
  }
  assert.deepEqual(
    calls.map((args) => args.slice(0, 4)),
    [
      ["dist-tag", "add", `${corePackage}@4.0.0`, "latest"],
      ["dist-tag", "add", `${corePackage}@3.0.4`, "latest"],
    ],
  );
});

test("provider steps distinguish core-only staging from historical native requests", () => {
  const modern = {
    name: "Stage core-only archive under reviewed channel",
    conclusion: "success",
  };
  const legacy = {
    name: "Stage coherent core under reviewed channel",
    conclusion: "skipped",
  };
  assert.deepEqual(stagingStepNames({ steps: [legacy, modern] }, "4.0.0"), [
    modern.name,
  ]);
  assert.throws(
    () =>
      stagingStepNames(
        { steps: [{ ...legacy, conclusion: "success" }, modern] },
        "4.0.0",
      ),
    /Mixed/u,
  );
  assert.throws(
    () => stagingStepNames({ steps: [modern] }, "3.0.4"),
    /Native release/u,
  );
});

test("archival completion reads only the signed release family's labels", async (t) => {
  for (const [version, packages] of [
    ["4.0.0", [corePackage]],
    ["3.0.4", [...Object.values(nativeReleasePackages), corePackage]],
  ]) {
    const qualified = { version, channel: "pilot" };
    const guards = {
      selectedLabels: Object.fromEntries(packages.map((name) => [name, null])),
      defaults: Object.fromEntries(packages.map((name) => [name, "3.0.4"])),
      githubLatest: 99,
    };
    const review = { guards };
    const readPackages = [];
    const operation = archiveOperation(qualified, review, 100);
    const observed = await verifyReleaseCompletion({
      operation,
      readFamily: (deadline) =>
        readArchiveFamily(qualified, review, deadline, (name) => {
          assert.ok(
            packages.includes(name),
            `Unexpected provider read of ${name}`,
          );
          readPackages.push(name);
          return { latest: "3.0.4", pilot: version };
        }),
      readGithub: async () => ({
        release: {
          id: 100,
          draft: false,
          immutable: true,
          tag_name: `v${version}`,
          prerelease: true,
        },
        latest: { id: 99 },
      }),
    });
    assert.equal(observed.status, "complete");
    assert.deepEqual(readPackages, packages);
  }
  const evidence = createEffectJournal(join(consumer(t), "journal"), {
    repository,
    source,
    controller: "b".repeat(40),
    version: "4.0.0",
    manifestSha256,
    decisionSha256: hash("approved fixture"),
    run: "101",
    attempt: "1",
    operationId: "core-only-no-companion",
    workflow: "fixture",
    job: "npm",
  });
  let requests = 0;
  assert.throws(
    () =>
      evidence.write(
        {
          provider: "npm",
          subject: nativeReleasePackages["win32-x64"],
          prior: "3.0.4",
          target: "4.0.0",
          operation: "add-label",
          step: "fixture",
        },
        () => requests++,
      ),
    /outside the release family/u,
  );
  assert.equal(requests, 0);
});

test("an admitted Windows inventory cannot stand in for both offline recipient layouts", () => {
  const candidate = { ...release, runtimePolicy: nodeSupport };
  const direct = [
    "core-distribution.cdx.json",
    "distribution-sbom.cdx.json",
    "recipient-rust-audit.json.gz",
  ];
  const payloads = [
    ...direct,
    ...nodeSupport.platforms.flatMap((platform) =>
      ["root", "isolated"].map(
        (layout) => `consumer-${platform}-${layout}.cdx.json`,
      ),
    ),
  ].map((name) => ({ name, sha256: hash(name) }));
  for (const releaseQualification of [undefined, "incomplete"])
    assert.throws(
      () =>
        verifyDistributionRecipientCoverage(candidate, {
          schemaVersion: 2,
          releaseQualification,
          payloads,
        }),
      /Incomplete distribution release qualification/u,
    );
});

async function assertOriginalPartialRecovery(version, t) {
  const member = {
    ...core,
    name: "core",
    version,
    filename: `hadden-industries-markdown-quality-${version}.tgz`,
  };
  const affected = {
    ...release,
    version,
    archives: [member],
    schemaVersion: 2,
  };
  const manifest = JSON.stringify(affected);
  const accepted = coreReviewFixture(affected, hash(manifest));
  const restored = version === "4.0.1" ? release.version : null;
  accepted.guards.selectedLabels[corePackage] = restored;
  const decisionBytes = JSON.stringify(accepted);
  if (restored)
    assert.throws(
      () =>
        verifyReleaseAcceptance(
          Buffer.from(decisionBytes),
          hash(decisionBytes),
          affected,
          hash(manifest),
          "review",
        ),
      /performance comparison is retired for new promotion/u,
    );
  const decision = {
    channel: accepted.channel,
    operationId: accepted.operationId,
    reviewSha256: hash(decisionBytes),
  };
  const run = {
    id: 12,
    path: ".github/workflows/publish.yml",
    event: "workflow_dispatch",
    head_branch: "main",
    status: "completed",
    head_sha: accepted.controller,
    actor: { login: accepted.owner },
  };
  const origins = planPublicationOrigins({
    release: affected,
    manifestSha: accepted.manifestSha256,
    candidateRun: accepted.candidate.run,
    context: {
      phase: "core-only",
      head: run.head_sha,
      publicationRun: "12",
      publicationAttempt: "1",
      decision,
    },
  });
  const intent = {
    package: member.package,
    version: member.version,
    sha256: member.sha256,
    integrity: member.integrity,
    tag: "pilot",
    decision,
    origin: origins.records[0],
  };
  const journalFor = (subject) =>
    ["attempted", "outcome-unknown"]
      .map((state) => JSON.stringify({ ...subject, state }))
      .join("\n") + "\n";
  const journal = journalFor(intent);
  const retained = (text) => ({
    sha256: hash(text),
    base64: Buffer.from(text).toString("base64"),
  });
  const files = Object.fromEntries(
    Object.entries({
      "frozen-release/release-manifest.json": manifest,
      "provider/release-review.json": decisionBytes,
      "frozen-release/publication-origins.json": JSON.stringify(origins),
      "staging-journal/core.jsonl": journal,
    }).map(([name, text]) => [name, retained(text)]),
  );
  const entry = {
    run,
    attempt: 1,
    job: {
      id: 901,
      name: "stage",
      run_id: 12,
      run_attempt: 1,
      head_sha: run.head_sha,
      status: "completed",
      conclusion: "failure",
    },
    files,
  };
  const targetArchive = {
    package: corePackage,
    ...archiveDigests(Buffer.from("independent restoration core")),
  };
  const targetManifestSha256 = hash(
    JSON.stringify({ ...release, archives: [targetArchive] }),
  );
  const targetQualification = {
    ...release,
    schemaVersion: 3,
    source,
    archives: [targetArchive],
    manifestSha256: targetManifestSha256,
  };
  const target = {
    qualificationSha256: hash(JSON.stringify(targetQualification)),
    qualified: targetQualification,
  };
  const operation = {
    operation: "partial",
    manifestSha256: targetManifestSha256,
    affectedManifestSha256: hash(manifest),
    originalWriter: { run: "12", attempt: "1", job: "901" },
    originalDecisionSha256: hash(decisionBytes),
    originalOperationId: accepted.operationId,
    label: "pilot",
    originalJournals: { [corePackage]: hash(journal) },
    scope: { npm: [corePackage] },
    priors: { [corePackage]: version },
    targets: { [corePackage]: restored },
    targetIntegrities: {
      [corePackage]: target.qualified.archives[0].integrity,
    },
    targetQualifications: { [corePackage]: target.qualificationSha256 },
    originalJournalSha256: hash(journal),
  };
  let successfulReadbacks = 0;
  const provider = {
    gh(args) {
      assert.equal(args[0], "api");
      if (args[1].includes("/git/ref/tags/"))
        return JSON.stringify({ object: { sha: "d".repeat(40) } });
      if (args[1].includes("/git/tags/")) return "{}";
      assert(args[1].endsWith(`/releases/tags/v${version}`));
      return JSON.stringify({
        immutable: false,
        draft: true,
        prerelease: true,
      });
    },
    verifyTag(_reference, _annotation, reviewed) {
      assert.deepEqual(reviewed, affected);
    },
    publicProof(reviewed, original, archives) {
      assert.deepEqual(reviewed, affected);
      assert.deepEqual(original, origins);
      assert.deepEqual(archives, [member]);
      successfulReadbacks++;
      return { integrity: member.integrity };
    },
  };
  const verified = await authenticateStagingRecovery(
    entry,
    operation,
    provider,
  );
  assert.deepEqual(
    verified.effects.map(({ subject }) => subject),
    [corePackage],
  );
  assert.equal(verified.observation.integrity, member.integrity);
  verifyRecoveryAttribution(operation, [verified]);
  if (restored) {
    const qualification = {
      schemaVersion: 3,
      version,
      source,
      manifestSha256: hash(manifest),
      archives: [member],
      candidate: { ...accepted.candidate },
      decision,
    };
    const bundle = consumer(t);
    const qualificationPath = join(bundle, "qualification.json");
    for (const qualified of [qualification, target.qualified]) {
      const qualificationBytes = Buffer.from(JSON.stringify(qualified));
      const digest = hash(qualificationBytes);
      writeFileSync(qualificationPath, qualificationBytes);
      const immutable = {
        id: 20,
        tag_name: `v${qualified.version}`,
        immutable: true,
        draft: false,
        assets: [
          {
            name: "qualification.json",
            state: "uploaded",
            size: qualificationBytes.length,
            digest: `sha256:${digest}`,
          },
        ],
      };
      const recovery = {
        ...operation,
        releaseId: immutable.id,
        manifestSha256: qualified.manifestSha256,
        qualificationSha256: digest,
      };
      const options = primaryRecoveryArchiveOptions(
        recovery,
        qualified,
        digest,
        immutable,
        bundle,
      );
      assert.deepEqual(options, { historical: true });
      if (qualified === qualification) {
        const implicit = {
          ...recovery,
          manifestSha256: qualified.manifestSha256,
        };
        delete implicit.affectedManifestSha256;
        assert.deepEqual(
          primaryRecoveryArchiveOptions(
            implicit,
            qualified,
            digest,
            immutable,
            bundle,
          ),
          { historical: true },
        );
        assert.deepEqual(
          primaryRecoveryArchiveOptions(
            { ...implicit, affectedManifestSha256: targetManifestSha256 },
            qualified,
            digest,
            immutable,
            bundle,
          ),
          { historical: false },
        );
      }
      if (qualified === qualification)
        assert.deepEqual(
          verifyReleaseAcceptance(
            Buffer.from(decisionBytes),
            decision.reviewSha256,
            affected,
            qualified.manifestSha256,
            "review",
            options,
          ),
          accepted,
        );
      assert.deepEqual(
        primaryRecoveryArchiveOptions(
          { ...recovery, operation: "promote" },
          qualified,
          digest,
          immutable,
          bundle,
        ),
        { historical: false },
      );
      assert.throws(() =>
        primaryRecoveryArchiveOptions(
          recovery,
          qualified,
          digest,
          {
            ...immutable,
            assets: [
              {
                ...immutable.assets[0],
                digest: `sha256:${hash("wrong archive qualification")}`,
              },
            ],
          },
          bundle,
        ),
      );
      const substituted = Buffer.from(qualificationBytes);
      substituted[0] = 0x5b;
      writeFileSync(qualificationPath, substituted);
      assert.throws(
        () =>
          primaryRecoveryArchiveOptions(
            recovery,
            qualified,
            digest,
            immutable,
            bundle,
          ),
        /Archived qualification differs from owner approval/u,
      );
    }

    const currentReview = structuredClone(accepted);
    delete currentReview.readiness.performanceAdmission;
    delete currentReview.readiness.performanceAdmissionSha256;
    const currentBytes = Buffer.from(JSON.stringify(currentReview));
    const currentDecision = { ...decision, reviewSha256: hash(currentBytes) };
    const renewedQualification = {
      ...qualification,
      decision: currentDecision,
    };
    const retainedOrigins = {
      ...origins,
      run: "13",
      decision: currentDecision,
      recovery: {
        run: "12",
        attempt: "1",
        originsSha256: hash(JSON.stringify(origins)),
      },
      records: [{ ...origins.records[0], state: "retained" }],
    };
    renewedQualification.originsSha256 = hash(JSON.stringify(retainedOrigins));
    const archived = retainedCoreHistoryFixture(
      retainedOrigins,
      renewedQualification.originsSha256,
      hash(JSON.stringify(origins)),
    );
    assert.deepEqual(
      verifyReleaseAcceptance(
        currentBytes,
        currentDecision.reviewSha256,
        affected,
        qualification.manifestSha256,
        "review",
      ),
      currentReview,
    );
    assert.deepEqual(
      verifyRetainedStagedReview(
        decisionBytes,
        retainedOrigins,
        renewedQualification,
        affected,
        archived,
      ),
      accepted,
    );
    assert.throws(
      () =>
        verifyRetainedStagedReview(
          decisionBytes,
          origins,
          qualification,
          affected,
        ),
      /requires a retained staging origin/u,
    );
    assert.throws(
      () =>
        verifyRetainedStagedReview(
          decisionBytes,
          { ...retainedOrigins, recovery: null },
          renewedQualification,
          affected,
        ),
      /Ordinary publication cannot admit mixed origins/u,
    );
    assert.throws(
      () =>
        verifyRetainedStagedReview(
          currentBytes,
          retainedOrigins,
          renewedQualification,
          affected,
          archived,
        ),
      /Owner decision digest differs/u,
    );
    const mismatchCandidate = { ...retainedOrigins, candidateRun: "123" };
    const mismatchDigest = hash(JSON.stringify(mismatchCandidate));
    assert.throws(
      () =>
        verifyRetainedStagedReview(
          decisionBytes,
          mismatchCandidate,
          {
            ...renewedQualification,
            candidate: { ...renewedQualification.candidate, run: "123" },
            originsSha256: mismatchDigest,
          },
          affected,
          {
            ...archived,
            publicationHistory: {
              ...archived.publicationHistory,
              originsSha256: mismatchDigest,
            },
          },
        ),
      { code: "ERR_ASSERTION" },
    );
    for (const [label, change] of [
      [
        "provider source",
        ({ stagingProvider }) => {
          stagingProvider.run.head_sha = "c".repeat(40);
        },
      ],
      [
        "prior origin digest",
        ({ publicationHistory }) => {
          publicationHistory.history[1].originsSha256 = hash("wrong prior map");
        },
      ],
      [
        "absent prior digest",
        ({ publicationHistory }) => {
          publicationHistory.history[1].originsSha256 = null;
        },
      ],
      [
        "prior attempt",
        ({ publicationHistory }) => {
          publicationHistory.history[1].jobs.jobs[0].run_attempt = 2;
        },
      ],
      [
        "no prior effect",
        ({ publicationHistory }) => {
          const prior = publicationHistory.history[1];
          prior.jobs = { total_count: 0, jobs: [] };
          prior.attempts[0].jobs = prior.jobs;
        },
      ],
    ]) {
      const damaged = structuredClone(archived);
      change(damaged);
      assert.throws(
        () =>
          verifyRetainedStagedReview(
            decisionBytes,
            retainedOrigins,
            renewedQualification,
            affected,
            damaged,
          ),
        { code: "ERR_ASSERTION" },
        label,
      );
    }
    assert(matchesRecoveryTarget(operation, corePackage, target));
    assert.equal(
      matchesRecoveryTarget(operation, corePackage, {
        ...target,
        qualified: affected,
      }),
      false,
    );
    assert.equal(
      matchesRecoveryTarget(operation, corePackage, {
        ...target,
        qualificationSha256: hash("another restoration qualification"),
      }),
      false,
    );
    await assert.rejects(
      authenticateStagingRecovery(
        entry,
        { ...operation, affectedManifestSha256: targetManifestSha256 },
        provider,
      ),
      /Bind the affected candidate separately/u,
    );
    await assert.rejects(
      authenticateStagingRecovery(
        entry,
        { ...operation, originalDecisionSha256: target.qualificationSha256 },
        provider,
      ),
      /Owner decision digest differs/u,
    );
    const wrongOrigin = retained(
      journalFor({ ...intent, origin: { ...intent.origin, run: "13" } }),
    );
    await assert.rejects(
      authenticateStagingRecovery(
        {
          ...entry,
          files: { ...files, "staging-journal/core.jsonl": wrongOrigin },
        },
        {
          ...operation,
          originalJournals: { [corePackage]: wrongOrigin.sha256 },
          originalJournalSha256: wrongOrigin.sha256,
        },
        provider,
      ),
      { code: "ERR_ASSERTION", actual: "13", expected: "12" },
    );
  }
  const companion = nativeReleasePackages["win32-x64"];
  await assert.rejects(
    authenticateStagingRecovery(
      entry,
      {
        ...operation,
        scope: { npm: [corePackage, companion] },
        originalJournals: {
          ...operation.originalJournals,
          [companion]: hash("unapproved companion"),
        },
      },
      provider,
    ),
  );
  assert.equal(successfulReadbacks, 1);
}

test("partial recovery attributes the original interrupted core-only request to its schema-3 decision", async (t) => {
  for (const version of ["4.0.0", "4.0.1"])
    await t.test(version, (subtest) =>
      assertOriginalPartialRecovery(version, subtest),
    );
});

test("one core pilot request needs its authenticated origin and an uncertain response cannot be replayed", (t) => {
  const root = consumer(t);
  const bytes = Buffer.from("Opaque fixture archive");
  const archive = {
    name: "core",
    package: corePackage,
    version: release.version,
    filename: "hadden-industries-markdown-quality-4.0.0.tgz",
    ...archiveDigests(bytes),
  };
  const candidate = { ...release, archives: [archive], schemaVersion: 2 };
  const manifest = Buffer.from(JSON.stringify(candidate));
  const sha256 = hash(manifest);
  const manifestPath = join(root, "release-manifest.json");
  const path = join(root, archive.filename);
  writeFileSync(manifestPath, manifest);
  writeFileSync(path, bytes);
  const review = {
    channel: "pilot",
    operationId: "fixture-one-core",
    reviewSha256: hash("approved fixture decision"),
  };
  const context = {
    head: "b".repeat(40),
    phase: "core-only",
    publicationRun: "12",
    publicationAttempt: "1",
    decision: review,
  };
  const approved = planPublicationOrigins({
    release: candidate,
    manifestSha: sha256,
    candidateRun: "1",
    context,
  });
  const origin = approved.records[0];
  let requests = 0;
  const stage = {
    archive,
    path,
    origin,
    channel: "pilot",
    decision: review,
    journalDirectory: join(root, "journal"),
    command(args) {
      assert.deepEqual(args.slice(0, 3), ["stage", "publish", path]);
      assert.ok(args.includes("--tag=pilot"));
      requests++;
      return JSON.stringify({
        [corePackage]: {
          name: corePackage,
          version: candidate.version,
          integrity: archive.integrity,
          stageId: "fixture-stage",
        },
      });
    },
  };
  const staged = stageReleaseArchive(stage);
  assert.equal(staged.stageId, "fixture-stage");
  const observed = [];
  assert.equal(
    checkStagedTarball(
      [manifestPath, sha256, "core", staged.stageId, "pilot", path],
      { report: (value) => observed.push(value) },
    ),
    1,
  );
  assert.match(observed[0].reason, /original acknowledged stage/u);
  assert.throws(() => stageReleaseArchive(stage), { code: "EEXIST" });
  assert.equal(requests, 1);

  const uncertain = {
    ...stage,
    journalDirectory: join(root, "ambiguous"),
    command() {
      throw new Error("fixture provider timeout");
    },
  };
  assert.throws(
    () => stageReleaseArchive(uncertain),
    /fixture provider timeout/u,
  );
  const journal = readFileSync(
    join(uncertain.journalDirectory, "core.jsonl"),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    journal.map(({ state }) => state),
    ["attempted", "outcome-unknown"],
  );
  const originsBytes = Buffer.from(JSON.stringify(approved));
  const previous = {
    manifestBytes: manifest,
    originsBytes,
    run: {
      id: 12,
      run_attempt: 1,
      repository: { full_name: repository },
      path: ".github/workflows/publish.yml",
      event: "workflow_dispatch",
      head_branch: "main",
      head_sha: context.head,
      status: "completed",
      conclusion: "failure",
    },
    jobs: {
      total_count: 1,
      jobs: [
        {
          name: "stage",
          run_id: 12,
          run_attempt: 1,
          head_sha: context.head,
          status: "completed",
          steps: [
            {
              name: "Stage core-only archive under reviewed channel",
              status: "completed",
              conclusion: "failure",
            },
          ],
        },
      ],
    },
  };
  const recovered = planPublicationOrigins({
    release: candidate,
    manifestSha: sha256,
    candidateRun: "1",
    previous,
    context: {
      ...context,
      publicationRun: "13",
      recoveryRun: "12",
      recoveryAttempt: "1",
      recoveryOriginsSha: hash(originsBytes),
      decision: {
        operationId: review.operationId,
        reviewSha256: review.reviewSha256,
      },
    },
  });
  assert.deepEqual(recovered.records, [{ ...origin, state: "retained" }]);
  assert.equal(recovered.decision.channel, "pilot");
  assert.throws(
    () =>
      planPublicationOrigins({
        release: candidate,
        manifestSha: sha256,
        candidateRun: "1",
        previous,
        context: {
          ...context,
          publicationRun: "13",
          recoveryRun: "12",
          recoveryAttempt: "1",
          recoveryOriginsSha: hash(originsBytes),
          decision: { ...review, channel: "latest" },
        },
      }),
    /Recorded release channel differs/u,
  );
});

test("protected core recovery retains an attributable public stage without repeating its unknown request", async (t) => {
  const root = consumer(t);
  const bytes = Buffer.from("fixture of the exact approved core");
  const artifact = {
    name: "core",
    package: corePackage,
    version: "4.0.0",
    filename: "hadden-industries-markdown-quality-4.0.0.tgz",
    ...archiveDigests(bytes),
  };
  const path = join(root, artifact.filename);
  writeFileSync(path, bytes);
  const candidate = {
    ...release,
    schemaVersion: 2,
    source: { ...release.source, clean: true },
    archives: [artifact],
  };
  const manifest = Buffer.from(JSON.stringify(candidate));
  const manifestSha = hash(manifest);
  const prior = review();
  prior.manifestSha256 = manifestSha;
  prior.readiness.artifact = {
    version: candidate.version,
    source,
    manifestSha256: manifestSha,
    coreSha256: artifact.sha256,
    coreIntegrity: artifact.integrity,
  };
  const admission = decodePairedReleaseFixture(
    prior.readiness.performanceAdmission,
  );
  admission.candidateManifestSha256 = manifestSha;
  prior.readiness.performanceAdmission = JSON.stringify(admission);
  prior.readiness.performanceAdmissionSha256 = hash(
    prior.readiness.performanceAdmission,
  );
  const earlierReview = Buffer.from(JSON.stringify(prior));
  const first = {
    repository,
    event: "workflow_dispatch",
    ref: "refs/heads/main",
    workflowRef: repository + "/.github/workflows/publish.yml@refs/heads/main",
    head: prior.controller,
    runId: "1",
    phase: "core-only",
    publicationRun: "12",
    publicationAttempt: "1",
    decision: {
      channel: prior.channel,
      operationId: prior.operationId,
      reviewSha256: hash(earlierReview),
    },
  };
  const original = planPublicationOrigins({
    release: candidate,
    manifestSha,
    candidateRun: "1",
    context: first,
  });
  const originsBytes = Buffer.from(JSON.stringify(original));
  let requests = 0;
  let intent;
  const journalPath = join(root, "uncertain", "core.jsonl");
  assert.throws(
    () =>
      stageReleaseArchive({
        archive: artifact,
        path,
        journalDirectory: join(root, "uncertain"),
        origin: original.records[0],
        channel: prior.channel,
        decision: first.decision,
        command() {
          intent = readFileSync(journalPath);
          requests++;
          throw new Error("fixture response lost");
        },
      }),
    /response lost/u,
  );
  const journal = readFileSync(journalPath);
  const file = (data) => ({
    sha256: hash(data),
    base64: data.toString("base64"),
  });
  const stage = {
    id: 45,
    runner_id: 7,
    started_at: "2026-10-01T00:00:00Z",
    completed_at: "2026-10-01T00:01:00Z",
    name: "stage",
    run_id: 12,
    run_attempt: 1,
    head_sha: first.head,
    status: "completed",
    conclusion: "failure",
    steps: [
      {
        name: stagingStepNames(
          {
            steps: [{ name: "Stage core-only archive under reviewed channel" }],
          },
          candidate.version,
        )[0],
        status: "completed",
        conclusion: "failure",
      },
    ],
  };
  const run = {
    id: 12,
    head_repository: { full_name: repository },
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
    head_sha: first.head,
    head_branch: "main",
    path: ".github/workflows/publish.yml",
    event: "workflow_dispatch",
    actor: { login: "maksymshostak" },
    repository: { full_name: repository },
    updated_at: new Date(Date.now() - 3_000).toISOString(),
  };
  const current = {
    ...prior,
    guards: {
      ...prior.guards,
      selectedLabels: { [corePackage]: candidate.version },
    },
    stageInventory: stageInventory(),
    retainedStage: {
      run: "12",
      attempt: "1",
      job: "45",
      journalSha256: hash(journal),
    },
  };
  for (const name of Object.keys(current.stageInventory.packages))
    if (name !== corePackage) delete current.stageInventory.packages[name];
  const next = {
    ...first,
    publicationRun: "13",
    recoveryRun: "12",
    recoveryAttempt: "1",
    recoveryOriginsSha: hash(originsBytes),
    decision: {
      ...first.decision,
      reviewSha256: hash(Buffer.from(JSON.stringify(current))),
    },
  };
  const map = planPublicationOrigins({
    release: candidate,
    manifestSha,
    candidateRun: "1",
    context: next,
    previous: {
      run,
      jobs: { total_count: 1, jobs: [stage] },
      manifestBytes: manifest,
      originsBytes,
    },
  });
  assert.equal(
    preparePublicationEnvironment(candidate, manifestSha, map, next).STAGE_CORE,
    "false",
  );
  const entry = {
    run,
    attempt: 1,
    job: stage,
    inventory: { total_count: 1, jobs: [stage] },
    files: {
      "frozen-release/release-manifest.json": file(manifest),
      "frozen-release/publication-origins.json": file(originsBytes),
      "provider/release-review.json": file(earlierReview),
      "staging-journal/core.jsonl": file(journal),
    },
  };
  const env = {
    GITHUB_WORKFLOW_REF: first.workflowRef,
    REVIEW_SHA: next.decision.reviewSha256,
  };
  let tags = { latest: "3.0.4", pilot: "4.0.0" };
  let archives = 0,
    proofs = 0;
  const inventoryFor = ({ run, inventory }) => ({ run, inventory });
  const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
  const priorRow = ({ run, inventory }, bytes, jobs = inventory) => ({
    run,
    jobs,
    attempts: [{ run, jobs: inventory }],
    manifestBytes: manifest,
    originsBytes: bytes,
  });
  const snapshotFor = (selected, writer, ...priorRows) => {
    const bytes = encode(selected);
    const { publicationHistory } = retainedCoreHistoryFixture(
      selected,
      hash(bytes),
      selected.recovery.originsSha256,
    );
    return structuredClone(
      publicationSnapshot(
        selected,
        [
          priorRow(writer, originsBytes),
          ...priorRows,
          publicationHistory.history[0],
        ],
        bytes,
      ),
    );
  };
  const provider = {
    gh: () => JSON.stringify({ id: 99 }),
    authenticatedCheckpoints: [],
    publicationHistory: snapshotFor(map, entry),
    collectHistory: async () => ({
      missing: [],
      writers: [entry],
      writerAttempts: [inventoryFor(entry)],
    }),
    verifyPublishedStage: (entry, context, options) =>
      authenticatePublishedCoreStage(entry, context, {
        ...options,
        tags: () => tags,
        publicBytes: async (target) => {
          assert.deepEqual(target, candidate);
          archives++;
        },
        publicProof: async (target, observedOrigin, members) => {
          assert.deepEqual(target, candidate);
          assert.deepEqual(observedOrigin, original);
          assert.deepEqual(members, [artifact]);
          proofs++;
          return { auditSha256: hash("actual fixture proof") };
        },
      }),
  };
  const result = await preflightStageHistory(
    candidate,
    manifestSha,
    map,
    current,
    env,
    provider,
  );
  assert.equal(result.stagingReconciliations[0].journalSha256, hash(journal));
  assert.equal(
    result.stagingReconciliations[0].kind,
    "original-core-stage-published",
  );
  assert.deepEqual([requests, archives, proofs], [1, 1, 1]);
  function acknowledgedWriter(id, subject = candidate, attempt = 1) {
    const [archive] = subject.archives;
    const subjectBytes = Buffer.from(JSON.stringify(subject));
    const reviewBytes =
      subject === candidate ? earlierReview : encode(ownerReview(subject));
    const decision = { ...first.decision, reviewSha256: hash(reviewBytes) };
    verifyReleaseAcceptance(
      reviewBytes,
      decision.reviewSha256,
      subject,
      hash(subjectBytes),
      "review",
      { historical: true },
    );
    const upload = planPublicationOrigins({
      release: subject,
      manifestSha: hash(subjectBytes),
      candidateRun: "1",
      context: {
        ...first,
        decision,
        publicationRun: String(id),
        publicationAttempt: String(attempt),
      },
    });
    const directory = join(root, "acknowledged-" + subject.version + "-" + id);
    stageReleaseArchive({
      archive,
      path,
      journalDirectory: directory,
      origin: upload.records[0],
      channel: prior.channel,
      decision,
      command: () =>
        JSON.stringify({
          [corePackage]: {
            name: corePackage,
            version: archive.version,
            integrity: archive.integrity,
            stageId: "fixture-stage-" + id,
          },
        }),
    });
    const job = {
      ...stage,
      id: id === 12 ? stage.id : 50,
      run_id: id,
      run_attempt: attempt,
      conclusion: "success",
      steps: [{ ...stage.steps[0], conclusion: "success" }],
    };
    return {
      ...entry,
      run: { ...run, id, run_attempt: attempt, conclusion: "success" },
      attempt,
      job,
      inventory: { total_count: 1, jobs: [job] },
      files: {
        "frozen-release/release-manifest.json": file(subjectBytes),
        "provider/release-review.json": file(reviewBytes),
        "frozen-release/publication-origins.json": file(
          Buffer.from(JSON.stringify(upload)),
        ),
        "staging-journal/core.jsonl": file(
          readFileSync(join(directory, "core.jsonl")),
        ),
      },
    };
  }
  function ownerReview(subject) {
    return writerReviewFixture(subject, hash(JSON.stringify(subject)), {
      controller: first.head,
      candidate: { run: first.runId, attempt: "1" },
      channel: first.decision.channel,
      operationId: first.decision.operationId,
    });
  }
  const acknowledged = acknowledgedWriter(12);
  await t.test(
    "planned core records cannot borrow a different original review",
    () => {
      assert.throws(
        () =>
          bindStagingReconciliation(
            Buffer.from(
              acknowledged.files["staging-journal/core.jsonl"].base64,
              "base64",
            ),
            artifact,
            original.records[0],
            { decision: map.decision, channel: map.decision.channel },
            earlierReview.toString("utf8"),
          ),
        /Planned stage must use the current review/u,
      );
    },
  );
  const journalKey = "staging-journal/core.jsonl";
  const approval = {
    ...current.retainedStage,
    journalSha256: acknowledged.files[journalKey].sha256,
  };
  const admitAcknowledged = (retainedStage, writers = [acknowledged]) => {
    const review = { ...current, retainedStage };
    if (retainedStage === undefined) delete review.retainedStage;
    const reviewSha256 = hash(JSON.stringify(review));
    const selected = { ...map, decision: { ...map.decision, reviewSha256 } };
    return preflightStageHistory(
      candidate,
      manifestSha,
      selected,
      review,
      { ...env, REVIEW_SHA: reviewSha256 },
      {
        ...provider,
        publicationHistory: snapshotFor(selected, acknowledged),
        collectHistory: async () => ({
          missing: [],
          writers,
          writerAttempts: writers.map(inventoryFor),
        }),
      },
    );
  };
  await t.test(
    "an acknowledged request retains its exact approval without public reconciliation",
    async () => {
      for (const supplied of [approval, undefined]) {
        const retained = await admitAcknowledged(supplied);
        assert.deepEqual(retained.stagingReconciliations, []);
      }
      assert.deepEqual([requests, archives, proofs], [1, 1, 1]);
    },
  );
  for (const [field, value] of Object.entries({
    journalSha256: hash(journal),
    job: "46",
  }))
    await t.test(
      "acknowledgement cannot bypass retained " + field,
      async () => {
        await assert.rejects(
          admitAcknowledged({ ...approval, [field]: value }),
          /exact original journal approval/u,
        );
      },
    );
  await t.test(
    "acknowledged outcome must match the original staging journal subject",
    async () => {
      const records = Buffer.from(
        acknowledged.files[journalKey].base64,
        "base64",
      )
        .toString()
        .trim()
        .split("\n");
      records[1] = JSON.stringify({
        ...JSON.parse(records[1]),
        sha256: hash("other"),
      });
      const altered = file(Buffer.from(records.join("\n") + "\n"));
      await assert.rejects(
        admitAcknowledged({ ...approval, journalSha256: altered.sha256 }, [
          {
            ...acknowledged,
            files: { ...acknowledged.files, [journalKey]: altered },
          },
        ]),
        /Staging journal sha256 mismatch/u,
      );
    },
  );
  const secondWriter = acknowledgedWriter(15);
  async function admissionReceipt(observed, manifestBytes, mapBytes) {
    const job = observed.inventory.jobs.find((job) => job.name === "admit");
    const artifact = {
      id: observed.run.id * 100 + 1,
      name: "publication-admission-1",
      admissionOnly: true,
      digest: "sha256:" + hash(mapBytes),
    };
    const { step, log } = stagedUpload(job, artifact);
    job.steps.push(step);
    return uploadReceipt(
      { ...observed, artifact },
      manifestBytes,
      mapBytes,
      async () => log,
    );
  }
  await t.test(
    "planned v5 recovery rechecks the admitted no-write history at preflight",
    async (t) => {
      const version = "5.0.0";
      const subject = {
        ...candidate,
        schemaVersion: 3,
        version,
        archives: [
          {
            ...artifact,
            version,
            filename: "hadden-industries-markdown-quality-5.0.0.tgz",
          },
        ],
      };
      const manifestBytes = Buffer.from(JSON.stringify(subject));
      const digest = hash(manifestBytes);
      const review = ownerReview(subject);
      const reviewBytes = encode(review);
      const decision = { ...first.decision, reviewSha256: hash(reviewBytes) };
      const params = {
        release: subject,
        manifestSha: digest,
        candidateRun: "1",
      };
      const initial = planPublicationOrigins({
        ...params,
        context: { ...first, decision },
      });
      const initialBytes = encode(initial);
      const admit = {
        ...publicationHistoryFixture(1).job(1, "success", "admit"),
        id: 1201,
        run_id: run.id,
        head_sha: run.head_sha,
        steps: [],
      };
      const predecessor = {
        run: { ...run, conclusion: "success" },
        inventory: { total_count: 1, jobs: [admit] },
      };
      const prewrite = {
        run: predecessor.run,
        attempts: [{ run: predecessor.run, jobs: predecessor.inventory }],
        jobs: { total_count: 0, jobs: [] },
        originsBytes: initialBytes,
        manifestBytes,
        uploadReceipt: await admissionReceipt(
          predecessor,
          manifestBytes,
          initialBytes,
        ),
      };
      const planned = planPublicationOrigins({
        ...params,
        context: { ...next, decision, recoveryOriginsSha: hash(initialBytes) },
        previous: { ...prewrite, jobs: predecessor.inventory, prewrite },
      });
      assert.equal(planned.records[0].state, "planned");
      const bytes = encode(planned);
      const { publicationHistory } = retainedCoreHistoryFixture(
        planned,
        hash(bytes),
        hash(initialBytes),
      );
      const admission = (...rows) => {
        const history = [...rows, publicationHistory.history[0]];
        verifyPublicationHistory(subject, planned, history);
        return JSON.parse(
          JSON.stringify(publicationSnapshot(planned, history, bytes)),
        );
      };
      const snapshot = admission(prewrite);
      const follow = (
        writerAttempts,
        writers = [],
        admitted = snapshot,
        selected = planned,
      ) =>
        preflightStageHistory(
          subject,
          digest,
          selected,
          review,
          {
            ...env,
            REVIEW_SHA: decision.reviewSha256,
            GITHUB_RUN_ID: selected.run,
            GITHUB_RUN_ATTEMPT: selected.attempt,
          },
          {
            ...provider,
            publicationHistory: admitted,
            collectHistory: async ({ selectedUploads }) => {
              assert.deepEqual(
                selectedUploads,
                admitted.history.flatMap((row) =>
                  row.uploadReceipt ? [row.uploadReceipt] : [],
                ),
              );
              return { missing: [], writerAttempts, writers };
            },
          },
        );
      const accepted = await follow([predecessor]);
      assert.deepEqual(accepted.stagingReconciliations, []);
      const mapName = "frozen-release/publication-origins.json";
      async function stageRow(writer, jobs = writer.inventory) {
        const member = (name) =>
          Buffer.from(writer.files[name].base64, "base64");
        const manifestBytes = member("frozen-release/release-manifest.json");
        const originsBytes = member(mapName);
        writer.artifact = {
          id: writer.run.id * 100 + 50 + writer.attempt,
          name: "publication-source-and-manifest-" + writer.attempt,
          digest:
            "sha256:" + hash(Buffer.concat([manifestBytes, originsBytes])),
        };
        writer.job.steps.push(stagedUpload(writer.job, writer.artifact).step);
        return {
          ...priorRow(writer, originsBytes, jobs),
          manifestBytes,
          journalBytes: writer.files[journalKey] && member(journalKey),
          uploadReceipt: await uploadReceipt(
            writer,
            manifestBytes,
            originsBytes,
            assert.fail,
          ),
        };
      }
      await t.test(
        "a skipped stage cannot also contain an attempted request",
        async () => {
          const writer = acknowledgedWriter(12, subject);
          const intent = Buffer.from(writer.files[journalKey].base64, "base64")
            .toString()
            .split("\n")[0];
          assert.equal(JSON.parse(intent).state, "attempted");
          assert.deepEqual(JSON.parse(intent).origin, initial.records[0]);
          delete writer.files[journalKey];
          writer.files[mapName] = file(initialBytes);
          writer.job.steps[0].conclusion = "skipped";
          writer.inventory = { total_count: 2, jobs: [admit, writer.job] };
          const admitted = admission(
            await stageRow(writer, { total_count: 0, jobs: [] }),
          );
          const replay = (observed) =>
            follow([inventoryFor(observed)], [observed], admitted);
          assert.deepEqual((await replay(writer)).stagingReconciliations, []);
          const changed = structuredClone(writer);
          changed.files[journalKey] = file(Buffer.from(intent + "\n"));
          await assert.rejects(replay(changed), /journal/iu);
        },
      );
      const unrelated = {
        ...subject,
        version: "5.0.1",
        archives: [
          {
            ...subject.archives[0],
            version: "5.0.1",
            filename: "hadden-industries-markdown-quality-5.0.1.tgz",
          },
        ],
      };
      function conflictingRequest(writer, expectedVersion) {
        const changed = structuredClone(writer);
        const records = Buffer.from(writer.files[journalKey].base64, "base64")
          .toString()
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.deepEqual(
          records.map((record) => record.state),
          ["attempted", "staged-awaiting-owner"],
        );
        for (const record of records) {
          assert.equal(record.version, expectedVersion);
          record.version = subject.version;
        }
        changed.files[journalKey] = file(
          Buffer.from(
            records.map((record) => JSON.stringify(record)).join("\n") + "\n",
          ),
        );
        return changed;
      }
      await t.test(
        "ordinary v5 preflight verifies other requests even without a recovery link",
        async (t) => {
          assert.equal(initial.recovery, null);
          const activeRun = { ...run, status: "in_progress", conclusion: null };
          const activeJobs = {
            total_count: 1,
            jobs: [
              {
                ...admit,
                status: "in_progress",
                conclusion: null,
                completed_at: null,
                steps: [],
              },
            ],
          };
          const history = [
            {
              run: activeRun,
              jobs: activeJobs,
              attempts: [{ run: activeRun, jobs: activeJobs }],
            },
          ];
          verifyPublicationHistory(subject, initial, history);
          const admitted = JSON.parse(
            JSON.stringify(publicationSnapshot(initial, history, initialBytes)),
          );
          const writer = acknowledgedWriter(18, unrelated);
          await stageRow(writer);
          const changed = conflictingRequest(writer, unrelated.version);
          for (const attempt of ["1", "2"])
            await t.test("attempt " + attempt, async () => {
              const selected = {
                ...initial,
                attempt,
                records: [{ ...initial.records[0], attempt }],
              };
              const prefix = attempt === "1" ? [] : [predecessor];
              const replay = (observed) =>
                follow(
                  [...prefix, inventoryFor(observed)],
                  [observed],
                  admitted,
                  selected,
                );
              assert.deepEqual(
                (await replay(writer)).stagingReconciliations,
                [],
              );
              await assert.rejects(replay(changed), /journal.*version/iu);
            });
        },
      );
      await t.test(
        "supplied legacy core journals must agree with their own release",
        async (t) => {
          const legacy = {
            ...candidate,
            version: "4.1.0",
            archives: [
              {
                ...artifact,
                version: "4.1.0",
                filename: "hadden-industries-markdown-quality-4.1.0.tgz",
              },
            ],
          };
          const writer = acknowledgedWriter(19, legacy);
          const historical = await stageRow(writer);
          const currentWriter = acknowledgedWriter(18, {
            ...subject,
            version: "5.1.0",
            archives: [
              {
                ...artifact,
                version: "5.1.0",
                filename: "hadden-industries-markdown-quality-5.1.0.tgz",
              },
            ],
          });
          const currentRow = await stageRow(currentWriter);
          const replay = (observed) =>
            follow([predecessor, inventoryFor(observed)], [observed]);
          assert.deepEqual((await replay(writer)).stagingReconciliations, []);
          await assert.rejects(
            replay(conflictingRequest(writer, legacy.version)),
            /journal.*version/iu,
          );
          for (const supplied of [false, true]) {
            const row = { ...historical };
            if (!supplied) delete row.uploadReceipt;
            const variant = supplied
              ? "with its verified receipt"
              : "without a historical receipt";
            await t.test("ZIP reuse " + variant, async () => {
              const prior = admission(prewrite, currentRow, row);
              const check = (observed) =>
                follow(
                  [
                    predecessor,
                    inventoryFor(currentWriter),
                    inventoryFor(observed),
                  ],
                  [currentWriter, observed],
                  prior,
                );
              assert.notEqual(currentWriter.artifact.id, writer.artifact.id);
              assert.notEqual(
                currentWriter.artifact.digest,
                writer.artifact.digest,
              );
              assert.deepEqual(
                (await check(writer)).stagingReconciliations,
                [],
              );
              const changed = structuredClone(writer);
              changed.artifact.digest = currentWriter.artifact.digest;
              await assert.rejects(check(changed), /artifact|ZIP|digest/iu);
            });
            await t.test("unrelated 4.1.0 writer " + variant, async () => {
              const prior = admission(prewrite, row);
              const result = await follow(
                [predecessor, inventoryFor(writer)],
                [writer],
                prior,
              );
              assert.deepEqual(result.stagingReconciliations, []);
            });
            await t.test("retained 4.1.0 writer " + variant, async () => {
              const approved = ownerReview(legacy);
              const context = {
                ...next,
                publicationRun: "20",
                recoveryRun: String(writer.run.id),
                recoveryOriginsSha: hash(row.originsBytes),
                decision: {
                  ...first.decision,
                  reviewSha256: hash(encode(approved)),
                },
              };
              const selected = planPublicationOrigins({
                release: legacy,
                manifestSha: hash(row.manifestBytes),
                candidateRun: approved.candidate.run,
                context,
                previous: row,
              });
              assert.equal(selected.records[0].state, "retained");
              const active = retainedCoreHistoryFixture(
                selected,
                hash(encode(selected)),
                hash(row.originsBytes),
              ).publicationHistory.history[0];
              const history = [row, active];
              verifyPublicationHistory(legacy, selected, history);
              const admitted = JSON.parse(
                JSON.stringify(
                  publicationSnapshot(selected, history, encode(selected)),
                ),
              );
              const result = await preflightStageHistory(
                legacy,
                selected.manifestSha,
                selected,
                approved,
                {
                  ...env,
                  REVIEW_SHA: context.decision.reviewSha256,
                  GITHUB_RUN_ID: selected.run,
                  GITHUB_RUN_ATTEMPT: selected.attempt,
                },
                {
                  ...provider,
                  publicationHistory: admitted,
                  collectHistory: async () => ({
                    missing: [],
                    writers: [writer],
                    writerAttempts: [inventoryFor(writer)],
                  }),
                },
              );
              assert.deepEqual(result.stagingReconciliations, []);
            });
          }
        },
      );
      await t.test(
        "independent refresh verifies an off-chain stage upload",
        async (t) => {
          const writer = acknowledgedWriter(16, unrelated);
          const admitted = admission(prewrite, await stageRow(writer));
          const replay = (observed) =>
            follow([predecessor, inventoryFor(observed)], [observed], admitted);
          assert.deepEqual((await replay(writer)).stagingReconciliations, []);
          for (const [field, change, rejection] of [
            [
              "artifact ID",
              (other) => other.artifact.id++,
              /Stage artifact differs/u,
            ],
            [
              "artifact digest",
              (other) => (other.artifact.digest = "sha256:" + hash("other")),
              /Upload artifact conflicts|Stage artifact differs/u,
            ],
            [
              "origin-map bytes",
              (other) => {
                const map = JSON.parse(
                  Buffer.from(other.files[mapName].base64, "base64"),
                );
                other.files[mapName] = file(encode(map));
              },
              /Predecessor upload changed/u,
            ],
          ])
            await t.test(field, async () => {
              const changed = structuredClone(writer);
              change(changed);
              await assert.rejects(replay(changed), rejection);
            });
        },
      );
      await t.test(
        "a different version can acquire its first receipt on an appended attempt",
        async () => {
          const empty = {
            run: { ...run, id: 17 },
            inventory: { total_count: 0, jobs: [] },
          };
          const admitted = admission(prewrite, {
            run: empty.run,
            jobs: empty.inventory,
            attempts: [{ run: empty.run, jobs: empty.inventory }],
          });
          const writer = acknowledgedWriter(17, unrelated, 2);
          const latest = await stageRow(writer);
          assert.equal(latest.uploadReceipt.attempt, "2");
          const replay = (observed) =>
            follow(
              [predecessor, empty, inventoryFor(observed)],
              [observed],
              admitted,
            );
          const result = await replay(writer);
          assert.deepEqual(result.stagingReconciliations, []);
          // Keep the entire 5.0.1 upload and execution fixed. Only the two
          // matching request records claim the release being recovered.
          await assert.rejects(
            replay(conflictingRequest(writer, unrelated.version)),
            /journal.*version/iu,
          );
        },
      );
      await t.test("the admitted predecessor cannot disappear", async () => {
        await assert.rejects(
          follow([]),
          /Previously observed publisher missing|Missing or ambiguous recovery/u,
        );
      });
      await t.test(
        "a new off-chain acknowledgement blocks the first request",
        async () => {
          const competing = acknowledgedWriter(15, subject);
          await assert.rejects(
            follow([predecessor, inventoryFor(competing)], [competing]),
            /Competing publication effect/u,
          );
        },
      );
    },
  );
  await t.test(
    "a retained writer cannot disappear from the refreshed inventory",
    async () => {
      const lost = structuredClone(secondWriter);
      lost.inventory = { total_count: 0, jobs: [] };
      await assert.rejects(
        admitAcknowledged(approval, [acknowledged, lost]),
        /writer inventory/u,
      );
    },
  );
  for (const outcome of ["acknowledged", "pending"])
    await t.test(
      "a refreshed off-chain " +
        outcome +
        " writer conflicts with the retained version",
      async () => {
        const other = structuredClone(secondWriter);
        if (outcome === "pending") {
          const attempted = Buffer.from(
            other.files[journalKey].base64,
            "base64",
          )
            .toString()
            .split("\n")[0];
          other.files[journalKey] = file(Buffer.from(attempted + "\n"));
          other.run.conclusion =
            other.job.conclusion =
            other.job.steps[0].conclusion =
              "failure";
        }
        await assert.rejects(
          admitAcknowledged(approval, [acknowledged, other]),
          /Competing publication effect/u,
        );
      },
    );
  await t.test(
    "preflight binds admission and skipped stages to their producing attempts",
    async (t) => {
      const review = { ...current, retainedStage: approval };
      const reviewSha256 = hash(JSON.stringify(review));
      const admitted = { ...map, decision: { ...map.decision, reviewSha256 } };
      const snapshot = snapshotFor(admitted, acknowledged);
      const { running } = retainedStageRerunFixture(
        retainedCoreHistoryFixture(
          admitted,
          snapshot.originsSha256,
          hash(originsBytes),
        ),
      );
      const [prior] = running.attempts;
      const skipped = {
        run: { ...prior.run, updated_at: run.updated_at },
        attempt: prior.run.run_attempt,
        inventory: prior.jobs,
        job: prior.jobs.jobs.find((job) => job.name === "stage"),
        files: {
          "frozen-release/release-manifest.json": file(manifest),
          "frozen-release/publication-origins.json": file(encode(admitted)),
          "provider/release-review.json": file(
            Buffer.from(JSON.stringify(review)),
          ),
        },
      };
      await t.test(
        "preflight binds a skipped stage's upload to its selected job, artifact and extracted bytes",
        async () => {
          const writer = structuredClone(skipped);
          writer.artifact = {
            id: 713,
            name: "publication-source-and-manifest-1",
            digest: "sha256:" + hash("skipped stage artifact"),
          };
          writer.job.steps.push(stagedUpload(writer.job, writer.artifact).step);
          const bytes = encode(admitted);
          const row = {
            ...priorRow(writer, bytes, { total_count: 0, jobs: [] }),
            uploadAttempt: admitted.attempt,
            uploadReceipt: await uploadReceipt(
              writer,
              manifest,
              bytes,
              assert.fail,
            ),
            manifestSha256: hash(manifest),
            originsSha256: hash(bytes),
          };
          assert.doesNotThrow(() =>
            verifyObservedUpload(row, [acknowledged, writer]),
          );
          assert.throws(
            () => verifyObservedUpload(row, [acknowledged]),
            /Missing or ambiguous predecessor stage upload/u,
          );
          assert.throws(
            () =>
              verifyObservedUpload(row, [{ ...writer, artifact: undefined }]),
            /Missing original stage artifact/u,
          );
          for (const change of [
            (other) => other.job.id++,
            (other) => (other.run.head_sha = "f".repeat(40)),
            (other) => other.artifact.id++,
            (other) =>
              (other.artifact.digest = "sha256:" + hash("substituted")),
            (other) =>
              (other.artifact.name = "publication-source-and-manifest-2"),
            (other) =>
              (other.files["frozen-release/publication-origins.json"] = file(
                encode({ ...admitted, attempt: "2" }),
              )),
            (other) =>
              (other.files["frozen-release/release-manifest.json"] = file(
                encode(candidate),
              )),
          ]) {
            const altered = structuredClone(writer);
            change(altered);
            assert.throws(
              () => verifyObservedUpload(row, [acknowledged, altered]),
              assert.AssertionError,
            );
          }
        },
      );
      const follow = (
        selected,
        publicationHistory,
        writer,
        observed = writer,
        later = [],
      ) =>
        preflightStageHistory(
          candidate,
          manifestSha,
          selected,
          review,
          {
            ...env,
            REVIEW_SHA: reviewSha256,
            GITHUB_RUN_ID: selected.run,
            GITHUB_RUN_ATTEMPT: selected.attempt,
          },
          {
            ...provider,
            publicationHistory,
            collectHistory: async () => ({
              missing: [],
              writers: writer ? [acknowledged, writer] : [acknowledged],
              writerAttempts: observed
                ? [inventoryFor(acknowledged), inventoryFor(observed), ...later]
                : [inventoryFor(acknowledged)],
            }),
          },
        );
      const initial = await follow(admitted, snapshot);
      assert.deepEqual(initial.stagingReconciliations, []);
      for (const [description, alter, rejection] of [
        ["omitted admission", (value) => value.history.pop(), /admission/iu],
        [
          "different admission attempt",
          (value) => (value.attempt = "2"),
          /admission attempt/iu,
        ],
        [
          "different admission map",
          (value) => (value.originsSha256 = hash("wrong")),
          /admission map/iu,
        ],
      ])
        await t.test(description, async () => {
          const changed = structuredClone(snapshot);
          alter(changed);
          await assert.rejects(follow(admitted, changed), rejection);
        });

      const rerun = { ...admitted, attempt: "2" };
      await t.test(
        "stage-only attempt three authenticates its full prefix and effective admission",
        async (t) => {
          const third = { ...admitted, attempt: "3" };
          const copied = {
            ...skipped.inventory.jobs.find((job) => job.name === "admit"),
            id: 1302,
            run_attempt: 2,
          };
          const replay = (...jobs) =>
            follow(third, snapshot, skipped, skipped, [
              {
                run: { ...skipped.run, run_attempt: 2 },
                inventory: { total_count: jobs.length, jobs },
              },
            ]);
          const inherited = await replay(copied);
          assert.deepEqual(inherited.stagingReconciliations, []);
          const fourth = { ...admitted, attempt: "4" };
          const copiedAgain = { ...copied, id: 1303, run_attempt: 3 };
          const fourthAttempt = (second) =>
            follow(
              fourth,
              snapshot,
              skipped,
              skipped,
              [second, copiedAgain].map((job) => ({
                run: { ...skipped.run, run_attempt: job.run_attempt },
                inventory: { total_count: 1, jobs: [job] },
              })),
            );
          assert.deepEqual(
            (await fourthAttempt(copied)).stagingReconciliations,
            [],
          );
          const fresh = {
            ...copied,
            runner_id: copied.runner_id + 1,
            started_at: "2026-11-01T00:02:00.000Z",
            completed_at: "2026-11-01T00:02:30.000Z",
          };
          for (const conclusion of ["success", "failure"])
            await t.test(
              "copying the first admission cannot undo an intervening " +
                conclusion,
              async () => {
                await assert.rejects(
                  fourthAttempt({ ...fresh, conclusion }),
                  /supersed|admission/iu,
                );
              },
            );
          await t.test(
            "completed attempt two cannot contain a running admission",
            async () => {
              await assert.rejects(
                replay({
                  ...copied,
                  status: "in_progress",
                  conclusion: null,
                  completed_at: null,
                }),
                /Previous job is unresolved/u,
              );
            },
          );
          await t.test(
            "completed attempt two cannot contain a queued stage",
            async () => {
              const pending = {
                ...skipped.job,
                id: 1303,
                run_attempt: 2,
                status: "queued",
                runner_id: 0,
                started_at: null,
                completed_at: null,
                conclusion: null,
                steps: [],
              };
              await assert.rejects(
                replay(copied, pending),
                /Previous job is unresolved/u,
              );
            },
          );
          await t.test(
            "a distinct successful admission supersedes the first snapshot",
            async () => {
              await assert.rejects(replay(fresh), /admission/iu);
            },
          );
        },
      );
      await t.test(
        "stage-only rerun retains the earlier skipped stage in its own run",
        async () => {
          const retained = await follow(rerun, snapshot, skipped);
          assert.deepEqual(retained.stagingReconciliations, []);
        },
      );
      await t.test("stage-only rerun rejects a substituted job", async () => {
        const changed = structuredClone(skipped);
        changed.job.id++;
        await assert.rejects(
          follow(rerun, snapshot, changed, skipped),
          /writer inventory/iu,
        );
      });
      await t.test(
        "stage-only rerun rejects a changed producing admission runner",
        async () => {
          const changed = structuredClone(skipped);
          changed.inventory.jobs.find((job) => job.name === "admit")
            .runner_id++;
          await assert.rejects(
            follow(rerun, snapshot, changed),
            /Admission runner changed/u,
          );
        },
      );
      await t.test("stage-only rerun rejects a possible write", async () => {
        const changed = structuredClone(skipped);
        changed.job.steps[0].conclusion = "failure";
        await assert.rejects(
          follow(rerun, snapshot, changed),
          /Missing original core request journal/u,
        );
        // A missing artifact cannot erase the request in the job inventory.
        await assert.rejects(
          follow(rerun, snapshot, undefined, changed),
          /Prior same-run stage attempted publication/u,
        );
      });

      await t.test(
        "admission and skipped-stage uploads have distinct identities but share the same frozen files",
        async (t) => {
          const writer = structuredClone(skipped);
          const bytes = encode(admitted);
          const receipt = await admissionReceipt(writer, manifest, bytes);
          writer.artifact = {
            id: 713,
            name: "publication-source-and-manifest-1",
            digest: "sha256:" + hash("distinct skipped-stage upload"),
          };
          writer.job.steps.push(stagedUpload(writer.job, writer.artifact).step);
          const chained = {
            ...admitted,
            run: "14",
            recovery: {
              run: admitted.run,
              attempt: admitted.attempt,
              originsSha256: snapshot.originsSha256,
            },
          };
          const selected = snapshotFor(chained, acknowledged, {
            ...priorRow(writer, bytes, { total_count: 0, jobs: [] }),
            uploadReceipt: receipt,
          });
          const retained = await follow(chained, selected, writer);
          assert.deepEqual(retained.stagingReconciliations, []);
          for (const [member, replacement] of [
            [
              "publication-origins.json",
              encode({
                ...admitted,
                decision: {
                  ...admitted.decision,
                  reviewSha256: hash("substituted"),
                },
              }),
            ],
            ["release-manifest.json", encode(candidate)],
          ])
            await t.test("substituted " + member, async () => {
              const changed = structuredClone(writer);
              changed.files["frozen-release/" + member] = file(replacement);
              await assert.rejects(
                follow(chained, selected, changed),
                /Predecessor upload changed/u,
              );
            });
        },
      );
      await t.test(
        "selected prewrite artifact must contain the admitted predecessor map",
        async () => {
          const chained = {
            ...admitted,
            run: "14",
            recovery: {
              run: admitted.run,
              attempt: admitted.attempt,
              originsSha256: snapshot.originsSha256,
            },
          };
          const nextSnapshot = snapshotFor(
            chained,
            acknowledged,
            priorRow(skipped, encode(admitted), { total_count: 0, jobs: [] }),
          );
          const retained = await follow(chained, nextSnapshot, skipped);
          assert.deepEqual(retained.stagingReconciliations, []);
          const changed = structuredClone(skipped);
          changed.files["frozen-release/publication-origins.json"] = file(
            encode({
              ...admitted,
              decision: {
                ...admitted.decision,
                reviewSha256: hash("substituted"),
              },
            }),
          );
          await assert.rejects(
            follow(chained, nextSnapshot, changed),
            /Predecessor upload changed/u,
          );
        },
      );
    },
  );
  await t.test(
    "preflight reconciles the original writer beyond the selected prewrite upload",
    async () => {
      const chained = {
        ...map,
        run: "14",
        recovery: {
          run: map.run,
          attempt: map.attempt,
          originsSha256: hash(encode(map)),
        },
      };
      const prewrite = {
        run: { ...run, id: 13 },
        inventory: { total_count: 0, jobs: [] },
      };
      const snapshot = snapshotFor(
        chained,
        entry,
        priorRow(prewrite, encode(map)),
      );
      const observed = {
        missing: [],
        writers: [entry],
        writerAttempts: [inventoryFor(entry), prewrite],
      };
      const follow = (review = current) =>
        preflightStageHistory(candidate, manifestSha, chained, review, env, {
          ...provider,
          publicationHistory: snapshot,
          collectHistory: async ({ retainedRuns }) => {
            assert.ok(
              retainedRuns.includes("12") && retainedRuns.includes("13"),
            );
            return observed;
          },
        });
      const continued = await follow();
      snapshot.history.push(structuredClone(snapshot.history[0]));
      await assert.rejects(follow(), /Duplicate publication snapshot/u);
      snapshot.history.pop();
      assert.equal(
        continued.stagingReconciliations[0].journalSha256,
        hash(journal),
      );
      snapshot.history[0].attempts[0].jobs.jobs[0].id++;
      await assert.rejects(follow(), assert.AssertionError);
      snapshot.history[0].attempts[0].jobs.jobs[0].id--;
      const otherReview = {
        ...current,
        candidate: { ...current.candidate, attempt: "2" },
      };
      await assert.rejects(
        follow(otherReview),
        /qualification attempt changed/u,
      );
      observed.writers = [
        {
          ...entry,
          files: {
            ...entry.files,
            [journalKey]: acknowledged.files[journalKey],
          },
        },
      ];
      await assert.rejects(
        follow(otherReview),
        /qualification attempt changed/u,
      );
      observed.writers = [entry];
      const later = { ...stage, run_id: 13, run_attempt: 2 };
      observed.writerAttempts.push({
        run: { ...run, id: 13, run_attempt: 2 },
        inventory: { total_count: 1, jobs: [later] },
      });
      await assert.rejects(follow(), assert.AssertionError);
      observed.writerAttempts.pop();
      snapshot.history[0].originsSha256 = hash("substituted");
      await assert.rejects(follow(), assert.AssertionError);
      assert.deepEqual([requests, archives, proofs], [1, 2, 2]);
    },
  );
  await assert.rejects(
    preflightStageHistory(
      candidate,
      manifestSha,
      map,
      {
        ...current,
        retainedStage: {
          ...current.retainedStage,
          journalSha256: "f".repeat(64),
        },
      },
      env,
      provider,
    ),
    /exact original journal approval/u,
  );
  tags = { latest: "3.0.4" };
  await assert.rejects(
    preflightStageHistory(candidate, manifestSha, map, current, env, provider),
    /not publicly visible/u,
  );
  assert.deepEqual([requests, archives, proofs], [1, 2, 2]);

  await t.test(
    "a flushed intent without an outcome needs the same protected retention proof",
    async () => {
      assert.equal(JSON.parse(intent).state, "attempted");
      const crashEntry = {
        ...entry,
        files: { ...entry.files, "staging-journal/core.jsonl": file(intent) },
      };
      const crashProvider = {
        ...provider,
        collectHistory: async () => ({
          missing: [],
          writers: [crashEntry],
          writerAttempts: [inventoryFor(crashEntry)],
        }),
      };
      const approve = (review) => {
        const reviewSha256 = hash(Buffer.from(JSON.stringify(review)));
        const selected = {
          ...map,
          decision: { ...map.decision, reviewSha256 },
        };
        return preflightStageHistory(
          candidate,
          manifestSha,
          selected,
          review,
          { ...env, REVIEW_SHA: reviewSha256 },
          {
            ...crashProvider,
            publicationHistory: snapshotFor(selected, crashEntry),
          },
        );
      };
      const withoutApproval = { ...current };
      delete withoutApproval.retainedStage;
      await assert.rejects(
        approve(withoutApproval),
        /exact original journal approval/u,
      );
      const approved = {
        ...current,
        retainedStage: {
          ...current.retainedStage,
          journalSha256: hash(intent),
        },
      };
      await assert.rejects(approve(approved), /not publicly visible/u);
      assert.deepEqual([requests, archives, proofs], [1, 2, 2]);
      tags = { latest: "3.0.4", pilot: "4.0.0" };
      const recovered = await approve(approved);
      assert.equal(
        recovered.stagingReconciliations[0].journalSha256,
        hash(intent),
      );
      assert.deepEqual([requests, archives, proofs], [1, 3, 3]);
    },
  );

  await t.test(
    "pinned rollback reauthenticates a latest stage after a lost response",
    async () => {
      const latestReview = {
        ...prior,
        channel: "latest",
        guards: {
          ...prior.guards,
          githubLatest: rollbackRelease.releaseId,
          selectedLabels: { [corePackage]: rollbackRelease.version },
        },
      };
      const reviewBytes = Buffer.from(JSON.stringify(latestReview));
      const latestContext = {
        ...first,
        decision: {
          ...first.decision,
          channel: "latest",
          reviewSha256: hash(reviewBytes),
        },
      };
      const latestOrigins = planPublicationOrigins({
        release: candidate,
        manifestSha,
        candidateRun: "1",
        context: latestContext,
      });
      const directory = join(root, "uncertain-latest");
      let stageRequests = 0;
      assert.throws(
        () =>
          stageReleaseArchive({
            archive: artifact,
            path,
            journalDirectory: directory,
            origin: latestOrigins.records[0],
            channel: "latest",
            decision: latestContext.decision,
            command() {
              stageRequests++;
              throw new Error("fixture response lost");
            },
          }),
        /response lost/u,
      );
      const journalBytes = readFileSync(join(directory, "core.jsonl"));
      const priorStage = {
        ...entry,
        files: {
          ...entry.files,
          "provider/release-review.json": file(reviewBytes),
          "frozen-release/publication-origins.json": file(
            Buffer.from(JSON.stringify(latestOrigins)),
          ),
          "staging-journal/core.jsonl": file(journalBytes),
        },
      };
      const operation = {
        ...rollbackRelease,
        operation: "restore",
        operationId: "fixture-pinned-restore",
        source,
        controller: first.head,
        manifestSha256: hash("fixture native manifest"),
        label: "latest",
        githubNoop: true,
        priorGithubLatest: rollbackRelease.releaseId,
        targetGithubLatest: rollbackRelease.releaseId,
        priorPrerelease: false,
        targetPrerelease: false,
        scope: {
          npm: [corePackage, ...Object.values(nativeReleasePackages)],
          github: true,
        },
        priors: { [corePackage]: candidate.version },
        targets: { [corePackage]: rollbackRelease.version },
      };
      let alias = candidate.version;
      const observed = [];
      const admit = (writers = [priorStage], approval = operation) =>
        admitPriorReleaseEffects(approval, {
          env: {
            GITHUB_WORKFLOW_REF:
              repository +
              "/.github/workflows/promote-release.yml@refs/heads/main",
          },
          authenticatedCheckpoints: [],
          collectHistory: async () => ({ missing: [], writers }),
          verifyRollbackStage: (writer, decision, options) =>
            authenticatePinnedRollbackStage(writer, decision, {
              ...options,
              gh: ([command, url]) => {
                assert.equal(command, "api");
                const route = url.replace(`repos/${repository}/`, "");
                if (route === "git/ref/tags/v4.0.0")
                  return JSON.stringify({ object: { sha: "b".repeat(40) } });
                if (route === `git/tags/${"b".repeat(40)}`) return "{}";
                if (route === "releases/tags/v4.0.0")
                  throw Object.assign(new Error("No archive yet"), {
                    httpStatus: 404,
                  });
                assert.equal(route, "releases/latest");
                return JSON.stringify({ id: rollbackRelease.releaseId });
              },
              verifyTag: (_ref, _tag, manifest) => {
                assert.deepEqual(manifest, candidate);
                observed.push("tag");
              },
              tags: (name) => {
                assert.equal(name, corePackage);
                return { latest: alias };
              },
              publicBytes: async (manifest) => {
                assert.deepEqual(manifest, candidate);
                observed.push("bytes");
              },
              publicProof: async (manifest, origins, members) => {
                assert.deepEqual(manifest, candidate);
                assert.deepEqual(origins, latestOrigins);
                assert.deepEqual(members, [artifact]);
                observed.push("provenance");
                return { auditSha256: hash("fixture npm proof") };
              },
            }),
        });
      const result = await admit();
      assert.equal(
        result.stagingReconciliations[0].journalSha256,
        hash(journalBytes),
      );
      assert.equal(result.stagingReconciliations[0].channel, "latest");
      assert.deepEqual(observed, ["tag", "bytes", "provenance"]);
      const missing = structuredClone(priorStage);
      delete missing.files["frozen-release/publication-origins.json"];
      await assert.rejects(
        admit([missing]),
        /Missing original stage evidence for frozen-release\/publication-origins\.json/u,
      );
      await assert.rejects(
        admit([priorStage], { ...operation, githubNoop: false }),
        /A current unknown stage requires its exact public reconciliation/u,
      );
      await assert.rejects(
        admit([
          priorStage,
          { ...priorStage, job: { ...priorStage.job, id: 46 } },
        ]),
        /Multiple uncertain staging requests block pinned cutover rollback/u,
      );
      alias = rollbackRelease.version;
      await assert.rejects(admit(), /not publicly visible/u);
      assert.equal(stageRequests, 1);

      const restoreBytes = Buffer.from(JSON.stringify(operation));
      const repoIdentity = { id: 21, full_name: repository };
      const restoreRun = {
        ...run,
        id: 21,
        path: ".github/workflows/promote-release.yml",
        conclusion: "success",
        repository: repoIdentity,
        head_repository: repoIdentity,
      };
      const npmContext = {
        repository,
        controller: operation.controller,
        source: operation.source,
        workflow: restoreRun.path,
        run: String(restoreRun.id),
        attempt: "2",
        job: "npm",
        manifestSha256: operation.manifestSha256,
        decisionSha256: hash(restoreBytes),
        operationId: operation.operationId,
      };
      const npm = createEffectJournal(join(root, "pinned-restore"), npmContext);
      npm.write(
        {
          provider: "npm",
          subject: corePackage,
          operation: "set-label",
          step: "npm/" + corePackage,
          prior: candidate.version,
          target: operation.version,
        },
        () => "offline restore acknowledgement",
      );
      const receipt = (
        id,
        name,
        files,
        { producer = restoreRun, attempt = 1 } = {},
      ) => ({
        run: { ...producer, run_attempt: attempt },
        attempt,
        job: {
          id,
          name,
          status: "completed",
          conclusion: "success",
          run_id: producer.id,
          run_attempt: attempt,
          head_sha: producer.head_sha,
        },
        artifact: { id: id + 100 },
        files,
      });
      const flow = {
        operation,
        decisionSha256: npmContext.decisionSha256,
      };
      const admission = {
        ...flow,
        schemaVersion: 1,
        qualificationSha256: rollbackRelease.qualificationSha256,
        context: { ...npmContext, job: "admit", attempt: "1" },
        history: { stagingReconciliations: result.stagingReconciliations },
      };
      const completion = {
        ...flow,
        status: "complete",
        operationId: operation.operationId,
        originalAdmission: {
          context: admission.context,
          jobId: 51,
          artifactId: 151,
          sha256: hash(Buffer.from(JSON.stringify(admission))),
        },
        originalWriters: { npm: npmContext, github: null },
      };
      const follow = (observedAdmission, completionRecord, reader) =>
        admit(
          [
            priorStage,
            receipt(51, "admit", {
              "admission.json": file(
                Buffer.from(JSON.stringify(observedAdmission)),
              ),
            }),
            receipt(
              52,
              "npm",
              {
                "operation.json": file(restoreBytes),
                "effects.jsonl": file(readFileSync(npm.path)),
              },
              { attempt: 2 },
            ),
            receipt(
              53,
              "Read-only release completion",
              {
                "completion.json": file(
                  Buffer.from(JSON.stringify(completionRecord)),
                ),
              },
              reader,
            ),
          ],
          {
            operation: "promote",
            operationId: "future-promotion",
            version: "4.1.0",
          },
        );
      const liveChecks = observed.length;
      for (const reader of [
        { producer: { ...restoreRun, id: 22 } },
        { attempt: 3 },
      ])
        assert.deepEqual(
          (await follow(admission, completion, reader)).stagingReconciliations,
          [],
        );
      const changed = structuredClone(admission);
      changed.history.stagingReconciliations[0].journalSha256 = hash(
        "different stage journal",
      );
      await assert.rejects(
        follow(changed, completion),
        /exact public reconciliation/u,
      );
      await assert.rejects(
        follow(admission, {
          ...completion,
          originalAdmission: {
            ...completion.originalAdmission,
            artifactId: 152,
          },
        }),
        /exact public reconciliation/u,
      );
      await assert.rejects(
        follow(admission, {
          ...completion,
          originalWriters: {
            npm: { ...npmContext, attempt: "3" },
            github: null,
          },
        }),
        /Completion is missing its exact original writer/u,
      );
      const otherDecision = hash("different decision");
      await assert.rejects(
        follow(admission, { ...completion, decisionSha256: otherDecision }),
        {
          code: "ERR_ASSERTION",
          actual: admission.decisionSha256,
          expected: otherDecision,
        },
      );
      assert.equal(observed.length, liveChecks);

      const lost = createEffectJournal(
        join(root, "lost-pinned-restore"),
        npmContext,
      );
      assert.throws(
        () =>
          lost.write(
            {
              provider: "npm",
              subject: corePackage,
              operation: "set-label",
              step: "npm/" + corePackage,
              prior: candidate.version,
              target: operation.version,
              originalAdmission: completion.originalAdmission,
            },
            () => {
              throw new Error("fixture restore response lost");
            },
          ),
        /response lost/u,
      );
      const lostBytes = readFileSync(lost.path);
      const [effect] = verifyEffectJournal(lostBytes, npmContext);
      const readers = [
        receipt(51, "admit", {
          "admission.json": file(Buffer.from(JSON.stringify(admission))),
        }),
        receipt(
          52,
          "npm",
          {
            "operation.json": file(restoreBytes),
            "effects.jsonl": file(lostBytes),
          },
          { attempt: 2 },
        ),
      ];
      const terminal = {
        kind: "release-effect-observation",
        readerController: restoreRun.head_sha,
        originalContext: npmContext,
        originalArtifactId: 152,
        journalSha256: hash(lostBytes),
        sequence: effect.sequence,
        effect,
        originalAdmission: effect.originalAdmission,
        observedState: "target-visible",
        wholeOperationComplete: true,
        completion: { status: "complete" },
      };
      const settledBy = (record) =>
        completedStagingRecovery(priorStage, hash(journalBytes), [
          ...readers,
          receipt(
            54,
            "reconcile",
            {
              "provider-observation.json": file(
                Buffer.from(JSON.stringify(record)),
              ),
            },
            { producer: { ...restoreRun, id: 23 } },
          ),
        ]);
      assert.equal(settledBy(terminal), true);
      assert.equal(
        settledBy({ ...terminal, originalAdmission: undefined }),
        false,
      );
      assert.equal(
        settledBy({ ...terminal, wholeOperationComplete: false }),
        false,
      );
      assert.equal(
        settledBy({
          ...terminal,
          journalSha256: hash("different restore journal"),
        }),
        false,
      );
    },
  );

  const qualified = {
    version: candidate.version,
    manifestSha256: manifestSha,
    origins: map.records,
    channel: prior.channel,
    decision: map.decision,
    archives: [artifact],
    publication: { run: "28" },
    evidence: { "stage-core.jsonl": hash(journal) },
    reports: {
      "registry-windows.json": {
        qualification: "public registry",
        sha256: hash("Windows registry original"),
      },
      "registry-linux.json": {
        qualification: "public registry",
        sha256: hash("Ubuntu registry original"),
      },
    },
  };
  const settled = bindStagingReconciliation(
    journal,
    artifact,
    qualified.origins[0],
    qualified,
    earlierReview.toString("utf8"),
  );
  for (const state of [undefined, "unknown"]) {
    const changed = { ...qualified.origins[0], state };
    if (state === undefined) delete changed.state;
    assert.throws(
      () =>
        bindStagingReconciliation(
          journal,
          artifact,
          changed,
          qualified,
          earlierReview.toString("utf8"),
        ),
      /Invalid staging origin state/u,
    );
  }
  qualified.evidence["stage-core-reconciliation.json"] = hash(
    Buffer.from(JSON.stringify(settled, null, 2) + "\n"),
  );
  const archiveOp = {
    operation: "archive",
    version: candidate.version,
    manifestSha256: manifestSha,
    operationId: current.operationId,
  };
  const archiveEnv = {
    ...env,
    OPERATION_SHA: env.REVIEW_SHA,
    GITHUB_WORKFLOW_REF:
      repository + "/.github/workflows/github-release.yml@refs/heads/main",
  };
  await admitPriorReleaseEffects(archiveOp, {
    ...provider,
    env: archiveEnv,
    stageQualification: qualified,
  });
  await assert.rejects(
    admitPriorReleaseEffects(archiveOp, { ...provider, env: archiveEnv }),
    /exact public reconciliation/u,
  );
  assert.equal(requests, 1);
});
