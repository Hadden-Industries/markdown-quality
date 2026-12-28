// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fail } from "./contracts.js";
import { contained } from "./path-containment.js";

/** Resolve host Git without command search in candidate working directories. */
export function bindGitExecutable(root, executable) {
  const candidates =
    executable !== undefined
      ? [executable]
      : (process.env.PATH ?? process.env.Path ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((entry) =>
            join(entry, process.platform === "win32" ? "git.exe" : "git"),
          );
  const git = candidates.find(
    (path) =>
      typeof path === "string" &&
      isAbsolute(path) &&
      existsSync(path) &&
      lstatSync(path).isFile() &&
      !contained(resolve(root), realpathSync(path)) &&
      (process.platform !== "win32" || path.toLowerCase().endsWith(".exe")),
  );
  if (!git)
    fail(
      "INVENTORY_FAILED",
      "Cannot bind native host Git outside consumer inputs.",
    );
  return realpathSync(git);
}

const exclusionLocations = [
  "HOME",
  "XDG_CONFIG_HOME",
  ...(process.platform === "win32"
    ? ["USERPROFILE", "HOMEDRIVE", "HOMEPATH"]
    : []),
];

/** Only the CLI can bind the host's per-user Git exclusions for a repair.
 * Configuration overrides that can redirect them cannot be replayed safely.
 */
export function bindGitExclusions() {
  if (
    Object.keys(process.env).some(
      (key) =>
        /^GIT_CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|PARAMETERS)$/iu.test(key) ||
        (/^GIT_CONFIG_KEY_[0-9]+$/iu.test(key) &&
          /^(?:core\.|include(?:if)?\.)/iu.test(process.env[key])),
    )
  )
    fail("UNSAFE_SELECTION", "Conflicting Git exclusion environment.");
  return Object.fromEntries(
    exclusionLocations
      .filter((key) => process.env[key] !== undefined)
      .map((key) => [key, process.env[key]]),
  );
}

/** Metadata-only Git reads. Bound membership queries require a clean stderr
 * because Git can omit unreadable exclusions while reporting success.
 */
export function readGit(
  gitExecutablePath,
  root,
  args,
  {
    timeoutMs = null,
    maxOutputBytes = null,
    exclusions,
    input,
    checkpoint,
  } = {},
) {
  const env = Object.fromEntries(
    ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP"]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  // Only a bound CLI membership read receives these locations. Never
  // merge a transported environment or expose it to analysis workers.
  if (exclusions)
    for (const key of exclusionLocations) {
      if (!Object.hasOwn(exclusions, key)) continue;
      if (typeof exclusions[key] !== "string")
        fail("INVENTORY_FAILED", "Invalid Git exclusion location.");
      env[key] = exclusions[key];
    }
  // Null ceilings omit the package bound; the native API's unbounded buffer
  // representation is Infinity, which never crosses a JSON boundary.
  // As in JSON Quality v2.0.0 src/repository-discovery.js, distinguish the
  // owning cancellation from the host Git budget. A synchronous child cannot
  // service the aggregate timer, so sample at both process boundaries.
  const remaining = checkpoint?.();
  if (remaining != null) timeoutMs = Math.min(remaining, timeoutMs ?? Infinity);
  const result = spawnSync(
    gitExecutablePath,
    [
      "--no-optional-locks",
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-C",
      root,
      ...args,
    ],
    {
      env,
      input,
      timeout: timeoutMs ?? 0,
      maxBuffer: maxOutputBytes ?? Infinity,
      windowsHide: true,
    },
  );
  if (!result.error || result.error.code === "ETIMEDOUT") checkpoint?.();
  if (
    result.error ||
    (result.status !== 0 &&
      !(args[0] === "check-ignore" && result.status === 1)) ||
    (exclusions && result.stderr.length)
  )
    fail("INVENTORY_FAILED", "Cannot establish complete Git metadata.");
  return result.stdout;
}
