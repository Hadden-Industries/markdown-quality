// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { nodeSupport } from "../scripts/node-matrix.js";
import { nodeMatrixFixture, nextPatchVersion } from "./node-matrix-fixture.js";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  copyFileSync,
  existsSync,
  cpSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  hash,
  repository,
  verifyBundle,
  verifyInventory,
  verifyQualification,
  compactReleaseBundle,
} from "../scripts/release-assets.js";
import { prepareGithubRelease } from "../scripts/prepare-github-release.js";
import { native } from "../scripts/commands.js";
import {
  deliverRelease,
  gitSource,
  verifyPublicRegistryArchives,
} from "../scripts/github-release.js";
import { readArchiveFamily } from "../scripts/release-archive-state.js";
import {
  missingCorePayload,
  offlineCorePayload,
} from "./release-payload-fixture.js";
import { bindStagingReconciliation } from "../scripts/release-staging-evidence.js";
import { pythonTarget } from "../scripts/python-target.js";
import { repositoryPython } from "../scripts/python-target.js";
import { verifyTagMetadata } from "../scripts/verify-release-tag.js";
import { acquireIndexedRelease } from "../scripts/release-archive-reader.js";
import { verifyArchiveCompletion } from "../scripts/verify-archive-completion.js";
import { admitPriorReleaseEffects } from "../scripts/release-history.js";
import { prepareReleaseHistory } from "../scripts/prepare-release-history.js";
import { decodeHistoryCheckpoint } from "../scripts/release-history-format.js";
import { acquireReleaseInputs } from "../scripts/acquire-release-inputs.js";
import { writerWorkflowIds } from "../scripts/release-writer-inventory.js";

const cwd = fileURLToPath(new URL("../", import.meta.url));
import { releaseFixture as fixture } from "./release-fixture.js";

