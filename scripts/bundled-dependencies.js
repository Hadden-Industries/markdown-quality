// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { readOwned, safePath, sha256, limits } from "./dependency-graph.js";
import { releaseContract } from "./release-coordinates.js";
import {
  assertFirstPartyDependencies,
  verifyWasmAssets,
} from "./core-package-stage.js";
import { engineIdentityFor } from "../src/engine-identity.js";

export const bundleInventoryPath = "assets/bundled-dependencies.json";
const bundleRoots = ["@eslint/markdown"];
const legacyBundleRoots = [...bundleRoots, "eslint"];

const unavailableFirstPartyMembers = [
  /(?:^|\/)node_modules(?:\/|$)|^packages(?:\/|$)/iu,
  /^assets\/(?:wasm(?:\/|$)|tool-manifest\.json$|bundled-dependencies\.json$)/iu,
  /^src\/(?:qualification-evidence|snapper-tool|snapper-assets|wasm-tool|wasm-report)\.js$/iu,
  /\.wasm$|(?:^|\/)(?:snapper-fmt(?:\.exe)?|MPL-SOURCE\.tar\.xz|COPYRIGHT-library\.html|cargo-notices\.json)$/iu,
];

/** Reopen the npm member list against the first-party shipment boundary. */
function firstPartyMembers(files) {
  assert.ok(Array.isArray(files) && files.length <= limits.files);
  const members = new Map();
  const folded = new Set();
  for (const file of files) {
    const path = safePath(file.path);
    assert.ok(
      !folded.has(path.toLowerCase()),
      `Duplicate package member: ${path}`,
    );
    assert.ok(Number.isSafeInteger(file.size) && file.size >= 0);
    assert.ok(
      !unavailableFirstPartyMembers.some((pattern) => pattern.test(path)) &&
        (!/\.(?:[cm]?js|node)$/iu.test(path) ||
          /^src\/[a-z0-9-]+\.js$/u.test(path)),
      `Unexpected first-party package member: ${path}`,
    );
    members.set(path, file);
    folded.add(path.toLowerCase());
  }
  for (const path of [
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-NOTICES.md",
    "package.json",
    "src/engine-identity.js",
    "LICENSES/MIT-eslint-markdown.txt",
    "LICENSES/MIT-universal-ontology.txt",
    "LICENSES/Unicode-3.0.txt",
    "LICENSES/BSD-3-Clause-WHATWG.txt",
    "assets/qualification/observe.py",
    "src/cli.js",
    "src/qualify-git-cli.js",
    "src/quality.js",
    "assets/source-identity.json",
  ])
    assert.ok(members.has(path), `Missing core shipment asset: ${path}`);
  return members;
}

/** Verify the first-party identity against its own immutable archive inventory. */
export function verifyFirstPartyArchiveInventory(release, files) {
  assert.equal(releaseContract(release.version).backend, "first-party");
  for (const field of ["native", "wasm", "toolManifestSha256", "wasmEvidence"])
    assert.ok(
      !Object.hasOwn(release, field),
      `Unexpected first-party evidence: ${field}`,
    );
  const members = firstPartyMembers(files);
  const sources = release.engineSources;
  assert.ok(sources && typeof sources === "object" && !Array.isArray(sources));
  const paths = Object.keys(sources);
  assert.deepEqual(
    paths,
    [...members.keys()].filter((path) => /^src\/.*\.js$/iu.test(path)).sort(),
    "Incomplete or unordered first-party engine sources",
  );
  for (const path of paths) {
    assert.match(path, /^src\/[a-z0-9-]+\.js$/u);
    assert.match(sources[path], /^[a-f0-9]{64}$/u);
    assert.equal(
      members.get(path)?.sha256,
      sources[path],
      `First-party engine source differs from shipped member: ${path}`,
    );
  }
  assert.deepEqual(
    release.engine,
    engineIdentityFor(release.version, sources),
    "First-party engine identity differs from shipped sources",
  );
}

/** Reopen the package-specific formatter assets in the actual npm file inventory. */
export function verifyCoreShipment(core, files, metadata, lockSha256) {
  const { backend } = releaseContract(metadata.version);
  if (backend === "first-party") {
    assertFirstPartyDependencies(metadata);
    firstPartyMembers(files);
    return null;
  }
  const inventory = verifyBundledShipment(core, files, metadata, lockSha256);
  if (backend === "wasm") {
    const manifest = JSON.parse(readOwned(core, "assets/tool-manifest.json"));
    const required = verifyWasmAssets(core, manifest);
    const shipped = new Set(files.map(({ path }) => path));
    for (const path of [
      ...required,
      "assets/tool-manifest.json",
      "assets/source-identity.json",
    ])
      assert.ok(shipped.has(path), `Missing core shipment asset: ${path}`);
    assert.ok(
      ![...shipped].some(
        (path) =>
          path.startsWith("packages/") ||
          /(?:^|\/)(?:snapper-fmt(?:\.exe)?|MPL-SOURCE\.tar\.xz|COPYRIGHT-library\.html|cargo-notices\.json)$/iu.test(
            path,
          ),
      ),
      "Core shipment contains a companion executable or archival build material",
    );
  }
  return inventory;
}

/** Verify the exact dependency inventory of a retained bundled archive. */
export function verifyBundledShipment(core, files, metadata, lockSha256) {
  const bundled = files.filter(({ path }) => path.startsWith("node_modules/"));
  if (!metadata.bundleDependencies) {
    assert.equal(bundled.length, 0, "Unrequested bundled dependency");
    assert.ok(
      !files.some(({ path }) => path === bundleInventoryPath),
      "Unexpected bundle inventory",
    );
    return null;
  }
  const inventory = JSON.parse(readOwned(core, bundleInventoryPath));
  assert.equal(inventory.schemaVersion, 1);
  // Retained release archives can still contain the earlier ESLint bundle.
  assert.ok(
    isDeepStrictEqual(metadata.bundleDependencies, bundleRoots) ||
      isDeepStrictEqual(metadata.bundleDependencies, legacyBundleRoots),
    "Unknown bundle roots",
  );
  assert.deepEqual(inventory.roots, metadata.bundleDependencies);
  assert.equal(inventory.sourceLockSha256, lockSha256);
  assert.ok(
    inventory.files.length > 0 && inventory.files.length < limits.files,
  );
  assert.ok(
    inventory.files.reduce((sum, file) => sum + file.size, 0) <= limits.bytes,
  );
  assert.deepEqual(
    bundled
      .map(({ path, size }) => ({ path, size }))
      .sort((a, b) => a.path.localeCompare(b.path, "en")),
    inventory.files.map(({ path, size }) => ({ path, size })),
  );
  for (const { path, sha256: expected } of inventory.files)
    assert.equal(
      sha256(readOwned(core, safePath(path))),
      expected,
      `Bundled file drift: ${path}`,
    );
  for (const pkg of inventory.packages) {
    assert.equal(
      sha256(readOwned(core, pkg.path + "/package.json")),
      pkg.manifestSha256,
    );
    for (const notice of pkg.notices)
      assert.ok(readOwned(core, notice).length > 0);
  }
  for (const notice of inventory.supplementalNotices)
    assert.equal(sha256(readOwned(core, notice.path)), notice.sha256);
  for (const repair of inventory.repairs)
    assert.equal(sha256(readOwned(core, repair.path)), repair.modifiedSha256);
  return inventory;
}
