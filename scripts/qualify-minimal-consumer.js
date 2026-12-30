// SPDX-License-Identifier: AGPL-3.0-only
// Dependency-only consumer qualification: the application manifest declares only the
// package, with no scripts, policy file, wrapper or extra dependency. Every command is
// the public `npm exec` shape run from the layout's real installation root, offline and
// without prompts, against distinct fixtures so earlier writes cannot hide a check.
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import {
  validateMarkdownEvent,
  validateMarkdownStream,
} from "../src/events.js";
import { hash } from "./release-bytes.js";
import { releaseContract } from "./release-coordinates.js";
import { engineIdentity } from "../src/engine-identity.js";

const D = "é";
const C = "é";

/** Remove only fixture Markdown and policy inputs from a consumer root. */
function resetFixture(root, keep) {
  for (const name of readdirSync(root)) {
    if (keep.has(name)) continue;
    rmSync(join(root, name), { recursive: true, force: true });
  }
}

function writeFixture(root, files) {
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
}

/** Confirm npm's .bin entry resolves to this installation's packaged CLI. */
function assertInstalledBin(install, packageName, name, filename) {
  const bin = join(install, "node_modules", ".bin");
  const cli = realpathSync(
    join(install, "node_modules", ...packageName.split("/"), "src", filename),
  );
  if (process.platform === "win32") {
    // npm's cmd shim names the target relative to its own .bin directory.
    const shim = readFileSync(join(bin, name + ".cmd"), "utf8");
    const target = /"%dp0%\\([^"]+\\src\\[^"\\]+\.js)"/u.exec(shim)?.[1];
    assert.ok(target, "Windows shim names the packaged CLI");
    assert.equal(realpathSync(join(bin, ...target.split("\\"))), cli);
  } else {
    const link = join(bin, name);
    assert.ok(lstatSync(link).isSymbolicLink(), "Linux .bin entry is a link");
    assert.equal(realpathSync(link), cli);
  }
  assert.ok(cli.startsWith(realpathSync(install) + sep), "No global binary");
}

/** Compare the installed schema to independent source and historical snapshots. */
export function expectedResultVersion(version, schema) {
  const { backend } = releaseContract(version);
  if (backend === "native") return 5;
  const read = (name) =>
    JSON.parse(readFileSync(new URL("../" + name + ".json", import.meta.url)));
  const expectedVersion = backend === "first-party" ? 7 : 6;
  const schemaPath =
    backend === "first-party" && version === read("package").version
      ? "schemas/result.schema"
      : "schemas/published/" + version;
  assert.deepEqual(schema, read(schemaPath));
  assert.equal(schema.properties.schemaVersion.const, expectedVersion);
  return expectedVersion;
}

/** Use only platform settings and the layout's private npm files. */
export function layoutNpmEnvironment(home, source) {
  const environment = {};
  for (const name of [
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "PATH",
    "Path",
  ])
    if (source[name]) environment[name] = source[name];
  return {
    ...environment,
    HOME: home,
    USERPROFILE: home,
    NPM_CONFIG_USERCONFIG: join(home, "npmrc"),
    NPM_CONFIG_GLOBALCONFIG: join(home, "global-npmrc"),
    NPM_CONFIG_CACHE: join(home, "cache"),
    NPM_CONFIG_IGNORE_SCRIPTS: "true",
  };
}

