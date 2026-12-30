// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  symlinkSync,
  readdirSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { npmCliPath, npmCommand } from "../scripts/commands.js";
import { checkLinks, parse } from "../src/analysis.js";
import { digest, metadata } from "../src/contracts.js";
import { resultSchemaVersion } from "../src/result-construction.js";
import { qualifyRuntime } from "../scripts/qualify-runtime.js";
import {
  readInstalledLayoutEvidence,
  verifyInstalledCommands,
} from "../scripts/installed-layout-evidence.js";
import { installedFixture } from "./release-payload-fixture.js";
import { verifyCoreTree } from "../scripts/qualify-distribution-sbom.js";
import {
  expectedResultVersion,
  layoutNpmEnvironment,
  qualifyMinimalConsumer,
} from "../scripts/qualify-minimal-consumer.js";
import {
  katexNoticePath,
  verifyRecipientAudit,
} from "../scripts/qualify-release-security.js";
import { verifyKaTeXReachability } from "./fixtures/katex-consumer-probe.mjs";
import { engineIdentity, engineSources } from "../src/engine-identity.js";
import { verifyFirstPartyArchiveInventory } from "../scripts/bundled-dependencies.js";
import {
  acceptanceLayouts,
  frozenCoreAvailable,
  historicalNativeAvailable,
  readAcceptanceCore,
  readHistoricalNative,
  retainedAcceptanceDirectory,
} from "./frozen-core-consumer.js";

function installedNpm(temp, layout) {
  const home = join(temp, "home-" + layout);
  mkdirSync(home);
  return {
    environment: layoutNpmEnvironment(home, process.env),
    npmCli: process.env.MARKDOWN_QUALITY_CONSUMER_NPM ?? npmCliPath(),
  };
}

for (const layout of ["root", "isolated"])
  test(
    layout + " installed npm exec keeps host markers out of the child",
    (t) => {
      const temp = mkdtempSync(join(tmpdir(), "markdown-quality-child-"));
      t.after(() => rmSync(temp, { recursive: true, force: true }));
      const root = join(temp, layout);
      const install =
        layout === "root" ? root : join(root, "tooling", "markdown");
      const home = join(temp, "home-" + layout);
      const bin = join(install, "node_modules", ".bin", "markdown-quality");
      const cli = join(install, "node_modules", "fixture", "src", "cli.js");
      mkdirSync(home);
      mkdirSync(dirname(bin), { recursive: true });
      mkdirSync(dirname(cli), { recursive: true });
      writeFileSync(
        join(install, "package.json"),
        JSON.stringify({ dependencies: { fixture: metadata.version } }),
      );
      writeFileSync(
        join(install, "node_modules", "fixture", "package.json"),
        JSON.stringify({ name: "fixture", version: metadata.version }),
      );
      writeFileSync(cli, "");
      if (process.platform === "win32")
        writeFileSync(bin + ".cmd", '"%dp0%\\..\\fixture\\src\\cli.js"');
      else symlinkSync(cli, bin);
      // Observe the first real spawn without installing packages or running the corpus.
      const npmCli = join(temp, "observe.cjs");
      const observed = join(temp, "observed.json");
      writeFileSync(
        npmCli,
        String.raw`
      const { HOME, USERPROFILE, NPM_CONFIG_CACHE, NPM_CONFIG_USERCONFIG,
        NPM_CONFIG_GLOBALCONFIG, NPM_CONFIG_IGNORE_SCRIPTS, PATH, TEMP,
        MQ_TEST_MARKER } = process.env;
      require("node:fs").writeFileSync(require("node:path").join(__dirname, "observed.json"),
        JSON.stringify({ HOME, USERPROFILE, NPM_CONFIG_CACHE, NPM_CONFIG_USERCONFIG,
          NPM_CONFIG_GLOBALCONFIG, NPM_CONFIG_IGNORE_SCRIPTS, PATH, TEMP,
          MQ_TEST_MARKER, args: process.argv.slice(2) }));
      process.exitCode = 42;
    `,
      );
      const settings = {
        PATH: "fixture-path",
        TEMP: temp,
        HOME: home,
        USERPROFILE: home,
        NPM_CONFIG_USERCONFIG: join(home, "npmrc"),
        NPM_CONFIG_GLOBALCONFIG: join(home, "global-npmrc"),
        NPM_CONFIG_CACHE: join(home, "cache"),
      };
      const environment = {
        ...settings,
        MQ_TEST_MARKER: "host-only",
        NPM_CONFIG_USERCONFIG: "ambient-npmrc",
      };
      assert.throws(
        () =>
          qualifyMinimalConsumer({
            install,
            root,
            packageName: "fixture",
            environment,
            npmCli,
          }),
        { actual: 42, expected: 0 },
      );
      const child = JSON.parse(readFileSync(observed));
      assert.equal(child.MQ_TEST_MARKER, undefined);
      assert.deepEqual(child, {
        ...settings,
        NPM_CONFIG_IGNORE_SCRIPTS: "true",
        args: [
          "exec",
          "--offline",
          "--yes=false",
          "--",
          "markdown-quality",
          "-v",
        ],
      });
    },
  );

