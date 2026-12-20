// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { writerReviewFixture } from "./release-fixture.js";
import { authenticatePublicationAttempts } from "../scripts/publication-attempts.js";
import { uploadReceipt } from "../scripts/publication-artifact.js";
import {
  collectionInputs,
  readPublicationHistory,
  publicationSnapshot,
  publicationSummary,
  retainedUploads,
  verifyAcquiredInventory,
  verifyPublicationHistory,
} from "../scripts/publication-history.js";
import { collectRetainedRunIds } from "../scripts/publication-history-verifier.js";
import { hash } from "../scripts/release-bytes.js";
import { corePackage, releaseMembers } from "../scripts/release-identity.js";
import { writerWorkflowIds } from "../scripts/release-writer-inventory.js";
import { stagingSteps } from "../scripts/publication-steps.js";
import { verifyRetainedStageHistory } from "../scripts/release-staging-evidence.js";
import {
  retainedCoreHistoryFixture,
  retainedStageRerunFixture,
  stagedUpload,
} from "./publication-history-fixture.js";

const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const inventory = (...jobs) => ({ total_count: jobs.length, jobs });
const release = {
  schemaVersion: 3,
  version: "5.0.0",
  source: { head: "a".repeat(40), clean: true },
  archives: [
    {
      name: "core",
      version: "5.0.0",
      package: corePackage,
      sha256: hash("core"),
      integrity: "sha512-" + Buffer.alloc(64, 4).toString("base64"),
    },
  ],
};
const manifestBytes = encode(release);
const manifestSha = hash(manifestBytes);
const controller = "b".repeat(40);
const ownerReview = writerReviewFixture(release, manifestSha, {
  controller,
  candidate: { run: "11", attempt: "1" },
  operationId: "parity",
  channel: "pilot",
});
const decision = {
  channel: "pilot",
  operationId: "parity",
  reviewSha256: hash(encode(ownerReview)),
};
const original = {
  schemaVersion: 2,
  version: release.version,
  artifactSource: release.source.head,
  manifestSha,
  candidateRun: "11",
  controlSource: controller,
  run: "12",
  attempt: "1",
  recovery: null,
  decision,
  records: [
    {
      package: corePackage,
      source: controller,
      run: "12",
      attempt: "1",
      state: "planned",
      reviewSha256: decision.reviewSha256,
    },
  ],
};

function continuation(run, prior, controlSource = controller) {
  return {
    ...original,
    run,
    controlSource,
    recovery: {
      run: prior.run,
      attempt: prior.attempt,
      originsSha256: hash(encode(prior)),
    },
    records: [{ ...original.records[0], state: "retained" }],
  };
}

function fixture(map) {
  return retainedCoreHistoryFixture(
    map,
    hash(encode(map)),
    map.recovery.originsSha256,
  );
}

function attachStageReceipt(row, job) {
  const artifact = {
    name: "publication-source-and-manifest-" + job.run_attempt,
    id: job.run_id * 100 + 50 + job.run_attempt,
    digest:
      "sha256:" + hash(Buffer.concat([row.manifestBytes, row.originsBytes])),
  };
  job.steps.push(stagedUpload(job, artifact).step);
  row.uploadReceipt = {
    ...artifact,
    job: job.id,
    run: String(job.run_id),
    attempt: String(job.run_attempt),
    source: job.head_sha,
    manifestSha256: hash(row.manifestBytes),
    originsSha256: hash(row.originsBytes),
  };
}

function predecessor(map, kind, retry) {
  const { run, attempts, jobs } = fixture({
    ...map,
    // The fixture's unused prior row requires a placeholder for a root run.
    recovery: map.recovery ?? { run: "11", attempt: "1", originsSha256: null },
    attempt: "1",
  }).stagingProvider;
  const [admit, stage] = jobs.jobs;
  const artifact = (attempt) => ({
    name: "publication-admission-" + attempt,
    id: Number(map.run) * 100 + Number(attempt),
    digest: "sha256:" + hash(encode({ ...map, attempt: String(attempt) })),
  });
  const upload = (job) => stagedUpload(job, artifact(job.run_attempt)).step;
  admit.steps.push(upload(admit));
  if (kind === "prewrite") attempts[0].jobs = inventory(admit);
  if (retry) {
    const later = { ...run, run_attempt: 2 };
    const repeated = { ...admit, id: admit.id + 100, run_attempt: 2 };
    if (["fresh", "unstarted", "cancelled", "poisoned"].includes(retry)) {
      repeated.runner_id++;
      repeated.started_at = "2026-11-01T00:02:00.000Z";
      repeated.completed_at = "2026-11-01T00:02:30.000Z";
      repeated.steps = [upload(repeated)];
    }
    if (retry === "poisoned") admit.conclusion = "skipped";
    if (retry === "unstarted" || retry === "cancelled") {
      const conclusion = retry === "cancelled" ? "cancelled" : "failure";
      attempts[0].run.conclusion = conclusion;
      Object.assign(admit, {
        runner_id: 0,
        started_at: null,
        completed_at: null,
        conclusion,
        steps: [],
      });
    }
    attempts.push({
      run: later,
      jobs: retry === "empty" ? inventory() : inventory(repeated),
    });
  }
  if (kind === "skipped") {
    stage.conclusion = "skipped";
    stage.steps = [];
  }
  if (kind === "writing") stage.steps[0].conclusion = "success";
  const selected = attempts[Number(map.attempt) - 1]?.jobs.jobs.find(
    (job) => job.name === "admit",
  );
  return {
    uploadReceipt: {
      ...artifact(map.attempt),
      job: selected?.id,
      run: map.run,
      attempt: map.attempt,
      source: map.controlSource,
      manifestSha256: manifestSha,
      originsSha256: hash(encode(map)),
    },
    run: attempts.at(-1).run,
    attempts,
    jobs: kind === "writing" ? inventory(stage) : inventory(),
    manifestBytes,
    originsBytes: encode(map),
  };
}

test("the selected admission receipt binds the real finalized upload and extracted map", async () => {
  const map = continuation("13", original, controller);
  const row = predecessor(map, "prewrite");
  const { id, digest, name } = row.uploadReceipt;
  const artifact = { id, digest, name, admissionOnly: true };
  const inventory = row.attempts[0].jobs;
  const { log } = stagedUpload(inventory.jobs[0], artifact);
  const read = async () => log;
  const originalUpload = { artifact, run: row.run, inventory };
  assert.deepEqual(
    await uploadReceipt(originalUpload, manifestBytes, encode(map), read),
    row.uploadReceipt,
  );
  await assert.rejects(
    uploadReceipt(
      { ...originalUpload, artifact: { ...artifact, id: id + 1 } },
      manifestBytes,
      encode(map),
      read,
    ),
  );
});

test("refreshed history preserves the acquired upload execution", () => {
  const map = continuation("13", original, controller);
  const prior = predecessor(map, "prewrite");
  const acquired = structuredClone(prior.attempts[0].jobs);
  const selected = { run: map.run, attempt: map.attempt };
  acquired.jobs[0].html_url = "https://example.test/updated";
  verifyAcquiredInventory(prior, selected, acquired);
  acquired.jobs[0].id++;
  assert.throws(
    () => verifyAcquiredInventory(prior, selected, acquired),
    /execution changed/u,
  );
  assert.throws(
    () => verifyAcquiredInventory(prior, selected, inventory()),
    /execution changed/u,
  );
});

