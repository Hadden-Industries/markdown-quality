// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records, paths } from "./cli-events.js";
import test from "node:test";
import { fixtureGit } from "./fixture-git.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import {
  runQuality,
  processLogicalDocument,
  executeQualityRequest,
  validateQualityResult,
} from "../src/quality.js";
import { admitCheckEvidence } from "../src/result-validation.js";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
// Independent spellings: decomposed and composed forms of é.
const D = "é";
const C = "é";
const read = (root, path) => readFileSync(join(root, path), "utf8");

test("preview and write share preparation; preview never writes and writes are idempotent", async (t) => {
  const source = `# Notes\n\nCaf${D} prose and ![Caf${D} sign](notes.md).\n`;
  const root = consumer(t, { "notes.md": source });
  const preview = await runQuality({ root, mode: "normalize", dryRun: true });
  assert.equal(preview.exitCode, 0, JSON.stringify(preview.diagnostics));
  assert.equal(preview.operationStatus, "previewed");
  assert.equal(preview.qualityBasis, "candidate");
  assert.deepEqual(preview.writtenPaths, []);
  assert.deepEqual(
    preview.documentResults.map((r) => r.writeStatus),
    ["not-requested"],
  );
  assert.equal(read(root, "notes.md"), source);
  assert.throws(() => admitCheckEvidence(preview), /read-only check/u);
  const applied = await runQuality({ root, mode: "normalize" });
  assert.equal(applied.exitCode, 0);
  assert.equal(applied.qualityBasis, "applied");
  assert.deepEqual(applied.writtenPaths, ["notes.md"]);
  // The preview is not write authority, but identical preimages propose identical edits.
  assert.deepEqual(applied.proposedChanges, preview.proposedChanges);
  assert.deepEqual(
    applied.proposedChanges.map((c) => [c.kind, c.sourceLine, c.sourceColumn]),
    [
      ["prose-nfc", 3, 4],
      // Columns count UTF-16 units; the earlier decomposed é occupies two.
      ["prose-nfc", 3, 22],
    ],
  );
  assert.equal(
    read(root, "notes.md"),
    `# Notes\n\nCaf${C} prose and ![Caf${C} sign](notes.md).\n`,
  );
  const again = await runQuality({ root, mode: "normalize" });
  assert.deepEqual(again.writtenPaths, []);
  assert.deepEqual(again.proposedChanges, []);
  assert.equal((await runQuality({ root })).exitCode, 0);
});

test("format and normalize compose in either order and check stays authoritative", async (t) => {
  const mixed = `# Notes\n\n*   Caf${D} item\n`;
  const canonical = `# Notes\n\n- Caf${C} item\n`;
  for (const order of [
    ["format", "normalize"],
    ["normalize", "format"],
  ]) {
    const root = consumer(t, { "a.md": mixed });
    const first = await runQuality({ root, mode: order[0] });
    assert.equal(
      first.exitCode,
      0,
      `${order[0]} ${JSON.stringify(first.diagnostics)}`,
    );
    assert.equal(first.qualityStatus, "findings");
    // The other condition remains reported at its original severity.
    const between = await runQuality({ root });
    assert.equal(between.exitCode, 1);
    assert.deepEqual(
      between.diagnostics.map((d) => d.rule),
      [order[0] === "format" ? "quality/non-nfc-prose" : "layout"],
    );
    const second = await runQuality({ root, mode: order[1] });
    assert.equal(second.exitCode, 0);
    assert.equal(read(root, "a.md"), canonical);
    assert.equal((await runQuality({ root })).exitCode, 0);
    for (const mode of order)
      assert.deepEqual((await runQuality({ root, mode })).writtenPaths, []);
  }
});

