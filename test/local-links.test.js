// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import fs, {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runQuality } from "../src/quality.js";
import {
  loadConfiguration,
  recheckObservations,
} from "../src/configuration.js";
import { createLinkGraph } from "../src/link-graph.js";
import { OperationError } from "../src/contracts.js";
import {
  createLinkTargetGuard,
  createSpellingObserver,
} from "../src/local-links.js";
import { consumer } from "./helpers.js";

const findings = (report, rules) =>
  report.diagnostics
    .filter((d) => rules.includes(d.rule))
    .map((d) => `${d.path}:${d.line}:${d.rule}`);
const linkRules = [
  "quality/unresolved-local-fragment",
  "quality/local-path-case-mismatch",
  "local-target",
];

// Expected anchors are hand-derived from the documented model: github-slugger
// lowercases, drops most punctuation and suffixes duplicates in source order.
const target = [
  "# Install",
  "",
  "## Install",
  "",
  "## Café menu",
  "",
  '<a id="Exact"></a>',
  "",
  '<span id="twice"></span> <span id="twice"></span>',
  "",
].join("\n");

test("cross-document fragments resolve against one shared anchor model", async (t) => {
  const links = [
    "[a](b.md#install)",
    "[b](b.md#install-1)",
    "[c](b.md#INSTALL)",
    "[d](b.md#caf%C3%A9-menu)",
    "[e](b.md#café-menu)",
    "[f](b.md#Exact)",
    "[g](b.md#exact)",
    "[h](b.md#twice)",
    "[i](b.md#missing)",
    "[j](b.md#top)",
    "[k](b.md#L10-L12)",
    "[l](b.md#)",
    "[m](b.md#%E0%A4%A)",
  ];
  const root = consumer(t, {
    "a.md": "# A\n\n" + links.map((link) => `- ${link}`).join("\n") + "\n",
    "b.md": target,
  });
  const report = await runQuality({ root });
  assert.deepEqual(findings(report, linkRules), [
    "a.md:9:quality/unresolved-local-fragment",
    "a.md:10:quality/unresolved-local-fragment",
    "a.md:11:quality/unresolved-local-fragment",
    "a.md:15:quality/unresolved-local-fragment",
  ]);
  const ambiguous = report.diagnostics.find((d) => d.line === 10);
  assert.match(ambiguous.message, /more than one explicit anchor/u);
  assert.deepEqual(report.selection.readDependencies, []);
});

test("same-document fragments use the package rule and remain on without filesystem checks", async (t) => {
  const root = consumer(
    t,
    {
      "a.md": "# A\n\n## Part\n\n[ok](#part) [bad](#nowhere) [file](gone.md)\n",
    },
    { links: { checkLocalTargets: false } },
  );
  const report = await runQuality({ root });
  assert.deepEqual(findings(report, linkRules), [
    "a.md:5:quality/unresolved-local-fragment",
  ]);
  // The overlapping upstream rule is off by default but remains selectable.
  assert.equal(
    report.configuration.lint["markdown/no-missing-link-fragments"],
    "off",
  );
  const upstream = consumer(
    t,
    { "a.md": "# A\n\n[bad](#nowhere)\n" },
    { lint: { "markdown/no-missing-link-fragments": "error" } },
  );
  const both = await runQuality({ root: upstream });
  assert.deepEqual(both.diagnostics.map((d) => d.rule).sort(), [
    "markdown/no-missing-link-fragments",
    "quality/unresolved-local-fragment",
  ]);
});

test("excluded targets are read as dependencies only, once, without recursive crawl", async (t) => {
  const root = consumer(
    t,
    {
      "a.md":
        "# A\n\n[one](notes/b.md#b) [two](notes/b.md#b) [bad](notes/b.md#x)\n",
      // b links back to a and contains its own broken link; it is not linted.
      "notes/b.md": "# B\n\n[back](../a.md#a) [broken](missing.md)\n",
    },
    { exclude: ["notes/**"] },
  );
  const report = await runQuality({ root });
  assert.deepEqual(report.selection.files, ["a.md"]);
  assert.deepEqual(report.selection.readDependencies, ["notes/b.md"]);
  assert.deepEqual(findings(report, linkRules), [
    "a.md:3:quality/unresolved-local-fragment",
  ]);
});

test("path components require exact directory-entry spelling on every platform", async (t) => {
  const root = consumer(t, {
    "a.md":
      "# A\n\n[case](Docs/B.md) [ok](docs/B.md) [asset](docs/data.TXT#frag)\n",
    "docs/B.md": "# B\n",
    "docs/data.txt": "data\n",
  });
  const report = await runQuality({ root });
  const mismatches = report.diagnostics.filter(
    (d) => d.rule === "quality/local-path-case-mismatch",
  );
  assert.deepEqual(
    mismatches.map((d) => [d.line, d.column]),
    [
      [3, 1],
      [3, 35],
    ],
  );
  assert.match(mismatches[0].message, /expected docs\/B\.md/u);
  assert.match(mismatches[1].message, /expected docs\/data\.txt/u);
  assert.equal(findings(report, ["local-target"]).length, 0);
});

