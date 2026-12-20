// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { authenticatePublicationAttempts } from "../scripts/publication-attempts.js";
import {
  publicationSummary,
  verifyPublicationHistory,
} from "../scripts/publication-history.js";
import { collectRetainedRunIds } from "../scripts/publication-history-verifier.js";
import { hash } from "../scripts/release-bytes.js";
import { corePackage } from "../scripts/release-identity.js";
import { verifyRetainedStageHistory } from "../scripts/release-staging-evidence.js";
import {
  retainedCoreHistoryFixture,
  retainedStageRerunFixture,
} from "./publication-history-fixture.js";

const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const inventory = (...jobs) => ({ total_count: jobs.length, jobs });
const release = {
  version: "5.0.0",
  source: { head: "a".repeat(40) },
  archives: [
    {
      package: corePackage,
      sha256: hash("core"),
      integrity: "sha512-" + Buffer.alloc(64, 4).toString("base64"),
    },
  ],
};
const manifestBytes = encode(release);
const manifestSha = hash(manifestBytes);
const controller = "b".repeat(40);
const decision = {
  channel: "pilot",
  operationId: "parity",
  reviewSha256: hash("review"),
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

function predecessor(map, kind) {
  const { run, attempts, jobs } = fixture(map).stagingProvider;
  const [admit, stage] = jobs.jobs;
  if (kind === "prewrite") attempts[0].jobs = inventory(admit);
  if (kind === "skipped") {
    stage.conclusion = "skipped";
    stage.steps = [];
  }
  if (kind === "writing") {
    stage.steps[0].conclusion = "success";
    return {
      run,
      attempts,
      jobs: inventory(stage),
      manifestBytes,
      originsBytes: encode(map),
    };
  }
  return { run, attempts, jobs: inventory() };
}

function graph({ middle, changedController, rerun, fault, otherVersion }) {
  const source = changedController ? "c".repeat(40) : controller;
  const second = continuation("13", original, source);
  let map = middle ? continuation("14", second, source) : second;
  const evidence = fixture(map);
  const { publicationHistory } = evidence;
  const [admission] = publicationHistory.history;
  const [, prior] = fixture(second).publicationHistory.history;
  const writer = {
    run: prior.run,
    attempts: prior.attempts,
    jobs: prior.jobs,
    manifestBytes,
    originsBytes: encode(original),
  };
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
  const earlier = middle ? [predecessor(second, middle), writer] : [writer];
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
    earlier.push({
      ...other,
      manifestBytes: Buffer.from(
        JSON.stringify({
          ...release,
          version: otherVersion ?? release.version,
        }),
      ),
      originsBytes: encode({ ...original, run: "15" }),
    });
  }
  if (middle && fault === "later prewrite") {
    const prior = earlier[0];
    prior.run = { ...prior.run, run_attempt: 2 };
    prior.attempts.push({ run: prior.run, jobs: inventory() });
  }
  if (middle && ["queued", "legacy"].includes(fault)) {
    const job = earlier[0].attempts[0].jobs.jobs.at(-1);
    if (fault === "queued")
      Object.assign(job, { status: "queued", conclusion: null });
    else job.name = "publish";
  }
  publicationHistory.history = [admission, ...earlier].map(publicationSummary);
  let active = admission;
  if (rerun) {
    // Live staging sees attempt 2. The archive retains attempt 1's admission.
    const { running, completed } = retainedStageRerunFixture(evidence);
    active = authenticatePublicationAttempts(running.run, running.attempts);
    evidence.stagingProvider = authenticatePublicationAttempts(
      completed.run,
      completed.attempts,
    );
    map = { ...map, attempt: "2" };
  }
  const qualified = {
    manifestSha256: manifestSha,
    originsSha256: hash(encode(map)),
  };
  const archived = JSON.parse(encode(evidence));
  return {
    live: () =>
      verifyPublicationHistory(
        release,
        map,
        [active, ...earlier],
        rerun ? "stage" : "admit",
      ),
    archived: () =>
      verifyRetainedStageHistory(map, qualified, release.version, archived),
    map,
  };
}

for (const [label, options, accepted] of [
  ["canonical unrelated version", { otherVersion: "5.0.1" }, true],
  ["non-main writer", { otherVersion: "5.0.1", fault: "branch" }, false],
  [
    "multiple unrelated writes",
    { otherVersion: "5.0.1", fault: "multiple" },
    false,
  ],
  ["version alias", { otherVersion: "v5.0.0" }, false],
  ["build alias", { otherVersion: "5.0.0+build" }, false],
  [
    "later no-write rerun",
    { middle: "prewrite", fault: "later prewrite" },
    true,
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
      options.middle ? ["13", "12"] : ["12"],
    );
    for (const verify of [live, archived]) {
      await t.test(verify.name, () => {
        if (accepted) verify();
        else assert.throws(verify, assert.AssertionError);
      });
    }
  });
}

test("the producer validates the transitive writer map before recording its digest", () => {
  for (const fault of ["null origin", "wrong review", "channel", "operationId"])
    assert.throws(
      graph({ middle: "prewrite", fault }).live,
      assert.AssertionError,
    );
});
