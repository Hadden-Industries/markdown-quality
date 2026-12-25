// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  nodeSupport,
  resolveQualificationMatrix,
} from "../scripts/node-matrix.js";
import corpusOracles from "./fixtures/performance-oracles.json" with { type: "json" };
import { measuredCorpusOriginal } from "./helpers.js";

const repository = "Hadden-Industries/markdown-quality";
const core = "@hadden-industries/markdown-quality";
const host = {
  win32: {
    runner: "windows-2025-vs2026",
    os: "Windows",
    image: "win25-vs2026",
  },
  linux: { runner: "ubuntu-26.04", os: "Linux", image: "ubuntu26" },
}[process.platform];
const supportedHost = host !== undefined && process.arch === "x64";
const platform = `${process.platform}-${process.arch}`;
const nativeNames = [core + "-win32-x64", core + "-linux-x64", core];
const lane = fileURLToPath(
  new URL("../scripts/ci-command.js", import.meta.url),
);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// An independent wire fixture exercises the actual executable and its owned reader.
const encode = (value) => Buffer.from(JSON.stringify(value) + "\n");

function fixture(t, version, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "mq-lane-receipt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const native = version === "3.0.4";
  const schemaVersion = native ? 1 : 2;
  const engine = {
    backend: "wasm",
    target: "wasm32-unknown-unknown",
    glueSha256: "1".repeat(64),
    wasmSha256: changes.wasmSha256 ?? "3".repeat(64),
    sourceCommit: "4".repeat(40),
    patchSha256: "5".repeat(64),
    build: {
      rustVersion: "1.98.1",
      rustCommit: "a".repeat(40),
      wasmBindgenVersion: "0.2.126",
      cargoAuditableVersion: "0.7.7",
      cargoLockSha256: "9".repeat(64),
      profile: "release",
      cargoFeatures: ["wasm"],
    },
  };
  const manifestDigest = "2".repeat(64);
  const archiveBytes = Buffer.from("independent archive identity fixture");
  const filename = `hadden-industries-markdown-quality-${version}.tgz`;
  const integrity =
    "sha512-" + createHash("sha512").update(archiveBytes).digest("base64");
  const manifestArchives = (native ? nativeNames : [core]).map(
    (name, index) => ({
      name: name === core ? "core" : name.slice(core.length + 1),
      package: name,
      version,
      sha256: native ? String(index + 4).repeat(64) : sha256(archiveBytes),
      ...(!native && { filename, integrity, files: [] }),
    }),
  );
  function put(name, value) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    const bytes = encode(value);
    writeFileSync(file, bytes);
    return { file, sha256: sha256(bytes), size: bytes.length };
  }
  const lock = put("build-package-lock.json", {});
  const manifestSource = {
    head: source,
    tree: "b".repeat(40),
    clean: true,
    lockSha256: lock.sha256,
  };
  const manifest = put("release-manifest.json", {
    schemaVersion: native ? 1 : 2,
    version,
    source: manifestSource,
    archives: manifestArchives,
    ...(!native && {
      runtimePolicy: nodeSupport,
      qualificationMatrix: resolveQualificationMatrix(),
      toolManifestSha256: manifestDigest,
      wasm: {
        source: { commit: engine.sourceCommit },
        engine: {
          backend: engine.backend,
          target: engine.target,
          patchSha256: engine.patchSha256,
          build: engine.build,
          glue: { sha256: engine.glueSha256 },
          wasm: { sha256: engine.wasmSha256 },
        },
      },
    }),
  });
  const fixtures = {};
  if (!native) {
    writeFileSync(join(root, filename), archiveBytes);
    const spec = "file:archives/" + filename;
    const pk = put("consumer/seed/package.json", {
      name: "markdown-quality-frozen-consumer",
      version: "1.0.0",
      private: true,
      dependencies: { [core]: spec },
    });
    const lk = put("consumer/seed/package-lock.json", {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { [core]: spec } },
        ["node_modules/" + core]: { version, integrity, resolved: spec },
      },
    });
    const receipt = {
      schemaVersion: 1,
      manifestSha256: manifest.sha256,
      source: manifestSource,
      version,
      coreSha256: sha256(archiveBytes),
      coreIntegrity: integrity,
      packageSha256: pk.sha256,
      lockSha256: lk.sha256,
      npm: nodeSupport.consumerNpm,
    };
    put("consumer/consumer-fixture.json", receipt);
    const producer = {
      packageVersion: version,
      sourceCommitId: source,
      coreArchiveSha256: receipt.coreSha256,
      coreArchiveIntegrity: integrity,
      lockSha256: lk.sha256,
      engine,
      package: { name: core, version },
      source: manifestSource,
    };
    for (const layout of ["root", "isolated"]) {
      const prefix = `installed/${platform}/${process.versions.node}/${layout}`;
      const packageReceipt = put(prefix + "/package/installed.json", {
        layout,
        node: process.version,
        fixture: receipt,
        engine,
        runtime: { engine },
        installedFiles: [],
        graph: { dependencies: { [core]: { version } } },
        commands: Array.from({ length: 30 }, () => ({})),
      });
      const evidence = {
        layout,
        platform,
        node: process.version,
        source,
        manifestSha256: manifest.sha256,
        coreSha256: receipt.coreSha256,
        coreIntegrity: integrity,
        lockSha256: lk.sha256,
        packageReceiptSha256: packageReceipt.sha256,
      };
      for (const label of ["sdk", "cli"]) {
        const directory = prefix + "/git-qualification/" + label;
        const files = [];
        const member = (path, value) => {
          const observation = put(directory + "/" + path, value);
          files.push({
            path,
            sha256: observation.sha256,
            size: observation.size,
          });
          return observation.sha256;
        };
        const ids = {
          candidateCommitId: "c".repeat(40),
          trustedCommitId: "d".repeat(40),
        };
        const requestSha256 = member("request.json", {
          schemaVersion: 3,
          producer,
          engine,
          ...ids,
          profile: {
            toolchain: {
              lockFile:
                layout === "root"
                  ? "package-lock.json"
                  : "tooling/markdown/package-lock.json",
            },
          },
          ...(label === "cli" && { workflow: { producerCommitId: source } }),
        });
        const samples = Array.from({ length: 6 }, (_value, index) => {
          const receiptPath = "sample-" + (index + 1) + "/receipt.json";
          const receiptSha256 = member(receiptPath, {
            schemaVersion: 3,
            host: {
              node: process.version,
              platform: changes.wrongHost
                ? process.platform === "linux"
                  ? "win32"
                  : "linux"
                : process.platform,
              architecture: changes.wrongArchitecture ? "arm64" : "x64",
            },
            producer,
            engine,
            result: {
              engine,
              selection: { files: ["README.md"] },
              writtenPaths: [],
              operationStatus: "completed",
            },
            candidate: { commitId: ids.candidateCommitId },
            trusted: { commitId: ids.trustedCommitId },
          });
          return { receiptPath, receiptSha256, activeDescendants: 0 };
        });
        const windowSha256 = member("window.json", {
          schemaVersion: 3,
          producer,
          engine,
          passed: true,
          samples,
        });
        put(directory + "/artifact-index.json", {
          schemaVersion: 3,
          producerBinding: "trusted-profile",
          passed: true,
          problems: [],
          files,
          samples: samples.map(({ receiptPath }) => ({
            receiptPath,
            complete: true,
          })),
        });
        evidence[label] = {
          requestSha256,
          windowSha256,
          receipts: samples.map(({ receiptSha256 }) => receiptSha256),
        };
      }
      fixtures[layout] = evidence;
    }
    if (changes.wrongLayout) {
      const directory = join(
        root,
        "installed",
        platform,
        process.versions.node,
      );
      cpSync(
        join(directory, "root", "git-qualification"),
        join(directory, "isolated", "git-qualification"),
        { recursive: true },
      );
    }
  }
  const claimedEngine = changes.changedEngine
    ? { ...engine, wasmSha256: "f".repeat(64), glueSha256: "e".repeat(64) }
    : engine;
  const malformed = {
    extra: { ...engine, extra: true },
    hash: { ...engine, wasmSha256: 42 },
    features: {
      ...engine,
      build: { ...engine.build, cargoFeatures: ["native"] },
    },
  }[changes.malformedEngine];
  const observedEngine = Object.hasOwn(changes, "badCargoFeatures")
    ? {
        ...engine,
        build: { ...engine.build, cargoFeatures: changes.badCargoFeatures },
      }
    : (malformed ?? claimedEngine);
  const layouts = ["root", "isolated"].map((layout) => {
    const record = {
      layout,
      platform,
      installedVersion: version,
      allInstalledFileHashesVerified: true,
      frozenTransportedArchiveInstall: true,
      offlineFrozenLockReinstall: true,
      credentialFreeOfflineRuntime: true,
      unchangedDocumentAndConvergentFormatting: true,
      lifecycleScripts: "disabled",
      lockSha256: "7".repeat(64),
      runtimeQualification: {
        node: process.version,
        ...(!native && { engine: observedEngine }),
      },
      ...(!native && {
        ...(changes.missingEngine ? {} : { engine: observedEngine }),
        toolManifestSha256: changes.changedToolManifest
          ? "f".repeat(64)
          : manifestDigest,
        ...(!changes.missingInstalled && {
          installedQualification: fixtures[layout],
        }),
      }),
      ...(changes.nested && layout === "isolated" && { schemaVersion: 1 }),
    };
    const filename = layout + "-qualification.json";
    const original = put(filename, {
      schemaVersion:
        layout === "isolated"
          ? (changes.layoutSchemaVersion ?? schemaVersion)
          : schemaVersion,
      candidate: source,
      node: process.version,
      ...record,
    });
    return { ...record, evidence: { filename, sha256: original.sha256 } };
  });
  let archives = (
    changes.reverse ? [...manifestArchives].reverse() : manifestArchives
  ).map(({ package: name, sha256 }) => ({ package: name, sha256 }));
  if (changes.missing) archives = archives.slice(1);
  if (changes.extra)
    archives.push({ package: "@other/companion", sha256: "8".repeat(64) });
  if (changes.duplicate) archives[1] = archives[0];
  const performance = process.versions.node === nodeSupport.reference &&
    !changes.omitPerformance && {
      schemaVersion: 1,
      python: "3.15.2",
      corpora: Object.fromEntries(
        Object.entries(corpusOracles.corpora).map(([name, pinned]) => [
          name,
          {
            observations: Array.from({ length: 6 }, () => ({
              elapsedMs: 100,
              peakTreeBytes: 1234,
              activeDescendants: 0,
              resultSha256: sha256(`measured ${name} result`),
            })),
            completeDiagnosticAndSelectedSourceParity: true,
            manifestSha256: pinned.manifestSha256,
            incumbentResultSha256WithoutVersion:
              pinned.resultSha256WithoutVersion,
            observedP95Ms: 100,
            peakTreeBytes: 1234,
          },
        ]),
      ),
    };
  const measuredOriginal =
    performance &&
    put(
      "measured-corpora.json",
      measuredCorpusOriginal(performance, {
        platform,
        node: process.version,
        version,
      }),
    );
  if (performance) performance.reportSha256 = measuredOriginal.sha256;
  const report = put("consumer.json", {
    schemaVersion: changes.reportSchemaVersion ?? schemaVersion,
    version: changes.reportVersion ?? version,
    passed: true,
    candidate: source,
    node: process.version,
    npm: nodeSupport.consumerNpm,
    qualification: "transported candidate archives",
    platform,
    manifestSha256: manifest.sha256,
    archives,
    records: layouts,
    ...(performance && { performance }),
    ...(changes.corpusCorrectness && {
      corpusCorrectness: changes.corpusCorrectness,
    }),
  });
  const event = put("event.json", {});
  const metadata = {
    id: 501,
    name: "qualified-producer-1.zip",
    digest: "sha256:" + "a".repeat(64),
    size_in_bytes: 1200,
    expired: false,
    workflow_run: { id: 17, repository_id: 21, head_sha: source },
  };
  const entries = {
    501: metadata,
    502: { ...metadata, id: 502, name: "qualified-consumer-1.zip" },
    503: {
      ...metadata,
      id: 503,
      name: `installed-${host.runner}-${process.versions.node}-1.zip`,
    },
  };
  const hook = [
    "import assert from 'node:assert/strict';",
    "const entries = " + JSON.stringify(entries) + ";",
    "globalThis.fetch = async (url, options) => {",
    "const target = new URL(url);",
    "assert.equal(target.origin, 'https://api.github.com');",
    "assert.ok(target.pathname.startsWith('/repos/Hadden-Industries/markdown-quality/actions/artifacts/'));",
    "assert.equal(options.method ?? 'GET', 'GET');",
    "assert.equal(options.headers.Authorization, 'Bearer offline-ci-fixture');",
    "const data = entries[target.pathname.split('/').at(-1)]; assert.ok(data);",
    "return Response.json(data);",
    "};",
  ].join("\n");
  const runner = [
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "PATH",
    "Path",
    "VIRTUAL_ENV",
  ]
    .filter((name) => process.env[name])
    .map((name) => [name, process.env[name]]);
  const env = {
    ...Object.fromEntries(runner),
    GITHUB_REPOSITORY: repository,
    GITHUB_REPOSITORY_ID: "21",
    GITHUB_RUN_ID: "17",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: source,
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event.file,
    GH_TOKEN: "offline-ci-fixture",
    RUNNER_TEMP: root,
    RUNNER_OS: host.os,
    RUNNER_ARCH: "X64",
    ImageOS: host.image,
    ImageVersion: "20261203.1.0",
    CI_OS: host.runner,
    CI_ARCHIVE_ID: "501",
    CI_RELEASE_MANIFEST: manifest.file,
    CI_LAYOUT_DIRECTORY: root,
    CI_CONSUMER_ID: "502",
    CI_CONSUMER_DIRECTORY: join(root, "consumer"),
    CI_INSTALLED_EVIDENCE_ID: "503",
    CI_INSTALLED_EVIDENCE_DIRECTORY: join(root, "installed"),
    MARKDOWN_QUALITY_REPORT: report.file,
    ...(measuredOriginal && { CI_PERFORMANCE_REPORT: measuredOriginal.file }),
  };
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "data:text/javascript," + encodeURIComponent(hook),
      lane,
      "lane",
    ],
    { env, encoding: "utf8", windowsHide: true, timeout: 15_000 },
  );
  assert.ifError(child.error);
  const output = join(
    root,
    "ci-evidence",
    `ci-lane-${host.runner}-${process.versions.node}-17-1.json`,
  );
  return { child, output };
}

