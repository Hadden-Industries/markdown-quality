// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fixtures } from "../scripts/formatter-oracle-cases.mjs";
import * as admission from "../scripts/formatter-oracle/qualification-admission.mjs";
import {
  assessStrictReport,
  qualificationProfile,
} from "../scripts/formatter-oracle/qualification-assessment.mjs";
import { hash } from "../scripts/release-bytes.js";
import { qualificationTestPartitions } from "../scripts/verification-suites.js";
import { freezeFixture, git } from "./git-fixture.js";

const scope = {
  version: 2,
  sha256: hash("reviewed scope"),
  subjects: {
    candidate: { head: "candidate" },
    "checkout-snapper": { wasm: "checkout" },
    "prettier-layout": { version: "3.10.2" },
  },
  parentObserved: false,
  targeted: [],
  conflicts: [],
  obligations: [
    {
      id: "literal",
      stage: "sentence",
      references: ["checkout-snapper"],
      prior: true,
    },
    {
      id: "physical-format",
      stage: "physical",
      references: [],
      mandatory: true,
    },
    { id: "sdk-format", stage: "sdk", references: [], mandatory: true },
    {
      id: "layout-format",
      stage: "layout",
      references: ["prettier-layout"],
      mandatory: true,
    },
    {
      id: "challenge",
      cohort: "challenge",
      stage: "sentence",
      references: ["checkout-snapper"],
      mandatory: true,
    },
  ].map(({ stage, ...obligation }) => ({
    ...obligation,
    measurements: Object.fromEntries(
      ["candidate", ...obligation.references].map((role) => [
        role,
        {
          stage,
          operation: "format",
          pass: 1,
          inputSha256: hash(obligation.id),
        },
      ]),
    ),
  })),
};

function greenReport(frozen = scope) {
  return {
    mode: "strict",
    scopeSha256: frozen.sha256,
    subjects: structuredClone(frozen.subjects),
    exitCode: 0,
    records: frozen.obligations.flatMap(({ id, measurements }) =>
      Object.keys(measurements).map((role) => ({
        id,
        role,
        status: "pass",
        key: { ...measurements[role] },
      })),
    ),
  };
}

function sdkSeries() {
  const frozen = structuredClone(scope);
  const format = frozen.obligations.find(({ id }) => id === "sdk-format");
  format.caseId = "sdk-document";
  const check = structuredClone(format);
  check.id = "sdk-check";
  check.measurements.candidate.operation = "check";
  const repeat = structuredClone(format);
  repeat.id = "sdk-repeat";
  repeat.previousMeasurement = format.id;
  repeat.measurements.candidate.pass = 2;
  repeat.measurements.candidate.inputSha256 = hash(
    "the formatter changed the bytes",
  );
  const recheck = structuredClone(repeat);
  recheck.id = "sdk-recheck";
  recheck.measurements.candidate.operation = "check";
  frozen.obligations.push(check, repeat, recheck);
  const report = greenReport(frozen);
  report.records.find(({ id }) => id === check.id).outputSha256 =
    check.measurements.candidate.inputSha256;
  report.records.find(({ id }) => id === format.id).outputSha256 =
    repeat.measurements.candidate.inputSha256;
  return { frozen, report, format, check, repeat, recheck };
}

test("SDK check and format start from authored bytes, then both reruns consume format output", () => {
  const { frozen, report, check, recheck } = sdkSeries();
  assert.equal(assessStrictReport(frozen, report).status, "pass");
  const differentInitial = structuredClone(frozen);
  const differentReport = structuredClone(report);
  const differentCheck = differentInitial.obligations.find(
    ({ id }) => id === check.id,
  );
  differentCheck.measurements.candidate.inputSha256 = hash(
    "the formatted bytes are not the authored input",
  );
  differentReport.records.find(({ id }) => id === check.id).key = {
    ...differentCheck.measurements.candidate,
  };
  assert.equal(
    assessStrictReport(differentInitial, differentReport).status,
    "incomplete",
  );
  recheck.previousMeasurement = check.id;
  recheck.measurements.candidate.inputSha256 =
    check.measurements.candidate.inputSha256;
  report.records.find(({ id }) => id === recheck.id).key = {
    ...recheck.measurements.candidate,
  };
  assert.equal(assessStrictReport(frozen, report).status, "incomplete");
});

