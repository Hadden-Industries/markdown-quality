// SPDX-License-Identifier: AGPL-3.0-only
/** Exact legacy retention and deprecation planning. No live npm adapter is selected here. */
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  corePackage,
  nativeReleasePackages,
  repository,
} from "./release-identity.js";
import { releaseContract, releaseVersion } from "./release-coordinates.js";
import { archiveDigests, hash, releaseBytes } from "./release-bytes.js";
import { budgets } from "./qualification-budgets.js";
import { native } from "./commands.js";
import { verifyPublicRegistryArchives } from "./github-release.js";
import { verifyRetainedReleaseIdentity } from "./release-history.js";
import { verifyReleaseTag } from "./verify-release-tag.js";
import {
  readRetirementApproval,
  verifyRetirementApprovalBytes,
  verifyRetirementEvidence,
} from "./companion-retirement-evidence.js";

const history = JSON.parse(
  readFileSync(new URL("./legacy-companion-inventory.json", import.meta.url)),
);
const companions = Object.values(nativeReleasePackages);
const packages = [corePackage, ...companions];
const sha512 = /^sha512-[A-Za-z0-9+/]{86}==$/u;
const packageKeys = [...packages].sort();
const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const sortedKeys = (value) => Object.keys(value).sort();

function onlyDeprecation(action) {
  assert.equal(
    action,
    "deprecate",
    "Companion retirement admits only exact deprecations",
  );
}

const packumentFiles = {
  [corePackage]: "packument.json",
  ...Object.fromEntries(
    Object.entries(nativeReleasePackages).map(([role, name]) => [
      name,
      "packument-" + role + ".json",
    ]),
  ),
};
const snapshotName = "registry-snapshot.json";
const byteReadbackName = "retained-byte-readback.json";
const rawSha256 = /^[a-f0-9]{64}$/u;

function observedAt(value) {
  assert.ok(
    typeof value === "string" && Number.isFinite(Date.parse(value)),
    "Invalid snapshot timestamp",
  );
  return Date.parse(value);
}

function readPackuments(directory, pins) {
  if (pins)
    assert.deepEqual(sortedKeys(pins), Object.values(packumentFiles).sort());
  return Object.fromEntries(
    packages.map((name) => {
      const file = packumentFiles[name];
      const bytes = releaseBytes(join(directory, file), 16 * 1024 * 1024);
      if (pins)
        assert.equal(
          hash(bytes),
          pins[file],
          "Changed registry snapshot: " + file,
        );
      return [name, JSON.parse(bytes)];
    }),
  );
}

