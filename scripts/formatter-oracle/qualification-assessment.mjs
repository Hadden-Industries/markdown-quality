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
  for (const { id, mandatory, references, measurements } of scope.obligations) {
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
    if (candidate.stage === "layout" && !references.includes("prettier-layout"))
      return "Layout obligation requires prettier-layout: " + id;
    for (const role of references) {
      if (
        referenceStages.get(role) !== candidate.stage ||
        !pairedMeasurementKeys(candidate, measurements[role])
      )
        return "Mismatched reference measurement for " + id + " (" + role + ")";
      usedReferences.add(role);
    }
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
    scope.obligations.map(({ id, measurements }) => [id, measurements]),
  );
  if (!Array.isArray(report.records)) return incomplete("missing-observations");
  if (
    report.records.some(
      (row) =>
        !row ||
        typeof row.id !== "string" ||
        typeof row.role !== "string" ||
        !["pass", "fail", "unavailable"].includes(row.status) ||
        (row.status === "unavailable" && !row.reason),
    )
  )
    return incomplete("invalid-observation");
  for (const { id, role, key } of report.records) {
    const measurements = expected.get(id);
    if (
      measurements &&
      Object.hasOwn(measurements, role) &&
      !same(key, measurements[role])
    )
      return incomplete("wrong-observation-key");
  }
  const result = assessOracleRun({
    mode: "strict",
    obligations: scope.obligations,
    records: report.records,
    targeted: scope.targeted,
    conflicts: scope.conflicts,
    parentObserved: scope.parentObserved,
  });
  if (result.exitCode !== 2 && report.exitCode !== result.exitCode)
    return incomplete("inconsistent-producer-exit");
  return result;
}