test("consumer results follow the installed artifact contract for either acquisition route", () => {
  const read = (name) =>
    JSON.parse(
      readFileSync(new URL("../schemas/" + name + ".json", import.meta.url)),
    );
  const live = read("result.schema");
  assert.equal(
    expectedResultVersion(metadata.version, live),
    resultSchemaVersion,
  );
  for (const version of ["4.0.0", "4.0.1"]) {
    const published = read("published/" + version);
    assert.equal(expectedResultVersion(version, published), 6);
    published.properties.schemaVersion.const = 7;
    assert.throws(() => expectedResultVersion(version, published));
  }
  assert.throws(() =>
    expectedResultVersion(metadata.version, read("published/4.0.1")),
  );
  assert.equal(expectedResultVersion("3.0.1"), 5);
});

test("installed readback requires current commands and exits even when the receipt count is unchanged", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "markdown-quality-readback-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const inputs = {
    directory,
    node: process.version,
    platform: process.platform + "-x64",
    engine: engineIdentity,
    core: {
      package: metadata.name,
      files: [],
      sha256: "a".repeat(64),
      integrity: "sha512-test",
    },
    receipt: { lockSha256: "b".repeat(64), manifestSha256: "c".repeat(64) },
    release: { version: "5.0.0", source: { head: "d".repeat(40) } },
  };
  const context = { ...inputs, qualificationFormat: 4 };
  const legacy = {
    ...inputs,
    release: { ...inputs.release, version: "4.0.1" },
    engine: { backend: "wasm" },
  };
  for (const layout of ["root", "isolated"]) {
    const historical = installedFixture(layout, legacy);
    assert.equal(historical.cli.receipts.length, 6);
    assert.deepEqual(
      readInstalledLayoutEvidence(layout, {
        ...legacy,
        qualificationFormat: 3,
      }),
      historical,
    );
    assert.throws(
      () =>
        readInstalledLayoutEvidence(layout, {
          ...legacy,
          qualificationFormat: 4,
        }),
      { actual: 3, expected: 4 },
    );
    const proof = installedFixture(layout, inputs);
    assert.equal(proof.cli.receipts.length, 6);
    const path = join(
      directory,
      context.platform,
      process.versions.node,
      layout,
      "package/installed.json",
    );
    const original = JSON.parse(readFileSync(path));
    for (const operation of ["format", "normalize"]) {
      const commands = structuredClone(original.commands);
      const writes = commands.filter(
        ({ command }) =>
          command[1] === operation &&
          command.includes("--write") &&
          command.at(-1) === "a.md" &&
          !command.includes("--update-links"),
      );
      assert.equal(writes.length, 2);
      // A later matching write cannot replace the immediate repeat.
      const later = structuredClone(writes[1]);
      later.command[6] = "consumer-" + commands.length;
      commands.push(later);
      writes[1].command.splice(-1, 1, "peer.md");
      assert.throws(
        () => verifyInstalledCommands(layout, commands),
        /missing installed command repeat/iu,
        layout + " " + operation,
      );
    }
    const extra = (command, exit) =>
      verifyInstalledCommands(layout, [
        ...original.commands,
        { command, exit },
      ]);
    const check = ["markdown-quality", "check"];
    for (const [option, value] of [
      ["--reconcile-inventory", "git"],
      ["--no-analyzer-limits"],
      ["--max-output-bytes", "1"],
      ["--json"],
      ["--files-json", "[]"],
      ["--stdin-request"],
      ["--resource-limit-mode", "unlimited"],
      ["--no-limits"],
      ["--native-archive-sha256", "a".repeat(64)],
    ]) {
      const prefix =
        option === "--native-archive-sha256"
          ? ["markdown-quality-qualify-git"]
          : check;
      for (const spelling of [
        value ? [option, value] : [option],
        [option + "=" + (value ?? "true")],
      ]) {
        const command = [...prefix, ...spelling];
        for (const exit of [0, 1]) {
          assert.throws(
            () => extra(command, exit),
            /installed command/iu,
            command.join(" "),
          );
          extra([...check, "--", ...spelling], exit);
        }
        extra(command, 2);
      }
    }
    extra([...check, "--request-id=--json", "--max-tool-output-bytes=1024"], 0);
    extra([...check, "--no-capacity-limits", "--no-runtime-controls"], 0);
    extra([...check, "--", "a.md", "--ndjson"], 0);
    extra([...check, "--root", ".", "--ndjson", "--json"], 2);
    for (const mutate of [
      (cases) =>
        cases.fill({
          command: ["markdown-quality", "check", "--json"],
          exit: 0,
        }),
      (cases) =>
        cases
          .find(
            ({ command }) =>
              command[1] === "inspect-profile" && command.includes("--ndjson"),
          )
          .command.push("--json"),
      (cases) =>
        cases
          .find(
            ({ command }) =>
              command[0] === "markdown-quality-qualify-git" &&
              command[1] === "--version",
          )
          .command.shift(),
      (cases) =>
        (cases.find(({ command }) => command.includes("--update-links")).exit =
          0),
      (cases) =>
        (cases.find(
          ({ command }) =>
            command[1] === "format" && command.includes("--ndjson"),
        ).command[1] = "normalize"),
      (cases) =>
        (cases.find(
          ({ command }) =>
            command[1] === "check" && command.includes("--ndjson"),
        ).command[3] = "wrong-root"),
      (cases) =>
        cases
          .find(
            ({ command }) =>
              command[1] === "inspect" && command.includes("--ndjson"),
          )
          .command.splice(5, 2),
      (cases) =>
        cases.push({
          command: ["markdown-quality", "check", "--json"],
          exit: 0,
        }),
    ]) {
      const changed = structuredClone(original);
      mutate(changed.commands);
      writeFileSync(path, JSON.stringify(changed));
      assert.throws(
        () => readInstalledLayoutEvidence(layout, context),
        /installed command/iu,
      );
    }
  }
});

