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
const commitId = /^[a-f0-9]{40}$/u;
// Full-corpus evidence expands each input into multiple per-role measurements.
// The scope and report each have their own bounded, unsharded file allowance.
const qualificationEvidenceLimit = 64 * 1024 * 1024;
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

function canonicalFrame(bytes, message) {
  const value = JSON.parse(bytes);
  assert(bytes.equals(Buffer.from(JSON.stringify(value) + "\n")), message);
  return value;
}

export function parseQualificationReport(bytes) {
  return canonicalFrame(bytes, "Report requires one canonical JSON frame");
}

function challengeMeasurementKey(...parts) {
  return JSON.stringify(parts);
}

export function verifyChallengeInventory(
  bytes,
  obligations,
  parentObserved = false,
) {
  const inventory = canonicalFrame(
    bytes,
    "Challenge inventory requires one canonical JSON frame",
  );
  assert.deepEqual(Object.keys(inventory), ["cases"]);
  assert(Array.isArray(inventory.cases) && inventory.cases.length > 0);

  const cases = new Map();
  for (const item of inventory.cases) {
    assert.deepEqual(Object.keys(item).sort(), ["id", "inputSha256"]);
    assert(typeof item.id === "string" && item.id.length > 0);
    assert.match(item.inputSha256, digest);
    assert(!cases.has(item.id), "Duplicate challenge case: " + item.id);
    cases.set(item.id, {
      inputSha256: item.inputSha256,
      required: new Set(
        (parentObserved ? ["candidate", "parent"] : ["candidate"]).map((role) =>
          challengeMeasurementKey(role),
        ),
      ),
      covered: new Set(),
    });
  }
  for (const {
    caseId,
    cohort,
    mandatory,
    references,
    measurements,
  } of obligations) {
    if (cohort !== "challenge") continue;
    const item = cases.get(caseId);
    assert(item, "Unknown challenge case: " + caseId);
    assert.equal(mandatory, true, "Challenge obligation must be mandatory");
    for (const [role, key] of Object.entries(measurements ?? {})) {
      if (key?.pass !== 1) continue;
      assert.equal(
        key.inputSha256,
        item.inputSha256,
        "Wrong challenge input digest for " + caseId + " (" + role + ")",
      );
      item.covered.add(challengeMeasurementKey(role));
      item.covered.add(challengeMeasurementKey(role, key.stage, key.operation));
    }

    const candidate = measurements?.candidate;
    for (const role of [
      "candidate",
      ...references,
      ...(parentObserved ? ["parent"] : []),
    ]) {
      const peer = measurements?.[role];
      assert(
        candidate &&
          peer &&
          peer.stage === candidate.stage &&
          peer.operation === candidate.operation &&
          peer.pass === candidate.pass,
        "Mismatched challenge measurement for " + caseId + " (" + role + ")",
      );
      item.required.add(
        challengeMeasurementKey(role, candidate.stage, candidate.operation),
      );
    }
  }
  for (const [id, { required, covered }] of cases)
    for (const role of required)
      assert(
        covered.has(role),
        "Missing pass-1 challenge obligation for " + id + " (" + role + ")",
      );
}

function qualificationGit(root, args, options) {
  return native(
    "git",
    ["--no-optional-locks", "--no-replace-objects", "-C", root, ...args],
    options,
  );
}

function checkoutSource(root, source) {
  const git = (...args) => qualificationGit(root, args).trim();
  const [head, tree] = git("rev-parse", "HEAD", "HEAD^{tree}").split(/\r?\n/u);
  assert.equal(source.head, head, "Strict report scope targets another commit");
  assert.equal(source.tree, tree, "Strict report scope targets another tree");
  assert.equal(
    git("status", "--porcelain", "--untracked-files=normal"),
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

export function verifyQualificationParent(root, source) {
  assert.match(
    source.head,
    commitId,
    "Qualification requires an exact parent commit",
  );
  const git = (...args) => qualificationGit(root, args).trim();
  assert.equal(
    source.head,
    git("rev-parse", "--verify", "HEAD^"),
    "Strict report scope targets another first parent",
  );
  assert.equal(
    git("rev-parse", source.head + "^{tree}"),
    source.tree,
    "Strict report scope targets another parent tree",
  );
  git("verify-commit", source.head);
  const lock = qualificationGit(
    root,
    ["cat-file", "blob", source.head + ":package-lock.json"],
    { encoding: "buffer", maxBuffer: 1_048_576 },
  );
  assert.equal(
    hash(lock),
    source.lockSha256,
    "Strict report scope targets another parent producer lock",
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
  assert(
    release.qualificationMatrix.node.includes(process.versions.node),
    "Current Node is outside the issued qualification matrix",
  );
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
  for (const { id, references, measurements } of scope.obligations) {
    const candidate = measurements?.candidate;
    const observesLayout = references.includes("prettier-layout");
    if (candidate?.stage === "layout")
      assert(
        observesLayout,
        "Layout obligation requires prettier-layout: " + id,
      );
    if (observesLayout) {
      const prettier = measurements?.["prettier-layout"];
      assert(
        candidate?.stage === "layout" &&
          prettier?.stage === "layout" &&
          prettier.operation === candidate.operation &&
          prettier.pass === candidate.pass &&
          (candidate.pass !== 1 ||
            prettier.inputSha256 === candidate.inputSha256),
        "Mismatched Prettier layout measurement: " + id,
      );
    }
  }
  const layoutObserved = scope.obligations.some(({ references }) =>
    references.includes("prettier-layout"),
  );
  assert.deepEqual(
    Object.keys(scope.subjects).sort(),
    [
      "candidate",
      ...referenceRoles,
      ...(scope.parentObserved ? ["parent"] : []),
      ...(layoutObserved ? ["prettier-layout"] : []),
    ].sort(),
  );
  for (const role of referenceRoles)
    assert(
      scope.obligations.some(({ references }) => references.includes(role)),
      "No observations requested for " + role,
    );
  assert(Array.isArray(scope.targeted));
  assert(Array.isArray(scope.conflicts));
}

export async function qualifyComparison(
  root,
  scopeFile,
  expectedScopeSha256,
  reportFile,
) {
  const scope = JSON.parse(
    readExpected(scopeFile, expectedScopeSha256, qualificationEvidenceLimit),
  );
  checkScope(scope);
  checkoutSource(root, scope.subjects.candidate);
  if (scope.parentObserved)
    verifyQualificationParent(root, scope.subjects.parent);
  if (Object.hasOwn(scope.subjects, "prettier-layout")) {
    const [{ version }, { formatterReferencePins }] = await Promise.all([
      import("prettier"),
      import("../compare-formatters.mjs"),
    ]);
    assert.equal(version, formatterReferencePins.prettier);
    assert.deepEqual(scope.subjects["prettier-layout"], {
      version,
      lockSha256: scope.subjects.candidate.lockSha256,
    });
  }

  const local = (key) => resolve(dirname(scopeFile), scope.inputs[key]);
  readExpected(local("profile"), scope.profileSha256, 1_048_576);
  verifyChallengeInventory(
    readExpected(local("challenge"), scope.challengeSha256, 8_388_608),
    scope.obligations,
    scope.parentObserved,
  );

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

  const report = parseQualificationReport(
    releaseBytes(reportFile, qualificationEvidenceLimit),
  );
  return assessStrictReport({ ...scope, sha256: expectedScopeSha256 }, report);
}
