// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import {
  defaultConfigurationSha256,
  policyResolverInputsSha256,
  resolveEffectiveConfiguration,
} from "../src/configuration.js";
import { defaultExecutionProfilePath } from "../src/execution-defaults.js";
import { effectivePolicy } from "../src/preset.js";
import {
  reportedResourcePolicy,
  resolveResourcePolicy,
} from "../src/resource-controls.js";
import { canonicalJson } from "../src/contracts.js";
import definitions from "../test/fixtures/performance-workloads.json" with { type: "json" };
import { nodeSupport } from "./node-matrix.js";
import { supportsPython } from "./python-target.js";
import { hash } from "./release-bytes.js";
import {
  releaseContract,
  requiresCorpusMeasurements,
} from "./release-coordinates.js";

const memoryMetrics = {
  win32:
    "Windows Job Object peak committed bytes, including fresh Python driver and all descendants; not RSS",
  linux:
    "Sum of Linux process-group and owned descendant VmRSS, including fresh Python driver, sampled every 10 ms; brief peaks/children may be missed; shared pages may be counted more than once",
};
const names = ["large-document", "linked-tree"];
const resultLimit = 8 * 1024 * 1024;
const sha256 = /^[a-f0-9]{64}$/u;

// UTF-8 lengths of performance_workloads.canonical(_expected(...)), keyed
// by the reviewed semantic digest. Tests expand the recipe independently.
const answerBytes = {
  "989770d65c568848b8c9d45cbc9fd9e0a0c12c2e683e11f3bc465cae8bb0cb0b": 1241751,
  a52653306f1a0b6634a5bdf8eede2915ea9926bad5e260e35f0e0ac898110ed2: 1003095,
};

function semanticBytes(definition) {
  const size = answerBytes[definition.expectedResultSha256];
  assert.ok(Number.isSafeInteger(size), "Unknown generated answer");
  return size;
}

function envelopeBytes(header, definition, runtime) {
  const { version } = header.package;
  const { policy, invocation } = definition;
  const resources = resolveResourcePolicy([
    { origin: "invocation", analyzerLimits: invocation.analyzerLimits },
  ]);
  const configuration = resolveEffectiveConfiguration(
    policy,
    resources.analyzerLimits,
  );
  const identity = {
    package: header.package,
    engine: header.engine,
    tools: {
      markdownLayout: version,
      markdownLint: version,
      sentenceLayout: version,
    },
    runtime,
    preset: configuration.preset,
    configuration,
    policy: effectivePolicy(configuration),
    resourcePolicy: reportedResourcePolicy({
      ...resources,
      executionProfile: {
        kind: "absent",
        path: defaultExecutionProfilePath,
        bytesSha256: null,
      },
    }),
    defaultConfigurationSha256,
    policyResolverInputsSha256,
    configurationOrigin: {
      kind: "file",
      path: invocation.config,
      source: null,
    },
    configurationBytesSha256: definition.policySha256,
    effectiveConfigurationSha256: definition.effectiveConfigurationSha256,
  };
  // performance-check.mjs joins these nonempty objects (two braces become
  // one comma) and appends LF, leaving their combined byte length unchanged.
  return Buffer.byteLength(JSON.stringify(identity));
}

function same(actual, expected, label) {
  assert.ok(isDeepStrictEqual(actual, expected), "Invalid generated " + label);
}

function inputsFor({
  version,
  platform,
  node,
  runtime,
  python,
  mode,
  engine,
  source,
  archiveSha256,
}) {
  const contract = releaseContract(version);
  assert.equal(contract.backend, "first-party");
  assert.ok(["win32-x64", "linux-x64"].includes(platform));
  assert.equal(node, "v" + nodeSupport.reference);
  const { icu, unicode } = runtime;
  for (const value of [icu, unicode])
    assert.ok(
      value === null ||
        (typeof value === "string" && value.length <= resultLimit),
      "Invalid generated runtime version",
    );
  const producer = { node: runtime.node, icu, unicode };
  assert.equal(producer.node, node.slice(1));
  same(runtime, producer, "producer runtime");
  assert.ok(typeof python === "string" && supportsPython(python));
  assert.ok(["measured", "correctness"].includes(mode));
  assert.match(archiveSha256, sha256);
  assert.match(engine.sourceSha256, sha256);
  same(
    engine,
    {
      backend: "first-party",
      target: "node",
      version,
      sourceSha256: engine.sourceSha256,
    },
    "engine",
  );
  const { head, tree, lockSha256 } = source;
  for (const id of [head, tree]) assert.match(id, /^[a-f0-9]{40}$/u);
  assert.match(lockSha256, sha256);
  same(source, { head, tree, lockSha256, clean: true }, "source");
  const header = {
    schemaVersion: 2,
    mode,
    platform: platform.split("-")[0],
    node,
    python,
    layout: "root",
    package: { name: contract.members.core, version },
    engine,
    source,
  };
  return { header, runtime: producer };
}

