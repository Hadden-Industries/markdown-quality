// SPDX-License-Identifier: AGPL-3.0-only
/** Admit one clean source-bound archive/consumer pair for ordinary product verification. */
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { native } from "./commands.js";
import { hash, releaseBytes } from "./release-bytes.js";
import { validateFrozenMatrix, nodeSupport } from "./node-matrix.js";
import {
  releaseContract,
  releaseQualificationDirectory,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { frozenCoreConsumer } from "./installed-diagnostic.js";
import { verifyPublicationArchiveBytes } from "./prepare-publication-environment.js";

export function withVerificationWorkspace(
  operation,
  parent = realpathSync(tmpdir()),
) {
  const work = mkdtempSync(join(parent, "markdown-quality-verify-"));
  try {
    return operation(work);
  } finally {
    if (realpathSync(work) === work)
      rmSync(work, { recursive: true, force: true });
  }
}

export function admitVerificationArchives({ root, archives, version, matrix }) {
  const bytes = releaseBytes(
    join(archives, "release-manifest.json"),
    1_048_576,
  );
  const manifest = JSON.parse(bytes);
  const git = (...args) =>
    native("git", ["--no-optional-locks", "-C", root, ...args]).trim();
  assert.equal(
    manifest.version,
    version,
    "Frozen archive version differs from the requested source",
  );
  assert.equal(
    manifest.source.clean,
    true,
    "Frozen archive was not packed from a clean source",
  );
  const [head, tree] = git("rev-parse", "HEAD", "HEAD^{tree}").split(/\r?\n/u);
  assert.equal(
    manifest.source.head,
    head,
    "Frozen archive differs from the requested source commit",
  );
  assert.equal(
    manifest.source.tree,
    tree,
    "Frozen archive differs from the requested source tree",
  );
  assert.deepEqual(
    manifest.runtimePolicy,
    nodeSupport,
    "Frozen archive policy differs from this source",
  );
  assert.deepEqual(
    validateFrozenMatrix(manifest.qualificationMatrix),
    matrix,
    "Frozen archive matrix differs from the requested policy",
  );
  assert.equal(
    git("status", "--porcelain", "--untracked-files=normal"),
    "",
    "Verification requires the requested clean source checkout",
  );
  if (releaseContract(version).backend === "first-party") {
    verifyReleaseManifestMembership(manifest, version);
    verifyFirstPartyArchiveInventory(manifest, manifest.archives[0].files);
  }
  return { bytes, manifest };
}

/** The repository JSON census reads the active cache. Admit precisely the tested generation. */
export function admitVerificationJsonGeneration({ root, bytes, manifest }) {
  const current = join(root, releaseQualificationDirectory(manifest.version));
  const local = releaseBytes(
    join(current, "release-manifest.json"),
    1_048_576,
    "The active JSON cache must contain the same frozen archive generation",
  );
  assert.ok(
    local.equals(bytes),
    "The active JSON cache differs from the frozen archive generation",
  );
  verifyPublicationArchiveBytes(current, manifest);
  assert.equal(
    hash(releaseBytes(join(current, "build-package-lock.json"), 1_048_576)),
    manifest.source.lockSha256,
  );
  assert.equal(manifest.sbom.filename, "source-sbom.cdx.json");
  assert.equal(
    hash(releaseBytes(join(current, manifest.sbom.filename), 20_000_000)),
    manifest.sbom.sha256,
  );
  for (const [file, pin] of Object.entries(manifest.wasmEvidence ?? {})) {
    assert.match(file, /^wasm-[a-zA-Z0-9._-]+$/u);
    assert.equal(hash(releaseBytes(join(current, file), 32_000_000)), pin);
  }
  return current;
}

export function admitVerificationConsumer({ archives, consumer }) {
  return frozenCoreConsumer(archives, consumer).receipt;
}
