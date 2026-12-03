// SPDX-License-Identifier: AGPL-3.0-only
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";
import { fail } from "./contracts.js";
import { fileIdentity } from "./regular-file.js";

/** Observe a real directory without restricting intentionally mounted storage. */
export function directoryIdentity(path) {
  const stat = lstatSync(path, { bigint: true });
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    realpathSync(path) !== path
  )
    fail("UNSAFE_PATH", "Expected a real directory without linked parents.");
  return fileIdentity(stat);
}

/** Verify the opened namespace still names the directory that owns these contents. */
export function verifyPrivateDirectory(path, identity) {
  if (directoryIdentity(path) !== identity)
    throw Error("Private directory identity changed.");
  if (process.platform !== "win32") {
    const stat = lstatSync(path, { bigint: true });
    if ((stat.mode & 0o077n) !== 0n || stat.uid !== BigInt(process.getuid()))
      throw Error("Directory access is not private.");
  }
}

/** Establish private, inheritable access while an exclusively created directory is empty. */
export function protectEmptyDirectory(path, budgets = defaultAnalyzerLimits) {
  const identity = directoryIdentity(path);
  if (readdirSync(path).length) throw Error("Private directory must be empty.");
  if (process.platform === "win32") restrictWindowsAccess(path, budgets);
  else chmodSync(path, 0o700);
  verifyPrivateDirectory(path, identity);
  if (readdirSync(path).length)
    throw Error("Private directory changed during setup.");
  return identity;
}

/** Create a fresh private output without changing access to the existing parent. */
export function createPrivateDirectory(path, budgets) {
  const parent = dirname(path);
  const parentIdentity = directoryIdentity(parent);
  mkdirSync(path, { mode: 0o700 });
  if (directoryIdentity(parent) !== parentIdentity)
    throw Error("Private directory parent changed.");
  return protectEmptyDirectory(path, budgets);
}

function restrictWindowsAccess(path, budgets) {
  const deadline =
    budgets.privateDirectoryAccessTimeoutMs === null
      ? Infinity
      : performance.now() + budgets.privateDirectoryAccessTimeoutMs;
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  if (!systemRoot || !isAbsolute(systemRoot))
    throw Error("No system directory.");
  const system = join(systemRoot, "System32");
  const options = {
    cwd: fileURLToPath(new URL("../assets/", import.meta.url)),
    env: { SystemRoot: systemRoot, WINDIR: systemRoot },
    shell: false,
    windowsHide: true,
    maxBuffer: budgets.maxPrivateDirectoryCommandOutputBytes ?? Infinity,
  };
  function run(command, args) {
    const remaining =
      deadline === Infinity ? 0 : Math.floor(deadline - performance.now());
    if (deadline !== Infinity && remaining <= 0)
      throw Error("Private access deadline exceeded.");
    return spawnSync(command, args, { ...options, timeout: remaining });
  }
  const user = run(join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"]);
  if (user.error || user.signal || user.status !== 0)
    throw Error("Identity unavailable.");
  const sid = /"(S-1-(?:\d+-)*\d+)"\s*$/u.exec(
    user.stdout.toString("utf8").trim(),
  )?.[1];
  if (!sid) throw Error("Identity unavailable.");
  // A new directory has its parent's inherited entries. Remove those entries
  // and give only the current SID inheritable full access before writing bytes.
  const result = run(join(system, "icacls.exe"), [
    path,
    "/inheritance:r",
    "/grant:r",
    `*${sid}:(OI)(CI)F`,
  ]);
  if (result.error || result.signal || result.status !== 0)
    throw Error("Private access unavailable.");
}