test("SDK recheck requires a scoped first check of the authored input", () => {
  const { frozen, report, format, check, recheck } = sdkSeries();
  for (const obligation of frozen.obligations.filter(
    ({ caseId }) => caseId === format.caseId,
  ))
    obligation.variant = "authored";
  check.variant = "alternate";
  const problem = assessStrictReport(frozen, report);
  assert.equal(problem.status, "incomplete");
  assert.match(problem.problems[0], /missing.*first.*check.*sdk-recheck/iu);

  frozen.obligations = frozen.obligations.filter(
    ({ id }) => id !== check.id && id !== recheck.id,
  );
  const formatOnly = greenReport(frozen);
  formatOnly.records.find(({ id }) => id === format.id).outputSha256 =
    recheck.measurements.candidate.inputSha256;
  assert.equal(assessStrictReport(frozen, formatOnly).status, "pass");
});

test("independent assertions cannot report conflicting bytes from one measured execution", () => {
  const { frozen, report, format, repeat } = sdkSeries();
  const other = structuredClone(format);
  other.id = "format-preservation";
  other.mandatory = false;
  frozen.obligations.push(other);
  const original = report.records.find(({ id }) => id === format.id);
  const assertion = { ...original, id: other.id, status: "fail" };
  report.records.push(assertion);
  assert.equal(assessStrictReport(frozen, report).status, "pass");
  assertion.outputSha256 = hash("different bytes from the same execution");
  repeat.previousMeasurement = other.id;
  repeat.measurements.candidate.inputSha256 = assertion.outputSha256;
  report.records.find(({ id }) => id === repeat.id).key = {
    ...repeat.measurements.candidate,
  };
  assert.equal(assessStrictReport(frozen, report).status, "incomplete");
});

test("unbound repeats retain every independent missing or unavailable observation", () => {
  const { frozen, report, format, check } = sdkSeries();
  const predecessor = report.records.find(({ id }) => id === format.id);
  predecessor.status = "unavailable";
  predecessor.reason = "formatter process produced no report";
  delete predecessor.outputSha256;
  report.records = report.records.filter(({ id }) => id !== check.id);
  const result = assessStrictReport(frozen, report);
  assert.equal(result.status, "incomplete");
  assert(
    result.problems.some((item) => item.includes("Unbound repeat observation")),
  );
  assert.deepEqual(result.unavailable, [
    { role: "candidate", id: format.id, reason: predecessor.reason },
    { role: "candidate", id: check.id, reason: "missing" },
  ]);
});

test("duplicate predecessors retain conflicts and the full unavailable inventory", () => {
  const { frozen, report, format, check, repeat, recheck } = sdkSeries();
  const initialCheck = report.records.find(({ id }) => id === check.id);
  initialCheck.status = "unavailable";
  initialCheck.reason = "authored check did not produce evidence";
  const predecessor = report.records.find(({ id }) => id === format.id);
  report.records.push({
    ...predecessor,
    outputSha256: hash("conflicting duplicate output"),
  });
  report.records.push({
    ...predecessor,
    status: "unavailable",
    reason: "the duplicate producer was unavailable",
  });
  report.records = report.records.filter(({ id }) => id !== "layout-format");
  const result = assessStrictReport(frozen, report);
  assert.equal(result.status, "incomplete");
  assert.equal(result.exitCode, 2);
  for (const pattern of [
    /duplicate-observation/u,
    /Conflicting outputs for sdk-format/u,
    new RegExp("Unbound repeat observation: " + repeat.id, "u"),
    new RegExp("Unbound repeat observation: " + recheck.id, "u"),
  ])
    assert(
      result.problems.some((problem) => pattern.test(problem)),
      String(pattern),
    );
  assert.deepEqual(result.unavailable, [
    { role: "candidate", id: check.id, reason: initialCheck.reason },
    {
      role: "candidate",
      id: format.id,
      reason: "the duplicate producer was unavailable",
    },
    { role: "candidate", id: "layout-format", reason: "missing" },
    { role: "prettier-layout", id: "layout-format", reason: "missing" },
  ]);
});