test("normalize refuses unrelated blockers, strict warnings and disabled NFC policy", async (t) => {
  const blocked = consumer(t, {
    "a.md": `# A\n\nCaf${D} [gone](missing.md).\n`,
  });
  const refused = await runQuality({ root: blocked, mode: "normalize" });
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.operationStatus, "refused");
  assert.equal(refused.documentResults[0].writeStatus, "refused");
  assert.equal(read(blocked, "a.md"), `# A\n\nCaf${D} [gone](missing.md).\n`);
  const strict = consumer(t, { "a.md": `# A.\n\nCaf${D}.\n` });
  assert.equal(
    (await runQuality({ root: strict, mode: "normalize", strict: true }))
      .exitCode,
    1,
  );
  assert.equal(
    (await runQuality({ root: strict, mode: "normalize" })).exitCode,
    0,
  );
  const off = consumer(
    t,
    { "a.md": `# A\n\nCaf${D}.\n` },
    { lint: { "quality/non-nfc-prose": "off" } },
  );
  const policy = await runQuality({ root: off, mode: "normalize" });
  assert.equal(policy.exitCode, 1);
  assert.equal(policy.refusals[0].code, "NFC_RULE_DISABLED");
  assert.equal(policy.qualityStatus, "not-checked");
  assert.equal(read(off, "a.md"), `# A\n\nCaf${D}.\n`);
  // Info and warn severities still permit an explicit request.
  const info = consumer(
    t,
    { "a.md": `# A\n\nCaf${D}.\n` },
    { lint: { "quality/non-nfc-prose": "info" } },
  );
  assert.equal(
    (await runQuality({ root: info, mode: "normalize" })).exitCode,
    0,
  );
  assert.equal(read(info, "a.md"), `# A\n\nCaf${C}.\n`);
});

test("anchor changes require update-links and repair only selected supported references", async (t) => {
  const files = {
    "a.md": `# Caf${D}\n\n## Caf${C}\n\nSee [first](#caf${D}) and [second](#caf${C}).\n`,
    "b.md": `# B\n\n[ref][a]\n\n[a]: a.md#caf${D}\n`,
    "notes/c.md": `# C\n\nLink to [a](../a.md#cafe%CC%81) uses encoding.\n`,
  };
  const root = consumer(t, files);
  const unflagged = await runQuality({ root, mode: "normalize" });
  assert.equal(unflagged.exitCode, 1);
  assert.equal(
    unflagged.refusals[0].code,
    "ANCHOR_CHANGE_REQUIRES_UPDATE_LINKS",
  );
  // Old and new anchors include the suffix cascade on the unchanged heading.
  assert.deepEqual(
    unflagged.anchorChanges.map((a) => [a.headingOrdinal, a.newAnchor]),
    [
      [1, `caf${C}`],
      [2, `caf${C}-1`],
    ],
  );
  assert.equal(unflagged.backlinkCoverage.externalReferences, "unverified");
  for (const [path, bytes] of Object.entries(files))
    assert.equal(read(root, path), bytes);
  // A required edit outside the selected write set refuses the whole batch.
  const scoped = await runQuality({
    root,
    mode: "normalize",
    updateLinks: true,
    files: ["a.md", "b.md"],
  });
  assert.equal(scoped.exitCode, 1);
  assert.deepEqual(scoped.selection.readDependencies, []);
  assert.deepEqual(
    scoped.refusals.map((r) => [r.code, r.path]),
    [["OUT_OF_SCOPE_REFERENCE", "notes/c.md"]],
  );
  const updated = await runQuality({
    root,
    mode: "normalize",
    updateLinks: true,
  });
  assert.equal(updated.exitCode, 0, JSON.stringify(updated.refusals));
  assert.deepEqual(updated.writtenPaths, ["a.md", "b.md", "notes/c.md"]);
  assert.equal(
    read(root, "a.md"),
    `# Caf${C}\n\n## Caf${C}\n\nSee [first](#caf${C}) and [second](#caf${C}-1).\n`,
  );
  assert.equal(read(root, "b.md"), `# B\n\n[ref][a]\n\n[a]: a.md#caf${C}\n`);
  assert.equal(
    read(root, "notes/c.md"),
    `# C\n\nLink to [a](../a.md#caf%C3%A9) uses encoding.\n`,
  );
  assert.deepEqual(
    [...new Set(updated.proposedChanges.map((c) => c.kind))].sort(),
    ["local-fragment", "prose-nfc"],
  );
  assert.equal((await runQuality({ root })).exitCode, 0);
});

