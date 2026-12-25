// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fromMarkdown } from "mdast-util-from-markdown";
import { __version as loadedSupplierVersion } from "fast-check";
import {
  generatePilot,
  reduceEndpointWitness,
} from "../scripts/formatter-oracle/pilot-generation.mjs";
import {
  generatedIdentity,
  hasCompetingEndpoints,
  renderGeneratedCase,
  replayGeneratedWitness,
} from "../scripts/formatter-oracle/generated-corpus.mjs";
import {
  assertClosedOraclePipe,
  assertOraclePaths,
  readOracleCommandResult,
} from "./formatter-oracle-cli-support.js";

const { supplierVersion, training, challenge, witness } = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/formatter-oracle/generated-interactions.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const root = fileURLToPath(new URL("../", import.meta.url));
const cleanEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(key),
  ),
);
const dataUrl = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

function runGenerator(nodeArgs, mode, ...args) {
  const result = spawnSync(
    process.execPath,
    [...nodeArgs, "scripts/formatter-oracle/generate-pilot.mjs", mode, ...args],
    { cwd: root, env: cleanEnvironment, encoding: "utf8", timeout: 15_000 },
  );
  assert.ifError(result.error);
  return result;
}
function assertCampaignFiles(provenance) {
  assert.equal(
    provenance.sourceScope,
    "filesystem-snapshot-before-import-and-after-generation",
  );
  for (const [field, path] of [
    ["generatorSha256", "../scripts/formatter-oracle/pilot-generation.mjs"],
    ["rendererSha256", "../scripts/formatter-oracle/generated-corpus.mjs"],
    ["diagnosticsSha256", "../scripts/formatter-oracle/diagnostic.mjs"],
    ["termsSha256", "./dollar-grammar-cases.js"],
    ["lockSha256", "../package-lock.json"],
  ]) {
    assert.equal(
      provenance[field],
      createHash("sha256")
        .update(readFileSync(new URL(path, import.meta.url)))
        .digest("hex"),
    );
  }
}

function assertReportedWitness(report, path = "") {
  const { provenance, witness: measured } = report;
  assert.deepEqual(measured, witness);
  assert.deepEqual(replayGeneratedWitness(measured).failures, []);
  assertCampaignFiles(provenance);
  assert.equal(provenance.mode, "witness");
  assert.equal(provenance.seed, witness.seed);
  assert.equal(provenance.supplierVersion, supplierVersion);
  assert.equal(provenance.witnessSha256, generatedIdentity(witness));
  assert.equal(provenance.parameters.path, "");
  assert.equal(provenance.parameters.endOnFailure, false);
  if (path)
    assert.deepEqual(provenance.replayParameters, {
      ...provenance.parameters,
      path,
      endOnFailure: true,
    });
  else assert.equal(provenance.replayParameters, undefined);
}

const generationCommand = {
  root,
  env: cleanEnvironment,
  file: "generate-pilot.mjs",
  valid: ["witness", String(witness.seed)],
  invalid: ["witness", "invalid"],
};

test("the generator works through native paths without the product CLI", () => {
  for (const report of assertOraclePaths(generationCommand))
    assertReportedWitness(report);
});

test(
  "the generator cannot report success through a closed stdout pipe",
  { timeout: 15_000 },
  async () => {
    await assertClosedOraclePipe({
      ...generationCommand,
      args: generationCommand.valid,
    });
  },
);

const amounts = ["$10/month", "$.50/day", "$10k/year"];
const trainingFamilies = ["sine", "ratio", "limit", "conditional", "addition"];
const challengeFamilies = ["radical-balance", "bar-relation"];

test("fixed seeds preserve distinct derivations and the promoted cohort", async () => {
  assert.equal(supplierVersion, "5.0.0");
  assert.equal(loadedSupplierVersion, supplierVersion);
  assert.equal(training.seed, 0x5e17c0de);
  assert.equal(challenge.seed, training.seed + 2);
  assert.equal(witness.seed, training.seed);
  const a = await generatePilot(training.seed);
  assert.deepEqual(await generatePilot(training.seed), a);
  assert.notDeepEqual(
    (await generatePilot(training.seed + 1)).models,
    a.models,
  );
  assert.equal(Object.hasOwn(a, "provenance"), false);
  const b = await generatePilot(challenge.seed, { challenge: true });
  const seenInputs = new Set();
  const trainedEquations = new Set(
    training.models.map(({ expression }) => expression),
  );
  assert(
    challenge.models.every(
      ({ expression }) => !trainedEquations.has(expression),
    ),
  );
  for (const [run, promoted, families] of [
    [a, training, trainingFamilies],
    [b, challenge, challengeFamilies],
  ]) {
    assert.equal(run.sampled, 80);
    assert.deepEqual(run.filled, promoted.filled);
    assert.deepEqual(
      run.models.map(({ model }) => model),
      promoted.models,
    );
    assert.equal(generatedIdentity(run.models), promoted.sha256);
    const required = families.flatMap((f) =>
      amounts.flatMap((a) =>
        ["isolated", "adjacent"].map((c) => [f, a, c].join("/")),
      ),
    );
    assert.deepEqual(run.required, required);
    assert.deepEqual(promoted.required, required);
    const covered = new Set();
    const competing = new Set();
    for (const { document, model } of run.models) {
      assert(!seenInputs.has(document.input), "Duplicate rendered source");
      seenInputs.add(document.input);
      const context = model.separator.includes("\n") ? "isolated" : "adjacent";
      const { children } = fromMarkdown(document.input);
      assert.deepEqual(
        children.map(({ type }) => type),
        ["paragraph", "paragraph"],
      );
      assert.equal(children[1].position.start.line, document.mandatory.line);
      assert(document.expression[1] <= children[0].position.end.offset);
      const cell = [model.family, model.amount, context].join("/");
      covered.add(cell);
      if (hasCompetingEndpoints(document)) competing.add(cell);
      assert.equal(
        hasCompetingEndpoints(document),
        model.competing,
        document.input,
      );
    }
    assert.deepEqual([...covered].sort(), required.toSorted());
    const possibleCompetition = required.filter(
      (cell) =>
        cell.endsWith("/adjacent") &&
        !/^(?:addition|conditional)\//u.test(cell),
    );
    assert.deepEqual([...competing].sort(), possibleCompetition.toSorted());
  }
});

