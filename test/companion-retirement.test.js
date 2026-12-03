// SPDX-License-Identifier: AGPL-3.0-only
import { pairedReleaseFixture } from "./paired-release-fixture.js";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { archiveDigests, hash } from "../scripts/release-bytes.js";
import {
  corePackage,
  nativeReleasePackages,
  repository,
} from "../scripts/release-identity.js";
import { releaseContract } from "../scripts/release-coordinates.js";
import { nodeSupport } from "../scripts/node-matrix.js";
import {
  releaseMaterialPaths,
  releaseReportNames,
} from "../scripts/release-assets.js";
import {
  inactiveQualificationJobs,
  registryJobNames,
  releaseQualificationJobNames,
} from "../scripts/release-qualification.js";
import {
  captureRetirementInventory,
  executeCompanionRetirement,
  planCompanionRetirement,
  reconcileManualRetirement,
  verifyRetainedArchives,
  writeRetirementPreview,
} from "../scripts/companion-retirement.js";

const history = JSON.parse(
  readFileSync(
    new URL("../scripts/legacy-companion-inventory.json", import.meta.url),
  ),
);
const materialPins = JSON.parse(
  readFileSync(new URL("../scripts/release-materials.json", import.meta.url)),
);
const stableVersion = "4.0.0";
const legacyVersion = "3.0.4";
const backendDigests = archiveDigests(Buffer.from("disposable WASM core"));
const versionCommit = { "3.0.4": "3".repeat(40), "4.0.0": "4".repeat(40) };
const message =
  "Use Markdown Quality 4.0.0 for WebAssembly. Pinned legacy versions keep their matching companion.";
const bytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const witness = hash("disposable pinned original");
const sha = (file) => hash(readFileSync(file));
const registry = "https://registry.npmjs.org/@hadden-industries/";

function archiveRows(version) {
  return Object.entries(releaseContract(version).members).map(([name, pkg]) => {
    const artifact = history.packages[pkg].versions[version] ?? backendDigests;
    return {
      name,
      package: pkg,
      version,
      filename: pkg.slice(1).replace("/", "-") + "-" + version + ".tgz",
      integrity: artifact.integrity,
      sha256: artifact.sha256,
    };
  });
}

function qualification(
  version,
  manifestSha256,
  reviewSha256,
  acceptanceSha256,
) {
  const wasm = version === stableVersion;
  const source = versionCommit[version];
  const matrix = { os: ["windows-latest", "ubuntu-26.04"], node: ["26.14.0"] };
  const names = releaseContract(version).members;
  const materials = Object.fromEntries(
    [
      ...Object.keys(releaseMaterialPaths(version)),
      (wasm ? materialPins.wasmSource : materialPins.nativeSource).filename,
    ].map((name) => [name, witness]),
  );
  const reports = Object.fromEntries(
    releaseReportNames(matrix).map((name) => [name, { sha256: witness }]),
  );
  const evidence = Object.fromEntries(
    [
      "distribution-sbom.cdx.json",
      "distribution-evidence.json",
      "security-evidence.json",
      "public-security-evidence.json",
      "staging-provider.json",
      "publication-history.json",
      "signed-tag.json",
      ...Object.keys(names).flatMap((role) => [
        "stage-" + role + ".jsonl",
        "stage-" + role + "-reconciliation.json",
      ]),
    ].map((name) => [name, witness]),
  );
  evidence["release-review.json"] = reviewSha256;
  evidence["release-acceptance.json"] = acceptanceSha256;
  return {
    schemaVersion: wasm ? 3 : 2,
    version,
    source,
    manifestSha256,
    originsSha256: witness,
    archives: archiveRows(version),
    materials,
    reports,
    evidence,
    ...(wasm
      ? {
          wasm: {
            schemaVersion: 3,
            source: { commit: "a".repeat(40) },
            engine: {
              backend: "wasm",
              wasm: { sha256: witness },
              glue: { sha256: witness },
            },
          },
          toolManifestSha256: witness,
        }
      : {
          native: {
            source: "a".repeat(40),
            buildSource: "a".repeat(40),
            buildRun: "44",
          },
        }),
    candidate: {
      run: "61",
      attempt: "1",
      source,
      matrix,
      qualificationMode: "reused",
      workflow: ".github/workflows/release-qualification.yml",
      event: "workflow_dispatch",
      jobs: releaseQualificationJobNames(matrix, undefined, "reused", version),
      ...(wasm && {
        skippedJobs: inactiveQualificationJobs("reused", version),
      }),
    },
    publication: {
      run: "62",
      attempt: "1",
      source,
      workflow: ".github/workflows/release-registry.yml",
      event: "workflow_dispatch",
      jobs: registryJobNames(matrix),
    },
  };
}

