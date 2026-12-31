// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { nodeSupport } from "../scripts/node-matrix.js";
import { replaceFirst } from "./helpers.js";
import definitions from "./fixtures/performance-workloads.json" with { type: "json" };
import {
  example,
  digest,
  encode,
  names,
  recipes,
  resolverFiles,
  samples,
  sampleReader,
} from "./generated-corpus-fixture.js";
import {
  projectGeneratedCorpusEvidence as project,
  verifyGeneratedCorpusEvidence as verify,
} from "../scripts/generated-corpus-evidence.js";

for (const mode of ["measured", "correctness"]) {
  test(
    "generated " +
      mode +
      " evidence binds the reviewed pair to the release and exact samples",
    () => {
      const { subject, bytes, expected } = example(mode);
      const actual = project(bytes, subject);
      assert.deepEqual(actual, expected);
      verify(
        expected,
        subject,
        mode === "measured" ? bytes : undefined,
        mode === "measured" ? sampleReader(bytes) : undefined,
      );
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
      const read = mode === "measured" ? sampleReader(bytes) : undefined;
      const check = (receipt) =>
        verify(receipt, subject, mode === "measured" ? bytes : undefined, read);
      check(expected);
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
        assert.throws(() => check(changed), String(change));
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
    const original = mode === "measured" ? bytes : undefined;
    const read = mode === "measured" ? sampleReader(bytes) : undefined;
    verify(expected, subject, original, read);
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
      assert.throws(() => verify(expected, changed, original, read));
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
        () => verify(receipt, subject, original, read),
        String(change),
      );
      if (mode === "measured") receipt.reportSha256 = digest(renewed);
      assert.throws(
        () => verify(receipt, subject, renewed, read),
        String(change),
      );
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
      mode === "measured" ? sampleReader(nullable.bytes) : undefined,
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
      const read = mode === "measured" ? sampleReader(bytes) : undefined;
      verify(expected, subject, mode === "measured" ? bytes : undefined, read);
      const report = JSON.parse(bytes);
      for (const record of [report, expected])
        for (const name of names)
          for (const sample of record.corpora[name].observations)
            change(sample, name, record);
      const changed = encode(report);
      assert.throws(() => project(changed, subject));
      if (mode === "measured") expected.reportSha256 = digest(changed);
      assert.throws(() =>
        verify(
          expected,
          subject,
          mode === "measured" ? changed : undefined,
          read,
        ),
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

test("measured samples bind every raw capture to its original observation", () => {
  const { subject, bytes, expected } = example("measured");
  const files = samples(bytes);
  const read = (name, maximum) => {
    assert.equal(maximum, 8388608);
    return files[name];
  };
  assert.throws(() => verify(expected, subject, bytes), /sample/u);
  const prefix = "large-document-1.";
  for (const suffix of [
    "stdout.json",
    "stderr.txt",
    "workers.json",
    "driver.stderr.txt",
    "driver.stdout.txt",
    "resources.json",
    "process.json",
  ]) {
    const key = prefix + suffix;
    const before = files[key];
    files[key] = Buffer.from("!");
    assert.throws(() => verify(expected, subject, bytes, read), key);
    files[key] = before;
  }
  const key = "linked-tree-6.process.json";
  const before = files[key].toString();
  for (const changed of [
    before.replace('"timedOut":false', '"timedOut":true'),
    replaceFirst(before, "{", '{"timedOut":true,'),
    before.replace('"exitCode":1', '"exitCode":1.0'),
  ]) {
    files[key] = Buffer.from(changed);
    assert.throws(() => verify(expected, subject, bytes, read));
  }
  files[key] = Buffer.from(before.replace('"elapsedMs":7', '"elapsedMs":7.0'));
  verify(expected, subject, bytes, read);
});

const archive = { reference: nodeSupport.reference, files: resolverFiles };

test("archived originals and compact correctness require the exact SDK envelope length", () => {
  const { subject, bytes, expected } = example("correctness");
  assert.deepEqual(project(bytes, subject, archive), expected);
  const check = () => verify(expected, subject, undefined, undefined, archive);
  check();
  const original = JSON.parse(bytes);
  for (const record of [original, expected])
    for (const name of names)
      record.corpora[name].observations[0].resultBytes++;
  assert.throws(
    () => project(encode(original), subject, archive),
    /Invalid generated result length/u,
  );
  assert.throws(check, /Invalid generated result length/u);
});

test("rehashed SDK stdout still requires the admitted envelope and reviewed semantic answer", () => {
  const { subject, bytes } = example("measured");
  for (const [change, reason, archivedReason = reason] of [
    [(r) => (r.runtime.icu = "00.0"), /large-document runtime/u],
    [(r) => (r.engine.sourceSha256 = "0".repeat(64)), /large-document engine/u],
    [
      (r) =>
        (r.diagnostics[0].message = "~" + r.diagnostics[0].message.slice(1)),
      /generated semantic result/u,
    ],
    [
      (r) => (r.defaultConfigurationSha256 = "0".repeat(64)),
      /large-document defaultConfigurationSha256/u,
    ],
    [
      (r) => (r.policy.dialect = "bad"),
      /large-document policy/u,
      /archived SDK policy/u,
    ],
  ]) {
    const report = JSON.parse(bytes);
    const stdout = samples(bytes)["large-document-1.stdout.json"];
    const result = JSON.parse(stdout);
    change(result);
    const changed = encode(result);
    assert.equal(changed.length, stdout.length);
    for (const sample of report.corpora["large-document"].observations)
      sample.resultSha256 = digest(changed);
    const original = encode(report);
    const projected = project(original, subject);
    const files = samples(original);
    for (const key of Object.keys(files))
      if (key.startsWith("large-document-") && key.endsWith(".stdout.json"))
        files[key] = changed;
    const read = (name, maximum) => {
      assert.ok(files[name].length <= maximum);
      return files[name];
    };
    assert.throws(() => verify(projected, subject, original, read), reason);
    assert.throws(
      () => verify(projected, subject, original, read, archive),
      archivedReason,
    );
  }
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
  verify(project(original, subject), subject, original, sampleReader(original));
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
    verify(project(valid, subject), subject, valid, sampleReader(valid));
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
  const read = sampleReader(measured.bytes);
  verify(measured.expected, measured.subject, measured.bytes, read);
  assert.throws(() =>
    verify(measured.expected, measured.subject, undefined, read),
  );
  assert.throws(() =>
    verify(
      measured.expected,
      measured.subject,
      Buffer.concat([measured.bytes, Buffer.from("\n")]),
      read,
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

test("fresh generated evidence enforces the current reference, interpreter and resolver", () => {
  for (const overrides of [
    { reference: nodeSupport.compatibilityPins.at(-1) },
    { python: "3.15.0" },
  ]) {
    const { bytes, subject } = example(
      "measured",
      undefined,
      undefined,
      overrides,
    );
    assert.throws(() => project(bytes, subject));
  }
  const { bytes, subject, expected } = example(
    "measured",
    undefined,
    undefined,
    { resolver: "e".repeat(64) },
  );
  const read = sampleReader(bytes);
  assert.throws(
    () => verify(expected, subject, bytes, read),
    /policyResolverInputsSha256/u,
  );
});

test("archived generated measurements require each original resolver input", () => {
  const { bytes, subject, expected } = example("measured");
  const read = sampleReader(bytes);
  const check = (files) =>
    verify(expected, subject, bytes, read, {
      reference: nodeSupport.reference,
      files,
    });
  check(resolverFiles);
  for (const files of [
    resolverFiles.slice(1),
    [...resolverFiles, resolverFiles[0]],
    [{ ...resolverFiles[0], sha256: "bad" }, ...resolverFiles.slice(1)],
    [
      { ...resolverFiles[0], sha256: "a".repeat(64) },
      ...resolverFiles.slice(1),
    ],
  ])
    assert.throws(() => check(files), /resolver|policyResolverInputsSha256/u);
});

test("archived generated evidence retains its original stable Python minimum", () => {
  const { bytes, subject, expected } = example(
    "correctness",
    undefined,
    undefined,
    { python: "3.15.2" },
  );
  assert.deepEqual(project(bytes, subject, archive), expected);
  for (const python of ["3.15.1", "3.15.2rc1", "3.15", undefined]) {
    const original = JSON.parse(bytes);
    const candidate = { ...subject };
    if (python === undefined) {
      delete candidate.python;
      delete original.python;
    } else {
      candidate.python = python;
      original.python = python;
    }
    assert.throws(
      () => project(encode(original), candidate, archive),
      { code: "ERR_ASSERTION", actual: false, expected: true },
      String(python),
    );
  }
});
