// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, delimiter, join } from "node:path";
import { digest, metadata } from "../src/contracts.js";
import { pythonProbeArgs, repositoryPython } from "./python-target.js";
import { observeCommand } from "./ci-observation.js";
import { producerNpmCommand } from "./commands.js";
import {
  qualificationTestPartitions,
  testFiles,
} from "./verification-suites.js";
import {
  resolveQualificationMatrix,
  validateFrozenMatrix,
} from "./node-matrix.js";
import {
  admitVerificationArchives,
  admitVerificationConsumer,
  admitVerificationJsonGeneration,
  withVerificationWorkspace,
} from "./verify-inputs.js";
import {
  releaseContract,
  releaseQualificationDirectory,
} from "./release-coordinates.js";
const root = fileURLToPath(new URL("../", import.meta.url));
const oracleQualification = process.argv[2] === "--oracle-qualification";
if (
  !oracleQualification &&
  (process.argv.length > 3 ||
    (process.argv[2] &&
      ![
        "--product",
        "--runtime",
        "--source",
        "--qualification",
        "--ci-producer-qualification",
        "--ci-installed-qualification",
        "--test",
      ].includes(process.argv[2])))
)
  throw new Error(
    "Use npm test, check:full, check:product, check:runtime, check:source or check:qualification.",
  );
const productOnly = process.argv[2] === "--product";
const testOnly = process.argv[2] === "--test";
const producerPartition = process.argv[2] === "--ci-producer-qualification";
const installedPartition = process.argv[2] === "--ci-installed-qualification";
const qualificationOnly =
  process.argv[2] === "--qualification" || producerPartition;
function checkSourceQuality() {
  if (
    digest(readFileSync(new URL("../LICENSE", import.meta.url))) !==
    "8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef"
  )
    throw new Error("Original AGPL-3.0-only license bytes changed.");
  node(["scripts/project-package-version.js", "--check"]);
  node(["scripts/project-node-support.js", "--check"]);
  if (!productOnly) node(["scripts/check-tracked-json.mjs"]);
  checkMarkdownSource();
  node(["scripts/check-workflows.js"]);
  node(["scripts/check-architecture.js"]);
  producerNpmCommand(["run", "format:code:check"], {
    cwd: root,
    stdio: "inherit",
    timeout: 600_000,
  });
  if (!productOnly) {
    producerNpmCommand(["run", "lint:json:identity"], {
      cwd: root,
      stdio: "inherit",
      timeout: 600_000,
    });
  }
}
function checkMarkdownSource() {
  node([
    "src/cli.js",
    "check",
    "--reconcile-inventory",
    "git",
    "--diagnostic-display-level",
    "warning",
  ]);
}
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
    throw Object.assign(new Error("Verification child failed"), {
      childStatus: result.status ?? 2,
    });
  }
}
async function checkFormatter() {
  const { resolveEngineTool, verifyEngineSources } =
    await import("../src/engine-identity.js");
  resolveEngineTool();
  verifyEngineSources();
}
function runPackageTests() {
  const partition = producerPartition
    ? "producer"
    : installedPartition
      ? "installed"
      : undefined;
  const files = partition
    ? qualificationTestPartitions()[partition]
    : testFiles();
  const tests = [
    "--test",
    "--test-reporter=./scripts/test-outcomes.js",
    ...files,
  ];
  const frozen = process.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES;
  const consumer = process.env.MARKDOWN_QUALITY_FROZEN_CONSUMER;
  if (Boolean(frozen) !== Boolean(consumer))
    throw new Error("Supply the frozen archive and consumer lock together.");
  if (
    partition &&
    (!frozen || releaseContract(metadata.version).kind !== "core-only")
  )
    throw new Error(
      "CI test partitions require the frozen core-only archive and consumer lock.",
    );
  if (installedPartition) {
    // Matrix inputs are transported data beside the checkout. The installed
    // fixtures reopen the pinned archives and test both layouts directly.
    admitVerificationConsumer({ archives: frozen, consumer });
    node(tests);
    return;
  }
  if (testOnly && !frozen) {
    console.error(
      "Running source tests. Use check:product with verified producer originals or provide both frozen consumer inputs to run installed tests.",
    );
    const env = { ...process.env };
    delete env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY;
    node(tests, env);
    return;
  }
  const matrix = process.env.NODE_QUALIFICATION_MATRIX
    ? validateFrozenMatrix(JSON.parse(process.env.NODE_QUALIFICATION_MATRIX))
    : resolveQualificationMatrix();
  const verifyJson = !productOnly && !testOnly;
  const admit = (archives, consumerDirectory) => {
    const input = admitVerificationArchives({
      root,
      archives,
      version: metadata.version,
      matrix,
    });
    admitVerificationConsumer({ archives, consumer: consumerDirectory });
    if (verifyJson) admitVerificationJsonGeneration({ root, ...input });
  };
  if (frozen) {
    admit(frozen, consumer);
    node(tests);
    return;
  }
  withVerificationWorkspace((work) => {
    const archives = verifyJson
      ? join(root, releaseQualificationDirectory(metadata.version))
      : join(work, "archives");
    const env = {
      ...process.env,
      NODE_QUALIFICATION_MATRIX: JSON.stringify(matrix),
      MARKDOWN_QUALITY_FROZEN_ARCHIVES: archives,
      MARKDOWN_QUALITY_FROZEN_CONSUMER: join(work, "consumer-fixture"),
    };
    if (verifyJson) node(["scripts/qualify-json-packages.mjs"], env);
    else
      node(["scripts/installed-diagnostic.js", "pack", archives], {
        ...env,
        FROZEN_MATRIX: JSON.stringify(matrix),
      });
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
    node(
      [
        "scripts/installed-diagnostic.js",
        "prepare-core-consumer",
        archives,
        env.MARKDOWN_QUALITY_FROZEN_CONSUMER,
      ],
      env,
    );
    admit(archives, env.MARKDOWN_QUALITY_FROZEN_CONSUMER);
    node(tests, env);
  });
}

