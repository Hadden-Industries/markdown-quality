// SPDX-License-Identifier: AGPL-3.0-only
/** Read-only admission of a public tuple after the owner's staged approvals. */
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "./commands.js";
import {
  assertMatrixJobLabel,
  legacyWindowsRunner,
  ubuntuRunner,
  ubuntuRunnerPattern,
  windowsRunner,
  windowsRunnerPattern,
} from "./runner-policy.js";
import {
  hash,
  readJson,
  repository,
  verifyProvider,
} from "./release-assets.js";
import {
  releaseQualificationJobNames,
  releaseQualificationWorkflow,
  registryWorkflow,
  qualificationMode,
  verifyReleaseQualificationJobs,
  releaseCommit,
  inactiveQualificationJobs,
} from "./release-qualification.js";
import {
  validatePublicationOrigins,
  stagingSteps,
} from "./publication-origins.js";
import { verifyArchiveBytes } from "./release-bytes.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import { stagingStepNames } from "./publication-steps.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import {
  latestStageEvidenceNames,
  observeLatestDefaults,
  requiresLatestStageApproval,
  verifyLatestStageApproval,
  verifyLatestStageTransition,
} from "./latest-stage-approval.js";
import { readPackageTags } from "./release-labels.js";
import { acquirePublicationArtifact } from "./publication-artifact.js";
import { readSignedHistoryRefs } from "./release-history.js";
import {
  readStagingJournal,
  verifyNativeOriginArtifact,
} from "./release-staging-evidence.js";
import {
  releaseContract,
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import {
  assertPublicationRequestsCompleted,
  authenticatePublicationAttempts,
  readPublicationAttempts,
  publicationWorkflow,
} from "./publication-attempts.js";

export function requireManualControl(env, workflow) {
  assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    `${repository}/${workflow}@refs/heads/main`,
  );
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/u);
}

export function providerFor(
  run,
  jobs,
  workflow,
  names,
  attempts,
  mode,
  skippedJobs = [],
) {
  const expected = {
    run: String(run.id),
    attempt: String(run.run_attempt),
    source: run.head_sha,
    workflow,
    event: "workflow_dispatch",
    jobs: names,
    ...(mode ? { qualificationMode: mode } : {}),
    ...(skippedJobs.length ? { skippedJobs } : {}),
  };
  if (workflow === publicationWorkflow && attempts) {
    const observed = authenticatePublicationAttempts(run, attempts);
    assert.equal(run.head_branch, "main");
    assert.equal(run.event, expected.event);
    assert.deepEqual(
      jobs,
      observed.jobs,
      "Staging jobs differ from authenticated attempt history",
    );
    assertPublicationRequestsCompleted(run, jobs, skippedJobs);
  } else verifyProvider({ run, jobs }, expected);
  assert.deepEqual(
    jobs.jobs.map(({ name }) => name).sort(),
    [...names].sort(),
    "Unexpected or omitted release jobs",
  );
  for (const job of jobs.jobs) assert.equal(job.head_sha, run.head_sha);
  if (workflow === publicationWorkflow)
    for (const job of jobs.jobs) assertMatrixJobLabel(job);
  return expected;
}