function completion(version, admission, operationName) {
  const qualified = admission.value;
  const targetIntegrities = Object.fromEntries(
    qualified.archives.map(({ package: name, integrity }) => [name, integrity]),
  );
  const targets = Object.fromEntries(
    Object.keys(targetIntegrities).map((name) => [name, version]),
  );
  const releaseId = version === stableVersion ? 91 : 90;
  const stable = version === stableVersion;
  const companions = Object.values(nativeReleasePackages);
  const operation = {
    schemaVersion: stable ? 2 : 1,
    operation: operationName,
    controller: "c".repeat(40),
    acceptedAt: stable ? "2026-12-03T11:00:00Z" : "2026-12-03T11:30:00Z",
    repository,
    owner: "maksymshostak",
    version,
    source: qualified.source,
    manifestSha256: qualified.manifestSha256,
    qualificationSha256: admission.pin,
    scope: { npm: Object.keys(targets), github: true },
    ...(stable ? {} : { noops: companions }),
    priorGithubLatest: stable ? 90 : 91,
    priorPrerelease: stable,
    targetPrerelease: false,
    operationId: operationName + "-" + version,
    label: "latest",
    releaseId,
    targetGithubLatest: releaseId,
    targetIntegrities,
    targets,
    priors: {
      [corePackage]: stable ? legacyVersion : stableVersion,
      ...(stable
        ? {}
        : Object.fromEntries(companions.map((name) => [name, legacyVersion]))),
    },
  };
  const context = {
    repository,
    controller: operation.controller,
    ...(stable && { version }),
    workflow: ".github/workflows/promote-release.yml",
    run: stable ? "71" : "72",
    attempt: "1",
    operationId: operation.operationId,
    source: operation.source,
    manifestSha256: operation.manifestSha256,
    decisionSha256: witness,
  };
  return {
    status: "complete",
    operation,
    operationId: operation.operationId,
    decisionSha256: witness,
    verifiedAt: stable ? "2026-12-03T11:15:00Z" : "2026-12-03T11:45:00Z",
    lastConfirmed: {
      npm: targets,
      github: {
        release: {
          id: releaseId,
          tag_name: "v" + version,
          immutable: true,
          draft: false,
          prerelease: false,
        },
        latest: { id: releaseId },
      },
    },
    originalWriters: {
      npm: { ...context, job: "npm" },
      github: { ...context, job: "github" },
    },
  };
}