/** Emit live phase boundaries even while a synchronous child command blocks. */
function phase(name, operation) {
  const started = performance.now();
  writeSync(2, JSON.stringify({ packagingPhase: name, event: "start" }) + "\n");
  try {
    return operation();
  } finally {
    // End records duration, not success; the original exception still fails the test.
    writeSync(
      2,
      JSON.stringify({
        packagingPhase: name,
        event: "end",
        elapsedMs: Math.round(performance.now() - started),
      }) + "\n",
    );
  }
}

function hasVisibleText(node) {
  if (["text", "inlineCode"].includes(node.type)) return /\S/u.test(node.value);
  return node.children?.some(hasVisibleText) ?? false;
}

function visibleNoticeLink(readme, url) {
  return parse(readme).children.some(
    (block) =>
      block.type === "paragraph" &&
      block.children.every(({ type }) => type !== "html") &&
      block.children.some(
        (node) =>
          node.type === "link" && node.url === url && hasVisibleText(node),
      ),
  );
}

test("the advisory reference is a link in the README's visible prose", () => {
  const url = "https://example.test/advisory.md";
  const link = `[KaTeX advisory](${url})`;
  assert.ok(visibleNoticeLink(`Read the ${link} for details.`, url));
  assert.ok(!visibleNoticeLink(`\`\`\`md\n${link}\n\`\`\``, url));
  assert.ok(!visibleNoticeLink(`<!--\n${link}\n-->`, url));
  assert.ok(!visibleNoticeLink(`\`${link}\``, url));
  assert.ok(!visibleNoticeLink(`[](${url})`, url));
  assert.ok(!visibleNoticeLink(`[ ](${url})`, url));
  assert.ok(visibleNoticeLink(`[**KaTeX advisory**](${url})`, url));
});

