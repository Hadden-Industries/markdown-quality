// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  truncateSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { nodeSupport } from "../scripts/node-matrix.js";
import { native } from "../scripts/commands.js";
import { checkStagedTarball } from "../scripts/verify-staged-tarball.js";
import { verifyPublicTuple } from "../scripts/verify-public-tuple.js";
import { readRegistryLatest } from "../scripts/wait-registry-integrity.js";
import {
  consumerReleaseIdentity,
  validateConsumer,
  verifyRegistryLatest,
} from "../scripts/ci-consumer.js";
import {
  hash,
  materializeReleaseBundle,
  readJson,
  readPublicationEvidence,
  releaseNames,
  verifyBundle,
  verifyPayloads,
  verifyPromotedCandidateReport,
  verifyQualification,
} from "../scripts/release-assets.js";
import { repositoryPython } from "../scripts/python-target.js";
import { retainPromotedManifest } from "../scripts/release-reuse.js";
import {
  reuseDistributionEvidence,
  verifyRetainedDistributionNpmGraphs,
} from "../scripts/release-reuse-evidence.js";
import { repository } from "../scripts/release-identity.js";
import {
  inactiveQualificationJobs,
  releaseQualificationJobNames,
} from "../scripts/release-qualification.js";
import { releaseFixture } from "./release-fixture.js";
import {
  missingCorePayload,
  offlineCorePayload,
} from "./release-payload-fixture.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");

test("archive history keeps the evidence budget without increasing the JSON budget", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "mq-history-"));
  const file = join(directory, "publication-history.json");
  const bytes = Buffer.from('{"history":[]}'.padEnd(18328665));
  writeFileSync(file, bytes);
  t.after(() => {
    unlinkSync(file);
    rmdirSync(directory);
  });
  assert.throws(() => readJson(file), assert.AssertionError);
  assert.deepEqual(readPublicationEvidence(directory, hash(bytes)), {
    history: [],
  });
  assert.throws(
    () => readPublicationEvidence(directory, hash("other")),
    /digest mismatch/u,
  );
  truncateSync(file, 64 * 1024 * 1024 + 1);
  assert.throws(
    () => readPublicationEvidence(directory, hash(bytes)),
    (error) =>
      error instanceof assert.AssertionError &&
      !error.message.includes("digest mismatch"),
  );
});

test("the retained native payload still contains the original three members and source materials", (t) => {
  const { qualified } = releaseFixture(t, true, undefined, "3.0.4");
  const names = releaseNames(qualified);
  assert.equal(names.filter((name) => name.endsWith(".tgz")).length, 3);
  for (const name of [
    "native-build.json",
    "native-rights.json",
    "snapper-0.11.9-source.tar.gz",
  ])
    assert.ok(names.includes(name), name);
});

test("a historical schema-2 payload cannot mark a required security or distribution gate skipped", (t) => {
  const { qualified } = releaseFixture(t, true, undefined, "3.0.4");
  assert.doesNotThrow(() => verifyQualification(qualified));
  for (const name of ["security", "distribution"])
    assert.throws(
      () =>
        verifyQualification({
          ...qualified,
          candidate: { ...qualified.candidate, skippedJobs: [name] },
        }),
      /Skipped release jobs differ/u,
    );
});

test("archive admission binds report descriptors to their frozen matrix slots", (t) => {
  const { qualified, directory } = releaseFixture(t, true, undefined, "3.0.4");
  const version = qualified.candidate.runtimePolicy.reference;
  const [linux, windows] = ["ubuntu-", "windows-"].map((family) =>
    qualified.candidate.matrix.os.find((os) => os.startsWith(family)),
  );
  const linuxName = `candidate-${linux}-${version}.json`;
  const windowsName = `candidate-${windows}-${version}.json`;
  const altered = structuredClone(qualified);
  altered.reports[linuxName] = altered.reports[windowsName];
  copyFileSync(join(directory, windowsName), join(directory, linuxName));
  const source = readFileSync(
    join(directory, `markdown-quality-${qualified.version}-source.tar`),
  );
  assert.throws(
    () => verifyPayloads(altered, directory, source),
    /descriptor differs from the frozen matrix slot/u,
  );
});