test("endpoint reduction keeps an actual overlap, seed and canonical replay path", async () => {
  const reduced = await reduceEndpointWitness(witness.seed);
  assert.deepEqual(reduced, witness);
  assert(reduced.shrinks > 0);
  assert.deepEqual(
    await reduceEndpointWitness(witness.seed, witness.path),
    witness,
  );
  for (const attempted of ["1.5", "0::", "80", "0:00", "90000000", "0"]) {
    await assert.rejects(
      reduceEndpointWitness(witness.seed, attempted),
      /bounded (?:canonical campaign indices|seed campaign)/u,
    );
  }
  assert.notDeepEqual(reduced.original.model, witness.model);
  assert.equal(reduced.original.model.family, witness.model.family);
  for (const row of [reduced.original, reduced]) {
    assert.deepEqual(renderGeneratedCase(row.model), row.document);
    assert(hasCompetingEndpoints(row.document));
  }
});

test("editing a generated model cannot affect any other cohort or witness", async () => {
  const first = await generatePilot(training.seed);
  const expected = structuredClone(first);
  first.models[1].model.frame[0] = "Different ";
  assert.deepEqual(first.models.slice(2), expected.models.slice(2));
  assert.deepEqual(await generatePilot(training.seed), expected);
  assert.deepEqual(await reduceEndpointWitness(witness.seed), witness);
  const noShrink = await reduceEndpointWitness(159);
  assert.equal(noShrink.shrinks, 0);
  const original = structuredClone(noShrink.original);
  noShrink.model.frame[0] = "Different ";
  assert.deepEqual(noShrink.original, original);
});

test("the generator CLI admits the recorded replay and rejects invalid arguments", () => {
  const parsed = runGenerator(
    [],
    "witness",
    String(witness.seed),
    witness.path,
  );
  assert.equal(parsed.status, 0, parsed.stderr);
  assertReportedWitness(readOracleCommandResult(parsed, 0), witness.path);
  for (const bad of [
    runGenerator([], "witness", "invalid"),
    runGenerator([], "witness", String(witness.seed), "80"),
  ]) {
    assert.equal(bad.status, 2, bad.stderr);
    assert.equal(readOracleCommandResult(bad, 2).complete, false);
  }
});

