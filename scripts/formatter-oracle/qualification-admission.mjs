// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { native } from "../commands.js";
import {
  readFrozenCoreArchive,
  readFrozenCoreInputs,
} from "../frozen-core-inputs.js";
import { hash, releaseBytes } from "../release-bytes.js";
import { releaseContract } from "../release-coordinates.js";
import { assessStrictReport } from "./qualification-assessment.mjs";
import { checkoutSnapperRuntime } from "./pinned-snapper.mjs";

const digest = /^[a-f0-9]{64}$/u;
const issuedManifest =
  "70d1c37c85862d6049d8bbaf9bfb886f2157a73c999af9bdaa6eaa01635b045d";
const issuedHead = "bc1039fc0bba3de115980c62551dd8ae9cb04a33";
const issuedConsumerLock =
  "b9b61e3e8e677ca93e3082eda368717dec84e59f2a89fc112def5a07bec849bf";
const referenceRoles = ["checkout-snapper", "issued-snapper", "issued-sdk"];

function readExpected(path, expected, limit) {
  assert.match(expected, digest);
  const bytes = releaseBytes(path, limit);
  assert.equal(hash(bytes), expected, "Unexpected bytes in " + path);
  return bytes;
}

function checkoutSource(root, source) {
  const git = (...args) =>
    native("git", ["--no-optional-locks", "-C", root, ...args]).trim();
  const [head, tree] = git("rev-parse", "HEAD", "HEAD^{tree}").split(/\r?\n/u);
  assert.equal(source.head, head, "Strict report scope targets another commit");
  assert.equal(source.tree, tree, "Strict report scope targets another tree");
  assert.equal(
    git("status", "--porcelain"),
    "",
    "Qualification requires clean source",
  );
  git("verify-commit", head);
  assert.equal(
    hash(releaseBytes(join(root, "package-lock.json"), 1_048_576)),
    source.lockSha256,
    "Strict report scope targets another producer lock",
  );
}

function packageIdentity(artifact) {
  const { receipt } = artifact;
  return {
    head: receipt.source.head,
    tree: receipt.source.tree,
    lockSha256: receipt.source.lockSha256,
    manifestSha256: receipt.manifestSha256,
    archiveSha256: receipt.coreSha256,
    consumerSha256: receipt.lockSha256,
  };
}

function admitIssued(archives, consumer) {
  const issued = readFrozenCoreArchive(archives);
  const { release, core, manifestSha256 } = issued;
  assert.equal(release.version, "4.0.1");
  assert.equal(release.source.head, issuedHead);
  assert.equal(manifestSha256, issuedManifest);
  const lock = JSON.parse(
    readExpected(
      join(consumer, "package-lock.json"),
      issuedConsumerLock,
      1_048_576,
    ),
  );
  const entry = lock.packages["node_modules/" + core.package];
  assert.equal(entry.version, release.version);
  assert.equal(entry.integrity, core.integrity);
  return {
    ...issued,
    identity: {
      head: release.source.head,
      tree: release.source.tree,
      lockSha256: release.source.lockSha256,
      manifestSha256,
      archiveSha256: core.sha256,
      consumerSha256: issuedConsumerLock,
    },
  };
}

function checkScope(scope) {
  assert.equal(scope.version, 1);
  assert.equal(typeof scope.parentObserved, "boolean");
  assert.deepEqual(
    Object.keys(scope.subjects).sort(),
    [
      "candidate",
      ...referenceRoles,
      ...(scope.parentObserved ? ["parent"] : []),
    ].sort(),
  );
  for (const role of referenceRoles)
    assert(
      scope.obligations.some(({ references }) => references.includes(role)),
      "No observations requested for " + role,
    );
  assert(Array.isArray(scope.targeted));
  assert(Array.isArray(scope.conflicts));
  const challenge = scope.obligations.filter(
    ({ cohort }) => cohort === "challenge",
  );
  assert(
    challenge.length > 0 &&
      challenge.every(({ mandatory }) => mandatory === true),
  );
}

export async function qualifyComparison(
  root,
  scopeFile,
  expectedScopeSha256,
  reportFile,
) {
  const scope = JSON.parse(
    readExpected(scopeFile, expectedScopeSha256, 8_388_608),
  );
  checkScope(scope);
  checkoutSource(root, scope.subjects.candidate);

  const local = (key) => resolve(dirname(scopeFile), scope.inputs[key]);
  readExpected(local("profile"), scope.profileSha256, 1_048_576);
  readExpected(local("challenge"), scope.challengeSha256, 8_388_608);

  const current = readFrozenCoreInputs(
    local("candidateArchives"),
    local("candidateConsumer"),
  );
  assert.equal(releaseContract(current.release.version).backend, "first-party");
  assert.deepEqual(
    packageIdentity(current),
    scope.subjects.candidate,
    "Candidate archive or consumer differs from the frozen scope",
  );
  const issued = admitIssued(local("issuedArchives"), local("issuedConsumer"));
  assert.deepEqual(
    issued.identity,
    scope.subjects["issued-sdk"],
    "Issued archive or consumer differs from the frozen scope",
  );

  const checkout = await checkoutSnapperRuntime();
  assert.deepEqual(checkout.identity, scope.subjects["checkout-snapper"]);
  const wasm = issued.core.files.filter(
    ({ path }) => path === "assets/wasm/snapper_bg.wasm",
  );
  assert.equal(wasm.length, 1, "Missing issued Snapper module");
  assert.deepEqual(
    {
      manifestSha256: issued.manifestSha256,
      archiveSha256: issued.core.sha256,
      wasmSha256: wasm[0].sha256,
    },
    scope.subjects["issued-snapper"],
  );

  const bytes = releaseBytes(reportFile, 32 * 1024 * 1024);
  const report = JSON.parse(bytes);
  assert.equal(
    bytes.toString("utf8"),
    // eslint-disable-next-line json-quality/no-json-stringify-identity -- The single-frame contract checks exact producer bytes and rejects duplicate object keys.
    JSON.stringify(report) + "\n",
    "Report requires one canonical JSON frame",
  );
  return assessStrictReport({ ...scope, sha256: expectedScopeSha256 }, report);
}