test("promoted reports must match the corresponding original CI proof lane", () => {
  const linux = { os: "ubuntu-26.04", node: nodeSupport.reference };
  const windows = { os: "windows-2025-vs2026", node: linux.node };
  const original = hash("the authenticated Linux measurement");
  const other = hash("the authenticated Windows measurement");
  const performance = { reportSha256: original, python: "3.14.6" };
  const archiveSha256 = hash("the original build manifest");
  const measured = { manifestSha256: archiveSha256, performance };
  const untimed = {
    manifestSha256: archiveSha256,
    corpusCorrectness: { schemaVersion: 1, python: "3.14.6" },
  };
  const wrongMeasurement = {
    ...measured,
    performance: { ...performance, reportSha256: other },
  };
  const proof = {
    lanes: [
      { lane: linux, consumer: { ...measured, archiveSha256 } },
      { lane: windows, consumer: { ...untimed, archiveSha256 } },
    ],
  };
  assert.doesNotThrow(() =>
    verifyPromotedCandidateReport(proof, linux, measured),
  );
  assert.doesNotThrow(() =>
    verifyPromotedCandidateReport(proof, windows, untimed),
  );
  for (const [slot, report] of [
    [linux, wrongMeasurement],
    [linux, { ...measured, performance: { ...performance, python: "3.99.0" } }],
    [linux, { manifestSha256: archiveSha256 }],
    [windows, { manifestSha256: archiveSha256 }],
    [
      windows,
      {
        ...untimed,
        corpusCorrectness: { ...untimed.corpusCorrectness, python: "3.99.0" },
      },
    ],
    [windows, { ...untimed, performance }],
  ])
    assert.throws(
      () => verifyPromotedCandidateReport(proof, slot, report),
      /Candidate qualification report differs from the original CI lane/u,
    );
});

test("promoted native reports can match their CI lane without a measured digest", (t) => {
  const { qualified, directory } = releaseFixture(t, true, undefined, "3.0.4");
  const { matrix, runtimePolicy } = qualified.candidate;
  const lane = { os: matrix.os[0], node: runtimePolicy.reference };
  const read = (name) => JSON.parse(readFileSync(join(directory, name)));
  const report = read(`candidate-${lane.os}-${lane.node}.json`);
  delete report.performance.reportSha256;
  const release = consumerReleaseIdentity(
    read("release-manifest.json"),
    qualified.manifestSha256,
    { admittedMembership: true },
  );
  assert.equal(
    validateConsumer(report, {
      ...lane,
      source: qualified.source,
      release,
      policy: runtimePolicy,
    }),
    report,
  );
  const proof = {
    lanes: [
      {
        lane,
        consumer: { ...report, archiveSha256: report.manifestSha256 },
      },
    ],
  };
  assert.doesNotThrow(() => verifyPromotedCandidateReport(proof, lane, report));
});

test("archive admission rejects a measurement added to a promoted compatibility slot", (t) => {
  const { qualified, directory } = releaseFixture(t, true, undefined, "3.0.4");
  const { matrix, runtimePolicy } = qualified.candidate;
  const read = (name) => JSON.parse(readFileSync(join(directory, name)));
  const put = (name, value) => {
    const bytes = json(value);
    writeFileSync(join(directory, name), bytes);
    return hash(bytes);
  };
  const manifest = read("release-manifest.json");
  const tree = "a".repeat(40);
  const releaseCommit = "b".repeat(40);
  const parents = [qualified.source, "c".repeat(40)];
  const lockSha256 = put("build-package-lock.json", {
    lockfileVersion: 3,
    packages: {},
  });
  Object.assign(manifest.source, { tree, lockSha256 });
  const buildManifestSha256 = put("build-manifest.json", manifest);
  const proofSha256 = put("build-qualification.json", {
    schemaVersion: 2,
    mode: "FULL",
    repository,
    runId: 99,
    runAttempt: 1,
    pullRequest: 91,
    snapshot: { commit: qualified.source, tree, parents },
    matrix,
    lanes: matrix.os.flatMap((os) =>
      matrix.node.map((node) => ({
        lane: { os, node },
        consumer: {
          ...read(`candidate-${os}-${node}.json`),
          manifestSha256: buildManifestSha256,
          archiveSha256: buildManifestSha256,
        },
      })),
    ),
  });
  qualified.promotion = {
    schemaVersion: 1,
    buildCommit: qualified.source,
    releaseCommit,
    tree,
    parents,
    buildManifestSha256,
    proofSha256,
    run: 99,
    attempt: 1,
    pullRequest: 91,
  };
  Object.assign(qualified.candidate, {
    source: releaseCommit,
    qualificationMode: "reused",
    jobs: releaseQualificationJobNames(
      matrix,
      runtimePolicy,
      "reused",
      qualified.version,
    ),
    skippedJobs: inactiveQualificationJobs("reused", qualified.version),
  });
  Object.assign(qualified.evidence, {
    "build-manifest.json": buildManifestSha256,
    "build-qualification.json": proofSha256,
    "build-package-lock.json": lockSha256,
    "build-distribution-evidence.json": put(
      "build-distribution-evidence.json",
      read("distribution-evidence.json"),
    ),
  });
  qualified.manifestSha256 = put("release-manifest.json", {
    ...manifest,
    promotion: qualified.promotion,
  });
  qualified.originsSha256 = put("publication-origins.json", {
    ...read("publication-origins.json"),
    manifestSha: qualified.manifestSha256,
  });
  for (const [name, descriptor] of Object.entries(qualified.reports))
    descriptor.sha256 = put(name, {
      ...read(name),
      manifestSha256: name.startsWith("candidate-")
        ? buildManifestSha256
        : qualified.manifestSha256,
    });
  const node = matrix.node.find((value) => value !== runtimePolicy.reference);
  const name = `candidate-${matrix.os[0]}-${node}.json`;
  const original = read(name);
  assert.equal(original.performance, undefined);
  const source = readFileSync(
    join(directory, `markdown-quality-${qualified.version}-source.tar`),
  );
  for (const performance of [
    {},
    { reportSha256: hash("unrecorded measurement") },
  ]) {
    qualified.reports[name].sha256 = put(name, { ...original, performance });
    assert.throws(
      () => verifyPayloads(qualified, directory, source),
      /Candidate qualification report differs from the original CI lane/u,
    );
  }
});

