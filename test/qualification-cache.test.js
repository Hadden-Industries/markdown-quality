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
  rmdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, basename, dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { native } from "../scripts/commands.js";
import { resolveQualificationMatrix } from "../scripts/node-matrix.js";
import { packRelease } from "../scripts/pack.js";
import { repositoryPython } from "../scripts/python-target.js";
import { digest } from "../src/contracts.js";
import { createPrivateDirectory } from "../src/private-directory.js";
import { consumer } from "./helpers.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const marker = "checkpoint";
const fingerprints = (directory) =>
  Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [name, digest(readFileSync(join(directory, name)))]),
  );

// The subprocess runs the real rotator. Pause at a filesystem checkpoint and
// terminate only this test-owned process while it holds its lease.
const pauseAfterRename = `import os, pathlib, runpy, sys, time
script, output, phase, signal = sys.argv[1:]
path = pathlib.Path(output)
module = runpy.run_path(script)
original_rename, original_link = pathlib.Path.rename, os.link
original_replace = pathlib.Path.replace
original_open = pathlib.Path.open
def pause(target):
    target = pathlib.Path(target)
    before_manifest = phase.removeprefix('before-manifest:')
    if ((phase in ('intent', 'unavailable') and target.name.endswith('.advance-v2')) or
            (phase == 'before-settlement' and target.name == 'rotation') or
            (phase == 'claimed' and target.name == 'proposal') or
            (phase == 'progress' and target.name == 'progress.json') or
            (phase == 'parked' and target.parent.name == 'original' and target.name == 'release-manifest.json') or
            (phase == 'published' and target == path / 'release-manifest.json') or
            (phase == 'reserved' and target.parent == path) or
            (phase == 'staged' and target.parent == path and target.name.startswith('.qualification-')) or
            (phase.startswith('before-manifest:') and target == path / before_manifest)):
        pathlib.Path(signal).write_text('checkpoint', encoding='utf-8')
        while not pathlib.Path(signal + '.resume').exists():
            time.sleep(0.1)
def rename(self, target):
    if phase == 'before-settlement':
        pause(target)
        return original_rename(self, target)
    result = original_rename(self, target)
    pause(target)
    return result
def replace(self, target):
    pause(target)
    return original_replace(self, target)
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
pathlib.Path.replace = replace
pathlib.Path.open = open_file
os.link = link
mode = 'publish' if phase in ('reserved', 'staged') else 'recover' if phase == 'before-settlement' else 'rotate'
module['run'](mode, output)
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
      "build-package.json",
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

function runCache(python, mode, output) {
  native(python, [
    "-I",
    "-B",
    join(root, "scripts/qualification-cache.py"),
    mode,
    output,
  ]);
}

test("a competing pack waits for the lease before deciding whether to reuse the winner", (t) => {
  const scratch = consumer(t);
  const output = join(scratch, "concurrent");
  const workspace = join(scratch, "node_modules");
  const proposal = join(workspace, ".markdown-quality-release-fixture");
  mkdirSync(proposal, { recursive: true });
  const manifest = "release-manifest.json";
  writeFileSync(join(proposal, manifest), "second\n");
  const proposed = fingerprints(proposal);
  native(
    repositoryPython(root),
    [
      "-I",
      "-B",
      "-c",
      `import contextlib, pathlib, runpy, sys, time
