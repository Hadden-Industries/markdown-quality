// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, basename } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { native } from "../scripts/commands.js";
import { resolveQualificationMatrix } from "../scripts/node-matrix.js";
import { packRelease } from "../scripts/pack.js";
import { repositoryPython } from "../scripts/python-target.js";
import { digest } from "../src/contracts.js";
import { createPrivateDirectory } from "../src/private-directory.js";
import { consumer } from "./helpers.js";
import { freezeFixture, git } from "./qualification-host.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const marker = "checkpoint";
const fingerprints = (directory) =>
  Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [name, digest(readFileSync(join(directory, name)))]),
  );

// The subprocess runs the real rotator. Pause immediately after an observed
// rename and terminate only this test-owned process while it holds its lease.
const pauseAfterRename = `import os, pathlib, runpy, sys, time
script, output, phase, signal = sys.argv[1:]
path = pathlib.Path(output)
module = runpy.run_path(script)
original_rename, original_link = pathlib.Path.rename, os.link
original_open = pathlib.Path.open
def pause(target):
    target = pathlib.Path(target)
    before_manifest = phase.removeprefix('before-manifest:')
    if ((phase == 'intent' and target.name.endswith('.advance-v2')) or
            (phase == 'parked' and target.parent.name == 'original' and target.name == 'release-manifest.json') or
            (phase == 'published' and target == path / 'release-manifest.json') or
            (phase == 'reserved' and target.parent == path) or
            (phase == 'staged' and target.parent == path and target.name.startswith('.qualification-')) or
            (phase.startswith('before-manifest:') and target == path / before_manifest)):
        pathlib.Path(signal).write_text('checkpoint', encoding='utf-8')
        while not pathlib.Path(signal + '.resume').exists():
            time.sleep(0.1)
def rename(self, target):
    result = original_rename(self, target)
    pause(target)
    return result
def link(source, target):
    result = original_link(source, target)
    pause(target)
    return result
def open_file(self, mode='r', *args, **kwargs):
    result = original_open(self, mode, *args, **kwargs)
    if mode == 'xb' and phase == 'staged':
        pause(self)
    return result
pathlib.Path.rename = rename
pathlib.Path.open = open_file
os.link = link
module['run']('publish' if phase in ('reserved', 'staged') else 'rotate', output)
`;

