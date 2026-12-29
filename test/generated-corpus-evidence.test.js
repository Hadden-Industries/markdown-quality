// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import Ajv from "ajv";
import schema from "../schemas/result.schema.json" with { type: "json" };
import { loadConfiguration } from "../src/configuration.js";
import { canonicalJson } from "../src/contracts.js";
import { effectivePolicy } from "../src/preset.js";
import { reportedResourcePolicy } from "../src/resource-controls.js";
import { consumer } from "./helpers.js";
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

// Expand the authored recipe without running a candidate or reading its output.
const recipes = JSON.parse(
  execFileSync(
    repositoryPython(),
    [
      "-B",
      "-c",
      `
import json
from performance_workloads import DEFINITIONS, _expected, _inputs, canonical, sha256
def recipe(definition):
    params = definition["construction"]
    files = [dict(path=p, bytes=len(t.encode()), sha256=sha256(t.encode()))
             for p,t in sorted(_inputs(params))]
    answer = canonical(_expected(params))
    return dict(files=files, digest=sha256(answer), answer=json.loads(answer))
print(json.dumps({n:recipe(d) for n,d in json.loads(DEFINITIONS.read_bytes()).items()}))
`,
    ],
    {
      cwd: new URL("../scripts/", import.meta.url),
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30000,
    },
  ),
);

const validate = new Ajv({ strict: true }).compile(schema);
const policies = {};
test.before(() => {
  for (const name of names) {
    const {
      policy,
      invocation,
      policySha256,
      effectiveConfigurationSha256,
      expectedResultSha256,
    } = definitions[name];
    const root = consumer(
      { after: test.after },
      {
        [invocation.config]: canonicalJson(policy) + "\n",
      },
    );
    const { config, resources, provenance } = loadConfiguration({
      root,
      ...invocation,
    });
    assert.equal(provenance.configurationBytesSha256, policySha256);
    assert.equal(
      provenance.effectiveConfigurationSha256,
      effectiveConfigurationSha256,
    );
    assert.equal(recipes[name].digest, expectedResultSha256);
    policies[name] = {
      ...provenance,
      preset: config.preset,
      configuration: config,
      policy: effectivePolicy(config),
      resourcePolicy: reportedResourcePolicy(resources),
    };
  }
});

const results = new Map();
function rawIdentity(name, header, runtime) {
  const { version } = header.package;
  const key = canonicalJson([name, version, runtime]);
  if (!results.has(key)) {
    const result = {
      ...recipes[name].answer,
      ...policies[name],
      package: header.package,
      engine: header.engine,
      runtime: { node: header.node.slice(1), ...runtime },
      tools: {
        markdownLayout: version,
        markdownLint: version,
        sentenceLayout: version,
      },
    };
    assert.ok(validate(result), JSON.stringify(validate.errors));
    const raw = encode(result);
    results.set(key, { resultSha256: digest(raw), resultBytes: raw.length });
  }
  return results.get(key);
}

