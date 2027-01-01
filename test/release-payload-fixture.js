// SPDX-License-Identifier: AGPL-3.0-only
/** Offline shape fixtures bind actual archive/source bytes without claiming live qualification. */
import { pairedReleaseFixture } from "./paired-release-fixture.js";
import { checkStagedTarball } from "../scripts/verify-staged-tarball.js";
import { stageReleaseArchive } from "../scripts/stage-release-package.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { native } from "../scripts/commands.js";
import { encodeConsumerLayoutReport } from "../scripts/ci-consumer.js";
import {
  readRecipientOrigin,
  recipientOrigin,
} from "../scripts/distribution-recipient-origin.js";
import { readInstalledLayoutEvidence } from "../scripts/installed-layout-evidence.js";
import { releaseContract } from "../scripts/release-coordinates.js";
import { snapperEngineIdentityFor } from "../src/snapper-tool.js";
import { sourceNpmCensus } from "../scripts/source-npm-sbom.js";
import { gitSource } from "../scripts/github-release.js";
import {
  nodeSupport,
  resolveQualificationMatrix,
  validateFrozenMatrix,
} from "../scripts/node-matrix.js";
import { prepareGithubRelease } from "../scripts/prepare-github-release.js";
import {
  hash,
  releaseMaterialPaths,
  repository,
} from "../scripts/release-assets.js";
import {
  inactiveQualificationJobs,
  registryJobNames,
  releaseQualificationJobNames,
} from "../scripts/release-qualification.js";
import { ubuntuRunner, windowsRunner } from "../scripts/runner-policy.js";
import { bindStagingReconciliation } from "../scripts/release-staging-evidence.js";
import { consumer, measuredCorpusOriginal } from "./helpers.js";
import { fixtureJobLabels } from "./node-matrix-fixture.js";
import { repositoryPython } from "../scripts/python-target.js";
import corpusOracles from "../scripts/performance-oracles.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const archives = process.env.MARKDOWN_QUALITY_PAYLOAD_FIXTURE_ARCHIVES;
const upstream = process.env.MARKDOWN_QUALITY_SNAPPER_SOURCE_ARCHIVE;
const recipient = process.env.MARKDOWN_QUALITY_PAYLOAD_FIXTURE_RECIPIENT;
export const missingCorePayload =
  !(archives && upstream && recipient) &&
  "Supply the frozen core tuple, corresponding source and actual Windows recipient originals";

function recipientFixtures(
  root,
  manifest,
  originalManifestSha256,
  manifestSha256,
) {
  const [core] = manifest.archives;
  const { runtimePolicy, qualificationMatrix: matrix } = manifest;
  const windows = windowsRunner(runtimePolicy);
  const originalReceipt = JSON.parse(
    readFileSync(join(recipient, "windows-distribution-evidence.json")),
  );
  assert.equal(originalReceipt.source, manifest.source.head);
  assert.equal(originalReceipt.version, manifest.version);
  assert.equal(originalReceipt.manifestSha256, originalManifestSha256);
  const read = (name) => {
    const bytes = readFileSync(join(recipient, name));
    const entries = originalReceipt.payloads.filter(
      (entry) => entry.name === name,
    );
    assert.equal(entries.length, 1);
    assert.equal(hash(bytes), entries[0].sha256);
    return JSON.parse(bytes);
  };
  const originals = new Map();
  // Use real Windows lock/BOM graphs. The fixture varies only the consumer
  // root identity to model distinct provider slots, including the mock Ubuntu inputs.
  for (const runner of matrix.os)
    for (const layout of ["root", "isolated"]) {
      const directory = join(root, `recipient-${runner}`);
      mkdirSync(directory, { recursive: true });
      const platform = runner.startsWith("windows") ? "win32-x64" : "linux-x64";
      const prefix = `consumer-${windows}-${layout}`;
      const lock = read(prefix + "-package-lock.json");
      const bom = read(prefix + ".cdx.json");
      const graph = originalReceipt.recipientNpmGraphs[windows][layout];
      assert.ok(graph.packages > 100 && graph.identities > 100);
      const base = bom.metadata.component;
      const ref = base["bom-ref"];
      const name = `offline-${runner}-${layout}`;
      const newRef = `${name}@${base.version}`;
      lock.name = name;
      lock.version = base.version;
      lock.packages[""].name = name;
      lock.packages[""].version = base.version;
      base.name = name;
      base["bom-ref"] = newRef;
      base.purl = `pkg:npm/${name}@${base.version}`;
      for (const edge of bom.dependencies) {
        if (edge.ref === ref) edge.ref = newRef;
        edge.dependsOn = edge.dependsOn.map((target) =>
          target === ref ? newRef : target,
        );
      }
      const lockBytes = json(lock);
      const bomBytes = json(bom);
      const scope = {
        layout,
        release: manifest,
        manifestSha256,
        platform,
        node: "v" + runtimePolicy.reference,
        npm: runtimePolicy.consumerNpm,
      };
      writeFileSync(join(directory, `${layout}-package-lock.json`), lockBytes);
      writeFileSync(join(directory, `${layout}-sbom.cdx.json`), bomBytes);
      writeFileSync(
        join(directory, `${layout}-installation.json`),
        json(
          recipientOrigin({
            ...scope,
            installedFiles: core.files,
            lockBytes,
            bomBytes,
          }),
        ),
      );
      originals.set(`${runner}-${layout}`, {
        ...readRecipientOrigin(directory, scope),
        ...graph,
      });
    }
  return originals;
}

