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
import { fileURLToPath, pathToFileURL } from "node:url";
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
  return report;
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
  for (const [name, change] of [
    [
      "unavailable-absent",
      (m) => {
        delete m.engine.version;
        delete m.snapperVersion;
      },
    ],
    [
      "unavailable-empty",
      (m) => {
        m.engine.version = "";
        m.snapperVersion = "";
      },
    ],
    [
      "unavailable-whitespace",
      (m) => {
        m.engine.version = " ";
        m.snapperVersion = "";
      },
    ],
    [
      "unavailable-non-string",
      (m) => {
        m.engine.version = null;
        m.snapperVersion = 11;
      },
    ],
    [
      "unavailable-label",
      (m) => {
        m.engine.version = "unavailable";
        m.snapperVersion = "unavailable";
      },
    ],
    [
      "wrong-top-level-version",
      (metadata) => {
        metadata.snapperVersion = "0.0.0";
      },
    ],
    [
      "missing-engine-version",
      (metadata) => {
        delete metadata.engine.version;
      },
    ],
    [
      "empty-engine-version",
      (metadata) => {
        metadata.engine.version = "";
      },
    ],
    [
      "missing-display-version",
      (metadata) => {
        delete metadata.snapperVersion;
      },
    ],
    [
      "empty-display-version",
      (metadata) => {
        metadata.snapperVersion = "";
      },
    ],
  ]) {
    const candidate = fixture(name);
    const path = join(candidate, "assets", "tool-manifest.json");
    const metadata = JSON.parse(readFileSync(path, "utf8"));
    const version = metadata.engine.version;
    change(metadata);
    writeFileSync(path, JSON.stringify(metadata) + "\n");
    const report = assertUnwritten(name, candidate, "TOOL_VERSION");
    assert.equal(
      report.tools.snapper,
      name.startsWith("unavailable-") ? "unavailable" : version,
    );
  }
  const wrongVersion = fixture("wrong-embedded-version");
  const versionPath = join(wrongVersion, "assets", "tool-manifest.json");
  const versionClaim = JSON.parse(readFileSync(versionPath, "utf8"));
  versionClaim.snapperVersion = versionClaim.engine.version = "0.0.0";
  writeFileSync(versionPath, JSON.stringify(versionClaim) + "\n");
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

  const delayed = fixture("only-javascript-delayed");
  const layoutFile = join(delayed, "src", "formatting.js");
  const source = readFileSync(layoutFile, "utf8");
  const boundary = "  memo ??= createDocumentMemo(context.config.syntax);";
  assert.equal(source.split(boundary).length, 2);
  writeFileSync(
    layoutFile,
    source.replace(
      boundary,
      boundary +
        "\n  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1250);",
    ),
  );
  const cleanSample = "# Heading\n\nOne sentence.\nAnother sentence.\n";
  const slowRunner = join(work, "javascript-prepare.mjs");
  const moduleUrl = (directory, path) =>
    JSON.stringify(pathToFileURL(join(directory, "src", path)).href);
  writeFileSync(
    slowRunner,
    [
      "import { createDocumentAnalyzer } from " +
        moduleUrl(delayed, "document-analysis.js") +
        ";",
      "import { loadConfiguration } from " +
        moduleUrl(delayed, "configuration.js") +
        ";",
      "import { resolveSnapperTool } from " +
        moduleUrl(delayed, "snapper-tool.js") +
        ";",
      "const text = " + JSON.stringify(cleanSample) + ";",
      "const analyzer = createDocumentAnalyzer(loadConfiguration({ root:process.argv[2], analyzerLimits:{nativeInvocationTimeoutMs:1000, documentAnalysisTimeoutMs:30000} }),resolveSnapperTool());",
      "try {",
      "  const {checks:[precheck]} = await analyzer.precheck([text]);",
      "  const start = performance.now();",
      '  const prepared = await analyzer.prepare({text, file:"sample.md", mode:"check", precheck});',
      "  console.log(JSON.stringify({ prechecked:prepared.prechecked, output:prepared.output, elapsedMs:performance.now()-start }));",
      "} finally { await analyzer.close(); }",
    ].join("\n") + "\n",
  );
  const slowPreparation = JSON.parse(execute([slowRunner, document], 0));
  assert.equal(slowPreparation.prechecked, true);
  assert.equal(slowPreparation.output, cleanSample);
  assert.ok(slowPreparation.elapsedMs >= 1000);

  const trapCase = fixture("actual-instance-trap");
  const pressure = join(work, "wasm-pressure.mjs");
  writeFileSync(
    pressure,
    readFileSync(new URL("./wasm-pressure.mjs", import.meta.url)),
  );
  const trapRoot = join(work, "trap-documents");
  mkdirSync(trapRoot);
  const large = Buffer.concat([
    sample,
    Buffer.alloc(2_097_152 - sample.length, "x"),
  ]);
  writeFileSync(join(trapRoot, "large.md"), large);
  writeFileSync(join(trapRoot, "retry.md"), sample);
  const trapRunner = join(work, "trap-runner.mjs");
  writeFileSync(
    trapRunner,
    [
      'import { Worker } from "node:worker_threads";',
      "import { runQuality } from " + moduleUrl(trapCase, "quality.js") + ";",
      "import { createDocumentAnalyzer } from " +
        moduleUrl(trapCase, "document-analysis.js") +
        ";",
      "import { loadConfiguration } from " +
        moduleUrl(trapCase, "configuration.js") +
        ";",
      "import { resolveSnapperTool } from " +
        moduleUrl(trapCase, "snapper-tool.js") +
        ";",
      "const root = process.argv[2];",
      "const input = " + JSON.stringify(sample.toString()) + ";",
      "const original = Worker.prototype.on;",
      "const workers = new Map();",
      "Worker.prototype.on = function(name,listener) {",
      '  if (name !== "message") return original.call(this,name,listener);',
      "  return original.call(this,name,(message) => {",
      "    if (message.progress && !workers.has(this.threadId)) workers.set(this.threadId,this);",
      "    listener.call(this,message);",
      "  });",
      "};",
      "const peer = createDocumentAnalyzer(loadConfiguration({root}),resolveSnapperTool());",
      "try {",
      "  const before = await peer.precheck([input]);",
      "  const peerId = [...workers.keys()][0];",
      '  const failed = await runQuality({ root, mode:"format", files:["large.md"] });',
      "  const retired = [...workers].filter(([id, worker]) => id !== peerId && worker.threadId === -1).map(([id]) => id);",
      "  const after = await peer.precheck([input]);",
      "  const peerStillActive = workers.get(peerId).threadId === peerId;",
      '  const retry = await runQuality({ root, mode:"format", files:["retry.md"] });',
      "  console.log(JSON.stringify({failed,retired,retry,peerStillActive,peerId,before,after,ids:[...workers.keys()]}));",
      "} finally { await peer.close(); }",
    ].join("\n") + "\n",
  );
  const trapped = JSON.parse(
    execute(
      ["--import", pathToFileURL(pressure).href, trapRunner, trapRoot],
      0,
    ),
  );
  const observedTrap = JSON.parse(
    readFileSync(join(work, "pressure-observed.json"), "utf8"),
  );
  assert.equal(observedTrap.type, "RuntimeError");
  assert.equal(observedTrap.bytes, 268_435_456);
  assert.equal(trapped.failed.exitCode, 2);
  assert.equal(trapped.failed.errors[0].code, "NATIVE_FAILURE");
  assert.deepEqual(trapped.failed.writtenPaths, []);
  assert.ok(trapped.retired.includes(observedTrap.threadId));
  assert.deepEqual(trapped.before.checks, trapped.after.checks);
  assert.equal(trapped.peerStillActive, true);
  assert.ok(
    trapped.ids.some(
      (id) => id !== observedTrap.threadId && id !== trapped.peerId,
    ),
  );
  assert.equal(trapped.retry.exitCode, 0);
  assert.deepEqual(trapped.retry.writtenPaths, ["retry.md"]);
  assert.deepEqual(readFileSync(join(trapRoot, "large.md")), large);
  assert.equal(readFileSync(join(trapRoot, "retry.md"), "utf8"), cleanSample);
  const retirement = JSON.parse(
    execute(
      [
        fileURLToPath(new URL("./wasm-retirement.mjs", import.meta.url)),
        installed,
      ],
      0,
    ),
  );
  assert.equal(retirement.refusedAfterRuntimeError, true);
  const evidence = {
    node: process.version,
    outcomes,
    slowPreparation,
    retirement,
    trapped,
    observedTrap,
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