test("raw HTML dependencies on changed anchors are recognized but never rewritten", async (t) => {
  const root = consumer(t, {
    "a.md": `# Caf${D}\n`,
    "b.md": `# B\n\n<a href="a.md#caf${D}">menu</a>\n`,
  });
  const report = await runQuality({
    root,
    mode: "normalize",
    updateLinks: true,
  });
  assert.equal(report.exitCode, 1);
  assert.deepEqual(
    report.refusals.map((r) => [r.code, r.path, r.line]),
    [["PROTECTED_HTML_REFERENCE", "b.md", 3]],
  );
  assert.equal(read(root, "a.md"), `# Caf${D}\n`);
});

test("logical normalization returns candidate bytes and never writes the checkout", async (t) => {
  const root = consumer(t, { "doc.md": "# Placeholder\n" });
  const content = Buffer.from(`# Doc\n\nCaf${D}.\n`);
  const logical = await processLogicalDocument({
    root,
    mode: "normalize",
    path: "doc.md",
    content,
  });
  assert.equal(logical.exitCode, 0, JSON.stringify(logical.diagnostics));
  assert.equal(
    Buffer.from(logical.document.contentBase64, "base64").toString(),
    `# Doc\n\nCaf${C}.\n`,
  );
  assert.deepEqual(logical.writtenPaths, []);
  assert.equal(read(root, "doc.md"), "# Placeholder\n");
  const preview = await executeQualityRequest({
    root,
    mode: "normalize",
    dryRun: true,
    document: {
      path: "doc.md",
      requestId: "r1",
      contentBase64: content.toString("base64"),
    },
  });
  assert.equal(preview.operationStatus, "previewed");
  assert.equal(
    Buffer.from(preview.document.contentBase64, "base64").toString(),
    content.toString(),
  );
  await assert.rejects(
    executeQualityRequest({ root, mode: "normalize" }),
    /never writes checkouts/u,
  );
});

test("the CLI exposes normalize, preview and update-links with explicit flag admission", (t) => {
  const root = consumer(t, {
    "package.json": "{}\n",
    "a.md": `# A\n\nCaf${D}.\n`,
  });
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      encoding: args.includes("--ndjson") ? "buffer" : "utf8",
      timeout: fixtureCommandTimeoutMs,
    });
  const preview = run("normalize", "--dry-run", "--ndjson", "a.md");
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(
    readEvents(preview).at(-1).type,
    "normalization-preview-terminal",
  );
  assert.equal(read(root, "a.md"), `# A\n\nCaf${D}.\n`);
  const rejected = run("check", "--update-links", "--ndjson");
  assert.equal(rejected.status, 2);
  assert.equal(readEvents(rejected).at(-1).code, "CLI_INPUT");
  const invalid = run("check", "--update-links");
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /only to normalize/u);
  const human = run("normalize", "--write", "a.md");
  assert.equal(human.status, 0, human.stdout);
  assert.match(human.stderr, /normalize completed; quality clean \(applied\)/u);
  assert.equal(read(root, "a.md"), `# A\n\nCaf${C}.\n`);
  const empty = run("normalize", "--write", "--files-json", "[]", "--ndjson");
  assert.equal(empty.status, 2);
  assert.equal(readEvents(empty).at(-1).code, "CLI_INPUT");
  writeFileSync(join(root, "b.md"), `# B\n\nCaf${D}.\n`);
  const literal = run("normalize", "--write", "--ndjson", "--", "b.md");
  assert.equal(literal.status, 0, literal.stdout);
  assert.deepEqual(paths(readEvents(literal), "written"), ["b.md"]);
  const stdin = spawnSync(
    process.execPath,
    [cli, "normalize", "--stdin", "--stdin-filepath", "generated.md"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
      input: `# G\n\nCaf${D}.\n`,
    },
  );
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.equal(stdin.stdout, `# G\n\nCaf${C}.\n`);
  assert.equal(existsSync(join(root, "generated.md")), false);
});