test("malformed rows and wrong keys retain independent inventory and do not bind repeats", () => {
  for (const [invalid, problem] of [
    [{ outputSha256: null }, "invalid-observation"],
    [{ key: { pass: 2 } }, "wrong-observation-key"],
  ]) {
    const { frozen, report, format, repeat } = sdkSeries();
    const prettifier = report.records.find(
      ({ role }) => role === "prettier-layout",
    );
    prettifier.status = "unavailable";
    prettifier.reason = "independent renderer did not complete";
    report.records = report.records.filter(
      ({ id }) => id !== "physical-format",
    );
    const predecessor = report.records.find(({ id }) => id === format.id);
    report.records.push({ ...predecessor, ...invalid });
    const result = assessStrictReport(frozen, report);
    assert.equal(result.exitCode, 2);
    assert(result.problems.includes(problem));
    assert(
      result.problems.some((item) => item.includes("duplicate-observation")),
    );
    assert(
      result.problems.includes(
        "Unbound repeat observation: " + repeat.id + " (candidate)",
      ),
    );
    assert.deepEqual(result.unavailable, [
      { role: "prettier-layout", id: prettifier.id, reason: prettifier.reason },
      { role: "candidate", id: "physical-format", reason: "missing" },
    ]);
    Object.assign(predecessor, invalid);
    report.records.pop();
    report.records.push(null);
    const absent = assessStrictReport(frozen, report);
    assert.equal(absent.exitCode, 2);
    assert(absent.problems.includes(problem));
    assert(absent.problems.includes("invalid-observation"));
    assert.deepEqual(absent.unavailable, [
      ...result.unavailable,
      { role: "candidate", id: format.id, reason: "missing" },
    ]);
  }
});

test("strict admission recomputes overlapping losses from the full required inventory", () => {
  const report = greenReport();
  assert.equal(assessStrictReport(scope, report).status, "pass");
  report.records[0].status = "fail";
  assert.deepEqual(assessStrictReport(scope, report).problems, [
    "inconsistent-producer-exit",
  ]);
  report.exitCode = 1;
  const result = assessStrictReport(scope, report);
  assert.equal(result.status, "adverse");
  assert.deepEqual(result.totalMissing, ["literal"]);
  assert.deepEqual(result.lostGain, ["literal"]);
  assert.deepEqual(result.referenceGaps, [
    { id: "literal", provedBy: ["checkout-snapper"] },
  ]);
});

test("strict admission binds each observation to the independently frozen execution key", () => {
  for (const [field, replacement] of Object.entries({
    stage: "raw",
    operation: "check",
    pass: 2,
    inputSha256: hash("another input"),
  })) {
    const report = greenReport();
    report.records[0].key[field] = replacement;
    assert.equal(assessStrictReport(scope, report).status, "incomplete", field);
  }
  const missing = greenReport();
  delete missing.records[0].key;
  assert.equal(assessStrictReport(scope, missing).status, "incomplete");
  for (const edit of [
    (measurements) => delete measurements.candidate,
    (measurements) => {
      measurements.parent = measurements.candidate;
    },
  ]) {
    const invalid = structuredClone(scope);
    edit(invalid.obligations[0].measurements);
    assert.equal(
      assessStrictReport(invalid, greenReport()).status,
      "incomplete",
    );
  }
});

