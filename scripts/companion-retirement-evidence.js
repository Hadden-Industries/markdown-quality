// SPDX-License-Identifier: AGPL-3.0-only
/** Admit independently retained S005 evidence before any companion effects. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { native } from "./commands.js";
import { join, posix, win32 } from "node:path";
import { hash, releaseBytes } from "./release-bytes.js";
import {
  corePackage,
  nativeReleasePackages,
  repository,
  rollbackRelease,
} from "./release-identity.js";
import { verifyQualification } from "./release-assets.js";
import { verifyReleaseAcceptance } from "./release-acceptance.js";
import {
  verifyRecordedReleaseChannel,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { ownerDispatchBytes } from "./release-decision-transport.js";
import { verifyCurrentReleaseOperation } from "./release-operation.js";
import {
  checkpointTargets,
  mergeWriterHistory,
  readSignedHistoryRefs,
} from "./release-history.js";
import {
  observedTime,
  readProtectedCompletion,
} from "./companion-retirement-operations.js";

const sha256 = /^[a-f0-9]{64}$/u;
const platforms = ["win32-x64", "linux-x64"];
const q1Lanes = ["ubuntu-26.04-x64", "windows-x64"];
const originalNames = [
  "legacy-qualification.json",
  "legacy-restore-completion.json",
  "performance-admission.json",
  "retained-archive-readback.json",
  "stable-acceptance.json",
  "stable-completion.json",
  "stable-qualification.json",
  "stable-release-manifest.json",
  "stable-repromotion-completion.json",
  "stable-review.json",
];

function readPinned(directory, name, pin) {
  assert.match(pin, sha256, "The owner decision must bind each original");
  const bytes = releaseBytes(join(directory, name), 32 * 1024 * 1024);
  assert.equal(hash(bytes), pin, "Retirement original differs: " + name);
  return { bytes, value: JSON.parse(bytes) };
}

/** The protected owner dispatch authenticates both exact preimages and evidence pins. */
export function readRetirementApproval(env, planSha256) {
  const bytes = ownerDispatchBytes({
    ...env,
    REVIEW_JSON: env.RETIREMENT_APPROVAL_JSON,
    REVIEW_SHA: env.RETIREMENT_APPROVAL_SHA,
  });
  return verifyRetirementApprovalBytes(
    bytes,
    env.RETIREMENT_APPROVAL_SHA,
    planSha256,
  );
}

/** Read-only operator imports use the independently authenticated decision digest. */
export function verifyRetirementApprovalBytes(
  bytes,
  approvalSha256,
  planSha256,
) {
  assert.match(approvalSha256, sha256);
  assert.equal(
    hash(bytes),
    approvalSha256,
    "The authenticated approval bytes changed",
  );
  const approval = JSON.parse(bytes);
  assert.deepEqual(Object.keys(approval).sort(), [
    "action",
    "evidence",
    "historyRefs",
    "owner",
    "planSha256",
    "repository",
    "schemaVersion",
  ]);
  assert.equal(approval.schemaVersion, 3);
  assert.equal(approval.owner, "maksymshostak");
  assert.equal(approval.repository, repository);
  assert.equal(approval.action, "deprecate");
  assert.equal(
    approval.planSha256,
    planSha256,
    "Retirement plan differs from the owner decision",
  );
  assert.deepEqual(
    Object.keys(approval.evidence).sort(),
    originalNames,
    "Retirement approval requires both stable completions and the completed native restore",
  );
  assert.ok(
    Array.isArray(approval.historyRefs) &&
      approval.historyRefs.length > 0 &&
      approval.historyRefs.length <= 20,
    "Retirement requires the original owner-signed writer history",
  );
  assert.equal(new Set(approval.historyRefs).size, approval.historyRefs.length);
  for (const reference of approval.historyRefs)
    assert.match(reference, /^release-history-[A-Za-z0-9._-]+$/u);
  return { approval, approvalSha256 };
}

