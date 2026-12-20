// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { authenticatePublicationAttempts } from "../scripts/publication-attempts.js";
import { verifyPublicationHistory } from "../scripts/publication-history.js";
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
  channel: "next",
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

// The archive keeps digest summaries of prior effects, not their payloads.
function archivedEntry({ run, attempts, jobs, manifestBytes, originsBytes }) {
  return {
    run,
    attempts,
    jobs,
    manifestSha256: manifestBytes ? hash(manifestBytes) : null,
    originsSha256: originsBytes ? hash(originsBytes) : null,
  };
}

function graph({ middle, changedController, rerun, fault }) {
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
  publicationHistory.history = [admission, ...earlier].map(archivedEntry);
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
