// SPDX-License-Identifier: AGPL-3.0-only
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { native } from "./commands.js";
import { repositoryPython } from "./python-target.js";
import { artifactLimits } from "./artifact-policy.js";
import { engineIdentityFor } from "../src/engine-identity.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { candidateJobNames } from "./node-matrix.js";
import {
  assertMatrixJobLabel,
  ubuntuRunner,
  windowsRunner,
} from "./runner-policy.js";
import {
  releaseQualificationJobNames,
  releaseQualificationWorkflow,
  verifyReleaseQualificationJob,
  verifyPromotion,
  releaseCommit,
  inactiveQualificationJobs,
} from "./release-qualification.js";
import { registryJobNames, registryWorkflow } from "./release-qualification.js";
import {
  attemptedPublicationJobs,
  authenticatePublicationAttempts,
  assertPublicationRequestsCompleted,
  publicationWorkflow,
  verifyFirstStagingAttempt,
} from "./publication-attempts.js";
import { stagingStepNames } from "./publication-steps.js";
import {
  verifyReleaseAcceptance,
  verifyReviewedCandidate,
} from "./release-acceptance.js";
import { retainedRestoreWaiverKind } from "./restore-reuse.js";
import {
  matchesArchivedCorpusReport,
  retainedArchivePerformance,
} from "./performance-reuse.js";
import { verifyStagedTarballCheck } from "./verify-staged-tarball.js";
import {
  bindStagingReconciliation,
  readStagingJournal,
} from "./release-staging-evidence.js";
import { validatePublicationOrigins } from "./publication-origins.js";
import {
  consumerReleaseIdentity,
  validateConsumer,
  verifyCandidateReportAgainstCiLane,
  verifyRegistryLatest,
} from "./ci-consumer.js";
import {
  reconcileMergedSbom,
  reconcileWasmRuntimeEdges,
  verifiedWasmAuditGraph,
  verifyRecipientSbom,
} from "./distribution-sbom.js";
import {
  releaseContract,
  isCoreLatest,
  releaseChannel,
  recordedReleaseChannel,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import {
  verifyBuildEvidence,
  verifyArchivedRecipientNpmGraphs,
  verifyDistributionRecipientCoverage,
} from "./release-reuse-evidence.js";

export { repository };
export { hash } from "./release-bytes.js";
export const regularBytes = (path, maximum = 64 * 1024 * 1024) =>
  releaseBytes(path, maximum);
export const readJson = (path) =>
  JSON.parse(regularBytes(path, 16 * 1024 * 1024).toString("utf8"));

const sharedMaterialPaths = Object.freeze({
  LICENSE: "LICENSE",
  "THIRD-PARTY-NOTICES.md": "THIRD-PARTY-NOTICES.md",
  "tool-manifest.json": "assets/tool-manifest.json",
});

/** Git owns authored materials. The separately acquired upstream archive has a pin. */
export function releaseMaterialPaths(version) {
  const { backend } = releaseContract(version);
  if (backend === "first-party")
    return {
      LICENSE: "LICENSE",
      NOTICE: "NOTICE",
      "THIRD-PARTY-NOTICES.md": "THIRD-PARTY-NOTICES.md",
      "BSD-3-Clause-WHATWG.txt": "LICENSES/BSD-3-Clause-WHATWG.txt",
      "MIT-eslint-markdown.txt": "LICENSES/MIT-eslint-markdown.txt",
      "MIT-universal-ontology.txt": "LICENSES/MIT-universal-ontology.txt",
      "Unicode-3.0.txt": "LICENSES/Unicode-3.0.txt",
    };
  return backend === "wasm"
    ? {
        ...sharedMaterialPaths,
        NOTICE: "NOTICE",
        "snapper-rust-audit-info.json": "scripts/snapper-rust-audit-info.json",
        "snapper-wasm-build.json": "scripts/snapper-wasm-build.json",
        "snapper-wasm-syft.json": "scripts/snapper-wasm-syft.json",
        "snapper-wasm-syft.patch": "scripts/snapper-wasm-syft.patch",
        "snapper-wasm.patch": "scripts/snapper-wasm.patch",
      }
    : {
        ...sharedMaterialPaths,
        "native-build.json": "assets/native-build.json",
        "native-rights.json": "assets/native-rights.json",
      };
}

const materialPins = readJson(
  new URL("./release-materials.json", import.meta.url),
);

export function formatterReleaseEvidence(qualified) {
  const { backend } = releaseContract(qualified.version);
  if (backend === "first-party")
    return { engine: qualified.engine, engineSources: qualified.engineSources };
  return backend === "wasm"
    ? { wasm: qualified.wasm, toolManifestSha256: qualified.toolManifestSha256 }
    : { native: qualified.native };
}

export function verifyQualification(qualified) {
  const contract = releaseContract(qualified.version);
  const coreOnly = contract.kind === "core-only";
  const wasm = contract.backend === "wasm";
  const firstParty = contract.backend === "first-party";
  assert.ok(
    contract.qualificationSchemaVersions.includes(qualified.schemaVersion),
    "Unsupported qualification reader format",
  );
  const current = qualified.schemaVersion !== 1;
  if (qualified.channel !== undefined) releaseChannel(qualified.channel);
  assert.match(qualified.source, /^[a-f0-9]{40}$/u);
  for (const key of ["manifestSha256", "originsSha256"])
    assert.match(qualified[key], /^[a-f0-9]{64}$/u);
  assert.deepEqual(
    qualified.archives.map(({ package: name }) => name),
    Object.values(contract.members),
    "Qualified archives differ from their release family",
  );
  for (const archive of qualified.archives) {
    assert.equal(
      archive.filename,
      `${archive.package.slice(1).replace("/", "-")}-${qualified.version}.tgz`,
    );
    assert.match(archive.sha256, /^[a-f0-9]{64}$/u);
    assert.match(archive.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/u);
  }
  assert.deepEqual(
    Object.keys(qualified.reports).sort(),
    current
      ? releaseReportNames(qualified.candidate.matrix)
      : [
          "candidate-linux.json",
          "candidate-windows.json",
          "registry-linux.json",
          "registry-windows.json",
        ],
  );
  assert.deepEqual(
    Object.keys(qualified.materials).sort(),
    [
      ...Object.keys(releaseMaterialPaths(qualified.version)),
      ...(firstParty
        ? []
        : [
            (wasm ? materialPins.wasmSource : materialPins.nativeSource)
              .filename,
          ]),
    ].sort(),
  );
  for (const value of Object.values(qualified.materials))
    assert.match(value, /^[a-f0-9]{64}$/u);
  for (const value of Object.values(qualified.reports))
    assert.match(value.sha256, /^[a-f0-9]{64}$/u);
  if (firstParty) {
    for (const field of [
      "native",
      "wasm",
      "toolManifestSha256",
      "wasmEvidence",
    ])
      assert.ok(
        !Object.hasOwn(qualified, field),
        "Unexpected first-party evidence: " + field,
      );
    const sources = qualified.engineSources;
    assert.ok(
      sources && typeof sources === "object" && !Array.isArray(sources),
    );
    const paths = Object.keys(sources);
    assert.ok(paths.length > 0);
    assert.deepEqual(paths, [...paths].sort());
    for (const path of paths) {
      assert.match(path, /^src\/[a-z0-9-]+\.js$/u);
      assert.match(sources[path], /^[a-f0-9]{64}$/u);
    }
    assert.deepEqual(
      qualified.engine,
      engineIdentityFor(qualified.version, sources),
      "First-party engine identity differs from recorded sources",
    );
  } else if (wasm) {
    assert.equal(qualified.native, undefined);
    assert.equal(qualified.wasm?.schemaVersion, 3);
    assert.equal(qualified.wasm.engine?.backend, "wasm");
    assert.match(qualified.wasm.source?.commit, /^[a-f0-9]{40}$/u);
    assert.match(qualified.wasm.engine.wasm?.sha256, /^[a-f0-9]{64}$/u);
    assert.match(qualified.wasm.engine.glue?.sha256, /^[a-f0-9]{64}$/u);
    assert.equal(
      qualified.toolManifestSha256,
      qualified.materials["tool-manifest.json"],
    );
  } else {
    assert.equal(qualified.wasm, undefined);
    assert.match(qualified.native.source, /^[a-f0-9]{40}$/u);
    assert.match(qualified.native.buildSource, /^[a-f0-9]{40}$/u);
    assert.match(qualified.native.buildRun, /^[1-9]\d{0,15}$/u);
  }
  for (const [kind, requiredJobs] of [
    [
      "candidate",
      current
        ? releaseQualificationJobNames(
            qualified.candidate.matrix,
            qualified.candidate.runtimePolicy,
            qualified.candidate.qualificationMode,
            qualified.version,
          )
        : qualified.candidate.matrix
          ? candidateJobNames(
              qualified.candidate.matrix,
              qualified.candidate.runtimePolicy,
            )
          : ["pack", "consumer (windows-latest)", "consumer (ubuntu-24.04)"],
    ],
    [
      "publication",
      current
        ? registryJobNames(qualified.candidate.matrix)
        : [
            "admit",
            "publish",
            "registry (windows-latest)",
            "registry (ubuntu-24.04)",
          ],
    ],
  ]) {
    const expected = qualified[kind];
    assert.match(expected.run, /^[1-9]\d{0,15}$/u);
    assert.match(expected.attempt, /^[1-9]\d{0,15}$/u);
    assert.match(expected.source, /^[a-f0-9]{40}$/u);
    assert.equal(
      expected.workflow,
      current
        ? kind === "candidate"
          ? releaseQualificationWorkflow
          : registryWorkflow
        : `.github/workflows/${kind === "candidate" ? "candidate" : "publish"}.yml`,
    );
    assert.equal(
      expected.event,
      !current && kind === "candidate" ? "push" : "workflow_dispatch",
    );
    assert.equal(new Set(expected.jobs).size, expected.jobs.length);
    const permittedSkips =
      kind === "candidate" && current
        ? inactiveQualificationJobs(
            expected.qualificationMode,
            qualified.version,
          )
        : [];
    assert.deepEqual(
      expected.skippedJobs ?? (coreOnly ? [] : permittedSkips),
      permittedSkips,
      "Skipped release jobs differ from the qualified release family and mode",
    );
    for (const job of requiredJobs) assert.ok(expected.jobs.includes(job));
    const permitted = [
      ...requiredJobs,
      ...(!current && kind === "publication"
        ? ["retained (windows-latest)", "retained (ubuntu-24.04)"]
        : []),
    ];
    assert.ok(expected.jobs.every((job) => permitted.includes(job)));
  }
  if (qualified.promotion) {
    verifyPromotion(
      {
        ...qualified,
        source: {
          head: qualified.source,
          tree: qualified.promotion.tree,
          clean: true,
        },
      },
      qualified.candidate.source,
    );
    assert.equal(qualified.candidate.qualificationMode, "reused");
    for (const name of [
      "build-manifest.json",
      "build-qualification.json",
      "build-package-lock.json",
      "build-distribution-evidence.json",
    ])
      assert.ok(qualified.evidence?.[name], `Missing ${name}`);
  } else assert.equal(qualified.candidate.source, qualified.source);
  if (current) {
    for (const name of [
      "distribution-sbom.cdx.json",
      "distribution-evidence.json",
      "security-evidence.json",
      "public-security-evidence.json",
      "staging-provider.json",
      "publication-history.json",
      "signed-tag.json",
      "release-review.json",
      "release-acceptance.json",
      ...Object.keys(contract.members).flatMap((name) => [
        `stage-${name}.jsonl`,
        `stage-${name}-reconciliation.json`,
      ]),
    ])
      assert.ok(qualified.evidence?.[name], `Missing ${name}`);
    for (const [name, digest] of Object.entries(qualified.evidence)) {
      assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u);
      assert.match(digest, /^[a-f0-9]{64}$/u);
    }
  }
}

