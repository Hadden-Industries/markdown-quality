// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { processLogicalDocument, runQuality } from "../src/quality.js";
import { consumer } from "./helpers.js";

const decomposed = "Cafe\u0301";
const metadata = `---\ntitle: ${decomposed}  \n---\n\n`;
const literal = `\`\`\`text\n${decomposed}  \n \n\`\`\`\n`;

const candidateBytes = (report) =>
  Buffer.from(report.document.contentBase64, "base64");
const diagnosticTuples = (diagnostics) =>
  diagnostics.map(({ source, rule, severity, line, column }) => [
    source,
    rule,
    severity,
    line,
    column,
  ]);

test("SDK formatting preserves opaque bytes while canonicalizing authored prose and GFM", async (t) => {
  const root = consumer(t);
  const source = `${metadata}# Notes\n\nFirst sentence. Second sentence.\n\n+ [X] Complete\n\n${literal}`;
  const expected = `${metadata}# Notes\n\nFirst sentence.\nSecond sentence.\n\n- [x] Complete\n\n${literal}`;
  const report = await processLogicalDocument({
    root,
    path: "notes.md",
    mode: "format",
    content: Buffer.from(source),
  });
  assert.equal(report.exitCode, 0, JSON.stringify(report));
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.writtenPaths, []);
  const actual = candidateBytes(report);
  assert.deepEqual(actual, Buffer.from(expected));

  // The byte assertion must reject a plausible printer that trims a code row.
  const trimmedLiteral = expected.replace(
    literal,
    literal.replace("  \n", "\n"),
  );
  assert.throws(() => assert.deepEqual(actual, Buffer.from(trimmedLiteral)), {
    code: "ERR_ASSERTION",
  });
});

test("SDK normalization preserves layout and retargets a reference after a heading collision", async (t) => {
  const path = "notes.md";
  const original = "# Stored copy\n";
  const root = consumer(t, { [path]: original });
  // A printer would split this pair. NFC and link repair must leave it fused.
  const fused = "First sentence. Second sentence.";
  const request = {
    root,
    path,
    mode: "normalize",
    content: Buffer.from(
      `${metadata}# Café\n\n## ${decomposed}\n\n${fused}\n\n[Second section][section]\n\n[section]: #cafe\u0301\n\n${literal}`,
    ),
  };
  const refused = await processLogicalDocument(request);
  assert.equal(refused.exitCode, 1, JSON.stringify(refused));
  assert.deepEqual(
    refused.refusals.map(({ code }) => code),
    ["ANCHOR_CHANGE_REQUIRES_UPDATE_LINKS"],
  );

  const report = await processLogicalDocument({
    ...request,
    updateLinks: true,
  });
  assert.equal(report.exitCode, 0, JSON.stringify(report));
  assert.deepEqual(
    report.anchorChanges.map(({ headingOrdinal, newAnchor }) => [
      headingOrdinal,
      newAnchor,
    ]),
    [[2, "café-1"]],
  );
  assert.deepEqual(
    candidateBytes(report),
    Buffer.from(
      `${metadata}# Café\n\n## Café\n\n${fused}\n\n[Second section][section]\n\n[section]: #café-1\n\n${literal}`,
    ),
  );
  assert.deepEqual(report.writtenPaths, []);
  assert.equal(readFileSync(join(root, path), "utf8"), original);
});

test("hidden authored files participate in ordered diagnostics and block the whole write", async (t) => {
  const outline = ".notes/outline.md";
  // The writable document must sort before the error to expose an early write.
  const first = "!README.md";
  const files = {
    [first]: "First sentence. Second sentence.\n",
    [outline]: "# Scope.\n\n### Gap\n",
  };
  const root = consumer(t, files);
  const report = await runQuality({ root, mode: "format" });
  assert.equal(report.exitCode, 1, JSON.stringify(report));
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.selection.files, [first, outline]);
  const [firstResult] = report.documentResults;
  assert.equal(firstResult.path, first);
  assert.equal(firstResult.candidate.changed, true);
  assert.equal(firstResult.writeStatus, "refused");
  assert.deepEqual(
    report.diagnostics.map(({ path }) => path),
    [outline, outline],
  );
  const actual = diagnosticTuples(report.diagnostics);
  const punctuation = [
    "quality",
    "quality/heading-trailing-punctuation",
    "warning",
    1,
    1,
  ];
  const headingJump = ["markdown", "markdown/heading-increment", "error", 3, 1];
  assert.deepEqual(actual, [punctuation, headingJump]);

  const misplacedJump = [
    "markdown",
    "markdown/heading-increment",
    "error",
    2,
    1,
  ];
  for (const changed of [[punctuation], [punctuation, misplacedJump]])
    assert.throws(() => assert.deepEqual(actual, changed), {
      code: "ERR_ASSERTION",
    });
  assert.deepEqual(report.writtenPaths, []);
  for (const [path, original] of Object.entries(files))
    assert.equal(readFileSync(join(root, path), "utf8"), original);
});

