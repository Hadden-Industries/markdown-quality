// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseQualificationDirectory } from "../../scripts/release-coordinates.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(readFileSync(resolve(root, "package.json")));
const packed = releaseQualificationDirectory(version);

test("the repository CLI checks its own root and includes required one-core and retained performance evidence", () => {
  const result = spawnSync(
    process.execPath,
    [
      resolve(root, "scripts/runRepositoryJsonQuality.mjs"),
      "check",
      "--ndjson",
    ],
    {
      cwd: tmpdir(),
      encoding: "utf8",
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  assert.ifError(result.error);
  const lines = result.stdout.trim().split(/\r?\n/u);
  assert.equal(result.status, 0, result.stderr || lines.at(-1));
  const events = lines.map((line) => JSON.parse(line));
  const terminal = events.at(-1);
  assert.equal(terminal.type, "execution-terminal");
  assert.equal(terminal.root, resolve(root));
  assert.equal(terminal.inventoryComplete, true);
  assert.equal(terminal.contractSatisfied, true);

  const release = JSON.parse(
    readFileSync(resolve(root, packed, "release-manifest.json"), "utf8"),
  );
  assert.equal(release.schemaVersion, 3);
  assert.equal(release.engine.backend, "first-party");
  assert.ok(!Object.hasOwn(release, "wasmEvidence"));
  assert.deepEqual(
    release.archives.map(({ name }) => name),
    ["core"],
  );
  const [core] = release.archives;
  const paths = new Set(
    events
      .filter((event) => event.type === "source")
      .map((event) => event.path),
  );
  for (const path of [
    "docs/releases/1.0.3.json",
    packed + "/release-manifest.json",
    packed + "/source-sbom.cdx.json",

    `${packed}/${core.filename}!/package/package.json`,
    `${packed}/${core.filename}!/package/assets/source-identity.json`,
    "test/fixtures/performance-incumbents/owlapi.json.gz!/owlapi.json",
    "test/fixtures/performance-incumbents/webvowl.json.gz!/webvowl.json",
  ])
    assert.ok(paths.has(path), path);
  assert.ok([...paths].every((path) => !path.includes("MPL-SOURCE.tar.xz!/")));
});