test(
  "archive admission reopens an exact matching core without fresh lane performance",
  { skip: missingCorePayload },
  (t) => {
    const { qualified, bundle, sourceArchive } = offlineCorePayload(t, {
      retainedPerformance: true,
    });
    const accepted = verifyBundle(qualified, bundle, sourceArchive);
    assert.ok(accepted.length > 0);
  },
);

test(
  "the offline one-core payload preserves actual archive and extractor bytes",
  { skip: missingCorePayload },
  async (t) => {
    const {
      scratch,
      bundle,
      input,
      sourceArchive,
      qualified,
      core,
      completeDistribution,
      coreBom,
      evidence,
    } = offlineCorePayload(t, { retainProducerInputs: true });
    assert.ok(
      verifyBundle(qualified, bundle, sourceArchive).some(
        ({ name }) => name === "snapper-wasm.patch",
      ),
    );
    const names = releaseNames(qualified);
    assert.equal(names.filter((name) => name.endsWith(".tgz")).length, 1);
    assert.ok(names.includes("NOTICE"));
    assert.ok(names.includes("build-package.json"));
    assert.ok(names.includes("build-package-lock.json"));
    assert.ok(!names.includes("native-rights.json"));
    assert.throws(
      () =>
        releaseNames({
          ...qualified,
          archives: [core, { ...core, package: `${core.package}-win32-x64` }],
        }),
      /release family/u,
    );
    assert.throws(() =>
      releaseNames({
        ...qualified,
        materials: {
          ...qualified.materials,
          "native-build.json": hash(Buffer.from("foreign native material")),
        },
      }),
    );

    // A flat writer uses the same logical payload reader. Reopen the compact
    // container to change only the selected evidence in each negative fixture.
    const logical = join(scratch, "logical");
    mkdirSync(logical);
    native(repositoryPython(root), [
      "-I",
      "-B",
      join(root, "scripts/extract-artifact.py"),
      join(bundle, "release-evidence.zip"),
      logical,
      "64000000",
    ]);
    for (const name of readdirSync(bundle).filter(
      (name) =>
        name !== "release-evidence.zip" &&
        name !== "release-evidence-manifest.json",
    ))
      writeFileSync(join(logical, name), readFileSync(join(bundle, name)), {
        flag: "wx",
      });
    assert.equal(
      verifyPayloads(qualified, logical, sourceArchive).length,
      names.length,
    );
    const manifestBytes = readFileSync(join(input, "release-manifest.json"));
    const manifest = JSON.parse(manifestBytes);
    await verifyRetainedDistributionNpmGraphs(manifest, completeDistribution, {
      directory: input,
      manifestSha256: qualified.manifestSha256,
    });
    const snapshot = {
      commit: manifest.source.head,
      tree: manifest.source.tree,
      parents: [manifest.source.head, manifest.wasm.source.commit],
    };
    const proof = json({
      schemaVersion: 2,
      mode: "FULL",
      repository,
      runId: 99,
      runAttempt: 1,
      pullRequest: 91,
      snapshot,
      matrix: manifest.qualificationMatrix,
      executions: [{ job: { name: "Distribution" }, runAttempt: 2 }],
    });
    const promoted = {
      ...manifest,
      promotion: {
        schemaVersion: 1,
        buildCommit: snapshot.commit,
        releaseCommit: manifest.wasm.source.commit,
        tree: snapshot.tree,
        parents: snapshot.parents,
        buildManifestSha256: hash(manifestBytes),
        proofSha256: hash(proof),
        run: 99,
        attempt: 1,
        pullRequest: 91,
      },
    };
    const reused = join(scratch, "reused-build");
    mkdirSync(reused);
    for (const name of [
      core.filename,
      manifest.sbom.filename,
      "build-package.json",
      "build-package-lock.json",
    ]) {
      const raw = readFileSync(join(input, name));
      writeFileSync(join(reused, name), raw);
      if (name.startsWith("build-")) {
        const path = join(logical, name);
        assert.deepEqual(readFileSync(path), raw);
        const substituted = Buffer.from("{}\n");
        writeFileSync(path, substituted);
        assert.throws(
          () =>
            verifyPayloads(
              {
                ...qualified,
                evidence: { ...evidence, [name]: hash(substituted) },
              },
              logical,
              sourceArchive,
            ),
          /Producer original digest differs/u,
        );
        writeFileSync(path, raw);
      }
    }
    const reusedPackage = join(reused, "build-package.json");
    const producerBytes = readFileSync(reusedPackage);
    unlinkSync(reusedPackage);
    assert.throws(
      () =>
        retainPromotedManifest(
          reused,
          promoted,
          manifestBytes,
          Buffer.alloc(0),
        ),
      { code: "ENOENT" },
    );
    assert.ok(!readdirSync(reused).includes("build-manifest.json"));
    writeFileSync(reusedPackage, producerBytes);
    retainPromotedManifest(reused, promoted, manifestBytes, proof);
    assert.deepEqual(readFileSync(reusedPackage), producerBytes);
    assert.deepEqual(
      readFileSync(join(reused, "build-manifest.json")),
      manifestBytes,
    );
    const distributionName = "distribution-evidence.json";
    const originalDirectory = join(
      reused,
      "qualification-evidence",
      "release-distribution-2",
    );
    mkdirSync(originalDirectory, { recursive: true });
    const originalDistribution = readFileSync(join(input, distributionName));
    writeFileSync(
      join(originalDirectory, distributionName),
      originalDistribution,
    );
    for (const { name } of completeDistribution.payloads)
      writeFileSync(
        join(originalDirectory, name),
        readFileSync(join(input, name)),
      );
    const reusedOutput = join(reused, "reused-distribution");
    await reuseDistributionEvidence(reused, reusedOutput);
    const reusedInventory = JSON.parse(
      readFileSync(join(reusedOutput, distributionName)),
    );
    assert.equal(
      reusedInventory.reused.manifestSha256,
      qualified.manifestSha256,
    );
    assert.deepEqual(
      readFileSync(join(reusedOutput, "build-distribution-evidence.json")),
      originalDistribution,
    );
    for (const { name } of completeDistribution.payloads)
      assert.deepEqual(
        readFileSync(join(reusedOutput, name)),
        readFileSync(join(input, name)),
      );
    await verifyRetainedDistributionNpmGraphs(promoted, reusedInventory, {
      directory: reusedOutput,
      sourceDirectory: reused,
      manifestSha256: hash(readFileSync(join(reused, "release-manifest.json"))),
    });
    for (const changed of [
      { ...completeDistribution, releaseQualification: "incomplete" },
      { ...completeDistribution, releaseQualification: undefined },
      {
        ...completeDistribution,
        sourceNpmGraph: { ...completeDistribution.sourceNpmGraph, edges: 0 },
      },
      {
        ...completeDistribution,
        payloads: completeDistribution.payloads.filter(
          ({ name }) => !name.includes("ubuntu"),
        ),
      },
    ]) {
      const bytes = json(changed);
      writeFileSync(join(logical, "distribution-evidence.json"), bytes);
      assert.throws(() =>
        verifyPayloads(
          {
            ...qualified,
            evidence: {
              ...evidence,
              "distribution-evidence.json": hash(bytes),
            },
          },
          logical,
          sourceArchive,
        ),
      );
    }
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      json(completeDistribution),
    );
    const runner = manifest.runtimePolicy.platforms[0];
    const name = `consumer-${runner}-isolated-installation.json`;
    const original = readFileSync(join(logical, name));
    const copied = readFileSync(
      join(logical, `consumer-${runner}-root-installation.json`),
    );
    writeFileSync(join(logical, name), copied);
    const changed = json({
      ...completeDistribution,
      payloads: completeDistribution.payloads.map((record) =>
        record.name === name ? { ...record, sha256: hash(copied) } : record,
      ),
    });
    writeFileSync(join(logical, "distribution-evidence.json"), changed);
    assert.throws(
      () =>
        verifyPayloads(
          {
            ...qualified,
            evidence: {
              ...evidence,
              [name]: hash(copied),
              "distribution-evidence.json": hash(changed),
            },
          },
          logical,
          sourceArchive,
        ),
      /Recipient origin differs/u,
    );
    writeFileSync(join(logical, name), original);
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      json(completeDistribution),
    );
    const assertIndependentRefusal = (changed, originalFiles, reason) => {
      const output = json(changed);
      writeFileSync(join(logical, distributionName), output);
      const index = JSON.parse(
        readFileSync(join(bundle, "release-evidence-manifest.json")),
      );
      index.schemaVersion = 1;
      delete index.assets;
      delete index.evidence;
      writeFileSync(
        join(logical, "release-evidence-manifest.json"),
        json(index),
      );
      try {
        const candidate = {
          ...qualified,
          evidence: {
            ...evidence,
            ...Object.fromEntries(
              changed.payloads.map(({ name, sha256 }) => [name, sha256]),
            ),
            [distributionName]: hash(output),
          },
        };
        assert.throws(
          () => verifyPayloads(candidate, logical, sourceArchive),
          reason,
        );
        assert.throws(
          () => verifyBundle(candidate, logical, sourceArchive),
          reason,
        );
      } finally {
        for (const [file, contents] of originalFiles)
          writeFileSync(join(logical, file), contents);
        writeFileSync(
          join(logical, distributionName),
          json(completeDistribution),
        );
      }
    };
    const inventedCount = structuredClone(completeDistribution);
    inventedCount.recipientNpmGraphs[runner].root.packages = 10_000;
    assertIndependentRefusal(
      inventedCount,
      [],
      /Recipient npm graph differs from its original lock/u,
    );

    const missingDeclarations = structuredClone(completeDistribution);
    const recipientBytes = new Map();
    const replace = (file, value) => {
      const original = readFileSync(join(logical, file));
      recipientBytes.set(file, original);
      const replacement = json(value(JSON.parse(original)));
      writeFileSync(join(logical, file), replacement);
      missingDeclarations.payloads.find(({ name }) => name === file).sha256 =
        hash(replacement);
      return hash(replacement);
    };
    for (const [os, layouts] of Object.entries(
      missingDeclarations.recipientNpmGraphs,
    )) {
      for (const [layout, graph] of Object.entries(layouts)) {
        const prefix = `consumer-${os}-${layout}`;
        const wrapper = `node_modules/${core.package}`;
        const lockSha256 = replace(`${prefix}-package-lock.json`, (lock) => {
          const { version, integrity, resolved } = lock.packages[wrapper];
          lock.packages = {
            "": lock.packages[""],
            [wrapper]: { version, integrity, resolved },
          };
          return lock;
        });
        const bomSha256 = replace(`${prefix}.cdx.json`, (bom) => {
          const root = bom.metadata.component["bom-ref"];
          const installed = bom.components.find(
            ({ name }) => name === core.package,
          );
          const reference = installed["bom-ref"];
          bom.components = [installed];
          bom.dependencies = [
            { ref: root, dependsOn: [reference] },
            { ref: reference, dependsOn: [] },
          ];
          return bom;
        });
        graph.packages = graph.identities = 1;
        graph.originSha256 = replace(
          `${prefix}-installation.json`,
          (receipt) => ({ ...receipt, lockSha256, bomSha256 }),
        );
      }
    }
    assertIndependentRefusal(
      missingDeclarations,
      recipientBytes,
      /Recipient core dependencies differ from the immutable packed package/u,
    );

    const withoutProof = { ...evidence };
    delete withoutProof["wasm-embedded-rust-audit.json.gz"];
    assert.throws(() =>
      verifyPayloads(
        { ...qualified, evidence: withoutProof },
        logical,
        sourceArchive,
      ),
    );
    const missingEdges = json({ ...coreBom, dependencies: [] });
    const coreName = "core-distribution.cdx.json";
    writeFileSync(join(logical, coreName), missingEdges);
    const modifiedDistribution = json({
      ...completeDistribution,
      payloads: completeDistribution.payloads.map((entry) =>
        entry.name === coreName
          ? { ...entry, sha256: hash(missingEdges) }
          : entry,
      ),
    });
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      modifiedDistribution,
    );
    assert.throws(
      () =>
        verifyPayloads(
          {
            ...qualified,
            evidence: {
              ...evidence,
              [coreName]: hash(missingEdges),
              "distribution-evidence.json": hash(modifiedDistribution),
            },
          },
          logical,
          sourceArchive,
        ),
      /dependency relationships differ/u,
    );
    writeFileSync(join(logical, coreName), json(coreBom));
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      json(completeDistribution),
    );
    unlinkSync(join(logical, "recipient-rust-audit.json.gz"));
    assert.throws(() => verifyPayloads(qualified, logical, sourceArchive), {
      code: "ENOENT",
    });
  },
);