async function interruptCache(python, output, phase, record, paused) {
  const flag = join(output, "..", marker);
  const child = spawn(
    python,
    [
      "-I",
      "-B",
      "-c",
      pauseAfterRename,
      join(root, "scripts/qualification-cache.py"),
      output,
      phase,
      flag,
    ],
    {
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  const errors = [];
  child.stderr.on("data", (part) => errors.push(part));
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  child.stdin.end(JSON.stringify(record));
  try {
    const deadline = performance.now() + 15_000;
    while (
      !existsSync(flag) &&
      child.exitCode === null &&
      performance.now() < deadline
    )
      await setTimeout(25);
    assert.ok(existsSync(flag), Buffer.concat(errors).toString("utf8"));
    if (paused()) {
      writeFileSync(`${flag}.resume`, "resume\n", { flag: "wx" });
      const observed = await Promise.race([
        exited,
        setTimeout(15_000, null, { ref: false }),
      ]);
      assert.ok(observed, "The resumed cache writer did not stop");
      return { ...observed, stderr: Buffer.concat(errors).toString("utf8") };
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exited;
  }
}

function identity(path) {
  const { dev, ino, mode } = lstatSync(path, { bigint: true });
  const type = lstatSync(path).isDirectory() ? "Directory" : "File";
  const acl =
    process.platform === "win32"
      ? native(
          join(
            process.env.SystemRoot,
            "System32/WindowsPowerShell/v1.0/powershell.exe",
          ),
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `[IO.${type}]::GetAccessControl('${path.replaceAll("'", "''")}').GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Access,Owner,Group')`,
          ],
        ).trim()
      : null;
  return { dev, ino, mode, acl };
}

function inheritedMembers(directory) {
  const probe = join(directory, "owner-inheritance-probe.txt");
  writeFileSync(probe, "direct creation\n", { flag: "wx" });
  try {
    const manifest = JSON.parse(
      readFileSync(join(directory, "release-manifest.json")),
    );
    const expected = identity(probe);
    for (const name of [
      "release-manifest.json",
      manifest.archives[0].filename,
    ]) {
      const observed = identity(join(directory, name));
      assert.equal(observed.mode, expected.mode, name);
      assert.equal(observed.acl, expected.acl, name);
    }
  } finally {
    unlinkSync(probe);
  }
}

test(
  "the actual pack entry safely recovers each interrupted cache rotation",
  {
    skip:
      !process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY &&
      "Requires the canonical WASM producer originals",
  },
  async (t) => {
    const scratch = consumer(t);
    const python = repositoryPython(root);
    const defaultMatrix = resolveQualificationMatrix();
    const proposedMatrix = {
      ...defaultMatrix,
      node: defaultMatrix.node.filter((version, index) => index !== 1),
    };
    const previous = join(scratch, "previous");
    const proposed = join(scratch, "proposed");
    packRelease(previous);
    packRelease(proposed, proposedMatrix);
    const before = fingerprints(previous);
    const after = fingerprints(proposed);
    for (const phase of ["intent", "parked", "published"])
      await t.test(phase, async () => {
        const directory = join(scratch, phase);
        const output = join(directory, "cache");
        const workspace = join(directory, "node_modules");
        const generation = join(workspace, ".markdown-quality-release-fixture");
        const historyName = ".markdown-quality-retained-fixture";
        const historyDirectory = join(directory, historyName);
        mkdirSync(workspace, { recursive: true });
        cpSync(previous, output, { recursive: true });
        cpSync(proposed, generation, { recursive: true });
        mkdirSync(historyDirectory);
        const head = JSON.parse(
          readFileSync(join(previous, "release-manifest.json")),
        ).source.head;
        const history = join(historyDirectory, `${head}.zip`);
        native(python, [
          "-I",
          "-B",
          join(root, "scripts/pack-artifact.py"),
          output,
          history,
          "64000000",
        ]);
        const historySha256 = digest(readFileSync(history));
        await interruptCache(
          python,
          output,
          phase,
          {
            schemaVersion: 1,
            output: basename(output),
            generation: basename(generation),
            previous: before,
            proposed: after,
            history: `${historyName}/${head}.zip`,
            historySha256,
          },
          () => {
            assert.ok(existsSync(output));
            assert.equal(
              existsSync(join(output, "release-manifest.json")),
              phase !== "parked",
            );
            if (phase === "intent") {
              const entries = readdirSync(workspace).sort();
              const held = join(workspace, "cache.advance-v2", "proposal");
              for (let retry = 0; retry < 2; retry++) {
                assert.throws(
                  () =>
                    packRelease(output, proposedMatrix, { advanceCache: true }),
                  /Another qualification cache writer holds the lease/u,
                );
                assert.deepEqual(readdirSync(workspace).sort(), entries);
                assert.deepEqual(fingerprints(held), after);
              }
              assert.deepEqual(fingerprints(output), before);
            }
          },
        );
        packRelease(output, proposedMatrix, { advanceCache: true });
        assert.deepEqual(fingerprints(output), after);
        assert.equal(digest(readFileSync(history)), historySha256);
        assert.equal(existsSync(join(workspace, "cache.advance-v2")), false);
        assert.equal(existsSync(generation), false);
      });

    const legacy = join(scratch, "legacy");
    mkdirSync(`${legacy}.advance`);
    cpSync(previous, join(`${legacy}.advance`, "original"), {
      recursive: true,
    });
    const originalLegacy = identity(join(`${legacy}.advance`, "original"));
    packRelease(legacy, defaultMatrix, { advanceCache: true });
    assert.deepEqual(fingerprints(legacy), before);
    assert.deepEqual(
      fingerprints(join(`${legacy}.advance`, "original")),
      before,
    );
    assert.deepEqual(
      identity(join(`${legacy}.advance`, "original")),
      originalLegacy,
    );

    const empty = join(scratch, "empty");
    createPrivateDirectory(empty);
    const reserved = identity(empty);
    mkdirSync(`${empty}.advance`);
    writeFileSync(join(`${empty}.advance`, "custody.txt"), "owner evidence\n");
    packRelease(empty, defaultMatrix, { advanceCache: true });
    assert.deepEqual(identity(empty), reserved);
    assert.equal(
      readFileSync(join(`${empty}.advance`, "custody.txt"), "utf8"),
      "owner evidence\n",
    );

    for (const advanceCache of [false, true])
      await t.test(
        `reserved directory custody with advanceCache=${advanceCache}`,
        async () => {
          const directory = join(scratch, `reservation-${advanceCache}`);
          const output = join(directory, "cache");
          const fresh = join(directory, "fresh-reservation");
          const workspace = join(directory, "node_modules");
          const generation = join(
            workspace,
            ".markdown-quality-release-fixture",
          );
          mkdirSync(workspace, { recursive: true });
          createPrivateDirectory(fresh);
          const freshIdentity = identity(fresh);
          packRelease(fresh, defaultMatrix, { advanceCache });
          assert.deepEqual(identity(fresh), freshIdentity);
          inheritedMembers(fresh);
          createPrivateDirectory(output);
          const reservation = identity(output);
          cpSync(previous, generation, { recursive: true });
          await interruptCache(
            python,
            output,
            "reserved",
            { generation: basename(generation), proposed: before },
            () => {
              assert.ok(readdirSync(output).length > 0);
              assert.equal(
                existsSync(join(output, "release-manifest.json")),
                false,
              );
              assert.deepEqual(identity(output), reservation);
            },
          );
          const unrelated = join(output, "owner-file.txt");
          writeFileSync(unrelated, "retain my bytes\n");
          assert.throws(
            () => packRelease(output, defaultMatrix, { advanceCache }),
            /Unexpected reserved qualification cache files/u,
          );
          assert.equal(readFileSync(unrelated, "utf8"), "retain my bytes\n");
          assert.equal(
            existsSync(join(output, "release-manifest.json")),
            false,
          );
          assert.deepEqual(identity(output), reservation);
          unlinkSync(unrelated);
          packRelease(output, defaultMatrix, { advanceCache });
          assert.deepEqual(identity(output), reservation);
          assert.deepEqual(fingerprints(output), before);
          inheritedMembers(output);
        },
      );

    await t.test(
      "an empty locally inherited staging file survives a producer interruption before binding",
      async () => {
        const directory = join(scratch, "unbound-reservation");
        const output = join(directory, "cache");
        const workspace = join(directory, "node_modules");
        const generation = join(workspace, ".markdown-quality-release-fixture");
        mkdirSync(workspace, { recursive: true });
        createPrivateDirectory(output);
        const reservation = identity(output);
        cpSync(previous, generation, { recursive: true });
        await interruptCache(
          python,
          output,
          "staged",
          { generation: basename(generation), proposed: before },
          () => {
            const [temporary, extra] = readdirSync(output);
            assert.match(temporary, /^\.qualification-[a-f0-9]{32}-\d+\.tmp$/u);
            assert.equal(extra, undefined);
            assert.equal(lstatSync(join(output, temporary)).size, 0);
          },
        );
        packRelease(output);
        assert.deepEqual(identity(output), reservation);
        assert.deepEqual(fingerprints(output), before);
        inheritedMembers(output);
      },
    );

    await t.test(
      "an unfinished legacy reservation can be replayed with inherited member access",
      () => {
        const directory = join(scratch, "legacy-reservation");
        const output = join(directory, "cache");
        const workspace = join(directory, "node_modules");
        const generation = join(
          workspace,
          ".markdown-quality-release-legacy-fixture",
        );
        mkdirSync(workspace, { recursive: true });
        createPrivateDirectory(output);
        const reservation = identity(output);
        cpSync(previous, generation, { recursive: true });
        native(
          python,
          [
            "-I",
            "-B",
            "-c",
            `import json, pathlib, runpy, sys
helper, path, original = sys.argv[1:]
output, generation = pathlib.Path(path), pathlib.Path(original)
state = generation.parent / (output.name + '.advance-v2')
module = runpy.run_path(helper)
prior = json.loads(sys.stdin.read())
module['write_intent']({'schemaVersion': 2, 'output': output.name, 'generation': generation.name,
                        'proposed': prior, 'destination': module['identity'](output),
                        'members': {name: module['identity'](generation / name) for name in prior}},
                       generation.parent, state)
(generation / 'build-package-lock.json').rename(output / 'build-package-lock.json')
`,
            join(root, "scripts/qualification-cache.py"),
            output,
            generation,
          ],
          { input: JSON.stringify(before) },
        );
        packRelease(output);
        assert.deepEqual(identity(output), reservation);
        assert.deepEqual(fingerprints(generation), before);
        inheritedMembers(output);
      },
    );
  },
);

test(
  "two clean source generations retain the reserved root and refuse a foreign file before commit",
  {
    skip:
      !process.env.MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY &&
      "Requires the canonical WASM producer originals",
  },
  async (t) => {
    const scratch = consumer(t);
    const fixture = join(scratch, "source");
    const sourceTar = join(scratch, "source.tar");
    mkdirSync(fixture);
    native(git, ["archive", "--format=tar", "--output", sourceTar, "HEAD"], {
      cwd: root,
    });
    native("tar", ["-xf", sourceTar, "-C", fixture]);
    symlinkSync(
      realpathSync(join(root, "node_modules")),
      join(fixture, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const { packRelease: build } = await import(
      pathToFileURL(join(fixture, "scripts/pack.js"))
    );
    const firstSource = freezeFixture(
      fixture,
      "Frozen reservation fixture source",
    );
    const output = join(scratch, "active");
    const normal = join(scratch, "normal");
    createPrivateDirectory(output);
    createPrivateDirectory(normal);
    const reserved = identity(output);
    const normalIdentity = identity(normal);
    const first = build(output, undefined, { advanceCache: true });
    build(normal, undefined, { advanceCache: true });
    assert.equal(first.source.head, firstSource);
    assert.deepEqual(identity(output), reserved);
    inheritedMembers(output);
    inheritedMembers(normal);

    writeFileSync(
      join(fixture, "source-generation.txt"),
      "Second source generation\n",
      { flag: "wx" },
    );
    const secondSource = freezeFixture(
      fixture,
      "Second frozen reservation fixture source",
    );
    assert.notEqual(secondSource, firstSource);
    const updated = build(normal, undefined, { advanceCache: true });
    assert.equal(updated.source.head, secondSource);
    assert.deepEqual(identity(normal), normalIdentity);
    inheritedMembers(normal);
    const repeat = fingerprints(normal);
    build(normal, undefined, { advanceCache: true });
    assert.deepEqual(fingerprints(normal), repeat);

    const workspace = join(scratch, "node_modules");
    const generation = join(
      workspace,
      ".markdown-quality-release-fixture-foreign",
    );
    const historyName = ".markdown-quality-retained-fixture-foreign";
    const historyDir = join(scratch, historyName);
    const history = join(historyDir, `${firstSource}.zip`);
    mkdirSync(historyDir);
    const python = repositoryPython(root);
    native(python, [
      "-I",
      "-B",
      join(root, "scripts/pack-artifact.py"),
      output,
      history,
      "64000000",
    ]);
    const before = fingerprints(output);
    const after = fingerprints(normal);
    cpSync(normal, generation, { recursive: true });
    const unexpected = join(output, "owner-file.txt");
    const manifest = join(output, "release-manifest.json");
    const last = Object.keys(after)
      .filter((name) => name !== "release-manifest.json")
      .at(-1);
    const interrupted = await interruptCache(
      python,
      output,
      `before-manifest:${last}`,
      {
        schemaVersion: 1,
        output: basename(output),
        generation: basename(generation),
        previous: before,
        proposed: after,
        history: `${historyName}/${firstSource}.zip`,
        historySha256: digest(readFileSync(history)),
      },
      () => {
        assert.equal(existsSync(manifest), false);
        writeFileSync(unexpected, "retain my bytes\n", { flag: "wx" });
        return true;
      },
    );
    assert.equal(interrupted.code, 1);
    assert.match(
      interrupted.stderr,
      /Unexpected reserved qualification cache files before publishing the manifest/u,
    );
    const entries = readdirSync(workspace).sort();
    const held = join(workspace, "active.advance-v2", "proposal");
    for (let retry = 0; retry < 2; retry++) {
      assert.throws(
        () => build(output, undefined, { advanceCache: true }),
        /Unexpected reserved qualification cache files/u,
      );
      assert.deepEqual(readdirSync(workspace).sort(), entries);
      assert.deepEqual(fingerprints(held), after);
      assert.equal(readFileSync(unexpected, "utf8"), "retain my bytes\n");
      assert.equal(existsSync(manifest), false);
      assert.deepEqual(identity(output), reserved);
    }
    unlinkSync(unexpected);
    const completed = build(output, undefined, { advanceCache: true });
    assert.equal(completed.source.head, secondSource);
    assert.deepEqual(identity(output), reserved);
    assert.deepEqual(fingerprints(output), after);
    inheritedMembers(output);
  },
);
