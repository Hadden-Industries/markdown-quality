// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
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

test("the normal source test entry needs no private build and the explicit pack still refuses missing originals", (t) => {
  const directory = scratch(t);
  const root = fileURLToPath(new URL("../", import.meta.url));
  const checkout = join(directory, "source-checkout");
  const temporary = join(directory, "temporary");
  mkdirSync(checkout);
  mkdirSync(temporary);
  for (const name of [
    "scripts",
    "src",
    "assets",
    "package.json",
    "package-lock.json",
    ".node-version",
    ".python-version",
  ])
    cpSync(join(root, name), join(checkout, name), { recursive: true });
  mkdirSync(join(checkout, "test"));
  writeFileSync(
    join(checkout, "test", "development.test.js"),
    `import test from 'node:test';
import assert from 'node:assert/strict';
test('genuine development test reached', () => assert.equal(process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY, undefined));
`,
  );
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          name !== "NODE_TEST_CONTEXT" &&
          !/^MARKDOWN_QUALITY_(?:FROZEN_|WASM_BUILD_DIRECTORY)/u.test(name),
      ),
    ),
    VIRTUAL_ENV: dirname(dirname(repositoryPython(root))),
    MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY: join(
      directory,
      "unavailable-originals",
    ),
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
  };
  const run = (args, environment = env) =>
    spawnSync(process.execPath, args, {
      cwd: checkout,
      env: environment,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
    });
  const ordinary = run(["scripts/verify.js", "--test"]);
  assert.ifError(ordinary.error);
  assert.equal(ordinary.status, 0, ordinary.stdout + ordinary.stderr);
  assert.match(ordinary.stderr, /Running source tests/u);
  assert.match(ordinary.stdout, /genuine development test reached/u);
  assert.deepEqual(readdirSync(temporary), []);
  delete env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY;
  env.FROZEN_MATRIX = JSON.stringify(resolveQualificationMatrix());
  const output = join(directory, "missing-original-pack");
  const failed = run(["scripts/installed-diagnostic.js", "pack", output]);
  assert.ifError(failed.error);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /Provide MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY/u);
  assert.ok(!readdirSync(directory).includes("missing-original-pack"));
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