function graph({
  middle,
  retry,
  twoHops,
  changedController,
  rerun,
  secondAdmission,
  planned,
  ordinary,
  intervening,
  fault,
  otherVersion,
}) {
  const source = changedController ? "c".repeat(40) : controller;
  const second = continuation("13", original, source);
  const freshStage = fault === "fresh stage";
  if (freshStage) {
    second.records[0].attempt = "2";
    second.recovery.attempt = "2";
  }
  // Keep the authenticated 12/1 execution independent of the upload claims.
  const [, prior] = fixture(second).publicationHistory.history;
  const writer = {
    run: prior.run,
    attempts: prior.attempts,
    jobs: prior.jobs,
    manifestBytes,
    originsBytes: encode(original),
  };
  if (freshStage) {
    writer.originsBytes = encode({
      ...original,
      attempt: "2",
      records: [{ ...original.records[0], attempt: "2" }],
    });
    const first = writer.attempts[0];
    first.run.conclusion = "failure";
    first.jobs = inventory({
      ...writer.jobs.jobs[0],
      id: 100,
      run_attempt: 1,
      runner_id: 0,
      started_at: null,
      completed_at: null,
      conclusion: "failure",
      steps: [],
    });
  }
  if (fault === "writer upload attempt")
    writer.originsBytes = encode({ ...original, attempt: "2" });
  if (fault === "null origin") writer.originsBytes = encode(null);
  if (fault === "channel" || fault === "operationId") {
    const changed = structuredClone(original);
    changed.decision[fault] = fault === "channel" ? "latest" : "different";
    writer.originsBytes = encode(changed);
  }
  if (fault === "wrong review") {
    const changed = structuredClone(original);
    changed.decision.reviewSha256 = changed.records[0].reviewSha256 =
      hash("wrong review");
    writer.originsBytes = encode(changed);
  }
  attachStageReceipt(writer, writer.jobs.jobs[0]);
  second.recovery.originsSha256 = hash(writer.originsBytes);
  if (fault === "linked attempt") second.recovery.attempt = "2";
  if (fault === "linked digest")
    second.recovery.originsSha256 = hash("different writer map");
  if (fault === "cycle") second.recovery.run = "14";
  if (retry) second.attempt = "2";
  // Pin the actual predecessor bytes, even when its own link is wrong.
  let map = middle ? continuation("14", second, source) : second;
  if (planned) map.records = [{ ...original.records[0], run: map.run }];
  const third = twoHops ? map : null;
  if (third) map = continuation("15", third, source);
  if (fault === "empty upload attempt") map.recovery.attempt = "2";
  if (secondAdmission) map.attempt = "2";
  const evidence = fixture(map);
  if (ordinary) map.recovery = null;
  const admissionMap = map;
  if (planned && !rerun)
    evidence.stagingProvider.jobs.jobs[1].steps[0].conclusion = "success";
  const { publicationHistory } = evidence;
  const [admission] = publicationHistory.history;
  if (secondAdmission) {
    const failed = {
      ...evidence.stagingProvider.jobs.jobs[0],
      id: 100,
      run_attempt: 1,
      conclusion: "failure",
      started_at: "2026-11-01T00:01:00.000Z",
      completed_at: "2026-11-01T00:01:30.000Z",
    };
    for (const entry of [admission, evidence.stagingProvider]) {
      entry.attempts[0].run.conclusion = "failure";
      entry.attempts[0].jobs = inventory(structuredClone(failed));
    }
  }
  if (fault === "missing map") delete writer.originsBytes;
  if (fault === "two attempts") {
    const [first] = writer.jobs.jobs;
    const secondEffect = {
      ...first,
      run_attempt: 2,
      id: first.id + 100,
      runner_id: first.runner_id + 1,
    };
    writer.attempts[1].jobs = inventory(secondEffect);
    writer.jobs = inventory(first, secondEffect);
  }
  if (fault === "failed admission") {
    Object.assign(admission.jobs.jobs[0], {
      status: "completed",
      conclusion: "failure",
      completed_at: evidence.stagingProvider.jobs.jobs[0].completed_at,
    });
  }
  if (fault === "completed request") {
    const stage = structuredClone(evidence.stagingProvider.jobs.jobs[1]);
    stage.steps[0].conclusion = "success";
    admission.jobs = admission.attempts[0].jobs = inventory(
      admission.jobs.jobs[0],
      stage,
    );
  }
  const earlier = planned
    ? [predecessor(original, "prewrite")]
    : middle
      ? [predecessor(second, middle, retry), writer]
      : [writer];
  if (ordinary) earlier.length = 0;
  if (fault === "missing prior receipt") delete earlier[0].uploadReceipt;
  if (fault === "wrong prior receipt")
    earlier[0].uploadReceipt.originsSha256 = hash("another map");
  if (fault === "wrong active admission") admission.jobs.jobs[0].runner_id++;
  if (fault === "missing link") earlier.shift();
  if (third) earlier.unshift(predecessor(third, "skipped"));
  if (fault === "duplicate writer receipt")
    earlier[0].uploadReceipt.id = writer.uploadReceipt.id;
  if (fault === "duplicate receipt")
    earlier[0].uploadReceipt.id = earlier[1].uploadReceipt.id;
  if (fault === "skipped uploader" || fault === "unallocated uploader") {
    const job = earlier[0].attempts[0].jobs.jobs[0];
    if (fault === "skipped uploader") job.conclusion = "skipped";
    else
      Object.assign(job, {
        runner_id: 0,
        started_at: null,
        completed_at: null,
        conclusion: "failure",
      });
  }
  if (fault === "summary") admission.jobs = inventory();
  if (fault === "unresolved") {
    const pending = structuredClone(writer.jobs.jobs[0]);
    Object.assign(pending, { run_attempt: 2, status: "in_progress", id: 401 });
    writer.attempts[1].jobs = inventory(pending);
  }
  if (fault === "active" || fault === "other manifest" || otherVersion) {
    const other = fixture(continuation("16", { ...original, run: "15" }))
      .publicationHistory.history[1];
    if (fault === "active") other.run.status = "in_progress";
    if (fault === "branch") {
      other.run.head_branch = "topic";
      for (const row of other.attempts) row.run.head_branch = "topic";
    }
    if (fault === "multiple") {
      const [first] = other.jobs.jobs;
      const secondEffect = {
        ...first,
        run_attempt: 2,
        id: first.id + 100,
        runner_id: first.runner_id + 1,
      };
      other.attempts[1].jobs = inventory(secondEffect);
      other.jobs = inventory(first, secondEffect);
    }
    const version = otherVersion ?? release.version;
    const archive = { ...release.archives[0], version };
    if (fault === "missing integrity") delete archive.integrity;
    if (fault === "missing digest") delete archive.sha256;
    if (fault === "empty digest") archive.sha256 = "";
    if (fault === "wrong SRI")
      archive.integrity = "sha256-" + Buffer.alloc(32).toString("base64");
    const members =
      version === "3.0.4" ? releaseMembers : { core: corePackage };
    const bytes = Buffer.from(
      JSON.stringify({
        ...release,
        version,
        schemaVersion: version === "3.0.4" ? 1 : 3,
        archives: Object.entries(members).map(([name, packageName]) => ({
          ...archive,
          name,
          package: packageName,
          version,
        })),
      }),
    );
    const otherMap = {
      ...original,
      run: "15",
      version,
      manifestSha: hash(bytes),
      records: [{ ...original.records[0], run: "15" }],
    };
    const requestOrigin = { ...otherMap.records[0] };
    if (fault === "wrong schema") otherMap.schemaVersion = 1;
    if (fault === "retained request") {
      otherMap.records[0] = { ...requestOrigin, state: "retained", run: "16" };
      otherMap.recovery = {
        run: "16",
        attempt: "1",
        originsSha256: hash("another origin"),
      };
    }
    if (fault === "wrong request run") otherMap.records[0].run = "16";
    if (fault === "wrong request source")
      otherMap.records[0].source = "d".repeat(40);
    if (fault === "wrong request attempt") otherMap.records[0].attempt = "2";
    const unrelated = {
      ...other,
      manifestBytes: bytes,
      originsBytes: encode(otherMap),
    };
    const stage = other.jobs.jobs[0];
    if (ordinary) stage.conclusion = stage.steps[0].conclusion = "success";
    if (fault === "no request" || fault === "native request") {
      stage.steps[0].conclusion = "skipped";
      if (fault === "no request") unrelated.jobs = inventory();
      else
        stage.steps.push(
          ...stagingSteps.map((name, i) => ({
            name,
            status: "completed",
            conclusion: i === 0 ? "success" : "skipped",
          })),
        );
    }
    attachStageReceipt(unrelated, stage);
    if (version.startsWith("5.")) {
      const request = {
        schemaVersion: 2,
        state: "attempted",
        ...archive,
        version: fault === "different journal" ? release.version : version,
        tag: decision.channel,
        origin: requestOrigin,
        decision,
      };
      const records = [request];
      if (ordinary)
        records.push({
          ...request,
          state: "staged-awaiting-owner",
          stageId: "other-stage",
        });
      unrelated.journalBytes = Buffer.from(
        records.map((record) => JSON.stringify(record) + "\n").join(""),
      );
    }
    earlier.push(unrelated);
  }
  if (fault === "duplicate unrelated") earlier.push(earlier.at(-1));
  if (
    middle &&
    [
      "later prewrite",
      "empty upload attempt",
      "later write",
      "unfinished admit",
    ].includes(fault)
  ) {
    const prior = earlier[0];
    prior.run = { ...prior.run, run_attempt: 2 };
    if (fault === "later write") {
      const request = structuredClone(writer.jobs.jobs[0]);
      Object.assign(request, { run_id: prior.run.id, run_attempt: 2, id: 501 });
      prior.jobs = inventory(request);
    }
    const laterJobs =
      fault === "unfinished admit"
        ? inventory({
            ...prior.attempts[0].jobs.jobs[0],
            id: 201,
            run_attempt: 2,
            status: "in_progress",
            conclusion: null,
            completed_at: null,
            steps: [],
          })
        : prior.jobs;
    prior.attempts.push({ run: prior.run, jobs: laterJobs });
  }
  if (middle && ["queued", "legacy"].includes(fault)) {
    const job = earlier[0].attempts[0].jobs.jobs.at(-1);
    if (fault === "queued")
      Object.assign(job, { status: "queued", conclusion: null });
    else job.name = "publish";
  }
  evidence.publicationHistory = publicationSnapshot(
    map,
    [admission, ...earlier],
    encode(map),
  );
  assert.equal(evidence.publicationHistory.schemaVersion, 2);
  let active = admission;
  if (secondAdmission || (planned && !rerun)) {
    const running = structuredClone(evidence.stagingProvider);
    running.run.status = "in_progress";
    running.run.conclusion = null;
    running.attempts.at(-1).run = running.run;
    Object.assign(running.attempts.at(-1).jobs.jobs[1], {
      status: "in_progress",
      conclusion: null,
      completed_at: null,
      steps: [],
    });
    active = authenticatePublicationAttempts(running.run, running.attempts);
  }
  if (rerun) {
    // Live staging sees attempt 2. The archive retains attempt 1's admission.
    const { running, completed } = retainedStageRerunFixture(evidence);
    if (planned)
      completed.attempts[1].jobs.jobs[1].steps = [
        {
          ...completed.attempts[1].jobs.jobs[1].steps[0],
          conclusion: "success",
        },
      ];
    if (intervening) {
      for (const observed of [running, completed]) {
        const [first, last] = observed.attempts;
        const [admit] = first.jobs.jobs;
        const extra = [2, 3].map((n) => {
          const copy = { ...admit, run_attempt: n, id: 100 * n + 1 };
          if (n === 2 && intervening !== "copy")
            Object.assign(copy, {
              runner_id: 901,
              started_at: "2026-11-01T00:02:00.000Z",
              completed_at: "2026-11-01T00:02:30.000Z",
              conclusion: intervening,
            });
          return {
            run: { ...first.run, run_attempt: n },
            jobs: inventory(copy),
          };
        });
        observed.run.run_attempt = 4;
        observed.attempts = [
          first,
          ...extra,
          {
            run: observed.run,
            jobs: inventory(
              ...last.jobs.jobs.map((job) => ({
                ...job,
                id: job.id + 200,
                run_attempt: 4,
              })),
            ),
          },
        ];
      }
    }
    // Let each verifier authenticate the A-B-A sequence independently.
    const observedProvider = (provider) =>
      intervening
        ? {
            ...provider,
            jobs: inventory(
              provider.attempts[0].jobs.jobs[0],
              provider.attempts.at(-1).jobs.jobs[1],
            ),
          }
        : authenticatePublicationAttempts(provider.run, provider.attempts);
    active = observedProvider(running);
    evidence.stagingProvider = observedProvider(completed);
    map = { ...map, attempt: String(completed.run.run_attempt) };
    if (planned) map.records = [{ ...map.records[0], attempt: map.attempt }];
  }
  const qualified = {
    manifestSha256: manifestSha,
    originsSha256: hash(encode(map)),
  };
  const archived = JSON.parse(encode(evidence));
  const snapshot = archived.publicationHistory;
  if (fault === "omitted predecessor") snapshot.history.splice(1, 1);
  if (fault === "earlier execution")
    snapshot.history[1].attempts[0].jobs.jobs[0].runner_id++;
  if (fault === "changed prior")
    snapshot.history[0].attempts[0].jobs.jobs[0].runner_id++;
  if (fault === "missing receipt") delete snapshot.history[1].uploadReceipt;
  if (fault === "changed receipt") snapshot.history[1].uploadReceipt.id++;
  if (fault === "runner_id" || fault === "started_at") {
    const current = snapshot.history.find(
      (row) => row.run.id === Number(map.run),
    );
    for (const jobs of [current.jobs, current.attempts[0].jobs]) {
      const admit = jobs.jobs.find((job) => job.name === "admit");
      admit[fault] = fault === "runner_id" ? 7890 : "2026-11-01T00:01:01.000Z";
    }
  }
  if (fault === "admit-job") {
    active.attempts[0].jobs.jobs.find((job) => job.name === "admit").id++;
    archived.stagingProvider.attempts[0].jobs.jobs.find(
      (job) => job.name === "admit",
    ).id++;
    archived.stagingProvider.jobs.jobs.find((job) => job.name === "admit").id++;
  }
  if (fault === "changed execution") {
    // Both live views still describe the same effect, but no longer the
    // execution that admission authenticated before the stage-only rerun.
    writer.jobs.jobs[0].runner_id++;
  }
  return {
    admit: () =>
      verifyPublicationHistory(release, admissionMap, [admission, ...earlier]),
    live: () =>
      verifyPublicationHistory(
        release,
        map,
        [active, ...earlier],
        rerun || secondAdmission || planned ? "stage" : "admit",
        rerun || secondAdmission || planned ? snapshot : undefined,
      ),
    archived: () =>
      verifyRetainedStageHistory(map, qualified, release.version, archived),
    map,
    snapshot,
    entries: [active, ...earlier],
  };
}

