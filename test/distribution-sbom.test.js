// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  reconcileEmbeddedRustSbom,
  reconcileMergedSbom,
  reconcileFirstPartySboms,
  verifyRecipientSbom,
  bindCoreSbom,
  bindNativeSbom,
  bindRecipientSbom,
} from "../scripts/distribution-sbom.js";

test("recipient URL binding conserves native inventory and refuses unrelated paths or identities", () => {
  const directory = resolve("candidate space #%");
  const release = {
    version: "1.0.0",
    archives: ["core", "win32-x64"].map((name) => ({
      name,
      package: `@example/${name}`,
      filename: `${name}.tgz`,
      integrity: "sha512-" + Buffer.alloc(64, 1).toString("base64"),
    })),
  };
  const original = {
    bomFormat: "CycloneDX",
    components: release.archives.map((archive) => ({
      name: archive.package,
      version: release.version,
      hashes: [{ alg: "SHA-512", content: "01".repeat(64) }],
      externalReferences: [
        {
          type: "distribution",
          url: `file:${join(directory, archive.filename)}`,
        },
      ],
    })),
    dependencies: [{ ref: "recipient", dependsOn: ["core", "win32-x64"] }],
  };
  const expected = structuredClone(original);
  for (const [index, archive] of release.archives.entries())
    expected.components[index].externalReferences[0].url = pathToFileURL(
      join(directory, archive.filename),
    ).href;
  assert.deepEqual(
    bindRecipientSbom(
      structuredClone(original),
      release,
      "win32-x64",
      directory,
    ),
    expected,
  );
  for (const mutate of [
    (bom) => {
      bom.components[0].hashes[0].content = "02".repeat(64);
    },
    (bom) => {
      bom.components[0].externalReferences[0].url += ".other";
    },
    (bom) => {
      bom.components[0].externalReferences.push({
        ...bom.components[0].externalReferences[0],
      });
    },
    (bom) => {
      bom.components.pop();
    },
  ]) {
    const invalid = structuredClone(original);
    mutate(invalid);
    assert.throws(() =>
      bindRecipientSbom(invalid, release, "win32-x64", directory),
    );
  }
});

