// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { spawn, execFileSync } from "node:child_process";
import {
  readFileSync,
  lstatSync,
  realpathSync,
  readSync,
  closeSync,
} from "node:fs";
import { resolve, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readBoundedFile, safePath } from "./consumer-root.js";
import { openRegularFile } from "./regular-file.js";
import {
  createPrivateDirectory,
  directoryIdentity,
  verifyPrivateDirectory,
} from "./private-directory.js";
import {
  qualificationReceiptPath,
  readQualificationFile,
  writeQualificationFile,
} from "./qualification-files.js";
import { readExecutionProfile } from "./execution-profile.js";
import { executionEnvironment } from "./execution.js";
import {
  admitKeys,
  fail,
  decode,
  digest,
  exceeds,
  metadata,
  packageRoot,
} from "./contracts.js";
import {
  manifest,
  resolveSnapperTool,
  snapperEngineIdentity,
} from "./snapper-tool.js";
import { verifySnapperAssets } from "./snapper-assets.js";
import { admitCheckEvidence } from "./result-validation.js";
import { inspectCandidateData } from "./candidate-staging.js";
import { matchesTrustedProducer } from "./qualification-producer.js";

/** Native metadata-only Git reads; verify committed regular-file bytes without
 * status/diff filters, hooks or any candidate program. Linked trees fail closed.
 */
export function checkoutIdentity(root, gitExecutablePath, expected, profile) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(expected ?? ""))
    fail(
      "REVISION_IDENTITY",
      "Expected checkout requires a full Git commit identity.",
    );
  root = resolve(root);
  const rootIdentity = directoryIdentity(root);
  const read = (...args) =>
    execFileSync(
      gitExecutablePath,
      [
        "--no-optional-locks",
        "--no-replace-objects",
        "-c",
        "core.fsmonitor=false",
        "-C",
        root,
        ...args,
      ],
      {
        env: executionEnvironment(),
        timeout: profile.gitTimeoutMs ?? 0,
        maxBuffer: profile.maxGitTreeOutputBytes ?? Infinity,
        windowsHide: true,
      },
    );
  const commitId = decode(read("rev-parse", "--verify", "HEAD")).trim();
  if (commitId !== expected)
    fail(
      "REVISION_IDENTITY",
      "Checkout does not match the requested exact revision.",
    );
  const treeId = decode(read("rev-parse", "HEAD^{tree}")).trim();
  const format = decode(read("rev-parse", "--show-object-format")).trim();
  if (!["sha1", "sha256"].includes(format))
    fail("REVISION_IDENTITY", "Unsupported native Git object format.");
  const records = decode(read("ls-tree", "-r", "-z", "HEAD"))
    .split("\0")
    .filter(Boolean);
  if (exceeds(records.length, profile.maxStagedEntries))
    fail("STAGING_LIMIT", "Tracked checkout exceeds its admission bound.");
  const trackedPaths = [],
    hash = createHash("sha256"),
    chunk = Buffer.alloc(65536);
  let total = 0;
  for (const record of records) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/u.exec(record);
    if (!match)
      fail(
        "UNSAFE_STAGING",
        "Qualification requires regular committed files without submodules or links.",
      );
    const path = safePath(root, match[3], { file: true });
    const { descriptor: fd, stat } = openRegularFile(path);
    try {
      total += stat.size;
      if (exceeds(total, profile.maxStagedDataBytes))
        fail(
          "STAGING_LIMIT",
          "Committed checkout exceeds bounded regular-file admission.",
        );
      const blob = createHash(format).update("blob " + stat.size + "\0");
      let size,
        consumed = 0;
      while (
        (size = readSync(
          fd,
          chunk,
          0,
          Math.min(chunk.length, stat.size - consumed + 1),
          null,
        )) > 0
      ) {
        consumed += size;
        if (consumed > stat.size)
          fail("CHECKOUT_CHANGED", "Checkout file grew while being read.");
        blob.update(chunk.subarray(0, size));
      }
      if (consumed !== stat.size || blob.digest("hex") !== match[2])
        fail(
          "CHECKOUT_CHANGED",
          "Checkout file bytes differ from the expected commit.",
        );
    } finally {
      closeSync(fd);
    }
    hash.update(record + "\0");
    trackedPaths.push(match[3]);
  }
  // The index and ignore rules cannot conceal added data or link targets.
  const committedPaths = new Set(
    records.map((record) => record.slice(record.indexOf("\t") + 1)),
  );
  const parents = new Set();
  for (const path of committedPaths) {
    const parts = path.split("/");
    for (let end = 1; end < parts.length; end++)
      parents.add(parts.slice(0, end).join("/"));
  }
  const actual = inspectCandidateData(root, profile);
  if (directoryIdentity(root) !== rootIdentity)
    fail("CHECKOUT_CHANGED", "Checkout directory changed during admission.");
  if (
    actual.records.some(
      (record) =>
        !(record.type === "file" ? committedPaths : parents).has(record.path),
    )
  )
    fail(
      "CHECKOUT_CHANGED",
      "Qualification checkout has data outside the requested commit.",
    );
  // trackedTreeRecordsSha256 hashes the ordered Git tree records plus their NUL
  // separators after blob verification; it is not a digest of file contents.
  return {
    commitId,
    treeId,
    trackedTreeRecordsSha256: hash.digest("hex"),
    // Every committed regular file; the runner applies the trusted policy's
    // include scope to derive the Markdown reconciliation inventory.
    trackedPaths: trackedPaths.sort(),
  };
}

