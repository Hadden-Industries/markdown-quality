// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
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
import { hash } from "../scripts/release-bytes.js";
import {
  admitWasmVerifierTransport,
  qualifyDistributionSbom,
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