test(
  "completed history re-export preserves signed qualification when only the archive input remains live",
  { skip: missingCorePayload },
  async (t) => {
    const f = offlineCorePayload(t, { channel: "latest" });
    const input = join(f.scratch, "archive-inputs");
    cpSync(f.directory, join(input, "bundle"), { recursive: true });
    const bytes = readFileSync(join(f.directory, "qualification.json"));
    writeFileSync(join(input, "qualification.json"), bytes);
    const { qualified } = f;
    const tag = `v${qualified.version}`;
    let tagSha = "d".repeat(40);
    const release = {
      id: 20,
      tag_name: tag,
      immutable: true,
      draft: false,
      prerelease: false,
      assets: f.assets.map(({ name, size, sha256 }, index) => ({
        id: 700 + index,
        name,
        size,
        digest: `sha256:${sha256}`,
        state: "uploaded",
      })),
    };
    const archival = {
      run: {
        id: 13,
        run_number: 14,
        run_attempt: 2,
        path: ".github/workflows/github-release.yml",
        workflow_id: writerWorkflowIds["github-release"],
        repository: { id: 42, full_name: repository },
        head_repository: { id: 42, full_name: repository },
        event: "workflow_dispatch",
        head_branch: "main",
        head_sha: qualified.source,
      },
      attempt: 2,
      artifact: { id: 104 },
    };
    const target = {
      qualificationSha256: hash(bytes),
      qualificationBase64: bytes.toString("base64"),
      qualified,
      archival,
      archive: {
        releaseId: release.id,
        tagSha,
        immutable: true,
        prerelease: false,
        latestId: release.id,
        assets: structuredClone(release.assets),
      },
      providers: [{ artifacts: [{ id: 500 }] }, { artifacts: [{ id: 501 }] }],
      files: {},
    };
    const writerJob = { id: 81, name: "archive" };
    const writerInventory = { total_count: 1, jobs: [writerJob] };
    const freshWriter = {
      run: archival.run,
      attempt: 2,
      job: writerJob,
      inventory: writerInventory,
      artifact: { id: 820 },
      files: {},
    };
    const writerAttempt = { run: archival.run, inventory: writerInventory };
    const consumed = {
      ...archival.run,
      id: 12,
      head_branch: "topic",
      status: "completed",
      conclusion: "skipped",
    };
    const checkpoints = [
      { targetQualification: target, writers: [] },
      {
        schemaVersion: 2,
        targetQualifications: [],
        writers: [freshWriter],
        writerAttempts: [writerAttempt],
        nonWriterRuns: [consumed],
      },
    ];
    const endpoints = [];
    const options = {
      env: {
        ARCHIVE_RUN: "13",
        ARCHIVE_ATTEMPT: "2",
        QUALIFICATION_SHA: target.qualificationSha256,
      },
      verifyTag: verifyTagMetadata,
      acquisition: { archivalInput: archival, checkpoints },
      history: (request) => {
        assert.deepEqual(request.checkpoints, checkpoints);
        return {
          writers: [freshWriter],
          writerAttempts: [writerAttempt],
          nonWriterRuns: [consumed],
          missing: [],
        };
      },
      gh(args) {
        if (args[0] === "release") {
          if (args[1] === "download") {
            const name = args[args.indexOf("--pattern") + 1];
            const destination = args[args.indexOf("--dir") + 1];
            copyFileSync(join(f.directory, name), join(destination, name));
          } else assert.ok(["verify", "verify-asset"].includes(args[1]));
          return "{}";
        }
        const path = args[1].slice(`repos/${repository}/`.length);
        endpoints.push(path);
        if (path === `git/ref/tags/${tag}`)
          return JSON.stringify({
            ref: `refs/tags/${tag}`,
            object: { type: "tag", sha: tagSha },
          });
        if (path === `git/tags/${tagSha}`)
          return JSON.stringify({
            sha: tagSha,
            tag,
            object: { type: "commit", sha: qualified.source },
            verification: { verified: true, reason: "valid" },
          });
        if (
          [`releases/tags/${tag}`, "releases/latest", "releases/20"].includes(
            path,
          )
        )
          return JSON.stringify(release);
        throw Object.assign(
          new Error(`Original Actions record expired: ${path}`),
          {
            httpStatus: 410,
          },
        );
      },
    };
    const refusedOutput = join(f.scratch, "current-history");
    await assert.rejects(
      prepareReleaseHistory(input, refusedOutput, {
        ...options,
        gh: () => assert.fail("Must stop before reading GitHub"),
        history: () => assert.fail("Must stop before collecting writers"),
      }),
      /Hosted export requires the current release qualification/u,
    );
    assert.equal(existsSync(refusedOutput), false);

    // Keep the reader unchanged. Its release authority comes from the frozen
    // package source, independently of the qualification being replayed.
    const manifest = JSON.parse(
      readFileSync(
        join(
          process.env.MARKDOWN_QUALITY_PAYLOAD_FIXTURE_ARCHIVES,
          "release-manifest.json",
        ),
      ),
    );
    const source = manifest.source.head;
    assert.match(source, /^[a-f0-9]{40}$/u);
    assert.equal(qualified.source, source);
    const packageBytes = native("git", ["show", `${source}:package.json`], {
      cwd,
      encoding: null,
    });
    assert.equal(hash(packageBytes), manifest.sourcePackageDigest);
    const { version } = JSON.parse(packageBytes);
    assert.match(version, /^4\./u);
    assert.equal(version, manifest.version);
    assert.equal(qualified.version, version);
    const reader = join(f.scratch, "historical-reader");
    mkdirSync(reader);
    writeFileSync(join(reader, "package.json"), packageBytes);
    for (const name of [
      "src",
      "package-lock.json",
      ".python-version",
      "assets/node-support.json",
      "assets/tool-manifest.json",
      "test/fixtures/performance-oracles.json",
      "test/fixtures/performance-workloads.json",
      "schemas/execution.schema.json",
      "schemas/configuration.schema.json",
      "schemas/effective-configuration.schema.json",
    ])
      cpSync(join(cwd, name), join(reader, name), { recursive: true });
    const scripts = join(reader, "scripts");
    mkdirSync(scripts);
    for (const entry of readdirSync(join(cwd, "scripts"), {
      withFileTypes: true,
    }))
      if (entry.isFile() && /\.(?:js|json|py)$/u.test(entry.name))
        copyFileSync(
          join(cwd, "scripts", entry.name),
          join(scripts, entry.name),
        );
    const python = repositoryPython(cwd);
    if (!process.env.VIRTUAL_ENV)
      symlinkSync(
        dirname(dirname(python)),
        join(reader, ".venv"),
        process.platform === "win32" ? "junction" : "dir",
      );
    const { repositoryPython: readerPython } = await import(
      pathToFileURL(join(scripts, "python-target.js")).href
    );
    assert.equal(realpathSync(readerPython()), realpathSync(python));
    const { prepareReleaseHistory: exportHistoricalRelease } = await import(
      pathToFileURL(join(scripts, "prepare-release-history.js")).href
    );
    const output = join(f.scratch, "repeat-history");
    const result = await exportHistoricalRelease(input, output, options);
    assert.equal(result.complete, true);
    assert.equal(
      result.recoveryAfterExpiry,
      "verified-from-existing-signed-checkpoint",
    );
    const history = decodeHistoryCheckpoint(
      readFileSync(join(output, "release-history.json")),
    );
    assert.deepEqual(history.targetQualification, target);
    assert.deepEqual(history.writers, [freshWriter]);
    assert.ok(!endpoints.some((path) => path.startsWith("actions/")));

    const observed = options.history({ checkpoints });
    const earlierConsumed = {
      schemaVersion: 2,
      targetQualifications: [],
      writers: [],
      nonWriterRuns: [{ ...consumed, run_attempt: consumed.run_attempt - 1 }],
    };
    for (const [label, refs] of [
      ["older-consumed-first", [earlierConsumed, ...checkpoints]],
      ["older-consumed-last", [...checkpoints, earlierConsumed]],
    ]) {
      await t.test(label, async () => {
        const summary = await exportHistoricalRelease(
          input,
          join(f.scratch, label),
          {
            ...options,
            acquisition: { archivalInput: archival, checkpoints: refs },
            history: () => observed,
          },
        );
        assert.equal(
          summary.recoveryAfterExpiry,
          "verified-from-existing-signed-checkpoint",
        );
      });
    }
    await t.test("contradictory-consumed-attempt", async () => {
      const conflicting = {
        ...earlierConsumed,
        nonWriterRuns: [{ ...consumed, conclusion: "failure" }],
      };
      const refused = join(f.scratch, "contradictory-consumed-attempt");
      await assert.rejects(
        exportHistoricalRelease(input, refused, {
          ...options,
          acquisition: {
            archivalInput: archival,
            checkpoints: [conflicting, ...checkpoints],
          },
          history: () => observed,
        }),
        /Conflicting non-writer run outcomes/u,
      );
      assert.equal(existsSync(refused), false);
    });
    const liveWriter = { ...freshWriter, job: { id: 82, name: "archive" } };
    const absent = [{ reason: "missing-original-writer-artifact" }];
    for (const [label, original] of [
      ["live-writer", { ...observed, writers: [freshWriter, liveWriter] }],
      [
        "live-attempt-inventory",
        {
          ...observed,
          writerAttempts: [
            writerAttempt,
            { ...writerAttempt, run: { ...archival.run, run_attempt: 1 } },
          ],
        },
      ],
      [
        "live-consumed-reservation",
        { ...observed, nonWriterRuns: [consumed, { ...consumed, id: 11 }] },
      ],
      ["incomplete-writer-history", { ...observed, missing: absent }],
    ]) {
      await t.test(label, async () => {
        const summary = await exportHistoricalRelease(
          input,
          join(f.scratch, label),
          { ...options, history: () => original },
        );
        assert.equal(summary.complete, original.missing.length === 0);
        assert.equal(summary.immediateArchiveVerified, true);
        assert.equal(
          summary.recoveryAfterExpiry,
          "unproven-until-owner-signs-a-complete-checkpoint",
        );
      });
    }

    // The same subject can outlive the entire archival Actions attempt.
    const restoredInput = join(f.scratch, "restored-archive-inputs");
    release.assets.reverse();
    const acquisition = await acquireReleaseInputs(restoredInput, {
      ...options,
      readCheckpoints: () => checkpoints,
      read: async (path) => {
        assert.equal(path, "/actions/runs/13/attempts/2");
        throw Object.assign(new Error("Original archive attempt unavailable"), {
          httpStatus: 404,
        });
      },
    });
    assert.equal(
      acquisition.source,
      "signed-original-history-and-qualification",
    );
    const restoredOutput = join(f.scratch, "restored-history");
    assert.equal(
      (
        await exportHistoricalRelease(restoredInput, restoredOutput, {
          ...options,
          acquisition,
        })
      ).complete,
      true,
    );
    assert.deepEqual(
      decodeHistoryCheckpoint(
        readFileSync(join(restoredOutput, "release-history.json")),
      ).targetQualification,
      target,
    );

    const rejected = join(f.scratch, "unverified-history");
    release.immutable = false;
    await assert.rejects(exportHistoricalRelease(input, rejected, options));
    release.immutable = true;
    tagSha = "e".repeat(40);
    await assert.rejects(
      exportHistoricalRelease(input, rejected, options),
      /Original immutable target changed/u,
    );
    tagSha = target.archive.tagSha;
    release.assets[0].id++;
    await assert.rejects(
      exportHistoricalRelease(input, rejected, options),
      /Original immutable assets changed/u,
    );
    assert.equal(existsSync(rejected), false);
  },
);

