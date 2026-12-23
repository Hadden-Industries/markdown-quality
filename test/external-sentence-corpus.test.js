// SPDX-License-Identifier: AGPL-3.0-only
// node --test test/external-sentence-corpus.test.js
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { parse, postprocess, preprocess } from "micromark";
import { math } from "micromark-extension-math";
import { processLogicalDocument } from "../src/quality.js";
import { compareCase } from "../scripts/compare-formatters.mjs";
import { fixtures } from "../scripts/formatter-oracle-cases.mjs";
import { literalInputs } from "../scripts/formatter-oracle-literals.mjs";
import { sentenceExamples } from "../scripts/formatter-oracle-sentences.mjs";
import { externalCases, gum, mdreflow } from "./external-sentence-corpus.js";
import { replaceFirst } from "./helpers.js";

function gitBlob(text) {
  return createHash("sha1")
    .update("blob " + Buffer.byteLength(text) + "\0")
    .update(text)
    .digest("hex");
}

test("the fixture notice covers both snapshots and every original GUM work", () => {
  const read = (file) =>
    readFileSync(
      new URL("./fixtures/sentence-boundaries/" + file, import.meta.url),
      "utf8",
    );
  const notice = read("NOTICE.txt");
  for (const corpus of [gum, mdreflow]) {
    assert.ok(notice.includes(corpus.commit));
    assert.ok(notice.includes(corpus.license));
  }
  assert.ok(notice.includes(gum.sha256));
  assert.ok(
    read("LICENSE-GUM.txt").includes("Attribution-NonCommercial-ShareAlike"),
  );
  assert.ok(read("LICENSE-mdreflow.txt").includes("Apache License"));
  const credits = read("GUM-sources.txt");
  for (const doc of gum.documents)
    assert.ok(
      credits.includes(
        [doc.id, doc.title, doc.author, doc.sourceURL].join("\n"),
      ),
      doc.id,
    );
});

test("all default mdreflow pairs recover their upstream Git blobs", () => {
  assert.equal(mdreflow.pairs.length, 38);
  for (const row of mdreflow.pairs) {
    assert.equal(gitBlob(row.input), row.inputBlob, row.name);
    assert.equal(gitBlob(row.expected), row.expectedBlob, row.name);
  }
});

test("GUM keeps the source occurrence and document of every deduplicated sentence", () => {
  assert.equal(gum.documents.length, 30);
  assert.equal(gum.texts.length, 1431);
  assert.equal(new Set(gum.texts).size, 1431);
  const ids = new Set(),
    used = new Set();
  for (const doc of gum.documents) {
    assert.ok(doc.author && doc.title && doc.sourceURL, doc.id);
    for (const paragraph of doc.paragraphs)
      for (const { id, text } of paragraph) {
        assert.ok(id.startsWith(doc.id + "-") && !ids.has(id), id);
        ids.add(id);
        assert.ok(Number.isInteger(text) && gum.texts[text]?.length, id);
        used.add(text);
      }
  }
  assert.equal(ids.size, 1464);
  assert.equal(used.size, gum.texts.length);
});

test("external inputs are unique across corpora and the permanent oracle", () => {
  const inputs = new Set(
    [...fixtures, ...sentenceExamples]
      .map((x) => x.input)
      .concat(literalInputs),
  );
  const ids = new Set();
  for (const { input, id, origins } of externalCases()) {
    assert.ok(!inputs.has(input), id);
    inputs.add(input);
    for (const origin of origins) {
      assert.ok(!ids.has(origin), origin);
      ids.add(origin);
    }
  }
  assert.equal(ids.size, 38 + 1464 + 897);
});