function qualifiedArchives(qualified) {
  return Object.fromEntries(
    qualified.archives.map(({ package: name, integrity }) => [name, integrity]),
  );
}

function admittedArchive(checkpoints, qualification, pin, releaseId) {
  const subjects = checkpoints
    .flatMap(checkpointTargets)
    .filter((subject) => subject.qualificationSha256 === pin);
  assert.ok(subjects.length, "Missing signed original archive qualification");
  const { archive } = subjects[0];
  for (const subject of subjects) {
    assert.deepEqual(subject.qualified, qualification);
    assert.deepEqual(
      subject.archive,
      archive,
      "Conflicting signed archive identities",
    );
  }
  assert.equal(archive.releaseId, releaseId);
  assert.equal(archive.immutable, true);
  assert.match(archive.tagSha, /^[a-f0-9]{40}$/u);
  assert.ok(archive.assets.length > 0);
  return archive;
}

const legacySourceCommit = "01c86425337b8433ec0de5205fff373574ed62ae";
const legacySchemaSha256 =
  "6ecab41ec7e19751ac1d3c33ae9799e37f7695f1f6dfce3784539ab1d4f2f222";
let historicalResultValidator;

function legacyContractOriginal(
  directory,
  file,
  gitPath,
  archivePin,
  sourcePin = archivePin,
) {
  const retained = join(directory, file);
  const present = existsSync(retained);
  const raw = present
    ? releaseBytes(retained, 1_048_576)
    : native(
        "git",
        ["--no-replace-objects", "show", `${legacySourceCommit}:${gitPath}`],
        { encoding: null, maxBuffer: 1_048_576 },
      );
  assert.equal(
    hash(raw),
    present ? archivePin : sourcePin,
    `The authentic 3.0.4 original differs: ${file}`,
  );
  return JSON.parse(raw);
}

function validateLegacyResult(directory, report) {
  const schema = legacyContractOriginal(
    directory,
    "legacy-result.schema.json",
    "schemas/result.schema.json",
    legacySchemaSha256,
  );
  if (!historicalResultValidator) {
    const Ajv = createRequire(import.meta.url)("ajv");
    historicalResultValidator = new Ajv({
      strict: true,
      allErrors: true,
    }).compile(schema);
  }
  assert.ok(
    historicalResultValidator(report),
    "Native restore report violates the authenticated 3.0.4 result schema",
  );
}

function legacyDependencyLocation(packages, location, name) {
  let parent = location;
  while (parent) {
    const nested = `${parent}/node_modules/${name}`;
    if (Object.hasOwn(packages, nested)) return nested;
    const boundary = parent.lastIndexOf("/node_modules/");
    parent = boundary < 0 ? "" : parent.slice(0, boundary);
  }
  const root = `node_modules/${name}`;
  return Object.hasOwn(packages, root) ? root : undefined;
}

function legacyEdges(declaration) {
  const edges = new Map();
  for (const name of Object.keys(declaration.peerDependencies ?? {}))
    edges.set(
      name,
      declaration.peerDependenciesMeta?.[name]?.optional === true,
    );
  for (const name of Object.keys(declaration.dependencies ?? {}))
    edges.set(name, false);
  for (const name of Object.keys(declaration.optionalDependencies ?? {}))
    edges.set(name, true);
  return edges;
}