test("indexed archive conserves every logical byte including empty stderr and rejects a substituted member index", (t) => {
  const f = fixture(t);
  const emptyLog = "performance-ubuntu-24.04-owlapi-compact.driver.stderr.txt";
  writeFileSync(join(f.input, emptyLog), Buffer.alloc(0));
  f.qualified.evidence[emptyLog] = hash(Buffer.alloc(0));
  const flat = `${f.directory}-with-empty`;
  prepareGithubRelease(f.qualified, f.input, flat, cwd);
  const output = `${f.directory}-compact`;
  const source = gitSource(f.qualified, cwd);
  const assets = compactReleaseBundle(f.qualified, flat, output, source);
  assert.ok(assets.length < f.assets.length);
  assert.ok(assets.some((asset) => asset.name === "release-evidence.zip"));
  assert.deepEqual(verifyBundle(f.qualified, output, source), assets);
  t.diagnostic(
    JSON.stringify({
      flatAssets: f.assets.length,
      indexedAssets: assets.length,
      flatBytes: f.assets.reduce((sum, asset) => sum + asset.size, 0),
      indexedBytes: assets.reduce((sum, asset) => sum + asset.size, 0),
    }),
  );
  const path = join(output, "release-evidence-manifest.json");
  const index = JSON.parse(readFileSync(path));
  const original = JSON.parse(
    readFileSync(join(flat, "release-evidence-manifest.json")),
  );
  assert.deepEqual(index.payloads, original.payloads);
  assert.equal(
    index.evidence.members.find((member) => member.name === emptyLog).size,
    0,
  );
  const member = index.evidence.members[0];
  member.sha256 = "0".repeat(64);
  writeFileSync(path, JSON.stringify(index));
  assert.throws(() => verifyBundle(f.qualified, output, source));
});

test("indexed reader rejects valid outer ZIPs containing extra, missing, duplicate, linked or traversing members", (t) => {
  const f = fixture(t),
    source = gitSource(f.qualified, cwd),
    packed = `${f.directory}-indexed`;
  compactReleaseBundle(f.qualified, f.directory, packed, source);
  for (const kind of [
    "extra",
    "missing",
    "duplicate",
    "linked",
    "traversal",
    "oversized",
  ]) {
    const directory = `${packed}-${kind}`;
    cpSync(packed, directory, { recursive: true });
    const indexPath = join(directory, "release-evidence-manifest.json"),
      index = JSON.parse(readFileSync(indexPath));
    const zipPath = join(directory, "release-evidence.zip");
    if (kind === "oversized")
      index.evidence.members[0].size = 512 * 1024 * 1024 + 1;
    else
      native(repositoryPython(), [
        "-c",
        `import sys,zipfile,io
p,kind=sys.argv[1:]
raw=open(p,'rb').read()
with zipfile.ZipFile(io.BytesIO(raw)) as original, zipfile.ZipFile(p,'w') as changed:
    entries=original.infolist()
    for i,item in enumerate(entries):
        if kind!='missing' or i: changed.writestr(item, original.read(item))
    if kind=='duplicate': changed.writestr(entries[0],original.read(entries[0]))
    elif kind in ('extra','traversal'): changed.writestr('unexpected.txt' if kind=='extra' else '../escape.txt','foreign')
    elif kind=='linked':
        link=zipfile.ZipInfo('linked.txt'); link.create_system=3; link.external_attr=0o120777<<16; changed.writestr(link,'target')
`,
        zipPath,
        kind,
      ]);
    const bytes = readFileSync(zipPath),
      zip = index.assets.find((asset) => asset.name === "release-evidence.zip");
    zip.size = bytes.length;
    zip.sha256 = hash(bytes);
    writeFileSync(indexPath, JSON.stringify(index));
    assert.throws(() => verifyBundle(f.qualified, directory, source), kind);
  }
});

test("a successful installed-only diagnostic cannot replace a release report even with matching hashes", (t) => {
  const f = fixture(t);
  const [name, expected] = Object.entries(f.qualified.reports)[0];
  const report = JSON.parse(readFileSync(join(f.input, name)));
  assert.equal(report.passed, true);
  report.scope = "installed-only diagnostic";
  const bytes = Buffer.from(JSON.stringify(report));
  writeFileSync(join(f.input, name), bytes);
  expected.sha256 = hash(bytes);
  assert.throws(
    () =>
      prepareGithubRelease(
        f.qualified,
        f.input,
        `${f.directory}-diagnostic`,
        cwd,
      ),
    /Partial qualification/u,
  );
});

test("direct stable latest archives and classifies the same immutable release while pilot preserves classification", async (t) => {
  for (const channel of ["latest", "pilot"]) {
    const f = fixture(t, true, channel),
      adapter = providerAdapter(f);
    const result = await deliverRelease({
      ...f,
      gh: adapter.gh,
      registry: async () => {},
      family: () =>
        Object.fromEntries(
          f.qualified.archives.map((archive) => [
            archive.package,
            f.qualified.version,
          ]),
        ),
    });
    assert.equal(result.immutable, true);
    assert.equal(result.prerelease, channel !== "latest");
    assert.equal(
      adapter.calls.filter((args) => args[1] === "create").length,
      1,
    );
    assert.equal(
      adapter.calls.filter((args) => args.includes("--prerelease=false"))
        .length,
      channel === "latest" ? 1 : 0,
    );
  }
});