test(
  "normal CI lane records the current core and rejects historical archive receipts",
  {
    skip: !supportedHost,
  },
  (t) => {
    const { child, output } = fixture(t, "4.0.0");
    assert.equal(child.status, 0, child.stderr || child.stdout);
    const receipt = JSON.parse(readFileSync(output));
    assert.equal(receipt.status, "passed");
    assert.equal(receipt.consumer.version, "4.0.0");
    assert.equal(receipt.consumer.schemaVersion, 2);
    assert.equal(receipt.transport.id, 501);
    for (const options of [{}, { reverse: true }]) {
      const historical = fixture(t, "3.0.4", options);
      assert.equal(historical.child.status, 1);
      assert.match(
        historical.child.stderr,
        /Current CI lane requires a core-only archive/u,
      );
      assert.equal(existsSync(historical.output), false);
    }
  },
);

test(
  "reference lanes accept corpus correctness for minor and patch releases",
  { skip: !supportedHost || process.versions.node !== nodeSupport.reference },
  (t) => {
    const corpora = Object.fromEntries(
      Object.entries(corpusOracles.corpora).map(([name, pinned]) => [
        name,
        {
          completeDiagnosticAndSelectedSourceParity: true,
          manifestSha256: pinned.manifestSha256,
          incumbentResultSha256WithoutVersion:
            pinned.resultSha256WithoutVersion,
          resultSha256: sha256(`observed ${name} result`),
        },
      ]),
    );
    const corpusCorrectness = {
      schemaVersion: 1,
      python: "3.15.2",
      corpora,
    };
    for (const version of ["4.0.1", "4.1.0"]) {
      const { child, output } = fixture(t, version, {
        omitPerformance: true,
        corpusCorrectness,
      });
      assert.equal(child.status, 0, child.stderr || child.stdout);
      const receipt = JSON.parse(readFileSync(output));
      assert.equal(receipt.status, "passed");
      assert.equal(receipt.consumer.version, version);
      assert.equal(receipt.consumer.performance, undefined);
      assert.deepEqual(receipt.consumer.corpusCorrectness, corpusCorrectness);
    }
    for (const [evidence, reason] of [
      [undefined, /Reference lane needs corpus correctness evidence/u],
      [
        { ...corpusCorrectness, corpora: { owlapi: corpora.owlapi } },
        /both OwlAPI and WebVOWL/u,
      ],
      [
        {
          ...corpusCorrectness,
          corpora: {
            ...corpora,
            webvowl: { ...corpora.webvowl, resultSha256: "invalid" },
          },
        },
        /Invalid corpus resultSha256/u,
      ],
    ]) {
      const { child, output } = fixture(t, "4.0.1", {
        omitPerformance: true,
        corpusCorrectness: evidence,
      });
      assert.equal(child.status, 1);
      assert.match(child.stderr, reason);
      assert.equal(existsSync(output), false);
    }
    const incomplete = fixture(t, "4.0.1", {
      omitPerformance: true,
      corpusCorrectness,
      missingInstalled: true,
    });
    assert.equal(incomplete.child.status, 1);
    assert.match(
      incomplete.child.stderr,
      /Missing installed package and Git SDK/u,
    );
  },
);

