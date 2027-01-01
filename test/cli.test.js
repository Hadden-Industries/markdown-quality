// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records, paths } from "./cli-events.js";
import { createHash } from "node:crypto";
import { validateCliOutcome } from "../src/result-validation.js";
import { fixtureGit } from "./fixture-git.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs, { linkSync, unlinkSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import childProcess, { spawnSync } from "node:child_process";
import Ajv from "ajv";
import { Worker } from "node:worker_threads";
import { bindCliScope, cliOutcome } from "../src/cli-scope.js";
import { analyzeOperation } from "../src/operation.js";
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
    ["--all", "--preflight=repository"],
    ["a.md", "--preflight=selected"],
    ["a.md", "--preflight=repository", "--preflight", "repository"],
    ["--quiet=false", "a.md"],
    ["--root", "--all", "a.md"],
    ["--root", "--ndjson", "a.md"],
    ["--config=--all"],
  ])
    assert.match(exercise(["format", "--write", ...tail], 2), /^CLI_INPUT:/u);
});

test("failure reports and usage retain the verb after leading options", (t) => {
  const cwd = consumer(t, {});
  function reject(...args) {
    const child = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: args.includes("--ndjson") ? null : "utf8",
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
    const child = reject("--ndjson", ...args);
    assert.equal(child.stderr.length, 0);
    assert.equal(readEvents(child).at(-1).operation, operation);
  }
  assert.match(
    reject("--write", "format", "--all", "a.md").stderr,
    /^Usage: markdown-quality format /mu,
  );
});

test("empty or retired CLI selections fail without rewriting a peer", (t) => {
  const source = "Alpha. Beta.\n";
  const root = consumer(t, { "peer.md": source });
  for (const args of [
    ["check", "peer.md"],
    ["inspect", "peer.md"],
    ["normalize", "--stdin", "--stdin-filepath", "peer.md"],
    ["format", "--stdin-request"],
  ])
    assert.match(
      scopeCommand(root, [...args, "--preflight=repository"], 2),
      /^CLI_INPUT:/u,
    );
  for (const command of ["check", "format", "normalize"]) {
    const modes = command === "check" ? [[]] : [["--write"], ["--dry-run"]];
    for (const mode of modes)
      for (const selection of [["--"], ["--files-json", "[]"]]) {
        const child = spawnSync(
          process.execPath,
          [cli, command, "--root", root, "--ndjson", ...mode, ...selection],
          { encoding: "buffer", timeout: 30_000, windowsHide: true },
        );
        assert.equal(child.error, undefined);
        assert.equal(child.status, 2, child.stdout + child.stderr);
        const events = readEvents(child);
        assert.equal(events.at(-1).code, "CLI_INPUT");
        assert.deepEqual(paths(events, "source"), []);
        assert.deepEqual(paths(events, "written"), []);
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
      [cli, command, "--root", root, "--ndjson", ...modes, "--", "bad.md"],
      { encoding: "buffer", timeout: 30_000, windowsHide: true },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.status, 1, child.stdout + child.stderr);
    const events = readEvents(child);
    assert.equal(
      events.at(-1).code,
      command === "check" ? null : "REPAIR_REFUSED",
    );
    assert.equal(events.at(-1).qualityPassed, false);
    assert.ok(
      records(events, "diagnostic").some(
        (finding) => finding.severity === "error",
      ),
    );
    assert.deepEqual(paths(events, "written"), []);
    assert.equal(readFileSync(join(root, "bad.md"), "utf8"), source);
  }
});
test("CLI concurrency reaches real analysis and rejects counts below one before writes", (t) => {
  const root = consumer(t, { "a.md": "Alpha.\n", "b.md": "Beta.\n" });
  const result = spawnSync(
    process.execPath,
    [
      cli,
      "check",
      "a.md",
      "b.md",
      "--root",
      root,
      "--concurrency",
      "2",
      "--ndjson",
    ],
    { encoding: "buffer", timeout: 30_000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const checked = readEvents(result, {
    operation: "check",
    files: ["a.md", "b.md"],
  });
  assert.equal(checked.at(-1).type, "selection-terminal");
  assert.deepEqual(
    records(checked, "source").map(({ path, analysisStatus }) => [
      path,
      analysisStatus,
    ]),
    [
      ["a.md", "completed"],
      ["b.md", "completed"],
    ],
  );
  assert.deepEqual(records(checked, "candidate"), []);
  assert.deepEqual(records(checked, "written"), []);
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
      "--ndjson",
    ],
    { encoding: "buffer", timeout: 30_000 },
  );
  assert.equal(invalid.status, 2, invalid.stdout + invalid.stderr);
  const rejected = readEvents(invalid);
  assert.equal(rejected.at(-1).code, "CLI_INPUT");
  assert.deepEqual(paths(rejected, "written"), []);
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
      [cli, args[0], "--root", root, "--ndjson", ...args.slice(1)],
      { encoding: "buffer", timeout: 30_000 },
    );
    assert.equal(result.status, status, result.stdout + result.stderr);
    const events = readEvents(result);
    if (status !== 2)
      assert.deepEqual(paths(events, "source"), [
        status ? "a.md" : "space [é].md",
      ]);
    else assert.equal(events.at(-1).type, "failure");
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
    fixtureGit(root, "init", "-q");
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
      [cli, "check", "--root", root, "--ndjson"],
      { encoding: "buffer", timeout: 30_000 },
    );
    assert.equal(json.status, 1, json.stdout + json.stderr);
    assert.equal(records(readEvents(json), "diagnostic")[0].path, file);
  },
);

