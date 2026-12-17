// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  cpSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  releaseFixture,
  interruptedStagingFixture,
  stageInventory,
} from "./release-fixture.js";
import { authenticateStagingRecovery } from "../scripts/release-staging-recovery.js";
import {
  nativeReleaseProvider,
  runReleaseController,
} from "../scripts/release-controller.js";
import {
  releaseContract,
  releasePackages,
} from "../scripts/release-coordinates.js";
import {
  missingCorePayload,
  offlineCorePayload,
} from "./release-payload-fixture.js";
import { hash } from "../scripts/release-bytes.js";
import { native } from "../scripts/commands.js";
import { verifyPublicRegistryArchives } from "../scripts/github-release.js";
import { preparePublicationEnvironment } from "../scripts/prepare-publication-environment.js";
import { publicationContext } from "../scripts/publication-context.js";
import { admitOwnerDispatch } from "../scripts/release-decision-transport.js";
import { verifyPublication } from "../scripts/verify-publication.js";
import { admitServiceArtifact } from "../scripts/promotion-handoff.js";
import {
  verifyRecoveryAttribution,
  verifyActiveOperations,
  completedStagingRecovery,
  admitRetiredQualification,
  firstPromotionWrite,
  authorizePromotionRetry,
  promotionGuard,
} from "../scripts/release-history.js";
import { writerWorkflowIds } from "../scripts/release-writer-inventory.js";
import {
  pilotTagDeleteEndpoint,
  createEffectJournal,
  verifyEffectJournal,
  verifyEffectSettlement,
  verifySettlementObservation,
} from "../scripts/release-effects.js";
import {
  matchesRecoveryTarget,
  readReleaseOperation,
  verifyCurrentReleaseOperation,
} from "../scripts/release-operation.js";
import {
  reconcileReleaseEffect,
  reconciliationSelection,
} from "../scripts/reconcile-release-effect.js";
import { rollbackRelease } from "../scripts/release-identity.js";
import { acquireReleaseInputs } from "../scripts/acquire-release-inputs.js";

const repository = "Hadden-Industries/markdown-quality";
function fixture(t, change = () => {}, version, supplied) {
  const f =
      supplied ??
      releaseFixture(t, true, version ? "latest" : undefined, version),
    root = dirname(f.directory),
    input = join(root, "archive-inputs");
  mkdirSync(input);
  cpSync(f.directory, join(input, "bundle"), { recursive: true });
  const qualifiedBytes = Buffer.from(
    JSON.stringify(f.qualified, null, 2) + "\n",
  );
  writeFileSync(join(input, "qualification.json"), qualifiedBytes);
  const contract = releaseContract(f.qualified.version);
  const packages = Object.values(contract.members);
  const labels = Object.fromEntries(packages.map((name) => [name, "1.0.1"]));
  // The stable `latest` family observed beside a retired `pilot` family.
  const stable = Object.fromEntries(
    packages.map((name) => [name, f.qualified.version]),
  );
  const checkpoints = [];
  const operation = {
    schemaVersion: contract.kind === "core-only" ? 2 : 1,
    repository,
    owner: "maksymshostak",
    controller: f.qualified.source,
    source: f.qualified.source,
    version: f.qualified.version,
    manifestSha256: f.qualified.manifestSha256,
    qualificationSha256: hash(qualifiedBytes),
    operationId: "test-family",
    acceptedAt: "2026-11-13T00:00:00Z",
    operation: "promote",
    releaseId: 70,
    priorGithubLatest: 60,
    targetGithubLatest: 70,
    priorPrerelease: true,
    targetPrerelease: false,
    label: "latest",
    priors: { ...labels },
    targets: Object.fromEntries(
      packages.map((name) => [name, f.qualified.version]),
    ),
    targetIntegrities: Object.fromEntries(
      f.qualified.archives.map((archive) => [
        archive.package,
        archive.integrity,
      ]),
    ),
    scope: { npm: [...packages], github: true },
    stageInventory: stageInventory(),
  };
  for (const name of Object.keys(operation.stageInventory.packages))
    if (!packages.includes(name))
      delete operation.stageInventory.packages[name];
  change(operation, labels);
  const raw = JSON.stringify(operation),
    env = {
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/promote-release.yml@refs/heads/main`,
      GITHUB_SHA: f.qualified.source,
      GITHUB_ACTOR: "maksymshostak",
      GITHUB_TRIGGERING_ACTOR: "maksymshostak",
      GITHUB_RUN_ID: "80",
      GITHUB_RUN_ATTEMPT: "1",
      OPERATION_JSON: raw,
      OPERATION_SHA: hash(Buffer.from(raw)),
      QUALIFICATION_SHA: hash(qualifiedBytes),
      ADMISSION_ID: "101",
      NPM_RESULT_ID: "102",
      RELEASE_GITHUB_RESULT_ID: "103",
      ADMISSION_DIRECTORY: join(root, "admission"),
      NPM_DIRECTORY: join(root, "npm"),
      RELEASE_GITHUB_DIRECTORY: join(root, "github"),
    };
  const release = {
    id: operation.releaseId,
    tag_name: `v${f.qualified.version}`,
    immutable: true,
    draft: false,
    prerelease: operation.priorPrerelease,
    assets: f.assets.map((asset, index) => ({
      id: index + 1000,
      state: "uploaded",
      name: asset.name,
      size: asset.size,
      digest: `sha256:${asset.sha256}`,
    })),
  };
  const run = {
    id: 80,
    run_attempt: 1,
    path: ".github/workflows/promote-release.yml",
    head_sha: operation.controller,
    repository: { id: 1, full_name: repository },
    head_repository: { id: 1, full_name: repository },
    head_branch: "main",
    event: "workflow_dispatch",
  };
  const jobs = {
    total_count: 3,
    jobs: ["admit", "npm", "github"].map((name, index) => ({
      id: 900 + index,
      name,
      run_id: 80,
      run_attempt: 1,
      head_sha: operation.controller,
      status: "completed",
      conclusion: "success",
    })),
  };
  const attempts = new Map([[1, { run, jobs }]]);
  function attemptResource(path) {
    const [, attempt, list] =
      /^actions\/runs\/80\/attempts\/([1-9]\d*)(\/jobs\?per_page=100)?$/u.exec(
        path,
      ) ?? [];
    const saved = attempts.get(Number(attempt));
    if (saved) return structuredClone(list ? saved.jobs : saved.run);
    throw new Error(`Unexpected fixture attempt: ${path}`);
  }
  const artifacts = Object.fromEntries(
    ["promotion-admission", "npm-operation", "github-operation"].map(
      (name, index) => [
        101 + index,
        {
          id: 101 + index,
          name: `${name}-1`,
          digest: `sha256:${"a".repeat(64)}`,
          expired: false,
          workflow_run: {
            id: 80,
            repository_id: 1,
            head_repository_id: 1,
            head_sha: operation.controller,
          },
        },
      ],
    ),
  );
  let latest = operation.priorGithubLatest,
    clock = 0,
    reads = 0,
    securityChecks = 0,
    byteChecks = 0;
  const writes = [],
    deadlines = [],
    releases = { [operation.releaseId]: release },
    tags = {};
  const api = async (path, deadline) => {
    if (path === "git/ref/heads/main")
      return { object: { sha: operation.controller } };
    if (deadline !== undefined) deadlines.push(deadline);
    if (path.startsWith("git/ref/"))
      return { object: { type: "tag", sha: tags[path] ?? "d".repeat(40) } };
    if (path.startsWith("git/tags/")) return {};
    if (/^releases\/\d+$/u.test(path) && releases[path.slice(9)])
      return structuredClone(releases[path.slice(9)]);
    if (path === "releases/latest")
      return latest === null ? null : { id: latest };
    if (path.startsWith("actions/artifacts/"))
      return structuredClone(artifacts[path.split("/").at(-1)]);
    if (path.startsWith("actions/runs/80/attempts/"))
      return attemptResource(path);
    throw new Error(`Unexpected fixture API: ${path}`);
  };
  const gh = (args) => {
    if (args[0] === "api") {
      const path = args[1].slice(`repos/${repository}/`.length);
      if (path.startsWith("actions/artifacts/"))
        return JSON.stringify(artifacts[path.split("/").at(-1)]);
      if (path.startsWith("actions/runs/80/attempts/"))
        return JSON.stringify(attemptResource(path));
      throw new Error(`Unexpected fixture gh API: ${path}`);
    }
    if (args[0] === "release" && args[1] === "edit") {
      writes.push({ provider: "github", args });
      release.prerelease = operation.targetPrerelease;
      latest = operation.targetGithubLatest;
    } else
      assert.ok(
        args[0] === "release" && ["verify", "verify-asset"].includes(args[1]),
      );
    return "{}";
  };
  const provider = {
    api,
    gh,
    verifyTag: () => {},
    security: () => {
      securityChecks++;
      return { audits: [] };
    },
    publicBytes: () => {
      byteChecks++;
    },
    history: async () => ({ writers: [], settled: {} }),
    labels: async (_label, deadline, requested = packages) => {
      assert.deepEqual(requested, packages);
      deadlines.push(deadline);
      reads++;
      return { ...labels };
    },
    labelSets: async (names, deadline) => {
      deadlines.push(deadline);
      reads++;
      return Object.fromEntries(
        names.map((name) => [
          name,
          { ...(name === operation.label ? labels : stable) },
        ]),
      );
    },
    retired: (selected, admitted, deadline) =>
      admitRetiredQualification(selected, {
        admitted,
        checkpoints,
        api: (path) => api(path, deadline),
        verifyTag: () => {},
      }),
    npm: (args) => {
      writes.push({ provider: "npm", args });
      if (args[1] === "add") {
        const spec = args[2],
          split = spec.lastIndexOf("@");
        labels[spec.slice(0, split)] = spec.slice(split + 1);
      } else labels[args[2]] = null;
      return "ack";
    },
    service: admitServiceArtifact,
  };
  const runPhase = (
    phase,
    output = join(root, phase === "admit" ? "admission" : phase),
  ) =>
    runReleaseController({
      phase,
      input: phase === "admit" ? input : env.ADMISSION_DIRECTORY,
      output,
      env,
      provider,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      random: () => 0,
    });
  return {
    f,
    operation,
    env,
    labels,
    stable,
    checkpoints,
    releases,
    tags,
    artifacts,
    attempts,
    provider,
    runPhase,
    root,
    release,
    writes,
    deadlines,
    checks: () => ({ securityChecks, byteChecks, reads }),
    setLatest: (value) => {
      latest = value;
    },
  };
}

function publicRegistryFixture(f) {
  const reads = [];
  const originals = new Map();
  const { version, archives } = f.f.qualified;
  for (const archive of archives) {
    const name = archive.package;
    const tarball = `https://registry.npmjs.org/${name}/-/${name.split("/")[1]}-${version}.tgz`;
    originals.set(
      `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`,
      () =>
        Response.json({
          name,
          version,
          dist: { tarball, integrity: archive.integrity },
        }),
    );
    originals.set(
      tarball,
      () => new Response(readFileSync(join(f.f.directory, archive.filename))),
    );
  }
  f.provider.publicBytes = (qualified) =>
    verifyPublicRegistryArchives(qualified, {
      request: (url, options) => {
        assert.equal(options.redirect, "error");
        reads.push(url);
        assert.ok(
          originals.has(url),
          `Unexpected public archive observation: ${url}`,
        );
        return originals.get(url)();
      },
    });
  return reads;
}

const originalNativeArchives =
  process.env.MARKDOWN_QUALITY_ORIGINAL_NATIVE_FIXTURE;
