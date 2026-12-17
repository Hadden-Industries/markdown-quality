// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fixtures } from "../scripts/formatter-oracle-cases.mjs";
import * as admission from "../scripts/formatter-oracle/qualification-admission.mjs";
import { assessStrictReport } from "../scripts/formatter-oracle/qualification-assessment.mjs";
import { hash } from "../scripts/release-bytes.js";
import { qualificationTestPartitions } from "../scripts/verification-suites.js";

const scope = {
  version: 1,
  sha256: hash("reviewed scope"),
  subjects: {
    candidate: { head: "candidate" },
    "checkout-snapper": { wasm: "checkout" },
    "issued-snapper": { wasm: "issued" },
    "issued-sdk": { head: "signed stable" },
  },
  parentObserved: false,
  targeted: [],
  conflicts: [],
  obligations: [
    { id: "literal", references: ["checkout-snapper"], prior: true },
    { id: "physical-format", references: ["issued-sdk"], mandatory: true },
    {
      id: "challenge",
      cohort: "challenge",
      references: ["issued-snapper"],
      mandatory: true,
    },
  ].map((obligation) => ({
    ...obligation,
    measurements: Object.fromEntries(
      ["candidate", ...obligation.references].map((role) => [
        role,
        {
          stage: "sdk",
          operation: "format",
          pass: 1,
          inputSha256: hash(obligation.id),
        },
      ]),
    ),
  })),
};

function greenReport() {
  return {
    mode: "strict",
    scopeSha256: scope.sha256,
    subjects: structuredClone(scope.subjects),
    exitCode: 0,
    records: scope.obligations.flatMap(({ id, references, measurements }) =>
      ["candidate", ...references].map((role) => ({
        id,
        role,
        status: "pass",
        key: { ...measurements[role] },
      })),
    ),
  };
}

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

test("strict admission rejects an omitted cohort, additional row, or substituted issued source", () => {
  const omitted = greenReport();
  omitted.records = omitted.records.filter(({ id }) => id !== "challenge");
  assert.deepEqual(assessStrictReport(scope, omitted).unavailable, [
    { role: "candidate", id: "challenge", reason: "missing" },
    { role: "issued-snapper", id: "challenge", reason: "missing" },
  ]);
  const extra = greenReport();
  extra.records.push({ id: "literal", role: "issued-sdk", status: "pass" });
  assert.equal(assessStrictReport(scope, extra).status, "incomplete");
  const substituted = greenReport();
  substituted.subjects["issued-sdk"] = substituted.subjects.candidate;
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

test("qualification rejects a real commit substituted for the first parent", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  assert.throws(
    () =>
      admission.verifyQualificationParent(root, { head, tree: "0".repeat(40) }),
    /first parent|HEAD\^/u,
  );
});

test("qualification binds challenge obligations to the full approved inventory", () => {
  const cases = [
    { id: "revealed-a", inputSha256: hash("first example") },
    { id: "revealed-b", inputSha256: hash("second example") },
  ];
  const bytes = Buffer.from(JSON.stringify({ cases }) + "\n");
  const obligations = cases.map(({ id, inputSha256 }) => ({
    caseId: id,
    cohort: "challenge",
    mandatory: true,
    references: ["issued-sdk"],
    measurements: {
      candidate: { stage: "sdk", operation: "format", pass: 1, inputSha256 },
      "issued-sdk": { stage: "sdk", operation: "format", pass: 1, inputSha256 },
      parent: { stage: "sdk", operation: "format", pass: 1, inputSha256 },
    },
  }));
  const repeat = {
    ...obligations[0],
    measurements: {
      candidate: {
        ...obligations[0].measurements.candidate,
        pass: 2,
        inputSha256: hash("formatted"),
      },
      "issued-sdk": {
        ...obligations[0].measurements["issued-sdk"],
        pass: 2,
        inputSha256: hash("issued formatted"),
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
  for (const role of ["issued-sdk", "parent"]) {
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
  for (const role of ["issued-sdk", "parent"]) {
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
  const obligation = frozen.obligations[0];
  obligation.id = layout.id;
  obligation.measurements.candidate.stage = layout.stage;
  obligation.measurements.candidate.inputSha256 = hash(layout.input);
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
      /Prettier layout measurement.*heading-spacing/u,
    );
    obligation.measurements["prettier-layout"][field] =
      obligation.measurements.candidate[field];
  }
  obligation.measurements.candidate.stage = "sentence";
  await assert.rejects(
    qualify,
    /Prettier layout measurement.*heading-spacing/u,
  );
  obligation.measurements.candidate.stage = "layout";
  await assert.rejects(qualify, /targets another commit/u);
  obligation.measurements.candidate.pass = 2;
  obligation.measurements["prettier-layout"].pass = 2;
  obligation.measurements["prettier-layout"].inputSha256 = hash(
    "Prettier first output",
  );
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
  const references = ["checkout-snapper", "issued-snapper", "issued-sdk"];
  const large = {
    ...scope,
    subjects: { ...scope.subjects, candidate: { head: "0".repeat(40) } },
    obligations: Array.from({ length: 839 * 33 }, (_, index) => {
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
              stage: "sdk",
              operation: "format",
              pass: 1,
              inputSha256: hash(caseId),
            },
          ]),
        ),
      };
    }),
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
