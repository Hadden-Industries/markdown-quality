// SPDX-License-Identifier: AGPL-3.0-only
/** Admit explicit owner decisions about the exact release; never infer them from passing CI. */
import { repository as releaseRepository } from "./release-identity.js";
import assert from "node:assert/strict";
import { verifyWasmReleaseReadiness } from "./wasm-release-readiness.js";
import { verifyFirstPartyReleaseReadiness } from "./first-party-release-readiness.js";
import { hash } from "./release-bytes.js";
import { verifyReleaseQualificationJob } from "./release-qualification.js";
import { retainedRestoreWaiverKind } from "./restore-reuse.js";
import {
  releaseChannel,
  releaseContract,
  releaseVersion,
} from "./release-coordinates.js";

export const reviewDecisions = [
  "semver",
  "security",
  "nativeRights",
  "retention",
];
export const pilotDecisions = ["owlapi", "webvowl", "restoration"];

/** Owner review and acceptance framing is selected by the authenticated release. */
export function ownerDecisionSchemaVersions(version) {
  const { backend } = releaseContract(version);
  if (backend === "first-party") return [4];
  if (backend === "wasm") return [3];
  return [1, 2];
}

/** Bind the reviewed candidate to provider metadata before staging or continuing. */
export function verifyReviewedCandidate(review, run, jobs) {
  assert.equal(
    String(run.id),
    String(review.candidate.run),
    "Candidate qualification run differs from owner review",
  );
  assert.equal(
    String(run.run_attempt),
    String(review.candidate.attempt),
    "Candidate qualification attempt differs from owner review",
  );
  const restore = review.readiness?.restore;
  if (restore?.kind === retainedRestoreWaiverKind) {
    const qualification = jobs?.jobs.filter(({ name }) => name === "qualified");
    assert.equal(
      qualification?.length,
      1,
      "Restore waiver requires the original completed qualification job",
    );
    const [job] = qualification;
    verifyReleaseQualificationJob(run, job);
    const { observedAt } = JSON.parse(restore.observedAssignments);
    assert.ok(
      Date.parse(job.completed_at) <= Date.parse(observedAt),
      "Capture the restore assignment readback after candidate qualification completes",
    );
  }
}

