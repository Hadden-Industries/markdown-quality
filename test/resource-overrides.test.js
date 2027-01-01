// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents } from "./cli-events.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";
import { qualifyGitMarkdown, stageCandidateData } from "../src/quality.js";
import { cliFailureControls, admitCli } from "../src/cli-admission.js";
import { applyQualificationMode } from "../src/cli-controls.js";
import {
  resolveResourcePolicy,
  resourceInvocation,
} from "../src/resource-controls.js";
import { defaultExecutionLimits } from "../src/execution-defaults.js";
import { coreQualificationFixture } from "./qualification-host.js";
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const qualifier = fileURLToPath(
  new URL("../src/qualify-git-cli.js", import.meta.url),
);
const requiredQualification = [
  "--trusted-commit-id",
  "b".repeat(64),
  "--candidate-commit-id",
  "c".repeat(40),
  "--git-executable-path",
  process.execPath,
  "--python-executable-path",
  process.execPath,
];
const qualificationArgs = [
  ...requiredQualification,
  "--trusted-root",
  "trusted",
  "--candidate-root",
  "candidate",
  "--profile",
  "policy.json",
  "--workflow-commit-id",
  "a".repeat(40),
  "--producer-commit-id",
  "a".repeat(40),
  "--core-archive-sha256",
  "a".repeat(64),
  "--output-root",
  "out",
];
const run = (bin, args, env = process.env) =>
  spawnSync(process.execPath, [bin, ...args], {
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: fixtureCommandTimeoutMs,
    maxBuffer: 24 * 1024 * 1024,
  });

