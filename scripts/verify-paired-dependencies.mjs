// SPDX-License-Identifier: AGPL-3.0-only
/** Verify physical installed libraries against the pinned npm archive bytes. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  writeFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

const args = process.argv.slice(2);
const baselineOnly = args[0] === "--baseline-only";
const [
  npmCli,
  cache,
  sharedGraph,
  firstArm,
  secondArm,
  firstWrappers,
  secondWrappers,
] = baselineOnly ? [...args.slice(1, 5), undefined, args[5]] : args;
const arms = baselineOnly
  ? [[firstArm, firstWrappers]]
  : [
      [firstArm, firstWrappers],
      [secondArm, secondWrappers],
    ];
const npm = createRequire(resolve(npmCli));
const [pacote, cacache] = ["pacote", "cacache"].map((name) => npm(name));
const graph = JSON.parse(readFileSync(sharedGraph));
if (baselineOnly)
  assert.ok(Object.keys(graph).length > 0, "Baseline npm graph is empty");
else
  assert.equal(
    Object.keys(graph).length,
    157,
    "Both arms require all 157 shared npm records",
  );

const digest = (data) => createHash("sha256").update(data).digest("hex");
const safe = (name) =>
  typeof name === "string" &&
  name.length <= 1_024 &&
  !/[\\:\u0000-\u001f]/u.test(name) &&
  name.split("/").every((part) => part && part !== "." && part !== "..");
const packageName = /^[a-z0-9._-]+$/u;

function ownedDirectory(root, path) {
  assert.ok(safe(path), "Unsafe dependency location: " + path);
  let current = root;
  for (const part of path.split("/")) {
    current = join(current, part);
    assert.ok(
      lstatSync(current).isDirectory(),
      "Linked or missing dependency directory: " + path,
    );
  }
  assert.ok(realpathSync(current).startsWith(realpathSync(root) + sep));
  return current;
}

function installedLocations(root) {
  const locations = [];
  function descend(prefix) {
    const directory = ownedDirectory(root, prefix);
    for (const name of readdirSync(directory)) {
      if (name === ".bin" || name === ".package-lock.json") continue;
      assert.ok(
        packageName.test(name) ||
          (name.startsWith("@") && packageName.test(name.slice(1))),
      );
      if (name.startsWith("@")) {
        const scope = ownedDirectory(root, prefix + "/" + name);
        for (const child of readdirSync(scope)) {
          assert.ok(packageName.test(child));
          packageAt(prefix + "/" + name + "/" + child);
        }
      } else packageAt(prefix + "/" + name);
    }
  }
  function packageAt(location) {
    const pkg = ownedDirectory(root, location);
    locations.push(location);
    if (readdirSync(pkg).includes("node_modules"))
      descend(location + "/node_modules");
  }
  descend("node_modules");
  return locations.sort();
}

function fileInventory(directory, allowNested) {
  const files = [];
  function walk(prefix) {
    for (const entry of readdirSync(join(directory, prefix), {
      withFileTypes: true,
    })) {
      const member = (prefix ? prefix + "/" : "") + entry.name;
      assert.ok(safe(member));
      if (allowNested && member === "node_modules") continue;
      assert.ok(
        entry.isDirectory() || entry.isFile(),
        "Linked dependency file: " + member,
      );
      if (entry.isDirectory()) walk(member);
      else {
        const path = join(directory, member);
        const info = lstatSync(path);
        assert.ok(
          info.isFile() && info.size <= 16_000_000,
          "Invalid dependency file: " + member,
        );
        files.push({
          path: member,
          bytes: info.size,
          sha256: digest(readFileSync(path)),
        });
      }
    }
  }
  walk("");
  return files.sort((a, b) => a.path.localeCompare(b.path, "en"));
}

const expectedLocations = Object.keys(graph);
for (const [arm, wrapperLocations] of arms) {
  const expected = [
    ...expectedLocations,
    ...JSON.parse(wrapperLocations),
  ].sort();
  assert.equal(
    new Set(expected).size,
    expected.length,
    "Duplicate package location",
  );
  assert.deepEqual(
    installedLocations(arm),
    expected,
    "A consumer has missing or extra installed dependencies",
  );
}
const workspace = mkdtempSync(
  join(realpathSync(tmpdir()), "markdown-quality-paired-dependencies-"),
);
try {
  assert.ok(lstatSync(cache).isDirectory(), "Missing pinned npm cache");
  const cacheDirectory = join(cache, "_cacache");
  const scratchCache = join(workspace, "npm-cache");
  const result = {};
  const recorded = new Map();
  for (const [index, [path, entry]] of Object.entries(graph).entries()) {
    assert.ok(
      safe(path) && path.startsWith("node_modules/"),
      "Unsafe package location: " + path,
    );
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//u);
    assert.match(entry.integrity, /^sha(?:256|384|512)-/u);
    assert.ok(
      !entry.link && !entry.inBundle,
      "Unexpected mutable dependency: " + path,
    );
    const key = entry.resolved + "\n" + entry.integrity;
    if (!recorded.has(key)) {
      const origin = join(workspace, "package-" + index);
      const original = await cacache.get.hasContent(
        cacheDirectory,
        entry.integrity,
      );
      assert.ok(
        original && original.size > 0 && original.size <= 20_000_000,
        "Expected a bounded cached package archive for " + path,
      );
      const bytes = await cacache.get.byDigest(cacheDirectory, entry.integrity);
      assert.equal(bytes.length, original.size);
      const tarball = join(workspace, "package-" + index + ".tgz");
      writeFileSync(tarball, bytes, { flag: "wx" });
      await pacote.extract("file:" + tarball, origin, {
        integrity: entry.integrity,
        cache: scratchCache,
        offline: true,
        ignoreScripts: true,
      });
      const metadata = JSON.parse(readFileSync(join(origin, "package.json")));
      recorded.set(key, { metadata, files: fileInventory(origin, false) });
    }
    const { metadata, files } = recorded.get(key);
    assert.equal(
      metadata.version,
      entry.version,
      "Pinned archive version differs from the lock",
    );
    assert.equal(
      metadata.name,
      entry.name ?? path.split("node_modules/").at(-1),
      "Pinned archive package name differs from the lock",
    );
    for (const [arm] of arms)
      assert.deepEqual(
        fileInventory(ownedDirectory(arm, path), true),
        files,
        "Installed dependency differs from the checksum-verified npm archive: " +
          path,
      );
    result[path] = {
      name: metadata.name,
      version: metadata.version,
      integrity: entry.integrity,
      files: files.length,
      inventorySha256: digest(JSON.stringify(files)),
    };
  }
  console.log(JSON.stringify({ records: result }));
} finally {
  if (realpathSync(workspace) === workspace)
    rmSync(workspace, { recursive: true, force: true });
}
