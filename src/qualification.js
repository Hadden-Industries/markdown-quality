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
  engineIdentity,
  resolveEngineTool,
  verifyEngineSources,
} from "./engine-identity.js";
import { admitCheckEvidence } from "./result-validation.js";
import {
  inspectCandidateData,
  stagedDataManifest,
} from "./candidate-staging.js";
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
export function qualifyGitMarkdown(options) {
  return runGitQualification(options);
}

/** Only the executable supplies admitted analyzer controls and observes delivery limits. */
export async function runGitQualification(options, internal = {}) {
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
  if (internal.analyzerLimits !== undefined)
    invocation.analyzerLimits = internal.analyzerLimits;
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
  if (
    internal.evidenceObserved &&
    workflow?.producerCommitId !== profile.trustedProducer.sourceCommitId
  )
    fail(
      "PRODUCER_IDENTITY",
      "Workflow revision must identify the trusted producer.",
    );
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
    !isDeepStrictEqual(engineIdentity, expected.engine)
  )
    fail(
      "PRODUCER_IDENTITY",
      "Qualification requires the trusted source, core archive and first-party engine tuple.",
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
  try {
    installed = JSON.parse(
      decode(installedAsset("assets/source-identity.json")),
    );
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
  const candidate = checkoutIdentity(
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
    packed.sourceSha256 !== engineIdentity.sourceSha256
  )
    fail(
      "PRODUCER_IDENTITY",
      "Installed capability and exact core archive contain different first-party engine identities.",
    );
  resolveEngineTool();
  verifyEngineSources();
  const trusted = checkoutIdentity(
    trustedRoot,
    gitExecutablePath,
    trustedCommitId,
    profile,
  );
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
  internal.checkpoint?.();
  const outputIdentity = createPrivateDirectory(
    outputRoot,
    profile.analyzerLimits,
  );
  const requestPath = join(outputRoot, "request.json");
  const requestBytes = Buffer.from(
    JSON.stringify({
      schemaVersion: 4,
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
  internal.checkpoint?.();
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
  // SIGTERM lets Linux reap its group. Windows closes the owning Job on exit.
  // Wait for close, including stderr, before publishing any result.
  let errorBytes = 0;
  const cancel = () => child.kill();
  internal.signal?.addEventListener("abort", cancel, { once: true });
  child.stderr.on("data", (bytes) => {
    errorBytes += bytes.length;
    if (exceeds(errorBytes, profile.maxOutputBytes)) cancel();
  });
  let status;
  try {
    status = await new Promise((done, reject) => {
      child.on("error", reject);
      child.on("close", done);
    });
  } finally {
    internal.signal?.removeEventListener("abort", cancel);
  }
  internal.checkpoint?.();
  if (exceeds(errorBytes, profile.maxOutputBytes))
    fail("REPORT_LIMIT", "Observer stderr exceeded its bound.");
  return readObservedWindow(
    {
      outputRoot,
      outputIdentity,
      status,
      profile,
      verifiedProducer,
      candidate,
      trusted,
      workflow,
      observer,
      gitExecutablePath,
    },
    internal.evidenceObserved,
  );
}

/** Reconcile private window 4 with actual process and checkout identities.
 * Only the CLI needs document hashes for public events. Keep SDK output intact. */
export function readObservedWindow(
  {
    outputRoot,
    outputIdentity,
    status,
    profile,
    verifiedProducer,
    candidate,
    trusted,
    workflow,
    observer,
    gitExecutablePath,
  },
  evidenceObserved,
) {
  verifyPrivateDirectory(outputRoot, outputIdentity);
  const evidence = (member) =>
    readQualificationFile(outputRoot, member, profile.maxOutputBytes, {
      limitCode: "REPORT_LIMIT",
    }).bytes;
  const windowBytes = evidence("window.json");
  const report = JSON.parse(decode(windowBytes));
  // The SDK exposes diagnostic windows, even when the observer could not
  // finish a sample. Such a window never supplies a CLI quality verdict.
  const diagnostic =
    !evidenceObserved && status === 2 && typeof report.failure === "string";
  if (
    (!diagnostic && ![0, 1].includes(status)) ||
    report.schemaVersion !== 4 ||
    !isDeepStrictEqual(report.engine, profile.engine) ||
    !isDeepStrictEqual(report.producer, verifiedProducer) ||
    !isDeepStrictEqual(report.enforcedProfile, profile) ||
    report.observerSha256 !== digest(readFileSync(observer)) ||
    report.profileSha256 !== profile.profileSha256 ||
    report.passed !== (status === 0) ||
    (!diagnostic &&
      (report.failure !== null || report.failureCleanup !== "quiescent")) ||
    report.requiredConsecutiveSamples !== profile.requiredConsecutiveSamples ||
    !Array.isArray(report.samples) ||
    report.samples.length > profile.requiredConsecutiveSamples ||
    (!diagnostic &&
      report.samples.length !== profile.requiredConsecutiveSamples)
  )
    fail(
      "INVALID_RESULT",
      "Observer exit/profile/completion evidence is inconsistent.",
    );
  let first,
    maximum = 0;
  const gitSha256 = digest(readFileSync(gitExecutablePath));
  const matches = (observed, checkout) =>
    observed?.commitId === checkout.commitId &&
    observed.treeId === checkout.treeId &&
    observed.trackedTreeRecordsSha256 === checkout.trackedTreeRecordsSha256;
  const natural = (value) => Number.isSafeInteger(value) && value >= 0;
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
    const { checkerElapsedMs, ...receipt } = JSON.parse(decode(bytes));
    const { result, staging } = receipt;
    if (
      receipt.schemaVersion !== 4 ||
      !isDeepStrictEqual(receipt.engine, profile.engine) ||
      !isDeepStrictEqual(receipt.producer, verifiedProducer) ||
      !isDeepStrictEqual(result?.engine, profile.engine)
    )
      fail(
        "INVALID_RESULT",
        "Sample receipt differs from the trusted producer.",
      );
    if (diagnostic) {
      admitCheckEvidence(result, {
        exitCode: sample.exitCode,
        selectionMode: "full",
      });
      continue;
    }
    if (
      sample.exitCode !== status ||
      sample.activeDescendants !== 0 ||
      !natural(checkerElapsedMs) ||
      checkerElapsedMs !== sample.checkerElapsedMs ||
      !natural(sample.outerElapsedMsIncludingStaging) ||
      !natural(sample.peakObservedMemoryBytes) ||
      sample.peakObservedMemoryBytes === 0 ||
      !natural(sample.observationPollCount) ||
      sample.observationPollCount === 0 ||
      exceeds(checkerElapsedMs, profile.executionTimeoutMs) ||
      exceeds(sample.outerElapsedMsIncludingStaging, profile.sampleTimeoutMs) ||
      exceeds(sample.peakObservedMemoryBytes, profile.maxObservedMemoryBytes) ||
      !isDeepStrictEqual(receipt.workflow, workflow ?? null) ||
      !matches(receipt.candidate, candidate) ||
      !matches(receipt.trusted, trusted) ||
      receipt.gitExecutableSha256 !== gitSha256 ||
      !isDeepStrictEqual(staging?.profile, profile) ||
      !isDeepStrictEqual(result.resourcePolicy?.executionProfile, {
        kind: "trusted-request",
        path: profile.profilePath,
        bytesSha256: profile.profileSha256,
      }) ||
      !isDeepStrictEqual(result.configurationOrigin, {
        kind: "trusted-snapshot",
        path: staging.configPath,
        source: staging.configurationSource,
      }) ||
      (first && !isDeepStrictEqual(receipt, first))
    )
      fail(
        "INVALID_RESULT",
        "Sample receipt differs from the trusted observation.",
      );
    admitCheckEvidence(result, {
      exitCode: status,
      selectionMode: "full",
      configurationBytesSha256: staging.trustedConfigurationSnapshotSha256,
    });
    first ??= receipt;
    maximum = Math.max(maximum, checkerElapsedMs);
  }
  if (!diagnostic && report.maxObservedCheckDurationMs !== maximum)
    fail("INVALID_RESULT", "Sample durations differ from the observed window.");
  if (evidenceObserved) {
    const { result, staging } = first;
    const manifest = stagedDataManifest(
      safePath(outputRoot, "sample-1/data"),
      profile,
    );
    if (manifest.stagedDataSha256 !== staging.stagedDataSha256)
      fail(
        "STAGED_DATA_CHANGED",
        "Staged data differs from the observed receipt.",
      );
    const inputs = manifest.records
      .filter((item) => item.type === "file")
      .map(({ path, size, sha256 }) => ({ path, byteLength: size, sha256 }));
    const qualification = {
      candidateCommitId: candidate.commitId,
      trustedCommitId: trusted.commitId,
      candidateTreeId: candidate.treeId,
      trustedTreeId: trusted.treeId,
      producerCommitId: verifiedProducer.sourceCommitId,
      coreArchiveSha256: verifiedProducer.coreArchiveSha256,
      workflowCommitId: workflow.producerCommitId,
      engineSha256: profile.engine.sourceSha256,
      profileSha256: profile.profileSha256,
      stagedDataSha256: manifest.stagedDataSha256,
      observerSha256: report.observerSha256,
      windowSha256: digest(windowBytes),
      requiredConsecutiveSamples: String(profile.requiredConsecutiveSamples),
      receiptSha256: report.samples.map((sample) => sample.receiptSha256),
      exitCode: status,
    };
    evidenceObserved({
      result,
      trusted: {
        inputs,
        qualification,
        profileSnapshot: { origin: result.resourcePolicy.executionProfile },
      },
    });
  }
  return report;
}

import { resourceInvocation } from "./resource-controls.js";

import { contained } from "./path-containment.js";