test("external sentences preserve Markdown, converge and keep every exact Snapper match", async (t) => {
  // The historical WASM loader retains its first instance. Give the
  // benchmark its own module cache even with test isolation disabled.
  const worker = new Worker(
    new URL("./external-sentence-benchmark.mjs", import.meta.url),
  );
  let report;
  worker.once("message", (result) => {
    report = result;
  });
  const [code] = await once(worker, "exit");
  assert.equal(code, 0);
  assert.ok(report, "No external comparison result");
  const { results, failures } = report;
  assert.deepEqual(failures, []);
  for (const [kind, count, occurrences] of [
    ["markdown", 38, 38],
    ["single", 1431, 1464],
    ["pair", 892, 897],
  ]) {
    const row = results[kind];
    assert.equal(row.distinct, count);
    assert.equal(row.occurrences, occurrences);
    assert.deepEqual(row.referenceOnly, [], kind);
    assert.deepEqual(row.missing, [], kind);
    assert.deepEqual(row.additional, [], kind);
    if (row.unaligned.length)
      t.diagnostic(
        kind +
          " — " +
          JSON.stringify({
            unaligned: row.unaligned,
          }),
      );
    assert.equal(
      row.both + row.candidateOnly.length + row.neither.length,
      count,
    );
    t.diagnostic(
      kind +
        " — " +
        (row.both + row.candidateOnly.length) +
        "/" +
        count +
        " exact external matches, " +
        row.neither.length +
        " shared differences",
    );
  }

  // Line endings, nested containers and post-definition prose follow
  // the v5 contract. Other dialects are outside the Markdown grammar.
  // Two cases need the full printer below to normalize hard breaks.
  const allowed = new Set(
    [
      "crlf",
      "deep-nesting-passthrough",
      "link-ref-def-no-blank",
      "directive-fence",
      "hugo-shortcodes",
      "mdx-import-export",
      "hard-breaks",
      "block-interrupt-escape",
    ].map((name) => "mdreflow/" + name),
  );
  assert.deepEqual(
    results.markdown.neither.filter((id) => !allowed.has(id)),
    [],
  );
  // A new structural difference must not silently bypass break checks.
  const unaligned = new Set([
    "mdreflow/deep-nesting-passthrough",
    "mdreflow/hard-breaks",
    "mdreflow/block-interrupt-escape",
  ]);
  for (const row of Object.values(results))
    assert.deepEqual(
      row.unaligned.filter((id) => !unaligned.has(id)),
      [],
    );
});

test("hard breaks and literal block starters survive the complete document pipeline", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const name of ["hard-breaks", "block-interrupt-escape"]) {
    const { input, expected } = mdreflow.pairs.find((row) => row.name === name);
    // The other tool escapes a number alone on its line. GFM does not need that,
    // so ours adds no backslash and keeps an authored one.
    const target =
      name === "block-interrupt-escape"
        ? replaceFirst(expected, "1\\.", "1.")
        : expected;
    for (const [source, output] of [
      [input, target],
      [target, target],
      [expected, expected],
    ])
      for (const mode of ["check", "format"]) {
        const result = await processLogicalDocument({
          root,
          mode,
          path: "docs/continuation.md",
          content: Buffer.from(source),
        });
        assert.deepEqual(result.errors, [], name);
        assert.deepEqual(result.writtenPaths, [], name);
        const changed = mode === "check" && source !== output;
        assert.equal(result.exitCode, changed ? 1 : 0, name);
        assert.deepEqual(
          result.diagnostics.map((t) => t.rule),
          changed ? ["layout", "trailing-whitespace"] : [],
          name,
        );
        assert.equal(
          Buffer.from(result.document.contentBase64, "base64").toString(),
          mode === "check" ? source : output,
          name,
        );
      }
  }
});

test("collapsing TOML metadata into prose fails preservation on either side", async () => {
  const row = externalCases().find(
    (row) => row.id === "mdreflow/toml-front-matter",
  );
  const collapse = (text) => ({
    output: text.replace(
      /^[\s\S]*?\n\+\+\+\n/u,
      (block) => block.trimEnd().replaceAll("\n", " ") + "\n",
    ),
  });
  const unchanged = (output) => ({ output });
  const result = await compareCase(row, collapse, collapse);
  for (const side of [result.reference, result.candidate]) {
    assert.equal(side.status, "completed");
    assert.equal(side.preserved, false);
  }
  const clean = await compareCase(row, unchanged, () => row.expected);
  assert.equal(clean.reference.preserved, true);
  assert.equal(clean.candidate.preserved, true);
});

test("the Markdown printer and sentence stage preserve shared inline math spans", async () => {
  // Consult the development parser only on shared syntax. It also
  // recognizes dollar forms that the sentence policy treats as prices.
  function expressions(source) {
    const events = postprocess(
      parse({ extensions: [math()] })
        .document()
        .write(preprocess()(source, undefined, true)),
    );
    return events
      .filter(([kind, token]) => kind === "enter" && token.type === "mathText")
      .map(([, token, context]) => context.sliceSerialize(token));
  }
  const spans = ["$E = mc^2. Extra terms$", "$x  +  y. More$"];
  const first = "Use " + spans.join(" and ") + ".";
  const input = first + " Next.\n";
  const expected = first + "\nNext.\n";
  assert.deepEqual(expressions(input), spans);
  const result = await processLogicalDocument({
    root: fileURLToPath(new URL("../", import.meta.url)),
    path: "docs/expressions.md",
    mode: "format",
    content: Buffer.from(input),
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.writtenPaths, []);
  const output = Buffer.from(
    result.document.contentBase64,
    "base64",
  ).toString();
  assert.equal(output, expected);
  assert.deepEqual(expressions(output), spans);
});