function releaseReportSlots(matrix) {
  assert.ok(matrix?.os?.length && matrix?.node?.length);
  const entries = ["candidate", "registry"].flatMap((kind) =>
    matrix.os.flatMap((os) =>
      matrix.node.map((node) => [
        `${kind}-${os}-${node}.json`,
        {
          kind,
          os,
          node,
          platform: os.startsWith("windows-") ? "win32-x64" : "linux-x64",
          qualification:
            kind === "candidate"
              ? "transported candidate archives"
              : "public registry",
        },
      ]),
    ),
  );
  const slots = new Map(entries);
  assert.equal(slots.size, entries.length, "Duplicate release report slots");
  return slots;
}

export function releaseReportNames(matrix) {
  return [...releaseReportSlots(matrix).keys()].sort();
}

/** Use the authenticated build lane as the authority for the candidate report. */
export function verifyPromotedCandidateReport(
  buildReceipt,
  { os, node },
  report,
) {
  const lanes = buildReceipt.lanes.filter(
    ({ lane }) => lane.os === os && lane.node === node,
  );
  assert.equal(
    lanes.length,
    1,
    "Expected one original CI proof lane for the candidate report",
  );
  verifyCandidateReportAgainstCiLane(report, lanes[0].consumer);
}

export function releaseNames(qualified) {
  verifyQualification(qualified);
  return [
    ...qualified.archives.map((a) => a.filename),
    "release-manifest.json",
    "source-sbom.cdx.json",
    "publication-origins.json",
    `markdown-quality-${qualified.version}-source.tar`,
    ...Object.keys(qualified.materials),
    ...Object.keys(qualified.reports),
    "candidate-provider.json",
    "publication-provider.json",
    ...Object.keys(qualified.evidence ?? {}),
    ...(qualified.channel !== undefined ? ["qualification.json"] : []),
  ].sort();
}