test("decoded link spellings cannot crash rendering or authorize edits without ranges", async (t) => {
  const root = consumer(t);
  const request = { root, path: "notes.md" };
  for (const text of [
    "See \\[https://example.org\\]\n",
    "Escaped http\\://localhost:3000\n",
    "Contact [person@example.org]\n",
    "# Contact [person@example.org]\n",
  ]) {
    const report = await processLogicalDocument({
      ...request,
      content: Buffer.from(text),
      mode: "check",
    });
    assert.deepEqual(report.errors, [], text);
  }
  const content = Buffer.from("# Title\n\nCafe\u0301 [person@example.org]\n");
  const checked = await processLogicalDocument({
    ...request,
    content,
    mode: "check",
  });
  assert.ok(
    checked.diagnostics.some(
      (d) => d.rule === "quality/non-nfc-prose" && d.line === 3,
    ),
  );
  const normalized = await processLogicalDocument({
    ...request,
    content,
    mode: "normalize",
  });
  assert.ok(
    normalized.refusals.some((item) => item.code === "UNMAPPABLE_PROSE"),
  );
  assert.deepEqual(normalized.writtenPaths, []);
});

test("recovered URL spans affect only prose diagnostics, not the authority to edit", async (t) => {
  const root = consumer(t);
  const check = async (text) =>
    processLogicalDocument({
      root,
      path: "notes.md",
      mode: "check",
      content: Buffer.from(text),
    });
  for (const prefix of [
    "See [https://example.com/",
    "See [https\\://example.com/",
    "See &amp; [https://example.com/",
  ]) {
    const checked = await check(prefix + "x".repeat(130) + "].\n");
    assert.deepEqual(checked.errors, []);
    assert.ok(
      !checked.diagnostics.some(
        (item) => item.rule === "quality/long-prose-line",
      ),
    );
  }
  const mixed = await check(
    "> This is\n> my text [person@example.org] <br />\n",
  );
  assert.deepEqual(mixed.errors, []);
  assert.ok(mixed.diagnostics.some((d) => d.rule === "wrap" && d.line === 2));
});

test("SDK check and format keep the authored diagnostic line for an uneditable sentence boundary", async (t) => {
  const root = consumer(t);
  const content = Buffer.from(
    "# Heading\n\nBonjour à tous. Ça va bien! 漢字です。次の文です。 Ελληνικά. Άλλη πρόταση.\n",
  );
  for (const mode of ["check", "format"]) {
    const report = await processLogicalDocument({
      root,
      path: "multilingual.md",
      mode,
      content,
    });
    assert.equal(report.exitCode, 1, JSON.stringify(report.errors));
    assert.deepEqual(report.errors, []);
    assert.deepEqual(diagnosticTuples(report.diagnostics), [
      ["sentence", "fused", "error", 3, 1],
    ]);
    assert.deepEqual(report.writtenPaths, []);
    if (mode === "format") assert.deepEqual(candidateBytes(report), content);
  }
});

test("recovered prose does not make the preceding literal-only row sentence text", async (t) => {
  const root = consumer(t);
  const content = Buffer.from(
    '> This is <span\n> class="blue">\n> [x@a.com]</span>\n',
  );
  const report = await processLogicalDocument({
    root,
    content,
    path: "notes.md",
    mode: "check",
  });
  assert.deepEqual(report.errors, []);
  assert.ok(!report.diagnostics.some((d) => d.rule === "wrap" && d.line === 2));
});

test("display formulas preserve internal spaces and lines while adjoining prose is formatted", async (t) => {
  const root = consumer(t);
  const formula =
    "$$\nx^2  +  y^2 = z^2\na = {}_bX_*c  \nb = z^2\t\nalpha. Beta.\n$$";
  for (const eol of ["\n", "\r\n"]) {
    const before = (formula + "\n\nOne sentence. Two sentences.\n").replaceAll(
      "\n",
      eol,
    );
    const report = await processLogicalDocument({
      root,
      mode: "format",
      path: "proof.md",
      content: Buffer.from(before),
    });
    assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
    const output = candidateBytes(report).toString();
    assert.ok(
      output
        .replaceAll("\r\n", "\n")
        .startsWith(formula + "\n\nOne sentence.\nTwo sentences."),
    );
    const checked = await processLogicalDocument({
      root,
      mode: "check",
      path: "proof.md",
      content: Buffer.from(output),
    });
    assert.deepEqual(checked.errors, []);
    assert.ok(
      !checked.diagnostics.some(({ rule }) => rule === "trailing-whitespace"),
    );
  }
});

test("SDK formatting preserves a leading list code block at a wide tab width", async (t) => {
  const root = consumer(t, {}, { layout: { tabWidth: 4 } });
  const report = await processLogicalDocument({
    root,
    mode: "format",
    path: "example.md",
    content: Buffer.from("- ~~~js\n  const value = 1;  \n  ~~~\n\n  Result.\n"),
  });
  assert.equal(report.exitCode, 0, JSON.stringify(report.errors));
  assert.equal(
    candidateBytes(report).toString(),
    "- \x60\x60\x60js\n  const value = 1;  \n  \x60\x60\x60\n\n    Result.\n",
  );
});