function qualificationFixture(t) {
  const root = consumer(t),
    candidateRoot = join(root, "candidate"),
    trustedRoot = join(root, "trusted");
  mkdirSync(candidateRoot);
  mkdirSync(trustedRoot);
  writeFileSync(join(candidateRoot, "payload.txt"), "Candidate data.\n");
  writeFileSync(join(trustedRoot, ".node-version"), process.versions.node);
  writeFileSync(join(trustedRoot, ".python-version"), "3.15.2");
  const inputs = coreQualificationFixture(trustedRoot);
  const profile = {
    schemaVersion: 4,
    engine: inputs.trustedProducer.engine,
    ...inputs,
    requiredConsecutiveSamples: 1,
    sampleTimeoutMs: null,
    maxObservedMemoryBytes: null,
    maxStagedDataBytes: null,
    maxStagedEntries: null,
    runtimes: {
      node: { file: ".node-version" },
      python: { file: ".python-version" },
    },
  };
  const profilePath = join(trustedRoot, "profile.json");
  // One actual profile exceeds the former 64-KiB bootstrap, with valid JSON whitespace.
  writeFileSync(profilePath, JSON.stringify(profile) + " ".repeat(65537));
  return {
    root,
    candidateRoot,
    trustedRoot,
    profile: "profile.json",
    profilePath,
    producer: {
      sourceCommitId: inputs.trustedProducer.sourceCommitId,
      coreArchiveSha256: inputs.trustedProducer.coreArchiveSha256,
    },
  };
}
test("independent CLI resource controls agree with the owning resolver and reject malformed controls", () => {
  for (const args of [
    [],
    ["--no-capacity-limits", "--no-runtime-controls"],
    [
      "--max-profile-bytes",
      "null",
      "--cleanup-timeout-ms",
      "null",
      "--max-tool-output-bytes",
      "null",
    ],
    [
      "--max-profile-bytes",
      "131072",
      "--cleanup-timeout-ms",
      "9000",
      "--max-tool-output-bytes",
      "99",
    ],
  ]) {
    const invocation = admitCli(["check", ...args]).invocation,
      expected = resolveResourcePolicy([invocation]).executionLimits;
    assert.deepEqual(cliFailureControls(invocation), {
      cleanupTimeoutMs: expected.cleanupTimeoutMs,
      maxOutputBytes: expected.maxOutputBytes,
    });
    admitCli([...qualificationArgs, ...args], true);
  }
  for (const args of [
    ["--cleanup-timeout-ms", "0"],
    ["--max-tool-output-bytes", "-1"],
    ["--max-profile-bytes", "garbage"],
    ["--capacity-limits", "--no-capacity-limits"],
    ["--max-tool-output-bytes", "1", "--max-tool-output-bytes", "2"],
  ])
    assert.throws(() => admitCli(["check", ...args]).invocation);
  assert.equal(
    cliFailureControls(
      admitCli(["check", "--", "--no-capacity-limits"]).invocation,
    ).maxOutputBytes,
    8388608,
  );
  assert.throws(() => resourceInvocation({ executionLimits: { unknown: 1 } }));
  assert.throws(() => resourceInvocation({ executionLimits: null }));
});
test("trusted unlimited qualification removes only the default command deadline", () => {
  const command = (...args) => admitCli([...qualificationArgs, ...args], true);
  const defaults = command();
  assert.equal(defaults.admission.maxCheckTimeMs, 180000);
  applyQualificationMode(defaults, "unlimited");
  assert.equal(defaults.admission.maxCheckTimeMs, null);
  assert.equal(
    defaults.controlOrigins.maxCheckTimeMs,
    "unlimited:execution-profile",
  );
  for (const expected of [120000, null]) {
    const admitted = command("--max-check-time-ms", String(expected));
    applyQualificationMode(admitted, "unlimited");
    assert.equal(admitted.admission.maxCheckTimeMs, expected);
    assert.equal(admitted.controlOrigins.maxCheckTimeMs, "invocation");
    assert.equal(
      admitted.invocation.executionLimits.executionTimeoutMs,
      undefined,
    );
  }
});
test("public qualifier bootstrap admits raised and null caller ceilings but never its unread profile's own grant", async (t) => {
  const fixture = qualificationFixture(t);
  writeFileSync(join(fixture.trustedRoot, ".node-version"), "99.0.0");
  const options = {
    candidateRoot: fixture.candidateRoot,
    trustedRoot: fixture.trustedRoot,
    outputRoot: join(fixture.root, "output"),
    profile: fixture.profile,
    producer: fixture.producer,
  };
  await assert.rejects(qualifyGitMarkdown(options), { code: "PROFILE_LIMIT" });
  for (const override of [
    { executionLimits: { maxProfileBytes: 131072 } },
    { executionLimits: { maxProfileBytes: null } },
    { resourceLimitMode: "unlimited" },
  ])
    await assert.rejects(qualifyGitMarkdown({ ...options, ...override }), {
      code: "RUNTIME_MISMATCH",
    });
  const value = JSON.parse(readFileSync(fixture.profilePath));
  await assert.rejects(
    qualifyGitMarkdown(
      { ...options, executionLimits: { maxProfileBytes: null } },
      {
        analyzerLimits: false,
        profileObserved() {
          assert.fail("private callback reached through SDK");
        },
      },
    ),
    { code: "RUNTIME_MISMATCH" },
  );
  value.resourceLimitMode = "unlimited";
  writeFileSync(fixture.profilePath, JSON.stringify(value) + " ".repeat(65537));
  await assert.rejects(qualifyGitMarkdown(options), { code: "PROFILE_LIMIT" });
  assert.equal(existsSync(options.outputRoot), false);
  const args = [
    ...requiredQualification,
    "--request-id",
    "bootstrap",
    "--candidate-root",
    fixture.candidateRoot,
    "--trusted-root",
    fixture.trustedRoot,
    "--output-root",
    options.outputRoot,
    "--profile",
    fixture.profile,
    "--workflow-commit-id",
    fixture.producer.sourceCommitId,
    "--producer-commit-id",
    fixture.producer.sourceCommitId,
    "--core-archive-sha256",
    fixture.producer.coreArchiveSha256,
  ];
  function failure(child, code) {
    assert.equal(child.status, 2);
    assert.equal(child.stderr, "");
    const [record] = readEvents({
      ...child,
      stdout: Buffer.from(child.stdout),
    });
    assert.equal(record.requestId, "bootstrap");
    assert.equal(record.operation, "qualify-git");
    assert.equal(record.stage, "input");
    assert.equal(record.code, code);
  }
  failure(run(qualifier, args), "PROFILE_LIMIT");
  const overlap = [...args];
  overlap[args.indexOf("--output-root") + 1] = fixture.candidateRoot;
  failure(run(qualifier, overlap), "UNSAFE_STAGING");
  const raised = run(qualifier, [...args, "--max-profile-bytes", "null"]);
  assert.equal(raised.status, 2);
  failure(raised, "RUNTIME_MISMATCH");
  await t.test("the command deadline can exceed a sample or a checker", () => {
    const configured = {
      ...value,
      resourceLimitMode: "configured",
      executionTimeoutMs: 30000,
      sampleTimeoutMs: 60000,
    };
    writeFileSync(fixture.profilePath, JSON.stringify(configured));
    const aggregate = [...args, "--max-check-time-ms", "180000"];
    failure(run(qualifier, aggregate), "RUNTIME_MISMATCH");
    const env = {
      ...process.env,
      MARKDOWN_QUALITY_RUNTIME_CONTROLS: '{"maxCheckTimeMs":180000}',
    };
    failure(run(qualifier, args, env), "RUNTIME_MISMATCH");
    configured.executionTimeoutMs = 1;
    writeFileSync(fixture.profilePath, JSON.stringify(configured));
    failure(run(qualifier, args), "RUNTIME_MISMATCH");
  });
  await t.test(
    "a null aggregate preserves checker validation and group precedence",
    () => {
      writeFileSync(
        fixture.profilePath,
        JSON.stringify({
          ...value,
          resourceLimitMode: "configured",
          executionTimeoutMs: 60001,
          sampleTimeoutMs: 60000,
        }),
      );
      failure(
        run(qualifier, [...args, "--max-check-time-ms", "null"]),
        "INVALID_PROFILE",
      );
      const off = [...args, "--no-runtime-controls"];
      failure(run(qualifier, off), "RUNTIME_MISMATCH");
      failure(
        run(qualifier, [...off, "--max-check-time-ms", "180000"]),
        "RUNTIME_MISMATCH",
      );
      failure(
        run(qualifier, [...off, "--max-check-time-ms", "1"]),
        "EXECUTION_TIMEOUT",
      );
      const env = {
        ...process.env,
        MARKDOWN_QUALITY_RUNTIME_CONTROLS: "false",
      };
      failure(run(qualifier, args, env), "RUNTIME_MISMATCH");
      failure(
        run(qualifier, [...args, "--runtime-controls"], env),
        "INVALID_PROFILE",
      );
    },
  );
  value.requiredConsecutiveSamples = 2;
  writeFileSync(fixture.profilePath, JSON.stringify(value));
  const limited = run(qualifier, [...args, "--max-qualification-samples", "1"]);
  assert.equal(limited.status, 2);
  failure(limited, "INVALID_PROFILE");
  const wrongWorkflow = [...args];
  wrongWorkflow[args.indexOf("--workflow-commit-id") + 1] = "0".repeat(40);
  failure(run(qualifier, wrongWorkflow), "PRODUCER_IDENTITY");
  failure(
    run(qualifier, [...args, "--max-check-time-ms", "1"]),
    "EXECUTION_TIMEOUT",
  );
  const tooLong = run(qualifier, [
    ...args,
    "--max-request-id-code-points",
    "2",
  ]);
  assert.equal(tooLong.status, 2);
  assert.equal(tooLong.stdout, "");
  assert.match(tooLong.stderr, /Request identity exceeds/u);
  const env = {
    ...process.env,
    MARKDOWN_QUALITY_TRUSTED_ROOT: options.outputRoot,
    MARKDOWN_QUALITY_CANDIDATE_ROOT: fixture.candidateRoot,
    MARKDOWN_QUALITY_CANDIDATE_COMMIT_ID: "b".repeat(64),
    MARKDOWN_QUALITY_TRUSTED_COMMIT_ID: "a".repeat(40),
  };
  const mixed = args.filter(
    (_, index) =>
      ![
        0,
        1,
        2,
        3,
        args.indexOf("--candidate-root"),
        args.indexOf("--candidate-root") + 1,
      ].includes(index),
  );
  failure(
    spawnSync(process.execPath, [qualifier, ...mixed], {
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: fixtureCommandTimeoutMs,
    }),
    "RUNTIME_MISMATCH",
  );
  assert.equal(existsSync(options.outputRoot), false);
});
test("staging reapplies caller overrides and candidate settings cannot relax trusted limits", (t) => {
  const fixture = qualificationFixture(t);
  const options = {
    candidateRoot: fixture.candidateRoot,
    trustedRoot: fixture.trustedRoot,
    profile: fixture.profile,
  };
  assert.throws(
    () =>
      stageCandidateData({
        ...options,
        outputRoot: join(fixture.root, "default"),
      }),
    { code: "PROFILE_LIMIT" },
  );
  const raised = stageCandidateData({
    ...options,
    outputRoot: join(fixture.root, "raised"),
    executionLimits: {
      maxProfileBytes: null,
      maxOutputBytes: null,
      cleanupTimeoutMs: 9000,
    },
  });
  assert.equal(raised.profile.maxProfileBytes, null);
  assert.equal(raised.profile.maxOutputBytes, null);
  assert.equal(raised.profile.cleanupTimeoutMs, 9000);
  const unlimited = stageCandidateData({
    ...options,
    outputRoot: join(fixture.root, "unlimited"),
    resourceLimitMode: "unlimited",
  });
  assert.equal(unlimited.profile.maxStagedDataBytes, null);
  assert.equal(unlimited.profile.analyzerLimits.maxConfigurationBytes, null);
  const mixed = JSON.parse(readFileSync(fixture.profilePath));
  mixed.resourceLimitMode = "unlimited";
  writeFileSync(fixture.profilePath, JSON.stringify(mixed) + " ".repeat(65537));
  const explicit = stageCandidateData({
    ...options,
    outputRoot: join(fixture.root, "mixed"),
    executionLimits: { maxProfileBytes: null, maxOutputBytes: 1024 },
  });
  assert.equal(explicit.profile.resourceLimitMode, "unlimited");
  assert.equal(explicit.profile.maxOutputBytes, 1024);
  writeFileSync(
    join(fixture.candidateRoot, ".markdown-quality-execution.json"),
    JSON.stringify({ resourceLimitMode: "unlimited" }),
  );
  assert.throws(
    () =>
      stageCandidateData({
        ...options,
        outputRoot: join(fixture.root, "refused"),
        executionLimits: { maxProfileBytes: null, maxStagedDataBytes: 1 },
      }),
    { code: "STAGING_LIMIT" },
  );
  assert.equal(existsSync(join(fixture.root, "refused")), false);
});
test("early malformed-profile reporting honors output overrides before profile admission", (t) => {
  const root = consumer(t);
  const name = "x".repeat(8388609);
  writeFileSync(join(root, "bad.json"), JSON.stringify({ [name]: true }));
  const args = [
    "check",
    "--root",
    root,
    "--execution-profile",
    "bad.json",
    "--max-profile-bytes",
    "16777216",
  ];
  const bounded = run(cli, args);
  assert.equal(bounded.status, 2);
  assert.equal(bounded.stderr, "");
  for (const controls of [
    ["--max-tool-output-bytes", "null"],
    ["--no-capacity-limits", "--no-runtime-controls"],
  ]) {
    const result = run(cli, [
      ...(controls[0] === "--no-capacity-limits" ? args.slice(0, -2) : args),
      ...controls,
    ]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^INVALID_PROFILE:/u);
    assert.ok(Buffer.byteLength(result.stderr) > 8388608);
  }
});
test("both bins honor early finite and disabled cleanup budgets on a genuine blocked error pipe", async () => {
  // Use one argument generated inside the host process rather than exceeding the OS argv limit.
  for (const bin of [cli, qualifier])
    for (const budget of ["40", "null"]) {
      const result = await new Promise((resolve, reject) => {
        const source = `const {main}=await import(${JSON.stringify(new URL("file:///" + bin.replaceAll("\\", "/")).href)});await main(${bin === cli ? "['check'," : "["}'--'+'x'.repeat(1048576),'--cleanup-timeout-ms',${JSON.stringify(budget)},'--max-tool-output-bytes','null']);`;
        const child = spawn(
          process.execPath,
          ["--input-type=module", "-e", source],
          { windowsHide: true },
        );
        let bytes = 0,
          exited = false,
          release;
        const timeout = setTimeout(() => {
          child.kill();
          child.stderr.resume();
          reject(new Error("Error-delivery fixture exceeded its outer bound."));
        }, 15000);
        child.on("error", reject);
        child.stdin.end();
        child.stdout.resume();
        child.stderr.once("data", (chunk) => {
          bytes += chunk.length;
          child.stderr.pause();
          release = setTimeout(
            () => {
              if (budget === "null")
                assert.equal(
                  exited,
                  false,
                  "Null must not restore the finite package cleanup default",
                );
              child.stderr.resume();
            },
            budget === "null"
              ? defaultExecutionLimits.cleanupTimeoutMs + 100
              : 120,
          );
        });
        child.on("exit", () => {
          exited = true;
          child.stderr.resume();
        });
        child.on("close", (code) => {
          clearTimeout(timeout);
          clearTimeout(release);
          resolve({ code, bytes });
        });
      });
      assert.equal(result.code, 2);
      if (budget === "null")
        assert.ok(
          result.bytes > 0,
          "Disabled timeout must reach actual output",
        );
    }
});

