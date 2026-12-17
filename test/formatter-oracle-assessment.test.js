// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assessOracleRun } from "../scripts/formatter-oracle/assessment.mjs";
import {
  admitObservationBatch,
  decodeObservationLine,
  encodeObservationBatch,
} from "../scripts/formatter-oracle/observation-batch.mjs";
import { measureOracleRanges } from "../scripts/formatter-oracle/ranges.mjs";
import {
  assessFoundationCase,
  readFoundationSource,
} from "../scripts/formatter-oracle/foundation-assessment.mjs";
import { foundationItems } from "../scripts/formatter-oracle/foundation-subject.mjs";
import { historicalCategory } from "../scripts/formatter-oracle/historical-sensitivity.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const assessmentCommand = "scripts/formatter-oracle/assess-comparison.mjs";
const historicalEvidence = process.env.MARKDOWN_QUALITY_ORACLE_PANEL;

function expectedHistoricalCategories() {
  const plan = readFileSync(
    new URL(
      "../docs/plans/2026-12-17-formatter-oracle-implementation-plan.md",
      import.meta.url,
    ),
    "utf8",
  );
  const from = plan.indexOf("| Group | Raw bytes wrong");
  assert(from >= 0);
  const table = plan.slice(from, plan.indexOf("\n\n", from));
  const labels = ["raw-bytes", "raw-diagnostics", "sdk-only", "shared-miss"];
  const expected = new Map();
  for (const line of table
    .split("\n")
    .filter((line) => /^\| [A-E] /u.test(line))) {
    const [group, ...columns] = line
      .split("|")
      .slice(1, -1)
      .map((text) => text.trim());
    columns.forEach((column, index) => {
      if (column === "None") return;
      for (const id of column.split(", "))
        expected.set(group + "/" + id, labels[index]);
    });
  }
  assert.equal(expected.size, 72);
  return expected;
}

test("the assessment requires an explicit mode and the admitted historical evidence", () => {
  for (const args of [[], ["--mode", "invalid"], ["--mode", "strict"]]) {
    const result = spawnSync(process.execPath, [assessmentCommand, ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).complete, false);
  }
});

test(
  "the admitted installed panel identifies all 72 historical controls by ID",
  {
    skip: historicalEvidence
      ? false
      : "No admitted historical observation artifact supplied",
    timeout: 80_000,
  },
  () => {
    const expected = expectedHistoricalCategories();
    const child = spawnSync(
      process.execPath,
      [
        assessmentCommand,
        "--mode",
        "progress",
        "--panel",
        "--historical-evidence",
        historicalEvidence,
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 72_000,
        maxBuffer: 8_388_608,
      },
    );
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const report = JSON.parse(child.stdout);
    assert(report.complete);
    assert.equal(report.foundation.baseline.historical.category, "sdk-only");
    assert(report.historicalPanel.complete && report.historicalPanel.correct);
    assert.deepEqual(
      new Map(
        report.historicalPanel.rows.map(({ id, category }) => [id, category]),
      ),
      expected,
    );
    for (const row of report.historicalPanel.rows) {
      assert(
        row.historical.sdk.complete && row.historical.sdk.failures.length > 0,
        row.id,
      );
      assert(row.source.raw.complete && row.source.sdk.complete, row.id);
      assert.deepEqual(row.source.raw.failures, [], row.id);
      assert.deepEqual(row.source.sdk.failures, [], row.id);
      assert(row.source.coordinatorOutputMatches, row.id);
    }
    const strict = spawnSync(
      process.execPath,
      [
        assessmentCommand,
        "--mode",
        "strict",
        "--historical-evidence",
        historicalEvidence,
      ],
      { cwd: root, encoding: "utf8", timeout: 15_000 },
    );
    assert.ifError(strict.error);
    assert.equal(strict.status, 2, strict.stderr);
    assert.deepEqual(JSON.parse(strict.stdout).unavailable, [
      "fresh-candidate-install",
      "issued-4.0.1-install",
      "isolated-physical-operations",
    ]);
  },
);

