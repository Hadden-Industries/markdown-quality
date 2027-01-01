// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { canonicalJson, digest, residualAllowed } from "./contracts.js";
import {
  hasUnsupportedDialect,
  isCanonicalRelativePath,
  recordControlIdentity,
} from "./canonical-path.js";
import { compilePathPattern, exclusionMatch } from "./path-pattern.js";
import { createPathDecision } from "./documents.js";
import { packageConfigurationDefaults } from "./preset.js";
import { inventory } from "./cli-controls.js";
import { failureFacts } from "./event-contract.js";
import { executionFrame, stdinDocument } from "./execution-frame.js";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";
import {
  defaultConfigurationPath,
  defaultExecutionLimits,
  defaultExecutionProfilePath,
} from "./execution-defaults.js";
import {
  eligibleQualificationDependency,
  operationalBoundary,
  trustedStagingDirectory,
} from "./operational-boundaries.js";
import { fileIdentity } from "./regular-file.js";

// Shortest absolute root and decimal stat components, never checkout data.
const rootMinimum = "/";
const identityMinimum = fileIdentity({ dev: 0, ino: 0, birthtimeNs: 0 });
function observationMinimum(role, member, sha256, maxBytes) {
  const common = {
    role,
    member,
    root: rootMinimum,
    rootIdentity: identityMinimum,
  };
  if (sha256 === null) return { ...common, kind: "absent" };
  return {
    ...common,
    kind: "file",
    parentIdentity: identityMinimum,
    identity: identityMinimum,
    linkCount: "1",
    mode: String(constants.S_IFREG),
    // executionFrame uses a fixed-width number for every file size.
    size: 0,
    sha256,
    maxBytes,
    allowHardLinks: false,
    document: false,
  };
}

// Project only mandatory wire fields. Base64 never needs JSON escaping,
// so count its padding without allocating the content.
function stdinFrameMinimum(open, raw, { path, byteLength }) {
  const overrides = { analyzerLimits: {}, executionLimits: {} };
  const profile = {};
  let canDisableProfile = true;
  const controls = new Map(open.limits.map((item) => [item.name, item]));
  for (const { name, scope, key } of inventory(false)) {
    const { origin, value } = controls.get(name);
    if (scope === "admission") continue;
    const scalar = value === null ? null : Number(value);
    if (origin === "configuration")
      requireEvent(
        scope === "analyzerLimits" && open.configurationBytesSha256 !== null,
      );
    if (
      origin === "execution-profile" ||
      origin === "unlimited:execution-profile"
    )
      requireEvent(open.profile.kind === "file");
    if (
      scope === "analyzerLimits" &&
      !["invocation", "environment"].includes(origin) &&
      (origin !== "execution-profile" || value !== null)
    )
      canDisableProfile = false;
    if (["invocation", "environment"].includes(origin))
      overrides[scope][key] = scalar;
    else if (!raw && origin === "execution-profile") {
      if (scope === "analyzerLimits")
        (profile.analyzerLimits ??= {})[key] = scalar;
      else profile[key] = scalar;
    } else if (!raw && origin === "unlimited:execution-profile")
      profile.resourceLimitMode = "unlimited";
  }
  // The profile can disable every analyzer ceiling with one boolean.
  // Higher-precedence overrides can conceal part of that choice.
  if (profile.analyzerLimits && canDisableProfile)
    profile.analyzerLimits = false;
  // Configuration cannot set its own bootstrap ceiling, nor can a profile.
  const policyLimit = controls.get("maxPolicyBytes");
  const configurationCeiling =
    policyLimit.origin === "configuration"
      ? defaultAnalyzerLimits.maxConfigurationBytes
      : policyLimit.value === null
        ? null
        : Number(policyLimit.value);
  const { maxProfileBytes = defaultExecutionLimits.maxProfileBytes } =
    overrides.executionLimits;
  const policyObservation = (policy) =>
    observationMinimum(
      "configuration",
      policy.configurationOrigin.path,
      policy.configurationBytesSha256,
      configurationCeiling,
    );
  const frame = executionFrame(
    {
      mode: open.operation,
      ...(raw ? {} : { root: rootMinimum }),
      ...(open.rootPolicy ? { config: open.configurationOrigin.path } : {}),
      ...(open.strict ? { strict: true } : {}),
      analyzerLimits: overrides.analyzerLimits,
      document: stdinDocument(path, ""),
    },
    {
      raw,
      ...(raw
        ? {}
        : {
            cliScope: {
              virtual: path,
              actual: rootMinimum,
              identity: identityMinimum,
              full: false,
              repair: false,
              marker: null,
            },
            // Explicit overrides also bind the default, even for the same file.
            policyObservations: open.rootPolicy
              ? [policyObservation(open), policyObservation(open.rootPolicy)]
              : [policyObservation(open)],
          }),
    },
    {
      origin: open.profile,
      value: profile,
      observation: raw
        ? null
        : observationMinimum(
            "profile",
            open.profile.path,
            open.profile.bytesSha256,
            maxProfileBytes,
          ),
      runtimeObservations: [],
    },
    overrides,
  );
  return (
    BigInt(Buffer.byteLength(JSON.stringify(frame))) +
    4n * ((BigInt(byteLength ?? 0) + 2n) / 3n)
  );
}

