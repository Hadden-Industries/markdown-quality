// SPDX-License-Identifier: AGPL-3.0-only
import { earlyFailure, requestFacts } from "./event-contract.js";
import { comparePath, eventState } from "./event-state.js";
import { validateMarkdownEvent } from "./events.js";
import { inventory } from "./cli-controls.js";
import { runtimeIdentity } from "./result-construction.js";
import { digest } from "./contracts.js";

const decimal = (value) => (value == null ? null : String(value));
function limits(
  { command, controlOrigins, transformControls, admission },
  resources,
  analyzerLimits,
) {
  const values = inventory(command === "qualify-git").map(
    ({ key, name, scope }) => {
      if (scope === "admission")
        return {
          name,
          value: decimal(admission[key]),
          origin: controlOrigins[name] ?? "package-default",
        };
      const analysis = scope === "analyzerLimits";
      return {
        name,
        value: decimal(
          (analysis ? analyzerLimits : resources.executionLimits)[key],
        ),
        origin:
          controlOrigins[name] ??
          resources.origins[analysis ? "analyzerLimits." + key : key],
      };
    },
  );
  if (transformControls) {
    const bounds = {
      maximumSourceBytes: analyzerLimits.maxDocumentBytes,
      maximumOutputBytes: analyzerLimits.maxDocumentBytes,
      maximumWritePaths: analyzerLimits.maxPathsPerSelectionStage,
      ...transformControls,
    };
    for (const [name, value] of Object.entries(bounds))
      values.push({
        name,
        value: decimal(value),
        origin:
          controlOrigins[name] ??
          (name === "maximumNormalizationChanges"
            ? "package-default"
            : "derived"),
      });
  }
  return values;
}

/** Project only observed facts. This iterator can end before the first
 * replacement and resume with individually confirmed writes and the verdict. */