test("strict admission rejects an omitted cohort, additional row, or substituted reference", () => {
  const omitted = greenReport();
  omitted.records = omitted.records.filter(({ id }) => id !== "challenge");
  assert.deepEqual(assessStrictReport(scope, omitted).unavailable, [
    { role: "candidate", id: "challenge", reason: "missing" },
    { role: "checkout-snapper", id: "challenge", reason: "missing" },
  ]);
  const extra = greenReport();
  extra.records.push({ id: "literal", role: "issued-sdk", status: "pass" });
  assert.equal(assessStrictReport(scope, extra).status, "incomplete");
  const substituted = greenReport();
  substituted.subjects["checkout-snapper"] = substituted.subjects.candidate;
  assert.deepEqual(assessStrictReport(scope, substituted).problems, [
    "wrong-subjects",
  ]);
  assert.equal(
    assessStrictReport(scope, { ...greenReport(), mode: "progress" }).status,
    "incomplete",
  );
  const unknown = structuredClone(scope);
  unknown.obligations[0].references.push("unadmitted-observer");
  assert.deepEqual(assessStrictReport(unknown, greenReport()).problems, [
    "unadmitted-reference",
  ]);
});

test("strict measurements cannot substitute a retired role or omit an independent stage", () => {
  const retired = structuredClone(scope);
  retired.subjects["issued-sdk"] = { head: "retired" };
  retired.obligations[1].references.push("issued-sdk");
  retired.obligations[1].measurements["issued-sdk"] =
    retired.obligations[1].measurements.candidate;
  assert.equal(
    assessStrictReport(retired, greenReport(retired)).status,
    "incomplete",
  );

  for (const id of ["physical-format", "sdk-format"]) {
    const omitted = structuredClone(scope);
    omitted.obligations = omitted.obligations.filter((row) => row.id !== id);
    assert.equal(
      assessStrictReport(omitted, greenReport(omitted)).status,
      "incomplete",
    );
  }
});

test("each raw sentence obligation needs its own checkout Snapper measurement", () => {
  const missing = structuredClone(scope);
  const challenge = missing.obligations.find(({ id }) => id === "challenge");
  challenge.caseId = "revealed-a";
  challenge.references = [];
  delete challenge.measurements["checkout-snapper"];
  const key = challenge.measurements.candidate;
  assert.deepEqual(assessStrictReport(missing, greenReport(missing)).problems, [
    "Sentence obligation requires checkout-snapper: challenge",
  ]);
  const inventory = Buffer.from(
    JSON.stringify({
      cases: [{ id: challenge.caseId, inputSha256: key.inputSha256 }],
    }) + "\n",
  );
  assert.throws(
    () => admission.verifyChallengeInventory(inventory, [challenge]),
    /requires checkout-snapper/u,
  );
});

test("strict profile binds the active reference roles and independent stages", () => {
  const active = qualificationProfile(false);
  const bytes = (profile) => Buffer.from(JSON.stringify(profile) + "\n");
  assert.doesNotThrow(() =>
    admission.verifyQualificationProfile(bytes(active), false),
  );
  for (const profile of [
    { ...active, version: 1 },
    { ...active, roles: [...active.roles, "issued-snapper"] },
    {
      ...active,
      roles: active.roles.filter((role) => role !== "checkout-snapper"),
    },
    {
      ...active,
      requiredStages: active.requiredStages.filter(
        (stage) => stage !== "physical",
      ),
    },
  ]) {
    assert.throws(
      () => admission.verifyQualificationProfile(bytes(profile), false),
      /profile differs/u,
    );
  }
  assert.throws(
    () => admission.verifyQualificationProfile(bytes(active), true),
    /profile differs/u,
  );
});

