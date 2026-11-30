// SPDX-License-Identifier: AGPL-3.0-only
import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs";

const pathFields = [
  "dev",
  "ino",
  "mode",
  "nlink",
  "size",
  "mtimeMs",
  "ctimeMs",
  "birthtimeMs",
  "birthtimeNs",
];
const fileFields = pathFields.filter((field) => field !== "dev");
const equal = (left, right, fields) =>
  fields.every((field) => left[field] === right[field]);
const regular = (stat) => stat.isFile() && !stat.isSymbolicLink();

/** Serialisable identity of an observed file or directory, independent of its contents. */
export const fileIdentity = (stat) =>
  [stat.dev, stat.ino, stat.birthtimeNs ?? stat.birthtimeMs].join(":");

/** Open and cross-check a regular leaf; by default it must have one link.
 * The caller owns ancestor/root admission
 * and must close descriptor. stat is the handle observation, never a path stat.
 * Older Windows Node versions represent dev differently in lstat and fstat.
 * Keep full path-to-path checks, bind the other file fields across observations,
 * and let consumers compare full handle identities, including dev, over time.
 * These are bounded observations, not filesystem locking or an atomic snapshot.
 */
export function openRegularFile(
  path,
  { allowHardLinks = false, writable = false, ...options } = {},
) {
  let descriptor;
  try {
    const before = lstatSync(path, options);
    if (
      !regular(before) ||
      (!allowHardLinks && before.nlink !== 1 && before.nlink !== 1n)
    )
      throw Object.assign(new Error("Expected a regular single-link file."), {
        code: regular(before) ? "HARD_LINK" : "INVALID_FILE",
      });
    // Native POSIX flags also avoid following a replaced leaf or blocking on a
    // substituted FIFO. Windows supplies neither flag; path checks remain mandatory.
    descriptor = openSync(
      path,
      (writable ? constants.O_RDWR : constants.O_RDONLY) |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    const stat = fstatSync(descriptor, options);
    const after = lstatSync(path, options);
    if (
      !regular(stat) ||
      !regular(after) ||
      !equal(before, after, pathFields) ||
      !equal(before, stat, fileFields) ||
      (process.platform !== "win32" && before.dev !== stat.dev)
    )
      throw Object.assign(new Error("File changed while being opened."), {
        code: "INVALID_FILE",
      });
    return { descriptor, stat };
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    throw error;
  }
}

/** Observe the authoritative handle stat without retaining an open descriptor. */
export function statRegularFile(path, options = {}) {
  const { descriptor, stat } = openRegularFile(path, options);
  try {
    return stat;
  } finally {
    closeSync(descriptor);
  }
}
