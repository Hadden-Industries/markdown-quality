// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { validateMarkdownStream } from "../src/events.js";

/** Only completed child processes supply a verdict and end of stream. */
export function readEvents(child, expected = {}) {
  assert.ifError(child.error);
  assert.equal(child.signal ?? null, null);
  return validateMarkdownStream(child.stdout, {
    ...expected,
    status: child.status,
    complete: true,
  });
}

/** Preserve the producer's order and actual event records. */
export function records(events, type) {
  return events.filter((event) => event.type === type);
}

export function paths(events, type) {
  return records(events, type).map(({ path }) => path);
}
