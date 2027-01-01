// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stageCore } from "../scripts/core-package-stage.js";
import {
  bundleInventoryPath,
  verifyBundledShipment,
  verifyCoreShipment,
  verifyFirstPartyArchiveInventory,
} from "../scripts/bundled-dependencies.js";
import { producerNpmCommand } from "../scripts/commands.js";
import { repositoryRoot, sha256 } from "../scripts/dependency-graph.js";
import { engineIdentity, engineSources } from "../src/engine-identity.js";
import { consumer } from "./helpers.js";

test("first-party core staging strips producer metadata", (t) => {
  const core = join(consumer(t), "core");
  const manifest = readFileSync(join(repositoryRoot, "package.json"));
  const lock = readFileSync(join(repositoryRoot, "package-lock.json"));
  const { metadata, sourceIdentity } = stageCore(repositoryRoot, core);
  assert.deepEqual(metadata.dependencies, JSON.parse(manifest).dependencies);
  assert.equal(metadata.overrides, undefined);
  assert.equal(metadata.devDependencies, undefined);
  assert.deepEqual(Object.keys(metadata.dependencies ?? {}), []);
  assert.equal(metadata.bundleDependencies, undefined);
  assert.equal(sourceIdentity.lockSha256, sha256(lock));
  assert.ok(!existsSync(join(core, "node_modules")));
  assert.ok(!existsSync(join(core, bundleInventoryPath)));
  assert.deepEqual(
    readFileSync(join(repositoryRoot, "package.json")),
    manifest,
  );
  assert.deepEqual(
    readFileSync(join(repositoryRoot, "package-lock.json")),
    lock,
  );

  assert.equal(
    verifyBundledShipment(core, [], metadata, sourceIdentity.lockSha256),
    null,
  );
  for (const path of [
    "node_modules/example/package.json",
    bundleInventoryPath,
  ]) {
    assert.throws(() =>
      verifyBundledShipment(
        core,
        [{ path, size: 0 }],
        metadata,
        sourceIdentity.lockSha256,
      ),
    );
  }
});

test("the first-party pack binds the exact engine source and recipient notices", (t) => {
  const core = join(consumer(t), "core");
  const { metadata, sourceIdentity } = stageCore(repositoryRoot, core);
  const packed = JSON.parse(
    producerNpmCommand(["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: core,
    }),
  );
  const [{ files }] = Object.values(packed);
  const shipped = new Set(files.map(({ path }) => path));
  const verify = (members) =>
    verifyCoreShipment(core, members, metadata, sourceIdentity.lockSha256);
  assert.equal(verify(files), null);
  for (const section of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
    "bundleDependencies",
    "bundledDependencies",
  ]) {
    assert.throws(
      () =>
        verifyCoreShipment(
          core,
          files,
          { ...metadata, [section]: { injected: "1.0.0" } },
          sourceIdentity.lockSha256,
        ),
      /Unexpected first-party package/u,
    );
  }
  const release = {
    version: metadata.version,
    engine: engineIdentity,
    engineSources,
  };
  const hashed = () =>
    files.map((file) => ({
      ...file,
      sha256: sha256(readFileSync(join(core, file.path))),
    }));
  verifyFirstPartyArchiveInventory(release, hashed());
  for (const path of [
    "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md",
    "SECURITY.md",
    "assets/node-support.json",
    "src/.npmignore",
    "src/qualification-evidence.js",
  ])
    assert.ok(!shipped.has(path), `Unexpected shipment member: ${path}`);
  assert.ok(!files.some(({ path }) => path.startsWith("docs/")));
  assert.ok(shipped.has("README.md"));
  assert.ok(shipped.has("LICENSES/MIT-universal-ontology.txt"));
  assert.ok(shipped.has("LICENSES/Unicode-3.0.txt"));
  for (const required of [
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
    "NOTICE",
  ]) {
    assert.ok(shipped.has(required));
    assert.throws(
      () => verify(files.filter(({ path }) => path !== required)),
      /Missing core shipment asset/u,
    );
  }
  for (const path of [
    "bin/snapper-fmt.exe",
    "assets/wasm/snapper_bg.wasm",
    "assets/tool-manifest.json",
    "assets/bundled-dependencies.json",
    "src/ref/Node_Modules/package.json",
    "src/wasm-tool.js",
  ]) {
    assert.ok(!shipped.has(path));
    assert.throws(
      () => verify([...files, { path, size: 1 }]),
      /Unexpected first-party package member/u,
    );
  }
  const engineFile = join(core, "src/engine-identity.js");
  writeFileSync(engineFile, Buffer.alloc(readFileSync(engineFile).length));
  assert.throws(
    () => verifyFirstPartyArchiveInventory(release, hashed()),
    /First-party engine source differs from shipped member/u,
  );
  const original = Object.entries(engineSources).slice(1);
  assert.throws(
    () =>
      verifyFirstPartyArchiveInventory(
        { ...release, engineSources: Object.fromEntries(original) },
        hashed(),
      ),
    /Incomplete or unordered first-party engine sources/u,
  );
});

test("retained archives still verify the exact files in their historical bundle", (t) => {
  const path = "node_modules/katex/package.json";
  const bytes = Buffer.from('{"name":"katex","version":"0.19.1"}');
  const file = { path, size: bytes.length, sha256: sha256(bytes) };
  const metadata = { bundleDependencies: ["@eslint/markdown", "eslint"] };
  const lockSha256 = "a".repeat(64);
  const inventory = {
    schemaVersion: 1,
    roots: metadata.bundleDependencies,
    sourceLockSha256: lockSha256,
    files: [file],
    packages: [
      {
        path: "node_modules/katex",
        manifestSha256: file.sha256,
        notices: [],
      },
    ],
    repairs: [],
    supplementalNotices: [],
  };
  const core = consumer(t, {
    [path]: bytes,
    [bundleInventoryPath]: JSON.stringify(inventory),
  });
  assert.deepEqual(
    verifyBundledShipment(core, [file], metadata, lockSha256),
    inventory,
  );
  writeFileSync(join(core, path), Buffer.alloc(bytes.length));
  assert.throws(
    () => verifyBundledShipment(core, [file], metadata, lockSha256),
    /Bundled file drift/u,
  );
});
