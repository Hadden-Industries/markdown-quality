// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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

// Independently pin the resolver preimage order used in v5 SDK results.
export const resolverFiles = [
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
].map((path) => {
  const bytes = readFileSync(new URL("../" + path, import.meta.url));
  return { path, size: bytes.length, sha256: digest(bytes) };
});

const results = new Map();
const stdout = new Map();
function rawIdentity(name, header, resolver) {
  const { version } = header.package;
  const key = canonicalJson([
    name,
    version,
    header.runtime,
    header.engine,
    resolver ?? null,
  ]);
  if (!results.has(key)) {
    const result = {
      ...recipes[name].answer,
      ...policies[name],
      package: header.package,
      engine: header.engine,
      runtime: header.runtime,
      ...(resolver && { policyResolverInputsSha256: resolver }),
      tools: {
        markdownLayout: version,
        markdownLint: version,
        sentenceLayout: version,
      },
    };
    assert.ok(validate(result), JSON.stringify(validate.errors));
    const raw = encode(result);
    stdout.set(digest(raw), raw);
    results.set(key, { resultSha256: digest(raw), resultBytes: raw.length });
  }
  return results.get(key);
}

export function example(
  mode,
  version = mode === "measured" ? "5.0.0" : "5.0.1",
  runtime = { icu: "78.2", unicode: "17.0" },
  overrides = {},
) {
  const measured = mode === "measured";
  const engine = overrides.engine ?? {
    backend: "first-party",
    target: "node",
    version,
    sourceSha256: "d".repeat(64),
  };
  const source = overrides.source ?? {
    head: "1".repeat(40),
    tree: "2".repeat(40),
    lockSha256: "a".repeat(64),
    clean: true,
  };
  const reference = overrides.reference ?? nodeSupport.reference;
  const node = "v" + reference;
  const python = overrides.python ?? pythonTarget();
  const platform = overrides.platform ?? "win32";
  const archiveSha256 = overrides.archiveSha256 ?? "9".repeat(64);
  const subject = {
    version,
    platform: platform + "-x64",
    node,
    runtime: { node: reference, ...runtime },
    python,
    mode,
    engine,
    source,
    archiveSha256,
  };
  const header = {
    schemaVersion: 2,
    platform,
    node,
    runtime: { node: reference, ...runtime },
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
        ...rawIdentity(name, header, overrides.resolver),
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
          peakTreeBytes:
            i === 4 ? 536870912 : platform === "win32" ? 12345678 : 12345344,
          workerCount: 1,
          workerCountSha256: digest('{"workers":1}\n'),
          ...(platform === "win32"
            ? {
                memoryMetric:
                  "Windows Job Object peak committed bytes, including fresh Python driver and all descendants; not RSS",
                processesIncludingDriver: 2,
                cpuIncludesUnreapedDescendants: true,
              }
            : {
                memoryMetric:
                  "Sum of Linux process-group and owned descendant VmRSS, including fresh Python driver, sampled every 10 ms; brief peaks/children may be missed; shared pages may be counted more than once",
                sampledProcessesIncludingDriver: 2,
                memorySamples: 1,
                cpuIncludesUnreapedDescendants: false,
              }),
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

// Build the seven retained captures only when a test requests measurements.
export function samples(bytes) {
  const { corpora } = JSON.parse(bytes);
  const files = {};
  for (const [name, corpus] of Object.entries(corpora)) {
    for (const [index, observation] of corpus.observations.entries()) {
      const prefix = name + "-" + (index + 1) + ".";
      const receipt = { ...observation };
      delete receipt.semanticResultSha256;
      const processRecord = {};
      for (const key of [
        "peakTreeBytes",
        "activeDescendants",
        "processesIncludingDriver",
        "sampledProcessesIncludingDriver",
        "memorySamples",
        "userCpuMsIncludingDriver",
        "kernelCpuMsIncludingDriver",
        "memoryMetric",
        "cpuIncludesUnreapedDescendants",
        "timedOut",
        "exitCode",
        "resultSha256",
        "stderrSha256",
        "elapsedMs",
      ])
        if (key in receipt) processRecord[key] = receipt[key];
      files[prefix + "stdout.json"] = stdout.get(receipt.resultSha256);
      files[prefix + "stderr.txt"] = Buffer.alloc(0);
      files[prefix + "workers.json"] = encode({ workers: receipt.workerCount });
      files[prefix + "driver.stderr.txt"] = Buffer.alloc(0);
      files[prefix + "driver.stdout.txt"] = encode(receipt);
      files[prefix + "resources.json"] = encode(receipt);
      files[prefix + "process.json"] = encode(processRecord);
    }
  }
  return files;
}

export function sampleReader(bytes) {
  const files = samples(bytes);
  return (name, maximum) => {
    assert.ok(files[name].length <= maximum);
    return files[name];
  };
}

export { digest, encode, names, recipes };
