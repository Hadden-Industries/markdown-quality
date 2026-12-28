// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records, paths } from "./cli-events.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs, { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";
import { loadConfiguration } from "../src/configuration.js";
import { createDocumentAnalyzer } from "../src/document-analysis.js";
import { analyzeOperation } from "../src/operation.js";
import {
  processLogicalDocument,
  runQuality,
  validateQualityResult,
} from "../src/quality.js";
import { resolveEngineTool, engineIdentity } from "../src/engine-identity.js";

const original = "# Heading\n\nOne sentence. Another sentence.\n";
const canonical = "# Heading\n\nOne sentence.\nAnother sentence.\n";
// Independently specified first-party JSON check receipt.
const dirtyReport =
  '{"wouldReformat":true,"diagnostics":[{"source":"sentence","rule":"fused","line":3,"column":1,"message":"Sentence layout: fused.","severity":"error"}]}';
const cleanReport = '{"wouldReformat":false,"diagnostics":[]}';
const groupBytes = (report, count) =>
  Buffer.byteLength("[" + Array(count).fill(report).join(",") + "]");

function analyzer(t, root, limits) {
  const resolved = loadConfiguration({ root, analyzerLimits: limits });
  const result = createDocumentAnalyzer(resolved, resolveEngineTool());
  t.after(() => result.close());
  return result;
}

test("live results bind engine provenance and first-party tool versions", async (t) => {
  const root = consumer(t, { "a.md": canonical });
  const report = await runQuality({
    root,
    analyzerLimits: { sentenceFormatterTimeoutMs: null },
  });
  assert.equal(report.exitCode, 0);
  assert.equal(report.schemaVersion, 7);
  assert.equal(report.configuration.schemaVersion, 4);
  assert.equal(
    report.configuration.analyzerLimits.sentenceFormatterTimeoutMs,
    null,
  );
  assert.equal(
    report.resourcePolicy.origins["analyzerLimits.sentenceFormatterTimeoutMs"],
    "invocation",
  );
  assert.deepEqual(report.engine, engineIdentity);
  assert.equal(report.tools.sentenceLayout, report.package.version);
  assert.equal(validateQualityResult(report), report);
  const stale = structuredClone(report);
  stale.engine.sourceSha256 = "0".repeat(64);
  assert.throws(() => validateQualityResult(stale), {
    code: "RESULT_IDENTITY",
  });
});

test("v5 admission rejects each retired analyzer resource explicitly", async (t) => {
  const root = consumer(t, { "a.md": canonical });
  for (const [name, replacement] of [
    ["nativeThreads", "concurrency"],
    ["nativeInvocationTimeoutMs", "sentenceFormatterTimeoutMs"],
    ["maxNativeOutputBytes", "maxSentenceFormatterOutputBytes"],
    ["nativeStagingAccessTimeoutMs", "privateDirectoryAccessTimeoutMs"],
    [
      "maxNativeStagingCommandOutputBytes",
      "maxPrivateDirectoryCommandOutputBytes",
    ],
  ]) {
    for (const value of [1, 4, null]) {
      const result = await runQuality({
        root,
        analyzerLimits: { [name]: value },
      });
      assert.equal(result.exitCode, 2, name);
      assert.equal(result.errors[0].code, "INVALID_RESOURCE_POLICY");
      assert.ok(
        result.errors[0].message.includes(replacement),
        result.errors[0].message,
      );
    }
    writeFileSync(
      join(root, ".markdown-quality.json"),
      JSON.stringify({
        schemaVersion: 4,
        analyzerLimits: { [name]: null },
      }),
    );
    const result = await runQuality({ root });
    assert.equal(result.errors[0].code, "INVALID_CONFIG");
    assert.ok(result.errors[0].message.includes(replacement));
    writeFileSync(join(root, ".markdown-quality.json"), "{}");
  }
});

test("one check group charges compact reports and their exact framing across documents", async (t) => {
  const root = consumer(t, { "a.md": original });
  const inputs = [original, original];
  const limit = groupBytes(dirtyReport, inputs.length);
  const exact = analyzer(t, root, { maxSentenceFormatterOutputBytes: limit });
  const admitted = await exact.precheck(inputs);
  assert.equal(admitted.checks.length, 2);
  assert.deepEqual(
    admitted.checks.map((entry) => entry.report.wouldReformat),
    [true, true],
  );
  assert.deepEqual(
    admitted.checks.map((entry) =>
      entry.report.diagnostics.map((item) => item.line),
    ),
    [[3], [3]],
  );
  const below = analyzer(t, root, {
    maxSentenceFormatterOutputBytes: limit - 1,
  });
  await assert.rejects(below.precheck(inputs), { code: "NATIVE_FAILURE" });
  assert.deepEqual(
    (await below.precheck([original])).checks.map(
      (entry) => entry.report.wouldReformat,
    ),
    [true],
  );
  const lifted = analyzer(t, root, { maxSentenceFormatterOutputBytes: null });
  assert.equal((await lifted.precheck(inputs)).checks.length, 2);
});