function verifyInventory(manifest, name, definition, pins) {
  const { files, ...identity } = manifest;
  same(
    identity,
    {
      storage: "generated",
      workload: name,
      definitionVersion: pins.definitionVersion,
      definitionSha256: pins.definitionSha256,
      sha256: pins.manifestSha256,
    },
    name + " manifest",
  );
  assert.ok(Array.isArray(files) && files.length === definition.fileCount);
  // performance_corpus._inventory_digest uses Python's default separators
  // and sorted keys. The generated ASCII paths require no JSON escaping.
  const records = files.map((file) => {
    const { bytes, path, sha256: digest } = file;
    same(file, { bytes, path, sha256: digest }, "inventory entry");
    assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
    assert.match(path, /^[a-zA-Z0-9 ./_-]+$/u);
    assert.match(digest, sha256);
    return (
      '{"bytes": ' +
      bytes +
      ', "path": "' +
      path +
      '", "sha256": "' +
      digest +
      '"}'
    );
  });
  assert.equal(hash("[" + records.join(", ") + "]"), pins.manifestSha256);
}

function duration(value) {
  assert.ok(Number.isFinite(value) && value >= 0);
  return value;
}

function count(value, minimum = 1) {
  assert.ok(Number.isSafeInteger(value) && value >= minimum);
  return value;
}

function measurement(sample, platform) {
  const { elapsedMs, peakTreeBytes, workerCount } = sample;
  assert.ok(duration(elapsedMs) > 0 && elapsedMs <= 30000);
  assert.ok(count(peakTreeBytes) <= 536870912);
  count(workerCount);
  const windows = platform === "win32";
  if (!windows) {
    // Linux x64 reports VmRSS in KiB but accounts for 4096-byte pages.
    const peakPages = count(peakTreeBytes / 4096);
    const polls = count(sample.memorySamples);
    assert.ok((polls - 1) * 10 <= elapsedMs);
    // Every poll includes the same driver and at most one other contributor
    // per remaining page. Other identities may change between polls.
    assert.ok(
      sample.sampledProcessesIncludingDriver <= 1 + polls * (peakPages - 1),
    );
  }
  return {
    elapsedMs,
    peakTreeBytes,
    workerCount,
    workerCountSha256: hash(canonicalJson({ workers: workerCount }) + "\n"),
    memoryMetric: memoryMetrics[platform],
    cpuIncludesUnreapedDescendants: windows,
    kernelCpuMsIncludingDriver: duration(sample.kernelCpuMsIncludingDriver),
    userCpuMsIncludingDriver: duration(sample.userCpuMsIncludingDriver),
    ...(windows
      ? { processesIncludingDriver: count(sample.processesIncludingDriver, 2) }
      : {
          sampledProcessesIncludingDriver: count(
            sample.sampledProcessesIncludingDriver,
            2,
          ),
          memorySamples: sample.memorySamples,
        }),
  };
}

function verifyObservations(name, observations, header, definition) {
  const measured = header.mode === "measured";
  assert.ok(
    Array.isArray(observations) && observations.length === (measured ? 6 : 1),
  );
  const { resultSha256, resultBytes } = observations[0];
  assert.match(resultSha256, sha256);
  assert.ok(count(resultBytes) <= resultLimit);
  const {
    selected,
    diagnosticCount,
    diagnosticsByRule,
    effectiveConfigurationSha256,
    expectedResultSha256,
    exitCode,
    operationStatus,
    qualityStatus,
  } = definition;
  for (const sample of observations) {
    assert.match(sample.stderrSha256, sha256);
    same(
      sample,
      {
        workload: name,
        resultSchemaVersion: 7,
        version: header.package.version,
        engine: header.engine,
        errors: [],
        timedOut: false,
        activeDescendants: 0,
        selected,
        diagnosticCount,
        diagnosticsByRule,
        effectiveConfigurationSha256,
        exitCode,
        operationStatus,
        qualityStatus,
        semanticResultSha256: expectedResultSha256,
        resultSha256,
        resultBytes,
        stderrSha256: sample.stderrSha256,
        ...(measured && measurement(sample, header.platform)),
      },
      name + " observation",
    );
  }
  // At six observations nearest-rank p95 is the maximum.
  return measured
    ? {
        observedP95Ms: Math.max(...observations.map((s) => s.elapsedMs)),
        peakTreeBytes: Math.max(...observations.map((s) => s.peakTreeBytes)),
      }
    : {};
}

