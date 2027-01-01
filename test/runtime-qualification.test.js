// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { qualifyRuntime } from "../scripts/qualify-runtime.js";
import { consumer } from "./helpers.js";
import { engineIdentity } from "../src/engine-identity.js";
test("runtime cannot select an archived CLI protocol for a current package", (t) => {
  const root = consumer(t);
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  for (const engine of [undefined, { backend: "wasm" }])
    assert.throws(
      () => qualifyRuntime(cli, root, process.env, engine),
      /Runtime backend differs/u,
    );
});
test("real runtime proves exact formatting, literal preservation, convergence and three exit classes", (t) => {
  const root = consumer(t);
  const report = qualifyRuntime(
    fileURLToPath(new URL("../src/cli.js", import.meta.url)),
    root,
    process.env,
    engineIdentity,
  );
  assert.equal(report.node, process.version);
  assert.deepEqual(report.engine, engineIdentity);
  assert.equal(report.formatted.length, 5);
  assert.deepEqual(report.failures, [
    "missing-local-link",
    "invalid-utf8",
    "missing-language",
  ]);
});

test("installed SDK evidence refuses a different full engine even with the normal formatted output", (t) => {
  // Resolve the real SDK from a consumer with an unrelated local comparator.
  // Only the producer's validator may check the installed schema exports.
  const root = consumer(t, {
    "node_modules/ajv/index.js": 'throw new Error("Unexpected consumer Ajv");',
  });
  const scope = join(root, "node_modules", "@hadden-industries");
  mkdirSync(scope);
  const packageLink = join(scope, "markdown-quality");
  const mismatch = structuredClone(engineIdentity);
  mismatch.sourceSha256 = "f".repeat(64);
  symlinkSync(
    fileURLToPath(new URL("../", import.meta.url)),
    packageLink,
    "junction",
  );
  try {
    assert.throws(
      () =>
        qualifyRuntime(
          join(packageLink, "src", "cli.js"),
          root,
          process.env,
          mismatch,
        ),
      /sourceSha256/u,
    );
  } finally {
    unlinkSync(packageLink);
  }
});
