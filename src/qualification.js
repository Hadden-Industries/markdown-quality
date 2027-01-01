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
import { readProfileWithCheckpoint } from "./execution-profile.js";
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
import { runtimeIdentity } from "./result-construction.js";
import {
  inspectCandidateData,
  resolveTrustedPolicy,
  stagedDataManifest,
  stagedPolicyPath,
} from "./candidate-staging.js";
import { matchesTrustedProducer } from "./qualification-producer.js";
import { synchronousTimeout } from "./execution-deadline.js";
import { createPathDecision } from "./documents.js";
import { isCanonicalRelativePath } from "./canonical-path.js";
import { effectivePolicy } from "./preset.js";
import {
  operationalDirectories,
  eligibleQualificationDependency,
  trustedStagingDirectory,
} from "./operational-boundaries.js";
import {
  defaultConfigurationPath,
  effectiveConfigurationSha256,
} from "./configuration.js";

// As in JSON Quality v2.0.0 repository-discovery.js, sample the same
// invocation clock at both boundaries of each synchronous host read.
function hostRead(path, args, timeout, maxBuffer, checkpoint, input) {
  try {
    return execFileSync(path, args, {
      input,
      env: executionEnvironment(),
      timeout: synchronousTimeout(timeout, checkpoint),
      maxBuffer: maxBuffer ?? Infinity,
      windowsHide: true,
    });
  } finally {
    checkpoint?.();
  }
}

/** Native metadata-only Git reads; verify committed regular-file bytes without
 * status/diff filters, hooks or any candidate program. Linked trees fail closed.
 */
