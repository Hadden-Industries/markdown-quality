// SPDX-License-Identifier: AGPL-3.0-only
// Test-only preloader for the installed CLI, its supervised child, and document workers.
import childProcess from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { isMainThread, threadId } from "node:worker_threads";

const entry = (process.argv[1] ?? "").replaceAll("\\", "/");
const role = isMainThread
  ? entry.endsWith("/src/execution-worker.js")
    ? "supervised"
    : "caller"
  : entry.endsWith("/src/document-worker.js")
    ? "document-worker"
    : "other-worker";
const directory = new URL("./fetch-probe/", import.meta.url);
mkdirSync(directory, { recursive: true });
const trace = new URL(process.pid + "-" + threadId + ".ndjson", directory);
const blocked = new Error("Offline qualification prohibits fetch");
let calibrating = true;
globalThis.fetch = () => {
  appendFileSync(
    trace,
    JSON.stringify({
      role,
      pid: process.pid,
      parentPid: process.ppid,
      threadId,
      outcome: calibrating ? "probe-denied" : "unexpected-fetch-denied",
    }) + "\n",
  );
  throw blocked;
};
try {
  await fetch("https://example.invalid/markdown-quality-offline-probe");
  throw new Error("Fetch sentinel allowed its calibration request");
} catch (error) {
  if (error !== blocked) throw error;
} finally {
  calibrating = false;
}

if (isMainThread) {
  const spawn = childProcess.spawn;
  childProcess.spawn = function (command, args, ...rest) {
    if (
      command === process.execPath &&
      Array.isArray(args) &&
      args.some((arg) =>
        arg.replaceAll("\\", "/").endsWith("/src/execution-worker.js"),
      )
    ) {
      // The production child sanitizes its environment. Pass the probe as a test-only Node argument.
      return spawn.call(
        this,
        command,
        ["--import", import.meta.url, ...args],
        ...rest,
      );
    }
    return spawn.call(this, command, args, ...rest);
  };
  syncBuiltinESMExports();
}