/**
 * Authenticate one provider run attempt and its required jobs against the
 * identity recorded at qualification or staging. A staging attempt shares the
 * completed-request rule with finalization; every other workflow must succeed.
 */
export function verifyProvider(provider, expected) {
  const { run, jobs } = provider;
  const staging = expected.workflow === publicationWorkflow;
  assert.equal(run.repository.full_name, repository);
  assert.equal(String(run.id), expected.run);
  assert.equal(String(run.run_attempt), expected.attempt);
  assert.equal(run.head_sha, expected.source);
  assert.equal(run.path, expected.workflow);
  assert.equal(run.event, expected.event);
  assert.equal(run.head_branch, "main");
  assert.equal(run.status, "completed");
  assert.equal(jobs.total_count, jobs.jobs.length);
  if (staging)
    assertPublicationRequestsCompleted(run, jobs, expected.skippedJobs);
  else assert.equal(run.conclusion, "success");
  for (const name of expected.jobs) {
    const matches = jobs.jobs.filter((j) => j.name === name);
    assert.equal(matches.length, 1, "Missing or duplicate required job");
    if (expected.workflow === releaseQualificationWorkflow) {
      if (
        (expected.qualificationMode === "reused" && name === "fresh") ||
        expected.skippedJobs?.includes(name)
      ) {
        assert.equal(matches[0].status, "completed");
        assert.equal(matches[0].conclusion, "skipped");
        assert.equal(matches[0].head_sha, run.head_sha);
        assert.equal(String(matches[0].run_id), expected.run);
        assert.equal(String(matches[0].run_attempt), expected.attempt);
        assert.ok(!matches[0].steps?.length);
        continue;
      }
      verifyReleaseQualificationJob(run, matches[0]);
      continue;
    }
    assert.equal(matches[0].status, "completed");
    if (!staging) assert.equal(matches[0].conclusion, "success");
    assert.equal(String(matches[0].run_id), expected.run);
    assert.equal(String(matches[0].run_attempt), expected.attempt);
    assert.equal(matches[0].head_sha ?? run.head_sha, expected.source);
    if (expected.workflow === registryWorkflow)
      assertMatrixJobLabel(matches[0]);
  }
}

