// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { assessOracleRun } from "./assessment.mjs";

const same = isDeepStrictEqual;
const keyFields = ["inputSha256", "operation", "pass", "stage"];
const digest = /^[a-f0-9]{64}$/u;

function validKey(key) {
  return (
    key &&
    same(Object.keys(key).sort(), keyFields) &&
    typeof key.inputSha256 === "string" &&
    digest.test(key.inputSha256) &&
    typeof key.stage === "string" &&
    key.stage.length > 0 &&
    typeof key.operation === "string" &&
    key.operation.length > 0 &&
    Number.isSafeInteger(key.pass) &&
    key.pass > 0
  );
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
  if (!same(report.subjects, scope.subjects))
    return incomplete("wrong-subjects");
  if (
    scope.obligations.some(({ references }) =>
      references.some((role) => !Object.hasOwn(scope.subjects, role)),
    )
  )
    return incomplete("unadmitted-reference");
  const expected = new Map();
  for (const { id, references, measurements } of scope.obligations) {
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
      return incomplete("invalid-measurement-scope");
    expected.set(id, measurements);
  }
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
