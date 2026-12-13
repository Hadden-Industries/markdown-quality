// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentAnalyzer } from "../src/document-analysis.js";
import { loadConfiguration } from "../src/configuration.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { processLogicalDocument } from "../src/quality.js";
import { consumer } from "./helpers.js";

test("first-party sentence checks return explicit receipts for clean, empty and dirty documents", async (t) => {
  const root = consumer(t);
  const analyzer = createDocumentAnalyzer(
    loadConfiguration({ root }),
    resolveEngineTool(),
  );
  t.after(() => analyzer.close());
  const { checks } = await analyzer.precheck([
    "First sentence. Second sentence.\n",
    "Alpha.\n",
    "",
  ]);
  assert.equal(checks.length, 3);
  assert.deepEqual(
    checks.map(({ report }) => report.wouldReformat),
    [true, false, false],
  );
  assert.deepEqual(
    checks.map(({ report }) =>
      report.diagnostics.map(({ line, rule }) => [line, rule]),
    ),
    [[[1, "fused"]], [], []],
  );
});

test("consumer EditorConfig cannot change the shipped sentence policy", async (t) => {
  const root = consumer(t, {
    ".editorconfig": "[*]\nend_of_line = crlf\nmax_line_length = 1\n",
  });
  const result = await processLogicalDocument({
    root,
    path: "test.md",
    content: Buffer.from("# Heading\n\nOne sentence. Another sentence.\n"),
    mode: "format",
  });
  assert.equal(result.exitCode, 0, JSON.stringify(result.errors));
  assert.equal(
    Buffer.from(result.document.contentBase64, "base64").toString("utf8"),
    "# Heading\n\nOne sentence.\nAnother sentence.\n",
  );
});
