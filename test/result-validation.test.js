// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import Ajv from "ajv";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  processLogicalDocument,
  runQuality,
  validateQualityResult,
} from "@hadden-industries/markdown-quality";
import { admitCheckEvidence } from "../src/result-validation.js";
import {
  createInitialQualityResult,
  resultSchemaVersion,
} from "../src/result-construction.js";
import { snapperEngineIdentity } from "../src/snapper-tool.js";
import { consumer } from "./helpers.js";

test("worker results validate directly when the host clone allocates in another realm", async (t) => {
  const parseForeign = runInNewContext("JSON.parse");
  const nativeClone = globalThis.structuredClone;
  const clone = (value, options) =>
    value === snapperEngineIdentity
      ? parseForeign(JSON.stringify(value))
      : nativeClone(value, options);
  // Jest can supply a host clone whose output uses the host's built-ins.
  t.mock.method(globalThis, "structuredClone", clone);
  const foreignFeatures = clone(snapperEngineIdentity).build.cargoFeatures;
  assert.ok(Array.isArray(foreignFeatures));
  assert.notEqual(Object.getPrototypeOf(foreignFeatures), Array.prototype);

  const root = consumer(t, { "a.md": "Alpha.\n" });
  const options = { root, mode: "check", files: ["a.md"] };
  const report = await runQuality(options);
  assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
  assert.equal(report.operationStatus, "completed");
  assert.equal(report.documentResults[0].analysisStatus, "completed");
  assert.equal(
    Object.getPrototypeOf(report.engine),
    Object.prototype,
    "The result owns an engine object allocated in the producer realm",
  );
  assert.equal(
    Object.getPrototypeOf(report.engine.build),
    Object.prototype,
    "The result owns a build record allocated in the producer realm",
  );
  assert.equal(
    Object.getPrototypeOf(report.engine.build.cargoFeatures),
    Array.prototype,
    "The result owns features allocated in the producer realm",
  );
  assert.equal(validateQualityResult(report), report);

  report.engine.build.cargoFeatures[0] = "changed";
  const next = await runQuality(options);
  assert.deepEqual(next.engine.build.cargoFeatures, ["wasm"]);
  assert.deepEqual(snapperEngineIdentity.build.cargoFeatures, ["wasm"]);
  assert.equal(validateQualityResult(next), next);
});

