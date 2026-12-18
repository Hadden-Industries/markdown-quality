// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { assessOracleRun } from "./assessment.mjs";

const same = isDeepStrictEqual;
const keyFields = ["inputSha256", "operation", "pass", "stage"];
const digest = /^[a-f0-9]{64}$/u;
const referenceStages = new Map([
  ["checkout-snapper", "sentence"],
  ["prettier-layout", "layout"],
]);
const stageReferences = new Map(
  [...referenceStages].map(([reference, stage]) => [stage, reference]),
);
const requiredStages = ["layout", "physical", "sdk", "sentence"];

function validKey(key) {
  return (
    key &&
    same(Object.keys(key).sort(), keyFields) &&
    typeof key.inputSha256 === "string" &&
    digest.test(key.inputSha256) &&
    requiredStages.includes(key.stage) &&
    typeof key.operation === "string" &&
    key.operation.length > 0 &&
    Number.isSafeInteger(key.pass) &&
    key.pass > 0
  );
}

export function qualificationProfile(parentObserved) {
  return {
    version: 2,
    roles: [
      "candidate",
      ...referenceStages.keys(),
      ...(parentObserved ? ["parent"] : []),
    ].sort(),
    requiredStages: [...requiredStages],
  };
}

/** Match measurements of one property. Each repeat has its own input bytes. */
export function pairedMeasurementKeys(candidate, peer) {
  if (!candidate || !peer) return false;
  return (
    peer.stage === candidate.stage &&
    peer.operation === candidate.operation &&
    peer.pass === candidate.pass &&
    (candidate.pass !== 1 || peer.inputSha256 === candidate.inputSha256)
  );
}

export function missingStageReference({
  id,
  caseId,
  references,
  measurements,
}) {
  const stage = measurements?.candidate?.stage;
  const reference = stageReferences.get(stage);
  if (reference && !references.includes(reference))
    return `${stage[0].toUpperCase()}${stage.slice(1)} obligation requires ${reference}: ${id ?? caseId}`;
}

function executionIdentity({ id, caseId, cohort, variant }, role, key) {
  const identity = [
    caseId === undefined ? "obligation" : "case",
    caseId ?? id,
    cohort,
    variant,
  ];
  if (key)
    identity.push(role, key.stage, key.operation, key.pass, key.inputSha256);
  return JSON.stringify(identity);
}

function precedingOperation(stage, operation, pass) {
  // The actual SDK sequence runs check and format on authored bytes.
  // Its second check reads the same formatted bytes as the format repeat.
  if (stage === "sdk" && operation === "check")
    return pass === 2 ? "format" : undefined;
  return operation;
}

/** Link each repeat to its measured predecessor in the same case. */
export function measurementSeriesProblem(obligations) {
  const byId = new Map();
  const initialSdkInputs = new Map();
  const initialSdkChecks = new Set();
  for (const obligation of obligations) {
    const { id, caseId, cohort, variant } = obligation;
    if (typeof id !== "string" || id.length === 0 || byId.has(id))
      return "Invalid or repeated qualification obligation: " + id;
    if (
      [caseId, cohort, variant].some(
        (value) =>
          value !== undefined &&
          (typeof value !== "string" || value.length === 0),
      )
    )
      return "Invalid qualification case identity: " + id;
    byId.set(id, obligation);
    for (const [role, key] of Object.entries(obligation.measurements))
      if (key.stage === "sdk" && key.operation === "check" && key.pass === 1)
        initialSdkChecks.add(executionIdentity(obligation, role, key));
  }
  for (const obligation of obligations) {
    const { id, caseId, measurements, previousMeasurement } = obligation;
    const current = measurements.candidate;
    if (current.pass === 1 && previousMeasurement === undefined) {
      if (
        current.stage === "sdk" &&
        ["check", "format"].includes(current.operation)
      ) {
        const execution = executionIdentity(obligation);
        const previous = initialSdkInputs.get(execution);
        if (previous !== undefined && previous !== current.inputSha256)
          return "SDK initial measurements use different input for " + id;
        initialSdkInputs.set(execution, current.inputSha256);
      }
      continue;
    }
    const previous = byId.get(previousMeasurement);
    if (
      current.pass <= 1 ||
      typeof caseId !== "string" ||
      caseId.length === 0 ||
      !previous ||
      executionIdentity(previous) !== executionIdentity(obligation) ||
      !Object.entries(measurements).every(([role, key]) => {
        const earlier = previous.measurements[role];
        return (
          earlier &&
          earlier.stage === key.stage &&
          earlier.operation ===
            precedingOperation(key.stage, key.operation, key.pass) &&
          earlier.pass === key.pass - 1
        );
      })
    )
      return "Missing matching predecessor for repeat: " + id;
    for (const [role, key] of Object.entries(measurements)) {
      if (key.stage !== "sdk" || key.operation !== "check") continue;
      const authored = { ...previous.measurements[role], operation: "check" };
      if (!initialSdkChecks.has(executionIdentity(obligation, role, authored)))
        return "Missing matching first SDK check for " + id + " (" + role + ")";
    }
  }
}

