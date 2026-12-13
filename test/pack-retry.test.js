// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { resolveQualificationMatrix } from "../scripts/node-matrix.js";
import { packRelease, wasmBuildEvidence } from "../scripts/pack.js";
import { digest } from "../src/contracts.js";
import { consumer } from "./helpers.js";

const snapshot = (root) =>
  Object.fromEntries(
    readdirSync(root)
      .sort()
      .map((name) => [name, digest(readFileSync(join(root, name)))]),
  );

const originals = process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY;
const missingOriginals =
  !originals && "Requires the canonical WASM producer originals";

test(
  "the packer binds source and ABI identities to the original WASM build",
  { skip: missingOriginals },
  () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../assets/tool-manifest.json", import.meta.url)),
    );
    assert.ok(
      wasmBuildEvidence(originals, manifest)["wasm-build-evidence.json"],
    );
    for (const mutate of [
      ({ engine }) => {
        engine.patchSha256 = "a".repeat(64);
      },
      ({ engine }) => {
        engine.build.cargoLockSha256 = "b".repeat(64);
      },
      ({ engine }) => {
        engine.build.rustCommit = "c".repeat(40);
      },
      ({ engine }) => {
        engine.exports = engine.exports.slice(1);
      },
      ({ engine }) => {
        engine.memory.initialPages++;
      },
    ]) {
      const changed = structuredClone(manifest);
      mutate(changed);
      assert.throws(
        () => wasmBuildEvidence(originals, changed),
        /differ from the staged engine/u,
      );
    }
  },
);

test(
  "the core packer reuses an intact generation and preserves conflicting evidence",
  {
    skip:
      !process.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES &&
      "Requires an exact clean producer revision",
  },
  async (t) => {
    const root = consumer(t);
    const output = join(root, "archives");
    const matrix = resolveQualificationMatrix();
    mkdirSync(output);
    const first = packRelease(output);
    assert.deepEqual(first.qualificationMatrix, matrix);
    const originals = snapshot(output);
    assert.deepEqual(packRelease(output, matrix), first);
    assert.deepEqual(snapshot(output), originals);
    const changedMatrix = {
      ...matrix,
      node: matrix.node.filter((version, index) => index !== 1),
    };
    assert.throws(
      () => packRelease(output, changedMatrix),
      /different producer inputs/u,
    );
    assert.deepEqual(snapshot(output), originals);

    const sbom = join(output, first.sbom.filename);
    const original = readFileSync(sbom);
    writeFileSync(sbom, Buffer.concat([original, Buffer.from("\n")]));
    const damaged = snapshot(output);
    assert.throws(
      () => packRelease(output, matrix),
      /Retained source SBOM differs/u,
    );
    assert.deepEqual(snapshot(output), damaged);

    const incomplete = join(root, "incomplete");
    mkdirSync(incomplete);
    writeFileSync(
      join(incomplete, "historic.txt"),
      "previous unrelated archive\n",
    );
    const unrelated = snapshot(incomplete);
    assert.throws(
      () => packRelease(incomplete, matrix),
      /incomplete or unrelated/u,
    );
    assert.deepEqual(snapshot(incomplete), unrelated);

    const race = join(root, "concurrent");
    const run = () =>
      promisify(execFile)(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { packRelease } from "./scripts/pack.js";
import { resolveQualificationMatrix } from "./scripts/node-matrix.js";
console.log(JSON.stringify(packRelease(process.argv[1], resolveQualificationMatrix())));`,
          race,
        ],
        {
          cwd: fileURLToPath(new URL("../", import.meta.url)),
          windowsHide: true,
          timeout: 120_000,
        },
      );
    const manifests = (await Promise.all([run(), run()])).map(({ stdout }) =>
      JSON.parse(stdout),
    );
    assert.deepEqual(manifests[0], manifests[1]);
    assert.equal(
      digest(readFileSync(join(race, first.sbom.filename))),
      manifests[0].sbom.sha256,
    );
    assert.deepEqual(
      readdirSync(root).filter((name) =>
        name.startsWith(".markdown-quality-release-"),
      ),
      [],
    );
  },
);
