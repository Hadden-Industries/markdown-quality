// SPDX-License-Identifier: AGPL-3.0-only
/** Reopen the two actual installed qualification entry points for a candidate layout. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { cliOptionNames } from "../src/cli-admission.js";
import { hash, releaseBytes } from "./release-bytes.js";
import { readFrozenCoreInputs } from "./frozen-core-inputs.js";
import { snapperEngineIdentityFor } from "../src/snapper-tool.js";
import { releaseContract } from "./release-coordinates.js";

/** Authenticate the exposed package/archive and prepared consumer lock before reading any observations. */
export function installedLayoutContext(archives, consumer, directory) {
  return installedLayoutContextBuilder(
    readFrozenCoreInputs(archives, consumer),
    directory,
    process.version,
    process.platform + "-" + process.arch,
  );
}

export function installedLayoutContextBuilder(
  { release, core, receipt },
  directory,
  node,
  platform,
) {
  const contract = releaseContract(release.version);
  return {
    directory,
    release,
    core,
    receipt,
    node,
    platform,
    engine:
      contract.backend === "first-party"
        ? release.engine
        : snapperEngineIdentityFor(release.wasm),
    qualificationFormat: contract.qualificationSchemaVersions[0],
  };
}

function original(root, member) {
  const bytes = releaseBytes(join(root, member), 8 * 1024 * 1024);
  return { value: JSON.parse(bytes), sha256: hash(bytes), size: bytes.length };
}

function verifyWindow(root, label, producer, engine, context) {
  const { node, platform, lockFile, qualificationFormat } = context;
  const [os, architecture] = platform.split("-");
  const index = original(root, "artifact-index.json").value;
  assert.equal(index.schemaVersion, qualificationFormat);
  assert.equal(index.passed, true);
  assert.equal(index.producerBinding, "trusted-profile");
  assert.deepEqual(index.problems, []);
  const member = (name) => {
    const matches = index.files.filter(({ path }) => path === name);
    assert.equal(
      matches.length,
      1,
      "Missing or duplicate installed evidence original: " + name,
    );
    const observed = original(root, name);
    assert.equal(observed.sha256, matches[0].sha256);
    assert.equal(observed.size, matches[0].size);
    assert.ok(!matches[0].truncated);
    return observed;
  };
  const request = member("request.json");
  const window = member("window.json");
  for (const observed of [request.value, window.value]) {
    assert.equal(observed.schemaVersion, qualificationFormat);
    assert.deepEqual(observed.producer, producer);
    assert.deepEqual(observed.engine, engine);
  }
  assert.equal(
    request.value.workflow?.producerCommitId,
    label === "cli" ? producer.sourceCommitId : undefined,
  );
  assert.equal(
    request.value.profile?.toolchain?.lockFile,
    lockFile,
    "Installed request used a different layout lock path",
  );
  assert.equal(window.value.passed, true);
  assert.equal(window.value.samples.length, 6);
  assert.equal(index.samples.length, 6);
  const receipts = window.value.samples.map((sample, offset) => {
    const indexRecord = index.samples[offset];
    const expected = "sample-" + (offset + 1) + "/receipt.json";
    assert.equal(sample.receiptPath, expected);
    assert.equal(indexRecord.receiptPath, expected);
    assert.equal(indexRecord.complete, true);
    assert.equal(sample.activeDescendants, 0);
    const record = member(expected);
    assert.equal(record.sha256, sample.receiptSha256);
    const actual = record.value;
    assert.equal(actual.schemaVersion, qualificationFormat);
    assert.equal(actual.host.node, node);
    assert.equal(
      actual.host.platform,
      os,
      "Installed receipt names another host platform",
    );
    assert.equal(
      actual.host.architecture,
      architecture,
      "Installed receipt names another host architecture",
    );
    assert.deepEqual(actual.producer, producer);
    assert.deepEqual(actual.engine, engine);
    assert.deepEqual(actual.result.engine, engine);
    if (qualificationFormat === 4) {
      assert.equal(actual.result.schemaVersion, 7);
      assert.equal(
        sample.exitCode,
        0,
        "Installed window sample exit code must be zero",
      );
      assert.equal(
        actual.result.exitCode,
        0,
        "Installed checker receipt exit code must be zero",
      );
    }
    assert.deepEqual(actual.result.selection.files, ["README.md"]);
    assert.deepEqual(actual.result.writtenPaths, []);
    assert.equal(actual.result.operationStatus, "completed");
    assert.equal(actual.candidate.commitId, request.value.candidateCommitId);
    assert.equal(actual.trusted.commitId, request.value.trustedCommitId);
    return record.sha256;
  });
  return {
    requestSha256: request.sha256,
    windowSha256: window.sha256,
    receipts,
  };
}

/** Check the required v5 npm probes, including adjacent convergence pairs.
 * The qualifier's operational evidence is checked separately by verifyWindow.
 */
