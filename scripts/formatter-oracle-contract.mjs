// SPDX-License-Identifier: AGPL-3.0-only
// Approved expectations and runtime observations enter the evaluator separately.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { effectiveConfigurationSha256 } from "../src/configuration.js";
import { deepFreeze } from "../src/contracts.js";
import { effectivePolicy } from "../src/preset.js";
import { validateQualityResult } from "../src/result-validation.js";
import { expectedOracleDiagnostic } from "./formatter-oracle/diagnostic.mjs";

export const replayCases = deepFreeze(
  readFileSync(
    new URL("../test/fixtures/formatter-oracle/history.jsonl", import.meta.url),
    "utf8",
  )
    .trimEnd()
    .split(/\r?\n/u)
    .map((text) => {
      const [id, line, input, target] = JSON.parse(text);
      return { id, line, input, target: target ?? input };
    }),
);

// RD-04 changes the live reading of these frozen rows. The historical
// evidence reader continues to use the exact original input and obligation.
const lonePairs = new Set([
  "A/02",
  "A/13",
  "B/02a",
  "B/02b",
  "B/03",
  "D/04",
  "D/05",
  "E/02a",
  "E/02b",
  "E/07",
  "E/12",
  "E/13",
]);
function livePair(item) {
  if (lonePairs.has(item.id))
    return { ...item, policy: "RD-04", line: 0, target: item.input };
  // The text immediately before the winning pair becomes ordinary prose.
  // Only the layout pass folds its spaces. The raw stage preserves them.
  let rawTarget;
  switch (item.id) {
    case "A/05":
    case "A/06":
      rawTarget = item.input.replace("ln x. See", "ln x.\nSee");
      break;
    case "C/07":
      rawTarget = item.input.replace("mc^2. Extra", "mc^2.\nExtra");
      break;
    case "D/12a":
    case "D/12b":
      rawTarget = item.input;
      break;
    default:
      return item;
  }
  return {
    ...item,
    policy: "RD-04",
    line: 0,
    rawTarget,
    target: rawTarget.replaceAll("  ", " "),
  };
}
const liveCases = deepFreeze(replayCases.map(livePair));
export function currentSentenceExpectation(original) {
  const index = replayCases.findIndex((item) =>
    isDeepStrictEqual(item, original),
  );
  return index < 0 || liveCases[index] === replayCases[index]
    ? original
    : liveCases[index];
}

const backticks = String.fromCharCode(96).repeat(2);
export const quotationCases = [
  ["stop", "Stop!"],
  ["interior", "Hello world. How are you?"],
].flatMap(([name, speech]) => {
  const literal = backticks + speech + "''";
  const lead = "He said";
  const before = lead + " " + literal;
  const after = "Then he left.\n";
  const target = before + "\n" + after;
  return [
    {
      id: "q1/" + name + "/fused",
      input: before + " " + after,
      target,
      literal,
      lead,
      after,
      line: 0,
    },
    {
      id: "q1/" + name + "/authored",
      input: target,
      target,
      literal,
      lead,
      after,
      line: 0,
    },
  ];
});

export const oracleLogicalPath = "docs/sentence-example.md";
export const foundationCases = [
  ...["E/01", "E/12"].map((id) => liveCases.find((item) => item.id === id)),
  {
    id: "foundation/slash",
    input: "A/B works. C/D works.\n",
    target: "A/B works.\nC/D works.\n",
    line: 0,
  },
  {
    id: "foundation/opaque-link",
    input: "Done. [](../README.md) Next step.\n",
    target: "Done. [](../README.md) Next step.\n",
    line: 0,
    localTarget: { path: "README.md", kind: "file" },
  },
  {
    id: "foundation/opaque-link-alternate",
    input: "Done. [](./) Next step.\n",
    target: "Done. [](./) Next step.\n",
    line: 0,
    localTarget: { path: "docs", kind: "directory" },
  },
];

function quotationFailures(item, output) {
  const failures = [];
  if (!item.literal) return failures;
  const lead = output?.indexOf(item.lead) ?? -1;
  if (lead < 0 || output.includes(item.lead, lead + item.lead.length))
    return ["quotation-occurrence"];
  const afterLead = lead + item.lead.length;
  const padding = /^[ \t\r\n]*/u.exec(output.slice(afterLead))[0];
  const start = afterLead + padding.length;
  const closer = output.indexOf("''", start);
  if (closer < 0 || output.slice(start, closer + 2) !== item.literal)
    failures.push("literal-bytes");
  if (closer < 0 || !/^\n\S/u.test(output.slice(closer + 2)))
    failures.push("exterior-break");
  return failures;
}

