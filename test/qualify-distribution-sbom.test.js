// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { nodeSupport } from "../scripts/node-matrix.js";
import { hash } from "../scripts/release-bytes.js";
import {
  recipientOrigin,
  readDistributionRecipientOrigins,
} from "../scripts/distribution-recipient-origin.js";
import {
  admitWasmVerifierTransport,
  qualifyDistributionSbom,
  readDeclaredSourceSbom,
} from "../scripts/qualify-distribution-sbom.js";

const source = "6".repeat(40);
const version = "4.0.0";
const toolPolicy = (name) =>
  JSON.parse(
    readFileSync(new URL("../scripts/" + name + ".json", import.meta.url)),
  );

function directory(t) {
  const path = mkdtempSync(join(tmpdir(), "mq-distribution-test-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function record(root, path, value) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  const bytes = Buffer.from(JSON.stringify(value) + "\n");
  writeFileSync(target, bytes);
  return hash(bytes);
}

test("Windows local mode requires the exact manifest before using tools or recipient data", async (t) => {
  const path = directory(t);
  record(path, "release-manifest.json", { version });
  const output = join(path, "output");
  await assert.rejects(
    qualifyDistributionSbom(path, output, path, {
      windowsLocal: true,
      expectedManifestSha256: "0".repeat(64),
      version,
    }),
    /Unexpected release manifest SHA-256/u,
  );
  assert.equal(existsSync(output), false);
});

test(
  "Windows cannot mint full WASM distribution evidence or use the Linux verifier slot as a local override",
  { skip: process.platform !== "win32" },
  async (t) => {
    const path = directory(t);
    const pin = record(path, "release-manifest.json", {
      schemaVersion: 2,
      version,
      archives: [
        {
          name: "core",
          package: "@hadden-industries/markdown-quality",
          version,
        },
      ],
    });
    const output = join(path, "output");
    await assert.rejects(
      qualifyDistributionSbom(path, output, path, {
        wasmVerifierDirectory: path,
        version,
      }),
      /Complete WASM distribution qualification runs/u,
    );
    await assert.rejects(
      qualifyDistributionSbom(path, output, path, {
        windowsLocal: true,
        expectedManifestSha256: pin,
        wasmVerifierDirectory: path,
        wasmSyftExecutable: "fixture-path",
        version,
      }),
      /pinned Windows WASM Syft executable/u,
    );
    assert.equal(existsSync(output), false);
  },
);

test("Ubuntu transfer readback binds candidate source, verifier recipes and actual formatter originals as data", (t) => {
  const path = directory(t);
  const syft = toolPolicy("snapper-wasm-syft");
  const rust = toolPolicy("snapper-rust-audit-info");
  const linuxSyft = syft.executables["linux-x64"];
  const linuxRust = rust.executables["linux-x64"];
  const syftBuild = {
    version: syft.version,
    upstreamSource: syft.baseSource,
    patchSha256: syft.patchSha256,
    executables: { "linux-x64": linuxSyft },
  };
  const rustBuild = {
    version: rust.version,
    lockSha256: rust.lockSha256,
    target: linuxRust.target,
    executable: linuxRust,
  };
  const originals = {
    "rust-audit-info-build.json": record(
      path,
      "rust-audit-info-build.json",
      rustBuild,
    ),
    "syft-build.json": record(path, "syft-build.json", syftBuild),
  };
  const formatter = Object.fromEntries(
    [
      "build-evidence.json",
      "embedded-components.json",
      "logs/rust-audit-final.stdout",
      "notice-originals/COPYRIGHT-library.html",
      "notice-originals/cargo-notices.json",
    ].map((file) => [file, record(path, "formatter/" + file, { file })]),
  );
  record(path, "verifier-transport.json", {
    schemaVersion: 1,
    source,
    linux: {
      [linuxSyft.file]: linuxSyft.sha256,
      [linuxRust.file]: linuxRust.sha256,
    },
    originals,
    formatter,
  });
  assert.throws(
    () => admitWasmVerifierTransport(path, "7".repeat(40)),
    /different source/u,
  );
  const admitted = admitWasmVerifierTransport(path, source);
  assert.equal(admitted.extractorPin.sha256, linuxRust.sha256);
  assert.equal(
    hash(admitted.formatter["build-evidence.json"]),
    formatter["build-evidence.json"],
  );
  record(path, "formatter/build-evidence.json", {});
  assert.throws(
    () => admitWasmVerifierTransport(path, source),
    /Changed transported formatter original/u,
  );
  record(path, "rust-audit-info-build.json", {
    ...rustBuild,
    target: "wrong-target",
  });
  assert.throws(
    () => admitWasmVerifierTransport(path, source),
    /Changed verifier receipt/u,
  );
});

test("distribution executable admits an independently pinned historical version and rejects another", (t) => {
  const path = directory(t);
  const version = "3.0.4";
  const core = "@hadden-industries/markdown-quality";
  record(path, "release-manifest.json", {
    schemaVersion: 1,
    version,
    archives: ["win32-x64", "linux-x64", "core"].map((name) => ({
      name,
      version,
      package: name === "core" ? core : core + "-" + name,
    })),
  });
  const cli = fileURLToPath(
    new URL("../scripts/qualify-distribution-sbom.js", import.meta.url),
  );
  const output = join(path, "output");
  const invoke = (...options) =>
    spawnSync(
      process.execPath,
      [cli, path, output, join(path, "unavailable-recipients"), ...options],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 },
    );
  const correct = invoke("--expected-version", version);
  assert.ifError(correct.error);
  assert.equal(correct.status, 1);
  assert.match(
    correct.stderr,
    /unavailable-recipients/u,
    "The historical tuple reached the required recipient read",
  );
  for (const result of [invoke(), invoke("--expected-version", "3.0.3")]) {
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /verifyReleaseManifestMembership/u);
    assert.doesNotMatch(result.stderr, /unavailable-recipients/u);
  }
  assert.equal(existsSync(output), false);
});

