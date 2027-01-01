// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  acknowledgement,
  nativeCheck,
  qualificationArtifactProvider,
  qualificationDirectoryZip,
  qualificationZip,
} from "./native-upload-fixture.js";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  observeQualification as observe,
  publishCiResult,
  readRawProof,
} from "../scripts/ci-command.js";
import {
  createReceipt as create,
  selectProof,
  verifyProof as verify,
  jobNames,
  repository,
  workflow,
} from "../scripts/ci-proof.js";
import { canonicalJson } from "../src/contracts.js";
import { policyResolverInputsSha256 } from "../src/configuration.js";
import { nodeSupport } from "../scripts/node-matrix.js";
import { verifyArchivedConsumerReports } from "../scripts/release-assets.js";
import { verifyBuildEvidence } from "../scripts/release-reuse-evidence.js";
import {
  createMeasuredCorpusEvidence,
  encodeConsumerLayoutReport,
  validateConsumer,
  verifyMeasuredCorpusEvidence,
} from "../scripts/ci-consumer.js";
import { engineIdentityFor } from "../src/engine-identity.js";
import { snapperEngineIdentity as engine } from "../src/snapper-tool.js";
import {
  assertHostedPlatform,
  hostIdentity,
  pythonVersion,
} from "../scripts/ci-host.js";
import {
  ubuntuRunner,
  ubuntuRunnerPattern,
  windowsRunner,
} from "../scripts/runner-policy.js";
import { budgets } from "../scripts/qualification-budgets.js";
import { nodeMatrixFixture, nextPatchVersion } from "./node-matrix-fixture.js";
import {
  createReleaseReuseReader,
  reuseQualification,
} from "../scripts/release-reuse.js";
import {
  createQualificationEvidenceReader,
  qualificationRequestLimit,
} from "../scripts/github-evidence.js";
import {
  consumerPackage,
  receiptFor,
  verifyFirstPartyConsumerLock,
} from "../scripts/frozen-core-inputs.js";
import {
  releaseContract,
  requiresCorpusMeasurements,
} from "../scripts/release-coordinates.js";
import corpusOracles from "../scripts/performance-oracles.json" with { type: "json" };
import { artifactLimits } from "../scripts/artifact-policy.js";
import {
  example,
  digest,
  encode,
  samples,
  sampleReader,
  resolverFiles,
} from "./generated-corpus-fixture.js";
import {
  consumer as temporaryDirectory,
  measuredCorpusOriginal,
} from "./helpers.js";
import { installedFixture } from "./release-payload-fixture.js";
import { readEvidenceBytes } from "../scripts/download-evidence.js";

// Disposable provider fixtures supply independently authored core metadata.
// Archive transport is exercised separately against actual ZIPs below.
const version = "4.0.0";
const locked = "a".repeat(64);
const coreIdentity = {
  package: "@hadden-industries/markdown-quality",
  sha256: "f".repeat(64),
  integrity: "sha512-" + Buffer.alloc(64).toString("base64"),
};
const toolManifestSha256 = "c".repeat(64);
// The checkout keeps the module that v5 is compared with, not the one 4.0.1
// shipped. Give 4.0.1 its own identity.
const shippedWasm = (version) =>
  corpusOracles.reviewedDiagnosticAdditions[version]?.wasmSha256 ??
  engine.wasmSha256;
const wasmEngine = (version) => ({
  ...engine,
  wasmSha256: shippedWasm(version),
});
const firstPartyEngine = (version) => ({
  backend: "first-party",
  target: "node",
  version,
  sourceSha256: "1".repeat(64),
});
const readRelease = async (_records, ctx) => ({
  async readInstalled(transport) {
    const { bytes } = await readEvidenceBytes(transport);
    const layouts = JSON.parse(bytes);
    return (layout) => layouts[layout];
  },
  release: {
    version,
    source: ctx.sha,
    manifestSha256: "e".repeat(64),
    archives: [{ package: coreIdentity.package, sha256: coreIdentity.sha256 }],
    core: coreIdentity,
    engine,
    toolManifestSha256,
  },
  lockSha256: locked,
});
const createReceipt = (args) => create({ readRelease, ...args });
const verifyProof = (args) => verify({ readRelease, ...args });
const observeQualification = (args) => observe({ readRelease, ...args });

const noWait = async () => {};
const newerPythonVersion = nextPatchVersion(pythonVersion);
const linuxRunner = ubuntuRunner();
const windows = windowsRunner();
const windowsImage = windows.replace("windows-20", "win");
const currentImage = `ubuntu${ubuntuRunnerPattern.exec(linuxRunner)[1]}`;
const otherRunner =
  linuxRunner === "ubuntu-24.04" ? "ubuntu-26.04" : "ubuntu-24.04";
const otherImage = `ubuntu${ubuntuRunnerPattern.exec(otherRunner)[1]}`;

test("v5 CI omits only the archived WASM verifier job from the core proof inventory", () => {
  const matrix = nodeMatrixFixture();
  const wasmJobs = jobNames(matrix, "4.0.1");
  assert.ok(wasmJobs.includes("wasm-verifiers / verifiers"));
  const currentJobs = jobNames(matrix, "5.0.0");
  assert.deepEqual(
    currentJobs,
    wasmJobs.filter((name) => name !== "wasm-verifiers / verifiers"),
  );
  assert.ok(currentJobs.includes("Distribution"));
});

test("v5 layout proof binds the first-party engine without a WASM tool manifest", async () => {
  const version = "5.0.0";
  const f = fixture(1, false, version);
  const [record] = f.records;
  const historical = (await readRelease(f.records, f.ctx)).release;
  const { toolManifestSha256: _legacy, ...common } = historical;
  const release = { ...common, version, engine: firstPartyEngine(version) };
  const validation = {
    ...record.lane,
    source: f.ctx.sha,
    release,
    lockSha256: locked,
    requireInstalled: true,
  };
  assert.equal(validateConsumer(record.consumer, validation), record.consumer);

  const stale = structuredClone(record.consumer);
  stale.records[0].engine = { ...release.engine, sourceSha256: "b".repeat(64) };
  stale.records[0].runtimeQualification.engine = stale.records[0].engine;
  assert.throws(
    () => validateConsumer(stale, validation),
    /Engine differs from the trusted release/u,
  );

  const legacy = structuredClone(record.consumer);
  legacy.records[0].toolManifestSha256 = toolManifestSha256;
  assert.throws(
    () => validateConsumer(legacy, validation),
    /First-party layout cannot carry/u,
  );
});

const buildSource = {
  head: "1".repeat(40),
  tree: "2".repeat(40),
  lockSha256: "b".repeat(64),
  clean: true,
};
const generatedRelease = async (records, ctx, version = "5.0.0") => {
  const {
    release: { toolManifestSha256: _legacy, ...common },
    readInstalled,
    lockSha256,
  } = await readRelease(records, ctx);
  return {
    readInstalled,
    release: {
      ...common,
      version,
      engine: firstPartyEngine(version),
      buildSource,
    },
    lockSha256,
  };
};

test("v5 binds the generated pair to the root, original archive and host on both platforms", async () => {
  for (const version of ["5.0.0", "5.0.1"]) {
    const f = fixture(1, false, version);
    const { release } = await generatedRelease(f.records, f.ctx, version);
    const platforms = [];
    for (const { lane, consumer, host } of f.records) {
      if (lane.node !== nodeSupport.reference) continue;
      platforms.push(consumer.platform);
      const measured = version === "5.0.0";
      const key = measured ? "performance" : "corpusCorrectness";
      const bytes = f.originals.get(lane.os);
      const validation = {
        ...lane,
        source: f.ctx.sha,
        release,
        host,
        lockSha256: locked,
        requireInstalled: true,
        ...(measured && {
          readMeasuredCorpusEvidence: () => bytes,
          readMeasuredCorpusSampleBytes: sampleReader(bytes),
        }),
      };
      const admit = (report, options = {}) =>
        validateConsumer(report, { ...validation, ...options });
      assert.equal(admit(consumer), consumer);
      const legacy = corpusCorrectnessReceipt(
        pythonVersion,
        corpusOracles.firstPartyDiagnosticAdditions,
      );
      for (const change of [
        (r) => delete r[key],
        (r) => (r[key] = legacy),
        (r) => (r[key].corpora.owlapi = legacy.corpora.owlapi),
        (r) => delete r[key].corpora["linked-tree"],
        (r) => (r[key].corpora["large-document"].policySha256 = "a".repeat(64)),
        (r) => (r[key].archiveSha256 = r.manifestSha256),
        (r) => (r[key].source.lockSha256 = locked),
        (r) => (r[key].engine.sourceSha256 = "c".repeat(64)),
        (r) => r[key].corpora["linked-tree"].observations.pop(),
        (r) => (r[measured ? "corpusCorrectness" : "performance"] = legacy),
      ]) {
        const bad = structuredClone(consumer);
        change(bad);
        assert.throws(() => admit(bad), String(change));
      }
      assert.throws(() =>
        admit(consumer, {
          host: { ...host, runtime: { ...host.runtime, icu: "77" } },
        }),
      );
      assert.throws(() =>
        admit(consumer, { host: { ...host, python: newerPythonVersion } }),
      );
      if (!measured) {
        const optional = example("measured", version, undefined, {
          engine: release.engine,
          source: release.buildSource,
          platform: consumer.platform.split("-")[0],
          python: host.python,
          archiveSha256: release.core.sha256,
        });
        const both = { ...consumer, performance: optional.expected };
        const original = {
          readMeasuredCorpusEvidence: () => optional.bytes,
          readMeasuredCorpusSampleBytes: sampleReader(optional.bytes),
        };
        assert.throws(
          () =>
            admit(both, {
              readMeasuredCorpusEvidence: original.readMeasuredCorpusEvidence,
            }),
          /sample/u,
        );
        assert.equal(admit(both, original), both);
        for (const name of ["linked-tree", "large-document"]) {
          const conflicting = structuredClone(both);
          const [untimed] =
            conflicting.corpusCorrectness.corpora[name].observations;
          untimed.resultSha256 = digest("different result for " + name);
          assert.throws(
            () => admit(conflicting, original),
            /untimed and measured result digests differ/u,
            name,
          );
        }
        assert.throws(() => admit(both));
        assert.throws(() =>
          admit({ ...both, corpusCorrectness: undefined }, original),
        );
        assert.throws(() =>
          admit({ ...both, corpusCorrectness: legacy }, original),
        );
        assert.throws(() => admit({ ...both, performance: legacy }, original));
        continue;
      }
      assert.throws(() =>
        admit(consumer, { readMeasuredCorpusEvidence: undefined }),
      );
      assert.throws(() =>
        admit(consumer, {
          readMeasuredCorpusEvidence: () =>
            f.originals.get(f.matrix.os.find((os) => os !== lane.os)),
        }),
      );
      for (const change of [
        (c) => (c.observations[5].engine.sourceSha256 = "3".repeat(64)),
        (c) => c.observations.pop(),
        (c) => c.observedP95Ms--,
        (c) => (c.observations[0].version = "5.0.1"),
      ]) {
        const raw = JSON.parse(bytes);
        const altered = structuredClone(consumer);
        for (const report of [raw, altered.performance])
          change(report.corpora["linked-tree"]);
        const changed = encode(raw);
        altered.performance.reportSha256 = digest(changed);
        assert.throws(
          () => admit(altered, { readMeasuredCorpusEvidence: () => changed }),
          String(change),
        );
      }
    }
    assert.deepEqual(platforms.sort(), ["linux-x64", "win32-x64"]);
  }
});

test("v5 CI and proof reopen the measured upload from the original lane attempt", async (t) => {
  const f = fixture(2, false, "5.0.0");
  const readRelease = (records, ctx) => generatedRelease(records, ctx);
  for (const [index, [os, bytes]] of [...f.originals].entries()) {
    const zip = qualificationZip(
      t,
      { "qualification.json": bytes, ...samples(bytes) },
      artifactLimits.payloadBytes,
    );
    f.performanceUploads.set(os, {
      ...f.records[0].transport,
      id: 650 + index,
      name: "performance-" + os,
      size_in_bytes: zip.length,
      digest: "sha256:" + digest(zip),
    });
    f.bodies.set(650 + index, zip);
  }
  const make = () => proof(f, readRelease);
  const args = await make();
  await verifyProof({ ...args, readRelease });
  const [first, second] = f.performanceUploads.values();
  const aggregate = qualificationZip(t, {
    "qualification.json": f.originals.values().next().value,
  });
  f.bodies.set(first.id, aggregate);
  first.digest = "sha256:" + digest(aggregate);
  first.size_in_bytes = aggregate.length;
  await assert.rejects(make, /large-document-1.stdout.json/u);
  await assert.rejects(
    verifyProof({ ...args, readRelease }),
    /large-document-1.stdout.json/u,
  );
  f.bodies.set(first.id, f.bodies.get(second.id));
  first.digest = second.digest;
  first.size_in_bytes = second.size_in_bytes;
  await assert.rejects(make, /generated/u);
  await assert.rejects(verifyProof({ ...args, readRelease }), /generated/u);
});

