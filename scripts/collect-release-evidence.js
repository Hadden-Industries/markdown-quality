// SPDX-License-Identifier: AGPL-3.0-only
/** Assemble provider-bound evidence for the existing immutable GitHub release writer. */
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { native } from "./commands.js";
import {
  hash,
  readJson,
  regularBytes,
  repository,
  formatterReleaseEvidence,
  releaseMaterialPaths,
  verifyQualification,
} from "./release-assets.js";
import {
  requireManualControl,
  readProvider,
  providerFor,
  verifyStagingContinuation,
  verifyRetainedOrigins,
} from "./release-continuation.js";
import {
  registryWorkflow,
  registryJobNames,
  releaseCommit,
} from "./release-qualification.js";
import { prepareGithubRelease } from "./prepare-github-release.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import { bindStagingReconciliation } from "./release-staging-evidence.js";
import { acquirePublicationArtifact } from "./publication-artifact.js";
import { readSignedHistoryRefs } from "./release-history.js";
import {
  qualificationArtifactDirectory,
  verifyRetainedDistributionNpmGraphs,
} from "./release-reuse-evidence.js";
import {
  producedArtifacts,
  registryArtifactDimensions,
} from "./release-job-artifacts.js";
import { createQualificationEvidenceReader } from "./github-evidence.js";
import { budgets } from "./qualification-budgets.js";
import {
  isCoreLatest,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { readDeclaredProducerInputs } from "./release-bytes.js";

assert.equal(
  process.argv.length,
  3,
  "Usage: collect-release-evidence.js NEW_OUTPUT_DIRECTORY",
);
requireManualControl(process.env, ".github/workflows/github-release.yml");
const output = resolve(process.argv[2]);
mkdirSync(output);
const input = join(output, "input");
mkdirSync(input);
const scratch = mkdtempSync(join(tmpdir(), "markdown-quality-archive-"));
try {
  const deadline = Date.now() + budgets.collection;
  const gh = (args, options = {}) => {
    const remaining = deadline - Date.now();
    assert.ok(remaining > 0, "Release evidence collection deadline exhausted");
    return native("gh", args, {
      ...options,
      timeout: Math.min(options.timeout ?? remaining, remaining),
    });
  };
  const registry = readProvider(
    process.env.REGISTRY_RUN,
    process.env.REGISTRY_ATTEMPT,
    gh,
  );
  const dimensions = registryArtifactDimensions(registry.jobs);
  const read = createQualificationEvidenceReader(
    process.env.GH_TOKEN,
    "archive",
    dimensions,
    { deadline },
  );
  const registryArtifact = producedArtifacts(registry, { read });
  const frozen = await registryArtifact(
    "admit",
    "public-release-inputs",
    join(scratch, "registry-inputs"),
  );
  const bytes = regularBytes(join(frozen, "release-manifest.json"));
  assert.match(process.env.MANIFEST_SHA, /^[a-f0-9]{64}$/u);
  assert.equal(hash(bytes), process.env.MANIFEST_SHA);
  const release = JSON.parse(bytes);
  const contract = verifyReleaseManifestMembership(release, release.version);
  assert.equal(
    contract.kind,
    "core-only",
    "Current archival requires the core-only release",
  );
  const context = readJson(join(frozen, "continuation.json"));
  const review = regularBytes(join(frozen, "release-review.json"), 48 * 1024);
  const stageReview = verifyReleaseAcceptance(
    review,
    context.origins.decision.reviewSha256,
    release,
    hash(bytes),
    "review",
  );
  const publication = providerFor(
    registry.run,
    registry.jobs,
    registryWorkflow,
    registryJobNames(release.qualificationMatrix),
  );
  const candidate = readProvider(
    stageReview.candidate.run,
    stageReview.candidate.attempt,
    gh,
  );
  const candidateArtifact = producedArtifacts(candidate, { read });
  const candidateEvidence = (
    name,
    os,
    node = release.runtimePolicy.reference,
  ) => {
    if (!release.promotion)
      return candidateArtifact(
        `fresh / product / Qualify ${os} / Node ${node}`,
        name,
        join(scratch, "candidate-" + name),
        {
          fixedName: true,
          producerWorkflow: ".github/workflows/qualification.yml",
        },
      );
    return qualificationArtifactDirectory({
      release,
      frozen,
      name,
    });
  };
  let signed;
  const stagingArtifacts = new Map();
  const stagingArtifact = async ({ run, attempt }) => {
    const key = `${run}/${attempt}`;
    if (!stagingArtifacts.has(key)) {
      assert.match(String(run), /^[1-9]\d{0,15}$/u);
      assert.match(String(attempt), /^[1-9]\d{0,15}$/u);
      const directory = join(scratch, `staging-${run}-${attempt}`);
      const original = await acquirePublicationArtifact({
        runId: run,
        attempt,
        destination: directory,
        read,
        checkpoints: () =>
          (signed ??= readSignedHistoryRefs(
            JSON.parse(process.env.HISTORY_CHECKPOINT || "[]"),
            gh,
            { deadline },
          )),
      });
      stagingArtifacts.set(key, {
        original,
        file: (name) => regularBytes(join(directory, name)),
      });
    }
    return stagingArtifacts.get(key);
  };
  const coreStage = await stagingArtifact(context.staging);
  const stage = readProvider(
    context.staging.run,
    context.staging.attempt,
    gh,
    coreStage.original.publication,
  );
  const originBytes = regularBytes(join(frozen, "publication-origins.json"));
  assert.deepEqual(
    verifyStagingContinuation({
      release,
      manifestSha: hash(bytes),
      origins: { bytes: originBytes },
      originsSha: context.originsSha256,
      candidate,
      stage,
      review: stageReview,
    }),
    context,
  );
  await verifyRetainedOrigins({
    release,
    context,
    acquire: stagingArtifact,
  });
  const qualified = {
    schemaVersion: contract.qualificationSchemaVersions.at(-1),
    ...(context.origins.decision
      ? {
          channel: context.origins.decision.channel,
          decision: context.origins.decision,
        }
      : {}),
    version: release.version,
    source: release.source.head,
    ...(release.promotion ? { promotion: release.promotion } : {}),
    manifestSha256: hash(bytes),
    originsSha256: hash(originBytes),
    archives: release.archives.map(
      ({ package: packageName, filename, sha256, integrity }) => ({
        package: packageName,
        filename,
        sha256,
        integrity,
      }),
    ),
    origins: context.origins.records,
    candidate: {
      ...context.qualification,
      matrix: release.qualificationMatrix,
      runtimePolicy: release.runtimePolicy,
    },
    publication,
    ...formatterReleaseEvidence(release),
    reports: {},
    materials: {},
    evidence: {},
  };
  const save = (name, bytes) => {
    assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u);
    writeFileSync(join(input, name), bytes, { flag: "wx" });
    return hash(bytes);
  };
  const evidence = (name, path) => {
    qualified.evidence[name] = save(name, regularBytes(path));
  };
  for (const name of [
    "release-manifest.json",
    "publication-origins.json",
    "source-sbom.cdx.json",
    ...release.archives.map(({ filename }) => filename),
  ])
    save(name, regularBytes(join(frozen, name)));
  save(
    "candidate-provider.json",
    Buffer.from(JSON.stringify(candidate, null, 2) + "\n"),
  );
  const registryLatestJobs = isCoreLatest(release.version, qualified.channel)
    ? {}
    : undefined;
  qualified.evidence["staging-provider.json"] = save(
    "staging-provider.json",
    Buffer.from(JSON.stringify(stage, null, 2) + "\n"),
  );
  evidence("signed-tag.json", join(frozen, "signed-tag.json"));
  const producer = readDeclaredProducerInputs(release, frozen);
  for (const { name, bytes } of producer)
    qualified.evidence[name] = save(name, bytes);
  if (release.promotion)
    for (const name of [
      "build-manifest.json",
      "build-qualification.json",
      ...(producer.length ? [] : ["build-package-lock.json"]),
    ])
      evidence(name, join(frozen, name));
  for (const kind of ["candidate", "registry"])
    for (const os of release.qualificationMatrix.os)
      for (const node of release.qualificationMatrix.node) {
        const artifact =
          kind === "candidate"
            ? node === release.runtimePolicy.reference
              ? `candidate-${os}`
              : `candidate-${os}-${node}`
            : `registry-${os}-${node}`;
        const name = `${kind}-${os}-${node}.json`;
        const reportDirectory =
          kind === "candidate"
            ? await candidateEvidence(artifact, os, node)
            : await registryArtifact(
                `registry (${os}, ${node})`,
                artifact,
                join(scratch, artifact),
                registryLatestJobs && node === release.runtimePolicy.reference
                  ? {
                      onOriginalJob: (job) => {
                        registryLatestJobs[name] = job;
                      },
                    }
                  : undefined,
              );
        const reportBytes = regularBytes(
          join(reportDirectory, `${kind}-qualification.json`),
        );
        qualified.reports[name] = {
          platform: os.startsWith("windows") ? "win32-x64" : "linux-x64",
          qualification:
            kind === "candidate"
              ? "transported candidate archives"
              : "public registry",
          node,
          sha256: save(name, reportBytes),
        };
      }
  save(
    "publication-provider.json",
    Buffer.from(
      JSON.stringify(
        registryLatestJobs ? { ...registry, registryLatestJobs } : registry,
        null,
        2,
      ) + "\n",
    ),
  );
  const distribution = await candidateArtifact(
    "distribution",
    "release-distribution",
    join(scratch, "distribution"),
  );
  const inventory = readJson(join(distribution, "distribution-evidence.json"));
  await verifyRetainedDistributionNpmGraphs(release, inventory, {
    directory: distribution,
    sourceDirectory: frozen,
    manifestSha256: qualified.manifestSha256,
  });
  for (const { name, sha256 } of inventory.payloads) {
    assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u);
    evidence(name, join(distribution, name));
    assert.equal(qualified.evidence[name], sha256);
  }
  evidence(
    "distribution-evidence.json",
    join(distribution, "distribution-evidence.json"),
  );
  if (release.promotion)
    evidence(
      "build-distribution-evidence.json",
      join(distribution, "build-distribution-evidence.json"),
    );
  for (const [acquire, artifact, prefix] of [
    [candidateArtifact, "release-security", ""],
    [registryArtifact, "public-release-security", "public-"],
  ]) {
    const security = await acquire(
      "security",
      artifact,
      join(scratch, artifact),
    );
    for (const name of readdirSync(security))
      evidence(`${prefix}${name}`, join(security, name));
    for (const os of release.qualificationMatrix.os) {
      const recipient =
        prefix === ""
          ? await candidateEvidence(`recipient-${os}`, os)
          : await registryArtifact(
              `registry (${os}, ${release.runtimePolicy.reference})`,
              `recipient-${os}`,
              join(scratch, `public-recipient-${os}`),
            );
      for (const name of readdirSync(recipient))
        evidence(`${prefix}recipient-${os}-${name}`, join(recipient, name));
    }
  }
  for (const os of release.qualificationMatrix.os) {
    const report = readJson(
      join(input, `candidate-${os}-${release.runtimePolicy.reference}.json`),
    );
    if (report.performance === undefined) continue;
    const performance = await candidateEvidence(`performance-${os}`, os);
    for (const entry of readdirSync(performance, { withFileTypes: true }))
      if (entry.isFile())
        evidence(
          `performance-${os}-${entry.name}`,
          join(performance, entry.name),
        );
  }
  for (const origin of context.origins.records) {
    const archive = release.archives.find(
      ({ package: packageName }) => packageName === origin.package,
    );
    const staged = await stagingArtifact(origin);
    assert.equal(staged.original.run.head_sha, origin.source);
    const journal = staged.file(`staging-journal/${archive.name}.jsonl`);
    qualified.evidence[`stage-${archive.name}.jsonl`] = save(
      `stage-${archive.name}.jsonl`,
      journal,
    );
    const name = `stage-${archive.name}-reconciliation.json`;
    qualified.evidence[name] = save(
      name,
      Buffer.from(
        JSON.stringify(
          bindStagingReconciliation(
            journal,
            archive,
            origin,
            qualified,
            origin.reviewSha256 === qualified.decision.reviewSha256
              ? undefined
              : staged.file("provider/release-review.json").toString("utf8"),
          ),
          null,
          2,
        ) + "\n",
      ),
    );
  }
  qualified.evidence["publication-history.json"] = save(
    "publication-history.json",
    coreStage.file("provider/publication-history.json"),
  );
  const fromGit = (path) =>
    native("git", ["show", `${releaseCommit(qualified)}:${path}`], {
      encoding: null,
    });
  for (const [name, path] of Object.entries(
    releaseMaterialPaths(qualified.version),
  ))
    qualified.materials[name] = hash(fromGit(path));
  if (contract.backend === "wasm") {
    const { wasmSource } = readJson(
      new URL("./release-materials.json", import.meta.url),
    );
    assert.equal(wasmSource.commit, qualified.wasm.source.commit);
    const { sourceArchive } = JSON.parse(fromGit(wasmSource.inputs));
    assert.equal(sourceArchive.file, wasmSource.filename);
    assert.equal(sourceArchive.sha256, wasmSource.sha256);
    const url = `https://codeload.github.com/${wasmSource.repository}/tar.gz/${wasmSource.commit}`;
    assert.equal(sourceArchive.url, url);
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    });
    assert.equal(response.status, 200);
    const chunks = [];
    let receivedBytes = 0;
    for await (const chunk of response.body) {
      receivedBytes += chunk.length;
      assert.ok(
        receivedBytes <= 20_000_000,
        "Corresponding source exceeds its acquisition bound",
      );
      chunks.push(chunk);
    }
    const source = Buffer.concat(chunks);
    assert.equal(hash(source), wasmSource.sha256);
    qualified.materials[wasmSource.filename] = save(
      wasmSource.filename,
      source,
    );
    assert.deepEqual(
      Object.keys(release.wasmEvidence).sort(),
      [...wasmSource.archivalEvidence].sort(),
    );
    for (const name of wasmSource.archivalEvidence) {
      evidence(name, join(frozen, name));
      assert.equal(qualified.evidence[name], release.wasmEvidence[name]);
    }
  }
  const acceptance = ownerDispatchBytes({
    ...process.env,
    REVIEW_JSON: process.env.ACCEPTANCE_JSON,
    REVIEW_SHA: process.env.ACCEPTANCE_SHA,
  });
  verifyReleaseAcceptance(
    acceptance,
    process.env.ACCEPTANCE_SHA,
    release,
    qualified.manifestSha256,
    "acceptance",
  );
  qualified.evidence["release-review.json"] = save(
    "release-review.json",
    review,
  );
  qualified.evidence["release-acceptance.json"] = save(
    "release-acceptance.json",
    acceptance,
  );
  verifyQualification(qualified);
  const current = JSON.parse(
    gh(["api", `repos/${repository}/git/ref/heads/main`]),
  );
  assert.equal(
    current.object.sha,
    process.env.GITHUB_SHA,
    "Control branch advanced during archival preparation",
  );
  prepareGithubRelease(qualified, input, join(output, "bundle"), process.cwd());
  writeFileSync(
    join(output, "qualification.json"),
    JSON.stringify(qualified, null, 2) + "\n",
    { flag: "wx" },
  );
} finally {
  assert.ok(scratch.startsWith(join(tmpdir(), "markdown-quality-archive-")));
  rmSync(scratch, { recursive: true, force: true });
}
