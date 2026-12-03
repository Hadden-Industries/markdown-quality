// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { native } from "../scripts/commands.js";
import {
  hash,
  releaseNames,
  verifyBundle,
  verifyPayloads,
  verifyQualification,
} from "../scripts/release-assets.js";
import { repositoryPython } from "../scripts/python-target.js";
import { retainPromotedManifest } from "../scripts/release-reuse.js";
import {
  reuseDistributionEvidence,
  verifyRetainedDistributionNpmGraphs,
} from "../scripts/release-reuse-evidence.js";
import { repository } from "../scripts/release-identity.js";
import { releaseFixture } from "./release-fixture.js";
import {
  missingCorePayload,
  offlineCorePayload,
} from "./release-payload-fixture.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");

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
