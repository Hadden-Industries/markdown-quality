// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  acknowledgement,
  fixtureBlob,
  historicalUploadBlob,
  nativeCheck,
} from "./native-upload-fixture.js";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  observeQualification as observe,
  publishCiResult,
} from "../scripts/ci-command.js";
import {
  createReceipt as create,
  selectProof,
  verifyProof as verify,
  jobNames,
  repository,
  workflow,
} from "../scripts/ci-proof.js";
import { nodeSupport } from "../scripts/node-matrix.js";
import { releaseContract } from "../scripts/release-coordinates.js";
import { encodeConsumerLayoutReport } from "../scripts/ci-consumer.js";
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
import { reuseQualification } from "../scripts/release-reuse.js";
import { mkdir } from "node:fs/promises";

// Disposable provider fixtures supply the independently authored historical
// producer projection. The normal executable reopens the authenticated ZIP.
const readRelease = async (_records, ctx) => {
  const name = "@hadden-industries/markdown-quality";
  return {
    release: {
      version: "1.0.3",
      source: ctx.sha,
      manifestSha256: "e".repeat(64),
      archives: [name, name + "-linux-x64", name + "-win32-x64"].map((pkg) => ({
        package: pkg,
        sha256: "f".repeat(64),
      })),
    },
  };
};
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
  const { version } = JSON.parse(git("show", `${source}:package.json`));
  const nativeOutcome =
    releaseContract(version).kind === "core-only" ? "skipped" : "success";
  const event = join(directory, "event.json");
  await writeFile(event, "{}\n");
  const output = join(directory, "github-output.txt");
  const needs = Object.fromEntries(
    [
      "policy",
      "product",
      "native",
      "dependencies",
      "codeql",
      "distribution",
    ].map((name) => [
      name,
      { result: name === "native" ? nativeOutcome : "success" },
    ]),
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
    native: { result: nativeOutcome === "success" ? "skipped" : "success" },
  });
  assert.ifError(refused.error);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Unexpected predecessor outcome: native/u);
  assert.equal(await readFile(output, "utf8"), "mode=FULL\n");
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
function fixture(attempt = 1, fork = false, version = "1.0.3") {
  const wasm = version === "4.0.0";
  const now = Date.parse("2026-10-27T12:00:00Z"),
    repo = { id: 11, full_name: repository, default_branch: "main" };
  const matrix = nodeMatrixFixture();
  const snapshot = {
    commit: sha("1"),
    tree: sha("2"),
    parents: [sha("3"), sha("4")],
    workflow: wasm
      ? sha("5")
      : historicalUploadBlob("/contents/" + workflow, version).sha,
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
  const original = jobNames(matrix, version).map((name, index) => ({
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
    conclusion: wasm && name === "Native" ? "skipped" : "success",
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
    name: `ci-proof-71-${wasm ? 1 : attempt}.json`,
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
        schemaVersion: wasm ? 2 : 1,
        passed: true,
        candidate: snapshot.commit,
        node: "v" + node,
        npm: nodeSupport.consumerNpm,
        qualification: "transported candidate archives",
        platform: os.startsWith("windows") ? "win32-x64" : "linux-x64",
        archiveSha256: "e".repeat(64),
        manifestSha256: "e".repeat(64),
        version,
        archives: (wasm ? [""] : ["", "-win32-x64", "-linux-x64"]).map(
          (suffix) => ({
            package: "@hadden-industries/markdown-quality" + suffix,
            sha256: "f".repeat(64),
          }),
        ),
        records: ["root", "isolated"].map((layout) => ({
          layout,
          platform: os.startsWith("windows") ? "win32-x64" : "linux-x64",
          installedVersion: version,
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
                corpora: Object.fromEntries(
                  ["owlapi", "webvowl"].map((corpus) => [
                    corpus,
                    {
                      observations: Array.from({ length: 6 }, () => ({
                        activeDescendants: 0,
                      })),
                      completeDiagnosticAndSelectedSourceParity: true,
                      observedP95Ms: 1000,
                      peakTreeBytes: 1234,
                    },
                  ]),
                ),
              },
            }
          : {}),
      },
    })),
  );
  const locked = "a".repeat(64);
  const core = {
    package: "@hadden-industries/markdown-quality",
    sha256: "f".repeat(64),
    integrity: "sha512-" + Buffer.alloc(64).toString("base64"),
  };
  const toolManifestSha256 = "c".repeat(64);
  const scope = (_records, ctx) => ({
    release: {
      version,
      source: ctx.sha,
      manifestSha256: "e".repeat(64),
      archives: [{ package: core.package, sha256: core.sha256 }],
      core,
      engine,
      toolManifestSha256,
    },
    lockSha256: locked,
  });
  const consumerTransport = {
    ...transport,
    id: 503,
    name: "qualified-consumer-1.zip",
  };
  for (const [index, record] of records.entries()) {
    if (wasm) {
      record.consumerTransport = consumerTransport;
      record.installedTransport = {
        ...transport,
        id: 520 + index,
        name: `installed-${record.lane.os}-${record.lane.node}-${record.runAttempt}.zip`,
      };
    }
    for (const layout of record.consumer.records) {
      if (wasm) {
        const window = {
          requestSha256: "1".repeat(64),
          windowSha256: "2".repeat(64),
          receipts: Array.from({ length: 6 }, (_value, index) =>
            String(index + 3).repeat(64),
          ),
        };
        layout.engine = engine;
        layout.runtimeQualification.engine = engine;
        layout.toolManifestSha256 = toolManifestSha256;
        layout.installedQualification = {
          layout: layout.layout,
          platform: layout.platform,
          node: `v${record.lane.node}`,
          source: snapshot.commit,
          manifestSha256: record.consumer.manifestSha256,
          coreSha256: core.sha256,
          coreIntegrity: core.integrity,
          lockSha256: locked,
          packageReceiptSha256: "e".repeat(64),
          sdk: window,
          cli: window,
        };
      }
      const { evidence, ...result } = layout;
      layout.evidence.sha256 = createHash("sha256")
        .update(
          encodeConsumerLayoutReport(result, {
            version,
            source: snapshot.commit,
            node: record.lane.node,
          }),
        )
        .digest("hex");
    }
  }
  const needs = Object.fromEntries(
    [
      "policy",
      "product",
      "native",
      "dependencies",
      "codeql",
      "distribution",
    ].map((name) => [
      name,
      { result: wasm && name === "native" ? "skipped" : "success" },
    ]),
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
    if (path.startsWith("/contents/"))
      return wasm
        ? fixtureBlob(workflow, "modern CI workflow bytes")
        : historicalUploadBlob(path, version);
    if (wasm && path.startsWith("/check-runs/")) {
      const job = original.find(({ name }) => name === "CI / acceptance");
      const checkId = job.check_run_url.split("/").at(-1);
      if (path === "/check-runs/" + checkId) return nativeCheck(run, job, 1);
      assert.equal(
        path,
        "/check-runs/" + checkId + "/annotations?per_page=100&page=1",
      );
      return [
        acknowledgement({
          run,
          job,
          id: artifact.id,
          digest: artifact.digest,
          role: "ci-proof",
          workflow,
        }),
      ];
    }
    if (path === `/commits/${main.sha}/pulls?per_page=100`) return [pr];
    if (path === "/pulls/17") return pr;
    if (path.startsWith("/actions/workflows/ci.yml/runs?"))
      return { total_count: 1, workflow_runs: [run] };
    if (path === "/actions/runs/71/artifacts?per_page=100")
      return { total_count: 1, artifacts: [artifact] };
    if (path === "/actions/artifacts/501") return artifact;
    if (path === "/actions/artifacts/502")
      return { ...transport, expired: false };
    if (path === "/actions/artifacts/503")
      return { ...consumerTransport, expired: false };
    const matchingInstalled = records.find(
      ({ installedTransport }) =>
        installedTransport &&
        path === `/actions/artifacts/${installedTransport.id}`,
    );
    if (matchingInstalled)
      return { ...matchingInstalled.installedTransport, expired: false };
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
    ...(wasm && { readRelease: async (...args) => scope(...args) }),
  };
}
async function proof(f) {
  const receipt = await createReceipt({
    ctx: f.ctx,
    ...(f.readRelease && { readRelease: f.readRelease }),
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
    receipt,
    selection,
    ...(f.readRelease && { readRelease: f.readRelease }),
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
  const current = fixture(1, false, "4.0.0");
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
  assert.ok(input.receipt.jobs.includes("Native"));
  assert.ok(!input.receipt.executions.some(({ job }) => job.name === "Native"));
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
      /different lane or producing attempt/u,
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
  current.jobs.find(({ name }) => name === "Native").conclusion = "success";
  await assert.rejects(verifyProof(input), /unexpected provider result/u);
  const historical = await proof(fixture());
  assert.ok(historical.receipt.jobs.includes("Native / Validate win32-x64"));
  assert.ok(!historical.receipt.jobs.includes("wasm-verifiers / verifiers"));
  assert.equal((await verifyProof(historical)).mode, "REUSED");
});

test("a copied acceptance job reuses its own compact proof even when upload metadata appeared later", async () => {
  const f = fixture(2, false, "4.0.0");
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

test("manual release consumes an authenticated merge's original archives without repacking", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "release-reuse-integration-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const f = fixture();
  // Real producer receipts keep the lane beside the host identity, not inside it.
  for (const record of f.records) delete record.host.lane;
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const archiveBytes = Buffer.from(
    "independently authored, qualified package bytes",
  );
  const sbomBytes = Buffer.from("{}\n");
  const lock = await readFile(new URL("../package-lock.json", import.meta.url));
  const archives = ["win32-x64", "linux-x64", "core"].map((name) => {
    const suffix = name === "core" ? "" : `-${name}`;
    return {
      name,
      package: `@hadden-industries/markdown-quality${suffix}`,
      version: "1.0.3",
      filename: `hadden-industries-markdown-quality${suffix}-1.0.3.tgz`,
      sha256: digest(archiveBytes),
      integrity:
        "sha512-" + createHash("sha512").update(archiveBytes).digest("base64"),
    };
  });
  const manifestBytes = Buffer.from(
    // json-identity-contract: bytes; owner: release promotion fixture; reason: The independent producer bytes are hashed and must survive promotion unchanged.
    JSON.stringify({
      schemaVersion: 1,
      version: "1.0.3",
      source: {
        head: f.ctx.sha,
        tree: f.ctx.snapshot.tree,
        clean: true,
        lockSha256: digest(lock),
      },
      qualificationMatrix: f.matrix,
      runtimePolicy: nodeSupport,
      sbom: { filename: "source-sbom.cdx.json", sha256: digest(sbomBytes) },
      archives,
    }) + "\n",
  );
  for (const record of f.records) {
    record.consumer.manifestSha256 = digest(manifestBytes);
    record.consumer.archiveSha256 = digest(manifestBytes);
    record.consumer.archives = archives.map(
      ({ package: packageName, sha256 }) => ({ package: packageName, sha256 }),
    );
  }
  f.readRelease = async (_records, ctx) => ({
    release: {
      version: "1.0.3",
      source: ctx.sha,
      manifestSha256: digest(manifestBytes),
      archives: archives
        .map(({ package: name, sha256 }) => ({ package: name, sha256 }))
        .sort((a, b) => a.package.localeCompare(b.package)),
    },
  });
  const observationInput = await observation(f);
  const receivedProof = await observationInput.read(
    "/actions/artifacts/501/zip",
  );
  const { receipt } = await proof(f);
  const extra = [];
  let nextId = 800;
  const add = (name, producing) =>
    extra.push({
      id: nextId++,
      name,
      expired: false,
      digest: "sha256:" + "a".repeat(64),
      created_at: new Date(
        Date.parse(producing.job.started_at) + 1,
      ).toISOString(),
      workflow_run: f.artifact.workflow_run,
    });
  for (const os of f.matrix.os)
    for (const node of f.matrix.node) {
      const producer = receipt.executions.find(
        (item) => item.job.name === `Product / Qualify ${os} / Node ${node}`,
      );
      const reference = node === nodeSupport.reference;
      add(reference ? `candidate-${os}` : `candidate-${os}-${node}`, producer);
      if (reference) {
        add(`recipient-${os}`, producer);
        add(`performance-${os}`, producer);
      }
    }
  add(
    "release-distribution-1",
    receipt.executions.find((item) => item.job.name === "Distribution"),
  );
  let tamper = false;
  const transfers = [];
  const input = {
    readRelease: f.readRelease,
    environment: {
      GITHUB_REPOSITORY: repository,
      GITHUB_REPOSITORY_ID: "11",
      GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_SHA: f.main.sha,
      GITHUB_RUN_ID: "72",
      GITHUB_RUN_ATTEMPT: "1",
      RELEASE_VERSION: "1.0.3",
    },
    snapshot: f.main.snapshot,
    matrix: f.matrix,
    now: () => f.now,
    destination: join(temporary, "promoted"),
    read: async (path) => {
      if (path === "/git/ref/heads/main")
        return { object: { sha: f.main.sha } };
      const value = await observationInput.read(path);
      return path === "/actions/runs/71/artifacts?per_page=100"
        ? { total_count: 1 + extra.length, artifacts: [f.artifact, ...extra] }
        : value;
    },
    // The provider transfer boundary is synthetic; admission and all package-byte checks are real.
    download: async ({ id, destination }) => {
      transfers.push(id);
      await mkdir(destination, { recursive: true });
      if (id === 502) {
        await writeFile(
          join(destination, "release-manifest.json"),
          manifestBytes,
        );
        await writeFile(join(destination, "source-sbom.cdx.json"), sbomBytes);
        await writeFile(join(destination, "build-package-lock.json"), lock);
        for (const archive of archives)
          await writeFile(
            join(destination, archive.filename),
            tamper ? "substituted" : archiveBytes,
          );
      }
    },
  };
  const result = await reuseQualification(input);
  assert.equal(result.reused, "true", result.reason);
  const promoted = JSON.parse(
    await readFile(join(input.destination, "release-manifest.json")),
  );
  assert.equal(promoted.source.head, f.ctx.sha);
  assert.equal(promoted.promotion.releaseCommit, f.main.sha);
  assert.equal(promoted.promotion.buildManifestSha256, digest(manifestBytes));
  assert.equal(promoted.promotion.proofSha256, digest(receivedProof));
  assert.deepEqual(
    await readFile(join(input.destination, "build-qualification.json")),
    receivedProof,
  );
  assert.deepEqual(
    await readFile(join(input.destination, "build-manifest.json")),
    manifestBytes,
  );
  for (const archive of archives)
    assert.deepEqual(
      await readFile(join(input.destination, archive.filename)),
      archiveBytes,
    );
  assert.equal(transfers.length, 1 + extra.length);
  tamper = true;
  const failed = await reuseQualification({
    ...input,
    destination: join(temporary, "refused"),
  });
  assert.equal(failed.reused, "false");
  await assert.rejects(
    readFile(join(temporary, "refused", "release-manifest.json")),
    { code: "ENOENT" },
  );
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
  assert.equal(result.sourceAttempt, 2);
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
