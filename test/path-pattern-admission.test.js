// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records, paths } from "./cli-events.js";
import { fixtureGit } from "./fixture-git.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  processLogicalDocument,
  runQuality,
  validateQualityResult,
} from "../src/quality.js";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const file = "guide (notes) [draft].md";
const original = Buffer.from("Alpha. Beta.\n");
const formatted = Buffer.from("Alpha.\nBeta.\n");
const malformed = "docs/{*.markdown,*.md";
const invalidExclusions = { exclude: ["docs/generated/**", malformed] };

function cliReport(root, args, status, input) {
  const child = spawnSync(
    process.execPath,
    [cli, "format", "--root", root, "--ndjson", ...args],
    {
      input,
      encoding: "buffer",
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.status, status, child.stdout + child.stderr);
  return readEvents(child);
}

function assertUnchanged(root, report, list) {
  validateQualityResult(report, { exitCode: 2 });
  assert.equal(report.operationStatus, "failed");
  assert.deepEqual(report.writtenPaths, []);
  assert.deepEqual(report.documentResults, []);
  assert.equal(report.errors.length, 1);
  assert.equal(report.errors[0].code, "INVALID_PATTERN");
  assert.match(
    report.errors[0].message,
    new RegExp(String.raw`\b${list}\[1\]`, "u"),
  );
  assert.deepEqual(readFileSync(join(root, file)), original);
}

test("SDK rejects an invalid whole policy for physical, empty and logical formatting", async (t) => {
  for (const [list, policy] of [
    ["include", { include: ["**/*.md", malformed] }],
    ["exclude", invalidExclusions],
  ]) {
    const root = consumer(t, { [file]: original }, policy);
    for (const files of [[file], []]) {
      const report = await runQuality({ root, mode: "format", files });
      assertUnchanged(root, report, list);
    }
    const logical = await processLogicalDocument({
      root,
      mode: "format",
      path: file,
      content: original,
    });
    assertUnchanged(root, logical, list);
    assert.equal(logical.document, null);
  }
});

test("CLI rejects a later invalid exclusion before named, full and logical formatting", (t) => {
  const root = consumer(t, { [file]: original }, invalidExclusions);
  fixtureGit(root, "init", "-q");
  for (const selection of [["--", file], ["--all"]]) {
    const events = cliReport(root, ["--write", ...selection], 2);
    assert.equal(events.at(-1).code, "INVALID_PATTERN");
    assert.deepEqual(paths(events, "source"), []);
    assert.deepEqual(paths(events, "written"), []);
    assert.deepEqual(readFileSync(join(root, file)), original);
  }
  const logical = spawnSync(
    process.execPath,
    [cli, "format", "--root", root, "--stdin", "--stdin-filepath", file],
    {
      input: original,
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    },
  );
  assert.equal(logical.status, 2, logical.stderr);
  assert.match(logical.stderr, /INVALID_PATTERN/u);
  assert.equal(logical.stdout, "");
  assert.deepEqual(readFileSync(join(root, file)), original);
});

test("virtual stdin admits glob policy before checking its target directory", (t) => {
  for (const [policy, code] of [
    [invalidExclusions, "INVALID_PATTERN"],
    [{ exclude: ["docs/generated/**"] }, "INVALID_FILE"],
  ]) {
    const root = consumer(t, { "docs/guide.md": original }, policy);
    const child = spawnSync(
      process.execPath,
      [cli, "format", "--root", root, "--stdin", "--stdin-filepath", "docs"],
      {
        input: original,
        encoding: "utf8",
        timeout: fixtureCommandTimeoutMs,
        windowsHide: true,
      },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.status, 2, child.stdout + child.stderr);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, new RegExp(`^${code}:`, "u"));
    if (code === "INVALID_PATTERN")
      assert.match(child.stderr, /\bexclude\[1\]/u);
    assert.deepEqual(readFileSync(join(root, "docs/guide.md")), original);
  }
});

test("policy-aware stdin retains strict mode on a policy failure", (t) => {
  const root = consumer(t);
  const child = spawnSync(
    process.execPath,
    [
      cli,
      "check",
      "--root",
      root,
      "--stdin",
      "--stdin-filepath",
      "README.md",
      "--strict",
      "--ndjson",
      "--config",
      "missing.json",
    ],
    {
      input: original,
      encoding: "buffer",
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    },
  );
  assert.equal(child.status, 2, child.stderr);
  const report = readEvents(child).at(-1);
  assert.equal(report.code, "MISSING_CONFIG");
  assert.equal(report.strict, true);
});

test("an ancestor exclusion refuses the entire named repair before replacement", (t) => {
  const excluded = "docs/draft/guide.md";
  const selected = "docs/review/guide.md";
  const pattern = "docs/{draft,intro}/";
  const root = consumer(
    t,
    { [excluded]: original, [selected]: original },
    { exclude: [pattern] },
  );
  const result = cliReport(root, ["--write", "--", excluded, selected], 2);
  assert.deepEqual(paths(result, "source"), [selected]);
  assert.deepEqual(
    records(result, "omission").map(
      ({ path, pattern, matchedPath, reason }) => ({
        path,
        pattern,
        matchedPath,
        reason,
      }),
    ),
    [
      {
        path: excluded,
        pattern,
        matchedPath: "docs/draft/",
        reason: "excluded",
      },
    ],
  );
  assert.deepEqual(paths(result, "written"), []);
  assert.deepEqual(readFileSync(join(root, excluded)), original);
  assert.deepEqual(readFileSync(join(root, selected)), original);
});

test("valid glob policies keep SDK and CLI literal paths independent of glob syntax", async (t) => {
  const root = consumer(
    t,
    { [file]: original },
    { exclude: ["docs/generated/**"] },
  );
  const logical = await processLogicalDocument({
    root,
    mode: "format",
    path: file,
    content: original,
  });
  validateQualityResult(logical, { exitCode: 0 });
  assert.equal(logical.document.path, file);
  assert.deepEqual(
    Buffer.from(logical.document.contentBase64, "base64"),
    formatted,
  );
  assert.deepEqual(logical.writtenPaths, []);
  assert.deepEqual(readFileSync(join(root, file)), original);

  const physical = cliReport(root, ["--write", "--", file], 0);
  assert.deepEqual(paths(physical, "source"), [file]);
  assert.deepEqual(paths(physical, "written"), [file]);
  assert.deepEqual(readFileSync(join(root, file)), formatted);
});
