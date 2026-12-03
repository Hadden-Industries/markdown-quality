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
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, basename } from "node:path";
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

// The subprocess runs the real rotator. Pause immediately after an observed
// rename and terminate only this test-owned process while it holds its lease.
const pauseAfterRename = `import os, pathlib, runpy, sys, time
script, output, phase, signal = sys.argv[1:]
path = pathlib.Path(output)
module = runpy.run_path(script)
original_rename, original_link = pathlib.Path.rename, os.link
def pause(target):
    if ((phase == 'intent' and pathlib.Path(target).name.endswith('.advance-v2')) or
            (phase == 'parked' and pathlib.Path(target).name == 'original') or
            (phase == 'published' and pathlib.Path(target) == path) or
            (phase == 'reserved' and pathlib.Path(target).parent == path)):
        pathlib.Path(signal).write_text('checkpoint', encoding='utf-8')
        while True:
            time.sleep(0.1)
def rename(self, target):
    result = original_rename(self, target)
    pause(target)
    return result
def link(source, target):
    result = original_link(source, target)
    pause(target)
    return result
pathlib.Path.rename = rename
os.link = link
module['run']('publish' if phase == 'reserved' else 'rotate', output)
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
    child.once("exit", resolve);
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
    paused();
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exited;
  }
}

function identity(directory) {
  const { dev, ino, mode } = lstatSync(directory, { bigint: true });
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
            `[IO.Directory]::GetAccessControl('${directory.replaceAll("'", "''")}').GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Access,Owner,Group')`,
          ],
        ).trim()
      : null;
  return { dev, ino, mode, acl };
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
            assert.equal(existsSync(output), phase !== "parked");
            if (phase === "intent") {
              assert.throws(
                () =>
                  packRelease(output, defaultMatrix, { advanceCache: true }),
                /Another qualification cache writer holds the lease/u,
              );
              assert.deepEqual(fingerprints(output), before);
            }
          },
        );
        const selected = phase === "published" ? proposedMatrix : defaultMatrix;
        packRelease(output, selected, { advanceCache: true });
        assert.deepEqual(
          fingerprints(output),
          phase === "published" ? after : before,
        );
        assert.equal(digest(readFileSync(history)), historySha256);
        assert.equal(existsSync(join(workspace, "cache.advance-v2")), false);
        assert.equal(existsSync(generation), false);
      });

    const legacy = join(scratch, "legacy");
    mkdirSync(`${legacy}.advance`);
    cpSync(previous, join(`${legacy}.advance`, "original"), {
      recursive: true,
    });
    packRelease(legacy, defaultMatrix, { advanceCache: true });
    assert.deepEqual(fingerprints(legacy), before);
    assert.deepEqual(
      fingerprints(join(`${legacy}.advance`, "original")),
      before,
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
        },
      );
  },
);
