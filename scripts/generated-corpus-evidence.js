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

// Frozen v5 SDK preimage order. Use admitted package digests without loading
// executable code from the archived release.
function archivedResolverDigest(files) {
  const paths = [
    "src/configuration.js",
    "src/schema-definition.js",
    "src/schema-validation.js",
    "src/path-pattern.js",
    "src/markdown-rule-descriptions.js",
    "src/preset.js",
    "src/analyzer-limits.js",
    "src/resource-controls.js",
    "src/execution-defaults.js",
    "schemas/configuration.schema.json",
    "schemas/effective-configuration.schema.json",
  ];
  const inputs = paths.map((path) => {
    const matches = files.filter((file) => file.path === path);
    assert.equal(
      matches.length,
      1,
      "Expected one archived resolver input " + path,
    );
    const [file] = matches;
    assert.match(
      file.sha256,
      sha256,
      "Invalid archived resolver digest " + path,
    );
    return { path, sha256: file.sha256 };
  });
  return hash(canonicalJson(inputs));
}

// Generated schema 2, revision 1. Both reviewed definitions bind the same
// policy and invocation. The original SDK defaults and compact configuration,
// policy and resourcePolicy agree across the Linux and Windows captures.
const archivedDefinitions = {
  "large-document":
    "6b39ae821a379593dfde3b412556699b4df0bd55dbf583cd14890920b7833cfb",
  "linked-tree":
    "afa30b61c5ae3bdac4b1309c6d1c77e3c8e1a1c3049f114a322b08cb7cc78ddf",
};
const archivedDefaults =
  "9331e01f70fa2976400ab795a52d3d67b91f03fae3923498143b84c78ec8630f";
const archivedPolicySha256 =
  "699118361268f0ed384774778b3d967885e345ce93dd8972ed0b7ef617ab739b";
const archivedPolicyBytes = 8053;

function currentPolicy({ policy, invocation }) {
  const resources = resolveResourcePolicy([
    { origin: "invocation", analyzerLimits: invocation.analyzerLimits },
  ]);
  const configuration = resolveEffectiveConfiguration(
    policy,
    resources.analyzerLimits,
  );
  return {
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
  };
}

function resultEnvelope(header, name, archivedResolver) {
  const { version } = header.package;
  const definition = definitions[name];
  if (archivedResolver) {
    assert.equal(header.schemaVersion, 2);
    assert.equal(
      hash(canonicalJson(definition)),
      archivedDefinitions[name],
      "Unknown archived workload revision",
    );
  }
  return {
    package: header.package,
    engine: header.engine,
    tools: {
      markdownLayout: version,
      markdownLint: version,
      sentenceLayout: version,
    },
    runtime: header.runtime,
    ...(archivedResolver
      ? {
          preset: definition.policy.preset,
          defaultConfigurationSha256: archivedDefaults,
          policyResolverInputsSha256: archivedResolver,
        }
      : currentPolicy(definition)),
    configurationOrigin: {
      kind: "file",
      path: definition.invocation.config,
      source: null,
    },
    configurationBytesSha256: definition.policySha256,
    effectiveConfigurationSha256: definition.effectiveConfigurationSha256,
  };
}

function same(actual, expected, label) {
  assert.ok(isDeepStrictEqual(actual, expected), "Invalid generated " + label);
}

