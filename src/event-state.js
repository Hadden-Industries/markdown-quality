// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalJson, residualAllowed } from "./contracts.js";
import { isCanonicalRelativePath } from "./canonical-path.js";
import { failureFacts } from "./event-contract.js";

export function requireEvent(condition) {
  if (!condition)
    throw Object.assign(new Error("Invalid Markdown event stream."), {
      code: "INVALID_EVENT",
    });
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
    full = operationScope.kind === "repository";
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

/** Command-local ledger. Inputs and proposed effects are never inferred from
 * terminal counts. The same counters bind the writer's prefix and the reader's
 * observations, including after a partially successful replacement batch. */
export function eventState(open) {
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
  };
  const { repair, inspect, profile, raw, stdin, full } =
    requireOperationScope(open);
  requireEvent(
    open.type === (full ? "execution" : "selection") &&
      completeRepositoryCheck === (operation === "check" && full),
  );
  const sources = new Map(),
    omitted = new Set(),
    decisions = new Map(),
    dependencies = new Set(),
    candidates = new Map(),
    changed = new Map(),
    edits = new Map();
  const checked = hash(),
    selected = hash(),
    sequence = hash(),
    events = hash();
  let assessed = 0,
    skipped = 0,
    findings = 0,
    changes = 0,
    written = 0,
    anchors = 0,
    fragmentEdit = false,
    refusals = 0,
    profileSeen = false,
    blocked = false,
    quality = true,
    disabled = false,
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
  function ready() {
    requireEvent(
      assessed === sources.size && candidates.size === sources.size - skipped,
    );
    if (operation === "normalize") {
      requireEvent(!fragmentEdit || anchors > 0);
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
    if (["source", "dependency", "candidate", "written"].includes(type)) {
      requireEvent(previous === undefined || comparePath(previous, path) < 0);
      previous = path;
    }
    const source = sources.get(path);
    switch (type) {
      case "omission":
        requireEvent(!stdin && !profile && !omitted.has(path));
        omitted.add(path);
        break;
      case "reconciliation":
        requireEvent(full && !profile && !decisions.has(path));
        decisions.set(path, event.decision);
        break;
      case "source":
        requireEvent(
          !profile &&
            !source &&
            !omitted.has(path) &&
            (path !== null || raw) &&
            (event.sha256 === null) === (event.byteLength === null) &&
            (event.analysisStatus !== "completed" || event.sha256 !== null) &&
            (!inspect ||
              (event.analysisStatus === "not-requested" &&
                event.sha256 === null)) &&
            (!event.peerReason || (repair && full)) &&
            (!event.outsideDiscovery ||
              (full &&
                operationScope.selectionBasis === "named" &&
                !event.peerReason)),
        );
        if (event.analysisStatus === "completed") assessed++;
        if (event.peerReason) skipped++;
        if (event.sha256 && !stdin) {
          physical(checked, event);
          if (repair && !event.peerReason) physical(selected, event);
        }
        sources.set(path, event);
        break;
      case "dependency":
        requireEvent(!raw && !inspect && !source && !dependencies.has(path));
        dependencies.add(path);
        break;
      case "diagnostic": {
        requireEvent(!inspect && source);
        const blocking =
          event.severity === "error" ||
          (strict && event.severity === "warning");
        const residual =
          !source.peerReason && residualAllowed(operation, event);
        quality &&= !blocking;
        blocked ||= blocking && !residual;
        findings++;
        break;
      }
      case "candidate":
        requireEvent(
          repair &&
            sourceIdentity(source, event) &&
            !source.peerReason &&
            source.analysisStatus === "completed" &&
            event.changed === (event.sourceSha256 !== event.candidateSha256) &&
            (event.changed ||
              event.sourceByteLength === event.candidateByteLength),
        );
        candidates.set(path, event);
        if (event.changed) changed.set(path, event);
        break;
      case "normalization-preview-change": {
        if (event.kind === "local-fragment") {
          requireEvent(open.updateLinks);
          fragmentEdit = true;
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
        edits.set(path, {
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
        changes++;
        break;
      }
      case "anchor-change":
        requireEvent(operation === "normalize" && changed.has(path));
        anchors++;
        break;
      case "refusal":
        requireEvent(operation === "normalize");
        disabled ||= event.code === "NFC_RULE_DISABLED";
        refusals++;
        blocked = true;
        break;
      case "profile-inspection":
        requireEvent(
          profile &&
            !profileSeen &&
            new Set(event.runtimes.map((runtime) => runtime.name)).size ===
              event.runtimes.length &&
            event.runtimes.every((runtime) =>
              isCanonicalRelativePath(runtime.file),
            ),
        );
        profileSeen = true;
        break;
      case "write-preflight":
        requireEvent(
          repair &&
            !preflight &&
            !blocked &&
            (!anchors || open.updateLinks) &&
            isDeepStrictEqual(event, preflightEvent()),
        );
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
    if (backlinkCoverage) {
      const count = BigInt(backlinkCoverage.inventoriedDocuments);
      requireEvent(
        anchors &&
          (open.updateLinks
            ? (count === 0n && refusals) ||
              (count >= BigInt(sources.size) &&
                count <= BigInt(sources.size + dependencies.size))
            : count === 0n && refusals),
      );
    }
    if (!failed) {
      requireEvent(
        status === (blocked ? 1 : 0) &&
          profileSeen === profile &&
          (inspect || disabled || assessed === sources.size) &&
          (!disabled || (assessed === 0 && !findings && !candidates.size)) &&
          (full || sources.size > 0) &&
          (full || !omitted.size) &&
          (!stdin || sources.size === 1) &&
          preflight === (repair && !blocked) &&
          (dryRun || blocked || written === changed.size) &&
          Boolean(anchors) === (backlinkCoverage !== null),
      );
      if (repair && !disabled) ready();
      for (const [path, decision] of decisions)
        requireEvent((decision === "selected") === sources.has(path));
    }
    if (files) {
      // Like JSON Quality v2.0.0 command-result.js, reconcile the entire
      // named set. Only explicit selection can omit a requested target.
      const expected = new Set(files);
      for (const [path, source] of sources)
        requireEvent(expected.delete(path) === !source.peerReason);
      if (!full)
        for (const path of omitted) requireEvent(expected.delete(path));
      requireEvent(expected.size === 0);
    }
    const physicalWrite = repair && !dryRun;
    if (uncertainPath !== null)
      requireEvent(
        failed &&
          stage === "write" &&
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
  return { accept, preflightEvent, finish };
}
