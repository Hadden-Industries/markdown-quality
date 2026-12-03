// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
const [proof, installedRoot] = process.argv
  .slice(2)
  .map((path) => realpathSync(path));
const installed = join(
  installedRoot,
  "node_modules",
  "@hadden-industries",
  "markdown-quality",
);
const dependencies = join(installedRoot, "node_modules");
const work = mkdtempSync(join(proof, "loader-adverse-"));
const document = join(work, "documents");
mkdirSync(document);
const sample = Buffer.from("# Heading\n\nOne sentence. Another sentence.\n");
const file = join(document, "sample.md");
writeFileSync(file, sample);
const outcomes = [];
const links = [];
const noWasm = join(work, "deny-wasm.mjs");
writeFileSync(
  noWasm,
  'WebAssembly.Module = new Proxy(WebAssembly.Module, { construct() { throw new Error("Compiled WASM during metadata inspection"); } });\n',
);

function execute(args, status) {
  const cmd = spawnSync(process.execPath, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 45_000,
  });
  assert.ifError(cmd.error);
  assert.equal(cmd.status, status, cmd.stderr || cmd.stdout);
  return cmd.stdout;
}

function mutateManifest(root, action) {
  const path = join(root, "assets", "tool-manifest.json");
  const metadata = JSON.parse(readFileSync(path, "utf8"));
  action(metadata.engine);
  writeFileSync(path, JSON.stringify(metadata) + "\n");
}
function swapByte(root, member) {
  const file = join(root, "assets", "wasm", member);
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(file, bytes);
}

function fixture(name, { linkedDirectory = false } = {}) {
  const container = join(work, name);
  mkdirSync(container);
  const link = join(container, "node_modules");
  symlinkSync(dependencies, link, "junction");
  links.push(link);
  const copy = join(container, "core");
  const originalAssets = join(installed, "assets", "wasm");
  cpSync(installed, copy, {
    recursive: true,
    filter: (path) => !linkedDirectory || path !== originalAssets,
  });
  if (linkedDirectory) {
    const link = join(copy, "assets", "wasm");
    symlinkSync(originalAssets, link, "junction");
    links.push(link);
  }
  return copy;
}

function assertUnwritten(
  name,
  packageRoot,
  code,
  operation = ["format", "--write"],
) {
  const cli = join(packageRoot, "src", "cli.js");
  const stdout = execute(
    [cli, ...operation, "--root", document, "--json", "--", "sample.md"],
    2,
  );
  const report = JSON.parse(stdout);
  assert.equal(report.operationStatus, "failed");
  assert.equal(report.errors[0].code, code, report.errors[0].message);
  assert.deepEqual(report.writtenPaths, []);
  assert.deepEqual(readFileSync(file), sample);
  outcomes.push({ name, code, operation, report });
}

try {
  const missingModule = fixture("missing-module");
  unlinkSync(join(missingModule, "assets", "wasm", "snapper_bg.wasm"));
  assertUnwritten("missing-module", missingModule, "MISSING_TOOL");
  const missingGlue = fixture("missing-glue");
  unlinkSync(join(missingGlue, "assets", "wasm", "snapper.js"));
  assertUnwritten("missing-glue", missingGlue, "MISSING_TOOL");
  const changedModule = fixture("changed-module");
  swapByte(changedModule, "snapper_bg.wasm");
  assertUnwritten("changed-module", changedModule, "TOOL_IDENTITY");
  assertUnwritten(
    "inspection-defends-nonempty-selection",
    changedModule,
    "TOOL_IDENTITY",
    ["inspect"],
  );
  const changedGlue = fixture("changed-glue");
  swapByte(changedGlue, "snapper.js");
  assertUnwritten("changed-glue", changedGlue, "TOOL_IDENTITY");
  assertUnwritten(
    "linked-asset-directory",
    fixture("linked-directory", { linkedDirectory: true }),
    "TOOL_IDENTITY",
  );
  const wrongImport = fixture("wrong-import-data");
  mutateManifest(wrongImport, (engine) => engine.imports.pop());
  assertUnwritten("wrong-import-allowlist", wrongImport, "TOOL_IDENTITY");
  const wrongExport = fixture("wrong-export-data");
  mutateManifest(wrongExport, (engine) => engine.exports.pop());
  assertUnwritten("wrong-export-allowlist", wrongExport, "TOOL_IDENTITY");
  const wrongVersion = fixture("wrong-version");
  mutateManifest(wrongVersion, (engine) => {
    engine.version = "0.0.0";
  });
  assertUnwritten("wrong-embedded-version", wrongVersion, "TOOL_VERSION");

  const help = execute([join(missingModule, "src", "cli.js"), "--help"], 0);
  assert.match(help, /usage/i);
  const gitHelp = execute(
    [join(installed, "src", "qualify-git-cli.js"), "--help"],
    0,
  );
  assert.match(gitHelp, /usage/i);
  const empty = join(work, "empty");
  mkdirSync(empty);
  const emptyResult = JSON.parse(
    execute(
      [
        join(missingModule, "src", "cli.js"),
        "check",
        "--root",
        empty,
        "--json",
      ],
      0,
    ),
  );
  assert.deepEqual(emptyResult.selection.files, []);
  const inspectWithoutCompilation = [
    "const sdk = await import(process.argv[1]);",
    "const report = await sdk.inspectSelection({ root: process.argv[2], files: ['sample.md'] });",
    "console.log(JSON.stringify(report));",
    "process.exitCode = report.exitCode;",
  ].join("\n");
  const inspect = JSON.parse(
    execute(
      [
        "--import",
        pathToFileURL(noWasm).href,
        "--input-type=module",
        "-e",
        inspectWithoutCompilation,
        pathToFileURL(join(installed, "src", "quality.js")).href,
        document,
      ],
      0,
    ),
  );
  assert.deepEqual(inspect.selection.files, ["sample.md"]);
  const evidence = {
    node: process.version,
    outcomes,
    emptyResult,
    inspect,
    help,
    gitHelp,
  };
  writeFileSync(
    join(proof, "packed-loader-adverse.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      node: process.version,
      refusedBeforeWrite: outcomes.length,
      noCompileInspect: true,
      emptySelectionLazy: true,
    }),
  );
} finally {
  for (const link of links) {
    assert.ok(
      lstatSync(link).isSymbolicLink(),
      "Owned fixture link was replaced",
    );
    rmSync(link);
  }
  const owned = realpathSync(work);
  assert.match(relative(proof, owned), /^loader-adverse-[A-Za-z0-9]+$/u);
  rmSync(owned, { recursive: true });
}