export function requireEvent(condition) {
  if (!condition)
    throw Object.assign(new Error("Invalid Markdown event stream."), {
      code: "INVALID_EVENT",
    });
}

/** Each winner must precede every other pattern matching one of its paths.
 * Visit those edges lazily to detect cycles without storing a pattern matrix
 * or recursing on a potentially unlimited authored list. */
function requireExclusionOrder(winners) {
  function* successors(winner) {
    for (const other of winners.values())
      if (
        other !== winner &&
        !other.done &&
        winner.paths.some(
          (path) => exclusionMatch(path, other.matches) !== undefined,
        )
      )
        yield other;
  }
  for (const root of winners.values()) {
    if (root.done) continue;
    const stack = [root];
    while (stack.length) {
      const current = stack.at(-1);
      current.edges ??= successors(current);
      const next = current.edges.next();
      if (next.done) {
        current.done = true;
        stack.pop();
      } else {
        requireEvent(!next.value.edges);
        stack.push(next.value);
      }
    }
  }
}

// The recipient may run on another OS. Keep only interpretations consistent
// with every boundary and ordinary path observed in this command.
function boundaryObserver() {
  let git = true,
    windows = true;
  return (path, reason, pattern, matchedPath) => {
    const boundary = reason === "operational-boundary";
    if (boundary) requireEvent(pattern === null && matchedPath !== null);
    const subject = boundary ? matchedPath : undefined;
    git &&= operationalBoundary(path, "git") === subject;
    windows &&= operationalBoundary(path, "win32") === subject;
    requireEvent(git || windows);
  };
}

/** Qualification filters by Markdown membership before applying one ordered
 * policy to the whole Git census. A sparse trusted file can replace either
 * list independently. Only the winning exclusions are public. */
function requireQualificationCensus(decisions, absent, within) {
  const defaults = createPathDecision(packageConfigurationDefaults, "git");
  let inherited = true;
  const observeBoundary = boundaryObserver();
  const winners = new Map();
  for (const { path, decision, pattern, matchedPath } of decisions.values()) {
    if (absent) requireEvent(defaults.markdownPath(path));
    const expected = defaults(path);
    observeBoundary(path, decision, pattern, matchedPath);
    if (decision === "operational-boundary") continue;
    if (decision === "excluded") {
      requireEvent(pattern !== null && matchedPath !== null);
      if (!winners.has(pattern)) winners.set(pattern, { paths: [] });
      winners.get(pattern).paths.push(path);
    } else {
      requireEvent(
        pattern === null &&
          matchedPath === null &&
          (decision === "selected"
            ? !hasUnsupportedDialect(path)
            : path.endsWith(".md")),
      );
    }
    inherited &&=
      expected.pattern === pattern && expected.matchedPath === matchedPath;
    if (absent) requireEvent(inherited && decision === expected.decision);
  }
  if (inherited) return;

  // Once the default list is impossible, even default spellings in the
  // replacement count as authored. Admit the entire visible list first.
  within("maxPatternsPerList", winners.size);
  for (const pattern of winners.keys()) {
    within("maxPatternCodePoints", [...pattern].length);
  }
  try {
    for (const [pattern, winner] of winners)
      winner.matches = compilePathPattern(pattern);
  } catch (error) {
    if (error.code !== "INVALID_PATTERN") throw error;
    requireEvent(false);
  }
  for (const { path, decision, pattern, matchedPath } of decisions.values()) {
    if (decision === "operational-boundary") continue;
    if (decision === "excluded")
      requireEvent(
        exclusionMatch(path, winners.get(pattern).matches) === matchedPath,
      );
    else
      for (const { matches } of winners.values())
        requireEvent(exclusionMatch(path, matches) === undefined);
  }
  requireExclusionOrder(winners);
}
export function comparePath(a, b) {
  return Buffer.compare(Buffer.from(a ?? ""), Buffer.from(b ?? ""));
}
const hash = () => createHash("sha256");
function physical(hash, { path, sha256, byteLength }) {
  hash
    .update(path)
    .update("\0")
    .update(sha256)
    .update("\0")
    .update(byteLength)
    .update("\0");
}
function sourceIdentity(source, event) {
  return (
    source?.sha256 &&
    source.sha256 === event.sourceSha256 &&
    source.byteLength === event.sourceByteLength
  );
}
function positiveInteger(value) {
  const number = Number(value);
  requireEvent(Number.isSafeInteger(number) && number > 0);
  return number;
}
const stages = [
  "omission",
  "reconciliation",
  "source",
  "dependency",
  "diagnostic",
  "candidate",
  "normalization-preview-change",
  "anchor-change",
  "refusal",
  "profile-inspection",
  "write-preflight",
  "written",
];

