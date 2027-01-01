// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, {
  existsSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as api from "../src/quality.js";
import {
  inspectCandidateData,
  stagedDataDigest,
} from "../src/candidate-staging.js";
import { canonicalJson } from "../src/contracts.js";
import { consumer } from "./helpers.js";
import { coreQualificationFixture } from "./qualification-host.js";

const profile = {
  schemaVersion: 4,
  requiredConsecutiveSamples: 2,
  executionTimeoutMs: 30000,
  sampleTimeoutMs: 60000,
  maxObservedMemoryBytes: 536870912,
  maxNodeOldGenerationMiB: 256,
  maxOutputBytes: 8388608,
  maxRequestBytes: 8388608,
  maxStagedDataBytes: 134217728,
  maxStagedEntries: 100000,
  analyzerLimits: {},
  runtimes: {
    node: { file: ".node-version" },
    python: { file: ".python-version" },
  },
};

test("candidate inventory stops at the first excess entry and closes on cancellation", (t) => {
  const root = mkdtempSync(join(tmpdir(), "candidate-inventory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["z.txt", "B.md", "Alpha.md", "private.tmp", "q.txt"])
    writeFileSync(join(root, name), name);
  const open = fs.opendirSync;
  const streams = [];
  try {
    fs.opendirSync = (...args) => {
      const directory = open(...args);
      const read = directory.readSync.bind(directory);
      const close = directory.closeSync.bind(directory);
      const stream = { reads: 0, closes: 0 };
      streams.push(stream);
      directory.readSync = () => {
        stream.reads++;
        return read();
      };
      directory.closeSync = () => {
        stream.closes++;
        return close();
      };
      return directory;
    };
    syncBuiltinESMExports();
    const inspect = (maxStagedEntries, checkpoint) =>
      inspectCandidateData(root, { ...profile, maxStagedEntries }, checkpoint);
    assert.throws(() => inspect(2), { code: "STAGING_LIMIT" });
    assert.deepEqual(streams, [{ reads: 3, closes: 1 }]);
    const expired = new Error("deadline");
    assert.throws(
      () =>
        inspect(null, () => {
          if (streams[1]?.reads === 1) throw expired;
        }),
      (error) => error === expired,
    );
    assert.deepEqual(streams[1], { reads: 1, closes: 1 });
    assert.deepEqual(
      inspect(5).records.map(({ path }) => path),
      ["Alpha.md", "B.md", "private.tmp", "q.txt", "z.txt"],
    );
    assert.deepEqual(streams[2], { reads: 6, closes: 1 });
    // SHA-256 of the five ordered file headers and their literal name bytes.
    assert.equal(
      stagedDataDigest(root, { ...profile, maxStagedEntries: null }),
      "a79aa015e03c0565c1220c84ecbbd8fb0c13289af8c8c02a81cda63bce7c6383",
    );
  } finally {
    fs.opendirSync = open;
    syncBuiltinESMExports();
  }
});

test("trusted staging treats candidate code/config as data and binds every staged byte", async (t) => {
  assert.equal(typeof api.stageCandidateData, "function");
  assert.equal(api.stageCandidate, undefined);
  const trustedRoot = consumer(
    t,
    { ".node-version": process.versions.node, ".python-version": "3.15.0" },
    { exclude: ["docs/reviews/*"] },
  );
  writeFileSync(
    join(trustedRoot, ".markdown-quality-execution.json"),
    JSON.stringify({ ...profile, ...coreQualificationFixture(trustedRoot) }),
  );
  const candidateRoot = consumer(t, {
    "README.md": "Alpha.\n",
    "docs/reviews/nested/bad.md": Buffer.from([0xff]),
    "candidate.js": "throw new Error('Candidate script ran');",
    ".gitignore": "README.md\n",
  });
  writeFileSync(
    join(candidateRoot, ".markdown-quality.json"),
    "candidate controls must not parse",
  );
  const scratch = consumer(t);
  const outputRoot = join(scratch, "staged");
  const staging = api.stageCandidateData({
    candidateRoot,
    trustedRoot,
    outputRoot,
  });
  if (process.platform === "win32") {
    const inspect = `
      $ErrorActionPreference = 'Stop'
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $fullControl = [Security.AccessControl.FileSystemRights]::FullControl
      function Assert-OwnerAccess($Descriptor, $Subject) {
        $rights = 0
        foreach ($rule in $Descriptor.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
          if ($rule.IdentityReference.Value -ne $sid -or $rule.AccessControlType -ne 'Allow') {
            throw "$Subject has an unexpected access entry for $($rule.IdentityReference.Value) ($($rule.AccessControlType))"
          }
          if (!($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
            $rights = $rights -bor $rule.FileSystemRights
          }
        }
        if (($rights -band $fullControl) -ne $fullControl) {
          throw "$Subject does not give the running user full access"
        }
      }
      $acl = [IO.Directory]::GetAccessControl('${outputRoot.replaceAll("'", "''")}')
      if (!$acl.AreAccessRulesProtected) { throw 'Staging directory still inherits access' }
      Assert-OwnerAccess $acl 'Staging directory'
      $leaf = [IO.File]::GetAccessControl('${join(outputRoot, "candidate.js").replaceAll("'", "''")}')
      Assert-OwnerAccess $leaf 'Staged candidate file'
    `;
    execFileSync(
      join(
        process.env.SystemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", inspect],
      { timeout: 15000, windowsHide: true },
    );
  } else {
    assert.equal(statSync(outputRoot).mode & 0o777, 0o700);
    assert.equal(
      statSync(join(outputRoot, "candidate.js")).mode & 0o777,
      0o600,
    );
  }
  assert.equal(
    staging.configPath,
    ".markdown-quality-trusted-inputs/policy.json",
  );
  assert.equal(staging.configurationSource.kind, "file");
  const snapshot = readFileSync(join(outputRoot, staging.configPath), "utf8");
  // The snapshot is the canonical complete effective trusted configuration, not a byte copy.
  assert.notEqual(
    snapshot,
    readFileSync(join(trustedRoot, ".markdown-quality.json"), "utf8"),
  );
  const effective = JSON.parse(snapshot);
  assert.equal(snapshot, canonicalJson(effective) + "\n");
  assert.equal(effective.schemaVersion, 4);
  assert.deepEqual(effective.exclude, ["docs/reviews/*"]);
  const result = await api.executeQualityRequest({
    mode: "check",
    root: outputRoot,
    config: staging.configPath,
    analyzerLimits: staging.profile.analyzerLimits,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.operationStatus, "completed");
  assert.deepEqual(result.selection.files, ["README.md"]);
  assert.equal(
    result.selection.omissions[0].path,
    "docs/reviews/nested/bad.md",
  );
  assert.equal(
    readFileSync(join(outputRoot, "candidate.js"), "utf8"),
    "throw new Error('Candidate script ran');",
  );
  assert.equal(
    existsSync(join(candidateRoot, ".markdown-quality-trusted-inputs")),
    false,
  );
  assert.throws(
    () =>
      api.stageCandidateData({
        candidateRoot,
        trustedRoot,
        outputRoot: join(candidateRoot, "staged"),
      }),
    { code: "UNSAFE_STAGING" },
  );
});

test("trusted absence of configuration stages package defaults and keeps candidate policy as data", async (t) => {
  const trustedRoot = mkdtempSync(join(tmpdir(), "markdown-quality-trusted-"));
  t.after(() => rmSync(trustedRoot, { recursive: true, force: true }));
  writeFileSync(join(trustedRoot, ".node-version"), process.versions.node);
  writeFileSync(join(trustedRoot, ".python-version"), "3.15.0");
  writeFileSync(
    join(trustedRoot, ".markdown-quality-execution.json"),
    JSON.stringify({ ...profile, ...coreQualificationFixture(trustedRoot) }),
  );
  // json-identity-contract: bytes; owner: candidate staging fixture; reason: The staged candidate file must retain these exact serialized bytes as data.
  const candidateConfig = JSON.stringify({
    lint: { "quality/non-nfc-prose": "off" },
  });
  const candidateRoot = consumer(t, { "README.md": "Alpha.\n" });
  writeFileSync(join(candidateRoot, ".markdown-quality.json"), candidateConfig);
  const reference = mkdtempSync(join(tmpdir(), "markdown-quality-default-"));
  t.after(() => rmSync(reference, { recursive: true, force: true }));
  writeFileSync(join(reference, "package.json"), "{}");
  const defaults = await api.executeQualityRequest({
    mode: "inspect",
    root: reference,
  });
  const scratch = consumer(t);
  const outputRoot = join(scratch, "staged");
  const staging = api.stageCandidateData({
    candidateRoot,
    trustedRoot,
    outputRoot,
  });
  assert.equal(staging.configurationSource.kind, "default-absent");
  assert.equal(staging.configurationSource.bytesSha256, null);
  const snapshot = readFileSync(join(outputRoot, staging.configPath), "utf8");
  assert.deepEqual(JSON.parse(snapshot), defaults.configuration);
  // The candidate file is staged only as opaque data, never as policy.
  assert.equal(
    readFileSync(join(outputRoot, ".markdown-quality.json"), "utf8"),
    candidateConfig,
  );
  const result = await api.executeQualityRequest({
    mode: "check",
    root: outputRoot,
    config: staging.configPath,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(
    result.effectiveConfigurationSha256,
    defaults.effectiveConfigurationSha256,
  );
});

test("trusted staging rejects reserved inputs, links and admission overflow before checking", (t) => {
  assert.equal(typeof api.stageCandidateData, "function");
  const trustedRoot = consumer(t, {
    ".node-version": process.versions.node,
    ".python-version": "3.15.0",
  });
  const trustedProfile = {
    ...profile,
    ...coreQualificationFixture(trustedRoot),
  };
  writeFileSync(
    join(trustedRoot, ".markdown-quality-execution.json"),
    JSON.stringify({ ...trustedProfile, maxStagedDataBytes: 4 }),
  );
  const candidateRoot = consumer(t, { "README.md": "Alpha.\n" });
  const scratch = consumer(t);
  assert.throws(
    () =>
      api.stageCandidateData({
        candidateRoot,
        trustedRoot,
        outputRoot: join(scratch, "staged"),
      }),
    { code: "STAGING_LIMIT" },
  );
  assert.equal(existsSync(join(scratch, "staged")), false);
  writeFileSync(
    join(trustedRoot, ".markdown-quality-execution.json"),
    JSON.stringify(trustedProfile),
  );
  mkdirSync(join(candidateRoot, ".markdown-quality-trusted-inputs"));
  assert.throws(
    () =>
      api.stageCandidateData({
        candidateRoot,
        trustedRoot,
        outputRoot: join(scratch, "reserved"),
      }),
    { code: "RESERVED_PATH" },
  );
  const linkedSource = consumer(t, { "README.md": "Alpha.\n" });
  symlinkSync(
    trustedRoot,
    join(linkedSource, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(
    () =>
      api.stageCandidateData({
        candidateRoot: linkedSource,
        trustedRoot,
        outputRoot: join(scratch, "linked"),
      }),
    { code: "UNSAFE_STAGING" },
  );
});