function scopeCommand(cwd, args, expected, extra = {}) {
  const child = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
      ),
      ...extra,
    },
    timeout: 30000,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, expected, args.join(" ") + " " + child.stderr);
  return child.stderr;
}
test("CLI policy failures retain admitted scope and repair flags", (t) => {
  const root = consumer(t, { "a.md": "_text_\n" });
  fixtureGit(root, "init", "-q");
  for (const [args, expected] of [
    [
      ["normalize", "--dry-run", "--update-links", "a.md"],
      ["selected-files", true, true, false],
    ],
    [
      ["format", "--write", "a.md"],
      ["selected-files", false, false, false],
    ],
    [
      ["check", "--strict", "a.md"],
      ["selected-files", false, false, true],
    ],
    [
      ["format", "--dry-run", "--all"],
      ["repository", true, false, false],
    ],
  ]) {
    const child = spawnSync(
      process.execPath,
      [cli, ...args, "--config", "missing.json", "--ndjson"],
      {
        cwd: root,
        encoding: "buffer",
        timeout: 30000,
        windowsHide: true,
      },
    );
    assert.equal(child.status, 2, child.stderr);
    const events = readEvents(child);
    const report = events.at(-1);
    assert.equal(report.code, "MISSING_CONFIG");
    assert.equal(report.operation, args[0]);
    assert.deepEqual(
      [
        report.operationScope.kind,
        report.dryRun,
        report.updateLinks,
        report.strict,
      ],
      expected,
    );
    if (args[0] !== "check")
      assert.equal(
        report.operationScope.selectionBasis,
        args.includes("--all") ? "all" : "named",
      );
    assert.deepEqual(paths(events, "written"), []);
  }
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
});

test("CLI Git boundaries preserve trailing whitespace in checkout names", (t) => {
  // Windows strips ordinary trailing spaces, but permits a nonbreaking space.
  for (const suffix of process.platform === "win32"
    ? ["\u00a0"]
    : [" ", "\r", "\n"]) {
    const name = "checkout" + suffix;
    const parent = consumer(t, { [name + "/a.md"]: "Plain.\n" });
    const root = join(parent, name);
    fixtureGit(root, "init", "-q");
    assert.ok(
      fixtureGit(root, "rev-parse", "--show-toplevel").endsWith(name + "\n"),
    );
    scopeCommand(parent, ["check", "--root", root], 0);
    scopeCommand(parent, ["format", "--dry-run", "--root", root, "a.md"], 0);
  }
});

test("CLI scope keeps named reads independent of repair eligibility", (t) => {
  const root = consumer(
    t,
    {
      "notes.txt": "_read_\n",
      "draft/a.md": "_draft_\n",
      "draft/a.mdx": "Plain.\n",
      "a.md": "_first_\n",
      "node_modules/a.md": "Plain.\n",
      "UP.MD": "_up_\n",
      LICENSE: "_legal_\n",
      "wide.json": JSON.stringify({
        include: ["LICENSE", "**/*.MD", "**/*.md"],
        exclude: [],
      }),
      "narrow.json": JSON.stringify({ include: ["**/*.md"] }),
    },
    { include: ["**/*"], exclude: ["draft/**"] },
  );
  for (const name of ["notes.txt", "draft/a.md"]) {
    scopeCommand(root, ["check", name], 1);
    scopeCommand(root, ["inspect", name], 0);
  }
  for (const name of ["draft/a.mdx", "node_modules/a.md", "draft", "A.md"])
    scopeCommand(root, ["check", name], 2);
  for (const [verb, mode] of [
    ["format", "--write"],
    ["normalize", "--dry-run"],
  ]) {
    for (const name of ["notes.txt", "draft/a.md", "LICENSE", "UP.MD"])
      scopeCommand(root, [verb, mode, "a.md", name], 2);
    scopeCommand(root, [verb, mode, "--config", "wide.json", "LICENSE"], 2);
  }
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_first_\n");
  writeFileSync(
    join(root, ".markdown-quality.json"),
    readFileSync(join(root, "wide.json")),
  );
  scopeCommand(
    root,
    ["format", "--write", "--config", "narrow.json", "LICENSE"],
    2,
  );
  assert.equal(readFileSync(join(root, "LICENSE"), "utf8"), "_legal_\n");
  scopeCommand(
    root,
    ["format", "--write", "--config", "wide.json", "LICENSE", "UP.MD"],
    0,
  );
  assert.equal(readFileSync(join(root, "LICENSE"), "utf8"), "*legal*\n");
  assert.equal(readFileSync(join(root, "UP.MD"), "utf8"), "*up*\n");
});
test("CLI scope uses literal Git membership, rejects nested targets and checks skipped peers", (t) => {
  const root = consumer(
    t,
    {
      "Docs/[A] Guide.MD": "_tracked_\n",
      "skip.md": "_skip_\n",
      "nested/a.md": "_nested_\n",
      ".gitignore": "*.md\n*.MD\n",
    },
    { include: ["**/*.MD", "**/*.md"] },
  );
  const git = (...args) => fixtureGit(root, ...args);
  git("init", "-q");
  const name = "Docs/[A] Guide.MD";
  git("--literal-pathspecs", "add", "-f", "--", name);
  for (const mode of ["--dry-run", "--write"]) {
    scopeCommand(root, ["format", mode, name, "skip.md"], 2);
    scopeCommand(root, ["format", mode, name], 2, { GIT_INDEX_FILE: "other" });
  }
  assert.equal(readFileSync(join(root, name), "utf8"), "_tracked_\n");
  assert.match(
    scopeCommand(root, ["format", "--dry-run", name], 0),
    /changed/u,
  );
  scopeCommand(root, ["format", "--write", name], 0);
  assert.equal(readFileSync(join(root, name), "utf8"), "*tracked*\n");
  assert.match(
    scopeCommand(root, ["format", "--dry-run", "--all"], 1),
    /skip\.md: .*git-ignored/u,
  );
  assert.equal(readFileSync(join(root, "skip.md"), "utf8"), "_skip_\n");
  writeFileSync(join(root, "skip.md"), "Clean.\n");
  writeFileSync(join(root, "nested/a.md"), "Clean.\n");
  writeFileSync(join(root, name), "_again_\n");
  assert.match(
    scopeCommand(root, ["format", "--write", "--all"], 0),
    /skip\.md: .*git-ignored/u,
  );
  assert.equal(readFileSync(join(root, name), "utf8"), "*again*\n");
  unlinkSync(join(root, name));
  assert.match(scopeCommand(root, ["check", "--all"], 2), /MISSING_DOCUMENT/u);
  git("init", "-q", "nested");
  for (const op of [
    ["check"],
    ["format", "--write"],
    ["normalize", "--dry-run"],
  ])
    scopeCommand(root, [...op, "nested/a.md"], 2);
});
for (const mode of ["--dry-run", "--write"]) {
  test("CLI scope preserves ignored U+FEFF peer identity for " + mode, (t) => {
    const ignored = "\uFEFFa.md";
    const files = {
      "0.md": "_first_\n",
      "a.md": "Clean.\n",
      [ignored]: "_peer_\n",
      ".gitignore": "# line\n" + ignored + "\n",
    };
    const root = consumer(t, files);
    fixtureGit(root, "init", "-q");
    assert.equal(
      fixtureGit(
        root,
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
      ),
      ignored + "\0",
    );
    const report = scopeCommand(root, ["format", mode, "--all"], 1);
    assert.match(report, /\uFEFFa\.md: .*git-ignored/u);
    assert.match(report, /0 written/u);
    for (const [name, content] of Object.entries(files))
      assert.equal(readFileSync(join(root, name), "utf8"), content);
  });
}
test("CLI scope admits an untracked U+FEFF name and preserves its canonical peer", (t) => {
  const name = "\uFEFFa.md";
  const root = consumer(t, { [name]: "_text_\n" });
  fixtureGit(root, "init", "-q");
  scopeCommand(root, ["format", "--dry-run", name], 0);
  assert.equal(readFileSync(join(root, name), "utf8"), "_text_\n");
  writeFileSync(join(root, "a.md"), "Clean.\n");
  scopeCommand(root, ["format", "--write", name], 0);
  assert.equal(readFileSync(join(root, name), "utf8"), "*text*\n");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Clean.\n");
});
test("CLI scope rejects ambiguous metadata and verifies the chosen policy", (t) => {
  const root = consumer(
    t,
    {
      "sub/.markdown-quality.json": "{}",
      "sub/a.md": "_text_\n",
      ".git": "invalid\n",
    },
    { exclude: ["sub/**"] },
  );
  const sub = join(root, "sub");
  scopeCommand(sub, ["check", "a.md"], 1);
  scopeCommand(sub, ["format", "--dry-run", "a.md"], 2);
  scopeCommand(root, ["format", "--write", "sub/a.md"], 2);
  scopeCommand(root, ["check"], 2);
  unlinkSync(join(root, ".git"));
  scopeCommand(root, ["format", "--write", "sub/a.md"], 2);
  scopeCommand(sub, ["format", "--write", "a.md"], 0);
  assert.equal(readFileSync(join(sub, "a.md"), "utf8"), "*text*\n");
});

