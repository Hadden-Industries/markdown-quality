// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const retired = [
  "assets/native-build.json",
  "assets/native-rights.json",
  "assets/snapper.toml",
  "src/native-checks.js",
  "src/native-policy.js",
  "src/native-protocol.js",
  "src/native-staging.js",
  "src/native-tool.js",
];
const [wasmArgument, noticeArgument, outputArgument] = process.argv.slice(2);
assert.ok(
  wasmArgument && noticeArgument && outputArgument,
  "Use stage-private-wasm-core.mjs WASM_DIRECTORY NOTICE_DIRECTORY NEW_OUTPUT_DIRECTORY",
);

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}
const digest = (bytes, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(bytes).digest(encoding);
const read = (root, path) => readFileSync(join(root, path));
const readJson = (root, path) => JSON.parse(read(root, path));
const root = run("git", ["rev-parse", "--show-toplevel"], process.cwd());
const fromRoot = (path) => import(pathToFileURL(join(root, path)));
const { readBoundedFile } = await fromRoot("src/consumer-root.js");
const { npmCliPath } = await fromRoot("scripts/commands.js");
const head = run("git", ["rev-parse", "HEAD"], root);
const tree = run("git", ["rev-parse", "HEAD^{tree}"], root);
const stageModule = fileURLToPath(import.meta.url);
const scriptDir = dirname(stageModule);
const patch = join(scriptDir, "snapper-wasm-private-core.patch");
const manifestPath = join(scriptDir, "snapper-wasm-private-manifest.json");
const manifestBytes = readFileSync(manifestPath);
const manifest = JSON.parse(manifestBytes);
assert.equal(manifest.engine.backend, "wasm");
assert.equal(manifest.engine.target, "wasm32-unknown-unknown");
const wasm = resolve(wasmArgument);
const notices = resolve(noticeArgument);
const out = resolve(outputArgument);
const recipe = readFileSync(join(scriptDir, "snapper-wasm-build.json"));
const config = JSON.parse(recipe);
const producerBytes = readBoundedFile(
  dirname(wasm),
  "build-evidence.json",
  1_048_576,
  "TOOL_IDENTITY",
  "Private WASM producer evidence exceeds its bound.",
).bytes;
const producer = JSON.parse(producerBytes);
assert.equal(
  producer.qualifiedArtifacts,
  true,
  "A qualified reproducible WASM build is required.",
);
assert.equal(producer.sbomChainPassed, true);
assert.equal(producer.reproducibility.mode, "qualified");
assert.equal(producer.reproducibility.matched, true);
assert.equal(
  producer.reproducibility.workDirectory,
  config.canonicalWorkDirectory,
);
assert.deepEqual(producer.reproducibility.expected, config.reproducibleOutputs);
assert.deepEqual(producer.reproducibility.observed, config.reproducibleOutputs);
assert.equal(
  producer.producerInputs["snapper-wasm-build.json"],
  digest(recipe),
);
assert.deepEqual(producer.files.module, manifest.engine.wasm);
assert.deepEqual(producer.files.glue, manifest.engine.glue);
mkdirSync(out);
const tempRoot = realpathSync(tmpdir());
const temporary = mkdtempSync(
  join(tempRoot, "markdown-quality-private-stage-"),
);
const stage = join(temporary, "source");
mkdirSync(stage);

function admitAsset(directory, member, expected) {
  const asset = readBoundedFile(
    directory,
    member,
    expected.bytes,
    "TOOL_IDENTITY",
    "Private build asset exceeds its pinned size.",
  );
  assert.equal(asset.observation.size, expected.bytes, member);
  assert.equal(asset.observation.sha256, expected.sha256, member);
  return asset.bytes;
}

try {
  const archive = join(temporary, "source.tar");
  run("git", ["archive", "--format=tar", "--output", archive, head], root);
  run("tar", ["-xf", archive, "-C", stage], root);
  run(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "apply",
      "--no-index",
      "--check",
      "-p2",
      patch,
    ],
    stage,
  );
  run(
    "git",
    ["-c", "core.autocrlf=false", "apply", "--no-index", "-p2", patch],
    stage,
  );
  for (const member of retired) unlinkSync(join(stage, member));
  writeFileSync(join(stage, "assets", "tool-manifest.json"), manifestBytes);

  const assets = join(stage, "assets", "wasm");
  mkdirSync(assets);
  const members = [
    [wasm, "snapper.js", manifest.engine.glue],
    [wasm, "snapper_bg.wasm", manifest.engine.wasm],
    ...Object.entries(manifest.engine.notices).map(([name, record]) => [
      notices,
      name,
      record,
    ]),
  ];
  for (const [directory, name, record] of members) {
    assert.match(name, /^[A-Za-z0-9._-]+$/u);
    writeFileSync(join(assets, name), admitAsset(directory, name, record), {
      flag: "wx",
    });
  }

  const metadata = readJson(stage, "package.json");
  assert.equal(metadata.name, "@hadden-industries/markdown-quality");
  assert.equal(metadata.version, "4.0.0");
  assert.equal(metadata.optionalDependencies, undefined);
  for (const key of ["scripts", "packageManager", "devEngines", "overrides"])
    delete metadata[key];
  writeFileSync(
    join(stage, "package.json"),
    JSON.stringify(metadata, null, 2) + "\n",
  );

  function inventory(member) {
    const absolute = join(stage, member);
    const stat = lstatSync(absolute);
    assert.ok(!stat.isSymbolicLink(), member);
    if (stat.isDirectory())
      return readdirSync(absolute)
        .sort()
        .flatMap((name) => inventory(member + "/" + name));
    assert.ok(stat.isFile(), member);
    const bytes = readFileSync(absolute);
    return [{ path: member, bytes: bytes.length, sha256: digest(bytes) }];
  }
  const stagedMembers = ["package.json", ...metadata.files]
    .sort()
    .flatMap(inventory);
  const identity = {
    head: null,
    tree: null,
    clean: false,
    lockSha256: digest(read(stage, "package-lock.json")),
    baseHead: head,
    baseTree: tree,
    overlaySha256: digest(readFileSync(patch)),
    manifestSha256: digest(manifestBytes),
    stagedContentSha256: digest(JSON.stringify(stagedMembers)),
    qualification: "private-overlay-unqualified",
  };
  writeFileSync(
    join(stage, "assets", "source-identity.json"),
    JSON.stringify(identity, null, 2) + "\n",
  );
  const raw = JSON.parse(
    run(
      process.execPath,
      [
        npmCliPath(),
        "pack",
        "--offline",
        "--ignore-scripts",
        "--json",
        "--pack-destination",
        out,
      ],
      stage,
    ),
  );
  const records = Array.isArray(raw) ? raw : Object.values(raw);
  assert.equal(records.length, 1);
  const [pack] = records;
  assert.equal(pack.id, metadata.name + "@" + metadata.version);
  const shipped = new Set(pack.files.map((file) => file.path));
  for (const [, name] of members) assert.ok(shipped.has("assets/wasm/" + name));
  for (const name of retired) assert.ok(!shipped.has(name));
  for (const bin of Object.values(metadata.bin)) assert.ok(shipped.has(bin));
  assert.ok(
    !pack.files.some((file) =>
      /(?:\.exe|COPYRIGHT-library\.html|cargo-notices\.json)$/iu.test(
        file.path,
      ),
    ),
  );
  const tarball = read(out, pack.filename);
  assert.equal("sha512-" + digest(tarball, "sha512", "base64"), pack.integrity);
  const result = {
    identity,
    archive: { ...pack, sha256: digest(tarball) },
    producerEvidenceSha256: digest(producerBytes),
    stagedMembers,
  };
  writeFileSync(
    join(out, "private-stage-receipt.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      file: join(out, pack.filename),
      sha256: result.archive.sha256,
      source: identity,
      members: pack.files.length,
    }),
  );
} finally {
  const owned = realpathSync(temporary);
  assert.match(
    relative(tempRoot, owned),
    /^markdown-quality-private-stage-[A-Za-z0-9]+$/u,
  );
  rmSync(owned, { recursive: true });
}
