// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatterReleaseEvidence,
  releaseMaterialPaths,
  verifyQualification,
} from "../scripts/release-assets.js";
import {
  ownerDecisionSchemaVersions,
  verifyReleaseAcceptance,
} from "../scripts/release-acceptance.js";
import { hash, readDeclaredProducerInputs } from "../scripts/release-bytes.js";
import {
  inactiveQualificationJobs,
  releaseQualificationJobNames,
  registryJobNames,
  registryWorkflow,
  releaseQualificationWorkflow,
} from "../scripts/release-qualification.js";
import { corePackage, repository } from "../scripts/release-identity.js";
import { resolveQualificationMatrix } from "../scripts/node-matrix.js";
import { engineIdentityFor } from "../src/engine-identity.js";
import { pairedReleaseFixture } from "./paired-release-fixture.js";

const manifestSha = "a".repeat(64);
const source = "b".repeat(40);
const integrity = (value) =>
  "sha512-" + Buffer.alloc(64, value).toString("base64");
const coreArchive = {
  package: corePackage,
  sha256: "c".repeat(64),
  integrity: integrity(1),
};
const artifact = {
  version: "5.0.0",
  source,
  manifestSha256: manifestSha,
  coreSha256: coreArchive.sha256,
  coreIntegrity: coreArchive.integrity,
};
const prior = {
  version: "4.0.1",
  source: "bc1039fc0bba3de115980c62551dd8ae9cb04a33",
  manifestSha256:
    "70d1c37c85862d6049d8bbaf9bfb886f2157a73c999af9bdaa6eaa01635b045d",
  coreSha256:
    "c6c3c8c958fb38c6223b60339dbeded18c6b87a1f84d7bce434c301faac52c23",
  coreIntegrity:
    "sha512-g/Fv36Cx0GFCxtCqJaihUGGaoC2MEmM0/FbsFDcEx+cm/kR3NYTWqPsS5wh9mgBNwmzXa4Lv+bfXh7RFV8a9Ww==",
};
const release = {
  version: artifact.version,
  source: { head: source },
  archives: [coreArchive],
};
const moment = "2026-12-01T00:01:00Z";
const earlier = "2026-12-01T00:00:00Z";
const evidence = {
  url: "https://example.test/receipt",
  sha256: "5".repeat(64),
};
const matrix = resolveQualificationMatrix();

function measuredRestore() {
  const observedAssignments = JSON.stringify({
    schemaVersion: 2,
    kind: "pre-stage-core-restore-readback",
    observedAt: earlier,
    candidate: artifact,
    restore: prior,
    assignments: { [corePackage]: prior.version },
  });
  const workload = {
    freshInstall: true,
    offlineLockReplay: true,
    checkAndFormat: true,
  };
  return {
    kind: "measured-core-restore",
    artifact: prior,
    observedAssignments,
    observedAssignmentsSha256: hash(Buffer.from(observedAssignments)),
    platforms: {
      "linux-x64": { ...workload, originalsSha256: "6".repeat(64) },
      "win32-x64": { ...workload, originalsSha256: "7".repeat(64) },
    },
  };
}

function pairedObservation() {
  const decisions = Object.fromEntries(
    Object.entries(pairedReleaseFixture()).map(
      ([
        name,
        { wasmMaxMs, wasmMaxProcessMs, wasmMaxTreeBytes, ...decision },
      ]) => [
        name,
        {
          ...decision,
          candidateMaxMs: wasmMaxMs,
          candidateMaxProcessMs: wasmMaxProcessMs,
          candidateMaxTreeBytes: wasmMaxTreeBytes,
        },
      ],
    ),
  );
  return {
    schemaVersion: 2,
    kind: "paired-first-party-comparison",
    passed: true,
    baseline: prior,
    candidate: artifact,
    laneEvidenceSha256: {
      "ubuntu-26.04-x64": "8".repeat(64),
      "windows-x64": "9".repeat(64),
    },
    workloads: {
      "ubuntu-26.04-x64": decisions,
      "windows-x64": { ...decisions },
    },
  };
}

function setPerformance(record, observation) {
  const bytes = JSON.stringify(observation);
  record.readiness.performanceAdmission = bytes;
  record.readiness.performanceAdmissionSha256 = hash(Buffer.from(bytes));
}

