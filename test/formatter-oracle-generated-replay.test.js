// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  gradePublicObservation,
  oracleLogicalPath,
  oracleRequestId,
  oracleRunContext,
  projectLogicalObservation,
} from "../scripts/formatter-oracle-contract.mjs";
import {
  generatedDiagnostic,
  generatedFaults,
  hasCompetingEndpoints,
  observeGeneratedCase,
  renderGeneratedCase,
  replayGeneratedCorpus,
  replayGeneratedWitness,
} from "../scripts/formatter-oracle/generated-corpus.mjs";
import { expectedOracleDiagnostic } from "../scripts/formatter-oracle/diagnostic.mjs";
import { parse } from "../src/analysis.js";
import { processLogicalDocument } from "../src/quality.js";
import { loadConfiguration } from "../src/configuration.js";
import {
  assertClosedOraclePipe,
  assertOraclePaths,
  readOracleCommandResult,
} from "./formatter-oracle-cli-support.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const readFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL("./fixtures/formatter-oracle/" + name, import.meta.url),
      "utf8",
    ),
  );
const legacy = readFixture("generated-pilot.json");
const current = readFixture("generated-interactions.json");
const { witness } = current;
const childEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(key),
  ),
);
const dataUrl = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

const replayCommand = {
  root,
  env: childEnvironment,
  file: "generated-case.mjs",
  valid: ["test/fixtures/formatter-oracle/generated-interactions.json"],
  invalid: [],
};

function assertReplayOutcome(report, fixture, expectedExit) {
  const { training, challenge } = fixture;
  const models = [...training.models, ...challenge.models].map((stored) =>
    Array.isArray(stored)
      ? { amount: stored[0], expression: stored[1], frame: stored[2] }
      : stored,
  );
  const approved = new Map(
    models.map((model) => {
      const document = renderGeneratedCase(model);
      return [
        document.input,
        { document, competing: model.competing === true },
      ];
    }),
  );
  const faultTypes = new Set([
    "formula-endpoint",
    "amount-contained",
    "missing-finding",
    "diagnostic-list",
    "target",
    "convergence",
    "candidate-overlap",
  ]);
  let observedCompetition = models.filter(
    (model) => model.competing === true,
  ).length;
  assert.equal(report.complete, true);
  assert.equal(report.cases, training.models.length + challenge.models.length);
  assert.deepEqual(report.cohortDigests, [training.sha256, challenge.sha256]);
  assert(Array.isArray(report.failures));
  for (const { failures, competing, ...document } of report.failures) {
    const expected = approved.get(document.input);
    assert(expected, "Unknown or repeated failed case");
    approved.delete(document.input);
    assert.deepEqual(document, expected.document);
    assert(
      Array.isArray(failures) &&
        failures.length > 0 &&
        failures.every((fault) => faultTypes.has(fault)),
    );
    assert.equal(typeof competing, "boolean");
    assert.equal(
      failures.includes("candidate-overlap"),
      competing !== expected.competing,
    );
    observedCompetition += Number(competing) - Number(expected.competing);
  }
  assert.equal(
    report.competing,
    observedCompetition,
    "Unexpected competition count",
  );
  assert.equal(
    Object.hasOwn(report.witness, "original"),
    Object.hasOwn(fixture.witness, "original"),
  );
  const reduced = fixture.witness;
  const witnesses = [[report.witness, reduced]];
  if (reduced.original)
    witnesses.push([report.witness.original, reduced.original]);
  for (const [result, { document }] of witnesses) {
    assert.equal(
      typeof result.observation?.output,
      "string",
      "Missing first witness output",
    );
    assert.equal(
      typeof result.observation?.repeat,
      "string",
      "Missing repeated witness output",
    );
    assert.deepEqual(
      result.failures,
      generatedFaults(document, result.observation),
    );
    assert.deepEqual(result.injected, [reduced.injectedFault]);
    const [start, end] = document.expression;
    assert.deepEqual(result.injectedSpans, [[start, end - 1]]);
  }
  const adverse =
    report.failures.length > 0 ||
    witnesses.some(([result]) => result.failures.length > 0);
  assert.equal(
    Number(adverse),
    expectedExit,
    "Replay evidence and reported exit disagree",
  );
}

test("the offline CLI works through native paths without the product CLI", () => {
  for (const report of assertOraclePaths(replayCommand))
    assertReplayOutcome(report, current, 0);
});

