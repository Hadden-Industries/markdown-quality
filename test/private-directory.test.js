// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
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

test(
  "Windows private access replaces an explicit grant on the empty directory",
  { skip: process.platform !== "win32" },
  (t) => {
    const directory = join(consumer(t), "staging ' and command characters &");
    mkdirSync(directory);
    const system = join(process.env.SystemRoot, "System32");
    const systemSid = "S-1-5-18";
    execFileSync(
      join(system, "icacls.exe"),
      [directory, "/grant", `*${systemSid}:(OI)(CI)F`],
      { windowsHide: true },
    );
    function observe(target) {
      return JSON.parse(
        execFileSync(
          join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `
        $ErrorActionPreference = 'Stop'
        $path = $env:MARKDOWN_QUALITY_ACL_TEST_PATH
        $acl = if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        @{
          sid = $sid
          protected = $acl.AreAccessRulesProtected
          trustees = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value })
        } | ConvertTo-Json -Compress
      `,
          ],
          {
            env: { ...process.env, MARKDOWN_QUALITY_ACL_TEST_PATH: target },
            encoding: "utf8",
            timeout: 15000,
            windowsHide: true,
          },
        ),
      );
    }
    assert.ok(observe(directory).trustees.includes(systemSid));
    protectEmptyDirectory(directory);
    const secured = observe(directory);
    assert.equal(secured.protected, true);
    assert.deepEqual(secured.trustees, [secured.sid]);
    const member = join(directory, "candidate.txt");
    writeFileSync(member, "candidate data\n", { flag: "wx" });
    assert.deepEqual(observe(member).trustees, [secured.sid]);
  },
);
