// SPDX-License-Identifier: AGPL-3.0-only
// node --test test/external-sentence-corpus.test.js
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { fixtures } from "../scripts/formatter-oracle-cases.mjs";
import { literalInputs } from "../scripts/formatter-oracle-literals.mjs";
import { sentenceExamples } from "../scripts/formatter-oracle-sentences.mjs";
import { externalCases, gum, mdreflow } from "./external-sentence-corpus.js";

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
    if (row.additional.length || row.unaligned.length)
      t.diagnostic(
        kind +
          " — " +
          JSON.stringify({
            additional: row.additional,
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
});