test("complete distribution requires all declared source SBOM bytes", (t) => {
  const path = directory(t);
  const bytes = Buffer.from('{"bomFormat":"CycloneDX"}\n');
  const release = {
    sbom: { filename: "source-sbom.cdx.json", sha256: hash(bytes) },
  };
  assert.throws(() => readDeclaredSourceSbom(path, release), /ENOENT/u);
  writeFileSync(join(path, release.sbom.filename), bytes);
  assert.deepEqual(readDeclaredSourceSbom(path, release), {
    bomFormat: "CycloneDX",
  });
  writeFileSync(join(path, release.sbom.filename), "{}\n");
  assert.throws(
    () => readDeclaredSourceSbom(path, release),
    /source SBOM digest differs/u,
  );
});

test("complete distribution refuses a copied BOM or a swapped platform/layout origin", (t) => {
  const path = directory(t);
  const core = {
    package: "@hadden-industries/markdown-quality",
    version,
    sha256: "a".repeat(64),
    integrity: "sha512-" + Buffer.alloc(64, 3).toString("base64"),
    files: [{ path: "package.json", size: 12, sha256: "b".repeat(64) }],
  };
  const release = { source: { head: source }, archives: [core] };
  const runners = ["windows-2025-vs2026", "ubuntu-26.04"];
  const platforms = ["win32-x64", "linux-x64"];
  const manifestSha256 = "c".repeat(64);
  const node = `v${nodeSupport.reference}`,
    npm = "11.21.2";
  const lockBytes = Buffer.from(
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        ["node_modules/" + core.package]: {
          version,
          integrity: core.integrity,
        },
      },
    }),
  );
  const files = [];
  for (const [index, runner] of runners.entries())
    for (const layout of ["root", "isolated"]) {
      const root = join(path, "recipient-" + runner);
      mkdirSync(root, { recursive: true });
      const bom = Buffer.from(JSON.stringify({ label: runner + ":" + layout }));
      const receipt = (bomBytes, family = platforms[index]) =>
        recipientOrigin({
          layout,
          release,
          manifestSha256,
          platform: family,
          node,
          npm,
          installedFiles: core.files,
          lockBytes,
          bomBytes,
        });
      const name = join(root, layout);
      writeFileSync(name + "-package-lock.json", lockBytes);
      writeFileSync(name + "-sbom.cdx.json", bom);
      writeFileSync(name + "-installation.json", JSON.stringify(receipt(bom)));
      files.push({ name, bom, receipt });
    }
  const check = () =>
    readDistributionRecipientOrigins(path, {
      runners,
      platforms,
      release,
      manifestSha256,
      node,
      npm,
    });
  assert.equal(check().length, 4);
  const [windowsRoot, , ubuntuRoot] = files;
  writeFileSync(ubuntuRoot.name + "-sbom.cdx.json", windowsRoot.bom);
  writeFileSync(
    ubuntuRoot.name + "-installation.json",
    JSON.stringify(ubuntuRoot.receipt(windowsRoot.bom)),
  );
  assert.throws(check, /reused across platform or layout/u);
  writeFileSync(ubuntuRoot.name + "-sbom.cdx.json", ubuntuRoot.bom);
  writeFileSync(
    ubuntuRoot.name + "-installation.json",
    JSON.stringify(ubuntuRoot.receipt(ubuntuRoot.bom, "win32-x64")),
  );
  assert.throws(check, /Recipient origin differs/u);
});

test("the v5 distribution path rejects incomplete source identities before acquiring tools", async (t) => {
  const root = directory(t);
  const output = join(root, "output");
  const version = "5.0.0";
  const archive = {
    name: "core",
    version,
    package: "@hadden-industries/markdown-quality",
    files: [],
  };
  const release = {
    version,
    archives: [archive],
    schemaVersion: 3,
    engine: { backend: "first-party" },
  };
  record(root, "release-manifest.json", release);
  await assert.rejects(
    qualifyDistributionSbom(root, output, root, { version }),
    /Missing core shipment asset/u,
  );
  record(root, "release-manifest.json", { ...release, wasm: {} });
  await assert.rejects(
    qualifyDistributionSbom(root, output, root, { version }),
    /Unexpected first-party evidence/u,
  );
  assert.equal(existsSync(output), false);
});