test("flat historical qualification restores manifest-bound empty logs and verifies only real provider assets", (t) => {
  const f = fixture(t, false),
    emptyLog = "performance-ubuntu-24.04-flat.driver.stderr.txt";
  writeFileSync(join(f.input, emptyLog), Buffer.alloc(0));
  f.qualified.evidence = {};
  f.qualified.evidence[emptyLog] = hash(Buffer.alloc(0));
  const flat = `${f.directory}-old-flat`;
  const assets = prepareGithubRelease(f.qualified, f.input, flat, cwd);
  const release = {
    id: 20,
    immutable: true,
    draft: false,
    tag_name: `v${f.qualified.version}`,
    assets: assets.map((asset) => ({
      ...asset,
      state: "uploaded",
      digest: `sha256:${asset.sha256}`,
    })),
  };
  const target = `${f.directory}-acquired`;
  mkdirSync(target);
  const verified = [];
  const acquired = acquireIndexedRelease(
    release,
    target,
    (args) => {
      assert.ok(["verify", "verify-asset", "download"].includes(args[1]));
      if (args[1] === "download") {
        const name = args[args.indexOf("--pattern") + 1];
        copyFileSync(
          join(flat, name),
          join(args[args.indexOf("--dir") + 1], name),
        );
      }
      if (args[1] === "verify-asset") verified.push(args[3]);
      return "{}";
    },
    { retainedQualification: f.qualified },
  );
  assert.equal(acquired.qualified.schemaVersion, 1);
  assert.equal(readFileSync(join(acquired.logical, emptyLog)).length, 0);
  assert.equal(verified.length, release.assets.length);
  assert.ok(!verified.some((name) => name.endsWith(emptyLog)));
});

test("matrix release evidence requires all runtime jobs and cannot silently downgrade a bound bundle", (t) => {
  const f = fixture(t);
  f.qualified.candidate.runtimePolicy = {
    ...nodeSupport,
    producerNpm: {
      ...nodeSupport.producerNpm,
      version: nextPatchVersion(nodeSupport.producerNpm.version),
    },
  };
  verifyQualification(f.qualified);
  assert.throws(
    () => verifyBundle(f.qualified, f.directory, gitSource(f.qualified, f.cwd)),
    "Qualification snapshot must match original manifest",
  );
  f.qualified.candidate.jobs.pop();
  assert.throws(
    () => verifyQualification(f.qualified),
    "Omitted runtime evidence cannot be accepted",
  );
});

function providerAdapter(f, options = {}) {
  const calls = [];
  const tag = "v" + f.qualified.version;
  let release = options.existing ?? null;
  const gh = (args) => {
    calls.push(args);
    if (options.fail?.(args)) throw new Error("Injected provider failure");
    if (args[0] === "api" && args[1] === "graphql")
      return JSON.stringify({
        data: {
          repository: {
            release: release && {
              databaseId: release.id,
              tagName: release.tag_name,
            },
          },
        },
      });
    if (args[0] === "api") {
      const endpoint = args[1].replace(`repos/${repository}/`, "");
      if (endpoint === "immutable-releases")
        return JSON.stringify({ enabled: options.enabled ?? true });
      if (endpoint === "git/ref/heads/main")
        return JSON.stringify({
          ref: "refs/heads/main",
          object: {
            type: "commit",
            sha: options.mainHead ?? f.qualified.source,
          },
        });
      if (endpoint === "git/ref/tags/" + tag)
        return JSON.stringify({
          ref: "refs/tags/" + tag,
          object: {
            type: "tag",
            sha: "d".repeat(40),
          },
        });
      if (endpoint.startsWith("git/tags/"))
        return JSON.stringify({
          sha: "d".repeat(40),
          tag,
          object: {
            type: "commit",
            sha: options.tagSource ?? f.qualified.source,
          },
          verification: { verified: true, reason: "valid" },
        });
      if (endpoint.startsWith("actions/runs/")) {
        const data = endpoint.includes("/10/")
          ? f.candidate.data
          : f.publication.data;
        return JSON.stringify(
          endpoint.includes("/jobs?") ? data.jobs : data.run,
        );
      }
      if (endpoint === `releases/${release?.id}`)
        return JSON.stringify(release);
      if (endpoint === "releases/latest")
        return JSON.stringify({
          id:
            release?.prerelease === false ? 20 : (options.previousLatest ?? 15),
        });
      if (endpoint.startsWith("attestations/sha1%3A"))
        return JSON.stringify({ attestations: [{ bundle: {} }] });
      throw new Error("Unexpected API fixture endpoint: " + endpoint);
    }
    const action = args[1];
    if (action === "create")
      release = {
        id: 20,
        tag_name: tag,
        draft: true,
        prerelease: true,
        immutable: false,
        assets: [],
      };
    else if (action === "upload") {
      const name = args[3].split(/[\\/]/u).at(-1);
      const a = f.assets.find((asset) => asset.name === name);
      release.assets.push({
        name,
        state: "uploaded",
        size: a.size,
        digest: `sha256:${a.sha256}`,
      });
    } else if (action === "download") {
      const output = args[args.indexOf("--dir") + 1];
      for (const asset of f.assets)
        copyFileSync(join(f.directory, asset.name), join(output, asset.name));
      if (options.corruptDownload)
        writeFileSync(join(output, f.assets[0].name), "corrupted");
    } else if (action === "edit") {
      release.draft = false;
      release.immutable = options.publishImmutable ?? true;
      if (args.includes("--prerelease=false")) release.prerelease = false;
    } else if (!["verify", "verify-asset"].includes(action))
      throw new Error("Unexpected release fixture action");
    return "{}";
  };
  return {
    gh,
    calls,
    get release() {
      return release;
    },
  };
}
function coreArchiveProvider(f, options) {
  const provider = (name) => ({
    data: JSON.parse(readFileSync(join(f.input, name + "-provider.json"))),
  });
  return providerAdapter(
    {
      ...f,
      candidate: provider("candidate"),
      publication: provider("publication"),
    },
    { previousLatest: f.latest.before.githubLatest, ...options },
  );
}
const existingRelease = (f, draft = true) => ({
  id: 20,
  tag_name: "v1.0.2",
  draft,
  prerelease: true,
  immutable: !draft,
  assets: f.assets.map((a) => ({
    name: a.name,
    size: a.size,
    digest: `sha256:${a.sha256}`,
    state: "uploaded",
  })),
});