function acknowledgedJournal(archive, origin) {
  const intent = {
    ...archive,
    schemaVersion: 2,
    state: "attempted",
    tag: decision.channel,
    origin,
    decision,
  };
  return Buffer.from(
    [
      intent,
      {
        ...intent,
        state: "staged-awaiting-owner",
        stageId: "historical-stage",
      },
    ]
      .map((record) => JSON.stringify(record) + "\n")
      .join(""),
  );
}

function historicalRecovery(
  fault,
  { writerMap, producerVersion, receipt } = {},
) {
  const version = "4.1.0";
  const archive = { ...release.archives[0], version };
  const subject = {
    ...release,
    schemaVersion: 2,
    version,
    archives: [archive],
  };
  const manifest = encode(subject);
  const owner = { ...original, version, manifestSha: hash(manifest) };
  // The acquired digest really identifies this map, but the continuing
  // qualification still names the original candidate.
  if (writerMap === "candidate") owner.candidateRun = "99";
  const map = {
    ...continuation("13", owner),
    version,
    manifestSha: owner.manifestSha,
  };
  const provider = fixture(map);
  const [admission, writer] = provider.publicationHistory.history;
  writer.manifestBytes = manifest;
  writer.originsBytes = encode(owner);
  writer.jobs.jobs[0].conclusion = writer.jobs.jobs[0].steps[0].conclusion =
    "success";
  attachStageReceipt(writer, writer.jobs.jobs[0]);
  if (fault !== "absent")
    writer.journalBytes = acknowledgedJournal(archive, owner.records[0]);
  const other = graph({
    otherVersion: "5.1.1",
    ordinary: true,
    planned: true,
  }).entries.find((row) => row.run.id === 15);
  const otherArchive = JSON.parse(other.manifestBytes).archives[0];
  if (fault === "version") otherArchive.version = version;
  if (fault === "sha256") otherArchive.sha256 = hash("different archive");
  other.journalBytes = acknowledgedJournal(
    otherArchive,
    JSON.parse(other.originsBytes).records[0],
  );
  if (receipt) {
    // Both producers predate mandatory receipts. Preserve the actual jobs
    // and bind the optional evidence before changing just one claim.
    const competing = JSON.parse(other.manifestBytes);
    competing.schemaVersion = 2;
    competing.version = competing.archives[0].version = "4.1.1";
    other.manifestBytes = encode(competing);
    const competingMap = JSON.parse(other.originsBytes);
    competingMap.version = competing.version;
    competingMap.manifestSha = hash(other.manifestBytes);
    other.originsBytes = encode(competingMap);
    delete other.journalBytes;
    other.jobs.jobs[0].steps.pop();
    attachStageReceipt(other, other.jobs.jobs[0]);
    const row = receipt.selected ? writer : other;
    const opposite = receipt.selected ? other : writer;
    switch (receipt.field) {
      case "absent":
        delete row.uploadReceipt;
        break;
      case "id":
        row.uploadReceipt.id = opposite.uploadReceipt.id;
        break;
      case "job":
        row.uploadReceipt.job++;
        break;
      case "manifestSha256":
      case "originsSha256":
        row.uploadReceipt[receipt.field] =
          opposite.uploadReceipt[receipt.field];
        break;
    }
  }
  const history = [admission, writer, other];
  if (fault === "empty peer" || fault === "phantom upload") {
    other.jobs = inventory();
    for (const attempt of other.attempts) attempt.jobs = inventory();
    if (fault === "empty peer") delete other.uploadReceipt;
    else other.uploadReceipt.name = "publication-admission-1";
  }
  const snapshot = JSON.parse(
    encode(publicationSnapshot(map, history, encode(map))),
  );
  if (writerMap === "digest") {
    // Keep every parsed field identical while changing the retained bytes.
    snapshot.history[1].originsBase64 = Buffer.from(
      JSON.stringify(owner),
    ).toString("base64");
  }
  if (writerMap === "omitted") {
    delete snapshot.history[1].originsBase64;
    delete snapshot.history[1].manifestBase64;
  }
  if (producerVersion) {
    const competing = snapshot.history[2];
    delete competing.journalBase64;
    delete competing.journalSha256;
    competing.version = producerVersion;
    if (fault === "relabelled map") {
      delete competing.manifestBase64;
      const changed = encode({
        ...JSON.parse(other.originsBytes),
        version: producerVersion,
      });
      competing.originsBase64 = changed.toString("base64");
      competing.originsSha256 = hash(changed);
      assert.notEqual(
        competing.originsSha256,
        competing.uploadReceipt.originsSha256,
      );
    }
  }
  if (fault === "writer digest")
    snapshot.history[1].journalBase64 = other.journalBytes.toString("base64");
  if (fault === "writer request") {
    writer.journalBytes = other.journalBytes;
    snapshot.history[1].journalBase64 = writer.journalBytes.toString("base64");
    snapshot.history[1].journalSha256 = hash(writer.journalBytes);
  }
  const { running, completed } = retainedStageRerunFixture(provider);
  const staged = { ...map, attempt: "2" };
  const active = authenticatePublicationAttempts(running.run, running.attempts);
  const stagingProvider = authenticatePublicationAttempts(
    completed.run,
    completed.attempts,
  );
  return {
    snapshot,
    other,
    admit: () => verifyPublicationHistory(subject, map, history),
    stage: () =>
      verifyPublicationHistory(
        subject,
        staged,
        [active, writer, other],
        "stage",
        snapshot,
      ),
    archive: () =>
      verifyRetainedStageHistory(
        staged,
        {
          manifestSha256: owner.manifestSha,
          originsSha256: hash(encode(staged)),
        },
        version,
        {
          stagingProvider,
          publicationHistory: snapshot,
          journalSha256: writer.journalBytes && hash(writer.journalBytes),
        },
      ),
  };
}

