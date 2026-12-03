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
import { bindStagingReconciliation } from "./release-staging-evidence.js";
import {
  latestStageEvidenceNames,
  requiresLatestStageApproval,
} from "./latest-stage-approval.js";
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
import { verifyReleaseManifestMembership } from "./release-coordinates.js";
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
  const downloaded = new Map();
  const download = (run, name) => {
    assert.match(String(run), /^[1-9]\d{0,15}$/u);
    assert.match(name, /^[a-zA-Z0-9._-]+$/u);
    const path = join(scratch, `${run}-${name}`);
    if (downloaded.has(path)) return path;
    gh([
      "run",
      "download",
      String(run),
      "--repo",
      repository,
      "--name",
      name,
      "--dir",
      path,
    ]);
    downloaded.set(path, true);
    return path;
  };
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
  const wasm = contract.kind === "core-only";
  const context = readJson(join(frozen, "continuation.json"));
  const publication = providerFor(
    registry.run,
    registry.jobs,
    registryWorkflow,
    registryJobNames(release.qualificationMatrix),
  );
  const candidate = readProvider(
    context.qualification.run,
    context.qualification.attempt,
    gh,
  );
  const candidateArtifact = producedArtifacts(candidate, { read });
  const candidateEvidence = (
    name,
    os,
    node = release.runtimePolicy.reference,
  ) => {
    if (wasm && !release.promotion)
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
      run: context.qualification.run,
      name,
      download,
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
    }),
    context,
  );
  await verifyRetainedOrigins({
    release,
    context,
    acquire: stagingArtifact,
  });
  const qualified = {
    schemaVersion: wasm ? 3 : 2,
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
    ...(wasm
      ? { wasm: release.wasm, toolManifestSha256: release.toolManifestSha256 }
      : {
          native: {
            source: release.native.source.commit,
            buildSource: release.native.build.workflowCommit,
            buildRun: release.native.build.runId,
          },
        }),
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
  save(
    "publication-provider.json",
    Buffer.from(JSON.stringify(registry, null, 2) + "\n"),
  );
  qualified.evidence["staging-provider.json"] = save(
    "staging-provider.json",
    Buffer.from(JSON.stringify(stage, null, 2) + "\n"),
  );
  evidence("signed-tag.json", join(frozen, "signed-tag.json"));
  const producer = wasm ? readDeclaredProducerInputs(release, frozen) : [];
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
        const reportDirectory =
          kind === "candidate"
            ? await candidateEvidence(artifact, os, node)
            : await registryArtifact(
                `registry (${os}, ${node})`,
                artifact,
                join(scratch, artifact),
              );
        const reportBytes = regularBytes(
          join(reportDirectory, `${kind}-qualification.json`),
        );
        const name = `${kind}-${os}-${node}.json`;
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
              { recipient: true },
            );
      for (const name of readdirSync(recipient))
        evidence(`${prefix}recipient-${os}-${name}`, join(recipient, name));
    }
  }
  for (const os of release.qualificationMatrix.os) {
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
    if (requiresLatestStageApproval(release, qualified.channel)) {
      const { originalReview } = latestStageEvidenceNames;
      assert.ok(
        regularBytes(join(frozen, originalReview)).equals(
          staged.file("provider/release-review.json"),
        ),
        "Stage approval review differs from the original provider artifact",
      );
      for (const name of Object.values(latestStageEvidenceNames))
        evidence(name, join(frozen, name));
    }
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
          bindStagingReconciliation(journal, archive, origin, qualified),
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
  const { wasmSource, nativeSource } = readJson(
    new URL("./release-materials.json", import.meta.url),
  );
  const fromGit = (path) =>
    native("git", ["show", `${releaseCommit(qualified)}:${path}`], {
      encoding: null,
    });
  for (const [name, path] of Object.entries(
    releaseMaterialPaths(qualified.version),
  ))
    qualified.materials[name] = hash(fromGit(path));
  if (wasm) {
    assert.equal(wasmSource.commit, qualified.wasm.source.commit);
    const producer = JSON.parse(fromGit(wasmSource.inputs));
    const { sourceArchive } = producer;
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
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      assert.ok(
        bytes <= 20_000_000,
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
  } else {
    const materials = nativeSource;
    assert.equal(materials.commit, qualified.native.source);
    const nativeDirectory = join(scratch, "native-source");
    gh([
      "release",
      "download",
      materials.release,
      "--repo",
      materials.repository,
      "--pattern",
      materials.filename,
      "--dir",
      nativeDirectory,
    ]);
    const source = join(nativeDirectory, materials.filename);
    const original = regularBytes(source);
    assert.equal(hash(original), materials.sha256);
    gh([
      "release",
      "verify-asset",
      materials.release,
      source,
      "--repo",
      materials.repository,
      "--format",
      "json",
    ]);
    qualified.materials[materials.filename] = save(
      materials.filename,
      original,
    );
  }
  assert.ok(
    process.env.RELEASE_DECISIONS_DIRECTORY,
    "Protected draft decision snapshot is required",
  );
  const decisions = resolve(process.env.RELEASE_DECISIONS_DIRECTORY);
  for (const [name, digest, phase] of [
    ["release-review.json", process.env.REVIEW_SHA, "review"],
    ["release-acceptance.json", process.env.ACCEPTANCE_SHA, "acceptance"],
  ]) {
    const bytes = regularBytes(join(decisions, name));
    verifyReleaseAcceptance(
      bytes,
      digest,
      release,
      qualified.manifestSha256,
      phase,
    );
    qualified.evidence[name] = save(name, bytes);
  }
  if (qualified.decision)
    assert.equal(
      qualified.evidence["release-review.json"],
      qualified.decision.reviewSha256,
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