test(
  "the single private inspection requires the acknowledged stage and guarded default",
  { skip: missingCorePayload },
  (t) => {
    const { latest, sourceArchive, bundle, qualified } = offlineCorePayload(t, {
      channel: "latest",
    });
    verifyBundle(qualified, bundle, sourceArchive);
    const attempt = (args, options = latest.options) => {
      let result;
      assert.equal(
        checkStagedTarball(args, {
          ...options,
          report: (value) => {
            result = value;
          },
        }),
        1,
      );
      return result.reason;
    };
    const args = [...latest.args];
    assert.match(attempt(args.slice(0, 6)), /original acknowledged stage/u);
    args[4] = "pilot";
    assert.match(attempt(args.slice(0, 6)), /original acknowledged stage/u);
    assert.match(attempt(args), /Recorded release channel differs/u);
    args[4] = "latest";
    assert.match(
      attempt(args, {
        ...latest.options,
        now: () => Date.parse("2026-12-03T00:00:10Z"),
      }),
      /predates the authenticated review or stage acknowledgement/u,
    );
    args[3] = "dbbc0e2d-8554-48b9-a5b9-5be54d700fea";
    assert.match(
      attempt(args),
      /ID differs from the original acknowledgement/u,
    );
    assert.match(
      attempt(latest.args, {
        ...latest.options,
        tags: () => ({ latest: "4.0.0" }),
      }),
      /Unexpected latest/u,
    );
    assert.match(
      attempt(latest.args, { ...latest.options, gh: () => '{"id":100}' }),
      /GitHub latest changed/u,
    );
    const tarball = readFileSync(args[5]);
    tarball[0] ^= 1;
    writeFileSync(args[5], tarball);
    assert.match(
      attempt(latest.args, {
        ...latest.options,
        tags: () => assert.fail("Wrong bytes precede tags"),
      }),
      /Expected values/u,
    );
    tarball[0] ^= 1;
    writeFileSync(args[5], tarball);
    writeFileSync(
      join(args[6], "staging-journal/core.jsonl"),
      latest.journal.toString("utf8").split("\n")[0] + "\n",
    );
    assert.match(attempt(latest.args), /no acknowledged stage ID/u);
  },
);