function projectCorpus(name, corpus, header, original) {
  const definition = definitions[name];
  const {
    revision,
    manifestSha256,
    policySha256,
    invocationSha256,
    expectedResultSha256,
  } = definition;
  const pins = {
    definitionVersion: revision,
    definitionSha256: hash(canonicalJson(definition)),
    manifestSha256,
    policySha256,
    invocationSha256,
    expectedResultSha256,
  };
  const { observations, ...fields } = corpus;
  const summary = {
    completeResultVerified: true,
    ...verifyObservations(name, observations, header, definition),
  };
  if (original) {
    const { manifest, constructionMs, verificationMs, ...claims } = fields;
    same(claims, { ...summary, definition }, name + " original");
    duration(constructionMs);
    assert.ok(
      Array.isArray(verificationMs) &&
        verificationMs.length === observations.length + 1,
    );
    verificationMs.forEach(duration);
    verifyInventory(manifest, name, definition, pins);
  } else same(fields, { ...summary, ...pins }, name + " receipt");
  return { ...summary, ...pins, observations };
}

function projectCorpora(corpora, header, runtime, original) {
  same(Object.keys(corpora), names, "workload order");
  const projected = Object.fromEntries(
    names.map((name) => [
      name,
      projectCorpus(name, corpora[name], header, original),
    ]),
  );
  // Different pinned semantic answers cannot come from the same raw bytes.
  const results = names.map((name) => projected[name].observations[0]);
  assert.equal(
    new Set(results.map((sample) => sample.resultSha256)).size,
    names.length,
    "Repeated generated result",
  );
  // Both checks share one policy, invocation and producer runtime. Only
  // the authored semantic answer changes the compact stdout length.
  const residuals = results.map(
    ({ resultBytes }, index) =>
      resultBytes - semanticBytes(definitions[names[index]]),
  );
  assert.equal(
    new Set(residuals).size,
    1,
    "Inconsistent generated result lengths",
  );
  for (const [index, name] of names.entries())
    assert.equal(
      results[index].resultBytes,
      semanticBytes(definitions[name]) +
        envelopeBytes(header, definitions[name], runtime),
      "Invalid generated result length for " + name,
    );
  return projected;
}

const durations = new Set([
  "constructionMs",
  "elapsedMs",
  "observedP95Ms",
  "kernelCpuMsIncludingDriver",
  "userCpuMsIncludingDriver",
]);

function preserveIntegers(key, value, context) {
  // Only durations can be floats. verificationMs is the sole numeric array.
  // Python hashes 13 and 13.0 differently even though JS parses both as 13.
  if (typeof value === "number" && !Array.isArray(this) && !durations.has(key))
    assert.equal(context.source, String(value), "Invalid generated integer");
  return value;
}

/** Read one observer original against the admitted package and caller-selected
 * lane. The caller must supply subject.runtime from the independently admitted
 * producer, never from the report or an unrelated verifier process. Runtime
 * stays outside the v2 header. Projection alone cannot establish eligibility. */
export function projectGeneratedCorpusEvidence(bytes, subject) {
  const { header: expected, runtime } = inputsFor(subject);
  assert.ok(Buffer.isBuffer(bytes) && bytes.length <= 64 * 1024 * 1024);
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const report = JSON.parse(text, preserveIntegers);
  const { corpora, ...header } = report;
  same(header, expected, "original header");
  const compact = projectCorpora(corpora, header, runtime, true);
  // Python emits no escapes in this closed ASCII vocabulary. Each key
  // contributes one separator, including keys overwritten by JSON.parse.
  assert.ok(!text.includes("\\"), "Unexpected generated escape");
  const keyCount = (value) => {
    let total = 0;
    const separator = /"\s*:/gu;
    while (separator.test(value)) total++;
    return total;
  };
  assert.equal(
    keyCount(text),
    keyCount(JSON.stringify(report)),
    "Duplicate generated key",
  );
  return {
    ...header,
    archiveSha256: subject.archiveSha256,
    ...(header.mode === "measured" && { reportSha256: hash(bytes) }),
    corpora: compact,
  };
}

/** Check a compact claim against the same independently admitted subject.runtime
 * as projection. Only an untimed check can travel without the authenticated
 * runner original. */
export function verifyGeneratedCorpusEvidence(evidence, subject, bytes) {
  const { header: expected, runtime } = inputsFor(subject);
  if (requiresCorpusMeasurements(subject.version))
    assert.equal(subject.mode, "measured");
  const { corpora, ...header } = evidence;
  same(Object.keys(corpora), names, "workload order");
  if (subject.mode === "measured" || bytes !== undefined) {
    same(
      evidence,
      projectGeneratedCorpusEvidence(bytes, subject),
      "receipt against original",
    );
  } else {
    same(
      header,
      { ...expected, archiveSha256: subject.archiveSha256 },
      "correctness header",
    );
    projectCorpora(corpora, expected, runtime, false);
  }
}