export function qualificationScopeProblem(scope) {
  if (
    scope.version !== 2 ||
    typeof scope.parentObserved !== "boolean" ||
    !Array.isArray(scope.obligations) ||
    !Array.isArray(scope.targeted) ||
    !Array.isArray(scope.conflicts)
  )
    return "invalid-scope";
  if (
    !scope.subjects ||
    !same(
      Object.keys(scope.subjects).sort(),
      qualificationProfile(scope.parentObserved).roles,
    )
  )
    return "wrong-scope-roles";

  const stages = new Set(),
    usedReferences = new Set();
  for (const obligation of scope.obligations) {
    const { id, mandatory, references, measurements } = obligation;
    if (!Array.isArray(references)) return "invalid-measurement-scope";
    if (references.some((role) => !referenceStages.has(role)))
      return "unadmitted-reference";
    const roles = [
      "candidate",
      ...references,
      ...(scope.parentObserved ? ["parent"] : []),
    ];
    if (
      !measurements ||
      !same(Object.keys(measurements).sort(), roles.sort()) ||
      roles.some((role) => !validKey(measurements[role]))
    )
      return "invalid-measurement-scope";
    const candidate = measurements.candidate;
    for (const role of references) {
      if (
        referenceStages.get(role) !== candidate.stage ||
        !pairedMeasurementKeys(candidate, measurements[role])
      )
        return "Mismatched reference measurement for " + id + " (" + role + ")";
      usedReferences.add(role);
    }
    const missing = missingStageReference(obligation);
    if (missing) return missing;
    if (
      scope.parentObserved &&
      !pairedMeasurementKeys(candidate, measurements.parent)
    )
      return "Mismatched parent measurement for " + id;
    if (mandatory && candidate.pass === 1) stages.add(candidate.stage);
  }
  for (const stage of requiredStages)
    if (!stages.has(stage))
      return "Missing mandatory first-pass measurement for " + stage;
  for (const role of referenceStages.keys())
    if (!usedReferences.has(role))
      return "No observations requested for " + role;
  return measurementSeriesProblem(scope.obligations);
}

/** Consume evidence for the frozen scope without using the producer's verdict. */
export function assessStrictReport(scope, report) {
  const incomplete = (problem) => ({
    status: "incomplete",
    exitCode: 2,
    problems: [problem],
  });
  if (report?.mode !== "strict") return incomplete("wrong-mode");
  if (report.scopeSha256 !== scope.sha256) return incomplete("wrong-scope");
  const problem = qualificationScopeProblem(scope);
  if (problem) return incomplete(problem);
  if (!same(report.subjects, scope.subjects))
    return incomplete("wrong-subjects");
  const expected = new Map(
    scope.obligations.map((obligation) => [obligation.id, obligation]),
  );
  if (!Array.isArray(report.records)) return incomplete("missing-observations");
  const validRecords = [];
  const observations = new Map();
  const observedOutputs = new Map();
  const problems = new Set();
  for (const record of report.records) {
    if (
      !record ||
      typeof record.id !== "string" ||
      typeof record.role !== "string"
    ) {
      problems.add("invalid-observation");
      continue;
    }
    const { id, role, key } = record;
    const roles = observations.get(id) ?? new Map();
    const duplicate = roles.has(role);
    if (duplicate)
      // eslint-disable-next-line json-quality/no-json-stringify-identity -- Match the inventory scorer's ordered role and obligation ID.
      problems.add("duplicate-observation:" + JSON.stringify([role, id]));
    // Neither invalid nor duplicated observations can establish a predecessor.
    roles.set(role, null);
    observations.set(id, roles);
    if (
      !["pass", "fail", "unavailable"].includes(record.status) ||
      (record.status === "unavailable" && !record.reason) ||
      (record.outputSha256 !== undefined &&
        (typeof record.outputSha256 !== "string" ||
          !digest.test(record.outputSha256)))
    ) {
      problems.add("invalid-observation");
      continue;
    }
    const obligation = expected.get(id);
    if (obligation && Object.hasOwn(obligation.measurements, role)) {
      if (!same(key, obligation.measurements[role])) {
        problems.add("wrong-observation-key");
        continue;
      }
      if (
        record.status !== "unavailable" &&
        record.outputSha256 !== undefined
      ) {
        const identity = executionIdentity(obligation, role, key);
        const original = observedOutputs.get(identity);
        if (original && original.outputSha256 !== record.outputSha256)
          problems.add(
            "Conflicting outputs for " +
              original.id +
              " and " +
              id +
              " (" +
              role +
              ")",
          );
        else observedOutputs.set(identity, record);
      }
    }
    validRecords.push(record);
    if (!duplicate) roles.set(role, record);
  }
  for (const { id, previousMeasurement, measurements } of scope.obligations) {
    if (previousMeasurement === undefined) continue;
    for (const [role, key] of Object.entries(measurements)) {
      const current = observations.get(id)?.get(role);
      const earlier = observations.get(previousMeasurement)?.get(role);
      if (
        !current ||
        !earlier ||
        earlier.status === "unavailable" ||
        earlier.outputSha256 !== key.inputSha256
      )
        problems.add("Unbound repeat observation: " + id + " (" + role + ")");
    }
  }
  const result = assessOracleRun({
    mode: "strict",
    obligations: scope.obligations,
    records: validRecords,
    targeted: scope.targeted,
    conflicts: scope.conflicts,
    parentObserved: scope.parentObserved,
  });
  if (problems.size)
    return {
      status: "incomplete",
      exitCode: 2,
      problems: [...new Set([...(result.problems ?? []), ...problems])],
      unavailable: result.unavailable ?? [],
    };
  if (result.exitCode !== 2 && report.exitCode !== result.exitCode)
    return incomplete("inconsistent-producer-exit");
  return result;
}