/** Independent current example of the npm command transcript for both layouts. */
function currentCommands(layout) {
  const root = layout === "root" ? "." : "../..";
  const records = [];
  const probe = (exit, ...args) =>
    records.push({ command: ["markdown-quality", ...args], exit });
  for (const bin of ["markdown-quality", "markdown-quality-qualify-git"])
    for (const args of [[], ["--help"], ["-h"], ["--version"], ["-v"]])
      records.push({ command: [bin, ...args], exit: 0 });
  for (const command of [
    "check",
    "inspect",
    "inspect-profile",
    "format",
    "normalize",
  ])
    probe(0, command, "--help");
  function events(exit, command, ...args) {
    probe(
      exit,
      command,
      "--root",
      root,
      "--ndjson",
      "--request-id",
      "consumer-" + records.length,
      ...args,
    );
  }
  events(0, "check", "--stdin", "--stdin-filepath", "virtual.md");
  events(0, "inspect", "--", "README.md", "docs/literal [1].md");
  events(0, "inspect-profile");
  for (const operation of ["format", "normalize"]) {
    events(0, operation, "--dry-run", "--", "a.md");
    events(0, operation, "--write", "--", "a.md");
    events(0, operation, "--write", "--", "a.md");
  }
  events(1, "normalize", "--update-links", "--write", "--", "a.md");
  probe(0, "format", "--stdin");
  probe(0, "normalize", "--stdin", "--raw");
  probe(2, "format", "--write", "--root", root);
  probe(2, "check", "--root", root, "--");
  probe(2, "format", "--write", "--root", root, "--", "LICENSE");
  probe(0, "format", "--write", "--root", root, "--", "LICENSE");
  probe(0, "check", "--root", root, "--", "a.md");
  probe(1, "check", "--root", root, "--", "a.md");
  return records;
}