test("named link check reports incomplete spelling observation through the SDK", async (t) => {
  const root = consumer(t, { "a.md": "[B](b.md)\n", "b.md": "Plain.\n" });
  const report = await runQuality({
    root,
    files: ["a.md"],
    analyzerLimits: { maxEnumeratedEntries: 1 },
  });
  assert.equal(report.exitCode, 2);
  assert.equal(report.errors[0].code, "LINK_LIMIT");
  assert.deepEqual(findings(report, linkRules), []);
});

test("dependency ceilings and freshness are enforced for link targets", async (t) => {
  const root = consumer(
    t,
    {
      "a.md": "# A\n\n[b](x/b.md#b) [c](x/c.md#c)\n",
      "x/b.md": "# B\n",
      "x/c.md": "# C\n",
    },
    { exclude: ["x/**"] },
  );
  const limited = await runQuality({
    root,
    analyzerLimits: { maxReadDependencyDocuments: 1 },
  });
  assert.equal(limited.exitCode, 2);
  assert.equal(limited.errors[0].code, "DEPENDENCY_LIMIT");
  const admitted = await runQuality({
    root,
    analyzerLimits: { maxReadDependencyDocuments: 2 },
  });
  assert.equal(admitted.exitCode, 0, JSON.stringify(admitted.diagnostics));
  assert.deepEqual(admitted.selection.readDependencies, ["x/b.md", "x/c.md"]);
  // A dependency changing between capture and the final verdict fails closed:
  // the graph's captured observation no longer matches the file.
  const context = loadConfiguration({ root });
  const graph = createLinkGraph(context, { admitBytes() {} });
  graph.addDocument("a.md", { generated: [], explicit: [], headings: [] }, [
    { target: "x/b.md", fragment: "b", line: 3, column: 1 },
  ]);
  const found = [];
  graph.resolve((diagnostic) => found.push(diagnostic));
  assert.deepEqual(found, []);
  assert.deepEqual(graph.readDependencies, ["x/b.md"]);
  recheckObservations(graph.observations);
  writeFileSync(join(root, "x/b.md"), "# Changed\n");
  assert.throws(
    () => recheckObservations(graph.observations),
    (error) => error.code === "DEPENDENCY_CHANGED",
  );
});

