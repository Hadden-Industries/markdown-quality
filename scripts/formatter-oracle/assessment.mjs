// SPDX-License-Identifier: AGPL-3.0-only
// Assessment uses the expectations admitted before any subject runs.
const keyFor = (role, id) => JSON.stringify([role, id]);

export function assessOracleRun({
  mode,
  obligations,
  records,
  targeted = [],
  conflicts = [],
}) {
  const problems = [];
  if (mode !== "progress" && mode !== "strict") problems.push("missing-mode");
  const declared = new Set();
  const expected = new Set();
  for (const { id, references } of obligations) {
    if (!id || declared.has(id)) problems.push("invalid-obligation:" + id);
    declared.add(id);
    for (const role of ["parent", "candidate", ...references]) {
      const key = keyFor(role, id);
      if (expected.has(key)) problems.push("duplicate-required:" + key);
      expected.add(key);
    }
  }
  if (!declared.size) problems.push("empty-cohort");
  for (const id of targeted)
    if (!declared.has(id)) problems.push("unknown-target:" + id);
  const observed = new Map();
  const unavailable = [];
  for (const { role, id, status, reason } of records) {
    const key = keyFor(role, id);
    if (!expected.has(key)) problems.push("unexpected:" + key);
    if (observed.has(key)) problems.push("duplicate-observation:" + key);
    if (status !== "pass" && status !== "fail")
      unavailable.push({ role, id, reason });
    observed.set(key, status);
  }
  for (const key of expected) {
    if (!observed.has(key)) {
      const [role, id] = JSON.parse(key);
      unavailable.push({ role, id, reason: "missing" });
    }
  }
  if (problems.length || unavailable.length)
    return { status: "incomplete", exitCode: 2, problems, unavailable };
  const passed = (role, id) => observed.get(keyFor(role, id)) === "pass";
  const required = obligations
    .map(({ id, references, ...basis }) => ({
      id,
      ...basis,
      provedBy: references.filter((role) => passed(role, id)),
    }))
    .filter((g) => g.prior || g.mandatory || g.provedBy.length);
  const priorMissing = new Set(
    required.filter(({ id }) => !passed("parent", id)).map(({ id }) => id),
  );
  const missing = required.filter(({ id }) => !passed("candidate", id));
  const introduced = missing
    .map(({ id }) => id)
    .filter((id) => !priorMissing.has(id));
  const lostGain = missing.filter(({ prior }) => prior).map(({ id }) => id);
  const referenceGaps = missing
    .filter(({ provedBy }) => provedBy.length)
    .map(({ id, provedBy }) => ({ id, provedBy }));
  const otherRequiredGaps = missing
    .filter(
      ({ mandatory, prior, provedBy }) =>
        mandatory && !prior && !provedBy.length,
    )
    .map(({ id }) => id);
  const unresolvedRepairs = targeted.filter(
    (id) => !priorMissing.has(id) || !passed("candidate", id),
  );
  const progress =
    !introduced.length &&
    !lostGain.length &&
    !unresolvedRepairs.length &&
    (!targeted.length ||
      (priorMissing.size > 0 && missing.length < priorMissing.size));
  const strict = missing.length === 0 && conflicts.length === 0;
  const accepted = mode === "strict" ? strict && progress : progress;
  return {
    status: accepted ? "pass" : "adverse",
    exitCode: Number(!accepted),
    progress,
    strict,
    totalMissing: missing.map(({ id }) => id),
    parentMissing: [...priorMissing],
    introduced,
    lostGain,
    referenceGaps,
    otherRequiredGaps,
    unresolvedRepairs,
    conflicts,
  };
}
