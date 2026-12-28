// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import Ajv from "ajv";
import { consumer } from "./helpers.js";
import { runQuality, validateQualityResult } from "../src/quality.js";
import { safePath } from "../src/configuration.js";
import { defaultAnalyzerLimits } from "../src/analyzer-limits.js";
const validate = new Ajv({ strict: true }).compile(
  JSON.parse(
    readFileSync(
      new URL("../schemas/result.schema.json", import.meta.url),
      "utf8",
    ),
  ),
);
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

test("human CLI repairs require scope and change only authorized files", (t) => {
  const root = consumer(t, {
    "a.md": "_text_\n",
    "b.md": "_peer_\n",
    "--write": "Plain.\n",
  });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
  );
  for (const args of [
    ["init", "-q"],
    ["add", "--", "a.md", "b.md", "--write"],
  ]) {
    const git = spawnSync("git", args, {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    assert.equal(git.error, undefined);
    assert.equal(git.status, 0, git.stderr);
  }
  const originals = ["_text_\n", "_peer_\n"];
  const repaired = ["*text*\n", "*peer*\n"];
  const names = ["a.md", "b.md"];
  function exercise(args, status, expected = originals, before = originals) {
    names.forEach((name, index) =>
      writeFileSync(join(root, name), before[index]),
    );
    const child = spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    assert.equal(child.error, undefined);
    assert.deepEqual(
      names.map((name) => readFileSync(join(root, name))),
      expected.map((value) => Buffer.from(value)),
      args.join(" "),
    );
    assert.equal(child.status, status, child.stderr);
    assert.equal(child.stdout, "");
    return child.stderr;
  }
  exercise(["format", "--write"], 2);
  assert.match(
    exercise(["format", "--dry-run", "a.md"], 0),
    /a\.md: changed; 7 -> 7 bytes/u,
  );
  exercise(["format", "--write", "a.md"], 0, [repaired[0], originals[1]]);
  exercise(["format", "--write", "--all"], 0, repaired);
  const badPeer = "```\nbad\n```\n";
  exercise(
    ["format", "--write", "--all"],
    1,
    [originals[0], badPeer],
    [originals[0], badPeer],
  );
  exercise(
    ["--write", "format", "./a.md"],
    0,
    [repaired[0], badPeer],
    [originals[0], badPeer],
  );
  assert.equal(
    exercise(["check", "a.md"], 0, repaired, repaired),
    exercise(["check", "--", "a.md"], 0, repaired, repaired),
  );
  exercise(["check", "--", "--write"], 0);
  assert.equal(
    exercise(["check"], 0, repaired, repaired),
    exercise(["check", "--all"], 0, repaired, repaired),
  );
  writeFileSync(join(root, ".markdown-quality.json"), "invalid");
  assert.doesNotMatch(
    exercise(["format", "--write", "a.md"], 2),
    /^CLI_INPUT:/u,
  );
  for (const tail of [
    [],
    ["--"],
    ["--write", "a.md"],
    ["--all", "a.md"],
    ["--all", "--"],
    ["--quiet=false", "a.md"],
    ["--root", "--all", "a.md"],
    ["--root", "--json", "a.md"],
    ["--config=--all"],
  ])
    assert.match(exercise(["format", "--write", ...tail], 2), /^CLI_INPUT:/u);
});

test("failure reports and usage retain the verb after leading options", (t) => {
  const cwd = consumer(t, {});
  function reject(...args) {
    const child = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 2, child.stdout + child.stderr);
    return child;
  }
  for (const [operation, ...args] of [
    ["check", "check", "--root", "missing"],
    ["format", "--root", "check", "format", "--write", "--all", "a.md"],
    ["normalize", "normalize", "--no-limits"],
    ["unknown", "--", "check"],
  ]) {
    const child = reject("--json", ...args);
    assert.equal(child.stderr, "");
    validateQualityResult(JSON.parse(child.stdout), { operation, exitCode: 2 });
  }
  assert.match(
    reject("--write", "format", "--all", "a.md").stderr,
    /^Usage: markdown-quality format /mu,
  );
});

test("empty or retired CLI selections fail without rewriting a peer", (t) => {
  const source = "Alpha. Beta.\n";
  const root = consumer(t, { "peer.md": source });
  for (const command of ["check", "format", "normalize"]) {
    const modes = command === "check" ? [[]] : [["--write"], ["--dry-run"]];
    for (const mode of modes)
      for (const selection of [["--"], ["--files-json", "[]"]]) {
        const child = spawnSync(
          process.execPath,
          [cli, command, "--root", root, "--json", ...mode, ...selection],
          { encoding: "utf8", timeout: 30_000, windowsHide: true },
        );
        assert.equal(child.error, undefined);
        assert.equal(child.status, 2, child.stdout + child.stderr);
        const report = JSON.parse(child.stdout);
        validateQualityResult(report);
        assert.equal(report.errors[0].code, "CLI_INPUT");
        assert.deepEqual(report.selection.files, []);
        assert.deepEqual(report.documentResults, []);
        assert.deepEqual(report.writtenPaths, []);
        assert.equal(readFileSync(join(root, "peer.md"), "utf8"), source);
      }
  }
});

