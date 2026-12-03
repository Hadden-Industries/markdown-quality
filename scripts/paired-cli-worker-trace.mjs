// SPDX-License-Identifier: AGPL-3.0-only
/** Instrument the two actual installed CLI processes during an untimed probe. */
import childProcess from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const url = new URL(import.meta.url);
  const target = url.searchParams.get("target");
  const trace = url.searchParams.get("trace");
  const executable = url.searchParams.get("executable");
  const program = realpathSync(process.argv[1]);
  const role =
    program === realpathSync(executable)
      ? "cli"
      : program === realpathSync(target)
        ? "supervisor"
        : undefined;
  if (!role) throw new Error("Unexpected CLI worker instrumentation target.");

  const event = (kind, fields = {}) =>
    appendFileSync(
      trace,
      JSON.stringify({ kind, pid: process.pid, ...fields }) + "\n",
    );
  event(role, { parent: process.ppid });
  if (role === "cli") {
    const { spawn } = childProcess;
    childProcess.spawn = function (file, args, options) {
      if (
        resolve(file) === resolve(process.execPath) &&
        Array.isArray(args) &&
        args.includes(target)
      ) {
        const child = spawn.call(
          this,
          file,
          ["--import", import.meta.url, ...args],
          options,
        );
        event("supervisor-launch", { child: child.pid });
        return child;
      }
      return spawn.apply(this, arguments);
    };
    syncBuiltinESMExports();
  } else {
    process.on("worker", (worker) => {
      const { threadId } = worker;
      event("worker-start", { threadId });
      worker.once("exit", () => event("worker-finish", { threadId }));
    });
  }
}