test("archival binds original source, all tuple bytes and independent native origins", (t) => {
  const f = fixture(t);
  assert.equal(
    verifyBundle(f.qualified, f.directory, gitSource(f.qualified, cwd)).length,
    51,
  );
  const manifest = JSON.parse(
    readFileSync(join(f.directory, "release-evidence-manifest.json")),
  );
  assert.deepEqual(manifest.native, f.qualified.native);
  assert.equal(
    manifest.payloads.filter(
      (asset) => asset.name === "publication-history.json",
    ).length,
    1,
    "The authenticated version bindings survive Actions artifact expiry",
  );
  assert.ok(
    !manifest.payloads.some((a) => a.name === "release-evidence-manifest.json"),
  );
});
for (const defect of [
  "corrupt archive",
  "wrong source",
  "extra file",
  "altered report",
  "altered origins",
  "wrong source archive",
])
  test(`bundle rejects ${defect}`, (t) => {
    const f = fixture(t);
    const q = structuredClone(f.qualified);
    if (defect === "corrupt archive")
      writeFileSync(join(f.directory, q.archives[0].filename), "bad");
    if (defect === "wrong source") q.source = "e".repeat(40);
    if (defect === "extra file")
      writeFileSync(join(f.directory, "unexpected.txt"), "bad");
    if (defect === "altered report") {
      const report = Object.keys(q.reports).find((name) =>
        name.startsWith("registry-"),
      );
      assert.ok(report, "The report to corrupt exists in the valid fixture");
      writeFileSync(join(f.directory, report), "{}");
    }
    if (defect === "altered origins")
      writeFileSync(join(f.directory, "publication-origins.json"), "{}");
    const source =
      defect === "wrong source archive"
        ? Buffer.from("bad")
        : gitSource(f.qualified, cwd);
    assert.throws(() => verifyBundle(q, f.directory, source));
  });
test("inventory rejects duplicate, missing, unexpected and corrupted assets", (t) => {
  const f = fixture(t);
  for (const change of [
    (r) => r.assets.pop(),
    (r) => r.assets.push(r.assets[0]),
    (r) => (r.assets[0].name = "unexpected"),
    (r) => (r.assets[0].digest = "sha256:" + "0".repeat(64)),
  ]) {
    const r = existingRelease(f);
    change(r);
    assert.throws(() => verifyInventory(r, f.assets));
  }
});

test("qualification rejects path traversal and omitted assurance before preparation writes", (t) => {
  const f = fixture(t);
  for (const change of [
    (q) => (q.version = "../outside"),
    (q) => (q.archives[0].filename = "../outside"),
    (q) => (q.reports["../outside"] = q.reports["registry-linux.json"]),
    (q) => (q.materials["../outside"] = "a".repeat(64)),
    (q) => (q.candidate.jobs = []),
    (q) => (q.publication.workflow = ".github/workflows/evil.yml"),
    (q) => (q.publication.run = "../../other"),
  ]) {
    const q = structuredClone(f.qualified);
    change(q);
    assert.throws(() => verifyQualification(q));
    const output = join(f.evidenceDirectory, "not-created");
    assert.throws(() => prepareGithubRelease(q, f.input, output, cwd));
    assert.equal(existsSync(f.evidenceDirectory), false);
  }
});
test("native operation assembles a draft then verifies every immutable asset without npm publication", async (t) => {
  const f = fixture(t, true);
  const provider = providerAdapter(f);
  const result = await deliverRelease({
    ...f,
    gh: provider.gh,
    registry: async () => {},
  });
  assert.equal(result.immutable, true);
  assert.equal(
    provider.calls.filter((a) => a[1] === "upload").length,
    f.assets.length,
  );
  assert.equal(
    provider.calls.filter((a) => a[1] === "verify-asset").length,
    f.assets.length,
  );
  assert.ok(
    !provider.calls.some(
      (a) =>
        a.includes("--clobber") ||
        a.includes("publish") ||
        a.includes("dist-tag"),
    ),
  );
});
test("historical pilot archive completion authenticates its original writer and closes without repeating asset verification", async (t) => {
  const f = fixture(t),
    adapter = providerAdapter(f);
  await deliverRelease({ ...f, gh: adapter.gh, registry: async () => {} });
  const root = `${f.directory}-legacy-inputs`;
  mkdirSync(root);
  cpSync(f.directory, join(root, "bundle"), { recursive: true });
  writeFileSync(join(root, "qualification.json"), JSON.stringify(f.qualified));
  const run = {
    id: 1,
    run_attempt: 1,
    path: ".github/workflows/github-release.yml",
    repository: { id: 1, full_name: repository },
    head_repository: { id: 1, full_name: repository },
    head_sha: f.qualified.source,
    event: "workflow_dispatch",
    head_branch: "main",
    status: "completed",
    conclusion: "success",
  };
  const before = adapter.calls.length,
    deadlines = [];
  const result = await verifyArchiveCompletion(
    root,
    f.evidenceDirectory,
    `${root}-completion`,
    {
      env: { GITHUB_RUN_ID: "1", ARCHIVE_JOURNAL_ID: "800" },
      verifyTag: f.verifyTag,
      historicalFamily: (label, { deadline }) => {
        assert.equal(label, "pilot");
        deadlines.push(deadline);
        return Object.fromEntries(
          f.qualified.archives.map((archive) => [
            archive.package,
            f.qualified.version,
          ]),
        );
      },
      read: async (path) =>
        JSON.parse(adapter.gh(["api", `repos/${repository}${path}`])),
      gh: (args, { timeout }) => {
        assert.ok(timeout > 0 && timeout <= 300000);
        const path = args[1];
        if (path?.endsWith("/actions/artifacts/800"))
          return JSON.stringify({
            id: 800,
            name: "archive-journal-1",
            digest: `sha256:${"a".repeat(64)}`,
            expired: false,
            workflow_run: {
              id: 1,
              head_sha: run.head_sha,
              repository_id: 1,
              head_repository_id: 1,
            },
          });
        if (path?.endsWith("/attempts/1")) return JSON.stringify(run);
        if (path?.endsWith("/attempts/1/jobs?per_page=100"))
          return JSON.stringify({
            total_count: 1,
            jobs: [
              {
                id: 900,
                name: "archive",
                run_id: 1,
                run_attempt: 1,
                head_sha: run.head_sha,
                status: "completed",
                conclusion: "success",
              },
            ],
          });
        return adapter.gh(args);
      },
    },
  );
  assert.equal(result.status, "complete");
  assert.equal(result.scope, "historical-pilot-archive");
  assert.equal(deadlines.length, 1);
  assert.ok(
    !adapter.calls
      .slice(before)
      .some((args) =>
        ["create", "upload", "edit", "verify-asset"].includes(args[1]),
      ),
  );
});