test("strict progress pairs every parent observation with the same execution key", () => {
  const paired = structuredClone(scope);
  paired.parentObserved = true;
  paired.targeted = ["physical-format"];
  paired.subjects.parent = { head: "parent" };
  for (const { measurements } of paired.obligations)
    measurements.parent = { ...measurements.candidate };
  const report = greenReport(paired);
  const parent = report.records.find(
    (row) => row.id === "physical-format" && row.role === "parent",
  );
  parent.status = "fail";
  assert.equal(assessStrictReport(paired, report).status, "pass");
  const row = paired.obligations.find((item) => item.id === parent.id);
  for (const [field, value] of Object.entries({
    stage: "sdk",
    operation: "check",
    pass: 2,
    inputSha256: hash("different first-pass input"),
  })) {
    row.measurements.parent[field] = value;
    parent.key[field] = value;
    assert.equal(
      assessStrictReport(paired, report).status,
      "incomplete",
      field,
    );
    row.measurements.parent[field] = row.measurements.candidate[field];
    parent.key[field] = row.measurements.candidate[field];
  }
  row.caseId = "physical-document";
  const repeat = {
    id: "physical-repeat",
    caseId: row.caseId,
    previousMeasurement: row.id,
    mandatory: true,
    references: [],
    measurements: {
      candidate: {
        ...row.measurements.candidate,
        pass: 2,
        inputSha256: hash("candidate first output"),
      },
      parent: {
        ...row.measurements.parent,
        pass: 2,
        inputSha256: hash("parent first output"),
      },
    },
  };
  paired.obligations.push(repeat);
  const repeatReport = greenReport(paired);
  for (const prior of repeatReport.records.filter(({ id }) => id === row.id))
    prior.outputSha256 = repeat.measurements[prior.role].inputSha256;
  repeatReport.records.find(
    ({ id, role }) => id === row.id && role === "parent",
  ).status = "fail";
  assert.equal(assessStrictReport(paired, repeatReport).status, "pass");
  const exercises = [
    (frozen) => {
      delete frozen.obligations.at(-1).previousMeasurement;
    },
    (frozen) => {
      frozen.obligations.at(-1).caseId = "different-document";
    },
    (frozen, observation) => {
      for (const key of Object.values(frozen.obligations.at(-1).measurements))
        key.operation = "normalize";
      for (const record of observation.records.filter(
        ({ id }) => id === repeat.id,
      ))
        record.key.operation = "normalize";
    },
    (frozen, observation) => {
      for (const key of Object.values(frozen.obligations.at(-1).measurements))
        key.pass = 3;
      for (const record of observation.records.filter(
        ({ id }) => id === repeat.id,
      ))
        record.key.pass = 3;
    },
    (_, observation) => {
      observation.records.at(-1).key.inputSha256 =
        repeat.measurements.candidate.inputSha256;
    },
    (_, observation) => {
      const prior = observation.records.find(
        ({ id, role }) => id === row.id && role === "parent",
      );
      prior.outputSha256 = repeat.measurements.candidate.inputSha256;
    },
    (_, observation) => {
      const prior = observation.records.find(
        ({ id, role }) => id === row.id && role === "parent",
      );
      prior.status = "unavailable";
      prior.reason = "no measured output";
    },
    (_, observation) => {
      const prior = observation.records.find(
        ({ id, role }) => id === row.id && role === "parent",
      );
      observation.records.push({ ...prior });
    },
    (_, observation) => {
      const prior = observation.records.find(
        ({ id, role }) => id === row.id && role === "parent",
      );
      delete prior.outputSha256;
    },
  ];
  for (const arrange of exercises) {
    const frozen = structuredClone(paired),
      observation = structuredClone(repeatReport);
    arrange(frozen, observation);
    assert.equal(assessStrictReport(frozen, observation).status, "incomplete");
  }
});

