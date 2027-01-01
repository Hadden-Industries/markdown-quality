// SPDX-License-Identifier: AGPL-3.0-only
import { terminalText } from "./contracts.js";
export { writeOutput } from "./cli-streams.js";

export function renderSummary(
  result,
  {
    diagnosticLevel = "info",
    quiet = false,
    peers = [],
    rootPolicy,
    raw,
    excluded,
    outsideDiscovery,
  } = {},
) {
  const lines = [],
    hidden = { info: 0, warning: 0 };
  if (raw)
    lines.push(
      "Intrinsic GFM checks only. Filesystem-dependent checks unassessed.",
    );
  if (excluded)
    lines.push(
      "The supplied path is ordinarily excluded. Explicit check uses the supplied bytes.",
    );
  for (const d of result.diagnostics) {
    if (
      (d.severity === "info" && diagnosticLevel !== "info") ||
      (d.severity === "warning" && diagnosticLevel === "error")
    ) {
      hidden[d.severity]++;
      continue;
    }
    lines.push(
      `${terminalText(d.path ?? "stdin")}:${d.line}:${d.column}: ${d.severity}: ${d.rule.startsWith(d.source + "/") ? d.rule : d.source + "/" + d.rule}: ${terminalText(d.message)}`,
    );
  }
  for (const r of result.refusals)
    lines.push(
      `${r.path === null ? "" : terminalText(r.path) + ": "}${r.code}: ${terminalText(r.message)}`,
    );
  for (const e of result.errors)
    lines.push(`${e.code}: ${terminalText(e.message)}`);
  if (!quiet || result.exitCode !== 0) {
    lines.push(
      `${result.operation} ${result.operationStatus}; quality ${result.qualityStatus}${result.qualityBasis ? ` (${result.qualityBasis})` : ""}; ${result.document ? "supplied logical input" : result.selection.mode + " physical selection"}; ${result.selection.files.length} documents; ${result.selection.omissions.length} omitted; ${result.selection.readDependencies.length} dependencies read; ${result.writtenPaths.length} written.`,
    );
    if (rootPolicy)
      for (const [role, policy] of [
        ["Root", rootPolicy],
        ["Override", result],
      ])
        lines.push(
          role +
            " policy: " +
            terminalText(policy.configurationOrigin.path) +
            " (" +
            (policy.configurationBytesSha256 ?? "verified absent") +
            ").",
        );
    if (result.dryRun)
      for (const record of result.documentResults)
        if (record.candidate)
          lines.push(
            `${terminalText(record.path)}: ${record.candidate.changed ? "changed" : "unchanged"}; ${record.candidate.inputBytes} -> ${record.candidate.outputBytes} bytes (preview).`,
          );
  }
  for (const path of outsideDiscovery ?? [])
    lines.push(
      terminalText(path) + ": named target outside ordinary discovery.",
    );
  for (const { path, reason } of peers)
    lines.push(terminalText(path) + ": skipped for repair (" + reason + ").");
  for (const omitted of result.selection.omissions)
    lines.push(
      `${terminalText(omitted.path)}: omitted (${omitted.reason}); not checked or repaired.`,
    );
  if (result.backlinkCoverage !== null)
    lines.push(
      `External backlinks: ${result.backlinkCoverage.externalReferences}; ${result.backlinkCoverage.inventoriedDocuments} local documents inventoried. No complete backlink coverage is claimed.`,
    );
  if (
    ["format", "normalize"].includes(result.operation) &&
    result.exitCode === 0 &&
    result.qualityStatus === "findings"
  )
    lines.push(
      `The requested ${result.operation} repair completed, but reported findings remain; run check for the complete policy verdict.`,
    );
  for (const [severity, count] of Object.entries(hidden))
    if (count)
      lines.push(
        `${count} ${severity === "info" ? "information" : "warning"} diagnostic${count === 1 ? "" : "s"} hidden.`,
      );
  if (result.strict && result.exitCode === 1 && hidden.warning)
    lines.push(
      `Strict mode blocked on ${hidden.warning} hidden warning diagnostic${hidden.warning === 1 ? "" : "s"}.`,
    );
  if (result.exitCode === 2 && result.writtenPaths.length)
    lines.push(
      `Partial repair: ${result.writtenPaths.length} confirmed writes remain applied; inspect pending files before retrying.`,
    );
  if (result.operation === "inspect" && !quiet) {
    for (const path of result.selection.files)
      lines.push(terminalText(path) + ": selected.");
    if (result.configurationOrigin && !rootPolicy)
      lines.push(
        "Policy: " +
          terminalText(result.configurationOrigin.path) +
          " (" +
          (result.configurationBytesSha256 ?? "verified absent") +
          ").",
      );
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}