function boundExecutable(path, roots) {
  if (!isAbsolute(path ?? ""))
    fail(
      "EXECUTABLE_IDENTITY",
      "Qualification requires absolute native executable paths.",
    );
  const bound = realpathSync(path);
  if (
    !lstatSync(bound).isFile() ||
    roots.some((root) => contained(root, bound)) ||
    (process.platform === "win32" && !bound.toLowerCase().endsWith(".exe"))
  )
    fail(
      "EXECUTABLE_IDENTITY",
      "Runtime must be a native host executable outside source inputs.",
    );
  return bound;
}

/** Repeatedly check immutable Git Markdown with bundled Windows Job/Linux group
 * observation. This produces evidence, never installation, publication or approval.
 * Runtime/profile input is trusted; candidate requests cannot relax its limits. A
 * trusted owner may disable ceilings, and the receipt then records that exact policy.
 */
export async function qualifyGitMarkdown(options, internal = {}) {
  admitKeys(
    options,
    [
      "candidateRoot",
      "trustedRoot",
      "candidateCommitId",
      "trustedCommitId",
      "gitExecutablePath",
      "pythonExecutablePath",
      "outputRoot",
      "profile",
      "producer",
      "workflow",
      "resourceLimitMode",
      "executionLimits",
    ],
    {
      sourceRoot: "candidateRoot",
      candidateSha: "candidateCommitId",
      trustedSha: "trustedCommitId",
      git: "gitExecutablePath",
      python: "pythonExecutablePath",
    },
  );
  const invocation = resourceInvocation(options);
  let {
    candidateRoot,
    trustedRoot,
    gitExecutablePath,
    pythonExecutablePath,
    outputRoot,
  } = options;
  const {
    candidateCommitId,
    trustedCommitId,
    profile: profilePath,
    producer,
    workflow,
  } = options;
  candidateRoot = resolve(candidateRoot);
  trustedRoot = resolve(trustedRoot);
  outputRoot = resolve(outputRoot);
  const roots = [candidateRoot, trustedRoot];
  if (
    roots.some(
      (root) => contained(root, outputRoot) || contained(outputRoot, root),
    ) ||
    contained(candidateRoot, trustedRoot) ||
    contained(trustedRoot, candidateRoot)
  )
    fail(
      "UNSAFE_STAGING",
      "Qualification inputs and output require disjoint roots.",
    );
  if (
    realpathSync(candidateRoot) !== candidateRoot ||
    realpathSync(trustedRoot) !== trustedRoot ||
    realpathSync(resolve(outputRoot, "..")) !== resolve(outputRoot, "..")
  )
    fail("UNSAFE_ROOT", "Qualification roots require no linked parents.");
  const profile = readExecutionProfile({
    root: trustedRoot,
    profile: profilePath,
    purpose: "qualification",
    invocation,
  });
  // The CLI observes admitted scalar controls, never an unread profile's claims.
  internal.profileObserved?.(structuredClone(profile));
  if (profile.runtimes.node !== process.versions.node)
    fail(
      "RUNTIME_MISMATCH",
      "Installed Node differs from the trusted runtime declaration.",
    );
  gitExecutablePath = boundExecutable(gitExecutablePath, roots);
  pythonExecutablePath = boundExecutable(pythonExecutablePath, roots);
  const pythonVersion = decode(
    execFileSync(pythonExecutablePath, ["--version"], {
      env: executionEnvironment(),
      timeout: profile.runtimeProbeTimeoutMs ?? 0,
      maxBuffer: profile.maxRuntimeProbeOutputBytes ?? Infinity,
      windowsHide: true,
    }),
  )
    .trim()
    .replace(/^Python /u, "");
  if (
    pythonVersion !== profile.runtimes.python &&
    !pythonVersion.startsWith(profile.runtimes.python + ".")
  )
    fail(
      "RUNTIME_MISMATCH",
      "Installed Python differs from the trusted runtime declaration.",
    );
  const expected = profile.trustedProducer;
  if (
    !producer ||
    !isDeepStrictEqual(Object.keys(producer).sort(), [
      "coreArchiveSha256",
      "sourceCommitId",
    ]) ||
    producer.sourceCommitId !== expected.sourceCommitId ||
    producer.coreArchiveSha256 !== expected.coreArchiveSha256 ||
    metadata.version !== expected.packageVersion ||
    !isDeepStrictEqual(snapperEngineIdentity, expected.engine)
  )
    fail(
      "PRODUCER_IDENTITY",
      "Qualification requires the trusted source, core archive and WASM engine tuple.",
    );
  const installedRoot = resolve(fileURLToPath(packageRoot));
  const installedAsset = (path) =>
    readBoundedFile(
      installedRoot,
      path,
      profile.maxStagedDataBytes,
      "PRODUCER_IDENTITY",
      "Packaged capability metadata exceeds its admission bound.",
    ).bytes;
  let installed;
  let toolManifest;
  try {
    installed = JSON.parse(
      decode(installedAsset("assets/source-identity.json")),
    );
    toolManifest = installedAsset("assets/tool-manifest.json");
  } catch {
    fail(
      "PRODUCER_IDENTITY",
      "Qualification requires an installed source-bound packed capability.",
    );
  }
  if (installed.head !== producer.sourceCommitId || installed.clean !== true)
    fail(
      "PRODUCER_IDENTITY",
      "Installed capability does not bind the requested clean producer revision.",
    );
  const acquire = (name) =>
    readBoundedFile(
      trustedRoot,
      name,
      profile.maxStagedDataBytes,
      "STAGING_LIMIT",
      "Trusted archive graph exceeds its admission bound.",
    ).bytes;
  const coreBytes = acquire(profile.toolchain.coreArchive);
  const lockBytes = acquire(profile.toolchain.lockFile);
  const lock = JSON.parse(decode(lockBytes));
  const coreRecord = lock.packages?.["node_modules/" + metadata.name];
  const packageIdentity = { name: metadata.name, version: metadata.version };
  const integrity =
    "sha512-" + createHash("sha512").update(coreBytes).digest("base64");
  if (
    digest(coreBytes) !== expected.coreArchiveSha256 ||
    digest(lockBytes) !== expected.lockSha256 ||
    integrity !== expected.coreArchiveIntegrity ||
    coreRecord?.integrity !== integrity ||
    coreRecord?.version !== metadata.version ||
    Object.keys(lock.packages ?? {}).some((name) =>
      /(?:^|\/)node_modules\/@hadden-industries\/markdown-quality-(?:win32-x64|linux-x64)$/u.test(
        name,
      ),
    )
  )
    fail(
      "PRODUCER_IDENTITY",
      "Trusted lock and actual archive bytes disagree with the requested installed tuple.",
    );
  checkoutIdentity(
    candidateRoot,
    gitExecutablePath,
    candidateCommitId,
    profile,
  );
  const observer = fileURLToPath(
    new URL("../assets/qualification/observe.py", import.meta.url),
  );
  let packed;
  try {
    packed = JSON.parse(
      decode(
        execFileSync(
          pythonExecutablePath,
          [
            "-I",
            "-B",
            observer,
            "--inspect-core",
            String(profile.maxStagedDataBytes),
            String(profile.maxStagedEntries),
          ],
          {
            input: coreBytes,
            env: executionEnvironment(),
            windowsHide: true,
            timeout: profile.runtimeProbeTimeoutMs ?? 0,
            maxBuffer: profile.maxRuntimeProbeOutputBytes ?? Infinity,
          },
        ),
      ),
    );
  } catch {
    fail(
      "PRODUCER_IDENTITY",
      "Trusted core archive does not expose a complete packaged capability.",
    );
  }
  if (
    !isDeepStrictEqual(packed.package, packageIdentity) ||
    !isDeepStrictEqual(packed.source, installed) ||
    packed.toolManifestSha256 !== digest(toolManifest) ||
    !isDeepStrictEqual(JSON.parse(decode(toolManifest)), manifest) ||
    !isDeepStrictEqual(packed.wasm, manifest.engine.wasm) ||
    !isDeepStrictEqual(packed.glue, manifest.engine.glue)
  )
    fail(
      "PRODUCER_IDENTITY",
      "Installed capability and exact core archive contain different WASM identities.",
    );
  resolveSnapperTool();
  verifySnapperAssets();
  checkoutIdentity(trustedRoot, gitExecutablePath, trustedCommitId, profile);
  const verifiedProducer = {
    ...expected,
    package: packageIdentity,
    source: installed,
  };
  if (!matchesTrustedProducer(verifiedProducer, expected))
    fail(
      "PRODUCER_IDENTITY",
      "Installed producer source identity is incomplete.",
    );
  const outputIdentity = createPrivateDirectory(
    outputRoot,
    profile.analyzerLimits,
  );
  const requestPath = join(outputRoot, "request.json");
  const requestBytes = Buffer.from(
    JSON.stringify({
      schemaVersion: 3,
      engine: profile.engine,
      candidateRoot,
      trustedRoot,
      candidateCommitId,
      trustedCommitId,
      gitExecutablePath,
      profile,
      profilePath,
      resourceInvocation: invocation,
      producer: verifiedProducer,
      workflow,
    }) + "\n",
  );
  if (exceeds(requestBytes.length, profile.maxRequestBytes))
    fail("REQUEST_LIMIT", "Qualification request exceeds its admission bound.");
  writeQualificationFile(outputRoot, "request.json", requestBytes);
  const runner = fileURLToPath(
    new URL("./qualification-runner.js", import.meta.url),
  );
  const child = spawn(
    pythonExecutablePath,
    [
      "-I",
      "-B",
      observer,
      process.execPath,
      runner,
      requestPath,
      outputRoot,
      String(profile.maxRequestBytes),
    ],
    {
      env: executionEnvironment(),
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let errorBytes = 0;
  child.stderr.on("data", (bytes) => {
    errorBytes += bytes.length;
    if (exceeds(errorBytes, profile.maxOutputBytes)) child.kill();
  });
  const status = await new Promise((done, reject) => {
    child.on("error", reject);
    child.on("close", done);
  });
  verifyPrivateDirectory(outputRoot, outputIdentity);
  const evidence = (member) =>
    readQualificationFile(outputRoot, member, profile.maxOutputBytes, {
      limitCode: "REPORT_LIMIT",
    }).bytes;
  const report = JSON.parse(decode(evidence("window.json")));
  if (
    report.schemaVersion !== 3 ||
    !isDeepStrictEqual(report.engine, profile.engine) ||
    !isDeepStrictEqual(report.producer, verifiedProducer) ||
    report.profileSha256 !== profile.profileSha256 ||
    report.passed !== (status === 0) ||
    report.requiredConsecutiveSamples !== profile.requiredConsecutiveSamples ||
    !Array.isArray(report.samples) ||
    report.samples.length > profile.requiredConsecutiveSamples ||
    (report.passed &&
      (report.samples.length !== profile.requiredConsecutiveSamples ||
        report.samples.some((sample) => sample.activeDescendants !== 0)))
  )
    fail(
      "INVALID_RESULT",
      "Observer exit/profile/completion evidence is inconsistent.",
    );
  for (const [offset, sample] of report.samples.entries()) {
    const member = qualificationReceiptPath(
      sample,
      offset + 1,
      "INVALID_RESULT",
    );
    verifyPrivateDirectory(outputRoot, outputIdentity);
    const bytes = evidence(member);
    if (digest(bytes) !== sample.receiptSha256)
      fail("INVALID_RESULT", "Sample receipt identity changed.");
    const receipt = JSON.parse(decode(bytes));
    if (
      receipt.schemaVersion !== 3 ||
      !isDeepStrictEqual(receipt.engine, profile.engine) ||
      !isDeepStrictEqual(receipt.producer, verifiedProducer) ||
      !isDeepStrictEqual(receipt.result?.engine, expected.engine)
    )
      fail(
        "INVALID_RESULT",
        "Sample receipt differs from the trusted WASM producer or schema.",
      );
    // Qualification evidence is a complete check; repair receipts never qualify.
    admitCheckEvidence(receipt.result, {
      exitCode: sample.exitCode,
      selectionMode: "full",
    });
  }
  return report;
}

import { resourceInvocation } from "./resource-controls.js";

import { contained } from "./path-containment.js";
