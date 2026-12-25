// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

export async function runSnapperPilot() {
  // Neither command-line loaders nor NODE_OPTIONS belong to the measured subject.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^NODE_OPTIONS$/iu.test(name),
    ),
  );
  const worker = new Worker(
    new URL("./snapper-pilot-worker.mjs", import.meta.url),
    {
      execArgv: [],
      env,
    },
  );
  let report;
  worker.once("message", (value) => {
    report = value;
  });
  const [code] = await once(worker, "exit");
  assert.equal(code, 0);
  assert.deepEqual(report, { observations: 156 });
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await runSnapperPilot()));
