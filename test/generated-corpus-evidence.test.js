// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { nodeSupport } from "../scripts/node-matrix.js";
import { pythonTarget, repositoryPython } from "../scripts/python-target.js";
import definitions from "./fixtures/performance-workloads.json" with { type: "json" };
import {
  projectGeneratedCorpusEvidence as project,
  verifyGeneratedCorpusEvidence as verify,
} from "../scripts/generated-corpus-evidence.js";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value) + "\n");
const names = ["large-document", "linked-tree"];
const definitionHashes = [
  "6b39ae821a379593dfde3b412556699b4df0bd55dbf583cd14890920b7833cfb",
  "afa30b61c5ae3bdac4b1309c6d1c77e3c8e1a1c3049f114a322b08cb7cc78ddf",
];

// Materialize only the recipe's file records. The reviewed fixture owns the
// expected digests independently of the observer and the reader.
const inventories = JSON.parse(
  execFileSync(
    repositoryPython(),
    [
      "-B",
      "-c",
      `
import json
from performance_workloads import DEFINITIONS, _inputs, sha256
def inventory(definition):
    return [dict(path=p, bytes=len(t.encode()), sha256=sha256(t.encode()))
            for p,t in sorted(_inputs(definition["construction"]))]
print(json.dumps({n:inventory(d) for n,d in json.loads(DEFINITIONS.read_bytes()).items()}))
`,
    ],
    {
      cwd: new URL("../scripts/", import.meta.url),
      windowsHide: true,
      timeout: 30000,
    },
  ),
);

function example(mode, version = mode === "measured" ? "5.0.0" : "5.0.1") {
  const measured = mode === "measured";
  const engine = {
    backend: "first-party",
    target: "node",
    version,
    sourceSha256: "d".repeat(64),
  };
  const source = {
    head: "1".repeat(40),
    tree: "2".repeat(40),
    lockSha256: "a".repeat(64),
    clean: true,
  };
  const node = "v" + nodeSupport.reference;
  const python = pythonTarget();
  const archiveSha256 = "9".repeat(64);
  const subject = {
    version,
    platform: "win32-x64",
    node,
    python,
    mode,
    engine,
    source,
    archiveSha256,
  };
  const header = {
    schemaVersion: 2,
    platform: "win32",
    node,
    python,
    mode,
    layout: "root",
    engine,
    source,
    package: { name: "@hadden-industries/markdown-quality", version },
  };
  const original = { ...header, corpora: {} };
  const expected = { ...header, archiveSha256, corpora: {} };
  for (const [index, name] of names.entries()) {
    const definition = definitions[name];
    const {
      revision,
      manifestSha256,
      policySha256,
      invocationSha256,
      expectedResultSha256,
      diagnosticsByRule,
      effectiveConfigurationSha256,
    } = definition;
    const definitionSha256 = definitionHashes[index];
    const observations = (measured ? [50, 30000, 45, 3, 200, 7] : [0]).map(
      (elapsedMs, i) => ({
        workload: name,
        engine,
        version,
        resultSchemaVersion: 7,
        resultSha256: (index ? "b" : "c").repeat(64),
        resultBytes: 1000000,
        stderrSha256: digest(""),
        activeDescendants: 0,
        timedOut: false,
        errors: [],
        exitCode: 1,
        operationStatus: "completed",
        qualityStatus: "findings",
        selected: index ? 65 : 60,
        diagnosticCount: index ? 4640 : 5937,
        diagnosticsByRule,
        effectiveConfigurationSha256,
        semanticResultSha256: expectedResultSha256,
        ...(measured && {
          elapsedMs,
          peakTreeBytes: i === 4 ? 536870912 : 12345678,
          workerCount: 1,
          workerCountSha256: digest('{"workers":1}\n'),
          memoryMetric:
            "Windows Job Object peak committed bytes, including fresh Python driver and all descendants; not RSS",
          processesIncludingDriver: 2,
          cpuIncludesUnreapedDescendants: true,
          kernelCpuMsIncludingDriver: 0,
          userCpuMsIncludingDriver: 10,
        }),
      }),
    );
    const common = {
      observations,
      completeResultVerified: true,
      ...(measured && { observedP95Ms: 30000, peakTreeBytes: 536870912 }),
    };
    original.corpora[name] = {
      ...common,
      definition,
      manifest: {
        storage: "generated",
        workload: name,
        definitionVersion: revision,
        definitionSha256,
        sha256: manifestSha256,
        files: inventories[name],
      },
      constructionMs: 100,
      verificationMs: Array(measured ? 7 : 2).fill(10),
    };
    expected.corpora[name] = {
      ...common,
      definitionVersion: revision,
      definitionSha256,
      manifestSha256,
      policySha256,
      invocationSha256,
      expectedResultSha256,
    };
  }
  const bytes = encode(original);
  if (measured) expected.reportSha256 = digest(bytes);
  return { subject, bytes, expected };
}

