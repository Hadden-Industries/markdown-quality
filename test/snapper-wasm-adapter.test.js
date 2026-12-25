// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";
import { createSnapperRuntime } from "../src/wasm-tool.js";
import { resolveSnapperTool } from "../src/snapper-tool.js";
import { defaultAnalyzerLimits } from "../src/analyzer-limits.js";

test("the same Snapper adapter refuses all work after a benign runtime error", async () => {
  const Instance = WebAssembly.Instance;
  let calls = 0,
    memory;
  WebAssembly.Instance = new Proxy(Instance, {
    construct(target, args, identity) {
      const instance = Reflect.construct(target, args, identity);
      const original = instance.exports;
      if (!original.formatText) return instance;
      memory = original.memory;
      Object.defineProperty(instance, "exports", {
        value: {
          ...original,
          formatText() {
            calls++;
            throw new WebAssembly.RuntimeError("Benign adapter test error");
          },
        },
      });
      return instance;
    },
  });
  try {
    const adapter = await createSnapperRuntime(resolveSnapperTool());
    assert.equal(adapter.retireWorker, false);
    assert.throws(
      () => adapter.format("A sentence.\n", defaultAnalyzerLimits),
      { code: "NATIVE_FAILURE" },
    );
    assert.equal(adapter.retireWorker, true);
    assert.ok(memory.buffer.byteLength < 16 * 1024 * 1024);
    assert.throws(
      () => adapter.format("Another sentence.\n", defaultAnalyzerLimits),
      {
        code: "NATIVE_FAILURE",
        message: "Snapper instance is no longer available.",
      },
    );
    assert.equal(calls, 1);
  } finally {
    WebAssembly.Instance = Instance;
  }
});

test("the historical v4 adapter still rejects conflicting or missing declarations independently of v5", (t) => {
  const checkout = fileURLToPath(new URL("../", import.meta.url));
  const root = consumer(t);
  const packageRoot = join(root, "core");
  mkdirSync(packageRoot);
  for (const name of ["src", "assets", "package.json"])
    cpSync(join(checkout, name), join(packageRoot, name), { recursive: true });
  const path = join(packageRoot, "assets", "tool-manifest.json");
  const original = JSON.parse(readFileSync(path, "utf8"));
  const sdk = join(root, "version-sdk.mjs");
  const tool = pathToFileURL(join(packageRoot, "src", "snapper-tool.js")).href;
  writeFileSync(
    sdk,
    [
      "import {admitSnapperVersion,provisionalSnapperVersion} from " +
        JSON.stringify(tool) +
        ";",
      "try {console.log(JSON.stringify({version:admitSnapperVersion()}));} catch(error){console.log(JSON.stringify({version:provisionalSnapperVersion,code:error.code}));process.exitCode=2;}",
    ].join("\n"),
  );
  function readVersion(status) {
    const run = spawnSync(process.execPath, [sdk], {
      encoding: "utf8",
      windowsHide: true,
      timeout: fixtureCommandTimeoutMs,
    });
    assert.ifError(run.error);
    assert.equal(run.status, status, run.stdout + run.stderr);
    return JSON.parse(run.stdout);
  }
  const versions = [
    [
      "unavailable-absent",
      (m) => {
        delete m.engine.version;
        delete m.snapperVersion;
      },
    ],
    [
      "unavailable-empty",
      (m) => {
        m.engine.version = "";
        m.snapperVersion = "";
      },
    ],
    [
      "unavailable-whitespace",
      (m) => {
        m.engine.version = " ";
        m.snapperVersion = "";
      },
    ],
    [
      "unavailable-non-string",
      (m) => {
        m.engine.version = null;
        m.snapperVersion = 11;
      },
    ],
    [
      "unavailable-label",
      (m) => {
        m.engine.version = "unavailable";
        m.snapperVersion = "unavailable";
      },
    ],
    [
      "missing engine version",
      (candidate) => {
        delete candidate.engine.version;
      },
    ],
    [
      "empty engine version",
      (candidate) => {
        candidate.engine.version = "";
      },
    ],
    [
      "missing display version",
      (candidate) => {
        delete candidate.snapperVersion;
      },
    ],
    [
      "empty display version",
      (candidate) => {
        candidate.snapperVersion = "";
      },
    ],
    [
      "different display version",
      (candidate) => {
        candidate.snapperVersion = "0.0.0";
      },
    ],
  ];
  for (const [name, change] of versions) {
    const manifest = structuredClone(original);
    change(manifest);
    writeFileSync(path, JSON.stringify(manifest));
    assert.deepEqual(
      readVersion(2),
      {
        code: "TOOL_VERSION",
        version: name.startsWith("unavailable-")
          ? "unavailable"
          : original.engine.version,
      },
      name,
    );
  }
  writeFileSync(path, JSON.stringify(original));
  assert.deepEqual(readVersion(0), { version: original.engine.version });
});