test("normalize dry-run succeeds and validates under a foreign-realm structuredClone", async (t) => {
  const parseForeign = runInNewContext("JSON.parse");
  t.mock.method(globalThis, "structuredClone", (value) =>
    parseForeign(JSON.stringify(value)),
  );
  const root = consumer(t, {
    "a.md": `| A |\n| :- |\n| Caf${D} |\n`,
  });
  const preview = await runQuality({
    root,
    mode: "normalize",
    dryRun: true,
    files: ["a.md"],
  });
  assert.equal(preview.exitCode, 0, JSON.stringify(preview.refusals));
  assert.equal(preview.operationStatus, "previewed");
  assert.deepEqual(preview.refusals, []);
  assert.equal(preview.proposedChanges.length, 1);
  assert.equal(validateQualityResult(preview), preview);
});

/** Exercise both the worker preview and the in-process guarded CLI writer. */
function normalizeCli(root, status, ...args) {
  const child = spawnSync(
    process.execPath,
    [cli, "normalize", "--update-links", "--ndjson", ...args],
    {
      cwd: root,
      windowsHide: true,
      encoding: "buffer",
      timeout: fixtureCommandTimeoutMs,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
      ),
    },
  );
  assert.ifError(child.error);
  assert.equal(child.status, status, child.stdout + child.stderr);
  return readEvents(child, { operation: "normalize" });
}

for (const checkout of [true, false])
  test(
    "named backlink scope in " + (checkout ? "Git" : "standalone") + " root",
    (t) => {
      const original = "# Caf" + D + "\n\n`Caf" + D + "`\n";
      const incoming = "[See](a.md#cafe%CC%81)\n";
      const root = consumer(
        t,
        { "a.md": original, LICENSE: incoming, "peer.md": "_drift_\n" },
        { include: ["**/*.md", "LICENSE", "**/*.tmp"] },
      );
      if (checkout) fixtureGit(root, "init", "-q");
      for (const effect of ["--dry-run", "--write"]) {
        const refusal = normalizeCli(root, 1, effect, "a.md");
        assert.deepEqual(
          records(refusal, "refusal").map((r) => [r.code, r.path]),
          [["OUT_OF_SCOPE_REFERENCE", "LICENSE"]],
        );
        assert.deepEqual(refusal.at(-1).backlinkCoverage, {
          inventoriedDocuments: "3",
          externalReferences: "unverified",
        });
        assert.deepEqual(paths(refusal, "written"), []);
        assert.equal(read(root, "a.md"), original);
        assert.equal(read(root, "LICENSE"), incoming);
      }
      const files = ["a.md", "LICENSE"];
      if (checkout) {
        const preflight = normalizeCli(
          root,
          1,
          "--write",
          "--preflight=repository",
          ...files,
        );
        assert.deepEqual(
          records(preflight, "diagnostic").map((d) => d.path),
          ["peer.md"],
        );
        assert.deepEqual(paths(preflight, "written"), []);
      }
      const preview = normalizeCli(root, 0, "--dry-run", ...files);
      assert.equal(read(root, "a.md"), original);
      assert.equal(read(root, "LICENSE"), incoming);
      const applied = normalizeCli(root, 0, "--write", ...files);
      const identity = ({
        path,
        sourceSha256,
        sourceByteLength,
        candidateSha256,
        candidateByteLength,
        changed,
      }) => [
        path,
        sourceSha256,
        sourceByteLength,
        candidateSha256,
        candidateByteLength,
        changed,
      ];
      assert.deepEqual(
        records(applied, "candidate").map(identity),
        records(preview, "candidate").map(identity),
      );
      assert.deepEqual(paths(applied, "written"), ["LICENSE", "a.md"]);
      assert.equal(read(root, "a.md"), "# Caf" + C + "\n\n`Caf" + D + "`\n");
      assert.equal(read(root, "LICENSE"), "[See](a.md#caf%C3%A9)\n");
      assert.equal(read(root, "peer.md"), "_drift_\n");
      writeFileSync(join(root, ".markdown-quality.json"), "{}");
      assert.deepEqual(
        paths(normalizeCli(root, 2, "--write", ...files), "written"),
        [],
      );
    },
  );

