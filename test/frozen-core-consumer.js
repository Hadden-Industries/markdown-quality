// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { frozenCoreConsumer } from "../scripts/installed-diagnostic.js";
import { verifyReleaseManifestMembership } from "../scripts/release-coordinates.js";
import { verifyPublicationArchiveBytes } from "../scripts/prepare-publication-environment.js";
import { releaseBytes } from "../scripts/release-bytes.js";

const {
  MARKDOWN_QUALITY_FROZEN_ARCHIVES: archives,
  MARKDOWN_QUALITY_FROZEN_CONSUMER: consumer,
  MARKDOWN_QUALITY_ACCEPTANCE_LAYOUT: layout,
  MARKDOWN_QUALITY_ACCEPTANCE_EVIDENCE: evidence,
  MARKDOWN_QUALITY_HISTORICAL_ARCHIVES: historicalArchives,
} = process.env;

assert.equal(
  Boolean(archives),
  Boolean(consumer),
  "Supply both frozen recipient inputs",
);
assert.ok(
  !layout || ["root", "isolated"].includes(layout),
  "Unknown consumer layout",
);
assert.ok(
  !evidence || archives,
  "Retained recipient evidence requires frozen inputs",
);

export const frozenCoreAvailable = Boolean(archives);
export const historicalNativeAvailable = Boolean(historicalArchives);
export const acceptanceLayouts = layout ? [layout] : ["root", "isolated"];

export function readAcceptanceCore() {
  return frozenCoreConsumer(resolve(archives), resolve(consumer));
}

export function readHistoricalNative() {
  const directory = resolve(historicalArchives);
  const release = JSON.parse(
    releaseBytes(join(directory, "release-manifest.json"), 1_048_576),
  );
  assert.equal(
    verifyReleaseManifestMembership(release, release.version).kind,
    "native",
  );
  assert.equal(release.source.clean, true);
  assert.match(release.source.head, /^[a-f0-9]{40}$/u);
  verifyPublicationArchiveBytes(directory, release);
  return { directory, release };
}

export function retainedAcceptanceDirectory(layout, proof) {
  if (!evidence) return null;
  const directory = join(
    resolve(evidence),
    `${process.platform}-${process.arch}`,
    process.versions.node,
    layout,
  );
  mkdirSync(directory, { recursive: true });
  const output = join(directory, proof);
  mkdirSync(output);
  return output;
}
