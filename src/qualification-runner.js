// SPDX-License-Identifier: AGPL-3.0-only
// Private observer child: no candidate module is loaded.
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import {
  stageTrustedCandidate,
  stagedDataDigest,
} from "./candidate-staging.js";
import { runQualityRequest } from "./execution.js";
import { admitCheckEvidence } from "./result-validation.js";
import { fail, digest, exceeds, decode } from "./contracts.js";
import { defaultExecutionLimits } from "./execution-defaults.js";
import {
  readQualificationFile,
  writeQualificationFile,
} from "./qualification-files.js";
import { checkoutIdentity } from "./qualification.js";
import { markdownPathPredicate, createPathDecision } from "./documents.js";
import { matchesTrustedProducer } from "./qualification-producer.js";

const [requestPath, outputRoot, receiptPath, requestBound] =
  process.argv.slice(2);
const bound =
  requestBound === undefined
    ? defaultExecutionLimits.maxRequestBytes
    : JSON.parse(requestBound);
if (bound !== null && (!Number.isSafeInteger(bound) || bound < 1))
  fail("REQUEST_LIMIT", "Invalid trusted qualification request bound.");
const request = JSON.parse(
  decode(
    readQualificationFile(dirname(requestPath), basename(requestPath), bound, {
      limitCode: "REQUEST_LIMIT",
    }).bytes,
  ),
);
if (
  request.schemaVersion !== 4 ||
  request.profile?.schemaVersion !== 4 ||
  !matchesTrustedProducer(request.producer, request.profile?.trustedProducer) ||
  !isDeepStrictEqual(request.engine, request.profile.engine) ||
  !isDeepStrictEqual(request.engine, request.producer.engine)
)
  fail(
    "PRODUCER_IDENTITY",
    "Trusted first-party qualification request or producer is invalid.",
  );
const candidate = checkoutIdentity(
  request.candidateRoot,
  request.gitExecutablePath,
  request.candidateCommitId,
  request.profile,
);
const trusted = checkoutIdentity(
  request.trustedRoot,
  request.gitExecutablePath,
  request.trustedCommitId,
  request.profile,
);
const staging = stageTrustedCandidate(
  {
    candidateRoot: request.candidateRoot,
    trustedRoot: request.trustedRoot,
    profile: request.profilePath,
    outputRoot,
    resourceLimitMode: request.resourceInvocation?.resourceLimitMode,
    executionLimits: request.resourceInvocation?.executionLimits,
  },
  request.resourceInvocation?.analyzerLimits,
);
const profile = staging.profile;
if (!isDeepStrictEqual(profile, request.profile))
  fail("PROFILE_CHANGED", "Trusted profile changed before execution.");
const before = staging.stagedDataSha256;
// The staged trusted snapshot is the effective policy, including its include scope.
const trustedConfiguration = JSON.parse(
  decode(
    readQualificationFile(
      outputRoot,
      staging.configPath,
      profile.analyzerLimits.maxConfigurationBytes,
      { limitCode: "CONFIG_LIMIT" },
    ).bytes,
  ),
);
const { include } = trustedConfiguration;
const markdown = markdownPathPredicate(include);
// Receipts keep each checkout's Markdown inventory, not every tracked path.
const recorded = ({ trackedPaths, ...identity }) => ({
  ...identity,
  markdownPaths: trackedPaths.filter(markdown),
});
const started = performance.now();
// The trusted profile and snapshot own policy; the staged candidate's own files,
// including any configuration or execution profile, are data only.
const result = await runQualityRequest(
  {
    mode: "check",
    analyzerLimits: request.resourceInvocation?.analyzerLimits,
    root: outputRoot,
    config: staging.configPath,
    reconciliationInventory: recorded(candidate).markdownPaths,
  },
  {
    processGroup: "inherit",
    allowHardLinkedDocumentReads: false,
    ...(request.resourceInvocation?.resourceLimitMode === undefined
      ? {}
      : { resourceLimitMode: request.resourceInvocation.resourceLimitMode }),
    ...request.resourceInvocation?.executionLimits,
  },
  {
    profileSnapshot: {
      origin: {
        kind: "file",
        path: profile.profilePath,
        bytesSha256: profile.profileSha256,
      },
      value: profile.sparseProfile,
      observation: null,
    },
    profileOrigin: {
      kind: "trusted-request",
      path: profile.profilePath,
      bytesSha256: profile.profileSha256,
    },
    configurationSource: staging.configurationSource,
  },
);
const checkerElapsedMs = Math.round(performance.now() - started);
admitCheckEvidence(result, {
  configurationBytesSha256: staging.trustedConfigurationSnapshotSha256,
  selectionMode: "full",
  files: recorded(candidate)
    .markdownPaths.filter(
      (path) =>
        createPathDecision(trustedConfiguration)(path).decision === "selected",
    )
    .sort(),
});
if (
  result.configurationOrigin?.kind !== "trusted-snapshot" ||
  !isDeepStrictEqual(
    result.configurationOrigin.source,
    staging.configurationSource,
  )
)
  fail("INVALID_RESULT", "Check did not use the trusted policy snapshot.");
if (!isDeepStrictEqual(result.engine, request.producer.engine))
  fail(
    "INVALID_RESULT",
    "Check used a different first-party producer identity.",
  );
if (stagedDataDigest(outputRoot, profile) !== before)
  fail("STAGED_DATA_CHANGED", "Read-only check changed staged data.");
if (
  !isDeepStrictEqual(
    checkoutIdentity(
      request.candidateRoot,
      request.gitExecutablePath,
      request.candidateCommitId,
      request.profile,
    ),
    candidate,
  ) ||
  !isDeepStrictEqual(
    checkoutIdentity(
      request.trustedRoot,
      request.gitExecutablePath,
      request.trustedCommitId,
      request.profile,
    ),
    trusted,
  )
)
  fail("CHECKOUT_CHANGED", "Qualification checkout changed during execution.");
const receipt = {
  schemaVersion: 4,
  engine: profile.engine,
  candidate: recorded(candidate),
  trusted: recorded(trusted),
  staging,
  producer: request.producer,
  workflow: request.workflow ?? null,
  host: {
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
  },
  checkerElapsedMs,
  result,
  gitExecutableSha256: digest(readFileSync(request.gitExecutablePath)),
};
const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n");
if (exceeds(bytes.length, profile.maxOutputBytes))
  fail("REPORT_LIMIT", "Qualification receipt exceeds the report bound.");
writeQualificationFile(dirname(receiptPath), basename(receiptPath), bytes);
process.exitCode = result.exitCode;
