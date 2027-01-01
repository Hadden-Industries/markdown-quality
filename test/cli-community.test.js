// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records, paths } from "./cli-events.js";
import test from "node:test";
import { fixtureGit } from "./fixture-git.js";
import assert from "node:assert/strict";
import {
  cpSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  linkSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";
import {
  capturedInputManifest,
  createPublishedCheckReport,
  readPublishedResultSchema,
} from "./published-check-fixture.js";
import { admitCli } from "../src/cli-admission.js";
import {
  runQuality,
  executeQualityRequest,
  processLogicalDocument,
  validateQualityResult,
  compareCheckReports,
} from "../src/quality.js";

import {
  syncPackageVersions,
  checkPackageVersions,
} from "../scripts/project-package-version.js";
import { releaseDocumentationInputs } from "../scripts/release-documentation.js";
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const repository = fileURLToPath(new URL("../", import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function invoke(root, args, input) {
  const child = spawnSync(process.execPath, [cli, ...args, "--root", root], {
    input,
    encoding: args.includes("--ndjson") ? null : "utf8",
    timeout: fixtureCommandTimeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  assert.equal(child.error, undefined, String(child.error));
  return child;
}
for (const [command, options, original, expected] of [
  ["format", [], "_text_\n", "*text*\n"],
  [
    "normalize",
    ["--update-links", "--quiet"],
    "# Cafe\u0301\n",
    "# Caf\u00e9\n",
  ],
])
  test(command + " reserves exact human output before writing", (t) => {
    const root = consumer(t, { "a.md": original });
    const path = join(root, "a.md");
    const args = [command, "--write", ...options, "a.md"];
    const baseline = invoke(root, args);
    assert.equal(baseline.status, 0, baseline.stderr);
    assert.equal(readFileSync(path, "utf8"), expected);
    assert.match(
      baseline.stderr,
      command === "format" ? /1 written/u : /External backlinks/u,
    );
    const bytes = Buffer.byteLength(baseline.stderr);
    for (const limit of [bytes, bytes - 1, 1]) {
      writeFileSync(path, original);
      const child = invoke(root, [
        ...args,
        "--max-tool-output-bytes",
        String(limit),
      ]);
      assert.equal(child.status, limit === bytes ? 0 : 2, child.stderr);
      assert.equal(
        readFileSync(path, "utf8"),
        limit === bytes ? expected : original,
      );
      assert.equal(child.stdout, "");
      assert.ok(Buffer.byteLength(child.stderr) <= limit);
      if (limit === bytes) assert.equal(child.stderr, baseline.stderr);
    }
    if (command === "format") {
      const quiet = invoke(root, [
        ...args,
        "--quiet",
        "--max-tool-output-bytes",
        "1",
      ]);
      assert.equal(quiet.status, 0, quiet.stderr);
      assert.equal(quiet.stderr, "");
      assert.equal(readFileSync(path, "utf8"), expected);
    }
  });
function lightweightConsumer(t) {
  const root = consumer(t, { ".markdown-quality.json": "invalid" });
  mkdirSync(join(root, "src"));
  for (const name of [
    "cli.js",
    "cli-admission.js",
    "event-contract.js",
    "cli-controls.js",
    "analyzer-limits.js",
    "canonical-path.js",
    "cli-streams.js",
    "cli-output-worker.js",
    "execution-defaults.js",
    "execution-deadline.js",
    "qualify-git-cli.js",
  ])
    cpSync(join(repository, "src", name), join(root, "src", name));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ type: "module", version: "3.0.0" }),
  );
  return root;
}
test("lightweight discovery and imports need no operation, policy, native tool or stdin", (t) => {
  const root = lightweightConsumer(t);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^MARKDOWN_QUALITY_(?:TRUSTED|CANDIDATE)_(?:ROOT|COMMIT_ID|SHA)$/iu.test(
          key,
        ),
    ),
  );
  for (const name of ["cli.js", "qualify-git-cli.js"])
    for (const args of [[], ["--help"], ["--version"]]) {
      const child = spawnSync(
        process.execPath,
        [join(root, "src", name), ...args],
        { env, cwd: root, encoding: "utf8", timeout: 5000 },
      );
      assert.equal(child.status, 0, child.stderr);
      assert.match(
        child.stdout,
        args[0] === "--version" ? /^3\.0\.0\n$/u : /Usage:/u,
      );
      assert.equal(child.stderr, "");
    }
  const imported = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(new URL("src/cli.js", new URL("file:///" + root.replaceAll("\\", "/") + "/")).href)});`,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, "");
});
test("discovery finishes with stdin held open", async (t) => {
  const root = consumer(t, { ".markdown-quality.json": "invalid" });
  for (const args of [
    [],
    ["--help"],
    ["-h"],
    ["-v"],
    ["--version"],
    ["format", "-h"],
    ["check", "--help"],
  ]) {
    const result = await streamCli(root, args, { discovery: true });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdoutBytes > 0);
  }
});
test("command help advertises only applicable scopes and effects", () => {
  for (const [command, required, rejected] of [
    [
      "check",
      ["--all", "--stdin", "--reject-hard-linked-document-reads"],
      ["--write", "--preflight", "--transform-controls"],
    ],
    [
      "format",
      [
        "--write",
        "--dry-run",
        "--stdin",
        "--preflight",
        "--transform-controls",
      ],
      ["--update-links", "--allow-hard-linked-document-reads"],
    ],
    [
      "normalize",
      ["--write", "--update-links", "--transform-controls"],
      ["--reject-hard-linked-document-reads"],
    ],
    [
      "inspect",
      ["--config", "--all"],
      ["--stdin", "--contract", "--write", "--transform-controls"],
    ],
    [
      "inspect-profile",
      ["--execution-profile"],
      [
        "--config",
        "--all",
        "--stdin",
        "--write",
        "--quiet",
        "--concurrency",
        "--transform-controls",
        "FILE",
      ],
    ],
  ]) {
    const help = admitCli([command, "--help"]).discovery;
    assert.equal(admitCli([command, "-h"]).discovery, help);
    for (const flag of [...required, "--root", "--ndjson", "--request-id"])
      assert.ok(help.includes(flag), command + " missing " + flag);
    for (const flag of [...rejected, "--json", "--stdin-request"])
      assert.ok(!help.includes(flag), command + " advertised " + flag);
  }
});
test("command admission refuses effect conflicts before root or stdin admission", () => {
  for (const args of [
    ["check", "--json"],
    ["format"],
    ["format", "--write", "--dry-run", "a.md"],
    ["normalize", "--dry-run"],
    ["normalize", "--dry-run", "--"],
    ["check", "--all", "a.md"],
    ["check", "--all", "--all"],
    ["check", "--all", "--"],
    ["check", "--root", "a", "--root", "a"],
    ["check", "--strict", "--strict"],
    ["--", "check", "a.md"],
    ["check", "--root", " "],
    ["check", "--config="],
    ["check", "--config", "--strict"],
    ["check", "--concurrency", "1e2"],
    ["check", "--no-strict"],
    ["inspect-profile", "a.md"],
    [
      "check",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--allow-hard-linked-document-reads",
    ],
    ["check", "--stdin", "--stdin-filepath", "a.md", "b.md"],
    ["check", "a.md", "./a.md"],
    ...[
      "",
      "././a.md",
      "a//b",
      "../a.md",
      "/a.md",
      "C:/a.md",
      "a\n.md",
      "\ud800",
    ].map((path) => ["check", path]),
    ["normalize", "--files-json", "[]"],
    ["check", "--write"],
    ["format", "--stdin", "--root", "."],
    ["format", "--stdin", "--stdin-filepath", "a.md", "--ndjson"],
    ["check", "--stdin-filepath", "a.md"],
    [
      "check",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--stdin-filepath",
      "a.md",
    ],
    ["format", "--stdin-request"],
    ["check", "--files-json", "{}"],
    ["check", "--root", "a", "--root", "b"],
    ["inspect-profile", "--quiet"],
    ["check", "--stdin", "--stdin-filepath", "a.md", "--"],
  ])
    assert.throws(() => admitCli(args), undefined, args.join(" "));
  assert.deepEqual(admitCli(["check", "--", "--write"]).files, ["--write"]);
  assert.deepEqual(
    admitCli([
      "--dry-run",
      "format",
      "./a.md",
      "--strict",
      "--",
      "--files-json",
    ]).files,
    ["a.md", "--files-json"],
  );
  assert.deepEqual(admitCli(["check", "-"]).files, ["-"]);
  assert.equal(
    admitCli(["--config=--strict", "check"]).values.config,
    "--strict",
  );
  assert.equal(admitCli(["check", "--all"]).files, undefined);
  if (process.platform === "win32")
    assert.deepEqual(admitCli(["check", ".\\docs\\a.md"]).files, ["docs/a.md"]);
  else assert.throws(() => admitCli(["check", "docs\\a.md"]));
  assert.match(admitCli(["format", "--help"]).discovery, /--write.*--dry-run/u);
});
test("format preview and write share actual candidate identities and bounded transport", async (t) => {
  const root = consumer(t, {
    "a.md": "_text_\n",
    "peer.md": "```\nbad\n```\n",
  });
  const preview = await executeQualityRequest({
    root,
    mode: "format",
    files: ["a.md"],
    dryRun: true,
  });
  validateQualityResult(preview);
  assert.equal(preview.exitCode, 0, JSON.stringify(preview));
  assert.equal(preview.operationStatus, "previewed");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
  assert.deepEqual(preview.documentResults[0].candidate, {
    inputSha256: hash("_text_\n"),
    inputBytes: 7,
    outputSha256: hash("*text*\n"),
    outputBytes: 7,
    changed: true,
  });
  const applied = await runQuality({ root, mode: "format", files: ["a.md"] });
  assert.equal(applied.exitCode, 0);
  assert.deepEqual(
    applied.documentResults[0].candidate,
    preview.documentResults[0].candidate,
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*text*\n");
  await assert.rejects(
    executeQualityRequest({ root, mode: "format" }),
    /never writes/u,
  );
  const again = await runQuality({
    root,
    mode: "format",
    files: ["a.md"],
    dryRun: true,
  });
  assert.equal(again.documentResults[0].candidate.changed, false);
});
test("preview rejects hardlinks and blocked peers before any replacement", async (t) => {
  const root = consumer(t, {
    "a.md": "_text_\n",
    "bad.md": "```\nvalue\n```\n",
  });
  const result = await runQuality({ root, mode: "format", dryRun: true });
  assert.equal(result.exitCode, 1);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
  linkSync(join(root, "a.md"), join(root, "hard.md"));
  const hard = await runQuality({
    root,
    mode: "format",
    dryRun: true,
    files: ["a.md"],
  });
  assert.equal(hard.exitCode, 2);
  assert.equal(hard.errors[0].code, "HARD_LINK");
});
test("virtual UTF-8 is authoritative at an absent virtual self-link and physical disk path", (t) => {
  const root = consumer(t, { "a.md": "Disk bytes.\n" });
  for (const path of ["a.md", "new/é space.md"]) {
    const input = `# Heading\n\n[Self](#heading) and [named self](<${path.split("/").at(-1)}#heading>).\n\n_text_\n`;
    const child = invoke(
      root,
      ["format", "--stdin", "--stdin-filepath", path],
      input,
    );
    assert.equal(child.status, 0, child.stderr);
    assert.equal(
      child.stdout,
      input
        .replace("_text_", "*text*")
        .replace("<a.md#heading>", "a.md#heading"),
    );
  }
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Disk bytes.\n");
  assert.equal(existsSync(join(root, "new")), false);
});
test("virtual checks assess excluded buffers and refuse excluded repairs before EOF", async (t) => {
  const root = consumer(
    t,
    { "bad.md": "```\nbad\n```\n" },
    { exclude: ["skip/**"] },
  );
  const checked = invoke(
    root,
    ["check", "--stdin", "--stdin-filepath", "virtual.md", "--ndjson"],
    "Plain prose.\n",
  );
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  const report = readEvents(checked);
  assert.deepEqual(paths(report, "source"), ["virtual.md"]);
  assert.equal(report.at(-1).type, "selection-terminal");
  assert.equal(report.at(-1).completeRepositoryCheck, false);
  mkdirSync(join(root, "skip"));
  writeFileSync(join(root, "skip/a.md"), "Plain.\n");
  const args = ["--stdin", "--stdin-filepath", "skip/a.md"];
  const excluded = invoke(root, ["check", ...args], "_broken_\n");
  assert.equal(excluded.status, 1, excluded.stderr);
  assert.match(excluded.stderr, /excluded/u);
  assert.match(excluded.stderr, /layout/u);
  const refused = await streamCli(root, ["format", ...args], {});
  assert.equal(refused.code, 2, refused.stderr);
  assert.equal(refused.stdoutBytes, 0);
  assert.match(refused.stderr, /ineligible|excluded/iu);
  assert.equal(readFileSync(join(root, "skip/a.md"), "utf8"), "Plain.\n");
});
test("raw filters isolate package defaults and check only intrinsic links", (t) => {
  const root = consumer(t, {
    ".markdown-quality.json": "invalid",
    "a.md": "disk",
  });
  const raw = (args, input) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      input,
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    });
  for (const identity of [
    [],
    [
      "--raw",
      "--stdin-filepath",
      "a.md",
      "--contract",
      '{"path":"a.md","format":"gfm"}',
    ],
  ]) {
    for (const [operation, input, expected] of [
      ["format", "_yes_\n", "*yes*\n"],
      ["normalize", "Cafe\u0301.\n", "Café.\n"],
      ["check", "[Other](missing.md#x)\n", ""],
    ]) {
      const child = raw([operation, "--stdin", ...identity], input);
      assert.equal(child.status, 0, child.stderr);
      assert.equal(child.stdout, expected);
      assert.match(child.stderr, /unassessed/u);
    }
  }
  for (const target of ["#missing", "a.md#missing"]) {
    const missing = raw(
      ["check", "--stdin", "--raw", "--stdin-filepath", "a.md"],
      "[Self](" + target + ")\n",
    );
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /unresolved-local-fragment/u);
  }
  const contract = raw(
    ["check", "--stdin", "--raw", "--contract", '{"path":"other.md"}'],
    "[Here](other.md#missing)\n",
  );
  assert.equal(contract.status, 1, contract.stderr);
  assert.match(contract.stderr, /other\.md:1.*unresolved-local-fragment/u);
  const anchor = raw(["normalize", "--stdin"], "# Cafe\u0301\n");
  assert.equal(anchor.status, 1, anchor.stderr);
  assert.equal(anchor.stdout, "");
  assert.match(anchor.stderr, /--stdin-filepath/u);
  const invalid = raw(["format", "--stdin"], Buffer.from([255]));
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /UTF/u);
  const empty = raw(["normalize", "--stdin"], "");
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "disk");
});
test("raw contract and virtual name errors fail before EOF", async (t) => {
  const root = consumer(t);
  for (const contract of [
    { path: "../a.md" },
    { path: "b.md" },
    { path: 123 },
    { path: "a.mdx" },
    { format: "json" },
    { config: {} },
    [],
    null,
  ]) {
    const result = await streamCli(
      root,
      [
        "format",
        "--stdin",
        "--raw",
        "--stdin-filepath",
        "a.md",
        "--contract",
        JSON.stringify(contract),
      ],
      { discovery: true },
    );
    assert.equal(result.code, 2);
    assert.equal(result.stdoutBytes, 0);
  }
  for (const options of [
    ["--contract", "{}"],
    ["--raw", "--update-links"],
    ["--raw", "--config", "x"],
    ["--raw", "--execution-profile", "x"],
    ["--stdin-filepath", "./x.md"],
    ["--stdin-filepath", "x.mdx"],
  ])
    assert.throws(() => admitCli(["normalize", "--stdin", ...options]));
});
test("virtual names require root and override Markdown opt-in before EOF", async (t) => {
  const root = consumer(
    t,
    { "override.json": JSON.stringify({ include: ["LICENSE"] }) },
    { include: ["**/*"] },
  );
  const args = [
    "format",
    "--stdin",
    "--stdin-filepath",
    "LICENSE",
    "--config",
    "override.json",
  ];
  const refused = await streamCli(root, args, {});
  assert.equal(refused.code, 2, refused.stderr);
  assert.equal(refused.stdoutBytes, 0);
  writeFileSync(
    join(root, ".markdown-quality.json"),
    JSON.stringify({ include: ["LICENSE"] }),
  );
  const ok = invoke(root, args, "_ok_\n");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "*ok*\n");
  assert.equal(existsSync(join(root, "LICENSE")), false);
});
test("virtual normalization keeps anchor consent and refuses dependent edits outside its buffer", (t) => {
  const root = consumer(t, { "peer.md": "See [target](virtual.md#café).\n" });
  const args = ["normalize", "--stdin", "--stdin-filepath", "virtual.md"];
  const input = "# Café\n\n[Self](#café)\n";
  const refused = invoke(root, args, input);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /ANCHOR_CHANGE_REQUIRES_UPDATE_LINKS/u);
  const outside = invoke(root, [...args, "--update-links"], input);
  assert.equal(outside.status, 1, outside.stderr);
  assert.equal(outside.stdout, "");
  assert.match(outside.stderr, /OUT_OF_SCOPE_REFERENCE/u);
  writeFileSync(join(root, "peer.md"), "Plain prose.\n");
  const repaired = invoke(root, [...args, "--update-links"], input);
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.equal(repaired.stdout, "# Café\n\n[Self](#café)\n");
  assert.match(repaired.stderr, /External backlinks: unverified/u);
  const quiet = invoke(root, [...args, "--update-links", "--quiet"], input);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.match(quiet.stderr, /External backlinks: unverified/u);
});
test("candidate validation rejects contradictory effects and preserves optional expectations", async (t) => {
  const root = consumer(t, { "a.md": "_text_\n" });
  const preview = await runQuality({ root, mode: "format", dryRun: true });
  validateQualityResult(preview, {});
  assert.throws(
    () => validateQualityResult(preview, { requestId: "wrong" }),
    /requested requestId/u,
  );
  for (const mutate of [
    (r) => delete r.documentResults[0].candidate,
    (r) => (r.documentResults[0].candidate.changed = false),
    (r) => (r.documentResults[0].candidate = null),
    (r) => (r.documentResults[0].writeStatus = "written"),
    (r) => (r.documentResults[0].candidate.outputBytes = -1),
  ]) {
    const changed = structuredClone(preview);
    mutate(changed);
    assert.throws(() => validateQualityResult(changed));
  }
  const check = await runQuality({ root, files: [] });
  const bad = structuredClone(check);
  bad.dryRun = true;
  assert.throws(() => validateQualityResult(bad));
  const logical = await processLogicalDocument({
    root,
    path: "virtual.md",
    content: Buffer.from("Plain.\n"),
    mode: "check",
  });
  validateQualityResult(logical);
  const wrong = structuredClone(logical);
  wrong.selection.mode = "full";
  assert.throws(() => validateQualityResult(wrong));
});
test("published schema 4 and 6 checks compare and reject a logical substitution", async (t) => {
  const file = "a.md";
  const bytes = Buffer.from("Plain.\n");
  const root = consumer(t, { [file]: bytes });
  const physical = await runQuality({ root });
  validateQualityResult(physical, { exitCode: 0 });
  assert.deepEqual(physical.selection.files, [file]);

  const historical = createPublishedCheckReport("2.0.0", 4, [file]);
  const newer = createPublishedCheckReport("4.0.1", 6, [file]);
  newer.effectiveConfigurationSha256 = "d".repeat(64);
  const inputs = capturedInputManifest(file, bytes);
  const args = {
    incumbent: historical,
    candidate: newer,
    incumbentSchema: readPublishedResultSchema("2.0.0"),
    candidateSchema: readPublishedResultSchema("4.0.1"),
    incumbentInputs: inputs,
    candidateInputs: inputs,
  };
  const report = compareCheckReports(args);
  assert.equal(report.incumbent.reportSchemaVersion, 4);
  assert.equal(report.candidate.reportSchemaVersion, 6);
  assert.equal(
    report.incumbent.effectiveConfigurationSha256,
    historical.effectiveConfigurationSha256,
  );
  assert.equal(
    report.candidate.effectiveConfigurationSha256,
    newer.effectiveConfigurationSha256,
  );
  const logical = await processLogicalDocument({
    root,
    path: file,
    content: bytes,
    mode: "check",
  });
  validateQualityResult(logical, { exitCode: 0, documentPath: file });
  assert.throws(() => compareCheckReports({ ...args, candidate: logical }), {
    code: "INVALID_REPORT",
    message: /read-only physical check reports/u,
  });
});
test("migration guide stdin examples separate reports from source transforms", (t) => {
  const guide = readFileSync(
    join(repository, "docs/migration-guide.md"),
    "utf8",
  )
    .split("### Migrate command lines")[1]
    .split("\n## ")[0];
  const root = consumer(t, { "draft.md": "Original.\n" });
  for (const [operation, input, output] of [
    ["format", "_text_\n", "*text*\n"],
    ["normalize", "Cafe\u0301\n", "Caf\u00e9\n"],
    ["check", "Plain.\n"],
  ]) {
    const args = [
      operation,
      "--stdin",
      "--root",
      ".",
      "--stdin-filepath",
      "draft.md",
    ];
    if (operation === "check") args.push("--ndjson");
    const line =
      "npm exec -- markdown-quality " + args.join(" ") + " < buffer.txt";
    assert.ok(guide.split(/\r?\n/u).includes(line), line);
    const child = spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      input,
      windowsHide: true,
      timeout: fixtureCommandTimeoutMs,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr.toString());
    if (operation === "check") {
      assert.equal(
        readEvents(child, { operation }).at(-1).type,
        "selection-terminal",
      );
    } else {
      assert.deepEqual(child.stdout, Buffer.from(output));
      assert.throws(() => admitCli([...args, "--ndjson"]), /emit source/u);
    }
  }
  assert.match(guide, /`processLogicalDocument`/u);
  assert.equal(readFileSync(join(root, "draft.md"), "utf8"), "Original.\n");
});
test("consumer guide examples preserve literal scope, effects and editor bytes", (t) => {
  const guide = readFileSync(
    join(repository, "docs/consumer-guide.md"),
    "utf8",
  ).split(/\r?\n/u);
  const file = "docs/my [draft].md";
  const root = consumer(t, { [file]: "Plain.\n", "peer.md": "_text_\n" });
  fixtureGit(root, "init", "--quiet");
  fixtureGit(root, "-c", "core.autocrlf=false", "add", ".");
  function example(line, args, input) {
    assert.ok(guide.includes("npm exec -- markdown-quality " + line), line);
    const child = spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      input,
      windowsHide: true,
      timeout: fixtureCommandTimeoutMs,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr.toString());
    return child;
  }
  const check = example('check -- "docs/my [draft].md"', ["check", "--", file]);
  assert.equal(check.stdout.length, 0);
  assert.ok(check.stderr.length > 0);
  const inspected = example(
    'inspect --ndjson --request-id guide-1 -- "docs/my [draft].md"',
    ["inspect", "--ndjson", "--request-id", "guide-1", "--", file],
  );
  const events = readEvents(inspected, {
    operation: "inspect",
    requestId: "guide-1",
    files: [file],
  });
  assert.deepEqual(paths(events, "source"), [file]);
  assert.equal(events.at(-1).type, "inspection-terminal");
  const raw = example(
    "check --stdin --ndjson < buffer.txt",
    ["check", "--stdin", "--ndjson"],
    "Plain.\n",
  );
  const stream = readEvents(raw, { operation: "check" });
  assert.equal(stream.at(-1).type, "terminal");
  assert.ok(BigInt(stream[0].stdinRequestBytes) > 7n);
  example("format --dry-run --all", ["format", "--dry-run", "--all"]);
  const peer = join(root, "peer.md");
  assert.equal(readFileSync(peer, "utf8"), "_text_\n");
  example("format --write --all", ["format", "--write", "--all"]);
  assert.equal(readFileSync(peer, "utf8"), "*text*\n");
  for (const [line, args] of [
    ["format --stdin < buffer.txt", ["format", "--stdin"]],
    [
      'format --stdin --stdin-filepath "docs/my [draft].md" < buffer.txt',
      ["format", "--stdin", "--stdin-filepath", file],
    ],
  ]) {
    const result = example(line, args, "_buffer_\n");
    assert.deepEqual(result.stdout, Buffer.from("*buffer*\n"));
    assert.equal(readFileSync(join(root, file), "utf8"), "Plain.\n");
  }
});
test("version projection preserves dependency resolution and validates all inputs before writing", (t) => {
  const root = consumer(t);
  for (const path of [".json-quality.json", ...releaseDocumentationInputs]) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    cpSync(join(repository, path), join(root, path));
  }
  const comparisonPath = join(root, "docs/release-versions.json");
  writeFileSync(comparisonPath, JSON.stringify({ previousVersion: "4.0.0" }));
  const metadata = JSON.parse(readFileSync(join(root, "package.json")));
  metadata.version = "4.1.0";
  metadata.repository.url =
    "git+https://github.com/example/markdown-sample.git";
  const jsonQualityPackage = "@hadden-industries/json-quality";
  metadata.devDependencies[jsonQualityPackage] = ">=2.0.0";
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  const lockPath = join(root, "package-lock.json");
  const before = JSON.parse(readFileSync(lockPath));
  before.packages[""].devDependencies[jsonQualityPackage] = ">=2.0.0";
  const jsonQuality = before.packages[`node_modules/${jsonQualityPackage}`];
  jsonQuality.version = "2.1.0";
  jsonQuality.engines.node = ">=24.1.0";
  writeFileSync(lockPath, JSON.stringify(before));
  const nodeSupportPath = join(root, "assets/node-support.json");
  const nodeSupport = JSON.parse(readFileSync(nodeSupportPath));
  nodeSupport.minimum = "24.0.0";
  writeFileSync(nodeSupportPath, JSON.stringify(nodeSupport));
  const katexReviewPath = join(root, "scripts/katex-advisory-review.json");
  const katexReview = JSON.parse(readFileSync(katexReviewPath));
  katexReview.chain.at(-1).version = "0.16.48";
  writeFileSync(katexReviewPath, JSON.stringify(katexReview));
  const jsonPolicyBefore = JSON.parse(
    readFileSync(join(root, ".json-quality.json")),
  );
  syncPackageVersions(root);
  checkPackageVersions(root);
  const readmePath = join(root, "README.md");
  const readmeBytes = readFileSync(readmePath);
  assert.match(readmeBytes.toString(), /^## What changed in 4\.1\.0$/mu);
  assert.ok(readmeBytes.includes("Node.js 24.0.0 or later"));
  assert.match(
    readFileSync(join(root, "docs/support-and-release.md"), "utf8"),
    /^## Version 4\.0\.1$/mu,
  );
  assert.ok(readmeBytes.includes("Read the 4.1.0 release notes"));
  assert.ok(readmeBytes.includes("markdown-quality@4.1.0"));
  assert.ok(readmeBytes.includes("#from-400-to-410"));
  const sourceUrl = "https://github.com/example/markdown-sample/blob/v4.1.0";
  assert.ok(
    readmeBytes.includes(
      `[consumer guide](${sourceUrl}/docs/consumer-guide.md)`,
    ),
  );
  assert.ok(
    readmeBytes.includes(
      "https://github.com/example/markdown-sample/tree/v4.1.0",
    ),
  );
  assert.ok(
    readmeBytes.includes(
      "https://github.com/example/markdown-sample/releases/tag/v4.1.0",
    ),
  );
  for (const [path, document, checkoutPolicy] of [
    ["README.md", readmeBytes.toString("utf8"), "`assets/node-support.json`"],
    [
      "CONTRIBUTING.md",
      readFileSync(join(root, "CONTRIBUTING.md"), "utf8"),
      "](assets/node-support.json)",
    ],
  ]) {
    const checkoutInstruction = document
      .split("\n")
      .find((line) => line.includes("`.node-version`"));
    assert.ok(
      checkoutInstruction?.includes(checkoutPolicy),
      `${path} must identify the checkout's Node policy`,
    );
    assert.ok(
      document.includes(
        `[runtime policy for 4.1.0](${sourceUrl}/assets/node-support.json)`,
      ),
      `${path} must link readers of the release to its tagged Node policy`,
    );
  }
  const security = readFileSync(join(root, "SECURITY.md"), "utf8");
  assert.ok(security.includes("Node `>=24.0.0`"));
  const jsonGuide = readFileSync(join(root, "docs/json-quality.md"), "utf8");
  assert.ok(jsonGuide.includes("ordinary `>=2.0.0` devDependency"));
  assert.ok(jsonGuide.includes("resolves JSON Quality to 2.1.0"));
  assert.ok(jsonGuide.includes("declares Node.js `>=24.1.0`"));
  const notice = readFileSync(join(root, "docs/katex-advisory.md"), "utf8");
  assert.ok(notice.includes("published Markdown Quality 4.0.1"));
  assert.ok(notice.includes("`katex@0.16.48`"));
  assert.ok(notice.includes("/blob/v4.0.1/test/packaging.test.js"));
  assert.ok(
    readFileSync(join(root, "docs/migration-guide.md"), "utf8").includes(
      "## From 3.0.1 to 3.0.2",
    ),
  );

  writeFileSync(comparisonPath, JSON.stringify({ previousVersion: "4.0.1" }));
  syncPackageVersions(root);
  checkPackageVersions(root);
  const updatedReadme = readFileSync(readmePath);
  assert.ok(updatedReadme.includes("#from-401-to-410"));
  assert.ok(
    readFileSync(join(root, "docs/support-and-release.md"), "utf8").includes(
      "## Version 3.0.2",
    ),
  );

  writeFileSync(
    readmePath,
    updatedReadme
      .toString()
      .replace("markdown-quality@4.1.0", "markdown-quality@0.0.0"),
  );
  assert.throws(
    () => checkPackageVersions(root),
    /Stale version projection: README/u,
  );
  syncPackageVersions(root);
  assert.deepEqual(readFileSync(readmePath), updatedReadme);

  const templatePath = join(root, "docs/release-templates/README.md.in");
  const templateBytes = readFileSync(templatePath);
  const unchangedLock = readFileSync(join(root, "package-lock.json"));
  metadata.version = "4.1.1";
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  writeFileSync(
    templatePath,
    templateBytes.toString() + "\n{{release.unknown}}\n",
  );
  assert.throws(() => syncPackageVersions(root), /Unknown release variable/u);
  assert.deepEqual(
    readFileSync(join(root, "package-lock.json")),
    unchangedLock,
  );
  assert.deepEqual(readFileSync(readmePath), updatedReadme);
  writeFileSync(templatePath, templateBytes);
  metadata.version = "4.1.0";
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  const after = JSON.parse(readFileSync(join(root, "package-lock.json")));
  for (const key of ["version"]) after[key] = before[key];
  after.packages[""].version = before.packages[""].version;
  assert.deepEqual(after, before);
  assert.deepEqual(
    JSON.parse(readFileSync(join(root, ".json-quality.json"))),
    jsonPolicyBefore,
  );
  const invalidLock = JSON.parse(readFileSync(lockPath));
  invalidLock.packages["packages/linux-x64"] = { version: "3.0.4" };
  writeFileSync(lockPath, JSON.stringify(invalidLock));
  const lockedBytes = readFileSync(lockPath);
  metadata.version = "4.2.0";
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  assert.throws(() => syncPackageVersions(root));
  assert.deepEqual(readFileSync(lockPath), lockedBytes);
  assert.deepEqual(readFileSync(readmePath), updatedReadme);
});