const rollbackQualification =
  process.env.MARKDOWN_QUALITY_ROLLBACK_QUALIFICATION;
const rollbackGithub = process.env.MARKDOWN_QUALITY_ROLLBACK_GITHUB_RELEASE;

test("pinned rollback continuations and verification enforce their claimed no-ops", async (t) => {
  const { qualification, assets } = JSON.parse(
    gunzipSync(
      readFileSync(
        new URL("./fixtures/legacy-restore-originals.json.gz", import.meta.url),
      ),
    ),
  );
  assert.equal(hash(qualification), rollbackRelease.qualificationSha256);
  const qualified = JSON.parse(qualification);
  const root = mkdtempSync(join(tmpdir(), "mq-rollback-verify-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "originals");
  mkdirSync(directory);
  const f = fixture(
    t,
    (operation, labels) => {
      Object.assign(labels, operation.targets);
      Object.assign(operation, {
        operation: "verify",
        scope: { npm: [], github: false },
        releaseId: rollbackRelease.releaseId,
        priorGithubLatest: rollbackRelease.releaseId,
        targetGithubLatest: rollbackRelease.releaseId,
        priorPrerelease: false,
        priors: { ...labels },
      });
    },
    undefined,
    {
      directory,
      qualified,
      assets: assets.map(({ name, size, digest }) => ({
        name,
        size,
        sha256: digest.slice(7),
      })),
    },
  );
  f.tags["git/ref/tags/v3.0.4"] = rollbackRelease.tagSha;
  const core = releasePackages.at(-1);
  const companions = releasePackages.slice(0, -1);
  const continueRollback = (noops, changes) => {
    const raw = JSON.stringify({
      ...f.operation,
      operation: "continue",
      scope: { npm: [core], github: false },
      priors: { ...f.operation.priors, [core]: "4.0.0" },
      originalOperationId: "completed-prefix",
      originalWriter: { run: "71", attempt: "1", job: "70" },
      originalJournalSha256: "b".repeat(64),
      originalDecisionSha256: "c".repeat(64),
      noops,
      ...changes,
    });
    return readReleaseOperation(
      { ...f.env, OPERATION_JSON: raw, OPERATION_SHA: hash(raw) },
      qualified,
    );
  };
  assert.deepEqual(continueRollback([]).operation.scope.npm, [core]);
  assert.throws(() => continueRollback([core]), /Rollback no-ops must match/u);
  const githubOnly = {
    scope: { npm: [], github: true },
    priors: f.operation.targets,
    priorGithubLatest: 91,
  };
  assert.deepEqual(
    continueRollback(companions, githubOnly).operation.noops,
    companions,
  );
  assert.throws(
    () => continueRollback([...companions, core], githubOnly),
    /Rollback no-ops must match/u,
  );
  assert.throws(
    () =>
      continueRollback(companions, {
        scope: { npm: [core, ...companions], github: false },
        priors: {
          ...f.operation.priors,
          [core]: "4.0.0",
          [companions[0]]: "3.0.3",
        },
      }),
    /Rollback no-ops must match/u,
  );

  const api = f.provider.api;
  f.provider.api = (path, deadline) =>
    path === "releases/latest"
      ? { ...f.release, tag_name: "v3.0.3" }
      : api(path, deadline);
  await assert.rejects(f.runPhase("admit"), /Unexpected GitHub prior/u);
  f.provider.api = (path, deadline) =>
    path === "releases/latest" ? f.release : api(path, deadline);
  await f.runPhase("admit");
  await f.runPhase("npm");
  await f.runPhase("github");
  const completion = await f.runPhase("verify");
  assert.equal(completion.status, "complete");
  assert.equal(
    completion.lastConfirmed.github.latest.id,
    rollbackRelease.releaseId,
  );
  assert.deepEqual(f.writes, []);
});

test("current release operations admit only the pinned native rollback", () => {
  const operation = {
    ...rollbackRelease,
    operation: "restore",
    label: "latest",
    priors: { [releasePackages.at(-1)]: "4.0.0" },
  };
  assert.equal(verifyCurrentReleaseOperation(operation), true);
  for (const change of [
    { version: "3.0.3" },
    { releaseId: 1 },
    { qualificationSha256: "0".repeat(64) },
    { operation: "align" },
    { priors: { [releasePackages.at(-1)]: "3.0.3" } },
    { label: "pilot" },
  ])
    assert.throws(() =>
      verifyCurrentReleaseOperation({ ...operation, ...change }),
    );
  assert.equal(
    verifyCurrentReleaseOperation({ version: "4.0.0", operation: "promote" }),
    false,
  );
  assert.throws(() =>
    verifyCurrentReleaseOperation({
      version: "4.0.0",
      operation: "retire-pilot",
      retired: { version: "3.0.4" },
    }),
  );
});

test("hosted reconciliation uses the current operation boundary before acquisition", () => {
  const selected = {
    artifactId: "10",
    writerRun: "20",
    writerAttempt: "1",
    service: "npm",
    sequence: "1",
    journalSha256: "b".repeat(64),
  };
  const selection = (overrides = {}) => {
    const operation = {
      ...rollbackRelease,
      repository,
      source: "a".repeat(40),
      controller: "a".repeat(40),
      manifestSha256: "b".repeat(64),
      operation: "restore",
      label: "latest",
      priors: { [releasePackages.at(-1)]: "4.0.0" },
      ...overrides,
    };
    const raw = JSON.stringify(operation);
    return {
      GITHUB_ACTOR: "maksymshostak",
      OPERATION_JSON: raw,
      OPERATION_SHA: hash(raw),
      CONTINUATION_JSON: JSON.stringify(selected),
    };
  };
  assert.equal(
    reconciliationSelection(selection(), true).operation.version,
    "3.0.4",
  );
  assert.equal(
    reconciliationSelection(
      selection({ version: "4.0.0", operation: "promote" }),
      true,
    ).operation.version,
    "4.0.0",
  );
  const archived = selection({ version: "3.0.3", operation: "promote" });
  assert.equal(reconciliationSelection(archived).operation.version, "3.0.3");
  assert.throws(
    () => reconciliationSelection(archived, true),
    /Historical publication approvals are read-only/u,
  );
});

for (const archived of [false, true])
  test(
    "the pinned rollback verifies original packages " +
      (archived ? "after" : "before") +
      " stable archival",
    {
      skip:
        !(originalNativeArchives && rollbackQualification && rollbackGithub) &&
        "Supply original 3.0.4 rollback inputs",
    },
    async (t) => {
      const published = JSON.parse(readFileSync(rollbackGithub));
      const original = readFileSync(rollbackQualification);
      assert.equal(hash(original), rollbackRelease.qualificationSha256);
      const qualified = JSON.parse(original);
      const root = mkdtempSync(join(tmpdir(), "mq-pinned-rollback-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const directory = join(root, "originals");
      mkdirSync(directory);
      const priorGithubLatest = archived ? 91 : published.id;
      for (const archive of qualified.archives) {
        const filename = archive.filename.replace(/^hadden-industries-/u, "");
        cpSync(
          join(originalNativeArchives, filename),
          join(directory, archive.filename),
        );
      }
      const f = fixture(
        t,
        (operation, labels) => {
          Object.assign(operation, {
            operation: "restore",
            releaseId: published.id,
            targetGithubLatest: published.id,
            priorGithubLatest,
            priorPrerelease: false,
            ...(!archived && { githubNoop: true }),
            noops: releasePackages.filter(
              (name) => name !== operation.scope.npm.at(-1),
            ),
          });
          Object.assign(labels, operation.targets, {
            [releasePackages.at(-1)]: "4.0.0",
          });
          operation.priors = { ...labels };
        },
        undefined,
        { directory, qualified, assets: [] },
      );
      Object.assign(f.release, published);
      f.tags["git/ref/tags/v3.0.4"] = rollbackRelease.tagSha;
      const providerApi = f.provider.api;
      f.provider.api = async (path, deadline) => {
        const value = await providerApi(path, deadline);
        if (path !== "releases/latest") return value;
        if (value.id === published.id) return { ...published };
        return {
          ...value,
          tag_name: value.id === 91 ? "v4.0.0" : "v3.0.3",
          immutable: true,
          draft: false,
          prerelease: false,
        };
      };
      f.provider.security = () =>
        assert.fail(
          "Completed historical approvals and audits do not authorize rollback",
        );
      const observedTag = [];
      f.provider.verifyTag = (reference, _annotation, release) =>
        observedTag.push([reference.object.sha, release.source.head]);
      const acquisition = [];
      await acquireReleaseInputs(join(directory, "acquired"), {
        env: f.env,
        read: async (path) => {
          acquisition.push(path);
          assert.equal(path, "/releases/" + published.id);
          return published;
        },
        gh(args) {
          acquisition.push(args[1]);
          if (args[1] === "download") {
            assert.equal(
              args[args.indexOf("--pattern") + 1],
              "qualification.json",
            );
            writeFileSync(
              join(args[args.indexOf("--dir") + 1], "qualification.json"),
              original,
            );
          } else assert.equal(args[1], "verify-asset");
          return "{}";
        },
      });
      assert.deepEqual(acquisition, [
        "/releases/" + published.id,
        "download",
        "verify-asset",
      ]);
      const publicReads = publicRegistryFixture(f);

      const { assets } = f.release;
      f.release.assets = assets.filter(
        ({ name }) => name !== qualified.archives[0].filename,
      );
      await assert.rejects(
        f.runPhase("admit"),
        /Incomplete release inventory/u,
      );
      assert.deepEqual(f.writes, []);
      assert.deepEqual(publicReads, []);
      f.release.assets = assets;
      const authority = {
        OPERATION_JSON: f.env.OPERATION_JSON,
        OPERATION_SHA: f.env.OPERATION_SHA,
      };
      const pending = structuredClone(f.operation);
      const companion = releasePackages[0];
      const responseBytes = JSON.stringify([
        { packageName: companion, id: "pending-companion", status: "pending" },
      ]);
      pending.stageInventory.packages[companion] = {
        responseBytes,
        sha256: hash(responseBytes),
      };
      f.env.OPERATION_JSON = JSON.stringify(pending);
      f.env.OPERATION_SHA = hash(f.env.OPERATION_JSON);
      await assert.rejects(
        f.runPhase("admit"),
        /Another npm stage can still move/u,
      );
      assert.deepEqual(f.writes, []);
      Object.assign(f.env, authority);
      const falseNoop = {
        ...f.operation,
        noops: [...f.operation.noops, releasePackages.at(-1)],
      };
      f.env.OPERATION_JSON = JSON.stringify(falseNoop);
      f.env.OPERATION_SHA = hash(f.env.OPERATION_JSON);
      await assert.rejects(f.runPhase("admit"), /Rollback no-ops must match/u);
      const unrelated = {
        ...f.operation,
        priorGithubLatest: 92,
        githubNoop: undefined,
      };
      f.env.OPERATION_JSON = JSON.stringify(unrelated);
      f.env.OPERATION_SHA = hash(f.env.OPERATION_JSON);
      f.setLatest(92);
      await assert.rejects(f.runPhase("admit"), /Unexpected GitHub prior/u);
      Object.assign(f.env, authority);
      f.setLatest(priorGithubLatest);
      publicReads.length = 0;

      const accepted = await f.runPhase("admit");
      assert.equal(accepted.archive.inventory.length, 3);
      assert.equal(observedTag.at(-1)[0], rollbackRelease.tagSha);
      assert.equal(observedTag.at(-1)[1], qualified.promotion.releaseCommit);
      assert.equal(publicReads.length, 6);
      f.setLatest(92);
      await assert.rejects(
        f.runPhase("npm", join(root, "github-drift")),
        /GitHub latest changed/u,
      );
      assert.deepEqual(f.writes, []);
      f.setLatest(priorGithubLatest);
      const core = releasePackages.at(-1);
      f.labels[core] = rollbackRelease.version;
      await assert.rejects(
        f.runPhase("npm", join(root, "unattributed")),
        /no authenticated writer or approved no-op/u,
      );
      assert.deepEqual(f.writes, []);
      f.labels[core] = "4.0.0";
      if (!archived) {
        const lost = join(root, "lost-pinned-restore");
        const npm = f.provider.npm;
        f.provider.npm = (args) => {
          npm(args);
          throw new Error("fixture restore response lost");
        };
        try {
          await assert.rejects(
            f.runPhase("npm", lost),
            /restore response lost/u,
          );
        } finally {
          f.provider.npm = npm;
        }
        assert.equal(f.labels[core], rollbackRelease.version);
        const journal = readFileSync(join(lost, "effects.jsonl"));
        const observed = await reconcileReleaseEffect(
          lost,
          join(root, "observe-pinned-restore"),
          {
            env: {
              ...f.env,
              CONTINUATION_JSON: JSON.stringify({
                artifactId: f.env.NPM_RESULT_ID,
                writerRun: f.env.GITHUB_RUN_ID,
                writerAttempt: f.env.GITHUB_RUN_ATTEMPT,
                service: "npm",
                sequence: "1",
                journalSha256: hash(journal),
              }),
            },
            now: () => 0,
            authenticate: async () => {},
            labels: f.provider.labels,
            readQualification: () => original,
            verifyTag: () => {},
            api: (path) => f.provider.api(path.slice(1)),
            gh: f.provider.gh,
          },
        );
        assert.equal(observed.wholeOperationComplete, true);
        assert.equal(observed.effect.outcome, "outcome-unknown");
        assert.equal(
          observed.originalAdmission?.sha256,
          hash(readFileSync(join(f.env.ADMISSION_DIRECTORY, "admission.json"))),
        );
        assert.deepEqual(
          observed.originalAdmission,
          observed.effect.originalAdmission,
        );
        assert.equal(f.writes.length, 1);
        f.writes.length = 0;
        f.labels[core] = "4.0.0";
      }
      await f.runPhase("npm");
      if (archived) await f.runPhase("github");
      else delete f.env.RELEASE_GITHUB_RESULT_ID;
      const completion = await f.runPhase("verify");
      assert.equal(completion.status, "complete");
      assert.deepEqual(completion.lastConfirmed.npm, f.operation.targets);
      assert.equal(completion.lastConfirmed.github.latest.id, published.id);
      const receipt = JSON.parse(
        readFileSync(join(root, "verify", "completion.json")),
      );
      assert.equal(receipt.originalWriters.github === null, !archived);
      assert.deepEqual(
        f.writes
          .filter(({ provider }) => provider === "npm")
          .map(({ args }) => args.slice(0, 4)),
        [["dist-tag", "add", releasePackages.at(-1) + "@3.0.4", "latest"]],
      );
    },
  );

for (const channel of ["pilot", "latest"])
  test(
    `protected one-core ${channel} stage and public readback restore the three original 3.0.4 members`,
    {
      skip:
        missingCorePayload ||
        (!originalNativeArchives &&
          "Supply the three frozen 3.0.4 npm archives"),
    },
    async (t) => {
      const payload = offlineCorePayload(t, {
        channel,
        omitChannel: channel === "latest",
      });
      const { input, qualified, core } = payload;
      const manifestPath = join(input, "release-manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const { run, jobs } = JSON.parse(
        readFileSync(join(input, "candidate-provider.json"), "utf8"),
      );
      const env = {
        GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/heads/main",
        GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/publish.yml@refs/heads/main`,
        GITHUB_ACTOR: "maksymshostak",
        GITHUB_TRIGGERING_ACTOR: "maksymshostak",
        GITHUB_SHA: qualified.source,
        GITHUB_RUN_ID: "12",
        GITHUB_RUN_ATTEMPT: "1",
        CANDIDATE_RUN: "10",
        STAGING_PHASE: "core-only",
        REVIEW_JSON: readFileSync(join(input, "release-review.json"), "utf8"),
        REVIEW_SHA: qualified.evidence["release-review.json"],
      };
      const owner = admitOwnerDispatch(
        env,
        manifest,
        qualified.manifestSha256,
        run,
      );
      assert.equal(
        owner.decision.channel,
        channel === "pilot" ? "pilot" : undefined,
      );
      const root = join(payload.scratch, "artifact-source");
      mkdirSync(join(root, "assets"), { recursive: true });
      for (const path of [
        "package.json",
        "package-lock.json",
        "LICENSE",
        "assets/tool-manifest.json",
        "assets/node-support.json",
      ])
        writeFileSync(
          join(root, path),
          native("git", ["show", `${qualified.source}:${path}`], {
            encoding: null,
          }),
        );
      const context = publicationContext(env);
      const admission = verifyPublication({
        root,
        directory: input,
        manifestSha: qualified.manifestSha256,
        run,
        jobs,
        context,
        currentRef: { ref: env.GITHUB_REF, object: { sha: env.GITHUB_SHA } },
        environment: {
          name: "npm-publication",
          deployment_branch_policy: {
            protected_branches: false,
            custom_branch_policies: true,
          },
        },
        branches: {
          total_count: 1,
          branch_policies: [{ name: "main", type: "branch" }],
        },
      });
      const stage = preparePublicationEnvironment(
        manifest,
        qualified.manifestSha256,
        admission.publicationOrigins,
        context,
      );
      assert.deepEqual(
        Object.keys(stage).filter((key) => key.startsWith("STAGE_")),
        ["STAGE_CORE"],
      );
      assert.equal(stage.STAGE_CORE, "true");
      assert.equal(stage.RELEASE_CHANNEL, channel);
      assert.deepEqual(admission.publicationOrigins, payload.staged.origins);
      assert.deepEqual(
        payload.staged.calls.map((args) => args.slice(0, 3)),
        [["stage", "publish", join(input, core.filename)]],
      );
      assert.ok(payload.staged.calls[0].includes("--tag=" + channel));
      assert.equal(payload.staged.check.status, "verified");
      assert.equal(payload.staged.check.observed.integrity, core.integrity);

      const modern = fixture(
        t,
        (operation, labels) => {
          operation.priors[core.package] = "3.0.4";
          labels[core.package] = "3.0.4";
          if (payload.latest) {
            operation.operation = "direct";
            operation.scope.npm = [];
            operation.priorGithubLatest = payload.latest.before.githubLatest;
            labels[core.package] =
              payload.latest.after.npm[core.package].latest;
          }
        },
        undefined,
        payload,
      );
      const modernReads = publicRegistryFixture(modern);
      await modern.runPhase("admit");
      const validLabels = modern.provider.labels;
      modern.provider.labels = async (...args) => ({
        ...(await validLabels(...args)),
        [core.package]: "9.0.0",
      });
      await assert.rejects(
        modern.runPhase("npm", join(modern.root, "refused-npm")),
        /unexpected|preimage/iu,
      );
      assert.equal(modern.writes.length, 0);
      modern.provider.labels = validLabels;
      await modern.runPhase("npm");
      await modern.runPhase("github");
      const promoted = await modern.runPhase("verify");
      assert.equal(promoted.status, "complete");
      assert.deepEqual(promoted.lastConfirmed.npm, {
        [core.package]: core.version,
      });
      assert.equal(modernReads.length, 2);
      assert.deepEqual(
        modern.writes
          .filter(({ provider }) => provider === "npm")
          .map(({ args }) => args.slice(0, 4)),
        payload.latest
          ? []
          : [["dist-tag", "add", `${core.package}@${core.version}`, "latest"]],
      );
      assert.equal(
        modern.writes.filter(({ provider }) => provider === "github").length,
        1,
      );

      const historical = releaseFixture(t, true, "latest", "3.0.4", {
        archiveDirectory: originalNativeArchives,
        sourceCommit: "01c86425337b8433ec0de5205fff373574ed62ae",
      });
      assert.deepEqual(
        Object.fromEntries(
          historical.qualified.archives.map(({ package: name, integrity }) => [
            name,
            integrity,
          ]),
        ),
        owner.decision.readiness.restore.originalIntegrities,
      );
      const restored = fixture(
        t,
        (operation, labels) => {
          operation.operation = "restore";
          operation.releaseId = operation.targetGithubLatest = 60;
          operation.priorGithubLatest = promoted.lastConfirmed.github.latest.id;
          operation.priorPrerelease = false;
          operation.noops = releasePackages.filter(
            (name) => name !== core.package,
          );
          Object.assign(labels, operation.targets, promoted.lastConfirmed.npm);
          operation.priors = { ...labels };
        },
        undefined,
        historical,
      );
      const historicalReads = publicRegistryFixture(restored);
      await restored.runPhase("admit");
      await restored.runPhase("npm");
      await restored.runPhase("github");
      const completion = await restored.runPhase("verify");
      assert.equal(completion.status, "complete");
      assert.deepEqual(
        completion.lastConfirmed.npm,
        restored.operation.targets,
      );
      assert.equal(completion.lastConfirmed.github.latest.id, 60);
      assert.equal(historicalReads.length, 6);
      assert.deepEqual(
        restored.writes
          .filter(({ provider }) => provider === "npm")
          .map(({ args }) => args.slice(0, 4)),
        [["dist-tag", "add", `${core.package}@3.0.4`, "latest"]],
      );
      assert.equal(
        restored.writes.filter(({ provider }) => provider === "github").length,
        1,
      );
    },
  );

test("read-only reconciliation distinguishes one visible effect from whole-operation completion", async (t) => {
  const f = fixture(t);
  await f.runPhase("admit");
  await f.runPhase("npm");
  const bytes = readFileSync(join(f.env.NPM_DIRECTORY, "effects.jsonl"));
  f.env.CONTINUATION_JSON = JSON.stringify({
    artifactId: "102",
    writerRun: "80",
    writerAttempt: "1",
    service: "npm",
    sequence: "1",
    journalSha256: hash(bytes),
  });
  const before = f.writes.length;
  const result = await reconcileReleaseEffect(
    f.env.NPM_DIRECTORY,
    join(f.root, "reconcile"),
    {
      env: f.env,
      now: () => 0,
      authenticate: async () => {},
      labels: f.provider.labels,
      verifyTag: () => {},
      api: (path) => f.provider.api(path.slice(1)),
      gh: f.provider.gh,
    },
  );
  assert.equal(result.observedState, "target-visible");
  assert.equal(result.wholeOperationComplete, false);
  assert.equal(f.writes.length, before);
});

test("reconciliation shares one lazy signed history under its original deadline", async (t) => {
  const f = fixture(t);
  await f.runPhase("admit");
  await f.runPhase("npm");
  const input = f.env.NPM_DIRECTORY;
  const journal = readFileSync(join(input, "effects.jsonl"));
  f.env.CONTINUATION_JSON = JSON.stringify({
    artifactId: "102",
    writerRun: "80",
    writerAttempt: "1",
    service: "npm",
    sequence: "1",
    journalSha256: hash(journal),
  });
  const selectedRef = "release-history-fixture";
  f.env.HISTORY_CHECKPOINT = JSON.stringify([selectedRef]);
  f.artifacts[102].expired = true;
  f.release.assets = f.release.assets.filter(
    ({ name }) => name !== "qualification.json",
  );
  const { run, jobs } = f.attempts.get(1);
  const entry = {
    artifact: f.artifacts[102],
    run,
    inventory: jobs,
    attempt: 1,
    job: jobs.jobs.find(({ name }) => name === "npm"),
    files: {
      "effects.jsonl": {
        sha256: hash(journal),
        base64: journal.toString("base64"),
      },
    },
  };
  const checkpoints = [
    {
      schemaVersion: 2,
      writers: [entry],
      targetQualifications: [
        {
          archive: { releaseId: f.operation.releaseId },
          qualificationSha256: f.operation.qualificationSha256,
          qualified: f.f.qualified,
        },
      ],
    },
  ];
  let reads = 0;
  const signatureSubjects = [];
  const before = f.writes.length;
  const startingTime = 21_000;
  const proofBytes = readFileSync(
    join(f.root, "archive-inputs", "qualification.json"),
  );
  const observe = (output) =>
    reconcileReleaseEffect(input, join(f.root, output), {
      env: f.env,
      now: () => startingTime,
      labels: f.provider.labels,
      verifyTag: (_ref, _tag, identity) =>
        signatureSubjects.push(identity.source.head),
      api: (path) => f.provider.api(path.slice(1)),
      gh: f.provider.gh,
      readHistory(refs, gh, options) {
        assert.deepEqual(refs, [selectedRef]);
        assert.equal(gh, f.provider.gh);
        assert.equal(options.deadline, startingTime + 300_000);
        reads++;
        return checkpoints;
      },
      readQualification: () => proofBytes,
    });
  assert.equal(
    (await observe("retained-native-effect")).observedState,
    "target-visible",
  );
  assert.equal(
    reads,
    1,
    "The retained artifact and flat archived subject must share the same history",
  );
  f.artifacts[102].expired = false;
  f.release.assets.push({
    name: "qualification.json",
    size: proofBytes.length,
    digest: "sha256:" + hash(proofBytes),
  });
  assert.equal(
    (await observe("live-native-effect")).observedState,
    "target-visible",
  );
  assert.equal(
    reads,
    1,
    "A live artifact and qualification do not need signed-history lookup",
  );
  assert.deepEqual(signatureSubjects, [f.operation.source, f.operation.source]);
  assert.equal(f.writes.length, before);
});

test("real family controller admits once, seals native-first effects, classifies separately and re-verifies with zero writes", async (t) => {
  const f = fixture(t);
  await f.runPhase("admit");
  await f.runPhase("npm");
  assert.deepEqual(
    f.writes.map((write) => write.args[2]),
    releasePackages.map((name) => `${name}@1.0.2`),
  );
  // An acknowledged write may still be visible as its approved prior. The GitHub
  // preamble shares the same convergence loop and deadline as final verification.
  let lag = true;
  const labels = f.provider.labels;
  f.provider.labels = async (...args) => {
    const result = await labels(...args);
    if (lag) {
      lag = false;
      result[releasePackages[0]] = "1.0.1";
    }
    return result;
  };
  await f.runPhase("github");
  assert.equal(
    f.writes.filter((write) => write.provider === "github").length,
    1,
  );
  assert.equal((await f.runPhase("verify")).status, "complete");
  const before = f.writes.length;
  f.env.GITHUB_RUN_ID = "81";
  f.env.WRITER_RUN = "80";
  f.env.WRITER_ATTEMPT = "1";
  assert.equal(
    (await f.runPhase("verify", join(f.root, "verify-again"))).status,
    "complete",
  );
  assert.equal(f.writes.length, before);
  assert.equal(f.checks().securityChecks, 1);
  assert.equal(f.checks().byteChecks, 1);
});

test("acknowledged effects with stale priors wait without a second request and seal their inherited proof", async (t) => {
  const f = fixture(t);
  f.provider.history = async () => ({
    writers: [],
    settled: { ...f.operation.targets },
  });
  await f.runPhase("admit");
  let observations = 0;
  f.provider.labels = async () =>
    ++observations < 3 ? { ...f.operation.priors } : { ...f.operation.targets };
  f.provider.npm = () =>
    assert.fail("An acknowledged effect must never replay");
  await f.runPhase("npm");
  await f.runPhase("github");
  assert.equal((await f.runPhase("verify")).status, "complete");
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].provider, "github");
});

test("fresh-workspace writer reruns cannot reuse pre-failure admission", async (t) => {
  const f = fixture(t);
  await f.runPhase("admit");
  f.env.GITHUB_RUN_ATTEMPT = "2";
  await assert.rejects(
    f.runPhase("npm", join(f.root, "fresh-runner-npm")),
    /Writer reruns/u,
  );
  await assert.rejects(
    f.runPhase("github", join(f.root, "fresh-runner-github")),
    /Writer reruns/u,
  );
  assert.equal(f.writes.length, 0);
});

function promotionIntent(f, attempt) {
  return {
    workflow: "promote-release",
    number: 9,
    attempt,
    controller: f.env.GITHUB_SHA,
    decision: f.env.OPERATION_SHA,
  };
}

function bindPromotionAdmission(f) {
  f.env.GITHUB_RUN_NUMBER = "9";
  const { run } = f.attempts.get(1);
  Object.assign(run, {
    status: "in_progress",
    run_number: 9,
    workflow_id: writerWorkflowIds["promote-release"],
  });
  const history = f.provider.history;
  f.provider.history = async (...args) => ({
    ...(await history(...args)),
    promotionGuard: promotionGuard([run], [promotionIntent(f, 1)], f.env, 1),
  });
}

function promotionRerun(f, service) {
  const attempt = f.attempts.get(1);
  Object.assign(attempt.run, {
    status: "completed",
    run_number: 9,
    workflow_id: writerWorkflowIds["promote-release"],
  });
  const target = attempt.jobs.jobs.find((job) => job.name === service);
  Object.assign(target, { conclusion: "skipped", steps: [] });
  const other = attempt.jobs.jobs.find(
    (job) => job.name === (service === "npm" ? "github" : "npm"),
  );
  Object.assign(
    other,
    service === "npm"
      ? { conclusion: "skipped", steps: [] }
      : {
          runner_id: 19,
          started_at: "2026-11-20T10:00:00Z",
          completed_at: "2026-11-20T10:01:00Z",
          steps: [
            { name: npmStep, status: "completed", conclusion: "success" },
          ],
        },
  );
  const latest = structuredClone(attempt);
  latest.run.run_attempt = 2;
  for (const job of latest.jobs.jobs) {
    job.run_attempt = 2;
    job.id += 100;
  }
  latest.jobs.jobs.find((job) => job.name === service).conclusion = "success";
  f.attempts.set(2, latest);
  Object.assign(f.env, {
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_RUN_NUMBER: "9",
    GITHUB_JOB: service,
  });
  f.intents = [promotionIntent(f, 1), promotionIntent(f, 2)];
  f.otherRuns = [];
  f.provider.authorizeRetry = (role, admission, npmAttempt) =>
    authorizePromotionRetry(role, admission, npmAttempt, f.env, {
      intents: f.intents,
      approvedControllers: new Set([f.env.GITHUB_SHA]),
      command: () => '{"version":"4.0.0"}',
      gh: (args) => {
        const search = new URL("https://fixture.invalid/" + args[1])
          .searchParams;
        const runs = [
          { ...latest.run, status: "in_progress" },
          ...f.otherRuns,
        ].filter((run) =>
          search.has("head_sha")
            ? run.head_sha === search.get("head_sha")
            : run.head_branch === search.get("branch") &&
              run.status === search.get("status"),
        );
        return JSON.stringify([
          { total_count: runs.length, workflow_runs: runs },
        ]);
      },
      api: async (path) => {
        if (path.endsWith("/attempts/2/jobs?per_page=100")) {
          const active = structuredClone(latest.jobs);
          active.jobs.find((job) => job.name === service).status =
            "in_progress";
          return active;
        }
        return f.provider.api(path);
      },
    });
  return target;
}

test("a first npm or GitHub promotion can run after upstream failure with its own authorized attempt", async (t) => {
  for (const service of ["npm", "github"]) {
    const f = fixture(t);
    bindPromotionAdmission(f);
    await f.runPhase("admit");
    if (service === "github") await f.runPhase("npm");
    const prior = promotionRerun(f, service);
    f.artifacts[service === "npm" ? 102 : 103].name = `${service}-operation-2`;
    const before = f.writes.length;
    await f.runPhase(service);
    assert.ok(f.writes.length > before);
    if (service === "github") {
      Object.assign(f.env, {
        WRITER_RUN: "80",
        WRITER_ATTEMPT: "2",
        ADMISSION_ATTEMPT: "1",
        NPM_RESULT_ATTEMPT: "1",
      });
      assert.equal((await f.runPhase("verify")).status, "complete");
    }
    // A prior possible request cannot be retried with a valid new intent.
    Object.assign(prior, {
      conclusion: "failure",
      steps: [
        {
          name:
            service === "npm"
              ? npmStep
              : "Authenticate the sealed npm result before the isolated GitHub effect",
          status: "completed",
          conclusion: "failure",
        },
      ],
    });
    const after = f.writes.length;
    await assert.rejects(
      f.runPhase(service, join(f.root, "replay")),
      /prior possible promotion write/u,
    );
    assert.equal(f.writes.length, after);
  }
});

test("later first writes still require their own signed intent and unchanged release history", async (t) => {
  const f = fixture(t);
  bindPromotionAdmission(f);
  await f.runPhase("admit");
  promotionRerun(f, "npm");
  const intent = f.intents.pop();
  await assert.rejects(
    f.runPhase("npm", join(f.root, "no-intent")),
    /owner-signed intent/u,
  );
  f.intents.push(intent);
  f.otherRuns.push({ ...f.attempts.get(1).run, id: 44, run_number: 8 });
  await assert.rejects(
    f.runPhase("npm", join(f.root, "changed-history")),
    /Release activity changed/u,
  );
  f.otherRuns.length = 0;
  f.intents.push({ ...intent, number: 8 });
  await assert.rejects(
    f.runPhase("npm", join(f.root, "deleted-run-reserved")),
    /Release activity changed/u,
  );
  assert.equal(f.writes.length, 0);
});

test("later promotion admission rejects unavailable, foreign and ambiguous writer history", (t) => {
  const f = fixture(t);
  const writer = promotionRerun(f, "npm");
  const { run, jobs: inventory } = f.attempts.get(1);
  const proof = () => firstPromotionWrite([{ run, inventory }], f.env, "npm");
  assert.throws(() => firstPromotionWrite([], f.env, "npm"));
  assert.throws(() =>
    firstPromotionWrite(
      [
        { run, inventory },
        { run, inventory },
      ],
      f.env,
      "npm",
    ),
  );
  inventory.total_count++;
  assert.throws(proof);
  inventory.total_count--;
  writer.head_sha = "c".repeat(40);
  assert.throws(proof);
  writer.head_sha = run.head_sha;
  writer.steps = [
    { name: npmStep, status: "completed", conclusion: "failure" },
  ];
  assert.throws(proof);
  writer.conclusion = "failure";
  writer.steps = [];
  assert.throws(proof);
  writer.steps = [
    { name: npmStep, status: "completed", conclusion: "skipped" },
  ];
  assert.doesNotThrow(proof);
});

test("interrupted native latest staging restores qualified RC priors through the real family controller without an incomplete candidate archive", async (t) => {
  const staged = interruptedStagingFixture(t),
    rc = "1.0.1-rc.1";
  const f = fixture(
    t,
    (operation, labels) => {
      Object.assign(operation, staged.recovery, {
        operation: "partial",
        label: "latest",
        scope: { npm: staged.scope, github: false },
        targetGithubLatest: operation.priorGithubLatest,
        targetPrerelease: true,
      });
      for (const name of releasePackages)
        labels[name] = staged.scope.includes(name)
          ? staged.manifest.version
          : rc;
      operation.priors = { ...labels };
      operation.targets = Object.fromEntries(
        releasePackages.map((name) => [name, rc]),
      );
      operation.targetQualifications = Object.fromEntries(
        staged.scope.map((name) => [name, operation.qualificationSha256]),
      );
    },
    rc,
  );
  f.provider.history = async (operation) => {
    const original = await authenticateStagingRecovery(
      staged.entry,
      operation,
      staged.provider,
    );
    verifyRecoveryAttribution(operation, [original]);
    return {
      writers: [],
      settled: {},
      stagingReconciliations: [original.observation],
    };
  };
  await f.runPhase("admit");
  await f.runPhase("npm");
  await f.runPhase("github");
  assert.equal((await f.runPhase("verify")).status, "complete");
  assert.deepEqual(
    f.writes.map((write) => write.args[2]),
    staged.scope.map((name) => `${name}@${rc}`),
  );
  const completionBytes = readFileSync(
    join(f.root, "verify", "completion.json"),
  );
  const completed = {
    job: { name: "Read-only release completion", conclusion: "success" },
    files: {
      "completion.json": { base64: completionBytes.toString("base64") },
    },
  };
  const writers = ["npm", "github"].map((name) => {
    const bytes = readFileSync(join(f.root, name, "effects.jsonl")),
      context = JSON.parse(bytes.toString().split("\n")[0]).context;
    return {
      entry: { job: { name } },
      context,
      bytes,
      effects: verifyEffectJournal(bytes, context),
    };
  });
  assert.ok(
    completedStagingRecovery(staged.entry, f.operation.originalJournalSha256, [
      completed,
    ]),
  );
  verifyActiveOperations(
    { operation: "stage", operationId: "next-stage" },
    "new-decision",
    [completed],
    writers,
  );
  assert.throws(
    () =>
      verifyActiveOperations(
        { operation: "stage", operationId: "next-stage" },
        "new-decision",
        [],
        writers,
      ),
    /earlier release operation/u,
  );
  const originalGh = staged.provider.gh;
  staged.provider.gh = (args) =>
    args[1].includes("releases/tags/")
      ? JSON.stringify({ immutable: true, draft: false, prerelease: false })
      : originalGh(args);
  await assert.rejects(
    authenticateStagingRecovery(staged.entry, f.operation, staged.provider),
    /whole-family restore/u,
  );
});

test("foreign handoff and changed immutable inventory stop before GitHub writes", async (t) => {
  const f = fixture(t);
  await f.runPhase("admit");
  await f.runPhase("npm");
  f.artifacts[102].workflow_run.head_repository_id = 99;
  await assert.rejects(f.runPhase("github"));
  assert.equal(f.writes.length, 3);
  f.artifacts[102].workflow_run.head_repository_id = 1;
  f.release.assets[0].id++;
  await assert.rejects(f.runPhase("github"));
  assert.equal(f.writes.length, 3);
});

test("a lost npm acknowledgement records unknown and cannot supply a sealed handoff or blind retry", async (t) => {
  const f = fixture(t);
  await f.runPhase("admit");
  const npm = f.provider.npm;
  f.provider.npm = (args) => {
    npm(args);
    throw new Error("lost acknowledgement");
  };
  await assert.rejects(f.runPhase("npm"), /lost acknowledgement/u);
  assert.equal(f.writes.length, 1);
  assert.match(
    readFileSync(join(f.root, "npm", "effects.jsonl"), "utf8"),
    /outcome-unknown/u,
  );
  await assert.rejects(f.runPhase("npm"));
  await assert.rejects(f.runPhase("github"));
  assert.equal(f.writes.length, 1);
});

test("alignment changes divergent companions only and whole-family restore permits an older target", async (t) => {
  const aligned = fixture(t, (op, labels) => {
    op.operation = "align";
    op.scope = { npm: [releasePackages[0]], github: false };
    op.priorGithubLatest = 70;
    op.priorPrerelease = false;
    labels[releasePackages[1]] = labels[releasePackages[2]] = "1.0.2";
    op.priors = { ...labels };
  });
  await aligned.runPhase("admit");
  await aligned.runPhase("npm");
  await aligned.runPhase("github");
  assert.equal((await aligned.runPhase("verify")).status, "complete");
  assert.equal(aligned.writes.length, 1);
  const restore = fixture(t, (op, labels) => {
    op.operation = "restore";
    for (const name of releasePackages) labels[name] = "2.0.0";
    op.priors = { ...labels };
  });
  await restore.runPhase("admit");
  await restore.runPhase("npm");
  await restore.runPhase("github");
  assert.equal((await restore.runPhase("verify")).status, "complete");
  assert.equal(restore.writes.length, 4);
});

test("forward continuation after a reconciled native effect changes only never-requested labels", async (t) => {
  const f = fixture(t, (op, labels) => {
    op.operation = "continue";
    op.operationId = "forward";
    labels[releasePackages[0]] = op.targets[releasePackages[0]];
    op.priors = { ...labels };
    op.scope.npm = releasePackages.slice(1);
    op.originalWriter = { run: "79", attempt: "1", job: "891" };
    op.originalOperationId = "interrupted";
    op.originalJournalSha256 = hash(Buffer.from("original"));
    op.originalDecisionSha256 = "a".repeat(64);
  });
  const approved = {
    ...f.operation,
    operation: "promote",
    operationId: "interrupted",
    scope: { npm: [...releasePackages], github: true },
    priors: Object.fromEntries(releasePackages.map((name) => [name, "1.0.1"])),
  };
  const raw = Buffer.from(JSON.stringify(approved));
  f.operation.originalDecisionSha256 = hash(raw);
  f.env.OPERATION_JSON = JSON.stringify(f.operation);
  f.env.OPERATION_SHA = hash(Buffer.from(f.env.OPERATION_JSON));
  const original = {
    entry: {
      run: { id: 79 },
      attempt: 1,
      job: { id: 891, name: "npm", conclusion: "failure" },
      files: {
        "operation.json": { sha256: hash(raw), base64: raw.toString("base64") },
      },
    },
    bytes: Buffer.from("original"),
    context: { operationId: "interrupted", decisionSha256: hash(raw) },
    effects: [
      {
        provider: "npm",
        subject: releasePackages[0],
        prior: "1.0.1",
        target: "1.0.2",
        outcome: "acknowledged",
      },
    ],
  };
  f.provider.history = async (op) => {
    verifyRecoveryAttribution(op, [original]);
    return { writers: [], settled: {} };
  };
  await f.runPhase("admit");
  await f.runPhase("npm");
  await f.runPhase("github");
  assert.equal((await f.runPhase("verify")).status, "complete");
  assert.deepEqual(
    f.writes
      .filter((write) => write.provider === "npm")
      .map((write) => write.args[2]),
    releasePackages.slice(1).map((name) => `${name}@1.0.2`),
  );
  assert.throws(
    () =>
      verifyRecoveryAttribution(
        { ...f.operation, scope: { npm: [...releasePackages], github: true } },
        [original],
      ),
    /cannot repeat/u,
  );
});

test("failed fresh security and unauthenticated at-target labels produce zero requests", async (t) => {
  const f = fixture(t);
  f.provider.security = () => {
    throw new Error("audit failed");
  };
  await assert.rejects(f.runPhase("admit"), /audit failed/u);
  assert.equal(f.writes.length, 0);
  const g = fixture(t);
  await g.runPhase("admit");
  g.labels[releasePackages[0]] = "1.0.2";
  await assert.rejects(g.runPhase("npm"), /no authenticated writer/u);
  assert.equal(g.writes.length, 0);
});

test("the controller admits only the scoped immutable primary recovery target", async (t) => {
  const member = releasePackages[0];
  const f = fixture(t, (operation) => {
    operation.operation = "partial";
    operation.scope = { npm: [member], github: false };
    operation.targetGithubLatest = operation.priorGithubLatest;
    operation.targetPrerelease = operation.priorPrerelease;
    operation.targetQualifications = {
      [member]: operation.qualificationSha256,
    };
    operation.originalWriter = { run: "61", attempt: "1", job: "62" };
    operation.originalOperationId = "original";
    operation.originalJournalSha256 = hash("original journal");
    operation.originalDecisionSha256 = hash("original decision");
    for (const name of releasePackages.filter((name) => name !== member))
      operation.targets[name] = operation.priors[name];
  });
  const intended = {
    qualified: f.f.qualified,
    qualificationSha256: f.env.QUALIFICATION_SHA,
  };
  assert(matchesRecoveryTarget(f.operation, member, intended));
  assert.equal(
    matchesRecoveryTarget(f.operation, releasePackages[1], intended),
    false,
  );
  assert.equal(
    matchesRecoveryTarget(f.operation, member, {
      ...intended,
      qualificationSha256: hash("another qualification"),
    }),
    false,
  );
  const authenticated = new Error("primary recovery archive materialized");
  f.provider.history = async (_operation, _index, target) => {
    assert.deepEqual(target, intended);
    throw authenticated;
  };
  const originalId = f.release.id;
  f.release.id++;
  await assert.rejects(
    f.runPhase("admit"),
    /Primary recovery archive ID differs/u,
  );
  f.release.id = originalId;
  await assert.rejects(f.runPhase("admit"), (error) => error === authenticated);
  assert.deepEqual(f.writes, []);
});

test("partial recovery is bound to the original changed labels and cannot roll core back after stable completion", (t) => {
  const f = fixture(t),
    op = {
      ...f.operation,
      operation: "partial",
      scope: { npm: [releasePackages[0]], github: false },
      originalWriter: { run: "80", attempt: "1", job: "901" },
      originalOperationId: "original",
      originalJournalSha256: hash(Buffer.from("journal")),
      originalDecisionSha256: hash(Buffer.from("decision")),
      priorGithubLatest: 60,
      targetGithubLatest: 60,
      targetPrerelease: true,
    };
  const approved = { ...f.operation, operationId: "original" },
    raw = Buffer.from(JSON.stringify(approved));
  op.originalDecisionSha256 = hash(raw);
  op.priors = { ...op.priors, [releasePackages[0]]: "1.0.2" };
  op.targets = { ...op.priors, [releasePackages[0]]: "1.0.1-rc.1" };
  const original = {
    entry: {
      run: { id: 80 },
      attempt: 1,
      job: { id: 901, name: "npm", conclusion: "failure" },
      files: {
        "operation.json": { sha256: hash(raw), base64: raw.toString("base64") },
      },
    },
    bytes: Buffer.from("journal"),
    context: { operationId: "original", decisionSha256: hash(raw) },
    effects: [
      {
        provider: "npm",
        subject: releasePackages[0],
        prior: "1.0.1-rc.1",
        target: "1.0.2",
        outcome: "acknowledged",
      },
    ],
  };
  verifyRecoveryAttribution(op, [original]);
  assert.throws(
    () => verifyRecoveryAttribution({ ...op, label: "pilot" }, [original]),
    /original npm label/u,
  );
  assert.throws(
    () =>
      verifyRecoveryAttribution(
        { ...op, priorGithubLatest: 70, priorPrerelease: false },
        [original],
      ),
    /whole-family restore/u,
  );
  assert.throws(
    () =>
      verifyRecoveryAttribution(
        { ...op, scope: { npm: [releasePackages[2]], github: false } },
        [original],
      ),
    /not attributable/u,
  );
  // Schema admission alone also rejects a narrowed ordinary stable restore.
  const narrowed = {
    ...f.operation,
    operation: "restore",
    scope: { npm: [releasePackages[2]], github: true },
  };
  const bytes = Buffer.from(JSON.stringify(narrowed));
  assert.throws(
    () =>
      readReleaseOperation(
        {
          ...f.env,
          OPERATION_JSON: bytes.toString(),
          OPERATION_SHA: hash(bytes),
        },
        f.f.qualified,
      ),
    /whole family/u,
  );
});

const absentFamily = () =>
  Object.fromEntries(releasePackages.map((name) => [name, null]));

/** An owner-shaped retirement of the stable subject's pilot aliases. */
function retirement(t, change = () => {}) {
  return fixture(t, (operation, labels) => {
    for (const name of releasePackages) labels[name] = operation.version;
    Object.assign(operation, {
      operation: "retire-pilot",
      operationId: "retire-pilot-test",
      label: "pilot",
      priorGithubLatest: 70,
      targetGithubLatest: 70,
      priorPrerelease: false,
      targetPrerelease: false,
      scope: { npm: [...releasePackages], github: false },
      priors: { ...labels },
      targets: absentFamily(),
      targetIntegrities: absentFamily(),
      approvedDeletions: releasePackages.map((name) => ({
        package: name,
        current: operation.version,
        target: null,
      })),
      noops: [],
      guards: {
        latest: Object.fromEntries(
          releasePackages.map((name) => [name, operation.version]),
        ),
      },
      retired: {
        version: operation.version,
        source: operation.source,
        manifestSha256: operation.manifestSha256,
        qualificationSha256: operation.qualificationSha256,
        releaseId: 70,
        prerelease: false,
      },
    });
    change(operation, labels);
  });
}

const removal = (name) => [
  "dist-tag",
  "rm",
  name,
  "pilot",
  "--registry=https://registry.npmjs.org/",
  "--fetch-retries=0",
  "--json",
];

test("pilot retirement removes the three aliases natives first, preserves the stable family and completes without a GitHub writer", async (t) => {
  const f = retirement(t);
  const admission = await f.runPhase("admit");
  assert.equal(admission.retired.qualificationSha256, f.env.QUALIFICATION_SHA);
  assert.equal(f.checks().securityChecks, 1, "Current stable gets fresh audit");
  await f.runPhase("npm");
  assert.deepEqual(
    f.writes.map((write) => write.args),
    releasePackages.map(removal),
  );
  assert.deepEqual(f.labels, absentFamily());
  await assert.rejects(f.runPhase("github"), /GitHub writer/u);
  delete f.env.RELEASE_GITHUB_RESULT_ID;
  assert.equal((await f.runPhase("verify")).status, "complete");
  const completion = JSON.parse(
    readFileSync(join(f.root, "verify", "completion.json")),
  );
  assert.equal(completion.originalWriters.github, null);
  assert.equal(completion.originalWriters.npm.job, "npm");
  assert.equal(f.writes.length, 3, "Completion is read-only");
  assert.ok(f.writes.every((write) => write.provider === "npm"));
  assert.deepEqual(
    f.stable,
    Object.fromEntries(releasePackages.map((name) => [name, "1.0.2"])),
  );
  // A completion cannot borrow a GitHub writer that the operation excludes.
  f.env.RELEASE_GITHUB_RESULT_ID = "103";
  await assert.rejects(
    f.runPhase("verify", join(f.root, "verify-with-github")),
    /GitHub writer/u,
  );
});

test("already absent pilot aliases are explicitly approved read-only no-ops", async (t) => {
  const f = retirement(t, (operation, labels) => {
    labels[releasePackages[2]] = null;
    operation.priors = { ...labels };
    operation.noops = [releasePackages[2]];
    operation.approvedDeletions = operation.approvedDeletions.slice(0, 2);
  });
  await f.runPhase("admit");
  await f.runPhase("npm");
  delete f.env.RELEASE_GITHUB_RESULT_ID;
  assert.equal((await f.runPhase("verify")).status, "complete");
  assert.deepEqual(
    f.writes.map((write) => write.args),
    releasePackages.slice(0, 2).map(removal),
  );
  const none = retirement(t, (operation, labels) => {
    Object.assign(labels, absentFamily());
    operation.priors = absentFamily();
    operation.noops = [...releasePackages];
    operation.approvedDeletions = [];
  });
  await none.runPhase("admit");
  await none.runPhase("npm");
  delete none.env.RELEASE_GITHUB_RESULT_ID;
  assert.equal((await none.runPhase("verify")).status, "complete");
  assert.equal(none.writes.length, 0);
});

test("retirement decisions refuse missing approvals, newer candidates, GitHub scope and unbound subjects", (t) => {
  const f = retirement(t);
  const read = (change) => {
    const operation = structuredClone(f.operation);
    change(operation);
    const bytes = Buffer.from(JSON.stringify(operation));
    return readReleaseOperation(
      {
        ...f.env,
        OPERATION_JSON: bytes.toString(),
        OPERATION_SHA: hash(bytes),
      },
      f.f.qualified,
    );
  };
  read(() => {});
  for (const [reason, change, pattern] of [
    [
      "missing deletion approval",
      (op) => op.approvedDeletions.pop(),
      /deletion/u,
    ],
    [
      "unapproved absent alias",
      (op) => (op.priors[releasePackages[0]] = null),
      /no-op/u,
    ],
    ["no-op for a present alias", (op) => op.noops.push(releasePackages[0])],
    [
      "newer pilot candidate",
      (op) => {
        op.retired.version = "1.1.0-rc.1";
        op.priors[releasePackages[0]] = "1.1.0-rc.1";
        op.approvedDeletions[0].current = "1.1.0-rc.1";
      },
    ],
    ["GitHub mutation scope", (op) => (op.scope.github = true)],
    ["latest label", (op) => (op.label = "latest")],
    [
      "replacement target",
      (op) => {
        op.targets[releasePackages[0]] = "1.0.2";
        op.targetIntegrities[releasePackages[0]] =
          f.f.qualified.archives[0].integrity;
      },
    ],
    [
      "partial package scope",
      (op) => (op.scope.npm = releasePackages.slice(0, 2)),
    ],
    [
      "changed stable latest guard",
      (op) => (op.guards.latest[releasePackages[1]] = "1.0.1"),
    ],
    ["stable is not GitHub latest", (op) => (op.priorGithubLatest = 60)],
    [
      "stable release is a prerelease",
      (op) => (op.priorPrerelease = op.targetPrerelease = true),
    ],
    [
      "identical subject with another qualification",
      (op) => (op.retired.qualificationSha256 = "f".repeat(64)),
    ],
    [
      "identical subject with another release",
      (op) => (op.retired.releaseId = 69),
    ],
  ])
    assert.throws(() => read(change), pattern, reason);
});

test("a newer pilot, changed stable family or GitHub marker stops retirement at the exact changed prefix", async (t) => {
  const newer = retirement(t, (_operation, labels) => {
    labels[releasePackages[1]] = "1.1.0-rc.1";
  });
  await assert.rejects(newer.runPhase("admit"), /Unapproved npm preimage/u);
  assert.equal(newer.writes.length, 0);
  for (const [after, interfere, pattern] of [
    [1, (f) => (f.labels[releasePackages[1]] = "1.1.0-rc.1"), /Unexpected/u],
    [1, (f) => (f.stable[releasePackages[2]] = "1.1.0"), /Stable latest/u],
    [2, (f) => (f.stable[releasePackages[0]] = "1.0.1"), /Stable latest/u],
    [1, (f) => f.setLatest(71), /GitHub latest/u],
  ]) {
    const f = retirement(t);
    await f.runPhase("admit");
    const npm = f.provider.npm;
    f.provider.npm = (args) => {
      const result = npm(args);
      if (f.writes.length === after) interfere(f);
      return result;
    };
    await assert.rejects(f.runPhase("npm"), pattern);
    assert.equal(f.writes.length, after, "No request after the change");
    const journal = readFileSync(join(f.root, "npm", "effects.jsonl"), "utf8");
    assert.equal(journal.match(/"state":"acknowledged"/gu).length, after);
    assert.doesNotMatch(journal, /outcome-unknown/u);
  }
});

test("an unpropagated removal and a duplicate invocation never repeat a retirement request", async (t) => {
  const f = retirement(t);
  await f.runPhase("admit");
  f.provider.npm = (args) => {
    f.writes.push({ provider: "npm", args });
    return "ack";
  };
  await assert.rejects(f.runPhase("npm"), /Completion unconfirmed/u);
  assert.equal(f.writes.length, 1);
  const journal = readFileSync(join(f.root, "npm", "effects.jsonl"), "utf8");
  assert.match(journal, /"state":"acknowledged"/u);
  await assert.rejects(f.runPhase("npm"));
  assert.equal(f.writes.length, 1, "Duplicate invocation sends nothing");
});

test("an older retired pilot needs its signed original qualification and unchanged immutable identity", async (t) => {
  const f = retirement(t, (operation, labels) => {
    for (const name of releasePackages) labels[name] = "1.0.1";
    operation.priors = { ...labels };
    operation.approvedDeletions = releasePackages.map((name) => ({
      package: name,
      current: "1.0.1",
      target: null,
    }));
    operation.retired = {
      version: "1.0.1",
      source: "e".repeat(40),
      manifestSha256: "a".repeat(64),
      qualificationSha256: "b".repeat(64),
      releaseId: 60,
      prerelease: false,
    };
  });
  await assert.rejects(f.runPhase("admit"), /signed original qualification/u);
  const assets = [
    { id: 600, name: "release-manifest.json", size: 1, digest: "x" },
  ];
  f.checkpoints.push({
    targetQualification: {
      qualified: {
        version: "1.0.1",
        source: "e".repeat(40),
        manifestSha256: "a".repeat(64),
      },
      qualificationSha256: "b".repeat(64),
      archive: {
        releaseId: 60,
        immutable: true,
        tagSha: "9".repeat(40),
        assets,
      },
    },
  });
  f.tags["git/ref/tags/v1.0.1"] = "9".repeat(40);
  f.releases[60] = {
    id: 60,
    tag_name: "v1.0.1",
    immutable: true,
    draft: false,
    prerelease: false,
    assets: structuredClone(assets),
  };
  const admission = await f.runPhase("admit", join(f.root, "older"));
  assert.equal(admission.retired.version, "1.0.1");
  assert.equal(admission.retired.tagSha, "9".repeat(40));
  assert.equal(
    f.checks().securityChecks,
    1,
    "Only the stable subject is audited",
  );
  f.tags["git/ref/tags/v1.0.1"] = "8".repeat(40);
  await assert.rejects(
    f.runPhase("admit", join(f.root, "moved-tag")),
    /tag identity/u,
  );
  f.tags["git/ref/tags/v1.0.1"] = "9".repeat(40);
  f.releases[60].assets[0].id++;
  await assert.rejects(f.runPhase("admit", join(f.root, "changed-assets")));
  assert.equal(f.writes.length, 0);
});

test("completion binds the GitHub writer only when the admitted operation produced one", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "completion-inputs-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let invocation = 0;
  const bind = (mode, results, continuation = "") => {
    const files = ["env", "output"].map((name) =>
      join(directory, `${name}-${++invocation}`),
    );
    for (const file of files) writeFileSync(file, "");
    const child = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../scripts/release-controller-inputs.js", import.meta.url),
        ),
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          RELEASE_MODE: mode,
          NATIVE_RESULTS: JSON.stringify(results),
          CONTINUATION_JSON: continuation,
          GITHUB_RUN_ID: "80",
          GITHUB_RUN_ATTEMPT: "4",
          GITHUB_ENV: files[0],
          GITHUB_OUTPUT: files[1],
        },
      },
    );
    return {
      status: child.status,
      env: readFileSync(files[0], "utf8"),
    };
  };
  const results = (writer, github) => ({
    admit: {
      result: "success",
      outputs: {
        "artifact-id": "101",
        "github-writer": writer,
        "producer-attempt": "1",
      },
    },
    npm: {
      result: "success",
      outputs: { "artifact-id": "102", "producer-attempt": "2" },
    },
    github:
      github === "success"
        ? {
            result: "success",
            outputs: { "artifact-id": "103", "producer-attempt": "3" },
          }
        : { result: github, outputs: {} },
  });
  const promoted = bind("execute", results("true", "success"));
  assert.equal(promoted.status, 0);
  assert.match(promoted.env, /^RELEASE_GITHUB_RESULT_ID=103$/mu);
  assert.match(promoted.env, /^ADMISSION_ATTEMPT=1$/mu);
  assert.match(promoted.env, /^NPM_RESULT_ATTEMPT=2$/mu);
  assert.match(promoted.env, /^WRITER_ATTEMPT=3$/mu);
  const retired = bind("execute", results("false", "skipped"));
  assert.equal(retired.status, 0);
  assert.match(retired.env, /^NPM_RESULT_ID=102$/mu);
  assert.doesNotMatch(retired.env, /RELEASE_GITHUB_RESULT_ID/u);
  assert.notEqual(bind("execute", results("true", "skipped")).status, 0);
  assert.notEqual(bind("execute", results("false", "success")).status, 0);
  assert.notEqual(bind("execute", results(undefined, "skipped")).status, 0);
  const verified = bind(
    "verify",
    {},
    JSON.stringify({
      admissionId: "101",
      npmId: "102",
      writerRun: "80",
      writerAttempt: "1",
    }),
  );
  assert.equal(verified.status, 0);
  assert.match(verified.env, /^ADMISSION_ATTEMPT=1$/mu);
  assert.match(verified.env, /^NPM_RESULT_ATTEMPT=1$/mu);
  assert.doesNotMatch(verified.env, /RELEASE_GITHUB_RESULT_ID/u);
});

const npmStep = "Change only approved npm labels, natives first";

/** npm's own `--json` error body for a refused registry request. */
const originalPilotDelete = {
  method: "DELETE",
  status: 401,
  endpoint: pilotTagDeleteEndpoint(releasePackages[1]),
};
const rejectedRequest = (summary) =>
  Object.assign(new Error("npm failed (status=1, signal=null)"), {
    status: 1,
    signal: null,
    stdout: JSON.stringify({
      error: { code: "E401", summary, detail: "" },
    }),
  });

/** Run an interrupted retirement whose Linux removal npm refuses with 401. */
async function rejectedRetirement(
  t,
  summary = `401 Unauthorized - DELETE ${originalPilotDelete.endpoint}`,
) {
  const f = retirement(t);
  await f.runPhase("admit");
  const npm = f.provider.npm;
  f.provider.npm = (args) => {
    if (args[2] !== releasePackages[1]) return npm(args);
    f.writes.push({ provider: "npm", args });
    throw rejectedRequest(summary);
  };
  await assert.rejects(f.runPhase("npm"), /npm failed/u);
  f.provider.npm = npm;
  const journal = readFileSync(join(f.root, "npm", "effects.jsonl"));
  const context = JSON.parse(journal.toString().split("\n")[0]).context;
  const job = {
    id: 901,
    name: "npm",
    run_id: 80,
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
    started_at: "2026-11-14T10:00:00Z",
    completed_at: "2026-11-14T10:02:00Z",
    steps: [
      {
        name: npmStep,
        status: "completed",
        conclusion: "failure",
        started_at: "2026-11-14T10:00:30Z",
        completed_at: "2026-11-14T10:01:30Z",
      },
    ],
  };
  const log = Buffer.from("2026-11-14T10:01:29Z npm error code E401\n");
  let reconciliations = 0;
  const observe = ({
    sequence = "2",
    jobs = { total_count: 1, jobs: [job] },
    journalBytes = journal,
  } = {}) => {
    const input = join(f.root, `reconcile-input-${++reconciliations}`);
    mkdirSync(input);
    writeFileSync(join(input, "effects.jsonl"), journalBytes);
    // A simulated clock lets an unresolved observation reach its deadline.
    let clock = 0;
    return reconcileReleaseEffect(
      input,
      join(f.root, `reconcile-${reconciliations}`),
      {
        env: {
          ...f.env,
          CONTINUATION_JSON: JSON.stringify({
            artifactId: "102",
            writerRun: "80",
            writerAttempt: "1",
            service: "npm",
            sequence,
            journalSha256: hash(journalBytes),
          }),
        },
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        random: () => 0,
        authenticate: async () => ({ jobs }),
        labels: f.provider.labels,
        labelSets: f.provider.labelSets,
        verifyTag: () => {},
        api: (path) => f.provider.api(path.slice(1)),
        gh: f.provider.gh,
        jobLog: async (id) => {
          assert.equal(id, job.id);
          return log;
        },
      },
    );
  };
  return { f, journal, context, job, log, observe };
}

test("a structured native 401 is retained beside an unknown request and observed read-only as one exact rejection", async (t) => {
  const r = await rejectedRetirement(t);
  assert.deepEqual(
    r.f.writes.map((write) => write.args),
    releasePackages.slice(0, 2).map((name) => [...removal(name)]),
  );
  const effects = verifyEffectJournal(r.journal, r.context);
  assert.deepEqual(
    effects.map((effect) => effect.outcome),
    ["acknowledged", "outcome-unknown"],
  );
  assert.deepEqual(effects[1].diagnostic, {
    exitStatus: 1,
    npmErrorCode: "E401",
    refusal: originalPilotDelete,
  });
  const writes = r.f.writes.length;
  const observation = await r.observe();
  assert.equal(r.f.writes.length, writes, "Reconciliation is read-only");
  assert.equal(observation.observedState, "rejected");
  assert.deepEqual(observation.rejection, {
    package: releasePackages[1],
    label: "pilot",
    job: r.job.id,
    step: npmStep,
    stepCompletedAt: r.job.steps[0].completed_at,
    diagnostic: {
      exitStatus: 1,
      npmErrorCode: "E401",
      refusal: originalPilotDelete,
    },
    logSha256: hash(r.log),
    logBytes: r.log.length,
    observedPrior: "1.0.2",
  });
  // A request with no structured refusal stays unknown: never a rejection.
  const acknowledged = await r.observe({ sequence: "1" });
  assert.notEqual(acknowledged.observedState, "rejected");
  for (const [reason, change] of [
    ["successful native step", (job) => (job.steps[0].conclusion = "success")],
    ["incomplete step evidence", (job) => (job.steps = [])],
    ["successful writer job", (job) => (job.conclusion = "success")],
  ]) {
    const job = structuredClone(r.job);
    change(job);
    const observed = await r.observe({ jobs: { total_count: 1, jobs: [job] } });
    assert.notEqual(observed.observedState, "rejected", reason);
  }
  // A later request after the claimed refusal contradicts single-request proof.
  const lines = r.journal.toString().trimEnd().split("\n");
  const intent = JSON.parse(lines[3]);
  const extended = Buffer.from(
    [
      ...lines,
      JSON.stringify({
        ...intent,
        sequence: 3,
        subject: releasePackages[2],
        step: `npm/${releasePackages[2]}`,
      }),
    ].join("\n") + "\n",
  );
  verifyEffectJournal(extended, r.context);
  const second = await r.observe({ journalBytes: extended });
  assert.notEqual(second.observedState, "rejected");
  // An acknowledgement beside the claimed refusal is a malformed journal.
  const conflicting = Buffer.from(
    [
      ...lines,
      JSON.stringify({
        state: "acknowledged",
        sequence: 2,
        intentSha256: JSON.parse(lines[4]).intentSha256,
        resultSha256: "0".repeat(64),
      }),
    ].join("\n") + "\n",
  );
  assert.throws(() => verifyEffectJournal(conflicting, r.context));
});

test("only a fresh decision naming the exact rejection settlement repeats the refused request and completes the remaining scope", async (t) => {
  const r = await rejectedRetirement(t);
  const observation = await r.observe();
  const observationBytes = readFileSync(
    join(r.f.root, "reconcile-1", "provider-observation.json"),
  );
  const producer = {
    run: {
      id: 90,
      path: ".github/workflows/promote-release.yml",
      event: "workflow_dispatch",
      head_branch: "main",
      head_sha: observation.readerController,
    },
    job: {
      id: 990,
      name: "reconcile",
      status: "completed",
      conclusion: "success",
    },
  };
  const settlement = {
    schemaVersion: 1,
    owner: "maksymshostak",
    operationId: r.context.operationId,
    decisionSha256: r.context.decisionSha256,
    journalSha256: hash(r.journal),
    sequence: 2,
    disposition: "rejected",
    rationale: "npm refused the Linux removal with HTTP 401 before applying it",
    providerEvidence: [
      {
        url: `${"https://github.com/"}${repository}/actions/runs/90/job/990`,
        sha256: hash(observationBytes),
      },
    ],
    rejection: {
      package: releasePackages[1],
      label: "pilot",
      source: r.context.source,
      controller: r.context.controller,
      run: r.context.run,
      attempt: r.context.attempt,
      job: r.job.id,
      step: npmStep,
      stepCompletedAt: r.job.steps[0].completed_at,
      logSha256: hash(r.log),
      npmErrorCode: "E401",
      refusal: originalPilotDelete,
    },
  };
  const effect = verifyEffectSettlement(settlement, r.journal, r.context);
  verifySettlementObservation(
    settlement,
    effect,
    r.context,
    observation,
    producer,
  );
  for (const [reason, change] of [
    ["source", (value) => (value.rejection.source = "f".repeat(40))],
    ["endpoint label", (value) => (value.rejection.label = "latest")],
    [
      "wrong endpoint proof",
      (value) =>
        (value.rejection.refusal = {
          ...originalPilotDelete,
          endpoint: pilotTagDeleteEndpoint(releasePackages[0]),
        }),
    ],
    ["package", (value) => (value.rejection.package = releasePackages[2])],
    [
      "step time",
      (value) => (value.rejection.stepCompletedAt = "2026-11-14T10:01:31Z"),
    ],
    ["log digest", (value) => (value.rejection.logSha256 = "0".repeat(64))],
    ["journal digest", (value) => (value.journalSha256 = "0".repeat(64))],
    ["original operation", (value) => (value.operationId = "other")],
    ["original decision", (value) => (value.decisionSha256 = "0".repeat(64))],
    ["applied disposition", (value) => (value.disposition = "applied")],
  ]) {
    const changed = structuredClone(settlement);
    change(changed);
    assert.throws(
      () => {
        const selected = verifyEffectSettlement(changed, r.journal, r.context);
        verifySettlementObservation(
          changed,
          selected,
          r.context,
          observation,
          producer,
        );
      },
      undefined,
      reason,
    );
  }
  const originalDecision = Buffer.from(r.f.env.OPERATION_JSON);
  const effects = verifyEffectJournal(r.journal, r.context);
  effects[1].outcome = "settled-rejected";
  const original = {
    entry: {
      run: { id: 79 },
      attempt: 1,
      job: { id: 891, name: "npm", conclusion: "failure" },
      files: {
        "operation.json": {
          sha256: hash(originalDecision),
          base64: originalDecision.toString("base64"),
        },
      },
    },
    bytes: r.journal,
    context: r.context,
    effects,
  };
  const fresh = (change = () => {}) => {
    const operation = structuredClone(r.f.operation);
    Object.assign(operation, {
      operationId: "retire-pilot-resumed",
      priors: { ...r.f.labels },
      noops: [releasePackages[0]],
      approvedDeletions: releasePackages.slice(1).map((name) => ({
        package: name,
        current: "1.0.2",
        target: null,
      })),
      originalOperationId: r.context.operationId,
      originalDecisionSha256: hash(originalDecision),
      originalJournalSha256: hash(r.journal),
      originalWriter: { run: "79", attempt: "1", job: "891" },
      settlements: [settlement],
    });
    change(operation);
    return operation;
  };
  const decide = (operation) => {
    const raw = JSON.stringify(operation);
    Object.assign(r.f.env, {
      OPERATION_JSON: raw,
      OPERATION_SHA: hash(Buffer.from(raw)),
      ADMISSION_DIRECTORY: join(r.f.root, `admission-${operation.operationId}`),
      NPM_DIRECTORY: join(r.f.root, `npm-${operation.operationId}`),
    });
    return operation;
  };
  r.f.provider.history = async (operation) => {
    verifyRecoveryAttribution(operation, [original]);
    return { writers: [], settled: {} };
  };
  assert.throws(
    () =>
      verifyRecoveryAttribution(
        fresh((operation) => delete operation.settlements),
        [original],
      ),
    /settlement/u,
  );
  // An acknowledged removal is never requested again.
  const repeated = fresh((operation) => {
    operation.priors[releasePackages[0]] = "1.0.2";
    operation.noops = [];
    operation.approvedDeletions.unshift({
      package: releasePackages[0],
      current: "1.0.2",
      target: null,
    });
  });
  assert.throws(
    () => verifyRecoveryAttribution(repeated, [original]),
    /repeat/u,
  );
  const resumed = decide(fresh());
  await r.f.runPhase("admit", r.f.env.ADMISSION_DIRECTORY);
  await r.f.runPhase("npm", r.f.env.NPM_DIRECTORY);
  delete r.f.env.RELEASE_GITHUB_RESULT_ID;
  assert.equal(
    (await r.f.runPhase("verify", join(r.f.root, "verify-resumed"))).status,
    "complete",
  );
  assert.deepEqual(
    r.f.writes.slice(2).map((write) => write.args),
    releasePackages.slice(1).map(removal),
  );
  assert.deepEqual(r.f.labels, absentFamily());
  const authenticatedOriginal = [{ ...original, effects }];
  verifyActiveOperations(
    resumed,
    r.f.env.OPERATION_SHA,
    [],
    authenticatedOriginal,
  );
  assert.throws(
    () =>
      verifyActiveOperations(
        { operationId: "unrelated", operation: "promote" },
        "unrelated-sha",
        [],
        authenticatedOriginal,
      ),
    /earlier release operation/u,
  );
});

test("one admission authenticates the selected signed history once for the retired subject and prior effects", async () => {
  let authentications = 0;
  const signed = [{ writers: [] }],
    deadlines = [];
  const provider = nativeReleaseProvider(
    {
      HISTORY_CHECKPOINT: JSON.stringify(["release-history-fixture"]),
      GH_TOKEN: "fixture",
    },
    {
      readHistory: (refs, _gh, { deadline }) => {
        assert.deepEqual(refs, ["release-history-fixture"]);
        authentications++;
        deadlines.push(deadline);
        return signed;
      },
      admitHistory: async (_operation, options) => options,
    },
  );
  const qualified = {
    version: "1.0.2",
    source: "a".repeat(40),
    manifestSha256: "b".repeat(64),
  };
  const operation = {
    retired: {
      ...qualified,
      qualificationSha256: "c".repeat(64),
      releaseId: 70,
      prerelease: false,
    },
  };
  const admissionDeadline = Date.now() + 900000;
  await provider.retired(
    operation,
    { qualified, qualificationSha256: "c".repeat(64), tagSha: "d".repeat(40) },
    admissionDeadline,
  );
  const options = await provider.history(operation, "[]", {});
  assert.equal(authentications, 1, "Cold admission reads signed history once");
  assert.equal(options.checkpoints, signed);
  assert.deepEqual(deadlines, [admissionDeadline]);
  // A later writer authentication in the same process reuses the same bytes.
  provider.checkpoints(Date.now() + 1000);
  assert.equal(authentications, 1);
});

test("a stable v4 core retires the actual three-member v3 pilot while preserving every default", async (t) => {
  if (missingCorePayload) return t.skip(missingCorePayload);
  const prior = "3.0.4";
  const companion = releasePackages[0];
  const retainedDefault = "3.0.4-rc.1";
  const evidence = {
    version: prior,
    source: "b".repeat(40),
    manifestSha256: hash("native pilot manifest"),
    qualificationSha256: hash("native pilot qualification"),
    releaseId: 60,
    prerelease: true,
  };
  const f = fixture(
    t,
    (op, labels) => {
      Object.assign(
        labels,
        Object.fromEntries(releasePackages.map((name) => [name, prior])),
      );
      Object.assign(op, {
        operation: "retire-pilot",
        operationId: "retire-historical-pilot-with-stable-core",
        label: "pilot",
        priors: { ...labels },
        targets: absentFamily(),
        targetIntegrities: absentFamily(),
        retired: evidence,
        stageInventory: stageInventory(),
        scope: { npm: [...releasePackages], github: false },
        priorGithubLatest: 70,
        targetGithubLatest: 70,
        priorPrerelease: false,
        targetPrerelease: false,
        approvedDeletions: releasePackages.map((name) => ({
          package: name,
          current: prior,
          target: null,
        })),
        guards: {
          latest: Object.fromEntries(
            releasePackages.map((name) => [
              name,
              name === releasePackages.at(-1)
                ? "4.0.0"
                : name === companion
                  ? retainedDefault
                  : prior,
            ]),
          ),
        },
      });
    },
    "4.0.0",
    offlineCorePayload(t),
  );
  Object.assign(f.stable, f.operation.guards.latest);
  const old = {
    id: 60,
    tag_name: "v3.0.4",
    draft: false,
    immutable: true,
    prerelease: true,
    assets: [
      {
        id: 520,
        name: "release-manifest.json",
        size: 12,
        digest: "sha256:" + evidence.manifestSha256,
      },
    ],
  };
  const tagSha = "2".repeat(40);
  f.releases[60] = old;
  f.tags["git/ref/tags/v3.0.4"] = tagSha;
  f.checkpoints.push({
    schemaVersion: 2,
    targetQualifications: [
      {
        qualified: {
          version: prior,
          source: evidence.source,
          manifestSha256: evidence.manifestSha256,
        },
        qualificationSha256: evidence.qualificationSha256,
        archive: { releaseId: 60, immutable: true, tagSha, assets: old.assets },
      },
    ],
  });
  const weaker = {
    ...f.operation,
    scope: { npm: [releasePackages.at(-1)], github: false },
  };
  const weakBytes = Buffer.from(JSON.stringify(weaker));
  assert.throws(
    () =>
      readReleaseOperation(
        {
          ...f.env,
          OPERATION_JSON: weakBytes.toString(),
          OPERATION_SHA: hash(weakBytes),
        },
        f.f.qualified,
      ),
    /whole pilot family/u,
  );
  const admission = await f.runPhase("admit");
  assert.equal(admission.retired.tagSha, tagSha);
  f.stable[companion] = prior;
  await assert.rejects(
    f.runPhase("npm", join(f.root, "changed-companion-default")),
    /Stable latest family changed/u,
  );
  assert.deepEqual(f.writes, []);
  f.stable[companion] = retainedDefault;
  await f.runPhase("npm");
  assert.deepEqual(
    f.writes.map(({ args }) => args),
    releasePackages.map(removal),
  );
  assert.deepEqual(f.stable, f.operation.guards.latest);
  delete f.env.RELEASE_GITHUB_RESULT_ID;
  assert.equal((await f.runPhase("verify")).status, "complete");
  assert.equal(f.writes.length, 3);
});

test("reconciliation binds a reused artifact to its archived landed source", async (t) => {
  if (missingCorePayload) return t.skip(missingCorePayload);
  const payload = offlineCorePayload(t);
  const build = payload.qualified.source;
  const landed = "b".repeat(40);
  assert.notEqual(build, landed);
  const f = fixture(t, () => {}, "4.0.0", payload);
  // Construct the exact original bytes that the verified archive names.
  const qualification = {
    ...payload.qualified,
    promotion: {
      schemaVersion: 1,
      buildCommit: build,
      releaseCommit: landed,
      tree: "c".repeat(40),
      buildManifestSha256: hash("producer manifest"),
      proofSha256: hash("reuse proof"),
      parents: ["e".repeat(40), "f".repeat(40)],
      run: 8,
      attempt: 1,
      pullRequest: 3,
    },
  };
  const qualified = Buffer.from(JSON.stringify(qualification, null, 2) + "\n");
  f.operation.qualificationSha256 = hash(qualified);
  f.env.OPERATION_JSON = JSON.stringify(f.operation);
  f.env.OPERATION_SHA = hash(Buffer.from(f.env.OPERATION_JSON));
  // Publish one original local fixture acknowledgement without performing an npm request.
  const context = {
    repository,
    version: f.operation.version,
    controller: f.operation.controller,
    source: build,
    workflow: ".github/workflows/promote-release.yml",
    run: "80",
    attempt: "1",
    job: "npm",
    operationId: f.operation.operationId,
    manifestSha256: f.operation.manifestSha256,
    decisionSha256: f.env.OPERATION_SHA,
  };
  const writer = createEffectJournal(
    join(f.root, "reused-original-effect"),
    context,
  );
  const [name] = Object.keys(f.operation.targets);
  writer.write(
    {
      provider: "npm",
      subject: name,
      operation: "set-label",
      step: "npm/" + name,
      prior: f.operation.priors[name],
      target: f.operation.targets[name],
      integrity: f.operation.targetIntegrities[name],
    },
    () => "fixture acknowledgement",
  );
  const journal = readFileSync(
    join(f.root, "reused-original-effect", "effects.jsonl"),
  );
  f.env.CONTINUATION_JSON = JSON.stringify({
    artifactId: "102",
    writerRun: "80",
    writerAttempt: "1",
    service: "npm",
    sequence: "1",
    journalSha256: hash(journal),
  });
  Object.assign(f.labels, f.operation.targets);
  f.release.assets = f.release.assets.filter(
    ({ name }) => name !== "qualification.json",
  );
  f.release.assets.push({
    id: 153,
    name: "qualification.json",
    size: qualified.length,
    digest: "sha256:" + hash(qualified),
  });
  const origins = [];
  const reconcile = (readQualification, suffix) =>
    reconcileReleaseEffect(
      join(f.root, "reused-original-effect"),
      join(f.root, "reused-observed-" + suffix),
      {
        env: f.env,
        now: () => 0,
        authenticate: async () => {},
        labels: f.provider.labels,
        api: (path) => f.provider.api(path.slice(1)),
        gh: f.provider.gh,
        readQualification,
        verifyTag: (_ref, _tag, identity) => origins.push(identity.source.head),
      },
    );
  assert.equal(
    (await reconcile(() => qualified, "valid")).observedState,
    "target-visible",
  );
  assert.deepEqual(origins, [landed]);
  const substituted = Buffer.from(qualified);
  substituted[substituted.length - 2] ^= 1;
  await assert.rejects(
    reconcile(() => substituted, "substitute"),
    /owner-approved bytes/u,
  );
  assert.equal(f.writes.length, 0);
});
