// SPDX-License-Identifier: AGPL-3.0-only
import {
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { readBoundedFile } from "./consumer-root.js";
import { directoryIdentity } from "./private-directory.js";
import { fail } from "./contracts.js";
import { fileIdentity } from "./regular-file.js";

function unchanged(root, item, code = "PREIMAGE_CHANGED") {
  try {
    readBoundedFile(
      root,
      item.observation.member,
      item.observation.maxBytes,
      code,
      "File size changed before replacement.",
      { document: true, expected: item.observation },
    );
  } catch {
    fail(
      code,
      "File identity, permissions, or bytes changed before replacement.",
    );
  }
}
/** Admit only an unchanged single-link preimage using the original observation. */
export function assertReplacementPreimage(root, item, changeCode) {
  unchanged(root, item, changeCode);
  if (
    typeof process.getuid === "function" &&
    item.stat.uid !== BigInt(process.getuid())
  )
    fail(
      "FILE_OWNERSHIP",
      "Formatting a file owned by another user is unsupported.",
    );
}
function verifyTemporary(path, parentIdentity, temporaryIdentity) {
  if (directoryIdentity(dirname(path)) !== parentIdentity)
    fail("REPLACEMENT_CHANGED", "The owned replacement directory changed.");
  const stat = lstatSync(path, { bigint: true });
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1n ||
    fileIdentity(stat) !== temporaryIdentity
  )
    fail(
      "REPLACEMENT_CHANGED",
      "The owned replacement file or its directory changed.",
    );
}

function assertActive(signal) {
  if (signal?.aborted) fail("CANCELLED", "Repair was cancelled.");
}

/** Write privately, then revalidate at the rename boundary. Return the staged
 * handle's identity and mode so subsequent commits can check the confirmed output
 * without trusting a fresh pathname lookup after publication.
 */
export async function replaceDocument(
  root,
  item,
  output,
  { signal, validateCommit } = {},
) {
  assertActive(signal);
  assertReplacementPreimage(root, item);
  const parent = dirname(item.path);
  const { parentIdentity } = item.observation;
  const temp = join(parent, `.markdown-quality-${randomUUID()}.tmp`);
  if (directoryIdentity(parent) !== parentIdentity)
    fail("PREIMAGE_CHANGED", "The replacement directory changed.");
  let fd,
    temporaryIdentity,
    created = false;
  try {
    fd = openSync(temp, "wx", Number(item.stat.mode & 0o777n));
    created = true;
    const handle = fstatSync(fd, { bigint: true });
    const named = lstatSync(temp, { bigint: true });
    if (
      !named.isFile() ||
      named.isSymbolicLink() ||
      named.nlink !== 1n ||
      named.ino !== handle.ino ||
      named.birthtimeNs !== handle.birthtimeNs ||
      (process.platform !== "win32" && named.dev !== handle.dev)
    )
      fail(
        "REPLACEMENT_CHANGED",
        "The replacement pathname lost its opened file.",
      );
    temporaryIdentity = fileIdentity(named);
    writeFileSync(fd, output, "utf8");
    fchmodSync(fd, Number(item.stat.mode & 0o777n));
    fsyncSync(fd);
    const staged = fstatSync(fd, { bigint: true });
    const published = {
      identity: fileIdentity(staged),
      mode: String(staged.mode),
    };
    closeSync(fd);
    fd = undefined;
    if (signal) await yieldTurn();
    assertActive(signal);
    // The preparation checkpoint can admit an already scheduled policy change.
    // Check observed dependencies on the same turn as the guarded rename.
    verifyTemporary(temp, parentIdentity, temporaryIdentity);
    validateCommit?.(temp);
    unchanged(root, item);
    verifyTemporary(temp, parentIdentity, temporaryIdentity);
    assertActive(signal);
    renameSync(temp, item.path);
    created = false;
    return published;
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created) {
      verifyTemporary(temp, parentIdentity, temporaryIdentity);
      unlinkSync(temp);
    }
  }
}
