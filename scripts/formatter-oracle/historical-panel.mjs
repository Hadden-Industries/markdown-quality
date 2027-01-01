// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { replayCases } from "../formatter-oracle-contract.mjs";
import { releaseBytes } from "../release-bytes.js";

// HISEW-promoted evidence from separate, installed consumers for A through E.
// The accepted plan lists the five signed subjects and archive identities.
export const historicalPanelSha256 =
  "2ab2f2fe893d3bea2378672a0491415216c081faf13de8f1ed9d81cb9acc1934";

export function readHistoricalPanelEvidence(path) {
  const bytes = releaseBytes(path, 1_048_576);
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    historicalPanelSha256,
    "Historical measurements differ from the separately admitted evidence",
  );
  const { proof } = JSON.parse(
    gunzipSync(bytes, { maxOutputLength: 4_194_304 }),
  );
  const rows = new Map(proof.report.map((row) => [row.id, row]));
  assert.equal(proof.report.length, replayCases.length);
  assert.deepEqual(
    [...rows.keys()],
    replayCases.map(({ id }) => id),
  );
  for (const item of replayCases)
    assert.deepEqual(rows.get(item.id).case, item);
  return rows;
}