function diagnosticsMatch(actual, expected, source, path) {
  const diagnosticRecords = expected.map(([rule, line, severity]) =>
    expectedOracleDiagnostic(rule, line, source, path, severity),
  );
  return isDeepStrictEqual(actual, diagnosticRecords);
}

function inputFacts(item) {
  return {
    editable: item.input !== item.target,
    line: item.line,
    target: item.target,
  };
}

function checkFacts(cases) {
  const approvedChecks = new Map();
  for (const item of [
    ...cases,
    ...quotationCases,
    ...foundationCases.filter((item) => item.id.startsWith("foundation/")),
  ]) {
    for (const [source, facts] of [
      [item.input, inputFacts(item)],
      [item.target, { editable: false, line: item.line, target: item.target }],
    ]) {
      const prior = approvedChecks.get(source);
      if (prior && !isDeepStrictEqual(prior, facts))
        throw new Error("Conflicting approved check facts for " + item.id);
      approvedChecks.set(source, facts);
    }
  }
  return approvedChecks;
}
const archivedChecks = checkFacts(replayCases),
  currentChecks = checkFacts(liveCases);

function factsFor(item, input, archived = false) {
  if (input === item.input) return inputFacts(item);
  if (input === item.target)
    return { editable: false, line: item.line, target: item.target };
  return (archived ? archivedChecks : currentChecks).get(input);
}

export function hasApprovedCheck(item, input) {
  return factsFor(item, input) !== undefined;
}

function findingsFor(facts, editRule, retainedSeverity) {
  if (facts.editable) return [[editRule, 1]];
  return facts.line ? [["fused", facts.line, retainedSeverity]] : [];
}

/** Return individual failed obligations for one actual sentence-stage result. */
export function assessObservation(
  item,
  observed,
  source = "sentence",
  archived = false,
) {
  const failures = [];
  if (observed.input !== item.input) return ["input-identity"];
  if (observed.output !== item.target) failures.push("exact-output");
  if (observed.repeat !== observed.output) failures.push("convergence");
  if (observed.wouldReformat !== (item.input !== item.target))
    failures.push("check-would-reformat");
  if (observed.wouldReformat !== (observed.output !== item.input))
    failures.push("check-format-agreement");
  if (observed.preserved !== true) failures.push("meaning");
  // The recorded predecessor and the pinned reference retain the old contract.
  const retainedSeverity = source === "snapper" || archived ? "error" : "info";
  const initial = findingsFor(inputFacts(item), "fused", retainedSeverity);
  if (!diagnosticsMatch(observed.diagnostics, initial, source))
    failures.push("check-diagnostics");
  const repeat = factsFor(item, observed.output, archived);
  if (repeat?.editable && observed.repeat !== repeat.target)
    failures.push("repeat-target");
  if (repeat && observed.repeatWouldReformat !== repeat.editable)
    failures.push("repeat-would-reformat");
  if (observed.repeatWouldReformat !== (observed.repeat !== observed.output))
    failures.push("repeat-format-agreement");
  if (
    repeat &&
    !diagnosticsMatch(
      observed.repeatedDiagnostics,
      findingsFor(repeat, "fused", retainedSeverity),
      source,
    )
  )
    failures.push("repeat-diagnostics");
  return failures.concat(quotationFailures(item, observed.output));
}

export function oracleRequestId(item, pass) {
  return item.id + ":" + pass;
}

export function oracleRunContext({ root, provenance, resources }) {
  const resourcePolicy = Object.fromEntries(
    [
      "resourceLimitMode",
      "resourceLimitModeOrigin",
      "executionProfile",
      "executionLimits",
      "origins",
      "externalConstraints",
    ].map((key) => [key, resources[key]]),
  );
  return {
    root,
    configuration: provenance.effectiveConfigurationSha256,
    policyEvidence: { ...provenance, resourcePolicy },
  };
}

const passes = ["check", "format", "repeat", "recheck"];
const policyFields = [
  "configurationOrigin",
  "configurationBytesSha256",
  "defaultConfigurationSha256",
  "policyResolverInputsSha256",
  "effectiveConfigurationSha256",
  "resourcePolicy",
];
const exactPassKeys = (logical) =>
  isDeepStrictEqual(Object.keys(logical ?? {}).sort(), [
    "check",
    "format",
    "recheck",
    "repeat",
  ]);

