// SPDX-License-Identifier: AGPL-3.0-only
// One-time migration witness. Ordinary tests use the portable index.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sourceSha256 =
  "9eb5ad701433765cb1c1a036245a21af04032017c88a2a81656f46b58cea2723";
const projectionSha256 =
  "da3b1805b5eab20e219fe6d98d5f5dd5cc6d2a6110cb3783c725f82d97f2a89a";

export function reconcileHistoricalInventory(bytes) {
  assert.equal(digest(bytes), sourceSha256, "Historical stream identity");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const rows = source
    .trimEnd()
    .split(/\r?\n/u)
    .map((text) => JSON.parse(text));
  assert.equal(rows.length, 2322);
  assert.equal(
    digest(
      JSON.stringify(
        rows.map(({ input, target, approved, ids }) => [
          input,
          target,
          approved,
          ids,
        ]),
      ),
    ),
    projectionSha256,
    "Historical tuple identity",
  );
  const ids = new Set();
  const inputs = new Set();
  const entries = rows.map(({ input, target, approved, ids: aliases }) => {
    assert(!inputs.has(input), "Duplicate historical input");
    inputs.add(input);
    for (const id of aliases) {
      assert(!ids.has(id), "Duplicate historical ID " + id);
      ids.add(id);
    }
    return {
      aliases,
      approved,
      inputBytes: Buffer.byteLength(input),
      inputSha256: digest(input),
      targetSha256: digest(target),
    };
  });
  assert.equal(ids.size, 2801);
  return { sourceSha256, projectionSha256, entries };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [path] = process.argv.slice(2);
  assert.equal(
    process.argv.length,
    3,
    "Supply the retained historical input stream",
  );
  console.log(
    JSON.stringify(reconcileHistoricalInventory(readFileSync(path)), null, 2),
  );
}
