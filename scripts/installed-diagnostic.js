// SPDX-License-Identifier: AGPL-3.0-only
/** Packed-recipient diagnostics reuse production packing and byte admission without minting release proof. */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateFrozenMatrix, nodeSupport } from "./node-matrix.js";
import { verifyPublicationArchiveBytes } from "./prepare-publication-environment.js";
import {
  releaseContract,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { releaseBytes } from "./release-bytes.js";
import {
  consumerPackage,
  readFrozenCoreArchive,
  readFrozenCoreInputs,
  receiptFor,
} from "./frozen-core-inputs.js";
import { npmCommand } from "./commands.js";
import {
  comparisonCorePackage,
  projectComparisonConsumer,
} from "./comparison-consumer-lock.js";

/** The exact transported tuple must pass before any recipient installation. */
export function verifyInstalledDiagnosticArchives(manifest, directory) {
  validateFrozenMatrix(manifest.qualificationMatrix, manifest.runtimePolicy);
  assert.equal(manifest.source.clean, true);
  assert.match(manifest.source.head, /^[a-f0-9]{40}$/u);
  const contract = verifyReleaseManifestMembership(manifest, manifest.version);
  verifyPublicationArchiveBytes(directory, manifest);
  if (contract.backend === "first-party")
    verifyFirstPartyArchiveInventory(manifest, manifest.archives[0].files);
  return contract;
}

const boundedBytes = (path) => releaseBytes(path, 1_048_576);

function consumerEnvironment(output) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^npm_config_/iu.test(key)),
  );
  return {
    ...environment,
    npm_config_cache: join(output, "npm-cache"),
    npm_config_userconfig: join(output, "fixture-user-npmrc"),
    npm_config_globalconfig: join(output, "fixture-global-npmrc"),
  };
}

function admitConsumerNpm(input, env, cwd) {
  assert.equal(
    npmCommand(["--version"], { cwd, env }).trim(),
    input.release.runtimePolicy.consumerNpm,
    "Select the pinned consumer npm through MARKDOWN_QUALITY_CONSUMER_NPM",
  );
}

const installFlags = [
  "--engine-strict",
  "--ignore-scripts",
  "--omit=optional",
  "--no-audit",
  "--no-fund",
];

/** Seed one actual consumer lock and cache from the already frozen core archive. */
export function prepareFrozenCoreConsumer(archives, output, comparison) {
  output = resolve(output);
  const input = readFrozenCoreArchive(archives);
  const { core, archive, release } = input;
  if (releaseContract(release.version).backend === "first-party")
    assert.ok(
      !comparison,
      "First-party consumers require their own frozen lock",
    );
  const env = consumerEnvironment(output);
  const archivePath = join(archives, core.filename);
  const baseline = comparison && boundedBytes(comparison.baselineLock);
  const appendix =
    comparison?.appendixLock && boundedBytes(comparison.appendixLock);
  const projected =
    comparison &&
    projectComparisonConsumer({
      archive: core,
      packageMetadata: comparisonCorePackage(core, archivePath),
      baseline,
      appendix,
      baselineSha256: comparison.baselineSha256,
      appendixSha256: comparison.appendixSha256,
    });
  admitConsumerNpm(input, env, archives);
  mkdirSync(output);
  const seed = join(output, "seed");
  mkdirSync(seed);
  mkdirSync(join(seed, "archives"));
  writeFileSync(join(seed, "archives", core.filename), archive);
  writeFileSync(
    join(seed, "package.json"),
    JSON.stringify(projected?.pkg ?? consumerPackage(core)) + "\n",
  );
  const lockPath = join(seed, "package-lock.json");
  if (projected) {
    writeFileSync(join(output, "baseline-package-lock.json"), baseline, {
      flag: "wx",
    });
    if (appendix)
      writeFileSync(join(output, "appendix-package-lock.json"), appendix, {
        flag: "wx",
      });
    writeFileSync(lockPath, projected.bytes, { flag: "wx" });
  }
  npmCommand([projected ? "ci" : "install", ...installFlags], {
    cwd: seed,
    env,
  });
  const lock = boundedBytes(lockPath);
  if (projected)
    assert.deepEqual(
      lock,
      projected.bytes,
      "npm changed the projected comparison lock",
    );
  const receipt = receiptFor(
    input,
    boundedBytes(join(seed, "package.json")),
    lock,
    projected,
  );
  // Only the fresh seed owned by this invocation may be cleaned. The offline
  // cache, lock, and exact core archive remain available for independent lanes.
  const installed = join(seed, "node_modules");
  assert.equal(realpathSync(installed), installed);
  rmSync(installed, { recursive: true });
  writeFileSync(
    join(output, "consumer-fixture.json"),
    JSON.stringify(receipt, null, 2) + "\n",
    { flag: "wx" },
  );
  return receipt;
}