test(
  "an interrupted core stage keeps only its separately authenticated original review",
  { skip: missingCorePayload },
  (t) => {
    const ordinary = offlineCorePayload(t);
    const stagedRecord = (value) =>
      JSON.parse(
        readFileSync(join(value.input, "stage-core-reconciliation.json")),
      );
    assert.equal(stagedRecord(ordinary).originalReview, undefined);
    assert.equal(ordinary.staged.check.tag, "pilot");
    const logical = join(ordinary.scratch, "pilot-late-check");
    materializeReleaseBundle(
      ordinary.qualified,
      ordinary.bundle,
      logical,
      ordinary.sourceArchive,
    );
    const acceptancePath = join(logical, "release-acceptance.json");
    const acceptance = JSON.parse(readFileSync(acceptancePath));
    acceptance.stagedTarballCheck.checkedAt = "2026-12-03T00:06:00Z";
    const raw = json(acceptance);
    const late = structuredClone(ordinary.qualified);
    late.evidence["release-acceptance.json"] = hash(raw);
    writeFileSync(acceptancePath, raw);
    writeFileSync(join(logical, "qualification.json"), json(late));
    assert.throws(
      () => verifyPayloads(late, logical, ordinary.sourceArchive),
      /Private stage inspection must precede public registry/u,
    );

    const recovered = offlineCorePayload(t, {
      channel: "latest",
      renewedReview: true,
    });
    const original = readFileSync(
      join(recovered.staged.args[6], "provider/release-review.json"),
      "utf8",
    );
    assert.equal(stagedRecord(recovered).originalReview, original);
    assert.notEqual(hash(original), recovered.qualified.decision.reviewSha256);
    assert.equal(hash(original), recovered.qualified.origins[0].reviewSha256);
    assert.ok(
      Date.parse(recovered.staged.check.checkedAt) <
        Date.parse(
          JSON.parse(readFileSync(join(recovered.input, "release-review.json")))
            .acceptedAt,
        ),
    );
    verifyBundle(
      recovered.qualified,
      recovered.bundle,
      recovered.sourceArchive,
    );
  },
);