function example(
  mode,
  version = mode === "measured" ? "5.0.0" : "5.0.1",
  runtime = { icu: "78.2", unicode: "17.0" },
) {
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
    runtime: { node: nodeSupport.reference, ...runtime },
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
    runtime: { node: nodeSupport.reference, ...runtime },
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
        ...rawIdentity(name, header, runtime),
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
        files: recipes[name].files,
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

for (const runtime of [
  { icu: null, unicode: null },
  { icu: "", unicode: "" },
  { icu: "79.1", unicode: null },
  { icu: "78.3.1", unicode: "17.0.0" },
]) {
  test("schema-valid runtime metadata " + JSON.stringify(runtime), () => {
    const { bytes, subject, expected } = example(
      "correctness",
      "5.10.11",
      runtime,
    );
    assert.deepEqual(project(bytes, subject), expected);
    verify(expected, subject);
  });
}

test("require independent producer runtime for original and compact evidence", () => {
  for (const mode of ["correctness", "measured"]) {
    const { bytes, subject, expected } = example(mode);
    for (const runtime of [
      undefined,
      null,
      { node: nodeSupport.reference },
      { ...subject.runtime, node: subject.node },
      { ...subject.runtime, node: "26.14.0" },
      { ...subject.runtime, icu: 78 },
      { ...subject.runtime, unicode: false },
      { ...subject.runtime, icu: "78.3" },
      { ...subject.runtime, unicode: "17.1" },
      { ...subject.runtime, unicode: "17.0.0" },
      { ...subject.runtime, extra: true },
    ]) {
      const changed = { ...subject, runtime };
      assert.throws(() => project(bytes, changed));
      assert.throws(() =>
        verify(expected, changed, mode === "measured" ? bytes : undefined),
      );
    }
    for (const change of [
      (record) => delete record.runtime,
      (record) => (record.runtime = null),
      (record) => delete record.runtime.node,
      (record) => delete record.runtime.icu,
      (record) => delete record.runtime.unicode,
      (record) => (record.runtime.icu = null),
      (record) => (record.runtime.icu = "78.3"),
      (record) => (record.runtime.unicode = "17.1"),
      (record) => (record.runtime.extra = true),
    ]) {
      const report = JSON.parse(bytes);
      const receipt = structuredClone(expected);
      change(report);
      change(receipt);
      const renewed = encode(report);
      assert.throws(() => project(renewed, subject), String(change));
      assert.throws(
        () => verify(receipt, subject, mode === "measured" ? bytes : undefined),
        String(change),
      );
      if (mode === "measured") receipt.reportSha256 = digest(renewed);
      assert.throws(() => verify(receipt, subject, renewed), String(change));
    }

    const nullable = example(mode, subject.version, {
      icu: null,
      unicode: null,
    });
    assert.deepEqual(
      project(nullable.bytes, nullable.subject),
      nullable.expected,
    );
    verify(
      nullable.expected,
      nullable.subject,
      mode === "measured" ? nullable.bytes : undefined,
    );
  }
});

function formerMinimum(report, name) {
  const definition = definitions[name];
  return encode({
    ...recipes[name].answer,
    package: report.package,
    engine: report.engine,
    runtime: { node: report.node.slice(1) },
    preset: definition.policy.preset,
    configurationOrigin: {
      kind: "file",
      path: definition.invocation.config,
      source: null,
    },
    configurationBytesSha256: definition.policySha256,
    effectiveConfigurationSha256: definition.effectiveConfigurationSha256,
  }).length;
}

function rejectImpossibleResults(label, change, runtime) {
  test("reject impossible raw results with " + label, () => {
    for (const mode of ["correctness", "measured"]) {
      const { bytes, subject, expected } = example(mode, "5.10.11", runtime);
      const report = JSON.parse(bytes);
      for (const record of [report, expected])
        for (const name of names)
          for (const sample of record.corpora[name].observations)
            change(sample, name, record);
      const changed = encode(report);
      assert.throws(() => project(changed, subject));
      if (mode === "measured") expected.reportSha256 = digest(changed);
      assert.throws(() =>
        verify(expected, subject, mode === "measured" ? changed : undefined),
      );
    }
  });
}

for (const delta of [-4, -1, 1, 4])
  rejectImpossibleResults(
    "paired shift " + delta,
    (sample) => (sample.resultBytes += delta),
  );

for (const [label, change] of Object.entries({
  "former partial minimum": (sample, name, report) =>
    (sample.resultBytes = formerMinimum(report, name)),
  "one byte below complete minimum": (sample) => sample.resultBytes--,
  "large at output limit": (sample, name) =>
    (sample.resultBytes =
      8 * 1024 * 1024 - (name === "linked-tree" ? 238656 : 0)),
  "equal sizes": (sample) => (sample.resultBytes = 1300000),
  "unequal residuals": (sample, name) => {
    if (name === "linked-tree") sample.resultBytes++;
  },
  "repeated hash": (sample) => (sample.resultSha256 = "a".repeat(64)),
  "over output limit": (sample, name) =>
    (sample.resultBytes =
      8 * 1024 * 1024 + 1 - (name === "linked-tree" ? 238656 : 0)),
})) {
  rejectImpossibleResults(label, change, { icu: "", unicode: "" });
}

for (const token of [
  '"bytes":13',
  '"pages":60',
  '"tabWidth":2',
  '"workerCount":1',
  '"activeDescendants":0',
  '"layout":29',
  '"processesIncludingDriver":2',
]) {
  test("preserve original integer token " + token, () => {
    const { bytes, subject } = example("measured");
    for (const suffix of [".0", "e0"]) {
      const changed = Buffer.from(
        bytes.toString().replace(token, token + suffix),
      );
      assert.notDeepEqual(changed, bytes);
      assert.deepEqual(JSON.parse(changed), JSON.parse(bytes));
      assert.throws(() => project(changed, subject));
    }
  });
}

test("Python durations may use floating-point tokens", () => {
  const { bytes, subject } = example("measured");
  const text = bytes
    .toString()
    .replace('"constructionMs":100', '"constructionMs":100.0')
    .replace('"verificationMs":[10', '"verificationMs":[1e-5')
    .replace('"elapsedMs":50', '"elapsedMs":50.0')
    .replace('"observedP95Ms":30000', '"observedP95Ms":30000.0')
    .replace(
      '"kernelCpuMsIncludingDriver":0',
      '"kernelCpuMsIncludingDriver":0.0',
    )
    .replace(
      '"userCpuMsIncludingDriver":10',
      '"userCpuMsIncludingDriver":10.0',
    );
  project(Buffer.from(text), subject);
});

function linuxExample() {
  const { bytes, subject } = example("measured", "5.0.1");
  const report = JSON.parse(bytes);
  report.platform = "linux";
  subject.platform = "linux-x64";
  assert.throws(() => project(encode(report), subject));
  for (const corpus of Object.values(report.corpora))
    for (const sample of corpus.observations) {
      delete sample.processesIncludingDriver;
      sample.sampledProcessesIncludingDriver = 2;
      // Allow time for process enumeration as well as each 10 ms sleep.
      sample.memorySamples = 1 + Math.floor(sample.elapsedMs / 11);
      sample.peakTreeBytes = Math.floor(sample.peakTreeBytes / 4096) * 4096;
      sample.cpuIncludesUnreapedDescendants = false;
      sample.memoryMetric =
        "Sum of Linux process-group and owned descendant VmRSS, including fresh Python driver, sampled every 10 ms; brief peaks/children may be missed; shared pages may be counted more than once";
    }
  return { original: encode(report), subject };
}

test("Linux uses sampled RSS and its own process counts", () => {
  const { original, subject } = linuxExample();
  verify(project(original, subject), subject, original);
  const report = JSON.parse(original);
  for (const corpus of Object.values(report.corpora))
    for (const sample of corpus.observations) sample.resultBytes++;
  assert.throws(() => project(encode(report), subject));
});

for (const change of [
  (samples) => (samples[1].memorySamples = 3002),
  (samples) => (samples[3].memorySamples = 100),
  (samples) => (samples[2].memorySamples = 0),
  (samples) => samples[0].peakTreeBytes++,
]) {
  test("Linux rejects " + change, () => {
    const { original, subject } = linuxExample();
    const changed = JSON.parse(original);
    change(changed.corpora["linked-tree"].observations);
    assert.throws(() => project(encode(changed), subject), String(change));
  });
}

for (const [polls, peak, contributors] of [
  [1, 4096, 2],
  [2, 4096, 3],
  [1, 9216, 2],
  [1, 8192, 3],
  [2, 8192, 4],
]) {
  test(`Linux rejects ${contributors} contributors at ${peak} bytes over ${polls} polls`, () => {
    const { original, subject } = linuxExample();
    const report = JSON.parse(original);
    const sample = report.corpora["linked-tree"].observations[0];
    sample.memorySamples = polls;
    sample.peakTreeBytes = 8192;
    sample.sampledProcessesIncludingDriver = 1 + polls;
    const valid = encode(report);
    verify(project(valid, subject), subject, valid);
    sample.peakTreeBytes = peak;
    sample.sampledProcessesIncludingDriver = contributors;
    assert.throws(() => project(encode(report), subject));
  });
}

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
