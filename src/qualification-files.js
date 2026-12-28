// SPDX-License-Identifier: AGPL-3.0-only
import {
  closeSync,
  fstatSync,
  lstatSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { directoryIdentity } from "./private-directory.js";
import { safePath } from "./consumer-root.js";
import { exceeds, fail } from "./contracts.js";
import { fingerprint } from "./stat-fingerprint.js";
import { openRegularFile, statRegularFile } from "./regular-file.js";

/** Read bounded evidence and confirm that the same regular object and ancestry remain present. */
export function readQualificationFile(
  root,
  path,
  bound,
  { allowTruncation = false, limitCode = "EVIDENCE_LIMIT", checkpoint } = {},
) {
  const rootIdentity = directoryIdentity(root);
  const full = safePath(root, path, { file: true });
  const parent = dirname(full);
  const parentIdentity =
    parent === root ? rootIdentity : directoryIdentity(parent);
  const pathStat = lstatSync(full);
  if (
    pathStat.nlink !== 1 ||
    (!allowTruncation && exceeds(pathStat.size, bound))
  )
    fail(limitCode, "Evidence requires bounded singly linked files.");
  let opened;
  try {
    opened = openRegularFile(full);
  } catch {
    fail("EVIDENCE_CHANGED", "Evidence changed during packaging.");
  }
  const { descriptor: fd, stat: before } = opened;
  try {
    if (!allowTruncation && exceeds(before.size, bound))
      fail(limitCode, "Evidence requires bounded singly linked files.");
    const bytes = Buffer.alloc(
      bound === null ? before.size : Math.min(before.size, bound),
    );
    let offset = 0;
    while (offset < bytes.length) {
      checkpoint?.();
      const count = readSync(
        fd,
        bytes,
        offset,
        checkpoint
          ? Math.min(65536, bytes.length - offset)
          : bytes.length - offset,
        offset,
      );
      if (!count)
        fail("EVIDENCE_CHANGED", "Evidence changed during packaging.");
      offset += count;
    }
    let current;
    try {
      if (
        directoryIdentity(root) !== rootIdentity ||
        (parent !== root && directoryIdentity(parent) !== parentIdentity)
      )
        fail("EVIDENCE_CHANGED", "Evidence directory changed.");
      current = statRegularFile(safePath(root, path, { file: true }));
    } catch {
      fail("EVIDENCE_CHANGED", "Evidence changed during packaging.");
    }
    if (
      fingerprint(before) !== fingerprint(fstatSync(fd)) ||
      fingerprint(before) !== fingerprint(current) ||
      current.nlink !== before.nlink ||
      current.mode !== before.mode
    )
      fail("EVIDENCE_CHANGED", "Evidence changed during packaging.");
    return {
      bytes,
      originalSize: before.size,
      truncated: exceeds(before.size, bound),
    };
  } finally {
    closeSync(fd);
  }
}

/** A report may describe only the fixed receipt for its next sample position. */
export function qualificationReceiptPath(sample, number, code) {
  const member = `sample-${number}/receipt.json`;
  if (
    sample?.index !== number ||
    sample.receiptPath !== member ||
    !/^[a-f0-9]{64}$/u.test(sample.receiptSha256 ?? "")
  )
    fail(code, "Invalid sample receipt reference.");
  return member;
}

/** Create a file exclusively below its validated output directory. */
export function writeQualificationFile(root, member, bytes) {
  const directory = safePath(root, dirname(member));
  directoryIdentity(directory);
  writeFileSync(join(directory, member.split("/").at(-1)), bytes, {
    flag: "wx",
    mode: 0o600,
  });
}