test(
  "every latest registry report is attached to its own host and authenticated publication job",
  { skip: missingCorePayload },
  (t) => {
    const { scratch, input, bundle, qualified, sourceArchive } =
      offlineCorePayload(t, { channel: "latest" });
    const manifest = JSON.parse(
      readFileSync(join(input, "release-manifest.json")),
    );
    const names = manifest.qualificationMatrix.os.map(
      (runner) =>
        "registry-" + runner + "-" + manifest.runtimePolicy.reference + ".json",
    );
    const windows = names.find((name) => name.startsWith("registry-windows"));
    const linux = names.find((name) => name.startsWith("registry-ubuntu"));
    const logical = join(scratch, "latest-registry-logical");
    materializeReleaseBundle(qualified, bundle, logical, sourceArchive);
    const laneFile = join(logical, windows);
    const original = readFileSync(laneFile);
    const reconciliation = "stage-core-reconciliation.json";
    const originalReconciliation = readFileSync(join(logical, reconciliation));
    const other = JSON.parse(readFileSync(join(logical, linux)));
    for (const [edit, refusal] of [
      [
        (report) => {
          delete report.publicLatest;
        },
        /Missing public latest observation/u,
      ],
      [
        (report) => {
          report.publicLatest = other.publicLatest;
        },
        /another producing job/u,
      ],
      [
        (report) => {
          report.publicLatest.observedAt = "2026-12-03T00:02:20Z";
        },
        /outside the original registry job/u,
      ],
      [
        (report) => {
          report.publicLatest.version = "3.0.4";
        },
        /differs from the approved version/u,
      ],
      [
        (report) => {
          report.publicLatest.originsSha256 = "d".repeat(64);
        },
        /another approved stage/u,
      ],
    ]) {
      const report = JSON.parse(original);
      edit(report);
      const rewritten = json(report);
      writeFileSync(laneFile, rewritten);
      const changed = structuredClone(qualified);
      changed.reports[windows].sha256 = hash(rewritten);
      const adjusted = JSON.parse(originalReconciliation);
      adjusted.reports[windows] = changed.reports[windows].sha256;
      const reconciliationBytes = json(adjusted);
      writeFileSync(join(logical, reconciliation), reconciliationBytes);
      changed.evidence[reconciliation] = hash(reconciliationBytes);
      assert.throws(
        () => verifyPayloads(changed, logical, sourceArchive),
        refusal,
      );
    }
    writeFileSync(laneFile, original);
    writeFileSync(join(logical, reconciliation), originalReconciliation);
    const acceptanceFile = join(logical, "release-acceptance.json");
    const acceptanceBytes = readFileSync(acceptanceFile);
    for (const [field, value, refusal] of [
      [
        "stageId",
        "dbbc0e2d-8554-48b9-a5b9-5be54d700fea",
        /stage ID differs from the original acknowledgement/u,
      ],
      [
        "checkedAt",
        "1970-01-01T00:00:00Z",
        /predates the authenticated review or stage acknowledgement/u,
      ],
      [
        "checkedAt",
        "2026-12-03T00:00:10Z",
        /predates the authenticated review or stage acknowledgement/u,
      ],
      [
        "checkedAt",
        "2026-12-03T00:03:00Z",
        /Private stage inspection must precede public registry/u,
      ],
    ]) {
      const tampered = JSON.parse(acceptanceBytes);
      tampered.stagedTarballCheck[field] = value;
      const tamperedBytes = json(tampered);
      writeFileSync(acceptanceFile, tamperedBytes);
      const wrongCheck = structuredClone(qualified);
      wrongCheck.evidence["release-acceptance.json"] = hash(tamperedBytes);
      writeFileSync(join(logical, "qualification.json"), json(wrongCheck));
      assert.throws(
        () => verifyPayloads(wrongCheck, logical, sourceArchive),
        refusal,
      );
    }
    writeFileSync(acceptanceFile, acceptanceBytes);
    writeFileSync(join(logical, "qualification.json"), json(qualified));
    const providerFile = join(logical, "publication-provider.json");
    const provider = JSON.parse(readFileSync(providerFile));
    const reports = new Map(
      names.map((name) => [
        name,
        JSON.parse(readFileSync(join(logical, name))),
      ]),
    );
    const reference = reports.get(windows);
    const originalTime = reference.publicLatest.observedAt;
    reference.publicLatest.observedAt = "2026-12-03T00:04:30.100Z";
    verifyRegistryLatest(manifest, qualified.originsSha256, provider, reports);
    reference.publicLatest.observedAt = "2026-12-03T00:04:31.000Z";
    assert.throws(
      () =>
        verifyRegistryLatest(
          manifest,
          qualified.originsSha256,
          provider,
          reports,
        ),
      /outside the original registry job/u,
    );
    reference.publicLatest.observedAt = originalTime;
    const rerun = structuredClone(provider);
    rerun.run.run_attempt = 2;
    for (const job of rerun.jobs.jobs) {
      job.run_attempt = 2;
      if (job.check_run_url) job.check_run_url = job.check_run_url + "0";
    }
    verifyRegistryLatest(manifest, qualified.originsSha256, rerun, reports);
    rerun.jobs.jobs.find(
      ({ name }) => name === provider.registryLatestJobs[windows].name,
    ).runner_id++;
    assert.throws(
      () =>
        verifyRegistryLatest(manifest, qualified.originsSha256, rerun, reports),
      /stale job execution/u,
    );
    delete provider.registryLatestJobs[windows];
    writeFileSync(providerFile, json(provider));
    assert.throws(
      () => verifyPayloads(qualified, logical, sourceArchive),
      /authenticated registry latest jobs/u,
    );
  },
);