function legacyLockedPackages(lock, platform, expected) {
  const packages = lock.packages;
  const core = "node_modules/" + corePackage;
  const native = "node_modules/" + nativeReleasePackages[platform];
  assert.deepEqual(packages[""].dependencies, { [corePackage]: "3.0.4" });
  assert.deepEqual(
    packages[core].dependencies,
    expected.dependencies,
    "The legacy lock changes the authentic core declarations",
  );
  assert.deepEqual(
    packages[core].optionalDependencies,
    Object.fromEntries(
      Object.values(nativeReleasePackages).map((name) => [name, "3.0.4"]),
    ),
  );
  const visited = new Map();
  const pending = [core, native];
  while (pending.length) {
    const location = pending.pop();
    if (visited.has(location)) continue;
    const declared = packages[location];
    assert.ok(
      declared && !declared.link,
      `Missing locked legacy package: ${location}`,
    );
    assert.match(declared.integrity, /^sha(?:256|384|512)-/u);
    assert.equal(
      new URL(declared.resolved).origin,
      "https://registry.npmjs.org",
    );
    visited.set(location, declared);
    for (const [name, optional] of legacyEdges(declared)) {
      if (optional) continue;
      const target = legacyDependencyLocation(packages, location, name);
      assert.ok(
        target,
        `Missing locked legacy dependency: ${location} → ${name}`,
      );
      pending.push(target);
    }
  }
  return visited;
}

function matchesLegacyHost(rule, value) {
  const items = Array.isArray(rule) ? rule : rule ? [rule] : [];
  return (
    !items.includes("!" + value) &&
    (items.every((item) => item.startsWith("!")) ||
      items.includes("any") ||
      items.includes(value))
  );
}

function verifyLegacyObservedGraph(result, lock, required, platform) {
  assert.deepEqual(result.graphArgv, ["ls", "--all", "--json"]);
  assert.equal(result.graphExitCode, 0, "The native npm ls command failed");
  const packages = lock.packages;
  const graph = result.graph;
  const active = nativeReleasePackages[platform];
  const foreign = Object.values(nativeReleasePackages).find(
    (name) => name !== active,
  );
  const [os, arch] = platform.split("-");
  const references = new Set(),
    expanded = new Set();
  const pending = [{ node: graph, location: "" }];
  while (pending.length) {
    const { node, location } = pending.pop();
    assert.ok(node && typeof node === "object" && !Array.isArray(node));
    assert.deepEqual(
      node.problems ?? [],
      [],
      "The native npm ls reported dependency problems",
    );
    for (const key of ["extraneous", "invalid", "missing", "error"])
      assert.ok(
        node[key] === undefined || node[key] === false,
        `The native npm ls reported ${key}: ${location || "root"}`,
      );
    if (location) {
      const declared = packages[location];
      assert.equal(
        node.version,
        declared.version,
        `The native npm ls version differs from the lock: ${location}`,
      );
      references.add(location);
      // npm 11 expands a physical location once and can emit a version-only
      // reference elsewhere, including back edges in peer dependency cycles.
      if (node.resolved === undefined) {
        assert.deepEqual(
          Object.keys(node),
          ["version"],
          `Unrecognized deduplicated npm ls entry: ${location}`,
        );
        continue;
      }
      assert.equal(
        node.resolved,
        declared.resolved,
        `The native npm ls source differs from the lock: ${location}`,
      );
      assert.ok(
        !expanded.has(location),
        `The native npm ls expanded the same locked location twice: ${location}`,
      );
      expanded.add(location);
    }
    const declaredEdges = legacyEdges(packages[location]);
    const observedEdges = node.dependencies ?? {};
    for (const [name, optional] of declaredEdges)
      if (!optional || name === active)
        assert.ok(
          Object.hasOwn(observedEdges, name),
          `The native npm ls is missing a locked dependency: ${location || "root"} → ${name}`,
        );
    for (const [name, child] of Object.entries(observedEdges)) {
      assert.ok(
        declaredEdges.has(name),
        `The native npm ls reported an unexpected dependency: ${location || "root"} → ${name}`,
      );
      if (name === foreign) {
        assert.deepEqual(child, {}, "Foreign native companion is installed");
        continue;
      }
      if (
        declaredEdges.get(name) &&
        name !== active &&
        child &&
        Object.keys(child).length === 0
      ) {
        assert.deepEqual(child, {}, "Invalid optional npm ls placeholder");
        continue;
      }
      const target = legacyDependencyLocation(packages, location, name);
      assert.ok(
        target,
        `The native npm ls dependency has no locked location: ${name}`,
      );
      const resolution = packages[target];
      assert.ok(
        !resolution.link &&
          matchesLegacyHost(resolution.os, os) &&
          matchesLegacyHost(resolution.cpu, arch),
        `The native npm ls installed an incompatible locked dependency: ${target}`,
      );
      pending.push({ node: child, location: target });
    }
  }
  for (const location of new Set([...required.keys(), ...references]))
    assert.ok(
      expanded.has(location),
      `The native npm ls did not prove the full locked location: ${location}`,
    );
  return [...expanded].sort();
}