test("spelling observation never descends through a linked component", async (t) => {
  const outside = mkdtempSync(join(tmpdir(), "markdown-quality-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, "data"));
  writeFileSync(join(outside, "data", "x.md"), "# X\n");
  const root = consumer(t, { "a.md": "# A\n\n[x](linked/x.md)\n" });
  // A junction needs no elevation on Windows and is a directory link elsewhere.
  symlinkSync(join(outside, "data"), join(root, "Linked"), "junction");
  const report = await runQuality({ root });
  assert.deepEqual(
    report.diagnostics.map((d) => d.rule),
    ["local-target"],
  );
});

test("link checks reject protected metadata and preserve ordinary excluded dependencies", async (t) => {
  const root = consumer(
    t,
    {
      "a.md":
        "# A\n\n[Internal asset](node_modules/report.txt).\n\n[Guide](notes/guide.md#guide).\n",
      "node_modules/report.txt": "Internal.\n",
      "notes/guide.md": "# Guide\n",
    },
    { exclude: ["notes/**"] },
  );
  const result = await runQuality({ root, files: ["a.md"] });
  assert.deepEqual(findings(result, linkRules), ["a.md:3:local-target"]);
  assert.deepEqual(result.selection.readDependencies, ["notes/guide.md"]);
  assert.equal(
    createSpellingObserver(root, { maxEnumeratedEntries: 3 })(
      "node_modules/report.txt",
    ),
    undefined,
  );
});

test("a dependency replaced with equal bytes invalidates its observation", (t) => {
  const root = consumer(t, {
    "notes/guide.md": "# Guide\n",
    "replacement.md": "# Guide\n",
  });
  const graph = createLinkGraph(loadConfiguration({ root }), {
    admitBytes() {},
  });
  graph.addDocument("a.md", { generated: [], explicit: [], headings: [] }, [
    { target: "notes/guide.md", fragment: "guide", line: 1, column: 1 },
  ]);
  graph.resolve(() => assert.fail("The known heading should resolve."));
  recheckObservations(graph.observations);
  renameSync(join(root, "replacement.md"), join(root, "notes", "guide.md"));
  assert.throws(() => recheckObservations(graph.observations), {
    code: "DEPENDENCY_CHANGED",
  });
});

test("spelling stops at the first excess entry and closes on write deadlines", (t) => {
  const root = consumer(t, {
    "Docs/B.md": "B",
    "Docs/Alpha.md": "A",
    "Docs/private.tmp": "",
    "Docs/q.txt": "",
    "Docs/z.txt": "",
  });
  const open = fs.opendirSync;
  const streams = [];
  const eager = t.mock.method(fs, "readdirSync");
  try {
    fs.opendirSync = (...args) => {
      const directory = open(...args);
      const read = directory.readSync.bind(directory);
      const close = directory.closeSync.bind(directory);
      const stream = { reads: 0, closes: 0 };
      streams.push(stream);
      directory.readSync = () => {
        stream.reads++;
        return read();
      };
      directory.closeSync = () => {
        stream.closes++;
        return close();
      };
      return directory;
    };
    syncBuiltinESMExports();
    const spelling = (maxEnumeratedEntries) =>
      createSpellingObserver(root, { maxEnumeratedEntries });
    assert.throws(() => spelling(0)("Docs"), { code: "LINK_LIMIT" });
    // The configuration and Docs consume two slots, leaving two for five names.
    assert.throws(() => spelling(4)("Docs/B.md"), { code: "LINK_LIMIT" });
    assert.equal(eager.mock.callCount(), 0);
    assert.deepEqual(streams, [
      { reads: 1, closes: 1 },
      { reads: 3, closes: 1 },
      { reads: 3, closes: 1 },
    ]);

    const expired = new OperationError("EXECUTION_TIMEOUT", "deadline");
    let stopAfter;
    const guard = createLinkTargetGuard(
      root,
      { maxEnumeratedEntries: null },
      {
        checkpoint() {
          if (stopAfter && streams.at(-1)?.reads === stopAfter) throw expired;
        },
      },
    );
    spelling(null)("Docs", (actual, identity) =>
      guard.add([["Docs", { actual, identity }]]),
    );
    guard.recheck();
    // Interrupt after one name and immediately after the root's EOF read.
    for (const reads of [1, 3]) {
      stopAfter = reads;
      const count = streams.length;
      assert.throws(
        () => guard.recheck(),
        (error) => error === expired,
      );
      assert.deepEqual(streams.slice(count), [{ reads, closes: 1 }]);
    }
  } finally {
    eager.mock.restore();
    fs.opendirSync = open;
    syncBuiltinESMExports();
  }
});

test("spelling excludes only the staged entry from the shared budget and index", (t) => {
  const root = consumer(t, {
    "private.tmp": "",
    "Docs/private.tmp": "",
    "Docs/B.md": "B",
  });
  const staged = join(root, "Docs", "private.tmp");
  const spelling = createSpellingObserver(
    root,
    { maxEnumeratedEntries: 4 },
    undefined,
    staged,
  );
  assert.equal(spelling("Docs/B.md"), null);
  assert.equal(spelling("docs/b.md"), "Docs/B.md");
  assert.equal(spelling("Docs/private.tmp"), undefined);
  assert.equal(spelling("Docs/PRIVATE.TMP"), undefined);
  assert.equal(spelling("private.tmp"), null);
  const unlimited = createSpellingObserver(root, {
    maxEnumeratedEntries: null,
  });
  assert.equal(unlimited("Docs/private.tmp"), null);
});

test("spelling snapshots reuse enumeration budgets while checking live components", (t) => {
  const root = consumer(t, { "Docs/B.md": "# B\n", "plain.txt": "data" });
  const spelling = createSpellingObserver(root, { maxEnumeratedEntries: 4 });
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.equal(spelling("Docs/B.md"), null);
    assert.equal(spelling("docs/b.md"), "Docs/B.md");
    assert.equal(spelling("missing.md"), undefined);
    assert.equal(spelling("plain.txt/child.md"), undefined);
  }
  const limited = createSpellingObserver(root, { maxEnumeratedEntries: 3 });
  assert.throws(
    () => limited("Docs/B.md"),
    (error) => error.code === "LINK_LIMIT",
  );
  // Cached names cannot authorize traversal after a real directory becomes a link.
  const outside = consumer(t, { "B.md": "# Outside\n" });
  rmSync(join(root, "Docs"), { recursive: true });
  symlinkSync(outside, join(root, "Docs"), "junction");
  assert.equal(spelling("Docs/B.md"), undefined);
  assert.equal(spelling("docs/b.md"), undefined);
});

test("exact spelling wins over ambiguous case-folded entries", (t) => {
  // JS expands dotted capital I to two code points. Even a case-insensitive
  // Windows directory can hold these distinct names with one lowercase key.
  const first = "İmage.txt";
  const second = "i\u0307mage.txt";
  const ambiguous = "I\u0307MAGE.TXT";
  const root = consumer(t, { [first]: "one", [second]: "two" });
  const names = readdirSync(root);
  assert.ok(names.includes(first) && names.includes(second));
  assert.equal(first.toLowerCase(), second.toLowerCase());
  assert.equal(ambiguous.toLowerCase(), second.toLowerCase());
  const spelling = createSpellingObserver(root, { maxEnumeratedEntries: 3 });
  assert.equal(spelling(first), null);
  assert.equal(spelling(second), null);
  assert.equal(spelling(ambiguous), undefined);
});
