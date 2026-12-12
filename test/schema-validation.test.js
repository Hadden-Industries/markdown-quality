// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import Ajv from "ajv";
import {
  compareCheckReports,
  readExecutionProfile,
  runQuality,
  validateQualityResult,
} from "../src/quality.js";
import { createInitialQualityResult } from "../src/result-construction.js";
import { snapperEngineIdentity } from "../src/snapper-tool.js";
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
    ...snapperEngineIdentity,
    wasmSha256: "wrong digest",
    build: {
      ...snapperEngineIdentity.build,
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
    "Execution profile does not match schema version 3: ",
  );
  assert.throws(
    () => readExecutionProfile({ root, profile: invalidProfile }),
    expected,
  );

  const staleEngine = { ...snapperEngineIdentity, wasmSha256: "0".repeat(64) };
  const stale = {
    trustedProducer: {
      packageVersion: "4.0.1",
      sourceCommitId: "a".repeat(40),
      coreArchiveSha256: "b".repeat(64),
      coreArchiveIntegrity: `sha512-${"A".repeat(86)}==`,
      lockSha256: "c".repeat(64),
      engine: staleEngine,
    },
  };
  assert.notEqual(staleEngine.wasmSha256, snapperEngineIdentity.wasmSha256);
  assert.equal(oracleFor(document)(stale), true);
  assert.throws(() => readExecutionProfile({ root, profile: stale }), {
    code: "INVALID_PROFILE",
    message: "The execution engine differs from the installed formatter.",
  });
  const profile = { engine: snapperEngineIdentity, executionTimeoutMs: 10 };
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
        { engine: snapperEngineIdentity, analyzerLimits: false },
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

const historicalSchema = {
  type: "object",
  required: ["schemaVersion", "operation", "selection"],
  properties: {
    schemaVersion: { const: 2 },
    operation: { const: "check" },
    selection: {
      type: "object",
      required: ["files"],
      properties: {
        files: {
          type: "array",
          items: { $ref: "#/definitions/path~1shape" },
        },
      },
    },
  },
  definitions: {
    "path/shape": {
      type: "string",
      allOf: [{ pattern: "\\.md$" }, { maxLength: 12 }],
    },
  },
};

function historicalComparison() {
  const report = {
    schemaVersion: 2,
    package: { name: "@hadden-industries/markdown-quality", version: "1.0.3" },
    tools: {},
    operation: "check",
    configDigest: null,
    configuration: null,
    selection: { mode: "explicit", files: ["guide.md"] },
    diagnostics: [],
    outcome: "clean",
    exitCode: 0,
    written: [],
    unchanged: ["guide.md"],
    unprocessed: [],
    errors: [],
  };
  return {
    incumbent: report,
    candidate: structuredClone(report),
    incumbentSchema: historicalSchema,
    candidateSchema: historicalSchema,
    incumbentInputs: [{ path: "guide.md", bytes: 7, sha256: "a".repeat(64) }],
    candidateInputs: [{ path: "guide.md", bytes: 7, sha256: "a".repeat(64) }],
  };
}

test("SDK report comparison enforces the caller schema and preserves manifest refusals", () => {
  const comparison = historicalComparison();
  assert.equal(oracleFor(historicalSchema)(comparison.incumbent), true);
  assert.equal(
    compareCheckReports(comparison).incumbent.reportSchemaVersion,
    2,
  );

  const rejecting = structuredClone(historicalSchema);
  rejecting.definitions["path/shape"].allOf[1].maxLength = 6;
  assert.equal(oracleFor(rejecting)(comparison.incumbent), false);
  for (const side of ["incumbentSchema", "candidateSchema"])
    assert.throws(
      () => compareCheckReports({ ...comparison, [side]: rejecting }),
      {
        code: "INVALID_REPORT",
        message: "Report does not match its supplied schema.",
      },
    );

  const [entry] = comparison.incumbentInputs;
  for (const [incumbentInputs, message] of [
    [
      [entry, { sha256: entry.sha256, bytes: 7, path: "guide.md" }],
      "Invalid source input manifest.",
    ],
    [
      [entry, { ...entry, bytes: 8 }],
      "Manifest must identify every selected path exactly once.",
    ],
  ])
    assert.throws(
      () => compareCheckReports({ ...comparison, incumbentInputs }),
      {
        code: "INVALID_INPUT_MANIFEST",
        message,
      },
    );
});