test("the 4.0.1 reviewed additions stay pinned exclusively to the archived WASM", () => {
  const f = fixture();
  const { consumer } = f.records.find(
    ({ lane }) => lane.node === nodeSupport.reference,
  );
  const observed = measuredCorpusOriginal(consumer.performance, {
    ...consumer,
    version: "4.0.1",
  });
  const python = consumer.performance.python;
  const encode = () => Buffer.from(JSON.stringify(observed));
  const field = "reviewedDiagnosticAdditionsSha256";
  const historical =
    "9b08aa00ed19115080c71db8b491b5b5da1fdac479c0f6d0327bfa96a6a1dca9";
  observed.corpora.owlapi[field] =
    corpusOracles.firstPartyDiagnosticAdditions.owlapi;
  observed.corpora.webvowl[field] =
    "45bedb5565a2c0d2d8288b5d2f82fee7a14122eab580a142e1845d7f04b830d8";
  const published = {
    ...consumer,
    version: "4.0.1",
    wasmSha256:
      "9281d86b8661bb409e8da429c674933ce2a4aba98733e51112f49c7f5728a6fc",
  };
  assert.throws(
    () => createMeasuredCorpusEvidence(encode(), published, python),
    /owlapi reviewed diagnostic additions/u,
  );
  observed.corpora.owlapi[field] = historical;
  assert.equal(
    createMeasuredCorpusEvidence(encode(), published, python).performance
      .corpora.owlapi[field],
    historical,
  );
  assert.throws(
    () =>
      createMeasuredCorpusEvidence(
        encode(),
        { ...published, wasmSha256: "a".repeat(64) },
        python,
      ),
    /owlapi unexpected diagnostic additions/u,
  );
});

test("v5 cannot select schema 1 even through the historical measured API", () => {
  const f = fixture();
  const { consumer } = f.records.find(
    ({ lane }) => lane.node === nodeSupport.reference,
  );
  const subject = {
    ...consumer,
    version: "5.0.0",
    engine: firstPartyEngine("5.0.0"),
  };
  const observed = measuredCorpusOriginal(consumer.performance, subject);
  for (const [name, corpus] of Object.entries(observed.corpora)) {
    corpus.reviewedDiagnosticAdditionsSha256 =
      corpusOracles.firstPartyDiagnosticAdditions[name];
    for (const sample of corpus.observations) sample.engine = subject.engine;
  }
  assert.throws(
    () =>
      createMeasuredCorpusEvidence(encode(observed), subject, pythonVersion),
    /historical/u,
  );
  assert.throws(
    () => verifyMeasuredCorpusEvidence(consumer.performance, subject),
    /historical/u,
  );
});

test("v5 dedicated consumer lock admits only the root and a dependency-free core", () => {
  const packageName = coreIdentity.package;
  const core = `node_modules/${packageName}`;
  const lock = { packages: { "": {}, [core]: { version: "5.0.0" } } };
  verifyFirstPartyConsumerLock(lock, packageName);
  const extra = structuredClone(lock);
  extra.packages["node_modules/other"] = {};
  assert.throws(
    () => verifyFirstPartyConsumerLock(extra, packageName),
    /first-party consumer lock graph/u,
  );
  lock.packages[core].optionalDependencies = { other: "1.0.0" };
  assert.throws(
    () => verifyFirstPartyConsumerLock(lock, packageName),
    /first-party core lock optionalDependencies/u,
  );
});

test("the actual manual CI record uses the authenticated checkout package and needs no provider credential", async (t) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const directory = await mkdtemp(
    join(tmpdir(), "markdown-quality-manual-ci-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
  const source = git("rev-parse", "HEAD");
  const event = join(directory, "event.json");
  await writeFile(event, "{}\n");
  const output = join(directory, "github-output.txt");
  const needs = Object.fromEntries(
    ["policy", "product", "dependencies", "codeql", "distribution"].map(
      (name) => [name, { result: "success" }],
    ),
  );
  const invoke = (results) =>
    spawnSync(process.execPath, ["scripts/ci-command.js", "record"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: "",
        GITHUB_REPOSITORY: repository,
        GITHUB_REPOSITORY_ID: "11",
        GITHUB_RUN_ID: "71",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: source,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/heads/main",
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: "",
        RUNNER_TEMP: directory,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        NEEDS_JSON: JSON.stringify(results),
      },
    });
  const actual = invoke(needs);
  assert.ifError(actual.error);
  assert.equal(actual.status, 0, actual.stderr);
  assert.equal(JSON.parse(actual.stdout).mode, "FULL");
  assert.equal(await readFile(output, "utf8"), "mode=FULL\n");
  const refused = invoke({
    ...needs,
    dependencies: { result: "skipped" },
  });
  assert.ifError(refused.error);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Unexpected predecessor outcome: dependencies/u);
  assert.equal(await readFile(output, "utf8"), "mode=FULL\n");
});

test("candidate intake accepts the checkout version and refuses the historical rollback target", async () => {
  const script = fileURLToPath(
    new URL("../scripts/qualification-process.js", import.meta.url),
  );
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url)),
  );
  const invoke = (requested) =>
    spawnSync(process.execPath, [script, "current-package", requested], {
      encoding: "utf8",
      windowsHide: true,
    });
  assert.equal(invoke(version).status, 0);
  assert.equal(invoke("3.0.4").status, 1);
});

test("an explicit Windows toolchain lane requires its exact hosted ImageOS", () => {
  const lane = "windows-2025-vs2026";
  const recorded = {
    os: "Windows",
    architecture: "X64",
    image: "win25-vs2026",
    imageVersion: "20261020.1.0",
    python: pythonVersion,
  };
  assert.doesNotThrow(() => assertHostedPlatform(recorded, lane));
  for (const image of ["win25", "win25-vs2022", "win25-vs2026-arm64"])
    assert.throws(
      () => assertHostedPlatform({ ...recorded, image }, lane),
      /image family/u,
    );
  for (const image of ["win25", "win25-vs2026"])
    assert.doesNotThrow(() =>
      assertHostedPlatform({ ...recorded, image }, "windows-2025"),
    );
});

test("the recorded Ubuntu lane owns historical image validation", () => {
  const recorded = {
    os: "Linux",
    architecture: "X64",
    image: otherImage,
    imageVersion: "20261020.1.0",
    python: pythonVersion,
  };
  assert.doesNotThrow(() => assertHostedPlatform(recorded, otherRunner));
  assert.throws(
    () => assertHostedPlatform(recorded, linuxRunner),
    /image family/u,
  );
  assert.throws(
    () => hostIdentity({ CI_OS: otherRunner }),
    /current qualification policy/u,
  );
});