function invoke(args, environment = {}, input = "") {
  return spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, ...environment },
    input,
    maxBuffer: 8 * 1024 * 1024,
    encoding: args.includes("--ndjson") ? null : "utf8",
    windowsHide: true,
    timeout: fixtureCommandTimeoutMs,
  });
}
test("CLI grouped resources preserve individual provenance and the whole deadline through transport", () => {
  const child = invoke(
    [
      "check",
      "--stdin",
      "--ndjson",
      "--capacity-limits",
      "--max-source-bytes",
      "8",
      "--max-check-time-ms",
      "30000",
    ],
    {
      MARKDOWN_QUALITY_CAPACITY_LIMITS: "false",
      MARKDOWN_QUALITY_RUNTIME_CONTROLS: "false",
      MARKDOWN_QUALITY_TRANSFORM_CONTROLS: "invalid",
    },
    "Text.\n",
  );
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const { limits } = readEvents(child)[0];
  const limit = (name) => limits.find((entry) => entry.name === name);
  assert.equal(limit("maxSourceBytes").value, "8");
  assert.equal(limit("maxTotalSourceBytes").value, "33554432");
  assert.equal(limit("maxCheckTimeMs").value, "30000");
  assert.equal(limit("maxGitTimeMs").value, null);
  assert.equal(limit("maxSourceBytes").origin, "invocation");
  assert.equal(limit("maxGitTimeMs").origin, "environment");
});
test("CLI grouped resources refuse malformed scalars and retain independent failure ceilings", () => {
  for (const bad of [
    "0",
    "01",
    "1e2",
    "+1",
    "0x2",
    "9007199254740992",
    "1.0",
    "-1",
    " ",
  ])
    assert.throws(
      () => admitCli(["check", "--max-source-bytes", bad]),
      /positive safe integer/,
    );
  for (const args of [
    ["--max-source-bytes", "0", "--max-tool-output-bytes", "1"],
    ["--max-tool-output-bytes", "1", "--max-source-bytes", "0"],
  ]) {
    const child = invoke(["check", ...args]);
    assert.equal(child.status, 2);
    assert.equal(child.stdout + child.stderr, "");
  }
  const child = invoke(["check", "--no-capacity-limits"], {
    MARKDOWN_QUALITY_CAPACITY_LIMITS: '{"maxSourceBytes":0}',
  });
  assert.equal(child.status, 2);
  assert.match(
    child.stderr,
    /CLI_INPUT: Invalid MARKDOWN_QUALITY_CAPACITY_LIMITS field/u,
  );
  assert.doesNotMatch(child.stderr, /maxSourceBytes/u);
});
test("CLI grouped resources apply transform budgets before emitting or replacing any candidate", (t) => {
  const text = "e\u0301 e\u0301.\n";
  for (const field of [
    "maximumSourceBytes",
    "maximumOutputBytes",
    "maximumNormalizationChanges",
  ]) {
    const child = invoke(
      [
        "normalize",
        "--stdin",
        "--transform-controls",
        JSON.stringify({ [field]: 1 }),
      ],
      {},
      text,
    );
    assert.equal(child.status, 2, child.stdout);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, new RegExp(field));
  }
  const root = consumer(t, { "a.md": text, "b.md": text });
  const child = invoke(
    ["normalize", "--root", root, "--write", "a.md", "b.md"],
    { MARKDOWN_QUALITY_TRANSFORM_CONTROLS: '{"maximumWritePaths":1}' },
  );
  assert.equal(child.status, 2);
  assert.match(child.stderr, /maximumWritePaths/);
  for (const path of ["a.md", "b.md"])
    assert.equal(readFileSync(join(root, path), "utf8"), text);
  const accepted = invoke(
    [
      "normalize",
      "--stdin",
      "--transform-controls",
      '{"maximumNormalizationChanges":2}',
    ],
    { MARKDOWN_QUALITY_TRANSFORM_CONTROLS: "invalid" },
    text,
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.stdout, text.normalize("NFC"));
});
test("CLI grouped resources expire during bootstrap and preserve failure reporting", (t) => {
  const child = invoke([
    "inspect-profile",
    "--root",
    consumer(t),
    "--max-check-time-ms",
    "1",
  ]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /CANCELLED|TIMEOUT/);
});

