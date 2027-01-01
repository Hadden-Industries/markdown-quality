// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents, records, paths } from "./cli-events.js";
import { fixtureGit } from "./fixture-git.js";
import { fixtureCommandTimeoutMs } from "./helpers.js";
import test from "node:test";
import { executionProfileSchemaVersion } from "../src/execution-profile.js";
import { engineIdentity } from "../src/engine-identity.js";
import assert from "node:assert/strict";
import {
  writeFileSync,
  readFileSync,
  existsSync,
  watch,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as api from "../src/quality.js";
import { consumer, moduleMockExportOption } from "./helpers.js";

test("checker and document heaps follow independent CLI ceilings", (t) => {
  const root = consumer(t, {
    "a.md": "Alpha.\n",
    "trace.mjs": `
      import childProcess from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { basename } from "node:path";
      import { getHeapStatistics } from "node:v8";
      import { isMainThread, threadId } from "node:worker_threads";
      if (isMainThread) {
        const { spawn } = childProcess;
        childProcess.spawn = function(file, args, options) {
          if (args.some(arg => arg.endsWith("execution-worker.js")))
            args = ["--import", import.meta.url, ...args];
          return spawn.call(this, file, args, options);
        };
        syncBuiltinESMExports();
      } else {
        appendFileSync(new URL("./heaps", import.meta.url),
          JSON.stringify({ program: basename(process.argv[1]), threadId,
            heap: getHeapStatistics().heap_size_limit }) + "\\n");
      }
    `,
  });
  // Total V8 heap includes runtime-dependent young space. Calibrate on this
  // executable without trusting Worker.resourceLimits to describe actual usage.
  function heap(limit) {
    const reference = spawnSync(
      process.execPath,
      [
        ...(limit === null ? [] : ["--max-old-space-size=" + limit]),
        "-p",
        'require("node:v8").getHeapStatistics().heap_size_limit',
      ],
      {
        env: { ...process.env, NODE_OPTIONS: "" },
        timeout: fixtureCommandTimeoutMs,
      },
    );
    assert.equal(reference.status, 0, String(reference.stderr));
    return Number(reference.stdout);
  }
  const trace = new URL(
    "../scripts/paired-cli-worker-trace.mjs",
    import.meta.url,
  );
  trace.searchParams.set(
    "target",
    fileURLToPath(new URL("../src/execution-worker.js", import.meta.url)),
  );
  trace.searchParams.set(
    "executable",
    fileURLToPath(new URL("../src/cli.js", import.meta.url)),
  );
  trace.searchParams.set("trace", join(root, "workers"));
  for (const [checker, document] of [
    [256, 32],
    [128, null],
    [null, 64],
  ]) {
    writeFileSync(join(root, "heaps"), "");
    writeFileSync(join(root, "workers"), "");
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(join(root, "trace.mjs")).href,
        "--import",
        trace.href,
        "src/cli.js",
        "check",
        "--root",
        root,
        "--ndjson",
        "--max-node-old-generation-mib",
        String(checker),
        "--max-worker-old-generation-mib",
        String(document),
        "a.md",
      ],
      { timeout: fixtureCommandTimeoutMs },
    );
    assert.equal(child.status, 0, child.stdout + child.stderr);
    readEvents(child);
    const observations = (file) =>
      readFileSync(join(root, file), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const heaps = observations("heaps");
    assert.deepEqual(
      heaps.map(({ program, heap }) => [program, heap]),
      [
        ["execution-worker.js", heap(checker)],
        ["document-worker.js", heap(document)],
      ],
    );
    assert.deepEqual(
      observations("workers")
        .filter(({ threadId }) => threadId !== undefined)
        .map(({ kind, threadId }) => [kind, threadId]),
      [
        ["worker-start", heaps[1].threadId],
        ["worker-finish", heaps[1].threadId],
      ],
    );
  }
});