test("package verification rejects an otherwise green report for the previous signed tree", (t) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const old = structuredClone(scope);
  old.subjects.candidate = {
    head: "ec98e24873ad08b082d9fc3f1d515ea931c8538f",
    tree: "e231205be139353d1f83b9b8c4192eea78bf8412",
  };
  const directory = mkdtempSync(join(tmpdir(), "mq-oracle-admission-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const admissionPath = join(directory, "scope.json");
  const reportPath = join(directory, "report.json");
  const bytes = JSON.stringify(old);
  const sha256 = hash(bytes);
  const report = {
    ...greenReport(),
    scopeSha256: sha256,
    subjects: old.subjects,
  };
  assert.equal(assessStrictReport({ ...old, sha256 }, report).status, "pass");
  writeFileSync(admissionPath, bytes);
  writeFileSync(reportPath, JSON.stringify(report) + "\n");
  const completed = spawnSync(
    process.execPath,
    [
      "scripts/verify.js",
      "--oracle-qualification",
      admissionPath,
      sha256,
      reportPath,
    ],
    {
      cwd: root,
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(name),
        ),
      ),
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
    },
  );
  assert.ifError(completed.error);
  assert.equal(completed.status, 2, completed.stdout + completed.stderr);
  assert.match(JSON.parse(completed.stdout).error, /targets another commit/u);
});