const sha = (character) => character.repeat(40);
function fixture(attempt = 1, fork = false, candidateVersion = version) {
  const contract = releaseContract(candidateVersion);
  const layoutEngine =
    contract.backend === "first-party"
      ? firstPartyEngine(candidateVersion)
      : wasmEngine(candidateVersion);
  const now = Date.parse("2026-10-27T12:00:00Z"),
    repo = { id: 11, full_name: repository, default_branch: "main" };
  const matrix = nodeMatrixFixture();
  const snapshot = {
    commit: sha("1"),
    tree: sha("2"),
    parents: [sha("3"), sha("4")],
    workflow: sha("5"),
  };
  const pr = {
    number: 17,
    state: "closed",
    merged: true,
    merged_at: new Date(now - 100).toISOString(),
    // API 2026-03-10 omits merge_commit_sha from both PR responses.
    base: { ref: "main", sha: sha("3"), repo },
    head: {
      sha: sha("4"),
      repo: fork ? { id: 12, full_name: "contributor/json-quality" } : repo,
    },
  };
  const ctx = {
    repository,
    repositoryId: 11,
    runId: 71,
    runAttempt: attempt,
    sha: snapshot.commit,
    eventName: "pull_request",
    snapshot,
    event: { number: 17, pull_request: pr },
  };
  const run = {
    id: 71,
    run_attempt: attempt,
    check_suite_id: 44,
    repository: repo,
    head_repository: pr.head.repo,
    event: "pull_request",
    path: workflow,
    head_sha: pr.head.sha,
    status: "completed",
    conclusion: "success",
    run_started_at: new Date(now - 10000).toISOString(),
    updated_at: new Date(now - 100).toISOString(),
  };
  const original = jobNames(matrix, candidateVersion).map((name, index) => ({
    id: index + 1,
    check_run_url:
      "https://api.github.com/repos/" +
      repository +
      "/check-runs/" +
      (300 + index),
    name,
    run_id: 71,
    run_attempt: 1,
    head_sha: run.head_sha,
    runner_id: index + 1,
    status: "completed",
    conclusion: "success",
    started_at: new Date(now - 9000).toISOString(),
    completed_at: new Date(now - 2000).toISOString(),
  }));
  const jobs = original.map((value) => ({
    ...value,
    id: value.id + 100,
    run_attempt: attempt,
  }));
  const artifact = {
    id: 501,
    name: "ci-proof-71-1.json",
    size_in_bytes: 4096,
    digest: "sha256:" + "a".repeat(64),
    expired: false,
    created_at: new Date(now - 500).toISOString(),
    expires_at: new Date(now + 86400000).toISOString(),
    workflow_run: {
      id: 71,
      repository_id: 11,
      head_repository_id: pr.head.repo.id,
      head_sha: run.head_sha,
    },
  };
  const hosts = matrix.os.map((lane) => ({
    lane,
    os: lane.startsWith("windows") ? "Windows" : "Linux",
    architecture: "X64",
    image: lane === windows ? windowsImage : currentImage,
    imageVersion: "20261020.1.0",
    python: pythonVersion,
  }));
  const transport = {
    id: 502,
    name: "qualified-producer-1.zip",
    digest: "sha256:" + "d".repeat(64),
    size_in_bytes: 1024,
    workflow_run: {
      id: 71,
      repository_id: 11,
      head_repository_id: pr.head.repo.id,
      head_sha: run.head_sha,
    },
  };
  const records = matrix.os.flatMap((os) =>
    matrix.node.map((node) => ({
      schemaVersion: 2,
      status: "passed",
      repositoryId: 11,
      runId: 71,
      runAttempt: 1,
      snapshot,
      lane: { os, node },
      host: {
        ...hosts.find((host) => host.lane === os),
        node,
        npm: nodeSupport.consumerNpm,
      },
      transport,
      consumer: {
        schemaVersion: contract.consumerReportSchemaVersion,
        passed: true,
        candidate: snapshot.commit,
        node: "v" + node,
        npm: nodeSupport.consumerNpm,
        qualification: "transported candidate archives",
        platform: os.startsWith("windows") ? "win32-x64" : "linux-x64",
        archiveSha256: "e".repeat(64),
        manifestSha256: "e".repeat(64),
        version: candidateVersion,
        archives: [
          { package: coreIdentity.package, sha256: coreIdentity.sha256 },
        ],
        records: ["root", "isolated"].map((layout) => ({
          layout,
          platform: os.startsWith("windows") ? "win32-x64" : "linux-x64",
          installedVersion: candidateVersion,
          allInstalledFileHashesVerified: true,
          frozenTransportedArchiveInstall: true,
          offlineFrozenLockReinstall: true,
          credentialFreeOfflineRuntime: true,
          unchangedDocumentAndConvergentFormatting: true,
          lifecycleScripts: "disabled",
          lockSha256: "a".repeat(64),
          runtimeQualification: { node: "v" + node },
          evidence: {
            filename: layout + "-qualification.json",
            sha256: "b".repeat(64),
          },
        })),
        ...(node === nodeSupport.reference
          ? {
              performance: {
                schemaVersion: 1,
                python: pythonVersion,
                reportSha256: createHash("sha256")
                  .update(`report ${os}`)
                  .digest("hex"),
                corpora: Object.fromEntries(
                  Object.entries(corpusOracles.corpora).map(
                    ([name, pinned]) => [
                      name,
                      {
                        observations: Array.from({ length: 6 }, () => ({
                          elapsedMs: 1000,
                          peakTreeBytes: 1234,
                          activeDescendants: 0,
                          resultSha256: createHash("sha256")
                            .update(`result ${name}`)
                            .digest("hex"),
                        })),
                        completeDiagnosticAndSelectedSourceParity: true,
                        manifestSha256: pinned.manifestSha256,
                        incumbentResultSha256WithoutVersion:
                          pinned.resultSha256WithoutVersion,
                        observedP95Ms: 1000,
                        peakTreeBytes: 1234,
                      },
                    ],
                  ),
                ),
              },
            }
          : {}),
      },
    })),
  );
  const consumerTransport = {
    ...transport,
    id: 503,
    name: "qualified-consumer-1.zip",
  };
  const installedOriginals = new Map();
  const originals = new Map(),
    performanceUploads = new Map();
  for (const [index, record] of records.entries()) {
    record.consumerTransport = consumerTransport;
    const id = 520 + index;
    const name = `installed-${record.lane.os}-${record.lane.node}-${record.runAttempt}.zip`;
    if (
      contract.backend === "first-party" &&
      record.lane.node === nodeSupport.reference
    ) {
      const mode = candidateVersion === "5.0.0" ? "measured" : "correctness";
      const { expected, bytes, subject } = example(
        mode,
        candidateVersion,
        undefined,
        {
          engine: layoutEngine,
          source: buildSource,
          python: pythonVersion,
          platform: record.consumer.platform.split("-")[0],
          archiveSha256: coreIdentity.sha256,
        },
      );
      record.host.runtime = subject.runtime;
      Object.assign(record.consumer.records[0], {
        runtime: { ...subject.runtime },
        python: pythonVersion,
      });
      delete record.consumer.performance;
      record.consumer[
        mode === "measured" ? "performance" : "corpusCorrectness"
      ] = structuredClone(expected);
      originals.set(record.lane.os, bytes);
    }
    for (const layout of record.consumer.records) {
      const window = {
        requestSha256: "1".repeat(64),
        windowSha256: "2".repeat(64),
        receipts: Array.from({ length: 6 }, (_value, index) =>
          String(index + 3).repeat(64),
        ),
      };
      layout.engine = layoutEngine;
      layout.runtimeQualification.engine = layoutEngine;
      if (contract.backend === "wasm")
        layout.toolManifestSha256 = toolManifestSha256;
      layout.installedQualification = {
        layout: layout.layout,
        platform: layout.platform,
        node: `v${record.lane.node}`,
        source: snapshot.commit,
        manifestSha256: record.consumer.manifestSha256,
        coreSha256: coreIdentity.sha256,
        coreIntegrity: coreIdentity.integrity,
        lockSha256: locked,
        packageReceiptSha256: "e".repeat(64),
        sdk: window,
        cli: window,
      };
      const { evidence, ...result } = layout;
      layout.evidence.sha256 = createHash("sha256")
        .update(
          encodeConsumerLayoutReport(result, {
            version: candidateVersion,
            source: snapshot.commit,
            node: record.lane.node,
          }),
        )
        .digest("hex");
    }
    const bytes = Buffer.from(
      canonicalJson(
        Object.fromEntries(
          record.consumer.records.map(({ layout, installedQualification }) => [
            layout,
            installedQualification,
          ]),
        ),
      ),
    );
    installedOriginals.set(id, bytes);
    record.installedTransport = {
      ...transport,
      id,
      name,
      size_in_bytes: bytes.length,
      digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    };
  }
  const needs = Object.fromEntries(
    ["policy", "product", "dependencies", "codeql", "distribution"].map(
      (name) => [name, { result: "success" }],
    ),
  );
  const main = {
    ...ctx,
    runId: 72,
    runAttempt: 1,
    sha: sha("6"),
    snapshot: { ...snapshot, commit: sha("6") },
    eventName: "push",
    event: {
      ref: "refs/heads/main",
      after: sha("6"),
      before: sha("3"),
      forced: false,
      created: false,
      deleted: false,
      repository: repo,
    },
  };
  const read = async (path) => {
    if (path.startsWith("/check-runs/")) {
      const checkId = path.split("/")[2];
      const job = original.find((value) =>
        value.check_run_url.endsWith("/" + checkId),
      );
      assert.ok(job, "Fixture check ID identifies an original job");
      const record = records.find(
        ({ lane }) =>
          job.name === `Product / Qualify ${lane.os} / Node ${lane.node}`,
      );
      const uploads =
        job.name === "CI / acceptance"
          ? [["ci-proof", artifact]]
          : job.name === "Product / Reference producer"
            ? [
                ["qualified-producer", transport],
                ["qualified-consumer", consumerTransport],
              ]
            : [
                [
                  `installed-${record.lane.os}-${record.lane.node}`,
                  record.installedTransport,
                ],
              ];
      if (
        record &&
        record.lane.node === nodeSupport.reference &&
        performanceUploads.has(record.lane.os)
      )
        uploads.push([
          "performance-" + record.lane.os,
          performanceUploads.get(record.lane.os),
        ]);
      if (path === "/check-runs/" + checkId)
        return nativeCheck(run, job, uploads.length);
      assert.equal(
        path,
        "/check-runs/" + checkId + "/annotations?per_page=100&page=1",
      );
      return uploads.map(([role, { id, digest }]) =>
        acknowledgement({
          run,
          job,
          id,
          digest,
          role,
          workflow:
            role === "ci-proof"
              ? workflow
              : ".github/workflows/qualification.yml",
        }),
      );
    }
    if (path === `/commits/${main.sha}/pulls?per_page=100`) return [pr];
    if (path === "/pulls/17") return pr;
    if (path.startsWith("/actions/workflows/ci.yml/runs?"))
      return { total_count: 1, workflow_runs: [run] };
    if (path === "/actions/artifacts/501") return artifact;
    const visible = { expired: false, expires_at: "2099-12-03T00:00:00Z" };
    if (path === "/actions/artifacts/502") return { ...transport, ...visible };
    if (path === "/actions/artifacts/503")
      return { ...consumerTransport, ...visible };
    if (path.endsWith("/zip")) {
      const id = Number(path.split("/").at(-2));
      if (installedOriginals.has(id)) return installedOriginals.get(id);
    }
    for (const upload of performanceUploads.values())
      if (path === "/actions/artifacts/" + upload.id)
        return { ...upload, ...visible };
    const matchingInstalled = records.find(
      ({ installedTransport }) =>
        installedTransport &&
        path === `/actions/artifacts/${installedTransport.id}`,
    );
    if (matchingInstalled)
      return { ...matchingInstalled.installedTransport, ...visible };
    if (path === "/actions/runs/71/jobs?filter=latest&per_page=100")
      return { total_count: jobs.length, jobs };
    if (path === "/actions/runs/71/attempts/1/jobs?per_page=100")
      return { total_count: original.length, jobs: original };
    if (path === `/actions/runs/71/attempts/${attempt}/jobs?per_page=100`)
      return { total_count: jobs.length, jobs };
    if (path === "/actions/runs/71") return run;
    if (path === `/git/commits/${snapshot.commit}`)
      return {
        sha: snapshot.commit,
        tree: { sha: snapshot.tree },
        parents: snapshot.parents.map((sha) => ({ sha })),
      };
    throw new Error(`Unexpected fixture read ${path}`);
  };
  return {
    ctx,
    main,
    now,
    matrix,
    pr,
    run,
    jobs,
    artifact,
    hosts,
    records,
    needs,
    read,
    originals,
    performanceUploads,
    bodies: installedOriginals,
  };
}
async function proof(f, originalRelease = readRelease) {
  const receipt = await createReceipt({
    readRelease: originalRelease,
    ctx: f.ctx,
    matrix: f.matrix,
    records: f.records,
    needs: f.needs,
    read: f.read,
    now: f.now - 1000,
    sleep: noWait,
  });
  const selection = await selectProof({
    ctx: f.main,
    read: f.read,
    now: f.now,
  });
  return {
    ctx: f.main,
    matrix: f.matrix,
    hosts: f.hosts,
    receipt: { ...receipt, runAttempt: selection.proofAttempt },
    selection,
    read: f.read,
    now: f.now,
  };
}
async function observation(f, attempt = 1) {
  const { receipt } = await proof(f),
    bodies = new Map();
  function artifact(id, name, record, workflow_run) {
    // json-identity-contract: bytes; owner: Actions artifact fixture; reason: Provider metadata authenticates the exact serialized response bytes consumed by readRawProof.
    const bytes = Buffer.from(JSON.stringify(record));
    bodies.set(`/actions/artifacts/${id}/zip`, bytes);
    return {
      id,
      name,
      expired: false,
      digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
      size_in_bytes: bytes.length,
      workflow_run,
    };
  }
  Object.assign(
    f.artifact,
    artifact(f.artifact.id, f.artifact.name, receipt, f.artifact.workflow_run),
  );
  const hosts = f.hosts.map((host, index) =>
    artifact(
      600 + index,
      `ci-host-${host.lane}-72-${attempt}.json`,
      {
        ...host,
        schemaVersion: 1,
        runId: 72,
        runAttempt: attempt,
        repositoryId: 11,
        commit: f.main.sha,
      },
      {
        id: 72,
        repository_id: 11,
        head_repository_id: 11,
        head_sha: f.main.sha,
      },
    ),
  );
  return {
    ctx: { ...f.main, runAttempt: attempt },
    now: () => f.now,
    resolveMatrix: async () => f.matrix,
    read: async (path) => {
      if (bodies.has(path)) return bodies.get(path);
      if (path === "/actions/runs/72/artifacts?per_page=100")
        return { total_count: hosts.length, artifacts: hosts };
      return f.read(path);
    },
  };
}

test("record and reuse bind the provider jobs and installed retry names to the authenticated release version", async () => {
  const current = fixture(1);
  current.records[0].installedTransport.name =
    current.records[0].installedTransport.name.replace(
      ".zip",
      "-recovery-2.zip",
    );
  current.records[1].installedTransport.name =
    current.records[1].installedTransport.name.replace(
      ".zip",
      "-recovery-3.zip",
    );
  const input = await proof(current);
  assert.ok(input.receipt.jobs.includes("wasm-verifiers / verifiers"));
  assert.ok(!input.receipt.jobs.includes("Native"));
  assert.ok(
    input.receipt.executions.some(
      ({ job }) => job.name === "wasm-verifiers / verifiers",
    ),
  );
  assert.equal((await verifyProof(input)).mode, "REUSED");
  for (const name of [
    "installed-wrong-slot-1-recovery-2.zip",
    "installed-wrong-slot-2.zip",
    "arbitrary.zip",
  ]) {
    const original = current.records[0].installedTransport.name;
    current.records[0].installedTransport.name = name;
    await assert.rejects(
      verifyProof(input),
      /Artifact name differs from the native producer role/u,
    );
    current.records[0].installedTransport.name = original;
  }
  const altered = structuredClone(input.receipt);
  altered.jobs = altered.jobs.filter(
    (name) => name !== "wasm-verifiers / verifiers",
  );
  await assert.rejects(
    verifyProof({ ...input, receipt: altered }),
    /original release version/u,
  );

  const verifiers = current.jobs.find(
    ({ name }) => name === "wasm-verifiers / verifiers",
  );
  verifiers.conclusion = "skipped";
  await assert.rejects(verifyProof(input), /unexpected provider result/u);
  verifiers.conclusion = "success";
  current.jobs.push({ ...verifiers, name: "Native" });
  await assert.rejects(verifyProof(input), /Extra source jobs/u);
  current.jobs.pop();
  await assert.rejects(
    verifyProof({
      ...input,
      readRelease: async (records, context) => {
        const expected = await readRelease(records, context);
        expected.release.version = "3.0.4";
        return expected;
      },
    }),
    /requires a core-only archive/u,
  );
});

test("a copied acceptance job reuses its own compact proof even when upload metadata appeared later", async () => {
  const f = fixture(2);
  const checkJob = f.jobs.find(({ name }) => name === "CI / acceptance");
  f.artifact.created_at = new Date(
    Date.parse(checkJob.completed_at) + 1_000,
  ).toISOString();
  const admitted = await selectProof({ ctx: f.main, read: f.read, now: f.now });
  assert.equal(admitted.proofAttempt, 1);
  assert.equal(admitted.artifact.id, f.artifact.id);
  let acknowledged;
  const read = async (path) => {
    const value = await f.read(path);
    if (path.includes("/annotations?")) {
      [acknowledged] = value;
      return [
        {
          ...acknowledged,
          message: JSON.stringify({
            ...JSON.parse(acknowledged.message),
            artifactDigest: "sha256:" + "0".repeat(64),
          }),
        },
      ];
    }
    return value;
  };
  await assert.rejects(
    selectProof({ ctx: f.main, read, now: f.now }),
    /native upload acknowledgement/u,
  );
  assert.ok(acknowledged);
  const first = await proof(fixture(1));
  const copied = { ...first, selection: admitted, read: f.read };
  assert.equal((await verifyProof(copied)).sourceAttempt, 1);
});

test("reuse shares completed attempt inventories but rechecks mutable run state", async () => {
  const input = await proof(fixture());
  const reads = new Map();
  const original = input.read;
  input.read = async (path) => {
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return original(path);
  };
  await verifyProof(input);
  assert.equal(reads.get("/actions/runs/71/attempts/1/jobs?per_page=100"), 1);
  assert.equal(reads.get("/actions/runs/71"), 1);
  await assert.rejects(
    verifyProof({
      ...input,
      read: async (path) =>
        path === "/actions/runs/71"
          ? { ...fixture().run, run_attempt: 2 }
          : original(path),
    }),
  );
});

function corpusCorrectnessReceipt(python, additions) {
  return {
    schemaVersion: 1,
    python,
    corpora: Object.fromEntries(
      Object.entries(corpusOracles.corpora).map(([name, pinned]) => [
        name,
        {
          completeDiagnosticAndSelectedSourceParity: true,
          manifestSha256: pinned.manifestSha256,
          incumbentResultSha256WithoutVersion:
            pinned.resultSha256WithoutVersion,
          ...(additions && {
            reviewedDiagnosticAdditionsSha256: additions[name],
          }),
          resultSha256: createHash("sha256")
            .update(`observed ${name}`)
            .digest("hex"),
        },
      ]),
    ),
  };
}