test(
  "the same frozen core archive and npm lock install in root and isolated consumers without lifecycle scripts",
  {
    skip:
      !frozenCoreAvailable &&
      "Requires the frozen archive and prepared consumer lock inputs",
  },
  async (t) => {
    const frozen = readAcceptanceCore();
    const { release, core, receipt, env } = frozen;
    assert.equal(release.version, metadata.version);
    verifyFirstPartyArchiveInventory(release, core.files);
    assert.deepEqual(release.engine, engineIdentity);
    assert.deepEqual(release.engineSources, engineSources);
    const temp = mkdtempSync(join(tmpdir(), "markdown-quality-install-"));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    for (const layout of acceptanceLayouts)
      await t.test(layout, () => {
        const root = join(temp, layout);
        const { install, installedCore, toolchain } = phase(
          `${layout} offline install`,
          () => frozen.install(root, layout),
        );
        assert.equal(verifyCoreTree(installedCore, core, release), null);
        const installedFiles = readdirSync(installedCore, {
          recursive: true,
          withFileTypes: true,
        })
          .map((entry) => {
            assert.ok(entry.isFile() || entry.isDirectory(), entry.name);
            return entry.isFile()
              ? relative(installedCore, join(entry.parentPath, entry.name))
                  .split(sep)
                  .join("/")
              : null;
          })
          .filter(Boolean)
          .sort();
        assert.deepEqual(
          installedFiles,
          core.files.map(({ path }) => path).sort(),
        );
        for (const { path, sha256, size } of core.files) {
          const bytes = readFileSync(join(installedCore, path));
          assert.equal(bytes.length, size, path);
          assert.equal(digest(bytes), sha256, path);
        }
        const readInstalled = (path) =>
          JSON.parse(readFileSync(join(installedCore, path)));
        const installed = readInstalled("package.json");
        const lockBytes = readFileSync(join(root, toolchain.lockFile));
        const graph = JSON.parse(
          npmCommand(["ls", "--all", "--json", "--omit=optional"], {
            cwd: install,
            env,
          }),
        );
        assert.equal(installed.version, release.version);
        assert.equal(installed.overrides, undefined);
        assert.equal(installed.bundleDependencies, undefined);
        assert.equal(installed.bundledDependencies, undefined);
        for (const section of [
          "dependencies",
          "devDependencies",
          "optionalDependencies",
          "peerDependencies",
        ])
          assert.deepEqual(Object.keys(installed[section] ?? {}), []);
        assert.deepEqual(Object.keys(JSON.parse(lockBytes).packages).sort(), [
          "",
          "node_modules/" + core.package,
        ]);
        assert.deepEqual(Object.keys(installed.bin).sort(), [
          "markdown-quality",
          "markdown-quality-qualify-git",
        ]);
        assert.deepEqual(
          readInstalled("assets/source-identity.json"),
          release.source,
        );
        assert.deepEqual(Object.keys(graph.dependencies), [core.package]);
        assert.equal(graph.dependencies[core.package].version, release.version);
        assert.deepEqual(
          Object.keys(graph.dependencies[core.package].dependencies ?? {}),
          [],
        );
        for (const file of [
          "README.md",
          "NOTICE",
          "LICENSE",
          "src/engine-identity.js",
        ])
          assert.ok(installedFiles.includes(file), file);
        assert.ok(!installedFiles.some((path) => path.startsWith("docs/")));
        assert.ok(
          installedFiles.every(
            (path) =>
              !/(?:^|\/)(?:test|scripts|node_modules)\/|\.npmrc$|MPL-SOURCE|snapper(?:\.exe|\.toml)$/u.test(
                path,
              ),
          ),
        );
        for (const path of installedFiles.filter((file) =>
          file.endsWith(".md"),
        ))
          assert.deepEqual(
            checkLinks(
              {
                root: installedCore,
                config: {
                  links: { checkLocalTargets: true, rootRelative: "reject" },
                },
              },
              readFileSync(join(installedCore, path), "utf8"),
              path,
            ).diagnostics,
            [],
            path,
          );
        const cli = join(installedCore, "src/cli.js");
        // The current consumer has no math renderer. Check that math-like
        // prose survives a real invocation with the isolated package.
        const math = join(temp, `${layout}-math`);
        mkdirSync(math);
        const expression = "A price is $5 and $x$ is text.\n";
        const formatted = spawnSync(
          process.execPath,
          [
            cli,
            "format",
            "--stdin",
            "--stdin-filepath",
            "math.md",
            "--root",
            math,
          ],
          {
            env,
            input: expression,
            encoding: "utf8",
            windowsHide: true,
            timeout: 30000,
          },
        );
        assert.equal(formatted.status, 0, formatted.stderr);
        assert.equal(formatted.stdout, expression);
        const runtime = phase(`${layout} runtime corpus`, () =>
          qualifyRuntime(cli, root, env, release.engine),
        );
        const minimal = phase(`${layout} dependency-only npm exec`, () =>
          qualifyMinimalConsumer({
            install,
            root,
            packageName: core.package,
            ...installedNpm(temp, layout),
            expectedEngine: release.engine,
          }),
        );
        assert.equal(minimal.layout, layout);
        verifyInstalledCommands(layout, minimal.cases);
        assert.deepEqual(
          readFileSync(join(root, toolchain.lockFile)),
          lockBytes,
        );
        const evidence = {
          layout,
          node: process.version,
          fixture: receipt,
          engine: release.engine,
          runtime,
          commands: minimal.cases,
          installedFiles: core.files,
          graph,
        };
        const output = retainedAcceptanceDirectory(layout, "package");
        if (output)
          writeFileSync(
            join(output, "installed.json"),
            JSON.stringify(evidence, null, 2) + "\n",
            { flag: "wx" },
          );
      });
  },
);