/** Run the exact public command shapes; return the evidence summary. */
export function qualifyMinimalConsumer({
  install,
  root = install,
  packageName = "@hadden-industries/markdown-quality",
  environment,
  npmCli,
  selection = "all",
  expectedEngine,
}) {
  assert.ok(
    ["all", "cli"].includes(selection),
    "Unknown consumer corpus selection",
  );
  const manifest = JSON.parse(readFileSync(join(install, "package.json")));
  assert.equal(manifest.scripts, undefined, "Consumer declares no scripts");
  // Consumers usually save the tool as a devDependency; either section may hold
  // it, and fixture-routed native companions stay in optionalDependencies.
  assert.deepEqual(
    Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }),
    [packageName],
    "Consumer declares only the package",
  );
  assertInstalledBin(install, packageName, "markdown-quality", "cli.js");
  const rootArgument = relative(install, root).split(sep).join("/") || ".";
  // Only the installation's own members survive between fixtures.
  const keep = new Set([
    "package.json",
    "package-lock.json",
    "node_modules",
    "archives",
    "tooling",
  ]);
  // Network is unavailable to product operations; npm itself runs offline and never
  // prompts to acquire a missing binary.
  const env = {
    ...layoutNpmEnvironment(environment.HOME, environment),
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
  };
  const cases = [];
  function npmExec(
    args,
    {
      cwd = install,
      input,
      status,
      bin = "markdown-quality",
      encoding = "utf8",
    } = {},
  ) {
    const result = spawnSync(
      process.execPath,
      [npmCli, "exec", "--offline", "--yes=false", "--", bin, ...args],
      {
        cwd,
        env,
        input,
        encoding,
        timeout: 120_000,
        maxBuffer: 16_777_216,
        windowsHide: true,
      },
    );
    assert.equal(result.error, undefined, String(result.error));
    if (status !== undefined)
      assert.equal(
        result.status,
        status,
        `${args.join(" ")}\n${result.stdout}\n${result.stderr}`,
      );
    cases.push({ command: [bin, ...args], exit: result.status });
    return result;
  }
  const historicalJson = (args, options) => {
    assert.notEqual(backend, "first-party");
    const result = npmExec(args, options);
    return JSON.parse(result.stdout);
  };
  const scenario = (files) => {
    resetFixture(root, keep);
    writeFixture(root, files);
  };
  const read = (path) => readFileSync(join(root, path), "utf8");
  const summary = () => ({
    layout: root === install ? "root" : "isolated",
    install: resolve(install),
    commands: cases.length,
    cases,
  });
  // This subset exercises the installed public bin and its packaged formatter.
  const installed = JSON.parse(
    readFileSync(
      join(install, "node_modules", ...packageName.split("/"), "package.json"),
    ),
  );
  const { kind, backend } = releaseContract(installed.version);
  assert.equal(installed.name, packageName);
  if (expectedEngine) assert.equal(expectedEngine.backend, backend);
  const current = backend === "first-party";
  const identity = expectedEngine ?? engineIdentity;
  if (current) {
    assert.equal(identity.version, installed.version);
    assert.equal(
      npmExec(["-v"], { status: 0 }).stdout,
      installed.version + "\n",
    );
    for (const args of [[], ["--help"], ["-h"]]) {
      const help = npmExec(args, { status: 0 });
      assert.equal(help.stderr, "");
      assert.match(help.stdout, /^Usage: markdown-quality </u);
    }
    for (const command of [
      "check",
      "inspect",
      "inspect-profile",
      "format",
      "normalize",
    ]) {
      const help = npmExec([command, "--help"], { status: 0 });
      assert.ok(
        help.stdout.startsWith("Usage: markdown-quality " + command + " "),
      );
      assert.doesNotMatch(help.stdout, /--json\b|--stdin-request/u);
    }
    const bin = "markdown-quality-qualify-git";
    assertInstalledBin(install, packageName, bin, "qualify-git-cli.js");
    for (const flag of ["--version", "-v"])
      assert.equal(
        npmExec([flag], { bin, status: 0 }).stdout,
        installed.version + "\n",
      );
    for (const args of [[], ["--help"], ["-h"]])
      assert.match(
        npmExec(args, { bin, status: 0 }).stdout,
        /markdown-quality-qualify-git/u,
      );
  }

  /** Bind the current package's real stdout bytes to this request and producer exit. */
  function events(
    operation,
    controls,
    files,
    terminal,
    { status = 0, input, directory = rootArgument } = {},
  ) {
    assert.ok(current);
    const requestId = "consumer-" + cases.length;
    const args = [
      operation,
      "--root",
      directory,
      "--ndjson",
      "--request-id",
      requestId,
      ...controls,
      ...(files ? ["--", ...files] : []),
    ];
    const result = npmExec(args, { input, status, encoding: null });
    const options = {
      status: result.status,
      complete: true,
      requestId,
      operation,
      ...(files && { files }),
    };
    const records = validateMarkdownStream(result.stdout, options);
    assert.deepEqual(records[0].engine, identity);
    assert.equal(records.at(-1).type, terminal);
    assert.equal(records.at(-1).completeRepositoryCheck, false);
    return records;
  }
  const expectedVersion = expectedResultVersion(
    installed.version,
    kind === "core-only"
      ? JSON.parse(
          readFileSync(
            join(
              install,
              "node_modules",
              ...packageName.split("/"),
              "schemas",
              "result.schema.json",
            ),
          ),
        )
      : undefined,
  );
  assert.equal(
    npmExec(["--version"], { status: 0 }).stdout,
    installed.version + "\n",
  );
  if (!current) npmExec(["format", "--help"], { status: 0 });
  // Compare disk effects independently of the installed command's own receipts.
  function fileState(path) {
    const { dev, ino, mtimeNs, ctimeNs } = lstatSync(join(root, path), {
      bigint: true,
    });
    return { dev, ino, mtimeNs, ctimeNs };
  }
  function namedTransform(operation, original, expected, terminal) {
    const peer = "_Caf" + D + "_\n";
    scenario({ "a.md": original, "peer.md": peer });
    const sibling = fileState("peer.md");
    const selected = fileState("a.md");
    function checkDisk(bytes, unchanged) {
      assert.equal(read("peer.md"), peer);
      assert.deepEqual(fileState("peer.md"), sibling);
      assert.equal(read("a.md"), bytes);
      if (unchanged) assert.deepEqual(fileState("a.md"), unchanged);
    }
    if (operation === "format") {
      npmExec(["format", "--write", "--root", rootArgument], { status: 2 });
      checkDisk(original, selected);
      npmExec(["format", "--root", rootArgument, "--", "a.md"], { status: 2 });
      checkDisk(original, selected);
    }
    const preview = events(operation, ["--dry-run"], ["a.md"], terminal);
    checkDisk(original, selected);
    assert.equal(preview.at(-1).writtenPathCount, "0");
    const apply = () =>
      events(operation, ["--write"], ["a.md"], "write-terminal");
    const write = apply();
    checkDisk(expected);
    assert.deepEqual(
      write.filter((e) => e.type === "written").map((e) => [e.path, e.sha256]),
      [["a.md", hash(expected)]],
    );
    assert.equal(write.at(-1).changedPathCount, "1");
    assert.equal(write.at(-1).writtenPathCount, "1");
    const repaired = fileState("a.md");
    const repeat = apply();
    checkDisk(expected, repaired);
    assert.equal(repeat.at(-1).changedPathCount, "0");
    assert.equal(repeat.at(-1).writtenPathCount, "0");
    assert.ok(!repeat.some((e) => e.type === "written"));
    return { preview, write };
  }
  if (current) {
    const original = "_text_\n";
    const expected = "*text*\n";
    const { preview, write } = namedTransform(
      "format",
      original,
      expected,
      "format-preview-terminal",
    );
    for (const stream of [preview, write]) {
      const source = stream.find((e) => e.type === "source");
      assert.equal(source.path, "a.md");
      assert.equal(source.sha256, hash(original));
      assert.equal(source.byteLength, String(Buffer.byteLength(original)));
      const candidate = stream.find((e) => e.type === "candidate");
      assert.equal(candidate.path, "a.md");
      assert.equal(candidate.sourceSha256, hash(original));
      assert.equal(candidate.candidateSha256, hash(expected));
      assert.equal(
        candidate.candidateByteLength,
        String(Buffer.byteLength(expected)),
      );
      assert.equal(candidate.changed, true);
      assert.equal(stream.at(-1).changedPathCount, "1");
      assert.equal(stream.at(-1).findingCount, "0");
    }

    // Individually legal records cannot authorize contradictory effects or a different producer exit.
    const options = {
      status: 0,
      complete: true,
      requestId: write[0].requestId,
      operation: "format",
      files: ["a.md"],
    };
    const encode = (stream) =>
      Buffer.from(stream.map((e) => JSON.stringify(e) + "\n").join(""));
    validateMarkdownStream(encode(write), options);
    for (const mutate of [
      (stream) =>
        (stream.find((e) => e.type === "candidate").candidateSha256 =
          hash(original)),
      (stream) => (stream.find((e) => e.type === "written").path = "peer.md"),
      (stream) => (stream.at(-1).writtenPathCount = "0"),
      (stream) => (stream.at(-1).requestId = "other"),
      (stream) => stream.pop(),
    ]) {
      const changed = structuredClone(write);
      mutate(changed);
      for (const record of changed) validateMarkdownEvent(record);
      assert.throws(() => validateMarkdownStream(encode(changed), options));
    }
    assert.throws(() =>
      validateMarkdownStream(encode(write), { ...options, status: 1 }),
    );
  } else {
    scenario({ "a.md": "_text_\n", "peer.md": "```\nbad\n```\n" });
    npmExec(["format", "--root", rootArgument, "--", "a.md"], { status: 2 });
    assert.equal(read("a.md"), "_text_\n");
    const formatPreview = historicalJson(
      ["format", "--dry-run", "--root", rootArgument, "--json", "--", "a.md"],
      { status: 0 },
    );
    assert.equal(formatPreview.schemaVersion, expectedVersion);
    if (backend === "wasm") assert.equal(formatPreview.engine.backend, backend);
    assert.equal(formatPreview.documentResults[0].candidate.changed, true);
    assert.equal(read("a.md"), "_text_\n");
    const formatWrite = historicalJson(
      ["format", "--write", "--root", rootArgument, "--json", "--", "a.md"],
      { status: 0 },
    );
    assert.deepEqual(
      formatWrite.documentResults[0].candidate,
      formatPreview.documentResults[0].candidate,
    );
  }
  assert.equal(read("a.md"), "*text*\n");
  if (current) {
    const { preview: normalization } = namedTransform(
      "normalize",
      "Caf" + D + ".\n",
      "Caf" + C + ".\n",
      "normalization-preview-terminal",
    );
    assert.equal(normalization.at(-1).changeCount, "1");
  } else {
    scenario({ "a.md": "Caf" + D + ".\n" });
    const normalizePreview = historicalJson(
      [
        "normalize",
        "--dry-run",
        "--root",
        rootArgument,
        "--json",
        "--",
        "a.md",
      ],
      { status: 0 },
    );
    assert.equal(normalizePreview.operationStatus, "previewed");
    assert.equal(read("a.md"), "Caf" + D + ".\n");
    npmExec(["normalize", "--write", "--root", rootArgument, "--", "a.md"], {
      status: 0,
    });
  }
  assert.equal(read("a.md"), "Caf" + C + ".\n");
  const raw = npmExec(
    [
      "format",
      "--stdin",
      "--stdin-filepath",
      "virtual.md",
      "--root",
      rootArgument,
    ],
    { input: "_buffer_\n", status: 0 },
  );
  assert.equal(raw.stdout, "*buffer*\n");
  assert.ok(!existsSync(join(root, "virtual.md")));
  if (current) {
    const input = "Plain prose.\n";
    const checked = events(
      "check",
      ["--stdin", "--stdin-filepath", "virtual.md"],
      undefined,
      "selection-terminal",
      { input },
    );
    const source = checked.find((e) => e.type === "source");
    assert.equal(source.path, "virtual.md");
    assert.equal(source.sha256, hash(input));
    assert.equal(checked[0].operationScope.kind, "stdin");
  } else {
    const rawCheck = historicalJson(
      [
        "check",
        "--stdin",
        "--stdin-filepath",
        "virtual.md",
        "--root",
        rootArgument,
        "--json",
      ],
      { input: "Plain prose.\n", status: 0 },
    );
    assert.equal(rawCheck.document.path, "virtual.md");
  }
  if (backend === "first-party") {
    const anonymous = npmExec(["format", "--stdin"], {
      input: "_anonymous_\n",
      status: 0,
    });
    assert.equal(anonymous.stdout, "*anonymous*\n");
    const normalized = npmExec(["normalize", "--stdin", "--raw"], {
      input: "Caf" + D + ".\n",
      status: 0,
    });
    assert.equal(normalized.stdout, "Caf" + C + ".\n");
    // Even broad inclusion cannot authorize an arbitrary extensionless write.
    scenario({
      LICENSE: "_legal_\n",
      ".markdown-quality.json": JSON.stringify({ include: ["**/*"] }),
    });
    const named = [
      "format",
      "--write",
      "--root",
      rootArgument,
      "--",
      "LICENSE",
    ];
    npmExec(named, { status: 2 });
    assert.equal(read("LICENSE"), "_legal_\n");
    writeFixture(root, {
      ".markdown-quality.json": JSON.stringify({ include: ["LICENSE"] }),
    });
    npmExec(named, { status: 0 });
    assert.equal(read("LICENSE"), "*legal*\n");
  } else {
    // Published pre-v5 artifacts exposed a second CLI envelope.
    const envelope = historicalJson(
      ["format", "--stdin-request", "--root", rootArgument, "--json"],
      {
        input: JSON.stringify({
          path: "virtual.md",
          requestId: "cli-corpus",
          contentBase64: Buffer.from("_envelope_\n").toString("base64"),
        }),
        status: 0,
      },
    );
    assert.equal(
      Buffer.from(envelope.document.contentBase64, "base64").toString(),
      "*envelope*\n",
    );
  }
  if (selection === "cli") {
    resetFixture(root, keep);
    return summary();
  }

  // Clean input, literal names and explicit empty selection.
  scenario({
    "README.md": "# Fixture\n\nPlain prose.\n",
    "docs/literal [1].md": "# Literal\n\nSee [home](../README.md#fixture).\n",
  });
  // Historical versions discovered files outside Git. Keep those commands
  // intact while the current standalone corpus selects its literal inputs.
  const standalone = (...files) =>
    backend === "first-party" ? ["--", ...files] : [];
  const cleanNames = ["README.md", "docs/literal [1].md"];
  if (backend === "first-party")
    npmExec(["check", "--root", rootArgument], { status: 2 });
  npmExec(["check", "--root", rootArgument, ...standalone(...cleanNames)], {
    status: 0,
  });
  if (current) {
    const inspected = events("inspect", [], cleanNames, "inspection-terminal");
    assert.equal(inspected.at(-1).qualityPassed, null);
    assert.equal(inspected[0].configurationOrigin.kind, "default-absent");
    assert.deepEqual(
      inspected.filter((e) => e.type === "source").map((e) => e.path),
      cleanNames,
    );
  } else {
    const inspected = historicalJson(
      [
        "inspect",
        "--root",
        rootArgument,
        "--json",
        ...standalone(...cleanNames),
      ],
      {
        status: 0,
      },
    );
    assert.equal(inspected.qualityStatus, "not-checked");
    assert.equal(inspected.configurationOrigin.kind, "default-absent");
    assert.deepEqual(inspected.selection.files, [
      "README.md",
      "docs/literal [1].md",
    ]);
  }
  npmExec(["check", "--root", rootArgument, "--", "docs/literal [1].md"], {
    status: 0,
  });
  if (backend === "first-party") {
    npmExec(["check", "--root", rootArgument, "--"], { status: 2 });
  } else {
    const empty = historicalJson(
      ["check", "--root", rootArgument, "--json", "--files-json", "[]"],
      { status: 0 },
    );
    assert.deepEqual(empty.selection.files, []);
  }
  if (root === install) {
    if (backend !== "first-party") {
      const nested = historicalJson(["check", "--json"], {
        cwd: join(root, "docs"),
        status: 0,
      });
      assert.equal(nested.selection.files.length, 2);
    } else {
      // npm may run from the package root. Bind the standalone documents explicitly.
      const nested = events(
        "inspect",
        [],
        ["literal [1].md"],
        "inspection-terminal",
        { directory: "docs" },
      );
      assert.deepEqual(
        nested.filter((e) => e.type === "source").map((e) => e.path),
        ["literal [1].md"],
      );
    }
  }

  // Formatting drift: format repairs presentation and check then passes.
  scenario({ "a.md": "# A\n\n*   item\n" });
  npmExec(["check", "--root", rootArgument, ...standalone("a.md")], {
    status: 1,
  });
  npmExec(["format", "--write", "--root", rootArgument, "--", "a.md"], {
    status: 0,
  });
  assert.equal(read("a.md"), "# A\n\n- item\n");
  npmExec(["check", "--root", rootArgument, ...standalone("a.md")], {
    status: 0,
  });

  // NFC drift: check fails, preview writes nothing, normalize repairs it.
  scenario({ "a.md": `# A\n\nCaf${D} prose.\n` });
  npmExec(["check", "--root", rootArgument, ...standalone("a.md")], {
    status: 1,
  });
  if (current) {
    const preview = events(
      "normalize",
      ["--dry-run"],
      ["a.md"],
      "normalization-preview-terminal",
    );
    const edits = preview.filter(
      (e) => e.type === "normalization-preview-change",
    );
    assert.equal(edits.length, 1);
    assert.equal(edits[0].sourceSha256, hash(read("a.md")));
    assert.equal(edits[0].beforeSha256, hash(D));
    assert.equal(edits[0].afterSha256, hash(C));
  } else {
    const preview = historicalJson(
      [
        "normalize",
        "--root",
        rootArgument,
        "--dry-run",
        "--json",
        "--",
        "a.md",
      ],
      { status: 0 },
    );
    assert.equal(preview.operationStatus, "previewed");
    assert.equal(preview.proposedChanges.length, 1);
  }
  assert.equal(read("a.md"), `# A\n\nCaf${D} prose.\n`);
  npmExec(["normalize", "--write", "--root", rootArgument, "--", "a.md"], {
    status: 0,
  });
  assert.equal(read("a.md"), `# A\n\nCaf${C} prose.\n`);
  npmExec(["check", "--root", rootArgument, ...standalone("a.md")], {
    status: 0,
  });

  // Combined drift in both repair orders.
  for (const order of [
    ["format", "normalize"],
    ["normalize", "format"],
  ]) {
    scenario({ "a.md": `# A\n\n*   Caf${D}\n` });
    if (current) {
      const first = events(order[0], ["--write"], ["a.md"], "write-terminal");
      assert.equal(first.at(-1).contractSatisfied, true);
      assert.equal(first.at(-1).qualityPassed, false);
      assert.deepEqual(
        first.filter((e) => e.type === "diagnostic").map((e) => e.rule),
        [order[0] === "format" ? "quality/non-nfc-prose" : "layout"],
      );
    } else {
      npmExec([order[0], "--write", "--root", rootArgument, "--", "a.md"], {
        status: 0,
      });
    }
    npmExec(["check", "--root", rootArgument, ...standalone("a.md")], {
      status: 1,
    });
    npmExec([order[1], "--write", "--root", rootArgument, "--", "a.md"], {
      status: 0,
    });
    npmExec(["check", "--root", rootArgument, ...standalone("a.md")], {
      status: 0,
    });
    assert.equal(read("a.md"), `# A\n\n- Caf${C}\n`);
  }

  // Anchor changes need --update-links and repair selected local references.
  scenario({
    "a.md": `# Caf${D}\n`,
    "b.md": `# B\n\nSee [a](a.md#caf${D}).\n`,
  });
  npmExec(
    ["normalize", "--write", "--root", rootArgument, "--", "a.md", "b.md"],
    { status: 1 },
  );
  if (current) {
    // Discovery of an incoming link cannot authorize writing the unselected backlink.
    const rejected = events(
      "normalize",
      ["--update-links", "--write"],
      ["a.md"],
      "write-failure",
      { status: 1 },
    );
    assert.ok(
      rejected.some(
        (e) => e.type === "refusal" && e.code === "OUT_OF_SCOPE_REFERENCE",
      ),
    );
    assert.equal(rejected.at(-1).writtenPathCount, "0");
    assert.equal(read("a.md"), "# Caf" + D + "\n");
    assert.equal(read("b.md"), "# B\n\nSee [a](a.md#caf" + D + ").\n");
    const anchors = events(
      "normalize",
      ["--update-links", "--dry-run"],
      ["a.md", "b.md"],
      "normalization-preview-terminal",
    );
    assert.equal(anchors.filter((e) => e.type === "anchor-change").length, 1);
    assert.equal(
      anchors.at(-1).backlinkCoverage.externalReferences,
      "unverified",
    );
  } else {
    const anchors = historicalJson(
      [
        "normalize",
        "--root",
        rootArgument,
        "--update-links",
        "--dry-run",
        "--json",
        "--",
        "a.md",
        "b.md",
      ],
      { status: 0 },
    );
    assert.equal(anchors.anchorChanges.length, 1);
    assert.equal(anchors.backlinkCoverage.externalReferences, "unverified");
  }
  assert.equal(read("b.md"), `# B\n\nSee [a](a.md#caf${D}).\n`);
  npmExec(
    [
      "normalize",
      "--write",
      "--root",
      rootArgument,
      "--update-links",
      "--",
      "a.md",
      "b.md",
    ],
    {
      status: 0,
    },
  );
  assert.equal(read("b.md"), `# B\n\nSee [a](a.md#caf${C}).\n`);
  npmExec(["check", "--root", rootArgument, ...standalone("a.md", "b.md")], {
    status: 0,
  });

  // Sparse overrides, cross-document fragments and invalid input.
  scenario({
    ".markdown-quality.json": JSON.stringify({
      exclude: ["drafts/**"],
      syntax: { frontmatter: "toml" },
      lint: { "quality/long-prose-line": "off" },
    }),
    "a.md": "+++\ntitle = 'A'\n+++\n\n# A\n\nSee [b](b.md#missing).\n",
    "b.md": "# B\n",
    "drafts/c.md": "Bare https://example.invalid/draft\n",
  });
  if (current) {
    const sparse = events("check", [], ["a.md", "b.md"], "selection-terminal", {
      status: 1,
    });
    assert.deepEqual(
      sparse.filter((e) => e.type === "diagnostic").map((e) => e.rule),
      ["quality/unresolved-local-fragment"],
    );
    assert.equal(sparse[0].configurationOrigin.kind, "file");
    assert.equal(sparse.at(-1).findingCount, "1");
    assert.equal(sparse.at(-1).contractSatisfied, false);
  } else {
    const sparse = historicalJson(
      [
        "check",
        "--root",
        rootArgument,
        "--json",
        ...standalone("a.md", "b.md"),
      ],
      {
        status: 1,
      },
    );
    assert.deepEqual(
      sparse.diagnostics.map((d) => d.rule),
      ["quality/unresolved-local-fragment"],
    );
    assert.equal(sparse.configurationOrigin.kind, "file");
  }
  scenario({ "bad.md": Buffer.from([0xff]) });
  npmExec(["check", "--root", rootArgument, ...standalone("bad.md")], {
    status: 2,
  });

  // Exercise persisted opt-in, invocation controls, finite and null bounds.
  scenario({
    ".markdown-quality-execution.json": JSON.stringify({
      resourceLimitMode: "unlimited",
    }),
    "a.md": "# A\n\nPlain prose.\n",
  });
  if (current) {
    const unlimited = events(
      "inspect-profile",
      [],
      undefined,
      "inspection-terminal",
    );
    assert.equal(
      unlimited.find((e) => e.type === "profile-inspection").resourceLimitMode,
      "unlimited",
    );
    assert.equal(
      unlimited[0].limits.find((limit) => limit.name === "maxSourceBytes")
        .value,
      null,
    );
    const human = npmExec(["inspect-profile", "--root", rootArgument], {
      status: 0,
    });
    assert.equal(human.stdout, "");
    assert.ok(human.stderr.trim());
  } else {
    const unlimited = historicalJson(
      ["inspect", "--root", rootArgument, "--json", ...standalone("a.md")],
      {
        status: 0,
      },
    );
    assert.equal(unlimited.resourcePolicy.resourceLimitMode, "unlimited");
  }
  scenario({
    "profile.json": JSON.stringify({ analyzerLimits: { maxDocumentBytes: 1 } }),
    "a.md": "# A\n\nPlain prose.\n",
  });
  npmExec(
    [
      "check",
      "--root",
      rootArgument,
      "--execution-profile",
      "profile.json",
      ...standalone("a.md"),
    ],
    {
      status: 2,
    },
  );
  writeFixture(root, {
    "profile.json": JSON.stringify({
      analyzerLimits: { maxDocumentBytes: null },
    }),
  });
  npmExec(
    [
      "check",
      "--root",
      rootArgument,
      "--execution-profile",
      "profile.json",
      ...standalone("a.md"),
    ],
    {
      status: 0,
    },
  );
  if (current) {
    const flagged = events(
      "inspect",
      ["--no-capacity-limits", "--no-runtime-controls"],
      ["a.md"],
      "inspection-terminal",
    );
    assert.equal(
      flagged[0].limits.find((limit) => limit.name === "maxSourceBytes").value,
      null,
    );
  } else {
    const flagged = historicalJson(
      [
        "inspect",
        "--root",
        rootArgument,
        "--resource-limit-mode",
        "unlimited",
        "--json",
        ...standalone("a.md"),
      ],
      { status: 0 },
    );
    assert.equal(flagged.configuration.analyzerLimits.maxDocumentBytes, null);
  }

  if (backend === "first-party") {
    // A virtual filter returns only the prepared source, never a checkout write.
    const logical = npmExec(
      [
        "format",
        "--stdin",
        "--stdin-filepath",
        "generated.md",
        "--root",
        rootArgument,
      ],
      { input: "# G\n\n*   item\n", status: 0 },
    );
    assert.equal(logical.stdout, "# G\n\n- item\n");
  } else {
    // Bounded logical stdin framing formats supplied bytes without checkout writes.
    const logical = historicalJson(
      ["format", "--stdin-request", "--root", rootArgument, "--json"],
      {
        input: JSON.stringify({
          path: "generated.md",
          requestId: "minimal",
          contentBase64: Buffer.from("# G\n\n*   item\n").toString("base64"),
        }),
        status: 0,
      },
    );
    assert.equal(
      Buffer.from(logical.document.contentBase64, "base64").toString(),
      "# G\n\n- item\n",
    );
  }
  assert.ok(!existsSync(join(root, "generated.md")));
  resetFixture(root, keep);
  return {
    layout: root === install ? "root" : "isolated",
    install: resolve(install),
    commands: cases.length,
    cases,
  };
}