test(
  "Windows timeout survives a failed taskkill only for a vanished PID",
  {
    skip: process.platform !== "win32",
  },
  async (t) => {
    const root = consumer(t, { "target.md": "Target.\n" });
    let child, probeError;
    t.mock.method(childProcess, "spawn", () => {
      child = new childProcess.ChildProcess();
      Object.assign(child, {
        pid: 12345,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      return child;
    });
    t.mock.method(childProcess, "execFile", (file, args, options, done) => {
      assert.match(file, /taskkill\.exe$/iu);
      done(new Error("taskkill failed"));
      setImmediate(() => child.emit("close", 1));
    });
    const probe = t.mock.method(process, "kill", (pid, signal) => {
      assert.equal(pid, child.pid);
      assert.equal(signal, 0);
      if (probeError)
        throw Object.assign(new Error("probe failed"), { code: probeError });
      return true;
    });
    syncBuiltinESMExports();
    try {
      for (probeError of ["ESRCH", undefined, "EPERM"]) {
        await assert.rejects(
          api.executeQualityRequest(
            { root, mode: "check" },
            { executionTimeoutMs: 1 },
          ),
          {
            code:
              probeError === "ESRCH" ? "EXECUTION_TIMEOUT" : "CLEANUP_FAILED",
          },
        );
      }
      assert.equal(probe.mock.callCount(), 3);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  },
);

test("schema 4 execution profiles bind the installed first-party engine", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const profile = { schemaVersion: 4, engine: { ...engineIdentity } };
  const resolved = api.readExecutionProfile({ root, profile });
  assert.equal(resolved.schemaVersion, 4);
  assert.deepEqual(resolved.engine, engineIdentity);
  assert.throws(
    () =>
      api.readExecutionProfile({
        root,
        profile: { ...profile, schemaVersion: 3 },
      }),
    { code: "UNSUPPORTED_PROFILE_VERSION" },
  );
  const stale = {
    ...profile,
    engine: { ...engineIdentity, sourceSha256: "0".repeat(64) },
  };
  assert.throws(() => api.readExecutionProfile({ root, profile: stale }), {
    code: "INVALID_PROFILE",
    message: "The execution engine differs from the installed formatter.",
  });
});

test("bounded public execution preserves logical identity and rejects report overflow", async (t) => {
  assert.equal(typeof api.executeQualityRequest, "function");
  const root = consumer(t, { "target.md": "Target.\n" });
  const request = {
    root,
    mode: "format",
    document: {
      path: "new.md",
      requestId: "r1",
      contentBase64: Buffer.from("Alpha. Beta.\n").toString("base64"),
    },
  };
  const result = await api.executeQualityRequest(request);
  assert.equal(result.exitCode, 0);
  assert.equal(result.document.requestId, "r1");
  assert.equal(
    Buffer.from(result.document.contentBase64, "base64").toString(),
    "Alpha.\nBeta.\n",
  );
  assert.deepEqual(result.writtenPaths, []);
  for (const prefix of ["", "x", "xx", "xxx"]) {
    const unicodeIdentity = prefix + "é💡".repeat(20000);
    const unicodeResult = await api.executeQualityRequest({
      ...request,
      document: { ...request.document, requestId: unicodeIdentity },
    });
    assert.equal(unicodeResult.document.requestId, unicodeIdentity);
  }
  await assert.rejects(
    api.executeQualityRequest(request, { maxOutputBytes: 100 }),
    {
      code: "REPORT_LIMIT",
    },
  );
  await assert.rejects(
    api.executeQualityRequest(request, { executionTimeoutMs: 1 }),
    {
      code: "EXECUTION_TIMEOUT",
    },
  );
  await assert.rejects(api.executeQualityRequest(request, { signal: {} }), {
    code: "INVALID_EXECUTION",
  });
  await assert.rejects(
    api.executeQualityRequest(request, { signal: AbortSignal.abort() }),
    { code: "CANCELLED" },
  );
});

test("refused logical paths keep their real error code through bounded execution", async (t) => {
  const root = consumer(t, { "target.md": "Target.\n" });
  const result = await api.executeQualityRequest({
    root,
    mode: "format",
    document: {
      path: "../outside.md",
      requestId: "r1",
      contentBase64: Buffer.from("Alpha.\n").toString("base64"),
    },
  });
  assert.equal(result.operationStatus, "failed");
  assert.equal(result.document, null);
  assert.equal(result.errors[0].code, "UNSAFE_PATH");
});

test("virtual CLI delivers only verified source", (t) => {
  const root = consumer(t);
  const output = spawnSync(
    process.execPath,
    [
      "src/cli.js",
      "format",
      "--stdin",
      "--stdin-filepath",
      "new.md",
      "--root",
      root,
    ],
    {
      input: "Alpha. Beta.\n",
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
    },
  );
  assert.equal(output.status, 0, output.stderr);
  assert.equal(output.stdout, "Alpha.\nBeta.\n");
  assert.equal(existsSync(join(root, "new.md")), false);
});

test("retired commands and incompatible stdin options fail before formatting checkout files", (t) => {
  const original = "Alpha. Beta.\n";
  const root = consumer(t, { "README.md": original });
  for (const args of [
    ["document"],
    ["check", "--stdin-request"],
    ["format", "--stdin-request", "--files-json", "[]"],
  ]) {
    const result = spawnSync(
      process.execPath,
      ["src/cli.js", ...args, "--root", root, "--ndjson"],
      { encoding: null, input: "{}", timeout: fixtureCommandTimeoutMs },
    );
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(readEvents(result).at(-1).code, "CLI_INPUT");
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), original);
  }
  for (const command of ["profile", "candidate"]) {
    const result = spawnSync(
      process.execPath,
      ["src/qualify-git-cli.js", command, "--root", root],
      { encoding: "utf8", timeout: fixtureCommandTimeoutMs },
    );
    assert.equal(result.status, 2);
  }
});

