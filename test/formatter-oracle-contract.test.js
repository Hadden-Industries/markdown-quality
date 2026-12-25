// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import {
  assessObservation,
  assessPublicObservation,
  foundationCases,
  gradePublicObservation,
  hasApprovedCheck,
  oracleRequestId,
  oracleRunContext,
  oracleLogicalPath,
  projectLogicalObservation,
  quotationCases,
  replayCases,
  summarizeQuotationRun,
} from "../scripts/formatter-oracle-contract.mjs";
import { loadConfiguration } from "../src/configuration.js";
import { processLogicalDocument } from "../src/quality.js";
import { consumer, replaceFirst } from "./helpers.js";

const logicalPath = oracleLogicalPath;
const root = fileURLToPath(new URL("../", import.meta.url));

test("the source quotation CLI reports a complete result and a separate admission failure", () => {
  const command = "scripts/observe-formatter-quotation.mjs";
  const run = (options = []) =>
    spawnSync(process.execPath, [...options, command], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
    });
  const normal = run();
  assert.ifError(normal.error);
  const report = JSON.parse(normal.stdout);
  assert.equal(report.complete, true);
  assert.equal(report.passes, true);
  assert.equal(normal.status, 0);
  assert.deepEqual(
    report.cases.map(({ id }) => id),
    quotationCases.map(({ id }) => id),
  );
  const unsupported =
    "data:text/javascript," +
    encodeURIComponent(
      'Object.defineProperty(process, "arch", { value: "arm64" })',
    );
  const refused = run(["--import", unsupported]);
  assert.ifError(refused.error);
  assert.equal(refused.status, 2);
  const incomplete = JSON.parse(refused.stdout);
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.passes, false);
  assert.deepEqual(
    incomplete.cases.map(({ error }) => error.code),
    Array(4).fill("UNSUPPORTED_PLATFORM"),
  );
});