export function checkoutIdentity(
  root,
  gitExecutablePath,
  expected,
  profile,
  checkpoint,
) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(expected ?? ""))
    fail(
      "REVISION_IDENTITY",
      "Expected checkout requires a full Git commit identity.",
    );
  root = resolve(root);
  const rootIdentity = directoryIdentity(root);
  const read = (...args) =>
    hostRead(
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
      profile.gitTimeoutMs,
      profile.maxGitTreeOutputBytes,
      checkpoint,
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
    stagedRecords = new Map(),
    hash = createHash("sha256"),
    chunk = Buffer.alloc(65536);
  let total = 0,
    candidateFileBytes = 0;
  for (const record of records) {
    checkpoint?.();
    const match = /^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/u.exec(record);
    if (!match || !isCanonicalRelativePath(match[3]))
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
      const content = createHash("sha256");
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
        checkpoint?.();
        consumed += size;
        if (consumed > stat.size)
          fail("CHECKOUT_CHANGED", "Checkout file grew while being read.");
        blob.update(chunk.subarray(0, size));
        content.update(chunk.subarray(0, size));
      }
      if (consumed !== stat.size || blob.digest("hex") !== match[2])
        fail(
          "CHECKOUT_CHANGED",
          "Checkout file bytes differ from the expected commit.",
        );
      // Staging prunes operational directories only. Keep ordinary parents
      // even when all descendants are stripped, and keep same-named files.
      const parts = match[3].split("/");
      let stripped = false;
      for (let end = 1; end < parts.length; end++) {
        checkpoint?.();
        if (operationalDirectories.has(parts[end - 1])) {
          stripped = true;
          break;
        }
        stagedRecords.set(parts.slice(0, end).join("/"), { type: "directory" });
      }
      if (!stripped) {
        candidateFileBytes += consumed;
        stagedRecords.set(match[3], {
          type: "file",
          size: consumed,
          sha256: content.digest("hex"),
        });
      }
    } finally {
      closeSync(fd);
    }
    hash.update(record + "\0");
    trackedPaths.push(match[3]);
  }
  // The index and ignore rules cannot conceal added data or link targets.
  const actual = inspectCandidateData(root, profile, checkpoint);
  if (
    directoryIdentity(root) !== rootIdentity ||
    actual.records.length !== stagedRecords.size
  )
    fail("CHECKOUT_CHANGED", "Checkout directory changed during admission.");
  const seen = new Set();
  for (const record of actual.records) {
    checkpoint?.();
    const expected = stagedRecords.get(record.path);
    if (
      seen.has(record.path) ||
      expected?.type !== record.type ||
      expected.size !== record.size
    )
      fail(
        "CHECKOUT_CHANGED",
        "Qualification checkout has data outside the requested commit.",
      );
    seen.add(record.path);
  }
  // trackedTreeRecordsSha256 hashes the ordered Git tree records plus their NUL
  // separators after blob verification; it is not a digest of file contents.
  return {
    commitId,
    treeId,
    trackedTreeRecordsSha256: hash.digest("hex"),
    configurationSourceSha256:
      stagedRecords.get(defaultConfigurationPath)?.sha256 ?? null,
    // Private verification state, excluded from both recorded Git inventories.
    stagedRecords,
    candidateFileBytes,
    candidateEntryCount: actual.entries,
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
  const { checkpoint } = internal;
  checkpoint?.();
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
  checkpoint?.();
  const profile = readProfileWithCheckpoint(
    {
      root: trustedRoot,
      profile: profilePath,
      purpose: "qualification",
      invocation,
    },
    checkpoint,
  );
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
    hostRead(
      pythonExecutablePath,
      ["--version"],
      profile.runtimeProbeTimeoutMs,
      profile.maxRuntimeProbeOutputBytes,
      checkpoint,
    ),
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
      { checkpoint },
    ).bytes;
  let installed;
  try {
    installed = JSON.parse(
      decode(installedAsset("assets/source-identity.json")),
    );
  } catch {
    checkpoint?.();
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
      { checkpoint },
    ).bytes;
  const coreBytes = acquire(profile.toolchain.coreArchive);
  const lockBytes = acquire(profile.toolchain.lockFile);
  checkpoint?.();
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
    checkpoint,
  );
  const observer = fileURLToPath(
    new URL("../assets/qualification/observe.py", import.meta.url),
  );
  let packed;
  try {
    packed = JSON.parse(
      decode(
        hostRead(
          pythonExecutablePath,
          [
            "-I",
            "-B",
            observer,
            "--inspect-core",
            String(profile.maxStagedDataBytes),
            String(profile.maxStagedEntries),
          ],
          profile.runtimeProbeTimeoutMs,
          profile.maxRuntimeProbeOutputBytes,
          checkpoint,
          coreBytes,
        ),
      ),
    );
  } catch {
    checkpoint?.();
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
  checkpoint?.();
  resolveEngineTool();
  verifyEngineSources();
  const trusted = checkoutIdentity(
    trustedRoot,
    gitExecutablePath,
    trustedCommitId,
    profile,
    checkpoint,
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
    checkpoint,
  );
  checkpoint?.();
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
  // Bind the receipt to the JSON representation the runner actually receives,
  // even when an SDK caller supplies optional values or changes them later.
  const {
    workflow: serializedWorkflow,
    resourceInvocation: serializedInvocation,
  } = JSON.parse(decode(requestBytes));
  checkpoint?.();
  writeQualificationFile(outputRoot, "request.json", requestBytes);
  const runner = fileURLToPath(
    new URL("./qualification-runner.js", import.meta.url),
  );
  internal.checkpoint?.();
  const status = await observeQualification(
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
    profile.maxOutputBytes,
    internal,
  );
  return readObservedWindow(
    {
      outputRoot,
      outputIdentity,
      status,
      profile,
      verifiedProducer,
      candidate,
      trusted,
      trustedRoot,
      resourceInvocation: serializedInvocation,
      workflow: serializedWorkflow,
      checkpoint,
      observer,
      gitExecutablePath,
    },
    internal.evidenceObserved,
  );
}

