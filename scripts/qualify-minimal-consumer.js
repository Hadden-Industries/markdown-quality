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
import { npmCliPath } from "./commands.js";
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
function assertInstalledBin(install, packageName) {
  const bin = join(install, "node_modules", ".bin");
  const cli = realpathSync(
    join(install, "node_modules", ...packageName.split("/"), "src", "cli.js"),
  );
  if (process.platform === "win32") {
    // npm's cmd shim names the target relative to its own .bin directory.
    const shim = readFileSync(join(bin, "markdown-quality.cmd"), "utf8");
    const target = /"%dp0%\\([^"]+\\src\\cli\.js)"/u.exec(shim)?.[1];
    assert.ok(target, "Windows shim names the packaged CLI");
    assert.equal(realpathSync(join(bin, ...target.split("\\"))), cli);
  } else {
    const link = join(bin, "markdown-quality");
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

/** Run the exact public command shapes; return the evidence summary. */
export function qualifyMinimalConsumer({
  install,
  root = install,
  packageName = "@hadden-industries/markdown-quality",
  environment = process.env,
  npmCli = environment.MARKDOWN_QUALITY_CONSUMER_NPM ?? npmCliPath(),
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
  assertInstalledBin(install, packageName);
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
    ...environment,
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
  };
  const cases = [];
  function npmExec(args, { cwd = install, input, status } = {}) {
    const result = spawnSync(
      process.execPath,
      [
        npmCli,
        "exec",
        "--offline",
        "--yes=false",
        "--",
        "markdown-quality",
        ...args,
      ],
      {
        cwd,
        env,
        input,
        encoding: "utf8",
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
    cases.push({ command: ["markdown-quality", ...args], exit: result.status });
    return result;
  }
  const json = (args, options) => {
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
  npmExec(["format", "--help"], { status: 0 });
  scenario({ "a.md": "_text_\n", "peer.md": "```\nbad\n```\n" });
  if (backend === "first-party") {
    npmExec(["format", "--write", "--root", rootArgument], { status: 2 });
    assert.equal(read("a.md"), "_text_\n");
    assert.equal(read("peer.md"), "```\nbad\n```\n");
  }
  npmExec(["format", "--root", rootArgument, "--", "a.md"], { status: 2 });
  assert.equal(read("a.md"), "_text_\n");
  const formatPreview = json(
    ["format", "--dry-run", "--root", rootArgument, "--json", "--", "a.md"],
    { status: 0 },
  );
  assert.equal(formatPreview.schemaVersion, expectedVersion);
  if (backend === "wasm") assert.equal(formatPreview.engine.backend, backend);
  if (backend === "first-party") {
    const identity =
      expectedEngine ??
      (installed.version === engineIdentity.version
        ? engineIdentity
        : undefined);
    assert.ok(
      identity,
      "First-party recipient requires its qualified engine identity",
    );
    assert.equal(identity.version, installed.version);
    assert.deepEqual(formatPreview.engine, identity);
  }
  assert.equal(formatPreview.documentResults[0].candidate.changed, true);
  assert.equal(read("a.md"), "_text_\n");
  const formatWrite = json(
    ["format", "--write", "--root", rootArgument, "--json", "--", "a.md"],
    { status: 0 },
  );
  assert.deepEqual(
    formatWrite.documentResults[0].candidate,
    formatPreview.documentResults[0].candidate,
  );
  assert.equal(read("a.md"), "*text*\n");
  scenario({ "a.md": "Caf" + D + ".\n" });
  const normalizePreview = json(
    ["normalize", "--dry-run", "--root", rootArgument, "--json", "--", "a.md"],
    { status: 0 },
  );
  assert.equal(normalizePreview.operationStatus, "previewed");
  assert.equal(read("a.md"), "Caf" + D + ".\n");
  npmExec(["normalize", "--write", "--root", rootArgument, "--", "a.md"], {
    status: 0,
  });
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
  const rawCheck = json(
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
  if (backend === "first-party") {
    const anonymous = npmExec(["format", "--stdin"], {
      input: "_anonymous_\n",
      status: 0,
    });
    assert.equal(anonymous.stdout, "*anonymous*\n");
  } else {
    // Published pre-v5 artifacts exposed a second CLI envelope.
    const envelope = json(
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
  const inspected = json(
    ["inspect", "--root", rootArgument, "--json", ...standalone(...cleanNames)],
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
  npmExec(["check", "--root", rootArgument, "--", "docs/literal [1].md"], {
    status: 0,
  });
  if (backend === "first-party") {
    npmExec(["check", "--root", rootArgument, "--"], { status: 2 });
  } else {
    const empty = json(
      ["check", "--root", rootArgument, "--json", "--files-json", "[]"],
      { status: 0 },
    );
    assert.deepEqual(empty.selection.files, []);
  }
  if (root === install) {
    if (backend !== "first-party") {
      const nested = json(["check", "--json"], {
        cwd: join(root, "docs"),
        status: 0,
      });
      assert.equal(nested.selection.files.length, 2);
    } else {
      // npm may run from the package root. Bind the standalone documents explicitly.
      const nested = json(
        ["inspect", "--json", "--root", "docs", "--", "literal [1].md"],
        {
          cwd: install,
          status: 0,
        },
      );
      assert.deepEqual(nested.selection.files, ["literal [1].md"]);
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
  const preview = json(
    ["normalize", "--root", rootArgument, "--dry-run", "--json", "--", "a.md"],
    { status: 0 },
  );
  assert.equal(preview.operationStatus, "previewed");
  assert.equal(preview.proposedChanges.length, 1);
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
    npmExec([order[0], "--write", "--root", rootArgument, "--", "a.md"], {
      status: 0,
    });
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
  const anchors = json(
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
  const sparse = json(
    ["check", "--root", rootArgument, "--json", ...standalone("a.md", "b.md")],
    {
      status: 1,
    },
  );
  assert.deepEqual(
    sparse.diagnostics.map((d) => d.rule),
    ["quality/unresolved-local-fragment"],
  );
  assert.equal(sparse.configurationOrigin.kind, "file");
  scenario({ "bad.md": Buffer.from([0xff]) });
  npmExec(["check", "--root", rootArgument, ...standalone("bad.md")], {
    status: 2,
  });

  // Resource controls: persisted opt-in, one-flag override, finite and null bounds.
  scenario({
    ".markdown-quality-execution.json": JSON.stringify({
      resourceLimitMode: "unlimited",
    }),
    "a.md": "# A\n\nPlain prose.\n",
  });
  const unlimited = json(
    ["inspect", "--root", rootArgument, "--json", ...standalone("a.md")],
    {
      status: 0,
    },
  );
  assert.equal(unlimited.resourcePolicy.resourceLimitMode, "unlimited");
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
  const flagged = json(
    [
      "inspect",
      "--root",
      rootArgument,
      ...(backend === "first-party"
        ? ["--no-capacity-limits", "--no-runtime-controls"]
        : ["--resource-limit-mode", "unlimited"]),
      "--json",
      ...standalone("a.md"),
    ],
    { status: 0 },
  );
  assert.equal(flagged.configuration.analyzerLimits.maxDocumentBytes, null);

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
    const logical = json(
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