test("interrupted partial draft resumes only missing verified assets", async (t) => {
  const f = fixture(t, true);
  const existing = existingRelease(f);
  existing.assets = existing.assets.slice(0, 7);
  const provider = providerAdapter(f, { existing });
  await deliverRelease({ ...f, gh: provider.gh, registry: async () => {} });
  assert.equal(
    provider.calls.filter((a) => a[1] === "upload").length,
    f.assets.length - 7,
  );
  assert.ok(!provider.calls.some((a) => a[1] === "create"));
});
test("interrupted direct-stable classification resumes once and an already stable archive verifies with zero writes", async (t) => {
  for (const stable of [false, true]) {
    const f = fixture(t, true, "latest"),
      existing = { ...existingRelease(f, false), prerelease: !stable };
    const adapter = providerAdapter(f, { existing });
    await deliverRelease({
      ...f,
      gh: adapter.gh,
      registry: async () => {},
      family: () =>
        Object.fromEntries(
          f.qualified.archives.map((archive) => [
            archive.package,
            f.qualified.version,
          ]),
        ),
    });
    assert.equal(
      adapter.calls.filter((args) => args.includes("--prerelease=false"))
        .length,
      stable ? 0 : 1,
    );
    assert.ok(
      !adapter.calls.some((args) => ["create", "upload"].includes(args[1])),
    );
  }
});

test("a displaced draft and a superseded controller stop before another archive effect", async (t) => {
  const f = fixture(t, true, "latest"),
    adapter = providerAdapter(f);
  await assert.rejects(
    deliverRelease({
      ...f,
      registry: async () => {},
      gh: (args) => {
        if (args[1]?.endsWith("/releases/21"))
          return JSON.stringify(adapter.release);
        const result = adapter.gh(args);
        if (args[1] === "upload") adapter.release.id = 21;
        return result;
      },
    }),
    /displaced/u,
  );
  assert.equal(adapter.calls.filter((args) => args[1] === "upload").length, 1);
  const g = fixture(t, true, "latest"),
    provider = providerAdapter(g, { mainHead: "f".repeat(40) });
  await assert.rejects(
    deliverRelease({
      ...g,
      registry: async () => {},
      gh: provider.gh,
    }),
    /superseded/u,
  );
  assert.ok(
    !provider.calls.some((args) =>
      ["create", "upload", "edit"].includes(args[1]),
    ),
  );
});

test("an acknowledged archive create on a stale absent view is never repeated", async (t) => {
  const f = fixture(t, true, "latest"),
    adapter = providerAdapter(f);
  f.history = async () => ({
    settledGithub: [
      {
        operation: "create",
        subject: `v${f.qualified.version}`,
        target: [`v${f.qualified.version}`],
        context: { workflow: ".github/workflows/github-release.yml" },
      },
    ],
  });
  await assert.rejects(
    deliverRelease({ ...f, gh: adapter.gh, registry: async () => {} }),
    /never replay/u,
  );
  assert.ok(
    !adapter.calls.some((args) =>
      ["create", "upload", "edit"].includes(args[1]),
    ),
  );
});

test("a previous family classification cannot be interpreted as an archive request", async (t) => {
  const f = fixture(t, true, "latest"),
    adapter = providerAdapter(f);
  await deliverRelease({
    ...f,
    gh: adapter.gh,
    registry: async () => {},
    family: () =>
      Object.fromEntries(
        f.qualified.archives.map((archive) => [
          archive.package,
          f.qualified.version,
        ]),
      ),
    history: async () => ({
      settledGithub: [
        {
          operation: "classify-release",
          subject: 19,
          target: { latest: 19, prerelease: false },
          context: { workflow: ".github/workflows/promote-release.yml" },
        },
      ],
    }),
  });
  assert.equal(adapter.calls.filter((args) => args[1] === "create").length, 1);
});

test("published immutable release recovery works without repository administration access", async (t) => {
  const f = fixture(t, true);
  const provider = providerAdapter(f, {
    existing: existingRelease(f, false),
    fail: (args) => args[1]?.endsWith("/immutable-releases"),
  });
  const result = await deliverRelease({
    ...f,
    gh: provider.gh,
    registry: async () => {},
  });
  assert.equal(result.immutable, true);
  assert.equal(
    provider.calls.filter((a) => a[1] === "verify-asset").length,
    f.assets.length,
  );
  assert.ok(
    !provider.calls.some((a) => ["create", "upload", "edit"].includes(a[1])),
  );
});
test("empty performance stderr remains bound without a zero-byte release asset", (t) => {
  const f = fixture(t, true);
  const emptyLog = "performance-ubuntu-24.04-owlapi-1.driver.stderr.txt";
  const nonemptyLog = "performance-ubuntu-24.04-owlapi-2.driver.stderr.txt";
  const empty = Buffer.alloc(0);
  const nonempty = Buffer.from("Driver diagnostic\n");
  for (const [name, bytes] of [
    [emptyLog, empty],
    [nonemptyLog, nonempty],
  ]) {
    writeFileSync(join(f.input, name), bytes);
    f.qualified.evidence[name] = hash(bytes);
  }
  const bundle = join(f.input, "..", "bundle-with-performance");
  const assets = prepareGithubRelease(f.qualified, f.input, bundle, f.cwd);
  assert.ok(!assets.some(({ name }) => name === emptyLog));
  assert.ok(assets.some(({ name }) => name === nonemptyLog));
  assert.deepEqual(readFileSync(join(bundle, emptyLog)), empty);
  const evidence = JSON.parse(
    readFileSync(join(bundle, "release-evidence-manifest.json")),
  );
  assert.deepEqual(
    evidence.payloads.find(({ name }) => name === emptyLog),
    {
      name: emptyLog,
      size: 0,
      sha256: hash(empty),
      packageSource: f.qualified.source,
    },
  );
});
for (const defect of [
  "disabled immutability",
  "wrong tag",
  "unknown lookup",
  "corrupt draft bytes",
  "nonimmutable publication",
  "failed asset attestation",
  "failed release attestation",
  "registry mismatch",
])
  test(`operation stops on ${defect} without a successful receipt`, async (t) => {
    const f = fixture(t, true);
    const options = {};
    if (defect === "disabled immutability") options.enabled = false;
    if (defect === "wrong tag") options.tagSource = "e".repeat(40);
    if (defect === "unknown lookup")
      options.fail = (args) => args[1] === "graphql";
    if (defect === "corrupt draft bytes") options.corruptDownload = true;
    if (defect === "nonimmutable publication") options.publishImmutable = false;
    if (defect === "failed asset attestation")
      options.fail = (args) => args[1] === "verify-asset";
    if (defect === "failed release attestation")
      options.fail = (args) => args[1] === "verify";
    const provider = providerAdapter(f, options);
    await assert.rejects(
      deliverRelease({
        ...f,
        gh: provider.gh,
        registry: async () => {
          if (defect === "registry mismatch")
            throw new Error("Registry archive differs");
        },
      }),
    );
    assert.equal(existsSync(join(f.evidenceDirectory, "summary.json")), false);
    if (
      [
        "disabled immutability",
        "wrong tag",
        "unknown lookup",
        "registry mismatch",
      ].includes(defect)
    )
      assert.ok(
        !provider.calls.some((a) =>
          ["create", "upload", "edit"].includes(a[1]),
        ),
      );
    if (defect === "corrupt draft bytes")
      assert.ok(!provider.calls.some((a) => a[1] === "edit"));
    if (defect === "failed release attestation") {
      assert.equal(
        provider.calls.filter((args) => args[1] === "verify").length,
        1,
      );
      assert.equal(
        provider.calls.filter((args) => args[1] === "edit").length,
        1,
      );
      assert.equal(provider.release.immutable, true);
    }
  });

