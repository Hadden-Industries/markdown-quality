// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readStageInventory } from "../scripts/release-stage-guards.js";
import { stageCore } from "../scripts/core-package-stage.js";
import {
  releaseContract,
  releaseQualificationDirectory,
  verifyReleaseManifestMembership,
} from "../scripts/release-coordinates.js";
import { admitCli } from "../src/cli-admission.js";
import {
  loadExecutionProfile,
  readExecutionProfile,
} from "../src/execution-profile.js";
import { engineIdentity } from "../src/engine-identity.js";

const core = "@hadden-industries/markdown-quality";
const nativeMembers = [`${core}-win32-x64`, `${core}-linux-x64`, core];

function stageCapture(members) {
  const responseBytes = "[]";
  const sha256 = createHash("sha256").update(responseBytes).digest("hex");
  return {
    checkedAt: new Date().toISOString(),
    command: "npm stage list --json --registry=https://registry.npmjs.org/",
    packages: Object.fromEntries(
      members.map((name) => [name, { responseBytes, sha256 }]),
    ),
  };
}

test("the verified release version chooses the exact stage-inventory membership", () => {
  const standalone = stageCapture([core]);
  const native = stageCapture(nativeMembers);
  assert.deepEqual(
    Object.keys(readStageInventory(standalone, { version: "4.0.0" })),
    [core],
  );
  assert.deepEqual(
    Object.keys(readStageInventory(native, { version: "3.0.4" })),
    nativeMembers,
  );
  assert.throws(() => readStageInventory(native, { version: "4.0.0" }));
  assert.throws(() => readStageInventory(standalone, { version: "3.0.4" }));
  assert.deepEqual(
    Object.keys(readStageInventory(standalone, { version: "5.0.0" })),
    [core],
  );
  assert.throws(() => readStageInventory(native, { version: "5.0.0" }));
  assert.throws(() => readStageInventory(standalone, { version: "6.0.0" }));
});

test("v5 uses its own manifest, consumer report and qualification generations", () => {
  const manifest = {
    version: "5.0.0",
    schemaVersion: 3,
    archives: [{ name: "core", package: core, version: "5.0.0" }],
  };
  const contract = verifyReleaseManifestMembership(manifest, "5.0.0");
  assert.equal(contract.backend, "first-party");
  assert.equal(contract.consumerReportSchemaVersion, 3);
  assert.deepEqual(contract.qualificationSchemaVersions, [4]);
  assert.equal(
    releaseQualificationDirectory("5.0.0"),
    "dist/json-qualification-v5",
  );
  assert.equal(releaseContract("4.0.0").backend, "wasm");
  assert.equal(
    releaseQualificationDirectory("4.0.0"),
    "dist/json-qualification-v4",
  );
  assert.throws(() =>
    verifyReleaseManifestMembership({ ...manifest, schemaVersion: 2 }, "5.0.0"),
  );
});

test("the public registry qualifier rejects a historical core-only tuple before acquisition", (t) => {
  const directory = mkdtempSync(
    join(tmpdir(), "markdown-quality-historical-membership-"),
  );
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = join(directory, "incomplete.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      version: "3.0.4",
      source: "a".repeat(40),
      archives: [{ name: "core", package: core, version: "3.0.4" }],
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(
        new URL("../scripts/qualify-public-registry.mjs", import.meta.url),
      ),
      "--manifest",
      manifest,
      "--archives",
      directory,
    ],
    { encoding: "utf8", timeout: 5000, windowsHide: true },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /membership differs/u);
});

