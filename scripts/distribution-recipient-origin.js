// SPDX-License-Identifier: AGPL-3.0-only
/** Recipient artifact identity is separate from the distribution scanner and the producer npm lock. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { hash } from "./release-bytes.js";
import { readOwned } from "./dependency-graph.js";

export function recipientOrigin({
  layout,
  release,
  manifestSha256,
  platform,
  node,
  npm,
  installedFiles,
  lockBytes,
  bomBytes,
}) {
  const [core] = release.archives;
  return {
    schemaVersion: 1,
    layout,
    platform,
    node,
    npm,
    source: release.source.head,
    manifestSha256,
    coreArchiveSha256: core.sha256,
    coreArchiveIntegrity: core.integrity,
    lockSha256: hash(lockBytes),
    bomSha256: hash(bomBytes),
    installedFiles,
  };
}

/** Reauthenticate the actual three raw files before accepting a recipient result. */
export function verifyRecipientOrigin(
  { original, lockBytes, bomBytes },
  { layout, release, manifestSha256, platform, node, npm },
) {
  const observed = JSON.parse(original);
  const [core] = release.archives;
  assert.deepEqual(
    observed,
    recipientOrigin({
      layout,
      release,
      manifestSha256,
      platform,
      node,
      npm,
      installedFiles: core.files,
      lockBytes,
      bomBytes,
    }),
    "Recipient origin differs from the requested platform, layout or original bytes",
  );
  const lock = JSON.parse(lockBytes);
  assert.equal(lock.lockfileVersion, 3);
  const installed = lock.packages["node_modules/" + core.package];
  assert.equal(installed.version, core.version);
  assert.equal(installed.integrity, core.integrity);
  return {
    lockBytes,
    bomBytes,
    original,
    originSha256: hash(original),
    bomSha256: observed.bomSha256,
  };
}

/** Reopen the original files from an independently transferred provider lane. */
export function readRecipientOrigin(root, scope) {
  const { layout } = scope;
  return verifyRecipientOrigin(
    {
      original: readOwned(root, layout + "-installation.json"),
      lockBytes: readOwned(root, layout + "-package-lock.json"),
      bomBytes: readOwned(root, layout + "-sbom.cdx.json"),
    },
    scope,
  );
}

/** A full distribution cannot reuse one origin or BOM in multiple declared slots. */
export function readDistributionRecipientOrigins(
  root,
  { runners, platforms, release, manifestSha256, node, npm },
) {
  const used = new Set();
  return runners.flatMap((runner, index) => {
    const platform = platforms[index];
    const directory = join(root, "recipient-" + runner);
    return ["root", "isolated"].map((layout) => {
      const original = readRecipientOrigin(directory, {
        layout,
        release,
        manifestSha256,
        platform,
        node,
        npm,
      });
      for (const digest of [original.originSha256, original.bomSha256]) {
        assert.ok(
          !used.has(digest),
          "A recipient original was reused across platform or layout slots",
        );
        used.add(digest);
      }
      return { runner, layout, platform, ...original };
    });
  });
}