test("frozen campaigns ignore caller fast-check parameters and plugins", () => {
  const preload = dataUrl(`
    import { configureGlobal, ignoreEqualValues, installGlobalPlugin } from ${JSON.stringify(import.meta.resolve("fast-check"))};
    configureGlobal({
      endOnFailure: true, path: "59", numRuns: 1,
      randomType() { throw new Error("Unapproved random generator"); },
      examples: ["Unapproved example"], plugins: [ignoreEqualValues()],
    });
    installGlobalPlugin(ignoreEqualValues());
  `);
  const flags = ["--import", preload];
  for (const [mode, cohort] of [
    ["training", training],
    ["challenge", challenge],
  ]) {
    const result = runGenerator(flags, mode, String(cohort.seed));
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const report = readOracleCommandResult(result, 0);
    assert.equal(report.sampled, cohort.sampled);
    assert.equal(generatedIdentity(report.models), cohort.sha256);
    const provenance = report.provenance;
    assert.equal(provenance.seed, cohort.seed);
    assert.equal(provenance.mode, mode);
    assert.equal(provenance.supplierVersion, supplierVersion);
    assert.equal(provenance.orderedCohortSha256, cohort.sha256);
    assert.deepEqual(provenance.parameters, {
      path: "",
      numRuns: cohort.sampled,
      verbose: 0,
      maxSkipsPerRun: 100,
      examples: [],
      endOnFailure: false,
      noDefaultPlugins: true,
      noGlobalPlugins: true,
      randomType: "supplier-default",
    });
    assertCampaignFiles(provenance);
  }
  const result = runGenerator(
    flags,
    "witness",
    String(witness.seed),
    witness.path,
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assertReportedWitness(readOracleCommandResult(result, 0), witness.path);
});

test("the fresh campaign CLI refuses a changed on-disk recipe during generation", () => {
  const subject = new URL(
    "../scripts/formatter-oracle/diagnostic.mjs",
    import.meta.url,
  ).href;
  const preload = dataUrl(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const original = fs.readFileSync;
    let sightings = 0;
    fs.readFileSync = (file, ...options) => {
      const bytes = original(file, ...options);
      if (file?.href === ${JSON.stringify(subject)} && ++sightings >= 2)
        return Buffer.concat([bytes, Buffer.from("\\n// Changed recipe")]);
      return bytes;
    };
    syncBuiltinESMExports();
  `);
  const result = runGenerator(
    ["--import", preload],
    "training",
    String(training.seed),
  );
  assert.equal(result.status, 2, result.stdout.slice(0, 1000) + result.stderr);
  const report = readOracleCommandResult(result, 2);
  assert.equal(report.complete, false);
  assert.match(
    report.error,
    /Campaign source or lock changed during generation/u,
  );
});

test("the diagnostic fingerprint follows the resolved renderer's directory", () => {
  const renderer = new URL(
    "../scripts/formatter-oracle/generated-corpus.mjs",
    import.meta.url,
  );
  const linked = new URL("./linked-recipe/generated-corpus.mjs", renderer);
  const diagnostic = new URL("./diagnostic.mjs", linked);
  const alternative = "Independently identified diagnostic helper";
  const preload = dataUrl(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const resolve = fs.realpathSync.native;
    const read = fs.readFileSync;
    fs.realpathSync.native = (path, ...options) => path === ${JSON.stringify(fileURLToPath(renderer))}
      ? ${JSON.stringify(fileURLToPath(linked))}
      : resolve(path, ...options);
    fs.readFileSync = (file, ...options) => {
      if (file?.href === ${JSON.stringify(linked.href)})
        return read(new URL(${JSON.stringify(renderer.href)}), ...options);
      if (file?.href === ${JSON.stringify(diagnostic.href)})
        return Buffer.from(${JSON.stringify(alternative)});
      return read(file, ...options);
    };
    syncBuiltinESMExports();
  `);
  const result = runGenerator(
    ["--import", preload],
    "witness",
    String(witness.seed),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = readOracleCommandResult(result, 0);
  assert.deepEqual(report.witness, witness);
  assert.equal(
    report.provenance.diagnosticsSha256,
    createHash("sha256").update(alternative).digest("hex"),
  );
});

test("the witness reports the first unrelated error during reduction or replay", () => {
  const original = new URL(
    "../scripts/formatter-oracle/generated-corpus.mjs",
    import.meta.url,
  );
  const actual = JSON.stringify(original.href + "?unmodified");
  const start =
    "document.input === " + JSON.stringify(witness.original.document.input);
  const end = "document.input === " + JSON.stringify(witness.document.input);
  for (const [failure, cause] of [
    [`if (${start}) throw null;`, { type: "null", value: null }],
    [`if (${start}) throw undefined;`, { type: "undefined" }],
    [
      `if (${start}) throw Object.assign(new Error("first"), { message: 10n });`,
      { type: "Error", message: "10" },
    ],
    [
      `if (${start}) throw Object.defineProperty(new Error("first"), "message", { get() { throw new Error("unreadable"); } });`,
      null,
    ],
    [
      `if (${end}) throw new Error("final failure");`,
      { type: "Error", message: "final failure" },
    ],
    [
      `if (${start}) throw new Error("first failure"); if (${end}) throw new Error("final failure");`,
      { type: "Error", message: "first failure" },
    ],
    [
      `if (${end} && ++visits > 1) throw new Error("replay failure");`,
      { type: "Error", message: "replay failure" },
    ],
    [`if (${start}) return [];`, { type: "AssertionError" }],
  ]) {
    const alternate = `
      export * from ${actual};
      import { generatedFaults as score } from ${actual};
      let visits = 0;
      export function generatedFaults(document, observation) {
        ${failure}
        return score(document, observation);
      }
    `;
    const loader = dataUrl(`export function load(url, context, next) {
      if (url === ${JSON.stringify(original.href)})
        return {format: "module", source: ${JSON.stringify(alternate)}, shortCircuit: true};
      return next(url, context);
    }`);
    const register = dataUrl(
      `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
    );
    const result = runGenerator(
      ["--import", register],
      "witness",
      String(witness.seed),
      witness.path,
    );
    assert.equal(result.status, 2, result.stdout + result.stderr);
    const report = readOracleCommandResult(result, 2);
    assert.equal(report.complete, false);
    if (cause === null) {
      assert.deepEqual(report, {
        complete: false,
        error: "Generator or replay failed",
      });
      continue;
    }
    assert.equal(
      report.error,
      "Endpoint campaign failed for an unrelated reason",
    );
    if (cause.type === "AssertionError") {
      assert.equal(report.cause.type, cause.type);
      assert.match(report.cause.message, /formula-endpoint/u);
    } else assert.deepEqual(report.cause, cause);
  }
});