test("historical native-shaped version projection retains both companion and notice identities", (t) => {
  const root = consumer(t);
  for (const path of [".json-quality.json", ...releaseDocumentationInputs]) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    cpSync(join(repository, path), join(root, path));
  }
  const packagePath = join(root, "package.json");
  const metadata = JSON.parse(readFileSync(packagePath));
  metadata.version = "3.1.0";
  metadata.optionalDependencies = {};
  const lockPath = join(root, "package-lock.json");
  const lock = JSON.parse(readFileSync(lockPath));
  for (const platform of ["linux-x64", "win32-x64"]) {
    const directory = `packages/${platform}`;
    const name = `${metadata.name}-${platform}`;
    metadata.optionalDependencies[name] = `file:${directory}`;
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(
      join(root, directory, "package.json"),
      JSON.stringify({
        name,
        version: "3.0.4",
        os: [platform.split("-")[0]],
        cpu: ["x64"],
      }),
    );
    lock.packages[directory] = { name, version: "3.0.4" };
    lock.packages[`node_modules/${name}`] = { resolved: directory, link: true };
  }
  lock.packages[""].optionalDependencies = { ...metadata.optionalDependencies };
  writeFileSync(packagePath, JSON.stringify(metadata));
  writeFileSync(lockPath, JSON.stringify(lock));
  const policyPath = join(root, ".json-quality.json");
  const policy = JSON.parse(readFileSync(policyPath));
  const attribution = {
    pointer: "/licenses/25/used_by/0/crate/authors/1",
    sha256: "f7a46979f4c152096032b17774ded243fdb9cfe324a381e8a8a4a2a8e32a2cc5",
    byteLength: "35",
  };
  policy.exceptions.push({
    paths: [
      "dist/json-qualification/hadden-industries-markdown-quality-linux-x64-3.0.4.tgz!/package/cargo-notices.json",
    ],
    nfcExemptStringValues: [attribution],
  });
  writeFileSync(policyPath, JSON.stringify(policy));
  syncPackageVersions(root);
  checkPackageVersions(root);
  const after = JSON.parse(readFileSync(lockPath));
  for (const platform of ["linux-x64", "win32-x64"])
    assert.equal(after.packages[`packages/${platform}`].version, "3.1.0");
  const projected = JSON.parse(readFileSync(policyPath)).exceptions.at(-1);
  assert.deepEqual(projected.nfcExemptStringValues, [attribution]);
  assert.deepEqual(projected.paths, [
    "dist/json-qualification/hadden-industries-markdown-quality-linux-x64-3.1.0.tgz!/package/cargo-notices.json",
  ]);
});