test("formatter refuses over-budget output before returning a candidate", async (t) => {
  const root = consumer(t, { "a.md": original });
  const request = { text: original, file: "a.md", mode: "format" };
  const exact = analyzer(t, root, {
    maxSentenceFormatterOutputBytes: Buffer.byteLength(canonical),
  });
  assert.equal((await exact.prepare(request)).output, canonical);
  const below = analyzer(t, root, {
    maxSentenceFormatterOutputBytes: Buffer.byteLength(canonical) - 1,
  });
  await assert.rejects(below.prepare(request), { code: "NATIVE_FAILURE" });
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
});

test("the public operation flushes workloads at the existing 32-document work boundary", async (t) => {
  const files = Array.from(
    { length: 33 },
    (_, index) => "sample-" + String(index).padStart(2, "0") + ".md",
  );
  const root = consumer(
    t,
    Object.fromEntries(files.map((file) => [file, canonical])),
  );
  const maxSentenceFormatterOutputBytes = groupBytes(cleanReport, 32);
  for (const count of [31, 32, 33]) {
    const report = await runQuality({
      root,
      files: files.slice(0, count),
      concurrency: 4,
      analyzerLimits: { maxSentenceFormatterOutputBytes },
    });
    assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
    assert.deepEqual(
      report.documentResults.map((item) => item.path),
      files.slice(0, count),
    );
    assert.equal(report.diagnostics.length, 0);
  }
});

// The worker reports progress when it starts to check sentences.
function observeEntry(t, action) {
  const on = Worker.prototype.on;
  const entered = new Set();
  t.mock.method(Worker.prototype, "on", function (event, listener) {
    if (event !== "message") return on.call(this, event, listener);
    return on.call(this, event, (data) => {
      if (data.progress && !entered.has(this)) {
        entered.add(this);
        action();
      }
      listener.call(this, data);
    });
  });
  return entered;
}

for (const mode of ["deadline", "abort"]) {
  test(
    "real sentence analysis terminates after " +
      mode +
      " without a partial write",
    async (t) => {
      const dense =
        "# Heading\n\n" + "One sentence. Another sentence.\n\n".repeat(32_768);
      const root = consumer(t, { "a.md": dense, "b.md": original });
      const abort = new AbortController();
      const now = performance.now.bind(performance);
      const entered = observeEntry(t, () => {
        if (mode === "abort") abort.abort();
        // Let the limit pass here, however fast the machine is.
        else t.mock.method(performance, "now", () => now() + 60_000);
      });
      const report = await analyzeOperation(
        {
          root,
          mode: "format",
          concurrency: 4,
          analyzerLimits: {
            documentAnalysisTimeoutMs: null,
            sentenceFormatterTimeoutMs: mode === "deadline" ? 30_000 : null,
          },
        },
        null,
        { signal: abort.signal },
      );
      assert.ok(
        entered.size > 0,
        "The real worker must reach the sentence check",
      );
      assert.ok(
        [...entered].every((worker) => worker.threadId === -1),
        "Analysis workers must exit before returning",
      );
      assert.equal(report.exitCode, 2);
      assert.equal(
        report.errors[0].code,
        mode === "deadline" ? "NATIVE_FAILURE" : "CANCELLED",
      );
      assert.equal(report.qualityStatus, "incomplete");
      assert.deepEqual(report.writtenPaths, []);
      assert.deepEqual(
        report.documentResults.map((record) => record.writeStatus),
        ["refused", "refused"],
      );
      assert.equal(readFileSync(join(root, "a.md"), "utf8"), dense);
      assert.equal(readFileSync(join(root, "b.md"), "utf8"), original);
      const retry = await runQuality({ root, files: ["b.md"], mode: "format" });
      assert.equal(retry.exitCode, 0, JSON.stringify(retry.errors));
      assert.deepEqual(retry.writtenPaths, ["b.md"]);
      assert.equal(readFileSync(join(root, "b.md"), "utf8"), canonical);
    },
  );
}