test("qualification requires the known first parent", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "mq-oracle-parent-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "source");
  mkdirSync(root);
  const runGit = (...args) =>
    execFileSync(git, args, {
      cwd: directory,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
  const source = join(root, "fixture.txt");
  writeFileSync(source, "parent\n");
  const parent = freezeFixture(root, "Known parent");
  const tree = runGit("-C", root, "rev-parse", parent + "^{tree}");
  writeFileSync(source, "candidate\n");
  const head = freezeFixture(root, "Candidate");

  await t.test("rejects a real commit substituted for the first parent", () => {
    assert.throws(
      () => admission.verifyQualificationParent(root, { head, tree }),
      { message: /^Strict report scope targets another first parent\b/u },
    );
  });

  await t.test("refuses a depth-one checkout with no first parent", () => {
    const shallow = join(directory, "shallow");
    runGit("clone", "--quiet", "--no-local", "--depth=1", root, shallow);
    assert.equal(runGit("-C", shallow, "rev-parse", "HEAD"), head);
    assert.equal(
      runGit("-C", shallow, "rev-parse", "--is-shallow-repository"),
      "true",
    );
    assert.throws(
      () =>
        admission.verifyQualificationParent(shallow, { head: parent, tree }),
      { status: 128 },
    );
  });
});

test("qualification binds challenge obligations to the full approved inventory", () => {
  const cases = [
    { id: "revealed-a", inputSha256: hash("first example") },
    { id: "revealed-b", inputSha256: hash("second example") },
  ];
  const bytes = Buffer.from(JSON.stringify({ cases }) + "\n");
  const obligations = cases.map(({ id, inputSha256 }) => ({
    id: id + "-format",
    caseId: id,
    cohort: "challenge",
    mandatory: true,
    references: ["checkout-snapper"],
    measurements: {
      candidate: {
        stage: "sentence",
        operation: "format",
        pass: 1,
        inputSha256,
      },
      "checkout-snapper": {
        stage: "sentence",
        operation: "format",
        pass: 1,
        inputSha256,
      },
      parent: { stage: "sentence", operation: "format", pass: 1, inputSha256 },
    },
  }));
  const repeat = {
    ...obligations[0],
    id: "revealed-a-repeat",
    previousMeasurement: obligations[0].id,
    measurements: {
      candidate: {
        ...obligations[0].measurements.candidate,
        pass: 2,
        inputSha256: hash("formatted"),
      },
      "checkout-snapper": {
        ...obligations[0].measurements["checkout-snapper"],
        pass: 2,
        inputSha256: hash("reference formatted"),
      },
      parent: {
        ...obligations[0].measurements.parent,
        pass: 2,
        inputSha256: hash("parent formatted"),
      },
    },
  };
  assert.doesNotThrow(() =>
    admission.verifyChallengeInventory(bytes, [...obligations, repeat], true),
  );
  for (const role of ["checkout-snapper", "parent"]) {
    for (const change of [
      { operation: "check" },
      { stage: "raw" },
      { pass: 2 },
    ]) {
      const mismatched = structuredClone(obligations);
      Object.assign(mismatched[0].measurements[role], change);
      assert.throws(
        () =>
          admission.verifyChallengeInventory(
            bytes,
            [...mismatched, repeat],
            true,
          ),
        new RegExp(
          "Mismatched challenge measurement.*revealed-a.*" + role,
          "u",
        ),
      );
    }
  }
  const checkFirst = structuredClone(obligations);
  for (const key of Object.values(checkFirst[0].measurements))
    key.operation = "check";
  assert.throws(
    () =>
      admission.verifyChallengeInventory(bytes, [...checkFirst, repeat], true),
    /Missing pass-1.*revealed-a.*format/u,
  );
  const otherVariant = { ...repeat, variant: "alternate" };
  assert.throws(
    () =>
      admission.verifyChallengeInventory(
        bytes,
        [...obligations, otherVariant],
        true,
      ),
    /Missing pass-1.*revealed-a.*format.*alternate/u,
  );
  const sdkFormat = {
    ...obligations[0],
    id: "revealed-a-sdk-format",
    variant: "authored",
    references: [],
    measurements: {
      candidate: { ...obligations[0].measurements.candidate, stage: "sdk" },
      parent: { ...obligations[0].measurements.parent, stage: "sdk" },
    },
  };
  const sdkCheck = structuredClone(sdkFormat);
  sdkCheck.id = "revealed-a-sdk-check";
  for (const key of Object.values(sdkCheck.measurements))
    key.operation = "check";
  const sdkRecheck = structuredClone(sdkCheck);
  sdkRecheck.id = "revealed-a-sdk-recheck";
  sdkRecheck.previousMeasurement = sdkFormat.id;
  for (const [role, key] of Object.entries(sdkRecheck.measurements)) {
    key.pass = 2;
    key.inputSha256 = hash(role + " formatted");
  }
  const sdkInventory = [...obligations, sdkFormat, sdkCheck, sdkRecheck];
  assert.doesNotThrow(() =>
    admission.verifyChallengeInventory(bytes, sdkInventory, true),
  );
  sdkCheck.variant = "alternate";
  assert.throws(
    () => admission.verifyChallengeInventory(bytes, sdkInventory, true),
    /Missing pass-1.*revealed-a.*check.*authored/u,
  );
  assert.throws(
    () => admission.verifyChallengeInventory(bytes, [obligations[0], repeat]),
    /missing.*revealed-b/iu,
  );
  const wrongDigest = {
    ...obligations[1],
    measurements: { candidate: { pass: 1, inputSha256: cases[0].inputSha256 } },
  };
  assert.throws(
    () =>
      admission.verifyChallengeInventory(bytes, [...obligations, wrongDigest]),
    /input digest.*revealed-b/iu,
  );
  for (const role of ["checkout-snapper", "parent"]) {
    const substituted = structuredClone(obligations);
    substituted[1].measurements[role].inputSha256 = cases[0].inputSha256;
    assert.throws(
      () => admission.verifyChallengeInventory(bytes, substituted),
      /input digest.*revealed-b/iu,
      role,
    );
  }
  for (const caseId of [undefined, "not-revealed"]) {
    assert.throws(
      () =>
        admission.verifyChallengeInventory(bytes, [
          ...obligations,
          { ...repeat, caseId },
        ]),
      /unknown.*case/iu,
    );
  }
});

test("strict scope requires the Prettier observer for each frozen layout case", async (t) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "mq-layout-oracle-scope-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const scopeFile = join(directory, "scope.json");
  const layout = fixtures.find(({ id }) => id === "heading-spacing");
  const frozen = structuredClone(scope);
  frozen.subjects.candidate = { head: "0".repeat(40) };
  const obligation = frozen.obligations.find(
    (item) => item.id === "layout-format",
  );
  obligation.id = layout.id;
  obligation.measurements.candidate.stage = layout.stage;
  obligation.measurements.candidate.inputSha256 = hash(layout.input);
  obligation.references = [];
  delete obligation.measurements["prettier-layout"];
  const qualify = async () => {
    const bytes = Buffer.from(JSON.stringify(frozen));
    writeFileSync(scopeFile, bytes);
    return admission.qualifyComparison(
      root,
      scopeFile,
      hash(bytes),
      join(directory, "absent.json"),
    );
  };
  await assert.rejects(qualify, /requires prettier-layout.*heading-spacing/u);

  obligation.references.push("prettier-layout");
  obligation.measurements["prettier-layout"] = {
    ...obligation.measurements.candidate,
  };
  frozen.subjects["prettier-layout"] = {
    version: "3.10.2",
    lockSha256: hash("example lock"),
  };
  for (const [field, value] of Object.entries({
    stage: "sentence",
    operation: "check",
    pass: 2,
    inputSha256: hash("another layout input"),
  })) {
    obligation.measurements["prettier-layout"][field] = value;
    await assert.rejects(
      qualify,
      /reference measurement.*heading-spacing.*prettier-layout/u,
    );
    obligation.measurements["prettier-layout"][field] =
      obligation.measurements.candidate[field];
  }
  obligation.measurements.candidate.stage = "sentence";
  await assert.rejects(
    qualify,
    /reference measurement.*heading-spacing.*prettier-layout/u,
  );
  obligation.measurements.candidate.stage = "layout";
  await assert.rejects(qualify, /targets another commit/u);
  obligation.caseId = layout.id;
  const repeat = structuredClone(obligation);
  repeat.id += "-repeat";
  repeat.previousMeasurement = obligation.id;
  repeat.measurements.candidate.pass = 2;
  repeat.measurements["prettier-layout"].pass = 2;
  repeat.measurements["prettier-layout"].inputSha256 = hash(
    "Prettier first output",
  );
  frozen.obligations.push(repeat);
  await assert.rejects(qualify, /targets another commit/u);
});