test("malformed provided logical documents cannot fall through to checkout formatting", async (t) => {
  const original = "Alpha. Beta.\n";
  const root = consumer(t, { "README.md": original });
  for (const document of [null, false, 0, "", undefined, [], {}]) {
    await assert.rejects(
      api.executeQualityRequest({ root, mode: "format", document }),
      { code: "INVALID_DOCUMENT" },
    );
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), original);
  }
  // The private transport must also refuse malformed framing if used directly.
  for (const document of [null, false, 0, ""]) {
    const worker = spawnSync(
      process.execPath,
      ["src/execution-worker.js", "8388608", "256"],
      {
        input: JSON.stringify({ root, mode: "format", document }),
        encoding: "utf8",
        timeout: fixtureCommandTimeoutMs,
      },
    );
    assert.notEqual(worker.status, 0);
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), original);
  }
});

test("accepted deadlines above the Node timer ceiling retain their full duration", async (t) => {
  const root = consumer(t, { "README.md": "Alpha.\n" });
  const report = await api.executeQualityRequest(
    { root, mode: "inspect" },
    { executionTimeoutMs: 2_147_483_648 },
  );
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.selection.files, ["README.md"]);
});

test("bounded execution rejects checkout writes before launching a killable worker", async (t) => {
  const original = "Alpha. Beta.\n";
  const root = consumer(t, { "README.md": original });
  await assert.rejects(api.executeQualityRequest({ root, mode: "format" }), {
    code: "INVALID_EXECUTION",
  });
  assert.equal(readFileSync(join(root, "README.md"), "utf8"), original);
});