test("CLI scope rechecks membership after analysis and rejects forged scope", async (t) => {
  const root = consumer(t, { "a.md": "_text_\n" });
  fixtureGit(root, "init", "-q");
  const files = ["a.md"],
    request = { root, mode: "format", files };
  const cliScope = bindCliScope(root, "format", files);
  const forged = await analyzeOperation(request, null, {
    cliScope: { ...cliScope, marker: null },
    peers: [],
  });
  assert.equal(forged.exitCode, 2);
  assert.deepEqual(forged.documentResults, []);
  assert.equal(
    (await runQuality({ ...request, cliScope })).errors[0].code,
    "INVALID_OPTION",
  );
  const terminate = Worker.prototype.terminate;
  t.mock.method(Worker.prototype, "terminate", function () {
    writeFileSync(join(root, ".gitignore"), "a.md\n");
    return terminate.call(this);
  });
  const stale = await analyzeOperation(request, null, { cliScope, peers: [] });
  assert.equal(stale.exitCode, 2, JSON.stringify(stale.errors));
  assert.match(stale.errors[0].message, /membership changed/u);
  assert.deepEqual(stale.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
});
test("CLI scope distinguishes hard-linked checks, bare repositories and competing index names", (t) => {
  const root = consumer(t, {
    "a.md": "Plain.\n",
    "b.md": "_text_\n",
    HEAD: "ref: refs/heads/main\n",
    "objects/.keep": "",
  });
  scopeCommand(root, ["format", "--write", "b.md"], 2);
  unlinkSync(join(root, "HEAD"));
  linkSync(join(root, "a.md"), join(root, "linked.md"));
  scopeCommand(root, ["check", "linked.md"], 0);
  scopeCommand(root, ["format", "--dry-run", "linked.md"], 2);
  const git = (...args) => fixtureGit(root, ...args);
  git("init", "-q");
  const oid = git("hash-object", "-w", "b.md").trim();
  git("update-index", "--add", "--cacheinfo", "100644," + oid + ",B.md");
  scopeCommand(root, ["format", "--write", "b.md"], 2);
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), "_text_\n");
});

