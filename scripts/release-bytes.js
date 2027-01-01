// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
export const hash = (bytes, algorithm = "sha256") =>
  createHash(algorithm).update(bytes).digest("hex");
/** Release-local bounded acquisition. Runtime identity-aware readers stay separate. */
export function releaseBytes(path, maximum, message) {
  const stat = lstatSync(path);
  assert.ok(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1 &&
      stat.size <= maximum,
    message,
  );
  const bytes = readFileSync(path);
  assert.ok(bytes.length <= maximum);
  return bytes;
}
export function archiveDigests(bytes) {
  return {
    sha256: hash(bytes),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  };
}

export function verifyArchiveDigests(observed, archive) {
  assert.equal(observed.sha256, archive.sha256);
  assert.equal(observed.integrity, archive.integrity);
}

export function verifyArchiveBytes(bytes, archive) {
  verifyArchiveDigests(archiveDigests(bytes), archive);
}

/** Read the committed producer inputs that a current archive explicitly retains. */
export function readDeclaredProducerInputs(release, directory) {
  if (release.sourcePackageFilename === undefined) {
    assert.notEqual(
      release.schemaVersion,
      3,
      "Missing first-party producer originals",
    );
    return [];
  }
  assert.ok([2, 3].includes(release.schemaVersion));
  assert.equal(release.sourcePackageFilename, "build-package.json");
  return Object.entries({
    "build-package.json": release.sourcePackageDigest,
    "build-package-lock.json": release.source.lockSha256,
  }).map(([name, sha256]) => {
    assert.match(sha256, /^[a-f0-9]{64}$/u);
    const bytes = releaseBytes(join(directory, name), 1_048_576);
    assert.equal(
      hash(bytes),
      sha256,
      `Producer original digest differs: ${name}`,
    );
    return { name, bytes, sha256 };
  });
}
