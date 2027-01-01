// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records } from "./cli-events.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { consumer } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
function run(root, ...args) {
  const child = spawnSync(
    process.execPath,
    [
      cli,
      args[0],
      ...(args[0] === "format" ? ["--write", "a.md"] : ["a.md"]),
      "--root",
      root,
      ...args.slice(1),
    ],
    {
      encoding: args.includes("--ndjson") ? "buffer" : "utf8",
      timeout: 30000,
    },
  );
  assert.equal(child.error, undefined);
  return child;
}

for (const [limit, present, status] of [
  ["1", true, 2],
  ["2", true, 0],
  ["2", false, 1],
]) {
  test(`named link check with entry limit ${limit} and target present=${present} exits ${status}`, (t) => {
    const files = {
      "a.md": "[B](b.md)\n",
      ...(present && { "b.md": "Plain.\n" }),
    };
    const root = consumer(t, files);
    // Count only the source and its target, without a fixture policy file.
    unlinkSync(join(root, ".markdown-quality.json"));
    const args = ["check", "--max-enumerated-entries", limit];
    const human = run(root, ...args);
    assert.equal(human.status, status, human.stderr);
    assert.equal(human.stdout, "");
    assert.equal(human.stderr.includes("LINK_LIMIT"), status === 2);
    assert.equal(human.stderr.includes("links/local-target"), status === 1);
    const child = run(root, ...args, "--ndjson");
    assert.equal(child.status, status);
    assert.equal(child.stderr.length, 0);
    const events = readEvents(child, { operation: "check", files: ["a.md"] });
    assert.deepEqual(
      records(events, "diagnostic").map((d) => d.rule),
      status === 1 ? ["local-target"] : [],
    );
    if (status === 2) assert.equal(events.at(-1).code, "LINK_LIMIT");
    assert.deepEqual(readdirSync(root).sort(), Object.keys(files));
    for (const [path, bytes] of Object.entries(files))
      assert.equal(readFileSync(join(root, path), "utf8"), bytes);
  });
}

test("human display thresholds preserve verdicts and conflict with NDJSON", (t) => {
  const root = consumer(
    t,
    {
      "a.md": "# Title.\n\n[here](target.md)\n\n" + "x".repeat(121) + "\n",
      "target.md": "Target.\n",
    },
    {
      lint: {
        "quality/generic-link-text": "warn",
        "quality/heading-trailing-punctuation": "info",
      },
    },
  );
  const complete = run(root, "check", "--ndjson");
  assert.equal(complete.status, 0, complete.stdout);
  const report = records(readEvents(complete), "diagnostic");
  assert.deepEqual(report.map((d) => d.severity).sort(), [
    "info",
    "info",
    "warning",
  ]);
  const defaultText = run(root, "check");
  for (const level of ["info", "warning", "error"]) {
    const json = run(
      root,
      "check",
      "--ndjson",
      "--diagnostic-display-level",
      level,
    );
    assert.equal(json.status, 2, json.stdout);
    assert.equal(readEvents(json).at(-1).code, "CLI_INPUT");
    const text = run(root, "check", "--diagnostic-display-level", level);
    assert.equal(text.status, 0, text.stdout);
    assert.equal(
      text.stderr.includes(
        "a.md:1:1: info: quality/heading-trailing-punctuation:",
      ),
      level === "info",
    );
    assert.equal(
      text.stderr.includes("quality/generic-link-text:"),
      level !== "error",
    );
    if (level === "info") assert.equal(text.stderr, defaultText.stderr);
    else assert.match(text.stderr, /2 information diagnostics hidden/u);
    if (level === "error")
      assert.match(text.stderr, /1 warning diagnostic hidden/u);
  }
});

test("hidden warnings enforce strict write admission and permit ordinary formatting", (t) => {
  const original = "# Title.\n\n[here](target.md) and _text_.\n";
  const root = consumer(
    t,
    { "a.md": original, "target.md": "Target.\n" },
    {
      lint: {
        "quality/generic-link-text": "warn",
        "quality/heading-trailing-punctuation": "info",
      },
    },
  );
  const strict = run(
    root,
    "format",
    "--strict",
    "--diagnostic-display-level",
    "error",
  );
  assert.equal(strict.status, 1, strict.stdout);
  assert.ok(!strict.stderr.includes("quality/generic-link-text:"));
  assert.match(strict.stderr, /Strict mode blocked on 1 hidden warning/u);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  const ordinary = run(root, "format", "--diagnostic-display-level", "error");
  assert.equal(ordinary.status, 0, ordinary.stdout);
  assert.equal(
    readFileSync(join(root, "a.md"), "utf8"),
    original.replace("_text_", "*text*"),
  );
});

test("errors and operational failures remain visible and invalid display levels cannot write", (t) => {
  const original = "_text_\n\n```\nvalue\n```\n";
  const root = consumer(t, { "a.md": original });
  const errors = run(root, "format", "--diagnostic-display-level", "error");
  assert.equal(errors.status, 1, errors.stdout);
  assert.match(errors.stderr, /markdown\/fenced-code-language:/u);
  const invalidRoot = consumer(t, { "a.md": "_text_\n" });
  const invalidText = run(
    invalidRoot,
    "format",
    "--diagnostic-display-level",
    "silent",
  );
  assert.equal(invalidText.status, 2);
  assert.match(invalidText.stderr, /CLI_INPUT/u);
  const invalid = run(
    invalidRoot,
    "format",
    "--diagnostic-display-level",
    "silent",
    "--ndjson",
  );
  assert.equal(invalid.status, 2, invalid.stdout);
  const failure = readEvents(invalid).at(-1);
  assert.equal(failure.code, "CLI_INPUT");
  assert.equal(failure.writtenPathCount, "0");
  assert.equal(readFileSync(join(invalidRoot, "a.md"), "utf8"), "_text_\n");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  const limitedRoot = consumer(
    t,
    { "a.md": "# Title.\n\n" + "x".repeat(121) + "\n" },
    { analyzerLimits: { maxDocumentDiagnostics: 1 } },
  );
  const operational = run(
    limitedRoot,
    "check",
    "--diagnostic-display-level",
    "error",
  );
  assert.equal(operational.status, 2, operational.stdout);
  assert.match(operational.stderr, /DIAGNOSTIC_LIMIT:/u);
});