test("unchanged anchors require no reverse traversal even for an NFC edit", (t) => {
  const root = consumer(
    t,
    { "a.md": "Caf" + D + ".\n", "other.md": "Unrelated.\n" },
    { analyzerLimits: { maxEnumeratedEntries: 1 } },
  );
  for (const effect of ["--dry-run", "--write"]) {
    const result = normalizeCli(root, 0, effect, "a.md");
    assert.equal(result.at(-1).backlinkCoverage, null);
    assert.deepEqual(paths(result, "dependency"), []);
  }
  assert.equal(read(root, "a.md"), "Caf" + C + ".\n");
});

test("preflight and reverse inventory charge each peer and forward dependency once", (t) => {
  const files = {
    "a.md": "# Caf" + D + "\n\n[See](hidden.md#topic)\n",
    "peer.md": "[See](a.md#caf%C3%A9)\n",
    "hidden.md": "# Topic\n",
  };
  const bytes = Object.values(files).reduce(
    (n, s) => n + Buffer.byteLength(s),
    0,
  );
  const config = {
    exclude: ["hidden.md"],
    analyzerLimits: {
      maxReadDependencyDocuments: 1,
      maxTotalDocumentBytes: bytes,
    },
  };
  const root = consumer(t, files, config);
  fixtureGit(root, "init", "-q");
  const args = ["--preflight", "repository", "a.md"];
  const exact = normalizeCli(root, 0, "--dry-run", ...args);
  assert.deepEqual(paths(exact, "dependency"), ["hidden.md"]);
  assert.equal(exact.at(-1).backlinkCoverage.inventoriedDocuments, "3");
  assert.deepEqual(records(exact, "diagnostic"), []);
  config.analyzerLimits.maxTotalDocumentBytes--;
  writeFileSync(join(root, ".markdown-quality.json"), JSON.stringify(config));
  const over = normalizeCli(root, 2, "--write", ...args);
  assert.equal(over.at(-1).code, "BATCH_LIMIT");
  assert.equal(read(root, "a.md"), files["a.md"]);
});

test("either policy can require a backlink read but both must permit an edit", (t) => {
  const original = "# Caf" + D + "\n";
  const incoming = "[See][topic]\n\n[topic]: a.md#cafe%CC%81\n";
  const optIn = { include: ["**/*.md", "LICENSE"] };
  for (const [base, override] of [
    [optIn, {}],
    [{}, optIn],
  ]) {
    const root = consumer(
      t,
      {
        "a.md": original,
        LICENSE: incoming,
        "override.json": JSON.stringify(override),
      },
      base,
    );
    const args = ["--config", "override.json", "a.md"];
    const refused = normalizeCli(root, 1, "--dry-run", ...args);
    assert.deepEqual(
      records(refused, "refusal").map((r) => [r.code, r.path]),
      [["OUT_OF_SCOPE_REFERENCE", "LICENSE"]],
    );
    assert.deepEqual(paths(refused, "dependency"), ["LICENSE"]);
    assert.deepEqual(
      paths(normalizeCli(root, 2, "--write", ...args, "LICENSE"), "written"),
      [],
    );
    assert.equal(read(root, "a.md"), original);
    assert.equal(read(root, "LICENSE"), incoming);
  }
});

test("excluded backlink reads honor HTML protection and never expand preflight effects", (t) => {
  const files = {
    "a.md": "# Caf" + D + "\n",
    "excluded.md": "[See](a.md#cafe%CC%81)\n",
    "html.md": '<a href="a.md#cafe%CC%81">See</a>\n',
  };
  const root = consumer(t, files, { exclude: ["excluded.md", "html.md"] });
  fixtureGit(root, "init", "-q");
  const refusal = normalizeCli(
    root,
    1,
    "--write",
    "--preflight=repository",
    "a.md",
  );
  assert.deepEqual(
    records(refusal, "refusal").map((r) => [r.code, r.path]),
    [
      ["OUT_OF_SCOPE_REFERENCE", "excluded.md"],
      ["PROTECTED_HTML_REFERENCE", "html.md"],
    ],
  );
  assert.deepEqual(paths(refusal, "written"), []);
  for (const [name, bytes] of Object.entries(files))
    assert.equal(read(root, name), bytes);
});