function inputsFor(
  {
    version,
    platform,
    node,
    runtime,
    python,
    mode,
    engine,
    source,
    archiveSha256,
  },
  archive,
) {
  const contract = releaseContract(version);
  assert.equal(contract.backend, "first-party");
  assert.ok(["win32-x64", "linux-x64"].includes(platform));
  assert.equal(
    node,
    "v" + (archive ? archive.reference : nodeSupport.reference),
  );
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
  // The first generated schema required stable Python 3.15.2. The archived
  // Node policy does not record later changes to the development patch floor.
  assert.ok(
    typeof python === "string" &&
      supportsPython(python, archive ? "3.15.2" : undefined),
  );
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
  return {
    schemaVersion: 2,
    mode,
    platform: platform.split("-")[0],
    node,
    runtime: producer,
    python,
    layout: "root",
    package: { name: contract.members.core, version },
    engine,
    source,
  };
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

function projectCorpora(corpora, header, original, archive) {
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
  const archivedResolver = archive && archivedResolverDigest(archive.files);
  for (const [index, name] of names.entries()) {
    const envelope = resultEnvelope(header, name, archivedResolver);
    // Joining the archived policy replaces two braces with one comma.
    // Joining the semantic answer also adds the final LF.
    const envelopeBytes =
      Buffer.byteLength(JSON.stringify(envelope)) +
      (archive ? archivedPolicyBytes - 1 : 0);
    assert.equal(
      results[index].resultBytes,
      semanticBytes(definitions[name]) + envelopeBytes,
      "Invalid generated result length for " + name,
    );
  }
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

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function pythonRecord(bytes) {
  const text = utf8.decode(bytes);
  const report = JSON.parse(text, preserveIntegers);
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
  return report;
}

function verifyResult(bytes, header, name, archivedResolver) {
  const text = utf8.decode(bytes);
  const result = JSON.parse(text);
  // performance-check.mjs writes exactly one JSON.stringify result and LF.
  assert.ok(
    // eslint-disable-next-line json-quality/no-json-stringify-identity -- Match the SDK wire spelling byte for byte, including LF, before semantic comparison.
    JSON.stringify(result) + "\n" === text,
    "Invalid generated stdout encoding",
  );
  const definition = definitions[name];
  for (const [key, value] of Object.entries(
    resultEnvelope(header, name, archivedResolver),
  )) {
    same(result[key], value, name + " " + key);
    delete result[key];
  }
  if (archivedResolver) {
    const { configuration, policy, resourcePolicy } = result;
    assert.equal(
      hash(canonicalJson({ configuration, policy, resourcePolicy })),
      archivedPolicySha256,
      "Invalid archived SDK policy",
    );
    delete result.configuration;
    delete result.policy;
    delete result.resourcePolicy;
  }
  assert.equal(
    hash(canonicalJson(result)),
    definition.expectedResultSha256,
    "Invalid generated semantic result",
  );
}

/** Reconcile each capture immediately after validating the measured projection.
 * The reader resolves a fixed filename within the admitted lane and enforces
 * the supplied byte ceiling before loading it. */
export function verifyGeneratedSamples(projection, read, archive) {
  assert.equal(typeof read, "function", "Missing generated sample reader");
  assert.equal(projection.mode, "measured");
  const archivedResolver = archive && archivedResolverDigest(archive.files);
  const processFields = [
    "elapsedMs",
    "peakTreeBytes",
    "memoryMetric",
    "cpuIncludesUnreapedDescendants",
    "userCpuMsIncludingDriver",
    "kernelCpuMsIncludingDriver",
    "activeDescendants",
    "timedOut",
    "exitCode",
    "resultSha256",
    "stderrSha256",
    ...(projection.platform === "win32"
      ? ["processesIncludingDriver"]
      : ["sampledProcessesIncludingDriver", "memorySamples"]),
  ];
  for (const name of names) {
    const { observations } = projection.corpora[name];
    for (const [index, observation] of observations.entries()) {
      const prefix = name + "-" + (index + 1) + ".";
      const sample = (suffix) => {
        const bytes = read(prefix + suffix, resultLimit);
        assert.ok(
          Buffer.isBuffer(bytes) && bytes.length <= resultLimit,
          "Invalid generated sample " + prefix + suffix,
        );
        return bytes;
      };
      const stdout = sample("stdout.json");
      assert.equal(
        stdout.length,
        observation.resultBytes,
        prefix + "stdout.json",
      );
      assert.equal(
        hash(stdout),
        observation.resultSha256,
        prefix + "stdout.json",
      );
      // verifyObservations pins the same digest across all six captures.
      if (index === 0) verifyResult(stdout, projection, name, archivedResolver);
      assert.equal(
        hash(sample("stderr.txt")),
        observation.stderrSha256,
        prefix + "stderr.txt",
      );
      const workers = sample("workers.json");
      assert.equal(
        hash(workers),
        observation.workerCountSha256,
        prefix + "workers.json",
      );
      same(
        pythonRecord(workers),
        { workers: observation.workerCount },
        prefix + "workers.json",
      );
      assert.equal(
        sample("driver.stderr.txt").length,
        0,
        prefix + "driver.stderr.txt",
      );
      const receipt = { ...observation };
      delete receipt.semanticResultSha256;
      for (const suffix of ["resources.json", "driver.stdout.txt"])
        same(pythonRecord(sample(suffix)), receipt, prefix + suffix);
      same(
        pythonRecord(sample("process.json")),
        Object.fromEntries(processFields.map((key) => [key, receipt[key]])),
        prefix + "process.json",
      );
    }
  }
}

/** Read one observer original against the admitted package and caller-selected
 * lane. The caller must supply subject.runtime from the independently admitted
 * producer, never from the report or an unrelated verifier process. Both v2
 * headers retain that identity. Projection alone cannot establish eligibility. */
export function projectGeneratedCorpusEvidence(bytes, subject, archive) {
  const expected = inputsFor(subject, archive);
  assert.ok(Buffer.isBuffer(bytes) && bytes.length <= 64 * 1024 * 1024);
  const { corpora, ...header } = pythonRecord(bytes);
  same(header, expected, "original header");
  const compact = projectCorpora(corpora, expected, true, archive);
  return {
    ...header,
    archiveSha256: subject.archiveSha256,
    ...(header.mode === "measured" && { reportSha256: hash(bytes) }),
    corpora: compact,
  };
}

/** Check a compact claim against the same independently admitted subject.runtime
 * as projection. Only an untimed check can travel without the authenticated
 * runner original. Only authenticated archive readback supplies the frozen
 * reference and original core inventory in archive. */
export function verifyGeneratedCorpusEvidence(
  evidence,
  subject,
  bytes,
  readMeasuredCorpusSampleBytes,
  archive,
) {
  const expected = inputsFor(subject, archive);
  if (requiresCorpusMeasurements(subject.version))
    assert.equal(subject.mode, "measured");
  const { corpora, ...header } = evidence;
  same(Object.keys(corpora), names, "workload order");
  if (subject.mode === "measured" || bytes !== undefined) {
    same(
      evidence,
      projectGeneratedCorpusEvidence(bytes, subject, archive),
      "receipt against original",
    );
    if (subject.mode === "measured")
      verifyGeneratedSamples(evidence, readMeasuredCorpusSampleBytes, archive);
  } else {
    same(
      header,
      { ...expected, archiveSha256: subject.archiveSha256 },
      "correctness header",
    );
    projectCorpora(corpora, expected, false, archive);
  }
}
