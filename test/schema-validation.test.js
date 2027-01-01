// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import Ajv from "ajv";
import {
  readExecutionProfile,
  runQuality,
  validateQualityResult,
} from "../src/quality.js";
import { createInitialQualityResult } from "../src/result-construction.js";
import { engineIdentity } from "../src/engine-identity.js";
import { consumer } from "./helpers.js";

const schema = (name) =>
  JSON.parse(
    readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url)),
  );
const oracleFor = (document) =>
  new Ajv({ strict: true, allErrors: true }).compile(document);

async function assertParity(document, cases, compareErrors = false) {
  const oracle = oracleFor(document);
  const expectedErrors = cases.map(([label, value, accepted]) => {
    assert.equal(oracle(value), accepted, `oracle: ${label}`);
    return JSON.stringify(oracle.errors);
  });
  const { compileSchema } = await import("../src/schema-validation.js");
  const validate = compileSchema(document);
  for (const [index, [label, value, accepted]] of cases.entries()) {
    assert.equal(validate(value), accepted, label);
    if (compareErrors)
      assert.equal(
        // json-identity-contract: bytes; owner: SDK configuration and profile errors; reason: The public message embeds every error and its fields in this exact order.
        JSON.stringify(validate.errors),
        expectedErrors[index],
        label,
      );
    if (accepted) assert.equal(validate.errors, null, label);
  }
}

const invalidConfiguration = {
  extra: true,
  include: [],
  exclude: [""],
  lint: { "markdown/a~/b": "invalid" },
  links: { extra: true, checkLocalTargets: 1 },
  analyzerLimits: {
    maxDocumentBytes: 0,
    maxTotalDocumentBytes: "7",
    stray: true,
  },
};

const invalidProfile = {
  toolchain: { lockFile: "", extra: true },
  engine: {
    ...engineIdentity,
    sourceSha256: "wrong digest",
    build: {
      target: "obsolete",
      cargoFeatures: ["native", "wasm"],
    },
  },
  executionTimeoutMs: 0,
  maxOutputBytes: Number.MAX_SAFE_INTEGER + 1,
};

function exactRejection(document, value, code, introduction) {
  const oracle = oracleFor(document);
  assert.equal(oracle(value), false);
  return { code, message: introduction + JSON.stringify(oracle.errors) };
}

test("SDK reports exact schema diagnostics for an invalid configuration", async (t) => {
  const root = consumer(t, {}, invalidConfiguration);
  const expected = exactRejection(
    schema("configuration"),
    invalidConfiguration,
    "INVALID_CONFIG",
    "Configuration does not match schema version 4: ",
  );
  const report = await runQuality({ root, files: [] });
  assert.equal(report.exitCode, 2);
  assert.deepEqual(report.errors, [expected]);
});

test("SDK execution profile preserves schema diagnostics and stale identity refusal", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const document = schema("execution");
  const expected = exactRejection(
    document,
    invalidProfile,
    "INVALID_PROFILE",
    "Execution profile does not match schema version 4: ",
  );
  assert.throws(
    () => readExecutionProfile({ root, profile: invalidProfile }),
    expected,
  );

  const staleEngine = { ...engineIdentity, sourceSha256: "0".repeat(64) };
  const stale = {
    trustedProducer: {
      packageVersion: "5.0.0",
      sourceCommitId: "a".repeat(40),
      coreArchiveSha256: "b".repeat(64),
      coreArchiveIntegrity: `sha512-${"A".repeat(86)}==`,
      lockSha256: "c".repeat(64),
      engine: staleEngine,
    },
  };
  assert.notEqual(staleEngine.sourceSha256, engineIdentity.sourceSha256);
  assert.equal(oracleFor(document)(stale), true);
  assert.throws(() => readExecutionProfile({ root, profile: stale }), {
    code: "INVALID_PROFILE",
    message: "The execution engine differs from the installed formatter.",
  });
  const profile = { engine: engineIdentity, executionTimeoutMs: 10 };
  assert.equal(readExecutionProfile({ root, profile }).executionTimeoutMs, 10);
});

