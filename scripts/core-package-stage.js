// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import {
  readOwned,
  safePath,
  sha256,
  limits,
  git,
} from "./dependency-graph.js";
import { releaseContract } from "./release-coordinates.js";
import { corePackage, nativeReleasePackages } from "./release-identity.js";

/** Reopen the exact module, glue and notices in a staged or extracted v4 core. */
export function verifyWasmAssets(root, manifest) {
  assert.equal(
    manifest.schemaVersion,
    3,
    "Unexpected WASM tool manifest version",
  );
  assert.equal(manifest.engine?.backend, "wasm");
  assert.equal(manifest.engine?.target, "wasm32-unknown-unknown");
  const { wasm, glue, notices } = manifest.engine;
  assert.deepEqual(Object.keys(notices).sort(), [
    "LICENSE.snapper",
    "THIRD_PARTY_RUST_NOTICES.txt",
  ]);
  const paths = [
    ["snapper_bg.wasm", "module", wasm],
    ["snapper.js", "glue", glue],
    ["LICENSE.snapper", "Snapper license", notices["LICENSE.snapper"]],
    [
      "THIRD_PARTY_RUST_NOTICES.txt",
      "Rust notices",
      notices["THIRD_PARTY_RUST_NOTICES.txt"],
    ],
  ];
  assert.deepEqual(
    readdirSync(join(root, "assets/wasm")).sort(),
    paths.map(([name]) => name).sort(),
    "Unexpected WASM asset membership",
  );
  for (const [name, label, expected] of paths) {
    const bytes = readOwned(root, `assets/wasm/${name}`);
    assert.ok(
      bytes.length === expected?.bytes && sha256(bytes) === expected.sha256,
      `WASM ${label} identity mismatch`,
    );
  }
  const noticesPaths = ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"];
  for (const name of noticesPaths)
    assert.ok(
      readOwned(root, name).length,
      `Missing recipient terms in ${name}`,
    );
  return [...paths.map(([name]) => `assets/wasm/${name}`), ...noticesPaths];
}

function assertCoreOnlyDependencies(metadata) {
  const companions = Object.values(nativeReleasePackages);
  for (const section of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ])
    for (const name of companions)
      assert.ok(
        !Object.hasOwn(metadata[section] ?? {}, name),
        `Unexpected companion dependency: ${name}`,
      );
}

/** A first-party package must not ask npm to acquire any runtime provider. */
export function assertFirstPartyDependencies(metadata) {
  for (const section of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    const declared = metadata[section];
    assert.ok(
      declared === undefined ||
        (declared !== null &&
          typeof declared === "object" &&
          !Array.isArray(declared) &&
          Object.keys(declared).length === 0),
      `Unexpected first-party package ${section}`,
    );
  }
  for (const field of ["bundleDependencies", "bundledDependencies"]) {
    assert.equal(
      metadata[field],
      undefined,
      `Unexpected first-party package ${field}`,
    );
  }
}

/** Construct the same core consumed by npm packing and shipment inspection. */
export function stageCore(root, core) {
  const metadata = JSON.parse(readOwned(root, "package.json"));
  const contract = releaseContract(metadata.version);
  const manifest =
    contract.backend === "first-party"
      ? undefined
      : JSON.parse(readOwned(root, "assets/tool-manifest.json"));
  if (contract.kind === "core-only") {
    assert.equal(metadata.name, corePackage);
    if (contract.backend === "first-party")
      assertFirstPartyDependencies(metadata);
    else assertCoreOnlyDependencies(metadata);
  }
  let entries = 0,
    bytes = 0;
  function admit(path) {
    safePath(path);
    let target = root;
    for (const part of path.split("/")) {
      target = join(target, part);
      if (lstatSync(target).isSymbolicLink())
        throw new Error("Linked core stage input");
    }
    if (++entries > limits.files) throw new Error("Core stage entry limit");
    // readOwned rejects redirects; directory iteration below rejects links too.
    const absolute = join(root, path);
    const parent = path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : "";
    const name = path.slice(parent.length ? parent.length + 1 : 0);
    const entry = readdirSync(join(root, parent), { withFileTypes: true }).find(
      (e) => e.name === name,
    );
    if (!entry || entry.isSymbolicLink())
      throw new Error("Unsafe core stage input");
    if (entry.isDirectory())
      for (const child of readdirSync(absolute)) admit(`${path}/${child}`);
    else {
      bytes += readOwned(root, path).length;
      if (bytes > limits.bytes) throw new Error("Core stage byte limit");
    }
  }
  for (const path of metadata.files) admit(path);
  mkdirSync(core);
  for (const path of metadata.files)
    cpSync(join(root, path), join(core, path), { recursive: true });
  if (contract.backend === "wasm") verifyWasmAssets(core, manifest);
  // Preserve unknown-on-failure identity semantics while sharing host Git binding.
  const observeGit = (args) => {
    try {
      return git(root, args).trim();
    } catch {
      return null;
    }
  };
  const head = observeGit(["rev-parse", "HEAD"]),
    tree = observeGit(["rev-parse", "HEAD^{tree}"]),
    status = observeGit(["status", "--porcelain=v1", "--untracked-files=all"]);
  const sourceIdentity = {
    head,
    tree,
    clean: status === null ? null : status.length === 0,
    lockSha256: sha256(readOwned(root, "package-lock.json")),
  };
  writeFileSync(
    join(core, "assets/source-identity.json"),
    JSON.stringify(sourceIdentity, null, 2) + "\n",
  );
  const publishable = { ...metadata };
  delete publishable.scripts;
  delete publishable.packageManager;
  delete publishable.devEngines;
  delete publishable.overrides;
  if (contract.kind === "core-only") {
    delete publishable.devDependencies;
    publishable.files = [...metadata.files, "assets/source-identity.json"];
  }
  if (contract.kind === "native")
    publishable.optionalDependencies = Object.fromEntries(
      Object.values(manifest.platforms).map((spec) => [
        spec.package,
        metadata.version,
      ]),
    );
  writeFileSync(
    join(core, "package.json"),
    JSON.stringify(publishable, null, 2) + "\n",
  );
  return { metadata: publishable, sourceIdentity };
}