test(
  "historical native packaging keeps both companion archive roles",
  {
    skip:
      !historicalNativeAvailable &&
      "Requires a historical native archive tuple",
  },
  async (t) => {
    const temp = mkdtempSync(join(tmpdir(), "markdown-quality-install-"));
    t.after(() =>
      phase("fixture cleanup", () =>
        rmSync(temp, { recursive: true, force: true }),
      ),
    );
    const { directory: output, release } = readHistoricalNative();
    const producerLock = readFileSync(join(output, "build-package-lock.json"));
    assert.equal(digest(producerLock), release.source.lockSha256);
    const native = release.archives.find(
      (a) => a.name === `${process.platform}-${process.arch}`,
    );
    const core = release.archives.find((a) => a.name === "core");
    assert.ok(core.files.some(({ path }) => path === katexNoticePath));
    assert.ok(
      core.files.every(({ path }) => !path.startsWith("node_modules/")),
      "The core archive must use registry dependencies",
    );
    assert.ok(core.files.every((f) => !f.path.includes(".npmrc")));
    assert.ok(core.files.some((file) => file.path === "assets/.editorconfig"));
    assert.ok(
      core.files.every(
        (file) =>
          !file.path.startsWith("scripts/") &&
          !file.path.startsWith("test/") &&
          !file.path.includes("dependency-cruiser"),
      ),
      "Development graph tooling must stay outside the consumer archive",
    );
    for (const layout of ["root", "isolated"]) {
      const consumer = join(temp, layout);
      mkdirSync(consumer);
      const install =
        layout === "root" ? consumer : join(consumer, "tooling", "markdown");
      mkdirSync(install, { recursive: true });
      writeFileSync(
        join(install, "package.json"),
        JSON.stringify({
          name: "fixture",
          version: "1.0.0",
          private: true,
          dependencies: {
            [core.package]: "file:" + join(output, core.filename),
          },
          optionalDependencies: Object.fromEntries(
            release.archives
              .filter((a) => a.name !== "core")
              .map((a) => [a.package, "file:" + join(output, a.filename)]),
          ),
        }),
      );
      // Fresh acquisition resolves public JS metadata without private credentials.
      // The frozen-lock reinstall and runtime below must work offline.
      phase(`${layout} install`, () =>
        npmCommand(["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
          cwd: install,
        }),
      );
      const lockBefore = readFileSync(join(install, "package-lock.json"));
      const installedCore = join(
        install,
        "node_modules/@hadden-industries/markdown-quality",
      );
      const installedMetadata = JSON.parse(
        readFileSync(join(installedCore, "package.json"), "utf8"),
      );
      assert.equal(installedMetadata.overrides, undefined);
      assert.equal(installedMetadata.bundleDependencies, undefined);
      const installedLock = JSON.parse(lockBefore);
      for (const name of ["eslint", "@eslint/markdown", "katex"]) {
        assert.equal(
          installedLock.packages[`node_modules/${name}`]?.inBundle,
          undefined,
        );
        assert.ok(installedLock.packages[`node_modules/${name}`]?.integrity);
      }
      assert.equal(
        installedLock.packages["node_modules/picomatch"].name,
        "@ryotsu/picomatch",
      );
      npmCommand(["ls", "--all", "--json"], { cwd: install });
      await t.test(`${layout} KaTeX reachability`, () =>
        verifyKaTeXReachability({
          install,
          root: join(temp, `${layout}-math`),
          cli: join(installedCore, "src/cli.js"),
        }),
      );
      await t.test(`${layout} dependency audit`, () => {
        const audit = JSON.parse(
          npmCommand(
            ["audit", "--json", "--ignore-scripts", "--audit-level=none"],
            { cwd: install },
          ),
        );
        verifyRecipientAudit(audit, { lock: installedLock, release });
      });
      assert.equal(
        installedMetadata.dependencies["dependency-cruiser"],
        undefined,
      );
      assert.equal(
        Object.keys(JSON.parse(lockBefore).packages).some((path) =>
          path.endsWith("/dependency-cruiser"),
        ),
        false,
        "Consumer installation must not resolve developer tooling",
      );
      const originalLicense = readFileSync(
        new URL("../LICENSE", import.meta.url),
      );
      assert.deepEqual(
        readFileSync(join(installedCore, "LICENSE")),
        originalLicense,
      );
      assert.deepEqual(
        readFileSync(join(install, "node_modules", native.package, "LICENSE")),
        originalLicense,
      );
      const nativeSpec =
        release.native.platforms[`${process.platform}-${process.arch}`];
      if (release.native.schemaVersion === 2) {
        for (const [name, hash] of Object.entries(nativeSpec.files)) {
          const path =
            name === nativeSpec.executable.split("/").at(-1)
              ? nativeSpec.executable
              : name;
          assert.equal(
            digest(
              readFileSync(join(install, "node_modules", native.package, path)),
            ),
            hash,
            name,
          );
        }
        const inventory = JSON.parse(
          readFileSync(
            join(
              install,
              "node_modules",
              native.package,
              "component-inventory.json",
            ),
            "utf8",
          ),
        );
        assert.equal(inventory.binarySha256, nativeSpec.sha256);
        const componentBytes = readFileSync(
          join(install, "node_modules", native.package, "component.json"),
        );
        assert.ok(
          !componentBytes.includes(13),
          "Transported metadata must use LF",
        );
        const component = JSON.parse(componentBytes.toString("utf8"));
        assert.deepEqual(component.build, release.native.build);
        assert.ok(
          inventory.packages.some(
            (p) => p.name === "webpki-roots" && p.version === "0.25.4",
          ),
        );
        assert.ok(
          readFileSync(
            join(install, "node_modules", native.package, "MPL-SOURCE.tar.xz"),
          ).length > 0,
        );
      }
      for (const file of core.files.filter(
        (f) => !f.path.startsWith("node_modules/") && f.path.endsWith(".md"),
      )) {
        const text = readFileSync(join(installedCore, file.path), "utf8");
        assert.deepEqual(
          checkLinks(
            {
              root: installedCore,
              config: {
                links: { checkLocalTargets: true, rootRelative: "reject" },
              },
            },
            text,
            file.path,
          ).diagnostics,
          [],
          file.path,
        );
      }
      const lock = JSON.parse(lockBefore);
      assert.equal(
        lock.packages["node_modules/@hadden-industries/markdown-quality"]
          .version,
        release.version,
      );
      // Dependency-only consumer: no policy file; package defaults own the scope.
      writeFileSync(
        join(consumer, ".editorconfig"),
        "root = true\n[*]\nmax_line_length = 8\n",
      );
      writeFileSync(join(consumer, "a.md"), "# Heading\n\nAlpha.\nBeta.\n");
      const cli = join(
        install,
        "node_modules/@hadden-industries/markdown-quality/src/cli.js",
      );
      const result = spawnSync(
        process.execPath,
        [cli, "check", "--root", consumer, "--json"],
        {
          encoding: "utf8",
          timeout: 30_000,
          env: {
            SystemRoot: process.env.SystemRoot ?? "",
            HTTPS_PROXY: "http://127.0.0.1:1",
            HTTP_PROXY: "http://127.0.0.1:1",
          },
        },
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.operationStatus, "completed");
      assert.equal(report.qualityStatus, "clean");
      assert.equal(report.configurationOrigin.kind, "default-absent");
      assert.deepEqual(report.selection.files, ["a.md"]);
      phase(`${layout} runtime qualification`, () =>
        qualifyRuntime(cli, consumer, process.env),
      );
      // The dependency-only shapes run through npm exec from the real installation
      // root; unpublished native companions are routed as disclosed fixture archives.
      const minimal = phase(`${layout} dependency-only npm exec`, () =>
        qualifyMinimalConsumer({
          install,
          root: consumer,
          packageName: core.package,
          ...installedNpm(temp, layout),
        }),
      );
      assert.equal(minimal.layout, layout);
      assert.ok(minimal.commands >= 30, String(minimal.commands));
      assert.deepEqual(
        readFileSync(join(install, "package-lock.json")),
        lockBefore,
      );
      // Second acquisition uses the native frozen lock and executes no lifecycle.
      phase(`${layout} offline reinstall`, () =>
        npmCommand(
          ["ci", "--ignore-scripts", "--offline", "--no-audit", "--no-fund"],
          { cwd: install },
        ),
      );
    }
  },
);
