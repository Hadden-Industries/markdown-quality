// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { consumer } from "./helpers.js";

test("performance qualifier enforces frozen evidence and candidate gates under optimized Python", () => {
  const result = spawnSync(
    "python",
    [
      "-B",
      "-O",
      fileURLToPath(new URL("./performance-qualification.py", import.meta.url)),
    ],
    { encoding: "utf8", timeout: 30000, windowsHide: true },
  );
  assert.equal(
    result.status,
    0,
    [result.error, result.signal, result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n"),
  );
});

test("paired policies, data-only fixtures and Ubuntu provenance pass offline checks", () => {
  for (const file of [
    new URL("./paired-performance-gate.py", import.meta.url),
    new URL("./performance-corpus-snapshot.py", import.meta.url),
    new URL("./paired-performance-admission.py", import.meta.url),
  ]) {
    const result = spawnSync("python", ["-B", fileURLToPath(file)], {
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});

const config = ".markdown-quality-trusted-inputs/policy.json";
const owner = fileURLToPath(new URL("../package.json", import.meta.url));
const version = JSON.parse(readFileSync(owner)).version;
const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const driver = fileURLToPath(
  new URL("../scripts/performance-check.mjs", import.meta.url),
);

test("corpus driver rejects a different installed SDK before imports or validation", (t) => {
  const root = consumer(t);
  const name = "@hadden-industries/markdown-quality";
  const cli = join(root, "fixture.mjs");
  const packageRoot = join(root, "node_modules", name);
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name, version: "5.0.0" }),
  );
  writeFileSync(cli, "export {};");
  writeFileSync(
    join(packageRoot, "index.mjs"),
    "process.stdout.write('wrong SDK reached'); export const validateQualityResult=()=>{}; export const runQuality=()=>({exitCode:0});",
  );
  const input = join(root, "report.json");
  writeFileSync(input, "{}");
  for (const [actualName, version, expected] of [
    [name, "4.0.1", /4\.0\.1.*retired/u],
    [name, "5.0.0", /does not belong to the intended CLI package/u],
    ["wrong-sdk", "5.0.0", /does not belong to the intended CLI package/u],
  ]) {
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: actualName, version, exports: "./index.mjs" }),
    );
    for (const args of [
      [root, "{}"],
      ["--validate-result", input],
    ]) {
      const observed = spawnSync(
        process.execPath,
        [driver, cli, ...args, config, "", root, "5.0.0"],
        {
          encoding: "utf8",
          timeout: 5000,
          windowsHide: true,
        },
      );
      assert.equal(observed.stdout, "", observed.stderr);
      assert.equal(observed.status, 1, observed.stderr);
      assert.match(observed.stderr, expected);
    }
  }
  rmSync(join(packageRoot, "package.json"));
  writeFileSync(
    join(packageRoot, "index.js"),
    "process.stdout.write('manifestless SDK reached');",
  );
  for (const args of [
    [root, "{}"],
    ["--validate-result", input],
  ]) {
    const observed = spawnSync(
      process.execPath,
      [driver, cli, ...args, config, "", root, "5.0.0"],
      {
        encoding: "utf8",
        timeout: 5000,
        windowsHide: true,
      },
    );
    assert.equal(observed.stdout, "", observed.stderr);
    assert.equal(observed.status, 1, observed.stderr);
    assert.match(observed.stderr, /No package manifest owns/u);
  }
});