test("bounded multi-document checks create no native staging files", async (t) => {
  const root = consumer(t, { "a.md": "# Alpha\n", "b.md": "# Beta\n" });
  const scratch = consumer(t);
  const environment = Object.fromEntries(
    ["TEMP", "TMP", "TMPDIR"].map((key) => [key, process.env[key]]),
  );
  t.after(() => {
    for (const [key, value] of Object.entries(environment))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  for (const key of Object.keys(environment)) process.env[key] = scratch;
  const observed = new Set();
  const watcher = watch(scratch, (_, name) => observed.add(name));
  try {
    for (const processGroup of ["owned", "inherit"]) {
      const result = await api.executeQualityRequest(
        {
          root,
          files: ["a.md", "b.md"],
          analyzerLimits: { privateDirectoryAccessTimeoutMs: 30000 },
        },
        { processGroup },
      );
      assert.equal(result.exitCode, 0, JSON.stringify(result.errors));
      assert.deepEqual(result.selection.files, ["a.md", "b.md"]);
    }
    assert.ok(
      ![...observed, ...readdirSync(scratch)].some((name) =>
        name?.startsWith("markdown-quality-native-"),
      ),
    );
  } finally {
    watcher.close();
  }
});

test("CLI admission failures remain reportable when installed metadata is unavailable", (t) => {
  const root = consumer(t);
  const script = join(root, "metadata-failure.mjs");
  const target = new URL("../src/tool-versions.js", import.meta.url).href;
  const cli = new URL("../src/cli.js", import.meta.url).href;
  writeFileSync(
    script,
    `import {mock} from 'node:test';
    const mockExports=${JSON.stringify(moduleMockExportOption)};
    mock.module(${JSON.stringify(target)}, {[mockExports]:{installedToolVersions(){throw Object.assign(new Error('Missing metadata'),{code:'TOOL_METADATA'});}}});
    const {main}=await import(${JSON.stringify(cli)});
    await main(['inspect','--root',${JSON.stringify(root)},'--unknown-option','--ndjson']);`,
  );
  const result = spawnSync(
    process.execPath,
    ["--experimental-test-module-mocks", script],
    { encoding: "buffer", timeout: fixtureCommandTimeoutMs },
  );
  assert.equal(result.status, 2, result.stderr);
  const events = readEvents(result);
  assert.equal(events.length, 1);
  assert.equal(events[0].code, "CLI_INPUT");
  assert.equal(Object.hasOwn(events[0], "engine"), false);
});

test("nested CLI invocations specify the policy root before binding tracked inventory", (t) => {
  const root = consumer(t, { "README.md": "Alpha.\n", "docs/.keep": "" });
  fixtureGit(root, "init", "--quiet");
  fixtureGit(root, "add", "--", ".");
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  for (const mode of ["check", "inspect"]) {
    const execution = spawnSync(
      process.execPath,
      [cli, mode, "--root", "..", "--ndjson"],
      {
        cwd: join(root, "docs"),
        encoding: "buffer",
        timeout: fixtureCommandTimeoutMs,
      },
    );
    assert.equal(execution.status, 0, execution.stdout + execution.stderr);
    const events = readEvents(execution);
    assert.deepEqual(paths(events, "reconciliation"), ["README.md"]);
  }
  writeFileSync(join(root, ".node-version"), process.versions.node);
  writeFileSync(join(root, ".python-version"), "3.15.0");
  writeFileSync(
    join(root, ".markdown-quality-execution.json"),
    JSON.stringify({
      schemaVersion: executionProfileSchemaVersion,
      requiredConsecutiveSamples: 1,
      executionTimeoutMs: 1,
      sampleTimeoutMs: 30000,
      maxObservedMemoryBytes: 536870912,
      maxNodeOldGenerationMiB: 256,
      maxOutputBytes: 8388608,
      maxRequestBytes: 8388608,
      maxStagedDataBytes: 134217728,
      maxStagedEntries: 100000,
      analyzerLimits: {},
      runtimes: {
        node: { file: ".node-version" },
        python: { file: ".python-version" },
      },
    }),
  );
  const bounded = spawnSync(
    process.execPath,
    [
      cli,
      "inspect",
      "--root",
      "..",
      "--execution-profile",
      ".markdown-quality-execution.json",
      "--ndjson",
    ],
    {
      cwd: join(root, "docs"),
      encoding: "buffer",
      timeout: fixtureCommandTimeoutMs,
    },
  );
  assert.equal(bounded.status, 2);
  assert.equal(readEvents(bounded).at(-1).code, "EXECUTION_TIMEOUT");
});

test("execution profile resolves only bounded trusted runtime declarations and admitted limits", (t) => {
  assert.equal(typeof api.readExecutionProfile, "function");
  const root = consumer(t, {
    ".node-version": process.versions.node,
    "runtime.json": JSON.stringify({ python: "3.15.0" }),
  });
  const profile = {
    schemaVersion: executionProfileSchemaVersion,
    requiredConsecutiveSamples: 2,
    executionTimeoutMs: 30000,
    sampleTimeoutMs: 60000,
    maxObservedMemoryBytes: 536870912,
    maxNodeOldGenerationMiB: 256,
    maxOutputBytes: 8388608,
    maxRequestBytes: 8388608,
    maxStagedDataBytes: 134217728,
    maxStagedEntries: 100000,
    analyzerLimits: {},
    runtimes: {
      node: { file: ".node-version" },
      python: { file: "runtime.json", pointer: "/python" },
    },
  };
  writeFileSync(
    join(root, ".markdown-quality-execution.json"),
    JSON.stringify(profile),
  );
  const resolved = api.readExecutionProfile({ root });
  assert.equal(resolved.runtimes.node, process.versions.node);
  assert.equal(resolved.runtimes.python, "3.15.0");
  assert.equal(resolved.schemaVersion, executionProfileSchemaVersion);
  assert.equal(resolved.analyzerLimits.maxDocumentDiagnostics, 1000);
  assert.equal(resolved.requiredConsecutiveSamples, 2);
  assert.equal(resolved.executionTimeoutMs, 30000);
  assert.equal(resolved.profileOrigin, "file");
  const inspected = spawnSync(
    process.execPath,
    ["src/cli.js", "inspect-profile", "--root", root, "--ndjson"],
    { encoding: "buffer", timeout: fixtureCommandTimeoutMs },
  );
  assert.equal(inspected.status, 0, inspected.stdout + inspected.stderr);
  const inspection = readEvents(inspected, { operation: "inspect-profile" });
  const [facts] = records(inspection, "profile-inspection");
  assert.equal(inspection[0].profile.kind, resolved.profileOrigin);
  assert.equal(
    facts.requiredConsecutiveSamples,
    String(resolved.requiredConsecutiveSamples),
  );
  assert.equal(facts.resourceLimitMode, resolved.resourceLimitMode);
  assert.deepEqual(
    Object.fromEntries(
      facts.runtimes.map(({ name, version }) => [name, version]),
    ),
    resolved.runtimes,
  );
  const limit = (name) =>
    inspection[0].limits.find((item) => item.name === name).value;
  assert.equal(limit("maxCheckTimeMs"), String(resolved.executionTimeoutMs));
  assert.equal(
    limit("maxDocumentDiagnostics"),
    String(resolved.analyzerLimits.maxDocumentDiagnostics),
  );
  assert.equal(inspection.at(-1).type, "inspection-terminal");
  assert.equal(inspection.at(-1).qualityPassed, null);
  const human = spawnSync(
    process.execPath,
    ["src/cli.js", "inspect-profile", "--root", root],
    {
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
      windowsHide: true,
    },
  );
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, "");
  assert.match(human.stderr, /3\.15\.0/u);
  const logical = spawnSync(
    process.execPath,
    [
      "src/cli.js",
      "format",
      "--stdin",
      "--stdin-filepath",
      "generated.md",
      "--root",
      root,
      "--execution-profile",
      ".markdown-quality-execution.json",
    ],
    {
      input: "Alpha. Beta.\n",
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
    },
  );
  assert.equal(logical.status, 0, logical.stdout + logical.stderr);
  assert.equal(logical.stdout, "Alpha.\nBeta.\n");
  assert.equal(existsSync(join(root, "generated.md")), false);
  profile.executionTimeoutMs = 1;
  writeFileSync(
    join(root, ".markdown-quality-execution.json"),
    JSON.stringify(profile),
  );
  const timed = spawnSync(
    process.execPath,
    [
      "src/cli.js",
      "inspect",
      ".node-version",
      "--root",
      root,
      "--execution-profile",
      ".markdown-quality-execution.json",
      "--ndjson",
    ],
    { encoding: "buffer", timeout: fixtureCommandTimeoutMs },
  );
  assert.equal(timed.status, 2);
  assert.equal(readEvents(timed).at(-1).code, "EXECUTION_TIMEOUT");
  profile.executionTimeoutMs = 30000;
  // Null now disables an individual ceiling in an ordinary profile.
  profile.analyzerLimits = { maxDocumentDiagnostics: null };
  writeFileSync(
    join(root, ".markdown-quality-execution.json"),
    JSON.stringify(profile),
  );
  assert.equal(
    api.readExecutionProfile({ root }).analyzerLimits.maxDocumentDiagnostics,
    null,
  );
  // Refuse old profile versions, removed keys and invalid ceilings.
  for (const invalid of [
    { limits: {} },
    { checkerMs: 30000 },
    { schemaVersion: 1 },
    { schemaVersion: 2 },
    { schemaVersion: 3 },
    { executionTimeoutMs: 0 },
    { executionTimeoutMs: 120000 },
    { analyzerLimits: { maxDocumentDiagnostics: 0 } },
  ]) {
    writeFileSync(
      join(root, ".markdown-quality-execution.json"),
      JSON.stringify({ ...profile, analyzerLimits: {}, ...invalid }),
    );
    assert.throws(
      () => api.readExecutionProfile({ root }),
      {
        code: /^(INVALID_PROFILE|INVALID_RESOURCE_POLICY|UNSUPPORTED_PROFILE_VERSION)$/u,
      },
      JSON.stringify(invalid),
    );
  }
  profile.analyzerLimits = {};
  profile.runtimes.node.file = "../node.txt";
  writeFileSync(
    join(root, ".markdown-quality-execution.json"),
    JSON.stringify(profile),
  );
  assert.throws(() => api.readExecutionProfile({ root }));
  assert.equal(
    readFileSync(join(root, ".node-version"), "utf8"),
    process.versions.node,
  );
});

test(
  "Linux CLI cancellation disposes its detached checker before reporting failure",
  { skip: process.platform !== "linux", timeout: fixtureCommandTimeoutMs },
  async (t) => {
    const root = consumer(t, { "README.md": "Alpha.\n" });
    const cli = spawn(
      process.execPath,
      ["src/cli.js", "check", "README.md", "--root", root, "--ndjson"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks = [];
    let stderr = "";
    cli.stdout.on("data", (chunk) => {
      chunks.push(chunk);
    });
    cli.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const closed = new Promise((resolve) =>
      cli.once("close", (code, signal) => resolve({ code, signal })),
    );
    let checker;
    t.after(() => {
      if (cli.exitCode === null) cli.kill("SIGKILL");
      if (checker && existsSync(`/proc/${checker}`)) {
        try {
          process.kill(-checker, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    });
    const end = Date.now() + 8000;
    while (!checker && Date.now() < end && cli.exitCode === null) {
      try {
        checker =
          Number(
            readFileSync(`/proc/${cli.pid}/task/${cli.pid}/children`, "utf8")
              .trim()
              .split(/\s+/u)[0],
          ) || undefined;
      } catch {}
      if (!checker) await delay(10);
    }
    assert.ok(
      checker,
      "Must observe the real detached checker before cancellation",
    );
    cli.kill("SIGTERM");
    const status = await closed;
    const stdout = Buffer.concat(chunks);
    assert.equal(status.code, 2, stderr + stdout);
    assert.equal(
      readEvents({ stdout, status: status.code, signal: status.signal }).at(-1)
        .code,
      "CANCELLED",
    );
    assert.equal(existsSync(`/proc/${checker}`), false);
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), "Alpha.\n");
  },
);