function legacyCacheIdentity(observation, hostPath) {
  const { cachePath, directoryIdentity, cacheIdentitySha256 } = observation;
  assert.equal(typeof cachePath, "string");
  assert.ok(
    !/[\u0000-\u001f\u007f]/u.test(cachePath) &&
      hostPath.isAbsolute(cachePath) &&
      hostPath.resolve(cachePath) === cachePath &&
      (hostPath === posix || hostPath.parse(cachePath).root.length > 1),
    "Capture the absolute resolved native npm cache path",
  );
  assert.match(directoryIdentity, /^\d+:[1-9]\d*:\d+$/u);
  assert.equal(
    hash(directoryIdentity),
    cacheIdentitySha256,
    "The native npm cache identity digest differs",
  );
  return hostPath === win32 ? cachePath.toLowerCase() : cachePath;
}

function verifyLegacyInstallCommand(argv, cachePath, offline) {
  assert.equal(argv[0], "ci");
  const args = argv.slice(1);
  const flags = args.filter(
    (arg) => arg === "--cache" || arg.startsWith("--cache="),
  );
  assert.equal(
    flags.length,
    1,
    "Each native npm ci must explicitly select one cache",
  );
  const index = args.indexOf(flags[0]);
  const separated = flags[0] === "--cache";
  const effective = separated
    ? args[index + 1]
    : flags[0].slice("--cache=".length);
  assert.equal(
    effective,
    cachePath,
    "The native npm ci selected a different cache than its preimage",
  );
  args.splice(index, separated ? 2 : 1);
  assert.deepEqual(
    args.sort(),
    [
      "--engine-strict",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      ...(offline ? ["--offline"] : []),
    ].sort(),
  );
}

