// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { consumer } from "./helpers.js";
import {
  compareCheckReports,
  executeQualityRequest,
  runQuality,
  validateQualityResult,
} from "../src/quality.js";
import {
  capturedInputManifest,
  createPublishedCheckReport,
  readPublishedResultSchema,
} from "./published-check-fixture.js";
const historicalSchema = readPublishedResultSchema("1.0.3");
const currentSchema = readPublishedResultSchema("4.0.1");
const comparisonSchema = JSON.parse(
  readFileSync(new URL("../schemas/comparison.schema.json", import.meta.url)),
);

const historicalCheck = (files = []) =>
  createPublishedCheckReport("1.0.3", 1, files);
const publishedCheck = (files) => createPublishedCheckReport("4.0.1", 6, files);
test("comparison CLI exposes a bypass for its input-file byte ceiling", (t) => {
  const original = historicalCheck();
  const root = consumer(t, {
    "old.json": JSON.stringify(original) + " ".repeat(8 * 1024 * 1024),
    "new.json": JSON.stringify(original),
    "schema.json": JSON.stringify(historicalSchema),
    "inputs.json": "[]",
  });
  const script = fileURLToPath(
    new URL("../scripts/compare-check-reports.js", import.meta.url),
  );
  const paths = [
    "old.json",
    "new.json",
    "schema.json",
    "schema.json",
    "inputs.json",
    "inputs.json",
  ].map((path) => join(root, path));
  const bounded = spawnSync(process.execPath, [script, ...paths], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.notEqual(bounded.status, 0);
  assert.match(bounded.stderr, /bounded regular JSON file/u);
  const unlimited = spawnSync(
    process.execPath,
    [script, "--no-input-size-limit", ...paths],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(unlimited.status, 0, unlimited.stderr);
  assert.deepEqual(JSON.parse(unlimited.stdout).added, []);
});
test("comparison and comparison schema accept reports beyond default diagnostic and source byte ceilings", () => {
  const original = historicalCheck(["a.md"]);
  const candidate = structuredClone(original);
  Object.assign(candidate, {
    outcome: "findings",
    exitCode: 1,
    unchanged: [],
    unprocessed: ["a.md"],
  });
  candidate.diagnostics = Array.from({ length: 10001 }, (_, index) => ({
    path: "a.md",
    source: "eslint",
    rule: "markdown/no-missing-label-refs",
    line: index + 1,
    column: 121,
    message: "Long prose.",
    severity: "warning",
  }));
  const inputs = [{ path: "a.md", bytes: 3000000, sha256: "a".repeat(64) }];
  const comparison = compareCheckReports({
    incumbent: original,
    candidate,
    incumbentSchema: historicalSchema,
    candidateSchema: historicalSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.equal(comparison.added.length, 10001);
  const validate = new Ajv({ strict: true }).compile(comparisonSchema);
  assert.ok(validate(comparison), JSON.stringify(validate.errors));
});
test("read-only report comparison requires identical captured source identities", () => {
  const original = historicalCheck(["a.md"]);
  const candidate = structuredClone(original);
  candidate.diagnostics.push({
    path: "a.md",
    source: "eslint",
    rule: "markdown/no-missing-label-refs",
    line: 3,
    column: 1,
    message: "Prose observation.",
    severity: "warning",
  });
  Object.assign(candidate, {
    outcome: "findings",
    exitCode: 1,
    unchanged: [],
    unprocessed: ["a.md"],
  });
  const inputs = [{ path: "a.md", bytes: 10, sha256: "a".repeat(64) }];
  const comparison = compareCheckReports({
    incumbent: original,
    candidate,
    incumbentSchema: historicalSchema,
    candidateSchema: historicalSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.equal(comparison.added.length, 1);
  assert.equal(comparison.resolved.length, 0);
  assert.equal(comparison.candidate.exitCode, 1);
  assert.equal(comparison.schemaVersion, 3);
  assert.equal(comparison.incumbent.configurationBytesSha256, null);
  assert.equal(comparison.incumbent.effectiveConfigurationSha256, null);
  assert.match(comparison.incumbent.selectionSha256, /^[a-f0-9]{64}$/u);
  assert.match(comparison.incumbent.inputManifestSha256, /^[a-f0-9]{64}$/u);
  const validate = new Ajv({ strict: true }).compile(comparisonSchema);
  assert.ok(validate(comparison), JSON.stringify(validate.errors));
  assert.deepEqual(original.diagnostics, []);
  assert.throws(
    () =>
      compareCheckReports({
        incumbent: original,
        candidate,
        incumbentSchema: historicalSchema,
        candidateSchema: historicalSchema,
        incumbentInputs: inputs,
        candidateInputs: [{ ...inputs[0], sha256: "b".repeat(64) }],
      }),
    /identical/u,
  );
  assert.throws(
    () =>
      compareCheckReports({
        incumbent: original,
        candidate: { ...candidate, schemaVersion: 88 },
        incumbentSchema: historicalSchema,
        candidateSchema: historicalSchema,
        incumbentInputs: inputs,
        candidateInputs: inputs,
      }),
    /schema/u,
  );
});

const linkedGuide = "# Guide\n\n[Usage](usage.md#usage).\n";
const missingUsageFragment = {
  path: "guide.md",
  source: "quality",
  rule: "quality/unresolved-local-fragment",
  line: 3,
  column: 1,
  message:
    "Local fragment #usage does not match a heading or supported anchor in usage.md.",
  severity: "error",
};

test("development checks observe findings when a read dependency changes", async (t) => {
  const root = consumer(t, {
    "guide.md": linkedGuide,
    "usage.md": "# Usage\n",
  });
  const request = { root, files: ["guide.md"] };
  const incumbent = await runQuality(request);
  writeFileSync(join(root, "usage.md"), "# Overview\n");
  const candidate = await runQuality(request);
  validateQualityResult(incumbent, { exitCode: 0 });
  validateQualityResult(candidate, { exitCode: 1 });
  assert.deepEqual(candidate.selection.files, ["guide.md"]);
  assert.deepEqual(candidate.selection.readDependencies, ["usage.md"]);
  assert.ok(
    candidate.diagnostics.some(
      (item) =>
        item.path === missingUsageFragment.path &&
        item.rule === missingUsageFragment.rule,
    ),
  );
  assert.equal(readFileSync(join(root, "guide.md"), "utf8"), linkedGuide);
});

test("published selected-file comparison carries dependency-driven finding changes", () => {
  const incumbent = publishedCheck(["guide.md"]);
  const candidate = publishedCheck(["guide.md"]);
  for (const report of [incumbent, candidate]) {
    report.configuration.links.checkLocalTargets = true;
    report.selection.readDependencies = ["usage.md"];
  }
  candidate.diagnostics = [missingUsageFragment];
  candidate.qualityStatus = "findings";
  candidate.exitCode = 1;
  const inputs = capturedInputManifest("guide.md", linkedGuide);
  const result = compareCheckReports({
    incumbent,
    candidate,
    incumbentSchema: currentSchema,
    candidateSchema: currentSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.equal(
    result.incumbent.inputManifestSha256,
    result.candidate.inputManifestSha256,
  );
  assert.deepEqual(result.added, [missingUsageFragment]);
});

test("historical comparison preserves configuration and distinguishes rewording from changed findings", () => {
  const original = historicalCheck(["a.md"]);
  Object.assign(original, {
    outcome: "findings",
    exitCode: 1,
    unchanged: [],
    unprocessed: ["a.md"],
  });
  original.configuration = {
    schemaVersion: 1,
    preset: "authored-gfm@1",
    include: ["**/*.md"],
    layout: { endOfLine: "preserve" },
  };
  original.diagnostics = [
    {
      path: "a.md",
      source: "eslint",
      rule: "trailing-whitespace",
      line: 1,
      column: 2,
      severity: "error",
      message: "Old wording.",
    },
  ];
  const candidate = structuredClone(original);
  candidate.configuration.layout.endOfLine = "lf";
  candidate.diagnostics[0].message = "New wording.";
  candidate.diagnostics.push({
    ...candidate.diagnostics[0],
    source: "formatter",
    rule: "layout",
    message: "Would format.",
  });
  const inputs = [{ path: "a.md", bytes: 10, sha256: "a".repeat(64) }];
  const compare = (report = candidate) =>
    compareCheckReports({
      incumbent: original,
      candidate: report,
      incumbentSchema: historicalSchema,
      candidateSchema: historicalSchema,
      incumbentInputs: inputs,
      candidateInputs: inputs,
    });
  const result = compare();
  assert.deepEqual(result.incumbent.configuration, original.configuration);
  assert.deepEqual(result.candidate.configuration, candidate.configuration);
  assert.equal(result.retained.length, 1);
  assert.equal(result.added.length, 1);
  assert.equal(result.resolved.length, 0);
  assert.deepEqual(result.messageChanges, [
    { before: original.diagnostics[0], after: candidate.diagnostics[0] },
  ]);
  assert.deepEqual(result.formattingDriftPaths, {
    incumbent: [],
    candidate: ["a.md"],
  });
  for (const invalid of [
    { ...candidate, outcome: "error" },
    {
      ...candidate,
      errors: [{ code: "READ", message: "Incomplete operation." }],
    },
    { ...candidate, unprocessed: [], unchanged: [] },
    { ...candidate, unprocessed: [], unchanged: ["a.md"] },
    { ...candidate, exitCode: 0, unprocessed: [], unchanged: ["a.md"] },
  ])
    assert.throws(() => compare(invalid), /complete read-only/u);
  assert.throws(
    () =>
      compare({
        ...candidate,
        diagnostics: [{ ...candidate.diagnostics[0], path: "b.md" }],
      }),
    /selected scope/u,
  );
  const duplicates = structuredClone(candidate);
  duplicates.diagnostics = [
    candidate.diagnostics[0],
    { ...candidate.diagnostics[0], message: "Different wording." },
  ];
  const duplicateBefore = structuredClone(duplicates);
  duplicateBefore.diagnostics.push({
    ...candidate.diagnostics[0],
    message: "Dropped wording.",
  });
  const duplicateResult = compareCheckReports({
    incumbent: duplicateBefore,
    candidate: duplicates,
    incumbentSchema: historicalSchema,
    candidateSchema: historicalSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.equal(duplicateResult.retained.length, 2);
  assert.deepEqual(duplicateResult.messageChanges, []);
  assert.deepEqual(
    duplicateResult.resolved.map((d) => d.message),
    ["Dropped wording."],
  );
  const reordered = structuredClone(duplicates);
  reordered.diagnostics = [
    { ...duplicates.diagnostics[0], message: "Changed wording." },
    duplicates.diagnostics[0],
  ];
  const reorderedResult = compareCheckReports({
    incumbent: duplicates,
    candidate: reordered,
    incumbentSchema: historicalSchema,
    candidateSchema: historicalSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.deepEqual(
    reorderedResult.messageChanges.map(({ before, after }) => [
      before.message,
      after.message,
    ]),
    [["Different wording.", "Changed wording."]],
  );
});

test("published schema-6 complete check reports preserve the comparison contract", () => {
  const incumbent = publishedCheck(["a.md"]);
  assert.equal(incumbent.engine.backend, "wasm");
  assert.equal(incumbent.operationStatus, "completed");
  assert.equal(incumbent.qualityBasis, "input");
  const candidate = structuredClone(incumbent);
  candidate.policy.formatter.endOfLine = "crlf";
  candidate.diagnostics.push({
    path: "a.md",
    source: "quality",
    rule: "quality/non-nfc-prose",
    line: 1,
    column: 1,
    message: "Prose observation.",
    severity: "info",
  });
  candidate.qualityStatus = "findings";
  const inputs = capturedInputManifest("a.md", "Alpha.\n");
  const comparison = compareCheckReports({
    incumbent,
    candidate,
    incumbentSchema: currentSchema,
    candidateSchema: currentSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.equal(comparison.schemaVersion, 3);
  assert.equal(comparison.incumbent.reportSchemaVersion, 6);
  assert.deepEqual(comparison.incumbent.policy, incumbent.policy);
  assert.deepEqual(comparison.candidate.policy, candidate.policy);
  assert.notDeepEqual(comparison.incumbent.policy, comparison.candidate.policy);
  assert.equal(
    comparison.incumbent.configurationBytesSha256,
    incumbent.configurationBytesSha256,
  );
  assert.equal(
    comparison.incumbent.effectiveConfigurationSha256,
    incumbent.effectiveConfigurationSha256,
  );
  assert.match(
    comparison.candidate.effectiveConfigurationSha256,
    /^[a-f0-9]{64}$/u,
  );
  assert.equal(
    comparison.incumbent.selectionSha256,
    comparison.candidate.selectionSha256,
  );
  assert.equal(comparison.added.length, 1);
  assert.deepEqual(comparison.formattingDriftPaths, {
    incumbent: [],
    candidate: [],
  });
  const validate = new Ajv({ strict: true }).compile(comparisonSchema);
  assert.ok(validate(comparison), JSON.stringify(validate.errors));
  const mismatchedPatchVersion = {
    ...incumbent,
    package: { ...incumbent.package, version: "4.0.0" },
  };
  assert.equal(
    new Ajv({ strict: true }).compile(currentSchema)(mismatchedPatchVersion),
    true,
  );
  assert.throws(
    () =>
      compareCheckReports({
        incumbent: mismatchedPatchVersion,
        candidate,
        incumbentSchema: currentSchema,
        candidateSchema: currentSchema,
        incumbentInputs: inputs,
        candidateInputs: inputs,
      }),
    { code: "INVALID_REPORT" },
  );
  const repair = publishedCheck(["a.md"]);
  repair.operation = "format";
  repair.qualityBasis = "applied";
  repair.documentResults[0].writeStatus = "unchanged";
  const [{ bytes, sha256 }] = inputs;
  repair.documentResults[0].candidate = {
    inputSha256: sha256,
    inputBytes: bytes,
    outputSha256: sha256,
    outputBytes: bytes,
    changed: false,
  };
  assert.equal(new Ajv({ strict: true }).compile(currentSchema)(repair), true);
  assert.throws(
    () =>
      compareCheckReports({
        incumbent,
        candidate: repair,
        incumbentSchema: currentSchema,
        candidateSchema: currentSchema,
        incumbentInputs: inputs,
        candidateInputs: inputs,
      }),
    /complete read-only/u,
  );
});

test("development checks and repairs validate against the installed package", async (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n" });
  const check = await executeQualityRequest({ mode: "check", root });
  validateQualityResult(check, { operation: "check", exitCode: 0 });
  assert.equal(check.operationStatus, "completed");
  assert.equal(check.qualityBasis, "input");
  const repair = await runQuality({ mode: "format", root });
  validateQualityResult(repair, { operation: "format", exitCode: 0 });
  assert.equal(repair.operationStatus, "completed");
  assert.equal(repair.qualityBasis, "applied");
});

test("comparison accepts published schema values independently of JSON property order", () => {
  const inputs = [{ path: "a.md", bytes: 7, sha256: "a".repeat(64) }];
  const incumbent = historicalCheck(["a.md"]);
  const candidate = {
    ...incumbent,
    package: { ...incumbent.package, version: "1.0.2" },
  };
  const reordered = Object.fromEntries(
    Object.entries(historicalSchema).reverse(),
  );
  reordered.properties = Object.fromEntries(
    Object.entries(historicalSchema.properties).reverse(),
  );
  const validateHistorical = new Ajv({ strict: true }).compile(
    historicalSchema,
  );
  assert.equal(validateHistorical(incumbent), true);
  assert.equal(validateHistorical(candidate), true);
  const report = compareCheckReports({
    incumbent,
    candidate,
    incumbentSchema: historicalSchema,
    candidateSchema: reordered,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  });
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.incumbent.reportSchemaVersion, 1);
  assert.equal(report.candidate.package.version, "1.0.2");
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.resolved, []);
});

const historicalRequest = () => {
  const incumbent = historicalCheck(["a.md"]);
  const inputs = [{ path: "a.md", bytes: 7, sha256: "a".repeat(64) }];
  return {
    incumbent,
    candidate: structuredClone(incumbent),
    incumbentSchema: historicalSchema,
    candidateSchema: historicalSchema,
    incumbentInputs: inputs,
    candidateInputs: inputs,
  };
};

for (const [label, modifiedSchema] of [
  ["permissive", {}],
  ["invalid", { type: "imaginary" }],
  ["modified", { ...historicalSchema, description: "Unpublished annotation." }],
  [
    "reordered required array",
    { ...historicalSchema, required: [...historicalSchema.required].reverse() },
  ],
]) {
  test(`comparison rejects caller schema variant ${label} on either side`, () => {
    const request = historicalRequest();
    for (const side of ["incumbentSchema", "candidateSchema"])
      assert.throws(
        () => compareCheckReports({ ...request, [side]: modifiedSchema }),
        { code: "INVALID_REPORT" },
      );
  });
}

for (const schemaVersion of [2, 3]) {
  test(`comparison rejects the unpublished schema version ${schemaVersion}`, () => {
    const request = historicalRequest();
    const synthetic = structuredClone(historicalSchema);
    synthetic.properties.schemaVersion.const = schemaVersion;
    const report = { ...request.candidate, schemaVersion };
    assert.equal(new Ajv({ strict: true }).compile(synthetic)(report), true);
    assert.throws(
      () =>
        compareCheckReports({
          ...request,
          candidate: report,
          candidateSchema: synthetic,
        }),
      { code: "INVALID_REPORT" },
    );
  });
}

for (const [label, identity] of [
  ["wrong package name", { name: "other-markdown-quality" }],
  ["unpublished package version", { version: "1.0.4" }],
  ["mismatched published package version", { version: "2.0.0" }],
]) {
  test(`comparison rejects historical report identity variant ${label}`, () => {
    const request = historicalRequest();
    const candidate = {
      ...request.candidate,
      package: { ...request.candidate.package, ...identity },
    };
    assert.equal(
      new Ajv({ strict: true }).compile(historicalSchema)(candidate),
      true,
    );
    assert.throws(() => compareCheckReports({ ...request, candidate }), {
      code: "INVALID_REPORT",
    });
  });
}

test("comparison preserves invalid input manifest distinctions with a published schema", () => {
  const request = historicalRequest();
  const [entry] = request.incumbentInputs;
  for (const [incumbentInputs, message] of [
    [[{ ...entry, bytes: undefined }], "Invalid source input manifest."],
    [[{ ...entry, bytes: Infinity }], "Invalid source input manifest."],
    [[entry, { ...entry }], "Invalid source input manifest."],
    [
      [entry, { ...entry, bytes: 8 }],
      "Manifest must identify every selected path exactly once.",
    ],
    [[], "Manifest must identify every selected path exactly once."],
  ])
    assert.throws(() => compareCheckReports({ ...request, incumbentInputs }), {
      code: "INVALID_INPUT_MANIFEST",
      message,
    });
});