test("the exported schema and SDK validate a report from another realm", async (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n" });
  const local = await runQuality({ root, files: ["a.md"] });
  assert.equal(local.exitCode, 0, JSON.stringify(local.errors));
  const parseForeign = runInNewContext("JSON.parse");
  const freshReport = () => parseForeign(JSON.stringify(local));
  const report = freshReport();
  const features = report.engine.build.cargoFeatures;
  assert.ok(Array.isArray(features));
  assert.notEqual(Object.getPrototypeOf(features), Array.prototype);

  const schema = JSON.parse(
    readFileSync(new URL("../schemas/result.schema.json", import.meta.url)),
  );
  const validate = new Ajv({ strict: true }).compile(schema);
  assert.equal(validate(report), true, JSON.stringify(validate.errors));
  assert.equal(validateQualityResult(report), report);

  const reordered = freshReport();
  reordered.engine = parseForeign(
    JSON.stringify(Object.fromEntries(Object.entries(report.engine).reverse())),
  );
  assert.equal(validateQualityResult(reordered), reordered);

  for (const values of [[], ["wasm", "wasm"], ["native"], "wasm"]) {
    const invalid = freshReport();
    invalid.engine.build.cargoFeatures = parseForeign(JSON.stringify(values));
    assert.equal(validate(invalid), false);
    assert.throws(() => validateQualityResult(invalid), {
      code: "INVALID_RESULT",
    });
  }
  const missing = freshReport();
  delete missing.engine.glueSha256;
  assert.throws(() => validateQualityResult(missing), {
    code: "INVALID_RESULT",
  });
  const dateEngine = freshReport();
  dateEngine.engine = Object.assign(new Date(0), dateEngine.engine);
  assert.equal(validate(dateEngine), true);
  assert.throws(() => validateQualityResult(dateEngine), {
    code: "RESULT_IDENTITY",
  });
  const dateBuild = freshReport();
  dateBuild.engine.build = Object.assign(new Date(0), dateBuild.engine.build);
  assert.equal(validate(dateBuild), true);
  assert.throws(() => validateQualityResult(dateBuild), {
    code: "RESULT_IDENTITY",
  });
  const foreignDateEngine = freshReport();
  foreignDateEngine.engine = runInNewContext(
    "(src) => Object.assign(new Date(0), JSON.parse(src))",
  )(JSON.stringify(local.engine));
  assert.equal(validate(foreignDateEngine), true);
  assert.throws(() => validateQualityResult(foreignDateEngine), {
    code: "RESULT_IDENTITY",
  });
  for (const exotic of [
    new Date(0),
    /a/u,
    new Error("x"),
    new Number(1),
    new Map([["k", 1]]),
    new Set([1]),
    new Uint8Array(0),
  ]) {
    const reparented = freshReport();
    Object.assign(exotic, reparented.engine);
    Object.setPrototypeOf(exotic, Object.prototype);
    Object.defineProperty(exotic, Symbol.toStringTag, { value: "Object" });
    reparented.engine = exotic;
    assert.throws(() => validateQualityResult(reparented), {
      code: "RESULT_IDENTITY",
    });
  }
  const proxiedDateEngine = freshReport();
  const dateBase = Object.assign(new Date(0), proxiedDateEngine.engine);
  proxiedDateEngine.engine = new Proxy(dateBase, {
    getPrototypeOf() {
      return Object.prototype;
    },
    get(target, property) {
      if (property === Symbol.toStringTag) return "Object";
      return Reflect.get(target, property, target);
    },
  });
  assert.throws(() => validateQualityResult(proxiedDateEngine), {
    code: "RESULT_IDENTITY",
  });
  let proxyProtoTrapped = false;
  const proxyPrototype = new Proxy(Object.create(null), {
    getOwnPropertyDescriptor() {
      proxyProtoTrapped = true;
      throw new Error("proxy prototype trap should not execute");
    },
  });
  const inheritedProxyProto = freshReport();
  inheritedProxyProto.engine = Object.assign(
    Object.create(proxyPrototype),
    inheritedProxyProto.engine,
  );
  assert.throws(() => validateQualityResult(inheritedProxyProto), {
    code: "RESULT_IDENTITY",
  });
  assert.equal(proxyProtoTrapped, false);
  const throwingTagEngine = freshReport();
  Object.defineProperty(throwingTagEngine.engine, Symbol.toStringTag, {
    get() {
      throw new Error("toStringTag getter should not execute");
    },
  });
  assert.throws(() => validateQualityResult(throwingTagEngine), {
    code: "RESULT_IDENTITY",
  });
  const taggedOrdinaryEngine = freshReport();
  Object.defineProperty(taggedOrdinaryEngine.engine, Symbol.toStringTag, {
    value: "Date",
  });
  assert.throws(() => validateQualityResult(taggedOrdinaryEngine), {
    code: "RESULT_IDENTITY",
  });
  const nullProtoEngine = freshReport();
  nullProtoEngine.engine = Object.assign(
    Object.create(null),
    nullProtoEngine.engine,
  );
  assert.throws(() => validateQualityResult(nullProtoEngine), {
    code: "RESULT_IDENTITY",
  });
  const symbolEngine = freshReport();
  symbolEngine.engine[Symbol("extra")] = true;
  assert.throws(() => validateQualityResult(symbolEngine), {
    code: "RESULT_IDENTITY",
  });
  const customFeatures = freshReport();
  class FeatureList extends Array {}
  customFeatures.engine.build.cargoFeatures = new FeatureList("wasm");
  assert.equal(validate(customFeatures), true);
  assert.throws(() => validateQualityResult(customFeatures), {
    code: "RESULT_IDENTITY",
  });
  const foreignCustomFeatures = freshReport();
  foreignCustomFeatures.engine.build.cargoFeatures = runInNewContext(
    "class FeatureList extends Array {}; new FeatureList('wasm')",
  );
  assert.equal(validate(foreignCustomFeatures), true);
  assert.throws(() => validateQualityResult(foreignCustomFeatures), {
    code: "RESULT_IDENTITY",
  });
  const proxiedFeatures = freshReport();
  proxiedFeatures.engine.build.cargoFeatures = new Proxy(
    new FeatureList("wasm"),
    {
      getPrototypeOf() {
        return Array.prototype;
      },
    },
  );
  assert.throws(() => validateQualityResult(proxiedFeatures), {
    code: "RESULT_IDENTITY",
  });
  const symbolFeatureProperty = freshReport();
  symbolFeatureProperty.engine.build.cargoFeatures[Symbol("extra")] = true;
  assert.throws(() => validateQualityResult(symbolFeatureProperty), {
    code: "RESULT_IDENTITY",
  });
  const differentDigest = freshReport();
  differentDigest.engine.wasmSha256 = "0".repeat(64);
  assert.equal(validate(differentDigest), true);
  assert.throws(() => validateQualityResult(differentDigest), {
    code: "RESULT_IDENTITY",
  });
  const extraFeatureProperty = freshReport();
  extraFeatureProperty.engine.build.cargoFeatures.note = true;
  assert.equal(validate(extraFeatureProperty), true);
  assert.throws(() => validateQualityResult(extraFeatureProperty), {
    code: "RESULT_IDENTITY",
  });
  const unexpected = freshReport();
  unexpected.extra = undefined;
  assert.throws(() => validateQualityResult(unexpected), {
    code: "INVALID_RESULT",
  });
  let serialized = false;
  Object.defineProperty(unexpected, "toJSON", {
    value() {
      serialized = true;
      return local;
    },
  });
  assert.throws(() => validateQualityResult(unexpected), {
    code: "INVALID_RESULT",
  });
  assert.equal(serialized, false);
});