function fixture(t, changes = {}) {
  const directory = mkdtempSync(join(tmpdir(), "mq-retirement-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const evidenceDirectory = join(directory, "evidence");
  mkdirSync(evidenceDirectory);
  const proof = {};
  const put = (name, value, approvalPins = true) => {
    const body = bytes(value);
    const pin = hash(body);
    writeFileSync(join(evidenceDirectory, name), body);
    if (approvalPins) proof[name] = pin;
    return { value, pin, body };
  };
  const packuments = Object.fromEntries(
    Object.entries(history.packages).map(([name, item]) => [
      name,
      {
        name,
        "dist-tags": { latest: legacyVersion, preserved: "1.0.0" },
        versions: Object.fromEntries(
          Object.entries(item.versions).map(([version, artifact]) => [
            version,
            {
              dist: {
                integrity: artifact.integrity,
                tarball: artifact.tarball,
              },
              deprecated: artifact.originalDeprecation,
            },
          ]),
        ),
      },
    ]),
  );
  packuments[corePackage].versions[stableVersion] = {
    dist: {
      integrity: backendDigests.integrity,
      tarball: registry + "markdown-quality/-/markdown-quality-4.0.0.tgz",
    },
    deprecated: null,
  };
  if (!changes.noStable)
    packuments[corePackage]["dist-tags"].latest = stableVersion;
  const capture = captureRetirementInventory(packuments);
  const request = { action: "deprecate", stableVersion, message, capture };
  const plan = planCompanionRetirement(request);

  const archives = {
    complete: true,
    records: Object.entries(history.packages).flatMap(([name, { versions }]) =>
      Object.entries(versions).map(([version, asset]) => ({
        name,
        version,
        bytes: asset.size,
        url: asset.tarball,
        integrity: asset.integrity,
        sha256: asset.sha256,
      })),
    ),
  };
  const archiveReadback = put("retained-archive-readback.json", archives);
  const qualifiedLegacy = qualification(
    legacyVersion,
    witness,
    witness,
    witness,
  );
  if (changes.legacySha) qualifiedLegacy.archives[0].sha256 = "a".repeat(64);
  const legacy = put("legacy-qualification.json", qualifiedLegacy);
  const restoration = completion(legacyVersion, legacy, "restore");
  if (changes.restorePreimage)
    restoration.operation.priors[corePackage] = legacyVersion;
  if (changes.restoreScope) restoration.operation.scope.npm = [corePackage];
  if (changes.foreignWriter)
    restoration.originalWriters.npm.workflow = ".github/workflows/ci.yml";
  if (changes.restoreBeforeStable)
    restoration.operation.acceptedAt = "2026-12-03T11:14:00Z";
  if (changes.continueRestore) {
    const original = bytes(restoration.operation);
    const parentWriter = { run: "75", attempt: "2", job: "76" };
    restoration.operation = {
      ...restoration.operation,
      operation: "continue",
      acceptedAt: "2026-12-03T11:35:00Z",
      originalOperationId: restoration.operation.operationId,
      originalWriter: parentWriter,
      originalJournalSha256: witness,
      originalDecisionSha256: hash(original),
      operationId: "restore-continuation",
      scope: { npm: [], github: true },
      priors: restoration.operation.targets,
    };
    restoration.operationId = restoration.operation.operationId;
    for (const writer of Object.values(restoration.originalWriters))
      writer.operationId = restoration.operationId;
    restoration.continuation = [
      {
        writer: {
          ...parentWriter,
          workflow: ".github/workflows/promote-release.yml",
          service: "npm",
        },
        journalSha256: witness,
        operationBase64: original.toString("base64"),
      },
    ];
    if (changes.invalidContinuation)
      restoration.continuation[0].writer.attempt = "3";
  }
  const restore = put("legacy-restore-completion.json", restoration);
  const rootArchives = archiveRows(legacyVersion);
  const legacyProofs = Object.fromEntries(
    Object.entries(nativeReleasePackages).map(([platform, companion]) => {
      const lock = {
        lockfileVersion: 3,
        packages: Object.fromEntries(
          rootArchives.map(({ package: name, version, integrity }) => [
            "node_modules/" + name,
            {
              version,
              integrity,
              resolved: history.packages[name].versions[version].tarball,
            },
          ]),
        ),
      };
      const prefix = "legacy-restore-" + platform + "-";
      const add = (name, value) => [name, put(prefix + name, value, false).pin];
      const actualLockSha256 = hash(bytes(lock));
      const observe = (offline) => ({
        exitCode: 0,
        offline,
        lifecycleScripts: "disabled",
        lockSha256: actualLockSha256,
        graph: {
          dependencies: {
            [corePackage]: {
              version: legacyVersion,
              dependencies: { [companion]: { version: legacyVersion } },
            },
          },
        },
      });
      const result = (operation, exitCode, writtenPaths) => ({
        schemaVersion: 5,
        package: { name: corePackage, version: legacyVersion },
        operation,
        operationStatus: "completed",
        exitCode,
        writtenPaths,
        selection: { files: ["fused.md"] },
      });
      const originals = Object.fromEntries([
        add("fresh-lock.json", lock),
        add(
          "offline-lock.json",
          changes.legacyLock && platform === "win32-x64"
            ? { ...lock, unexpected: true }
            : lock,
        ),
        add("fresh-install.json", observe(false)),
        add("offline-install.json", observe(true)),
        add("check.json", result("check", 1, [])),
        add("format.json", result("format", 0, ["fused.md"])),
        add("recheck.json", result("check", 0, [])),
      ]);
      return [
        platform,
        {
          freshInstall: true,
          offlineLockReplay: true,
          checkAndFormat: true,
          originalsSha256: put(
            "legacy-restore-" + platform + ".json",
            {
              schemaVersion: 1,
              platform,
              source: qualifiedLegacy.source,
              version: legacyVersion,
              host: {
                node: "v" + nodeSupport.reference,
                npm: nodeSupport.consumerNpm,
                platform: platform.split("-")[0],
                architecture: "x64",
              },
              archives: Object.fromEntries(
                rootArchives
                  .filter(({ package: name }) =>
                    [corePackage, companion].includes(name),
                  )
                  .map(({ package: name, integrity, sha256 }) => [
                    name,
                    { integrity, sha256 },
                  ]),
              ),
              document: "fused.md",
              originals,
            },
            false,
          ).pin,
        },
      ];
    }),
  );
  const manifest = put("stable-release-manifest.json", {
    schemaVersion: 2,
    version: stableVersion,
    source: { head: versionCommit[stableVersion], clean: true },
    archives: archiveRows(stableVersion),
  });
  const gates = pairedReleaseFixture();
  const measured = {
    schemaVersion: 1,
    passed: true,
    candidateCommit: versionCommit[stableVersion],
    candidateManifestSha256: manifest.pin,
    laneEvidenceSha256: {
      "windows-x64": witness,
      "ubuntu-26.04-x64": hash("Ubuntu evidence"),
    },
    workloads: { "windows-x64": gates, "ubuntu-26.04-x64": gates },
  };
  if (changes.noUbuntu) delete measured.laneEvidenceSha256["ubuntu-26.04-x64"];
  const performance = put("performance-admission.json", measured);
  const decision = {
    schemaVersion: 3,
    repository,
    owner: "maksymshostak",
    operationId: "stage-fixture",
    controller: "c".repeat(40),
    controllerDeltaSha256: witness,
    candidate: { run: "61", attempt: "1" },
    acceptedAt: "2026-12-03T10:00:00Z",
    version: stableVersion,
    source: versionCommit[stableVersion],
    manifestSha256: manifest.pin,
    channel: "pilot",
    guards: {
      selectedLabels: { [corePackage]: null },
      defaults: { [corePackage]: legacyVersion },
      githubLatest: 90,
    },
  };
  const accepted = {
    outcome: "accepted",
    reviewer: "fixture reviewer",
    rationale: "A fixture owns this explicit accepted result.",
    evidence: [
      { url: "https://example.test/disposable/report", sha256: witness },
    ],
    independent: true,
  };
  const subject = {
    version: stableVersion,
    source: versionCommit[stableVersion],
    manifestSha256: manifest.pin,
    coreSha256: backendDigests.sha256,
    coreIntegrity: backendDigests.integrity,
  };
  const rehearsal = put(
    "legacy-restore-rehearsal.json",
    {
      schemaVersion: 1,
      kind: "pre-stage-restore-rehearsal",
      candidate: subject,
      observedAt: changes.lateRehearsal
        ? "2026-12-03T10:01:00Z"
        : "2026-12-03T09:00:00Z",
      restoreSource: qualifiedLegacy.source,
      restoreVersion: legacyVersion,
      assignments: restoration.operation.targets,
      platforms: legacyProofs,
    },
    false,
  );
  const review = put("stable-review.json", {
    ...decision,
    phase: "review",
    decisions: {
      semver: accepted,
      security: accepted,
      wasmRights: accepted,
      retention: accepted,
    },
    readiness: {
      artifact: subject,
      performanceAdmission: performance.body.toString("utf8"),
      performanceAdmissionSha256: performance.pin,
      restore: {
        version: legacyVersion,
        originalsSha256: witness,
        originalIntegrities: restoration.operation.targetIntegrities,
        observedAssignmentsSha256: changes.chronologyCycle
          ? restore.pin
          : rehearsal.pin,
        platforms: legacyProofs,
      },
    },
  });
  const acceptance = put("stable-acceptance.json", {
    ...decision,
    phase: "acceptance",
    decisions: {},
    reviewSha256: review.pin,
    publicQualificationRun: "63",
    publicQualificationAttempt: "1",
    immutabilityObservation: {},
  });
  const stable = put(
    "stable-qualification.json",
    qualification(stableVersion, manifest.pin, review.pin, acceptance.pin),
  );
  put("stable-completion.json", completion(stableVersion, stable, "promote"));
  const approval = bytes({
    schemaVersion: 2,
    repository,
    owner: "maksymshostak",
    action: "deprecate",
    planSha256: hash(bytes(plan)),
    evidence: proof,
  });
  const env = {
    GITHUB_ACTOR: "maksymshostak",
    RETIREMENT_APPROVAL_JSON: approval.toString("utf8"),
    RETIREMENT_APPROVAL_SHA: hash(approval),
  };
  const state = structuredClone(capture);
  const calls = [];
  const writes = [];
  const unrelated = {
    tags: { latest: "1.0.2" },
    message: "Other product",
    integrity: witness,
  };
  const provider = {
    inventory: async () => {
      calls.push("inventory");
      return structuredClone(state);
    },
    deprecate: async (name, version, deprecation) => {
      calls.push("deprecate");
      writes.push([name, version, deprecation]);
      state[name].versions[version].deprecation = deprecation;
    },
    retainedArchiveReadback: async () => ({
      bytes: archiveReadback.body,
      sha256: archiveReadback.pin,
    }),
    unpublish: async () => assert.fail("Unpublish must never be reached"),
  };
  const args = { plan, env, evidenceDirectory, directory, provider };
  return {
    args,
    provider,
    directory,
    evidenceDirectory,
    calls,
    writes,
    state,
    unrelated,
    request,
    archiveReadback,
  };
}

test("dry run enumerates the 24 exact targets and all 36 immutable bytes without a provider call", (t) => {
  const f = fixture(t, { noStable: true });
  const result = writeRetirementPreview(f.args.plan, f.directory);
  const targets = f.args.plan.targets.map(
    ({ package: name, version }) => name + "@" + version,
  );
  const reviewed = Object.values(nativeReleasePackages).flatMap((name) =>
    Object.keys(history.packages[name].versions).map(
      (version) => name + "@" + version,
    ),
  );
  assert.deepEqual(targets, reviewed);
  assert.equal(result.stableLatestObserved, false);
  assert.equal(result.targetCount, 24);
  assert.equal(targets.filter((name) => name.includes("-alpha.")).length, 6);
  assert.equal(
    verifyRetainedArchives(f.archiveReadback.body, f.archiveReadback.pin)
      .archiveCount,
    36,
  );
  assert.deepEqual(f.calls, []);
});

test("unpublish refuses before a provider read or write", async (t) => {
  const f = fixture(t);
  const altered = { ...f.args.plan, action: "unpublish" };
  assert.throws(
    () => planCompanionRetirement({ ...f.request, action: "unpublish" }),
    /only exact deprecations/u,
  );
  await assert.rejects(
    executeCompanionRetirement({ ...f.args, plan: altered }),
    /only exact deprecations/u,
  );
  assert.deepEqual(f.calls, []);
});

test("all historical SRI, URL and actual-byte entries remain bound", (t) => {
  const f = fixture(t);
  for (const [index, original] of f.archiveReadback.value.records.entries()) {
    const altered = structuredClone(f.archiveReadback.value);
    altered.records[index].sha256 = "e".repeat(64);
    const body = bytes(altered);
    assert.throws(
      () => verifyRetainedArchives(body, hash(body)),
      /Original tarball bytes differ/u,
    );
    const changed = structuredClone(f.request.capture);
    changed[original.name].versions[original.version].integrity =
      backendDigests.integrity;
    assert.throws(
      () => planCompanionRetirement({ ...f.request, capture: changed }),
      /Changed original SRI/u,
    );
  }
  assert.deepEqual(f.calls, []);
});

test("missing Ubuntu, stable readback, or genuine cross-shape restore prevents any provider request", async (t) => {
  for (const options of [
    { noUbuntu: true },
    { noStable: true },
    { restorePreimage: true },
  ]) {
    const f = fixture(t, options);
    await assert.rejects(executeCompanionRetirement(f.args));
    assert.deepEqual(f.calls, []);
  }
  const f = fixture(t);
  writeFileSync(
    join(f.evidenceDirectory, "stable-completion.json"),
    '{"status":"complete"}\n',
  );
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Retirement original differs/u,
  );
  f.args.env.GITHUB_ACTOR = "unauthorized-fixture";
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /authenticated owner/u,
  );
  assert.deepEqual(f.calls, []);
});

