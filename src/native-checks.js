// SPDX-License-Identifier: AGPL-3.0-only
import { runNative } from "./native-tool.js";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, fail, exceeds, OperationError } from "./contracts.js";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";
import {
  removeStagedFile,
  nativeCheckConfig,
  verifyNativeStaging,
  verifyStagedFile,
  writeStagedFile,
} from "./native-staging.js";

/** Bind an admitted check to its exact bytes, executable identity and owned policy. */
export function bindNativeCheck(tool, input, report) {
  return {
    input,
    toolSha256: tool.sha256,
    configuration: nativeCheckConfig,
    report,
  };
}
export function matchesNativeCheck(tool, input, check) {
  return (
    check?.input === input &&
    check.toolSha256 === tool.sha256 &&
    check.configuration === nativeCheckConfig &&
    typeof check.report?.wouldReformat === "boolean" &&
    Array.isArray(check.report.diagnostics)
  );
}
function reportBound(text, staging) {
  return (
    3200 * text.split("\n").length +
    512 +
    (staging
      ? Buffer.byteLength(
          JSON.stringify(
            join(staging.path, nativeInputName(nativeGroupCapacity - 1)),
          ),
        )
      : 0)
  );
}
/** Avoid speculative checking where the qualified file protocol cannot apply. */
export function nativeFileCheckEligible(
  text,
  staging,
  budgets = defaultAnalyzerLimits,
) {
  return (
    Boolean(staging) &&
    !exceeds(Buffer.byteLength(text), budgets.maxDocumentBytes) &&
    !exceeds(reportBound(text, staging) + 2, budgets.maxNativeOutputBytes)
  );
}

/** Check bounded exact snapshots; partition before invocation, never retry failed groups. */
export function runNativeChecks(
  tool,
  texts,
  staging,
  observer,
  budgets = defaultAnalyzerLimits,
) {
  const results = [];
  let pending = [],
    bound = 2,
    bytes = 0;
  function observe(indices, operation) {
    observer?.start(indices);
    const started = performance.now();
    try {
      return operation();
    } finally {
      observer?.finish(indices, performance.now() - started);
    }
  }
  function flush() {
    if (!pending.length) return;
    const group = pending;
    pending = [];
    bound = 2;
    bytes = 0;
    results.push(
      ...observe(
        group.map((item) => item.index),
        () =>
          checkFiles(
            tool,
            group.map((item) => item.text),
            staging,
            budgets,
          ),
      ),
    );
  }
  for (const [index, text] of texts.entries()) {
    const inputBytes = Buffer.byteLength(text);
    if (exceeds(inputBytes, budgets.maxDocumentBytes))
      fail("DOCUMENT_LIMIT", "Native input exceeds the size limit.");
    // Pinned check.rs emits at most two retained findings per source line and
    // at most 203 excerpt characters. Include worst JSON escaping, pretty-print
    // overhead and the complete staged pathname; keep large cases on stdin.
    const outputBound = reportBound(text, staging);
    if (!staging || exceeds(outputBound + 2, budgets.maxNativeOutputBytes)) {
      flush();
      results.push(
        observe([index], () => ({
          diagnostics: runNative(tool, text, true, budgets),
          wouldReformat: null,
        })),
      );
      continue;
    }
    if (
      pending.length === nativeGroupCapacity ||
      bytes + inputBytes > nativeGroupInputBytes ||
      exceeds(bound + outputBound, budgets.maxNativeOutputBytes)
    )
      flush();
    pending.push({ index, text });
    bytes += inputBytes;
    bound += outputBound;
  }
  flush();
  return results;
}