export function verifyReleaseAcceptance(
  bytes,
  digest,
  release,
  manifestSha,
  phase,
  options,
) {
  assert.match(digest, /^[a-f0-9]{64}$/u);
  assert.equal(
    hash(bytes),
    digest,
    "Owner decision digest differs from the explicit dispatch input",
  );
  const record = JSON.parse(bytes);
  const contract = releaseContract(release.version);
  const { backend } = contract;
  const packages = Object.values(contract.members);
  assert.ok(
    ownerDecisionSchemaVersions(release.version).includes(record.schemaVersion),
    "Unsupported owner decision format",
  );
  assert.equal(
    record.phase,
    record.schemaVersion === 1 && phase === "acceptance" ? "pilot" : phase,
  );
  assert.equal(record.version, release.version);
  assert.equal(record.source, release.source.head);
  assert.equal(record.manifestSha256, manifestSha);
  assert.equal(record.owner, "maksymshostak");
  assert.ok(Number.isFinite(Date.parse(record.acceptedAt)));
  const current = record.schemaVersion !== 1;
  assert.ok(
    (current
      ? ["review", "acceptance"]
      : ["review", "pilot", "acceptance"]
    ).includes(phase),
  );
  if (current) {
    releaseVersion(record.version);
    assert.equal(record.repository, releaseRepository);
    assert.match(record.operationId, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u);
    assert.match(record.controller, /^[a-f0-9]{40}$/u);
    assert.match(record.controllerDeltaSha256, /^[a-f0-9]{64}$/u);
    for (const value of [record.candidate?.run, record.candidate?.attempt])
      assert.match(String(value), /^[1-9]\d{0,15}$/u);
    if (record.channel !== undefined) releaseChannel(record.channel);
    for (const key of ["selectedLabels", "defaults"]) {
      assert.deepEqual(
        Object.keys(record.guards[key]).sort(),
        [...packages].sort(),
      );
      for (const value of Object.values(record.guards[key]))
        if (value !== null) releaseVersion(value);
    }
    assert.ok(
      record.guards.githubLatest === null ||
        (Number.isSafeInteger(record.guards.githubLatest) &&
          record.guards.githubLatest > 0),
    );
  }
  const rights =
    backend === "first-party"
      ? "firstPartyRights"
      : backend === "wasm"
        ? "wasmRights"
        : "nativeRights";
  const names =
    phase === "review"
      ? reviewDecisions.map((name) => (name === "nativeRights" ? rights : name))
      : current
        ? []
        : pilotDecisions;
  assert.deepEqual(
    Object.keys(record.decisions ?? {}).sort(),
    [...names].sort(),
  );
  for (const name of names) {
    const decision = record.decisions[name];
    assert.equal(decision.outcome, "accepted", `${name} is not accepted`);
    assert.ok(
      typeof decision.rationale === "string" &&
        decision.rationale.trim().length >= 20,
      `${name} requires a meaningful rationale`,
    );
    assert.ok(
      typeof decision.reviewer === "string" && decision.reviewer.trim(),
    );
    assert.ok(
      Array.isArray(decision.evidence) && decision.evidence.length > 0,
      `${name} has no evidence`,
    );
    for (const evidence of decision.evidence) {
      assert.match(evidence.sha256, /^[a-f0-9]{64}$/u);
      const url = new URL(evidence.url);
      assert.equal(url.protocol, "https:");
      assert.ok(!url.username && !url.password);
    }
  }
  if (phase === "review") {
    assert.equal(
      record.decisions.security.independent,
      true,
      "Independent security review is required",
    );
    assert.equal(
      record.decisions[rights].independent,
      true,
      "Independent formatter rights review is required",
    );
    if (backend === "wasm")
      verifyWasmReleaseReadiness(record, release, manifestSha, options);
    if (backend === "first-party")
      verifyFirstPartyReleaseReadiness(record, release, manifestSha, options);
  } else {
    assert.match(record.reviewSha256, /^[a-f0-9]{64}$/u);
    assert.match(String(record.publicQualificationRun), /^[1-9]\d{0,15}$/u);
    assert.match(String(record.publicQualificationAttempt), /^[1-9]\d{0,15}$/u);
    if (!current)
      for (const name of ["owlapi", "webvowl"])
        assert.equal(record.decisions[name].subject, "exact public npm pilot");
    else {
      // Reject the common nested-field mistake during read-only admission.
      // The archival writer checks the bound contents and live freshness later,
      // including separately approved preflight refreshes of older acceptances.
      assert.ok(
        record.immutabilityObservation &&
          typeof record.immutabilityObservation === "object" &&
          !Array.isArray(record.immutabilityObservation),
        "Acceptance requires a top-level immutabilityObservation",
      );
      // Live adoption and timed rehearsal are optional. A real trial still binds
      // its exact public tuple; an omitted/declined trial cannot fabricate sign-off.
      assert.ok(
        Object.keys(record.trials ?? {}).every((name) =>
          pilotDecisions.includes(name),
        ),
      );
      for (const trial of Object.values(record.trials ?? {})) {
        assert.ok(["accepted", "skipped"].includes(trial.outcome));
        if (trial.outcome === "skipped") assert.ok(trial.reason?.trim());
        else {
          assert.equal(trial.version, release.version);
          assert.equal(trial.manifestSha256, manifestSha);
          assert.ok(Array.isArray(trial.evidence) && trial.evidence.length > 0);
          for (const evidence of trial.evidence)
            assert.match(evidence.sha256, /^[a-f0-9]{64}$/u);
        }
      }
    }
  }
  return record;
}
