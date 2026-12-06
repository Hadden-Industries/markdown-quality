// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { npmCliPath } from "./commands.js";
import { releaseContract } from "./release-coordinates.js";
import { digest } from "../src/contracts.js";

const hex = /^[a-f0-9]{64}$/u;
const paths = (name) => `node_modules/${name}`;
const dependencies = [
  "dependencies",
  "optionalDependencies",
  "devDependencies",
  "peerDependencies",
];

/** Use npm's tar reader to reopen one bounded member of the admitted core. */
export function readCoreArchiveMember(archive, path, memberPath) {
  const member = archive.files.find(({ path }) => path === memberPath);
  assert.ok(member && member.size > 0 && member.size <= 65_536);
  const tar = createRequire(npmCliPath())("tar");
  const chunks = [];
  let occurrences = 0;
  tar.t({
    file: path,
    sync: true,
    strict: true,
    onentry(entry) {
      if (entry.path !== `package/${memberPath}`) return;
      assert.equal(++occurrences, 1);
      assert.equal(entry.size, member.size);
      entry.on("data", (part) => chunks.push(part));
    },
  });
  const bytes = Buffer.concat(chunks);
  assert.equal(bytes.length, member.size);
  assert.equal(digest(bytes), member.sha256);
  return bytes;
}

export function readComparisonCorePackage(archive, path) {
  const bytes = readCoreArchiveMember(archive, path, "package.json");
  const value = JSON.parse(bytes);
  assert.equal(value.name, archive.package);
  assert.equal(value.version, archive.version);
  assert.equal(value.optionalDependencies, undefined);
  return { bytes, value };
}

export function comparisonCorePackage(archive, path) {
  return readComparisonCorePackage(archive, path).value;
}

function admittedLock(bytes, expected) {
  assert.match(expected, hex);
  assert.equal(
    digest(bytes),
    expected,
    "Comparison lock differs from the independently pinned original",
  );
  const text = bytes.toString("utf8");
  const lock = JSON.parse(text);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const serialize = (value) =>
    Buffer.from((JSON.stringify(value, null, 2) + "\n").replaceAll("\n", eol));
  assert.deepEqual(
    bytes,
    serialize(lock),
    "Comparison lock has no byte-exact npm presentation",
  );
  assert.equal(lock.lockfileVersion, 3);
  return { lock, serialize };
}

function historicalRecords(lock, core) {
  const corePath = paths(core.package);
  const previous = lock.packages[corePath];
  const contract = releaseContract(previous.version);
  assert.equal(contract.kind, "native");
  assert.equal(contract.members.core, core.package);
  const companions = Object.entries(contract.members).filter(
    ([role]) => role !== "core",
  );
  const original = lock.packages[""].dependencies;
  assert.deepEqual(Object.keys(original), [core.package]);
  assert.ok(
    [previous.version, previous.resolved].includes(original[core.package]),
  );
  assert.deepEqual(
    previous.optionalDependencies,
    Object.fromEntries(companions.map(([, name]) => [name, previous.version])),
  );
  const removed = new Set(["", corePath]);
  for (const [role, name] of companions) {
    const record = lock.packages[paths(name)];
    const [os, arch] = role.split("-");
    assert.equal(record.version, previous.version);
    assert.equal(record.optional, true);
    assert.deepEqual(record.os, [os]);
    assert.deepEqual(record.cpu, [arch]);
    assert.match(record.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/u);
    removed.add(paths(name));
  }
  const shared = Object.fromEntries(
    Object.entries(lock.packages).filter(([name]) => !removed.has(name)),
  );
  for (const [name, entry] of [
    ["", lock.packages[""]],
    ...Object.entries(shared),
  ])
    for (const key of dependencies)
      for (const [, companion] of companions)
        assert.ok(
          !Object.hasOwn(entry[key] ?? {}, companion) &&
            !name.endsWith(`/node_modules/${companion}`),
          `Unexpected second native edge: ${name}`,
        );
  return { corePath, previous, companions, shared };
}

/** Transfer the two exact native optional edges away from an otherwise identical npm graph. */
export function projectComparisonConsumer({
  archive,
  packageMetadata,
  baseline,
  baselineSha256,
  appendix,
  appendixSha256,
}) {
  const { lock, serialize } = admittedLock(baseline, baselineSha256);
  const { corePath, previous, companions, shared } = historicalRecords(
    lock,
    archive,
  );
  for (const property of ["dependencies", "license", "engines", "bin"])
    assert.deepEqual(
      packageMetadata[property],
      previous[property],
      `Core ${property} changed since the approved comparison lock`,
    );
  assert.equal(Boolean(appendix), Boolean(appendixSha256));
  if (appendix) {
    const original = historicalRecords(
      admittedLock(appendix, appendixSha256).lock,
      archive,
    );
    assert.equal(original.previous.version, previous.version);
    assert.deepEqual(
      serialize(original.shared),
      serialize(shared),
      "Comparison control and immutable appendix disagree",
    );
  }
  const resolved = `file:archives/${archive.filename}`;
  const pkg = {
    private: true,
    type: "module",
    dependencies: { [archive.package]: resolved },
  };
  lock.packages[""].dependencies[archive.package] = resolved;
  lock.packages[corePath] = {
    ...previous,
    version: archive.version,
    resolved,
    integrity: archive.integrity,
  };
  delete lock.packages[corePath].optionalDependencies;
  for (const [, companion] of companions)
    delete lock.packages[paths(companion)];
  const surviving = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([path]) => path !== "" && path !== corePath,
    ),
  );
  assert.deepEqual(serialize(surviving), serialize(shared));
  return {
    pkg,
    bytes: serialize(lock),
    comparison: {
      baselineLockSha256: baselineSha256,
      ...(appendix ? { appendixLockSha256: appendixSha256 } : {}),
      baselineCoreVersion: previous.version,
      sharedRecords: Object.keys(shared).length,
      sharedRecordsSha256: digest(Buffer.from(JSON.stringify(shared))),
      removedCompanions: companions.map(([, name]) => name),
    },
  };
}