test("qualification rejects malformed UTF-8 in an otherwise canonical report", () => {
  const prefix = Buffer.from('{"reason":"');
  const suffix = Buffer.from('"}\n');
  assert.deepEqual(
    admission.parseQualificationReport(
      Buffer.concat([prefix, Buffer.from("�"), suffix]),
    ),
    { reason: "�" },
  );
  assert.throws(
    () =>
      admission.parseQualificationReport(
        Buffer.concat([prefix, Buffer.of(0xff), suffix]),
      ),
    /one canonical JSON frame/u,
  );
});

test("a full-sized strict scope reaches the stale-candidate refusal", async (t) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "mq-large-oracle-scope-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const scopeFile = join(directory, "scope.json");
  const references = ["checkout-snapper"];
  const large = {
    ...scope,
    subjects: { ...scope.subjects, candidate: { head: "0".repeat(40) } },
    obligations: [
      ...scope.obligations,
      ...Array.from({ length: 839 * 33 }, (_, index) => {
        const caseId = "census-" + Math.floor(index / 33);
        return {
          id: caseId + "-measurement-" + (index % 33),
          caseId,
          cohort: index < 33 ? "challenge" : "census",
          mandatory: true,
          references,
          measurements: Object.fromEntries(
            ["candidate", ...references].map((role) => [
              role,
              {
                stage: "sentence",
                operation: "format",
                pass: 1,
                inputSha256: hash(caseId),
              },
            ]),
          ),
        };
      }),
    ],
  };
  const bytes = Buffer.from(JSON.stringify(large));
  assert(bytes.length > 8 * 1024 * 1024);
  writeFileSync(scopeFile, bytes);
  await assert.rejects(
    admission.qualifyComparison(
      root,
      scopeFile,
      hash(bytes),
      join(directory, "absent.json"),
    ),
    /targets another commit/u,
  );
});

test("strict admission is classified as producer-only", () => {
  const path = "test/formatter-oracle-qualification.test.js";
  assert.deepEqual(qualificationTestPartitions([path]), {
    producer: [path],
    runtime: [],
    installed: [],
  });
});
