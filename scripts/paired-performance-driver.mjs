// SPDX-License-Identifier: AGPL-3.0-only
// Reference-platform qualification driver. Command-line check timing starts the real bin directly.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  performanceEntry,
  performancePackage,
  performanceSdk,
} from "./performance-package-identity.mjs";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const packageSource = (owner, path) => {
  const { entry } = performanceEntry(
    join(owner.directory, "src", path),
    owner,
    "Resolved package source",
  );
  return pathToFileURL(entry);
};

const sourceModules = (owner, paths) =>
  Promise.all(
    paths.map((path) => packageSource(owner, path)).map((url) => import(url)),
  );

async function direct({ owner, backend, spec }) {
  const text = readFileSync(join(spec.root, spec.files[0]), "utf8");
  let operation;
  if (backend === "native") {
    const [{ resolveTool, runNative }] = await sourceModules(owner, [
      "native-tool.js",
    ]);
    const tool = resolveTool();
    operation = () => runNative(tool, text, spec.mode === "check");
  } else if (backend === "first-party") {
    const [
      { resolveEngineTool },
      { createSentenceRuntime },
      { defaultAnalyzerLimits },
    ] = await sourceModules(owner, [
      "engine-identity.js",
      "sentence-runtime.js",
      "analyzer-limits.js",
    ]);
    const runtime = createSentenceRuntime(resolveEngineTool());
    const limit = defaultAnalyzerLimits.maxSentenceFormatterOutputBytes;
    operation =
      spec.mode === "check"
        ? () =>
            runtime.check(text, defaultAnalyzerLimits, limit).report.diagnostics
        : () => runtime.format(text, defaultAnalyzerLimits);
  } else {
    const [
      { resolveSnapperTool },
      { createSnapperRuntime },
      { defaultAnalyzerLimits },
    ] = await sourceModules(owner, [
      "snapper-tool.js",
      "wasm-tool.js",
      "analyzer-limits.js",
    ]);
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
    outcome: value,
    workers: 1,
  };
}

async function checkPublic(sdk, validator, result, spec, exactOracle) {
  if (validator) {
    const { admitCheckEvidence } = await import(validator);
    admitCheckEvidence(result, { files: [...spec.files].sort() });
  } else sdk.validateQualityResult(result);
  assert.equal(result.operation, spec.mode);
  assert.equal(result.dryRun, spec.dryRun);
  assert.equal(result.exitCode, spec.exitCode, JSON.stringify(result.errors));
  assert.equal(result.operationStatus, spec.dryRun ? "previewed" : "completed");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.selection.files, [...spec.files].sort());
  assert.deepEqual(result.writtenPaths, []);
  if (spec.oracle && exactOracle) {
    const oracle = read(spec.oracle);
    assert.deepEqual(result.diagnostics, oracle.diagnostics);
    assert.deepEqual(result.selection.files, oracle.selection.files);
  }
}

if (!isMainThread) {
  parentPort.postMessage(await direct(workerData));
} else {
  const [
    action,
    packageRoot,
    backend,
    specPath,
    argument,
    reviewedResultSha256,
    expectedVersion,
  ] = process.argv.slice(2);
  assert.ok(["native", "wasm", "first-party"].includes(backend));
  const owner = performancePackage(packageRoot, expectedVersion);
  const spec = read(specPath);
  if (action === "direct") {
    const result = await new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { owner, backend, spec },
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
    const validator =
      action !== "sdk" && spec.mode === "check"
        ? packageSource(owner, "result-validation.js")
        : undefined;
    const sdk = await performanceSdk(
      join(owner.directory, "package.json"),
      owner,
    );
    if (action === "validate-result") {
      await checkPublic(sdk, validator, read(argument), spec, true);
    } else if (action === "validate-reviewed-corpus-result") {
      assert.ok(spec.method === "corpus" && backend !== "native");
      // The paired controller has already verified the full engine identity
      // and reviewed findings. Validate the same result with its installed SDK.
      const bytes = readFileSync(argument);
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        reviewedResultSha256,
      );
      await checkPublic(sdk, validator, JSON.parse(bytes), spec, false);
    } else {
      assert.equal(action, "sdk");
      let workers = 0;
      process.on("worker", () => workers++);
      const started = performance.now();
      const result = await sdk.runQuality({
        root: spec.root,
        mode: spec.mode,
        files: spec.files,
        ...(spec.dryRun ? { dryRun: true } : {}),
        ...(spec.config ? { config: spec.config } : {}),
        ...(spec.analyzerLimits ? { analyzerLimits: spec.analyzerLimits } : {}),
      });
      const sdkCallMs = performance.now() - started;
      writeFileSync(argument, JSON.stringify({ workers, sdkCallMs }) + "\n", {
        flag: "wx",
      });
      console.log(JSON.stringify(result));
      process.exitCode = result.exitCode;
    }
  }
}