for (const fault of [
  undefined,
  "absent",
  "version",
  "sha256",
  "writer digest",
  "writer request",
]) {
  test(
    "4.1.0 recovery with historical journal evidence: " + (fault ?? "matching"),
    async (t) => {
      const { admit, stage, archive } = historicalRecovery(fault);
      for (const verify of [admit, stage, archive])
        await t.test(verify.name, () => {
          if (
            !fault ||
            fault === "absent" ||
            (fault === "writer digest" && verify === admit)
          )
            verify();
          else assert.throws(verify, assert.AssertionError);
        });
    },
  );
}

test("relabelled 5.1.1 map still contradicts its original receipt", async (t) => {
  const { admit, stage, archive } = historicalRecovery("relabelled map", {
    producerVersion: "4.1.1",
  });
  admit();
  for (const verify of [stage, archive])
    await t.test(verify.name, () =>
      assert.throws(verify, assert.AssertionError),
    );
});

for (const selected of [true, false]) {
  for (const field of [
    "matching",
    "absent",
    "id",
    "job",
    "manifestSha256",
    "originsSha256",
  ]) {
    const role = selected ? "selected" : "competing";
    test(role + " historical receipt: " + field, async (t) => {
      const { admit, stage, archive } = historicalRecovery("absent", {
        receipt: { selected, field },
      });
      for (const verify of [admit, stage, archive])
        await t.test(verify.name, () => {
          if (field === "matching" || field === "absent") verify();
          else assert.throws(verify, assert.AssertionError);
        });
    });
  }
}

for (const fault of ["empty peer", "phantom upload"]) {
  test("historical off-chain observation: " + fault, async (t) => {
    const { admit, stage, archive } = historicalRecovery(fault, {
      receipt: { field: "matching" },
    });
    for (const verify of [admit, stage, archive])
      await t.test(verify.name, () => {
        if (fault === "empty peer") verify();
        else assert.throws(verify, assert.AssertionError);
      });
  });
}

for (const field of ["originsSha256", "manifestSha256"]) {
  for (const value of [null, "not-a-digest", "A".repeat(64)]) {
    test(
      "historical receipt requires canonical " + field + " for " + value,
      () => {
        const { snapshot, archive } = historicalRecovery("absent", {
          receipt: { field: "matching" },
        });
        const peer = snapshot.history[2];
        if (field === "originsSha256") delete peer.originsBase64;
        else delete peer.manifestBase64;
        archive();
        peer[field] = peer.uploadReceipt[field] = value;
        assert.throws(archive, assert.AssertionError);
      },
    );
  }
}

test("the same ZIP and member digests cannot identify distinct publication runs", () => {
  const { snapshot, archive } = historicalRecovery("absent", {
    receipt: { field: "matching" },
  });
  const peer = snapshot.history[2];
  delete peer.originsBase64;
  const another = structuredClone(peer);
  for (const { run, jobs } of [another, ...another.attempts]) {
    run.id = 16;
    for (const job of jobs.jobs) job.run_id = 16;
  }
  another.uploadReceipt.run = "16";
  another.uploadReceipt.id++;
  another.uploadReceipt.digest = "sha256:" + hash("different ZIP");
  snapshot.history.push(another);
  archive();
  another.uploadReceipt.digest = peer.uploadReceipt.digest;
  assert.throws(archive, assert.AssertionError);
});

test("the same archive digest cannot authenticate two different manifests", () => {
  const { snapshot, archive } = historicalRecovery("absent", {
    receipt: { field: "matching" },
  });
  const [, writer, peer] = snapshot.history;
  delete peer.originsBase64;
  peer.originsSha256 = peer.uploadReceipt.originsSha256 = writer.originsSha256;
  assert.notEqual(writer.manifestSha256, peer.manifestSha256);
  assert.notEqual(writer.uploadReceipt.id, peer.uploadReceipt.id);
  archive();
  peer.uploadReceipt.digest = writer.uploadReceipt.digest;
  assert.throws(archive, assert.AssertionError);
});

for (const writerMap of ["candidate", "digest", "omitted"]) {
  for (const journal of [true, false]) {
    if (journal && writerMap === "omitted") continue;
    test(
      "historical writer map " + writerMap + " with journal " + journal,
      async (t) => {
        const { admit, stage, archive } = historicalRecovery(
          journal ? undefined : "absent",
          { writerMap },
        );
        for (const verify of [admit, stage, archive])
          await t.test(verify.name, () => {
            if (
              writerMap === "omitted" ||
              (writerMap === "digest" && verify === admit)
            )
              verify();
            else assert.throws(verify, assert.AssertionError);
          });
      },
    );
  }
}

for (const producerVersion of ["5.1.1", "4.1.1", "4.2.0"]) {
  test(
    "5.1.1 originals require a journal despite summary version " +
      producerVersion,
    async (t) => {
      const { admit, stage, archive } = historicalRecovery(undefined, {
        producerVersion,
      });
      admit();
      for (const verify of [stage, archive])
        await t.test(verify.name, () =>
          assert.throws(verify, assert.AssertionError),
        );
    },
  );
}

for (const field of [
  "matching",
  "omitted",
  "package",
  "state",
  "reviewSha256",
]) {
  test("native 3.0.4 core journal origin: " + field, async (t) => {
    const { entries, live, admit, archived, snapshot } = graph({
      otherVersion: "3.0.4",
      rerun: true,
    });
    const row = entries.find((item) => item.run.id === 15);
    const map = JSON.parse(row.originsBytes);
    map.records = Object.values(releaseMembers).map((name) => ({
      ...map.records[0],
      package: name,
    }));
    row.originsBytes = encode(map);
    const job = row.jobs.jobs[0];
    job.conclusion = "success";
    job.steps = stagingSteps.map((name) => ({
      name,
      status: "completed",
      conclusion: "success",
    }));
    const origin = { ...map.records.at(-1) };
    if (field === "omitted") {
      delete origin.package;
      delete origin.state;
      delete origin.reviewSha256;
    }
    if (field === "package") origin.package = releaseMembers["win32-x64"];
    if (field === "state") origin.state = "retained";
    if (field === "reviewSha256") origin.reviewSha256 = hash("another review");
    row.journalBytes = acknowledgedJournal(
      JSON.parse(row.manifestBytes).archives.at(-1),
      origin,
    );
    attachStageReceipt(row, job);
    snapshot.history[snapshot.history.findIndex((item) => item.run.id === 15)] =
      JSON.parse(encode(publicationSummary(row)));
    for (const verify of [admit, live, archived])
      await t.test(verify.name, () => {
        if (["matching", "omitted"].includes(field)) verify();
        else assert.throws(verify, assert.AssertionError);
      });
  });
}

