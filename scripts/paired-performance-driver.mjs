// SPDX-License-Identifier: AGPL-3.0-only
// Reference-platform qualification driver. Command-line check timing starts the real bin directly.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";

const digest = (data) => createHash("sha256").update(data).digest("hex");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const fromPackage = (root, path) =>
  import(pathToFileURL(join(root, "src", path)));

async function direct({ packageRoot, backend, spec }) {
  const text = readFileSync(join(spec.root, spec.files[0]), "utf8");
  let operation;
  if (backend === "native") {
    const { resolveTool, runNative } = await fromPackage(
      packageRoot,
      "native-tool.js",
    );
    const tool = resolveTool();
    operation = () => runNative(tool, text, spec.mode === "check");
  } else {
    const [
      { resolveSnapperTool },
      { createSnapperRuntime },
      { defaultAnalyzerLimits },
    ] = await Promise.all(
      ["snapper-tool.js", "wasm-tool.js", "analyzer-limits.js"].map((path) =>
        fromPackage(packageRoot, path),
      ),
    );
    const runtime = await createSnapperRuntime(resolveSnapperTool());
    const limit = defaultAnalyzerLimits.maxSentenceFormatterOutputBytes;
    operation =
      spec.mode === "check"
        ? () =>
            runtime.check(text, defaultAnalyzerLimits, limit).report.diagnostics
        : () => runtime.format(text, defaultAnalyzerLimits);
  }
  const warmup = operation();
  const start = performance.now();
  const value = operation();
  const elapsedMs = performance.now() - start;
  assert.deepEqual(
    value,
    warmup,
    "Warmed direct adapter returned different bytes or findings",
  );
  return {
    elapsedMs,
    outcomeSha256: digest(JSON.stringify(value)),
    workers: 1,
  };
}

function checkPublic(sdk, result, spec) {
  sdk.validateQualityResult(result);
  assert.equal(result.operation, spec.mode);
  assert.equal(result.dryRun, spec.dryRun);
  assert.equal(result.exitCode, spec.exitCode, JSON.stringify(result.errors));
  assert.equal(result.operationStatus, spec.dryRun ? "previewed" : "completed");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.selection.files, [...spec.files].sort());
  assert.deepEqual(result.writtenPaths, []);
  if (spec.oracle) {
    const oracle = read(spec.oracle);
    assert.deepEqual(result.diagnostics, oracle.diagnostics);
    assert.deepEqual(result.selection.files, oracle.selection.files);
  }
  if (spec.candidateHashes) {
    assert.deepEqual(
      Object.fromEntries(
        result.documentResults.map((record) => [
          record.path,
          record.candidate?.outputSha256,
        ]),
      ),
      spec.candidateHashes,
    );
  }
  const normalized = {
    preset: result.preset,
    tools: result.tools,
    runtime: result.runtime,
    operation: result.operation,
    dryRun: result.dryRun,
    updateLinks: result.updateLinks,
    configurationOrigin: result.configurationOrigin,
    configurationBytesSha256: result.configurationBytesSha256,
    strict: result.strict,
    document: result.document,
    operationStatus: result.operationStatus,
    qualityStatus: result.qualityStatus,
    qualityBasis: result.qualityBasis,
    exitCode: result.exitCode,
    selection: result.selection,
    diagnostics: result.diagnostics,
    documentResults: result.documentResults,
    anchorChanges: result.anchorChanges,
    proposedChanges: result.proposedChanges,
    writtenPaths: result.writtenPaths,
    backlinkCoverage: result.backlinkCoverage,
    refusals: result.refusals,
    errors: result.errors,
  };
  return digest(JSON.stringify(normalized));
}

if (!isMainThread) {
  parentPort.postMessage(await direct(workerData));
} else {
  const [action, packageRoot, backend, specPath, argument] =
    process.argv.slice(2);
  assert.ok(["native", "wasm"].includes(backend));
  const spec = read(specPath);
  if (action === "direct") {
    const result = await new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { packageRoot, backend, spec },
        env: {},
      });
      let result;
      worker.once("error", reject);
      worker.once("message", (value) => {
        result = value;
      });
      worker.once("exit", (code) => {
        if (code !== 0 || !result)
          reject(new Error("Direct adapter worker did not complete."));
        else resolve(result);
      });
    });
    console.log(JSON.stringify(result));
  } else {
    const require = createRequire(
      pathToFileURL(join(packageRoot, "package.json")),
    );
    const sdk = await import(
      pathToFileURL(require.resolve("@hadden-industries/markdown-quality"))
    );
    if (action === "validate-result") {
      console.log(
        JSON.stringify({
          outcomeSha256: checkPublic(sdk, read(argument), spec),
        }),
      );
    } else {
      assert.equal(action, "sdk");
      let workers = 0;
      process.on("worker", () => workers++);
      const result = await sdk.runQuality({
        root: spec.root,
        mode: spec.mode,
        files: spec.files,
        ...(spec.dryRun ? { dryRun: true } : {}),
        ...(spec.config ? { config: spec.config } : {}),
        ...(spec.analyzerLimits ? { analyzerLimits: spec.analyzerLimits } : {}),
      });
      writeFileSync(argument, JSON.stringify({ workers }) + "\n", {
        flag: "wx",
      });
      console.log(JSON.stringify(result));
      process.exitCode = result.exitCode;
    }
  }
}
