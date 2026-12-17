// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { resolve, toNamespacedPath } from "node:path";
import { pathToFileURL } from "node:url";

const dataUrl = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");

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
  const invocations = [
    ...[...new Set([absolute, toNamespacedPath(absolute)])].map((path) => [
      "--import",
      register,
      path,
    ]),
    ["--import", pathToFileURL(absolute).href, absolute],
    ["--import", pathToFileURL(absolute).href + "?probe", absolute],
    ["--import", pathToFileURL(absolute).href + "#probe", absolute],
    ["--import", pathToFileURL(absolute).href, "--print=true", "--", absolute],
    ["--print", "--", absolute],
  ];
  if (process.platform === "win32") {
    const caseAlias = absolute.replace(/\bscripts\b/iu, "Scripts");
    invocations.push(["--import", pathToFileURL(absolute).href, caseAlias]);
  }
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
      assert.ifError(result.error);
      assert.equal(result.status, status, result.stdout + result.stderr);
      assert.equal(result.stdout.trim().split("\n").length, 1);
      const report = JSON.parse(result.stdout);
      if (status === 2) assert.equal(report.complete, false);
      else reports.push(report);
    }
  }
  for (const flag of ["-c", "--check"]) {
    const result = spawnSync(
      process.execPath,
      [flag, "--import", pathToFileURL(absolute).href, absolute],
      { cwd: root, env, encoding: "utf8", timeout: 15_000 },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout, "");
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
