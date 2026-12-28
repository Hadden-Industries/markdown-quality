// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/contracts.js";
import {
  validateMarkdownEvent,
  validateMarkdownStream,
} from "@hadden-industries/markdown-quality/events";

// Adapt JSON Quality v2.0.0 tests/command-bulk-evidence.test.js. Require
// schema-valid counterexamples and independently renew both commitments.
export function rejectEvidence(records, status, mutate, files) {
  const bytes = renewedEvidence(records, mutate);
  assert.throws(
    () => validateMarkdownStream(bytes, { status, complete: true, files }),
    { code: "INVALID_EVENT" },
  );
}

export function renewedEvidence(records, mutate) {
  const stream = structuredClone(records);
  mutate?.(stream);
  const changes = createHash("sha256");
  for (const edit of stream) {
    if (edit.type !== "normalization-preview-change") continue;
    for (const value of [
      edit.path,
      edit.sourceSha256,
      edit.sourceByteLength,
      edit.kind,
      edit.sourceByteStart,
      edit.sourceByteEndExclusive,
      edit.beforeByteLength,
      edit.beforeSha256,
      edit.afterByteLength,
      edit.afterSha256,
    ])
      changes.update(Buffer.byteLength(value) + ":" + value);
  }
  const digest = changes.digest("hex");
  const final = stream.at(-1);
  final.changesSha256 = digest;
  const preflight = stream.find((e) => e.type === "write-preflight");
  if (preflight) preflight.changesSha256 = digest;
  delete final.eventsSha256;
  final.eventsSha256 = createHash("sha256")
    .update(stream.map((e) => canonicalJson(e) + "\n").join(""))
    .digest("hex");
  for (const event of stream) validateMarkdownEvent(event);
  return Buffer.from(stream.map((e) => JSON.stringify(e) + "\n").join(""));
}