function streamCli(root, args, action) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        action.entrypoint ?? cli,
        ...args,
        ...(action.discovery ? [] : ["--root", root]),
      ],
      {
        cwd: root,
        env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" },
        windowsHide: true,
        stdio: action.message ? ["pipe", "pipe", "pipe", "ipc"] : "pipe",
      },
    );
    let stderr = "",
      stdoutBytes = 0;
    const deadline = setTimeout(() => {
      child.kill();
      child.stdout.resume();
      reject(
        new Error(
          `Streaming fixture exceeded its outer bound; stdout=${stdoutBytes}; stderr=${stderr}`,
        ),
      );
    }, 15000);
    child.on("error", reject);
    child.on("message", (message) => action.message?.(child, message));
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (child.exitCode === null) action.output?.(child, chunk);
    });
    child.once("exit", () => child.stdout.resume());
    child.on("close", (code) => {
      clearTimeout(deadline);
      resolve({ code, stderr, stdoutBytes });
    });
    action.input?.(child);
  });
}
test("virtual Git repairs reject ignored names before EOF and search excluded backlinks using buffer bytes", async (t) => {
  const root = consumer(
    t,
    {
      ".gitignore": "ignored/\n",
      "virtual.md": Buffer.from([255]),
      "peer.md": "[See](virtual.md#cafe\u0301)\n",
    },
    { exclude: ["peer.md"] },
  );
  fixtureGit(root, "init", "-q");
  fixtureGit(root, "add", "virtual.md", "peer.md");
  const refused = await streamCli(
    root,
    ["format", "--stdin", "--stdin-filepath", "ignored/new.md"],
    {},
  );
  assert.equal(refused.code, 2, refused.stderr);
  assert.match(refused.stderr, /git-ignored/u);
  const args = [
    "normalize",
    "--stdin",
    "--stdin-filepath",
    "virtual.md",
    "--update-links",
  ];
  const input = "# Cafe\u0301\n\n[Self](virtual.md#cafe\u0301)\n";
  const incoming = invoke(root, args, input);
  assert.equal(incoming.status, 1, incoming.stderr);
  assert.equal(incoming.stdout, "");
  assert.match(incoming.stderr, /OUT_OF_SCOPE_REFERENCE/u);
  writeFileSync(join(root, "peer.md"), "Plain.\n");
  const ok = invoke(root, args, input);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, input.normalize("NFC"));
  assert.match(ok.stderr, /1 dependencies read/u);
  assert.deepEqual(readFileSync(join(root, "virtual.md")), Buffer.from([255]));
  const absent = invoke(
    root,
    ["format", "--stdin", "--stdin-filepath", "new/a.md"],
    "_yes_\n",
  );
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(absent.stdout, "*yes*\n");
});
test("virtual fragment dependencies cannot reopen the supplied source by hard link", (t) => {
  const root = consumer(t, { "disk.md": Buffer.from([255]) });
  linkSync(join(root, "disk.md"), join(root, "alias.md"));
  const result = invoke(
    root,
    ["check", "--stdin", "--stdin-filepath", "disk.md"],
    "[Alias](alias.md#target)\n",
  );
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /dependency aliases/u);
});
test("anonymous streams have no synthetic Markdown identity", (t) => {
  const root = consumer(t, { ".markdown-quality-execution.json": "bad" });
  const child = spawnSync(
    process.execPath,
    [cli, "check", "--stdin", "--ndjson"],
    {
      cwd: root,
      input: "[Other](stdin.md#missing)\n",
      encoding: null,
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    },
  );
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const report = readEvents(child);
  assert.equal(report[0].operationScope.kind, "stdin");
  assert.equal(report.at(-1).type, "terminal");
  assert.deepEqual(paths(report, "source"), [null]);
  assert.equal(report[0].configurationOrigin, null);
});
function stdinProbe(root) {
  const entrypoint = join(root, "stdin-probe.mjs");
  writeFileSync(
    entrypoint,
    `import {main} from ${JSON.stringify(new URL("../src/cli.js", import.meta.url).href)};
 if(process.argv.includes("--stdin-filepath")){const iterate=process.stdin[Symbol.asyncIterator]; process.stdin[Symbol.asyncIterator]=function(){process.send("read");return iterate.call(this);}}
 else Object.defineProperty(process.stdin,"isTTY",{value:true});
 await main();
 process.disconnect?.();`,
  );
  return entrypoint;
}
for (const [name, override, changed, bytes, machine] of [
  ["default", false, ".markdown-quality.json", "{ }", true],
  ["override", true, "override.json", "{ }", false],
  ["fallback", true, ".markdown-quality.json", "{ }", true],
  ["malformed replacement", false, ".markdown-quality.json", "{", false],
  ["unchanged", true, null, null, true],
])
  test("stdin policy admission preserves " + name, async (t) => {
    const root = consumer(t, {
      ".markdown-quality.json": "{}",
      "override.json": "{}",
    });
    const args = ["check", "--stdin", "--stdin-filepath", "a.md"];
    if (override) args.push("--config", "override.json");
    if (machine) args.push("--ndjson");
    const chunks = [];
    const result = await streamCli(root, args, {
      entrypoint: stdinProbe(root),
      message(child) {
        if (changed) writeFileSync(join(root, changed), bytes);
        child.stdin.end("# Heading\n");
      },
      input(child) {
        child.stdout.on("data", (chunk) => chunks.push(chunk));
      },
    });
    assert.equal(result.code, changed ? 2 : 0, result.stderr);
    if (!machine) {
      assert.equal(result.stdoutBytes, 0);
      assert.match(result.stderr, /CONFIG_CHANGED/u);
      return;
    }
    assert.equal(result.stderr, "");
    const events = readEvents({
      status: result.code,
      stdout: Buffer.concat(chunks),
    });
    if (changed)
      assert.deepEqual(
        events.map(({ type, code, stage }) => [type, code, stage]),
        [["failure", "CONFIG_CHANGED", "input"]],
      );
    else assert.equal(events.at(-1).type, "selection-terminal");
  });
