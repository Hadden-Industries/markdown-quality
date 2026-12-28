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
import {
  checkoutReference,
  historicalCategory,
  gradeRawMeasurement,
} from "../scripts/formatter-oracle/historical-sensitivity.mjs";
import { readHistoricalPanelEvidence } from "../scripts/formatter-oracle/historical-panel.mjs";
import { readOracleCommandResult } from "./formatter-oracle-cli-support.js";
import {
  replayCases,
  gradePublicObservation,
  currentSentenceExpectation,
} from "../scripts/formatter-oracle-contract.mjs";
import { sourceObservation } from "../scripts/formatter-oracle/consumer-observation.mjs";

const revisedPairs = [
  "A/02",
  "A/05",
  "A/06",
  "A/13",
  "B/02a",
  "B/02b",
  "B/03",
  "C/07",
  "D/04",
  "D/05",
  "D/12a",
  "D/12b",
  "E/02a",
  "E/02b",
  "E/07",
  "E/12",
  "E/13",
];

test("the closed rule preserves every historical stimulus and grades raw and delivered bytes independently", async () => {
  const source = sourceObservation(root);
  const reference = await checkoutReference();
  const changed = replayCases.filter(
    (item) => currentSentenceExpectation(item) !== item,
  );
  assert.deepEqual(
    changed.map((item) => item.id),
    revisedPairs,
  );
  for (const item of changed) {
    const current = currentSentenceExpectation(item);
    assert.equal(current.input, item.input);
    assert.equal(current.line, 0);
    for (const field of ["input", "target", "line", "id"]) {
      const stale = {
        ...item,
        [field]: field === "line" ? item.line + 1 : "changed",
      };
      assert.equal(currentSentenceExpectation(stale), stale);
    }
    const raw = await source.observeRaw(item);
    // Historical Snapper differs from RD-04 on the mixed-price diagnostics,
    // the unit with a raised exponent and the documented comma boundary.
    const prior = [
      "B/02a",
      "B/02b",
      "B/03",
      "D/04",
      "D/05",
      "A/06",
      "C/07",
    ].includes(item.id);
    const pinned = await reference(item);
    const rawCase = { ...current, target: current.rawTarget ?? current.target };
    assert.deepEqual(
      gradeRawMeasurement(prior ? item : rawCase, pinned, "snapper"),
      { complete: true, failures: [] },
      item.id,
    );
    assert.deepEqual(
      gradeRawMeasurement(
        { ...current, target: current.rawTarget ?? current.target },
        raw,
      ),
      { complete: true, failures: [] },
      item.id,
    );
    const delivered = await source.observeLogical(item);
    assert.deepEqual(
      gradePublicObservation(current, delivered, source.context),
      { complete: true, failures: [], knownRepeatInput: true },
      item.id,
    );
    assert.equal(
      (await source.observeCoordinator(item.input)).output,
      current.target,
      item.id,
    );
  }
});

const root = fileURLToPath(new URL("../", import.meta.url));
const assessmentCommand = "scripts/formatter-oracle/assess-comparison.mjs";
const historicalEvidence = process.env.MARKDOWN_QUALITY_ORACLE_PANEL;
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(name),
  ),
);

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
      for (const id of column.split(", ")) {
        const key = group + "/" + id;
        assert(!expected.has(key), "Duplicate historical expectation: " + key);
        expected.set(key, labels[index]);
      }
    });
  }
  assert.equal(expected.size, 72);
  return expected;
}