test("the inventory reconciliation CLI rejects a different fixture source", () => {
  const observed = spawnSync(
    process.execPath,
    [
      "scripts/reconcile-formatter-inventory.mjs",
      "test/fixtures/formatter-oracle/history.jsonl",
    ],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  assert.ifError(observed.error);
  assert.equal(observed.status, 1);
  assert.equal(observed.stdout, "");
  assert.match(observed.stderr, /Historical stream identity/u);
});

test("the four foundation controls exercise live raw reference, candidate and public SDK stages", (t) => {
  const observed = spawnSync(
    process.execPath,
    ["scripts/observe-formatter-quotation.mjs", "--foundation"],
    { cwd: root, encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(observed.error);
  assert.equal(observed.status, 0, observed.stderr);
  const report = JSON.parse(observed.stdout);
  assert.equal(report.complete, true);
  assert.equal(report.passes, true);
  assert.deepEqual(
    report.cases.map(({ id }) => id),
    foundationCases.map(({ id }) => id),
  );
  for (const [index, measured] of report.cases.entries()) {
    const item = foundationCases[index];
    assert.equal(measured.reference.status, "completed", item.id);
    assert.equal(measured.reference.observation.input, item.input, item.id);
    assert.equal(measured.observation.output, item.target, item.id);
    assert.equal(measured.observation.repeat, item.target, item.id);
    assert.equal(measured.logical.format.output, item.target, item.id);
    assert.equal(measured.logical.repeat.output, item.target, item.id);
    assert.deepEqual(measured.failures, [], item.id);
  }
  assert.deepEqual(report.cases[1].reference.failures, []);
  assert.deepEqual(report.cases[1].observation.diagnostics, []);
  assert.ok(report.cases[2].reference.failures.includes("exact-output"));
  const resolved = oracleRunContext(loadConfiguration({ root }));
  const raced = structuredClone(report.cases);
  raced[0].logical.recheck = raced[0].logical.check;
  assert.equal(
    summarizeQuotationRun(raced, resolved, foundationCases).complete,
    false,
  );
  const missingReference = structuredClone(report.cases);
  delete missingReference[0].reference;
  assert.equal(
    summarizeQuotationRun(
      missingReference,
      { ...resolved, requireReference: true },
      foundationCases,
    ).complete,
    false,
  );
  const substitutedReference = structuredClone(report.cases);
  substitutedReference[1].reference = substitutedReference[0].reference;
  assert.equal(
    summarizeQuotationRun(
      substitutedReference,
      { ...resolved, requireReference: true },
      foundationCases,
    ).complete,
    false,
  );
  const unprepared = spawnSync(
    process.execPath,
    ["scripts/observe-formatter-quotation.mjs", "--foundation", "test"],
    { cwd: root, encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(unprepared.error);
  assert.equal(unprepared.status, 2);
  const incomplete = JSON.parse(unprepared.stdout);
  assert.equal(incomplete.complete, false);
  for (const [id, path] of [
    ["foundation/opaque-link", "README.md"],
    ["foundation/opaque-link-alternate", "docs"],
  ]) {
    const row = incomplete.cases.find((entry) => entry.id === id);
    assert.equal(row.classification, "incomplete");
    assert.deepEqual(row.logical.check.errors, [
      { code: "ORACLE_FIXTURE_DEPENDENCY", path },
    ]);
  }
  const caseMismatch = consumer(t, {
    "readme.md": "# Fixture\n",
    "docs/.keep": "",
  });
  const mismatched = spawnSync(
    process.execPath,
    ["scripts/observe-formatter-quotation.mjs", "--foundation", caseMismatch],
    { cwd: root, encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(mismatched.error);
  assert.equal(mismatched.status, 2);
  const mismatchedReport = JSON.parse(mismatched.stdout);
  const opaque = mismatchedReport.cases.find(
    ({ id }) => id === "foundation/opaque-link",
  );
  assert.equal(opaque.classification, "incomplete");
  assert.equal(
    opaque.logical.check.errors[0].code,
    "ORACLE_FIXTURE_DEPENDENCY",
  );
  assert.equal(
    mismatchedReport.cases.find(
      ({ id }) => id === "foundation/opaque-link-alternate",
    ).status,
    "completed",
  );
});

function finding(rule, line = 1, severity = "error") {
  const layout = rule === "layout";
  return {
    rule,
    line,
    column: 1,
    source: layout ? "formatter" : "sentence",
    severity,
    message: layout
      ? "Document requires formatting."
      : "Sentence layout: fused.",
  };
}

function bindPasses(item, observations) {
  const firstOutput = observations.format.output;
  return Object.fromEntries(
    Object.entries(observations).map(([pass, observation]) => [
      pass,
      {
        ...observation,
        path: logicalPath,
        diagnostics: observation.diagnostics.map((record) => ({
          ...record,
          path: logicalPath,
        })),
        operation: pass === "check" || pass === "recheck" ? "check" : "format",
        input: pass === "check" || pass === "format" ? item.input : firstOutput,
        requestId: oracleRequestId(item, pass),
      },
    ]),
  );
}

test("SDK admission binds live reports to the requested document, operation and input", async () => {
  const { input, target } = replayCases.find(({ id }) => id === "B/01");
  const path = logicalPath;
  const run = (mode, bytes, dryRun = false, settings = {}) =>
    processLogicalDocument({
      root,
      path,
      mode,
      dryRun,
      content: Buffer.from(bytes),
      ...settings,
    });
  const check = await run("check", input);
  const format = await run("format", input);
  const repeat = await run("format", target);
  const preview = await run("format", input, true);
  const context = oracleRunContext(loadConfiguration({ root }));
  const admit = (result, mode, source) =>
    projectLogicalObservation(result, { ...context, path, mode, input: source })
      .status;
  assert.equal(admit(check, "check", input), "completed");
  assert.equal(admit(format, "format", input), "completed");
  assert.equal(admit(repeat, "format", target), "completed");
  assert.equal(admit(check, "format", input), "incomplete");
  assert.equal(admit(preview, "format", input), "incomplete");
  assert.equal(admit(repeat, "format", input), "incomplete");
  const wrongPath = structuredClone(format);
  wrongPath.document.path = "docs/not-the-request.md";
  assert.equal(admit(wrongPath, "format", input), "incomplete");
  const wrongBytes = structuredClone(format);
  wrongBytes.documentResults[0].candidate.inputBytes = 1;
  assert.equal(admit(wrongBytes, "format", input), "incomplete");
  const wrongPolicy = structuredClone(check);
  wrongPolicy.configuration.layout.endOfLine = "crlf";
  assert.equal(admit(wrongPolicy, "check", input), "incomplete");
  const blocked = replayCases.find(({ id }) => id === "C/12");
  const retained = await run("format", blocked.input);
  assert.equal(retained.operationStatus, "completed");
  assert.equal(retained.exitCode, 0);
  assert.equal(retained.diagnostics[0].severity, "info");
  assert.equal(admit(retained, "format", blocked.input), "completed");
  const wrongOutput = structuredClone(format);
  wrongOutput.documentResults[0].candidate.outputBytes += 1;
  assert.equal(admit(wrongOutput, "format", input), "incomplete");
  const stalePolicy = structuredClone(format);
  stalePolicy.configuration.analyzerLimits.maxDocumentBytes -= 1;
  assert.equal(admit(stalePolicy, "format", input), "incomplete");
  const contradicted = structuredClone(format);
  contradicted.policy.formatter.endOfLine = "crlf";
  assert.equal(admit(contradicted, "format", input), "incomplete");
  assert.equal(
    admit(
      { ...format, policyResolverInputsSha256: "0".repeat(64) },
      "format",
      input,
    ),
    "incomplete",
  );
  const shorter = await run("format", input, false, {
    executionLimits: { executionTimeoutMs: 90_000 },
  });
  assert.equal(shorter.operationStatus, "completed");
  assert.equal(admit(shorter, "format", input), "incomplete");
  const crossRealm = runInNewContext("JSON.parse")(JSON.stringify(format));
  assert.equal(admit(crossRealm, "format", input), "completed");
  const malformed = structuredClone(check);
  malformed.documentResults = [null];
  assert.equal(admit(malformed, "check", input), "incomplete");
  for (const [field, value] of [
    ["qualityStatus", "incomplete"],
    ["qualityBasis", "input"],
  ])
    assert.equal(
      admit({ ...format, [field]: value }, "format", input),
      "incomplete",
    );
  const admitted = projectLogicalObservation(format, {
    ...context,
    path,
    input,
    mode: "format",
  });
  format.documentResults[0].candidate.outputBytes += 9;
  assert.equal(
    admitted.documentResults[0].candidate.outputBytes,
    Buffer.byteLength(target),
  );
  assert.ok(Object.isFrozen(admitted.documentResults[0].candidate));
});

test("the detector locates independent raw and public failures", () => {
  for (const id of ["A/01", "E/01", "E/12"]) {
    const item = replayCases.find((entry) => entry.id === id);
    const findings = item.line ? [finding("fused", item.line, "info")] : [];
    const baseline = {
      input: item.input,
      output: item.target,
      repeat: item.target,
      diagnostics: findings,
      repeatedDiagnostics: findings,
      wouldReformat: false,
      repeatWouldReformat: false,
      preserved: true,
    };
    const good = {
      status: "completed",
      operationStatus: "completed",
      documentResults: [
        {
          candidate: {
            outputSha256: createHash("sha256")
              .update(item.target)
              .digest("hex"),
            outputBytes: Buffer.byteLength(item.target),
            changed: false,
          },
        },
      ],
      output: item.target,
      diagnostics: findings,
      exitCode: 0,
      errors: [],
      writes: [],
    };
    const publicResult = bindPasses(item, {
      check: good,
      format: good,
      repeat: good,
      recheck: good,
    });
    assert.deepEqual(assessObservation(item, baseline), [], id);
    assert.deepEqual(assessPublicObservation(item, publicResult), [], id);
    if (id === "A/01") {
      const output = item.target.replace(". Extra", ".\nExtra");
      assert.deepEqual(
        assessObservation(item, { ...baseline, output, repeat: output }),
        ["exact-output", "check-format-agreement"],
      );
    } else if (id === "E/01") {
      const changed = { ...good, output: good.output.replace("  ", " ") };
      assert.deepEqual(
        assessPublicObservation(
          item,
          bindPasses(item, {
            check: good,
            format: changed,
            repeat: changed,
            recheck: changed,
          }),
        ),
        ["format-bytes"],
      );
    } else {
      const missing = { ...good, diagnostics: [], exitCode: 1 };
      for (const source of ["snapper", "sentence"]) {
        const diagnostics = findings.map((record) => ({
          ...record,
          source,
          severity: source === "snapper" ? "error" : "info",
        }));
        const observation = {
          ...baseline,
          diagnostics,
          repeatedDiagnostics: diagnostics,
        };
        assert.deepEqual(
          assessObservation(item, observation, source),
          [],
          source,
        );
        assert.deepEqual(
          assessObservation(
            item,
            {
              ...observation,
              diagnostics: [],
              repeatedDiagnostics: [],
            },
            source,
          ),
          ["check-diagnostics", "repeat-diagnostics"],
          source,
        );
      }
      assert.deepEqual(
        assessPublicObservation(item, {
          ...publicResult,
          recheck: { ...publicResult.recheck, ...missing },
        }),
        ["recheck-diagnostics", "recheck-exit"],
      );
    }
  }
});

test("the historical detector panel preserves bytes, IDs and requirements", () => {
  const panel = readFileSync(
    new URL("./fixtures/formatter-oracle/history.jsonl", import.meta.url),
  );
  assert.equal(panel.byteLength, 4612);
  assert.equal(
    createHash("sha256").update(panel).digest("hex"),
    "56d64d75a0a2a1b8af7c54e1ab8b0e6066a5362ec4c9565f13bf662079e6329b",
  );
  const authorized = panel
    .toString("utf8")
    .trimEnd()
    .split(/\r?\n/u)
    .map((text) => {
      const [id, line, input, target] = JSON.parse(text);
      return [id, input, target === null ? input : target, line];
    });
  const project = (cases) =>
    cases.map(({ id, input, target, line }) => [id, input, target, line]);
  assert.deepEqual(project(replayCases), authorized);
  const swapped = structuredClone(replayCases);
  [swapped[1].id, swapped[2].id] = [swapped[2].id, swapped[1].id];
  assert.throws(() => assert.deepEqual(project(swapped), authorized), {
    code: "ERR_ASSERTION",
  });
  assert.ok(Object.isFrozen(replayCases[1]));
  assert.equal(replayCases.length, 72);
  assert.equal(new Set(replayCases.map(({ id }) => id)).size, 72);
  assert.equal(replayCases.filter(({ line }) => line > 0).length, 23);
  assert.equal(
    replayCases.filter(({ input, target }) => input !== target).length,
    5,
  );
});

test("identical output cannot compensate for a missing mandatory diagnostic", () => {
  const item = replayCases.find(({ id }) => id === "A/03");
  const observation = {
    input: item.input,
    output: item.target,
    repeat: item.target,
    diagnostics: [finding("fused", 1, "info")],
    repeatedDiagnostics: [finding("fused", 1, "info")],
    wouldReformat: false,
    repeatWouldReformat: false,
    preserved: true,
  };
  assert.deepEqual(assessObservation(item, observation), []);
  assert.deepEqual(
    assessObservation(item, { ...observation, diagnostics: [] }),
    ["check-diagnostics"],
  );
  assert.deepEqual(
    assessObservation(item, {
      ...observation,
      repeatedDiagnostics: [finding("fused", 2, "info")],
    }),
    ["repeat-diagnostics"],
  );
});

test("a stable edit inside a protected quote cannot compensate for a correct exterior break", () => {
  const [item] = quotationCases.filter(({ id }) => id === "q1/interior/fused");
  const altered = item.target.replace("world. How", "world.\nHow");
  const observation = {
    input: item.input,
    output: altered,
    repeat: altered,
    diagnostics: [finding("fused")],
    repeatedDiagnostics: [],
    wouldReformat: true,
    repeatWouldReformat: false,
    preserved: true,
  };
  assert.ok(assessObservation(item, observation).includes("literal-bytes"));
  assert.ok(!assessObservation(item, observation).includes("exterior-break"));
  assert.equal(quotationCases.length, 4);
});

test("SDK observation preserves omissions and classifies admission failure", () => {
  const unavailable = projectLogicalObservation(
    {
      exitCode: 2,
      document: null,
      errors: [{ code: "MISSING_CONFIG" }],
      diagnostics: [],
      writtenPaths: [],
    },
    { path: logicalPath, input: "First.\n", mode: "check" },
  );
  assert.equal(unavailable.status, "incomplete");
  assert.deepEqual(unavailable.errors, [{ code: "MISSING_CONFIG" }]);
  const skipped = projectLogicalObservation(
    {
      exitCode: 0,
      document: { contentBase64: Buffer.from("First.\n").toString("base64") },
      selection: {
        files: [],
        omissions: [{ path: "docs/sentence-example.md" }],
      },
      documentResults: [],
      diagnostics: [],
      errors: [],
      writtenPaths: [],
    },
    { path: logicalPath, input: "First.\n", mode: "check" },
  );
  assert.equal(skipped.status, "incomplete");
});

test("SDK convergence and check echo use the actual first result", () => {
  const [item] = quotationCases;
  const base = {
    status: "completed",
    output: item.input,
    exitCode: 0,
    diagnostics: [],
    errors: [],
    writes: [],
  };
  const observed = bindPasses(item, {
    check: { ...base, exitCode: 1, diagnostics: [finding("layout")] },
    format: base,
    repeat: { ...base, output: item.target },
    recheck: { ...base, exitCode: 1, diagnostics: [finding("layout")] },
  });
  assert.deepEqual(assessPublicObservation(item, observed), [
    "format-bytes",
    "repeat-bytes",
    "format-exterior-break",
  ]);
  assert.deepEqual(
    assessPublicObservation(item, {
      ...observed,
      recheck: { ...observed.recheck, ...base },
    }),
    [
      "format-bytes",
      "repeat-bytes",
      "recheck-diagnostics",
      "recheck-exit",
      "format-exterior-break",
    ],
  );
});

test("SDK format evidence grades the two independently observable quotation boundaries", () => {
  const item = quotationCases.find(({ id }) => id === "q1/interior/fused");
  const observation = (output, diagnostics = [], exitCode = 0) => ({
    status: "completed",
    output,
    diagnostics,
    exitCode,
    errors: [],
    writes: [],
  });
  for (const [actual, failures] of [
    [item.target, []],
    [
      item.target.replace("world. How", "world.\nHow"),
      ["format-literal-bytes"],
    ],
    [item.input, ["format-exterior-break"]],
    [item.target.trimEnd(), []],
    [item.target.replace("left.", "arrived."), []],
    [item.target.replace("said ", "said  "), []],
    [item.target.replace("said ", "said\t"), []],
    [item.target.replace("said ", "said\n"), []],
    [
      item.input
        .replace("said ", "said\n")
        .replace("world. How", "world.\nHow"),
      ["format-literal-bytes", "format-exterior-break"],
    ],
    [item.target.replace(item.after, ""), ["format-exterior-break"]],
    [replaceFirst(item.target, "\n", "\n\n"), ["format-exterior-break"]],
    [
      item.target.replace(String.fromCharCode(96), ""),
      ["format-literal-bytes"],
    ],
    [
      item.target.replace("world. How", "world.\nHow") + item.literal + "\n",
      ["format-literal-bytes"],
    ],
    [
      item.literal + "\n\n" + item.target.replace("world. How", "world.\nHow"),
      ["format-literal-bytes"],
    ],
    [
      item.input.replace("world. How", "world.\nHow"),
      ["format-literal-bytes", "format-exterior-break"],
    ],
  ]) {
    assert.deepEqual(
      assessPublicObservation(
        item,
        bindPasses(item, {
          check: observation(item.input, [finding("layout")], 1),
          format: observation(actual),
          repeat: observation(actual),
          recheck:
            actual === item.input
              ? observation(actual, [finding("layout")], 1)
              : observation(actual),
        }),
      ),
      actual !== item.target
        ? [
            "format-bytes",
            ...(actual === item.input ? ["repeat-target"] : []),
            ...failures,
          ]
        : [],
    );
  }
});

test("diagnostic identity is part of the raw and SDK contracts", async () => {
  const item = replayCases.find(({ id }) => id === "C/12");
  const expected = finding("fused", item.line, "info");
  const altered = { ...expected, source: "snapper", column: 40 };
  const raw = {
    input: item.input,
    output: item.target,
    repeat: item.target,
    diagnostics: [altered],
    repeatedDiagnostics: [expected],
    wouldReformat: false,
    repeatWouldReformat: false,
    preserved: true,
  };
  assert.deepEqual(assessObservation(item, raw), ["check-diagnostics"]);
  const context = oracleRunContext(loadConfiguration({ root }));
  const run = async (mode, pass, change) => {
    const requestId = oracleRequestId(item, pass);
    const result = await processLogicalDocument({
      root,
      path: logicalPath,
      mode,
      requestId,
      content: Buffer.from(item.input),
    });
    change?.(result);
    return projectLogicalObservation(result, {
      ...context,
      input: item.input,
      path: logicalPath,
      mode,
      requestId,
    });
  };
  const [check, format, repeat, recheck] = await Promise.all([
    run("check", "check"),
    run("format", "format"),
    run("format", "repeat"),
    run("check", "recheck"),
  ]);
  const operations = { check, format, repeat, recheck };
  assert.deepEqual(assessPublicObservation(item, operations), []);
  assert.deepEqual(
    gradePublicObservation(item, { ...operations, retry: format }),
    {
      complete: false,
      failures: ["unexpected-pass"],
      knownRepeatInput: false,
    },
  );
  assert.deepEqual(
    assessPublicObservation(item, {
      ...operations,
      check: { ...check, diagnostics: [{ ...altered, path: logicalPath }] },
    }),
    ["check-diagnostics"],
  );
  assert.deepEqual(
    assessPublicObservation(item, {
      check,
      format: check,
      repeat: check,
      recheck: check,
    }),
    ["format-identity", "repeat-unavailable", "recheck-unavailable"],
  );
  const anotherPath = "docs/another.md";
  const requestId = oracleRequestId(item, "format");
  const alternate = projectLogicalObservation(
    await processLogicalDocument({
      root,
      path: anotherPath,
      mode: "format",
      content: Buffer.from(item.input),
      requestId,
    }),
    {
      ...context,
      path: anotherPath,
      input: item.input,
      mode: "format",
      requestId,
    },
  );
  assert.equal(alternate.status, "completed");
  assert.equal(
    gradePublicObservation(item, { ...operations, format: alternate }).complete,
    false,
  );
  assert.deepEqual(
    assessPublicObservation(item, { ...operations, format: alternate }),
    ["format-identity", "repeat-unavailable", "recheck-unavailable"],
  );
  const tampered = structuredClone(format);
  const corrupted = await run("format", "format", (result) => {
    const wrong = Buffer.from(item.input.replace("Alpha!", "Alpha?"));
    assert.notEqual(wrong.toString(), item.input);
    result.documentResults[0].candidate.outputBytes = wrong.length;
    result.documentResults[0].candidate.outputSha256 = createHash("sha256")
      .update(wrong)
      .digest("hex");
    result.documentResults[0].candidate.changed = true;
    tampered.documentResults = structuredClone(result.documentResults);
  });
  assert.equal(corrupted.status, "incomplete");
  assert.deepEqual(corrupted.issues, ["sdk-result"]);
  assert.deepEqual(
    assessPublicObservation(item, { ...operations, format: tampered }),
    ["format-proposal"],
  );
});

test("second-pass checks retain the known editable input contract after a missed edit", () => {
  const [fused, authored] = quotationCases;
  for (const item of [fused, authored]) {
    const raw = {
      input: item.input,
      output: fused.input,
      repeat: fused.input,
      wouldReformat: item === fused,
      repeatWouldReformat: true,
      diagnostics: item === fused ? [finding("fused")] : [],
      repeatedDiagnostics: [finding("fused")],
      preserved: true,
    };
    assert.deepEqual(assessObservation(item, raw), [
      "exact-output",
      "check-format-agreement",
      "repeat-target",
      "repeat-format-agreement",
      "exterior-break",
    ]);
    assert.deepEqual(
      assessObservation(item, {
        ...raw,
        repeatWouldReformat: false,
        repeatedDiagnostics: [],
      }),
      [
        "exact-output",
        "check-format-agreement",
        "repeat-target",
        "repeat-would-reformat",
        "repeat-diagnostics",
        "exterior-break",
      ],
    );
  }
  const clean = {
    status: "completed",
    output: fused.input,
    exitCode: 0,
    diagnostics: [],
    errors: [],
    writes: [],
  };
  const check = { ...clean, output: authored.input };
  const honest = { ...clean, exitCode: 1, diagnostics: [finding("layout")] };
  const observed = bindPasses(authored, {
    check,
    format: clean,
    repeat: clean,
    recheck: honest,
  });
  assert.deepEqual(assessPublicObservation(authored, observed), [
    "format-bytes",
    "repeat-target",
    "format-exterior-break",
  ]);
  assert.deepEqual(
    assessPublicObservation(authored, {
      ...observed,
      recheck: { ...observed.recheck, ...clean },
    }),
    [
      "format-bytes",
      "repeat-target",
      "recheck-diagnostics",
      "recheck-exit",
      "format-exterior-break",
    ],
  );
  assert.ok(
    assessPublicObservation(authored, {
      ...observed,
      format: observed.repeat,
    }).includes("format-identity"),
  );
  assert.equal(hasApprovedCheck(authored, fused.input), true);
  assert.equal(hasApprovedCheck(authored, fused.input.trimEnd()), false);
});

test("SDK repeat independently grades a blocked first output from a known sibling", () => {
  const item = replayCases.find(({ id }) => id === "A/01");
  const blocked = replayCases.find(({ id }) => id === "A/03");
  const clean = {
    status: "completed",
    output: blocked.input,
    exitCode: 0,
    diagnostics: [],
    errors: [],
    writes: [],
  };
  const diagnosed = {
    ...clean,
    exitCode: 0,
    diagnostics: [finding("fused", blocked.line, "info")],
  };
  const candidate = {
    outputSha256: createHash("sha256").update(blocked.input).digest("hex"),
    outputBytes: Buffer.byteLength(blocked.input),
    changed: false,
  };
  const observed = bindPasses(item, {
    check: { ...clean, output: item.input },
    format: clean,
    repeat: {
      ...diagnosed,
      operationStatus: "completed",
      documentResults: [{ candidate }],
    },
    recheck: diagnosed,
  });
  assert.deepEqual(assessPublicObservation(item, observed), ["format-bytes"]);
  assert.deepEqual(
    assessPublicObservation(item, {
      ...observed,
      repeat: { ...observed.repeat, diagnostics: [], exitCode: 1 },
    }),
    ["format-bytes", "repeat-diagnostics", "repeat-exit"],
  );
});

test("the complete Q1 run requires a single observed effective configuration", () => {
  const configuration = "a".repeat(64);
  const context = { configuration };
  const cases = quotationCases.map((item) => {
    const formatted = {
      status: "completed",
      configuration,
      output: item.target,
      diagnostics: [],
      exitCode: 0,
      errors: [],
      writes: [],
    };
    const check = {
      ...formatted,
      output: item.input,
      diagnostics: item.input === item.target ? [] : [finding("layout")],
      exitCode: Number(item.input !== item.target),
    };
    return {
      id: item.id,
      status: "completed",
      failures: [],
      observation: {
        input: item.input,
        output: item.target,
        repeat: item.target,
        preserved: true,
        wouldReformat: item.input !== item.target,
        repeatWouldReformat: false,
        diagnostics: item.input === item.target ? [] : [finding("fused")],
        repeatedDiagnostics: [],
      },
      logical: bindPasses(item, {
        check,
        format: formatted,
        repeat: formatted,
        recheck: formatted,
      }),
    };
  });
  assert.equal(summarizeQuotationRun(cases, context).passes, true);
  assert.equal(
    summarizeQuotationRun(cases, { configuration: "c".repeat(64) }).complete,
    false,
  );
  const lastCheck = cases[3].logical.check;
  cases[3].logical.check = {
    status: "incomplete",
    configuration: "b".repeat(64),
  };
  assert.deepEqual(summarizeQuotationRun(cases, context), {
    complete: false,
    passes: false,
    configuration: null,
    configurationConflict: true,
  });
  cases[3].logical.check.configuration = undefined;
  assert.equal(summarizeQuotationRun(cases, context).complete, false);
  cases[3].logical.check = lastCheck;
  cases[3].logical.retry = cases[3].logical.format;
  assert.equal(summarizeQuotationRun(cases, context).complete, false);
  delete cases[3].logical.retry;
  assert.equal(
    summarizeQuotationRun([...cases.slice(0, 3), cases[0]], context).complete,
    false,
  );
  assert.equal(summarizeQuotationRun([], context).complete, false);
});

test("the open review cohort retains all case identities and expectations", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/formatter-oracle/review-a56e2df.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const tuples = fixture.cases.map(({ id, input, expected }) => [
    id,
    input,
    expected,
  ]);
  assert.equal(new Set(tuples.map(([id]) => id)).size, 15);
  // json-identity-contract: digest; owner: formatter oracle; reason: SHA-256 binds ordered review case, input and expectation tuples.
  const identity = createHash("sha256")
    .update(JSON.stringify(tuples))
    .digest("hex");
  assert.equal(
    identity,
    "be9591b90811b543fafd3f0c802505e87278e4d7b7b8a4664a68b131012d92e0",
  );
});