test(
  "the public tuple passes the approved origin to the Windows reference report",
  {
    skip:
      missingCorePayload ||
      (process.platform !== "win32" &&
        "This test exercises the Windows host lane"),
  },
  async (t) => {
    const f = offlineCorePayload(t, { channel: "latest" });
    const directory = join(f.scratch, "registry-only-inputs");
    mkdirSync(directory);
    for (const name of ["release-manifest.json", "publication-origins.json"])
      copyFileSync(join(f.input, name), join(directory, name));
    writeFileSync(
      join(directory, "continuation.json"),
      json({
        manifestSha256: f.qualified.manifestSha256,
        origins: f.latest.origins,
        schemaVersion: 2,
        originsSha256: f.qualified.originsSha256,
      }),
    );
    const manifest = JSON.parse(
      readFileSync(join(f.input, "release-manifest.json")),
    );
    const windows = manifest.qualificationMatrix.os.find((os) =>
      os.startsWith("windows"),
    );
    const ubuntu = manifest.qualificationMatrix.os.find((os) =>
      os.startsWith("ubuntu"),
    );
    const report = JSON.parse(
      readFileSync(
        join(
          f.input,
          "registry-" + windows + "-" + process.versions.node + ".json",
        ),
      ),
    );
    const expected = report.publicLatest;
    delete report.publicLatest;
    const env = {
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_WORKFLOW_REF:
        repository + "/.github/workflows/release-registry.yml@refs/heads/main",
      GITHUB_JOB: "registry",
      GITHUB_SHA: f.qualified.source,
      GITHUB_ACTOR: "maksymshostak",
      GITHUB_TRIGGERING_ACTOR: "maksymshostak",
      REGISTRY_CHECK_RUN_ID: expected.checkRunId,
      REGISTRY_OS: windows,
      MANIFEST_SHA: f.qualified.manifestSha256,
      ORIGINS_SHA: f.qualified.originsSha256,
    };
    const options = {
      env,
      command(_exe, args) {
        assert.ok(args.includes("--provenance"));
        assert.equal(
          args[args.indexOf("--latest-origins-sha") + 1],
          expected.originsSha256,
        );
      },
    };
    verifyPublicTuple(directory, "registry-report.json", options);
    assert.throws(
      () =>
        verifyPublicTuple(directory, "registry-report.json", {
          ...options,
          env: { ...env, GITHUB_TRIGGERING_ACTOR: "unrelated" },
        }),
      /Only the owner/u,
    );
    const expectedEndpoint =
      "https://registry.npmjs.org/-/package/%40hadden-industries%2Fmarkdown-quality/dist-tags";
    const observe = (os, latest) =>
      readRegistryLatest(manifest, expected.originsSha256, {
        env: { ...env, REGISTRY_OS: os },
        lookup: async (url) => {
          assert.equal(url, expectedEndpoint);
          return { status: 200, metadata: { latest } };
        },
        now: () => Date.parse(expected.observedAt),
      });
    if (process.versions.node === manifest.runtimePolicy.reference) {
      assert.deepEqual(await observe(windows, expected.version), expected);
      await assert.rejects(observe(ubuntu, expected.version), /another host/u);
      await assert.rejects(
        observe(windows, "3.0.4"),
        /differs from the approved version/u,
      );
    } else assert.equal(await observe(windows, expected.version), undefined);
  },
);