test("cross-realm path comparisons still bind order, write effects and request scope", async (t) => {
  const root = consumer(t, {
    "a.md": "Alpha.\n",
    "b.md": "Beta.\n",
    "repair.md": "First. Second.\n",
  });
  const parseForeign = runInNewContext("JSON.parse");
  const foreign = (value) => parseForeign(JSON.stringify(value));
  const files = ["a.md", "b.md"];
  const report = await runQuality({ root, files });
  assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
  assert.deepEqual(report.selection.files, files);
  const mixed = {
    ...report,
    selection: { ...report.selection, files: foreign(files) },
  };
  assert.equal(validateQualityResult(mixed), mixed);
  assert.equal(admitCheckEvidence(report, { files: foreign(files) }), report);
  const reversed = foreign([...files].reverse());
  mixed.selection.files = reversed;
  assert.throws(() => validateQualityResult(mixed), {
    code: "INVALID_RESULT",
    message: /selected path in order/u,
  });
  assert.throws(() => admitCheckEvidence(report, { files: reversed }), {
    code: "INVALID_RESULT",
    message: /intended physical selection/u,
  });

  const logical = foreign(
    await processLogicalDocument({
      root,
      path: "logical.md",
      requestId: "expected",
      content: Buffer.from("Logical content.\n"),
    }),
  );
  assert.equal(logical.exitCode, 0, JSON.stringify(logical.errors));
  assert.equal(
    validateQualityResult(logical, { requestId: "expected" }),
    logical,
  );
  assert.throws(() => validateQualityResult(logical, { requestId: "stale" }), {
    code: "RESULT_IDENTITY",
  });
  assert.throws(() => admitCheckEvidence(logical), { code: "INVALID_RESULT" });

  const repaired = await runQuality({
    root,
    mode: "format",
    files: ["repair.md"],
  });
  assert.equal(repaired.exitCode, 0, JSON.stringify(repaired.errors));
  assert.deepEqual(repaired.writtenPaths, ["repair.md"]);
  repaired.writtenPaths = foreign(["repair.md"]);
  assert.equal(validateQualityResult(repaired), repaired);
  assert.throws(() => admitCheckEvidence(repaired), { code: "INVALID_RESULT" });
  repaired.writtenPaths.pop();
  assert.throws(() => validateQualityResult(repaired), {
    code: "INVALID_RESULT",
    message: /confirmed document writes/u,
  });

  class PathList extends Array {}
  class SpeciesPathList extends Array {
    static get [Symbol.species]() {
      return Array;
    }
  }
  const subclassSelection = structuredClone(report);
  subclassSelection.selection.files = new PathList(...files);
  assert.throws(() => validateQualityResult(subclassSelection), {
    code: "INVALID_RESULT",
  });
  const extraSelectionProp = structuredClone(report);
  extraSelectionProp.selection.files.note = true;
  assert.throws(() => validateQualityResult(extraSelectionProp), {
    code: "INVALID_RESULT",
  });
  const failedPhysical = await runQuality({ root, config: "missing.json" });
  assert.equal(failedPhysical.exitCode, 2);
  const failedSubclassSelection = structuredClone(failedPhysical);
  failedSubclassSelection.selection.files = new PathList();
  assert.throws(() => validateQualityResult(failedSubclassSelection), {
    code: "INVALID_RESULT",
  });
  const failedExtraSelection = structuredClone(failedPhysical);
  failedExtraSelection.selection.files.note = true;
  assert.throws(() => validateQualityResult(failedExtraSelection), {
    code: "INVALID_RESULT",
  });
  const subclassWritten = structuredClone(report);
  subclassWritten.writtenPaths = new PathList();
  assert.throws(() => validateQualityResult(subclassWritten), {
    code: "INVALID_RESULT",
  });
  const speciesDocuments = structuredClone(report);
  speciesDocuments.documentResults = new SpeciesPathList(
    ...report.documentResults,
  );
  assert.throws(() => validateQualityResult(speciesDocuments), {
    code: "INVALID_RESULT",
  });
  const extraExpectedFiles = [...files];
  extraExpectedFiles.note = true;
  const symbolExpectedFiles = [...files];
  symbolExpectedFiles[Symbol("extra")] = true;
  const sparseExpectedFiles = [];
  sparseExpectedFiles[1] = "b.md";
  const proxiedExpectedFiles = new Proxy(new PathList(...files), {
    getPrototypeOf() {
      return Array.prototype;
    },
  });
  for (const badExpected of [
    new PathList(...files),
    proxiedExpectedFiles,
    extraExpectedFiles,
    symbolExpectedFiles,
    sparseExpectedFiles,
    null,
    undefined,
    "a.md",
    { 0: "a.md", length: 1 },
  ])
    assert.throws(() => admitCheckEvidence(report, { files: badExpected }), {
      code: "INVALID_RESULT",
    });
});