/** Model the provider inputs, then derive the report via the real installed readback. */
export function installedFixture(layout, context) {
  const { directory, release, core, receipt, engine, node, platform } = context;
  const [schemaVersion] = releaseContract(
    release.version,
  ).qualificationSchemaVersions;
  const stage = join(directory, platform, node.slice(1), layout);
  const put = (path, value) => {
    const target = join(stage, path);
    mkdirSync(dirname(target), { recursive: true });
    const bytes = json(value);
    writeFileSync(target, bytes);
    return { path, sha256: hash(bytes), size: bytes.length };
  };
  put("package/installed.json", {
    fixtureOnly: true,
    layout,
    node,
    fixture: receipt,
    engine,
    runtime: { engine },
    installedFiles: core.files,
    graph: { dependencies: { [core.package]: { version: release.version } } },
    commands:
      schemaVersion === 4
        ? currentCommands(layout)
        : Array.from({ length: 30 }, (_, index) => ({
            fixtureObservation: index + 1,
          })),
  });
  const producer = {
    packageVersion: release.version,
    sourceCommitId: release.source.head,
    coreArchiveSha256: core.sha256,
    coreArchiveIntegrity: core.integrity,
    lockSha256: receipt.lockSha256,
    engine,
    package: { name: core.package, version: release.version },
    source: release.source,
  };
  const ids = {
    candidateCommitId: release.source.head,
    trustedCommitId: release.source.head,
  };
  for (const label of ["sdk", "cli"]) {
    const scope = `git-qualification/${label}`;
    const files = [];
    const member = (path, value) => {
      const { sha256, size } = put(`${scope}/${path}`, value);
      files.push({ path, sha256, size });
      return sha256;
    };
    const identity = { schemaVersion, producer, engine };
    member("request.json", {
      ...identity,
      ...ids,
      profile: {
        toolchain: {
          lockFile:
            layout === "root"
              ? "package-lock.json"
              : "tooling/markdown/package-lock.json",
        },
      },
      ...(label === "cli" && {
        workflow: { producerCommitId: release.source.head },
      }),
    });
    const samples = Array.from({ length: 6 }, (_value, index) => {
      const receiptPath = `sample-${index + 1}/receipt.json`;
      const receiptSha256 = member(receiptPath, {
        ...identity,
        fixtureOnly: true,
        host: { node, platform: platform.split("-")[0], architecture: "x64" },
        candidate: { commitId: ids.candidateCommitId },
        trusted: { commitId: ids.trustedCommitId },
        result: {
          ...(schemaVersion === 4 && { schemaVersion: 7, exitCode: 0 }),
          engine,
          selection: { files: ["README.md"] },
          writtenPaths: [],
          operationStatus: "completed",
        },
      });
      return {
        receiptPath,
        receiptSha256,
        activeDescendants: 0,
        ...(schemaVersion === 4 && { exitCode: 0 }),
      };
    });
    member("window.json", { ...identity, passed: true, samples });
    put(`${scope}/artifact-index.json`, {
      schemaVersion,
      producerBinding: "trusted-profile",
      passed: true,
      problems: [],
      files,
      samples: samples.map(({ receiptPath }) => ({
        receiptPath,
        complete: true,
      })),
    });
  }
  return readInstalledLayoutEvidence(layout, {
    ...context,
    qualificationFormat: schemaVersion,
  });
}

function stageFixture({
  scratch,
  input,
  manifest,
  origins,
  review,
  manifestSha,
  originsSha,
}) {
  const { channel } = origins.decision;
  const [core] = manifest.archives;
  const [origin] = origins.records;
  const previous = join(scratch, "original-stage");
  const journalDirectory = join(previous, "staging-journal");
  const archive = join(input, core.filename);
  const reviewBytes = readFileSync(join(input, "release-review.json"));
  mkdirSync(join(previous, "frozen-release"), { recursive: true });
  mkdirSync(join(previous, "provider"));
  for (const name of ["release-manifest.json", "publication-origins.json"])
    writeFileSync(
      join(previous, "frozen-release", name),
      readFileSync(join(input, name)),
    );
  writeFileSync(join(previous, "provider/release-review.json"), reviewBytes);
  const calls = [];
  const result = stageReleaseArchive({
    archive: core,
    path: archive,
    journalDirectory,
    origin,
    decision: origins.decision,
    now: () => Date.parse(review.acceptedAt) + 30_000,
    command(args) {
      calls.push(args);
      return JSON.stringify({
        [core.package]: {
          name: core.package,
          version: core.version,
          integrity: core.integrity,
          stageId: "1fa9e50b-aabb-4fab-9dcc-21e0e0e91ab6",
        },
      });
    },
  });
  const journal = readFileSync(join(journalDirectory, "core.jsonl"));
  const before = {
    npm: {
      [core.package]: {
        latest: review.guards.defaults[core.package],
        ...(review.guards.selectedLabels[core.package] !== null && {
          [channel]: review.guards.selectedLabels[core.package],
        }),
      },
    },
    githubLatest: review.guards.githubLatest,
  };
  const download = join(scratch, "independently-downloaded-stage.tgz");
  writeFileSync(download, readFileSync(archive));
  const args = [
    join(input, "release-manifest.json"),
    manifestSha,
    "core",
    result.stageId,
    channel,
    download,
    previous,
    originsSha,
  ];
  const options = {
    tags: () => before.npm[core.package],
    gh: () => JSON.stringify({ id: before.githubLatest }),
    now: () => Date.parse(review.acceptedAt) + 60_000,
  };
  let check;
  assert.equal(
    checkStagedTarball(args, {
      ...options,
      report: (value) => {
        check = value;
      },
    }),
    0,
    check?.reason,
  );
  const after = {
    ...before,
    npm: {
      [core.package]: { ...before.npm[core.package], [channel]: core.version },
    },
  };
  return { calls, args, options, before, after, check, journal, origins };
}