// Keep the originals internally authenticated so only the exit facts are at issue.
async function changeInstalledExits(root, cli, { sampleExit, receiptExit }) {
  const indexPath = join(root, "artifact-index.json");
  const index = JSON.parse(await readFile(indexPath));
  const update = async (path, value) => {
    const bytes = encode(value);
    await writeFile(join(root, path), bytes);
    const entry = index.files.find((file) => file.path === path);
    entry.size = bytes.length;
    entry.sha256 = digest(bytes);
    return entry.sha256;
  };
  const window = JSON.parse(await readFile(join(root, "window.json")));
  const sample = window.samples.at(-1);
  const receipt = JSON.parse(await readFile(join(root, sample.receiptPath)));
  receipt.result.exitCode = receiptExit;
  sample.exitCode = sampleExit;
  sample.receiptSha256 = await update(sample.receiptPath, receipt);
  cli.receipts[cli.receipts.length - 1] = sample.receiptSha256;
  cli.windowSha256 = await update("window.json", window);
  await writeFile(indexPath, encode(index));
}

async function redirectedCoreQualification(
  t,
  attempt,
  {
    candidateVersion = version,
    measurementFault,
    installationFault,
    changeCandidate = (report) => report,
  } = {},
) {
  const f = fixture(attempt, false, candidateVersion);
  const contract = releaseContract(candidateVersion);
  const firstParty = contract.backend === "first-party";
  const measured = requiresCorpusMeasurements(candidateVersion);
  assert.deepEqual([f.matrix.os.length, f.matrix.node.length], [2, 4]);
  const dimensions = {
    platforms: f.matrix.os.length,
    runtimes: f.matrix.node.length,
  };
  const bytes = (value) => Buffer.from(JSON.stringify(value));
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const archive = Buffer.from("independently authored exact core bytes");
  const producerLock = bytes({
    name: "independent-producer",
    lockfileVersion: 3,
    packages: {},
  });
  const sbom = bytes({});
  const core = {
    name: "core",
    package: "@hadden-industries/markdown-quality",
    version: candidateVersion,
    filename: `hadden-industries-markdown-quality-${candidateVersion}.tgz`,
    sha256: digest(archive),
    integrity:
      "sha512-" + createHash("sha512").update(archive).digest("base64"),
  };
  const wasm = JSON.parse(
    await readFile(new URL("../assets/tool-manifest.json", import.meta.url)),
  );
  wasm.engine.wasm.sha256 = shippedWasm(candidateVersion);
  const producerPackage = bytes({ name: core.package, version: core.version });
  const manifest = {
    schemaVersion: contract.manifestSchemaVersion,
    version: core.version,
    archives: [core],
    source: {
      head: f.ctx.sha,
      tree: f.ctx.snapshot.tree,
      clean: true,
      lockSha256: digest(producerLock),
    },
    qualificationMatrix: f.matrix,
    runtimePolicy: nodeSupport,
    wasm,
    toolManifestSha256: "c".repeat(64),
    sbom: { filename: "source-sbom.cdx.json", sha256: digest(sbom) },
  };
  if (firstParty) {
    delete manifest.wasm;
    delete manifest.toolManifestSha256;
    core.files = [
      "LICENSE",
      "NOTICE",
      "THIRD-PARTY-NOTICES.md",
      "package.json",
      "src/engine-identity.js",
      "LICENSES/MIT-eslint-markdown.txt",
      "LICENSES/MIT-universal-ontology.txt",
      "LICENSES/Unicode-3.0.txt",
      "LICENSES/BSD-3-Clause-WHATWG.txt",
      "assets/qualification/observe.py",
      "src/cli.js",
      "src/qualify-git-cli.js",
      "src/quality.js",
      "assets/source-identity.json",
    ].map((path) => ({ path, size: 2, sha256: digest(path) }));
    core.files.push(...resolverFiles);
    core.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    manifest.engineSources = Object.fromEntries(
      core.files
        .filter(({ path }) => path.endsWith(".js"))
        .map(({ path, sha256 }) => [path, sha256]),
    );
    manifest.engine = engineIdentityFor(
      candidateVersion,
      manifest.engineSources,
    );
    manifest.sourcePackageFilename = "build-package.json";
    manifest.sourcePackageDigest = digest(producerPackage);
  }
  const manifestBytes = bytes(manifest);
  const pkg = bytes(consumerPackage(core));
  const lock = bytes({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: consumerPackage(core).dependencies },
      ["node_modules/" + core.package]: {
        version: core.version,
        integrity: core.integrity,
        resolved: "file:archives/" + core.filename,
      },
    },
  });
  const consumer = receiptFor(
    { release: manifest, core, manifestSha256: digest(manifestBytes) },
    pkg,
    lock,
  );
  const packageZip = qualificationZip(t, {
    "release-manifest.json": manifestBytes,
    [core.filename]: archive,
    "source-sbom.cdx.json": sbom,
    "build-package-lock.json": producerLock,
    ...(firstParty && { "build-package.json": producerPackage }),
  });
  const consumerZip = qualificationZip(t, {
    "consumer-fixture.json": bytes(consumer),
    "seed/package.json": pkg,
    "seed/package-lock.json": lock,
  });
  const predecessorZip = qualificationZip(t, {
    "proof.txt": "redirected exact predecessor bytes",
  });
  const provider = qualificationArtifactProvider({ fallback: f.read });
  const first = await f.read("/actions/runs/71/attempts/1/jobs?per_page=100");
  const execution = (name) => first.jobs.find((job) => job.name === name);
  for (let prior = 2; prior < attempt; prior++) {
    const jobs = first.jobs.map((job) => ({
      ...job,
      run_attempt: prior,
      id: job.id + 100 * prior,
    }));
    provider.source.set(
      `/actions/runs/71/attempts/${prior}/jobs?per_page=100`,
      { jobs, total_count: jobs.length },
    );
  }
  provider.source.set("/git/ref/heads/main", { object: { sha: f.main.sha } });
  const artifact = (
    job,
    role,
    name,
    bytes,
    artifactId,
    path = ".github/workflows/qualification.yml",
  ) =>
    provider.add({
      run: f.run,
      job: execution(job),
      role,
      name,
      workflow: path,
      bytes,
      artifactId,
      pad: role === "qualified-producer" ? 100 : 0,
    });
  const transport = (artifact) =>
    Object.fromEntries(
      ["id", "name", "digest", "size_in_bytes", "workflow_run"].map((key) => [
        key,
        artifact[key],
      ]),
    );
  const referenceJob = "Product / Reference producer";
  const packed = transport(
    artifact(
      referenceJob,
      "qualified-producer",
      "qualified-producer-1.zip",
      packageZip,
      502,
    ),
  );
  const seed = transport(
    artifact(
      referenceJob,
      "qualified-consumer",
      "qualified-consumer-1.zip",
      consumerZip,
      503,
    ),
  );
  const expectedArchive = { package: core.package, sha256: core.sha256 };
  const predecessorNames = [];
  const retain = (job, role, name = role, path, original = predecessorZip) => {
    artifact(job, role, name, original, undefined, path);
    predecessorNames.push(name);
  };
  for (const [index, record] of f.records.entries()) {
    const { os, node } = record.lane;
    record.transport = packed;
    record.consumerTransport = seed;
    const directory = temporaryDirectory(t);
    record.consumer.archiveSha256 = record.consumer.manifestSha256 =
      digest(manifestBytes);
    record.consumer.archives = [expectedArchive];
    record.consumer.records.push({
      ...expectedArchive,
      integrity: core.integrity,
    });
    const fault = index === 0 ? installationFault : undefined;
    const isolated = join(
      directory,
      record.consumer.platform,
      node,
      "isolated",
    );
    for (const layout of record.consumer.records.filter(
      (value) => value.layout,
    )) {
      if (firstParty)
        layout.runtimeQualification.engine = layout.engine = manifest.engine;
      layout.lockSha256 = consumer.lockSha256;
      layout.sha256 = core.sha256;
      layout.integrity = core.integrity;
      layout.installedQualification = installedFixture(layout.layout, {
        directory,
        release: manifest,
        core,
        receipt: consumer,
        engine: layout.engine,
        node: `v${node}`,
        platform: layout.platform,
      });
      if (layout.layout === "isolated" && typeof fault === "object")
        await changeInstalledExits(
          join(isolated, "git-qualification/cli"),
          layout.installedQualification.cli,
          fault,
        );
      const { evidence, ...result } = layout;
      layout.evidence.sha256 = digest(
        encodeConsumerLayoutReport(result, {
          version: core.version,
          source: f.ctx.sha,
          node,
        }),
      );
    }
    const job = `Product / Qualify ${os} / Node ${node}`;
    const installedRole = `installed-${os}-${node}`;
    if (fault === "missing sample")
      await rm(join(isolated, "git-qualification/cli/sample-6/receipt.json"));
    if (fault === "changed observation")
      await writeFile(join(isolated, "package/installed.json"), "\n", {
        flag: "a",
      });
    const installedZip =
      fault === "placeholder"
        ? qualificationZip(t, {
            "installed.txt": "retained package and Git originals",
          })
        : qualificationDirectoryZip(t, directory, artifactLimits.payloadBytes);
    record.installedTransport = transport(
      artifact(
        job,
        installedRole,
        installedRole + "-1.zip",
        installedZip,
        520 + index,
      ),
    );
    const reference = node === nodeSupport.reference;
    let generated;
    if (reference && firstParty) {
      generated = example(
        measured ? "measured" : "correctness",
        candidateVersion,
        undefined,
        {
          engine: manifest.engine,
          source: manifest.source,
          platform: record.consumer.platform.split("-")[0],
          python: record.host.python,
          archiveSha256: core.sha256,
        },
      );
      record.consumer[measured ? "performance" : "corpusCorrectness"] =
        generated.expected;
    } else if (reference && !measured) {
      delete record.consumer.performance;
      record.consumer.corpusCorrectness = corpusCorrectnessReceipt(
        record.host.python,
        candidateVersion === "4.0.1"
          ? corpusOracles.reviewedDiagnosticAdditions[candidateVersion].corpora
          : undefined,
      );
    }
    if (reference && measured) {
      const performance = record.consumer.performance;
      const original =
        generated?.bytes ??
        bytes(measuredCorpusOriginal(performance, record.consumer));
      performance.reportSha256 = digest(original);
      const fault = os === f.matrix.os[0] ? measurementFault : undefined;
      const files = {
        "proof.txt": "redirected exact predecessor bytes",
        ...(generated && samples(original)),
      };
      if (fault === "missing sample")
        delete files["linked-tree-6.process.json"];
      if (fault !== "missing")
        files["qualification.json"] =
          fault === "different bytes"
            ? Buffer.concat([original, Buffer.from("\n")])
            : original;
      retain(
        job,
        `performance-${os}`,
        undefined,
        undefined,
        qualificationZip(t, files, artifactLimits.payloadBytes),
      );
    }
    const compactRole = `ci-lane-${os}-${node}`;
    artifact(
      job,
      compactRole,
      compactRole + "-71-1.json",
      bytes(record),
      560 + index,
    );
    const candidateRole = reference
      ? `candidate-${os}`
      : `candidate-${os}-${node}`;
    const report = structuredClone(record.consumer);
    delete report.archiveSha256;
    const candidate = changeCandidate(report, {
      reference,
    });
    const candidateFiles = {
      "proof.txt": "redirected exact predecessor bytes",
    };
    if (candidate !== undefined)
      candidateFiles["candidate-qualification.json"] = bytes(candidate);
    retain(
      job,
      candidateRole,
      undefined,
      undefined,
      qualificationZip(t, candidateFiles),
    );
    if (reference) retain(job, "recipient-" + os);
  }
  retain(
    "Distribution",
    "release-distribution",
    "release-distribution-1",
    workflow,
  );
  assert.equal(predecessorNames.length, measured ? 13 : 11);
  // The actual CI acceptance executed in attempt 1. Later provider attempts
  // copied its job and are authenticated independently by the reuse path.
  const receipt = {
    schemaVersion: 2,
    mode: "FULL",
    repository,
    repositoryId: f.ctx.repositoryId,
    runId: f.run.id,
    runAttempt: 1,
    pullRequest: f.pr.number,
    recordedAt: new Date(f.now).toISOString(),
    snapshot: f.ctx.snapshot,
    matrix: f.matrix,
    jobs: jobNames(f.matrix, candidateVersion),
    lanes: f.records,
    executions: first.jobs
      .filter(({ name }) => name !== "CI / acceptance")
      .map((job) => ({ runAttempt: 1, job })),
  };
  const compact = bytes(receipt);
  artifact(
    "CI / acceptance",
    "ci-proof",
    "ci-proof-71-1.json",
    compact,
    501,
    workflow,
  );
  return { f, dimensions, provider, core, compact, receipt, predecessorNames };
}

