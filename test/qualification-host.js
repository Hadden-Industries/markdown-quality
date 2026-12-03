// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { metadata, digest } from "../src/contracts.js";
import { readSnapperAsset } from "../src/snapper-assets.js";
import { snapperEngineIdentity } from "../src/snapper-tool.js";
import { npmCommand } from "../scripts/commands.js";
export const git = execFileSync(
  process.platform === "win32" ? "where.exe" : "which",
  ["git"],
  { encoding: "utf8" },
)
  .trim()
  .split(/\r?\n/u)[0];
export const python = execFileSync(
  "python",
  ["-c", "import sys; print(sys.executable)"],
  { encoding: "utf8" },
).trim();
export const pythonVersion = execFileSync(python, ["--version"], {
  encoding: "utf8",
})
  .trim()
  .replace("Python ", "");
export function freezeFixture(root, message) {
  const run = (...args) =>
    execFileSync(git, ["-c", "core.autocrlf=false", "-C", root, ...args], {
      windowsHide: true,
    });
  run("init", "-q");
  run("add", "--all");
  run(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    message,
  );
  return run("rev-parse", "HEAD").toString().trim();
}

/** Freeze a reduced source, then stage its file-only npm capability outside the checkout. */
export function coreQualificationFixture(trustedRoot) {
  const directory = join(trustedRoot, "fixture-toolchain");
  // Qualification independently enumerates real data outside Git ignore rules.
  const operational = join(directory, "node_modules");
  const source = join(operational, "core-source");
  const staged = join(operational, "packed-core");
  const asset = join(source, "assets");
  mkdirSync(join(asset, "wasm"), { recursive: true });
  const core = {
    name: metadata.name,
    version: metadata.version,
    files: ["assets/"],
  };
  writeFileSync(join(source, "package.json"), JSON.stringify(core));
  writeFileSync(
    join(asset, "tool-manifest.json"),
    readFileSync(new URL("../assets/tool-manifest.json", import.meta.url)),
  );
  writeFileSync(join(asset, "wasm/snapper_bg.wasm"), readSnapperAsset("wasm"));
  writeFileSync(join(asset, "wasm/snapper.js"), readSnapperAsset("glue"));
  const env = {
    ...process.env,
    npm_config_cache: join(operational, "cache"),
    npm_config_userconfig: join(operational, "empty-user-npmrc"),
    npm_config_globalconfig: join(operational, "empty-global-npmrc"),
  };
  const lockOptions = [
    "install",
    "--package-lock-only",
    "--offline",
    "--ignore-scripts",
    "--omit=optional",
    "--no-audit",
    "--no-fund",
  ];
  npmCommand(lockOptions, { cwd: source, env });
  const sourceCommitId = freezeFixture(
    source,
    "Core-only qualification fixture inputs",
  );
  const tree = execFileSync(git, ["-C", source, "rev-parse", "HEAD^{tree}"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  const lockSha256 = digest(readFileSync(join(source, "package-lock.json")));
  assert.equal(
    execFileSync(git, ["-C", source, "status", "--porcelain"], {
      encoding: "utf8",
      windowsHide: true,
    }),
    "",
  );
  mkdirSync(staged);
  cpSync(asset, join(staged, "assets"), { recursive: true });
  cpSync(join(source, "package.json"), join(staged, "package.json"));
  writeFileSync(
    join(staged, "assets/source-identity.json"),
    JSON.stringify({ head: sourceCommitId, tree, clean: true, lockSha256 }),
  );
  const response = JSON.parse(
    npmCommand(
      [
        "pack",
        "--json",
        "--offline",
        "--ignore-scripts",
        "--pack-destination",
        directory,
      ],
      { cwd: staged, env },
    ),
  );
  const [packed] = Array.isArray(response) ? response : Object.values(response);
  const archive = readFileSync(join(directory, packed.filename));
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      name: "markdown-quality-qualification-fixture",
      version: "1.0.0",
      private: true,
      dependencies: { [core.name]: `file:${packed.filename}` },
    }),
  );
  npmCommand(lockOptions, { cwd: directory, env });
  const lock = readFileSync(join(directory, "package-lock.json"));
  return {
    toolchain: {
      coreArchive: `fixture-toolchain/${packed.filename}`,
      lockFile: "fixture-toolchain/package-lock.json",
    },
    trustedProducer: {
      packageVersion: core.version,
      sourceCommitId,
      coreArchiveSha256: digest(archive),
      coreArchiveIntegrity:
        "sha512-" + createHash("sha512").update(archive).digest("base64"),
      lockSha256: digest(lock),
      engine: snapperEngineIdentity,
    },
  };
}