test("the public operation splits only after the 4 MiB input group is full", async (t) => {
  const opening = "# Heading\n\n\x60\x60\x60text\n";
  const ending = "\n\x60\x60\x60\n";
  const documentLimit = 2_097_152;
  const literal =
    opening +
    "x".repeat(documentLimit - Buffer.byteLength(opening + ending)) +
    ending;
  assert.equal(Buffer.byteLength(literal), documentLimit);
  const files = { "a.md": literal, "b.md": literal, "c.md": canonical };
  const root = consumer(t, files);
  const packets = [];
  const postMessage = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, "postMessage", function (message, ...rest) {
    if (message.action === "precheck")
      packets.push(message.documents.map((text) => Buffer.byteLength(text)));
    return postMessage.call(this, message, ...rest);
  });

  const report = await runQuality({
    root,
    files: Object.keys(files),
    concurrency: 2,
  });
  assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
  assert.deepEqual(packets, [
    [documentLimit, documentLimit],
    [Buffer.byteLength(canonical)],
  ]);
  assert.deepEqual(report.selection.files, Object.keys(files));
  for (const [file, text] of Object.entries(files))
    assert.equal(readFileSync(join(root, file), "utf8"), text);
});

test("abort after the first rename distinguishes the committed prefix from pending writes", async (t) => {
  const root = consumer(t, { "a.md": original, "b.md": original });
  const control = new AbortController();
  const rename = fs.renameSync;
  const first = join(root, "a.md");
  t.mock.method(fs, "renameSync", (source, destination) => {
    const value = rename(source, destination);
    if (destination === first) control.abort();
    return value;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const report = await analyzeOperation(
    { root, files: ["a.md", "b.md"], mode: "format" },
    null,
    { signal: control.signal },
  );
  assert.equal(report.exitCode, 2);
  assert.equal(report.errors[0].code, "CANCELLED");
  assert.deepEqual(report.writtenPaths, ["a.md"]);
  assert.deepEqual(
    report.documentResults.map((item) => item.writeStatus),
    ["written", "pending"],
  );
  assert.equal(readFileSync(first, "utf8"), canonical);
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), original);
  assert.doesNotThrow(() => validateQualityResult(report));
});

test("the public formatter and worker need no WebAssembly initialization", async (t) => {
  const root = consumer(t, { "a.md": original });
  const preload = join(root, "no-wasm.mjs");
  writeFileSync(preload, "globalThis.WebAssembly = undefined;\n");
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(preload).href,
      fileURLToPath(new URL("../src/cli.js", import.meta.url)),
      "format",
      "--write",
      "--root",
      root,
      "--ndjson",
      "--",
      "a.md",
    ],
    {
      cwd: root,
      encoding: "buffer",
      windowsHide: true,
      timeout: fixtureCommandTimeoutMs,
    },
  );
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = readEvents(run)[0];
  assert.deepEqual(report.engine, engineIdentity);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), canonical);
});
test("worker rejects stale parent and cached sentence identities at the real boundary", async (t) => {
  const root = consumer(t, { "a.md": canonical });
  const context = loadConfiguration({ root });
  const actual = resolveEngineTool();
  for (const [claim, code] of [
    [{ ...actual, sourceSha256: "1".repeat(64) }, "TOOL_IDENTITY"],
    [{ ...actual, version: "0.0.0" }, "TOOL_VERSION"],
    [{ ...actual, backend: "native" }, "TOOL_IDENTITY"],
    [{ ...actual, target: "wrong" }, "TOOL_IDENTITY"],
    [{ ...actual, sentencePolicySha256: "0".repeat(64) }, "TOOL_IDENTITY"],
  ]) {
    const stale = createDocumentAnalyzer(context, claim);
    try {
      await assert.rejects(stale.precheck([canonical]), { code });
    } finally {
      await stale.close();
    }
  }
  const live = analyzer(t, root, {});
  const {
    checks: [check],
  } = await live.precheck([canonical]);
  assert.deepEqual(check.toolIdentity, actual);
  const stale = structuredClone(check);
  stale.toolIdentity.sourceSha256 = "0".repeat(64);
  await assert.rejects(
    live.prepare({
      text: canonical,
      file: "a.md",
      mode: "check",
      precheck: stale,
    }),
    { code: "TOOL_IDENTITY" },
  );
  assert.equal(
    (
      await live.prepare({
        text: canonical,
        file: "a.md",
        mode: "check",
        precheck: check,
      })
    ).prechecked,
    true,
  );
});