test("the parent denies absent, repeated, malformed and exit-inconsistent output", () => {
  const valid = '{"complete":true}\n';
  for (const stdout of [
    "",
    valid + valid,
    valid + "\n",
    valid.trimEnd(),
    "{malformed}\n",
    '{"complete":false}\n',
  ])
    assert.throws(() =>
      readOracleCommandResult({ status: 0, stdout, stderr: "" }, 0),
    );
  assert.throws(() =>
    readOracleCommandResult({ status: 1, stdout: valid, stderr: "" }, 0),
  );
  const result = spawnSync(
    process.execPath,
    ["scripts/formatter-oracle/" + replayCommand.file, ...replayCommand.valid],
    { cwd: root, env: childEnvironment, encoding: "utf8", timeout: 15_000 },
  );
  const report = readOracleCommandResult(result, 0);
  assertReplayOutcome(report, current, 0);
  assert.throws(() => assertReplayOutcome({ complete: true }, current, 0));
  assert.throws(() => assertReplayOutcome(report, legacy, 0));
  assert.throws(() =>
    assertReplayOutcome({ ...report, competing: 0 }, current, 0),
  );
  const forged = structuredClone(report);
  forged.witness.original.failures = ["target"];
  assert.throws(() => assertReplayOutcome(forged, current, 0));
  assert.throws(
    () =>
      assertReplayOutcome(
        { ...report, failures: [{ failures: [null] }] },
        current,
        1,
      ),
    /Unknown or repeated failed case/u,
  );
});

test(
  "an offline replay cannot report success through a closed stdout pipe",
  { timeout: 15_000 },
  async () => {
    await assertClosedOraclePipe({
      ...replayCommand,
      args: replayCommand.valid,
    });
  },
);