test("first-party schema compilation refuses malformed caller assertions", async () => {
  const comparison = historicalComparison();
  const malformedSchemas = [
    { type: "object", unsupportedAssertion: true },
    { type: "object", properties: [] },
    { $ref: "#/definitions/missing" },
    { $ref: "https://example.invalid/report.schema.json" },
    { type: "object", required: ["undeclared"] },
  ];
  for (const document of malformedSchemas) {
    assert.throws(() => oracleFor(document));
    assert.throws(() =>
      compareCheckReports({ ...comparison, incumbentSchema: document }),
    );
  }
  const { compileSchema } = await import("../src/schema-validation.js");
  for (const document of malformedSchemas)
    assert.throws(() => compileSchema(document));
  await assertParity(true, [["true schema accepts", {}, true]]);
  await assertParity(false, [["false schema rejects", {}, false]]);
});

test("comparison schemas resolve reachable local resources and enforce active constraints", async () => {
  const document = {
    $id: "https://example.invalid/reports/root",
    type: "object",
    properties: {
      input: { $ref: "record" },
      items: {
        type: "array",
        items: { type: "integer" },
        contains: { type: "integer", exclusiveMinimum: 0 },
        uniqueItems: true,
      },
    },
    required: ["input", "items"],
    definitions: {
      record: {
        $id: "record",
        type: "object",
        propertyNames: { type: "string", minLength: 1 },
        patternProperties: {
          "^id": { $ref: "#/definitions/identity" },
        },
        additionalProperties: false,
        definitions: { identity: { type: "string", minLength: 2 } },
      },
      // The reference is intentionally unused. Resolving it would require
      // external acquisition, which neither validator should attempt.
      other: { $ref: "missing" },
    },
  };
  await assertParity(document, [
    ["local resource pointer", { input: { id: "ab" }, items: [0, 1] }, true],
    ["wrong child scope", { input: { id: "a" }, items: [0, 1] }, false],
    ["no positive member", { input: {}, items: [-1, 0] }, false],
    ["duplicate", { input: {}, items: [1, 1] }, false],
    ["unrecognized field", { input: { other: true }, items: [1] }, false],
  ]);
  const { compileSchema } = await import("../src/schema-validation.js");
  assert.throws(
    () => compileSchema({ $async: true, type: "object" }),
    /asynchronous/u,
  );
});

for (const [label, alias] of [
  ["local pointer", { $id: "#/definitions/op", const: "check" }],
  ["anonymous root", { $id: "", definitions: { op: { const: "check" } } }],
]) {
  test(`schema repair prevents a nested identifier shadowing the ${label}`, () => {
    const comparison = historicalComparison();
    const callerSchema = {
      type: "object",
      properties: { operation: { $ref: "#/definitions/op" } },
      definitions: { op: { const: "format" }, alias },
    };
    assert.equal(oracleFor(callerSchema)(comparison.incumbent), false);
    assert.throws(() =>
      compareCheckReports({ ...comparison, incumbentSchema: callerSchema }),
    );
  });
}

test("schema repair checks propertyNames with the implicit string context", async () => {
  await assertParity(
    { type: "object", propertyNames: { pattern: "^[a-zA-Z]+$" } },
    [
      ["valid property name and untyped value", { alpha: 7 }, true],
      ["invalid property name", { "alpha-2": 7 }, false],
    ],
  );
});

for (const order of [
  ["package", "tools"],
  ["tools", "package"],
]) {
  test(`schema repair scopes referenced declarations in ${order.join(" then ")} order`, async () => {
    const properties = {
      package: {
        type: "object",
        required: ["name"],
        allOf: [{ $ref: "#/definitions/named" }],
      },
      tools: { $ref: "#/definitions/named" },
    };
    await assertParity(
      {
        type: "object",
        properties: Object.fromEntries(
          order.map((key) => [key, properties[key]]),
        ),
        definitions: {
          named: { type: "object", properties: { name: { type: "string" } } },
        },
      },
      [
        [
          "valid both contexts",
          { package: { name: "guide" }, tools: {} },
          true,
        ],
        [
          "required property missing",
          { package: {}, tools: { name: "guide" } },
          false,
        ],
        [
          "shared reference still checks the tools type",
          { package: { name: "guide" }, tools: { name: 7 } },
          false,
        ],
      ],
    );
  });
}