script, target = sys.argv[1:]
cache = runpy.run_path(script)
output = pathlib.Path(target)
lock = output.parent / "node_modules" / (output.name + ".advance.lock")
with contextlib.ExitStack() as owner:
    owner.enter_context(cache["lease"](lock))
    clock = [0]
    time.monotonic = lambda: clock[0]
    def expire(delay):
        assert 0 < delay <= 0.05 and clock[0] == 0
        clock[0] += 6
    time.sleep = expire
    try:
        cache["run"]("prepare", target)
    except ValueError as error:
        assert "holds the lease" in str(error)
    else:
        raise AssertionError("A held publication must time out")
    assert clock[0] == 6 and not output.exists()
    def finish_first_writer(delay):
        assert delay > 0
        output.mkdir()
        (output / "release-manifest.json").write_bytes(b"first\\n")
        owner.close()
    time.sleep = finish_first_writer
    cache["run"]("ensure", target)`,
      join(root, "scripts/qualification-cache.py"),
      output,
    ],
    { input: JSON.stringify({ generation: basename(proposal), proposed }) },
  );
  assert.equal(readFileSync(join(output, manifest), "utf8"), "first\n");
  assert.deepEqual(fingerprints(proposal), proposed);
  assert.deepEqual(readdirSync(workspace).sort(), [
    basename(proposal),
    "concurrent.advance.lock",
  ]);
});

function legacyReservation(python, output, previous) {
  const workspace = join(dirname(output), "node_modules");
  const generation = join(
    workspace,
    ".markdown-quality-release-legacy-fixture",
  );
  mkdirSync(workspace, { recursive: true });
  createPrivateDirectory(output);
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
schema = {'schemaVersion': 2, 'output': output.name, 'generation': generation.name,
          'proposed': prior, 'destination': module['identity'](output),
          'members': {name: module['identity'](generation / name) for name in prior}}
module['write_intent'](schema, generation.parent, state)
(generation / 'build-package-lock.json').rename(output / 'build-package-lock.json')
`,
      join(root, "scripts/qualification-cache.py"),
      output,
      generation,
    ],
    { input: JSON.stringify(fingerprints(previous)) },
  );
  return generation;
}