/** Read the original review bound by the archived staging reconciliation. */
export function verifyRetainedStagedReview(
  original,
  origins,
  qualified,
  manifest,
  { stagingProvider, publicationHistory } = {},
) {
  const [origin] = origins.records;
  assert.equal(
    origin.state,
    "retained",
    "Original review requires a retained staging origin",
  );
  assert.ok(
    origins.recovery,
    "Ordinary publication cannot admit mixed origins",
  );
  const { run, attempt, originsSha256 } = origins.recovery;
  assert.match(originsSha256, /^[a-f0-9]{64}$/u);
  assert.ok(stagingProvider, "Missing archived staging provider");
  assert.ok(publicationHistory, "Missing archived publication history");
  const staging = authenticatePublicationAttempts(
    stagingProvider.run,
    stagingProvider.attempts,
  );
  assert.deepEqual(staging.jobs, stagingProvider.jobs);
  assert.equal(staging.run.status, "completed");
  const currentRun = String(staging.run.id);
  const currentAttempt = String(staging.run.run_attempt);
  const currentSource = staging.run.head_sha;
  assert.equal(publicationHistory.schemaVersion, 1);
  assert.equal(publicationHistory.run, currentRun);
  assert.equal(publicationHistory.attempt, currentAttempt);
  assert.equal(publicationHistory.manifestSha256, qualified.manifestSha256);
  assert.equal(publicationHistory.originsSha256, qualified.originsSha256);
  assert.ok(Array.isArray(publicationHistory.history));
  const current = publicationHistory.history.filter(
    (entry) => String(entry.run.id) === currentRun,
  );
  assert.equal(
    current.length,
    1,
    "Missing or ambiguous current publication history",
  );
  verifyFirstStagingAttempt(current[0], {
    publicationRun: currentRun,
    publicationAttempt: currentAttempt,
    head: currentSource,
  });
  const prior = publicationHistory.history.filter(
    (entry) => String(entry.run.id) === run,
  );
  assert.equal(
    prior.length,
    1,
    "Missing or ambiguous recovery publication history",
  );
  const [previous] = prior;
  assert.equal(previous.run.status, "completed");
  assert.equal(previous.run.head_branch, "main");
  assert.equal(previous.run.event, "workflow_dispatch");
  const observed = authenticatePublicationAttempts(
    previous.run,
    previous.attempts,
  );
  const effects = attemptedPublicationJobs({
    total_count: observed.executions.length,
    jobs: observed.executions,
  });
  assert.deepEqual(previous.jobs.jobs, effects);
  assert.equal(previous.jobs.total_count, effects.length);
  assert.equal(
    effects.length,
    1,
    "Recovery requires its exact prior staging effect",
  );
  const [effect] = effects;
  assert.equal(effect.name, "stage");
  assert.equal(String(effect.run_attempt), attempt);
  stagingStepNames(effect, manifest.version);
  assert.equal(previous.manifestSha256, qualified.manifestSha256);
  assert.equal(
    previous.originsSha256,
    originsSha256,
    "Recovery origin-map digest differs from archived history",
  );
  validatePublicationOrigins(
    origins,
    {
      version: qualified.version,
      artifactSource: qualified.source,
      manifestSha: qualified.manifestSha256,
      candidateRun: qualified.candidate.run,
      run: currentRun,
      attempt: currentAttempt,
      controlSource: currentSource,
      recovery: {
        run: String(previous.run.id),
        attempt: String(effect.run_attempt),
        originsSha256: previous.originsSha256,
      },
      decision: qualified.decision,
    },
    manifest.archives,
  );
  const review = verifyReleaseAcceptance(
    Buffer.from(original),
    origin.reviewSha256,
    manifest,
    qualified.manifestSha256,
    "review",
    { historical: true },
  );
  assert.equal(
    String(review.candidate.run),
    String(qualified.candidate.run),
    "Original review candidate run differs from archived qualification",
  );
  return review;
}