/** These disposable job rows include a projected Ubuntu fixture. */
function fixtureLatestRegistryReports(input, manifest, qualified, put) {
  const name = "publication-provider.json";
  const provider = JSON.parse(readFileSync(join(input, name)));
  const registryLatestJobs = {};
  let id = 100;
  const node = manifest.runtimePolicy.reference;
  for (const runner of manifest.qualificationMatrix.os) {
    const file = "registry-" + runner + "-" + node + ".json";
    const job = provider.jobs.jobs.find(
      (entry) => entry.name === "registry (" + runner + ", " + node + ")",
    );
    const checkRunId = String(id + 800);
    Object.assign(job, {
      id,
      check_run_url:
        "https://api.github.com/repos/" +
        repository +
        "/check-runs/" +
        checkRunId,
      runner_id: id++,
      started_at: "2026-12-03T00:02:30Z",
      completed_at: "2026-12-03T00:04:30Z",
    });
    registryLatestJobs[file] = job;
    const report = JSON.parse(readFileSync(join(input, file)));
    report.observedAt = "2026-12-03T00:02:50.000Z";
    report.publicLatest = {
      version: manifest.version,
      observedAt: "2026-12-03T00:02:51.000Z",
      originsSha256: qualified.originsSha256,
      checkRunId,
    };
    qualified.reports[file].sha256 = put(file, report);
  }
  put(name, { ...provider, registryLatestJobs });
}