/** A green staging run is only evidence of requests; public approvals are checked separately. */
export function verifyStagingContinuation({
  release,
  manifestSha,
  origins,
  originsSha,
  candidate,
  stage,
}) {
  assert.equal(hash(Buffer.from(origins.bytes)), originsSha);
  const map = JSON.parse(origins.bytes);
  const wasm = releaseContract(release.version).kind === "core-only";
  if (wasm) {
    verifyReleaseManifestMembership(release, release.version);
    assert.equal(map.schemaVersion, 2);
  }
  assert.equal(release.source.clean, true);
  assert.equal(releaseCommit(release), candidate.run.head_sha);
  verifyReleaseQualificationJobs(candidate.run, candidate.jobs, release);
  const mode = qualificationMode(release, candidate.jobs);
  const qualification = providerFor(
    candidate.run,
    candidate.jobs,
    releaseQualificationWorkflow,
    releaseQualificationJobNames(
      release.qualificationMatrix,
      release.runtimePolicy,
      mode,
      release.version,
    ),
    undefined,
    mode === "legacy" ? undefined : mode,
    wasm ? inactiveQualificationJobs(mode, release.version) : [],
  );
  assert.equal(stage.runnerPolicy?.source, stage.run.head_sha);
  assert.match(stage.runnerPolicy.ubuntu, ubuntuRunnerPattern);
  assert.match(stage.runnerPolicy.windows, windowsRunnerPattern);
  // The original windows-2025 policy used windows-latest for this staging job.
  const retainedWindows =
    stage.runnerPolicy.windows === legacyWindowsRunner
      ? "windows-latest"
      : stage.runnerPolicy.windows;
  const retainedJobs =
    wasm && !map.recovery
      ? ["retained"]
      : [
          `retained (${retainedWindows})`,
          `retained (${stage.runnerPolicy.ubuntu})`,
        ];
  const staging = providerFor(
    stage.run,
    stage.jobs,
    ".github/workflows/publish.yml",
    [
      "admit",
      map.schemaVersion === 2 ? "decision" : "review",
      ...retainedJobs,
      "stage",
    ],
    stage.attempts,
    undefined,
    wasm && !map.recovery ? retainedJobs : [],
  );
  validatePublicationOrigins(
    map,
    {
      version: release.version,
      artifactSource: release.source.head,
      manifestSha,
      candidateRun: qualification.run,
      controlSource: staging.source,
      run: staging.run,
      attempt: staging.attempt,
      recovery: map.recovery,
      ...(map.schemaVersion === 2 ? { decision: map.decision } : {}),
    },
    release.archives,
  );
  if (!wasm) {
    assert.ok(
      map.recovery?.originsSha256,
      "Finalization requires the deliberate core continuation",
    );
    assert.deepEqual(
      map.records.slice(0, 2).map(({ state }) => state),
      ["retained", "retained"],
    );
  } else if (map.recovery)
    assert.match(map.recovery.originsSha256, /^[a-f0-9]{64}$/u);
  const effect = stage.jobs.jobs.find(({ name }) => name === "stage");
  const core = effect.steps.filter(
    ({ name }) => name === stagingStepNames(effect, release.version).at(-1),
  );
  assert.equal(core.length, 1);
  assert.equal(
    core[0].conclusion,
    map.records.at(-1).state === "retained" ? "skipped" : "success",
    "Core stage must succeed once or be retained after public reconciliation",
  );
  return {
    schemaVersion: 2,
    qualification,
    staging,
    manifestSha256: manifestSha,
    originsSha256: originsSha,
    origins: map,
  };
}

