// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { resolve, toNamespacedPath } from "node:path";
import { pathToFileURL } from "node:url";

const dataUrl = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

export function readOracleCommandResult(result, expectedStatus) {
  assert.ifError(result.error);
  assert.equal(result.status, expectedStatus, result.stdout + result.stderr);
  assert.equal(result.signal ?? null, null);
  assert(result.stdout.endsWith("\n"), "Expected a terminated JSON record");
  const line = result.stdout.slice(0, result.stdout.endsWith("\r\n") ? -2 : -1);
  assert(!/[\r\n]/u.test(line), "Expected one JSON record");
  const report = JSON.parse(line);
  assert(report && typeof report === "object" && !Array.isArray(report));
  if (report.complete !== undefined)
    assert.equal(report.complete, expectedStatus !== 2);
  return report;
}

export function assertOraclePaths({ root, env, file, valid, invalid }) {
  const loader = dataUrl(`export function load(url, context, next) {
    if (url.endsWith("/src/cli-admission.js")) throw new Error("Unrelated CLI unavailable");
    return next(url, context);
  }`);
  const register = dataUrl(
    `import { register } from "node:module"; register(${JSON.stringify(loader)});`,
  );
  const absolute = resolve(root, "scripts/formatter-oracle", file);
  const reports = [];
  const paths = new Set([absolute]);
  // Node 22.23.5 cannot start any script through a Windows namespace path.
  if (!process.version.startsWith("v22."))
    paths.add(toNamespacedPath(absolute));
  if (process.platform === "win32") {
    const caseAlias = absolute.replace(/\bscripts\b/iu, "Scripts");
    if (
      existsSync(caseAlias) &&
      realpathSync.native(caseAlias) === realpathSync.native(absolute)
    )
      paths.add(caseAlias);
  }
  const invocations = [
    [absolute],
    ...[...paths].map((path) => ["--import", register, path]),
  ];
  if (typeof import.meta.main === "boolean")
    invocations.push(["--entry-url", pathToFileURL(absolute).href]);
  for (const invocation of invocations) {
    for (const [args, status] of [
      [valid, 0],
      [invalid, 2],
    ]) {
      const result = spawnSync(process.execPath, [...invocation, ...args], {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: 15_000,
      });
      const report = readOracleCommandResult(result, status);
      if (status === 2) assert.equal(report.complete, false);
      else reports.push(report);
    }
  }
  return reports;
}

export async function assertClosedOraclePipe({ root, env, file, args }) {
  const start = dataUrl(`
    await new Promise((resolve) => {
      process.once("message", resolve);
      process.send("ready");
    });
    process.disconnect();
  `);
  const child = spawn(
    process.execPath,
    ["--import", start, "scripts/formatter-oracle/" + file, ...args],
    {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "ignore", "ipc"],
      timeout: 10_000,
    },
  );
  const settled = once(child, "close");
  const started = once(child, "message");
  try {
    const [ready] = await Promise.race([started, settled]);
    assert.equal(ready, "ready", file + " exited before reaching the barrier");
    const readerClosed = once(child.stdout, "close");
    child.stdout.destroy();
    await readerClosed;
    child.send("run");
    assert.deepEqual(await settled, [2, null], file);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await settled;
  }
}