test("the historical detector follows observations independently of case IDs", () => {
  const clean = { complete: true, failures: [] };
  const bytes = { complete: true, failures: ["exact-output"] };
  const finding = { complete: true, failures: ["check-diagnostics"] };
  for (const [raw, sdk, reference, category] of [
    [bytes, finding, clean, "raw-bytes"],
    [finding, finding, clean, "raw-diagnostics"],
    [clean, bytes, clean, "sdk-only"],
    [bytes, bytes, finding, "shared-miss"],
    [clean, clean, clean, "unclassified"],
    [{ complete: false, failures: [] }, bytes, clean, "unavailable"],
  ]) {
    for (const id of ["E/01", "opaque-control"])
      assert.equal(historicalCategory({ id, raw, sdk, reference }), category);
  }
});

test("the real worker preserves E/01 and independently ranks its stages", () => {
  const item = foundationItems.get("E/01");
  const source = readFoundationSource(root, "strict", item);
  const historical = {
    raw: { complete: true, failures: [] },
    sdk: {
      complete: true,
      failures: ["check-diagnostics", "check-exit", "format-bytes"],
    },
    reference: { complete: true, failures: [] },
  };
  const result = assessFoundationCase("strict", item, historical, source);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.assessment.parentMissing, [
    "E/01/sdk/check-diagnostics",
    "E/01/sdk/check-exit",
    "E/01/sdk/format-bytes",
  ]);
  assert.deepEqual(result.stageEvidence.coordinator.restored, [
    { prepared: item.input, restored: item.target },
  ]);
  assert.equal(result.stageEvidence.cli.agreesWithSdk, true);
  assert.deepEqual(
    result.stageEvidence.ranges,
    ["raw", "coordinator", "sdk"].map((stage) => ({
      stage,
      aligns: true,
      preservesLiteral: true,
    })),
  );

  const altered = structuredClone(source);
  const changed = item.target.replace("  ", " ");
  altered.measures.sdk.format.output = changed;
  for (const pass of ["repeat", "recheck"])
    Object.assign(altered.measures.sdk[pass], {
      input: changed,
      output: changed,
    });
  const adverse = assessFoundationCase("strict", item, historical, altered);
  assert.equal(adverse.exitCode, 1);
  assert.ok(adverse.assessment.totalMissing.includes("E/01/sdk/format-bytes"));
  assert.equal(adverse.stageEvidence.raw.failures.length, 0);
  assert.equal(
    adverse.stageEvidence.ranges.find(({ stage }) => stage === "sdk")
      .preservesLiteral,
    false,
  );
});

test("SDK check, repeat, and write evidence fail at their own obligation", () => {
  const item = foundationItems.get("E/12");
  const clean = { complete: true, failures: [] };
  const historical = { raw: clean, sdk: clean, reference: clean };
  const source = readFoundationSource(root, "strict", item);
  assert.equal(
    assessFoundationCase("strict", item, historical, source).exitCode,
    0,
  );
  for (const [pass, modify, obligation] of [
    [
      "check",
      (result) => {
        result.diagnostics = [];
      },
      "check-diagnostics",
    ],
    [
      "check",
      (result) => {
        result.diagnostics[0].line++;
      },
      "check-diagnostics",
    ],
    [
      "repeat",
      (result) => {
        result.output += "\n";
      },
      "repeat-bytes",
    ],
    [
      "format",
      (result) => {
        result.writes.push("docs/sentence-example.md");
      },
      "format-writes",
    ],
  ]) {
    const altered = structuredClone(source);
    modify(altered.measures.sdk[pass]);
    const observed = assessFoundationCase("strict", item, historical, altered);
    assert.equal(observed.exitCode, 1);
    assert.ok(
      observed.assessment.totalMissing.includes("E/12/sdk/" + obligation),
    );
  }
  const falseCleanRefusal = structuredClone(source);
  falseCleanRefusal.measures.sdk.format.diagnostics = [];
  falseCleanRefusal.measures.sdk.format.exitCode = 0;
  const rejected = assessFoundationCase(
    "strict",
    item,
    historical,
    falseCleanRefusal,
  );
  assert.equal(rejected.exitCode, 1);
  assert.ok(
    rejected.assessment.totalMissing.includes("E/12/sdk/format-diagnostics"),
  );
  assert.ok(rejected.assessment.totalMissing.includes("E/12/sdk/format-exit"));
});