test("terminal input is refused and an observed profile change during a pipe fails closed", async (t) => {
  const root = consumer(t, { "profile.json": "{}" });
  const entrypoint = stdinProbe(root);
  const tty = await streamCli(root, ["format", "--stdin"], {
    entrypoint,
    discovery: true,
  });
  assert.equal(tty.code, 2, tty.stderr);
  assert.equal(tty.stdoutBytes, 0);
  assert.match(tty.stderr, /STDIN_TTY/u);
  const changed = await streamCli(
    root,
    [
      "format",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--execution-profile",
      "profile.json",
    ],
    {
      entrypoint,
      message(child) {
        writeFileSync(join(root, "profile.json"), "{ }");
        child.stdin.end("_ok_\n");
      },
      input(child) {
        child.stdin.write("first ");
      },
    },
  );
  assert.equal(changed.code, 2, changed.stderr);
  assert.equal(changed.stdoutBytes, 0);
  assert.match(changed.stderr, /PROFILE_CHANGED/u);
});
test("raw input awaits EOF and decodes split UTF-8 without replacement", async (t) => {
  const root = consumer(t, {}, { exclude: ["skip/**"] });
  const bytes = Buffer.from("é\n");
  let output = Buffer.alloc(0);
  const result = await streamCli(root, ["format", "--stdin"], {
    discovery: true,
    input(child) {
      child.stdin.write(bytes.subarray(0, 1));
      setTimeout(() => {
        assert.equal(output.length, 0);
        child.stdin.end(bytes.subarray(1));
      }, 50);
    },
    output(child, chunk) {
      output = Buffer.concat([output, chunk]);
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(output, bytes);
});
test("virtual input, internal framing and output retain explicit finite ceilings", (t) => {
  const root = consumer(t, {}, { exclude: ["skip/**"] });
  writeFileSync(
    join(root, "profile.json"),
    JSON.stringify({ maxRequestBytes: 64 }),
  );
  const input = invoke(
    root,
    [
      "format",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--execution-profile",
      "profile.json",
    ],
    "x".repeat(65),
  );
  assert.equal(input.status, 2);
  assert.equal(input.stdout, "");
  assert.match(input.stderr, /REQUEST_LIMIT/u);
  // Raw bytes fit, but the actual encoded JSON envelope does not.
  const framing = invoke(
    root,
    [
      "format",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--execution-profile",
      "profile.json",
    ],
    "x".repeat(40),
  );
  assert.equal(framing.status, 2);
  assert.equal(framing.stdout, "");
  assert.match(framing.stderr, /REQUEST_LIMIT/u);
  writeFileSync(
    join(root, "profile.json"),
    JSON.stringify({ executionTimeoutMs: 2_147_483_648 }),
  );
  const long = invoke(
    root,
    [
      "format",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--execution-profile",
      "profile.json",
    ],
    "Plain.\n",
  );
  assert.equal(long.status, 0, long.stderr);
  assert.equal(long.stdout, "Plain.\n");
  writeFileSync(
    join(root, "profile.json"),
    JSON.stringify({ maxOutputBytes: 64 }),
  );
  const output = invoke(
    root,
    [
      "check",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      "--execution-profile",
      "profile.json",
      "--ndjson",
    ],
    "Plain.\n",
  );
  assert.equal(output.status, 2);
  assert.equal(output.stdout.length, 0);
  assert.match(output.stderr.toString(), /OUTPUT_LIMIT/u);
});
test("virtual delivery handles a real broken pipe after output begins", async (t) => {
  const root = consumer(t, {}, { exclude: ["skip/**"] });
  let reached = false;
  const result = await streamCli(
    root,
    ["format", "--stdin", "--stdin-filepath", "a.md"],
    {
      input(child) {
        child.stdin.end("x".repeat(1024 * 1024) + "\n");
      },
      output(child) {
        reached = true;
        child.stdout.destroy();
      },
    },
  );
  assert.equal(reached, true, "Output sink must actually be reached");
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /EPIPE|EIO|ECONNRESET/u);
});
test("one virtual deadline covers incomplete input and blocked output after worker cleanup", async (t) => {
  const root = consumer(t, {}, { exclude: ["skip/**"] });
  writeFileSync(
    join(root, "profile.json"),
    JSON.stringify({ executionTimeoutMs: 2000 }),
  );
  const args = [
    "format",
    "--stdin",
    "--stdin-filepath",
    "a.md",
    "--execution-profile",
    "profile.json",
  ];
  const input = await streamCli(root, args, {
    input(child) {
      child.stdin.write("unfinished");
    },
  });
  assert.equal(input.code, 2, input.stderr);
  assert.equal(input.stdoutBytes, 0);
  assert.match(input.stderr, /CANCELLED/u);
  // Advance the same operation clock across input and blocked output. Real
  // worker startup/cleanup must not race a short wall-clock budget on busy hosts.
  const controlledCli = join(root, "controlled-cli-clock.mjs");
  writeFileSync(
    controlledCli,
    `import {mock} from 'node:test';
    import {main} from ${JSON.stringify(new URL("../src/cli.js", import.meta.url).href)};
    let now=0;
    mock.method(performance, 'now', () => now);
    mock.timers.enable({apis:['setTimeout']});
    process.on('message', ({advance}) => {
      now+=advance;
      mock.timers.tick(advance);
      process.send({advanced:now});
    });
    const operation=main();
    process.send({started:true});
    await operation;
    process.disconnect();`,
  );
  let reached = false;
  const output = await streamCli(root, args, {
    entrypoint: controlledCli,
    message(child, message) {
      if (message.started) child.send({ advance: 1000 });
      else if (message.advanced === 1000)
        child.stdin.end("x".repeat(1024 * 1024) + "\n");
    },
    output(child) {
      if (reached) return;
      reached = true;
      child.stdout.pause();
      child.send({ advance: 1000 });
    },
  });
  assert.equal(reached, true, "Output must follow actual worker cleanup");
  assert.equal(output.code, 2, output.stderr);
  assert.match(output.stderr, /CANCELLED/u);
});

test("format rechecks every selected preimage after analysis before preview or the first write", async (t) => {
  let currentRoot;
  const terminate = Worker.prototype.terminate;
  t.mock.method(Worker.prototype, "terminate", function () {
    writeFileSync(join(currentRoot, "a.md"), "Concurrent.\n");
    return terminate.call(this);
  });
  for (const dryRun of [true, false]) {
    currentRoot = consumer(t, { "a.md": "_first_\n", "b.md": "_second_\n" });
    const result = await runQuality({
      root: currentRoot,
      mode: "format",
      dryRun,
    });
    assert.equal(result.exitCode, 2, JSON.stringify(result));
    assert.equal(result.errors[0].code, "DEPENDENCY_CHANGED");
    assert.deepEqual(result.writtenPaths, []);
    assert.equal(readFileSync(join(currentRoot, "b.md"), "utf8"), "_second_\n");
  }
});
test("quiet preserves strict blockers and conflicts with machine output", (t) => {
  const root = consumer(
    t,
    { "a.md": "# Title.\n\nPlain prose.\n" },
    { lint: { "quality/heading-trailing-punctuation": "warn" } },
  );
  const quiet = invoke(root, [
    "check",
    "a.md",
    "--quiet",
    "--diagnostic-display-level",
    "error",
  ]);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, "");
  assert.ok(!quiet.stderr.includes("check completed"));
  const strict = invoke(root, [
    "check",
    "a.md",
    "--quiet",
    "--strict",
    "--diagnostic-display-level",
    "error",
  ]);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /Strict mode blocked/u);
  const normal = invoke(root, ["check", "a.md", "--ndjson"]);
  assert.equal(normal.status, 0);
  assert.equal(
    records(readEvents(normal), "diagnostic")[0].severity,
    "warning",
  );
  const conflict = invoke(root, ["check", "a.md", "--ndjson", "--quiet"]);
  assert.equal(conflict.status, 2);
  assert.equal(readEvents(conflict).at(-1).code, "CLI_INPUT");
  assert.equal(conflict.stderr.length, 0);
});

