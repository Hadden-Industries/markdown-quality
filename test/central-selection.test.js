// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import fs, { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assertCliRoot, bindCliScope, cliAuthority } from "../src/cli-scope.js";
import { isOperationalEntry } from "../src/operational-boundaries.js";
import { loadConfiguration } from "../src/configuration.js";
import { selectDocuments } from "../src/documents.js";
import { createLinkGraph } from "../src/link-graph.js";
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

test("operational aliases consume the discovery, named and root entry allowance", (t) => {
  const inside = ".Hi/inside.md";
  const root = consumer(t, {
    [inside]: "Inside.",
    ".Hi/second.md": "Second.",
    "outside.md": "Outside.",
    "p.txt": "",
    "q.txt": "",
  });
  const folded = fs.existsSync(join(root, ".hi"));
  const { config } = loadConfiguration({ root });
  const select = (
    maxEnumeratedEntries,
    files,
    checkpoint,
    reconciliationInventory,
  ) =>
    selectDocuments(
      {
        root,
        config: {
          ...config,
          analyzerLimits: { ...config.analyzerLimits, maxEnumeratedEntries },
        },
      },
      files,
      { gitLimits: { checkpoint }, reconciliationInventory },
    ).files;
  const streams = [];
  const open = fs.opendirSync;
  const eager = t.mock.method(fs, "readdirSync");
  t.mock.method(fs, "opendirSync", (...args) => {
    const handle = open(...args);
    const stream = { reads: 0, closes: 0 };
    streams.push(stream);
    const read = handle.readSync.bind(handle);
    const close = handle.closeSync.bind(handle);
    handle.readSync = () => {
      stream.reads++;
      return read();
    };
    handle.closeSync = () => {
      stream.closes++;
      return close();
    };
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.deepEqual(select(1, ["outside.md"]), ["outside.md"]);
  assert.equal(streams.length, 0);
  for (const attempt of [
    () => select(2),
    () => select(2, [inside]),
    () => assertCliRoot(join(root, ".Hi"), { maxEnumeratedEntries: 2 }),
  ]) {
    streams.length = 0;
    assert.throws(attempt, { code: "SELECTION_LIMIT" });
    assert.equal(eager.mock.callCount(), 0);
    assert.deepEqual(streams, [{ reads: 3, closes: 1 }]);
  }
  streams.length = 0;
  const expired = new Error("deadline");
  assert.throws(
    () =>
      select(null, [inside], () => {
        if (streams[0]?.reads) throw expired;
      }),
    (error) => error === expired,
  );
  assert.deepEqual(streams, [{ reads: 1, closes: 1 }]);
  streams.length = 0;
  const named = [inside, ".Hi/second.md"];
  if (folded) {
    assert.throws(() => select(5, named), { code: "UNSAFE_SELECTION" });
  } else {
    assert.deepEqual(select(5, named), named);
  }
  assert.deepEqual(streams, [{ reads: 6, closes: 1 }]);
  streams.length = 0;
  assert.deepEqual(
    select(folded ? 5 : 7, undefined, undefined, folded ? [] : named),
    folded ? ["outside.md"] : [...named, "outside.md"],
  );
  assert.equal(streams.length, folded ? 1 : 2);
  assert.equal(eager.mock.callCount(), 0);
  assert.equal(isOperationalEntry(root, ".Hi", new Set([".hi", ".Hi"])), false);
});

function mixedParent(t, files = {}) {
  const root = consumer(t, {
    ...files,
    "z/.Hi/a.md": "# Alpha\n",
    "z/.Hi/b.md": "# Beta\n",
    "z/marker.txt": "",
  });
  const alternate = join(root, "z", "Marker.txt");
  if (fs.existsSync(alternate)) {
    assert.equal(isOperationalEntry(join(root, "z"), ".Hi"), true);
    // Model only the absent alternate spelling on case-insensitive hosts.
    const stat = fs.lstatSync;
    t.mock.method(fs, "lstatSync", (path, ...args) => {
      if (path === alternate)
        throw Object.assign(new Error("Missing alternate"), { code: "ENOENT" });
      return stat(path, ...args);
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
  }
  return root;
}

test("named alias admission is independent of analysis batch boundaries", async (t) => {
  const earlier = Array.from({ length: 33 }, (_, i) => `doc${100 + i}.md`);
  const root = mixedParent(
    t,
    Object.fromEntries(earlier.map((file) => [file, "Alpha.\n"])),
  );
  const check = (files, maxEnumeratedEntries) =>
    runQuality({
      root,
      mode: "check",
      files,
      analyzerLimits: { maxEnumeratedEntries },
    });
  for (const count of [31, 33, 32]) {
    const files = [...earlier.slice(0, count), "z/.Hi/a.md", "z/.Hi/b.md"];
    if (count === 32)
      assert.equal((await check(files, 1)).errors[0].code, "SELECTION_LIMIT");
    const result = await check(files, 2);
    assert.equal(result.exitCode, 0, JSON.stringify(result.errors));
    assert.deepEqual(result.selection.files, files);
  }
});

test("dependency alias admission rechecks changed parents without refunding entries", (t) => {
  const root = mixedParent(t);
  const { config } = loadConfiguration({ root });
  function prepare(maxEnumeratedEntries) {
    const graph = createLinkGraph(
      {
        root,
        config: {
          ...config,
          analyzerLimits: { ...config.analyzerLimits, maxEnumeratedEntries },
        },
      },
      { admitBytes() {} },
    );
    graph.indexDependency("z/.Hi/a.md");
    graph.addDocument(
      "source.md",
      [],
      [{ target: "z/.Hi/b.md", fragment: "beta" }],
    );
    return () => graph.resolve(assert.fail);
  }
  const changed = prepare(2);
  const protectedAlias = prepare(3);
  prepare(2)();
  fs.unlinkSync(join(root, "z", "marker.txt"));
  fs.utimesSync(join(root, "z"), 1000000000, 1000000000);
  assert.throws(changed, { code: "SELECTION_LIMIT" });
  assert.throws(protectedAlias, { code: "UNSAFE_SELECTION" });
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
