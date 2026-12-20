// SPDX-License-Identifier: AGPL-3.0-only
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyFailedNativeStage } from "./release-staging-evidence.js";

import {
  legacyPublicationSteps,
  stagingSteps,
  stagingStepNames,
} from "./publication-steps.js";
import { verifyPrewriteAttempt } from "./publication-attempts.js";
import { inventoryIdentity } from "./github-job-execution.js";
import {
  recordedReleaseChannel,
  releaseStageChannel,
  verifyRecordedReleaseChannel,
  releaseContract,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { validatePublicationOrigins } from "./publication-history-verifier.js";
export { legacyPublicationSteps, stagingSteps, validatePublicationOrigins };
const oid = (value) => assert.match(value, /^[a-f0-9]{40}$/u);
export const invocation = ({ run, attempt }) =>
  `https://github.com/${repository}/actions/runs/${run}/attempts/${attempt}`;

export function planPublicationOrigins({
  release,
  manifestSha,
  candidateRun,
  context,
  previous,
}) {
  const wasm = releaseContract(release.version).kind === "core-only";
  if (wasm) {
    verifyReleaseManifestMembership(release, release.version);
    assert.equal(context.phase, "core-only");
    assert.ok(
      context.decision,
      "A core-only stage requires the reviewed owner decision",
    );
  }
  const recovery = context.recoveryRun
    ? {
        run: String(context.recoveryRun),
        attempt: String(context.recoveryAttempt),
        originsSha256: context.recoveryOriginsSha ?? "",
      }
    : null;
  const expected = {
    version: release.version,
    artifactSource: release.source.head,
    manifestSha,
    candidateRun: String(candidateRun),
    controlSource: context.head,
    run: String(context.publicationRun),
    attempt: String(context.publicationAttempt),
    recovery,
    ...(context.decision ? { decision: { ...context.decision } } : {}),
  };
  if (expected.decision && !recovery)
    expected.decision.channel = releaseStageChannel(
      release.version,
      expected.decision.channel,
    );
  let retained = [];
  if (recovery) {
    assert.ok(
      previous,
      "Recovery requires retained provider and manifest evidence",
    );
    const { run, jobs, manifestBytes, originsBytes } = previous;
    if (wasm)
      assert.ok(
        originsBytes,
        "A core-only recovery requires its authenticated original origin map",
      );
    const prewrite = previous.prewrite;
    if (prewrite) {
      const selected = verifyPrewriteAttempt(prewrite, {
        run: recovery.run,
        attempt: recovery.attempt,
        source: run.head_sha,
      });
      assert.deepEqual(
        inventoryIdentity(jobs),
        inventoryIdentity(selected.jobs),
      );
    }
    assert.equal(String(run.id), recovery.run);
    assert.equal(String(run.run_attempt), recovery.attempt);
    assert.equal(run.repository.full_name, repository);
    assert.equal(run.path, ".github/workflows/publish.yml");
    assert.equal(run.event, "workflow_dispatch");
    assert.equal(run.head_branch, "main");
    assert.equal(
      run.status,
      "completed",
      "Previous publication must be quiescent",
    );
    oid(run.head_sha);
    assert.equal(
      createHash("sha256").update(manifestBytes).digest("hex"),
      manifestSha,
    );
    assert.ok(Array.isArray(jobs.jobs));
    assert.equal(
      jobs.total_count,
      jobs.jobs.length,
      "Truncated previous job evidence",
    );
    const effectJobs = jobs.jobs.filter((job) =>
      ["stage", "publish"].includes(job.name),
    );
    assert.ok(prewrite ? effectJobs.length <= 1 : effectJobs.length === 1);
    const job = effectJobs[0];
    if (wasm)
      assert.ok(
        !job || job.name === "stage",
        "Core-only recovery cannot borrow a legacy publisher",
      );
    const effectSteps =
      job?.name === "stage"
        ? prewrite
          ? stagingSteps
          : stagingStepNames(job, release.version)
        : legacyPublicationSteps;
    if (job) {
      assert.equal(job.status, "completed");
      assert.equal(String(job.run_id), recovery.run);
      assert.equal(String(job.run_attempt), recovery.attempt);
      assert.equal(job.head_sha, run.head_sha);
    }
    let priorRecords;
    if (originsBytes) {
      assert.match(
        recovery.originsSha256,
        /^[a-f0-9]{64}$/u,
        "Approve the previous origin-map digest before recovery",
      );
      assert.equal(
        createHash("sha256").update(originsBytes).digest("hex"),
        recovery.originsSha256,
      );
      const prior = JSON.parse(originsBytes);
      if (wasm) assert.equal(prior.schemaVersion, 2);
      if (prior.schemaVersion === 2 && context.decision) {
        expected.decision.channel = verifyRecordedReleaseChannel(
          context.decision.channel,
          prior.decision.channel,
        );
        assert.equal(prior.decision.operationId, context.decision.operationId);
      }
      validatePublicationOrigins(
        prior,
        {
          ...expected,
          controlSource: run.head_sha,
          run: recovery.run,
          attempt: recovery.attempt,
          recovery: prior.recovery,
          ...(prior.schemaVersion === 2 ? { decision: prior.decision } : {}),
        },
        release.archives,
      );
      if (prior.schemaVersion === 1 && expected.decision)
        expected.decision.channel = verifyRecordedReleaseChannel(
          context.decision.channel,
          recordedReleaseChannel(),
        );
      if (
        context.phase === "core" &&
        !prewrite &&
        job?.name === "stage" &&
        run.conclusion === "failure" &&
        prior.recovery === null
      )
        verifyFailedNativeStage({
          run,
          jobs,
          release,
          origins: prior,
          journalFor: previous.journalFor,
        });
      priorRecords = prior.records;
    } else {
      assert.equal(recovery.originsSha256, "");
      assert.equal(
        run.head_sha,
        release.source.head,
        "Legacy recovery requires the original same-source publisher",
      );
      if (expected.decision)
        expected.decision.channel = verifyRecordedReleaseChannel(
          context.decision.channel,
          recordedReleaseChannel(),
        );
      priorRecords = release.archives.map((archive) => ({
        package: archive.package,
        source: run.head_sha,
        run: recovery.run,
        attempt: recovery.attempt,
        state: "planned",
      }));
    }
    if (prewrite)
      retained = priorRecords.filter((record) => record.state === "retained");
    else
      for (let index = 0; index < release.archives.length; index++) {
        const record = priorRecords[index];
        const steps = job.steps.filter(
          (step) => step.name === effectSteps[index],
        );
        assert.equal(
          steps.length,
          1,
          "Missing or duplicate publication-effect step",
        );
        const step = steps[0];
        assert.equal(step.status, "completed");
        assert.ok(
          ["success", "failure", "cancelled", "skipped", "timed_out"].includes(
            step.conclusion,
          ),
        );
        // Only a never-executed planned effect is eligible for first publication.
        // Any attempted or previously retained effect needs exact registry proof;
        // a 404 cannot turn an unknown outcome into permission to publish again.
        if (record.state === "retained" || step.conclusion !== "skipped")
          retained.push({ ...record, state: "retained" });
      }
  } else {
    assert.ok(!previous);
    assert.ok(!context.recoveryAttempt && !context.recoveryOriginsSha);
    if (!context.decision) assert.equal(release.source.head, context.head);
  }
  const map = {
    schemaVersion: context.decision ? 2 : 1,
    ...expected,
    records: release.archives.map(
      (archive) =>
        retained.find((record) => record.package === archive.package) ?? {
          package: archive.package,
          source: context.head,
          run: expected.run,
          attempt: expected.attempt,
          state: "planned",
          ...(context.decision
            ? { reviewSha256: context.decision.reviewSha256 }
            : {}),
        },
    ),
  };
  return validatePublicationOrigins(map, expected, release.archives);
}