test("the assessment requires an explicit mode and the admitted historical evidence", () => {
  for (const [args, reason] of [
    [[], "Select exactly one explicit assessment mode"],
    [["--mode", "invalid"], "Select exactly one explicit assessment mode"],
    [
      ["--mode", "strict", "--mode", "progress"],
      "Select exactly one explicit assessment mode",
    ],
    [["--mode", "strict"], "Supply the admitted installed historical panel"],
  ]) {
    const result = spawnSync(process.execPath, [assessmentCommand, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.deepEqual(readOracleCommandResult(result, 2), {
      complete: false,
      error: reason,
    });
  }
});

test("the assessment reports an unavailable observer as incomplete", () => {
  const data = (source) =>
    "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const analysis = new URL(
    "../scripts/formatter-oracle/comparison-analysis.mjs",
    import.meta.url,
  ).href;
  const loader = data(`export function load(url, context, next) {
    if (url === ${JSON.stringify(analysis)}) throw new Error("Oracle observer unavailable");
    return next(url, context);
  }`);
  const preload = data(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      preload,
      assessmentCommand,
      "--mode",
      "progress",
      "--historical-evidence",
      "unread-evidence.bin",
    ],
    { cwd: root, env, encoding: "utf8", timeout: 15_000 },
  );
  assert.deepEqual(readOracleCommandResult(result, 2), {
    complete: false,
    error: "Oracle observer unavailable",
  });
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
    const admitted = readHistoricalPanelEvidence(historicalEvidence);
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
        env,
        encoding: "utf8",
        timeout: 72_000,
        maxBuffer: 8_388_608,
      },
    );
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const report = readOracleCommandResult(child, 0);
    assert(report.complete);
    assert.equal(
      report.foundation.historicalSubject.historical.category,
      "sdk-only",
    );
    assert.equal(report.foundation.assessment.parentMissing, null);
    assert.equal(report.foundation.assessment.progress, null);
    assert.equal(report.foundation.parentComparison, "unavailable");
    assert.deepEqual(report.foundation.historicalControl.ungradedRepeat, [
      "repeat-diagnostics",
      "repeat-exit",
      "repeat-target",
      "recheck-diagnostics",
      "recheck-exit",
    ]);
    assert(report.historicalPanel.complete && report.historicalPanel.correct);
    const rows = report.historicalPanel.rows;
    assert.equal(rows.length, expected.size);
    const actual = new Map(rows.map(({ id, category }) => [id, category]));
    assert.equal(actual.size, rows.length);
    assert.deepEqual(actual, expected);
    const changed = rows.filter((row) => row.originalSource);
    assert.deepEqual(
      changed.map((row) => row.id),
      revisedPairs,
    );
    for (const row of changed) {
      assert.deepEqual(
        row.referenceContract,
        { complete: true, failures: [] },
        row.id,
      );
      assert.ok(row.originalSource.sdk.failures.length > 0, row.id);
    }
    const mixed = changed.find((row) => row.id === "E/02a");
    assert.equal(mixed.originalSource.coordinatorOutputMatches, false);
    assert(mixed.originalSource.raw.failures.includes("exact-output"));
    assert(mixed.originalSource.sdk.failures.includes("format-bytes"));
    assert.deepEqual(mixed.currentReference, {
      complete: true,
      failures: [],
    });
    assert.deepEqual(mixed.expectation, {
      policy: "RD-04",
      input: "Only $10 / h! Save 5$.\n",
      target: "Only $10 / h! Save 5$.\n",
      line: 0,
      id: "E/02a",
    });
    for (const row of report.historicalPanel.rows) {
      assert(
        row.historical.sdk.complete && row.historical.sdk.failures.length > 0,
        row.id,
      );
      // Check the independently retained historical grading after the
      // new detector has evaluated the original observations.
      assert.deepEqual(
        row.historical.sdk.failures,
        admitted.get(row.id).sdk,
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
      { cwd: root, env, encoding: "utf8", timeout: 15_000 },
    );
    assert.ifError(strict.error);
    assert.equal(strict.status, 2, strict.stderr);
    const qualification = readOracleCommandResult(strict, 2);
    assert.equal(qualification.complete, false);
    assert.equal(qualification.mode, "strict");
    assert.equal(qualification.foundation.status, "pass");
    assert.deepEqual(qualification.unavailable, [
      "fresh-candidate-install",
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

test("the current currency expectation is bound to the exact historical pair", () => {
  const original = {
    id: "E/02a",
    input: "Only $10 / h! Save 5$.\n",
    target: "Only $10 / h!\nSave 5$.\n",
    line: 0,
  };
  for (const field of ["input", "target", "line", "id"]) {
    const other = { ...original, [field]: field === "line" ? 1 : "changed" };
    assert.equal(currentSentenceExpectation(other), other);
  }
  const current = currentSentenceExpectation(original);
  assert.notEqual(current, original);
  const clean = {
    output: original.input,
    wouldReformat: false,
    diagnostics: [],
  };
  const grade = (first) =>
    gradeRawMeasurement(current, {
      status: "completed",
      first,
      repeat: clean,
      preserved: true,
    }).failures;
  assert.deepEqual(grade(clean), []);
  assert(
    grade({ ...clean, output: original.target, wouldReformat: true }).includes(
      "exact-output",
    ),
  );
  assert(
    grade({ ...clean, diagnostics: [{ rule: "fused" }] }).includes(
      "check-diagnostics",
    ),
  );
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
  assert.equal(result.assessment.parentMissing, null);
  assert.equal(result.assessment.introduced, null);
  assert.deepEqual(
    result.historicalControl.sdkFailures,
    historical.sdk.failures,
  );
  assert.deepEqual(result.stageEvidence.coordinator.restored, [
    { prepared: item.input, restored: item.target },
  ]);
  assert.equal(result.stageEvidence.cli.agreesWithSdk, true);
  assert.equal(
    source.measures.cli.outputBase64,
    Buffer.from(item.target).toString("base64"),
  );
  const polluted = structuredClone(source);
  polluted.measures.cli.outputBase64 = Buffer.from(item.target + "\n").toString(
    "base64",
  );
  assert.equal(
    assessFoundationCase("strict", item, historical, polluted).stageEvidence.cli
      .agreesWithSdk,
    false,
  );
  assert.deepEqual(
    result.stageEvidence.ranges,
    ["raw", "coordinator", "prepared-0", "restored-0", "sdk"].map((stage) => ({
      stage,
      aligns: true,
      preservesLiteral: true,
    })),
  );

  polluted.measures.cli.outputBase64 = "/w==";
  assert.equal(
    assessFoundationCase("strict", item, historical, polluted).stageEvidence.cli
      .complete,
    false,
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
  assert.equal(adverse.exitCode, 2);
  assert.ok(adverse.stageEvidence.sdk.failures.includes("format-bytes"));
  assert.ok(
    adverse.assessment.unavailable.some(
      ({ id, role }) => role === "candidate" && id === "E/01/sdk/recheck-exit",
    ),
  );
  assert.equal(adverse.stageEvidence.raw.failures.length, 0);
  assert.equal(
    adverse.stageEvidence.ranges.find(({ stage }) => stage === "sdk")
      .preservesLiteral,
    false,
  );
  const missing = structuredClone(source);
  missing.measures.coordinator.observed = [];
  assert.equal(
    assessFoundationCase("strict", item, historical, missing).reason,
    "coordinator-observations",
  );
  assert.equal(
    assessFoundationCase("progress", item, historical, source).reason,
    "source-identity",
  );
  assert.equal(
    assessFoundationCase("strict", { ...item, line: 1 }, historical, source)
      .reason,
    "unapproved-foundation-expectation",
  );
  for (const stage of ["raw", "sdk", "reference"]) {
    const unavailable = {
      ...historical,
      [stage]: { complete: false, failures: [] },
    };
    assert.equal(
      assessFoundationCase("strict", item, unavailable, source).reason,
      "historical-control",
    );
  }
  const concealed = structuredClone(source);
  concealed.measures.coordinator.observed[0].restored = changed;
  assert.equal(
    assessFoundationCase("strict", item, historical, concealed).exitCode,
    1,
  );
  const falseProgress = structuredClone(source);
  falseProgress.identity.mode = "progress";
  falseProgress.measures.sdk.check.exitCode = 1;
  assert.equal(
    assessFoundationCase("progress", item, historical, falseProgress).exitCode,
    1,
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
  assert.deepEqual(source.measures.sdk.check.diagnostics, []);
  const unexpected = {
    source: "sentence",
    rule: "fused",
    severity: "error",
    path: "docs/sentence-example.md",
    line: 1,
    column: 1,
    message: "Sentence layout: fused.",
  };
  for (const [pass, modify, obligation] of [
    [
      "check",
      (result) => {
        result.diagnostics = [unexpected];
      },
      "check-diagnostics",
    ],
    [
      "check",
      (result) => {
        result.diagnostics = [{ ...unexpected, line: 2 }];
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
  const falseRefusal = structuredClone(source);
  falseRefusal.measures.sdk.format.diagnostics = [unexpected];
  falseRefusal.measures.sdk.format.exitCode = 1;
  const rejected = assessFoundationCase(
    "strict",
    item,
    historical,
    falseRefusal,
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

test("candidate-only assessments reserve the parent and candidate role names", () => {
  for (const role of ["parent", "candidate"]) {
    const result = assessOracleRun({
      mode: "strict",
      parentObserved: false,
      obligations: [{ id: "gap", references: [role] }],
      records: [
        { id: "gap", role: "candidate", status: "fail" },
        { id: "gap", role, status: "fail" },
      ],
    });
    assert.equal(result.exitCode, 2);
    assert(result.problems.includes("reserved-reference-role:" + role));
  }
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
      { env, encoding: "utf8", timeout: 5000, windowsHide: true },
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
  const astral = "A𝑛.";
  for (const [start, end] of [
    [1, 2],
    [3, 0],
    [1, 7],
  ]) {
    assert.deepEqual(
      measureOracleRanges(astral, astral, [
        { id: "literal", kind: "literal", start, end },
      ]),
      { aligned: false, reason: "invalid-source-range" },
    );
  }
});