export function offlineCorePayload(
  t,
  {
    retainProducerInputs = false,
    channel = "pilot",
    omitChannel = false,
    renewedReview = false,
    retainedPerformance = false,
    frozenSource = false,
  } = {},
) {
  const pythonVersion = native(repositoryPython(root), ["--version"])
    .trim()
    .replace(/^Python /u, "");
  const scratch = consumer(t);
  const input = join(scratch, "input");
  const bundle = join(scratch, "bundle");
  mkdirSync(input);
  const put = (name, value) => {
    const bytes = Buffer.isBuffer(value) ? value : json(value);
    writeFileSync(join(input, name), bytes);
    return hash(bytes);
  };
  const originalManifest = readFileSync(
    join(archives, "release-manifest.json"),
  );
  const manifest = JSON.parse(originalManifest);
  const [core] = manifest.archives;
  assert.equal(
    put(core.filename, readFileSync(join(archives, core.filename))),
    core.sha256,
  );
  assert.equal(
    put(
      "source-sbom.cdx.json",
      readFileSync(join(archives, "source-sbom.cdx.json")),
    ),
    manifest.sbom.sha256,
  );
  // Host-lane simulations use today's matrix. Historical publication binds
  // the exact manifest bytes to the policy from the archived Git revision.
  if (!frozenSource) {
    manifest.qualificationMatrix = resolveQualificationMatrix();
    manifest.runtimePolicy = nodeSupport;
    if (retainProducerInputs)
      manifest.sourcePackageFilename = "build-package.json";
  }
  const {
    runtimePolicy,
    qualificationMatrix: matrix,
    version,
    source: { head: source },
    wasm,
    toolManifestSha256,
  } = manifest;
  if (frozenSource) {
    assert.deepEqual(
      runtimePolicy,
      JSON.parse(native("git", ["show", `${source}:assets/node-support.json`])),
    );
    validateFrozenMatrix(matrix, runtimePolicy);
  }
  const manifestSha256 = put(
    "release-manifest.json",
    frozenSource ? originalManifest : manifest,
  );
  const fixtureDigest = hash(Buffer.from("independent fixture statement"));
  const evidence = {};
  if (manifest.sourcePackageFilename) {
    const name = manifest.sourcePackageFilename;
    evidence[name] = put(
      name,
      retainProducerInputs
        ? native("git", ["show", `${source}:package.json`], {
            cwd: root,
            encoding: null,
          })
        : readFileSync(join(archives, name)),
    );
    assert.equal(evidence[name], manifest.sourcePackageDigest);
    const lock = "build-package-lock.json";
    evidence[lock] = put(lock, readFileSync(join(archives, lock)));
    assert.equal(evidence[lock], manifest.source.lockSha256);
  }
  for (const [name, expected] of Object.entries(manifest.wasmEvidence)) {
    evidence[name] = put(name, readFileSync(join(archives, name)));
    assert.equal(evidence[name], expected);
  }
  const { packages } = JSON.parse(
    gunzipSync(readFileSync(join(input, "wasm-embedded-rust-audit.json.gz"))),
  );
  const rustRef = (index) => `fixture-crate-${index}`;
  const rust = packages.flatMap((item, index) =>
    item.kind === "build"
      ? []
      : [
          {
            "bom-ref": rustRef(index),
            type: "library",
            name: item.name,
            version: item.version,
            purl: `pkg:cargo/${item.name}@${item.version}`,
          },
        ],
  );
  const coreRoot = {
    "bom-ref": "fixture-core",
    type: "application",
    name: core.package,
    version,
    hashes: [{ alg: "SHA-256", content: core.sha256 }],
  };
  const coreBom = {
    bomFormat: "CycloneDX",
    specVersion: "1.7",
    metadata: { component: coreRoot },
    components: rust,
    dependencies: packages.flatMap((item, index) =>
      item.kind === "build"
        ? []
        : [
            {
              ref: rustRef(index),
              dependsOn: (item.dependencies ?? [])
                .filter((target) => packages[target].kind !== "build")
                .map(rustRef),
            },
          ],
    ),
  };
  const formatter = packages.findIndex(({ root }) => root);
  assert.equal(
    coreBom.dependencies.find(({ ref }) => ref === rustRef(formatter)).dependsOn
      .length,
    14,
  );
  const distribution = {
    bomFormat: "CycloneDX",
    specVersion: "1.7",
    metadata: { component: { "bom-ref": "fixture-distribution" } },
    components: [{ ...coreRoot, components: rust }],
    dependencies: coreBom.dependencies,
  };
  const payloads = {
    "core-distribution.cdx.json": coreBom,
    "distribution-sbom.cdx.json": distribution,
    "recipient-rust-audit.json.gz": readFileSync(
      join(input, "wasm-embedded-rust-audit.json.gz"),
    ),
  };
  const recipientOriginals = recipientFixtures(
    scratch,
    manifest,
    hash(originalManifest),
    manifestSha256,
  );
  for (const [subject, original] of recipientOriginals) {
    payloads[`consumer-${subject}.cdx.json`] = original.bomBytes;
    payloads[`consumer-${subject}-installation.json`] = original.original;
    payloads[`consumer-${subject}-package-lock.json`] = original.lockBytes;
  }
  const runners = [windowsRunner(runtimePolicy), ubuntuRunner(runtimePolicy)];
  const completeDistribution = {
    schemaVersion: 2,
    source,
    version,
    manifestSha256,
    releaseQualification: "complete",
    sourceNpmGraph: {
      sha256: manifest.sbom.sha256,
      complete: true,
      ...sourceNpmCensus(
        JSON.parse(readFileSync(join(input, manifest.sbom.filename))),
      ),
    },
    recipientCoverage: {
      required: runners,
      verified: runners,
      missing: [],
    },
    recipientNpmGraphs: Object.fromEntries(
      matrix.os.map((runner) => [
        runner,
        Object.fromEntries(
          ["root", "isolated"].map((layout) => [
            layout,
            {
              packages: recipientOriginals.get(`${runner}-${layout}`).packages,
              identities: recipientOriginals.get(`${runner}-${layout}`)
                .identities,
              originSha256: recipientOriginals.get(`${runner}-${layout}`)
                .originSha256,
            },
          ]),
        ),
      ]),
    ),
    payloads: Object.entries(payloads).map(([name, value]) => ({
      name,
      sha256: (evidence[name] = put(name, value)),
    })),
  };
  evidence["distribution-evidence.json"] = put(
    "distribution-evidence.json",
    completeDistribution,
  );
  for (const name of [
    "security-evidence.json",
    "public-security-evidence.json",
  ])
    evidence[name] = put(name, { source, manifestSha256 });
  for (const name of [
    "staging-provider.json",
    "publication-history.json",
    "signed-tag.json",
  ])
    evidence[name] = put(name, { fixture: true });

  const provider = (run, workflow, jobs, skippedJobs = []) => {
    put(`${run === "10" ? "candidate" : "publication"}-provider.json`, {
      run: {
        id: +run,
        run_attempt: 1,
        repo: repository,
        repository: { full_name: repository },
        path: workflow,
        head_branch: "main",
        head_sha: source,
        event: "workflow_dispatch",
        status: "completed",
        conclusion: "success",
      },
      jobs: {
        total_count: jobs.length,
        jobs: jobs.map((name) => ({
          name,
          run_id: +run,
          run_attempt: 1,
          head_sha: source,
          labels:
            name === "wasm-verifiers / verifiers"
              ? [windowsRunner(runtimePolicy)]
              : fixtureJobLabels(name),
          ...(name.startsWith("registry (") && {
            started_at: "2026-12-03T00:02:30Z",
          }),
          status: "completed",
          conclusion: skippedJobs.includes(name) ? "skipped" : "success",
        })),
      },
    });
    return {
      run,
      attempt: "1",
      source,
      workflow,
      jobs,
      ...(skippedJobs.length ? { skippedJobs } : {}),
      event: "workflow_dispatch",
    };
  };
  const candidate = {
    ...provider(
      "10",
      ".github/workflows/release-qualification.yml",
      releaseQualificationJobNames(matrix, runtimePolicy, "fresh", version),
      inactiveQualificationJobs("fresh", version),
    ),
    matrix,
    runtimePolicy,
    qualificationMode: "fresh",
  };
  const publication = provider(
    "11",
    ".github/workflows/release-registry.yml",
    registryJobNames(matrix),
  );
  const reports = {};
  const engine = snapperEngineIdentityFor(wasm);
  const installed = join(scratch, "fixture-installed");
  for (const kind of ["candidate", "registry"])
    for (const os of matrix.os)
      for (const node of matrix.node) {
        const platform = os.startsWith("windows") ? "win32-x64" : "linux-x64";
        const qualification =
          kind === "candidate"
            ? "transported candidate archives"
            : "public registry";
        const header = {
          schemaVersion: 2,
          candidate: source,
          node: `v${node}`,
        };
        const records = [
          core,
          ...["root", "isolated"].map((layout) => {
            const lockSha256 = hash(
              recipientOriginals.get(`${os}-${layout}`).lockBytes,
            );
            const observation = {
              layout,
              platform,
              installedVersion: version,
              engine,
              toolManifestSha256,
              allInstalledFileHashesVerified: true,
              offlineFrozenLockReinstall: true,
              credentialFreeOfflineRuntime: true,
              unchangedDocumentAndConvergentFormatting: true,
              frozenTransportedArchiveInstall: kind === "candidate",
              lifecycleScripts: "disabled",
              lockSha256,
              runtimeQualification: { fixture: true, engine },
              ...(kind === "candidate" && {
                installedQualification: installedFixture(layout, {
                  directory: installed,
                  release: manifest,
                  core,
                  receipt: { manifestSha256, lockSha256 },
                  platform,
                  node: header.node,
                  engine,
                }),
              }),
            };
            return {
              ...observation,
              evidence: {
                filename: `${layout}-qualification.json`,
                sha256: hash(
                  encodeConsumerLayoutReport(observation, {
                    version,
                    source,
                    node,
                  }),
                ),
              },
            };
          }),
        ];
        const performance =
          !retainedPerformance &&
          kind === "candidate" &&
          node === runtimePolicy.reference
            ? {
                schemaVersion: 1,
                python: pythonVersion,
                corpora: Object.fromEntries(
                  Object.entries(corpusOracles.corpora).map(
                    ([name, pinned]) => [
                      name,
                      {
                        observations: Array.from({ length: 6 }, () => ({
                          elapsedMs: 1000,
                          peakTreeBytes: 1200,
                          activeDescendants: 0,
                          resultSha256: hash(`measured ${name} result`),
                        })),
                        completeDiagnosticAndSelectedSourceParity: true,
                        manifestSha256: pinned.manifestSha256,
                        incumbentResultSha256WithoutVersion:
                          pinned.resultSha256WithoutVersion,
                        observedP95Ms: 1000,
                        peakTreeBytes: 1200,
                      },
                    ],
                  ),
                ),
              }
            : undefined;
        if (performance) {
          const original = `performance-${os}-qualification.json`;
          const reportSha256 = put(
            original,
            measuredCorpusOriginal(performance, {
              platform,
              node: header.node,
              version,
            }),
          );
          performance.reportSha256 = evidence[original] = reportSha256;
        }
        const name = `${kind}-${os}-${node}.json`;
        reports[name] = {
          platform,
          node,
          qualification,
          sha256: put(name, {
            ...header,
            version,
            npm: runtimePolicy.consumerNpm,
            manifestSha256,
            passed: true,
            archives: [
              {
                package: core.package,
                sha256: core.sha256,
                integrity: core.integrity,
              },
            ],
            records,
            platform,
            qualification,
            performance,
          }),
        };
      }

  const performanceAdmission = JSON.stringify({
    schemaVersion: 1,
    passed: true,
    candidateCommit: source,
    candidateManifestSha256: manifestSha256,
    laneEvidenceSha256: {
      "windows-x64": fixtureDigest,
      "ubuntu-26.04-x64": hash(Buffer.from("separate fixture")),
    },
    workloads: Object.fromEntries(
      ["windows-x64", "ubuntu-26.04-x64"].map((lane) => [
        lane,
        pairedReleaseFixture(),
      ]),
    ),
  });
  const approval = {
    schemaVersion: 3,
    version,
    source,
    manifestSha256,
    repository,
    owner: "maksymshostak",
    acceptedAt: "2026-12-03T00:00:00Z",
    operationId: "offline-core-fixture",
    controller: source,
    controllerDeltaSha256: hash(Buffer.alloc(0)),
    candidate: { run: "10", attempt: "1" },
    ...(omitChannel ? {} : { channel }),
    guards: {
      selectedLabels: { [core.package]: channel === "latest" ? "3.0.4" : null },
      defaults: { [core.package]: "3.0.4" },
      githubLatest: 99,
    },
  };
  evidence["release-review.json"] = put("release-review.json", {
    ...approval,
    phase: "review",
    decisions: Object.fromEntries(
      ["semver", "security", "wasmRights", "retention"].map((name) => [
        name,
        {
          outcome: "accepted",
          reviewer: "Offline fixture reviewer",
          rationale: "An explicit structurally complete offline fixture.",
          independent: true,
          evidence: [
            { url: "https://example.test/fixture", sha256: fixtureDigest },
          ],
        },
      ]),
    ),
    readiness: {
      artifact: {
        version,
        source,
        manifestSha256,
        coreSha256: core.sha256,
        coreIntegrity: core.integrity,
      },
      performanceAdmission,
      performanceAdmissionSha256: hash(Buffer.from(performanceAdmission)),
      restore: {
        version: "3.0.4",
        originalIntegrities: {
          [core.package]:
            "sha512-2YVWxoVT08deFuheG4GvmGPZYNs88sKl3cCarFYRHCEinvAM+KckfttubbMEN3plLzJJuTJ55MHy/nakHlytcg==",
          [`${core.package}-win32-x64`]:
            "sha512-/+fATMKrmf4guf5GAKEsL6Cs+swwn1UP4DzSHw6ojiYbcUrCmaBCE2iF+Tf66uyUPimQQY5T0C1sCfiKq34bgA==",
          [`${core.package}-linux-x64`]:
            "sha512-v/B5yLiMVhBSGBoUV5Y+xyOB7LY6BhZyeYRO08/NUPwDXcyMs0oJuCMUKLKtkbZGsyf/wrHz62DwiJO/30TkkQ==",
        },
        observedAssignmentsSha256: fixtureDigest,
        platforms: Object.fromEntries(
          ["win32-x64", "linux-x64"].map((platform) => [
            platform,
            {
              freshInstall: true,
              offlineLockReplay: true,
              checkAndFormat: true,
              originalsSha256: fixtureDigest,
            },
          ]),
        ),
      },
    },
  });
  const reviewSha256 = evidence["release-review.json"];
  const acceptance = {
    ...approval,
    phase: "acceptance",
    acceptedAt: "2026-12-03T00:05:00Z",
    reviewSha256,
    publicQualificationRun: "11",
    publicQualificationAttempt: "1",
    immutabilityObservation: {
      repository: "https://github.com/" + repository,
      endpoint:
        "https://api.github.com/repos/" + repository + "/immutable-releases",
      checkedAt: new Date().toISOString(),
      candidate: { version, source, manifestSha256 },
      responseBytes: '{"enabled":true}',
      sha256: hash('{"enabled":true}'),
    },
    stageInventory: {
      checkedAt: new Date().toISOString(),
      command: "npm stage list --json --registry=https://registry.npmjs.org/",
      packages: { [core.package]: { responseBytes: "[]", sha256: hash("[]") } },
    },
  };
  const origin = {
    package: core.package,
    source,
    run: "12",
    attempt: "1",
    state: "planned",
    reviewSha256,
  };
  const decision = { channel, operationId: approval.operationId, reviewSha256 };
  const origins = {
    schemaVersion: 2,
    version,
    artifactSource: source,
    manifestSha: manifestSha256,
    candidateRun: "10",
    controlSource: source,
    run: "12",
    attempt: "1",
    recovery: null,
    decision,
    records: [origin],
  };
  const originsSha256 = put("publication-origins.json", origins);
  const qualified = {
    schemaVersion: 3,
    version,
    source,
    channel,
    decision,
    manifestSha256,
    wasm,
    toolManifestSha256,
    origins: [origin],
    originsSha256,
    archives: [core],
    candidate,
    publication,
    reports,
    evidence,
    materials: {},
  };
  const staged = stageFixture({
    scratch,
    input,
    manifest,
    origins,
    review: approval,
    manifestSha: manifestSha256,
    originsSha: originsSha256,
  });
  const originalReview = renewedReview
    ? readFileSync(join(input, "release-review.json"), "utf8")
    : undefined;
  if (renewedReview) {
    const currentReviewSha = put("release-review.json", {
      ...JSON.parse(originalReview),
      acceptedAt: "2026-12-03T00:02:00Z",
    });
    const recovered = {
      ...origins,
      run: "13",
      recovery: { run: origins.run, attempt: origins.attempt, originsSha256 },
      decision: { ...decision, reviewSha256: currentReviewSha },
      records: [{ ...origin, state: "retained" }],
    };
    Object.assign(qualified, {
      decision: recovered.decision,
      origins: recovered.records,
      originsSha256: put("publication-origins.json", recovered),
    });
    evidence["release-review.json"] = currentReviewSha;
    acceptance.reviewSha256 = currentReviewSha;
  }
  acceptance.stagedTarballCheck = staged.check;
  if (channel === "latest")
    fixtureLatestRegistryReports(input, manifest, qualified, put);
  evidence["release-acceptance.json"] = put(
    "release-acceptance.json",
    acceptance,
  );
  const { journal } = staged;
  evidence["stage-core.jsonl"] = put("stage-core.jsonl", journal);
  evidence["stage-core-reconciliation.json"] = put(
    "stage-core-reconciliation.json",
    bindStagingReconciliation(
      journal,
      core,
      qualified.origins[0],
      qualified,
      originalReview,
    ),
  );
  qualified.materials["snapper-source.tar.gz"] = put(
    "snapper-source.tar.gz",
    readFileSync(upstream),
  );
  for (const [name, path] of Object.entries(releaseMaterialPaths(version)))
    qualified.materials[name] = hash(
      native("git", ["show", `${source}:${path}`], {
        cwd: root,
        encoding: null,
      }),
    );

  const assets = prepareGithubRelease(qualified, input, bundle, root);
  const sourceArchive = gitSource(qualified, root);
  return {
    scratch,
    input,
    directory: bundle,
    bundle,
    assets,
    sourceArchive,
    qualified,
    core,
    completeDistribution,
    coreBom,
    evidence,
    staged,
    ...(channel === "latest" ? { latest: staged } : {}),
  };
}
