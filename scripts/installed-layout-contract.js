// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";

const sha256 = /^[a-f0-9]{64}$/u;

/** The compact record binds the tested manifest and exact common consumer lock. */
export function validateInstalledLayoutEvidence(
  value,
  { layout, platform, node, release, lockSha256 },
) {
  assert.equal(value.layout, layout);
  assert.equal(value.platform, platform);
  assert.equal(value.node, "v" + node);
  assert.equal(value.source, release.source);
  assert.equal(value.manifestSha256, release.manifestSha256);
  assert.equal(value.coreSha256, release.core.sha256);
  assert.equal(value.coreIntegrity, release.core.integrity);
  assert.match(value.packageReceiptSha256, sha256);
  assert.match(value.lockSha256, sha256);
  if (lockSha256)
    assert.equal(
      value.lockSha256,
      lockSha256,
      "Installed test did not use the common frozen lock",
    );
  for (const report of [value.sdk, value.cli]) {
    assert.match(report.requestSha256, sha256);
    assert.match(report.windowSha256, sha256);
    assert.equal(report.receipts.length, 6);
    for (const digest of report.receipts) assert.match(digest, sha256);
  }
}