test("unexpected versions, external labels, or preexisting message changes stop writes", async (t) => {
  const f = fixture(t);
  const target = f.args.plan.targets.at(-1);
  const store = f.state[target.package];
  store.versions["4.1.0"] = { ...store.versions[target.version] };
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Unexpected companion version/u,
  );
  delete store.versions["4.1.0"];
  store.distTags.preserved = "1.0.1";
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  store.distTags.preserved = "1.0.0";
  store.versions[target.version].deprecation = "Unreviewed text";
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  assert.deepEqual(f.writes, []);
});

test("ambiguous request reconciles by current state before the next write", async (t) => {
  const f = fixture(t);
  const authorizeWrite = f.provider.deprecate;
  f.provider.deprecate = async (...args) => {
    await authorizeWrite(...args);
    throw new Error("Ambiguous disposable response");
  };
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Ambiguous disposable response/u,
  );
  assert.equal(f.writes.length, 1);
  f.provider.deprecate = authorizeWrite;
  const receipt = await executeCompanionRetirement(f.args);
  assert.equal(receipt.state, "complete");
  assert.equal(receipt.archiveCount, 36);
  assert.equal(receipt.targetCount, 24);
  assert.deepEqual(
    f.writes,
    f.args.plan.targets.map((target) => [
      target.package,
      target.version,
      message,
    ]),
  );
  assert.deepEqual(f.state[corePackage], f.args.plan.preimages[corePackage]);
  assert.deepEqual(f.unrelated, {
    tags: { latest: "1.0.2" },
    message: "Other product",
    integrity: witness,
  });
  const journal = join(f.directory, "retirement-journal");
  assert.equal(
    JSON.parse(readFileSync(join(journal, "00-committed.json"))).state,
    "reconciled",
  );
  assert.equal(readdirSync(journal).length, 49);
  const original = sha(join(journal, "authorization.json"));
  assert.equal((await executeCompanionRetirement(f.args)).state, "complete");
  assert.equal(f.writes.length, 24);
  assert.equal(sha(join(journal, "authorization.json")), original);
});

