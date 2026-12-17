// SPDX-License-Identifier: AGPL-3.0-only
/** Acquire an immutable indexed archive through native GitHub verification, then restore its logical proof. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { native } from "./commands.js";
import {
  hash,
  readJson,
  regularBytes,
  repository,
  materializeReleaseBundle,
  verifyInventory,
} from "./release-assets.js";
import { gitSource } from "./github-release.js";
import { artifactLimits } from "./artifact-policy.js";
import { releasePackages, rollbackRelease } from "./release-identity.js";
import legacyInventory from "./legacy-companion-inventory.json" with { type: "json" };

/** Compare immutable asset identities independently of provider presentation order. */
export function archiveAssetIdentities(assets) {
  return assets
    .map(({ id, name, size, digest, sha256 }) => ({
      id,
      name,
      size,
      digest: digest ?? `sha256:${sha256}`,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Use immutable package identities without reopening historical owner approvals. */
export function rollbackArchiveAssets(release, qualified) {
  assert.equal(release.id, rollbackRelease.releaseId);
  assert.equal(release.tag_name, "v" + rollbackRelease.version);
  assert.equal(release.immutable, true);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  assert.equal(qualified.version, rollbackRelease.version);
  assert.deepEqual(
    qualified.archives.map(({ package: name }) => name),
    releasePackages,
  );
  const expected = qualified.archives.map(
    ({ package: name, filename, sha256, integrity }) => {
      const pinned =
        legacyInventory.packages[name].versions[rollbackRelease.version];
      assert.equal(sha256, pinned.sha256);
      assert.equal(integrity, pinned.integrity);
      return { name: filename, size: pinned.size, sha256 };
    },
  );
  const members = new Set(expected.map(({ name }) => name));
  const assets = release.assets.filter(({ name }) => members.has(name));
  verifyInventory({ assets }, expected);
  return assets;
}

/** Download and verify one named immutable asset. */
export function acquireImmutableAsset(release, assets, name, gh) {
  assert.match(name, /^[A-Za-z0-9][A-Za-z0-9._-]{0,240}$/u);
  const matches = release.assets.filter((asset) => asset.name === name);
  assert.equal(matches.length, 1);
  gh([
    "release",
    "download",
    release.tag_name,
    "--repo",
    repository,
    "--pattern",
    name,
    "--dir",
    assets,
  ]);
  const bytes = regularBytes(join(assets, name), artifactLimits.payloadBytes);
  assert.equal(bytes.length, matches[0].size);
  assert.equal(`sha256:${hash(bytes)}`, matches[0].digest);
  gh([
    "release",
    "verify-asset",
    release.tag_name,
    join(assets, name),
    "--repo",
    repository,
    "--format",
    "json",
  ]);
  return bytes;
}

/** Caller owns a fresh directory. No Actions availability is needed for these immutable bytes. */
export function acquireIndexedRelease(
  release,
  directory,
  gh = (args) => native("gh", args),
  { materialize = true, retainedQualification, historical = false } = {},
) {
  assert.equal(release.draft, false);
  assert.equal(release.immutable, true);
  assert.ok(Number.isSafeInteger(release.id) && release.id > 0);
  const assets = join(directory, "assets"),
    logical = join(directory, "logical");
  mkdirSync(assets);
  gh([
    "release",
    "verify",
    release.tag_name,
    "--repo",
    repository,
    "--format",
    "json",
  ]);
  const acquire = (name) => acquireImmutableAsset(release, assets, name, gh);
  const indexBytes = acquire("release-evidence-manifest.json"),
    index = JSON.parse(indexBytes);
  assert.ok([1, 3].includes(index.schemaVersion));
  const payloads = index.schemaVersion === 3 ? index.assets : index.payloads;
  assert.ok(Array.isArray(payloads));
  const empty =
    index.schemaVersion === 1
      ? payloads.filter(
          (asset) =>
            asset.size === 0 &&
            asset.name.startsWith("performance-") &&
            asset.name.endsWith(".stderr.txt"),
        )
      : [];
  const outer = payloads.filter((asset) => !empty.includes(asset));
  verifyInventory(release, [
    ...outer,
    {
      name: "release-evidence-manifest.json",
      size: indexBytes.length,
      sha256: hash(indexBytes),
    },
  ]);
  for (const asset of outer) acquire(asset.name);
  for (const asset of empty) {
    assert.match(asset.name, /^[A-Za-z0-9][A-Za-z0-9._-]{0,240}$/u);
    assert.equal(asset.sha256, hash(Buffer.alloc(0)));
    writeFileSync(join(assets, asset.name), Buffer.alloc(0), { flag: "wx" });
  }
  const qualified =
    index.schemaVersion === 3
      ? readJson(join(assets, "qualification.json"))
      : retainedQualification;
  assert.ok(
    qualified,
    "Historical flat recovery requires the signed original qualification separately",
  );
  assert.equal(release.tag_name, `v${qualified.version}`);
  if (historical) assert.deepEqual(qualified, retainedQualification);
  const verified = materialize
    ? materializeReleaseBundle(
        qualified,
        assets,
        logical,
        gitSource(qualified, process.cwd()),
        { historical },
      )
    : outer;
  return { qualified, directory: assets, logical, assets: verified };
}