export function verifyPayloads(
  qualified,
  directory,
  sourceArchive,
  reviewOptions,
) {
  verifyQualification(qualified);
  const contract = releaseContract(qualified.version);
  const coreOnly = contract.kind === "core-only";
  const wasm = contract.backend === "wasm";
  const firstParty = contract.backend === "first-party";
  const manifestBytes = regularBytes(join(directory, "release-manifest.json"));
  assert.equal(hash(manifestBytes), qualified.manifestSha256);
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.version, qualified.version);
  if (coreOnly) verifyReleaseManifestMembership(manifest, qualified.version);
  assert.equal(manifest.source.head, qualified.source);
  let buildReceipt;
  if (qualified.promotion) {
    assert.deepEqual(manifest.promotion, qualified.promotion);
    assert.equal(releaseCommit(manifest), qualified.candidate.source);
    buildReceipt = verifyBuildEvidence(manifest, directory);
    assert.equal(
      hash(regularBytes(join(directory, "build-package-lock.json"))),
      manifest.source.lockSha256,
    );
  } else assert.equal(manifest.promotion, undefined);
  assert.equal(manifest.source.clean, true);
  assert.deepEqual(qualified.candidate.matrix, manifest.qualificationMatrix);
  assert.deepEqual(qualified.candidate.runtimePolicy, manifest.runtimePolicy);
  if (coreOnly) {
    for (const { name, sha256 } of readDeclaredProducerInputs(
      manifest,
      directory,
    ))
      assert.equal(
        qualified.evidence?.[name],
        sha256,
        `Release evidence does not bind producer original: ${name}`,
      );
  }
  if (firstParty) {
    verifyFirstPartyArchiveInventory(manifest, manifest.archives[0].files);
    assert.deepEqual(
      formatterReleaseEvidence(qualified),
      formatterReleaseEvidence(manifest),
    );
  } else if (wasm) {
    assert.deepEqual(qualified.wasm, manifest.wasm);
    assert.equal(qualified.toolManifestSha256, manifest.toolManifestSha256);
    const pins = materialPins.wasmSource;
    assert.equal(qualified.materials[pins.filename], pins.sha256);
    assert.equal(
      qualified.materials["snapper-wasm.patch"],
      materialPins.retainedWasmPatchSha256[qualified.version] ??
        pins.patch.sha256,
    );
    assert.deepEqual(
      Object.keys(manifest.wasmEvidence).sort(),
      [...pins.archivalEvidence].sort(),
    );
    for (const [name, digest] of Object.entries(manifest.wasmEvidence))
      assert.equal(qualified.evidence[name], digest);
  } else
    assert.deepEqual(qualified.native, {
      source: manifest.native.source.commit,
      buildSource: manifest.native.build.workflowCommit,
      buildRun: manifest.native.build.runId,
    });
  for (const archive of qualified.archives) {
    assert.equal(
      archive.filename,
      `${archive.package.slice(1).replace("/", "-")}-${qualified.version}.tgz`,
    );
    const declared = manifest.archives.find(
      (a) => a.package === archive.package,
    );
    assert.ok(declared);
    for (const key of ["filename", "sha256", "integrity"])
      assert.equal(declared[key], archive[key]);
    const bytes = regularBytes(join(directory, archive.filename));
    verifyArchiveBytes(bytes, archive);
  }
  assert.equal(
    hash(regularBytes(join(directory, manifest.sbom.filename))),
    manifest.sbom.sha256,
  );
  const originsBytes = regularBytes(
    join(directory, "publication-origins.json"),
  );
  assert.equal(hash(originsBytes), qualified.originsSha256);
  const origins = JSON.parse(originsBytes);
  assert.equal(origins.version, qualified.version);
  assert.equal(origins.artifactSource, qualified.source);
  assert.equal(origins.manifestSha, qualified.manifestSha256);
  assert.equal(origins.candidateRun, qualified.candidate.run);
  assert.deepEqual(origins.records, qualified.origins);
  if (coreOnly) {
    assert.equal(origins.schemaVersion, 2);
    assert.deepEqual(origins.decision, qualified.decision);
    assert.equal(qualified.channel, releaseChannel(origins.decision.channel));
  }
  const latest = isCoreLatest(manifest.version, qualified.channel);
  const registryReports = latest ? new Map() : undefined;
  const coreArchive = manifest.archives.find(({ name }) => name === "core");
  const slots =
    qualified.schemaVersion === 1
      ? undefined
      : releaseReportSlots(qualified.candidate.matrix);
  let retainedPerformance;
  for (const [name, expected] of Object.entries(qualified.reports)) {
    const bytes = regularBytes(join(directory, name));
    assert.equal(hash(bytes), expected.sha256);
    const report = JSON.parse(bytes);
    if (latest && name.startsWith("registry-"))
      registryReports.set(name, report);
    if (slots) {
      const slot = slots.get(name);
      const { os, node, kind, qualification } = slot;
      for (const field of ["platform", "node", "qualification"])
        assert.equal(
          expected[field],
          slot[field],
          `Report descriptor differs from the frozen matrix slot ${name}`,
        );
      if (buildReceipt && kind === "candidate")
        verifyPromotedCandidateReport(buildReceipt, slot, report);
      validateConsumer(report, {
        source: qualified.source,
        node,
        os,
        qualification,
        policy: qualified.candidate.runtimePolicy,
        release: consumerReleaseIdentity(
          manifest,
          qualified.promotion && name.startsWith("candidate-")
            ? qualified.promotion.buildManifestSha256
            : qualified.manifestSha256,
          { admittedMembership: true },
        ),
        requireInstalled:
          coreOnly &&
          expected.qualification === "transported candidate archives",
        readRetainedPerformance: () =>
          (retainedPerformance ??= retainedArchivePerformance(
            directory,
            coreArchive,
          ).comparison),
        readMeasuredCorpusEvidence: () => {
          const original = `performance-${os}-qualification.json`;
          assert.equal(
            qualified.evidence?.[original],
            report.performance.reportSha256,
            "Release evidence differs from the original runner report digest",
          );
          return regularBytes(join(directory, original));
        },
        allowsArchivedIncumbent: (reportSha256) =>
          matchesArchivedCorpusReport(
            manifest,
            qualified.manifestSha256,
            os,
            reportSha256,
          ),
      });
    }
    assert.equal(report.passed, true);
    if (qualified.schemaVersion !== 1)
      assert.equal(
        report.manifestSha256,
        qualified.promotion && name.startsWith("candidate-")
          ? qualified.promotion.buildManifestSha256
          : qualified.manifestSha256,
        "Report does not identify its original archive manifest",
      );
    assert.equal(report.version, qualified.version);
    assert.equal(report.candidate, qualified.source);
    assert.equal(report.platform, expected.platform);
    assert.equal(report.qualification, expected.qualification);
    if (expected.node) assert.equal(report.node, `v${expected.node}`);
    assert.equal(
      report.scope,
      undefined,
      "Partial qualification is insufficient",
    );
    for (const archive of qualified.archives) {
      const found = report.records.filter((r) => r.package === archive.package);
      assert.equal(found.length, 1);
      assert.equal(found[0].sha256, archive.sha256);
      assert.equal(found[0].integrity, archive.integrity);
    }
    if (coreOnly)
      assert.equal(
        report.records.filter((record) => Object.hasOwn(record, "package"))
          .length,
        1,
        "Core-only consumer evidence has extra packages",
      );
  }
  const candidateProvider = readJson(
    join(directory, "candidate-provider.json"),
  );
  verifyProvider(candidateProvider, qualified.candidate);
  const publicationProvider = readJson(
    join(directory, "publication-provider.json"),
  );
  verifyProvider(publicationProvider, qualified.publication);
  assert.ok(
    regularBytes(
      join(directory, `markdown-quality-${qualified.version}-source.tar`),
    ).equals(sourceArchive),
    "Source archive must be native git archive of the expected commit",
  );
  for (const [name, sha256] of Object.entries(qualified.materials))
    assert.equal(hash(regularBytes(join(directory, name))), sha256);
  for (const [name, sha256] of Object.entries(qualified.evidence ?? {}))
    assert.equal(hash(regularBytes(join(directory, name))), sha256);
  if (qualified.schemaVersion !== 1) {
    let originalReview;
    for (const archive of manifest.archives) {
      const origin = origins.records.find(
        (entry) => entry.package === archive.package,
      );
      const reconciliation = readJson(
        join(directory, `stage-${archive.name}-reconciliation.json`),
      );
      assert.deepEqual(
        reconciliation,
        bindStagingReconciliation(
          regularBytes(join(directory, `stage-${archive.name}.jsonl`)),
          archive,
          origin,
          qualified,
          reconciliation.originalReview,
        ),
        "Staging journal must be bound to the verified public tuple",
      );
      if (archive.name === "core")
        originalReview = reconciliation.originalReview;
    }
    const review = verifyReleaseAcceptance(
      regularBytes(join(directory, "release-review.json")),
      qualified.evidence["release-review.json"],
      manifest,
      qualified.manifestSha256,
      "review",
      reviewOptions,
    );
    const acceptance = verifyReleaseAcceptance(
      regularBytes(join(directory, "release-acceptance.json")),
      qualified.evidence["release-acceptance.json"],
      manifest,
      qualified.manifestSha256,
      "acceptance",
    );
    assert.equal(
      acceptance.reviewSha256,
      qualified.evidence["release-review.json"],
    );
    if (acceptance.schemaVersion !== 1) {
      for (const key of ["operationId", "controller", "controllerDeltaSha256"])
        assert.equal(acceptance[key], review[key]);
      assert.deepEqual(acceptance.guards, review.guards);
      assert.deepEqual(acceptance.candidate, review.candidate);
      const channel = coreOnly
        ? releaseChannel(qualified.channel)
        : recordedReleaseChannel(qualified.channel);
      verifyRecordedReleaseChannel(review.channel, channel);
      verifyRecordedReleaseChannel(acceptance.channel, channel);
      assert.equal(qualified.decision.reviewSha256, acceptance.reviewSha256);
    }
    if (coreOnly) {
      if (review.readiness.restore.kind === retainedRestoreWaiverKind)
        verifyReviewedCandidate(
          review,
          candidateProvider.run,
          candidateProvider.jobs,
        );
      const [archive] = manifest.archives;
      const [origin] = origins.records;
      const stagedReview =
        originalReview === undefined
          ? review
          : verifyRetainedStagedReview(
              originalReview,
              origins,
              qualified,
              manifest,
              {
                stagingProvider: readJson(
                  join(directory, "staging-provider.json"),
                ),
                publicationHistory: readJson(
                  join(directory, "publication-history.json"),
                ),
              },
            );
      assert.equal(stagedReview.controller, origin.source);
      assert.equal(stagedReview.operationId, qualified.decision.operationId);
      verifyRecordedReleaseChannel(stagedReview.channel, qualified.channel);
      const acknowledgement = readStagingJournal(
        regularBytes(join(directory, "stage-core.jsonl")),
        archive,
        origin,
        qualified,
      ).at(-1);
      const check = acceptance.stagedTarballCheck;
      verifyStagedTarballCheck(
        check,
        archive,
        qualified.manifestSha256,
        acknowledgement,
        stagedReview.acceptedAt,
      );
      const observedAt = Date.parse(check.checkedAt);
      const registryJobs = publicationProvider.jobs.jobs.filter(({ name }) =>
        name.startsWith("registry ("),
      );
      assert.ok(
        registryJobs.length > 0 &&
          registryJobs.every(
            ({ started_at }) => observedAt < Date.parse(started_at),
          ) &&
          observedAt <= Date.parse(acceptance.acceptedAt),
        "Private stage inspection must precede public registry qualification and acceptance",
      );
      if (latest)
        verifyRegistryLatest(
          manifest,
          qualified.originsSha256,
          publicationProvider,
          registryReports,
        );
    }
    assert.equal(
      String(acceptance.publicQualificationRun),
      qualified.publication.run,
    );
    assert.equal(
      String(acceptance.publicQualificationAttempt),
      qualified.publication.attempt,
    );
    for (const name of [
      "distribution-evidence.json",
      "security-evidence.json",
      "public-security-evidence.json",
    ]) {
      const evidence = readJson(join(directory, name));
      assert.equal(evidence.source, qualified.source);
      assert.equal(evidence.manifestSha256, qualified.manifestSha256);
    }
    const distribution = readJson(
      join(directory, "distribution-evidence.json"),
    );
    verifyDistributionRecipientCoverage(manifest, distribution, {
      directory,
      manifestSha256: qualified.manifestSha256,
    });
    if (qualified.promotion) {
      const originalBytes = regularBytes(
        join(directory, "build-distribution-evidence.json"),
      );
      const original = JSON.parse(originalBytes);
      const { reused, manifestSha256, ...retained } = distribution;
      assert.equal(manifestSha256, qualified.manifestSha256);
      assert.equal(reused.run, qualified.promotion.run);
      assert.equal(reused.evidenceSha256, hash(originalBytes));
      assert.equal(
        reused.manifestSha256,
        qualified.promotion.buildManifestSha256,
      );
      assert.deepEqual(
        { ...retained, manifestSha256: reused.manifestSha256 },
        original,
      );
    }
    for (const payload of distribution.payloads)
      assert.equal(
        qualified.evidence[payload.name],
        payload.sha256,
        "Missing or replaced distribution evidence",
      );
    if (wasm) {
      const distributionFile = (name) => regularBytes(join(directory, name));
      const build = JSON.parse(distributionFile("wasm-build-evidence.json"));
      const record = build.files.rustAudit;
      assert.ok(
        build.qualifiedArtifacts === true && build.sbomChainPassed === true,
      );
      assert.equal(build.sourceCommit, manifest.wasm.source.commit);
      assert.deepEqual(build.files.module, manifest.wasm.engine.wasm);
      assert.ok(
        Number.isSafeInteger(record.bytes) &&
          record.bytes > 0 &&
          record.bytes <= 8_388_608,
      );
      const extract = (name) =>
        gunzipSync(distributionFile(name), { maxOutputLength: record.bytes });
      const raw = extract("wasm-embedded-rust-audit.json.gz");
      const graph = verifiedWasmAuditGraph(raw, record);
      assert.ok(
        extract("recipient-rust-audit.json.gz").equals(raw),
        "Recipient Rust adjacency differs from the original audit bytes",
      );
      const coreBom = reconcileWasmRuntimeEdges(
        JSON.parse(distributionFile("core-distribution.cdx.json")),
        graph,
      );
      const [archive] = manifest.archives;
      const component = coreBom.metadata.component;
      assert.equal(component.name, archive.package);
      assert.equal(component.version, archive.version);
      assert.ok(
        component.hashes?.some(
          ({ alg, content }) => alg === "SHA-256" && content === archive.sha256,
        ),
        "Hybrid distribution SBOM does not identify the exact core archive",
      );
      reconcileMergedSbom(
        JSON.parse(distributionFile("distribution-sbom.cdx.json")),
        [coreBom],
      );
      for (const runner of [
        windowsRunner(manifest.runtimePolicy),
        ubuntuRunner(manifest.runtimePolicy),
      ])
        for (const layout of ["root", "isolated"]) {
          const bom = JSON.parse(
            distributionFile(`consumer-${runner}-${layout}.cdx.json`),
          );
          verifyRecipientSbom(
            bom,
            manifest,
            runner.startsWith("windows") ? "win32-x64" : "linux-x64",
          );
          if (bom.components.some(({ purl }) => purl?.startsWith("pkg:cargo/")))
            reconcileWasmRuntimeEdges(bom, graph);
        }
    }
  }
  const names = releaseNames(qualified);
  assert.equal(new Set(names).size, names.length);
  const payloads = names.map((name) => {
    const bytes = regularBytes(join(directory, name));
    return {
      name,
      size: bytes.length,
      sha256: hash(bytes),
      packageSource: qualified.source,
    };
  });
  if (coreOnly)
    verifyArchivedRecipientNpmGraphs(
      directory,
      qualified.manifestSha256,
      qualified.evidence["distribution-evidence.json"],
    );
  return payloads;
}