test("SDK and CLI check the sentence input that will actually be formatted", async (t) => {
  const opaque = "<pre>\n  Keep.   These spaces.\n</pre>\n";
  const originals = {
    "html-break.md": "One\n<br />\nAnother one.\n",
    "literal.md": opaque,
    "plain.md": canonical,
  };
  const formatted = {
    ...originals,
    "html-break.md": "One <br /> Another one.\n",
  };
  const files = Object.keys(originals);
  const root = consumer(t, originals);
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  function command(mode, expected, ...flags) {
    const child = spawnSync(
      process.execPath,
      [cli, mode, "--root", root, "--ndjson", ...flags, "--", ...files],
      {
        encoding: "buffer",
        timeout: fixtureCommandTimeoutMs,
        windowsHide: true,
      },
    );
    assert.equal(
      child.status,
      expected,
      child.error || child.stdout + child.stderr,
    );
    return readEvents(child, { operation: mode, files });
  }

  const check = validateQualityResult(await runQuality({ root, files }), {
    exitCode: 1,
  });
  assert.deepEqual(
    check.diagnostics.map(({ path, rule }) => [path, rule]),
    [["html-break.md", "layout"]],
  );
  assert.deepEqual(diagnostics(command("check", 1)), check.diagnostics);
  for (const [path, input] of Object.entries(originals)) {
    const logical = validateQualityResult(
      await processLogicalDocument({ root, path, content: Buffer.from(input) }),
      { exitCode: 0 },
    );
    assert.equal(
      Buffer.from(logical.document.contentBase64, "base64").toString("utf8"),
      formatted[path],
    );
    assert.equal(readFileSync(join(root, path), "utf8"), input);
  }

  assert.deepEqual(paths(command("format", 0, "--write"), "written"), [
    "html-break.md",
  ]);
  for (const [path, output] of Object.entries(formatted))
    assert.equal(readFileSync(join(root, path), "utf8"), output);
  assert.deepEqual(diagnostics(command("check", 0)), []);
});

test("original and restored document bytes own the document ceiling around masked literals", async (t) => {
  const input = "# Title\n\n<!-- note -->\n\nOne sentence. Another sentence.\n";
  const expected =
    "# Title\n\n<!-- note -->\n\nOne sentence.\nAnother sentence.\n";
  assert.equal(Buffer.byteLength(input), 56);
  assert.equal(Buffer.byteLength(expected), 56);
  const root = consumer(t, { "a.md": input, "b.md": input });
  const exact = await runQuality({
    root,
    files: ["a.md"],
    mode: "format",
    analyzerLimits: { maxDocumentBytes: 56 },
  });
  assert.equal(exact.exitCode, 0, JSON.stringify(exact.errors));
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), expected);
  const below = await runQuality({
    root,
    files: ["b.md"],
    mode: "format",
    analyzerLimits: { maxDocumentBytes: 55 },
  });
  assert.equal(below.errors[0].code, "DOCUMENT_LIMIT");
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), input);
});