async function reuseRedirectedQualification(
  { f, provider, core },
  destination,
) {
  const read = createReleaseReuseReader("fixture-token", {
    matrix: f.matrix,
    fetchImpl: provider.fetchImpl,
  });
  return reuseQualification({
    matrix: f.matrix,
    read,
    destination,
    snapshot: f.main.snapshot,
    now: () => f.now,
    environment: {
      GITHUB_REPOSITORY: repository,
      GITHUB_REPOSITORY_ID: "11",
      GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_SHA: f.main.sha,
      GITHUB_RUN_ID: "72",
      GITHUB_RUN_ATTEMPT: "1",
      RELEASE_VERSION: core.version,
    },
  });
}

// Model a previously authenticated candidate using another admitted Node lane.
// Rebuild its retained bytes independently of the current resolver and pins.
async function checkFrozenReference(directory, build, receipt) {
  const manifest = structuredClone(build);
  const {
    version,
    runtimePolicy: policy,
    source,
    archives: [core],
  } = manifest;
  const measured = version === "5.0.0";
  const node = policy.compatibilityPins.pop();
  policy.compatibilityPins.push(policy.reference);
  policy.reference = node;
  const matrix = nodeMatrixFixture(policy);
  manifest.qualificationMatrix = matrix;
  const lane = structuredClone(
    receipt.lanes.find(({ lane }) => lane.node === node),
  );
  const { os } = lane.lane;
  const resolverDigest = (files) =>
    digest(canonicalJson(files.map(({ path, sha256 }) => ({ path, sha256 }))));
  assert.equal(resolverDigest(resolverFiles), policyResolverInputsSha256);
  const inputs = structuredClone(resolverFiles);
  const schema = inputs.at(-1);
  const previous = Buffer.from("previous schema bytes");
  schema.sha256 = digest(previous);
  schema.size = previous.length;
  Object.assign(
    core.files.find(({ path }) => path === schema.path),
    schema,
  );
  const manifestSha256 = digest(encode(manifest));
  const { consumer, host } = lane;
  consumer.archiveSha256 = consumer.manifestSha256 = manifestSha256;
  const { subject, expected, bytes } = example(
    measured ? "measured" : "correctness",
    version,
    undefined,
    {
      engine: manifest.engine,
      source,
      platform: consumer.platform.split("-")[0],
      python: "3.15.2",
      reference: node,
      archiveSha256: core.sha256,
      resolver: resolverDigest(inputs),
    },
  );
  host.runtime = subject.runtime;
  host.python = subject.python;
  consumer[measured ? "performance" : "corpusCorrectness"] = expected;
  for (const layout of consumer.records.filter((record) => record.layout)) {
    layout.installedQualification.manifestSha256 = manifestSha256;
    if (layout.layout === "root")
      Object.assign(layout, { runtime: host.runtime, python: host.python });
    const { evidence, ...result } = layout;
    evidence.sha256 = digest(
      encodeConsumerLayoutReport(result, {
        version,
        source: source.head,
        node,
      }),
    );
  }
  const report = { ...consumer };
  delete report.archiveSha256;
  const name = "candidate-" + os + "-" + node + ".json";
  const data = encode(report);
  await writeFile(join(directory, name), data);
  const qualified = {
    schemaVersion: 4,
    version,
    archives: manifest.archives,
    source: source.head,
    manifestSha256,
    candidate: { matrix, runtimePolicy: policy },
    reports: {
      [name]: {
        node,
        platform: report.platform,
        qualification: report.qualification,
        sha256: digest(data),
      },
    },
    evidence: {},
  };
  if (measured)
    for (const [file, original] of Object.entries({
      "qualification.json": bytes,
      ...samples(bytes),
    })) {
      const filename = "performance-" + os + "-" + file;
      await writeFile(join(directory, filename), original);
      qualified.evidence[filename] = digest(original);
    }
  verifyArchivedConsumerReports(qualified, directory, manifest);
  verifyArchivedConsumerReports(
    { ...qualified, promotion: { buildManifestSha256: manifestSha256 } },
    directory,
    manifest,
    { lanes: [lane] },
  );
}

// Exercise the report boundary with the exact bytes admitted by reuse. Direct
// qualification uses the original manifest and has no PR receipt.
async function checkArchivedReferenceReports(directory) {
  const read = (...path) => readFile(join(directory, ...path));
  const build = await read("build-manifest.json");
  const manifest = JSON.parse(build);
  const {
    version,
    archives,
    qualificationMatrix: matrix,
    runtimePolicy,
  } = manifest;
  const node = runtimePolicy.reference;
  const qualified = {
    schemaVersion: 4,
    version,
    archives,
    source: manifest.source.head,
    manifestSha256: digest(build),
    candidate: { matrix, runtimePolicy },
    reports: {},
    evidence: {},
  };
  const measured = version === "5.0.0";
  const slots = [];
  for (const os of matrix.os) {
    const name = `candidate-${os}-${node}.json`;
    const bytes = await read(
      "qualification-evidence",
      "candidate-" + os,
      "candidate-qualification.json",
    );
    const descriptor = {
      node,
      platform: os === windows ? "win32-x64" : "linux-x64",
      qualification: "transported candidate archives",
    };
    qualified.reports[name] = descriptor;
    const write = async (data) => {
      await writeFile(join(directory, name), data);
      descriptor.sha256 = digest(data);
    };
    await write(bytes);
    const original = `performance-${os}-qualification.json`;
    if (measured) {
      const source = ["qualification-evidence", "performance-" + os];
      for (const file of await readdir(join(directory, ...source))) {
        const data = await read(...source, file);
        const archived = "performance-" + os + "-" + file;
        await writeFile(join(directory, archived), data);
        qualified.evidence[archived] = digest(data);
      }
    }
    slots.push({ bytes, write, original });
  }
  const direct = () =>
    verifyArchivedConsumerReports(qualified, directory, manifest);
  direct();
  const release = await read("release-manifest.json");
  const promoted = JSON.parse(release);
  const receipt = verifyBuildEvidence(promoted, directory);
  const promote = () =>
    verifyArchivedConsumerReports(
      {
        ...qualified,
        promotion: promoted.promotion,
        manifestSha256: digest(release),
      },
      directory,
      promoted,
      receipt,
    );
  promote();
  const lane = receipt.lanes.find(({ lane }) => lane.node === node);
  lane.host.python = "3.99.0";
  assert.throws(promote, /Generated Python differs from original lane/u);

  const [first, second] = slots;
  await first.write(second.bytes);
  await second.write(first.bytes);
  assert.throws(direct, /win32-x64|linux-x64/u);
  await second.write(second.bytes);
  const stale = JSON.parse(first.bytes);
  const evidence = measured ? stale.performance : stale.corpusCorrectness;
  evidence.schemaVersion = 1;
  await first.write(encode(stale));
  assert.throws(
    direct,
    /Invalid generated (receipt against original|correctness header)/u,
  );
  await first.write(first.bytes);
  const changedSource = structuredClone(manifest);
  changedSource.source.tree = "f".repeat(40);
  assert.throws(
    () => verifyArchivedConsumerReports(qualified, directory, changedSource),
    /Invalid generated (original|correctness) header/u,
  );
  if (measured) {
    const { original } = first;
    const sample = original.replace(
      "qualification.json",
      "linked-tree-6.process.json",
    );
    const pin = qualified.evidence[sample];
    delete qualified.evidence[sample];
    assert.throws(direct, /sample/u);
    qualified.evidence[sample] = "0".repeat(64);
    assert.throws(direct, /sample/u);
    qualified.evidence[sample] = pin;
    const bytes = await read(original);
    qualified.evidence[original] = "0".repeat(64);
    assert.throws(
      direct,
      /Release evidence differs from the original runner report digest/u,
    );
    qualified.evidence[original] = digest(bytes);
    await writeFile(
      join(directory, original),
      Buffer.concat([bytes, Buffer.from("\n")]),
    );
    assert.throws(direct, /Invalid generated receipt against original/u);
  }
  await checkFrozenReference(directory, manifest, receipt);
}

test("v5 redirected proof and archive admit generated evidence only from the matching original job", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "generated-proof-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, options, reason] of [
    ["measured", {}],
    ["untimed", { candidateVersion: "5.0.1" }],
    ["stale", { measurementFault: "different bytes" }, /generated/u],
    ["missing", { measurementFault: "missing" }, /qualification.json/u],
    [
      "missing sample",
      { measurementFault: "missing sample" },
      /linked-tree-6.process.json/u,
    ],
    ["attempt", {}, /attempt|acknowledgement/u],
    [
      "candidate",
      {
        changeCandidate: (report, { reference }) => {
          if (reference)
            report.performance.corpora["linked-tree"].policySha256 = "e".repeat(
              64,
            );
          return report;
        },
      },
      /differs from the original CI lane/u,
    ],
  ]) {
    const q = await redirectedCoreQualification(t, 4, {
      candidateVersion: "5.0.0",
      ...options,
    });
    const target = join(root, name);
    if (name === "attempt") {
      const row = [...q.provider.annotations.values()]
        .flat()
        .find(
          (row) =>
            row.message &&
            JSON.parse(row.message).role === "performance-" + q.f.matrix.os[0],
        );
      row.message = JSON.stringify({ ...JSON.parse(row.message), attempt: 2 });
    }
    const result = await reuseRedirectedQualification(q, target);
    if (reason) {
      assert.equal(result.reused, "false", name);
      assert.match(result.reason, reason);
      await assert.rejects(access(target), { code: "ENOENT" });
    } else {
      assert.equal(result.reused, "true", result.reason);
      assert.equal(result.originalAttempt, 1);
      await t.test(name + " archive admission", () =>
        checkArchivedReferenceReports(target),
      );
      assert.ok(
        q.provider.requests.length <=
          qualificationRequestLimit("reuse", q.dimensions),
      );
      for (const os of q.f.matrix.os) {
        const path = join(
          target,
          "qualification-evidence",
          "performance-" + os,
          "qualification.json",
        );
        if (name === "untimed")
          await assert.rejects(access(path), { code: "ENOENT" });
        else {
          const receipt = q.receipt.lanes.find(
            ({ lane }) => lane.os === os && lane.node === nodeSupport.reference,
          );
          assert.equal(
            digest(await readFile(path)),
            receipt.consumer.performance.reportSha256,
          );
        }
      }
    }
  }
});

test("manual reuse opens every predecessor of a 2×4 v4 qualification through a bounded redirected provider", async (t) => {
  const qualification = await redirectedCoreQualification(t, 4);
  const { f, dimensions, provider, compact, predecessorNames } = qualification;
  const temporary = await mkdtemp(
    join(tmpdir(), "qualification-budget-reuse-"),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const destination = join(temporary, "promoted");
  const result = await reuseRedirectedQualification(qualification, destination);
  assert.equal(result.reused, "true", result.reason);
  assert.equal(result.originalAttempt, 1);
  const promoted = JSON.parse(
    await readFile(join(destination, "release-manifest.json")),
  );
  assert.equal(promoted.promotion.attempt, 1);
  assert.deepEqual(
    await readFile(join(destination, "build-qualification.json")),
    compact,
  );
  for (const name of predecessorNames)
    assert.equal(
      await readFile(
        join(destination, "qualification-evidence", name, "proof.txt"),
        "utf8",
      ),
      "redirected exact predecessor bytes",
    );
  assert.equal(provider.checks.size, 11);
  const redirects = provider.requests.filter((key) =>
    key.startsWith("redirect:"),
  ).length;
  assert.equal(redirects, 25);
  const limit = qualificationRequestLimit("reuse", dimensions);
  assert.ok(
    provider.requests.length > 128 && provider.requests.length <= limit,
  );
  assert.equal(
    provider.requests.filter((key) => key === "/git/ref/heads/main").length,
    2,
  );
  t.diagnostic(
    `Reuse re-opened 13 predecessors, 8 installed proofs and 4 proof/producer payloads over ${provider.requests.length} requests (limit ${limit}), including ${redirects} redirects`,
  );
});

test("release reuse falls back before promotion when a measured original is missing or differs", async (t) => {
  const receiptMismatch =
    /Candidate qualification report differs from the original CI lane/u;
  for (const [name, options, reason] of [
    [
      "missing measurement original",
      { measurementFault: "missing" },
      /qualification.json/u,
    ],
    [
      "different measurement bytes",
      { measurementFault: "different bytes" },
      /original runner report digest/u,
    ],
    [
      "missing candidate report",
      {
        changeCandidate: (report, { reference }) =>
          reference ? undefined : report,
      },
      /candidate-qualification.json/u,
    ],
    [
      "different candidate digest",
      {
        changeCandidate: (report, { reference }) => {
          if (reference) report.performance.reportSha256 = "f".repeat(64);
          return report;
        },
      },
      receiptMismatch,
    ],
    [
      "missing candidate measurement",
      {
        changeCandidate: (report, { reference }) => {
          if (reference) delete report.performance;
          return report;
        },
      },
      receiptMismatch,
    ],
    [
      "different candidate Python",
      {
        changeCandidate: (report, { reference }) => {
          if (reference) report.performance.python = "3.99.0";
          return report;
        },
      },
      receiptMismatch,
    ],
    [
      "unexpected compatibility-lane measurement",
      {
        changeCandidate: (report, { reference }) => {
          if (!reference) report.performance = {};
          return report;
        },
      },
      receiptMismatch,
    ],
  ])
    await t.test(name, async (t) => {
      const qualification = await redirectedCoreQualification(t, 4, options);
      const temporary = await mkdtemp(
        join(tmpdir(), "qualification-measurement-miss-"),
      );
      t.after(() => rm(temporary, { recursive: true, force: true }));
      const destination = join(temporary, "promoted");
      const result = await reuseRedirectedQualification(
        qualification,
        destination,
      );
      assert.equal(result.reused, "false");
      assert.match(result.reason, reason);
      await assert.rejects(
        readFile(join(destination, "release-manifest.json")),
        { code: "ENOENT" },
      );
    });
});

test("release reuse binds correctness-only candidates to their original CI reports", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "qualification-correctness-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  for (const candidateVersion of ["4.0.1", "4.1.0"])
    await t.test(`valid ${candidateVersion} without benchmarks`, async (t) => {
      const qualification = await redirectedCoreQualification(t, 4, {
        candidateVersion,
      });
      assert.equal(
        qualification.predecessorNames.some((name) =>
          name.startsWith("performance-"),
        ),
        false,
      );
      const result = await reuseRedirectedQualification(
        qualification,
        join(temporary, candidateVersion),
      );
      assert.equal(result.reused, "true", result.reason);
    });
  const candidateVersion = "4.0.1";
  for (const [name, change] of [
    [
      "missing correctness",
      (report, reference) => {
        if (reference) delete report.corpusCorrectness;
      },
    ],
    [
      "different correctness interpreter",
      (report, reference) => {
        if (reference) report.corpusCorrectness.python = newerPythonVersion;
      },
    ],
    [
      "incorrect compatibility report role",
      (report, reference) => {
        if (!reference) report.qualification = "public registry";
      },
    ],
    [
      "failed compatibility report",
      (report, reference) => {
        if (!reference) report.passed = false;
      },
    ],
  ]) {
    await t.test(name, async (t) => {
      const qualification = await redirectedCoreQualification(t, 4, {
        candidateVersion,
        changeCandidate: (report, { reference }) => {
          change(report, reference);
          return report;
        },
      });
      const destination = join(temporary, name);
      const result = await reuseRedirectedQualification(
        qualification,
        destination,
      );
      assert.equal(result.reused, "false");
      assert.match(
        result.reason,
        /Candidate qualification report differs from the original CI lane/u,
      );
      await assert.rejects(
        readFile(join(destination, "release-manifest.json")),
        { code: "ENOENT" },
      );
    });
  }
});

