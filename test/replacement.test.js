// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, paths } from "./cli-events.js";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readDocument } from "../src/documents.js";
import { replaceDocument } from "../src/replacement.js";
import { consumer } from "./helpers.js";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { runQuality } from "../src/quality.js";
import { fixtureGit } from "./fixture-git.js";
import { bindCliScope } from "../src/cli-scope.js";
import { analyzeOperation } from "../src/operation.js";

test("CLI normalization updates both files after a destination name is reused", (t) => {
  const root = consumer(t, { "a.md": "old" });
  const a = join(root, "a.md");
  const b = join(root, "b.md");
  // Reusing a recently removed name can tunnel creation time on NTFS.
  fs.unlinkSync(a);
  writeFileSync(a, "# Cafe\u0301\n");
  writeFileSync(b, "# B\n\nSee [a](a.md#cafe\u0301).\n");
  const child = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../src/cli.js", import.meta.url)),
      "normalize",
      "--write",
      "--root",
      ".",
      "--update-links",
      "--",
      "a.md",
      "b.md",
    ],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: 20000 },
  );
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(readFileSync(a, "utf8"), "# Caf\u00e9\n");
  assert.equal(readFileSync(b, "utf8"), "# B\n\nSee [a](a.md#caf\u00e9).\n");
  assert.ok(!readdirSync(root).some((name) => name.endsWith(".tmp")));
});