export function verifyBundle(
  qualified,
  directory,
  sourceArchive,
  reviewOptions,
) {
  const evidence = readJson(join(directory, "release-evidence-manifest.json"));
  if (evidence.schemaVersion === 3)
    return verifyCompactBundle(
      qualified,
      directory,
      sourceArchive,
      evidence,
      reviewOptions,
    );
  const payloads = verifyPayloads(
    qualified,
    directory,
    sourceArchive,
    reviewOptions,
  );
  assert.deepEqual(evidence, {
    schemaVersion: 1,
    repository,
    version: qualified.version,
    tag: `v${qualified.version}`,
    source: qualified.source,
    ...formatterReleaseEvidence(qualified),
    candidate: qualified.candidate,
    publication: qualified.publication,
    origins: qualified.origins,
    payloads,
    scope:
      "Immutable archival of the qualified pilot tuple; stable promotion requires separate exact pilot and recovery acceptance.",
  });
  const bytes = regularBytes(join(directory, "release-evidence-manifest.json"));
  const assets = [
    ...payloads,
    {
      name: "release-evidence-manifest.json",
      size: bytes.length,
      sha256: hash(bytes),
      packageSource: qualified.source,
    },
  ];
  assert.deepEqual(
    readdirSync(directory).sort(),
    assets.map((a) => a.name).sort(),
  );
  // GitHub refuses empty uploads. Keep empty performance stderr in the
  // verified bundle and evidence manifest so the original bytes stay bound.
  return assets.filter(
    (asset) =>
      !(
        asset.size === 0 &&
        asset.name.startsWith("performance-") &&
        asset.name.endsWith(".stderr.txt")
      ),
  );
}

