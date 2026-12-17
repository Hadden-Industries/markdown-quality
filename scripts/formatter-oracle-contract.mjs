// SPDX-License-Identifier: AGPL-3.0-only
// Approved expectations and runtime observations enter the evaluator separately.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { deepFreeze } from "../src/contracts.js";
import { validateQualityResult } from "../src/result-validation.js";

export const replayCases = readFileSync(
  new URL("../test/fixtures/formatter-oracle/history.jsonl", import.meta.url),
  "utf8",
)
  .trimEnd()
  .split(/\r?\n/u)
  .map((text) => {
    const [id, line, input, target] = JSON.parse(text);
    return { id, line, input, target: target ?? input };
  });

const backticks = String.fromCharCode(96).repeat(2);
export const quotationCases = [
  ["stop", "Stop!"],
  ["interior", "Hello world. How are you?"],
].flatMap(([name, speech]) => {
  const literal = backticks + speech + "''";
  const before = "He said " + literal;
  const after = "Then he left.\n";
  const target = before + "\n" + after;
  return [
    {
      id: "q1/" + name + "/fused",
      input: before + " " + after,
      target,
      literal,
      after,
      line: 0,
    },
    {
      id: "q1/" + name + "/authored",
      input: target,
      target,
      literal,
      after,
      line: 0,
    },
  ];
});

function quotationFailures(item, output) {
  const failures = [];
  if (!item.literal) return failures;
  if (!output?.includes(item.literal)) failures.push("literal-bytes");
  const opener = output?.indexOf(backticks) ?? -1;
  const closer = opener < 0 ? -1 : output.indexOf("''", opener + 2);
  if (closer < 0 || output[closer + 2] !== "\n")
    failures.push("exterior-break");
  return failures;
}

function diagnosticsMatch(actual, expected, source, path) {
  const diagnosticRecords = expected.map(([rule, line]) => ({
    ...(path === undefined ? {} : { path }),
    rule,
    line,
    column: 1,
    source: rule === "layout" ? "formatter" : source,
    severity: "error",
    message:
      rule === "layout"
        ? "Document requires formatting."
        : "Sentence layout: " + rule + ".",
  }));
  return isDeepStrictEqual(actual, diagnosticRecords);
}

function inputFacts(item) {
  return { editable: item.input !== item.target, line: item.line };
}

const approvedChecks = new Map();
for (const item of [...replayCases, ...quotationCases]) {
  for (const [source, facts] of [
    [item.input, inputFacts(item)],
    [item.target, { editable: false, line: item.line }],
  ]) {
    const prior = approvedChecks.get(source);
    if (prior && !isDeepStrictEqual(prior, facts))
      throw new Error("Conflicting approved check facts for " + item.id);
    approvedChecks.set(source, facts);
  }
}

function factsFor(item, input) {
  if (input === item.input) return inputFacts(item);
  if (input === item.target) return { editable: false, line: item.line };
  return approvedChecks.get(input);
}

export function hasApprovedCheck(item, input) {
  return factsFor(item, input) !== undefined;
}

function findingsFor(facts, editRule) {
  if (facts.editable) return [[editRule, 1]];
  return facts.line ? [["fused", facts.line]] : [];
}

/** Return individual failed obligations for one actual sentence-stage result. */
export function assessObservation(item, observed, source = "sentence") {
  const failures = [];
  if (observed.input !== item.input) return ["input-identity"];
  if (observed.output !== item.target) failures.push("exact-output");
  if (observed.repeat !== observed.output) failures.push("convergence");
  if (observed.wouldReformat !== (item.input !== item.target))
    failures.push("check-would-reformat");
  if (observed.wouldReformat !== (observed.output !== item.input))
    failures.push("check-format-agreement");
  if (observed.preserved !== true) failures.push("meaning");
  const initial = findingsFor(inputFacts(item), "fused");
  if (!diagnosticsMatch(observed.diagnostics, initial, source))
    failures.push("check-diagnostics");
  const repeat = factsFor(item, observed.output);
  if (repeat && observed.repeatWouldReformat !== repeat.editable)
    failures.push("repeat-would-reformat");
  if (observed.repeatWouldReformat !== (observed.repeat !== observed.output))
    failures.push("repeat-format-agreement");
  if (
    repeat &&
    !diagnosticsMatch(
      observed.repeatedDiagnostics,
      findingsFor(repeat, "fused"),
      source,
    )
  )
    failures.push("repeat-diagnostics");
  return failures.concat(quotationFailures(item, observed.output));
}

export function oracleRequestId(item, pass) {
  return item.id + ":" + pass;
}