function review() {
  const rationale = "Independent review binds the original release evidence.";
  const record = {
    schemaVersion: 4,
    phase: "review",
    version: artifact.version,
    source,
    manifestSha256: manifestSha,
    owner: "maksymshostak",
    acceptedAt: moment,
    repository,
    operationId: "review-v5",
    controller: "1".repeat(40),
    controllerDeltaSha256: "2".repeat(64),
    candidate: { run: "31", attempt: "1" },
    channel: "latest",
    guards: {
      selectedLabels: { [corePackage]: prior.version },
      defaults: { [corePackage]: prior.version },
      githubLatest: 13,
    },
    decisions: Object.fromEntries(
      ["semver", "security", "firstPartyRights", "retention"].map((name) => [
        name,
        {
          rationale,
          reviewer: "fixture",
          independent: true,
          outcome: "accepted",
          evidence: [evidence],
        },
      ]),
    ),
    readiness: { artifact, restore: measuredRestore() },
  };
  setPerformance(record, pairedObservation());
  return record;
}

const admit = (
  record,
  selected = release,
  phase = "review",
  historical = true,
) => {
  const bytes = Buffer.from(JSON.stringify(record));
  return verifyReleaseAcceptance(
    bytes,
    hash(bytes),
    selected,
    manifestSha,
    phase,
    { historical },
  );
};

test("a later patch can compare with the published baseline while restoring its own predecessor", () => {
  const record = review();
  const version = "5.0.1";
  const candidate = { ...artifact, version };
  const restore = {
    version: "5.0.0",
    source: "d".repeat(40),
    manifestSha256: "8".repeat(64),
    coreSha256: "f".repeat(64),
    coreIntegrity: integrity(2),
  };
  record.version = version;
  record.readiness.artifact = candidate;
  record.guards.defaults[corePackage] = record.guards.selectedLabels[
    corePackage
  ] = restore.version;
  const rehearsal = record.readiness.restore;
  rehearsal.artifact = restore;
  const readback = JSON.parse(rehearsal.observedAssignments);
  const bytes = JSON.stringify({
    ...readback,
    candidate,
    restore,
    assignments: { [corePackage]: restore.version },
  });
  rehearsal.observedAssignments = bytes;
  rehearsal.observedAssignmentsSha256 = hash(Buffer.from(bytes));
  const measured = { ...pairedObservation(), candidate };
  setPerformance(record, measured);
  const selected = { ...release, version };
  assert.deepEqual(admit(record, selected), record);
  for (const baseline of [
    restore,
    { ...prior, source: restore.source },
    { ...prior, coreSha256: restore.coreSha256 },
    { ...prior, coreIntegrity: restore.coreIntegrity },
    { ...prior, manifestSha256: "invalid" },
    { ...prior, manifestSha256: restore.manifestSha256 },
    { ...prior, manifestSha256: candidate.manifestSha256 },
  ]) {
    setPerformance(record, { ...measured, baseline });
    assert.throws(() => admit(record, selected));
  }
});

test("v5 requires exact measured core restore and paired major-release evidence", () => {
  const record = review();
  assert.deepEqual(admit(record), record);
  assert.throws(
    () => admit(record, release, "review", false),
    /4\.0\.1 performance comparison is retired/u,
  );
  const acceptance = {
    ...record,
    phase: "acceptance",
    reviewSha256: "0".repeat(64),
    publicQualificationRun: "32",
    publicQualificationAttempt: "1",
    immutabilityObservation: {},
    decisions: {},
  };
  delete acceptance.readiness;
  assert.deepEqual(admit(acceptance, release, "acceptance"), acceptance);

  const absent = review();
  delete absent.readiness.performanceAdmission;
  delete absent.readiness.performanceAdmissionSha256;
  assert.throws(() => admit(absent), /Performance admission is required/u);

  const mutations = [
    (value) => {
      value.schemaVersion = 3;
    },
    (value) => {
      value.decisions.firstPartyRights.independent = false;
    },
    (value) => {
      value.readiness.restore.kind = "retained-restore-waiver";
    },
    (value) => {
      value.readiness.restore.platforms["win32-x64"].offlineLockReplay = false;
    },
    (value) => {
      value.readiness.restore.observedAssignments += "\n";
    },
    (value) => {
      value.guards.defaults[corePackage] = "4.0.0";
    },
    (value) => {
      const observation = pairedObservation();
      observation.baseline = { ...prior, coreSha256: "a".repeat(64) };
      setPerformance(value, observation);
    },
    (value) => {
      const observation = pairedObservation();
      observation.workloads["windows-x64"]["sdk-dirty-check-32"] = {
        ...observation.workloads["windows-x64"]["sdk-dirty-check-32"],
        upper95: 1.01,
      };
      setPerformance(value, observation);
    },
    (value) => {
      const observation = pairedObservation();
      observation.laneEvidenceSha256["windows-x64"] =
        observation.laneEvidenceSha256["ubuntu-26.04-x64"];
      setPerformance(value, observation);
    },
  ];
  for (const mutate of mutations) {
    const invalid = review();
    mutate(invalid);
    assert.throws(() => admit(invalid));
  }
  assert.deepEqual(ownerDecisionSchemaVersions("3.0.4"), [1, 2]);
  assert.deepEqual(ownerDecisionSchemaVersions("4.0.1"), [3]);
  assert.deepEqual(ownerDecisionSchemaVersions("5.0.0"), [4]);
});