test("manifest-only legacy evidence cannot change during stage refresh", () => {
  const { snapshot, entries, archived, live } = graph({
    otherVersion: "3.0.4",
    rerun: true,
  });
  const old = snapshot.history.find((row) => row.run.id === 15);
  const fresh = entries.find((row) => row.run.id === 15);
  delete fresh.originsBytes;
  delete fresh.uploadReceipt;
  delete old.uploadReceipt;
  delete old.originsBase64;
  old.originsSha256 = null;
  old.uploadAttempt = null;
  old.uploadRecovery = null;
  archived();
  live();
  fresh.manifestBytes = encode(JSON.parse(fresh.manifestBytes));
  assert.notEqual(hash(fresh.manifestBytes), old.manifestSha256);
  assert.throws(live, assert.AssertionError);
});

for (const [link, options, run] of [
  ["planned predecessor", { planned: true }, 12],
  ["retained writer", { rerun: true }, 12],
  ["retained no-write predecessor", { rerun: true, middle: "prewrite" }, 13],
]) {
  test("selected manifest bytes on " + link, async (t) => {
    const { snapshot, live, archived } = graph(options);
    const selected = snapshot.history.find((row) => row.run.id === run);
    assert.equal(selected.manifestBase64, manifestBytes.toString("base64"));
    delete selected.manifestBase64;
    live();
    archived();
    selected.manifestBase64 = encode({ ...release, version: "5.0.1" }).toString(
      "base64",
    );
    for (const verify of [live, archived])
      await t.test(verify.name, () =>
        assert.throws(verify, assert.AssertionError),
      );
  });
}

for (const fault of [
  "wrong schema",
  "retained request",
  "wrong request run",
  "wrong request source",
  "wrong request attempt",
]) {
  test("unrelated v5 publisher with " + fault, async (t) => {
    const { live, archived } = graph({ otherVersion: "5.0.1", fault });
    for (const verify of [live, archived])
      await t.test(verify.name, () =>
        assert.throws(verify, assert.AssertionError),
      );
  });
}

test("a legacy effect needs independent version evidence even outside the recovery chain", () => {
  const { snapshot, archived, live } = graph({ otherVersion: "3.0.4" });
  const other = snapshot.history.find((row) => row.run.id === 15);
  delete other.uploadReceipt;
  delete other.originsBase64;
  delete other.originsSha256;
  live();
  archived();
  delete other.manifestBase64;
  assert.throws(archived, /Unavailable historical version evidence/u);
});

test("the archived version of an unrelated effect is bound to the uploaded map", () => {
  const { snapshot, archived } = graph({ otherVersion: "5.0.1" });
  archived();
  snapshot.history.find((row) => row.run.id === 15).version = "5.0.2";
  assert.throws(archived, /version/u);
  const other = snapshot.history.find((row) => row.run.id === 15);
  const manifest = other.manifestBase64;
  delete other.manifestBase64;
  assert.throws(archived, /map version/u);
  other.version = "5.0.1";
  // The map still identifies a different version, but cannot independently
  // bind the requested archive's integrity and digest without the manifest.
  assert.throws(archived, /Unavailable original publication manifest/u);
  other.manifestBase64 = manifest;
  archived();
  delete other.originsBase64;
  assert.throws(archived, /Missing original publication map/u);
});

test("the actual request belongs to the archive, not just its upload", () => {
  const { snapshot, archived, live, entries } = graph({
    otherVersion: "5.0.1",
  });
  const prior = snapshot.history.find((row) => row.run.id === 15);
  const observed = entries.find((row) => row.run.id === 15);
  live();
  archived();
  const wrong = Buffer.from(
    JSON.stringify({
      ...JSON.parse(observed.journalBytes),
      version: release.version,
    }) + "\n",
  );
  observed.journalBytes = wrong;
  prior.journalBase64 = wrong.toString("base64");
  assert.throws(archived, /Journal digest/u);
  prior.journalSha256 = hash(wrong);
  for (const verify of [live, archived])
    assert.throws(verify, /journal version/u);
  delete prior.journalBase64;
  delete prior.journalSha256;
  delete observed.journalBytes;
  for (const verify of [live, archived])
    assert.throws(verify, /Unavailable original request journal/u);
});

test("archive and carried admission reject a duplicate off-chain run", async (t) => {
  const { archived, map, snapshot } = graph({
    middle: "prewrite",
    otherVersion: "5.0.1",
  });
  const next = continuation("16", map);
  archived();
  retainedUploads(next, snapshot, encode(map));
  const unrelated = snapshot.history.find((row) => row.run.id === 15);
  assert.ok(unrelated);
  snapshot.history.push(structuredClone(unrelated));
  await t.test("archived", () =>
    assert.throws(archived, assert.AssertionError),
  );
  await t.test("carried", () =>
    assert.throws(
      () => retainedUploads(next, snapshot, encode(map)),
      assert.AssertionError,
    ),
  );
});

test("the next producer reopens both no-write maps from an admission artifact", () => {
  const second = continuation("13", original, controller);
  const third = continuation("14", second, controller);
  const final = continuation("15", third, controller);
  const snapshot = JSON.parse(
    encode(
      publicationSnapshot(
        third,
        [
          predecessor(second, "prewrite"),
          fixture(third).publicationHistory.history[0],
        ],
        encode(third),
      ),
    ),
  );
  const uploads = retainedUploads(final, snapshot, encode(third));
  assert.equal(uploads.get("14").row, undefined);
  assert.equal(uploads.get("13").row.run.status, "completed");
  assert.deepEqual([...uploads.keys()], ["14", "13"]);
  assert.deepEqual(uploads.get("13").bytes, encode(second));
  snapshot.history[0].originsBase64 = encode(original).toString("base64");
  assert.throws(() => retainedUploads(final, snapshot, encode(third)));
  assert.throws(
    () => retainedUploads(final, undefined, encode(third)),
    /Unavailable authenticated predecessor map/u,
  );
});

test("refresh checks earlier attempts of a carried predecessor", () => {
  const { live, archived } = graph({
    middle: "prewrite",
    retry: "fresh",
    rerun: true,
    fault: "earlier execution",
  });
  archived();
  assert.throws(live, assert.AssertionError);
});

for (const fault of [
  undefined,
  "missing prior receipt",
  "wrong prior receipt",
  "omitted predecessor",
  "wrong active admission",
]) {
  test(
    "planned recovery: " + (fault ?? "first upload after a prewrite"),
    async (t) => {
      const { admit, live, archived } = graph({ planned: true, fault });
      for (const verify of [admit, live, archived]) {
        await t.test(verify.name, () => {
          if (
            !fault ||
            (verify === admit &&
              ["omitted predecessor", "wrong active admission"].includes(fault))
          )
            verify();
          else assert.throws(verify, assert.AssertionError);
        });
      }
    },
  );
}

test("stage refresh cannot replace a receipt from admission", () => {
  const { live, archived } = graph({
    middle: "prewrite",
    rerun: true,
    fault: "changed receipt",
  });
  // Only live refresh has an independent second observation of the artifact ID.
  archived();
  assert.throws(live, assert.AssertionError);
});

