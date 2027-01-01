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
import { synchronousTimeout } from "./execution-deadline.js";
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
export function protectEmptyDirectory(
  path,
  budgets = defaultAnalyzerLimits,
  checkpoint,
) {
  const identity = directoryIdentity(path);
  if (readdirSync(path).length) throw Error("Private directory must be empty.");
  if (process.platform === "win32")
    restrictWindowsAccess(path, budgets, checkpoint);
  else chmodSync(path, 0o700);
  verifyPrivateDirectory(path, identity);
  if (readdirSync(path).length)
    throw Error("Private directory changed during setup.");
  return identity;
}

/** Create a fresh private output without changing access to the existing parent. */
export function createPrivateDirectory(path, budgets, checkpoint) {
  const parent = dirname(path);
  const parentIdentity = directoryIdentity(parent);
  checkpoint?.();
  mkdirSync(path, { mode: 0o700 });
  if (directoryIdentity(parent) !== parentIdentity)
    throw Error("Private directory parent changed.");
  return protectEmptyDirectory(path, budgets, checkpoint);
}

function restrictWindowsAccess(path, budgets, checkpoint) {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  if (!systemRoot || !isAbsolute(systemRoot))
    throw Error("No system directory.");
  // Replace the access list as a whole. A newly created directory can also
  // have explicit grants, which disabling inheritance alone leaves in place.
  const command = `
    $ErrorActionPreference = 'Stop'
    $access = [Security.AccessControl.DirectorySecurity]::new()
    $access.SetAccessRuleProtection($true, $false)
    $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
      [Security.Principal.WindowsIdentity]::GetCurrent().User,
      [Security.AccessControl.FileSystemRights]::FullControl,
      $inherit,
      [Security.AccessControl.PropagationFlags]::None,
      [Security.AccessControl.AccessControlType]::Allow)
    $access.AddAccessRule($rule)
    [IO.Directory]::SetAccessControl($env:MARKDOWN_QUALITY_PRIVATE_DIRECTORY, $access)
  `;
  const result = spawnSync(
    join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    {
      cwd: fileURLToPath(new URL("../assets/", import.meta.url)),
      env: {
        SystemRoot: systemRoot,
        WINDIR: systemRoot,
        MARKDOWN_QUALITY_PRIVATE_DIRECTORY: path,
      },
      shell: false,
      windowsHide: true,
      timeout: synchronousTimeout(
        budgets.privateDirectoryAccessTimeoutMs,
        checkpoint,
      ),
      maxBuffer: budgets.maxPrivateDirectoryCommandOutputBytes ?? Infinity,
    },
  );
  checkpoint?.();
  if (result.error?.code === "ETIMEDOUT")
    throw Error("Private access deadline exceeded.");
  if (result.error || result.signal || result.status !== 0) {
    const outcome = result.error?.code ?? result.signal ?? result.status;
    throw Error(`Private access unavailable (${outcome}).`, {
      cause: result.error,
    });
  }
}
