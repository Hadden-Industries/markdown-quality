// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { native } from "../commands.js";
import { readFrozenCoreInputs } from "../frozen-core-inputs.js";
import { hash, releaseBytes } from "../release-bytes.js";
import { releaseContract } from "../release-coordinates.js";
import {
  assessStrictReport,
  measurementSeriesProblem,
  missingStageReference,
  pairedMeasurementKeys,
  qualificationProfile,
  qualificationScopeProblem,
} from "./qualification-assessment.mjs";
import { checkoutSnapperRuntime } from "./pinned-snapper.mjs";

const digest = /^[a-f0-9]{64}$/u;
const commitId = /^[a-f0-9]{40}$/u;
// Full-corpus evidence expands each input into multiple per-role measurements.
// The scope and report each have their own bounded, unsharded file allowance.
const qualificationEvidenceLimit = 64 * 1024 * 1024;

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
  const challengeObligations = obligations.filter(
    ({ cohort }) => cohort === "challenge",
  );
  for (const obligation of challengeObligations) {
    const { caseId, mandatory, references, measurements, variant } = obligation;
    const item = cases.get(caseId);
    assert(item, "Unknown challenge case: " + caseId);
    assert.equal(mandatory, true, "Challenge obligation must be mandatory");
    assert(
      Array.isArray(references),
      "Challenge obligation requires references",
    );
    const missing = missingStageReference(obligation);
    assert(!missing, missing);
    for (const [role, key] of Object.entries(measurements ?? {})) {
      if (key?.pass !== 1) continue;
      assert.equal(
        key.inputSha256,
        item.inputSha256,
        "Wrong challenge input digest for " + caseId + " (" + role + ")",
      );
      item.covered.add(challengeMeasurementKey(role));
      item.covered.add(
        challengeMeasurementKey(role, key.stage, key.operation, variant),
      );
    }

    const candidate = measurements?.candidate;
    for (const role of [
      "candidate",
      ...references,
      ...(parentObserved ? ["parent"] : []),
    ]) {
      const peer = measurements?.[role];
      assert(
        candidate && peer && pairedMeasurementKeys(candidate, peer),
        "Mismatched challenge measurement for " + caseId + " (" + role + ")",
      );
      item.required.add(
        challengeMeasurementKey(
          role,
          candidate.stage,
          candidate.operation,
          variant,
        ),
      );
    }
  }
  for (const [id, { required, covered }] of cases)
    for (const role of required)
      assert(
        covered.has(role),
        "Missing pass-1 challenge obligation for " + id + " (" + role + ")",
      );
  const problem = measurementSeriesProblem(challengeObligations);
  assert(!problem, problem);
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

export function verifyQualificationProfile(bytes, parentObserved) {
  assert.deepEqual(
    canonicalFrame(bytes, "Profile requires one canonical JSON frame"),
    qualificationProfile(parentObserved),
    "Qualification profile differs from the active roles and stages",
  );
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
  const problem = qualificationScopeProblem(scope);
  assert(!problem, problem);
  checkoutSource(root, scope.subjects.candidate);
  if (scope.parentObserved)
    verifyQualificationParent(root, scope.subjects.parent);
  const [{ version }, { formatterReferencePins }] = await Promise.all([
    import("prettier"),
    import("../compare-formatters.mjs"),
  ]);
  assert.equal(version, formatterReferencePins.prettier);
  assert.deepEqual(scope.subjects["prettier-layout"], {
    version,
    lockSha256: scope.subjects.candidate.lockSha256,
  });

  assert.deepEqual(Object.keys(scope.inputs).sort(), [
    "candidateArchives",
    "candidateConsumer",
    "challenge",
    "profile",
  ]);
  const local = (key) => resolve(dirname(scopeFile), scope.inputs[key]);
  verifyQualificationProfile(
    readExpected(local("profile"), scope.profileSha256, 1_048_576),
    scope.parentObserved,
  );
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
  const checkout = await checkoutSnapperRuntime();
  assert.deepEqual(checkout.identity, scope.subjects["checkout-snapper"]);

  const report = parseQualificationReport(
    releaseBytes(reportFile, qualificationEvidenceLimit),
  );
  return assessStrictReport({ ...scope, sha256: expectedScopeSha256 }, report);
}
