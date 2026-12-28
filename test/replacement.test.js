// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { readDocument } from "../src/documents.js";
import { replaceDocument } from "../src/replacement.js";
import { consumer } from "./helpers.js";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { runQuality } from "../src/quality.js";
test("concurrent preimage is retained and no temporary file is created", async (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n" }),
    item = readDocument(root, "a.md");
  writeFileSync(join(root, "a.md"), "Concurrent.\n");
  await assert.rejects(() => replaceDocument(root, item, "Beta.\n"), {
    code: "PREIMAGE_CHANGED",
  });
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Concurrent.\n");
  assert.ok(!readdirSync(root).some((p) => p.endsWith(".tmp")));
});
test("per-file replacement completes intact and removes its owned temporary file", async (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n" }),
    item = readDocument(root, "a.md");
  await replaceDocument(root, item, "Beta.\n");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Beta.\n");
  assert.ok(!readdirSync(root).some((p) => p.endsWith(".tmp")));
});
test("a later filesystem interruption reports the completed prefix and preserves remaining preimages", async (t) => {
  const root = consumer(t, {
    "a.md": "Alpha. Beta.\n",
    "b.md": "Gamma. Delta.\n",
    "c.md": "Epsilon. Zeta.\n",
    "sentinel.txt": "retained",
  });
  const rename = fs.renameSync;
  let calls = 0;
  t.mock.method(fs, "renameSync", (from, to) => {
    calls++;
    if (to === join(root, "b.md"))
      throw Object.assign(new Error("sensitive " + root), { code: "EIO" });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 2);
  assert.equal(calls, 2);
  assert.equal(result.operationStatus, "failed");
  assert.deepEqual(result.writtenPaths, ["a.md"]);
  assert.deepEqual(
    result.documentResults.map(({ path, writeStatus }) => ({
      path,
      writeStatus,
    })),
    [
      { path: "a.md", writeStatus: "written" },
      { path: "b.md", writeStatus: "pending" },
      { path: "c.md", writeStatus: "pending" },
    ],
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Alpha.\nBeta.\n");
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), "Gamma. Delta.\n");
  assert.equal(readFileSync(join(root, "c.md"), "utf8"), "Epsilon. Zeta.\n");
  assert.equal(readFileSync(join(root, "sentinel.txt"), "utf8"), "retained");
  assert.ok(!JSON.stringify(result).includes(root));
  assert.ok(!readdirSync(root).some((p) => p.endsWith(".tmp")));
});

for (const [mode, first, remaining, expected] of [
  ["format", "Alpha. Beta.\n", "Gamma. Delta.\n", "Alpha.\nBeta.\n"],
  [
    "normalize",
    "The cafe\u0301 opens today.\n",
    "The muse\u0301e opens today.\n",
    "The café opens today.\n",
  ],
])
  test(`handled CLI ${mode} cancellation reports the committed prefix`, (t) => {
    const root = consumer(t, {
      "a.md": first,
      "b.md": remaining,
    });
    const cli = new URL("../src/cli.js", import.meta.url).href;
    const program = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (to.endsWith("a.md")) setImmediate(() => {
        if (process.platform === "win32") process.emit("SIGINT");
        else process.kill(process.pid, "SIGINT");
      });
    };
    syncBuiltinESMExports();
    const { main } = await import(${JSON.stringify(cli)});
    await main([${JSON.stringify(mode)}, "--write", "--root", ${JSON.stringify(root)}, "--json","a.md","b.md"]);
  `;
    const driver = join(root, "driver.mjs");
    writeFileSync(driver, program);
    const child = spawnSync(process.execPath, [driver], {
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 2, child.stdout + child.stderr);
    const report = JSON.parse(child.stdout);
    assert.equal(report.exitCode, 2);
    assert.equal(report.errors[0].code, "CANCELLED");
    assert.deepEqual(report.writtenPaths, ["a.md"]);
    assert.deepEqual(
      report.documentResults.map((r) => r.writeStatus),
      ["written", "pending"],
    );
    assert.equal(readFileSync(join(root, "a.md"), "utf8"), expected);
    assert.equal(readFileSync(join(root, "b.md"), "utf8"), remaining);
    assert.ok(!readdirSync(root).some((p) => p.endsWith(".tmp")));
  });

test("a policy change during preparation refuses physical publication", async (t) => {
  const original = "Alpha. Beta.\n";
  const root = consumer(t, { "a.md": original });
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (target, ...args) => {
    const result = write(target, ...args);
    if (typeof target === "number") {
      setImmediate(() => write(join(root, ".markdown-quality.json"), "{}\n"));
    }
    return result;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { analyzeOperation } = await import("../src/operation.js");
  const result = await analyzeOperation({ root, mode: "format" }, null, {
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "CONFIG_CHANGED");
  assert.deepEqual(result.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  assert.ok(!readdirSync(root).some((name) => name.endsWith(".tmp")));
});