export function verifyLegacyInstallOriginals(
  directory,
  receipt,
  platform,
  legacy,
  retained,
  runtimePolicy,
) {
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.platform, platform);
  assert.equal(receipt.version, legacy.version);
  assert.equal(receipt.source, legacy.source);
  assert.deepEqual(receipt.host, {
    node: "v" + runtimePolicy.reference,
    npm: runtimePolicy.consumerNpm,
    platform: platform.split("-")[0],
    architecture: "x64",
  });
  const installed = [corePackage, nativeReleasePackages[platform]];
  assert.deepEqual(
    receipt.archives,
    Object.fromEntries(
      installed.map((name) => [
        name,
        {
          sha256: retained[name].sha256,
          integrity: retained[name].integrity,
        },
      ]),
    ),
  );
  const prefix = "legacy-restore-" + platform + "-";
  const names = [
    "check.json",
    "consumer-lock.json",
    "format.json",
    "fresh-cache-after.json",
    "fresh-cache.json",
    "fresh-install.json",
    "fresh-lock.json",
    "offline-cache-after.json",
    "offline-cache.json",
    "offline-install.json",
    "offline-lock.json",
    "recheck.json",
    ...(platform === "linux-x64"
      ? ["machine-architecture.txt", "os-release"]
      : []),
  ].sort();
  assert.deepEqual(Object.keys(receipt.originals).sort(), names);
  const original = (name) => {
    assert.match(receipt.originals[name], sha256);
    const bytes = releaseBytes(join(directory, prefix + name), 8_388_608);
    assert.equal(
      hash(bytes),
      receipt.originals[name],
      `Legacy restore original differs: ${name}`,
    );
    return bytes;
  };
  const get = (name) => JSON.parse(original(name));
  if (platform === "linux-x64") {
    const lines = original("os-release").toString("utf8").split(/\r?\n/u);
    const id = lines.filter((line) => line.startsWith("ID="));
    const version = lines.filter((line) => line.startsWith("VERSION_ID="));
    assert.ok(
      id.length === 1 && /^ID=(?:ubuntu|"ubuntu")$/u.test(id[0]),
      "Require the original Ubuntu host release identity",
    );
    assert.ok(
      version.length === 1 &&
        /^VERSION_ID=(?:26\.04|"26\.04")$/u.test(version[0]),
      "Require Ubuntu 26.04 restore evidence",
    );
    assert.equal(
      original("machine-architecture.txt").toString("utf8").trim(),
      "x86_64",
    );
  }
  const rawLock = original("consumer-lock.json");
  for (const mode of ["fresh", "offline"])
    assert.ok(
      rawLock.equals(original(`${mode}-lock.json`)),
      `The legacy ${mode} install changed the independent consumer lock bytes`,
    );
  const lockSha256 = hash(rawLock);
  const lock = JSON.parse(rawLock);
  assert.equal(lock.lockfileVersion, 3);
  for (const [name, expected] of Object.entries(retained)) {
    const item = lock.packages["node_modules/" + name];
    assert.equal(item.version, legacy.version);
    assert.equal(item.integrity, expected.integrity);
    assert.equal(item.resolved, expected.tarball);
  }
  const metadata = legacyContractOriginal(
    directory,
    "legacy-core-package.json",
    "package.json",
    "dce0ee6f15d4adcaf59645adf55258264f958388e95a54731be9a5406201db0c",
    "5279c6ffaa30f537bee2122aea7e46485c250c4cea2c006e5e72e5ceb7a89c56",
  );
  assert.equal(metadata.name, corePackage);
  assert.equal(metadata.version, legacy.version);
  const required = legacyLockedPackages(lock, platform, metadata);
  const cacheIdentities = new Set();
  const cachePaths = new Set();
  const hostPath = platform === "win32-x64" ? win32 : posix;
  let freshGraph;
  for (const [mode, offline] of [
    ["fresh", false],
    ["offline", true],
  ]) {
    const beforeName = `${mode}-cache.json`;
    const afterName = `${mode}-cache-after.json`;
    const before = get(beforeName),
      after = get(afterName);
    const path = legacyCacheIdentity(before, hostPath);
    legacyCacheIdentity(after, hostPath);
    assert.equal(
      after.directoryIdentity,
      before.directoryIdentity,
      "The native npm cache directory changed during installation",
    );
    assert.equal(
      after.cachePath,
      before.cachePath,
      "The native npm cache path changed during installation",
    );
    assert.ok(
      !cacheIdentities.has(before.cacheIdentitySha256) && !cachePaths.has(path),
      "Fresh and offline installs need separate caches",
    );
    cacheIdentities.add(before.cacheIdentitySha256);
    cachePaths.add(path);
    const initial = new Set(before.archiveUrls),
      final = new Set(after.archiveUrls);
    assert.equal(initial.size, before.archiveUrls.length);
    assert.equal(final.size, after.archiveUrls.length);
    if (!offline)
      assert.equal(
        initial.size,
        0,
        "Fresh install cache must initially be empty",
      );
    const result = get(`${mode}-install.json`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.offline, offline);
    assert.equal(result.lifecycleScripts, "disabled");
    assert.equal(result.lockSha256, lockSha256);
    assert.equal(result.cachePreimageSha256, receipt.originals[beforeName]);
    assert.equal(result.cachePostimageSha256, receipt.originals[afterName]);
    assert.notEqual(result.cachePreimageSha256, result.cachePostimageSha256);
    const started = observedTime(result.startedAt),
      completed = observedTime(result.completedAt);
    assert.ok(
      observedTime(before.capturedAt) <= started,
      "Capture the cache preimage before the install",
    );
    assert.ok(started <= completed, "Invalid native install timing");
    assert.ok(
      completed <= observedTime(after.capturedAt),
      "Capture the final cache state after the install",
    );
    verifyLegacyInstallCommand(result.argv, before.cachePath, offline);
    const graph = verifyLegacyObservedGraph(result, lock, required, platform);
    for (const location of graph) {
      const dependency = lock.packages[location];
      if (offline)
        assert.ok(
          initial.has(dependency.resolved),
          `Missing primed offline archive: ${dependency.resolved}`,
        );
      assert.ok(
        final.has(dependency.resolved),
        `Missing installed archive from the selected cache: ${dependency.resolved}`,
      );
    }
    if (offline)
      assert.deepEqual(
        graph,
        freshGraph,
        "Fresh and offline installs resolve different native npm locations",
      );
    else freshGraph = graph;
  }
  assert.equal(receipt.document, "fused.md");
  for (const [name, command, status, writes] of [
    ["check", "check", 1, []],
    ["format", "format", 0, [receipt.document]],
    ["recheck", "check", 0, []],
  ]) {
    const result = get(name + ".json");
    validateLegacyResult(directory, result);
    assert.equal(result.runtime.node, runtimePolicy.reference);
    assert.equal(result.schemaVersion, 5);
    assert.equal(result.package.name, corePackage);
    assert.equal(result.package.version, legacy.version);
    assert.equal(result.operation, command);
    assert.equal(result.operationStatus, "completed");
    assert.equal(result.exitCode, status);
    assert.deepEqual(result.selection.files, [receipt.document]);
    assert.deepEqual(result.writtenPaths, writes);
    assert.deepEqual(result.errors, []);
    assert.equal(result.documentResults.length, 1);
    const [document] = result.documentResults;
    assert.equal(document.path, receipt.document);
    assert.equal(document.analysisStatus, "completed");
    assert.equal(
      document.writeStatus,
      writes.length ? "written" : "not-requested",
    );
    if (writes.length) assert.equal(document.candidate.changed, true);
  }
}

