// SPDX-License-Identifier: AGPL-3.0-only
import { createOperationalObserver } from "./operational-boundaries.js";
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

function unchanged(
  root,
  item,
  checkpoint,
  operationalObserver,
  code = "PREIMAGE_CHANGED",
) {
  // Only failures of the preimage check imply a changed destination.
  let inCheckpoint = false;
  function checkRead() {
    inCheckpoint = true;
    checkpoint();
    inCheckpoint = false;
  }
  try {
    readBoundedFile(
      root,
      item.observation.member,
      item.observation.maxBytes,
      code,
      "File size changed before replacement.",
      {
        document: true,
        operationalObserver,
        expected: item.observation,
        checkpoint: checkpoint && checkRead,
      },
    );
  } catch (error) {
    if (inCheckpoint || error.code === "SELECTION_LIMIT") throw error;
    fail(
      code,
      "File identity, permissions, or bytes changed before replacement.",
    );
  }
}
/** Admit only an unchanged single-link preimage using the original observation. */
export function assertReplacementPreimage(
  root,
  item,
  changeCode,
  checkpoint,
  operationalObserver,
) {
  unchanged(root, item, checkpoint, operationalObserver, changeCode);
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

/** Write privately, then revalidate at the rename boundary. Notify onPublished
 * synchronously once the rename succeeds, even if observation or close then
 * fails. Return the published identity and mode from the same open handle.
 */
export async function replaceDocument(
  root,
  item,
  output,
  {
    signal,
    checkpoint,
    budgets,
    validateCommit,
    onPublished,
    onUncertain,
  } = {},
) {
  function assertActive() {
    checkpoint?.();
    if (signal?.aborted) fail("CANCELLED", "Repair was cancelled.");
  }
  assertActive();
  assertReplacementPreimage(
    root,
    item,
    undefined,
    assertActive,
    createOperationalObserver(budgets, assertActive),
  );
  const parent = dirname(item.path);
  const { parentIdentity } = item.observation;
  const temp = join(parent, `.markdown-quality-${randomUUID()}.tmp`);
  if (directoryIdentity(parent) !== parentIdentity)
    fail("PREIMAGE_CHANGED", "The replacement directory changed.");
  let fd,
    temporaryIdentity,
    created = false;
  try {
    assertActive();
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
    assertActive();
    writeFileSync(fd, output, "utf8");
    assertActive();
    fchmodSync(fd, Number(item.stat.mode & 0o777n));
    assertActive();
    fsyncSync(fd);
    const staged = fstatSync(fd, { bigint: true });
    if (signal) await yieldTurn();
    assertActive();
    // The preparation checkpoint can admit an already scheduled policy change.
    // Check observed dependencies on the same turn as the guarded rename.
    verifyTemporary(temp, parentIdentity, temporaryIdentity);
    const operationalObserver = createOperationalObserver(
      budgets,
      assertActive,
      temp,
    );
    validateCommit?.(temp, operationalObserver);
    assertActive();
    unchanged(root, item, assertActive, operationalObserver);
    verifyTemporary(temp, parentIdentity, temporaryIdentity);
    assertActive();
    try {
      renameSync(temp, item.path);
    } catch (error) {
      // An intact staged name proves the move did not consume it. A lost
      // rename response with no such proof leaves the destination uncertain.
      try {
        verifyTemporary(temp, parentIdentity, temporaryIdentity);
      } catch {
        created = false;
        onUncertain?.();
      }
      throw error;
    }
    created = false;
    onPublished?.();
    // NTFS can inherit a recently deleted destination's creation time on
    // rename. Observe it on the held file, never on a possibly swapped path.
    const published = fstatSync(fd, { bigint: true });
    if (
      published.dev !== staged.dev ||
      published.ino !== staged.ino ||
      published.size !== staged.size ||
      published.mode !== staged.mode ||
      published.nlink !== 1n ||
      (process.platform !== "win32" &&
        published.birthtimeNs !== staged.birthtimeNs)
    )
      fail("REPLACEMENT_CHANGED", "The published replacement changed.");
    return {
      identity: fileIdentity(published),
      mode: String(published.mode),
    };
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created) {
      verifyTemporary(temp, parentIdentity, temporaryIdentity);
      unlinkSync(temp);
    }
  }
}