async function anonymousOriginal(url, maximum) {
  assert.equal(new URL(url).origin, "https://registry.npmjs.org");
  const response = await fetch(url, {
    method: "GET",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  });
  assert.equal(response.status, 200, "Registry original unavailable: " + url);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    assert.ok(size <= maximum, "Registry original exceeds its declared bound");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/** Capture original anonymous readback. The owner performs every provider effect manually. */
async function captureManualSnapshot(directory, allArchives) {
  mkdirSync(directory);
  const capturedAt = new Date().toISOString();
  const packuments = {};
  for (const name of packages) {
    const file = packumentFiles[name];
    const bytes = await anonymousOriginal(
      history.packages[name].registry,
      16 * 1024 * 1024,
    );
    writeFileSync(join(directory, file), bytes, { flag: "wx" });
    packuments[file] = hash(bytes);
  }
  requireRetainedInventory(
    captureRetirementInventory(readPackuments(directory, packuments)),
  );
  let archiveReadbackSha256;
  if (allArchives) {
    const records = [];
    for (const name of packages)
      for (const [version, artifact] of Object.entries(
        history.packages[name].versions,
      )) {
        const bytes = await anonymousOriginal(artifact.tarball, artifact.size);
        records.push({
          name,
          version,
          url: artifact.tarball,
          bytes: bytes.length,
          ...archiveDigests(bytes),
        });
      }
    const proof = encode({ complete: true, records });
    archiveReadbackSha256 = hash(proof);
    verifyRetainedArchives(proof, archiveReadbackSha256);
    writeFileSync(join(directory, byteReadbackName), proof, { flag: "wx" });
  }
  const bytes = encode({
    schemaVersion: 1,
    capturedAt,
    packuments,
    ...(archiveReadbackSha256 && { archiveReadbackSha256 }),
  });
  writeFileSync(join(directory, snapshotName), bytes, { flag: "wx" });
  return {
    state: "snapshot",
    snapshotSha256: hash(bytes),
    capturedAt,
    archiveReadbackSha256,
  };
}

function readManualSnapshot(directory, pin) {
  assert.match(
    pin,
    rawSha256,
    "Provide the recorded anonymous snapshot SHA-256",
  );
  const bytes = releaseBytes(join(directory, snapshotName), 65_536);
  assert.equal(hash(bytes), pin, "Registry snapshot digest differs");
  const snapshot = JSON.parse(bytes);
  assert.equal(snapshot.schemaVersion, 1);
  observedAt(snapshot.capturedAt);
  return {
    ...snapshot,
    sha256: pin,
    observed: captureRetirementInventory(
      readPackuments(directory, snapshot.packuments),
    ),
  };
}

function versionPreimage(item) {
  assert.match(item.integrity ?? "", sha512);
  assert.equal(typeof item.tarball, "string");
  const url = new URL(item.tarball);
  assert.equal(url.origin, "https://registry.npmjs.org");
  assert.ok(
    !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname.endsWith(".tgz"),
  );
  assert.ok(item.deprecation === null || typeof item.deprecation === "string");
  return {
    integrity: item.integrity,
    tarball: item.tarball,
    deprecation: item.deprecation,
  };
}

/** Normalize anonymous packuments into exact registry preimages without a writer. */
export function captureRetirementInventory(packuments) {
  assert.deepEqual(sortedKeys(packuments), packageKeys);
  return Object.fromEntries(
    packages.map((name) => {
      const packument = packuments[name];
      assert.equal(packument.name, name);
      const distTags = { ...packument["dist-tags"] };
      const versions = Object.fromEntries(
        Object.entries(packument.versions).map(([version, item]) => [
          releaseVersion(version),
          versionPreimage({
            ...item.dist,
            deprecation: item.deprecated ?? null,
          }),
        ]),
      );
      for (const version of Object.values(distTags))
        assert.ok(
          Object.hasOwn(versions, version),
          "A registry tag points outside its package inventory",
        );
      return [name, { distTags, versions }];
    }),
  );
}

/** Check the independent actual-byte receipt for every original tarball, including prereleases. */
export function verifyRetainedArchives(
  bytes,
  expectedSha256 = history.retainedArchiveReadbackSha256,
) {
  assert.equal(
    hash(bytes),
    expectedSha256,
    "Retained archive receipt SHA-256 differs",
  );
  const { complete, records } = JSON.parse(bytes);
  assert.equal(complete, true);
  assert.equal(records.length, 36);
  const seen = new Set();
  for (const record of records) {
    const original = history.packages[record.name]?.versions[record.version];
    assert.ok(original, "Unknown retained archive receipt");
    const id = record.name + "@" + record.version;
    assert.ok(!seen.has(id), "Duplicate retained archive receipt: " + id);
    seen.add(id);
    assert.deepEqual(
      {
        integrity: record.integrity,
        sha256: record.sha256,
        bytes: record.bytes,
        url: record.url,
      },
      {
        integrity: original.integrity,
        sha256: original.sha256,
        bytes: original.size,
        url: original.tarball,
      },
      "Original tarball bytes differ: " + id,
    );
  }
  return { archiveCount: seen.size, receiptSha256: expectedSha256 };
}

function requireRetainedInventory(capture) {
  assert.deepEqual(
    sortedKeys(capture),
    packageKeys,
    "Unexpected package in retirement inventory",
  );
  for (const name of packages) {
    const pinned = history.packages[name].versions;
    const { distTags, versions } = capture[name];
    if (companions.includes(name))
      assert.deepEqual(
        sortedKeys(versions),
        sortedKeys(pinned),
        "Unexpected companion version for " + name,
      );
    for (const version of Object.values(distTags))
      assert.ok(
        Object.hasOwn(versions, version),
        "A registry tag no longer has a package version",
      );
    for (const [version, artifact] of Object.entries(pinned)) {
      const observed = versionPreimage(versions[version] ?? {});
      assert.equal(
        observed.integrity,
        artifact.integrity,
        "Changed original SRI: " + name + "@" + version,
      );
      assert.equal(
        observed.tarball,
        artifact.tarball,
        "Changed original tarball: " + name + "@" + version,
      );
    }
  }
}

/** A read-only preview records exact targets, current registry state and potential eligibility. */
export function planCompanionRetirement({
  action,
  stableVersion,
  message,
  capture,
}) {
  onlyDeprecation(action);
  assert.equal(
    releaseContract(releaseVersion(stableVersion, { stable: true })).kind,
    "core-only",
  );
  assert.ok(
    typeof message === "string" &&
      message.trim() === message &&
      message.length >= 20 &&
      message.length <= 512 &&
      !/[\u0000-\u001f\u007f]/u.test(message),
  );
  requireRetainedInventory(capture);
  const targets = companions.flatMap((name) =>
    Object.entries(history.packages[name].versions).map(
      ([version, artifact]) => {
        assert.equal(
          capture[name].versions[version].deprecation,
          artifact.originalDeprecation,
          "Unreviewed prior deprecation for " + name + "@" + version,
        );
        return {
          package: name,
          version,
          integrity: artifact.integrity,
          previous: artifact.originalDeprecation,
        };
      },
    ),
  );
  for (const [version, record] of Object.entries(
    history.packages[corePackage].versions,
  ))
    assert.equal(
      capture[corePackage].versions[version].deprecation,
      record.originalDeprecation,
    );
  assert.equal(targets.length, 24);
  return {
    schemaVersion: 2,
    repository,
    action,
    stableVersion,
    message,
    targets,
    stableLatestObserved:
      capture[corePackage].distTags.latest === stableVersion,
    preimages: structuredClone(capture),
  };
}

function writeOriginal(path, record) {
  writeFileSync(path, encode(record), { flag: "wx", flush: true });
}

export function writeRetirementPreview(plan, directory) {
  assert.deepEqual(
    plan,
    planCompanionRetirement({ ...plan, capture: plan.preimages }),
  );
  const bytes = encode(plan);
  writeFileSync(join(directory, "retirement-plan.json"), bytes, {
    flag: "wx",
    flush: true,
  });
  const receipt = {
    state: "preview",
    targetCount: plan.targets.length,
    planSha256: hash(bytes),
    stableLatestObserved: plan.stableLatestObserved,
  };
  writeOriginal(join(directory, "retirement-preview.json"), receipt);
  return receipt;
}

function readJournalFile(path) {
  return JSON.parse(releaseBytes(path, 64 * 1024));
}

function entryName(index, action, attempt = 1) {
  const suffix = attempt === 1 ? "" : `-attempt-${attempt}`;
  return String(index).padStart(2, "0") + suffix + "-" + action + ".json";
}

function journalEntry(marker, plan, index, state) {
  return {
    state,
    index,
    package: plan.targets[index].package,
    version: plan.targets[index].version,
    planSha256: marker.planSha256,
  };
}

function verifyManualRefusal(
  bytes,
  pin,
  marker,
  plan,
  index,
  intentSha256,
  intent,
  capturedAt,
) {
  assert.match(
    pin,
    rawSha256,
    "Expected the authenticated owner refusal SHA-256",
  );
  assert.equal(hash(bytes), pin, "Owner refusal bytes differ");
  const refusal = JSON.parse(bytes);
  assert.deepEqual(sortedKeys(refusal), [
    "approvalSha256",
    "httpLog",
    "httpLogSha256",
    "intentSha256",
    "message",
    "observedAt",
    "owner",
    "package",
    "planSha256",
    "response",
    "responseSha256",
    "schemaVersion",
    "version",
  ]);
  assert.equal(refusal.schemaVersion, 1);
  assert.equal(refusal.owner, "maksymshostak");
  assert.equal(refusal.approvalSha256, marker.approvalSha256);
  assert.equal(refusal.planSha256, marker.planSha256);
  assert.equal(refusal.intentSha256, intentSha256);
  const target = plan.targets[index];
  assert.equal(refusal.package, target.package);
  assert.equal(refusal.version, target.version);
  assert.equal(refusal.message, plan.message);
  const when = observedAt(refusal.observedAt);
  assert.ok(
    when > observedAt(intent.witness.recordedAt) &&
      when <= observedAt(capturedAt),
    "Refusal must follow the intent and precede the registry readback",
  );
  const response = Buffer.from(refusal.response, "utf8");
  assert.ok(response.length <= 8_192);
  assert.equal(hash(response), refusal.responseSha256);
  const { error } = JSON.parse(response);
  assert.ok(
    ["E401", "EOTP"].includes(error?.code),
    "Only a definitive npm authentication refusal may settle the request",
  );
  const original = Buffer.from(refusal.httpLog, "utf8");
  assert.ok(original.length > 0 && original.length <= 8_192);
  assert.equal(hash(original), refusal.httpLogSha256);
  assert.ok(
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(refusal.httpLog),
    "Unrecognized control bytes in the native HTTP log",
  );
  // npm logs retries that never received a status separately from final HTTP
  // responses. Count every attempted write line before interpreting its status.
  const requests = refusal.httpLog
    .split(/\r?\n/u)
    .filter((line) =>
      /\bnpm http fetch (?:PUT|POST|DELETE|PATCH)\b/u.test(line),
    );
  assert.ok(
    requests.length >= 1 && requests.length <= (error.code === "EOTP" ? 2 : 1),
    "Expected one authenticated native request, or its one definitive OTP follow-up, in the HTTP log",
  );
  const summaryEndpoint =
    /^401 Unauthorized - PUT (https:\/\/[^\s]+)(?:\s|$)/u.exec(
      error.summary,
    )?.[1];
  const endpoints = new Set();
  for (const request of requests) {
    const observed = /^npm http fetch PUT 401 (https:\/\/[^\s]+) \d+ms$/u.exec(
      request,
    )?.[1];
    assert.ok(
      observed,
      "Missing definitive native PUT result or ambiguous transport attempt",
    );
    const uri = new URL(observed);
    assert.equal(uri.origin, "https://registry.npmjs.org");
    assert.equal(uri.username + uri.password + uri.search + uri.hash, "");
    assert.equal(decodeURIComponent(uri.pathname), "/" + target.package);
    endpoints.add(observed);
  }
  assert.equal(
    endpoints.size,
    1,
    "OTP follow-up must retain the exact registry endpoint",
  );
  if (summaryEndpoint)
    assert.ok(
      endpoints.has(summaryEndpoint),
      "Native error and HTTP endpoint differ",
    );
}

function verifyJournalWitness(record, marker, plan, index) {
  const { witness, ...entry } = record;
  assert.deepEqual(entry, journalEntry(marker, plan, index, record.state));
  if (marker.route !== "manual") {
    assert.equal(witness, undefined);
    return;
  }
  assert.match(witness.snapshotSha256, rawSha256);
  observedAt(witness.capturedAt);
  if (record.state === "attempted") {
    assert.deepEqual(sortedKeys(witness), [
      "capturedAt",
      "recordedAt",
      "snapshotSha256",
    ]);
    assert.ok(observedAt(witness.capturedAt) <= observedAt(witness.recordedAt));
  } else {
    assert.ok(["reconciled", "refused"].includes(record.state));
    assert.deepEqual(sortedKeys(witness), [
      "capturedAt",
      "intentSha256",
      ...(record.state === "refused" ? ["refusalBase64", "refusalSha256"] : []),
      "snapshotSha256",
    ]);
    assert.match(witness.intentSha256, rawSha256);
  }
}

/** Reopen a contiguous durable history. A recorded attempt blocks blind replay. */
function scanRetirementJournal(directory, plan, marker) {
  assert.equal(
    lstatSync(directory).isDirectory(),
    true,
    "Retirement journal must be a physical directory",
  );
  assert.deepEqual(
    readJournalFile(join(directory, "authorization.json")),
    marker,
  );
  const entries = new Set(readdirSync(directory));
  entries.delete("authorization.json");
  const states = [];
  let attempt = 1;
  let lastObservation;
  for (const [index] of plan.targets.entries()) {
    attempt = 1;
    for (; entries.delete(entryName(index, "attempted", attempt)); attempt++) {
      const intentBytes = releaseBytes(
        join(directory, entryName(index, "attempted", attempt)),
        65_536,
      );
      const intent = JSON.parse(intentBytes);
      const intentSha256 = hash(intentBytes);
      assert.equal(intent.state, "attempted");
      verifyJournalWitness(intent, marker, plan, index);
      if (lastObservation)
        assert.ok(
          observedAt(intent.witness.capturedAt) >= observedAt(lastObservation),
          "An intent predates the last settlement observation",
        );
      const refusal = entryName(index, "refused", attempt);
      if (entries.delete(refusal)) {
        assert.equal(marker.route, "manual");
        const record = readJournalFile(join(directory, refusal));
        assert.equal(record.state, "refused");
        verifyJournalWitness(record, marker, plan, index);
        assert.equal(record.witness.intentSha256, intentSha256);
        const original = Buffer.from(record.witness.refusalBase64, "base64");
        assert.equal(original.toString("base64"), record.witness.refusalBase64);
        verifyManualRefusal(
          original,
          record.witness.refusalSha256,
          marker,
          plan,
          index,
          intentSha256,
          intent,
          record.witness.capturedAt,
        );
        lastObservation = record.witness.capturedAt;
        continue;
      }
      states.push("attempted");
      const committed = entryName(index, "committed", attempt);
      if (!entries.delete(committed)) break;
      const record = readJournalFile(join(directory, committed));
      assert.ok(["verified", "reconciled"].includes(record.state));
      verifyJournalWitness(record, marker, plan, index);
      if (marker.route === "manual") {
        assert.equal(record.witness.intentSha256, intentSha256);
        assert.ok(
          observedAt(record.witness.capturedAt) >
            observedAt(intent.witness.recordedAt),
        );
      }
      states[index] = record.state;
      lastObservation = record.witness?.capturedAt;
      break;
    }
    if (!states[index] || states[index] === "attempted") break;
  }
  assert.equal(
    entries.size,
    0,
    "Retirement journal has an unexpected or out-of-order entry",
  );
  return { states, attempt, lastObservation };
}

export function readRetirementJournal(directory, plan, marker) {
  return scanRetirementJournal(directory, plan, marker).states;
}

function requireRegistryState(observed, plan, states, stableIntegrity) {
  requireRetainedInventory(observed);
  const expected = structuredClone(plan.preimages);
  for (const [index, target] of plan.targets.entries()) {
    if (states[index])
      expected[target.package].versions[target.version].deprecation =
        plan.message;
  }
  assert.deepEqual(
    observed,
    expected,
    "Registry state differs from the authorized preimage and observed deprecations",
  );
  assert.equal(observed[corePackage].distTags.latest, plan.stableVersion);
  assert.equal(
    observed[corePackage].versions[plan.stableVersion].integrity,
    stableIntegrity,
  );
}

async function verifyStablePublication(
  proven,
  {
    github = (path) =>
      JSON.parse(
        native("gh", ["api", "repos/" + repository + "/" + path], {
          timeout: budgets.read,
        }),
      ),
    npmTags = async () => {
      const original = JSON.parse(
        await anonymousOriginal(
          history.packages[corePackage].registry,
          16 * 1024 * 1024,
        ),
      );
      assert.equal(original.name, corePackage);
      return original["dist-tags"];
    },
    verifyTag = verifyReleaseTag,
    publicBytes = verifyPublicRegistryArchives,
  } = {},
) {
  const expectLatest = async () => {
    const latest = await github("releases/latest");
    assert.equal(
      latest.id,
      proven.stableArchive.releaseId,
      "The re-promoted stable core is not current GitHub latest",
    );
    assert.equal(latest.tag_name, "v" + proven.version);
    assert.equal(latest.draft, false);
    assert.equal(latest.immutable, true);
    assert.equal(latest.prerelease, false);
    return latest;
  };
  await expectLatest();
  const live = await verifyRetainedReleaseIdentity(
    proven.stable,
    proven.stableArchive,
    { api: github, verifyTag },
  );
  assert.equal(live.tag_name, "v" + proven.version);
  assert.equal(live.prerelease, false);
  await publicBytes(proven.stable);
  assert.equal(
    (await npmTags()).latest,
    proven.version,
    "The qualified stable core is not current public npm latest",
  );
  const latest = await expectLatest();
  return {
    releaseId: latest.id,
    tagSha: proven.stableArchive.tagSha,
    coreSha256: proven.stable.archives[0].sha256,
    repromotionOperation: proven.repromotionOperation,
  };
}

function admitRetirementPlan(
  input,
  authenticate,
  evidenceDirectory,
  readHistory,
) {
  onlyDeprecation(input?.action);
  const plan = structuredClone(input);
  assert.deepEqual(
    plan,
    planCompanionRetirement({ ...plan, capture: plan.preimages }),
  );
  assert.equal(
    plan.stableLatestObserved,
    true,
    "Public stable core must be observed before any retirement",
  );
  const planSha256 = hash(encode(plan));
  const { approval, approvalSha256 } = authenticate(planSha256);
  const retained = Object.fromEntries(
    packages.map((name) => [name, history.packages[name].versions["3.0.4"]]),
  );
  const proven = verifyRetirementEvidence(
    evidenceDirectory,
    approval.evidence,
    plan.stableVersion,
    retained,
    { historyRefs: approval.historyRefs, readHistory },
  );
  const originalArchives = verifyRetainedArchives(
    releaseBytes(
      join(evidenceDirectory, "retained-archive-readback.json"),
      256 * 1024,
    ),
    approval.evidence["retained-archive-readback.json"],
  );
  return {
    plan,
    proven,
    marker: {
      schemaVersion: 3,
      state: "authorized",
      planSha256,
      approvalSha256,
      stableOperation: proven.stableOperation,
      restoreOperation: proven.restoreOperation,
      repromotionOperation: proven.repromotionOperation,
      repromotionVerifiedAt: new Date(
        proven.repromotionVerifiedAt,
      ).toISOString(),
      performanceAdmissionSha256: proven.performanceAdmissionSha256,
      originalArchiveReceiptSha256: originalArchives.receiptSha256,
    },
  };
}

function openRetirementJournal(directory, plan, marker) {
  if (!existsSync(directory)) mkdirSync(directory);
  assert.equal(
    lstatSync(directory).isDirectory(),
    true,
    "Retirement journal must be a physical directory",
  );
  const path = join(directory, "authorization.json");
  if (!existsSync(path)) writeOriginal(path, marker);
  return scanRetirementJournal(directory, plan, marker);
}

/** The protected owner supplies the exact approval and an admitted disposable/provider capability. */
export async function executeCompanionRetirement({
  plan: input,
  env,
  evidenceDirectory,
  directory,
  provider,
  readHistory,
  stableReadback,
}) {
  const { plan, marker, proven } = admitRetirementPlan(
    input,
    (planSha256) => readRetirementApproval(env, planSha256),
    evidenceDirectory,
    readHistory,
  );
  await verifyStablePublication(proven, stableReadback);
  const journal = join(directory, "retirement-journal");
  const { states } = openRetirementJournal(journal, plan, marker);
  const observed = await provider.inventory();
  const unresolved = states.indexOf("attempted");
  if (unresolved !== -1) {
    const target = plan.targets[unresolved];
    assert.equal(
      observed[target.package]?.versions[target.version]?.deprecation,
      plan.message,
      "Unresolved prior request needs owner reconciliation",
    );
  }
  requireRegistryState(observed, plan, states, proven.coreIntegrity);
  if (unresolved !== -1) {
    writeOriginal(
      join(journal, entryName(unresolved, "committed")),
      journalEntry(marker, plan, unresolved, "reconciled"),
    );
    states[unresolved] = "reconciled";
  }
  const first = states.length;
  for (let index = first; index < plan.targets.length; index++) {
    if (index !== first) await verifyStablePublication(proven, stableReadback);
    const target = plan.targets[index];
    // The exclusive intent precedes each request, including concurrent resumes.
    writeOriginal(
      join(journal, entryName(index, "attempted")),
      journalEntry(marker, plan, index, "attempted"),
    );
    await provider.deprecate(target.package, target.version, plan.message);
    states.push("verified");
    requireRegistryState(
      await provider.inventory(),
      plan,
      states,
      proven.coreIntegrity,
    );
    writeOriginal(
      join(journal, entryName(index, "committed")),
      journalEntry(marker, plan, index, "verified"),
    );
  }
  const retainedReceipt = await provider.retainedArchiveReadback();
  const after = verifyRetainedArchives(
    retainedReceipt.bytes,
    retainedReceipt.sha256,
  );
  requireRegistryState(
    await provider.inventory(),
    plan,
    states,
    proven.coreIntegrity,
  );
  return { ...marker, ...after, state: "complete", targetCount: states.length };
}

/** Admit or reconcile one manual request using originals captured separately from the owner write. */
export async function reconcileManualRetirement({
  input,
  directory,
  approvalBytes,
  approvalSha256,
  evidenceDirectory,
  snapshotDirectory,
  snapshotSha256,
  intentSha256,
  refusalBytes,
  refusalSha256,
  readHistory,
  stableReadback,
  now = () => new Date(),
}) {
  const { plan, marker, proven } = admitRetirementPlan(
    input,
    (planSha256) =>
      verifyRetirementApprovalBytes(approvalBytes, approvalSha256, planSha256),
    evidenceDirectory,
    readHistory,
  );
  marker.route = "manual";
  const snapshot = readManualSnapshot(snapshotDirectory, snapshotSha256);
  assert.equal(Boolean(refusalBytes), Boolean(refusalSha256));
  if (refusalBytes)
    assert.ok(intentSha256, "Refusal needs the original attempted intent");
  const assertFresh = (at) => {
    const age = observedAt(at) - observedAt(snapshot.capturedAt);
    assert.ok(
      age >= 0 && age <= budgets.collection,
      "Capture a fresh registry snapshot before authorizing a request",
    );
  };
  if (intentSha256 !== undefined)
    assert.ok(
      existsSync(join(directory, "authorization.json")),
      "No authenticated prior intent is present",
    );
  const readStable = async () => {
    assertFresh(now().toISOString());
    assert.ok(
      observedAt(snapshot.capturedAt) >= proven.repromotionVerifiedAt,
      "Registry snapshot predates the completed stable re-promotion",
    );
    return verifyStablePublication(proven, stableReadback);
  };
  let publication;
  if (!existsSync(join(directory, "authorization.json"))) {
    requireRegistryState(snapshot.observed, plan, [], proven.coreIntegrity);
    publication = await readStable();
  }
  const { states, attempt, lastObservation } = openRetirementJournal(
    directory,
    plan,
    marker,
  );
  const unresolved = states.indexOf("attempted");
  if (unresolved !== -1) {
    const intentPath = join(
      directory,
      entryName(unresolved, "attempted", attempt),
    );
    const intentBytes = releaseBytes(intentPath, 65_536);
    const expectedIntentSha256 = hash(intentBytes);
    if (intentSha256 === undefined)
      return {
        state: "reconciliation-required",
        intentSha256: expectedIntentSha256,
      };
    assert.equal(
      intentSha256,
      expectedIntentSha256,
      "Authenticated prior intent differs",
    );
    const intent = JSON.parse(intentBytes);
    assert.ok(
      observedAt(snapshot.capturedAt) > observedAt(intent.witness.recordedAt),
      "Capture fresh registry originals after the recorded request intent",
    );
    const target = plan.targets[unresolved];
    const observed =
      snapshot.observed[target.package].versions[target.version].deprecation;
    if (observed === target.previous) {
      requireRegistryState(
        snapshot.observed,
        plan,
        states.slice(0, -1),
        proven.coreIntegrity,
      );
      if (!refusalBytes)
        return { state: "unresolved", intentSha256, snapshotSha256, target };
      verifyManualRefusal(
        refusalBytes,
        refusalSha256,
        marker,
        plan,
        unresolved,
        intentSha256,
        intent,
        snapshot.capturedAt,
      );
      writeOriginal(
        join(directory, entryName(unresolved, "refused", attempt)),
        {
          ...journalEntry(marker, plan, unresolved, "refused"),
          witness: {
            intentSha256,
            snapshotSha256,
            capturedAt: snapshot.capturedAt,
            refusalBase64: refusalBytes.toString("base64"),
            refusalSha256,
          },
        },
      );
      return { state: "refused", intentSha256, snapshotSha256, target };
    }
    assert.equal(
      refusalBytes,
      undefined,
      "An applied request may only be reconciled as completed",
    );
    requireRegistryState(snapshot.observed, plan, states, proven.coreIntegrity);
    writeOriginal(
      join(directory, entryName(unresolved, "committed", attempt)),
      {
        ...journalEntry(marker, plan, unresolved, "reconciled"),
        witness: {
          intentSha256,
          snapshotSha256,
          capturedAt: snapshot.capturedAt,
        },
      },
    );
    return { state: "reconciled", intentSha256, snapshotSha256, target };
  }
  assert.equal(intentSha256, undefined, "There is no unresolved manual intent");
  requireRegistryState(snapshot.observed, plan, states, proven.coreIntegrity);
  if (lastObservation)
    assert.ok(
      observedAt(snapshot.capturedAt) >= observedAt(lastObservation),
      "Use a snapshot at or after the last settlement observation",
    );
  if (states.length === plan.targets.length) {
    if (!snapshot.archiveReadbackSha256)
      return {
        state: "final-archive-readback-required",
        targetCount: states.length,
      };
    const retained = verifyRetainedArchives(
      releaseBytes(join(snapshotDirectory, byteReadbackName), 256 * 1024),
      snapshot.archiveReadbackSha256,
    );
    return {
      state: "complete",
      targetCount: states.length,
      snapshotSha256,
      ...retained,
    };
  }
  const index = states.length;
  publication ??= await readStable();
  const recordedAt = now().toISOString();
  assertFresh(recordedAt);
  const intent = {
    ...journalEntry(marker, plan, index, "attempted"),
    witness: { snapshotSha256, capturedAt: snapshot.capturedAt, recordedAt },
  };
  writeOriginal(
    join(directory, entryName(index, "attempted", attempt)),
    intent,
  );
  return {
    state: "ready-for-owner-request",
    stablePublicReadback: publication,
    target: plan.targets[index],
    message: plan.message,
    intentSha256: hash(encode(intent)),
    snapshotSha256,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [action, ...args] = process.argv.slice(2);
  if (action === "--preview") {
    assert.ok(
      args.length === 4 || args.length === 5,
      "Expected capture directory, output directory, stable version, message and optional snapshot SHA",
    );
    const [capturePath, output, stableVersion, message, snapshotSha256] = args;
    const fresh =
      snapshotSha256 === undefined
        ? undefined
        : readManualSnapshot(capturePath, snapshotSha256);
    if (fresh)
      assert.match(
        fresh.archiveReadbackSha256,
        rawSha256,
        "The preview's fresh snapshot requires all archive bytes",
      );
    const retained = verifyRetainedArchives(
      releaseBytes(join(capturePath, byteReadbackName), 256 * 1024),
      fresh?.archiveReadbackSha256,
    );
    const plan = planCompanionRetirement({
      action: "deprecate",
      capture:
        fresh?.observed ??
        captureRetirementInventory(readPackuments(capturePath)),
      stableVersion,
      message,
    });
    console.log(
      JSON.stringify({ ...writeRetirementPreview(plan, output), ...retained }),
    );
  } else if (action === "--capture") {
    assert.ok(
      args.length === 1 || (args.length === 2 && args[1] === "--all-archives"),
      "Expected a new snapshot directory and optional --all-archives",
    );
    console.log(
      JSON.stringify(await captureManualSnapshot(args[0], args.length === 2)),
    );
  } else if (
    ["--manual-next", "--reconcile", "--settle-refusal"].includes(action)
  ) {
    assert.equal(
      args.length,
      action === "--manual-next" ? 7 : action === "--reconcile" ? 8 : 10,
      "Expected plan, journal, approval file/SHA, evidence directory, snapshot directory/SHA, prior intent SHA when settling, and refusal file/SHA for a definitive refusal",
    );
    const [
      plan,
      directory,
      approval,
      approvalSha256,
      evidenceDirectory,
      snapshotDirectory,
      snapshotSha256,
      intentSha256,
      refusal,
      refusalSha256,
    ] = args;
    const result = await reconcileManualRetirement({
      input: readJournalFile(plan),
      directory,
      approvalBytes: releaseBytes(approval, 48 * 1024),
      approvalSha256,
      evidenceDirectory,
      snapshotDirectory,
      snapshotSha256,
      intentSha256,
      ...(refusal && {
        refusalBytes: releaseBytes(refusal, 24 * 1024),
        refusalSha256,
      }),
    });
    console.log(JSON.stringify(result));
    if (
      [
        "unresolved",
        "reconciliation-required",
        "final-archive-readback-required",
      ].includes(result.state)
    )
      process.exitCode = 2;
  } else {
    assert.ok(
      action === "--journal" && args.length === 2,
      "Only read-only capture, preview and journal operations are available",
    );
    const [planFile, journal] = args;
    const plan = readJournalFile(planFile);
    assert.deepEqual(
      plan,
      planCompanionRetirement({ ...plan, capture: plan.preimages }),
    );
    const authorization = readJournalFile(join(journal, "authorization.json"));
    assert.equal(
      authorization.planSha256,
      hash(encode(plan)),
      "Journal plan differs",
    );
    const states = readRetirementJournal(journal, plan, authorization);
    console.log(
      JSON.stringify({
        authorization,
        states,
        targetCount: plan.targets.length,
      }),
    );
  }
}