/** Reopen stable publication, the inherited Q1 admission and the cross-shape restore. */
export function verifyRetirementEvidence(
  directory,
  pins,
  stableVersion,
  retainedArchives,
  { historyRefs, readHistory = readSignedHistoryRefs } = {},
) {
  const get = (name) => readPinned(directory, name, pins[name]);
  const stable = get("stable-qualification.json").value;
  const legacy = get("legacy-qualification.json").value;
  verifyQualification(stable);
  assert.equal(
    pins["legacy-qualification.json"],
    rollbackRelease.qualificationSha256,
    "Expected the pinned 3.0.4 rollback original",
  );
  assert.equal(stable.schemaVersion, 3);
  assert.equal(stable.version, stableVersion);
  assert.equal(legacy.schemaVersion, 2);
  assert.equal(legacy.version, "3.0.4");
  assert.deepEqual(
    Object.keys(qualifiedArchives(legacy)).sort(),
    Object.keys(retainedArchives).sort(),
  );
  for (const { package: name, sha256, integrity } of legacy.archives) {
    assert.equal(
      sha256,
      retainedArchives[name].sha256,
      `Original native SHA-256 differs: ${name}`,
    );
    assert.equal(
      integrity,
      retainedArchives[name].integrity,
      `Original native SRI differs: ${name}`,
    );
  }

  const manifest = get("stable-release-manifest.json").value;
  assert.equal(stable.manifestSha256, pins["stable-release-manifest.json"]);
  verifyReleaseManifestMembership(manifest, stableVersion);
  assert.equal(manifest.source.head, stable.source);
  assert.equal(manifest.source.clean, true);
  const [core] = stable.archives;
  const [manifestCore] = manifest.archives;
  for (const name of ["package", "filename", "sha256", "integrity"])
    assert.equal(core[name], manifestCore[name]);

  const review = verifyReleaseAcceptance(
    get("stable-review.json").bytes,
    pins["stable-review.json"],
    manifest,
    stable.manifestSha256,
    "review",
  );
  const acceptance = verifyReleaseAcceptance(
    get("stable-acceptance.json").bytes,
    pins["stable-acceptance.json"],
    manifest,
    stable.manifestSha256,
    "acceptance",
  );
  assert.equal(
    stable.evidence["release-review.json"],
    pins["stable-review.json"],
  );
  assert.equal(
    stable.evidence["release-acceptance.json"],
    pins["stable-acceptance.json"],
  );
  assert.equal(acceptance.reviewSha256, pins["stable-review.json"]);
  const performance = get("performance-admission.json");
  assert.equal(
    review.readiness.performanceAdmissionSha256,
    pins["performance-admission.json"],
  );
  assert.equal(
    review.readiness.performanceAdmission,
    performance.bytes.toString("utf8"),
  );
  assert.equal(performance.value.schemaVersion, 1);
  assert.equal(performance.value.passed, true);
  assert.equal(performance.value.candidateCommit, stable.source);
  assert.equal(
    performance.value.candidateManifestSha256,
    manifest.promotion?.buildManifestSha256 ?? stable.manifestSha256,
  );
  assert.deepEqual(
    Object.keys(performance.value.laneEvidenceSha256).sort(),
    q1Lanes,
  );
  for (const value of Object.values(performance.value.laneEvidenceSha256))
    assert.match(value, sha256);

  const checkpoints = readHistory(historyRefs);
  const writers = mergeWriterHistory(
    ...checkpoints.map(({ writers }) => writers),
  );
  const stableOperation = readProtectedCompletion({
    bytes: get("stable-completion.json").bytes,
    qualified: stable,
    qualificationSha256: pins["stable-qualification.json"],
    operations: ["direct", "promote"],
    writers,
  });
  if (stableOperation.original.operation === "direct") {
    const message =
      "Direct stable release differs from the original latest staging decision";
    const channel = verifyRecordedReleaseChannel(
      review.channel,
      stable.channel,
    );
    assert.equal(channel, "latest", message);
    verifyRecordedReleaseChannel(acceptance.channel, channel);
    assert.equal(acceptance.operationId, review.operationId, message);
    assert.deepEqual(
      stable.decision,
      {
        channel,
        reviewSha256: acceptance.reviewSha256,
        operationId: review.operationId,
      },
      message,
    );
  }
  const restoreOperation = readProtectedCompletion({
    bytes: get("legacy-restore-completion.json").bytes,
    qualified: legacy,
    qualificationSha256: pins["legacy-qualification.json"],
    operations: ["restore"],
    writers,
  });
  const repromotion = readProtectedCompletion({
    bytes: get("stable-repromotion-completion.json").bytes,
    qualified: stable,
    qualificationSha256: pins["stable-qualification.json"],
    operations: ["promote"],
    writers,
  });
  const stableArchive = admittedArchive(
    checkpoints,
    stable,
    pins["stable-qualification.json"],
    stableOperation.releaseId,
  );
  verifyCurrentReleaseOperation(restoreOperation.original);
  const rollbackArchive = restoreOperation.writerArchive;
  assert.equal(restoreOperation.releaseId, rollbackRelease.releaseId);
  assert.equal(rollbackArchive.tagSha, rollbackRelease.tagSha);
  assert.deepEqual(
    rollbackArchive.inventory
      .map(({ name, size, digest }) => ({ name, size, digest }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    legacy.archives
      .map(({ filename: name, package: packageName, sha256 }) => ({
        name,
        size: retainedArchives[packageName].size,
        digest: "sha256:" + sha256,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    "The restore must retain all three pinned archive identities",
  );
  for (const operation of [stableOperation, repromotion]) {
    const { tagSha, inventory } = operation.writerArchive;
    assert.equal(
      tagSha,
      stableArchive.tagSha,
      "Protected writers used another signed archive tag",
    );
    const identities = (assets) =>
      assets
        .map(({ id, name, size, digest }) => ({ id, name, size, digest }))
        .sort((left, right) => left.id - right.id);
    assert.deepEqual(
      identities(inventory),
      identities(stableArchive.assets),
      "Protected writers used another immutable archive inventory",
    );
  }
  assert.equal(
    restoreOperation.original.priors[corePackage],
    stableVersion,
    "The restore must exercise the qualified core-only to native boundary",
  );
  assert.equal(
    restoreOperation.original.priorGithubLatest,
    stableOperation.releaseId,
  );
  assert.ok(
    restoreOperation.introduced > stableOperation.verifiedAt,
    "Actual restore was authorized before the stable completion",
  );
  assert.equal(
    repromotion.releaseId,
    stableOperation.releaseId,
    "Re-promotion must complete the original immutable stable subject",
  );
  assert.equal(
    repromotion.original.priors[corePackage],
    legacy.version,
    "Re-promotion does not start from the completed historical npm restore",
  );
  assert.equal(
    repromotion.original.priorGithubLatest,
    restoreOperation.releaseId,
    "Re-promotion does not start from the completed historical GitHub restore",
  );
  assert.ok(
    repromotion.introduced > restoreOperation.verifiedAt,
    "Stable re-promotion was authorized before the actual restore completed",
  );
  assert.equal(
    new Set([
      stableOperation.operationId,
      restoreOperation.operationId,
      repromotion.operationId,
    ]).size,
    3,
    "Stable promotion, actual restore and re-promotion require distinct operations",
  );
  const rehearsal = readPinned(
    directory,
    "legacy-restore-rehearsal.json",
    review.readiness.restore.observedAssignmentsSha256,
  ).value;
  assert.equal(rehearsal.schemaVersion, 1);
  assert.equal(rehearsal.kind, "pre-stage-restore-rehearsal");
  assert.deepEqual(rehearsal.candidate, review.readiness.artifact);
  assert.equal(rehearsal.restoreSource, legacy.source);
  assert.equal(rehearsal.restoreVersion, legacy.version);
  assert.deepEqual(
    rehearsal.assignments,
    Object.fromEntries(
      legacy.archives.map(({ package: name }) => [name, legacy.version]),
    ),
  );
  assert.deepEqual(rehearsal.platforms, review.readiness.restore.platforms);
  assert.ok(
    observedTime(rehearsal.observedAt) <= observedTime(review.acceptedAt),
    "Restore rehearsal postdates the pre-stage review",
  );
  assert.ok(
    observedTime(review.acceptedAt) <= stableOperation.introduced,
    "Stable promotion predates the pre-stage review",
  );
  assert.deepEqual(
    review.readiness.restore.originalIntegrities,
    qualifiedArchives(legacy),
  );
  for (const platform of platforms) {
    const source = review.readiness.restore.platforms[platform];
    const receipt = readPinned(
      directory,
      "legacy-restore-" + platform + ".json",
      source.originalsSha256,
    ).value;
    verifyLegacyInstallOriginals(
      directory,
      receipt,
      platform,
      legacy,
      retainedArchives,
      manifest.runtimePolicy,
    );
  }
  return {
    version: stable.version,
    source: stable.source,
    coreIntegrity: core.integrity,
    stable,
    stableArchive,
    repromotionVerifiedAt: repromotion.verifiedAt,
    repromotionOperation: repromotion.operationId,
    performanceAdmissionSha256: pins["performance-admission.json"],
    stableOperation: stableOperation.operationId,
    restoreOperation: restoreOperation.operationId,
  };
}