test("completed results require policy and resource evidence in the exported schema and SDK", async (t) => {
  const root = consumer(t);
  const schema = JSON.parse(
    readFileSync(new URL("../schemas/result.schema.json", import.meta.url)),
  );
  const validate = new Ajv({ strict: true }).compile(schema);
  for (const options of [
    {},
    { mode: "inspect" },
    { mode: "format", dryRun: true },
    { mode: "normalize" },
  ]) {
    const result = await runQuality({ root, files: [], ...options });
    assert.equal(result.exitCode, 0);
    assert.equal(validate(result), true, JSON.stringify(validate.errors));
    for (const key of [
      "configurationOrigin",
      "defaultConfigurationSha256",
      "policyResolverInputsSha256",
      "effectiveConfigurationSha256",
      "configuration",
      "policy",
      "resourcePolicy",
    ]) {
      const incomplete = structuredClone(result);
      incomplete[key] = null;
      assert.equal(validate(incomplete), false, `${result.operation}: ${key}`);
      assert.throws(() => validateQualityResult(incomplete), {
        code: "INVALID_RESULT",
      });
    }
  }
  // Input admission can fail before any policy is available; keep that real error.
  const failed = await runQuality({ root, config: "missing.json" });
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.configuration, null);
  assert.equal(validate(failed), true, JSON.stringify(validate.errors));
  assert.equal(validateQualityResult(failed), failed);
  assert.equal(
    schema.$id,
    "urn:hadden-industries:markdown-quality:result:" + resultSchemaVersion,
  );
  assert.equal(schema.properties.schemaVersion.const, resultSchemaVersion);
});