for (const [label, options, accepted] of [
  [
    "unfinished admission in a completed later attempt",
    { middle: "prewrite", fault: "unfinished admit" },
    false,
  ],
  [
    "fresh upload after cancellation before allocation",
    { middle: "prewrite", retry: "cancelled" },
    true,
  ],
  [
    "missing admitted writer during stage refresh",
    { rerun: true, fault: "omitted predecessor" },
    false,
  ],
  [
    "writer and predecessor reuse one artifact ID",
    { middle: "prewrite", fault: "duplicate writer receipt" },
    false,
  ],
  [
    "skipped admission with a completed upload before a fresh retry",
    { middle: "prewrite", retry: "poisoned" },
    false,
  ],
  [
    "fresh writer after an unallocated failed stage",
    { fault: "fresh stage" },
    true,
  ],
  [
    "one artifact ID reused for two uploads",
    { middle: "prewrite", twoHops: true, fault: "duplicate receipt" },
    false,
  ],
  [
    "fresh upload after an unstarted failed admission",
    { middle: "prewrite", retry: "unstarted" },
    true,
  ],
  [
    "skipped admission claiming an upload",
    { middle: "prewrite", fault: "skipped uploader" },
    false,
  ],
  [
    "unallocated admission claiming an upload",
    { middle: "prewrite", fault: "unallocated uploader" },
    false,
  ],
  ["matching refreshed receipt", { middle: "prewrite", rerun: true }, true],
  [
    "admission without the refreshed receipt",
    { middle: "prewrite", rerun: true, fault: "missing receipt" },
    false,
  ],
  ["matching completed prior attempt", { secondAdmission: true }, true],
  [
    "changed completed prior attempt",
    { secondAdmission: true, fault: "changed prior" },
    false,
  ],
  ["changed admission runner", { rerun: true, fault: "runner_id" }, false],
  ["changed admission start", { rerun: true, fault: "started_at" }, false],
  [
    "authenticated new 13/2 upload",
    { middle: "prewrite", retry: "fresh" },
    true,
  ],
  [
    "matching 13/2 map but no jobs",
    { middle: "prewrite", retry: "empty" },
    false,
  ],
  [
    "matching 13/2 map but copied 13/1 admission",
    { middle: "prewrite", retry: "copied" },
    false,
  ],
  [
    "wrong original operation",
    { middle: "prewrite", fault: "operationId" },
    false,
  ],
  ["wrong original channel", { middle: "prewrite", fault: "channel" }, false],
  [
    "substituted stage retry admission",
    { rerun: true, fault: "admit-job" },
    false,
  ],
  ["canonical unrelated version", { otherVersion: "5.0.1" }, true],
  [
    "duplicate unrelated run",
    { otherVersion: "5.0.1", fault: "duplicate unrelated" },
    false,
  ],
  ["non-main writer", { otherVersion: "5.0.1", fault: "branch" }, false],
  [
    "multiple unrelated writes",
    { otherVersion: "5.0.1", fault: "multiple" },
    false,
  ],
  ["version alias", { otherVersion: "v5.0.0" }, false],
  ["build alias", { otherVersion: "5.0.0+build" }, false],
  [
    "map uploaded by 13/1 before a no-write 13/2",
    { middle: "prewrite", fault: "later prewrite" },
    true,
  ],
  [
    "empty 13/2 cannot claim the upload by 13/1",
    { middle: "prewrite", fault: "empty upload attempt" },
    false,
  ],
  [
    "later 13/2 write after the 13/1 prewrite",
    { middle: "prewrite", fault: "later write" },
    false,
  ],
  [
    "queued publisher in a completed attempt",
    { middle: "skipped", fault: "queued" },
    false,
  ],
  [
    "legacy publisher in core recovery",
    { middle: "skipped", fault: "legacy" },
    false,
  ],
  ["contradictory admission summary", { fault: "summary" }, false],
  ["unresolved writer job", { fault: "unresolved" }, false],
  ["another active run", { fault: "active" }, false],
  [
    "same version with different manifest bytes",
    { fault: "other manifest" },
    false,
  ],
  ["direct writer recovery", {}, true],
  ["two no-write predecessors", { middle: "prewrite", twoHops: true }, true],
  [
    "cyclic recovery through two predecessors",
    { middle: "prewrite", twoHops: true, fault: "cycle" },
    false,
  ],
  [
    "missing intermediate predecessor",
    { middle: "prewrite", twoHops: true, fault: "missing link" },
    false,
  ],
  [
    "wrong writer digest behind two predecessors",
    { middle: "prewrite", twoHops: true, fault: "linked digest" },
    false,
  ],
  [
    "wrong writer attempt behind two predecessors",
    { middle: "prewrite", twoHops: true, fault: "linked attempt" },
    false,
  ],
  [
    "writer upload attempt contradicts the direct effect",
    { fault: "writer upload attempt" },
    false,
  ],
  [
    "writer upload attempt contradicts the retained effect",
    { middle: "prewrite", fault: "writer upload attempt" },
    false,
  ],
  [
    "uploaded predecessor cites the wrong writer attempt",
    { middle: "prewrite", fault: "linked attempt" },
    false,
  ],
  [
    "uploaded predecessor cites the wrong writer digest",
    { middle: "prewrite", fault: "linked digest" },
    false,
  ],
  ["skipped stage without steps", { middle: "skipped" }, true],
  ["admission without a stage job", { middle: "prewrite" }, true],
  [
    "retained writer across controllers",
    { middle: "prewrite", changedController: true },
    true,
  ],
  ["stage-only rerun", { rerun: true }, true],
  [
    "two effects in different writer attempts",
    { fault: "two attempts" },
    false,
  ],
  ["second writer in the immediate predecessor", { middle: "writing" }, false],
  ["failed admission snapshot", { fault: "failed admission" }, false],
  ["completed request during admission", { fault: "completed request" }, false],
  [
    "missing original writer map across recovery",
    { middle: "prewrite", fault: "missing map" },
    false,
  ],
]) {
  test("live and archived core history agree on " + label, async (t) => {
    const { live, archived, map } = graph(options);
    assert.deepEqual(
      collectRetainedRunIds(map, map.recovery.run),
      options.middle ? [map.recovery.run, "12"] : ["12"],
    );
    for (const verify of [live, archived]) {
      await t.test(verify.name, () => {
        if (accepted) verify();
        else if (options.fault === "unallocated uploader")
          assert.throws(
            verify,
            /Native job execution identity is unavailable/u,
          );
        else assert.throws(verify, assert.AssertionError);
      });
    }
  });
}

test("v5 requires the recorded writer attempt and versioned admission evidence", () => {
  const { snapshot, archived } = graph({ middle: "prewrite", twoHops: true });
  archived();
  const writer = snapshot.history.find(({ run }) => run.id === 12);
  assert.equal(writer.originsBase64, encode(original).toString("base64"));
  const prior = snapshot.history.find(({ run }) => run.id === 13);
  const originalBytes = prior.originsBase64;
  assert.equal(
    originalBytes,
    encode(continuation("13", original)).toString("base64"),
  );
  prior.originsBase64 = writer.originsBase64;
  assert.throws(archived, assert.AssertionError);
  prior.originsBase64 = originalBytes;
  assert.equal(writer.uploadAttempt, "1");
  delete writer.uploadAttempt;
  assert.throws(archived, assert.AssertionError);
  writer.uploadAttempt = "1";
  snapshot.schemaVersion = 1;
  assert.throws(archived, assert.AssertionError);
});

test("stage refresh cannot replace the admitted writer execution", () => {
  const { live, archived, snapshot } = graph({
    rerun: true,
    fault: "changed execution",
  });
  assert.equal(snapshot.attempt, "1");
  archived();
  assert.throws(live, /Publication execution changed/);
});

test("the producer validates the transitive writer map before recording its digest", () => {
  for (const fault of ["null origin", "wrong review", "channel", "operationId"])
    assert.throws(
      graph({ middle: "prewrite", fault }).live,
      assert.AssertionError,
    );
});

test("ordinary stage-only retry checks requests first observed after admission", () => {
  for (const fault of [undefined, "different journal"]) {
    const { snapshot, live, archived } = graph({
      planned: true,
      ordinary: true,
      rerun: true,
      otherVersion: "5.0.1",
      fault,
    });
    snapshot.history = snapshot.history.filter(({ run }) => run.id !== 15);
    archived();
    if (fault) assert.throws(live, /journal version/u);
    else live();
  }
});

for (const rerun of [false, true]) {
  for (const fault of [undefined, "different journal"]) {
    test(
      "ordinary planned " +
        (rerun ? "retry" : "dispatch") +
        " with " +
        (fault ?? "matching journal"),
      async (t) => {
        const { admit, live, archived } = graph({
          planned: true,
          ordinary: true,
          rerun,
          otherVersion: "5.0.1",
          fault,
        });
        for (const check of [admit, live, archived])
          await t.test(check.name, () => {
            if (fault) assert.throws(check, /journal version/u);
            else check();
          });
      },
    );
  }
}

for (const fault of [
  "no request",
  "native request",
  "missing integrity",
  "missing digest",
  "empty digest",
  "wrong SRI",
]) {
  test("off-chain core journal with " + fault, async (t) => {
    const { admit, live, archived } = graph({
      rerun: true,
      otherVersion: "5.0.1",
      fault,
    });
    for (const check of [admit, live, archived])
      await t.test(check.name, () => assert.throws(check));
  });
}

for (const intervening of ["copy", "success", "failure"]) {
  test("reuse first admission after intervening " + intervening, async (t) => {
    const { live, archived } = graph({ rerun: true, intervening });
    for (const check of [live, archived])
      await t.test(check.name, () => {
        if (intervening === "copy") check();
        else assert.throws(check, /superseded admission/u);
      });
  });
}

test("planned publication admits only a genuinely different prior version", async (t) => {
  function admit(version) {
    graph({ planned: true, ordinary: true, otherVersion: version }).admit();
  }
  await t.test("first publication without recovery", () =>
    graph({ planned: true, ordinary: true }).admit(),
  );
  await t.test("different version", () => admit("5.0.1"));
  await t.test("same version", () =>
    assert.throws(() => admit("5.0.0"), /Prior stage attempt/),
  );
  for (const version of ["v5.0.0", "5.0.0+build"])
    await t.test(version, () =>
      assert.throws(() => admit(version), /Noncanonical npm release version/),
    );
});

function offlineRuns(entries) {
  return ([, url]) => {
    const route = url.split("/actions/runs")[1];
    if (route.startsWith("?")) {
      const filter = new URLSearchParams(route);
      const runs = entries
        .map(({ run }) => run)
        .filter(
          (run) => !filter.has("status") || filter.get("status") === run.status,
        );
      return JSON.stringify([
        { total_count: runs.length, workflow_runs: runs },
      ]);
    }
    const [, id, , attempt, jobs] = route.split("/");
    const entry = entries.find(({ run }) => String(run.id) === id);
    const selected = attempt ? entry.attempts[Number(attempt) - 1] : entry;
    return JSON.stringify(jobs ? selected.jobs : selected.run);
  };
}