for (const mode of ["measured", "correctness"]) {
  test(
    "generated " +
      mode +
      " evidence binds the reviewed pair to the release and exact samples",
    () => {
      const { subject, bytes, expected } = example(mode);
      const actual = project(bytes, subject);
      assert.deepEqual(actual, expected);
      verify(expected, subject, mode === "measured" ? bytes : undefined);
      actual.corpora["linked-tree"].observations[0].diagnosticsByRule.layout =
        0;
      assert.deepEqual(project(bytes, subject), expected);
    },
  );
  test(
    "generated " +
      mode +
      " originals reject changed inventory, identity, answers and process receipts",
    () => {
      const { subject, bytes } = example(mode);
      for (const change of [
        (r) => (r.schemaVersion = 1),
        (r) => (r.layout = "isolated"),
        (r) => (r.platform = "linux"),
        (r) => (r.node = "v20.0.0"),
        (r) => (r.python = "3.99.0"),
        (r) => (r.engine.sourceSha256 = "b".repeat(64)),
        (r) => (r.source.clean = false),
        (r) => (r.source.lockSha256 = "c".repeat(64)),
        (r) => (r.source.tree = "c".repeat(40)),
        (r) => (r.source.extra = 1),
        (r) => (r.package.version = "4.0.1"),
        (r) => (r.mode = mode === "measured" ? "correctness" : "measured"),
        (r) =>
          (r.corpora = Object.fromEntries(Object.entries(r.corpora).reverse())),
        (r) => (r.corpora.owlapi = {}),
        (r) => delete r.corpora["linked-tree"],
        (_, c) => (c.definition.policy.preset = "other"),
        (_, c) => c.manifest.files[0].bytes++,
        (_, c) => c.manifest.files.pop(),
        (_, c) => (c.manifest.files[0].alias = true),
        (_, c) => c.manifest.files.reverse(),
        (_, c) => (c.completeResultVerified = false),
        (_, c) => c.observations.push(c.observations[0]),
        (_, c) => c.observations.pop(),
        (_, c) => c.verificationMs.pop(),
        (_, c, s) => s.errors.push("failed"),
        (_, c, s) => s.selected--,
        (_, c, s) => (s.qualityStatus = "clean"),
        (_, c, s) => (s.operationStatus = "failed"),
        (_, c, s) => (s.exitCode = 0),
        (_, c, s) => (s.timedOut = true),
        (_, c, s) => (s.activeDescendants = 1),
        (_, c, s) => (s.semanticResultSha256 = "f".repeat(64)),
        (_, c, s) => s.diagnosticsByRule.layout--,
        (_, c, s) => (s.resultSchemaVersion = 6),
        (_, c, s) => (s.resultBytes = 0),
        (_, c, s) => (s.resultSha256 = "bad"),
        (_, c, s) => (s.engine.version = "4.0.1"),
        (_, c, s) => (s.extra = true),
      ]) {
        const report = JSON.parse(bytes);
        const corpus = report.corpora["linked-tree"];
        change(report, corpus, corpus.observations[0]);
        assert.throws(() => project(encode(report), subject), String(change));
      }
      const duplicate = Buffer.from(
        bytes.toString().replace('"exitCode":1', '"exitCode":0,"exitCode":1'),
      );
      assert.deepEqual(JSON.parse(duplicate), JSON.parse(bytes));
      assert.throws(() => project(duplicate, subject));
      assert.throws(() =>
        project(Buffer.concat([Buffer.from("\uFEFF"), bytes]), subject),
      );
      assert.throws(() => project(bytes, { ...subject, version: "4.0.1" }));
    },
  );
  test(
    "generated " + mode + " compact evidence is independently checked",
    () => {
      const { subject, bytes, expected } = example(mode);
      for (const change of [
        (r) => (r.archiveSha256 = "a".repeat(64)),
        (r) =>
          (r.corpora = Object.fromEntries(Object.entries(r.corpora).reverse())),
        (_, c) => (c.expectedResultSha256 = "c".repeat(64)),
        (_, c) => delete c.policySha256,
        (_, c) => (c.observations[0].semanticResultSha256 = "a".repeat(64)),
        (_, c) => (c.observations[0].qualityStatus = "clean"),
        (_, c) => (c.observations[0].exitCode = 0),
        (_, c) => c.observations[0].selected--,
        (_, c) => (c.observations[0].elapsedMs = 15),
        (_, c) => (c.observations[0].resultSha256 = "invalid"),
      ]) {
        const changed = structuredClone(expected);
        change(changed, changed.corpora["large-document"]);
        assert.throws(
          () =>
            verify(changed, subject, mode === "measured" ? bytes : undefined),
          String(change),
        );
      }
    },
  );
}

