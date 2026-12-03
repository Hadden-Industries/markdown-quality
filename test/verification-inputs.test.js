// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  admitVerificationArchives,
  admitVerificationJsonGeneration,
} from "../scripts/verify-inputs.js";
import {
  nodeSupport,
  resolveQualificationMatrix,
} from "../scripts/node-matrix.js";
import { repositoryPython } from "../scripts/python-target.js";

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "mq-verification-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("ordinary installed tests preserve a real failing pack's exit and clean their shared workspace", (t) => {
  const directory = scratch(t);
  const command = fileURLToPath(
    new URL("../scripts/verify.js", import.meta.url),
  );
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          !/^MARKDOWN_QUALITY_(?:FROZEN_|WASM_BUILD_DIRECTORY)/u.test(name),
      ),
    ),
    VIRTUAL_ENV: dirname(dirname(repositoryPython(process.cwd()))),
    TEMP: directory,
    TMP: directory,
    TMPDIR: directory,
  };
  const failed = spawnSync(process.execPath, [command, "--test"], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000,
  });
  assert.ifError(failed.error);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /Provide MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY/u);
  assert.match(failed.stderr, /installed-diagnostic\.js pack/u);
  assert.deepEqual(readdirSync(directory), []);
});

test("a real checkout refuses a frozen manifest for another source or runtime policy", (t) => {
  const root = resolve(process.cwd());
  const archives = scratch(t);
  const version = "4.0.0";
  const matrix = resolveQualificationMatrix();
  const [head, tree] = execFileSync(
    "git",
    ["rev-parse", "HEAD", "HEAD^{tree}"],
    { encoding: "utf8" },
  )
    .trim()
    .split(/\r?\n/u);
  const fixture = {
    version,
    source: { clean: true, head, tree },
    runtimePolicy: nodeSupport,
    qualificationMatrix: matrix,
  };
  const path = join(archives, "release-manifest.json");
  const check = () =>
    admitVerificationArchives({ root, archives, version, matrix });
  writeFileSync(
    path,
    JSON.stringify({
      ...fixture,
      source: { ...fixture.source, head: "0".repeat(40) },
    }),
  );
  assert.throws(check, /requested source commit/u);
  writeFileSync(
    path,
    JSON.stringify({
      ...fixture,
      runtimePolicy: { ...nodeSupport, reference: "26.0.0" },
    }),
  );
  assert.throws(check, /policy differs from this source/u);
});

test("a full run refuses an active JSON cache from a different frozen generation", (t) => {
  const root = scratch(t);
  const cache = join(root, "dist", "json-qualification-v4");
  mkdirSync(cache, { recursive: true });
  const manifest = { version: "4.0.0", source: { head: "a".repeat(40) } };
  const required = Buffer.from(JSON.stringify(manifest) + "\n");
  writeFileSync(
    join(cache, "release-manifest.json"),
    JSON.stringify({ ...manifest, source: { head: "b".repeat(40) } }),
  );
  assert.throws(
    () => admitVerificationJsonGeneration({ root, manifest, bytes: required }),
    /active JSON cache differs from the frozen archive generation/u,
  );
});