for (const fault of ["fstatSync", "closeSync", "same-byte swap"])
  test(
    "CLI scope keeps the written prefix after publication with " + fault,
    async (t) => {
      const files = ["a.md", "b.md"];
      const root = consumer(t, { "a.md": "_a_\n", "b.md": "_b_\n" });
      const a = join(root, "a.md");
      const { renameSync, fsyncSync } = fs;
      let staged,
        published = false,
        injected = false;
      t.mock.method(fs, "fsyncSync", (fd) => {
        if (!published) staged = fd;
        fsyncSync(fd);
      });
      t.mock.method(fs, "renameSync", (from, to) => {
        renameSync(from, to);
        if (to !== a) return;
        published = true;
        if (fault === "same-byte swap") {
          // Replace before control returns so a fresh pathname stat would trust the impostor.
          const other = join(root, "other");
          fs.copyFileSync(a, other);
          assert.notEqual(
            fs.statSync(a, { bigint: true }).ino,
            fs.statSync(other, { bigint: true }).ino,
          );
          renameSync(a, join(root, "displaced"));
          renameSync(other, a);
          injected = true;
        }
      });
      for (const method of ["fstatSync", "closeSync"]) {
        const original = fs[method];
        t.mock.method(fs, method, (fd, ...args) => {
          const value = original(fd, ...args);
          const isStaged = fd === staged;
          // A later open can reuse the number after the staged handle closes.
          if (isStaged && method === "closeSync") staged = undefined;
          if (published && isStaged && method === fault && !injected) {
            injected = true;
            throw Object.assign(new Error("Injected publication failure"), {
              code: "EIO",
            });
          }
          return value;
        });
      }
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const result = await analyzeOperation(
        { root, mode: "format", files },
        null,
        {
          cliScope: bindCliScope(root, "format", files),
          peers: [],
        },
      );
      assert.ok(injected);
      assert.equal(result.exitCode, 2);
      if (fault === "same-byte swap")
        assert.equal(result.errors[0].code, "DEPENDENCY_CHANGED");
      assert.deepEqual(result.writtenPaths, ["a.md"]);
      assert.deepEqual(
        result.documentResults.map((r) => r.writeStatus),
        ["written", "pending"],
      );
      assert.equal(readFileSync(a, "utf8"), "*a*\n");
      assert.equal(readFileSync(join(root, "b.md"), "utf8"), "_b_\n");
      assert.ok(!readdirSync(root).some((name) => name.endsWith(".tmp")));
    },
  );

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
    await main([${JSON.stringify(mode)}, "--write", "--root", ${JSON.stringify(root)}, "--ndjson","a.md","b.md"]);
  `;
    const driver = join(root, "driver.mjs");
    writeFileSync(driver, program);
    const child = spawnSync(process.execPath, [driver], {
      encoding: "buffer",
      timeout: 20000,
      windowsHide: true,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 2, child.stdout + child.stderr);
    const events = readEvents(child);
    const failure = events.at(-1);
    assert.equal(failure.type, "write-failure");
    assert.equal(failure.code, "CANCELLED");
    assert.deepEqual(paths(events, "written"), ["a.md"]);
    assert.equal(failure.pendingPathCount, "1");
    assert.deepEqual(paths(events, "candidate"), ["a.md", "b.md"]);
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
  const result = await analyzeOperation({ root, mode: "format" }, null, {
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "CONFIG_CHANGED");
  assert.deepEqual(result.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  assert.ok(!readdirSync(root).some((name) => name.endsWith(".tmp")));
});

for (const interruptAt of [1, 2, null])
  test(
    "CLI scope rechecks named peers at publication " +
      (interruptAt ?? "without changes"),
    async (t) => {
      const root = consumer(t, {
        "a.md": "_a_\n",
        "b.md": "_b_\n",
        "clean.md": "Plain.\n",
      });
      fixtureGit(root, "init", "-q");
      const files = ["a.md", "b.md", "clean.md"];
      const sync = fs.fsyncSync;
      let staged = 0;
      t.mock.method(fs, "fsyncSync", (fd) => {
        sync(fd);
        staged++;
        writeFileSync(join(root, "unrelated.md"), "_other_\n");
        if (staged === interruptAt)
          writeFileSync(join(root, ".gitignore"), "clean.md\n");
      });
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const result = await analyzeOperation(
        { root, mode: "format", files },
        null,
        {
          cliScope: bindCliScope(root, "format", files),
          peers: [],
        },
      );
      assert.equal(
        result.exitCode,
        interruptAt ? 2 : 0,
        JSON.stringify(result.errors),
      );
      assert.equal(staged, interruptAt ?? 2);
      if (interruptAt)
        assert.match(
          result.errors[0].message,
          /membership changed: clean\.md/u,
        );
      const written = files.slice(0, interruptAt ? interruptAt - 1 : 2);
      assert.deepEqual(result.writtenPaths, written);
      for (const name of ["a", "b"]) {
        const path = name + ".md";
        assert.equal(
          readFileSync(join(root, path), "utf8"),
          written.includes(path) ? `*${name}*\n` : `_${name}_\n`,
        );
      }
      assert.equal(readFileSync(join(root, "clean.md"), "utf8"), "Plain.\n");
      assert.ok(!readdirSync(root).some((name) => name.endsWith(".tmp")));
    },
  );

for (const mutation of [
  "disappearance",
  "membership",
  "other temporary",
  "none",
])
  test(
    "CLI scope rechecks full inventory at publication with " + mutation,
    async (t) => {
      const root = consumer(
        t,
        { "a.md": "_a_\n", "b.md": "Plain.\n" },
        { include: ["**/*.md", "**/*.tmp"] },
      );
      fixtureGit(root, "init", "-q");
      fixtureGit(root, "add", "--", "b.md");
      const sync = fs.fsyncSync;
      let staged = false;
      t.mock.method(fs, "fsyncSync", (fd) => {
        sync(fd);
        staged = true;
        if (mutation === "disappearance") fs.unlinkSync(join(root, "b.md"));
        if (mutation === "membership")
          fixtureGit(root, "rm", "--cached", "--", "b.md");
        if (mutation === "other temporary")
          writeFileSync(join(root, ".markdown-quality-other.tmp"), "Plain.\n");
      });
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const result = await analyzeOperation({ root, mode: "format" }, null, {
        cliScope: bindCliScope(root, "format"),
        peers: [],
        signal: new AbortController().signal,
      });
      assert.equal(staged, true);
      assert.equal(
        result.exitCode,
        mutation === "none" ? 0 : 2,
        JSON.stringify(result.errors),
      );
      assert.deepEqual(
        result.writtenPaths,
        mutation === "none" ? ["a.md"] : [],
      );
      assert.equal(
        readFileSync(join(root, "a.md"), "utf8"),
        mutation === "none" ? "*a*\n" : "_a_\n",
      );
    },
  );

test("CLI scope refuses a new checkout before reopening or staging the next target", async (t) => {
  const files = ["a.md", "nested/b.md"];
  const root = consumer(t, { "a.md": "_a_\n", "nested/b.md": "_b_\n" });
  const rename = fs.renameSync,
    open = fs.openSync;
  let changed = false;
  const accesses = [];
  t.mock.method(fs, "renameSync", (from, to) => {
    rename(from, to);
    if (to === join(root, "a.md"))
      setImmediate(() => {
        writeFileSync(join(root, "nested/.git"), "gitdir: other\n");
        changed = true;
      });
  });
  t.mock.method(fs, "openSync", (path, ...args) => {
    if (
      changed &&
      typeof path === "string" &&
      path.startsWith(join(root, "nested"))
    )
      accesses.push(path);
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const result = await analyzeOperation({ root, mode: "format", files }, null, {
    cliScope: bindCliScope(root, "format", files),
    peers: [],
    signal: new AbortController().signal,
  });
  assert.equal(changed, true);
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.writtenPaths, ["a.md"]);
  assert.deepEqual(accesses, []);
});

for (const changed of [".markdown-quality.json", "override.json", "python.txt"])
  test(
    "CLI scope keeps the committed prefix when an active input changes: " +
      changed,
    (t) => {
      const root = consumer(t, {
        "a.md": "_a_\n",
        "b.md": "_b_\n",
        "override.json": "{}",
        ".node-version": process.versions.node,
        "python.txt": "3.15",
        ".markdown-quality-execution.json": JSON.stringify({
          schemaVersion: 4,
          runtimes: {
            node: { file: ".node-version" },
            python: { file: "python.txt" },
          },
        }),
      });
      const cli = new URL("../src/cli.js", import.meta.url).href;
      const driver = join(root, "driver.mjs");
      writeFileSync(
        driver,
        `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if(to.endsWith("a.md")) setImmediate(()=>fs.appendFileSync(${JSON.stringify(join(root, changed))}," "));
      };
      syncBuiltinESMExports();
      const { main } = await import(${JSON.stringify(cli)});
      await main(["format","--config","override.json","--write","--ndjson","a.md","b.md"]);
    `,
      );
      const child = spawnSync(process.execPath, [driver], {
        cwd: root,
        windowsHide: true,
        encoding: "buffer",
        timeout: 20000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 2, child.stdout + child.stderr);
      const events = readEvents(child);
      assert.deepEqual(paths(events, "written"), ["a.md"]);
      assert.equal(
        events.at(-1).code,
        changed === "python.txt" ? "PROFILE_CHANGED" : "CONFIG_CHANGED",
      );
      assert.equal(readFileSync(join(root, "b.md"), "utf8"), "_b_\n");
      assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*a*\n");
    },
  );

for (const [mutation, at] of [
  ["excluded incoming", 1],
  ["excluded incoming", 2],
  ["tracked stage", 2],
  ["dependency", 2],
  ["confirmed output", 2],
  ["clean member", 2],
  ["cleanup failure", 2],
  ["none", 2],
])
  test(
    "normalization rechecks the graph at rename " + at + " with " + mutation,
    async (t) => {
      const files = ["a.md", "b.md", "clean.md"];
      const original = "# Cafe\u0301\n";
      const root = consumer(
        t,
        {
          "a.md": original,
          "b.md": "[See](a.md#cafe%CC%81)\n",
          "clean.md": "Plain.\n",
          "excluded.md": "Other.\n",
        },
        { include: ["**/*.md", "**/*.tmp"], exclude: ["excluded*"] },
      );
      fixtureGit(root, "init", "-q");
      fixtureGit(root, "add", "--", "excluded.md");
      const sync = fs.fsyncSync;
      let staged = 0,
        cleanupAttempted = false;
      t.mock.method(fs, "fsyncSync", (fd) => {
        sync(fd);
        if (++staged !== at) return;
        if (mutation === "excluded incoming" || mutation === "cleanup failure")
          writeFileSync(
            join(root, "excluded-new.md"),
            "[See](a.md#cafe%CC%81)\n",
          );
        if (mutation === "tracked stage")
          fixtureGit(root, "update-index", "--chmod=+x", "excluded.md");
        if (mutation === "dependency")
          writeFileSync(join(root, "excluded.md"), "Changed.\n");
        if (mutation === "confirmed output")
          writeFileSync(join(root, "a.md"), "Changed.\n");
        if (mutation === "clean member")
          writeFileSync(join(root, "clean.md"), "Changed.\n");
      });
      if (mutation === "cleanup failure")
        t.mock.method(fs, "unlinkSync", () => {
          cleanupAttempted = true;
          throw new Error("Injected cleanup failure");
        });
      syncBuiltinESMExports();
      try {
        const result = await analyzeOperation(
          { root, mode: "normalize", files, updateLinks: true },
          null,
          {
            cliScope: bindCliScope(root, "normalize", files),
            peers: [],
          },
        );
        const success = mutation === "none";
        assert.equal(
          result.exitCode,
          success ? 0 : 2,
          JSON.stringify(result.errors),
        );
        assert.equal(staged, at);
        assert.deepEqual(
          result.writtenPaths,
          files.slice(0, success ? 2 : at - 1),
        );
        assert.equal(
          readFileSync(join(root, "a.md"), "utf8"),
          mutation === "confirmed output"
            ? "Changed.\n"
            : at === 1
              ? original
              : "# Caf\u00e9\n",
        );
        assert.equal(
          readFileSync(join(root, "b.md"), "utf8"),
          success ? "[See](a.md#caf%C3%A9)\n" : "[See](a.md#cafe%CC%81)\n",
        );
        assert.equal(
          readFileSync(join(root, "clean.md"), "utf8"),
          mutation === "clean member" ? "Changed.\n" : "Plain.\n",
        );
        assert.equal(cleanupAttempted, mutation === "cleanup failure");
        assert.equal(
          readdirSync(root).filter((name) => name.endsWith(".tmp")).length,
          cleanupAttempted ? 1 : 0,
        );
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    },
  );