export function readProvider(
  runId,
  attempt,
  gh = (args) => native("gh", args),
  retained,
) {
  assert.match(String(runId), /^[1-9]\d{0,15}$/u);
  if (attempt) assert.match(String(attempt), /^[1-9]\d{0,15}$/u);
  if (retained) {
    assert.equal(String(retained.run.id), String(runId));
    assert.equal(String(retained.run.run_attempt), String(attempt));
    return publicationRunnerPolicy(
      authenticatePublicationAttempts(retained.run, retained.attempts),
      gh,
    );
  }
  const path = `repos/${repository}/actions/runs/${runId}${attempt ? `/attempts/${attempt}` : ""}`;
  const run = JSON.parse(gh(["api", path]));
  assert.equal(String(run.id), String(runId));
  if (run.path === publicationWorkflow) {
    return publicationRunnerPolicy(
      readPublicationAttempts(runId, attempt, gh),
      gh,
    );
  }
  const jobs = JSON.parse(
    gh([
      "api",
      `repos/${repository}/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
    ]),
  );
  return { run, jobs };
}

function publicationRunnerPolicy(publication, gh) {
  const source = publication.run.head_sha;
  assert.match(source, /^[a-f0-9]{40}$/u);
  const path = "assets/node-support.json";
  const file = JSON.parse(
    gh(["api", `repos/${repository}/contents/${path}?ref=${source}`]),
  );
  assert.equal(file.path, path);
  assert.equal(file.encoding, "base64");
  const policy = JSON.parse(
    Buffer.from(file.content, "base64").toString("utf8"),
  );
  return {
    ...publication,
    runnerPolicy: {
      source,
      ubuntu: ubuntuRunner(policy),
      windows: windowsRunner(policy),
    },
  };
}

/** Each retained writer is authenticated once before public qualification. */
export async function verifyRetainedOrigins({ release, context, acquire }) {
  const originals = new Map();
  const wasm = releaseContract(release.version).kind === "core-only";
  const retained = wasm
    ? context.origins.records.filter(({ state }) => state === "retained")
    : context.origins.records.slice(0, 2);
  for (const origin of retained) {
    assert.equal(origin.state, "retained");
    originals.set(`${origin.run}/${origin.attempt}`, origin);
  }
  let coreApprovalInputs;
  for (const origin of originals.values()) {
    const { original, file } = await acquire(origin);
    assert.equal(original.run.head_sha, origin.source);
    if (wasm) {
      const originalMap = JSON.parse(
        file("frozen-release/publication-origins.json"),
      );
      assert.equal(
        hash(file("frozen-release/release-manifest.json")),
        context.manifestSha256,
      );
      validatePublicationOrigins(
        originalMap,
        {
          version: release.version,
          artifactSource: release.source.head,
          manifestSha: context.manifestSha256,
          candidateRun: context.origins.candidateRun,
          controlSource: origin.source,
          run: origin.run,
          attempt: origin.attempt,
          recovery: originalMap.recovery,
          decision: originalMap.decision,
        },
        release.archives,
      );
      assert.deepEqual(
        { ...originalMap.records[0], state: "retained" },
        origin,
      );
      const journal = file("staging-journal/core.jsonl");
      readStagingJournal(journal, release.archives[0], origin, {
        decision: context.origins.decision,
        channel: context.origins.decision.channel,
      });
      if (
        requiresLatestStageApproval(release, context.origins.decision.channel)
      )
        coreApprovalInputs = {
          journal,
          reviewBytes: file("provider/release-review.json"),
        };
      continue;
    }
    verifyNativeOriginArtifact({
      release,
      manifestSha: context.manifestSha256,
      continued: context.origins,
      original,
      file,
    });
  }
  return coreApprovalInputs;
}

/** The reusable public job observes the result of owner 2FA with read-only credentials. */
export function admitLatestOwnerApproval(
  { release, context, reviewBytes, journal, env },
  observe = observeLatestDefaults,
) {
  const approval = ownerDispatchBytes({
    ...env,
    REVIEW_JSON: env.STAGE_APPROVAL_JSON,
    REVIEW_SHA: env.STAGE_APPROVAL_SHA,
  });
  const stage = verifyLatestStageApproval(JSON.parse(approval), {
    release,
    manifestSha: context.manifestSha256,
    origin: context.origins.records[0],
    decision: context.origins.decision,
    reviewBytes,
    journal,
  });
  const readback = {
    schemaVersion: 1,
    approvalSha256: hash(approval),
    observation: verifyLatestStageTransition(stage, observe()),
  };
  return { approval, originalReview: reviewBytes, readback };
}

export { verifyRetainedOrigins as verifyRetainedNativeOrigins };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(
    process.argv.length,
    5,
    "Usage: release-continuation.js ARCHIVES PREVIOUS_STAGE PROVIDER_DIRECTORY",
  );
  requireManualControl(process.env, registryWorkflow);
  const [directory, previous, providerDirectory] = process.argv
    .slice(2)
    .map((path) => resolve(path));
  const bytes = readFileSync(join(directory, "release-manifest.json"));
  assert.match(process.env.MANIFEST_SHA, /^[a-f0-9]{64}$/u);
  assert.equal(hash(bytes), process.env.MANIFEST_SHA);
  const release = JSON.parse(bytes);
  assert.deepEqual(
    readFileSync(join(previous, "frozen-release/release-manifest.json")),
    bytes,
  );
  for (const archive of release.archives)
    verifyArchiveBytes(
      readFileSync(join(directory, archive.filename)),
      archive,
    );
  const candidate = readProvider(process.env.CANDIDATE_RUN);
  const retainedPath = join(
    providerDirectory,
    "previous-publication-provider.json",
  );
  const stage = readProvider(
    process.env.STAGING_RUN,
    process.env.STAGING_ATTEMPT,
    undefined,
    existsSync(retainedPath) ? readJson(retainedPath) : undefined,
  );
  const originBytes = readFileSync(
    join(previous, "frozen-release/publication-origins.json"),
  );
  const context = verifyStagingContinuation({
    release,
    manifestSha: hash(bytes),
    origins: { bytes: originBytes },
    originsSha: process.env.ORIGINS_SHA,
    candidate,
    stage,
  });
  const scratch = mkdtempSync(
    join(tmpdir(), "markdown-quality-retained-stages-"),
  );
  let originalCore;
  try {
    let signed;
    originalCore = await verifyRetainedOrigins({
      release,
      context,
      acquire: async (origin) => {
        const destination = join(scratch, `${origin.run}-${origin.attempt}`);
        const original = await acquirePublicationArtifact({
          runId: origin.run,
          attempt: origin.attempt,
          destination,
          checkpoints: () =>
            (signed ??= readSignedHistoryRefs(
              JSON.parse(process.env.HISTORY_CHECKPOINT || "[]"),
            )),
        });
        return {
          original,
          file: (name) => readFileSync(join(destination, name)),
        };
      },
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const api = (path) =>
    JSON.parse(native("gh", ["api", `repos/${repository}/${path}`]));
  assert.equal(
    api("git/ref/heads/main").object.sha,
    process.env.GITHUB_SHA,
    "Control branch advanced after dispatch",
  );
  const reference = api(`git/ref/tags/v${release.version}`);
  assert.equal(reference.object.type, "tag");
  const annotation = api(`git/tags/${reference.object.sha}`);
  verifyReleaseTag(reference, annotation, release);
  if (context.origins.decision) {
    const reviewBytes = readFileSync(
      join(previous, "provider/release-review.json"),
    );
    const review = verifyReleaseAcceptance(
      reviewBytes,
      context.origins.decision.reviewSha256,
      release,
      hash(bytes),
      "review",
    );
    const channel = verifyRecordedReleaseChannel(
      review.channel,
      context.origins.decision.channel,
    );
    if (requiresLatestStageApproval(release, channel)) {
      const evidence = admitLatestOwnerApproval({
        release,
        context,
        env: process.env,
        ...(originalCore ?? {
          reviewBytes,
          journal: readFileSync(join(previous, "staging-journal/core.jsonl")),
        }),
      });
      for (const [part, filename] of Object.entries(latestStageEvidenceNames)) {
        const value = evidence[part];
        writeFileSync(
          join(directory, filename),
          Buffer.isBuffer(value)
            ? value
            : JSON.stringify(value, null, 2) + "\n",
          { flag: "wx" },
        );
      }
    } else {
      assert.ok(
        !process.env.STAGE_APPROVAL_JSON && !process.env.STAGE_APPROVAL_SHA,
      );
      const deadline = performance.now() + 300000;
      for (const archive of release.archives) {
        const tags = readPackageTags(archive.package, { deadline });
        assert.equal(
          tags[channel],
          release.version,
          "Owner approval is not publicly visible",
        );
        assert.equal(
          tags.latest ?? null,
          channel === "latest"
            ? release.version
            : review.guards.defaults[archive.package],
          "Unexpected npm default after staging",
        );
      }
    }
    writeFileSync(join(directory, "release-review.json"), reviewBytes, {
      flag: "wx",
    });
  }
  for (const [name, value] of Object.entries({
    "continuation.json": context,
    "candidate-provider.json": candidate,
    "staging-provider.json": stage,
    "signed-tag.json": { reference, annotation },
  }))
    writeFileSync(
      join(directory, name),
      JSON.stringify(value, null, 2) + "\n",
      { flag: "wx" },
    );
  writeFileSync(join(directory, "publication-origins.json"), originBytes, {
    flag: "wx",
  });
  for (const [name, value] of Object.entries({
    runtimes: JSON.stringify(release.qualificationMatrix),
    reference: release.runtimePolicy.reference,
    "consumer-npm": release.runtimePolicy.consumerNpm,
    source: release.source.head,
    version: release.version,
  }))
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