function historicalStage(t, carried, withReceipt, attempted = false) {
  const root = mkdtempSync(join(tmpdir(), "historical-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const version = "4.1.0";
  const archive = { ...release.archives[0], version };
  const subject = {
    ...release,
    version,
    schemaVersion: 2,
    archives: [archive],
  };
  const bytes = encode(subject);
  const owner = { ...original, version, manifestSha: hash(bytes) };
  const next = (run, previous) => ({
    ...continuation(run, previous),
    version,
    manifestSha: owner.manifestSha,
  });
  const second = next("13", owner);
  const third = next("14", second);
  const map = carried ? next("15", third) : third;
  const [, writer] = fixture(second).publicationHistory.history;
  writer.manifestBytes = bytes;
  writer.originsBytes = encode(owner);
  writer.journalBytes = acknowledgedJournal(archive, owner.records[0]);
  writer.jobs.jobs[0].conclusion = writer.jobs.jobs[0].steps[0].conclusion =
    "success";
  attachStageReceipt(writer, writer.jobs.jobs[0]);
  const prior = (origins) => {
    const row = predecessor(origins, "stage");
    row.manifestBytes = bytes;
    attachStageReceipt(row, row.attempts[0].jobs.jobs[1]);
    return row;
  };
  const selected = prior(second);
  const immediate = carried ? prior(third) : selected;
  const previous = carried ? [immediate, selected, writer] : [selected, writer];
  const evidence = fixture(map);
  const [active] = evidence.publicationHistory.history;
  const { stagingProvider } = evidence;
  for (const entry of [active, stagingProvider, ...previous])
    for (const { run } of [entry, ...entry.attempts])
      Object.assign(run, {
        workflow_id: writerWorkflowIds.publish,
        run_number: run.id,
      });
  const artifact = { ...selected.uploadReceipt };
  if (carried) delete immediate.uploadReceipt;
  if (!withReceipt) delete selected.uploadReceipt;
  const snapshot = JSON.parse(
    encode(publicationSnapshot(map, [active, ...previous], encode(map))),
  );
  verifyPublicationHistory(subject, map, [active, ...previous]);
  verifyRetainedStageHistory(
    map,
    { manifestSha256: owner.manifestSha, originsSha256: hash(encode(map)) },
    version,
    {
      stagingProvider,
      publicationHistory: snapshot,
      journalSha256: hash(writer.journalBytes),
    },
  );
  const running = structuredClone(stagingProvider);
  running.run.status = "in_progress";
  running.run.conclusion = null;
  running.attempts[0].run = running.run;
  Object.assign(running.jobs.jobs[1], {
    status: "in_progress",
    conclusion: null,
    completed_at: null,
    steps: [],
  });
  const entries = [running, ...previous];
  const write = (folder, name, value) => {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  write(
    root,
    "previous-publication/frozen-release/release-manifest.json",
    bytes,
  );
  write(
    root,
    "previous-publication/frozen-release/publication-origins.json",
    immediate.originsBytes,
  );
  write(root, "provider/previous-run.json", encode(immediate.run));
  write(
    root,
    "provider/previous-jobs.json",
    encode(immediate.attempts[0].jobs),
  );
  const requests = [];
  const download = ({ run, attempt, destination }) => {
    const row = previous.find((item) => item.run.id === run.id);
    requests.push(run.id);
    write(destination, "frozen-release/release-manifest.json", bytes);
    write(
      destination,
      "frozen-release/publication-origins.json",
      row.originsBytes,
    );
    if (row.journalBytes)
      write(destination, "staging-journal/core.jsonl", row.journalBytes);
    if (row === selected && attempted) {
      const request = {
        ...archive,
        schemaVersion: 2,
        state: "attempted",
        origin: second.records[0],
        tag: decision.channel,
        decision,
      };
      write(
        destination,
        "staging-journal/core.jsonl",
        Buffer.from(JSON.stringify(request) + "\n"),
      );
    }
    const origin = row.attempts[attempt - 1];
    return {
      artifact: row === selected ? artifact : row.uploadReceipt,
      run: origin.run,
      inventory: origin.jobs,
    };
  };
  return {
    artifact,
    requests,
    async refresh() {
      const history = await readPublicationHistory(
        map.run,
        offlineRuns(entries),
        download,
        {
          ...collectionInputs(map, snapshot, root),
          env: { GITHUB_SHA: controller },
          approvedControllers: new Set([controller]),
          intents: [],
          command: () => JSON.stringify({ version: release.version }),
        },
      );
      verifyPublicationHistory(subject, map, history, "stage", snapshot);
      return history.find((entry) => entry.run.id === 13).uploadReceipt;
    },
  };
}

for (const carried of [false, true]) {
  const label = carried ? "carried" : "direct";
  test(
    label + " no-write stage cannot carry an attempted core journal",
    async (t) => {
      const { refresh, requests } = historicalStage(t, carried, true, true);
      await assert.rejects(refresh(), /journal/iu);
      assert.ok(requests.includes(13));
    },
  );
  test(
    label + " historical no-write stage without an admitted receipt",
    async (t) => {
      const { refresh, requests } = historicalStage(t, carried, false);
      assert.equal(await refresh(), undefined);
      assert.ok(!requests.includes(13));
    },
  );
  test(
    label + " historical no-write stage reopens the selected receipt",
    async (t) => {
      const { refresh, requests, artifact } = historicalStage(t, carried, true);
      assert.deepEqual(await refresh(), artifact);
      assert.ok(requests.includes(13));
    },
  );
  test(
    label + " historical no-write stage rejects a different acquired artifact",
    async (t) => {
      const { refresh, requests, artifact } = historicalStage(t, carried, true);
      artifact.id++;
      await assert.rejects(refresh(), assert.AssertionError);
      assert.ok(requests.includes(13));
    },
  );
}

// Keep the two publish.yml workspaces separate. Stage receives the admission
// bundle, without admission's previous-publication/provider files.
function handoff(t, mode, { providerAttempt, historicalPeer } = {}) {
  const root = mkdtempSync(join(tmpdir(), "parity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const admission = join(root, "admission");
  const stage = join(root, "stage");
  const { map, entries } = graph({
    middle: "prewrite",
    retry: mode ? "fresh" : undefined,
  });
  const [current, prior, writer] = entries;
  if (historicalPeer) entries.push(historicalPeer);
  const intent = {
    ...release.archives[0],
    schemaVersion: 2,
    state: "attempted",
    origin: original.records[0],
    tag: decision.channel,
    decision,
  };
  writer.journalBytes = Buffer.from(JSON.stringify(intent) + "\n");
  const previous = JSON.parse(prior.originsBytes);
  const stageReceipt = mode === "stage" || mode === "stale stage";
  const admitted =
    stageReceipt || mode === "stale" ? { ...previous, attempt: "1" } : previous;
  const oldCurrent = fixture(admitted).publicationHistory.history[0];
  if (stageReceipt) {
    const { completed } = retainedStageRerunFixture(fixture(admitted));
    if (mode === "stale stage")
      completed.attempts[1].jobs.jobs[0] = prior.attempts[1].jobs.jobs[0];
    prior.attempts = completed.attempts;
    prior.run = completed.run;
    attachStageReceipt(prior, prior.attempts[1].jobs.jobs[1]);
  }
  if (mode === "fresh") {
    const latest = prior.attempts[1].jobs.jobs[0];
    oldCurrent.attempts[0] = structuredClone(prior.attempts[0]);
    oldCurrent.jobs = oldCurrent.attempts[1].jobs = inventory({
      ...latest,
      status: "in_progress",
      conclusion: null,
      completed_at: null,
      steps: [],
    });
  }
  const completedProvider = fixture(map).stagingProvider;
  for (const entry of [...entries, oldCurrent, completedProvider]) {
    for (const { run } of [entry, ...entry.attempts])
      Object.assign(run, {
        workflow_id: writerWorkflowIds.publish,
        run_number: run.id,
      });
  }
  const carried = publicationSnapshot(
    admitted,
    [oldCurrent, writer, ...(historicalPeer ? [historicalPeer] : [])],
    encode(admitted),
  );
  const proof = authenticatePublicationAttempts(prior.run, prior.attempts);
  const put = (directory, name, data) => {
    const file = join(directory, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, encode(data));
  };
  const acquired = {
    "provider/previous-run.json": prior.attempts.at(-1).run,
    "provider/previous-jobs.json": prior.attempts.at(-1).jobs,
    "provider/previous-upload.json": prior.uploadReceipt,
    "previous-publication/frozen-release/release-manifest.json": release,
    "previous-publication/frozen-release/publication-origins.json": previous,
  };
  for (const directory of [admission, stage])
    for (const [name, value] of Object.entries(acquired))
      put(directory, name, value);
  if (!stageReceipt)
    put(admission, "previous-publication/prewrite-provider.json", proof);
  put(
    admission,
    "previous-publication/provider/previous-run.json",
    writer.attempts[0].run,
  );
  put(
    admission,
    "previous-publication/provider/previous-jobs.json",
    writer.attempts[0].jobs,
  );
  put(
    admission,
    "previous-publication/provider/publication-history.json",
    carried,
  );
  put(
    admission,
    "previous-publication/provider/previous-upload.json",
    writer.uploadReceipt,
  );
  const gh = offlineRuns(entries);
  const download = ({ run, attempt, destination }) => {
    if (historicalPeer && run.id === historicalPeer.run.id) {
      const selected = historicalPeer.attempts[attempt - 1];
      put(
        destination,
        "frozen-release/release-manifest.json",
        JSON.parse(historicalPeer.manifestBytes),
      );
      put(
        destination,
        "frozen-release/publication-origins.json",
        JSON.parse(historicalPeer.originsBytes),
      );
      mkdirSync(join(destination, "staging-journal"));
      writeFileSync(
        join(destination, "staging-journal/core.jsonl"),
        historicalPeer.journalBytes,
      );
      return {
        artifact: historicalPeer.uploadReceipt,
        run: selected.run,
        inventory: selected.jobs,
      };
    }
    assert.equal(run.id, 12);
    const selected = writer.attempts[attempt - 1];
    put(destination, "frozen-release/release-manifest.json", release);
    put(destination, "frozen-release/publication-origins.json", original);
    put(destination, "provider/release-review.json", ownerReview);
    if (providerAttempt)
      put(destination, "provider/run.json", {
        id: Number(ownerReview.candidate.run),
        run_attempt: providerAttempt,
        repository: writer.run.repository,
        head_repository: writer.run.head_repository,
        event: "workflow_dispatch",
        path: ".github/workflows/release-qualification.yml",
        head_branch: "main",
        head_sha: release.source.head,
        status: "completed",
        conclusion: "success",
      });
    mkdirSync(join(destination, "staging-journal"));
    writeFileSync(
      join(destination, "staging-journal/core.jsonl"),
      writer.journalBytes,
    );
    return {
      artifact: writer.uploadReceipt,
      run: selected.run,
      inventory: selected.jobs,
    };
  };
  async function collect(snapshot) {
    const directory = snapshot ? stage : admission;
    const history = await readPublicationHistory(map.run, gh, download, {
      ...collectionInputs(map, snapshot, directory),
      env: { GITHUB_SHA: controller },
      approvedControllers: new Set([controller]),
      intents: [],
      command: () => JSON.stringify({ version: release.version }),
    });
    verifyPublicationHistory(
      release,
      map,
      history,
      snapshot ? "stage" : "admit",
      snapshot,
    );
    return JSON.parse(encode(publicationSnapshot(map, history, encode(map))));
  }
  function stageStart() {
    const provider = fixture(map).stagingProvider;
    const [admit, request] = provider.jobs.jobs;
    Object.assign(request, {
      status: "in_progress",
      conclusion: null,
      completed_at: null,
      steps: [],
    });
    current.attempts[0].jobs = inventory(admit, request);
  }
  return {
    collect,
    archive: (publicationHistory) =>
      verifyRetainedStageHistory(
        map,
        { manifestSha256: manifestSha, originsSha256: hash(encode(map)) },
        release.version,
        {
          stagingProvider: completedProvider,
          publicationHistory,
          journalSha256: hash(writer.journalBytes),
        },
      ),
    carried,
    stageStart,
    proof,
    writer,
    put: (name, value) => put(admission, name, value),
  };
}

test("live collection preserves an independently reacquired historical receipt", async (t) => {
  const { other } = historicalRecovery("absent", {
    receipt: { field: "matching" },
  });
  other.journalBytes = acknowledgedJournal(
    JSON.parse(other.manifestBytes).archives[0],
    JSON.parse(other.originsBytes).records[0],
  );
  const { collect, stageStart, archive } = handoff(t, undefined, {
    historicalPeer: other,
  });
  const snapshot = await collect();
  assert.deepEqual(
    snapshot.history.find((row) => row.run.id === other.run.id).uploadReceipt,
    other.uploadReceipt,
  );
  stageStart();
  await collect(snapshot);
  archive(snapshot);
  other.uploadReceipt.id++;
  await assert.rejects(collect(snapshot), assert.AssertionError);
});

test("supplied candidate provider attempt must match the acquired writer review", async (t) => {
  await handoff(t, undefined, { providerAttempt: 1 }).collect();
  await assert.rejects(
    handoff(t, undefined, { providerAttempt: 2 }).collect(),
    assert.AssertionError,
  );
});

for (const mode of [undefined, "stage", "fresh"])
  test(
    "14 reopens 13 and reacquires 12 with only stage-delivered files: " +
      (mode ?? "admission"),
    async (t) => {
      const { collect, stageStart, writer, archive } = handoff(t, mode);
      const snapshot = await collect();
      assert.deepEqual(
        snapshot.history.find((row) => row.run.id === 12).uploadReceipt,
        writer.uploadReceipt,
      );
      stageStart();
      await collect(snapshot);
      archive(snapshot);
    },
  );

for (const mode of ["stale", "stale stage"]) {
  test(
    "fresh admission 13/2 cannot carry 13/1 through " + mode + " evidence",
    async (t) => {
      const { collect } = handoff(t, mode);
      await assert.rejects(collect(), assert.AssertionError);
    },
  );
}

for (const field of ["workflow_id", "run_number"]) {
  test("current admission changed its " + field, async (t) => {
    const { collect, stageStart, archive } = handoff(t);
    const snapshot = await collect();
    const self = snapshot.history.find((row) => row.run.id === 14);
    for (const { run } of [self, ...self.attempts]) run[field]++;
    stageStart();
    await t.test("stage", async () =>
      assert.rejects(collect(snapshot), assert.AssertionError),
    );
    await t.test("archive", () =>
      assert.throws(() => archive(snapshot), assert.AssertionError),
    );
  });
}

for (const field of ["run", "jobs"]) {
  test(
    "13's carried writer " + field + " differs despite matching receipt",
    async (t) => {
      const { collect, put, writer } = handoff(t);
      const selected = structuredClone(writer.attempts[0]);
      if (field === "run") selected.run.conclusion = "cancelled";
      else selected.jobs.jobs[0].runner_id++;
      put(
        "previous-publication/provider/previous-" + field + ".json",
        selected[field],
      );
      await assert.rejects(collect(), assert.AssertionError);
    },
  );
}

for (const field of ["id", "digest"]) {
  test(
    "13's acquired writer receipt differs from its snapshot by " + field,
    async (t) => {
      const { collect, put, writer } = handoff(t);
      const changed = { ...writer.uploadReceipt };
      if (field === "id") changed.id++;
      else changed.digest = "sha256:" + hash("different writer archive");
      put("previous-publication/provider/previous-upload.json", changed);
      await assert.rejects(collect(), assert.AssertionError);
    },
  );
  test(
    "12's reacquired writer receipt differs from 13's by " + field,
    async (t) => {
      const { collect, writer } = handoff(t);
      if (field === "id") writer.uploadReceipt.id++;
      else writer.uploadReceipt.digest = "sha256:" + hash("changed archive");
      await assert.rejects(collect(), assert.AssertionError);
    },
  );
}

test("13 must carry the complete attempt inventory for writer 12", async (t) => {
  const { collect, put, carried } = handoff(t);
  carried.history.find((row) => row.run.id === 12).attempts = [];
  put("previous-publication/provider/publication-history.json", carried);
  await assert.rejects(collect(), assert.AssertionError);
});

test("initial collection cannot drop a later attempt from the prewrite provider", async (t) => {
  const { collect, put, proof } = handoff(t);
  const run = { ...proof.run, run_attempt: 2 };
  const attempts = [...proof.attempts, { run, jobs: inventory() }];
  put(
    "previous-publication/prewrite-provider.json",
    authenticatePublicationAttempts(run, attempts),
  );
  await assert.rejects(collect(), assert.AssertionError);
});

for (const field of ["attempts", "run_number", "conclusion"]) {
  test("stage rejects changed carried " + field, async (t) => {
    const { collect, stageStart } = handoff(t);
    const snapshot = await collect();
    const row = snapshot.history.find((item) => item.run.id === 13);
    if (field === "attempts") row.attempts = [];
    else
      for (const { run } of [row, ...row.attempts])
        run[field] = field === "run_number" ? 999 : "failure";
    stageStart();
    await assert.rejects(collect(snapshot), assert.AssertionError);
  });
}
