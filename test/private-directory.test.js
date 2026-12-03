// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPrivateDirectory,
  directoryIdentity,
  protectEmptyDirectory,
  verifyPrivateDirectory,
} from "../src/private-directory.js";
import { consumer } from "./helpers.js";

test("live private-directory custody refuses a replaced path and preserves its occupant", (t) => {
  const root = consumer(t);
  const parent = directoryIdentity(root);
  const path = join(root, "staging");
  const retired = join(root, "original-staging");
  const identity = createPrivateDirectory(path);
  assert.equal(directoryIdentity(root), parent);
  assert.doesNotThrow(() => verifyPrivateDirectory(path, identity));
  renameSync(path, retired);
  mkdirSync(path);
  const sentinel = join(path, "sentinel.txt");
  writeFileSync(sentinel, "replacement");
  assert.throws(
    () => verifyPrivateDirectory(path, identity),
    /identity changed/u,
  );
  assert.equal(readFileSync(sentinel, "utf8"), "replacement");
});

test("private access establishment refuses an occupied directory", (t) => {
  const root = consumer(t, { "staging/sentinel.txt": "retained" });
  assert.throws(
    () => protectEmptyDirectory(join(root, "staging")),
    /must be empty/u,
  );
  assert.equal(
    readFileSync(join(root, "staging/sentinel.txt"), "utf8"),
    "retained",
  );
});