test("virtual paths refuse directories and linked ancestors", (t) => {
  const root = consumer(t, {}, { exclude: ["skip/**"] });
  mkdirSync(join(root, "skip", "directory.md"), { recursive: true });
  mkdirSync(join(root, "target"));
  symlinkSync(
    join(root, "target"),
    join(root, "skip", "alias"),
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const path of ["skip/directory.md", "skip/alias/a.md"]) {
    const raw = invoke(
      root,
      ["format", "--stdin", "--stdin-filepath", path],
      "Plain.\n",
    );
    assert.equal(raw.status, 2, raw.stderr);
    assert.equal(raw.stdout, "");
    assert.match(raw.stderr, /INVALID_FILE|UNSAFE_PATH/u);
  }
});
test("already-aborted empty output rejects before its fast path", async () => {
  const { writeOutput } = await import("../src/cli-streams.js");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(writeOutput({}, "", { signal: controller.signal }), {
    code: "CANCELLED",
  });
});
test("both bins preserve operational exit when their error sink is closed", async () => {
  for (const bin of [
    cli,
    fileURLToPath(new URL("../src/qualify-git-cli.js", import.meta.url)),
  ]) {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, "unknown-command"], {
        windowsHide: true,
      });
      child.on("error", reject);
      child.stdin.end();
      child.stdout.resume();
      child.stderr.destroy();
      child.on("close", (code) => resolve(code));
    });
    assert.equal(result, 2, bin);
  }
});