async function verify() {
  if (oracleQualification) {
    node(
      [
        "scripts/formatter-oracle/qualify-comparison.mjs",
        ...process.argv.slice(3),
      ],
      Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(name),
        ),
      ),
    );
    return;
  }
  // The source stage needs only the locked Node toolchain. Qualification retains
  // its Python admission and every native/producer check.
  if (process.argv[2] === "--source") {
    checkSourceQuality();
    return;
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
    throw Object.assign(new Error("Python prerequisite failed"), {
      childStatus: pythonRuntime.status ?? 2,
    });
  // Existing product subprocesses inherit the same explicitly selected environment.
  process.env.VIRTUAL_ENV = dirname(dirname(python));
  process.env.PATH = dirname(python) + delimiter + process.env.PATH;
  if (testOnly || installedPartition) {
    runPackageTests();
    return;
  }
  if (process.argv[2] === "--runtime") {
    await checkFormatter();
    node([
      "--test",
      "--test-reporter=./scripts/test-outcomes.js",
      ...testFiles(true),
    ]);
    return;
  }
  if (!qualificationOnly) checkSourceQuality();
  else if (!producerPartition) checkMarkdownSource();
  await checkFormatter();
  const nativeEvidence = spawnSync(python, ["test/native-evidence.py"], {
    cwd: root,
    stdio: "inherit",
    timeout: 30_000,
    windowsHide: true,
  });
  if (nativeEvidence.error || nativeEvidence.status !== 0)
    throw Object.assign(new Error("Native evidence child failed"), {
      childStatus: nativeEvidence.status ?? 2,
    });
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
    throw Object.assign(new Error("WASM producer child failed"), {
      childStatus: wasmProducerEvidence.status ?? 2,
    });
  const packageEvidence = spawnSync(python, ["test/package-archive.py"], {
    cwd: root,
    stdio: "inherit",
    timeout: 30000,
    windowsHide: true,
  });
  if (packageEvidence.error || packageEvidence.status !== 0)
    throw Object.assign(new Error("Package archive child failed"), {
      childStatus: packageEvidence.status ?? 2,
    });
  const textEvidence = spawnSync(python, ["-B", "test/text-output.py"], {
    cwd: root,
    stdio: "inherit",
    timeout: 30000,
    windowsHide: true,
  });
  if (textEvidence.error || textEvidence.status !== 0)
    throw Object.assign(new Error("Text evidence child failed"), {
      childStatus: textEvidence.status ?? 2,
    });
  for (const folder of ["src", "scripts", "test"])
    for (const path of readdirSync(
      new URL("../" + folder + "/", import.meta.url),
    ))
      if (/\.(?:js|mjs|cjs)$/u.test(path))
        node(["--check", folder + "/" + path]);
  runPackageTests();
  if (!productOnly) {
    node([
      "--test",
      ...readdirSync(new URL("../test/json-tooling/", import.meta.url))
        .filter((path) => path.endsWith(".test.mjs"))
        .map((path) => "test/json-tooling/" + path),
    ]);
    // Mandatory final JSON result follows every local product/test producer.
    node(["scripts/runRepositoryJsonQuality.mjs", "check"]);
  }
}

try {
  await verify();
} catch (error) {
  if (Number.isInteger(error.childStatus)) process.exitCode = error.childStatus;
  else throw error;
}