export function verifyInstalledCommands(layout, records) {
  const root = layout === "root" ? "." : "../..";
  const seen = [];
  const options = cliOptionNames(false);
  const qualificationOptions = cliOptionNames(true);
  for (const [index, { command, exit }] of records.entries()) {
    assert.ok(
      Array.isArray(command) &&
        command.every((arg) => typeof arg === "string") &&
        ["markdown-quality", "markdown-quality-qualify-git"].includes(
          command[0],
        ) &&
        [0, 1, 2].includes(exit),
      "Invalid installed command record",
    );
    const args = [...command];
    if (exit !== 2) {
      const delimiter = args.indexOf("--");
      const beforeFiles = delimiter < 0 ? args : args.slice(0, delimiter);
      const allowed =
        args[0] === "markdown-quality" ? options : qualificationOptions;
      for (const token of beforeFiles) {
        if (!token.startsWith("-") || token === "-") continue;
        assert.ok(
          allowed.has(token.split("=", 1)[0]),
          "Unknown installed command option: " + token,
        );
      }
      // The dependency-only producer assigns IDs from the zero-based case position.
      if (beforeFiles[4] === "--ndjson") {
        assert.equal(
          args[5],
          "--request-id",
          "Missing installed command request ID",
        );
        assert.equal(
          args[6],
          "consumer-" + index,
          "Wrong installed command request ID",
        );
        args.splice(5, 2);
      }
    }
    seen.push([exit, ...args]);
  }
  const requireCase = (exit, ...command) =>
    assert.ok(
      seen.some((args) => isDeepStrictEqual(args, [exit, ...command])),
      "Missing installed command: " + command.join(" "),
    );
  const cli = "markdown-quality";
  for (const bin of [cli, "markdown-quality-qualify-git"])
    for (const args of [[], ["--help"], ["-h"], ["--version"], ["-v"]])
      requireCase(0, bin, ...args);
  for (const command of [
    "check",
    "inspect",
    "inspect-profile",
    "format",
    "normalize",
  ])
    requireCase(0, cli, command, "--help");
  const events = (exit, operation, ...args) =>
    requireCase(exit, cli, operation, "--root", root, "--ndjson", ...args);
  events(0, "check", "--stdin", "--stdin-filepath", "virtual.md");
  events(0, "inspect", "--", "README.md", "docs/literal [1].md");
  events(0, "inspect-profile");
  for (const operation of ["format", "normalize"]) {
    events(0, operation, "--dry-run", "--", "a.md");
    const write = [
      0,
      cli,
      operation,
      "--root",
      root,
      "--ndjson",
      "--write",
      "--",
      "a.md",
    ];
    assert.ok(
      seen.some(
        (args, index) =>
          isDeepStrictEqual(args, write) &&
          isDeepStrictEqual(seen[index + 1], write),
      ),
      "Missing installed command repeat: " + operation,
    );
  }
  events(1, "normalize", "--update-links", "--write", "--", "a.md");
  requireCase(0, cli, "format", "--stdin");
  requireCase(0, cli, "normalize", "--stdin", "--raw");
  requireCase(2, cli, "format", "--write", "--root", root);
  requireCase(2, cli, "check", "--root", root, "--");
  for (const exit of [0, 2])
    requireCase(
      exit,
      cli,
      "format",
      "--write",
      "--root",
      root,
      "--",
      "LICENSE",
    );
  for (const exit of [0, 1])
    requireCase(exit, cli, "check", "--root", root, "--", "a.md");
}

/** Derive compact evidence only from the actual package, SDK and bin test originals. */
export function readInstalledLayoutEvidence(layout, context) {
  assert.ok(["root", "isolated"].includes(layout));
  const {
    directory,
    release,
    core,
    receipt,
    engine,
    node,
    platform,
    qualificationFormat,
  } = context;
  const root = join(directory, platform, node.slice(1), layout);
  const installed = original(root, "package/installed.json");
  const packageResult = installed.value;
  assert.equal(packageResult.layout, layout);
  assert.equal(packageResult.node, node);
  assert.deepEqual(packageResult.fixture, receipt);
  assert.deepEqual(packageResult.engine, engine);
  assert.deepEqual(packageResult.runtime.engine, engine);
  assert.deepEqual(packageResult.installedFiles, core.files);
  assert.equal(
    packageResult.graph.dependencies[core.package].version,
    release.version,
  );
  if (releaseContract(release.version).backend === "first-party")
    verifyInstalledCommands(layout, packageResult.commands);
  else assert.ok(packageResult.commands.length >= 30);
  const producer = {
    packageVersion: release.version,
    sourceCommitId: release.source.head,
    coreArchiveSha256: core.sha256,
    coreArchiveIntegrity: core.integrity,
    lockSha256: receipt.lockSha256,
    engine,
    package: { name: core.package, version: release.version },
    source: release.source,
  };
  const observation = {
    node,
    platform,
    qualificationFormat,
    lockFile:
      layout === "root"
        ? "package-lock.json"
        : "tooling/markdown/package-lock.json",
  };
  return {
    layout,
    platform,
    node,
    source: release.source.head,
    manifestSha256: receipt.manifestSha256,
    coreSha256: core.sha256,
    coreIntegrity: core.integrity,
    lockSha256: receipt.lockSha256,
    packageReceiptSha256: installed.sha256,
    sdk: verifyWindow(
      join(root, "git-qualification/sdk"),
      "sdk",
      producer,
      engine,
      observation,
    ),
    cli: verifyWindow(
      join(root, "git-qualification/cli"),
      "cli",
      producer,
      engine,
      observation,
    ),
  };
}