/** Validate admitted scope even when failure precedes the opening record. */
export function requireOperationScope(open) {
  const { operation, operationScope, policyOrigin, dryRun } = open;
  const repair = operation === "format" || operation === "normalize",
    inspect = operation.startsWith("inspect"),
    profile = operation === "inspect-profile",
    raw = policyOrigin === "intrinsic",
    stdin = operationScope.kind === "stdin",
    qualification = operation === "qualify-git",
    full = qualification || operationScope.kind === "repository";
  requireEvent(
    qualification === (operationScope.kind === "immutable-git-markdown") &&
      qualification === (policyOrigin === "trusted-git") &&
      (!qualification || !open.strict),
  );
  requireEvent(
    operation !== "unknown" &&
      (stdin || full || operationScope.kind === "selected-files") &&
      (!stdin || operation === "check") &&
      (!raw || stdin) &&
      (!profile || (full && !open.strict)) &&
      profile === (policyOrigin === "profile") &&
      repair === (operationScope.selectionBasis !== undefined) &&
      (full || !repair || operationScope.selectionBasis === "named") &&
      (repair || !dryRun) &&
      (operation === "normalize" || !open.updateLinks) &&
      (!open.excluded || (stdin && !raw)),
  );
  return { repair, inspect, profile, raw, stdin, full };
}

/** Refusal belongs to exit 1, and only a physical writer can fail at publication. */
export function requireOperationalFailure(code, stage, physicalWrite) {
  requireEvent(
    code &&
      code !== "REPAIR_REFUSED" &&
      stage &&
      (physicalWrite || stage !== "write"),
  );
}

function validateOpening(open) {
  const qualification = open.operation === "qualify-git";
  const expected = new Set(inventory(qualification).map((item) => item.name));
  if (open.operationScope?.selectionBasis)
    for (const key of [
      "maximumSourceBytes",
      "maximumOutputBytes",
      "maximumNormalizationChanges",
      "maximumWritePaths",
    ])
      expected.add(key);
  for (const item of open.limits) {
    if (item.name === "maxRequestIdCodePoints" && item.value !== null)
      requireEvent(Array.from(open.requestId).length <= Number(item.value));
    requireEvent(
      expected.delete(item.name) &&
        item.value !== "0" &&
        Number.isSafeInteger(Number(item.value)),
    );
  }
  requireEvent(!expected.size);
  requireEvent(
    qualification === Object.hasOwn(open, "qualification") &&
      qualification === (open.profile.kind === "trusted-request") &&
      qualification === (open.configurationOrigin?.kind === "trusted-snapshot"),
  );
  if (qualification) {
    // Trusted control paths and candidate documents live in different trees.
    const { qualification: q, configurationOrigin: origin, profile } = open;
    requireEvent(
      q.workflowCommitId === q.producerCommitId &&
        q.engineSha256 === open.engine.sourceSha256 &&
        q.candidateTreeId.length === q.candidateCommitId.length &&
        q.trustedTreeId.length === q.trustedCommitId.length &&
        q.profileSha256 === profile.bytesSha256 &&
        isCanonicalRelativePath(profile.path) &&
        profile.path.isWellFormed() &&
        q.requiredConsecutiveSamples === String(q.receiptSha256.length) &&
        origin.path === trustedStagingDirectory + "/policy.json" &&
        origin.source.path === defaultConfigurationPath &&
        (origin.source.kind === "file") ===
          (origin.source.bytesSha256 !== null) &&
        open.configurationBytesSha256 !== null &&
        open.effectiveConfigurationSha256 !== null &&
        open.rootPolicy === null,
    );
    return { controls: new Set() };
  }
  // A file observed in more than one opening role still has one byte identity.
  const identities = new Map();
  function member(path, sha) {
    return recordControlIdentity(identities, path, sha);
  }
  const policy = ({
    configurationOrigin: origin,
    configurationBytesSha256: sha,
  }) =>
    origin &&
    member(origin.path, sha) &&
    (origin.kind === "file") === (sha !== null);
  requireEvent(
    (["intrinsic", "profile"].includes(open.policyOrigin)
      ? open.configurationOrigin === null &&
        open.configurationBytesSha256 === null
      : policy(open) &&
        (open.policyOrigin === "override" ||
          open.configurationOrigin.path === defaultConfigurationPath)) &&
      (open.policyOrigin === "override"
        ? open.configurationOrigin.kind === "file" &&
          open.rootPolicy &&
          policy(open.rootPolicy) &&
          open.rootPolicy.configurationOrigin.path === defaultConfigurationPath
        : open.rootPolicy === null) &&
      (open.policyOrigin === "profile") ===
        (open.effectiveConfigurationSha256 === null) &&
      (["absent", "file"].includes(open.profile.kind)
        ? member(open.profile.path, open.profile.bytesSha256)
        : open.profile.path === null) &&
      (open.profile.kind !== "absent" ||
        open.profile.path === defaultExecutionProfilePath) &&
      (open.profile.kind === "file") === (open.profile.bytesSha256 !== null),
  );
  return { controls: new Set(identities.keys()), member };
}