test("an unresolved early intent cannot be retried or skipped", async (t) => {
  const f = fixture(t);
  f.provider.deprecate = async (name, version) => {
    f.writes.push([name, version]);
    throw new Error("No settlement");
  };
  await assert.rejects(executeCompanionRetirement(f.args), /No settlement/u);
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /owner reconciliation/u,
  );
  assert.equal(f.writes.length, 1);
});

test("a provider-side tag change stops after the first attributable request", async (t) => {
  const f = fixture(t);
  const write = f.provider.deprecate;
  f.provider.deprecate = async (...args) => {
    await write(...args);
    f.state[corePackage].distTags.preserved = "1.0.1";
  };
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  await assert.rejects(
    executeCompanionRetirement(f.args),
    /Registry state differs/u,
  );
  assert.equal(f.writes.length, 1);
});

function manualSnapshot(f, name, capturedAt, retained = false) {
  const directory = join(f.directory, name);
  mkdirSync(directory);
  const files = {
    [corePackage]: "packument.json",
    ...Object.fromEntries(
      Object.entries(nativeReleasePackages).map(([role, pkg]) => [
        pkg,
        "packument-" + role + ".json",
      ]),
    ),
  };
  const packuments = {};
  for (const [pkg, file] of Object.entries(files)) {
    const current = f.state[pkg];
    const raw = bytes({
      name: pkg,
      "dist-tags": current.distTags,
      versions: Object.fromEntries(
        Object.entries(current.versions).map(([version, audit]) => [
          version,
          {
            dist: { integrity: audit.integrity, tarball: audit.tarball },
            deprecated: audit.deprecation,
          },
        ]),
      ),
    });
    writeFileSync(join(directory, file), raw);
    packuments[file] = hash(raw);
  }
  if (retained)
    writeFileSync(
      join(directory, "retained-byte-readback.json"),
      f.archiveReadback.body,
    );
  const original = bytes({
    schemaVersion: 1,
    capturedAt,
    packuments,
    ...(retained && { archiveReadbackSha256: f.archiveReadback.pin }),
  });
  writeFileSync(join(directory, "registry-snapshot.json"), original);
  return { snapshotDirectory: directory, snapshotSha256: hash(original) };
}

