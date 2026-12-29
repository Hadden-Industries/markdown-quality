// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseQualificationDirectory } from "../../scripts/release-coordinates.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(root, "package.json")));
const { version, scripts } = pkg;
const packed = releaseQualificationDirectory(version);

function runRepositoryCli(args) {
  const requestId = randomUUID();
  const result = spawnSync(
    process.execPath,
    [
      resolve(root, "scripts/runRepositoryJsonQuality.mjs"),
      ...args,
      "--request-id",
      requestId,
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
  return { requestId, events, terminal: events.at(-1) };
}

test("the repository CLI checks its own root and includes required one-core and retained performance evidence", () => {
  const { requestId, events, terminal } = runRepositoryCli(["check"]);
  assert.equal(terminal.type, "execution-terminal");
  assert.equal(terminal.schemaVersion, 7);
  assert.equal(terminal.requestId, requestId);
  assert.equal(terminal.operation, "check");
  assert.deepEqual(terminal.operationScope, {
    kind: "repository",
    policy: "repository",
    completeRepositoryCheck: true,
  });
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
  const paths = events
    .filter((event) => event.type === "source")
    .map((event) => event.path);
  const expectedMembers = core.files
    .filter(
      ({ path }) =>
        /\.(?:json|jsonld|sarif)$/iu.test(path) &&
        !path.startsWith("node_modules/"),
    )
    .map(({ path }) => `${packed}/${core.filename}!/package/${path}`);
  assert.equal(new Set(expectedMembers).size, expectedMembers.length);
  assert.deepEqual(
    paths.filter((path) => path.includes(".tgz!/")).sort(),
    expectedMembers.sort(),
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
    assert.ok(paths.includes(path), path);
  assert.ok(paths.every((path) => !path.includes("MPL-SOURCE.tar.xz!/")));
});

test("format:json and normalize:json package scripts preserve repository preflight in dry-run", () => {
  for (const [scriptName, operation] of [
    ["format:json", "format"],
    ["normalize:json", "normalize"],
  ]) {
    const tokens = scripts[scriptName].split(" ");
    assert.equal(tokens[0], "node");
    assert.equal(tokens[1], "scripts/runRepositoryJsonQuality.mjs");
    assert.equal(tokens[2], operation);
    assert.ok(tokens.includes("--write"));
    assert.ok(tokens.includes("--all"));
    const dryRunArgs = tokens
      .slice(2)
      .map((token) => (token === "--write" ? "--dry-run" : token));
    const { requestId, terminal } = runRepositoryCli(dryRunArgs);
    assert.equal(terminal.schemaVersion, 7);
    assert.equal(terminal.requestId, requestId);
    assert.equal(terminal.operation, operation);
    assert.equal(terminal.selectionBasis, "all");
    assert.equal(terminal.operationScope?.kind, "repository");
    assert.equal(terminal.qualityPassed, true);
    assert.equal(terminal.complete, true);
  }
});