/** Command-local ledger. Inputs and proposed effects are never inferred from
 * terminal counts. The same counters bind the writer's prefix and the reader's
 * observations, including after a partially successful replacement batch. */
export function eventState(open) {
  const { controls, member } = validateOpening(open);
  const {
    requestId,
    operation,
    operationScope,
    completeRepositoryCheck,
    policyOrigin,
    configurationOrigin,
    configurationBytesSha256,
    dryRun,
    strict,
  } = open;
  const binding = {
    schemaVersion: 1,
    requestId,
    operation,
    operationScope,
    completeRepositoryCheck,
    policyOrigin,
    configurationOrigin,
    configurationBytesSha256,
    ...(open.qualification ? { qualification: open.qualification } : {}),
  };
  const { repair, inspect, profile, raw, stdin, full } =
    requireOperationScope(open);
  const namedPreflight = full && operationScope.selectionBasis === "named";
  requireEvent(
    open.type === (full ? "execution" : "selection") &&
      completeRepositoryCheck === (operation === "check" && full),
  );
  const limits = new Map(open.limits.map(({ name, value }) => [name, value]));
  function within(name, count) {
    const limit = limits.get(name);
    requireEvent(limit === null || BigInt(count) <= BigInt(limit));
  }
  if (open.qualification)
    within("maxQualificationSamples", open.qualification.receiptSha256.length);
  requireEvent(stdin === Object.hasOwn(open, "stdinRequestBytes"));
  if (stdin) {
    requireEvent(
      raw
        ? open.profile.kind === "inline"
        : ["file", "absent"].includes(open.profile.kind),
    );
    within("maxRequestBytes", positiveInteger(open.stdinRequestBytes));
  }
  // operation.js admits input (including dependencies) and output batches
  // separately. An input read that failed admission can still have a digest.
  let inputBytes = 0n,
    possibleCrossing = 0n,
    crossingSource,
    outputBytes = 0n,
    diagnosticBytes = 2n;
  const documentFindings = new Map();
  function documentBytes(bytes) {
    within("maxSourceBytes", bytes);
    return BigInt(bytes);
  }
  const observeBoundary = boundaryObserver();
  const sources = new Map(),
    omitted = new Map(),
    decisions = new Map(),
    dependencies = new Set(),
    candidates = new Map(),
    changed = new Map(),
    edits = new Map(),
    fragments = new Set(),
    planningRefusals = new Map();
  const checked = hash(),
    selected = hash(),
    sequence = hash(),
    events = hash();
  let assessed = 0,
    targetRead = false,
    unread = false,
    skipped = 0,
    findings = 0,
    changes = 0,
    written = 0,
    firstAnchor,
    lastOrdinal,
    refusalPhase,
    needsMerge = false,
    merged = false,
    refusals = 0,
    profileSeen = false,
    blocked = false,
    quality = true,
    preflight = false,
    phase = -1,
    previous;
  function observe(event) {
    events.update(canonicalJson(event)).update("\n");
  }
  observe(open);
  function totals() {
    return {
      ...binding,
      checkedPhysicalSha256: checked.copy().digest("hex"),
      selectedPhysicalSha256: selected.copy().digest("hex"),
      selectedPathCount: String(sources.size - skipped),
      assessedPathCount: String(assessed),
      skippedPathCount: String(skipped),
      changedPathCount: String(changed.size),
      dependencyCount: String(dependencies.size),
      omittedPathCount: String(omitted.size),
      findingCount: String(findings),
      changeCount: String(changes),
      changesSha256: sequence.copy().digest("hex"),
    };
  }
  // Like JSON Quality v2.0.0 command-result.js checkSkips, reconcile the
  // known census even when a later operation fails. Untracked paths need
  // no Git decision and repository omissions need not be named targets.
  function reconcile(failed) {
    // Like JSON Quality v2.0.0 command-result.js, a known stdin selection
    // always denotes one buffer. Unknown populations use a compact failure.
    if (stdin) requireEvent(sources.size === 1);
    // Each digest is observed before aggregate admission. At most one read
    // can cross the limit. Graph completion (and thus any candidate) proves
    // all reads were admitted, even if a later publication fails.
    within(
      "maxTotalSourceBytes",
      inputBytes - (failed && !candidates.size ? possibleCrossing : 0n),
    );
    if (namedPreflight) requireEvent(sources.size > skipped);
    within("maxTotalSourceBytes", outputBytes);
    within("maxPathsPerSelectionStage", decisions.size);
    for (const [path, { decision }] of decisions)
      requireEvent((decision === "selected") === sources.has(path));
    // A verified checkout has no untracked sources or omissions. Each
    // unique decision already matches exactly one of these disjoint sets.
    if (open.qualification) {
      requireEvent(decisions.size === sources.size + omitted.size);
      requireQualificationCensus(
        decisions,
        configurationOrigin.source.kind === "default-absent",
        within,
      );
    }
    // Admission counts unchanged targets too. An over-limit selection can
    // still be reported on failure before any target has been read.
    if (repair && (!failed || targetRead))
      within("maximumWritePaths", sources.size - skipped);
    // Tracked inventory and selected files are independent selection stages.
    // Only explicit requests charge omissions to the named input count.
    within(
      "maxPathsPerSelectionStage",
      sources.size + (full ? 0 : omitted.size),
    );
  }
  // prepareNormalizeBatch can refuse a target during prose planning or an
  // inventoried reference during reverse lookup. Only policy has no subject.
  function refusal({ code, path, line, column }) {
    requireEvent(operation === "normalize");
    if (code === "NFC_RULE_DISABLED") {
      requireEvent(
        !refusals &&
          sources.size &&
          !dependencies.size &&
          !findings &&
          !candidates.size &&
          path === null &&
          line === null &&
          column === null,
      );
      for (const source of sources.values())
        requireEvent(
          source.analysisStatus === "not-requested" && !source.sha256,
        );
      return "policy";
    }
    requireEvent(path !== null && line !== null && column !== null);
    const target = candidates.has(path);
    switch (code) {
      case "ANCHOR_CHANGE_REQUIRES_UPDATE_LINKS":
        requireEvent(
          !open.updateLinks &&
            !refusals &&
            firstAnchor?.path === path &&
            firstAnchor.sourceLine === line &&
            firstAnchor.sourceColumn === column,
        );
        return "consent";
      case "OUT_OF_SCOPE_REFERENCE":
      case "PROTECTED_HTML_REFERENCE":
      case "UNREPRESENTABLE_FRAGMENT_EDIT":
        requireEvent(open.updateLinks && firstAnchor);
        if (code === "UNREPRESENTABLE_FRAGMENT_EDIT") requireEvent(target);
        else
          requireEvent(
            (code === "PROTECTED_HTML_REFERENCE" && target) ||
              sources.get(path)?.peerReason ||
              dependencies.has(path),
          );
        return "reference";
      case "UNMAPPABLE_PROSE":
      case "UNREPAIRABLE_NORMALIZATION_BOUNDARY":
        requireEvent(target && !changed.has(path));
        return "prose";
      case "STRUCTURE_CHANGED":
      case "OVERLAPPING_EDITS":
        // Failed prose planning retains the original. A failed fragment
        // merge retains only the prose candidate, after reverse inventory.
        requireEvent(target && !edits.get(path)?.fragment);
        needsMerge ||= changed.has(path);
        return "edit";
      default:
        requireEvent(false);
    }
  }
  function ready() {
    requireEvent(
      assessed === sources.size && candidates.size === sources.size - skipped,
    );
    if (operation === "normalize") {
      requireEvent(!fragments.size);
      requireEvent(edits.size === changed.size);
      for (const [path, { size }] of edits)
        requireEvent(String(size) === changed.get(path)?.candidateByteLength);
    }
  }
  const writes = changed.values();
  function accept(event) {
    const { type, path } = event;
    const next = stages.indexOf(type);
    requireEvent(event.requestId === requestId && next >= 0 && next >= phase);
    if (next !== phase) previous = undefined;
    phase = next;
    if (path != null)
      requireEvent(isCanonicalRelativePath(path) && path.isWellFormed());
    if (
      ["source", "dependency", "candidate", "written"].includes(type) ||
      (open.qualification && ["omission", "reconciliation"].includes(type))
    ) {
      requireEvent(previous === undefined || comparePath(previous, path) < 0);
      previous = path;
    }
    const source = sources.get(path);
    switch (type) {
      case "omission":
        requireEvent(!stdin && !profile && !omitted.has(path));
        if (!open.qualification)
          observeBoundary(path, event.reason, event.pattern, event.matchedPath);
        omitted.set(path, event);
        break;
      case "reconciliation": {
        requireEvent(full && !profile && !decisions.has(path));
        if (event.decision !== "selected") {
          const omission = omitted.get(path);
          requireEvent(
            omission?.reason === event.decision &&
              omission.pattern === event.pattern &&
              omission.matchedPath === event.matchedPath,
          );
        }
        decisions.set(path, event);
        break;
      }
      case "source":
        requireEvent(
          !profile &&
            !source &&
            !omitted.has(path) &&
            (path === null ? raw : !hasUnsupportedDialect(path)) &&
            (event.sha256 === null) === (event.byteLength === null) &&
            (event.analysisStatus !== "completed" || event.sha256 !== null) &&
            (!inspect ||
              (event.analysisStatus === "not-requested" &&
                event.sha256 === null)) &&
            (!event.peerReason || (repair && full)) &&
            (event.peerReason !== "git-ignored" || !decisions.has(path)) &&
            (event.peerReason !== "preflight" || namedPreflight) &&
            (!event.outsideDiscovery || (namedPreflight && !event.peerReason)),
        );
        if (!raw && !open.qualification) observeBoundary(path);
        // Physical sources are read in the emitted UTF-8 order. Only
        // the last observed incomplete one could have failed admission.
        // Stdin already passed both byte checks before analysis.
        // Even a known failure without a source digest crossed the worker
        // boundary. The measured frame must cover every disclosed field.
        if (stdin)
          requireEvent(
            stdinFrameMinimum(open, raw, event) <=
              BigInt(open.stdinRequestBytes),
          );
        if (event.sha256) {
          requireEvent(!unread);
          // A stdin buffer may use the same path as a physical control
          // without describing that file's bytes.
          if (!stdin && controls.has(path))
            requireEvent(member(path, event.sha256));
          const bytes = documentBytes(event.byteLength);
          inputBytes += bytes;
          crossingSource = path;
          possibleCrossing =
            !stdin && event.analysisStatus === "incomplete" ? bytes : 0n;
        } else unread = true;
        if (event.analysisStatus === "completed") assessed++;
        if (event.peerReason) skipped++;
        if (event.sha256 && !stdin) {
          physical(checked, event);
          if (repair && !event.peerReason) {
            targetRead = true;
            within("maximumSourceBytes", event.byteLength);
            physical(selected, event);
          }
        }
        sources.set(path, event);
        break;
      case "dependency": {
        if (open.qualification)
          requireEvent(
            eligibleQualificationDependency(
              path,
              decisions.get(path)?.decision,
            ),
          );
        else {
          requireEvent(!hasUnsupportedDialect(path));
          const omission = omitted.get(path);
          if (omission)
            requireEvent(omission.reason !== "operational-boundary");
          else observeBoundary(path);
        }
        requireEvent(
          !raw && !inspect && !unread && !source && !dependencies.has(path),
        );
        if (controls.has(path)) requireEvent(member(path, event.sha256));
        dependencies.add(path);
        within("maxReadDependencyDocuments", dependencies.size);
        // Dependencies follow all source reads but are published sorted,
        // not in read order. The largest possible final read gives the
        // observable lower bound without guessing graph traversal order.
        const bytes = documentBytes(event.byteLength);
        inputBytes += bytes;
        if (dependencies.size === 1 || bytes > possibleCrossing)
          possibleCrossing = bytes;
        crossingSource = undefined;
        break;
      }
      case "diagnostic": {
        requireEvent(!inspect && source?.sha256);
        // The batch collector can fail between emitting a finding and
        // marking that source complete. Admission already succeeded.
        if (path === crossingSource) possibleCrossing = 0n;
        const blocking =
          event.severity === "error" ||
          (strict && event.severity === "warning");
        const residual =
          !source.peerReason && residualAllowed(operation, event);
        quality &&= !blocking;
        blocked ||= blocking && !residual;
        within("maxDiagnostics", ++findings);
        // The batch collector counts its JSON array before event framing.
        // Cross-document graph findings arrive after the per-document gate
        // and share a rule with local findings, so only count certain members.
        if (event.rule !== "quality/unresolved-local-fragment") {
          const count = (documentFindings.get(path) ?? 0) + 1;
          within("maxDocumentDiagnostics", count);
          documentFindings.set(path, count);
        }
        if (limits.get("maxDiagnosticJsonBytes") !== null) {
          const diagnostic = { ...event };
          delete diagnostic.type;
          delete diagnostic.schemaVersion;
          delete diagnostic.requestId;
          diagnosticBytes +=
            BigInt(Buffer.byteLength(JSON.stringify(diagnostic))) +
            (findings > 1 ? 1n : 0n);
          within("maxDiagnosticJsonBytes", diagnosticBytes);
        }
        break;
      }
      case "candidate":
        requireEvent(
          repair &&
            !controls.has(path) &&
            sourceIdentity(source, event) &&
            !source.peerReason &&
            source.analysisStatus === "completed" &&
            event.changed === (event.sourceSha256 !== event.candidateSha256) &&
            (event.changed ||
              event.sourceByteLength === event.candidateByteLength),
        );
        within("maximumOutputBytes", event.candidateByteLength);
        outputBytes += documentBytes(event.candidateByteLength);
        candidates.set(path, event);
        if (event.changed) changed.set(path, event);
        break;
      case "normalization-preview-change": {
        if (event.kind === "local-fragment") {
          requireEvent(open.updateLinks);
          merged = true;
          fragments.add(event.afterByteLength + ":" + event.afterSha256);
        }
        requireEvent(
          operation === "normalize" &&
            changed.has(path) &&
            sourceIdentity(source, event) &&
            (previous === undefined || comparePath(previous, path) <= 0),
        );
        previous = path;
        const edit = edits.get(path) ?? {
          end: 0n,
          size: BigInt(source.byteLength),
        };
        const start = BigInt(event.sourceByteStart),
          end = BigInt(event.sourceByteEndExclusive);
        requireEvent(
          start >= edit.end &&
            end > start &&
            end <= BigInt(source.byteLength) &&
            end - start === BigInt(event.beforeByteLength) &&
            event.beforeSha256 !== event.afterSha256 &&
            event.sourceLine !== "0" &&
            event.sourceColumn !== "0",
        );
        // A whole-source replacement leaves no other bytes or edit spans.
        if (start === 0n && end === BigInt(source.byteLength)) {
          const candidate = changed.get(path);
          requireEvent(
            event.beforeSha256 === source.sha256 &&
              event.afterSha256 === candidate.candidateSha256 &&
              event.afterByteLength === candidate.candidateByteLength,
          );
        }
        edits.set(path, {
          prose: edit.prose || event.kind === "prose-nfc",
          fragment: edit.fragment || event.kind === "local-fragment",
          end,
          size: edit.size + BigInt(event.afterByteLength) - (end - start),
        });
        // Byte-length framing also distinguishes paths containing separators.
        for (const value of [
          path,
          event.sourceSha256,
          event.sourceByteLength,
          event.kind,
          event.sourceByteStart,
          event.sourceByteEndExclusive,
          event.beforeByteLength,
          event.beforeSha256,
          event.afterByteLength,
          event.afterSha256,
        ])
          sequence
            .update(String(Buffer.byteLength(value)))
            .update(":")
            .update(value);
        within("maximumNormalizationChanges", ++changes);
        break;
      }
      case "anchor-change": {
        // anchorChanges visits each heading once, skipping unchanged ones.
        const ordinal = positiveInteger(event.headingOrdinal);
        requireEvent(
          operation === "normalize" &&
            edits.get(path)?.prose &&
            (previous === undefined ||
              (previous === path
                ? ordinal > lastOrdinal
                : comparePath(previous, path) < 0)) &&
            event.oldAnchor.isWellFormed() &&
            event.newAnchor.isWellFormed() &&
            event.oldAnchor !== event.newAnchor,
        );
        firstAnchor ??= event;
        lastOrdinal = ordinal;
        previous = path;
        // normalize-batch.js encodeFragment emits either spelling. Several
        // references, including cross-file ones, may share one new anchor.
        if (fragments.size)
          for (const spelling of [
            event.newAnchor,
            encodeURIComponent(event.newAnchor),
          ])
            fragments.delete(
              Buffer.byteLength(spelling) + ":" + digest(spelling),
            );
        break;
      }
      case "refusal": {
        const phase = refusal(event);
        // prepareNormalization can report several prose boundaries, but
        // stops before applying edits. Verification returns at most one
        // refusal per target. Other targets plan independently.
        if (phase === "prose" || phase === "edit") {
          if (planningRefusals.has(path))
            requireEvent(
              phase === "prose" && planningRefusals.get(path) === "prose",
            );
          planningRefusals.set(path, phase);
        }
        if (refusals)
          requireEvent(
            (phase === "reference" && refusalPhase === "reference") ||
              (["prose", "edit"].includes(phase) &&
                ["prose", "edit"].includes(refusalPhase)),
          );
        if (refusalPhase !== "prose") refusalPhase = phase;
        refusals++;
        blocked = true;
        break;
      }
      case "profile-inspection":
        if (event.requiredConsecutiveSamples !== null)
          within(
            "maxQualificationSamples",
            positiveInteger(event.requiredConsecutiveSamples),
          );
        requireEvent(
          profile &&
            !profileSeen &&
            new Set(event.runtimes.map((runtime) => runtime.name)).size ===
              event.runtimes.length &&
            event.runtimes.every((runtime) =>
              member(runtime.file, runtime.sha256),
            ),
        );
        profileSeen = true;
        break;
      case "write-preflight":
        requireEvent(
          repair &&
            (full || !omitted.size) &&
            !preflight &&
            !blocked &&
            (!firstAnchor || open.updateLinks) &&
            isDeepStrictEqual(event, preflightEvent()),
        );
        reconcile(false);
        ready();
        preflight = true;
        break;
      case "written": {
        const candidate = writes.next().value;
        requireEvent(
          preflight &&
            !dryRun &&
            candidate?.path === path &&
            candidate.candidateSha256 === event.sha256 &&
            candidate.candidateByteLength === event.byteLength,
        );
        written++;
        break;
      }
    }
    observe(event);
  }
  function preflightEvent() {
    return { ...totals(), type: "write-preflight" };
  }
  function finish({
    status,
    code,
    stage,
    backlinkCoverage = null,
    files,
    uncertainPath = null,
  }) {
    const failed = status === 2;
    requireEvent([0, 1, 2].includes(status));
    if (!preflight) reconcile(failed);
    // Interrupted planning need not have completed reverse lookup. Once
    // preflight is observed, a later write error cannot erase the inventory.
    if (!failed || preflight || refusalPhase === "reference")
      requireEvent(Boolean(firstAnchor) === (backlinkCoverage !== null));
    // A reference or prose refusal stops the batch before fragment merges.
    // The edit list may itself be interrupted before anchors are published.
    if (needsMerge || (merged && (!failed || firstAnchor || refusals)))
      requireEvent(
        (!refusals || refusalPhase === "edit") &&
          backlinkCoverage &&
          backlinkCoverage.inventoriedDocuments !== "0",
      );
    if (backlinkCoverage) {
      const count = BigInt(backlinkCoverage.inventoriedDocuments);
      within("maxPathsPerSelectionStage", count);
      requireEvent(
        firstAnchor &&
          (count === 0n
            ? refusals && refusalPhase !== "reference"
            : open.updateLinks &&
              refusalPhase !== "prose" &&
              // reverseInventory includes every selected member and the
              // same Markdown predicate as forward reads, including opt-ins.
              count === BigInt(sources.size + dependencies.size)),
      );
    }
    const disabled = refusalPhase === "policy";
    if (open.qualification)
      requireEvent(open.qualification.exitCode === status);
    if (!failed) {
      requireEvent(
        status === (blocked ? 1 : 0) &&
          profileSeen === profile &&
          (inspect || disabled || assessed === sources.size) &&
          (full || sources.size > 0) &&
          (full || !omitted.size) &&
          preflight === (repair && !blocked) &&
          (dryRun || blocked || written === changed.size),
      );
      if (repair && !disabled) ready();
    }
    if (files) {
      // Like JSON Quality v2.0.0 command-result.js, reconcile the entire
      // named set. Only explicit selection can omit a requested target.
      const expected = new Set(files);
      for (const [path, source] of sources)
        requireEvent(expected.delete(path) === !source.peerReason);
      if (!full)
        for (const path of omitted.keys()) requireEvent(expected.delete(path));
      requireEvent(expected.size === 0);
    }
    const physicalWrite = repair && !dryRun;
    // As in JSON Quality v2.0.0 command-result.js, recovery is bound to
    // the acknowledged prefix and the next possible replacement.
    if (failed && (written || uncertainPath !== null))
      requireEvent(stage === "write");
    if (uncertainPath !== null)
      requireEvent(
        failed &&
          physicalWrite &&
          preflight &&
          writes.next().value?.path === uncertainPath,
      );
    const type = failed
      ? physicalWrite
        ? "write-failure"
        : "failure"
      : inspect
        ? "inspection-terminal"
        : !repair
          ? raw
            ? "terminal"
            : full
              ? "execution-terminal"
              : "selection-terminal"
          : dryRun
            ? operation === "normalize"
              ? "normalization-preview-terminal"
              : "format-preview-terminal"
            : blocked
              ? "write-failure"
              : "write-terminal";
    if (failed) requireOperationalFailure(code, stage, physicalWrite);
    const final = {
      ...totals(),
      type,
      qualityPassed:
        failed || inspect || disabled ? null : quality && !refusals,
      contractSatisfied: failed || inspect ? null : !blocked,
      preflightComplete: preflight,
      writtenPathCount: String(written),
      uncertainPath,
      pendingPathCount: String(
        physicalWrite && preflight
          ? changed.size - written - Number(uncertainPath !== null)
          : 0,
      ),
      backlinkCoverage,
      ...(failed
        ? failureFacts(code, stage)
        : {
            code: repair && blocked ? "REPAIR_REFUSED" : null,
            stage: null,
            recovery: null,
          }),
    };
    // Include the decision and recovery facts in the commitment, excluding
    // only the digest itself. Reordering object keys is immaterial.
    observe(final);
    return { ...final, eventsSha256: events.digest("hex") };
  }
  return {
    accept,
    preflightEvent,
    finish,
    checkDelivery: (bytes) => within("maxToolOutputBytes", bytes),
  };
}
