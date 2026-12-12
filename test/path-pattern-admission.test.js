// SPDX-License-Identifier: AGPL-3.0-only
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
    [cli, "format", "--root", root, "--json", ...args],
    {
      input,
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.status, status, child.stdout + child.stderr);
  return JSON.parse(child.stdout);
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

test("CLI rejects a later invalid exclusion before physical, empty and logical formatting", (t) => {
  const root = consumer(t, { [file]: original }, invalidExclusions);
  for (const selection of [
    ["--", file],
    ["--files-json", "[]"],
  ]) {
    const report = cliReport(root, ["--write", ...selection], 2);
    assertUnchanged(root, report, "exclude");
  }
  const logical = cliReport(
    root,
    ["--stdin-request"],
    2,
    JSON.stringify({
      path: file,
      requestId: "glob-policy",
      contentBase64: original.toString("base64"),
    }),
  );
  assertUnchanged(root, logical, "exclude");
  assert.equal(logical.document, null);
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
  validateQualityResult(physical, { exitCode: 0 });
  assert.deepEqual(physical.selection.files, [file]);
  assert.deepEqual(physical.writtenPaths, [file]);
  assert.deepEqual(readFileSync(join(root, file)), formatted);
});