test("generated driver selects the admitted SDK and rejects a different linked CLI owner", (t) => {
  const root = consumer(t);
  const name = "@hadden-industries/markdown-quality";
  const metadata = {
    name,
    version: "5.0.0",
    type: "module",
    exports: "./sdk.mjs",
  };
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  writeFileSync(
    join(root, "sdk.mjs"),
    "export const runQuality=()=>({exitCode:0,result:'same-package SDK'});",
  );
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "package.json"), JSON.stringify(metadata));
  writeFileSync(join(root, "src", "cli.js"), "export {};");
  const nested = join(root, "src");
  writeFileSync(
    join(nested, "sdk.mjs"),
    "process.stdout.write('linked SDK reached'); export const runQuality=()=>({exitCode:0});",
  );
  const link = join(root, "linked-cli");
  symlinkSync(nested, link, process.platform === "win32" ? "junction" : "dir");
  const corpus = (cli) =>
    spawnSync(
      process.execPath,
      [driver, cli, root, "{}", config, "", root, metadata.version],
      { encoding: "utf8", timeout: 5000, windowsHide: true },
    );
  const legitimate = corpus(join(root, "sdk.mjs"));
  assert.equal(legitimate.status, 0, legitimate.stderr);
  assert.equal(JSON.parse(legitimate.stdout).result, "same-package SDK");
  const linked = corpus(join(link, "cli.js"));
  assert.equal(linked.stdout, "", linked.stderr);
  assert.equal(linked.status, 1, linked.stderr);
  assert.match(linked.stderr, /Resolved CLI does not belong/u);
});