test("independent pre-stage rehearsal and later completion preserve whole-family scope and continuation", async (t) => {
  const f = fixture(t, { continueRestore: true });
  const result = await executeCompanionRetirement(f.args);
  assert.equal(result.targetCount, 24);
  assert.equal(result.archiveCount, 36);
  for (const flags of [
    { chronologyCycle: true },
    { lateRehearsal: true },
    { restoreBeforeStable: true },
    { foreignWriter: true },
    { restoreScope: true },
    { legacySha: true },
    { legacyLock: true },
    { continueRestore: true, invalidContinuation: true },
  ]) {
    const refused = fixture(t, flags);
    await assert.rejects(executeCompanionRetirement(refused.args));
    assert.deepEqual(refused.calls, []);
  }
});

function manualArgs(f) {
  return {
    input: f.args.plan,
    directory: join(f.directory, "manual-journal"),
    approvalBytes: Buffer.from(f.args.env.RETIREMENT_APPROVAL_JSON, "utf8"),
    approvalSha256: f.args.env.RETIREMENT_APPROVAL_SHA,
    evidenceDirectory: f.evidenceDirectory,
  };
}

test("a manual intent only reconciles from a later authenticated snapshot", (t) => {
  const f = fixture(t);
  const args = manualArgs(f);
  const snapshot = manualSnapshot(f, "before", "2026-12-03T12:00:00Z");
  const now = () => new Date("2026-12-03T12:00:01Z");
  const ready = reconcileManualRetirement({ ...args, ...snapshot, now });
  assert.equal(ready.state, "ready-for-owner-request");
  assert.deepEqual(ready.target, f.args.plan.targets[0]);
  assert.equal(ready.message, message);
  assert.throws(
    () =>
      reconcileManualRetirement({
        ...args,
        ...snapshot,
        intentSha256: ready.intentSha256,
      }),
    /Capture fresh registry originals/u,
  );
  const newer = manualSnapshot(f, "after-no-write", "2026-12-03T12:00:02Z");
  assert.throws(
    () =>
      reconcileManualRetirement({
        ...args,
        ...newer,
        intentSha256: "0".repeat(64),
      }),
    /Authenticated prior intent differs/u,
  );
  assert.equal(
    reconcileManualRetirement({ ...args, ...newer }).state,
    "reconciliation-required",
  );
  assert.equal(
    reconcileManualRetirement({
      ...args,
      ...newer,
      intentSha256: ready.intentSha256,
    }).state,
    "unresolved",
  );
  assert.equal(readdirSync(args.directory).length, 2);

  const observed = f.state[ready.target.package].versions[ready.target.version];
  observed.deprecation = message;
  const applied = manualSnapshot(
    f,
    "after-fixture-write",
    "2026-12-03T12:00:03Z",
  );
  assert.equal(
    reconcileManualRetirement({
      ...args,
      ...applied,
      intentSha256: ready.intentSha256,
    }).state,
    "reconciled",
  );
  assert.equal(readdirSync(args.directory).length, 3);
  assert.deepEqual(f.calls, []);
});