for (const [label, bytes] of [
  ["undefined", undefined],
  ["nonfinite", Infinity],
]) {
  test(`schema repair preserves manifest errors for ${label} bytes`, () => {
    const comparison = historicalComparison();
    const [entry] = comparison.incumbentInputs;
    assert.throws(
      () =>
        compareCheckReports({
          ...comparison,
          incumbentInputs: [{ ...entry, bytes }],
        }),
      {
        code: "INVALID_INPUT_MANIFEST",
        message: "Invalid source input manifest.",
      },
    );
  });
}

test("schema repair preserves result errors for malformed unique paths", () => {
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

test("schema repair resolves relative local identifiers with a URN base", async () => {
  await assertParity(
    {
      $id: "urn:example:report",
      type: "object",
      properties: { operation: { $ref: "op" } },
      definitions: { op: { $id: "op", const: "check" } },
    },
    [
      ["local relative resource", { operation: "check" }, true],
      [
        "local resource still restricts the data",
        { operation: "format" },
        false,
      ],
    ],
  );
});

test("schema repair checks sparse array constants through the SDK comparator", () => {
  const comparison = historicalComparison();
  const callerSchema = {
    type: "object",
    properties: {
      tools: { type: "object", properties: { features: { const: ["wasm"] } } },
    },
  };
  const ordinary = { ...comparison.incumbent, tools: { features: ["wasm"] } };
  const sparse = { ...ordinary, tools: { features: Array(1) } };
  const oracle = oracleFor(callerSchema);
  assert.equal(oracle(ordinary), true);
  assert.equal(oracle(sparse), false);
  assert.equal(
    compareCheckReports({
      ...comparison,
      incumbent: ordinary,
      incumbentSchema: callerSchema,
    }).incumbent.reportSchemaVersion,
    2,
  );
  assert.throws(
    () =>
      compareCheckReports({
        ...comparison,
        incumbent: sparse,
        incumbentSchema: callerSchema,
      }),
    {
      code: "INVALID_REPORT",
      message: "Report does not match its supplied schema.",
    },
  );
});

test("schema repair checks strict union types only in reachable definitions", async () => {
  const definitions = { legacyId: { type: ["string", "number"] } };
  await assertParity({ type: "object", definitions }, [
    ["unused union schema", { id: "legacy" }, true],
  ]);
  const reachable = {
    type: "object",
    properties: { id: { $ref: "#/definitions/legacyId" } },
    definitions,
  };
  assert.throws(() => oracleFor(reachable));
  const { compileSchema } = await import("../src/schema-validation.js");
  assert.throws(() => compileSchema(reachable));
});

test("schema repair admits shared schema fragments across identifier scopes", async () => {
  const name = { type: "string" };
  const callerSchema = {
    $id: "https://example.invalid/reports/root",
    type: "object",
    properties: {
      package: { $id: "package", type: "object", properties: { name } },
      tools: { $id: "tools", type: "object", properties: { name } },
    },
  };
  const cases = [
    ["ordinary report", { package: { name: "guide" }, tools: {} }, true],
    [
      "invalid name in second scope",
      { package: { name: "guide" }, tools: { name: 7 } },
      false,
    ],
  ];
  await assertParity(JSON.parse(JSON.stringify(callerSchema)), cases);
  await assertParity(callerSchema, cases);
});

for (const [label, resource, pointer, alias, accepted] of [
  ["anonymous", {}, "check", "format", true],
  [
    "named alias accepts",
    { $id: "https://example.test/report" },
    "format",
    "check",
    true,
  ],
  [
    "named alias refuses",
    { $id: "https://example.test/report" },
    "check",
    "format",
    false,
  ],
]) {
  test(`schema resource repair preserves ${label} pointer behavior`, async () => {
    const { incumbent } = historicalComparison();
    await assertParity(
      {
        ...resource,
        type: "object",
        properties: { operation: { $ref: "#/definitions/op" } },
        definitions: {
          op: { const: pointer },
          alias: { $id: "#/definitions/op", const: alias },
        },
      },
      [["historical check", incumbent, accepted]],
    );
  });
}

const urnResource = (reference, definitions) => ({
  $id: "urn:example:reports/root",
  type: "object",
  properties: { operation: { $ref: reference } },
  definitions,
});

test("schema resource repair normalizes encoded unreserved characters in URN references", async () => {
  await assertParity(
    urnResource("%6fp", { operation: { $id: "op", const: "check" } }),
    [
      ["encoded spelling resolves", { operation: "check" }, true],
      ["referenced assertion still applies", { operation: "format" }, false],
    ],
  );
});

for (const [label, schema] of [
  [
    "malformed escape",
    urnResource("op%", { operation: { $id: "op%", const: "check" } }),
  ],
  [
    "conflicting normalized identifiers",
    urnResource("%6fp", {
      operation: { $id: "op", const: "format" },
      alias: { $id: "%6fp", const: "check" },
    }),
  ],
]) {
  test(`schema resource repair refuses URNs with ${label}`, async () => {
    const { compileSchema } = await import("../src/schema-validation.js");
    assert.throws(() => oracleFor(schema));
    assert.throws(() => compileSchema(schema));
  });
}

test("schema resource repair refuses duplicate absolute identifiers inside shared fragments", async () => {
  const member = {
    type: "object",
    properties: { name: { $id: "https://example.test/value", type: "string" } },
  };
  const definition = {
    type: "object",
    properties: {
      package: { $id: "package", allOf: [member] },
      tools: { $id: "tools", allOf: [member] },
    },
  };
  const { compileSchema } = await import("../src/schema-validation.js");
  for (const document of [JSON.parse(JSON.stringify(definition)), definition]) {
    assert.throws(() => oracleFor(document));
    assert.throws(() => compileSchema(document));
  }
});

const referenceTo = (key) => ({ $ref: `#/definitions/${key}` });
const requireReferencedName = (key) => ({
  type: "object",
  required: ["name"],
  allOf: [referenceTo(key)],
});

for (const fields of [
  ["package", "tools"],
  ["tools", "package"],
]) {
  test(`schema resource repair keeps recursive strictRequired checks independent in ${fields.join(" then ")} order`, async () => {
    const definitions = {
      record: {
        type: "object",
        properties: { name: { type: "string" }, child: referenceTo("alias") },
      },
      alias: { type: "object", allOf: [referenceTo("record")] },
    };
    const keys = { package: "record", tools: "alias" };
    const document = {
      type: "object",
      properties: Object.fromEntries(
        fields.map((field) => [field, requireReferencedName(keys[field])]),
      ),
      definitions,
    };
    const { compileSchema } = await import("../src/schema-validation.js");
    assert.throws(() => oracleFor(document));
    assert.throws(() => compileSchema(document));
  });
}

test("schema resource repair keeps declarations from nested references in their own scope", async () => {
  const document = {
    type: "object",
    properties: { input: requireReferencedName("named") },
    definitions: {
      named: { type: "object", properties: { name: referenceTo("string") } },
      string: { type: "string" },
    },
  };
  const { compileSchema } = await import("../src/schema-validation.js");
  assert.throws(() => oracleFor(document));
  assert.throws(() => compileSchema(document));
  document.definitions.named.properties.name = { type: "string" };
  await assertParity(document, [
    [
      "simple reference supplies the declaration",
      { input: { name: "guide" } },
      true,
    ],
    ["declared required name is still enforced", { input: {} }, false],
  ]);
});

test("schema resource repair validates many references to the same declaration set", async () => {
  const indexes = Array.from({ length: 64 }, (_, index) => index);
  await assertParity(
    {
      type: "object",
      properties: Object.fromEntries(
        indexes.map((index) => [`member${index}`, referenceTo("named")]),
      ),
      definitions: {
        named: {
          type: "object",
          properties: Object.fromEntries(
            indexes.map((index) => [`field${index}`, { type: "string" }]),
          ),
        },
      },
    },
    [
      [
        "first and last references accept valid data",
        { member0: { field0: "first" }, member63: { field63: "last" } },
        true,
      ],
      [
        "last reference rejects invalid data",
        { member63: { field63: 63 } },
        false,
      ],
    ],
  );
});

const operationCallerSchema = (resource, reference, definitions) => ({
  ...resource,
  type: "object",
  properties: { operation: { $ref: reference } },
  definitions,
});

function assertHistoricalAdmission(callerSchema, accepted) {
  const comparison = historicalComparison();
  assert.equal(oracleFor(callerSchema)(comparison.incumbent), accepted);
  const request = { ...comparison, incumbentSchema: callerSchema };
  if (accepted)
    assert.equal(compareCheckReports(request).incumbent.reportSchemaVersion, 2);
  else
    assert.throws(() => compareCheckReports(request), {
      code: "INVALID_REPORT",
      message: "Report does not match its supplied schema.",
    });
}

test("schema reference traversal inlines a reference-only pointer chain for strictRequired", () => {
  assertHistoricalAdmission(
    {
      type: "object",
      required: ["operation"],
      allOf: [referenceTo("alias")],
      definitions: {
        alias: referenceTo("record"),
        record: {
          type: "object",
          properties: { operation: { const: "check" } },
        },
      },
    },
    true,
  );
});

test("schema reference traversal applies the final named identifier redirect", () => {
  assertHistoricalAdmission(
    operationCallerSchema(
      { $id: "https://example.test/report" },
      "#/definitions/op",
      {
        op: { const: "format" },
        alias: { $id: "#/definitions/op", const: "check" },
        redirect: { $id: "#/definitions/alias", const: "format" },
      },
    ),
    false,
  );
});

test("schema reference traversal keeps an encoded dot resource distinct from its parent", () => {
  assertHistoricalAdmission(
    operationCallerSchema(
      { $id: "https://example.test/report" },
      "#/definitions/op",
      {
        op: { const: "format" },
        alias: { $id: "%2E/report#/definitions/op", const: "check" },
      },
    ),
    false,
  );
});

test("schema reference traversal keeps anonymous relative declaration spellings distinct", () => {
  assertHistoricalAdmission(
    operationCallerSchema({}, "op", {
      encoded: { $id: "%6fp", const: "format" },
      literal: { $id: "op", const: "check" },
    }),
    true,
  );
});

test("schema reference traversal refuses a URI containing an encoded scheme character", () => {
  const comparison = historicalComparison();
  const callerSchema = operationCallerSchema(
    { $id: "https://example.test/report" },
    "%75rn:example:op",
    { record: { $id: "urn:example:op", const: "check" } },
  );
  assert.throws(() => oracleFor(callerSchema));
  assert.throws(() =>
    compareCheckReports({ ...comparison, incumbentSchema: callerSchema }),
  );
});

test("schema reference traversal combines distinct narrow declarations for required keys", () => {
  const keys = Array.from({ length: 16 }, (_, index) => `tool${index}`);
  const callerSchema = {
    type: "object",
    properties: {
      tools: { type: "object", required: keys, allOf: keys.map(referenceTo) },
    },
    definitions: Object.fromEntries(
      keys.map((key) => [
        key,
        {
          type: "object",
          properties: { [key]: { type: "string" } },
        },
      ]),
    ),
  };
  const comparison = historicalComparison();
  const tools = Object.fromEntries(keys.map((key) => [key, "1.0.0"]));
  const valid = { ...comparison.incumbent, tools };
  const missing = { ...valid, tools: { ...tools } };
  delete missing.tools[keys.at(-1)];
  const oracle = oracleFor(callerSchema);
  assert.equal(oracle(valid), true);
  assert.equal(oracle(missing), false);
  const request = { ...comparison, incumbentSchema: callerSchema };
  assert.equal(
    compareCheckReports({ ...request, incumbent: valid }).incumbent
      .reportSchemaVersion,
    2,
  );
  assert.throws(() => compareCheckReports({ ...request, incumbent: missing }), {
    code: "INVALID_REPORT",
    message: "Report does not match its supplied schema.",
  });
});