test("ordinary v5 resource layers retain precedence, null controls, and origins", async (t) => {
  const root = consumer(t, {
    "a.md": canonical,
    ".markdown-quality.json": JSON.stringify({
      schemaVersion: 4,
      analyzerLimits: {
        sentenceFormatterTimeoutMs: 4_000,
        maxSentenceFormatterOutputBytes: 8_192,
        privateDirectoryAccessTimeoutMs: 800,
      },
    }),
  });
  const result = await runQuality({
    root,
    executionProfile: {
      analyzerLimits: {
        sentenceFormatterTimeoutMs: 7_000,
        maxSentenceFormatterOutputBytes: 16_384,
      },
    },
    analyzerLimits: { maxSentenceFormatterOutputBytes: null },
  });
  assert.equal(result.exitCode, 0, JSON.stringify(result.errors));
  const controls = result.configuration.analyzerLimits;
  const origins = result.resourcePolicy.origins;
  assert.equal(controls.sentenceFormatterTimeoutMs, 7_000);
  assert.equal(
    origins["analyzerLimits.sentenceFormatterTimeoutMs"],
    "execution-profile",
  );
  assert.equal(controls.maxSentenceFormatterOutputBytes, null);
  assert.equal(
    origins["analyzerLimits.maxSentenceFormatterOutputBytes"],
    "invocation",
  );
  assert.equal(controls.privateDirectoryAccessTimeoutMs, 800);
  assert.equal(
    origins["analyzerLimits.privateDirectoryAccessTimeoutMs"],
    "configuration",
  );
  assert.equal(controls.maxPrivateDirectoryCommandOutputBytes, 65_536);
  assert.equal(
    origins["analyzerLimits.maxPrivateDirectoryCommandOutputBytes"],
    "package-default",
  );

  const unlimited = await runQuality({
    root,
    mode: "inspect",
    executionProfile: { resourceLimitMode: "unlimited" },
    analyzerLimits: { sentenceFormatterTimeoutMs: 7_000 },
  });
  assert.equal(unlimited.exitCode, 0);
  assert.equal(unlimited.resourcePolicy.resourceLimitMode, "unlimited");
  assert.equal(
    unlimited.configuration.analyzerLimits.maxSentenceFormatterOutputBytes,
    null,
  );
  assert.equal(
    unlimited.configuration.analyzerLimits.privateDirectoryAccessTimeoutMs,
    null,
  );
  assert.equal(
    unlimited.configuration.analyzerLimits.sentenceFormatterTimeoutMs,
    7_000,
  );
  assert.equal(
    unlimited.resourcePolicy.origins[
      "analyzerLimits.privateDirectoryAccessTimeoutMs"
    ],
    "unlimited:execution-profile",
  );
});

/** Compare all SDK diagnostic fields independently of the event envelope. */
function diagnostics(events) {
  return records(events, "diagnostic").map(
    ({ path, source, rule, line, column, severity, message }) => ({
      path,
      source,
      rule,
      line,
      column,
      severity,
      message,
    }),
  );
}

test("v5 standard Markdown agrees across CLI and SDK on findings and formatted bytes", async (t) => {
  const input = "# Heading\r\n\r\nOne sentence. Another sentence.";
  const expected = "# Heading\r\n\r\nOne sentence.\r\nAnother sentence.\r\n";
  const root = consumer(t, {
    "a.md": input,
    "b.md": canonical,
    ".markdown-quality.json": JSON.stringify({
      layout: { endOfLine: "preserve" },
    }),
  });
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const options = { root, files: ["a.md", "b.md"], concurrency: 2 };
  const sdk = await runQuality({ ...options, mode: "check" });
  assert.equal(sdk.exitCode, 1, JSON.stringify(sdk.errors));
  const invoke = (mode, ...rest) =>
    spawnSync(
      process.execPath,
      [
        cli,
        mode,
        ...rest,
        "--root",
        root,
        "--concurrency",
        "2",
        "--ndjson",
        "--",
        ...options.files,
      ],
      {
        encoding: "buffer",
        windowsHide: true,
        timeout: fixtureCommandTimeoutMs,
      },
    );
  const check = invoke("check");
  assert.equal(check.status, 1, check.stderr);
  validateQualityResult(sdk);
  const checked = readEvents(check, {
    operation: "check",
    files: options.files,
  });
  assert.deepEqual(diagnostics(checked), sdk.diagnostics);
  assert.deepEqual(checked[0].engine, sdk.engine);
  assert.equal(
    checked[0].configurationBytesSha256,
    sdk.configurationBytesSha256,
  );
  assert.deepEqual(paths(checked, "source"), sdk.selection.files);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), input);
  const write = invoke("format", "--write");
  assert.equal(write.status, 0, write.stderr);
  const cliWrite = readEvents(write, {
    operation: "format",
    files: options.files,
  });
  assert.deepEqual(paths(cliWrite, "written"), ["a.md"]);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), expected);
  writeFileSync(join(root, "a.md"), input);
  const sdkWrite = await runQuality({ ...options, mode: "format" });
  validateQualityResult(sdkWrite, { exitCode: 0 });
  assert.deepEqual(sdkWrite.writtenPaths, paths(cliWrite, "written"));
  assert.deepEqual(sdkWrite.diagnostics, diagnostics(cliWrite));
  assert.deepEqual(
    sdkWrite.documentResults.map(({ path, candidate }) => [
      path,
      candidate.inputSha256,
      candidate.outputSha256,
      candidate.changed,
    ]),
    records(cliWrite, "candidate").map(
      ({ path, sourceSha256, candidateSha256, changed }) => [
        path,
        sourceSha256,
        candidateSha256,
        changed,
      ],
    ),
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), expected);
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), canonical);
});