test(
  "reference lanes require reviewed diagnostic additions only for their exact candidate",
  { skip: !supportedHost || process.versions.node !== nodeSupport.reference },
  (t) => {
    const version = "4.0.1";
    const review = corpusOracles.reviewedDiagnosticAdditions[version];
    const corpora = Object.fromEntries(
      Object.entries(corpusOracles.corpora).map(([name, pinned]) => [
        name,
        {
          completeDiagnosticAndSelectedSourceParity: true,
          manifestSha256: pinned.manifestSha256,
          incumbentResultSha256WithoutVersion:
            pinned.resultSha256WithoutVersion,
          resultSha256: sha256(`observed ${name} result`),
          reviewedDiagnosticAdditionsSha256: review.corpora[name],
        },
      ]),
    );
    const evidence = { schemaVersion: 1, python: "3.15.2", corpora };
    const candidate = {
      omitPerformance: true,
      wasmSha256: review.wasmSha256,
      corpusCorrectness: evidence,
    };
    const accepted = fixture(t, version, candidate);
    assert.equal(accepted.child.status, 0, accepted.child.stderr);
    assert.deepEqual(
      JSON.parse(readFileSync(accepted.output)).consumer.corpusCorrectness,
      evidence,
    );

    const missing = structuredClone(evidence);
    delete missing.corpora.owlapi.reviewedDiagnosticAdditionsSha256;
    const incorrect = structuredClone(evidence);
    incorrect.corpora.webvowl.reviewedDiagnosticAdditionsSha256 =
      review.corpora.owlapi;
    const differs = "reviewed diagnostic additions differ";
    const unexpected = "unexpected diagnostic additions";
    for (const [subject, options, message] of [
      [version, { corpusCorrectness: missing }, `owlapi ${differs}`],
      [version, { corpusCorrectness: incorrect }, `webvowl ${differs}`],
      [version, { wasmSha256: "3".repeat(64) }, `owlapi ${unexpected}`],
      ["4.1.0", {}, `owlapi ${unexpected}`],
    ]) {
      const { child, output } = fixture(t, subject, {
        ...candidate,
        ...options,
      });
      assert.equal(child.status, 1, child.stderr || child.stdout);
      assert.ok(child.stderr.includes(message), child.stderr);
      assert.equal(existsSync(output), false);
    }
  },
);