test("generated check keeps the ordinary refusal separate from the canonical override", (t) => {
  // A temporary data root may be inside a checkout. Any Git probe here fails.
  const parent = consumer(t, {
    ".git": "invalid gitfile\n",
    "data/docs/a.md": ("x".repeat(121) + "\n\n").repeat(1001).trimEnd() + "\n",
    ["data/" + config]: JSON.stringify({
      schemaVersion: 4,
      preset: "authored-gfm@2",
      include: ["docs/**/*.md"],
    }),
  });
  const root = join(parent, "data");
  const ordinary = spawnSync(
    process.execPath,
    [driver, cliPath, root, "{}", config, "", join(owner, ".."), version],
    { encoding: "utf8", timeout: 30000, windowsHide: true },
  );
  assert.equal(ordinary.status, 2, ordinary.stderr);
  const refusal = JSON.parse(ordinary.stdout);
  assert.equal(refusal.errors[0].code, "DIAGNOSTIC_LIMIT");
  assert.equal(
    refusal.configuration.analyzerLimits.maxDocumentDiagnostics,
    1000,
  );
  const prefix = join(consumer(t), "check");
  const observed = spawnSync(
    "python",
    [
      "-B",
      fileURLToPath(
        new URL("../scripts/qualify-performance.py", import.meta.url),
      ),
      "--observe-correctness",
      process.execPath,
      cliPath,
      root,
      prefix,
      config,
      join(owner, ".."),
      version,
      "large-document",
    ],
    {
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
      detached: process.platform === "linux",
    },
  );
  assert.equal(observed.status, 0, observed.stderr);
  const result = JSON.parse(readFileSync(prefix + ".stdout.json"));
  assert.equal(result.diagnostics.length, 1001);
  assert.deepEqual(result.errors, []);
  assert.equal(
    result.configuration.analyzerLimits.maxDocumentDiagnostics,
    null,
  );
  assert.equal(result.configuration.analyzerLimits.maxTotalDiagnostics, 10000);
  const report = JSON.parse(observed.stdout);
  assert.equal(report.diagnosticCount, 1001);
  assert.equal(report.activeDescendants, 0);
  assert.ok(!Object.hasOwn(report, "elapsedMs"));
  assert.ok(!Object.hasOwn(report, "peakTreeBytes"));
  for (const [modify, reason] of [
    ...["icu", "unicode"].map((key) => [
      (copy) => {
        const value = copy.runtime[key];
        copy.runtime[key] = value
          ? value.replace(/^./u, (first) => (first === "0" ? "1" : "0"))
          : "0";
      },
      /Generated runtime/u,
    ]),
    [
      (copy) => {
        copy.defaultConfigurationSha256 = "0".repeat(64);
      },
      /defaultConfigurationSha256/u,
    ],
    [
      (copy) => {
        copy.policyResolverInputsSha256 = "0".repeat(64);
      },
      /policyResolverInputsSha256/u,
    ],
    [
      (copy) => {
        copy.resourcePolicy.executionLimits.maxOutputBytes = null;
      },
      /resource policy/u,
    ],
    [
      (copy) => {
        copy.policy.markdownRules["markdown/no-empty-links"] = "warn";
      },
      /effective configuration/u,
    ],
  ]) {
    const copy = structuredClone(result);
    modify(copy);
    const changed = prefix + ".changed.json";
    writeFileSync(changed, JSON.stringify(copy));
    const validation = spawnSync(
      process.execPath,
      [
        driver,
        cliPath,
        "--validate-result",
        changed,
        config,
        "",
        join(owner, ".."),
        version,
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(validation.status, 1, validation.stderr);
    assert.match(validation.stderr, reason);
  }
});

test("maintainer observer measures owned processes and retains genuine findings without modifying inputs", (t) => {
  const root = consumer(t, {
    "a.md": ("x".repeat(121) + "\n\n").repeat(1001).trimEnd() + "\n",
    "b.md": "#   Heading\n\nBeta.\n",
  });
  mkdirSync(join(root, ".markdown-quality-trusted-inputs"));
  writeFileSync(
    join(root, config),
    JSON.stringify({
      schemaVersion: 4,
      preset: "authored-gfm@2",
      include: ["*.md"],
    }),
  );
  const output = mkdtempSync(join(tmpdir(), "markdown-quality-observer-test-"));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const prefix = join(output, "sample");
  const result = spawnSync(
    "python",
    [
      fileURLToPath(
        new URL("../scripts/qualify-performance.py", import.meta.url),
      ),
      "--observe",
      process.execPath,
      cliPath,
      root,
      prefix,
      config,
      join(owner, ".."),
      version,
      "large-document",
    ],
    {
      timeout: 30000,
      encoding: "utf8",
      windowsHide: true,
      // The Linux observer owns a distinct process group, including native children.
      detached: process.platform === "linux",
    },
  );
  if (process.platform === "linux" && result.pid > 0) {
    try {
      process.kill(-result.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(!result.stdout.includes("\r"), "Observer status must use LF bytes");
  const resourceBytes = readFileSync(prefix + ".resources.json");
  assert.ok(
    !resourceBytes.includes(13),
    "Generated resource evidence must use LF",
  );
  assert.equal(resourceBytes.at(-1), 10);
  const report = JSON.parse(result.stdout);
  assert.equal(report.exitCode, 1);
  assert.equal(report.activeDescendants, 0);
  assert.equal(report.selected, 2);
  assert.ok(report.peakTreeBytes > 0);
  assert.ok(report.elapsedMs > 0);
  assert.ok(report.userCpuMsIncludingDriver > 0);
  assert.ok(report.workerCount > 0);
  assert.deepEqual(report.errors, []);
  const resultBytes = readFileSync(prefix + ".stdout.json");
  const workers = readFileSync(prefix + ".workers.json");
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(report.resultSha256, sha256(resultBytes));
  assert.equal(report.resultBytes, resultBytes.length);
  assert.equal(report.workerCountSha256, sha256(workers));
  assert.deepEqual(JSON.parse(workers), { workers: report.workerCount });
  assert.equal(result.stdout, resourceBytes.toString("utf8"));
  assert.equal(resultBytes.at(-1), 10);
  assert.ok(!resultBytes.includes(13));
  const quality = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(resultBytes),
  );
  assert.equal(report.diagnosticCount, quality.diagnostics.length);
  assert.deepEqual(report.diagnosticsByRule, {
    "quality/long-prose-line": 1001,
    layout: 1,
  });
  assert.equal(
    quality.configuration.analyzerLimits.maxDocumentDiagnostics,
    null,
  );
  assert.equal(
    quality.configuration.analyzerLimits.documentAnalysisTimeoutMs,
    30000,
  );
  assert.equal(quality.configuration.analyzerLimits.maxTotalDiagnostics, 10000);
  assert.equal(
    quality.diagnostics.filter((d) => d.severity === "info").length,
    1001,
  );
  assert.deepEqual(
    quality.diagnostics
      .filter((d) => d.severity !== "info")
      .map(({ path, rule }) => [path, rule]),
    [["b.md", "layout"]],
  );
  assert.equal(
    readFileSync(join(root, "b.md"), "utf8"),
    "#   Heading\n\nBeta.\n",
  );
  assert.equal(quality.operationStatus, "completed");
  assert.equal(quality.qualityStatus, "findings");
  assert.equal(quality.qualityBasis, "input");
  assert.equal(quality.engine.backend, "first-party");
  assert.match(quality.engine.sourceSha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(report.engine, quality.engine);
  assert.equal(report.resultSchemaVersion, quality.schemaVersion);
  assert.equal(
    report.effectiveConfigurationSha256,
    quality.effectiveConfigurationSha256,
  );

  const invalid = join(output, "invalid.json");
  delete quality.engine;
  writeFileSync(invalid, JSON.stringify(quality));
  const validation = spawnSync(
    process.execPath,
    [
      driver,
      cliPath,
      "--validate-result",
      invalid,
      config,
      "",
      join(owner, ".."),
      version,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(validation.status, 1, validation.stdout + validation.stderr);
  assert.match(validation.stderr, /does not match the installed schema/i);
});

test(
  "interrupted Linux observers dispose the package driver and its detached descendants",
  { skip: process.platform !== "linux", timeout: 15000 },
  async (t) => {
    const root = consumer(t);
    const pids = join(root, "pids.json");
    const cli = join(root, "src", "cli.js");
    mkdirSync(join(root, "src"));
    writeFileSync(cli, "export {};\n");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "@hadden-industries/markdown-quality",
        version: "5.0.0",
        type: "module",
        exports: "./src/quality.js",
      }),
    );
    writeFileSync(
      join(root, "src", "quality.js"),
      `import {spawn} from 'node:child_process';
       import {renameSync,writeFileSync} from 'node:fs';
       const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});
       writeFileSync(${JSON.stringify(pids + ".tmp")},JSON.stringify([process.pid,child.pid]));
       renameSync(${JSON.stringify(pids + ".tmp")},${JSON.stringify(pids)});
       export async function runQuality(){await new Promise(()=>{});}`,
    );
    const observer = spawn(
      "python",
      [
        fileURLToPath(
          new URL("../scripts/qualify-performance.py", import.meta.url),
        ),
        "--observe",
        process.execPath,
        cli,
        root,
        join(root, "interrupted"),
        config,
        root,
        "5.0.0",
        "large-document",
      ],
      { detached: true, stdio: "ignore" },
    );
    const exited = once(observer, "exit", {
      signal: AbortSignal.timeout(10000),
    });
    try {
      const deadline = Date.now() + 5000;
      while (!existsSync(pids) && Date.now() < deadline) await delay(20);
      assert.ok(
        existsSync(pids),
        "The package driver and grandchild must start.",
      );
      const children = JSON.parse(readFileSync(pids, "utf8"));
      assert.equal(children.length, 2);
      assert.ok(children.every((pid) => Number.isInteger(pid) && pid > 0));
      observer.kill("SIGTERM");
      const [code, signal] = await exited;
      assert.equal(code, null);
      assert.equal(signal, "SIGKILL");
      for (const pid of children) {
        let live = true;
        const stoppedBy = Date.now() + 2000;
        while (live && Date.now() < stoppedBy) {
          try {
            // Zombies await the host's reaper but execute no further work.
            const state = readFileSync(`/proc/${pid}/stat`, "utf8")
              .split(") ")
              .at(-1)[0];
            live = !["Z", "X"].includes(state);
          } catch (error) {
            if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
            live = false;
          }
          if (live) await delay(20);
        }
        assert.ok(!live, `Child ${pid} remains live.`);
      }
    } finally {
      try {
        process.kill(-observer.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      await exited.catch(() => {});
    }
  },
);