test("both promoted corpora replay in a process with the supplier blocked", () => {
  const loader = dataUrl(`export function resolve(specifier, context, next) {
    if (specifier === "fast-check") throw new Error("fast-check disabled");
    return next(specifier, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  const run = (script, ...args) =>
    spawnSync(
      process.execPath,
      ["--import", register, "scripts/formatter-oracle/" + script, ...args],
      {
        cwd: root,
        env: childEnvironment,
        encoding: "utf8",
        timeout: 15_000,
      },
    );
  const blocked = run("generate-pilot.mjs", "training", String(witness.seed));
  assert.ifError(blocked.error);
  assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
  assert.deepEqual(JSON.parse(blocked.stdout), {
    complete: false,
    error: "fast-check disabled",
  });
  for (const [name, cases, competing, span] of [
    ["generated-pilot.json", 155, 0, [22, 44]],
    ["generated-interactions.json", 135, 45, [27, 41]],
  ]) {
    const replay = run(
      "generated-case.mjs",
      "test/fixtures/formatter-oracle/" + name,
    );
    assert.ifError(replay.error);
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    const report = readOracleCommandResult(replay, 0);
    assert.equal(report.complete, true);
    assert.equal(report.cases, cases);
    assert.equal(report.competing, competing);
    const fixture = readFixture(name);
    assertReplayOutcome(report, fixture, 0);
    assert.deepEqual(report.cohortDigests, [
      fixture.training.sha256,
      fixture.challenge.sha256,
    ]);
    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.witness.failures, []);
    assert.deepEqual(report.witness.observation.spans, [span]);
    assert.deepEqual(report.witness.injected, ["formula-endpoint"]);
    assert.deepEqual(report.witness.injectedSpans, [[span[0], span[1] - 1]]);
    if (fixture.witness.original) {
      const { document } = fixture.witness.original;
      const [start, end] = document.expression;
      const { original } = report.witness;
      assert.deepEqual(original.observation.spans, [[start, end]]);
      assert.equal(original.observation.output, document.target);
      assert.equal(original.observation.repeat, document.target);
      assert.deepEqual(original.observation.diagnostics, [
        generatedDiagnostic(document),
      ]);
      assert.deepEqual(original.failures, []);
      assert.deepEqual(original.injected, ["formula-endpoint"]);
      assert.deepEqual(original.injectedSpans, [[start, end - 1]]);
    }
  }
});

test("the offline CLI reports an unavailable layout module as incomplete", () => {
  const subject = new URL("../src/sentence-layout.js", import.meta.url).href;
  const loader = dataUrl(`export function load(url, context, next) {
    if (url === ${JSON.stringify(subject)}) throw new Error("Layout engine unavailable");
    return next(url, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      register,
      "scripts/formatter-oracle/generated-case.mjs",
      "test/fixtures/formatter-oracle/generated-interactions.json",
    ],
    { cwd: root, env: childEnvironment, encoding: "utf8", timeout: 15_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    complete: false,
    error: "Layout engine unavailable",
  });
});

test("the offline CLI delivers a structured incomplete result after a non-Error throw", () => {
  const subject = new URL("../src/sentence-layout.js", import.meta.url).href;
  for (const [expression, cause] of [
    ["null", { type: "null", value: null }],
    ['"unavailable"', { type: "string", value: "unavailable" }],
  ]) {
    const source = `export * from ${JSON.stringify(subject + "?unmodified")};
      export function formatSentences() { throw ${expression}; }`;
    const loader = dataUrl(`export function load(url, context, next) {
      if (url === ${JSON.stringify(subject)})
        return {format: "module", source: ${JSON.stringify(source)}, shortCircuit: true};
      return next(url, context);
    }`);
    const register = dataUrl(
      `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
    );
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        register,
        "scripts/formatter-oracle/generated-case.mjs",
        "test/fixtures/formatter-oracle/generated-interactions.json",
      ],
      { cwd: root, env: childEnvironment, encoding: "utf8", timeout: 15_000 },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      complete: false,
      error: "Generator or replay failed",
      cause,
    });
  }
});

test("the CLI modules import without running either implementation", () => {
  const moduleUrl = (name) =>
    new URL("../scripts/formatter-oracle/" + name, import.meta.url).href;
  const absent = ["pilot-generation.mjs", "generated-corpus.mjs"].map(
    moduleUrl,
  );
  const loader = dataUrl(`export function load(url, context, next) {
    if (${JSON.stringify(absent)}.includes(url)) throw new Error("Operational module loaded");
    return next(url, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  for (const name of ["generate-pilot.mjs", "generated-case.mjs"]) {
    const url = moduleUrl(name);
    const argumentsToTry =
      typeof import.meta.main === "boolean" ? [[], [fileURLToPath(url)]] : [[]];
    for (const args of argumentsToTry) {
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          register,
          "-e",
          `import(${JSON.stringify(url)}).then(() => console.log("imported"));`,
          ...args,
        ],
        { cwd: root, env: childEnvironment, encoding: "utf8", timeout: 15_000 },
      );
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout.trim(), "imported");
    }
  }
});

test("a finished replay with a lost approved literal reports an adverse status", () => {
  const subject = new URL("../src/sentence-layout.js", import.meta.url).href;
  const original = JSON.stringify(subject + "?unmodified");
  const source = `
    export * from ${original};
    import { formatSentences as format } from ${original};
    export function formatSentences(input, tree, options) {
      if (input === ${JSON.stringify(witness.original.document.input)}) return input.replace("  ", " ");
      return format(input, tree, options);
    }
  `;
  const loader = dataUrl(`export function load(url, context, next) {
    if (url === ${JSON.stringify(subject)})
      return {format: "module", source: ${JSON.stringify(source)}, shortCircuit: true};
    return next(url, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      register,
      "scripts/formatter-oracle/generated-case.mjs",
      "test/fixtures/formatter-oracle/generated-interactions.json",
    ],
    { cwd: root, env: childEnvironment, encoding: "utf8", timeout: 15_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const report = readOracleCommandResult(result, 1);
  assertReplayOutcome(report, current, 1);
  assert.equal(report.complete, true);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(report.witness.failures, []);
  assert.deepEqual(report.witness.original.failures, ["target"]);
  const expected = witness.original.document.target.replace("  ", " ");
  assert.equal(report.witness.original.observation.output, expected);
  assert.equal(report.witness.original.observation.repeat, expected);
  const absent = structuredClone(report);
  delete absent.witness.original.observation.output;
  assert.throws(
    () => assertReplayOutcome(absent, current, 1),
    /Missing first witness output/u,
  );
  const repeatAbsent = structuredClone(report);
  delete repeatAbsent.witness.original.observation.repeat;
  assert.throws(
    () => assertReplayOutcome(repeatAbsent, current, 1),
    /Missing repeated witness output/u,
  );
});

test("offline admission rejects substituted corpus and witness provenance", () => {
  const missing = structuredClone(current);
  missing.training.models.pop();
  assert.throws(() => replayGeneratedCorpus(missing), /corpus identity/u);
  assert.throws(
    () => replayGeneratedCorpus({ ...current, witness: legacy.witness }),
    /corpus identity/u,
  );
  const { seed, ...noSeed } = witness;
  assert.equal(seed, current.training.seed);
  assert.throws(() => replayGeneratedWitness(noSeed), /witness identity/u);
  const changed = structuredClone(witness);
  changed.model.amount = "";
  changed.document.amount[1] = changed.document.amount[0];
  assert.throws(() => replayGeneratedWitness(changed), /witness identity/u);
});

test("recovered GFM label and decoded text have no authored oracle spans", () => {
  for (const input of [
    "[person@example.test]",
    "See foo&#64;example.com and $x$.\n",
  ]) {
    const children = parse(input).children[0].children;
    assert(children.some((node) => node.type === "link" && !node.position));
    assert(children.some((node) => node.type === "text" && !node.position));
    assert.deepEqual(observeGeneratedCase({ input }), {
      spans: [],
      diagnostics: [],
      output: input,
      repeat: input,
    });
  }
});

test("a recovered GFM label preserves both positioned siblings and their candidate competition", () => {
  const prefix = "$a$ **[person@example.test]** Price: ";
  const amount = "$5/h";
  const before = prefix + amount + ". Use x=";
  const expression = "$a  +  b$";
  const input = before + expression + ".\n";
  const output = prefix + amount + ".\nUse x=" + expression + ".\n";
  const document = {
    input,
    expression: [before.length, before.length + expression.length],
    amount: [prefix.length, prefix.length + amount.length],
  };
  assert.equal(hasCompetingEndpoints(document), true);
  assert.deepEqual(observeGeneratedCase(document), {
    spans: [[0, 3], document.expression],
    diagnostics: [expectedOracleDiagnostic("fused", 1, "sentence")],
    output,
    repeat: output,
  });
});

test("a correct mandatory finding does not excuse a duplicate or an unexpected finding", () => {
  const { document } = witness;
  const observed = observeGeneratedCase(document);
  assert.deepEqual(generatedFaults(document, observed), []);
  const expected = generatedDiagnostic(document);
  for (const finding of [expected, { ...expected, line: 1 }]) {
    assert.deepEqual(
      generatedFaults(document, {
        ...observed,
        diagnostics: [...observed.diagnostics, finding],
      }),
      ["diagnostic-list"],
    );
  }
  assert.deepEqual(
    generatedFaults(document, { ...observed, diagnostics: [] }),
    ["missing-finding", "diagnostic-list"],
  );
  for (const changed of [
    { column: 2 },
    { message: "Wrong" },
    { severity: "warning" },
    { severity: "error" },
    { source: "formatter" },
  ]) {
    assert.deepEqual(
      generatedFaults(document, {
        ...observed,
        diagnostics: [{ ...expected, ...changed }],
      }),
      ["diagnostic-list"],
    );
  }
});

for (const [label, { document }] of [
  ["legacy", legacy.witness],
  ["original adjacent", witness.original],
  ["minimized adjacent", witness],
])
  test(
    label +
      " witness preserves the mandatory public finding and authored bytes",
    async () => {
      const {
        input,
        target,
        mandatory: { line },
      } = document;
      const item = {
        id: "generated-witness:" + label.replace(" ", "-"),
        input,
        target,
        line,
      };
      const path = oracleLogicalPath;
      const context = oracleRunContext(loadConfiguration({ root }));
      const observations = {};
      const mutated = {};
      for (const [pass, mode] of [
        ["check", "check"],
        ["format", "format"],
        ["repeat", "format"],
        ["recheck", "check"],
      ]) {
        const requestId = oracleRequestId(item, pass);
        const report = await processLogicalDocument({
          root,
          path,
          mode,
          requestId,
          content: Buffer.from(input),
        });
        const expected = { ...context, path, input, mode, requestId };
        observations[pass] = projectLogicalObservation(report, expected);
        assert.equal(observations[pass].exitCode, 0);
        assert.equal(observations[pass].operationStatus, "completed");
        assert.equal(observations[pass].output, input);
        assert.deepEqual(observations[pass].diagnostics, [
          generatedDiagnostic(document, path),
        ]);
        if (mode === "format") {
          const altered = structuredClone(report);
          const proposal = Buffer.from(target.replace("  ", " "));
          assert.notEqual(proposal.length, Buffer.byteLength(target));
          Object.assign(altered.documentResults[0].candidate, {
            outputSha256: createHash("sha256").update(proposal).digest("hex"),
            outputBytes: proposal.length,
            changed: true,
          });
          const rejected = projectLogicalObservation(altered, expected);
          assert.equal(rejected.status, "incomplete");
          assert.deepEqual(rejected.issues, ["sdk-result"]);
          // Independently test the grader against tampering after projection.
          mutated[pass] = {
            ...observations[pass],
            documentResults: altered.documentResults,
          };
        }
      }
      assert.deepEqual(gradePublicObservation(item, observations, context), {
        complete: true,
        failures: [],
        knownRepeatInput: true,
      });
      for (const pass of ["format", "repeat"])
        assert.deepEqual(
          gradePublicObservation(
            item,
            { ...observations, [pass]: mutated[pass] },
            context,
          ),
          {
            complete: true,
            failures: [pass + "-proposal"],
            knownRepeatInput: true,
          },
        );
    },
  );