test("fresh acceptance and reuse require matching installed originals", async (t) => {
  const windowExit = /Installed window sample exit code must be zero/u;
  const receiptExit = /Installed checker receipt exit code must be zero/u;
  for (const [name, reason, installationFault = name] of [
    ["placeholder", /installed\.json/u],
    ["missing sample", /sample-6[/\\]receipt\.json/u],
    ["changed observation", /Installed observations differ/u],
    ["missing sample exit", windowExit, { receiptExit: 0 }],
    ["missing receipt exit", receiptExit, { sampleExit: 0 }],
    ["failed sample", windowExit, { sampleExit: 1, receiptExit: 0 }],
    ["failed receipt", receiptExit, { sampleExit: 0, receiptExit: 1 }],
    ["matching failures", windowExit, { sampleExit: 1, receiptExit: 1 }],
  ])
    await t.test(name, async (t) => {
      const q = await redirectedCoreQualification(t, 1, {
        candidateVersion: "5.0.0",
        installationFault,
      });
      const { f, provider, dimensions } = q;
      const target = join(temporaryDirectory(t), "promoted");
      const result = await reuseRedirectedQualification(q, target);
      assert.equal(result.reused, "false");
      assert.match(result.reason, reason);
      await assert.rejects(access(target), { code: "ENOENT" });
      const read = createQualificationEvidenceReader(
        "fixture-token",
        "record",
        dimensions,
        { fetchImpl: provider.fetchImpl },
      );
      await assert.rejects(
        create({
          ctx: f.ctx,
          matrix: f.matrix,
          records: f.records,
          needs: f.needs,
          read,
          now: f.now,
          sleep: noWait,
        }),
        reason,
      );
    });
});

test("CI recording rechecks registration before opening the acknowledged 2×4 proofs", async (t) => {
  for (const attempt of [4, 8]) {
    const { f, dimensions, provider, core } = await redirectedCoreQualification(
      t,
      attempt,
    );
    const latestPath = "/actions/runs/71/jobs?filter=latest&per_page=100";
    const currentPath = `/actions/runs/71/attempts/${attempt}/jobs?per_page=100`;
    const delayed = f.jobs.find((job) =>
      job.name.startsWith("Product / Qualify "),
    );
    f.run.status = "in_progress";
    f.run.conclusion = null;
    const waits = [];
    let observations = 0;
    const registered = () => {
      const jobs = f.jobs
        .filter((job) => job !== delayed || observations !== 1)
        .map((job) =>
          job.name === "CI / acceptance" ||
          (job === delayed && observations === 2)
            ? { ...job, status: "in_progress", conclusion: null }
            : job,
        );
      return { total_count: jobs.length, jobs };
    };
    provider.source.set(latestPath, () => {
      observations++;
      return registered();
    });
    provider.source.set(currentPath, registered);
    const read = createQualificationEvidenceReader(
      "fixture-token",
      "record",
      dimensions,
      {
        fetchImpl: provider.fetchImpl,
      },
    );
    const recorded = await create({
      ctx: f.ctx,
      matrix: f.matrix,
      version: core.version,
      readRaw: readRawProof,
      needs: f.needs,
      read,
      now: f.now,
      sleep: async (milliseconds) => {
        assert.ok(
          !provider.requests.some((request) =>
            request.startsWith("/check-runs/"),
          ),
        );
        waits.push(milliseconds);
      },
    });
    assert.equal(recorded.runAttempt, attempt);
    assert.deepEqual(recorded.lanes, f.records);
    assert.ok(recorded.executions.every((value) => value.runAttempt === 1));
    assert.deepEqual(waits, [budgets.read / 4, budgets.read / 4]);
    assert.equal(observations, 3);
    const redirects = provider.requests.filter((key) =>
      key.startsWith("redirect:"),
    ).length;
    assert.equal(redirects, 18);
    const limit = qualificationRequestLimit("record", dimensions);
    assert.ok(
      provider.requests.length > 64 && provider.requests.length <= limit,
    );
    for (let prior = 1; prior < attempt; prior++)
      assert.equal(
        provider.requests.filter(
          (key) =>
            key === `/actions/runs/71/attempts/${prior}/jobs?per_page=100`,
        ).length,
        1,
      );
    assert.ok(
      provider.requests.filter((key) => key === currentPath).length >
        observations,
      "The running acceptance job prevents caching the active attempt inventory",
    );
    t.diagnostic(
      `Attempt ${attempt} recorded 8 lane/installed pairs through ${provider.requests.length} requests (limit ${limit}), with ${redirects} redirects and two registration waits`,
    );
  }
});

test("v4 CI reuse refuses missing or substituted seed and installed upload originals", async (t) => {
  const { f, dimensions, provider, receipt } =
    await redirectedCoreQualification(t, 4);
  const configure = () =>
    createQualificationEvidenceReader("fixture-token", "observe", dimensions, {
      fetchImpl: provider.fetchImpl,
    });
  const read = configure();
  const selection = await selectProof({ ctx: f.main, read, now: f.now });
  const input = {
    ctx: f.main,
    matrix: f.matrix,
    hosts: f.hosts,
    selection,
    receipt,
    now: f.now,
  };
  assert.equal((await verify({ ...input, read })).sourceAttempt, 1);
  const notice = (role) =>
    [...provider.annotations.values()].find((rows) =>
      rows.some((row) => row.message && JSON.parse(row.message).role === role),
    );
  const lane = f.records[0].lane;
  const installed = `installed-${lane.os}-${lane.node}`;
  for (const [role, change, reason] of [
    [
      "qualified-consumer",
      { role: "other-seed" },
      /Missing native upload acknowledgement for qualified-consumer/u,
    ],
    [
      "qualified-consumer",
      { artifactId: 504 },
      /Transport differs from the native upload acknowledgement: qualified-consumer/u,
    ],
    [
      "qualified-consumer",
      { artifactDigest: "sha256:" + "0".repeat(64) },
      /Artifact digest differs/u,
    ],
    [
      installed,
      { role: "other-installed" },
      /Missing native upload acknowledgement for installed/u,
    ],
    [
      installed,
      { artifactDigest: "sha256:" + "0".repeat(64) },
      /Artifact digest differs/u,
    ],
    [installed, { attempt: 4 }, /names another run, attempt or check/u],
    [
      installed,
      { checkRunId: Number(f.jobs.at(-1).check_run_url.split("/").at(-1)) },
      /names another run, attempt or check/u,
    ],
  ]) {
    const rows = notice(role);
    const row = rows.find(
      (item) => item.message && JSON.parse(item.message).role === role,
    );
    const original = row.message;
    const pointer = JSON.parse(original);
    if (change.artifactId) {
      const retained = provider.artifacts.get(pointer.artifactId);
      provider.artifacts.set(change.artifactId, {
        ...retained,
        artifact: { ...retained.artifact, id: change.artifactId },
      });
    }
    row.message = JSON.stringify({ ...pointer, ...change });
    await assert.rejects(verify({ ...input, read: configure() }), reason);
    row.message = original;
  }
  const original = provider.artifacts.get(f.records[0].installedTransport.id);
  const corrupted = Buffer.from(original.bytes);
  corrupted[0] ^= 0x01;
  original.bytes = corrupted;
  await assert.rejects(verify({ ...input, read: configure() }), /sha256/u);
});

test("observer reruns ignore prior host attempts and partial probes remain FULL_REQUIRED", async () => {
  const input = await observation(fixture(), 2),
    read = input.read;
  const stale = {
    id: 999,
    name: `ci-host-${windows}-72-1.json`,
    workflow_run: { id: 72, repository_id: 11 },
  };
  const withHistory = async (path) => {
    const result = await read(path);
    return path === "/actions/runs/72/artifacts?per_page=100"
      ? {
          total_count: result.total_count + 1,
          artifacts: [stale, ...result.artifacts],
        }
      : result;
  };
  assert.equal(
    (
      await observeQualification({
        ...input,
        read: withHistory,
        environment: {},
      })
    ).mode,
    "REUSED",
  );
  const partial = async (path) =>
    path === "/actions/runs/72/artifacts?per_page=100"
      ? { total_count: 1, artifacts: [stale] }
      : read(path);
  assert.equal(
    (await observeQualification({ ...input, read: partial, environment: {} }))
      .mode,
    "FULL_REQUIRED",
  );
});

test("a reference lane may omit measured performance for an independently matched archive", async () => {
  const f = fixture();
  const referenceLanes = f.records.filter(
    ({ lane }) => lane.node === nodeSupport.reference,
  );
  const inputs = {
    ctx: f.ctx,
    matrix: f.matrix,
    records: f.records,
    needs: f.needs,
    read: f.read,
    now: f.now,
    sleep: noWait,
    readRelease,
  };
  delete referenceLanes[0].consumer.performance.corpora.owlapi
    .incumbentResultSha256WithoutVersion;
  await assert.rejects(
    createReceipt(inputs),
    /owlapi corpus incumbent differs/u,
  );
  for (const { consumer } of referenceLanes) delete consumer.performance;
  await assert.rejects(createReceipt(inputs), /matching retained comparison/u);
  const receipt = await createReceipt({
    ...inputs,
    readRelease: async (...args) => ({
      ...(await readRelease(...args)),
      retainedPerformance: { source: "4".repeat(40) },
    }),
  });
  assert.equal(receipt.mode, "FULL");
  assert.ok(
    receipt.lanes.every(({ consumer }) => consumer.performance === undefined),
  );
});

test("corpus evidence cannot omit or substitute the recorded Python interpreter", async () => {
  for (const invalid of [undefined, "0.1.0", newerPythonVersion]) {
    const f = fixture();
    f.records.find(
      (record) => record.lane.node === nodeSupport.reference,
    ).consumer.performance.python = invalid;
    await assert.rejects(
      createReceipt({
        ctx: f.ctx,
        matrix: f.matrix,
        records: f.records,
        needs: f.needs,
        read: f.read,
        now: f.now,
        sleep: noWait,
      }),
      /Python|interpreter/u,
    );
  }
});