test("hybrid inventory reconciles independently observed Rust crates and exact shipped bytes", () => {
  const wasmPath = "assets/wasm/snapper_bg.wasm";
  const gluePath = "assets/wasm/snapper.js";
  const wasmAsset = { bytes: 42, sha256: "a1".repeat(32) };
  const glue = { bytes: 19, sha256: "b2".repeat(32) };
  const core = "@hadden-industries/markdown-quality";
  const archive = {
    package: core,
    version: "4.0.0",
    sha256: "c3".repeat(32),
    files: [
      { path: "package.json", sha256: "d4".repeat(32) },
      { path: wasmPath, size: wasmAsset.bytes, sha256: wasmAsset.sha256 },
      { path: gluePath, size: glue.bytes, sha256: glue.sha256 },
      { path: "NOTICE", size: 23, sha256: "e5".repeat(32) },
    ],
  };
  const root = {
    name: "snapper-fmt",
    version: "0.11.9",
    source: "local",
    root: true,
    dependencies: [1, 2],
  };
  const helper = {
    name: "fixture-parser",
    version: "1.0.0",
    source: "crates.io",
  };
  const buildOnly = {
    name: "build-only",
    version: "1.0.0",
    source: "crates.io",
    kind: "build",
  };
  const registry = "registry+https://github.com/rust-lang/crates.io-index";
  const source = {
    commit: "a".repeat(40),
    repository: "https://example.test/snapper",
  };
  const embedded = { format: 1, packages: [root, helper, buildOnly] };
  const auditOriginal = Buffer.from(JSON.stringify(embedded));
  const hashAudit = (bytes) => ({
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const wasm = {
    manifest: {
      source,
      snapperVersion: root.version,
      engine: { wasm: wasmAsset, glue, build: { rustVersion: "1.98.1" } },
    },
    embedded,
    auditOriginal,
    components: [
      { ...root, kind: "runtime", source: "snapper", licenseExpression: "MIT" },
      {
        ...helper,
        kind: "runtime",
        source: registry,
        licenseExpression: "MIT",
        archiveSha256: "fe".repeat(32),
      },
      {
        ...buildOnly,
        source: registry,
        licenseExpression: "MIT",
        archiveSha256: "ed".repeat(32),
      },
    ],
    build: {
      sbomChainPassed: true,
      sourceCommit: source.commit,
      files: { module: wasmAsset, glue, rustAudit: hashAudit(auditOriginal) },
      noticeOriginals: {
        "COPYRIGHT-library.html": { sha256: "f6".repeat(32) },
      },
      originals: ["LICENSE-MIT", "LICENSE-APACHE", "Unicode-3.0.txt"].map(
        (name) => ({
          role: `rustLicense:${name}`,
          url: `https://example.test/${name}`,
          sha256: "ab".repeat(32),
        }),
      ),
    },
  };
  const file = (name, sha256) => ({
    "bom-ref": `file:${name}`,
    type: "file",
    name: `/tmp/core/${name}`,
    hashes: [{ alg: "SHA-256", content: sha256 }],
  });
  const bom = {
    metadata: { component: { "bom-ref": "core" } },
    components: [
      {
        "bom-ref": "npm-component",
        type: "library",
        name: core,
        version: archive.version,
        properties: [{ name: "syft:location:0:path", value: "/package.json" }],
      },
      file("package.json", archive.files[0].sha256),
      file(wasmPath, wasmAsset.sha256),
      {
        "bom-ref": "snapper",
        type: "library",
        name: root.name,
        version: root.version,
        purl: "pkg:cargo/snapper-fmt@0.11.9",
        properties: [{ name: "syft:location:0:path", value: `/${wasmPath}` }],
      },
      {
        "bom-ref": "fixture-parser",
        type: "library",
        name: helper.name,
        version: helper.version,
        purl: "pkg:cargo/fixture-parser@1.0.0",
        properties: [{ name: "syft:location:0:path", value: `/${wasmPath}` }],
      },
    ],
  };
  const result = bindCoreSbom(structuredClone(bom), { archive, wasm });
  assert.ok(
    result.components.some(
      (component) => component.name === "Rust standard library",
    ),
  );
  assert.ok(
    result.components.some(
      (component) => component.name === `package/${wasmPath}`,
    ),
  );
  assert.throws(
    () =>
      bindCoreSbom(
        { ...bom, components: bom.components.slice(0, -1) },
        { archive, wasm },
      ),
    /runtime/u,
  );
  const omittedGraph = {
    ...embedded,
    packages: [{ ...root, dependencies: [1] }, buildOnly],
  };
  const omittedOriginal = Buffer.from(JSON.stringify(omittedGraph));
  assert.throws(
    () =>
      bindCoreSbom(structuredClone(bom), {
        archive,
        wasm: { ...wasm, embedded: omittedGraph },
      }),
    /authenticated extractor original/u,
  );
  const omitted = {
    ...wasm,
    embedded: omittedGraph,
    auditOriginal: omittedOriginal,
    build: {
      ...wasm.build,
      files: { ...wasm.build.files, rustAudit: hashAudit(omittedOriginal) },
    },
  };
  assert.throws(
    () =>
      bindCoreSbom(
        { ...bom, components: bom.components.slice(0, -1) },
        { archive, wasm: omitted },
      ),
    /verified Cargo target graph/u,
  );
  for (const path of [wasmPath, gluePath, "NOTICE"]) {
    const invalid = {
      ...archive,
      files: archive.files.filter((file) => file.path !== path),
    };
    assert.throws(() =>
      bindCoreSbom(structuredClone(bom), { archive: invalid, wasm }),
    );
  }
});

test("native archive PURLs encode namespace, package and version components", () => {
  const sha256 = "a".repeat(64);
  const bom = {
    metadata: { component: { "bom-ref": "native" } },
    components: [
      {
        type: "library",
        name: "crate",
        version: "1.0.0",
        purl: "pkg:cargo/crate@1.0.0",
      },
    ],
  };
  const result = bindNativeSbom(bom, {
    archive: {
      name: "win32-x64",
      package: "@example/native",
      version: "1.0.0+build",
      sha256,
    },
    native: {
      platforms: { "win32-x64": { sha256 } },
      source: { commit: "source" },
    },
    embedded: { packages: [{ name: "crate", version: "1.0.0" }] },
    inventory: {
      binarySha256: sha256,
      packages: [
        {
          name: "crate",
          version: "1.0.0",
          license: "MIT",
          sourceArchiveSha256: sha256,
          sourceArchiveUrl: "https://example.test/crate",
        },
      ],
    },
    build: {
      binarySha256: sha256,
      source: "source",
      rust: "rustc 1.90.0 (example)",
      rustRuntimeLicenseInputs: [],
    },
  });
  assert.equal(
    result.metadata.component.purl,
    "pkg:npm/%40example/native@1.0.0%2Bbuild",
  );
});

test("bundled SBOM coverage rejects missing, substituted and unexplained components", () => {
  const archive = {
    package: "core",
    version: "1.0.0",
    sha256: "a".repeat(64),
    files: [{ path: "package.json", sha256: "b".repeat(64) }],
  };
  const pkg = {
    path: "node_modules/katex",
    name: "katex",
    version: "0.19.0",
    license: "MIT",
    manifestSha256: "c".repeat(64),
    resolved: "https://registry.npmjs.org/katex/-/katex-0.19.0.tgz",
    integrity: "sha512-" + Buffer.alloc(64, 1).toString("base64"),
  };
  const inventory = { packages: [pkg] };
  const components = [
    { name: "core", version: "1.0.0", path: "", hash: "b".repeat(64) },
    {
      name: pkg.name,
      version: pkg.version,
      path: pkg.path,
      hash: pkg.manifestSha256,
    },
  ].flatMap(({ name, version, path, hash }) => {
    const location = "/" + (path ? path + "/" : "") + "package.json";
    return [
      {
        type: "library",
        name,
        version,
        properties: [{ name: "syft:location:0:path", value: location }],
      },
      {
        type: "file",
        name: "/private/stage" + location,
        hashes: [{ alg: "SHA-256", content: hash }],
      },
    ];
  });
  const native = { metadata: { component: {} }, components };
  const unbundled = structuredClone(native);
  unbundled.components.length = 2;
  assert.equal(
    bindCoreSbom(unbundled, { archive, inventory: null }).components[1].name,
    "package/package.json",
  );
  assert.throws(() =>
    bindCoreSbom(structuredClone(native), { archive, inventory: null }),
  );
  const valid = bindCoreSbom(structuredClone(native), { archive, inventory });
  assert.equal(valid.components[2].licenses[0].expression, "MIT");
  assert.equal(
    valid.components[3].name,
    "package/node_modules/katex/package.json",
  );
  for (const mutate of [
    (bom) => bom.components.splice(2, 1),
    (bom) => bom.components.splice(3, 1),
    (bom) => {
      bom.components[2].version = "0.16.0";
    },
    (bom) => {
      bom.components[2].properties[0].value =
        "/node_modules/other/package.json";
    },
    (bom) => {
      bom.components[3].hashes[0].content = "d".repeat(64);
    },
    (bom) => bom.components.push(structuredClone(bom.components[2])),
  ]) {
    const corrupt = structuredClone(native);
    mutate(corrupt);
    assert.throws(() => bindCoreSbom(corrupt, { archive, inventory }));
  }
});

test("a valid-looking native BOM missing a shipped crate cannot satisfy coverage", () => {
  const embedded = {
    packages: [
      { name: "aho-corasick", version: "1.1.5" },
      { name: "syn", version: "2.0.106", kind: "build" },
    ],
  };
  const bom = {
    components: [
      {
        name: "aho-corasick",
        version: "1.1.5",
        purl: "pkg:cargo/aho-corasick@1.1.5",
      },
    ],
  };
  reconcileEmbeddedRustSbom(bom, embedded);
  bom.components = [];
  assert.throws(() => reconcileEmbeddedRustSbom(bom, embedded), /runtime/u);
});

test("native composition cannot lose rights or an embedded dependency relationship", () => {
  const input = {
    metadata: {
      component: { "bom-ref": "root", name: "native", version: "1" },
    },
    components: [
      {
        "bom-ref": "crate",
        name: "crate",
        version: "2",
        type: "library",
        licenses: [{ expression: "MIT" }],
      },
    ],
    dependencies: [{ ref: "root", dependsOn: ["crate"] }],
  };
  const merged = {
    metadata: { component: { "bom-ref": "distribution" } },
    components: [
      {
        "bom-ref": "new-root",
        name: "native",
        version: "1",
        components: [{ ...input.components[0], "bom-ref": "new-crate" }],
      },
    ],
    dependencies: [{ ref: "new-root", dependsOn: ["new-crate"] }],
  };
  reconcileMergedSbom(merged, [input]);
  const missingRights = structuredClone(merged);
  delete missingRights.components[0].components[0].licenses;
  assert.throws(() => reconcileMergedSbom(missingRights, [input]), /rights/u);
  merged.dependencies[0].dependsOn = [];
  assert.throws(() => reconcileMergedSbom(merged, [input]), /relationships/u);
});

test("hierarchical composition preserves location-distinct copies of the same version", () => {
  const components = [
    "node_modules/example",
    "node_modules/nested/node_modules/example",
  ].map((path, index) => ({
    "bom-ref": `copy-${index}`,
    name: "example",
    version: "1.0.0",
    type: "library",
    purl: "pkg:npm/example@1.0.0",
    properties: [
      { name: "syft:location:0:path", value: `/${path}/package.json` },
    ],
    licenses: [{ expression: "MIT" }],
  }));
  const input = {
    metadata: { component: { "bom-ref": "root", name: "core", version: "1" } },
    components,
    dependencies: [{ ref: "root", dependsOn: ["copy-0", "copy-1"] }],
  };
  const merged = {
    metadata: { component: { "bom-ref": "distribution" } },
    components: [
      {
        "bom-ref": "new-root",
        name: "core",
        version: "1",
        components: components.map((c, index) => ({
          ...c,
          "bom-ref": `new-${index}`,
        })),
      },
    ],
    dependencies: [{ ref: "new-root", dependsOn: ["new-0", "new-1"] }],
  };
  reconcileMergedSbom(merged, [input]);
  merged.components[0].components[1].properties =
    merged.components[0].components[0].properties;
  assert.throws(() => reconcileMergedSbom(merged, [input]), /ambiguous/u);
});

test("recipient inventories must bind the archive digest, not just package name and version", () => {
  const integrity = "sha512-" + Buffer.alloc(64, 1).toString("base64");
  const release = {
    version: "2.0.0",
    archives: [
      {
        name: "core",
        package: "@hadden-industries/markdown-quality",
        integrity,
      },
      {
        name: "win32-x64",
        package: "@hadden-industries/markdown-quality-win32-x64",
        integrity,
      },
    ],
  };
  const bom = {
    bomFormat: "CycloneDX",
    components: release.archives.map(({ package: name }) => ({
      name,
      version: "2.0.0",
      hashes: [{ alg: "SHA-512", content: "01".repeat(64) }],
    })),
  };
  verifyRecipientSbom(bom, release, "win32-x64");
  bom.components[1].hashes[0].content = "02".repeat(64);
  assert.throws(
    () => verifyRecipientSbom(bom, release, "win32-x64"),
    /identity/u,
  );
});

test("v5 requires the core alone and records the exact JavaScript engine digest", () => {
  const archive = {
    name: "core",
    package: "@hadden-industries/markdown-quality",
    version: "5.0.0",
    sha256: "a".repeat(64),
    integrity: "sha512-" + Buffer.alloc(64, 1).toString("base64"),
    files: [{ path: "package.json", sha256: "b".repeat(64) }],
  };
  const engine = {
    backend: "first-party",
    target: "node",
    version: archive.version,
    sourceSha256: "f".repeat(64),
  };
  const bom = {
    metadata: { component: {} },
    components: [
      {
        type: "library",
        name: archive.package,
        version: archive.version,
        properties: [{ name: "syft:location:0:path", value: "/package.json" }],
      },
      {
        type: "file",
        name: "/stage/package.json",
        hashes: [{ alg: "SHA-256", content: archive.files[0].sha256 }],
      },
    ],
  };
  const bind = (changes = {}) =>
    bindCoreSbom(structuredClone(bom), {
      archive,
      engine,
      inventory: null,
      ...changes,
    });
  const core = bind().metadata.component;
  assert.equal(
    core.properties.find((x) => x.name === "markdown-quality:source-sha256")
      .value,
    engine.sourceSha256,
  );
  assert.deepEqual(core.hashes, [{ alg: "SHA-256", content: archive.sha256 }]);
  const original = bind();
  original.bomFormat = "CycloneDX";
  original.metadata.component["bom-ref"] = "root";
  original.components[0]["bom-ref"] = "library";
  original.components[1]["bom-ref"] = "manifest";
  const compose = (input) => ({
    bomFormat: "CycloneDX",
    metadata: {
      component: {
        "bom-ref": "distribution",
        name: "markdown-quality-distribution",
        version: archive.version,
      },
    },
    components: [
      {
        ...structuredClone(input.metadata.component),
        components: structuredClone(input.components),
      },
    ],
    dependencies: [{ ref: "distribution", dependsOn: ["root"] }],
  });
  const reconcile = (core, merged = compose(core)) =>
    reconcileFirstPartySboms(core, merged, archive, engine);
  reconcile(original);
  for (const change of [
    (component) => {
      component.hashes[0].content = "0".repeat(64);
    },
    (component) => {
      component.properties[1].value = "0".repeat(64);
    },
    (component) => {
      component.version = "5.0.1";
    },
  ]) {
    const stale = structuredClone(original);
    change(stale.metadata.component);
    assert.throws(() => reconcile(stale), /core attribution/u);
    assert.throws(
      () => reconcile(original, compose(stale)),
      /package root|package attribution/u,
    );
  }
  const staleFile = structuredClone(original);
  staleFile.components[1].hashes[0].content = "0".repeat(64);
  assert.throws(() => reconcile(staleFile), /Unmapped core file/u);
  for (const content of ["0".repeat(64), archive.files[0].sha256]) {
    const conflicting = structuredClone(original);
    conflicting.components[1].hashes.push({ alg: "SHA-256", content });
    assert.throws(() => reconcile(conflicting), /metadata digest/u);
  }
  const unexpected = [{ type: "library", name: "prettier", version: "3.10.2" }];
  for (const target of ["core", "merged"]) {
    const modified = structuredClone(original);
    const combined = compose(modified);
    const document = target === "core" ? modified : combined;
    const leaves =
      target === "core"
        ? modified.components
        : combined.components[0].components;
    for (const parent of [document.metadata.component, ...leaves]) {
      parent.components = unexpected;
      assert.throws(() => reconcile(modified, combined), /nested component/u);
      delete parent.components;
    }
  }
  const disconnected = compose(original);
  disconnected.dependencies = [];
  assert.throws(
    () => reconcile(original, disconnected),
    /distribution dependency/u,
  );
  const incomplete = compose(original);
  incomplete.components[0].components.pop();
  assert.throws(
    () => reconcile(original, incomplete),
    /lost component coverage/u,
  );
  for (const invalid of [
    { engine: null },
    { engine: { ...engine, version: "4.0.1" } },
    { wasm: {} },
    { inventory: { packages: [] } },
  ])
    assert.throws(() => bind(invalid));
  const release = { version: archive.version, archives: [archive] };
  const recipient = {
    bomFormat: "CycloneDX",
    components: [
      {
        name: archive.package,
        version: archive.version,
        hashes: [{ alg: "SHA-512", content: "01".repeat(64) }],
      },
    ],
  };
  verifyRecipientSbom(recipient, release, "win32-x64");
  recipient.components.push({ name: "prettier", version: "3.10.2" });
  assert.throws(
    () => verifyRecipientSbom(recipient, release, "win32-x64"),
    /only the core/u,
  );
});
