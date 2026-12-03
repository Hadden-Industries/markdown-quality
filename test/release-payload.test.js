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
} from "../scripts/release-assets.js";
import { repositoryPython } from "../scripts/python-target.js";
import { retainPromotedManifest } from "../scripts/release-reuse.js";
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

test(
  "the offline one-core payload preserves actual archive and extractor bytes",
  { skip: missingCorePayload },
  (t) => {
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
    const promoted = { ...manifest, promotion: { fixture: true } };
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
    retainPromotedManifest(reused, promoted, manifestBytes, Buffer.alloc(0));
    assert.deepEqual(readFileSync(reusedPackage), producerBytes);
    assert.deepEqual(
      readFileSync(join(reused, "build-manifest.json")),
      manifestBytes,
    );
    for (const changed of [
      { ...completeDistribution, releaseQualification: "incomplete" },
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