test("CLI failure delivery preserves valid ambient limits and respects consumed token boundaries", () => {
  for (const bin of [cli, qualifier]) {
    const prefix = bin === cli ? ["check"] : [];
    const consumed = run(bin, [
      ...prefix,
      "--max-profile-bytes",
      "--max-tool-output-bytes",
      "1",
    ]);
    assert.equal(consumed.status, 2);
    assert.match(consumed.stderr, /max-profile-bytes/);
    for (const args of [
      ["--no-capacity-limits", "--no-capacity-limits"],
      ["--no-capacity-limits", "--capacity-limits"],
      ["--no-capacity-limits=true"],
    ]) {
      const child = spawnSync(process.execPath, [bin, ...prefix, ...args], {
        env: {
          ...process.env,
          MARKDOWN_QUALITY_CAPACITY_LIMITS: '{"maxToolOutputBytes":1}',
        },
        encoding: "utf8",
        windowsHide: true,
        timeout: fixtureCommandTimeoutMs,
      });
      assert.equal(child.status, 2);
      assert.equal(child.stderr + child.stdout, "");
    }
  }
});
test("Structured CLI inputs respect request admission before JSON decoding", () => {
  for (const args of [
    ["check", "--stdin", "--raw", "--contract", "invalid"],
    ["format", "--stdin", "--transform-controls", "invalid"],
  ]) {
    const child = invoke([...args, "--max-request-bytes", "1"]);
    assert.equal(child.status, 2);
    assert.match(child.stderr, /maxRequestBytes/);
  }
});
test("CLI stdin honors raised document envelopes and singular transform overrides", () => {
  const text = "~~~text\n" + "x".repeat(2097152) + "\n~~~\n";
  const accepted = invoke(
    ["format", "--quiet", "--stdin", "--max-source-bytes", "8388608"],
    {},
    text,
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(
    accepted.stdout,
    "\x60\x60\x60text\n" + "x".repeat(2097152) + "\n\x60\x60\x60\n",
  );
});
test("CLI grouped resources reject retired spellings and foreign fields", () => {
  for (const args of [
    ["--max-output-bytes", "1"],
    ["--no-analyzer-limits"],
    ["--resource-limit-mode", "unlimited"],
    ["--transform-controls", "{}"],
    ["--max-records", "1"],
  ])
    assert.throws(() => admitCli(["check", ...args]));
  for (const payload of [
    "false",
    "null",
    "[]",
    '{"maximumWritePaths":0}',
    '{"maxSourceBytes":1}',
  ])
    assert.throws(() =>
      admitCli(["format", "--stdin", "--transform-controls", payload]),
    );
});
test("CLI grouped resources enforce each scalar at the existing resolver and report its origin", () => {
  const mapping = {
    maxDocumentBytes: "max-source-bytes",
    maxTotalDocumentBytes: "max-total-source-bytes",
    maxPathsPerSelectionStage: "max-paths-per-selection-stage",
    maxEnumeratedEntries: "max-enumerated-entries",
    maxConfigurationBytes: "max-policy-bytes",
    sentenceFormatterTimeoutMs: "sentence-formatter-timeout-ms",
    maxSentenceFormatterOutputBytes: "max-sentence-formatter-output-bytes",
    maxTotalDiagnostics: "max-diagnostics",
    maxDocumentDiagnostics: "max-document-diagnostics",
    maxDiagnosticJsonBytes: "max-diagnostic-json-bytes",
    maxInventoryBytes: "max-inventory-bytes",
    documentAnalysisTimeoutMs: "document-analysis-timeout-ms",
    maxWorkerOldGenerationMiB: "max-worker-old-generation-mib",
    workerStackMiB: "worker-stack-mib",
    privateDirectoryAccessTimeoutMs: "private-directory-access-timeout-ms",
    maxPrivateDirectoryCommandOutputBytes:
      "max-private-directory-command-output-bytes",
    maxPatternsPerList: "max-patterns-per-list",
    maxPatternCodePoints: "max-pattern-code-points",
    maxRuleOverrideCount: "max-rule-override-count",
    maxReadDependencyDocuments: "max-read-dependency-documents",
    maxLinkDiagnosticCodePoints: "max-link-diagnostic-code-points",
    maxPathDiagnosticCodePoints: "max-path-diagnostic-code-points",
    executionTimeoutMs: "max-check-time-ms",
    maxOutputBytes: "max-tool-output-bytes",
    maxRequestBytes: "max-request-bytes",
    maxNodeOldGenerationMiB: "max-node-old-generation-mib",
    maxProfileBytes: "max-profile-bytes",
    maxRuntimeDeclarationBytes: "max-runtime-declaration-bytes",
    maxQualificationSamples: "max-qualification-samples",
    gitTimeoutMs: "max-git-time-ms",
    maxGitInventoryOutputBytes: "max-git-output-bytes",
    maxMemoParseBytes: "max-memo-parse-bytes",
    maxMemoLayoutBytes: "max-memo-layout-bytes",
    maxMemoEntriesPerStage: "max-memo-entries-per-stage",
    cleanupTimeoutMs: "cleanup-timeout-ms",
  };
  for (const qualification of [false, true]) {
    if (qualification)
      Object.assign(mapping, {
        maxRuntimeProbeOutputBytes: "max-runtime-probe-output-bytes",
        runtimeProbeTimeoutMs: "runtime-probe-timeout-ms",
      });
    for (const [key, flag] of Object.entries(mapping)) {
      const { invocation, admission, controlOrigins } = admitCli(
        [
          ...(qualification ? qualificationArgs : ["check"]),
          "--no-capacity-limits",
          "--no-runtime-controls",
          "--" + flag,
          "29",
        ],
        qualification,
      );
      const policy = resolveResourcePolicy([invocation]);
      if (qualification && key === "executionTimeoutMs") {
        assert.equal(admission.maxCheckTimeMs, 29);
        assert.equal(controlOrigins.maxCheckTimeMs, "invocation");
        assert.equal(policy.executionLimits.executionTimeoutMs, null);
        assert.equal(policy.origins.executionTimeoutMs, "invocation");
        continue;
      }
      const analyzer = Object.hasOwn(policy.analyzerLimits, key);
      assert.equal(
        (analyzer ? policy.analyzerLimits : policy.executionLimits)[key],
        29,
        flag,
      );
      assert.equal(
        policy.origins[(analyzer ? "analyzerLimits." : "") + key],
        "invocation",
        flag,
      );
      if (qualification && key === "maxGitInventoryOutputBytes")
        assert.equal(policy.executionLimits.maxGitTreeOutputBytes, 29);
    }
  }
});

test("ordinary CLI deadline wins over a late profile error", (t) => {
  const root = consumer(t, {
    ".markdown-quality-execution.json": " ".repeat(65536 * 20) + "!",
    "a.md": "_original_\n",
  });
  for (const [budget, code] of [
    ["1", "EXECUTION_TIMEOUT"],
    ["60000", "INVALID_PROFILE"],
    ["null", "INVALID_PROFILE"],
  ]) {
    const child = invoke([
      "format",
      "--write",
      "a.md",
      "--root",
      root,
      "--ndjson",
      "--max-check-time-ms",
      budget,
      "--max-profile-bytes",
      "null",
    ]);
    assert.equal(child.status, 2, child.stdout + child.stderr);
    const [failure] = readEvents(child);
    assert.equal(failure.code, code);
    assert.equal(failure.stage, "input");
    assert.equal(failure.writtenPathCount, "0");
    assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_original_\n");
  }
});

test("ordinary CLI deadline interrupts each bootstrap file during reading", (t) => {
  const profile = ".markdown-quality-execution.json";
  const policy = ".markdown-quality.json";
  const invalid = " ".repeat(65536 * 20) + "!";
  const runtime = JSON.stringify({
    schemaVersion: 4,
    runtimes: {
      node: { file: ".node-version" },
      python: { file: ".python-version" },
    },
  });
  for (const [target, files, args] of [
    [profile, {}, []],
    [".node-version", { [profile]: runtime }, []],
    [policy, {}, []],
    ["override.json", {}, ["--config", "override.json"]],
    [policy, { "override.json": "{}" }, ["--config", "override.json"]],
  ]) {
    const root = consumer(t, {
      ...files,
      [target]: invalid,
      "a.md": "_original_\n",
    });
    expirePhysicalRead(root, target, invalid.length, 0, [
      "format",
      "--write",
      "a.md",
      ...args,
    ]);
  }
});

test("ordinary CLI deadline interrupts the first verification reread of admitted controls", (t) => {
  const profile = ".markdown-quality-execution.json";
  const policy = ".markdown-quality.json";
  const files = {
    [profile]: JSON.stringify({
      schemaVersion: 4,
      runtimes: {
        node: { file: ".node-version" },
        python: { file: ".python-version" },
      },
    }),
    ".node-version": process.versions.node,
    ".python-version": "3.12.0",
    [policy]: "{}",
    "a.md": "_original_\n",
  };
  // Filesystem policies are admitted both before dispatch and at operation
  // entry. Stdin verifies its policy before reading any input.
  for (const [target, admissions, args] of [
    [profile, 1, ["format", "--write", "a.md"]],
    [".node-version", 1, ["format", "--write", "a.md"]],
    [policy, 1, ["check", "--stdin", "--stdin-filepath", "a.md"]],
    [policy, 2, ["format", "--write", "a.md"]],
  ]) {
    const padded = files[target] + " ".repeat(65536 * 4);
    const root = consumer(t, { ...files, [target]: padded });
    expirePhysicalRead(root, target, padded.length, admissions, args);
  }
});

for (const [phase, target, admissions] of [
  ["selected document", "a.md", 0],
  ["link dependency", "b.md", 0],
  ["batch preimage", "a.md", 1],
  ["preparation preimage", "a.md", 2],
  ["rename preimage", "a.md", 3],
]) {
  test(`ordinary CLI deadline interrupts the ${phase} read`, (t) => {
    const padded = "#   Other   \n\n" + "a".repeat(65536 * 3) + "\n";
    const root = consumer(t, {
      "a.md": "[Other](b.md#other)\n",
      [target]: padded,
    });
    expirePhysicalRead(root, target, padded.length, admissions, [
      "format",
      "--write",
      "a.md",
    ]);
  });
}

function exactSource(valid) {
  const bytes = Buffer.from("#   " + "a".repeat(65531) + "\n");
  if (!valid) bytes[bytes.length - 1] = 0xff;
  return bytes;
}

for (const [limit, atEof] of [
  [65536, false],
  [65537, false],
  [65537, true],
]) {
  test(`final source read deadline precedes decoding at limit ${limit} on ${atEof ? "EOF" : "data"}`, (t) => {
    const bytes = exactSource(false);
    const root = consumer(t, { "a.md": bytes });
    expirePhysicalRead(
      root,
      "a.md",
      bytes.length,
      0,
      ["format", "--write", "a.md", "--max-source-bytes", String(limit)],
      atEof,
    );
  });
}

test("final source read within the deadline preserves decode and write outcomes", (t) => {
  for (const valid of [false, true]) {
    const bytes = exactSource(valid);
    const root = consumer(t, { "a.md": bytes });
    const child = invoke([
      "format",
      "--write",
      "a.md",
      "--root",
      root,
      "--ndjson",
      "--max-source-bytes",
      "65536",
      "--max-check-time-ms",
      "60000",
    ]);
    assert.equal(child.status, valid ? 0 : 2, child.stdout + child.stderr);
    const terminal = readEvents(child).at(-1);
    assert.equal(terminal.writtenPathCount, valid ? "1" : "0");
    if (!valid) assert.equal(terminal.code, "INVALID_UTF8");
    assert.deepEqual(
      readFileSync(join(root, "a.md")),
      valid ? Buffer.from("# " + "a".repeat(65531) + "\n") : bytes,
    );
  }
});

function expirePhysicalRead(
  root,
  target,
  size,
  admissions,
  args,
  atEof = false,
) {
  const original = readFileSync(join(root, "a.md"));
  // Only the padded fixture has this size. Count admitted bytes so short
  // reads cannot advance the clock before the selected pass.
  const entrypoint = join(root, "expire-during-read.mjs");
  writeFileSync(
    entrypoint,
    `
      import fs from "node:fs";
      import {syncBuiltinESMExports} from "node:module";
      import {mock} from "node:test";
      import {main} from ${JSON.stringify(new URL("../src/cli.js", import.meta.url).href)};
      let reads = 0, admitted = 0;
      mock.method(performance, "now", () => reads ? 60001 : 0);
      const read = fs.readSync;
      mock.method(fs, "readSync", (fd, ...args) => {
        const n = read(fd, ...args);
        if ((n === 0) === ${atEof} && fs.fstatSync(fd).size === ${size}) {
          if (admitted < ${size * admissions}) admitted += n;
          else reads++;
        }
        return n;
      });
      syncBuiltinESMExports();
      await main(process.argv.slice(2));
      process.stderr.write(String(reads));
    `,
  );
  const child = spawnSync(
    process.execPath,
    [
      entrypoint,
      ...args,
      "--root",
      root,
      "--ndjson",
      "--max-check-time-ms",
      "60000",
      "--max-profile-bytes",
      "null",
      "--max-runtime-declaration-bytes",
      "null",
      "--max-policy-bytes",
      "null",
    ],
    { windowsHide: true, timeout: fixtureCommandTimeoutMs },
  );
  assert.equal(child.status, 2, child.stdout + child.stderr);
  assert.equal(child.stderr.toString(), "1", target);
  const events = readEvents(child);
  if (target.endsWith(".md")) assert.equal(events.at(-1).type, "write-failure");
  else assert.equal(events.length, 1);
  assert.equal(
    events.at(-1).code,
    args.includes("--stdin") ? "CANCELLED" : "EXECUTION_TIMEOUT",
  );
  assert.equal(events.at(-1).writtenPathCount, "0");
  assert.deepEqual(readFileSync(join(root, "a.md")), original);
}

test("writer rejects an expired deadline after analysis and reports the cause before publication", (t) => {
  const original = "_original_\n";
  const root = consumer(t, { "a.md": original });
  const source = `
 import {mock} from "node:test";
 import {Worker} from "node:worker_threads";
 import {main} from ${JSON.stringify(new URL("../src/cli.js", import.meta.url).href)};
 let elapsed=0;
 mock.method(performance,"now",()=>elapsed);
 const terminate=Worker.prototype.terminate;
 mock.method(Worker.prototype,"terminate",function(){elapsed=30001;return terminate.call(this);});
 await main(["format","--write","--ndjson","a.md","--root",${JSON.stringify(root)},"--max-check-time-ms","30000"]);
 `;
  const entrypoint = join(root, "expire-after-analysis.mjs");
  writeFileSync(entrypoint, source);
  const child = spawnSync(process.execPath, [entrypoint], {
    encoding: "buffer",
    timeout: fixtureCommandTimeoutMs,
    windowsHide: true,
  });
  assert.equal(child.status, 2, child.stdout + child.stderr);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  assert.ok(child.stdout.length > 0, child.stderr.toString());
  assert.equal(readEvents(child).at(-1).code, "EXECUTION_TIMEOUT");
});
test("duplicate scalar controls cannot erase a valid failure ceiling", () => {
  for (const bad of ["null", "0"]) {
    const child = invoke([
      "check",
      "--max-tool-output-bytes",
      bad,
      "--max-tool-output-bytes",
      "1",
    ]);
    assert.equal(child.status, 2);
    assert.equal(child.stderr + child.stdout, "");
  }
});
test("trusted staging applies analyzer limits to original policy bytes before canonicalization", async (t) => {
  const { stageTrustedCandidate } = await import("../src/candidate-staging.js");
  const fixture = qualificationFixture(t);
  const policy = join(fixture.trustedRoot, "policy.json");
  const options = {
    trustedRoot: fixture.trustedRoot,
    candidateRoot: fixture.candidateRoot,
    profile: fixture.profile,
    config: "policy.json",
    executionLimits: { maxProfileBytes: null },
  };
  const stage = (maxConfigurationBytes) =>
    stageTrustedCandidate(
      {
        ...options,
        outputRoot: join(fixture.root, String(maxConfigurationBytes)),
      },
      { maxConfigurationBytes },
    );
  writeFileSync(policy, "{}");
  assert.throws(() => stage(2), /snapshot exceeds/u);
  const overrides = {
    "markdown/no-empty-images": "error",
    "markdown/no-empty-links": "error",
  };
  for (const [field, entries] of [
    ["maxRuleOverrideCount", { lint: overrides }],
    ["maxPatternsPerList", { include: ["a", "b"] }],
    ["maxPatternCodePoints", { exclude: ["ab"] }],
  ]) {
    writeFileSync(policy, JSON.stringify(entries));
    const outputRoot = join(fixture.root, field);
    assert.throws(
      () => stageTrustedCandidate({ ...options, outputRoot }, { [field]: 1 }),
      { code: "CONFIG_LIMIT" },
    );
    assert.equal(existsSync(outputRoot), false);
  }
  // An authored override equal to its default still occupies one slot.
  const { runQualityRequest } = await import("../src/execution.js");
  writeFileSync(
    policy,
    JSON.stringify({ lint: { "markdown/no-empty-links": "error" } }),
  );
  const root = join(fixture.root, "exact");
  const analyzerLimits = { maxRuleOverrideCount: 1 };
  const { staging, trustedPolicy } = stageTrustedCandidate(
    { ...options, outputRoot: root },
    analyzerLimits,
  );
  const request = {
    mode: "check",
    root,
    config: staging.configPath,
    analyzerLimits,
  };
  const ordinary = await runQualityRequest(request, {});
  assert.equal(ordinary.errors[0].code, "CONFIG_LIMIT");
  const exact = await runQualityRequest(request, {}, { trustedPolicy });
  assert.equal(exact.exitCode, 0, JSON.stringify(exact.errors));
  const snapshot = join(root, staging.configPath);
  writeFileSync(snapshot, readFileSync(snapshot, "utf8") + " ");
  const changed = await runQualityRequest(request, {}, { trustedPolicy });
  assert.equal(changed.errors[0].code, "CONFIG_CHANGED");
  writeFileSync(policy, "{}" + " ".repeat(65536));
  assert.throws(() => stage(65536), { code: "CONFIG_LIMIT" });
  writeFileSync(policy, "{}" + " ".repeat(262144));
  for (const limit of [262146, null])
    assert.equal(
      stage(limit).staging.profile.analyzerLimits.maxConfigurationBytes,
      limit,
    );
});
