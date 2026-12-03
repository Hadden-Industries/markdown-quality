// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { digest, metadata } from "../src/contracts.js";
import { pythonProbeArgs, repositoryPython } from "./python-target.js";
import { observeCommand } from "./ci-observation.js";
import { npmCommand } from "./commands.js";
import { testFiles } from "./verification-suites.js";
import { resolveQualificationMatrix } from "./node-matrix.js";
import { releaseQualificationDirectory } from "./release-coordinates.js";
const root = fileURLToPath(new URL("../", import.meta.url));
if (
  process.argv.length > 3 ||
  (process.argv[2] &&
    !["--product", "--runtime", "--source", "--qualification"].includes(
      process.argv[2],
    ))
)
  throw new Error(
    "Use check:full, check:product, check:runtime, check:source or check:qualification.",
  );
const productOnly = process.argv[2] === "--product";
const qualificationOnly = process.argv[2] === "--qualification";
function checkSourceQuality() {
  if (
    digest(readFileSync(new URL("../LICENSE", import.meta.url))) !==
    "8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef"
  )
    throw new Error("Original AGPL-3.0-only license bytes changed.");
  node(["scripts/project-package-version.js", "--check"]);
  node(["scripts/project-node-support.js", "--check"]);
  node(["scripts/check-workflows.js"]);
  node(["scripts/check-architecture.js"]);
  npmCommand(["run", "format:code:check"], {
    cwd: root,
    stdio: "inherit",
    timeout: 600_000,
  });
  if (!productOnly) {
    npmCommand(["run", "lint:json:identity"], {
      cwd: root,
      stdio: "inherit",
      timeout: 600_000,
    });
  }
}
// The source stage needs only the locked Node toolchain. Qualification retains
// its Python admission and every native/producer check.
if (process.argv[2] === "--source") {
  checkSourceQuality();
  process.exit(0);
}
const python = repositoryPython(root);
// Reject an unsupported interpreter before launching any verification checks.
const pythonRuntime = spawnSync(python, pythonProbeArgs(), {
  cwd: root,
  stdio: "inherit",
  timeout: 30_000,
  windowsHide: true,
});
if (pythonRuntime.error || pythonRuntime.status !== 0)
  process.exit(pythonRuntime.status ?? 2);