test("a definitive authenticated refusal permits a new monitored manual attempt, and stale snapshots never authorize one", (t) => {
  const f = fixture(t);
  const args = manualArgs(f);
  const now = (second) => () => new Date(`2026-12-03T12:00:${second}Z`);
  const initial = manualSnapshot(f, "initial", "2026-12-03T12:00:00Z");
  assert.throws(
    () =>
      reconcileManualRetirement({
        ...args,
        ...initial,
        now: () => new Date("2026-12-03T12:20:00Z"),
      }),
    /fresh registry snapshot/u,
  );
  assert.ok(!existsSync(args.directory));
  const ready = reconcileManualRetirement({
    ...args,
    ...initial,
    now: now("01"),
  });
  const target = ready.target;
  const unchanged = manualSnapshot(
    f,
    "unchanged-after-refusal",
    "2026-12-03T12:00:03Z",
  );
  function refusalFor(code, method = "PUT") {
    // npm may suppress the method and URL in its structured Bearer refusal.
    const response = bytes({
      error: {
        code,
        summary:
          "Unable to authenticate, your authentication token seems to be invalid.",
      },
    }).toString("utf8");
    const uri = `https://registry.npmjs.org/${target.package.replaceAll("/", "%2f")}`;
    const httpLog = `npm http fetch GET 200 ${uri}?write=true 25ms (cache miss)\nnpm http fetch ${method} 401 ${uri} 9ms\n`;
    const refusalBytes = bytes({
      schemaVersion: 1,
      owner: "maksymshostak",
      approvalSha256: args.approvalSha256,
      intentSha256: ready.intentSha256,
      planSha256: hash(bytes(args.input)),
      package: target.package,
      version: target.version,
      message,
      observedAt: "2026-12-03T12:00:02Z",
      response,
      responseSha256: hash(response),
      httpLog,
      httpLogSha256: hash(httpLog),
    });
    return { refusalBytes, refusalSha256: hash(refusalBytes) };
  }
  const pending = { ...args, ...unchanged, intentSha256: ready.intentSha256 };
  assert.throws(
    () => reconcileManualRetirement({ ...pending, ...refusalFor("E503") }),
    /definitive npm authentication refusal/u,
  );
  assert.throws(
    () =>
      reconcileManualRetirement({ ...pending, ...refusalFor("E401", "GET") }),
    /one authenticated native request/u,
  );
  assert.equal(reconcileManualRetirement(pending).state, "unresolved");
  assert.equal(
    reconcileManualRetirement({ ...pending, ...refusalFor("E401") }).state,
    "refused",
  );
  assert.throws(
    () => reconcileManualRetirement({ ...args, ...initial, now: now("04") }),
    /last settlement observation/u,
  );
  const retry = reconcileManualRetirement({
    ...args,
    ...unchanged,
    now: now("04"),
  });
  assert.equal(retry.state, "ready-for-owner-request");
  assert.deepEqual(retry.target, target);
  assert.notEqual(retry.intentSha256, ready.intentSha256);
  assert.equal(
    reconcileManualRetirement({ ...args, ...unchanged }).state,
    "reconciliation-required",
  );
  f.state[target.package].versions[target.version].deprecation = message;
  const complete = manualSnapshot(f, "retry-observed", "2026-12-03T12:00:06Z");
  assert.equal(
    reconcileManualRetirement({
      ...args,
      ...complete,
      intentSha256: retry.intentSha256,
    }).state,
    "reconciled",
  );
  const next = reconcileManualRetirement({
    ...args,
    ...complete,
    now: now("07"),
  });
  assert.deepEqual(next.target, f.args.plan.targets[1]);
  assert.deepEqual(f.calls, []);
});

