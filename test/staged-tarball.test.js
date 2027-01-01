// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { checkStagedTarball } from "../scripts/verify-staged-tarball.js";

const members = ["win32-x64", "linux-x64", "core"];
const sha = (bytes, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(bytes).digest(encoding);

test("v5 stage inspection binds the exact engine before requiring original stage evidence", () => {
  const tarball = Buffer.from("Downloaded first-party fixture");
  const files = [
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
  ].map((path) => ({ path, size: 2, sha256: sha(path) }));
  const engineSources = Object.fromEntries(
    files
      .filter((file) => file.path.endsWith(".js"))
      .map(({ path, sha256 }) => [path, sha256])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  const manifest = {
    schemaVersion: 3,
    version: "5.0.0",
    engine: {
      backend: "first-party",
      target: "node",
      version: "5.0.0",
      sourceSha256: sha(JSON.stringify(engineSources)),
    },
    engineSources,
    archives: [
      {
        name: "core",
        package: "@hadden-industries/markdown-quality",
        version: "5.0.0",
        sha256: sha(tarball),
        integrity: "sha512-" + sha(tarball, "sha512", "base64"),
        files,
      },
    ],
  };
  const check = (claimed) => {
    const bytes = Buffer.from(JSON.stringify(claimed));
    let result;
    const status = checkStagedTarball(
      ["manifest.json", sha(bytes), "core", "stage-id", "latest", "core.tgz"],
      {
        read: (path) => (path === "manifest.json" ? bytes : tarball),
        report: (value) => (result = value),
      },
    );
    assert.equal(status, 1);
    return result;
  };
  assert.match(check(manifest).reason, /original acknowledged stage/u);
  assert.match(
    check({
      ...manifest,
      engine: { ...manifest.engine, sourceSha256: "f".repeat(64) },
    }).reason,
    /First-party engine identity differs/u,
  );
  assert.match(
    check({ ...manifest, wasm: {} }).reason,
    /Unexpected first-party evidence/u,
  );
  assert.match(
    check({
      ...manifest,
      archives: [
        {
          ...manifest.archives[0],
          files: [
            ...files,
            {
              path: "assets/wasm/snapper_bg.wasm",
              size: 2,
              sha256: "b".repeat(64),
            },
          ],
        },
      ],
    }).reason,
    /Unexpected first-party package member/u,
  );
});

function fixture(
  member = "win32-x64",
  channel = "pilot",
  digestOverrides = {},
) {
  const tarballs = Object.fromEntries(
    members.map((name) => [name, Buffer.from(`Downloaded ${name} fixture`)]),
  );
  const manifest = Buffer.from(
    JSON.stringify({
      version: "3.0.2",
      archives: members.map((name) => ({
        name,
        package:
          "@hadden-industries/markdown-quality" +
          (name === "core" ? "" : `-${name}`),
        version: "3.0.2",
        sha256: sha(tarballs[name]),
        integrity: "sha512-" + sha(tarballs[name], "sha512", "base64"),
        ...(name === member ? digestOverrides : {}),
      })),
    }),
  );
  const files = new Map([
    ["release-manifest.json", manifest],
    ["downloaded.tgz", tarballs[member]],
  ]);
  return {
    files,
    tarballs,
    run() {
      let result;
      const status = checkStagedTarball(
        [
          "release-manifest.json",
          sha(files.get("release-manifest.json")),
          member,
          `original-${member}-stage`,
          channel,
          "downloaded.tgz",
        ],
        {
          read: (path) => files.get(path),
          report: (value) => (result = value),
        },
      );
      return { status, result };
    },
  };
}

test("matching downloaded bytes pass for every member and either reviewed channel", () => {
  for (const member of members)
    for (const channel of ["pilot", "latest"]) {
      const { status, result } = fixture(member, channel).run();
      assert.equal(status, 0);
      assert.equal(result.status, "verified");
      assert.equal(result.stageId, `original-${member}-stage`);
      assert.equal(result.tag, channel);
      assert.equal(
        result.manifestSha256.observed,
        result.manifestSha256.expected,
      );
      assert.deepEqual(result.observed, result.expected);
    }
});

test("a one-byte modification refuses approval evidence with both observed digests", () => {
  const f = fixture();
  const changed = Buffer.from(f.files.get("downloaded.tgz"));
  changed[0] ^= 1;
  f.files.set("downloaded.tgz", changed);
  const { status, result } = f.run();
  assert.equal(status, 1);
  assert.equal(result.status, "refused");
  assert.equal(result.stageId, "original-win32-x64-stage");
  assert.notEqual(result.observed.sha256, result.expected.sha256);
  assert.notEqual(result.observed.integrity, result.expected.integrity);
});

test("either digest mismatch independently refuses the same downloaded bytes", () => {
  const otherBytes = Buffer.from("Different archive bytes");
  for (const [field, value, matching] of [
    ["sha256", sha(otherBytes), "integrity"],
    ["integrity", "sha512-" + sha(otherBytes, "sha512", "base64"), "sha256"],
  ]) {
    const { status, result } = fixture("win32-x64", "pilot", {
      [field]: value,
    }).run();
    assert.equal(status, 1);
    assert.equal(result.status, "refused");
    assert.notEqual(result.observed[field], result.expected[field]);
    assert.equal(result.observed[matching], result.expected[matching]);
  }
});

test("another package member's tarball cannot satisfy the selected stage check", () => {
  const f = fixture();
  f.files.set("downloaded.tgz", f.tarballs["linux-x64"]);
  const { status, result } = f.run();
  assert.equal(status, 1);
  assert.equal(result.status, "refused");
  assert.equal(result.package, "@hadden-industries/markdown-quality-win32-x64");
  assert.notEqual(result.observed.sha256, result.expected.sha256);
  assert.notEqual(result.observed.integrity, result.expected.integrity);
});

test("native staging requires the complete ordered tuple even with the legacy header", () => {
  for (const header of [undefined, 1]) {
    const original = fixture("core");
    const manifest = JSON.parse(original.files.get("release-manifest.json"));
    manifest.schemaVersion = header;
    original.files.set(
      "release-manifest.json",
      Buffer.from(JSON.stringify(manifest)),
    );
    assert.equal(original.run().status, 0);
    const coreOnly = { ...manifest, archives: [manifest.archives.at(-1)] };
    original.files.set(
      "release-manifest.json",
      Buffer.from(JSON.stringify(coreOnly)),
    );
    assert.match(original.run().result.reason, /membership differs/u);
    manifest.archives.reverse();
    original.files.set(
      "release-manifest.json",
      Buffer.from(JSON.stringify(manifest)),
    );
    assert.match(original.run().result.reason, /membership differs/u);
  }
});