function checkFiles(tool, texts, staging, budgets) {
  verifyNativeStaging(staging);
  const files = [];
  let primaryFailure;
  try {
    for (const [index, text] of texts.entries())
      files.push(writeStagedFile(staging, nativeInputName(index), text));
    verifyNativeStaging(staging);
    for (const [index, file] of files.entries())
      verifyStagedFile(staging, file, texts[index]);
    const result = spawnSync(
      tool.executable,
      [
        "--native",
        "--config",
        join(staging.path, "snapper-check.toml"),
        ...nativeFormatArguments(),
        "--check",
        "--output-format",
        "json",
        ...files.map((file) => file.path),
      ],
      {
        cwd: fileURLToPath(new URL("../assets/", import.meta.url)),
        env: {
          ...Object.fromEntries(
            ["SystemRoot", "WINDIR", "TEMP", "TMP", "LANG", "LC_ALL"]
              .filter((key) => process.env[key])
              .map((key) => [key, process.env[key]]),
          ),
          ...nativeThreadEnvironment(budgets),
        },
        shell: false,
        timeout: budgets.nativeInvocationTimeoutMs ?? 0,
        maxBuffer: budgets.maxNativeOutputBytes ?? Infinity,
        windowsHide: true,
      },
    );
    return readReports(result, files, texts);
  } catch (error) {
    primaryFailure = error;
    throw error;
  } finally {
    let cleanupFailure;
    for (const file of files) {
      try {
        removeStagedFile(staging, file);
      } catch (error) {
        cleanupFailure ??= error;
      }
    }
    if (cleanupFailure) {
      if (primaryFailure instanceof OperationError)
        fail(
          primaryFailure.code,
          primaryFailure.message + " " + cleanupFailure.message,
        );
      throw cleanupFailure;
    }
  }
}

function readReports(result, files, texts) {
  if (result.error || result.signal || ![0, 1].includes(result.status))
    fail("NATIVE_FAILURE", "Native check failed or exceeded resource limits.");
  let reports;
  try {
    reports = JSON.parse(decode(result.stdout));
  } catch {
    fail("NATIVE_REPORT", "Malformed native JSON.");
  }
  if (!Array.isArray(reports) || reports.length > files.length)
    fail("NATIVE_REPORT", "Invalid native group report.");
  // Source/binary fixtures qualify omitted clean records: every eligible owned
  // file is processed before JSON is emitted, and all I/O failures exit fatally.
  const checked = texts.map(() => ({ diagnostics: [], wouldReformat: false }));
  const paths = new Map(files.map((file, index) => [file.path, index]));
  const seen = new Set();
  for (const report of reports) {
    if (
      !report ||
      typeof report !== "object" ||
      Array.isArray(report) ||
      Object.keys(report).length !== 5 ||
      !paths.has(report.file) ||
      seen.has(report.file)
    )
      fail("NATIVE_REPORT", "Invalid native group attribution.");
    const index = paths.get(report.file),
      text = texts[index];
    const sourceLines =
      text === "" ? 0 : text.split("\n").length - Number(text.endsWith("\n"));
    if (
      report.original_lines !== sourceLines ||
      !Number.isSafeInteger(report.formatted_lines) ||
      report.formatted_lines < 0 ||
      typeof report.would_reformat !== "boolean" ||
      !Array.isArray(report.diagnostics) ||
      (!report.would_reformat && !report.diagnostics.length)
    )
      fail("NATIVE_REPORT", "Invalid native group coverage.");
    seen.add(report.file);
    const findings = new Set();
    for (const diagnostic of report.diagnostics) {
      if (
        !diagnostic ||
        Object.keys(diagnostic).length !== 3 ||
        !nativeDiagnosticKinds.includes(diagnostic.kind) ||
        !Number.isSafeInteger(diagnostic.line) ||
        diagnostic.line < 1 ||
        diagnostic.line > sourceLines ||
        typeof diagnostic.excerpt !== "string" ||
        [...diagnostic.excerpt].length > 203 ||
        findings.has(`${diagnostic.kind}:${diagnostic.line}`)
      )
        fail("NATIVE_REPORT", "Invalid or unknown native diagnostic.");
      findings.add(`${diagnostic.kind}:${diagnostic.line}`);
      const mapped = nativeDiagnostic(diagnostic);
      if (mapped) checked[index].diagnostics.push(mapped);
    }
    checked[index].wouldReformat = report.would_reformat;
  }
  if (result.status !== Number(checked.some((item) => item.wouldReformat)))
    fail("NATIVE_REPORT", "Inconsistent native failure report.");
  return checked;
}

import {
  nativeFormatArguments,
  nativeThreadEnvironment,
} from "./native-policy.js";
import {
  nativeDiagnostic,
  nativeDiagnosticKinds,
  nativeGroupCapacity,
  nativeGroupInputBytes,
  nativeInputName,
} from "./native-protocol.js";