/** Grade actual logical SDK operations against the declared sentence contract. */
export function assessPublicObservation(item, observed) {
  const { check, format, repeat, recheck } = observed;
  const failed = [];
  const firstOutput = format?.output;
  const source = inputFacts(item);
  const residual = { editable: false, line: item.line };
  for (const [label, result, mode, input, output, facts] of [
    ["check", check, "check", item.input, item.input, source],
    ["format", format, "format", item.input, item.target, residual],
    ["repeat", repeat, "format", firstOutput, firstOutput, residual],
    [
      "recheck",
      recheck,
      "check",
      firstOutput,
      firstOutput,
      factsFor(item, firstOutput),
    ],
  ]) {
    if (!result || result.status !== "completed") {
      failed.push(label + "-unavailable");
      continue;
    }
    if (
      result.operation !== mode ||
      result.input !== input ||
      result.requestId !== oracleRequestId(item, label)
    ) {
      failed.push(label + "-identity");
      continue;
    }
    if (result.output !== output) failed.push(label + "-bytes");
    if (facts) {
      const diagnostics = findingsFor(facts, "layout");
      if (
        !diagnosticsMatch(
          result.diagnostics,
          diagnostics,
          "sentence",
          result.path,
        )
      )
        failed.push(label + "-diagnostics");
      if (result.exitCode !== Number(diagnostics.length > 0))
        failed.push(label + "-exit");
    }
    const proposalFacts = factsFor(item, input);
    if (
      result.operationStatus === "refused" &&
      proposalFacts?.line &&
      !proposalFacts.editable
    ) {
      const [inputSha256, inputBytes] = byteIdentity(Buffer.from(input));
      const candidate = result.documentResults?.[0]?.candidate;
      if (
        candidate?.outputSha256 !== inputSha256 ||
        candidate.outputBytes !== inputBytes ||
        candidate.changed !== false
      )
        failed.push(label + "-proposal");
    }
    if (!isDeepStrictEqual(result.errors, [])) failed.push(label + "-errors");
    if (!isDeepStrictEqual(result.writes, [])) failed.push(label + "-writes");
  }
  if (format?.status === "completed")
    failed.push(
      ...quotationFailures(item, format.output).map(
        (fault) => "format-" + fault,
      ),
    );
  return failed;
}

function byteIdentity(bytes) {
  return [createHash("sha256").update(bytes).digest("hex"), bytes.length];
}

/** Project the SDK result only after establishing that its analysis ran. */
export function projectLogicalObservation(
  result,
  { path, input, mode, requestId = null, configuration },
) {
  const { selection, document, documentResults, exitCode } = result;
  const delivered =
    typeof document?.contentBase64 === "string"
      ? Buffer.from(document.contentBase64, "base64")
      : null;
  const output = delivered?.toString("utf8") ?? null;
  const original = Buffer.from(input);
  const record = documentResults?.[0];
  const candidate = record?.candidate;
  const refused = mode === "format" && result.operationStatus === "refused";
  const issues = [];
  try {
    validateQualityResult(result, {
      operation: mode,
      dryRun: false,
      ...(configuration ? { effectiveConfigurationSha256: configuration } : {}),
      ...(document
        ? { documentPath: path, requestId, selectionMode: "explicit" }
        : {}),
    });
  } catch {
    issues.push("sdk-result");
  }
  if (!(
    result.operation === mode &&
    result.dryRun === false &&
    (mode === "check"
      ? result.operationStatus === "completed" &&
        (exitCode === 0 || exitCode === 1)
      : mode === "format" &&
        ((result.operationStatus === "completed" && exitCode === 0) ||
          (refused && exitCode === 1)))
  ))
    issues.push("operation");
  if (!(
    document?.path === path &&
    document.decision === "selected" &&
    selection?.mode === "explicit" &&
    isDeepStrictEqual(selection?.files, [path]) &&
    isDeepStrictEqual(selection?.omissions, []) &&
    documentResults?.length === 1 &&
    record.path === path &&
    record.analysisStatus === "completed" &&
    record.writeStatus === "not-requested"
  ))
    issues.push("document");
  if (
    result.configuration?.layout?.endOfLine !== "lf" ||
    result.configuration?.syntax?.frontmatter !== "yaml" ||
    result.configuration?.preset !== "authored-gfm@2" ||
    !/^[a-f0-9]{64}$/u.test(result.effectiveConfigurationSha256)
  )
    issues.push("policy");
  if (
    !delivered ||
    delivered.toString("base64") !== document.contentBase64 ||
    !delivered.equals(Buffer.from(output)) ||
    (!candidate && mode === "format") ||
    (mode === "format" &&
      !isDeepStrictEqual(byteIdentity(original), [
        candidate.inputSha256,
        candidate.inputBytes,
      ])) ||
    (mode === "format" &&
      !refused &&
      (!isDeepStrictEqual(byteIdentity(delivered), [
        candidate.outputSha256,
        candidate.outputBytes,
      ]) ||
        candidate.changed !== !original.equals(delivered))) ||
    ((mode === "check" || refused) && !original.equals(delivered))
  )
    issues.push("bytes");
  return deepFreeze(
    structuredClone({
      status: issues.length ? "incomplete" : "completed",
      issues,
      path,
      input,
      requestId: document?.requestId,
      operation: result.operation,
      operationStatus: result.operationStatus,
      configuration: result.effectiveConfigurationSha256,
      output,
      selection,
      documentResults,
      diagnostics: result.diagnostics,
      exitCode,
      errors: result.errors,
      writes: result.writtenPaths,
    }),
  );
}

export function summarizeQuotationRun(cases, expectedConfiguration) {
  const policies = new Set(
    cases.flatMap(({ logical }) =>
      Object.values(logical ?? {})
        .filter((result) => result?.status === "completed")
        .map((result) => result.configuration),
    ),
  );
  const [configuration] = policies;
  const stablePolicy =
    policies.size === 1 &&
    /^[a-f0-9]{64}$/u.test(configuration) &&
    configuration === expectedConfiguration;
  const complete =
    stablePolicy &&
    isDeepStrictEqual(
      cases.map(({ id }) => id),
      quotationCases.map(({ id }) => id),
    ) &&
    cases.every(
      ({ status, logical }) =>
        status === "completed" &&
        ["check", "format", "repeat", "recheck"].every(
          (pass) => logical?.[pass]?.status === "completed",
        ),
    );
  return {
    complete,
    passes: complete && cases.every(({ failures }) => failures.length === 0),
    configuration: stablePolicy ? configuration : null,
    configurationConflict: policies.size > 1,
  };
}
