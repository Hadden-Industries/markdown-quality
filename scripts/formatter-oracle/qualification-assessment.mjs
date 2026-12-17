// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { assessOracleRun } from "./assessment.mjs";

const same = isDeepStrictEqual;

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
