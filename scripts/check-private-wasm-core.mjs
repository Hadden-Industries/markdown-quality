// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [
  packageDirectory,
  controlDirectory,
  nodePath,
  npmPath,
  outputPath,
  recipientPath,
] = process.argv.slice(2);
assert.ok(
  packageDirectory && controlDirectory && nodePath && npmPath && outputPath,
  "Use check-private-wasm-core.mjs PACK_DIRECTORY CONTROL_CONSUMER NODE_EXE NPM_CLI NEW_EVIDENCE_DIRECTORY [RECIPIENT_VERIFICATION]",
);
const scripts = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(scripts, "private-wasm-proof");
const control = resolve(controlDirectory);
const stage = resolve(packageDirectory);
const output = resolve(outputPath);
const executable = resolve(nodePath);
const npm = resolve(npmPath);
const name = "@hadden-industries/markdown-quality";
const readJson = (root, path) =>
  JSON.parse(readFileSync(join(root, path), "utf8"));
const print = (path, value) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
function run(args, cwd) {
  const result = spawnSync(executable, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

const node = run(["--version"], scripts);
const npmVersion = run([npm, "--version"], scripts);
assert.equal(npmVersion, "11.21.2");
const { archive, identity } = readJson(stage, "private-stage-receipt.json");
assert.equal(archive.name, name);
assert.equal(archive.version, "4.0.0");
assert.equal(identity.clean, false);
assert.equal(archive.filename, "hadden-industries-markdown-quality-4.0.0.tgz");
const tarball = readFileSync(join(stage, archive.filename));
assert.equal(
  createHash("sha256").update(tarball).digest("hex"),
  archive.sha256,
);
assert.equal(
  "sha512-" + createHash("sha512").update(tarball).digest("base64"),
  archive.integrity,
);
let recipient = null;
if (recipientPath !== undefined) {
  const bytes = readFileSync(resolve(recipientPath));
  const readback = JSON.parse(bytes);
  assert.equal(readback.passed, true);
  assert.equal(readback.archiveSha256, archive.sha256);
  assert.equal(readback.archiveIntegrity, archive.integrity);
  assert.equal(readback.archiveMembers, archive.entryCount);
  assert.equal(
    readback.stageReceiptSha256,
    createHash("sha256")
      .update(readFileSync(join(stage, "private-stage-receipt.json")))
      .digest("hex"),
  );
  assert.equal(
    readback.syftInventory.observedRuntime,
    readback.syftInventory.expectedRuntime,
  );
  for (const field of ["missing", "unexpected", "buildOnlyMisclassified"])
    assert.deepEqual(readback.syftInventory[field], []);
  recipient = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    ...readback,
  };
}
mkdirSync(output);
writeFileSync(join(output, "subject.tgz"), tarball);
const consumer = join(output, "consumer");
mkdirSync(consumer);
const spec = "file:../subject.tgz";
const metadata = readJson(control, "package.json");
const lock = readJson(control, "package-lock.json");
const core = lock.packages["node_modules/" + name];
assert.equal(core.version, "3.0.4");
metadata.dependencies[name] = spec;
lock.packages[""].dependencies[name] = spec;
core.version = archive.version;
core.integrity = archive.integrity;
core.resolved = spec;
delete core.optionalDependencies;
for (const suffix of ["-win32-x64", "-linux-x64"])
  delete lock.packages["node_modules/" + name + suffix];
print(join(consumer, "package.json"), metadata);
const lockPath = join(consumer, "package-lock.json");
print(lockPath, lock);
const lockBefore = readFileSync(lockPath);
const installation = run(
  [
    npm,
    "ci",
    "--offline",
    "--ignore-scripts",
    "--omit=optional",
    "--no-audit",
    "--no-fund",
  ],
  consumer,
);
assert.deepEqual(readFileSync(lockPath), lockBefore);
for (const file of ["packed-smoke.mjs", "deny-fetch.mjs"])
  copyFileSync(join(fixtureDir, file), join(consumer, file));
const acceptance = JSON.parse(
  run(["--import", "./deny-fetch.mjs", "./packed-smoke.mjs"], consumer),
);
const adverse = JSON.parse(
  run([join(fixtureDir, "packed-loader-qa.mjs"), output, consumer], scripts),
);
const evidence = {
  node,
  npm: npmVersion,
  installation,
  recipient,
  acceptance,
  adverse,
  dependencyRecords: Object.keys(lock.packages).length - 2,
  archiveSha256: archive.sha256,
};
print(join(output, "private-core-acceptance.json"), evidence);
console.log(JSON.stringify(evidence));