test("Linux uses sampled RSS and its own process counts", () => {
  const { bytes, subject } = example("measured", "5.0.1");
  const report = JSON.parse(bytes);
  report.platform = "linux";
  subject.platform = "linux-x64";
  assert.throws(() => project(encode(report), subject));
  for (const corpus of Object.values(report.corpora))
    for (const sample of corpus.observations) {
      delete sample.processesIncludingDriver;
      sample.sampledProcessesIncludingDriver = 2;
      sample.memorySamples = 100;
      sample.cpuIncludesUnreapedDescendants = false;
      sample.memoryMetric =
        "Sum of Linux process-group and owned descendant VmRSS, including fresh Python driver, sampled every 10 ms; brief peaks/children may be missed; shared pages may be counted more than once";
    }
  const original = encode(report);
  verify(project(original, subject), subject, original);
  report.corpora["linked-tree"].observations[2].memorySamples = 0;
  assert.throws(() => project(encode(report), subject));
});

test("only measured originals satisfy the initial major gate", () => {
  const { bytes, subject, expected } = example("correctness", "5.0.0");
  assert.deepEqual(project(bytes, subject), expected);
  assert.throws(() => verify(expected, subject, bytes));
  const measured = example("measured");
  assert.throws(() => verify(measured.expected, measured.subject));
  assert.throws(() =>
    verify(
      measured.expected,
      measured.subject,
      Buffer.concat([measured.bytes, Buffer.from("\n")]),
    ),
  );
});

test("six observations use exact maxima and matching result identities", () => {
  const { subject, bytes } = example("measured");
  for (const change of [
    (c) => c.observedP95Ms--,
    (c) => c.peakTreeBytes--,
    (c) => (c.observedP95Ms = ++c.observations[1].elapsedMs),
    (c) => (c.peakTreeBytes = ++c.observations[4].peakTreeBytes),
    (c) => (c.observations[5].elapsedMs = 0),
    (c) => (c.observations[5].resultSha256 = "e".repeat(64)),
    (c) => c.observations[5].resultBytes++,
    (c) => c.observations[0].workerCount++,
    (c) => (c.observations[0].memoryMetric = "RSS"),
    (c) => delete c.observations[1].processesIncludingDriver,
  ]) {
    const report = JSON.parse(bytes);
    change(report.corpora["large-document"]);
    assert.throws(() => project(encode(report), subject), String(change));
  }
});
