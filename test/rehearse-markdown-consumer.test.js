// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { repositoryPython } from "../scripts/python-target.js";

test("consumer rehearsal verifies historical inputs, matched behavior, and Windows process cleanup", (t) => {
  const fixture = fileURLToPath(
    new URL("./rehearse-markdown-consumer.py", import.meta.url),
  );
  const result = spawnSync(repositoryPython(), ["-I", "-B", fixture], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  t.diagnostic(result.stderr.trim());
});