function admitsSlot(item, pass, result, operation, input, context) {
  return (
    result?.status === "completed" &&
    result.operation === operation &&
    result.input === input &&
    result.requestId === oracleRequestId(item, pass) &&
    result.path === oracleLogicalPath &&
    (context.root === undefined || result.requestedRoot === context.root) &&
    (context.configuration === undefined ||
      result.configuration === context.configuration) &&
    (context.policyEvidence === undefined ||
      isDeepStrictEqual(result.policyEvidence, context.policyEvidence))
  );
}

/** Grade actual logical SDK operations against the declared sentence contract. */
export function gradePublicObservation(
  item,
  observed,
  context = {},
  archived = false,
) {
  if (Object.keys(observed).some((pass) => !passes.includes(pass)))
    return {
      complete: false,
      failures: ["unexpected-pass"],
      knownRepeatInput: false,
    };
  const { check, format, repeat, recheck } = observed;
  const failed = [];
  let complete = true;
  const formatAdmitted = admitsSlot(
    item,
    "format",
    format,
    "format",
    item.input,
    context,
  );
  const firstOutput = formatAdmitted ? format.output : undefined;
  const next = factsFor(item, firstOutput, archived);
  const source = inputFacts(item);
  const residual = { editable: false, line: item.line };
  for (const [label, result, mode, input, output, facts] of [
    ["check", check, "check", item.input, item.input, source],
    ["format", format, "format", item.input, item.target, residual],
    [
      "repeat",
      repeat,
      "format",
      firstOutput,
      firstOutput,
      next && { line: next.line, editable: false },
    ],
    ["recheck", recheck, "check", firstOutput, firstOutput, next],
  ]) {
    if (input === undefined || !result || result.status !== "completed") {
      complete = false;
      failed.push(label + "-unavailable");
      continue;
    }
    if (!admitsSlot(item, label, result, mode, input, context)) {
      complete = false;
      failed.push(label + "-identity");
      continue;
    }
    if (result.output !== output) failed.push(label + "-bytes");
    if (label === "repeat" && next?.editable && result.output !== next.target)
      failed.push("repeat-target");
    if (facts) {
      const diagnostics = findingsFor(
        facts,
        "layout",
        archived ? "error" : "info",
      );
      if (
        !diagnosticsMatch(
          result.diagnostics,
          diagnostics,
          "sentence",
          oracleLogicalPath,
        )
      )
        failed.push(label + "-diagnostics");
      if (
        result.exitCode !==
        Number(facts.editable || (archived && diagnostics.length > 0))
      )
        failed.push(label + "-exit");
    }
    const proposalFacts = factsFor(item, input, archived);
    if (
      mode === "format" &&
      (!archived || result.operationStatus === "refused") &&
      proposalFacts?.line &&
      !proposalFacts.editable
    ) {
      const [inputSha256, inputBytes] = byteIdentity(Buffer.from(input));
      const candidate = result.documentResults?.[0]?.candidate;
      if (
        (!archived && result.operationStatus !== "completed") ||
        candidate?.outputSha256 !== inputSha256 ||
        candidate.outputBytes !== inputBytes ||
        candidate.changed !== false
      )
        failed.push(label + "-proposal");
    }
    if (!isDeepStrictEqual(result.errors, [])) failed.push(label + "-errors");
    if (!isDeepStrictEqual(result.writes, [])) failed.push(label + "-writes");
  }
  if (formatAdmitted)
    failed.push(
      ...quotationFailures(item, format.output).map(
        (fault) => "format-" + fault,
      ),
    );
  return { complete, failures: failed, knownRepeatInput: next !== undefined };
}

export function assessPublicObservation(item, observed, context) {
  return gradePublicObservation(item, observed, context).failures;
}

function byteIdentity(bytes) {
  return [createHash("sha256").update(bytes).digest("hex"), bytes.length];
}

