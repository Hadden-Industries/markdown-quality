// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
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

test("qualification rejects a substituted tree for a real comparison commit", async () => {
  const { verifyQualificationParent } =
    await import("../scripts/formatter-oracle/qualification-admission.mjs");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  assert.throws(
    () => verifyQualificationParent(root, { head, tree: "0".repeat(40) }),
    /another parent tree/u,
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