test("CLI quality refusals keep exit 1 across check, preview and write", (t) => {
  const source = "```\nvalue\n```\n";
  const root = consumer(t, { "bad.md": source });
  for (const [command, modes] of [
    ["check", []],
    ["format", ["--dry-run"]],
    ["format", ["--write"]],
    ["normalize", ["--dry-run"]],
    ["normalize", ["--write"]],
  ]) {
    const child = spawnSync(
      process.execPath,
      [cli, command, "--root", root, "--json", ...modes, "--", "bad.md"],
      { encoding: "utf8", timeout: 30_000, windowsHide: true },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.status, 1, child.stdout + child.stderr);
    const report = JSON.parse(child.stdout);
    validateQualityResult(report, { exitCode: 1 });
    assert.equal(report.errors.length, 0);
    assert.ok(
      report.diagnostics.some((finding) => finding.severity === "error"),
    );
    assert.deepEqual(report.writtenPaths, []);
    assert.equal(readFileSync(join(root, "bad.md"), "utf8"), source);
  }
});
test("CLI concurrency reaches real analysis and rejects counts below one before writes", (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n", "b.md": "Beta.\n" });
  const result = spawnSync(
    process.execPath,
    [cli, "check", "--root", root, "--concurrency", "2", "--json"],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const checked = JSON.parse(result.stdout);
  assert.equal(checked.operationStatus, "completed");
  assert.equal(checked.qualityBasis, "input");
  assert.deepEqual(
    checked.documentResults,
    ["a.md", "b.md"].map((path) => ({
      path,
      analysisStatus: "completed",
      writeStatus: "not-requested",
      candidate: null,
    })),
  );
  const invalid = spawnSync(
    process.execPath,
    [
      cli,
      "format",
      "--write",
      "a.md",
      "--root",
      root,
      "--concurrency",
      "0",
      "--json",
    ],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(invalid.status, 2, invalid.stdout + invalid.stderr);
  const rejected = JSON.parse(invalid.stdout);
  assert.ok(validate(rejected), JSON.stringify(validate.errors));
  assert.equal(rejected.errors[0].code, "CLI_INPUT");
  assert.deepEqual(rejected.writtenPaths, []);
});
test("CLI literal selections preserve boundaries and schema on every exit", (t) => {
  const root = consumer(t, {
    "space [é].md": "Alpha.\n",
    "a.md": "Alpha. Beta.\n",
  });
  for (const [args, status] of [
    [["check", "--files-json", "[]"], 2],
    [["check", "--reconcile-inventory", "git"], 2],
    [["check", "./space [é].md"], 0],
    [["check", "--", "space [é].md"], 0],
    [["check", "a.md", "--"], 2],
    [["check", "--files-json", "null"], 2],
    [["changed"], 2],
    [["check", "--", "a.md"], 1],
  ]) {
    const result = spawnSync(
      process.execPath,
      [cli, args[0], "--root", root, "--json", ...args.slice(1)],
      { encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(result.status, status, result.stdout + result.stderr);
    const value = JSON.parse(result.stdout);
    assert.ok(validate(value), JSON.stringify(validate.errors));
  }
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Alpha. Beta.\n");
});
test("oversized files, outside paths and alternate streams fail before analysis or writes", async (t) => {
  const root = consumer(t, {
    "big.md": Buffer.alloc(defaultAnalyzerLimits.maxDocumentBytes + 1, 97),
    "a.md": "Alpha.\n",
  });
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "DOCUMENT_LIMIT");
  assert.deepEqual(result.writtenPaths, []);
  assert.ok(
    result.documentResults.every((record) => record.writeStatus !== "written"),
  );
  assert.throws(() => safePath(root, "../outside.md"));
  assert.throws(() => safePath(root, join(root, "a.md") + ":stream"));
  const inspect = await runQuality({ root, mode: "inspect", files: ["a.md"] });
  assert.ok(validate(inspect), JSON.stringify(validate.errors));
  assert.equal(inspect.configuration.layout.endOfLine, "lf");
  assert.equal(inspect.qualityStatus, "not-checked");
  assert.deepEqual(inspect.documentResults, [
    {
      path: "a.md",
      analysisStatus: "not-requested",
      writeStatus: "not-requested",
      candidate: null,
    },
  ]);
});
test(
  "Linux filenames cannot inject terminal commands into text diagnostics",
  { skip: process.platform !== "linux" },
  (t) => {
    const file = "\u001b[2J\nnotice.md";
    const root = consumer(t, { [file]: "Alpha. Beta.\n" });
    const text = spawnSync(process.execPath, [cli, "check", "--root", root], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(text.status, 1, text.stdout + text.stderr);
    assert.equal(text.stdout, "");
    assert.ok(!text.stderr.includes("\u001b"));
    assert.ok(text.stderr.includes("\\u001b[2J\\u000anotice.md"));
    const json = spawnSync(
      process.execPath,
      [cli, "check", "--root", root, "--json"],
      { encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(json.status, 1, json.stdout + json.stderr);
    assert.equal(JSON.parse(json.stdout).diagnostics[0].path, file);
  },
);