test(
  "one-core latest archive follows public byte verification and changes only GitHub classification",
  { skip: missingCorePayload },
  async (t) => {
    const f = offlineCorePayload(t, { channel: "latest", omitChannel: true });
    const { qualified, latest, core } = f;
    const adapter = coreArchiveProvider(f);
    const registryObservations = [];
    const npmReads = [];
    const tarball =
      "https://registry.npmjs.org/" +
      core.package +
      "/-/" +
      core.filename.replace(/^hadden-industries-/u, "");
    const journal = join(f.scratch, "latest-archive-journal");
    const result = await deliverRelease({
      qualified,
      directory: f.directory,
      cwd,
      evidenceDirectory: journal,
      env: { GITHUB_ACTOR: "maksymshostak", GITHUB_RUN_ATTEMPT: "1" },
      gh: adapter.gh,
      verifyTag: verifyTagMetadata,
      registry: (value) =>
        verifyPublicRegistryArchives(value, {
          request: async (url) => {
            assert.ok(!adapter.calls.some((args) => args[1] === "create"));
            registryObservations.push(url);
            if (url === tarball)
              return new Response(readFileSync(join(f.input, core.filename)));
            assert.equal(
              url,
              "https://registry.npmjs.org/" +
                encodeURIComponent(core.package) +
                "/" +
                core.version,
            );
            return Response.json({
              name: core.package,
              version: core.version,
              dist: { integrity: core.integrity, tarball },
            });
          },
        }),
      family: (qualification, review, deadline) =>
        readArchiveFamily(qualification, review, deadline, (name) => {
          npmReads.push(name);
          return latest.after.npm[name];
        }),
      history: async () => ({ settledGithub: [] }),
    });
    const original = readFileSync(join(journal, "release-acceptance.json"));
    assert.ok(
      original.equals(
        readFileSync(join(f.directory, "release-acceptance.json")),
      ),
    );
    const startup = JSON.parse(
      readFileSync(join(journal, "effects.jsonl"), "utf8").split("\n", 1)[0],
    );
    assert.equal(startup.context.decisionSha256, hash(original));
    assert.equal(result.immutable, true);
    assert.equal(result.prerelease, false);
    assert.equal(result.npmTagsChanged, false);
    assert.equal(registryObservations.length, 2);
    assert.deepEqual([...new Set(npmReads)], [core.package]);
    assert.deepEqual(
      adapter.calls
        .filter((args) => args[1] === "edit")
        .map((args) => args.includes("--latest")),
      [false, true],
    );

    const readback = coreArchiveProvider(f, { existing: adapter.release });
    const completed = await deliverRelease({
      ...f,
      cwd,
      evidenceDirectory: join(f.scratch, "read-only-archive"),
      env: {
        GITHUB_ACTOR: "maksymshostak",
        GITHUB_TRIGGERING_ACTOR: "another-collaborator",
        GITHUB_RUN_ATTEMPT: "2",
      },
      gh: readback.gh,
      verifyTag: verifyTagMetadata,
      registry: async () => {},
    });
    assert.equal(completed.releaseId, result.releaseId);
    assert.ok(
      !readback.calls.some(
        ([command, action]) =>
          command === "release" &&
          ["create", "upload", "edit"].includes(action),
      ),
    );
  },
);