test("first-party configuration and profile validation preserve error bytes", async () => {
  await assertParity(
    schema("configuration"),
    [
      ["empty configuration", {}, true],
      [
        "extra properties and invalid nested fields",
        invalidConfiguration,
        false,
      ],
      ["malformed union", { analyzerLimits: [] }, false],
      [
        "valid input following failures",
        { include: ["𐐀"], analyzerLimits: { maxDocumentBytes: null } },
        true,
      ],
    ],
    true,
  );
  await assertParity(
    schema("execution"),
    [
      [
        "nested required fields, patterns, item count, and integer bounds",
        invalidProfile,
        false,
      ],
      [
        "malformed limit type",
        { analyzerLimits: 1, executionTimeoutMs: "10" },
        false,
      ],
      [
        "valid input following failures",
        { engine: engineIdentity, analyzerLimits: false },
        true,
      ],
    ],
    true,
  );
});

test("first-party result validation handles conditionals, local references and cross-realm data", async () => {
  const report = createInitialQualityResult("check");
  report.errors = [
    { code: "INVALID_CONFIG", message: "Configuration failed." },
  ];
  const foreign = runInNewContext("JSON.parse")(JSON.stringify(report));
  assert.equal(validateQualityResult(foreign), foreign);
  await assertParity(schema("result"), [
    [
      "completed result claims null configuration evidence",
      { ...report, exitCode: 0, operationStatus: "completed", errors: [] },
      false,
    ],
    [
      "duplicate paths under local reference",
      {
        ...report,
        selection: { ...report.selection, files: ["a.md", "a.md"] },
      },
      false,
    ],
    ["cross-realm early failure", foreign, true],
  ]);
});

test("first-party schema validation distinguishes Unicode length and JSON equality", async () => {
  await assertParity(
    {
      type: "object",
      required: ["tag", "value"],
      properties: {
        tag: { type: "string", minLength: 2, maxLength: 2 },
        value: { const: { number: 0, labels: [1, true] } },
      },
    },
    [
      [
        "supplementary letter counts once",
        { tag: "𐐀", value: { number: 0, labels: [1, true] } },
        false,
      ],
      [
        "distinct boolean and number",
        { tag: "𐐀a", value: { number: 0, labels: [1, 1] } },
        false,
      ],
      [
        "numeric zero and unordered object keys",
        { tag: "𐐀a", value: { labels: [1, true], number: -0 } },
        true,
      ],
    ],
  );
});

test("the SDK preserves result errors for malformed unique paths", () => {
  const report = createInitialQualityResult("check");
  report.errors = [
    { code: "INVALID_CONFIG", message: "Configuration failed." },
  ];
  assert.equal(validateQualityResult(report), report);
  const wrong = {
    ...report,
    selection: {
      ...report.selection,
      files: ["guide.md", { path: undefined }],
    },
  };
  assert.equal(oracleFor(schema("result"))(wrong), false);
  assert.throws(() => validateQualityResult(wrong), {
    code: "INVALID_RESULT",
    message: "Quality result does not match the installed schema.",
  });
});

test("a verdict on millions of errors needs little memory", () => {
  const script = `
    const { validateQualityResult } = await import(${JSON.stringify(new URL("../src/quality.js", import.meta.url).href)});
    try { validateQualityResult({ diagnostics: Array(3_000_000).fill({}) }); }
    catch (error) { process.stdout.write(error.code); }`;
  const { status, stdout } = spawnSync(
    process.execPath,
    ["--max-old-space-size=128", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  assert.deepEqual([status, stdout], [0, "INVALID_RESULT"]);
});

test("cached verdict-only validators retain no previous report errors", async () => {
  const { compileSchema } = await import("../src/schema-validation.js");
  const document = schema("configuration");
  const validate = compileSchema(document, { retainErrors: false });
  const value = { include: Array(1000).fill("") };
  assert.equal(oracleFor(document)(value), false);
  assert.equal(validate(value), false);
  assert.ok(validate.errors === null);
  assert.equal(validate({}), true);
  assert.equal(validate.errors, null);
});

test("fixed schema preparation covers every installed contract and refuses vocabulary drift", async () => {
  const { compileSchema } = await import("../src/schema-validation.js");
  for (const name of [
    "configuration",
    "effective-configuration",
    "result",
    "comparison",
    "execution",
    "event",
    "raw-contract",
  ]) {
    const fixed = schema(name);
    assert.doesNotThrow(() => compileSchema(fixed));
    assert.throws(
      () => compileSchema({ ...fixed, unsupportedAssertion: true }),
      /unsupported keyword/u,
    );
  }
  for (const $ref of [
    "https://example.invalid/contract",
    "#/definitions/missing",
  ])
    assert.throws(() => compileSchema({ $ref }), /reference/u);
  assert.throws(
    () =>
      compileSchema({ definitions: { self: { $ref: "#/definitions/self" } } }),
    /cyclic/u,
  );
});