const assetName = (name) =>
  assert.match(name, /^[A-Za-z0-9][A-Za-z0-9._-]{0,240}$/u);
const jsonBytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");

/** Emit an indexed representation after complete verification of the logical flat archive. */
export function compactReleaseBundle(
  qualified,
  directory,
  output,
  sourceArchive,
) {
  verifyBundle(qualified, directory, sourceArchive);
  const original = readJson(join(directory, "release-evidence-manifest.json"));
  assert.equal(original.schemaVersion, 1);
  const standalone = new Set([
    ...qualified.archives.map((archive) => archive.filename),
    `markdown-quality-${qualified.version}-source.tar`,
    ...Object.keys(qualified.materials),
    "release-manifest.json",
    "qualification.json",
    "publication-origins.json",
    "signed-tag.json",
    "release-review.json",
    "release-acceptance.json",
  ]);
  const scratch = mkdtempSync(join(tmpdir(), "markdown-quality-proof-pack-"));
  try {
    mkdirSync(output);
    const members = [],
      assets = [];
    for (const entry of original.payloads) {
      assetName(entry.name);
      const bytes = regularBytes(join(directory, entry.name));
      if (standalone.has(entry.name)) {
        writeFileSync(join(output, entry.name), bytes, { flag: "wx" });
        assets.push(entry);
      } else {
        writeFileSync(join(scratch, entry.name), bytes, { flag: "wx" });
        members.push(entry);
      }
    }
    const zip = "release-evidence.zip";
    native(
      repositoryPython(),
      [
        fileURLToPath(new URL("./pack-artifact.py", import.meta.url)),
        scratch,
        join(output, zip),
        String(artifactLimits.payloadBytes),
      ],
      { timeout: 600000 },
    );
    const bytes = regularBytes(join(output, zip), artifactLimits.payloadBytes);
    assets.push({
      name: zip,
      size: bytes.length,
      sha256: hash(bytes),
      packageSource: qualified.source,
    });
    const index = {
      ...original,
      schemaVersion: 3,
      assets,
      evidence: { filename: zip, members },
    };
    writeFileSync(
      join(output, "release-evidence-manifest.json"),
      jsonBytes(index),
      { flag: "wx" },
    );
    return verifyCompactBundle(qualified, output, sourceArchive, index);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Authenticate the outer ZIP and every logical member, including genuine empty logs. */
function verifyCompactBundle(
  qualified,
  directory,
  sourceArchive,
  evidence,
  reviewOptions,
) {
  assert.equal(evidence.repository, repository);
  assert.equal(evidence.version, qualified.version);
  assert.equal(evidence.source, qualified.source);
  assert.equal(evidence.evidence?.filename, "release-evidence.zip");
  assert.ok(
    Array.isArray(evidence.assets) &&
      evidence.assets.length > 0 &&
      evidence.assets.length <= 4096,
  );
  assert.ok(
    Array.isArray(evidence.evidence.members) &&
      evidence.evidence.members.length > 0 &&
      evidence.evidence.members.length <= 4096,
  );
  const names = new Set();
  let total = 0;
  const admit = (entry) => {
    assetName(entry.name);
    assert.ok(
      !names.has(entry.name.toLowerCase()),
      "Duplicate logical release member",
    );
    names.add(entry.name.toLowerCase());
    assert.ok(Number.isSafeInteger(entry.size) && entry.size >= 0);
    assert.match(entry.sha256, /^[a-f0-9]{64}$/u);
    assert.equal(entry.packageSource, qualified.source);
  };
  for (const entry of evidence.assets) {
    admit(entry);
    const bytes = regularBytes(
      join(directory, entry.name),
      artifactLimits.payloadBytes,
    );
    assert.equal(bytes.length, entry.size);
    assert.equal(hash(bytes), entry.sha256);
  }
  assert.ok(names.has("release-evidence.zip"));
  assert.ok(!names.has("release-evidence-manifest.json"));
  assert.deepEqual(
    readdirSync(directory).sort(),
    [
      ...evidence.assets.map((entry) => entry.name),
      "release-evidence-manifest.json",
    ].sort(),
  );
  for (const entry of evidence.evidence.members) {
    admit(entry);
    total += entry.size;
  }
  assert.ok(
    total <= artifactLimits.payloadBytes,
    "Logical release evidence exceeds the admitted transport budget",
  );
  const scratch = mkdtempSync(join(tmpdir(), "markdown-quality-proof-read-"));
  try {
    const extracted = join(scratch, "proof"),
      logical = join(scratch, "logical");
    mkdirSync(extracted);
    mkdirSync(logical);
    native(
      repositoryPython(),
      [
        fileURLToPath(new URL("./extract-artifact.py", import.meta.url)),
        join(directory, "release-evidence.zip"),
        extracted,
        String(artifactLimits.payloadBytes),
      ],
      { timeout: 600000 },
    );
    assert.deepEqual(
      readdirSync(extracted).sort(),
      evidence.evidence.members.map((entry) => entry.name).sort(),
      "Extra or missing logical evidence member",
    );
    for (const entry of evidence.evidence.members) {
      const bytes = regularBytes(
        join(extracted, entry.name),
        artifactLimits.payloadBytes,
      );
      assert.equal(bytes.length, entry.size);
      assert.equal(hash(bytes), entry.sha256);
      writeFileSync(join(logical, entry.name), bytes, { flag: "wx" });
    }
    for (const entry of evidence.assets.filter(
      (entry) => entry.name !== "release-evidence.zip",
    ))
      writeFileSync(
        join(logical, entry.name),
        regularBytes(join(directory, entry.name)),
        { flag: "wx" },
      );
    const original = { ...evidence, schemaVersion: 1 };
    delete original.assets;
    delete original.evidence;
    writeFileSync(
      join(logical, "release-evidence-manifest.json"),
      jsonBytes(original),
      { flag: "wx" },
    );
    // Reuse the historical logical contract instead of inventing a weaker ZIP-only reader.
    verifyBundle(qualified, logical, sourceArchive, reviewOptions);
    const bytes = regularBytes(
      join(directory, "release-evidence-manifest.json"),
    );
    return [
      ...evidence.assets,
      {
        name: "release-evidence-manifest.json",
        size: bytes.length,
        sha256: hash(bytes),
        packageSource: qualified.source,
      },
    ];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Materialize verified logical members for admission/audits, keeping the outer asset directory immutable. */
export function materializeReleaseBundle(
  qualified,
  directory,
  output,
  sourceArchive,
  reviewOptions,
) {
  const assets = verifyBundle(
    qualified,
    directory,
    sourceArchive,
    reviewOptions,
  );
  const index = readJson(join(directory, "release-evidence-manifest.json"));
  mkdirSync(output);
  const scratch = mkdtempSync(
    join(tmpdir(), "markdown-quality-proof-members-"),
  );
  try {
    if (index.schemaVersion === 3)
      native(
        repositoryPython(),
        [
          fileURLToPath(new URL("./extract-artifact.py", import.meta.url)),
          join(directory, index.evidence.filename),
          scratch,
          String(artifactLimits.payloadBytes),
        ],
        { timeout: 600000 },
      );
    for (const entry of index.payloads) {
      const packed =
        index.schemaVersion === 3 &&
        index.evidence.members.some((member) => member.name === entry.name);
      const bytes = regularBytes(
        join(packed ? scratch : directory, entry.name),
        artifactLimits.payloadBytes,
      );
      assert.equal(bytes.length, entry.size);
      assert.equal(hash(bytes), entry.sha256);
      writeFileSync(join(output, entry.name), bytes, { flag: "wx" });
    }
    return assets;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function verifyInventory(release, assets, allowMissing = false) {
  assert.ok(
    Array.isArray(release.assets) && release.assets.length <= assets.length,
  );
  const missing = new Map(assets.map((a) => [a.name, a]));
  for (const asset of release.assets) {
    const expected = missing.get(asset.name);
    assert.ok(expected, "Unexpected or duplicate release asset");
    assert.equal(asset.state, "uploaded");
    assert.equal(asset.size, expected.size);
    assert.equal(asset.digest, `sha256:${expected.sha256}`);
    missing.delete(asset.name);
  }
  if (!allowMissing)
    assert.equal(missing.size, 0, "Incomplete release inventory");
  return [...missing.values()];
}

import {
  hash,
  releaseBytes,
  verifyArchiveBytes,
  readDeclaredProducerInputs,
} from "./release-bytes.js";
