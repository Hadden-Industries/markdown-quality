// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

test("missing and conflicting declared versions return the same structured SDK and CLI failure", (t) => {
  const checkout = fileURLToPath(new URL("../", import.meta.url));
  const text = "One sentence. Another sentence.\n";
  const root = consumer(t, { "a.md": text });
  const packageRoot = join(root, "core");
  mkdirSync(packageRoot);
  for (const name of ["src", "schemas", "assets", "package.json"])
    cpSync(join(checkout, name), join(packageRoot, name), { recursive: true });
  symlinkSync(
    join(checkout, "node_modules"),
    join(packageRoot, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const path = join(packageRoot, "assets", "tool-manifest.json");
  const original = JSON.parse(readFileSync(path, "utf8"));
  const sdk = join(root, "version-sdk.mjs");
  const quality = pathToFileURL(join(packageRoot, "src", "quality.js")).href;
  writeFileSync(
    sdk,
    [
      "import { runQuality, validateQualityResult } from " +
        JSON.stringify(quality) +
        ";",
      'const result = await runQuality({ root:process.argv[2], mode:"format", files:["a.md"] });',
      "validateQualityResult(result);",
      "console.log(JSON.stringify(result));",
      "process.exitCode = result.exitCode;",
    ].join("\n"),
  );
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
    const output = [];
    for (const args of [
      [sdk, root],
      [
        join(packageRoot, "src", "cli.js"),
        "format",
        "--write",
        "--root",
        root,
        "--json",
        "--",
        "a.md",
      ],
    ]) {
      const outcome = spawnSync(process.execPath, args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: fixtureCommandTimeoutMs,
      });
      assert.ifError(outcome.error);
      assert.equal(outcome.status, 2, name + ": " + outcome.stderr);
      const report = JSON.parse(outcome.stdout);
      assert.equal(report.errors[0].code, "TOOL_VERSION", name);
      assert.equal(
        report.tools.snapper,
        name.startsWith("unavailable-")
          ? "unavailable"
          : original.engine.version,
      );
      assert.deepEqual(report.writtenPaths, []);
      assert.equal(readFileSync(join(root, "a.md"), "utf8"), text);
      output.push(report);
    }
    assert.deepEqual(output[0], output[1], name);
  }
  writeFileSync(path, JSON.stringify(original));
  const valid = spawnSync(process.execPath, [sdk, root], {
    encoding: "utf8",
    windowsHide: true,
    timeout: fixtureCommandTimeoutMs,
  });
  assert.ifError(valid.error);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).tools.snapper, original.engine.version);
});