test("measured admission binds each reviewed addition to its candidate identity", () => {
  const { consumer } = fixture().records.find(
    ({ lane }) => lane.node === nodeSupport.reference,
  );
  const version = "4.0.1";
  const review = corpusOracles.reviewedDiagnosticAdditions[version];
  const subject = { ...consumer, version, wasmSha256: review.wasmSha256 };
  const original = measuredCorpusOriginal(consumer.performance, subject);
  for (const [name, digest] of Object.entries(review.corpora))
    original.corpora[name].reviewedDiagnosticAdditionsSha256 = digest;
  const encode = (report) => Buffer.from(JSON.stringify(report));
  const admitted = createMeasuredCorpusEvidence(
    encode(original),
    subject,
    consumer.performance.python,
  );
  for (const [name, digest] of Object.entries(review.corpora))
    assert.equal(
      admitted.performance.corpora[name].reviewedDiagnosticAdditionsSha256,
      digest,
    );

  const missing = structuredClone(original);
  delete missing.corpora.owlapi.reviewedDiagnosticAdditionsSha256;
  const incorrect = structuredClone(original);
  incorrect.corpora.webvowl.reviewedDiagnosticAdditionsSha256 =
    review.corpora.owlapi;
  for (const [report, identity, message] of [
    [missing, subject, /owlapi reviewed diagnostic additions/u],
    [incorrect, subject, /webvowl reviewed diagnostic additions/u],
    [
      original,
      { ...subject, wasmSha256: "3".repeat(64) },
      /owlapi unexpected diagnostic additions/u,
    ],
  ])
    assert.throws(
      () =>
        createMeasuredCorpusEvidence(
          encode(report),
          identity,
          consumer.performance.python,
        ),
      message,
    );
});

test("measured admission binds the runner original, samples and aggregate limits", async () => {
  const f = fixture();
  const { lane, consumer } = f.records.find(
    ({ lane }) => lane.node === nodeSupport.reference,
  );
  const { release, lockSha256 } = await readRelease(f.records, f.ctx);
  const performance = consumer.performance;
  const original = measuredCorpusOriginal(performance, consumer);
  const encodeOriginal = (value) => Buffer.from(JSON.stringify(value));
  const reportBytes = encodeOriginal(original);
  const reportSha256 = createHash("sha256").update(reportBytes).digest("hex");
  performance.reportSha256 = reportSha256;
  const inputs = {
    ...lane,
    source: f.ctx.sha,
    release,
    lockSha256,
    requireInstalled: true,
    readMeasuredCorpusEvidence: () => reportBytes,
  };
  assert.equal(validateConsumer(consumer, inputs), consumer);
  const otherPlatform = original.platform === "linux" ? "win32" : "linux";
  const otherReport = encodeOriginal({ ...original, platform: otherPlatform });
  performance.reportSha256 = createHash("sha256")
    .update(otherReport)
    .digest("hex");
  assert.throws(
    () => validateConsumer(consumer, inputs),
    /original runner report digest/u,
  );
  assert.throws(
    () =>
      validateConsumer(consumer, {
        ...inputs,
        readMeasuredCorpusEvidence: () => otherReport,
      }),
    /another platform/u,
  );
  const stale = structuredClone(original);
  stale.corpora.webvowl.observations[0].version = "4.0.1";
  const staleBytes = encodeOriginal(stale);
  performance.reportSha256 = createHash("sha256")
    .update(staleBytes)
    .digest("hex");
  assert.throws(
    () =>
      validateConsumer(consumer, {
        ...inputs,
        readMeasuredCorpusEvidence: () => staleBytes,
      }),
    /another package version/u,
  );
  performance.reportSha256 = reportSha256;
  assert.deepEqual(
    createMeasuredCorpusEvidence(reportBytes, consumer, performance.python)
      .performance,
    performance,
  );
  for (const [failure, reason] of [
    [{ timedOut: true }, /owlapi measured sample timed out/u],
    [{ exitCode: 2 }, /owlapi measured sample exit code differs/u],
    [{ exitCode: 0 }, /owlapi measured sample exit code differs/u],
    [{ outcome: "error" }, /owlapi measured sample outcome differs/u],
    [
      { errors: [{ code: "observer-error" }] },
      /owlapi measured sample has errors/u,
    ],
  ]) {
    const failed = structuredClone(original);
    Object.assign(failed.corpora.owlapi.observations[0], failure);
    const failedBytes = encodeOriginal(failed);
    assert.throws(
      () =>
        createMeasuredCorpusEvidence(failedBytes, consumer, performance.python),
      reason,
    );
    const failedDigest = createHash("sha256").update(failedBytes).digest("hex");
    const changed = {
      ...consumer,
      performance: { ...performance, reportSha256: failedDigest },
    };
    assert.throws(
      () =>
        validateConsumer(changed, {
          ...inputs,
          readMeasuredCorpusEvidence: () => failedBytes,
        }),
      reason,
    );
  }
  const badMeasurement = structuredClone(original);
  badMeasurement.corpora.owlapi.observations[0].peakTreeBytes = 0;
  assert.throws(
    () =>
      createMeasuredCorpusEvidence(
        encodeOriginal(badMeasurement),
        consumer,
        performance.python,
      ),
    /Invalid owlapi measured peakTreeBytes/u,
  );
  assert.throws(
    () =>
      createMeasuredCorpusEvidence(staleBytes, consumer, performance.python),
    /another package version/u,
  );
  const [sample] = performance.corpora.owlapi.observations;
  const { elapsedMs, peakTreeBytes } = sample;
  sample.elapsedMs = elapsedMs - 1;
  assert.throws(
    () => validateConsumer(consumer, inputs),
    /owlapi measured receipt differs/u,
  );
  sample.elapsedMs = 31000;
  assert.throws(
    () => validateConsumer(consumer, inputs),
    /observed p95 differs from the maximum sample/u,
  );
  sample.elapsedMs = elapsedMs;
  sample.peakTreeBytes = peakTreeBytes + 1;
  assert.throws(
    () => validateConsumer(consumer, inputs),
    /peak memory differs from the maximum sample/u,
  );
  sample.peakTreeBytes = peakTreeBytes;
  const webvowl = performance.corpora.webvowl;
  delete webvowl.incumbentResultSha256WithoutVersion;
  assert.throws(
    () => validateConsumer(consumer, inputs),
    /webvowl corpus incumbent differs/u,
  );
  const archivedInputs = {
    ...inputs,
    allowsArchivedIncumbent: (digest) => digest === reportSha256,
  };
  assert.equal(validateConsumer(consumer, archivedInputs), consumer);
  for (const observation of webvowl.observations)
    observation.resultSha256 = "f".repeat(64);
  assert.throws(
    () => validateConsumer(consumer, archivedInputs),
    /webvowl measured receipt differs from the original runner report/u,
  );
});

test("patch qualification binds corpus correctness to the named pins and reference interpreter", async () => {
  const patch = "4.0.1";
  const f = fixture(1, false, patch);
  const additions = corpusOracles.reviewedDiagnosticAdditions[patch].corpora;
  const { corpora } = corpusCorrectnessReceipt(pythonVersion, additions);
  const referenceLanes = f.records.filter(
    ({ lane }) => lane.node === nodeSupport.reference,
  );
  for (const { consumer } of referenceLanes)
    for (const [name, digest] of Object.entries(additions))
      consumer.performance.corpora[name].reviewedDiagnosticAdditionsSha256 =
        digest;
  const referenceConsumer = referenceLanes[0].consumer;
  const measured = referenceConsumer.performance;
  const inputs = {
    ctx: f.ctx,
    matrix: f.matrix,
    records: f.records,
    needs: f.needs,
    read: f.read,
    now: f.now,
    sleep: noWait,
    readRelease: async (...args) => {
      const inputs = await readRelease(...args);
      return {
        ...inputs,
        release: {
          ...inputs.release,
          version: patch,
          engine: wasmEngine(patch),
        },
      };
    },
  };
  assert.equal((await createReceipt(inputs)).mode, "FULL");
  const { reportSha256 } = measured;
  delete measured.reportSha256;
  await assert.rejects(createReceipt(inputs), /Invalid measured reportSha256/u);
  measured.reportSha256 = reportSha256;
  const measuredWebvowl = measured.corpora.webvowl;
  const withoutManifest = { ...measuredWebvowl };
  delete withoutManifest.manifestSha256;
  const withoutIncumbent = { ...measuredWebvowl };
  delete withoutIncumbent.incumbentResultSha256WithoutVersion;
  const [first, ...later] = measuredWebvowl.observations;
  for (const [wrong, reason] of [
    [withoutManifest, /webvowl corpus manifest differs/u],
    [
      { ...measuredWebvowl, manifestSha256: corpora.owlapi.manifestSha256 },
      /webvowl corpus manifest differs/u,
    ],
    [withoutIncumbent, /webvowl corpus incumbent differs/u],
    [
      {
        ...measuredWebvowl,
        incumbentResultSha256WithoutVersion:
          corpora.owlapi.incumbentResultSha256WithoutVersion,
      },
      /webvowl corpus incumbent differs/u,
    ],
    [
      {
        ...measuredWebvowl,
        observations: [{ activeDescendants: 0 }, ...later],
      },
      /Invalid webvowl measured resultSha256/u,
    ],
    [
      {
        ...measuredWebvowl,
        observations: [
          first,
          ...later.slice(0, -1),
          { ...first, resultSha256: "9".repeat(64) },
        ],
      },
      /webvowl measured result digests differ/u,
    ],
  ]) {
    measured.corpora.webvowl = wrong;
    await assert.rejects(createReceipt(inputs), reason);
  }
  measured.corpora.webvowl = measuredWebvowl;
  for (const { consumer } of referenceLanes) {
    delete consumer.performance;
    consumer.corpusCorrectness = {
      schemaVersion: 1,
      python: pythonVersion,
      corpora: { ...corpora },
    };
  }
  const receipt = await createReceipt(inputs);
  assert.equal(receipt.mode, "FULL");
  assert.equal(
    receipt.lanes.filter(({ consumer }) => consumer.corpusCorrectness).length,
    2,
  );
  // Supplementary measurement must not bypass the correctness receipt checks.
  referenceConsumer.performance = measured;
  const correctness = referenceConsumer.corpusCorrectness;
  correctness.corpora.webvowl = corpora.owlapi;
  await assert.rejects(
    createReceipt(inputs),
    /webvowl corpus manifest differs/u,
  );
  correctness.corpora.webvowl = {
    ...corpora.webvowl,
    incumbentResultSha256WithoutVersion:
      corpora.owlapi.incumbentResultSha256WithoutVersion,
  };
  await assert.rejects(
    createReceipt(inputs),
    /webvowl corpus incumbent differs/u,
  );
  correctness.corpora.webvowl = corpora.webvowl;
  correctness.python = newerPythonVersion;
  await assert.rejects(createReceipt(inputs), /recorded lane interpreter/u);
});

test("approved fork PRs can pass complete acceptance but cannot seed main reuse", async () => {
  const f = fixture(1, true);
  const receipt = await createReceipt({
    ctx: f.ctx,
    matrix: f.matrix,
    records: f.records,
    needs: f.needs,
    read: f.read,
    now: f.now - 1000,
    sleep: noWait,
  });
  assert.equal(receipt.mode, "FULL");
  assert.equal(receipt.lanes.length, 8);
  await assert.rejects(selectProof({ ctx: f.main, read: f.read, now: f.now }));
  f.run.head_repository = { id: 13, full_name: "different/json-quality" };
  await assert.rejects(
    createReceipt({
      ctx: f.ctx,
      matrix: f.matrix,
      records: f.records,
      needs: f.needs,
      read: f.read,
      now: f.now,
      sleep: noWait,
    }),
  );
});

test("normal equal-tree merge reuses complete JSON and package qualification", async () => {
  const result = await verifyProof(await proof(fixture()));
  assert.equal(result.mode, "REUSED");
  assert.equal(result.json, "REUSED");
  assert.equal(result.sourceRun, 71);
});

