// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { bindCliScope, cliAuthority } from "../src/cli-scope.js";
import { loadConfiguration } from "../src/configuration.js";
import { selectDocuments } from "../src/documents.js";
import { fixtureGit } from "./fixture-git.js";
import {
  runQuality,
  executeQualityRequest,
  validateQualityResult,
} from "../src/quality.js";
import { consumer } from "./helpers.js";

test("ancestor single-star exclusions explain the same nested path in full and explicit requests", async (t) => {
  const root = consumer(
    t,
    {
      "README.md": "Alpha.\n",
      "docs/reviews/editing-policy-design/README.md": "Alpha.\n",
    },
    { exclude: ["docs/reviews/*"] },
  );
  const full = await runQuality({ root, mode: "inspect" });
  const explicit = await runQuality({
    root,
    mode: "inspect",
    files: ["docs/reviews/editing-policy-design/README.md"],
  });
  assert.equal(full.exitCode, 0);
  assert.equal(explicit.exitCode, 0);
  assert.deepEqual(explicit.selection.files, []);
  assert.deepEqual(full.selection.omissions, explicit.selection.omissions);
  assert.equal(explicit.selection.omissions[0].pattern, "docs/reviews/*");
});

test("tracked authored dot directories are selected and every tracked Markdown path is accounted", async (t) => {
  const root = consumer(
    t,
    {
      "README.md": "Alpha.\n",
      ".sdlc/notes.md": "Alpha.\n",
      "excluded/unsafe.md": "Alpha.\n",
    },
    { exclude: ["excluded/*"] },
  );
  execFileSync("git", ["init", "--quiet", root]);
  execFileSync("git", ["-C", root, "add", "--", "."]);
  const report = await runQuality({
    root,
    mode: "inspect",
    reconciliationInventory: "git",
  });
  assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
  assert.deepEqual(report.selection.files, [".sdlc/notes.md", "README.md"]);
  assert.deepEqual(
    report.selection.reconciliationDecisions.map(({ path, decision }) => [
      path,
      decision,
    ]),
    [
      [".sdlc/notes.md", "selected"],
      ["README.md", "selected"],
      ["excluded/unsafe.md", "excluded"],
    ],
  );
  const bounded = await executeQualityRequest({
    root,
    mode: "inspect",
    reconciliationInventory: "git",
  });
  assert.deepEqual(bounded.selection, report.selection);
});

test("ignore files have no policy authority and obsolete ignoreFiles configurations are rejected", async (t) => {
  const root = consumer(t, {
    "README.md": "Alpha.\n",
    ".gitignore": "README.md\n",
  });
  const report = await runQuality({ root, mode: "inspect" });
  assert.deepEqual(report.selection.files, ["README.md"]);
  const policy = JSON.parse(
    await import("node:fs").then(({ readFileSync }) =>
      readFileSync(join(root, ".markdown-quality.json"), "utf8"),
    ),
  );
  writeFileSync(
    join(root, ".markdown-quality.json"),
    JSON.stringify({ ...policy, ignoreFiles: [] }),
  );
  assert.equal((await runQuality({ root, mode: "inspect" })).exitCode, 2);
});

test("duplicate supplied inventory is rejected consistently before processing", async (t) => {
  const root = consumer(t, { "README.md": "Alpha.\n" });
  const request = {
    root,
    mode: "inspect",
    reconciliationInventory: ["README.md", "README.md"],
  };
  const report = await runQuality(request);
  assert.equal(report.exitCode, 2);
  assert.equal(report.errors[0].code, "INVALID_INVENTORY");
  validateQualityResult(report);
  const bounded = await executeQualityRequest(request);
  assert.equal(bounded.exitCode, 2);
  assert.equal(bounded.errors[0].code, "INVALID_INVENTORY");
});

test("inventory validation preserves missing-member precedence before sorting and byte accounting", async (t) => {
  const root = consumer(t);
  for (const invoke of [runQuality, executeQualityRequest]) {
    const ordered = await invoke({
      root,
      mode: "inspect",
      reconciliationInventory: ["z-missing.md", "a-missing.md"],
    });
    assert.equal(ordered.exitCode, 2);
    assert.equal(ordered.errors[0].code, "MISSING_DOCUMENT");
    assert.ok(ordered.errors[0].message.includes("z-missing.md"));
    const bounded = await invoke({
      root,
      mode: "inspect",
      reconciliationInventory: ["missing.md"],
      analyzerLimits: { maxInventoryBytes: 1 },
    });
    assert.equal(bounded.exitCode, 2);
    assert.equal(bounded.errors[0].code, "MISSING_DOCUMENT");
  }
});

test("full Git checkout requests automatically account for tracked operational-boundary paths", async (t) => {
  const root = consumer(t, { "docs/venv/hidden.md": "Alpha.\n" });
  execFileSync("git", ["init", "--quiet", root]);
  execFileSync("git", ["-C", root, "add", "--", "."]);
  for (const invoke of [runQuality, executeQualityRequest]) {
    const report = await invoke({ root, mode: "inspect" });
    assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
    assert.deepEqual(report.selection.files, []);
    assert.deepEqual(report.selection.omissions, [
      {
        path: "docs/venv/hidden.md",
        pattern: null,
        matchedPath: "docs/venv/",
        reason: "operational-boundary",
      },
    ]);
    assert.deepEqual(
      report.selection.reconciliationDecisions.map(({ path, decision }) => [
        path,
        decision,
      ]),
      [["docs/venv/hidden.md", "operational-boundary"]],
    );
  }
});