/** All recipient lanes admit the same archive, package declaration and consumer lock. */
export function frozenCoreConsumer(archives, fixture) {
  const { release, core, receipt, archive, pkg, lock } = readFrozenCoreInputs(
    archives,
    fixture,
  );
  const input = { release };
  const env = {
    ...consumerEnvironment(resolve(fixture)),
    npm_config_offline: "true",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
  };
  return {
    release,
    core,
    receipt,
    env,
    install(root, layout) {
      assert.ok(["root", "isolated"].includes(layout));
      const capsule = layout === "root" ? "" : "tooling/markdown/";
      const install = join(root, capsule);
      const coreArchive = `${capsule}archives/${core.filename}`;
      const lockFile = `${capsule}package-lock.json`;
      mkdirSync(join(install, "archives"), { recursive: true });
      writeFileSync(join(root, coreArchive), archive, { flag: "wx" });
      writeFileSync(join(root, lockFile), lock, { flag: "wx" });
      writeFileSync(join(install, "package.json"), pkg, { flag: "wx" });
      admitConsumerNpm(input, env, install);
      npmCommand(["ci", ...installFlags, "--offline"], { cwd: install, env });
      assert.deepEqual(readFileSync(join(root, lockFile)), lock);
      assert.deepEqual(readFileSync(join(root, coreArchive)), archive);
      return {
        install,
        installedCore: join(install, "node_modules", core.package),
        toolchain: { coreArchive, lockFile },
      };
    },
  };
}

/** A diagnostic retains its actual outcome but can never satisfy release/PR evidence admission. */
export function installedDiagnosticReport(report) {
  assert.equal(typeof report.passed, "boolean");
  return {
    ...report,
    scope: "installed-only diagnostic",
    admission: "not-release-or-pr-qualification",
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, path, output, ...args] = process.argv.slice(2);
  if (mode === "pack") {
    const matrix = validateFrozenMatrix(
      JSON.parse(process.env.FROZEN_MATRIX),
      nodeSupport,
    );
    const { packRelease } = await import("./pack.js");
    packRelease(path, matrix);
  } else if (mode === "verify") {
    verifyInstalledDiagnosticArchives(
      JSON.parse(readFileSync(join(path, "release-manifest.json"))),
      path,
    );
  } else if (mode === "prepare-core-consumer") {
    assert.ok(
      output,
      "Supply the frozen archive directory and a fresh consumer fixture directory",
    );
    const { values } = parseArgs({
      args,
      options: {
        "comparison-lock": { type: "string" },
        "comparison-lock-sha256": { type: "string" },
        "appendix-lock": { type: "string" },
        "appendix-lock-sha256": { type: "string" },
      },
    });
    const baselineLock = values["comparison-lock"],
      baselineSha256 = values["comparison-lock-sha256"];
    const appendixLock = values["appendix-lock"],
      appendixSha256 = values["appendix-lock-sha256"];
    assert.equal(
      Boolean(baselineLock),
      Boolean(baselineSha256),
      "Supply the comparison lock and its independent SHA-256",
    );
    assert.equal(
      Boolean(appendixLock),
      Boolean(appendixSha256),
      "Supply both immutable appendix arguments",
    );
    assert.ok(
      !appendixLock || baselineLock,
      "An appendix check requires the comparison baseline",
    );
    const comparison = baselineLock
      ? { baselineLock, baselineSha256, appendixLock, appendixSha256 }
      : undefined;
    console.log(
      JSON.stringify(prepareFrozenCoreConsumer(path, output, comparison)),
    );
  } else {
    assert.equal(mode, "report");
    const report = installedDiagnosticReport(JSON.parse(readFileSync(path)));
    writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
  }
}