test("large reconciled reports retain exact scope and reject late contradictions", async (t) => {
  const root = consumer(t);
  const result = await runQuality({ root, files: [] });
  for (const count of [3000, 6000, 12000]) {
    const report = structuredClone(result);
    report.selection.files = Array.from(
      { length: count },
      (_, index) => `docs/${index}.md`,
    );
    report.selection.reconciliationDecisions = report.selection.files.map(
      (path) => ({
        path,
        decision: "selected",
        pattern: null,
        matchedPath: null,
      }),
    );
    report.documentResults = report.selection.files.map((path) => ({
      path,
      analysisStatus: "completed",
      writeStatus: "not-requested",
      candidate: null,
    }));
    const started = performance.now();
    assert.equal(validateQualityResult(report), report);
    t.diagnostic(
      `${count} reconciled paths: ${Math.round(performance.now() - started)} ms`,
    );
    const last = report.selection.reconciliationDecisions.at(-1);
    last.decision = "excluded";
    assert.throws(() => validateQualityResult(report), {
      code: "INVALID_RESULT",
    });
    last.decision = "selected";
    report.documentResults.at(-1).path = "unselected.md";
    assert.throws(() => validateQualityResult(report), {
      code: "INVALID_RESULT",
    });
  }
});

test("request identity binds every report except a failure before admission", async (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n" });
  const content = Buffer.from("Alpha.\n");
  const identity = { code: "RESULT_IDENTITY" };

  const logical = await processLogicalDocument({
    root,
    path: "new.md",
    requestId: "r1",
    content,
  });
  assert.equal(validateQualityResult(logical, { requestId: "r1" }), logical);
  assert.throws(
    () => validateQualityResult(logical, { requestId: "other" }),
    identity,
  );

  const unrelated = await runQuality({ root });
  assert.equal(unrelated.document, null);
  assert.throws(
    () => validateQualityResult(unrelated, { requestId: "r1" }),
    identity,
  );

  const refused = await processLogicalDocument({
    root,
    path: "../outside.md",
    requestId: "r1",
    content,
  });
  assert.equal(refused.operationStatus, "failed");
  assert.equal(refused.document, null);
  assert.equal(refused.errors[0].code, "UNSAFE_PATH");
  assert.equal(validateQualityResult(refused, { requestId: "r1" }), refused);
  const foreignRefusal = runInNewContext("JSON.parse")(JSON.stringify(refused));
  assert.equal(
    validateQualityResult(foreignRefusal, { requestId: "r1" }),
    foreignRefusal,
  );
});