test("v5 qualification keeps core jobs and cannot use archived formatter evidence", () => {
  const jobs = releaseQualificationJobNames(
    matrix,
    undefined,
    "fresh",
    artifact.version,
  );
  assert.ok(jobs.includes("fresh / resolve"));
  assert.ok(jobs.includes("security") && jobs.includes("distribution"));
  assert.ok(!jobs.some((name) => /native \/|wasm-verifiers/u.test(name)));
  assert.ok(
    releaseQualificationJobNames(matrix, undefined, "fresh", "4.0.1").includes(
      "wasm-verifiers / verifiers",
    ),
  );
  assert.deepEqual(inactiveQualificationJobs("reused", artifact.version), [
    "fresh",
  ]);
  assert.deepEqual(inactiveQualificationJobs("reused", "4.0.1"), [
    "fresh",
    "wasm-verifiers",
  ]);
  const engineSources = { "src/engine-identity.js": "b".repeat(64) };
  const engine = engineIdentityFor(artifact.version, engineSources);
  const materials = Object.fromEntries(
    Object.keys(releaseMaterialPaths(artifact.version)).map((name) => [
      name,
      evidence.sha256,
    ]),
  );
  assert.ok(materials["BSD-3-Clause-WHATWG.txt"]);
  assert.equal(materials["tool-manifest.json"], undefined);
  const provider = {
    run: "31",
    attempt: "1",
    source,
    event: "workflow_dispatch",
  };
  const reports = Object.fromEntries(
    ["candidate", "registry"].flatMap((kind) =>
      matrix.os.flatMap((os) =>
        matrix.node.map((node) => [
          `${kind}-${os}-${node}.json`,
          { sha256: evidence.sha256 },
        ]),
      ),
    ),
  );
  const qualified = {
    schemaVersion: 4,
    version: artifact.version,
    source,
    manifestSha256: manifestSha,
    originsSha256: evidence.sha256,
    archives: [
      {
        ...coreArchive,
        filename: "hadden-industries-markdown-quality-5.0.0.tgz",
      },
    ],
    candidate: {
      ...provider,
      matrix,
      workflow: releaseQualificationWorkflow,
      qualificationMode: "fresh",
      jobs,
    },
    publication: {
      ...provider,
      workflow: registryWorkflow,
      jobs: registryJobNames(matrix),
    },
    reports,
    materials,
    evidence: Object.fromEntries(
      [
        "distribution-sbom.cdx.json",
        "distribution-evidence.json",
        "security-evidence.json",
        "public-security-evidence.json",
        "staging-provider.json",
        "publication-history.json",
        "signed-tag.json",
        "release-review.json",
        "release-acceptance.json",
        "stage-core.jsonl",
        "stage-core-reconciliation.json",
      ].map((name) => [name, evidence.sha256]),
    ),
    engine,
    engineSources,
  };
  verifyQualification(qualified);
  assert.deepEqual(formatterReleaseEvidence(qualified), {
    engine,
    engineSources,
  });
  assert.throws(
    () => verifyQualification({ ...qualified, wasm: {} }),
    /first-party evidence/u,
  );
  assert.throws(
    () => verifyQualification({ ...qualified, schemaVersion: 3 }),
    /format/u,
  );
  assert.throws(
    () =>
      verifyQualification({
        ...qualified,
        engineSources: { ...engineSources, "src/other.js": manifestSha },
      }),
    /engine identity/u,
  );
  assert.throws(
    () => readDeclaredProducerInputs({ schemaVersion: 3 }, ""),
    /producer originals/u,
  );
  assert.deepEqual(readDeclaredProducerInputs({ schemaVersion: 2 }, ""), []);
});