test(
  "CLI scope preserves tabs in tracked and untracked Git pathnames",
  { skip: process.platform === "win32" },
  (t) => {
    const tracked = "tracked\tv2.md";
    const untracked = "notes\tv2.md";
    const resemblesStage = "100644 " + "a".repeat(40) + " 0\tv2.md";
    const names = [tracked, untracked, resemblesStage, "v2.md"];
    const root = consumer(
      t,
      Object.fromEntries(names.map((name) => [name, "_text_\n"])),
    );
    fixtureGit(root, "init", "-q");
    fixtureGit(root, "add", "--", tracked);
    for (const name of names)
      assert.equal(
        fixtureGit(
          root,
          "ls-files",
          "-z",
          name === tracked ? "--cached" : "--others",
          "--",
          name,
        ),
        name + "\0",
      );
    scopeCommand(root, ["format", "--dry-run", "--all"], 0);
    scopeCommand(root, ["format", "--write", "--all"], 0);
    for (const name of names)
      assert.equal(readFileSync(join(root, name), "utf8"), "*text*\n");
  },
);

test("CLI scope refuses a stage-shaped untracked name instead of its suffix", async (t) => {
  const root = consumer(t, { "a.md": "_text_\n" });
  fixtureGit(root, "init", "-q");
  const launch = childProcess.spawnSync;
  const unexpected = "100644 " + "a".repeat(40) + " 0\ta.md";
  t.mock.method(childProcess, "spawnSync", (exe, args, options) => {
    const child = launch(exe, args, options);
    if (args.includes("--others") && !args.includes("--ignored")) {
      assert.equal(child.stdout.toString(), "a.md\0");
      child.stdout = Buffer.from(unexpected + "\0");
    }
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const files = ["a.md"];
  const result = await analyzeOperation({ root, mode: "format", files }, null, {
    cliScope: bindCliScope(root, "format", files),
    peers: [],
  });
  assert.equal(result.exitCode, 2, JSON.stringify(result.errors));
  assert.equal(result.errors[0].code, "UNSAFE_SELECTION");
  assert.ok(result.errors[0].message.includes(unexpected));
  assert.deepEqual(result.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
});

test("CLI scope keeps full root obligations while intersecting bulk repair permissions", (t) => {
  const root = consumer(
    t,
    {
      "top.md": "_top_\n",
      "docs/a.md": "_docs_\n",
      "vendor/x.md": "_vendor_\n",
      "wide.json": JSON.stringify({ include: ["**/*.md"], exclude: [] }),
      "narrow.json": JSON.stringify({ include: ["other/*.md"] }),
    },
    { include: ["docs/**/*.md"], exclude: ["vendor/**"] },
  );
  fixtureGit(root, "init", "-q");
  fixtureGit(root, "add", "--", "docs/a.md");
  scopeCommand(root, ["check", "--config", "narrow.json"], 1);
  scopeCommand(
    root,
    ["format", "--write", "--all", "--config", "narrow.json"],
    1,
  );
  assert.equal(readFileSync(join(root, "docs/a.md"), "utf8"), "_docs_\n");
  scopeCommand(
    root,
    ["format", "--write", "--all", "--config", "wide.json"],
    1,
  );
  assert.equal(readFileSync(join(root, "top.md"), "utf8"), "_top_\n");
  scopeCommand(root, ["format", "--write", "top.md"], 0);
  scopeCommand(
    root,
    ["format", "--write", "--all", "--config", "wide.json"],
    0,
  );
  assert.equal(readFileSync(join(root, "docs/a.md"), "utf8"), "*docs*\n");
  assert.equal(readFileSync(join(root, "vendor/x.md"), "utf8"), "_vendor_\n");
});

test("CLI scope rejects stale full discovery but does not widen named repair", async (t) => {
  const root = consumer(t, { "a.md": "_text_\n" });
  fixtureGit(root, "init", "-q");
  const terminate = Worker.prototype.terminate;
  t.mock.method(Worker.prototype, "terminate", function () {
    writeFileSync(join(root, "appeared.md"), "_peer_\n");
    return terminate.call(this);
  });
  const full = await analyzeOperation({ root, mode: "format" }, null, {
    cliScope: bindCliScope(root, "format"),
    peers: [],
  });
  assert.equal(full.exitCode, 2);
  assert.deepEqual(full.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
  scopeCommand(root, ["format", "--write", "a.md"], 0);
  assert.equal(readFileSync(join(root, "appeared.md"), "utf8"), "_peer_\n");
});

test("CLI scope validates canonical names independently of platform sorting", (t) => {
  const root = consumer(t, { "docs/a.md": "_a_\n", "docs2.md": "_b_\n" });
  for (const mode of ["--dry-run", "--write"])
    scopeCommand(root, ["format", mode, "docs/a.md", "docs2.md"], 0);
  assert.equal(readFileSync(join(root, "docs/a.md"), "utf8"), "*a*\n");
  assert.equal(readFileSync(join(root, "docs2.md"), "utf8"), "*b*\n");
});

test("CLI scope rejects competing selected spellings before any replacement", (t) => {
  const root = consumer(t, {
    "0.md": "_first_\n",
    "a.md": "_a_\n",
    "A.md": "_b_\n",
  });
  fixtureGit(root, "init", "-q");
  // On folding volumes, exercise the same competing operands against one
  // physical entry. On case-sensitive volumes both entries are tracked.
  fixtureGit(root, "add", "--", ".");
  for (const mode of ["--dry-run", "--write"])
    assert.match(
      scopeCommand(root, ["format", mode, "0.md", "a.md", "A.md"], 2),
      /Competing Git path spellings/u,
    );
  assert.equal(readFileSync(join(root, "0.md"), "utf8"), "_first_\n");
});

test("CLI scope rejects warnings from successful Git membership reads", (t) => {
  const root = consumer(t, { "a.md": "_a_\n" });
  fixtureGit(root, "init", "-q");
  // Produce a real warning without relying on permissions or its localized text.
  const home = consumer(t, {
    "git/config": "[core]\nfsync = unknown-component\n",
  });
  const locations = { HOME: home, XDG_CONFIG_HOME: home };
  const probe = spawnSync(
    "git",
    ["ls-files", "--others", "--ignored", "--exclude-standard", "--", "a.md"],
    {
      cwd: root,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
        ),
        ...locations,
      },
      windowsHide: true,
    },
  );
  assert.equal(probe.status, 0);
  assert.equal(probe.stdout.length, 0);
  assert.ok(probe.stderr.length > 0);
  for (const mode of ["--dry-run", "--write"])
    assert.match(
      scopeCommand(root, ["format", mode, "a.md"], 2, locations),
      /INVENTORY_FAILED/u,
    );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_a_\n");
});

test("CLI scope refuses operational roots before reading profiles", (t) => {
  const root = consumer(t, {
    "node_modules/.markdown-quality-execution.json": "invalid",
    "node_modules/a.md": "Plain.\n",
  });
  for (const args of [["inspect-profile"], ["check", "a.md"]])
    assert.match(
      scopeCommand(join(root, "node_modules"), args, 2),
      /UNSAFE_SELECTION.*operational/u,
    );
});

test("CLI bounds mixed operational roots before profiles and named paths during selection", (t) => {
  const root = consumer(t, {
    ".Hi/.markdown-quality-execution.json": "invalid",
    ".Hi/a.md": "Plain.\n",
    "outside.md": "Plain.\n",
  });
  const limit = ["--max-enumerated-entries", "2"];
  assert.match(
    scopeCommand(join(root, ".Hi"), ["inspect-profile", ...limit], 2),
    /SELECTION_LIMIT/u,
  );
  assert.match(
    scopeCommand(root, ["check", ...limit, ".Hi/a.md"], 2),
    /SELECTION_LIMIT/u,
  );
  scopeCommand(root, ["check", ...limit, "outside.md"], 0);
});

test("CLI scope rejects operational roots and protected ancestors", (t) => {
  const root = consumer(t, {
    "node_modules/dependency/a.md": "_a_\n",
    ".hi/nested/repo/a.md": "_a_\n",
    "node_modules-other/a.md": "_a_\n",
  });
  const protectedRoot = join(root, "node_modules");
  const nested = join(root, ".hi/nested/repo");
  fixtureGit(nested, "init", "-q");
  scopeCommand(protectedRoot, ["format", "--write", "dependency/a.md"], 2);
  scopeCommand(root, ["check", "--root", nested, "a.md"], 2);
  scopeCommand(root, ["format", "--write", "--root", nested, "--all"], 2);
  assert.equal(
    readFileSync(join(protectedRoot, "dependency/a.md"), "utf8"),
    "_a_\n",
  );
  assert.equal(readFileSync(join(nested, "a.md"), "utf8"), "_a_\n");
  const ordinary = join(root, "node_modules-other");
  scopeCommand(
    protectedRoot,
    ["format", "--write", "--root", ordinary, "a.md"],
    0,
  );
  assert.equal(readFileSync(join(ordinary, "a.md"), "utf8"), "*a*\n");
});

test("CLI scope preserves standard Git exclusions across preview and write", (t) => {
  const root = consumer(t, { "a.md": "_a_\n" });
  const xdg = consumer(t, { "git/ignore": "a.md\n" });
  fixtureGit(root, "init", "-q");
  for (const mode of ["--dry-run", "--write"])
    assert.match(
      scopeCommand(root, ["format", mode, "a.md"], 2, {
        XDG_CONFIG_HOME: xdg,
        HOME: xdg,
      }),
      /git-ignored/u,
    );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_a_\n");
});

test("CLI scope preserves root NFC exemptions under an override", (t) => {
  const root = consumer(
    t,
    { "a.md": "Cafe\u0301.\n", "override.json": "{}" },
    { lint: { "quality/non-nfc-prose": "off" } },
  );
  for (const mode of ["--dry-run", "--write"])
    assert.match(
      scopeCommand(
        root,
        ["normalize", mode, "--config", "override.json", "a.md"],
        1,
      ),
      /NFC_RULE_DISABLED/u,
    );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Cafe\u0301.\n");
});

for (const role of ["policy", "repair target", "backlink dependency"])
  test(
    "CLI scope rejects distinct paths to one single-link " + role,
    async (t) => {
      const policy = role === "policy",
        reverse = role === "backlink dependency";
      const bytes = policy ? "{}" : reverse ? "# Cafe\u0301\n" : "_text_\n";
      const source = "other/settings.md",
        alias = "docs/settings.md";
      const root = consumer(t, { [source]: bytes, "docs/a.md": "_peer_\n" });
      const first = join(root, source),
        second = join(root, alias);
      linkSync(first, second);
      assert.notEqual(
        fs.realpathSync.native(first),
        fs.realpathSync.native(second),
      );
      const { ino } = fs.lstatSync(first, { bigint: true });
      assert.equal(fs.lstatSync(second, { bigint: true }).ino, ino);
      // Model two bind-mounted directory paths without mounting anything.
      // Keep real path and handle identities, changing only the link count.
      for (const key of ["lstatSync", "fstatSync"]) {
        const observe = fs[key];
        t.mock.method(fs, key, (...args) => {
          const stat = observe(...args);
          if (stat && (stat.ino === ino || stat.ino === Number(ino)))
            stat.nlink = typeof stat.nlink === "bigint" ? 1n : 1;
          return stat;
        });
      }
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const files = policy
        ? ["docs/a.md", alias]
        : reverse
          ? [source]
          : [source, alias];
      const request = {
        root,
        mode: reverse ? "normalize" : "format",
        updateLinks: reverse,
        files,
        ...(policy ? { config: source } : {}),
      };
      const result = await analyzeOperation(request, null, {
        cliScope: bindCliScope(root, request.mode, files),
        peers: [],
      });
      assert.equal(result.exitCode, 2, JSON.stringify(result.errors));
      assert.equal(result.errors[0].code, "UNSAFE_SELECTION");
      assert.match(
        result.errors[0].message,
        policy ? /policy-protected/u : /same file/u,
      );
      assert.deepEqual(result.writtenPaths, []);
      assert.equal(readFileSync(first, "utf8"), bytes);
      assert.equal(readFileSync(second, "utf8"), bytes);
      assert.equal(readFileSync(join(root, "docs/a.md"), "utf8"), "_peer_\n");
    },
  );

test("CLI scope recognizes policy files through physical aliases", (t) => {
  const root = consumer(t, { "Policy.md": "{}" });
  for (const mode of ["--dry-run", "--write"])
    scopeCommand(
      root,
      ["format", mode, "--config", "policy.md", "Policy.md"],
      2,
    );
  assert.equal(readFileSync(join(root, "Policy.md"), "utf8"), "{}");
});

test("CLI scope stops forward links at nested checkouts", (t) => {
  const root = consumer(
    t,
    {
      "draft.md": "[Section](nested/a.md#section)\n",
      "nested/a.md": "# Section\n",
    },
    { exclude: ["draft.md"] },
  );
  fixtureGit(root, "init", "-q", "nested");
  assert.match(
    scopeCommand(root, ["check", "draft.md"], 2),
    /UNSAFE_SELECTION/u,
  );
});

test("CLI scope checks fragments using both policies in workers", (t) => {
  const root = consumer(
    t,
    {
      "a.md": "[Terms](LICENSE#missing)\n",
      LICENSE: "# Terms\n",
      "override.json": "{}",
    },
    { include: ["**/*.md", "LICENSE"] },
  );
  fixtureGit(root, "init", "-q");
  for (const files of [["a.md"], ["--all"]])
    assert.match(
      scopeCommand(root, ["check", "--config", "override.json", ...files], 1),
      /unresolved-local-fragment/u,
    );
});

test("CLI scope reports root policy bytes or verified absence alongside the override", async (t) => {
  const root = consumer(t, { "a.md": "Plain.\n", "override.json": "{}" });
  fixtureGit(root, "init", "-q");
  for (const absent of [false, true]) {
    if (absent) unlinkSync(join(root, ".markdown-quality.json"));
    const child = spawnSync(
      process.execPath,
      [cli, "inspect", "--all", "--ndjson", "--config", "override.json"],
      {
        cwd: root,
        encoding: "buffer",
        windowsHide: true,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
        ),
      },
    );
    assert.equal(child.status, 0, child.stdout + child.stderr);
    const [opening] = readEvents(child, { operation: "inspect" });
    assert.equal(
      opening.rootPolicy.configurationOrigin.kind,
      absent ? "default-absent" : "file",
    );
    assert.equal(
      opening.rootPolicy.configurationBytesSha256,
      absent
        ? null
        : createHash("sha256")
            .update(readFileSync(join(root, ".markdown-quality.json")))
            .digest("hex"),
    );
    assert.equal(opening.configurationOrigin.path, "override.json");
    assert.equal(
      opening.configurationBytesSha256,
      createHash("sha256").update("{}").digest("hex"),
    );
    const request = { root, mode: "inspect", config: "override.json" };
    const { loadConfiguration } = await import("../src/configuration.js");
    const observed = [
      loadConfiguration(request),
      loadConfiguration({ root }),
    ].map((context) => context.observations[0]);
    // Root identity stays private. Exercise the real transport before forging a snapshot.
    const trusted = {
      cliScope: bindCliScope(root, request.mode),
      peers: [],
      policyObservations: observed,
    };
    const frame = cliOutcome(
      await analyzeOperation(request, null, trusted),
      trusted,
    );
    validateCliOutcome(frame, request, 0, observed);
    assert.equal(frame.result.root, request.root);
    for (const other of [null, consumer(t)]) {
      const forged = structuredClone(frame);
      forged.result.root = other;
      assert.throws(
        () => validateCliOutcome(forged, request, 0, observed),
        /admitted request/u,
      );
    }
    for (const key of absent ? ["result"] : ["result", "rootPolicy"]) {
      const forged = structuredClone(frame);
      forged[key].configurationBytesSha256 = "0".repeat(64);
      assert.throws(
        () => validateCliOutcome(forged, request, 0, observed),
        /policy/iu,
      );
    }
    frame.rootPolicy.configurationBytesSha256 = absent ? "0".repeat(64) : null;
    assert.throws(
      () => validateCliOutcome(frame, request, 0, observed),
      /policy/iu,
    );
  }
});

test("CLI scope checks for a new checkout before opening a link dependency", async (t) => {
  const root = consumer(t, {
    "draft.md": "[Section](nested/a.md#section)\n",
    "nested/a.md": "# Section\n",
  });
  const files = ["draft.md"];
  const terminate = Worker.prototype.terminate;
  t.mock.method(Worker.prototype, "terminate", function () {
    writeFileSync(join(root, "nested/.git"), "gitdir: other\n");
    // A read past the new boundary would now fail UTF-8 decoding.
    writeFileSync(join(root, "nested/a.md"), Buffer.from([255]));
    return terminate.call(this);
  });
  const result = await analyzeOperation({ root, mode: "check", files }, null, {
    cliScope: bindCliScope(root, "check", files),
    peers: [],
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "UNSAFE_SELECTION");
  assert.deepEqual(result.selection.readDependencies, []);
});
test("CLI scope rejects fragment dependencies using an opted-in MDX dialect", (t) => {
  for (const rootOptsIn of [true, false]) {
    const policy = { include: ["**/*.md", "**/*.mdx"] };
    const root = consumer(
      t,
      {
        "a.md": "[Page](page.mdx#heading)\n",
        "page.mdx": "# Heading\n",
        "override.json": JSON.stringify(rootOptsIn ? {} : policy),
      },
      rootOptsIn ? policy : {},
    );
    assert.match(
      scopeCommand(root, ["check", "--config", "override.json", "a.md"], 2),
      /UNSUPPORTED_DIALECT/u,
    );
  }
});

test("CLI scope protects every runtime declaration from repair", (t) => {
  const root = consumer(
    t,
    {
      ".node-version": process.versions.node,
      "python.txt": "3.15",
      ".markdown-quality-execution.json": JSON.stringify({
        schemaVersion: 4,
        runtimes: {
          node: { file: ".node-version" },
          python: { file: "python.txt" },
        },
      }),
    },
    { include: [".node-version", "python.txt"] },
  );
  for (const path of [".node-version", "python.txt"])
    for (const mode of ["--dry-run", "--write"])
      assert.match(
        scopeCommand(root, ["format", mode, path], 2),
        /policy-protected/u,
      );
});

test("CLI scope rejects forged policy observations before the writer can act", async (t) => {
  const root = consumer(t, { "a.md": "_a_\n" });
  const files = ["a.md"];
  const request = {
    root,
    mode: "format",
    config: ".markdown-quality.json",
    files,
  };
  const { loadConfiguration } = await import("../src/configuration.js");
  const observed = loadConfiguration(request).observations[0];
  const trusted = {
    cliScope: bindCliScope(root, "format", files),
    peers: [],
    policyObservations: [observed, { ...observed, sha256: "0".repeat(64) }],
  };
  const result = await analyzeOperation(request, null, trusted);
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "CONFIG_CHANGED");
  assert.deepEqual(result.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_a_\n");
  const forged = cliOutcome(result, trusted);
  assert.equal(forged.rootPolicy, null);
  validateCliOutcome(forged, request, 2, trusted.policyObservations);
  assert.throws(
    () =>
      validateCliOutcome(
        {
          ...forged,
          result: { ...result, configurationBytesSha256: "0".repeat(64) },
        },
        request,
        2,
        [observed, observed],
      ),
    /policy/iu,
  );
  forged.rootPolicy = {
    configurationOrigin: {
      kind: "default-absent",
      path: request.config,
      source: null,
    },
    configurationBytesSha256: null,
  };
  assert.throws(
    () => validateCliOutcome(forged, request, 2, [observed, observed]),
    /policy/iu,
  );
});

test("CLI policy admission binds fallback identity and absence", async (t) => {
  const root = consumer(t, { "override.json": "{}" });
  const files = ["a.md"];
  const request = { root, mode: "check", config: "override.json", files };
  const { loadConfiguration } = await import("../src/configuration.js");
  const policy = join(root, ".markdown-quality.json");
  const original = readFileSync(policy);
  const override = loadConfiguration(request).observations[0];
  for (const change of ["removed", "appeared", "replaced"]) {
    const base = loadConfiguration({ root }).observations[0];
    if (change !== "appeared") fs.renameSync(policy, join(root, change));
    if (change !== "removed") writeFileSync(policy, original);
    const trusted = {
      cliScope: bindCliScope(root, "check", files),
      peers: [],
      policyObservations: [override, base],
    };
    const result = await analyzeOperation(request, null, trusted);
    assert.equal(result.errors[0].code, "CONFIG_CHANGED", change);
    assert.equal(trusted.rootPolicy, undefined);
    validateCliOutcome(
      cliOutcome(result, trusted),
      request,
      2,
      trusted.policyObservations,
    );
  }
});

for (const [mode, input, output, drift] of [
  ["format", "_word_\n", "*word*\n", "Cafe\u0301.\n"],
  ["normalize", "Cafe\u0301.\n", "Caf\u00e9.\n", "_word_\n"],
])
  test("repository preflight keeps " + mode + " peers check-only", (t) => {
    const original = "# Topic\n\n" + input;
    const root = consumer(
      t,
      {
        "a.md": original,
        "peer.md": drift,
        "link.md": "[See](a.md#topic)\n",
      },
      { include: ["peer.md", "link.md"] },
    );
    const read = (name) => readFileSync(join(root, name), "utf8");
    scopeCommand(
      root,
      [mode, "--dry-run", "--preflight=repository", "a.md"],
      2,
    );
    fixtureGit(root, "init", "-q");
    fixtureGit(root, "add", "--", "a.md", "link.md");
    for (const [effect, ...flag] of [
      ["--dry-run", "--preflight=repository"],
      ["--write", "--preflight", "repository"],
    ]) {
      const log = scopeCommand(root, [mode, effect, ...flag, "a.md"], 1);
      assert.match(log, /peer\.md:1:/u);
      assert.equal(read("a.md"), original);
      assert.equal(read("peer.md"), drift);
      assert.equal(read("link.md"), "[See](a.md#topic)\n");
    }
    writeFileSync(join(root, "peer.md"), "# Warning.\n");
    scopeCommand(
      root,
      [
        mode,
        "--write",
        "--preflight=repository",
        "--strict",
        "--diagnostic-display-level",
        "error",
        "a.md",
      ],
      1,
    );
    assert.equal(read("a.md"), original);
    for (const effect of ["--dry-run", "--write"]) {
      const log = scopeCommand(
        root,
        [mode, effect, "--preflight=repository", "a.md"],
        0,
      );
      assert.match(log, /a\.md: .*outside .*discovery/u);
      assert.match(log, /3 documents; 0 omitted; 0 dependencies/u);
      assert.equal(
        read("a.md"),
        effect === "--write" ? "# Topic\n\n" + output : original,
      );
      assert.equal(read("peer.md"), "# Warning.\n");
    }
    unlinkSync(join(root, "link.md"));
    assert.match(
      scopeCommand(
        root,
        [mode, "--write", "--preflight=repository", "a.md"],
        2,
      ),
      /MISSING_DOCUMENT/u,
    );
  });

for (const [mode, source, output] of [
  ["format", "_word_\n", "*word*\n"],
  ["normalize", "Cafe\u0301.\n", "Caf\u00e9.\n"],
])
  test("repository repair inventory and named scope for " + mode, (t) => {
    const root = consumer(t);
    fixtureGit(root, "init", "-q");
    const names = ["a.md", "b.md"];
    for (const effect of ["--dry-run", "--write"]) {
      assert.match(
        scopeCommand(root, [mode, effect, "--all"], 0),
        /0 documents;/u,
      );
    }
    for (const path of names) writeFileSync(join(root, path), source);
    const disk = () =>
      names.map((name) => readFileSync(join(root, name), "utf8"));
    writeFileSync(join(root, "bad.md"), "[Broken](missing.md)\n");
    for (const effect of ["--dry-run", "--write"]) {
      assert.match(scopeCommand(root, [mode, effect, "--all"], 1), /bad\.md/u);
      assert.deepEqual(disk(), [source, source]);
      scopeCommand(root, [mode, effect, "a.md"], 0);
      assert.deepEqual(disk(), [
        effect === "--write" ? output : source,
        source,
      ]);
    }
    unlinkSync(join(root, "bad.md"));
    writeFileSync(join(root, "a.md"), source);
    scopeCommand(root, [mode, "--write", "--all"], 0);
    assert.deepEqual(disk(), [output, output]);
  });

test("repository preflight binds check-only roles to the named request", async (t) => {
  const root = consumer(t, {
    "a.md": "_Text_\n",
    "peer.md": "Plain.\n",
    "x.md": "Other.\n",
    ".gitignore": "x.md\n",
  });
  fixtureGit(root, "init", "-q");
  const child = spawnSync(
    process.execPath,
    [cli, "format", "--dry-run", "--ndjson", "--preflight=repository", "a.md"],
    {
      cwd: root,
      windowsHide: true,
      encoding: "buffer",
      timeout: 30000,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
      ),
    },
  );
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const events = readEvents(child, { operation: "format" });
  assert.deepEqual(
    records(events, "source")
      .filter(({ peerReason }) => peerReason !== null)
      .map(({ path, peerReason }) => ({ path, reason: peerReason })),
    [
      { path: "peer.md", reason: "preflight" },
      { path: "x.md", reason: "git-ignored" },
    ],
  );
  const request = { root, files: ["a.md"], mode: "format", dryRun: true };
  const { loadConfiguration } = await import("../src/configuration.js");
  const observations = loadConfiguration(request).observations.filter(
    ({ role }) => role === "configuration",
  );
  const trusted = {
    cliScope: bindCliScope(root, request.mode, request.files, {
      preflight: true,
    }),
    peers: [],
    policyObservations: observations,
  };
  const frame = cliOutcome(
    await analyzeOperation(request, null, trusted),
    trusted,
  );
  assert.equal(frame.result.exitCode, 0, JSON.stringify(frame.result.errors));
  validateCliOutcome(frame, request, 0, observations, true);
  assert.throws(() =>
    validateCliOutcome(frame, request, 0, observations, false),
  );
  assert.throws(() => validateQualityResult(frame.result));
  for (const mutate of [
    (f) => f.peers.pop(),
    (f) => (f.peers[0].path = "a.md"),
    (f) =>
      (f.result.documentResults[1].candidate =
        f.result.documentResults[0].candidate),
    (f) => f.outsideDiscovery.push("x.md"),
    (f) => f.result.selection.readDependencies.push("peer.md"),
    (f) => (f.result.strict = true),
  ]) {
    const forged = structuredClone(frame);
    mutate(forged);
    assert.throws(() =>
      validateCliOutcome(forged, request, 0, observations, true),
    );
  }
  assert.match(
    scopeCommand(
      root,
      ["format", "--write", "--preflight=repository", "a.md", "x.md"],
      2,
    ),
    /git-ignored/u,
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_Text_\n");
});

test("selected repairs leave unrelated bytes unopened and skip reverse traversal without changed anchors", async (t) => {
  const root = consumer(t, { "a.md": "_Cafe\u0301_\n", "peer.md": "_Peer_\n" });
  const directories = [],
    reads = [];
  for (const [key, dest] of [
    ["opendirSync", directories],
    ["openSync", reads],
  ]) {
    const native = fs[key];
    t.mock.method(fs, key, (path, ...args) => {
      if (typeof path === "string" && path.startsWith(root)) dest.push(path);
      return native(path, ...args);
    });
  }
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const files = ["a.md"];
  for (const mode of ["normalize", "format"]) {
    const before = reads.length;
    const reports = [];
    for (const dryRun of [true, false]) {
      const result = await analyzeOperation(
        { root, mode, files, dryRun, updateLinks: mode === "normalize" },
        null,
        { cliScope: bindCliScope(root, mode, files), peers: [] },
      );
      assert.equal(result.exitCode, 0, JSON.stringify(result.errors));
      reports.push(result.documentResults[0].candidate);
    }
    assert.deepEqual(reports[0], reports[1]);
    assert.ok(reads.slice(before).includes(join(root, "a.md")));
    assert.ok(!reads.includes(join(root, "peer.md")));
    assert.deepEqual(directories, []);
  }
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*Caf\u00e9*\n");
});