test("full CLI discovery keeps native operational boundaries in both policies", (t) => {
  const windows = process.platform === "win32";
  const directories = ["docs/venv /", "docs/venv./"];
  const aliases = directories.map((directory) => directory + "b.md");
  const tracked = "docs/venv/b.md";
  const root = consumer(t, {
    "a.md": "Alpha.\n",
    [tracked]: "Hidden.\n",
    "override.json": JSON.stringify({ include: ["a.md"] }),
    // On Windows these spellings only enter through supplied inventory.
    ...(!windows &&
      Object.fromEntries(aliases.map((path) => [path, "Beta.\n"]))),
  });
  fixtureGit(root, "init", "--quiet");
  fixtureGit(root, "add", "--", "a.md", tracked);
  for (const config of [undefined, "override.json"]) {
    const options = { root, mode: "check", config };
    const internal = { cliScope: bindCliScope(root, options.mode) };
    const context = loadConfiguration(options, internal);
    const { selectionOptions } = cliAuthority(context, options, internal);
    const git = selectDocuments(context, undefined, selectionOptions);
    assert.deepEqual(git.omissions, [
      {
        path: tracked,
        pattern: null,
        matchedPath: "docs/venv/",
        reason: "operational-boundary",
      },
    ]);
    const result = selectDocuments(context, undefined, {
      ...selectionOptions,
      reconciliationInventory: ["a.md", ...aliases],
    });
    assert.deepEqual(result.files, windows ? ["a.md"] : ["a.md", ...aliases]);
    assert.deepEqual(
      result.reconciliationDecisions.slice(1),
      aliases.map((path, index) => ({
        path,
        decision: windows ? "operational-boundary" : "selected",
        pattern: null,
        matchedPath: windows ? directories[index] : null,
      })),
    );
    assert.deepEqual(
      result.omissions.map(({ path, reason }) => [path, reason]),
      windows ? aliases.map((path) => [path, "operational-boundary"]) : [],
    );
  }
});

test("full subdirectory roots reconcile tracked members from their parent repository", async (t) => {
  const root = consumer(t, {
    "docs/.markdown-quality.json": JSON.stringify({
      include: ["**/*.md"],
    }),
    "docs/venv/hidden.md": "Alpha.\n",
  });
  execFileSync("git", ["init", "--quiet", root]);
  execFileSync("git", ["-C", root, "add", "--", "."]);
  for (const invoke of [runQuality, executeQualityRequest]) {
    const report = await invoke({ root: join(root, "docs"), mode: "inspect" });
    assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
    assert.deepEqual(report.selection.files, []);
    assert.deepEqual(
      report.selection.omissions.map(({ path, reason, matchedPath }) => [
        path,
        reason,
        matchedPath,
      ]),
      [["venv/hidden.md", "operational-boundary", "venv/"]],
    );
  }
});

test("literal wildcard and Unicode path decisions retain absent-member safety", async (t) => {
  const root = consumer(
    t,
    { "space [é].md": "Alpha.\n" },
    { exclude: ["docs/[*]/*"] },
  );
  const excludedPath = "docs/*/nested [é].md";
  for (const invoke of [runQuality, executeQualityRequest]) {
    const selected = await invoke({
      root,
      mode: "inspect",
      files: ["space [é].md"],
    });
    assert.deepEqual(selected.selection.files, ["space [é].md"]);
    const excluded = await invoke({
      root,
      mode: "inspect",
      files: [excludedPath],
    });
    assert.equal(excluded.exitCode, 0);
    assert.deepEqual(excluded.selection.files, []);
    assert.equal(excluded.selection.omissions[0].pattern, "docs/[*]/*");
    const inventory = await invoke({
      root,
      mode: "inspect",
      reconciliationInventory: [excludedPath, "space [é].md"],
    });
    assert.deepEqual(
      inventory.selection.reconciliationDecisions.map(({ path, decision }) => [
        path,
        decision,
      ]),
      [
        [excludedPath, "excluded"],
        ["space [é].md", "selected"],
      ],
    );
    const absent = await invoke({
      root,
      mode: "inspect",
      files: ["absent [é].md"],
    });
    assert.equal(absent.exitCode, 2);
    assert.equal(absent.errors[0].code, "MISSING_DOCUMENT");
    assert.ok(absent.errors[0].message.includes("absent [é].md"));
  }
});

test("excluded directory names consume the finite discovery budget without reading their bytes", async (t) => {
  const root = consumer(
    t,
    {
      "README.md": "Alpha.\n",
      "excluded/a.md": Buffer.from([255]),
      "excluded/b.md": Buffer.from([255]),
    },
    { exclude: ["excluded/*"] },
  );
  const report = await runQuality({
    root,
    mode: "inspect",
    analyzerLimits: { maxEnumeratedEntries: 2 },
  });
  assert.equal(report.exitCode, 2);
  assert.equal(report.errors[0].code, "SELECTION_LIMIT");
});