test(
  "an interrupted core archive can continue under a newer controller only from its selected original",
  { skip: missingCorePayload },
  async (t) => {
    const f = offlineCorePayload(t, { channel: "latest", omitChannel: true });
    const original = join(f.scratch, "original-archive");
    const workflow = ".github/workflows/github-release.yml";
    const oldController = f.qualified.source;
    const controller = "c".repeat(40);
    const historyRef = "release-history-current-draft";
    const env = {
      GITHUB_WORKFLOW_REF: `${repository}/${workflow}@refs/heads/main`,
      GITHUB_SHA: oldController,
      GITHUB_ACTOR: "maksymshostak",
      GITHUB_TRIGGERING_ACTOR: "maksymshostak",
      GITHUB_RUN_ID: "13",
      GITHUB_RUN_ATTEMPT: "1",
    };
    const common = {
      ...f,
      cwd,
      verifyTag: verifyTagMetadata,
      registry: async () => {},
      family: () => ({ [f.core.package]: f.qualified.version }),
    };
    const invalidPreflight = join(f.scratch, "invalid-preflight");
    await assert.rejects(
      deliverRelease({
        ...common,
        evidenceDirectory: invalidPreflight,
        env: {
          ...env,
          GITHUB_RUN_ID: "12",
          GITHUB_ACTOR: "maksymshostak",
          PREFLIGHT_JSON: "{}",
          PREFLIGHT_SHA: "a".repeat(64),
        },
        gh: () =>
          assert.fail("Invalid preflight must stop before provider access"),
      }),
      /Owner dispatch bytes changed/u,
    );
    assert.ok(
      readFileSync(join(invalidPreflight, "release-acceptance.json")).equals(
        readFileSync(join(f.directory, "release-acceptance.json")),
      ),
    );
    assert.deepEqual(
      readFileSync(join(invalidPreflight, "effects.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).state),
      ["startup"],
    );
    const initial = coreArchiveProvider(f);
    await assert.rejects(
      deliverRelease({
        ...common,
        env,
        evidenceDirectory: original,
        history: async () => ({ settledGithub: [] }),
        gh(args) {
          const result = initial.gh(args);
          if (args[1] === "upload")
            throw new Error("Lost original upload response");
          return result;
        },
      }),
      /Lost original upload response/u,
    );
    const retainedFiles = (directory, names) =>
      Object.fromEntries(
        names.map((name) => {
          const bytes = readFileSync(join(directory, name));
          return [
            name,
            { sha256: hash(bytes), base64: bytes.toString("base64") },
          ];
        }),
      );
    const files = retainedFiles(original, [
      "effects.jsonl",
      "release-acceptance.json",
      "archive-identity.json",
    ]);
    const writer = {
      run: { id: 13, path: workflow, head_sha: oldController },
      attempt: 1,
      job: { id: 51, name: "archive", conclusion: "failure" },
      files,
    };
    const checkpoint = {
      schemaVersion: 2,
      currentWriter: {
        run: "13",
        attempt: "1",
        version: f.qualified.version,
        controller: oldController,
        decisions: { 1: files["release-acceptance.json"].sha256 },
      },
      targetQualifications: [],
      writers: [writer],
    };
    const version = "4.1.0";
    const resumed = async (label, existing, selected, pattern, actors = {}) => {
      const evidenceDirectory = join(f.scratch, label);
      const observed = coreArchiveProvider(f, {
        mainHead: controller,
        existing,
      });
      const result = deliverRelease({
        ...common,
        env: {
          ...env,
          ...actors,
          GITHUB_SHA: controller,
          GITHUB_RUN_ID: "14",
          GITHUB_RUN_ATTEMPT: "2",
          HISTORY_CHECKPOINT: selected.length
            ? JSON.stringify([historyRef])
            : "[]",
        },
        evidenceDirectory,
        gh: observed.gh,
        readCheckpoints(refs) {
          assert.deepEqual(refs, selected.length ? [historyRef] : []);
          return selected;
        },
        history: (operation, options) =>
          admitPriorReleaseEffects(operation, {
            ...options,
            collectHistory({ retainedRuns, admitSubject }) {
              admitSubject(version);
              assert.deepEqual(retainedRuns.filter(Boolean), ["13"]);
              return { writers: [writer], writerAttempts: [], missing: [] };
            },
          }),
      });
      const writes = () =>
        observed.calls.filter((args) =>
          ["create", "upload", "edit"].includes(args[1]),
        );
      if (pattern) {
        await assert.rejects(result, pattern);
        assert.deepEqual(writes(), []);
        const states = readFileSync(
          join(evidenceDirectory, "effects.jsonl"),
          "utf8",
        )
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line).state);
        assert.ok(!states.includes("intent"));
      } else {
        assert.equal((await result).releaseId, initial.release.id);
        assert.ok(!writes().some((args) => args[1] === "create"));
        assert.equal(
          writes().filter((args) => args[1] === "upload").length,
          f.assets.length - 1,
        );
        assert.ok(
          !writes().some(
            (args) =>
              args[1] === "upload" && args[3].endsWith(initialUploaded.name),
          ),
        );
        assert.equal(writes().filter((args) => args[1] === "edit").length, 2);
      }
    };
    const originalDraft = initial.release;
    const [initialUploaded] = originalDraft.assets;
    assert.ok(initialUploaded);
    const startupOnly = {
      ...checkpoint,
      currentWriter: { ...checkpoint.currentWriter, run: "12" },
      writers: [
        {
          ...writer,
          run: { ...writer.run, id: 12 },
          job: { ...writer.job, id: 50 },
          files: retainedFiles(invalidPreflight, [
            "effects.jsonl",
            "release-acceptance.json",
          ]),
        },
      ],
    };
    const stale = /Fresh release subject must match/u;
    await resumed("fresh-stale", null, [], stale);
    await resumed(
      "wrong-decision",
      structuredClone(originalDraft),
      [
        {
          ...checkpoint,
          writers: [
            {
              ...writer,
              files: {
                ...files,
                "release-acceptance.json": {
                  ...files["release-acceptance.json"],
                  sha256: "a".repeat(64),
                },
              },
            },
          ],
        },
      ],
      stale,
    );
    await resumed("unknown-draft", null, [checkpoint], stale);
    await resumed(
      "displaced-draft",
      { ...originalDraft, id: 21 },
      [checkpoint],
      /Original archive draft was displaced/u,
    );
    await resumed(
      "missing-upload",
      { ...originalDraft, assets: [] },
      [checkpoint],
      /An unknown prior effect/u,
    );
    await resumed(
      "unidentified-request",
      structuredClone(originalDraft),
      [
        {
          ...checkpoint,
          writers: [
            {
              ...writer,
              files: retainedFiles(original, [
                "effects.jsonl",
                "release-acceptance.json",
              ]),
            },
          ],
        },
      ],
      /Original archive release ID is unproven/u,
    );
    await resumed(
      "ambiguous-request",
      structuredClone(originalDraft),
      [
        checkpoint,
        {
          ...checkpoint,
          writers: [{ ...writer, job: { ...writer.job, id: 52 } }],
        },
      ],
      /Select one exact original archive attempt/u,
    );
    for (const [label, actors, diagnostic] of [
      [
        "different-dispatcher",
        { GITHUB_ACTOR: "another-collaborator" },
        /Only the authenticated owner may dispatch release decisions/u,
      ],
      [
        "different-triggering-actor",
        { GITHUB_TRIGGERING_ACTOR: "another-collaborator" },
        /Only the owner may rerun a release decision/u,
      ],
      [
        "missing-triggering-actor",
        { GITHUB_TRIGGERING_ACTOR: undefined },
        /Only the owner may rerun a release decision/u,
      ],
    ])
      await resumed(
        label,
        structuredClone(originalDraft),
        [startupOnly, checkpoint],
        diagnostic,
        actors,
      );
    await resumed("continued", structuredClone(originalDraft), [
      startupOnly,
      checkpoint,
    ]);
  },
);