test(
  "normal CI lane refuses mixed receipt envelopes and incomplete archive summaries",
  { skip: !supportedHost },
  (t) => {
    for (const [version, options, reason] of [
      ["4.0.0", { layoutSchemaVersion: 1 }, /Layout evidence does not bind/u],
      [
        "4.0.0",
        { missingInstalled: true },
        /Missing installed package and Git SDK/u,
      ],
      [
        "4.0.0",
        { missingEngine: true },
        /Missing or invalid observed layout engine/u,
      ],
      ...["extra", "hash", "features"].map((malformedEngine) => [
        "4.0.0",
        { malformedEngine },
        /Missing or invalid observed layout engine/u,
      ]),
      ...[[], ["wasm", "wasm"], "wasm"].map((badCargoFeatures) => [
        "4.0.0",
        { badCargoFeatures },
        /Missing or invalid observed layout engine/u,
      ]),
      ["4.0.0", { changedToolManifest: true }, /Layout tool manifest differs/u],
      [
        "4.0.0",
        { changedEngine: true },
        /Engine differs from the trusted release manifest/u,
      ],
      ["4.0.0", { nested: true }, /Unexpected layout envelope field/u],
      ["4.0.0", { reportSchemaVersion: 1 }, /1 !== 2/u],
      ["4.0.0", { reportVersion: "3.0.4" }, /Consumer version differs/u],
      ["4.0.0", { wrongLayout: true }, /different layout lock path/u],
      ["4.0.0", { wrongHost: true }, /another host platform/u],
      ["4.0.0", { wrongArchitecture: true }, /another host architecture/u],
      ["4.0.0", { missing: true }, /archive summary differs/u],
      ["4.0.0", { extra: true }, /archive summary differs/u],
      ["4.0.0", { duplicate: true }, /archive summary differs/u],
    ]) {
      const { child, output } = fixture(t, version, options);
      assert.equal(child.status, 1, child.stdout + child.stderr);
      assert.match(child.stderr, reason);
      assert.equal(existsSync(output), false);
    }
  },
);