test("the v4 pack staging boundary admits only the declared engine and recipient notices", (t) => {
  const directory = mkdtempSync(
    join(tmpdir(), "markdown-quality-release-membership-"),
  );
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "source");
  mkdirSync(join(root, "assets/wasm"), { recursive: true });
  const metadata = {
    name: core,
    version: "4.0.0",
    files: [
      "LICENSE",
      "NOTICE",
      "THIRD-PARTY-NOTICES.md",
      "assets/tool-manifest.json",
      "assets/wasm",
    ],
  };
  const digest = (bytes) => ({
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const wasm = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  const glue = Buffer.from("export const fixture = true;\n");
  const mit = Buffer.from("Fixture Snapper terms\n");
  const rust = Buffer.from("Fixture Rust terms\n");
  for (const [path, content] of [
    ["LICENSE", "Fixture core terms\n"],
    ["NOTICE", "Fixture recipient attribution\n"],
    ["THIRD-PARTY-NOTICES.md", "Fixture third-party notices\n"],
    ["assets/wasm/snapper_bg.wasm", wasm],
    ["assets/wasm/snapper.js", glue],
    ["assets/wasm/LICENSE.snapper", mit],
    ["assets/wasm/THIRD_PARTY_RUST_NOTICES.txt", rust],
    ["package-lock.json", "{}\n"],
    ["package.json", JSON.stringify(metadata)],
    [
      "assets/tool-manifest.json",
      JSON.stringify({
        schemaVersion: 3,
        engine: {
          backend: "wasm",
          target: "wasm32-unknown-unknown",
          wasm: digest(wasm),
          glue: digest(glue),
          notices: {
            "LICENSE.snapper": digest(mit),
            "THIRD_PARTY_RUST_NOTICES.txt": digest(rust),
          },
        },
      }),
    ],
  ]) {
    writeFileSync(join(root, path), content);
  }
  const staged = join(directory, "staged");
  const result = stageCore(root, staged);
  assert.equal(result.metadata.optionalDependencies, undefined);
  assert.ok(result.metadata.files.includes("assets/source-identity.json"));
  assert.deepEqual(
    readFileSync(join(staged, "assets/wasm/snapper_bg.wasm")),
    wasm,
  );
  assert.ok(readFileSync(join(staged, "NOTICE")).length);
  writeFileSync(
    join(root, "assets/wasm/snapper.js"),
    "export const substituted = true;\n",
  );
  assert.throws(() => stageCore(root, join(directory, "substituted")), /glue/u);
  writeFileSync(join(root, "assets/wasm/snapper.js"), glue);
  writeFileSync(
    join(root, "assets/wasm/COPYRIGHT-library.html"),
    "Archival telemetry\n",
  );
  assert.throws(
    () => stageCore(root, join(directory, "extra")),
    /WASM asset membership/u,
  );
});

test("the v5 profile and Git CLI enforce a closed trusted engine tuple", () => {
  const profile = {
    schemaVersion: 4,
    toolchain: { coreArchive: "core.tgz", lockFile: "package-lock.json" },
    trustedProducer: {
      packageVersion: engineIdentity.version,
      sourceCommitId: "a".repeat(40),
      coreArchiveSha256: "b".repeat(64),
      coreArchiveIntegrity: "sha512-" + Buffer.alloc(64).toString("base64"),
      lockSha256: "c".repeat(64),
      engine: engineIdentity,
    },
  };
  assert.deepEqual(loadExecutionProfile({ profile }).value, profile);
  assert.deepEqual(
    readExecutionProfile({ root: process.cwd(), profile: {} }).engine,
    engineIdentity,
  );
  const declared = { ...profile, engine: engineIdentity };
  assert.deepEqual(loadExecutionProfile({ profile: declared }).value, declared);
  const different = { ...engineIdentity, sourceSha256: "f".repeat(64) };
  assert.throws(
    () => loadExecutionProfile({ profile: { ...profile, engine: different } }),
    /execution engine differs from the trusted producer/u,
  );
  assert.throws(
    () =>
      loadExecutionProfile({
        profile: { schemaVersion: 4, engine: different },
      }),
    /execution engine differs from the installed formatter/u,
  );
  for (const change of [
    (candidate) =>
      (candidate.trustedProducer.engine.sourceSha256 = "truncated"),
    (candidate) =>
      (candidate.trustedProducer.engine.nativeExecutableSha256 = "e".repeat(
        64,
      )),
    (candidate) =>
      (candidate.toolchain.nativeArchives = { "win32-x64": "native.tgz" }),
  ]) {
    const candidate = structuredClone(profile);
    change(candidate);
    assert.throws(() => loadExecutionProfile({ profile: candidate }), {
      code: "INVALID_PROFILE",
    });
  }
  assert.throws(
    () => loadExecutionProfile({ profile: { ...profile, schemaVersion: 3 } }),
    { code: "UNSUPPORTED_PROFILE_VERSION" },
  );
  assert.throws(
    () => admitCli(["--native-archive-sha256", "d".repeat(64)], true),
    /--native-archive-sha256 was removed/u,
  );
});