test("raw source and transform guards reject oversized UTF-8 before EOF", async (t) => {
  const root = consumer(t);
  for (const [args, code] of [
    [
      ["check", "--stdin", "--no-capacity-limits", "--max-source-bytes", "4"],
      "DOCUMENT_LIMIT",
    ],
    [
      ["format", "--stdin", "--transform-controls", '{"maximumSourceBytes":4}'],
      "TRANSFORM_LIMIT",
    ],
  ]) {
    const result = await streamCli(root, args, {
      discovery: true,
      input(child) {
        child.stdin.write("ééa");
      },
    });
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdoutBytes, 0);
    assert.match(result.stderr, new RegExp(code));
  }
});

for (const mode of ["timeout", "cancel", "after-write"])
  test("qualification interruption during delivery — " + mode, (t) => {
    const root = lightweightConsumer(t);
    writeFileSync(
      join(root, "src/qualification.js"),
      "export async function runGitQualification(_,internal){internal.analysisStarted();return {passed:true};}",
    );
    writeFileSync(
      join(root, "src/cli-events.js"),
      `
 const mode=${JSON.stringify(mode)};
 const opening={text:mode==="after-write"?"x".repeat(65536):""};
 export function commandEvents(){
   return {
     *[Symbol.iterator](){yield opening;yield {};},
     *prefix(){
       yield opening;
       if(mode==="timeout"){
         const expired=performance.now()+1e8;
         Object.defineProperty(performance,"now",{value:()=>expired});
       }else process.emit("SIGINT");
       yield {};
     }
   };
 }`,
    );
    const child = spawnSync(
      process.execPath,
      [
        join(root, "src/qualify-git-cli.js"),
        "--candidate-root",
        "candidate",
        "--trusted-root",
        "trusted",
        "--output-root",
        "out",
        "--git-executable-path",
        "git",
        "--python-executable-path",
        "python",
        ...["candidate", "trusted", "producer", "workflow"].flatMap((key) => [
          "--" + key + "-commit-id",
          "a".repeat(40),
        ]),
        "--core-archive-sha256",
        "a".repeat(64),
        "--request-id",
        "before-write",
      ],
      { cwd: root, encoding: "utf8", timeout: 5000 },
    );
    assert.equal(child.status, 2, child.stderr);
    assert.equal(child.stderr, "");
    if (mode === "after-write") {
      assert.deepEqual(JSON.parse(child.stdout), { text: "x".repeat(65536) });
      return;
    }
    const failure = JSON.parse(child.stdout);
    assert.equal(failure.stage, "analysis");
    assert.equal(
      failure.code,
      mode === "timeout" ? "EXECUTION_TIMEOUT" : "CANCELLED",
    );
    assert.equal(failure.requestId, "before-write");
  });
