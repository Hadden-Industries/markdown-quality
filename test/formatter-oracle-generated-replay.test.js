// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { resolve, toNamespacedPath } from "node:path";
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
  observeGeneratedCase,
  replayGeneratedCorpus,
  replayGeneratedWitness,
} from "../scripts/formatter-oracle/generated-corpus.mjs";
import { processLogicalDocument } from "../src/quality.js";
import { loadConfiguration } from "../src/configuration.js";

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
const commandCases = [
  [
    "generate-pilot.mjs",
    ["witness", String(witness.seed)],
    ["witness", "invalid"],
  ],
  [
    "generated-case.mjs",
    ["test/fixtures/formatter-oracle/generated-interactions.json"],
    [],
  ],
];
const childEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(key),
  ),
);
const dataUrl = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

test("native path aliases and an unavailable product CLI cannot suppress either oracle", () => {
  const loader = dataUrl(`export function load(url, context, next) {
    if (url.endsWith("/src/cli-admission.js")) throw new Error("Unrelated CLI unavailable");
    return next(url, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  for (const [file, valid, invalid] of commandCases) {
    const absolute = resolve(root, "scripts/formatter-oracle", file);
    for (const path of new Set([absolute, toNamespacedPath(absolute)])) {
      for (const [args, status] of [
        [valid, 0],
        [invalid, 2],
      ]) {
        const result = spawnSync(
          process.execPath,
          ["--import", register, path, ...args],
          {
            cwd: root,
            env: childEnvironment,
            encoding: "utf8",
            timeout: 15_000,
          },
        );
        assert.ifError(result.error);
        assert.equal(result.status, status, result.stdout + result.stderr);
        assert.equal(result.stdout.trim().split("\n").length, 1);
        const report = JSON.parse(result.stdout);
        if (status === 2) assert.equal(report.complete, false);
        else if (file === "generate-pilot.mjs")
          assert.deepEqual(report, witness);
        else assert.equal(report.complete, true);
      }
    }
  }
});

test(
  "a closed stdout reader prevents either CLI from reporting success",
  { timeout: 15_000 },
  async () => {
    for (const [file, args] of commandCases) {
      const child = spawn(
        process.execPath,
        ["scripts/formatter-oracle/" + file, ...args],
        {
          cwd: root,
          env: childEnvironment,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const closed = once(child, "close");
      child.stdout.destroy();
      assert.deepEqual(await closed, [2, null], file);
    }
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
    const report = JSON.parse(replay.stdout);
    assert.equal(report.complete, true);
    assert.equal(report.cases, cases);
    assert.equal(report.competing, competing);
    const fixture = readFixture(name);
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
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      register,
      "-e",
      `
    Promise.all(${JSON.stringify(["generate-pilot.mjs", "generated-case.mjs"].map(moduleUrl))}.map(url => import(url))).then(() => console.log("imported"));
  `,
    ],
    { cwd: root, env: childEnvironment, encoding: "utf8", timeout: 15_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.trim(), "imported");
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
  const report = JSON.parse(result.stdout);
  assert.equal(report.complete, true);
  assert.deepEqual(report.witness.original.failures, ["target"]);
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
    label + " witness preserves the mandatory public finding and refused bytes",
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
        assert.equal(observations[pass].exitCode, 1);
        assert.equal(
          observations[pass].operationStatus,
          mode === "format" ? "refused" : "completed",
        );
        if (mode === "format") {
          const altered = structuredClone(report);
          const proposal = Buffer.from(target.replace("  ", " "));
          assert.notEqual(proposal.length, Buffer.byteLength(target));
          Object.assign(altered.documentResults[0].candidate, {
            outputSha256: createHash("sha256").update(proposal).digest("hex"),
            outputBytes: proposal.length,
            changed: true,
          });
          mutated[pass] = projectLogicalObservation(altered, expected);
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
