// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { metadata, digest } from "../src/contracts.js";
import { engineIdentity, engineSources } from "../src/engine-identity.js";
import { npmCommand } from "../scripts/commands.js";
import { freezeFixture, git } from "./git-fixture.js";
export { freezeFixture, git };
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
/** Freeze a reduced source, then stage its file-only npm capability outside the checkout. */
export function coreQualificationFixture(trustedRoot) {
  const directory = join(trustedRoot, "fixture-toolchain");
  // Qualification independently enumerates real data outside Git ignore rules.
  const operational = join(directory, "node_modules");
  const source = join(operational, "core-source");
  const staged = join(operational, "packed-core");
  const asset = join(source, "assets");
  mkdirSync(asset, { recursive: true });
  const core = {
    name: metadata.name,
    version: metadata.version,
    files: ["assets/", "src/"],
  };
  writeFileSync(join(source, "package.json"), JSON.stringify(core));
  for (const [member, expected] of Object.entries(engineSources)) {
    const bytes = readFileSync(new URL(`../${member}`, import.meta.url));
    assert.equal(digest(bytes), expected);
    const path = join(source, member);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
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
  cpSync(join(source, "src"), join(staged, "src"), { recursive: true });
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
      engine: engineIdentity,
    },
  };
}