export function commandEvents({
  requestId,
  admitted,
  trusted,
  result,
  profile,
  resources,
  request,
}) {
  const operation = admitted.command;
  // Neither policy nor selection failures establish an assessed population.
  if (
    result?.exitCode === 2 &&
    !result.writtenPaths.length &&
    (!result.resourcePolicy ||
      trusted.selectionComplete === false ||
      (!admitted.raw && !result.configurationOrigin) ||
      (admitted.values.config !== undefined && !trusted.rootPolicy))
  )
    return [
      validateMarkdownEvent(
        earlyFailure(
          requestId,
          operation,
          admitted,
          result.errors[0].code,
          "input",
        ),
      ),
    ];
  const facts = requestFacts(admitted);
  const event = (type, fields) =>
    validateMarkdownEvent({ schemaVersion: 1, requestId, type, ...fields });
  const origin = trusted.profileSnapshot.origin;
  const opening = event(
    operation === "qualify-git" || facts.operationScope.kind === "repository"
      ? "execution"
      : "selection",
    {
      ...facts,
      ...(trusted.qualification
        ? { qualification: trusted.qualification }
        : {}),
      ...(admitted.stdin
        ? { stdinRequestBytes: String(trusted.stdinRequestBytes) }
        : {}),
      engine: result?.engine ?? profile.engine,
      runtime: result?.runtime ?? runtimeIdentity(),
      configurationOrigin: result?.configurationOrigin ?? null,
      configurationBytesSha256: result?.configurationBytesSha256 ?? null,
      effectiveConfigurationSha256:
        result?.effectiveConfigurationSha256 ?? null,
      rootPolicy: trusted.rootPolicy ?? null,
      profile: {
        kind: origin.kind,
        path: origin.path,
        bytesSha256: origin.bytesSha256,
      },
      excluded: trusted.excluded ?? false,
      limits: limits(
        admitted,
        result?.resourcePolicy ?? resources,
        result?.configuration?.analyzerLimits ?? resources.analyzerLimits,
      ),
    },
  );
  const state = eventState(opening);
  function emit(type, fields) {
    const record = event(type, fields);
    state.accept(record);
    return record;
  }
  const candidates = new Map();
  function* prefix({ preflight = false } = {}) {
    yield opening;
    if (profile) {
      yield emit("profile-inspection", {
        resourceLimitMode: profile.resourceLimitMode,
        requiredConsecutiveSamples: decimal(profile.requiredConsecutiveSamples),
        // The resolver records one observation in declaration order. Preserve
        // SDK spelling there and publish the canonical observed member here.
        runtimes: Object.entries(profile.declarations).map(
          ([name, { sha256, pointer }], index) => ({
            name,
            version: profile.runtimes[name],
            file: trusted.profileSnapshot.runtimeObservations[index].member,
            sha256,
            pointer: pointer ?? null,
          }),
        ),
      });
      return;
    }
    const inputs = new Map(
      (trusted.inputs ?? []).map((input) => [input.path, input]),
    );
    if (admitted.raw) {
      const bytes = Buffer.from(request.document.contentBase64, "base64");
      inputs.set(request.document.path, {
        byteLength: bytes.length,
        sha256: digest(bytes),
      });
    }
    const peers = new Map(
      trusted.peers?.map((item) => [item.path, item.reason]),
    );
    const outside = new Set(trusted.outsideDiscovery);
    // SDK 7 preserves historical code-unit order. Project a separate
    // UTF-8 ordering for all immutable Git inventories.
    const ordered = (items) =>
      operation === "qualify-git"
        ? [...items].sort((a, b) => comparePath(a.path, b.path))
        : items;
    for (const omission of ordered(result.selection.omissions))
      yield emit("omission", omission);
    for (const decision of ordered(result.selection.reconciliationDecisions))
      yield emit("reconciliation", decision);
    const records = new Map(
      result.documentResults.map((item) => [item.path, item]),
    );
    const paths =
      operation === "qualify-git"
        ? [...result.selection.files].sort(comparePath)
        : result.selection.files;
    for (const path of paths) {
      const { analysisStatus = "not-requested", candidate } =
        records.get(path) ?? {};
      const input = inputs.get(path);
      yield emit("source", {
        path,
        analysisStatus,
        sha256: input?.sha256 ?? null,
        byteLength: decimal(input?.byteLength),
        peerReason: peers.get(path) ?? null,
        outsideDiscovery: outside.has(path),
      });
      if (candidate) candidates.set(path, candidate);
    }
    for (const path of [...result.selection.readDependencies].sort(
      comparePath,
    )) {
      const input = inputs.get(path);
      yield emit("dependency", {
        path,
        sha256: input.sha256,
        byteLength: decimal(input.byteLength),
      });
    }
    for (const diagnostic of result.diagnostics)
      yield emit("diagnostic", diagnostic);
    for (const [path, candidate] of candidates)
      yield emit("candidate", {
        path,
        sourceSha256: candidate.inputSha256,
        sourceByteLength: String(candidate.inputBytes),
        candidateSha256: candidate.outputSha256,
        candidateByteLength: String(candidate.outputBytes),
        changed: candidate.changed,
      });
    for (const edit of result.proposedChanges) {
      const source = inputs.get(edit.path);
      yield emit("normalization-preview-change", {
        ...Object.fromEntries(
          Object.entries(edit).map(([key, value]) => [key, String(value)]),
        ),
        sourceSha256: source.sha256,
        sourceByteLength: String(source.byteLength),
      });
    }
    for (const anchor of result.anchorChanges)
      yield emit("anchor-change", {
        ...anchor,
        headingOrdinal: String(anchor.headingOrdinal),
      });
    for (const refusal of result.refusals) yield emit("refusal", refusal);
    if (preflight) yield emit("write-preflight", state.preflightEvent());
  }
  function written(path) {
    const candidate = candidates.get(path);
    return emit("written", {
      path,
      sha256: candidate.outputSha256,
      byteLength: String(candidate.outputBytes),
    });
  }
  function terminal() {
    const coverage = result?.backlinkCoverage;
    return validateMarkdownEvent(
      state.finish({
        status: result?.exitCode ?? 0,
        files: admitted.files,
        code: result?.errors[0]?.code,
        uncertainPath: trusted.uncertainPath,
        stage:
          result?.writtenPaths.length ||
          result?.documentResults.some((item) => item.writeStatus === "pending")
            ? "write"
            : "analysis",
        backlinkCoverage: coverage
          ? {
              ...coverage,
              inventoriedDocuments: String(coverage.inventoriedDocuments),
            }
          : null,
      }),
    );
  }
  return {
    checkDelivery: state.checkDelivery,
    prefix,
    written,
    terminal,
    *[Symbol.iterator]() {
      const preflight =
        ["format", "normalize"].includes(operation) &&
        (result.exitCode === 0 ||
          result.documentResults.some((item) =>
            ["pending", "written", "unchanged"].includes(item.writeStatus),
          ));
      yield* prefix({ preflight });
      for (const path of result?.writtenPaths ?? []) yield written(path);
      yield terminal();
    },
  };
}