test("supported validator rejects semantic lies and permits complete advisory success", async (t) => {
  const root = consumer(t, { "a.md": "# Heading!\n\nAlpha.\n" });
  const result = await runQuality({ root });
  assert.equal(result.exitCode, 0);
  assert.equal(result.operationStatus, "completed");
  assert.equal(result.qualityStatus, "findings");
  assert.equal(result.qualityBasis, "input");
  assert.ok(result.diagnostics.length);
  assert.ok(result.diagnostics.every((d) => d.severity !== "error"));
  assert.equal(validateQualityResult(result), result);
  assert.equal(admitCheckEvidence(result), result);
  for (const change of [
    (report) => {
      delete report.tools.markdownLint;
    },
    (report) => {
      report.tools.markdownLint = "unrelated";
    },
    (report) => {
      report.exitCode = 1;
    },
    // writtenPaths must be the projection of confirmed document writes.
    (report) => {
      report.writtenPaths = ["a.md"];
    },
    (report) => {
      report.documentResults[0].writeStatus = "written";
      report.writtenPaths = ["a.md"];
    },
    (report) => {
      report.documentResults = [];
    },
    (report) => {
      report.qualityBasis = "candidate";
    },
    (report) => {
      report.qualityStatus = "clean";
    },
    (report) => {
      report.documentResults[0].analysisStatus = "incomplete";
    },
    // Exit 0 cannot coexist with a blocking error-severity diagnostic.
    (report) => {
      report.diagnostics[0].severity = "error";
    },
    // An operational failure must carry its errors.
    (report) => {
      report.exitCode = 2;
      report.operationStatus = "failed";
      report.qualityStatus = "incomplete";
      report.qualityBasis = null;
    },
    (report) => {
      report.package.version = "9.9.9";
    },
    (report) => {
      report.diagnostics[0].path = "other.md";
    },
  ]) {
    const report = structuredClone(result);
    change(report);
    assert.throws(() => validateQualityResult(report));
  }
  const inspected = await runQuality({ root, mode: "inspect" });
  assert.equal(validateQualityResult(inspected), inspected);
  for (const change of [
    (report) => {
      report.diagnostics = structuredClone(result.diagnostics);
      report.qualityStatus = "findings";
    },
    (report) => {
      report.qualityStatus = "clean";
      report.qualityBasis = "input";
    },
  ]) {
    const report = structuredClone(inspected);
    change(report);
    assert.throws(() => validateQualityResult(report));
  }
  assert.throws(() => admitCheckEvidence(inspected));
  // The provisional failure-shaped record is never a valid result.
  assert.throws(() => validateQualityResult(createInitialQualityResult()));
  assert.throws(() =>
    validateQualityResult(createInitialQualityResult("format")),
  );
});

test("successful repair results are never admitted as check evidence", async (t) => {
  const root = consumer(t, { "a.md": "Alpha. Beta.\n", "b.md": "Gamma.\n" });
  const formatted = await runQuality({ root, mode: "format" });
  assert.equal(formatted.exitCode, 0, JSON.stringify(formatted.errors));
  assert.equal(formatted.qualityBasis, "applied");
  assert.deepEqual(formatted.writtenPaths, ["a.md"]);
  assert.equal(validateQualityResult(formatted), formatted);
  assert.throws(() => admitCheckEvidence(formatted), {
    code: "INVALID_RESULT",
  });
  const unchanged = await runQuality({ root, mode: "format" });
  assert.deepEqual(unchanged.writtenPaths, []);
  assert.throws(() => admitCheckEvidence(unchanged), {
    code: "INVALID_RESULT",
  });
  const relabelled = structuredClone(unchanged);
  relabelled.qualityBasis = "input";
  assert.throws(() => validateQualityResult(relabelled));
  assert.equal(admitCheckEvidence(await runQuality({ root })).exitCode, 0);
});

test("reported tools match installed package and Snapper manifest metadata", async (t) => {
  const root = consumer(t);
  const result = await runQuality({ root, files: [] });
  const require = createRequire(import.meta.url);
  assert.equal(result.tools.markdownLint, result.package.version);
  assert.deepEqual(Object.keys(result.tools).sort(), [
    "markdownLint",
    "prettier",
    "snapper",
  ]);
  for (const [name, dependency] of [["prettier", "prettier"]]) {
    let directory = dirname(require.resolve(dependency));
    let metadata;
    while (!metadata) {
      try {
        const candidate = JSON.parse(
          readFileSync(join(directory, "package.json"), "utf8"),
        );
        if (candidate.name === dependency) metadata = candidate;
      } catch {}
      if (metadata) break;
      const parent = dirname(directory);
      assert.notEqual(
        parent,
        directory,
        "Installed package metadata must exist",
      );
      directory = parent;
    }
    assert.equal(result.tools[name], metadata.version);
  }
  const manifest = JSON.parse(
    readFileSync(
      new URL("../assets/tool-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(result.tools.snapper, manifest.snapperVersion);
});