// Existing product subprocesses inherit the same explicitly selected environment.
process.env.VIRTUAL_ENV = dirname(dirname(python));
process.env.PATH = dirname(python) + delimiter + process.env.PATH;
function node(args, env = process.env) {
  const started = performance.now();
  const timeout = args[0] === "--test" ? 1_800_000 : 600_000;
  const observed =
    args[0] === "--check"
      ? () => {}
      : observeCommand(
          args[0] === "--test" ? "Node test suite" : args.slice(0, 2).join(" "),
          // Historical baseline for comparing future instrumented observations.
          600_000,
          timeout,
        );
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    stdio: "inherit",
    timeout,
    windowsHide: true,
  });
  observed(result);
  if (result.error || result.status !== 0) {
    console.error(
      "Verification command failed: " +
        JSON.stringify({
          command:
            args[0] === "--test"
              ? "Node test suite"
              : args.slice(0, 2).join(" "),
          elapsedMs: Math.round(performance.now() - started),
          status: result.status,
          signal: result.signal,
          error: result.error?.code ?? null,
        }),
    );
    process.exit(result.status ?? 2);
  }
}
async function checkFormatter() {
  const tool = JSON.parse(
    readFileSync(
      new URL("../assets/tool-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  if (tool.schemaVersion !== 3 || tool.engine?.backend !== "wasm")
    throw new Error("Unrecognized formatter manifest version.");
  const { resolveSnapperTool } = await import("../src/snapper-tool.js");
  const { verifySnapperAssets } = await import("../src/snapper-assets.js");
  resolveSnapperTool();
  verifySnapperAssets();
  node([
    "test/snapper-wasm-bindings.mjs",
    "assets/wasm/snapper.js",
    "assets/wasm/snapper_bg.wasm",
  ]);
}
if (process.argv[2] === "--runtime") {
  await checkFormatter();
  node([
    "--test",
    "--test-reporter=./scripts/test-outcomes.js",
    ...testFiles(true),
  ]);
  process.exit(0);
}
if (!qualificationOnly) checkSourceQuality();
await checkFormatter();
node([
  "src/cli.js",
  "check",
  "--reconcile-inventory",
  "git",
  "--diagnostic-display-level",
  "warning",
]);
const nativeEvidence = spawnSync(python, ["test/native-evidence.py"], {
  cwd: root,
  stdio: "inherit",
  timeout: 30_000,
  windowsHide: true,
});
if (nativeEvidence.error || nativeEvidence.status !== 0)
  process.exit(nativeEvidence.status ?? 2);
const wasmProducerEvidence = spawnSync(
  python,
  ["-B", "test/snapper-wasm-producer.py"],
  {
    cwd: root,
    stdio: "inherit",
    timeout: 30_000,
    windowsHide: true,
  },
);
if (wasmProducerEvidence.error || wasmProducerEvidence.status !== 0)
  process.exit(wasmProducerEvidence.status ?? 2);
const packageEvidence = spawnSync(python, ["test/package-archive.py"], {
  cwd: root,
  stdio: "inherit",
  timeout: 30000,
  windowsHide: true,
});
if (packageEvidence.error || packageEvidence.status !== 0)
  process.exit(packageEvidence.status ?? 2);
const textEvidence = spawnSync(python, ["-B", "test/text-output.py"], {
  cwd: root,
  stdio: "inherit",
  timeout: 30000,
  windowsHide: true,
});
if (textEvidence.error || textEvidence.status !== 0)
  process.exit(textEvidence.status ?? 2);
for (const folder of ["src", "scripts", "test"])
  for (const path of readdirSync(
    new URL("../" + folder + "/", import.meta.url),
  ))
    if (/\.(?:js|mjs|cjs)$/u.test(path)) node(["--check", folder + "/" + path]);
const tests = [
  "--test",
  "--test-reporter=./scripts/test-outcomes.js",
  ...testFiles(),
];
const frozen = process.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES;
const consumer = process.env.MARKDOWN_QUALITY_FROZEN_CONSUMER;
if (Boolean(frozen) !== Boolean(consumer))
  throw new Error("Supply the frozen archive and consumer lock together.");
if (productOnly || frozen) node(tests);
else {
  // Pack once, before the installed tests use the same release and consumer lock.
  const env = {
    ...process.env,
    NODE_QUALIFICATION_MATRIX:
      process.env.NODE_QUALIFICATION_MATRIX ??
      JSON.stringify(resolveQualificationMatrix()),
    MARKDOWN_QUALITY_FROZEN_ARCHIVES: join(
      root,
      releaseQualificationDirectory(metadata.version),
    ),
  };
  node(["scripts/qualify-json-packages.mjs"], env);
  const work = mkdtempSync(
    join(realpathSync(tmpdir()), "markdown-quality-verify-"),
  );
  try {
    if (!env.MARKDOWN_QUALITY_CONSUMER_NPM) {
      const tools = join(work, "consumer-npm");
      node(["scripts/qualification-process.js", "consumer-npm", tools], env);
      env.MARKDOWN_QUALITY_CONSUMER_NPM = join(
        tools,
        "node_modules",
        "npm",
        "bin",
        "npm-cli.js",
      );
    }
    env.MARKDOWN_QUALITY_FROZEN_CONSUMER = join(work, "consumer-fixture");
    node(
      [
        "scripts/installed-diagnostic.js",
        "prepare-core-consumer",
        env.MARKDOWN_QUALITY_FROZEN_ARCHIVES,
        env.MARKDOWN_QUALITY_FROZEN_CONSUMER,
      ],
      env,
    );
    node(tests, env);
  } finally {
    if (realpathSync(work) === work)
      rmSync(work, { recursive: true, force: true });
  }
}
if (!productOnly) {
  if (frozen) node(["scripts/qualify-json-packages.mjs"]);
  node([
    "--test",
    ...readdirSync(new URL("../test/json-tooling/", import.meta.url))
      .filter((path) => path.endsWith(".test.mjs"))
      .map((path) => "test/json-tooling/" + path),
  ]);
  // Mandatory final JSON result follows every local product/test producer.
  node(["scripts/runRepositoryJsonQuality.mjs", "check"]);
}