export async function observeQualification(
  executable,
  args,
  maxOutputBytes,
  internal,
) {
  const child = spawn(executable, args, {
    env: executionEnvironment(),
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  // SIGTERM lets Linux reap its group. Windows closes the owning Job on exit.
  // Wait for close, including stderr, before publishing any result.
  let errorBytes = 0;
  const cancel = () => child.kill();
  internal.signal?.addEventListener("abort", cancel, { once: true });
  child.once("spawn", () => internal.analysisStarted?.());
  child.stderr.on("data", (bytes) => {
    errorBytes += bytes.length;
    if (exceeds(errorBytes, maxOutputBytes)) cancel();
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
  if (exceeds(errorBytes, maxOutputBytes))
    fail("REPORT_LIMIT", "Observer stderr exceeded its bound.");
  return status;
}

/** Derive both inventories from verified Git paths and the independently
 * resolved policy. Checkout paths already use the SDK's code-unit order. */
export function qualificationSelection(
  { snapshot, config, configurationSource, resourcePolicy },
  candidate,
  trusted,
  checkpoint,
) {
  if (
    !isDeepStrictEqual(configurationSource, {
      kind:
        trusted.configurationSourceSha256 === null ? "default-absent" : "file",
      path: defaultConfigurationPath,
      bytesSha256: trusted.configurationSourceSha256,
    })
  )
    fail(
      "CHECKOUT_CHANGED",
      "Trusted policy differs from the verified Git source.",
    );
  const decide = createPathDecision(config);
  const recorded = ({
    trackedPaths,
    commitId,
    treeId,
    trackedTreeRecordsSha256,
  }) => ({
    commitId,
    treeId,
    trackedTreeRecordsSha256,
    markdownPaths: trackedPaths.filter((path) => {
      checkpoint?.();
      return decide.markdownPath(path);
    }),
  });
  const inventory = recorded(candidate);
  const files = [],
    eligibleDependencies = new Set(),
    omissions = [],
    reconciliationDecisions = [];
  for (const path of inventory.markdownPaths) {
    checkpoint?.();
    const item = decide(path);
    reconciliationDecisions.push(item);
    const { decision, ...details } = item;
    if (eligibleQualificationDependency(path, decision))
      eligibleDependencies.add(path);
    if (decision === "selected") files.push(path);
    else omissions.push({ ...details, reason: decision });
  }
  return {
    candidate: inventory,
    eligibleDependencies,
    trusted: recorded(trusted),
    configurationSource,
    files,
    omissions,
    reconciliationDecisions,
    config,
    policy: effectivePolicy(config),
    resourcePolicy,
    snapshot,
    configurationBytesSha256: digest(snapshot),
    effectiveConfigurationSha256: effectiveConfigurationSha256(config),
  };
}

/** Enforce the separate configuration ceiling before reading the whole stage. */
export function verifyStagedPolicy(root, profile, expected, checkpoint) {
  const { bytes } = readQualificationFile(
    root,
    stagedPolicyPath,
    profile.analyzerLimits.maxConfigurationBytes,
    { limitCode: "CONFIG_LIMIT", checkpoint },
  );
  if (!bytes.equals(expected.snapshot))
    fail(
      "STAGED_DATA_CHANGED",
      "Staged policy differs from the verified trusted configuration.",
    );
}

/** Compare every staged member with the verified checkout plus trusted overlay.
 * The manifest traverses each filesystem entry once, including empty directories. */
export function verifyStagedData(
  root,
  profile,
  candidate,
  staging,
  expected,
  checkpoint,
) {
  const manifest = stagedDataManifest(root, profile, checkpoint);
  if (
    manifest.stagedDataSha256 !== staging.stagedDataSha256 ||
    manifest.records.length !== candidate.stagedRecords.size + 2 ||
    staging.candidateFileBytes !== candidate.candidateFileBytes ||
    staging.candidateEntryCount !== candidate.candidateEntryCount
  )
    fail(
      "STAGED_DATA_CHANGED",
      "Staged inventory differs from the verified checkout or receipt.",
    );
  const seen = new Set();
  for (const { path, type, size, sha256 } of manifest.records) {
    checkpoint?.();
    const member =
      path === stagedPolicyPath
        ? {
            type: "file",
            size: expected.snapshot.length,
            sha256: expected.configurationBytesSha256,
          }
        : path === trustedStagingDirectory
          ? { type: "directory" }
          : candidate.stagedRecords.get(path);
    if (
      seen.has(path) ||
      member?.type !== type ||
      member.size !== size ||
      member.sha256 !== sha256
    )
      fail(
        "STAGED_DATA_CHANGED",
        "Staged member differs from the verified checkout or trusted overlay.",
      );
    seen.add(path);
  }
  return manifest;
}

export function admitQualificationSelection(result, expected, exitCode) {
  if (
    !isDeepStrictEqual(result.configuration, expected.config) ||
    !isDeepStrictEqual(result.policy, expected.policy) ||
    !isDeepStrictEqual(result.resourcePolicy, expected.resourcePolicy) ||
    !isDeepStrictEqual(
      result.selection?.reconciliationDecisions,
      expected.reconciliationDecisions,
    ) ||
    !isDeepStrictEqual(result.selection?.omissions, expected.omissions)
  )
    fail(
      "INVALID_RESULT",
      "Qualification disagrees with trusted policy or Git reconciliation.",
    );
  admitCheckEvidence(result, {
    ...(exitCode === undefined ? {} : { exitCode }),
    selectionMode: "full",
    files: expected.files,
    configurationBytesSha256: expected.configurationBytesSha256,
    effectiveConfigurationSha256: expected.effectiveConfigurationSha256,
  });
  for (const path of result.selection.readDependencies)
    if (!expected.eligibleDependencies.has(path))
      fail(
        "INVALID_RESULT",
        "Dependency is outside eligible candidate Markdown omissions.",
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
    trustedRoot,
    resourceInvocation,
    workflow,
    checkpoint,
    observer,
    gitExecutablePath,
  },
  evidenceObserved,
) {
  verifyPrivateDirectory(outputRoot, outputIdentity);
  const evidence = (member) =>
    readQualificationFile(outputRoot, member, profile.maxOutputBytes, {
      limitCode: "REPORT_LIMIT",
      checkpoint,
    }).bytes;
  const windowBytes = evidence("window.json");
  const report = JSON.parse(decode(windowBytes));
  // The live observer launches process.execPath. An offline verifier may
  // legitimately run on a different host, so keep this binding here.
  const runtime = runtimeIdentity();
  const host = {
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
  };
  // The SDK exposes diagnostic windows, even when the observer could not
  // finish a sample. Such a window never supplies a CLI quality verdict.
  const diagnostic =
    !evidenceObserved && status === 2 && typeof report.failure === "string";
  if (
    (!diagnostic && ![0, 1].includes(status)) ||
    report.schemaVersion !== 4 ||
    profile.runtimes?.node !== runtime.node ||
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
    firstManifest,
    maximum = 0;
  const gitSha256 = diagnostic
    ? undefined
    : digest(readFileSync(gitExecutablePath));
  const expected = diagnostic
    ? undefined
    : qualificationSelection(
        resolveTrustedPolicy(
          trustedRoot,
          profile,
          resourceInvocation,
          undefined,
          checkpoint,
        ),
        candidate,
        trusted,
        checkpoint,
      );
  const natural = (value) => Number.isSafeInteger(value) && value >= 0;
  for (const [offset, sample] of report.samples.entries()) {
    checkpoint?.();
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
      !isDeepStrictEqual(receipt.host, host) ||
      !isDeepStrictEqual(result?.runtime, runtime) ||
      !isDeepStrictEqual(result?.engine, profile.engine)
    )
      fail(
        "INVALID_RESULT",
        "Sample receipt differs from the trusted producer or checker runtime.",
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
      !isDeepStrictEqual(receipt.candidate, expected.candidate) ||
      !isDeepStrictEqual(receipt.trusted, expected.trusted) ||
      staging?.configPath !== stagedPolicyPath ||
      !isDeepStrictEqual(
        staging.configurationSource,
        expected.configurationSource,
      ) ||
      staging.trustedConfigurationSnapshotSha256 !==
        expected.configurationBytesSha256 ||
      receipt.gitExecutableSha256 !== gitSha256 ||
      !isDeepStrictEqual(staging?.profile, profile) ||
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
    admitQualificationSelection(result, expected, status);
    const data = safePath(outputRoot, `sample-${offset + 1}/data`);
    verifyStagedPolicy(data, profile, expected, checkpoint);
    const manifest = verifyStagedData(
      data,
      profile,
      candidate,
      staging,
      expected,
      checkpoint,
    );
    firstManifest ??= manifest;
    first ??= receipt;
    maximum = Math.max(maximum, checkerElapsedMs);
  }
  if (!diagnostic && report.maxObservedCheckDurationMs !== maximum)
    fail("INVALID_RESULT", "Sample durations differ from the observed window.");
  if (evidenceObserved) {
    const { result } = first;
    const manifest = firstManifest;
    const inputs = [];
    for (const { type, path, size, sha256 } of manifest.records) {
      checkpoint?.();
      if (type === "file") inputs.push({ path, byteLength: size, sha256 });
    }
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
    checkpoint?.();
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
