// SPDX-License-Identifier: AGPL-3.0-only
/** Read-only admission of the frozen core archive, exact package and consumer lock. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { validateFrozenMatrix } from "./node-matrix.js";
import {
  releaseContract,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { nativeReleasePackages } from "./release-identity.js";
import {
  hash as digest,
  releaseBytes,
  verifyArchiveBytes,
} from "./release-bytes.js";
import {
  comparisonCorePackage,
  projectComparisonConsumer,
} from "./comparison-consumer-lock.js";

const boundedBytes = (path) => releaseBytes(path, 1_048_576);

export function readFrozenCoreArchive(archives) {
  const manifestBytes = boundedBytes(join(archives, "release-manifest.json"));
  const release = JSON.parse(manifestBytes);
  const contract = verifyReleaseManifestMembership(release, release.version);
  assert.equal(contract.kind, "core-only");
  validateFrozenMatrix(release.qualificationMatrix, release.runtimePolicy);
  assert.equal(release.source.clean, true);
  assert.match(release.source.head, /^[a-f0-9]{40}$/u);
  assert.match(release.source.tree, /^[a-f0-9]{40}$/u);
  const [core] = release.archives;
  assert.equal(
    core.filename,
    core.package.slice(1).replace("/", "-") + "-" + release.version + ".tgz",
  );
  const archive = releaseBytes(join(archives, core.filename), 20_000_000);
  verifyArchiveBytes(archive, core);
  if (contract.backend === "first-party")
    verifyFirstPartyArchiveInventory(release, core.files);
  assert.equal(
    digest(boundedBytes(join(archives, "build-package-lock.json"))),
    release.source.lockSha256,
  );
  return { release, core, archive, manifestSha256: digest(manifestBytes) };
}

export const consumerPackage = (core) => ({
  name: "markdown-quality-frozen-consumer",
  version: "1.0.0",
  private: true,
  dependencies: { [core.package]: `file:archives/${core.filename}` },
});

/** Dedicated v5 consumers resolve only the public root and the exact core. */
export function verifyFirstPartyConsumerLock(lock, corePackage) {
  const corePath = `node_modules/${corePackage}`;
  assert.deepEqual(
    Object.keys(lock.packages).sort(),
    ["", corePath],
    "Unexpected first-party consumer lock graph",
  );
  const entry = lock.packages[corePath];
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
    "bundleDependencies",
    "bundledDependencies",
  ]) {
    assert.equal(
      Object.keys(entry[field] ?? {}).length,
      0,
      "Unexpected first-party core lock " + field,
    );
  }
}

export function receiptFor(input, pkg, lock, projected) {
  const { release, core, manifestSha256 } = input;
  assert.deepEqual(JSON.parse(pkg), projected?.pkg ?? consumerPackage(core));
  const consumerLock = JSON.parse(lock);
  if (releaseContract(release.version).backend === "first-party") {
    assert.ok(
      !projected,
      "First-party consumers require their own frozen lock",
    );
    verifyFirstPartyConsumerLock(consumerLock, core.package);
  }
  const corePath = `node_modules/${core.package}`;
  const entry = consumerLock.packages[corePath];
  assert.equal(consumerLock.lockfileVersion, 3);
  assert.deepEqual(
    consumerLock.packages[""].dependencies,
    consumerPackage(core).dependencies,
  );
  assert.equal(entry.version, release.version);
  assert.equal(entry.integrity, core.integrity);
  assert.equal(entry.resolved, `file:archives/${core.filename}`);
  for (const [path, dependency] of Object.entries(consumerLock.packages)) {
    if (!path) continue;
    assert.ok(
      !Object.values(nativeReleasePackages).some((name) =>
        path.endsWith(`node_modules/${name}`),
      ),
      `Unexpected companion in the independent lock: ${path}`,
    );
    assert.ok(!dependency.inBundle && !dependency.link, path);
    if (path === corePath) continue;
    assert.match(dependency.resolved, /^https:\/\//u);
    assert.match(dependency.integrity, /^sha(?:256|384|512)-/u);
  }
  return {
    schemaVersion: 1,
    manifestSha256,
    source: release.source,
    version: release.version,
    coreSha256: core.sha256,
    coreIntegrity: core.integrity,
    packageSha256: digest(pkg),
    lockSha256: digest(lock),
    npm: release.runtimePolicy.consumerNpm,
    ...(projected ? { comparison: projected.comparison } : {}),
  };
}

export function readFrozenCoreInputs(archives, fixture) {
  const input = readFrozenCoreArchive(archives);
  const { release, core, archive } = input;
  assert.ok(release.qualificationMatrix.node.includes(process.versions.node));
  const seed = join(fixture, "seed");
  const pkg = boundedBytes(join(seed, "package.json"));
  const lock = boundedBytes(join(seed, "package-lock.json"));
  const recorded = JSON.parse(
    boundedBytes(join(fixture, "consumer-fixture.json")),
  );
  let projected;
  if (recorded.comparison) {
    assert.notEqual(
      releaseContract(release.version).backend,
      "first-party",
      "First-party consumers require their own frozen lock",
    );
    const { baselineLockSha256, appendixLockSha256 } = recorded.comparison;
    projected = projectComparisonConsumer({
      archive: core,
      packageMetadata: comparisonCorePackage(
        core,
        join(archives, core.filename),
      ),
      baseline: boundedBytes(join(fixture, "baseline-package-lock.json")),
      baselineSha256: baselineLockSha256,
      appendix:
        appendixLockSha256 &&
        boundedBytes(join(fixture, "appendix-package-lock.json")),
      appendixSha256: appendixLockSha256,
    });
    assert.deepEqual(
      lock,
      projected.bytes,
      "Frozen recipient lock differs from the comparison projection",
    );
  }
  const receipt = receiptFor(input, pkg, lock, projected);
  assert.deepEqual(recorded, receipt);
  return { release, core, receipt, archive, pkg, lock };
}