test("equal aggregate wins do not hide a lost independent gap", () => {
  const obligations = [
    {
      id: "opening-stop",
      prior: true,
      mandatory: true,
      references: ["checkout", "issued"],
    },
    {
      id: "exterior-stop",
      prior: false,
      mandatory: true,
      references: ["checkout", "issued"],
    },
  ];
  const pass = (role, missing) =>
    obligations.map(({ id }) => ({
      role,
      id,
      status: missing === id ? "fail" : "pass",
    }));
  const common = [
    ...pass("parent", "exterior-stop"),
    ...pass("checkout"),
    ...pass("issued"),
  ];
  const exchanged = assessOracleRun({
    mode: "progress",
    obligations,
    records: [...common, ...pass("candidate", "opening-stop")],
    targeted: ["exterior-stop"],
  });
  assert.equal(exchanged.exitCode, 1);
  assert.deepEqual(exchanged.parentMissing, ["exterior-stop"]);
  assert.deepEqual(exchanged.introduced, ["opening-stop"]);
  assert.deepEqual(exchanged.referenceGaps, [
    { id: "opening-stop", provedBy: ["checkout", "issued"] },
  ]);
  assert.equal(
    assessOracleRun({
      mode: "strict",
      obligations,
      records: [...common, ...pass("candidate")],
    }).exitCode,
    0,
  );
});

test("observation transport admits status zero only after exact result finalization", () => {
  const identity = { role: "parent", mode: "strict", source: "e".repeat(40) };
  const expected = { identity, keys: ["raw/E/01", "logical/E/01"] };
  const measurements = expected.keys.map((key) => ({
    key,
    observation: { status: "completed", output: key },
  }));
  const batch = encodeObservationBatch(identity, measurements);
  assert.deepEqual(decodeObservationLine(JSON.stringify({ batch }) + "\n"), {
    batch,
  });
  assert.equal(decodeObservationLine(JSON.stringify({ batch })), null);
  assert.equal(decodeObservationLine(JSON.stringify({ batch }) + "\n\n"), null);
  for (const [text, status, reason] of [
    [batch, 0, undefined],
    [batch, 4, "unsettled-worker"],
    [batch.slice(0, -1), 0, "unsettled-worker"],
    [
      batch + batch.trimEnd().split("\n").at(-1) + "\n",
      0,
      "unverified-worker-footer",
    ],
    [
      encodeObservationBatch({ ...identity, mode: "progress" }, measurements),
      0,
      "wrong-subject",
    ],
    [
      encodeObservationBatch(identity, measurements.slice(1)),
      0,
      "missing-measurement",
    ],
    [
      encodeObservationBatch(identity, [measurements[0], measurements[0]]),
      0,
      "unexpected-or-duplicate-measurement",
    ],
  ]) {
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        "process.stdout.write(process.argv[1]); process.exitCode = Number(process.argv[2])",
        text,
        String(status),
      ],
      { encoding: "utf8", timeout: 5000, windowsHide: true },
    );
    assert.ifError(child.error);
    const observed = admitObservationBatch(
      child.stdout,
      expected,
      child.status,
    );
    if (reason) assert.deepEqual(observed, { status: "incomplete", reason });
    else assert.equal(observed.status, "complete");
  }
});

test("per-occurrence alignment distinguishes a second equal literal and the exterior gap", () => {
  const input = "First. Second! Third. Compute $2  +  3$ and $2  +  3$.\n";
  const start = input.indexOf("$");
  const second = input.lastIndexOf("$2");
  const ranges = [
    { id: "first-gap", kind: "gap", start: 6, end: 7 },
    { id: "second-gap", kind: "gap", start: 14, end: 15 },
    { id: "first-literal", kind: "literal", start, end: start + 9 },
    { id: "second-literal", kind: "literal", start: second, end: second + 9 },
  ];
  const output = input
    .replace("First. ", "First.\n")
    .replace("and $2  +  3$", "and $2 + 3$");
  assert.deepEqual(
    measureOracleRanges(input, output, ranges).ranges.map((item) => item.bytes),
    ["\n", " ", "$2  +  3$", "$2 + 3$"],
  );
  assert.equal(
    measureOracleRanges(input, input.replace("First", "Changed"), ranges)
      .aligned,
    false,
  );
});
