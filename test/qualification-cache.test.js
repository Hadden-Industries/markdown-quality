// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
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
const pauseAfterRename = `import pathlib, runpy, sys, time
script, output, phase, signal = sys.argv[1:]
path = pathlib.Path(output)
module = runpy.run_path(script)
original = pathlib.Path.rename
def rename(self, target):
    result = original(self, target)
    if ((phase == 'intent' and pathlib.Path(target).name.endswith('.advance-v2')) or
            (phase == 'parked' and pathlib.Path(target).name == 'original') or
            (phase == 'published' and pathlib.Path(target) == path)):
        pathlib.Path(signal).write_text('checkpoint', encoding='utf-8')
        while True:
            time.sleep(0.1)
    return result
pathlib.Path.rename = rename
module['run']('rotate', output)
`;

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
        const flag = join(directory, marker);
        const process = spawn(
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
        process.stderr.on("data", (part) => errors.push(part));
        const exited = new Promise((resolve, reject) => {
          process.once("error", reject);
          process.once("exit", resolve);
        });
        process.stdin.end(
          JSON.stringify({
            schemaVersion: 1,
            output: basename(output),
            generation: basename(generation),
            previous: before,
            proposed: after,
            history: `${historyName}/${head}.zip`,
            historySha256,
          }),
        );
        try {
          const deadline = performance.now() + 15_000;
          while (
            !existsSync(flag) &&
            process.exitCode === null &&
            performance.now() < deadline
          )
            await setTimeout(25);
          assert.ok(existsSync(flag), Buffer.concat(errors).toString("utf8"));
          assert.equal(existsSync(output), phase !== "parked");
          if (phase === "intent") {
            assert.throws(
              () => packRelease(output, defaultMatrix, { advanceCache: true }),
              /Another qualification cache writer holds the lease/u,
            );
            assert.deepEqual(fingerprints(output), before);
          }
        } finally {
          if (process.exitCode === null && process.signalCode === null)
            process.kill("SIGKILL");
          await exited;
        }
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
    mkdirSync(empty);
    mkdirSync(`${empty}.advance`);
    writeFileSync(join(`${empty}.advance`, "custody.txt"), "owner evidence\n");
    packRelease(empty, defaultMatrix, { advanceCache: true });
    assert.equal(
      readFileSync(join(`${empty}.advance`, "custody.txt"), "utf8"),
      "owner evidence\n",
    );
  },
);