test("verified reuse publishes its complete camelCase provenance to Actions files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "json-ci-output-"));
  try {
    const result = await verifyProof(await proof(fixture())),
      environment = {
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
      };
    publishCiResult(
      result,
      "Qualified original PR evidence reused.",
      environment,
    );
    assert.deepEqual(
      Object.fromEntries(
        (await readFile(environment.GITHUB_OUTPUT, "utf8"))
          .trimEnd()
          .split("\n")
          .map((line) => {
            const separator = line.indexOf("=");
            return [line.slice(0, separator), line.slice(separator + 1)];
          }),
      ),
      Object.fromEntries(
        Object.entries(result).map(([key, value]) => [key, String(value)]),
      ),
    );
    assert.equal(
      await readFile(environment.GITHUB_STEP_SUMMARY, "utf8"),
      "Qualified original PR evidence reused.\n",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("invalid Actions output is refused before any partial result is published", async () => {
  const directory = await mkdtemp(join(tmpdir(), "json-ci-invalid-output-"));
  try {
    const environment = {
      GITHUB_OUTPUT: join(directory, "output"),
      GITHUB_STEP_SUMMARY: join(directory, "summary"),
    };
    for (const invalid of [
      { mode: "REUSED", "bad\nkey": "value" },
      { mode: "REUSED", sourceRun: "71\nmode=FULL_REQUIRED" },
    ]) {
      await writeFile(environment.GITHUB_OUTPUT, "existing=value\n");
      await writeFile(environment.GITHUB_STEP_SUMMARY, "Existing summary.\n");
      assert.throws(() => publishCiResult(invalid, "Unexpected", environment));
      assert.equal(
        await readFile(environment.GITHUB_OUTPUT, "utf8"),
        "existing=value\n",
      );
      assert.equal(
        await readFile(environment.GITHUB_STEP_SUMMARY, "utf8"),
        "Existing summary.\n",
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("observer publishes verified reuse and never downgrades a publication failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "json-ci-observer-"));
  try {
    const input = await observation(fixture()),
      environment = {
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
      };
    assert.equal(
      (await observeQualification({ ...input, environment })).mode,
      "REUSED",
    );
    assert.match(
      await readFile(environment.GITHUB_OUTPUT, "utf8"),
      /sourceRun=71\n/u,
    );
    assert.match(
      await readFile(environment.GITHUB_STEP_SUMMARY, "utf8"),
      /^REUSED:/u,
    );
    const failedOutput = join(directory, "failed-output");
    await assert.rejects(
      observeQualification({
        ...input,
        environment: {
          GITHUB_OUTPUT: failedOutput,
          GITHUB_STEP_SUMMARY: directory,
        },
      }),
      (error) => ["EISDIR", "EACCES", "EPERM"].includes(error.code),
    );
    const published = await readFile(failedOutput, "utf8");
    assert.match(published, /^mode=REUSED\n/u);
    assert.doesNotMatch(published, /FULL_REQUIRED/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a same-named archived proof without a native acknowledgement requests fresh qualification", async () => {
  const input = await observation(fixture());
  const calls = [];
  const read = async (path) => {
    calls.push(path);
    if (path === "/git/ref/heads/main")
      return { object: { sha: input.ctx.sha } };
    if (path.startsWith("/check-runs/") && !path.includes("/annotations?")) {
      const check = await input.read(path);
      return { ...check, output: { annotations_count: 0 } };
    }
    assert.ok(
      !path.startsWith("/contents/") &&
        !path.includes("/actions/runs/71/artifacts?"),
    );
    return input.read(path);
  };
  assert.equal(
    (await observeQualification({ ...input, read, environment: {} })).mode,
    "FULL_REQUIRED",
  );
  assert.ok(calls.some((path) => path.startsWith("/check-runs/")));
  const destination = join(
    tmpdir(),
    "unused-obsolete-qualification-" + process.pid,
  );
  const result = await reuseQualification({
    read,
    destination,
    matrix: fixture().matrix,
    snapshot: input.ctx.snapshot,
    now: input.now,
    environment: {
      GITHUB_REPOSITORY: repository,
      GITHUB_REPOSITORY_ID: "11",
      GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_SHA: input.ctx.sha,
      GITHUB_RUN_ID: "72",
      GITHUB_RUN_ATTEMPT: "1",
      RELEASE_VERSION: version,
    },
  });
  assert.equal(result.reused, "false");
  assert.match(result.reason, /Missing native upload acknowledgement/u);
  await assert.rejects(readFile(join(destination, "release-manifest.json")), {
    code: "ENOENT",
  });
});

test("observer still reports a genuine evidence lookup failure as FULL_REQUIRED", async () => {
  const directory = await mkdtemp(join(tmpdir(), "json-ci-missing-proof-"));
  try {
    const input = await observation(fixture()),
      environment = {
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
      };
    const result = await observeQualification({
      ...input,
      environment,
      read: async () => {
        throw new Error("Evidence lookup unavailable.");
      },
    });
    assert.equal(result.mode, "FULL_REQUIRED");
    assert.equal(
      await readFile(environment.GITHUB_OUTPUT, "utf8"),
      "mode=FULL_REQUIRED\n",
    );
    assert.match(
      await readFile(environment.GITHUB_STEP_SUMMARY, "utf8"),
      /Evidence lookup unavailable/u,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("mixed hosted image builds reuse the same qualified platform and preserve their provenance", async () => {
  for (const mainVersion of [
    "20261023.334.3",
    "20261026.354.1",
    "20261027.400.1",
  ]) {
    const f = fixture();
    for (const record of f.records) {
      record.host.imageVersion =
        record.lane.os === linuxRunner &&
        record.lane.node === nodeSupport.reference
          ? "20261026.354.1"
          : "20261023.334.3";
    }
    for (const host of f.hosts) host.imageVersion = mainVersion;
    const input = await proof(f),
      originalHosts = structuredClone(
        input.receipt.lanes.map((record) => record.host),
      );
    const result = await verifyProof(input);
    assert.equal(result.mode, "REUSED");
    assert.equal(result.json, "REUSED");
    assert.deepEqual(
      input.receipt.lanes.map((record) => record.host),
      originalHosts,
    );
  }
});

test("platform, runtime and image provenance remain mandatory for reuse", async () => {
  for (const [field, invalid] of [
    ["os", "Linux"],
    ["architecture", "ARM64"],
    ["python", newerPythonVersion],
    ["image", "win22"],
    ["imageVersion", undefined],
    ["imageVersion", "unobserved"],
  ]) {
    const input = await proof(fixture()),
      host = input.hosts.find((value) => value.lane === windows);
    host[field] = invalid;
    await assert.rejects(verifyProof(input), undefined, `main ${field}`);
  }
  for (const [field, invalid] of [
    ["os", "Windows"],
    ["architecture", "ARM64"],
    ["python", newerPythonVersion],
    ["node", nextPatchVersion(nodeSupport.minimum)],
    ["npm", nextPatchVersion(nodeSupport.consumerNpm)],
    ["image", "ubuntu22"],
    ["image", `${currentImage}-slim`],
    ["imageVersion", undefined],
    ["imageVersion", "unobserved"],
  ]) {
    const input = await proof(fixture());
    input.receipt = structuredClone(input.receipt);
    input.receipt.lanes[0].host[field] = invalid;
    await assert.rejects(verifyProof(input), undefined, `PR ${field}`);
  }
  const input = await proof(fixture());
  input.hosts[0].image = otherImage;
  for (const record of input.receipt.lanes.filter(
    (record) => record.lane.os === linuxRunner,
  ))
    record.host.image = otherImage;
  await assert.rejects(verifyProof(input), /image family/u);
});

test("PR acceptance refuses an unsupported platform even when its image provenance is present", async () => {
  const f = fixture();
  f.records[0].host.image = otherImage;
  await assert.rejects(
    createReceipt({
      ctx: f.ctx,
      matrix: f.matrix,
      records: f.records,
      needs: f.needs,
      read: f.read,
      now: f.now,
      sleep: noWait,
    }),
    /image family/u,
  );
});
test("receipt waits finitely for expected pending and copied native job registrations", async () => {
  const f = fixture(),
    waits = [];
  let observations = 0;
  const read = async (path, options) => {
    const value = await f.read(path);
    if (path === "/actions/runs/71/jobs?filter=latest&per_page=100")
      observations++;
    else if (
      path === "/actions/runs/71/attempts/1/jobs?per_page=100" &&
      observations < 3
    )
      assert.equal(options?.refresh, true);
    else return value;
    if (observations >= 3) return value;
    const jobs = value.jobs
      .slice(observations === 1 ? 1 : 0)
      .map((job) =>
        job.name === "Dependencies"
          ? { ...job, status: "in_progress", conclusion: null }
          : job,
      );
    return { total_count: jobs.length, jobs };
  };
  const receipt = await createReceipt({
    ctx: f.ctx,
    matrix: f.matrix,
    records: f.records,
    needs: f.needs,
    read,
    now: f.now,
    sleep: async (milliseconds) => {
      waits.push(milliseconds);
    },
  });
  assert.equal(receipt.mode, "FULL");
  assert.equal(observations, 3);
  assert.deepEqual(waits, [budgets.read / 4, budgets.read / 4]);
  assert.ok(receipt.executions.every((value) => value.runAttempt === 1));
});
test("receipt registration recovery never retries invalid evidence and never admits incomplete jobs", async () => {
  for (const mutate of [
    (jobs) => {
      jobs[0].head_sha = sha("a");
    },
    (jobs) => {
      jobs[0].conclusion = "failure";
    },
    (jobs) => {
      jobs.push({ ...jobs[0] });
    },
    (jobs) => {
      jobs[0].name = "Unexpected";
    },
  ]) {
    const f = fixture(),
      waits = [];
    await assert.rejects(
      createReceipt({
        ctx: f.ctx,
        matrix: f.matrix,
        records: f.records,
        needs: f.needs,
        now: f.now,
        sleep: async (milliseconds) => {
          waits.push(milliseconds);
        },
        read: async (path) => {
          const value = await f.read(path);
          if (!path.includes("/jobs?")) return value;
          const jobs = structuredClone(value.jobs);
          mutate(jobs);
          return { total_count: jobs.length, jobs };
        },
      }),
    );
    assert.deepEqual(waits, []);
  }
  const f = fixture(),
    waits = [];
  f.jobs.pop();
  await assert.rejects(
    createReceipt({
      ctx: f.ctx,
      matrix: f.matrix,
      records: f.records,
      needs: f.needs,
      read: f.read,
      now: f.now,
      sleep: async (milliseconds) => {
        waits.push(milliseconds);
      },
    }),
    /registration/u,
  );
  assert.deepEqual(waits, [budgets.read / 4, budgets.read / 4]);
});
test("merged PR discovery binds the current API response to both parents and its repository", async () => {
  for (const mutate of [
    (f) => {
      f.pr.state = "open";
    },
    (f) => {
      f.pr.merged_at = null;
    },
    (f) => {
      f.pr.merged = false;
    },
    (f) => {
      f.pr.base.sha = sha("a");
    },
    (f) => {
      f.pr.head.sha = sha("b");
    },
    (f) => {
      f.pr.base.ref = "other";
    },
    (f) => {
      f.pr.base.repo = { ...f.pr.base.repo, id: 12 };
    },
    (f) => {
      f.pr.head.repo = { ...f.pr.head.repo, full_name: "other/json-quality" };
    },
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(
      selectProof({ ctx: f.main, read: f.read, now: f.now }),
    );
  }
  const f = fixture();
  for (const associated of [[], [f.pr, { ...f.pr, number: 18 }]]) {
    await assert.rejects(
      selectProof({
        ctx: f.main,
        now: f.now,
        read: (path) =>
          path.startsWith("/commits/") ? associated : f.read(path),
      }),
    );
  }
  await assert.rejects(
    selectProof({
      ctx: f.main,
      now: f.now,
      read: (path) =>
        path === "/pulls/17" ? { ...f.pr, number: 18 } : f.read(path),
    }),
  );
});
test("partial rerun retains every mandatory job's authenticated original producer", async () => {
  const input = await proof(fixture(2));
  assert.ok(
    input.receipt.executions.every((record) => record.runAttempt === 1),
  );
  const result = await verifyProof(input);
  assert.equal(result.sourceAttempt, 1);
  assert.equal(result.mode, "REUSED");
});
test("changed JSON/tree inputs, matrix, platform or absent lane reject reuse", async () => {
  for (const mutate of [
    (value) => {
      value.ctx = {
        ...value.ctx,
        snapshot: { ...value.ctx.snapshot, tree: sha("b") },
      };
    },
    (value) => {
      value.matrix = {
        ...value.matrix,
        node: [...value.matrix.node.slice(0, -1), "26.10.0"],
      };
    },
    (value) => {
      value.hosts = structuredClone(value.hosts);
      value.hosts[0].image = "ubuntu22";
    },
    (value) => {
      value.receipt = structuredClone(value.receipt);
      value.receipt.lanes.pop();
    },
    (value) => {
      value.receipt = structuredClone(value.receipt);
      value.receipt.executions.pop();
    },
    (value) => {
      value.receipt = structuredClone(value.receipt);
      value.receipt.lanes[0].consumer.archiveSha256 = "f".repeat(64);
    },
    (value) => {
      value.receipt = structuredClone(value.receipt);
      value.receipt.lanes[0].transport.id = 999;
    },
  ]) {
    const value = await proof(fixture());
    mutate(value);
    await assert.rejects(verifyProof(value));
  }
});
test("missing, skipped, failed and foreign native results cannot seed reuse proof", async () => {
  for (const mutate of [
    (f) => f.jobs.pop(),
    (f) => {
      f.jobs[0].conclusion = "skipped";
    },
    (f) => {
      f.jobs[0].conclusion = "failure";
    },
    (f) => {
      f.jobs[0].head_sha = sha("b");
    },
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(
      createReceipt({
        ctx: f.ctx,
        matrix: f.matrix,
        records: f.records,
        needs: f.needs,
        read: f.read,
        now: f.now,
        sleep: noWait,
      }),
    );
  }
});
test("expired or conflicted compact proof and a changed source attempt remain unavailable", async () => {
  const f = fixture();
  const value = await proof(f);
  f.artifact.expired = true;
  await assert.rejects(verifyProof(value));
  const g = fixture();
  const other = await proof(g);
  g.run.run_attempt = 2;
  await assert.rejects(verifyProof(other));
});