test("manual completion requires a separately retained actual-byte snapshot", (t) => {
  const f = fixture(t);
  const args = manualArgs(f);
  const stamp = (n) => new Date(Date.UTC(2026, 11, 3, 12, 0, n)).toISOString();
  let snapshot = manualSnapshot(f, "original-registry", stamp(0));
  for (let index = 0; index < f.args.plan.targets.length; index++) {
    const ready = reconcileManualRetirement({
      ...args,
      ...snapshot,
      now: () => new Date(stamp(index * 2 + 1)),
    });
    assert.equal(ready.state, "ready-for-owner-request");
    assert.deepEqual(ready.target, f.args.plan.targets[index]);
    f.state[ready.target.package].versions[ready.target.version].deprecation =
      message;
    snapshot = manualSnapshot(f, "step-" + index, stamp(index * 2 + 2));
    assert.equal(
      reconcileManualRetirement({
        ...args,
        ...snapshot,
        intentSha256: ready.intentSha256,
      }).state,
      "reconciled",
    );
  }
  assert.equal(
    reconcileManualRetirement({ ...args, ...snapshot }).state,
    "final-archive-readback-required",
  );
  const originals = manualSnapshot(f, "finished", stamp(50), true);
  const complete = reconcileManualRetirement({ ...args, ...originals });
  assert.equal(complete.state, "complete");
  assert.equal(complete.targetCount, 24);
  assert.equal(complete.archiveCount, 36);
  assert.deepEqual(f.calls, []);
});