test(
  "the actual pack entry safely recovers each interrupted cache rotation",
  {
    skip:
      !process.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES &&
      "Requires an exact clean producer revision",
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
    for (const phase of [
      "intent",
      "claimed",
      "unavailable",
      "parked",
      "progress",
      "published",
    ])
      await t.test(phase, async () => {
        const directory = join(scratch, phase);
        const output = join(directory, "cache");
        const workspace = join(directory, "node_modules");
        const generation = join(workspace, ".markdown-quality-release-fixture");
        const historyName = ".markdown-quality-retained-fixture";
        const historyDirectory = join(directory, historyName);
        mkdirSync(workspace, { recursive: true });
        cpSync(previous, output, { recursive: true });
        const reservation = identity(output);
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
        const foreign = join(output, "caller-retained.txt");
        const observed = await interruptCache(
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
            const activeManifest = join(output, "release-manifest.json");
            // POSIX pauses after linking the original, before unlinking it.
            const parkedLink =
              phase === "parked" && process.platform !== "win32";
            assert.equal(
              existsSync(activeManifest),
              parkedLink || !["parked", "progress"].includes(phase),
            );
            if (parkedLink) {
              const parkedManifest = join(
                workspace,
                "cache.advance-v2",
                "original",
                "release-manifest.json",
              );
              assert.deepEqual(
                identity(activeManifest),
                identity(parkedManifest),
              );
              assert.equal(lstatSync(parkedManifest).nlink, 2);
            }
            if (phase === "unavailable") {
              assert.deepEqual(fingerprints(generation), after);
              for (const name of Object.keys(after))
                unlinkSync(join(generation, name));
              rmdirSync(generation);
            }
            if (phase === "published") {
              writeFileSync(foreign, "caller-owned bytes\n", { flag: "wx" });
              return true;
            }
            if (phase === "intent" || phase === "claimed") {
              const entries = readdirSync(workspace).sort();
              const held =
                phase === "intent"
                  ? generation
                  : join(workspace, "cache.advance-v2", "proposal");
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
        if (phase === "unavailable") {
          unlinkSync(join(dirname(output), marker));
          await interruptCache(python, output, "before-settlement", {}, () => {
            // A second interruption must leave a complete retryable active intent.
            assert.ok(
              existsSync(join(workspace, "cache.advance-v2", "original")),
            );
            assert.deepEqual(fingerprints(output), before);
          });
          runCache(python, "recover", output);
          assert.deepEqual(fingerprints(output), before);
        } else {
          if (phase === "published") {
            assert.equal(observed.code, 1);
            assert.match(
              observed.stderr,
              /Incomplete or unexpected generation members/u,
            );
            assert.equal(
              existsSync(join(output, "release-manifest.json")),
              false,
            );
            const state = join(workspace, "cache.advance-v2");
            assert.equal(
              digest(readFileSync(join(state, "withdrawn-manifest"))),
              after["release-manifest.json"],
            );
            assert.deepEqual(fingerprints(join(state, "original")), before);
            assert.deepEqual(fingerprints(join(state, "proposal")), after);
            assert.equal(readFileSync(foreign, "utf8"), "caller-owned bytes\n");
            assert.throws(
              () => runCache(python, "recover", output),
              /Unexpected reserved qualification cache files/u,
            );
            assert.equal(
              existsSync(join(output, "release-manifest.json")),
              false,
            );
            unlinkSync(foreign);
          }
          packRelease(output, proposedMatrix, { advanceCache: true });
          assert.deepEqual(fingerprints(output), after);
          inheritedMembers(output);
        }
        assert.deepEqual(identity(output), reservation);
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
      "recover-only delivers the exact unfinished reservation with inherited access",
      () => {
        const output = join(scratch, "legacy-reservation", "cache");
        const generation = legacyReservation(python, output, previous);
        const reservation = identity(output);
        runCache(python, "recover", output);
        assert.deepEqual(identity(output), reservation);
        assert.deepEqual(fingerprints(output), before);
        assert.equal(existsSync(generation), false);
        inheritedMembers(output);
      },
    );

    await t.test(
      "a detached schema-3 proposal and owned progress metadata are recovered",
      () => {
        const output = join(scratch, "legacy-proposal", "cache");
        const workspace = join(dirname(output), "node_modules");
        const pending = join(workspace, "delivery-fixture1");
        const oldProgress = join(workspace, "progress-fixture1");
        const unknownProgress = join(workspace, "progress-unowned1");
        mkdirSync(pending, { recursive: true });
        mkdirSync(oldProgress);
        mkdirSync(unknownProgress);
        writeFileSync(join(unknownProgress, "progress.json"), "caller bytes\n");
        createPrivateDirectory(output);
        const reservation = identity(output);
        cpSync(previous, join(pending, "proposal"), { recursive: true });
        mkdirSync(join(pending, "original"));
        const raw = JSON.stringify({
          schemaVersion: 3,
          output: basename(output),
          destination: JSON.parse(
            native(python, [
              "-I",
              "-B",
              "-c",
              "import json, os, sys; s = os.lstat(sys.argv[1]); print(json.dumps([str(s.st_dev), str(s.st_ino)]))",
              output,
            ]),
          ),
          token: "d".repeat(32),
          previous: null,
          previousMembers: {},
          proposed: before,
          history: null,
          historySha256: null,
        });
        writeFileSync(join(pending, "intent.json"), raw);
        const progress = JSON.stringify({
          intentSha256: digest(Buffer.from(raw)),
          parked: false,
          members: {},
        });
        writeFileSync(join(pending, "progress.json"), progress);
        writeFileSync(join(oldProgress, "progress.json"), progress);
        runCache(python, "recover", output);
        assert.deepEqual(identity(output), reservation);
        assert.deepEqual(fingerprints(output), before);
        assert.equal(existsSync(pending), false);
        assert.equal(existsSync(oldProgress), false);
        assert.equal(
          readFileSync(join(unknownProgress, "progress.json"), "utf8"),
          "caller bytes\n",
        );
        inheritedMembers(output);
      },
    );

    await t.test(
      "a superseded detached proposal with a missing old archive leaves the active generation usable",
      () => {
        const output = join(scratch, "obsolete-proposal", "cache");
        const workspace = join(dirname(output), "node_modules");
        const pending = join(workspace, "delivery-obsolete");
        mkdirSync(pending, { recursive: true });
        cpSync(proposed, output, { recursive: true });
        cpSync(previous, join(pending, "proposal"), { recursive: true });
        mkdirSync(join(pending, "original"));
        const ids = JSON.parse(
          native(python, [
            "-I",
            "-B",
            "-c",
            `import json, pathlib, sys
a, old = map(pathlib.Path, sys.argv[1:])
def identity(p):
    record = p.lstat()
    return [str(record.st_dev), str(record.st_ino)]
print(json.dumps({'root': identity(a), 'prior': {p.name: identity(p) for p in old.iterdir()}}))`,
            output,
            previous,
          ]),
        );
        // json-identity-contract: bytes; owner: detached cache fixture; reason: Bind the intent writer bytes to the separately retained progress record.
        const raw = JSON.stringify({
          schemaVersion: 3,
          output: basename(output),
          destination: ids.root,
          token: "d".repeat(32),
          previous: before,
          previousMembers: ids.prior,
          proposed: before,
          history: `.markdown-quality-retained-obsolete/${"a".repeat(40)}.zip`,
          historySha256: "b".repeat(64),
        });
        writeFileSync(join(pending, "intent.json"), raw);
        writeFileSync(
          join(pending, "progress.json"),
          JSON.stringify({
            intentSha256: digest(Buffer.from(raw)),
            parked: false,
            members: {},
          }),
        );
        const reservation = identity(output);
        const current = fingerprints(output);
        assert.deepEqual(
          packRelease(output, proposedMatrix, { advanceCache: true })
            .qualificationMatrix,
          proposedMatrix,
        );
        assert.deepEqual(identity(output), reservation);
        assert.deepEqual(fingerprints(output), current);
        assert.equal(readFileSync(join(pending, "intent.json"), "utf8"), raw);
        assert.deepEqual(fingerprints(join(pending, "proposal")), before);
      },
    );
  },
);

test(
  "two clean source generations retain the reserved root and refuse a foreign file before commit",
  {
    skip:
      !process.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES &&
      "Requires an exact clean producer revision",
  },
  async (t) => {
    const { freezeFixture, git } = await import("./git-fixture.js");
    const scratch = consumer(t);
    const python = repositoryPython(root);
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
    const build = (output, advanceCache = true) =>
      JSON.parse(
        native(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { packRelease } from './scripts/pack.js';
try {
  const result = packRelease(process.argv[1], undefined, { advanceCache: process.argv[2] === 'true' });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}`,
            output,
            String(advanceCache),
          ],
          {
            cwd: fixture,
            env: { ...process.env, VIRTUAL_ENV: dirname(dirname(python)) },
          },
        ),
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
    const first = build(output);
    const normalFirst = build(normal);
    const beforeOriginal = readFileSync(join(normal, "build-package.json"));
    assert.deepEqual(
      beforeOriginal,
      native(git, ["show", `${firstSource}:package.json`], {
        cwd: fixture,
        encoding: null,
      }),
    );
    assert.equal(first.sourcePackageFilename, "build-package.json");
    assert.equal(first.sourcePackageDigest, digest(beforeOriginal));
    assert.ok(
      first.archives[0].files.every(
        ({ path }) => path !== first.sourcePackageFilename,
      ),
    );
    assert.equal(first.source.head, firstSource);
    assert.deepEqual(identity(output), reserved);
    inheritedMembers(output);
    inheritedMembers(normal);
    // A previous clean source generated this complete cache before it retained
    // the package manifest separately. Preserve that generation on advancement.
    const { sourcePackageFilename: oldOptionalOriginal, ...oldManifest } =
      normalFirst;
    assert.equal(oldOptionalOriginal, "build-package.json");
    unlinkSync(join(normal, oldOptionalOriginal));
    writeFileSync(
      join(normal, "release-manifest.json"),
      JSON.stringify(oldManifest) + "\n",
    );
    const oldGeneration = fingerprints(normal);
    assert.throws(() => build(normal), /Refusing existing release output/u);
    assert.deepEqual(fingerprints(normal), oldGeneration);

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
    const updated = build(normal);
    assert.equal(updated.source.head, secondSource);
    assert.deepEqual(identity(normal), normalIdentity);
    inheritedMembers(normal);
    const repeat = fingerprints(normal);
    build(normal);
    assert.deepEqual(fingerprints(normal), repeat);
    const currentOriginal = join(normal, "build-package.json");
    const committed = native(git, ["show", `${secondSource}:package.json`], {
      cwd: fixture,
      encoding: null,
    });
    assert.deepEqual(readFileSync(currentOriginal), committed);
    assert.equal(updated.sourcePackageDigest, digest(committed));
    writeFileSync(currentOriginal, "foreign package original\n");
    const tampered = fingerprints(normal);
    assert.throws(
      () => build(normal),
      /Retained producer original differs: build-package\.json/u,
    );
    assert.deepEqual(fingerprints(normal), tampered);
    writeFileSync(currentOriginal, committed);
    assert.deepEqual(fingerprints(normal), repeat);

    const legacy = join(scratch, "immutable-legacy", "cache");
    const firstFiles = fingerprints(output);
    legacyReservation(python, legacy, output);
    const legacyIdentity = identity(legacy);
    assert.throws(
      () => build(legacy, false),
      /Retained manifest belongs to different producer inputs/u,
    );
    assert.deepEqual(identity(legacy), legacyIdentity);
    assert.deepEqual(fingerprints(legacy), firstFiles);
    inheritedMembers(legacy);

    const workspace = join(scratch, "node_modules");
    const generation = join(
      workspace,
      ".markdown-quality-release-fixture-foreign",
    );
    const historyName = ".markdown-quality-retained-fixture-foreign";
    const historyDir = join(scratch, historyName);
    const history = join(historyDir, `${firstSource}.zip`);
    mkdirSync(historyDir);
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
        () => build(output),
        /Unexpected reserved qualification cache files/u,
      );
      assert.deepEqual(readdirSync(workspace).sort(), entries);
      assert.deepEqual(fingerprints(held), after);
      assert.equal(readFileSync(unexpected, "utf8"), "retain my bytes\n");
      assert.equal(existsSync(manifest), false);
      assert.deepEqual(identity(output), reserved);
    }
    unlinkSync(unexpected);
    const completed = build(output);
    assert.equal(completed.source.head, secondSource);
    assert.deepEqual(identity(output), reserved);
    assert.deepEqual(fingerprints(output), after);
    inheritedMembers(output);
  },
);

test("recover-only retires the old lost-proposal shell once the original active bytes and directory identity are proven", (t) => {
  const scratch = consumer(t);
  const python = repositoryPython(root);
  const output = join(scratch, "reserved");
  const workspace = join(scratch, "node_modules");
  const state = join(workspace, "reserved.advance-v2");
  mkdirSync(workspace);
  createPrivateDirectory(output);
  writeFileSync(
    join(output, "release-manifest.json"),
    "previous complete generation\n",
  );
  writeFileSync(
    join(output, "producer-original.json"),
    "previous producer bytes\n",
  );
  const reserved = identity(output);
  const files = fingerprints(output);
  const historyName = ".markdown-quality-retained-previous";
  const archiveName = "a".repeat(40) + ".zip";
  const history = join(scratch, historyName, archiveName);
  mkdirSync(join(scratch, historyName));
  native(python, [
    "-I",
    "-B",
    join(root, "scripts/pack-artifact.py"),
    output,
    history,
    "64000000",
  ]);
  native(
    python,
    [
      "-I",
      "-B",
      "-c",
      `import json, pathlib, runpy, sys
helper, workspace, output, state, rel_history, history_pin = sys.argv[1:]
workspace, output, state = map(pathlib.Path, (workspace, output, state))
module = runpy.run_path(helper)
current = json.loads(sys.stdin.read())
manifest = 'release-manifest.json'
member = 'producer-original.json'
proposal = workspace / '.markdown-quality-release-missing'
proposal.mkdir()
(proposal / manifest).write_bytes(b'new, unpublished manifest')
(proposal / member).write_bytes(b'new, unpublished member')
next_hash = {name: module['file_hash'](proposal / name, 2048) for name in current}
module['start_delivery']({'previous': current, 'proposed': next_hash, 'history': rel_history,
                          'historySha256': history_pin}, output, proposal, workspace, state)
# The previous schema-4 helper removed this empty shell before detaching its intent.
for name in current:
    (proposal / name).unlink()
proposal.rmdir()
(state / 'original').rmdir()
`,
      join(root, "scripts/qualification-cache.py"),
      workspace,
      output,
      state,
      `${historyName}/${archiveName}`,
      digest(readFileSync(history)),
    ],
    { input: JSON.stringify(files) },
  );
  const unrelated = join(output, "caller-owned.txt");
  writeFileSync(unrelated, "retain my bytes\n", { flag: "wx" });
  assert.throws(
    () => runCache(python, "recover", output),
    /Incomplete or unexpected generation members/u,
  );
  assert.equal(readFileSync(unrelated, "utf8"), "retain my bytes\n");
  assert.ok(existsSync(state));
  unlinkSync(unrelated);
  runCache(python, "recover", output);
  assert.ok(!existsSync(state));
  assert.deepEqual(identity(output), reserved);
  assert.deepEqual(fingerprints(output), files);
});