/** Project the SDK result only after establishing that its analysis ran. */
export function projectLogicalObservation(
  result,
  { path, input, mode, requestId = null, configuration, root, policyEvidence },
) {
  const reportedConfiguration = result?.effectiveConfigurationSha256;
  try {
    validateQualityResult(result, {
      operation: mode,
      dryRun: false,
      updateLinks: false,
      ...(result?.document
        ? { documentPath: path, requestId, selectionMode: "explicit" }
        : {}),
    });
  } catch {
    return deepFreeze(
      structuredClone({
        status: "incomplete",
        issues: ["sdk-result"],
        configuration: reportedConfiguration,
        errors: Array.isArray(result?.errors) ? result.errors : [],
      }),
    );
  }
  result = structuredClone(result);
  const { selection, document, documentResults, exitCode } = result;
  const delivered =
    typeof document?.contentBase64 === "string"
      ? Buffer.from(document.contentBase64, "base64")
      : null;
  const output = delivered?.toString("utf8") ?? null;
  const original = Buffer.from(input);
  const record = documentResults?.[0];
  const candidate = record?.candidate;
  const observedPolicy = Object.fromEntries(
    policyFields.map((field) => [field, result[field]]),
  );
  const refused = mode === "format" && result.operationStatus === "refused";
  const issues = [];
  if (!(
    result.operation === mode &&
    result.dryRun === false &&
    result.strict === false &&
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
    record?.path === path &&
    record.analysisStatus === "completed" &&
    record.writeStatus === "not-requested"
  ))
    issues.push("document");
  if (
    result.configuration?.layout?.endOfLine !== "lf" ||
    result.configuration?.syntax?.frontmatter !== "yaml" ||
    result.configuration?.preset !== "authored-gfm@2" ||
    !/^[a-f0-9]{64}$/u.test(reportedConfiguration) ||
    (configuration !== undefined && configuration !== reportedConfiguration) ||
    policyEvidence === undefined ||
    !isDeepStrictEqual(policyEvidence, observedPolicy) ||
    effectiveConfigurationSha256(result.configuration) !==
      reportedConfiguration ||
    !isDeepStrictEqual(result.policy, effectivePolicy(result.configuration))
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
  return deepFreeze({
    status: issues.length ? "incomplete" : "completed",
    issues,
    path,
    requestedRoot: root,
    input,
    requestId: document?.requestId,
    operation: result.operation,
    operationStatus: result.operationStatus,
    configuration: reportedConfiguration,
    policyEvidence: observedPolicy,
    output,
    selection,
    documentResults,
    diagnostics: result.diagnostics,
    exitCode,
    errors: result.errors,
    writes: result.writtenPaths,
  });
}

export function summarizeQuotationRun(cases, context, cohort = quotationCases) {
  const expectedConfiguration = context.configuration;
  const policies = new Set(
    cases.flatMap(({ logical }) =>
      Object.values(logical ?? {})
        .filter((result) => /^[a-f0-9]{64}$/u.test(result?.configuration))
        .map((result) => result.configuration),
    ),
  );
  const [configuration] = policies;
  const stablePolicy =
    policies.size === 1 &&
    /^[a-f0-9]{64}$/u.test(configuration) &&
    configuration === expectedConfiguration;
  const aligned =
    cohort.length > 0 &&
    isDeepStrictEqual(
      cases.map(({ id }) => id),
      cohort.map(({ id }) => id),
    );
  const publicGrades =
    stablePolicy && aligned
      ? cases.map(({ logical }, index) =>
          gradePublicObservation(cohort[index], logical ?? {}, context),
        )
      : [];
  const complete =
    stablePolicy &&
    aligned &&
    cases.every(
      ({ status, observation, logical, reference }, index) =>
        status === "completed" &&
        observation?.input === cohort[index].input &&
        typeof observation?.output === "string" &&
        typeof observation.repeat === "string" &&
        (!context.requireReference ||
          (reference?.status === "completed" &&
            reference.observation?.input === cohort[index].input &&
            typeof reference.observation?.output === "string" &&
            typeof reference.observation.repeat === "string")) &&
        exactPassKeys(logical) &&
        publicGrades[index].complete &&
        passes.every(
          (pass) =>
            logical?.[pass]?.status === "completed" &&
            logical[pass].configuration === expectedConfiguration &&
            typeof logical[pass].output === "string",
        ),
    );
  return {
    complete,
    passes:
      complete &&
      cases.every(
        ({ failures, observation }, index) =>
          failures.length === 0 &&
          publicGrades[index].failures.length === 0 &&
          assessObservation(cohort[index], observation).length === 0,
      ),
    configuration: stablePolicy ? configuration : null,
    configurationConflict:
      policies.size > 1 ||
      (typeof expectedConfiguration === "string" &&
        [...policies].some((identity) => identity !== expectedConfiguration)),
  };
}
