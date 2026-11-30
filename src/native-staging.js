// SPDX-License-Identifier: AGPL-3.0-only
import {
  closeSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fail } from "./contracts.js";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";

import { sentenceToml } from "./native-policy.js";
import {
  isNativeInputName,
  nativeGroupCapacity,
  nativeInputName,
} from "./native-protocol.js";
import { contained as contains } from "./path-containment.js";
import { fileIdentity, openRegularFile } from "./regular-file.js";
import {
  protectEmptyDirectory,
  verifyPrivateDirectory,
} from "./private-directory.js";
export const nativeCheckConfig = sentenceToml(true);
const editorConfig = "root = true\n\n[*]\nmax_line_length = off\n";
const configFiles = new Map([
  ["snapper-check.toml", nativeCheckConfig],
  [".editorconfig", editorConfig],
]);
function identity(stat) {
  return { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
}
function same(stat, expected) {
  return Object.keys(expected).every((key) => stat[key] === expected[key]);
}
/** Establish a private external capability, or preserve the stdin path if unavailable. */
export function createNativeStaging(
  consumerRoot,
  budgets = defaultAnalyzerLimits,
  { reserveInputs = false } = {},
) {
  let token;
  try {
    const parent = realpathSync(tmpdir());
    // Never create even an empty staging directory inside the consumer checkout.
    if (
      contains(consumerRoot, parent) ||
      (process.platform === "win32" && parent.startsWith("\\\\"))
    )
      return null;
    const parentStat = lstatSync(parent, { bigint: true });
    if (
      process.platform !== "win32" &&
      parentStat.mode & 0o022n &&
      !(parentStat.mode & 0o1000n)
    )
      return null;
    const path = mkdtempSync(join(parent, "markdown-quality-native-"));
    token = {
      path,
      identity: fileIdentity(lstatSync(path, { bigint: true })),
      files: new Map(),
      reserveInputs: false,
    };
    protectEmptyDirectory(path, budgets);
    verifyNativeStaging(token, false);
    for (const [name, text] of configFiles) writeStagedFile(token, name, text);
    // Only the process that owns this directory creates files. Reserved input
    // identities survive the analysis thread, including transfers by value.
    if (reserveInputs) {
      for (let index = 0; index < nativeGroupCapacity; index++)
        writeStagedFile(token, nativeInputName(index), "");
      token.reserveInputs = true;
    }
    verifyNativeStaging(token);
    let closed = false;
    return {
      token,
      close() {
        if (closed) return;
        closed = true;
        closeNativeStaging(token);
      },
    };
  } catch {
    // No private document payload is written during capability establishment.
    if (token) closeNativeStaging(token);
    return null;
  }
}

/** Validate the originally created directory and immutable configuration boundary. */
export function verifyNativeStaging(token, checkConfiguration = true) {
  try {
    verifyPrivateDirectory(token.path, token.identity);
    if (checkConfiguration)
      for (const [name, text] of configFiles) {
        verifyStagedFile(token, token.files.get(name), text);
      }
  } catch {
    fail("NATIVE_STAGING", "Private native staging is unavailable or changed.");
  }
}

/** Write one package-selected exclusive file; its caller owns the returned identity. */
export function writeStagedFile(token, name, text) {
  verifyNativeStaging(token, false);
  if (!isNativeInputName(name) && !configFiles.has(name))
    fail("NATIVE_STAGING", "Invalid native staging input.");
  const path = join(token.path, name);
  if (token.reserveInputs && isNativeInputName(name)) {
    const file = token.files.get(name);
    let descriptor;
    try {
      if (!file || file.path !== path) throw Error("Missing owned input slot.");
      const opened = openRegularFile(path, { bigint: true, writable: true });
      descriptor = opened.descriptor;
      if (!same(opened.stat, file.identity) || opened.stat.size !== 0n)
        throw Error("Changed or occupied input slot.");
      writeFileSync(descriptor, text, "utf8");
      return file;
    } catch {
      fail("NATIVE_STAGING", "Cannot fill an owned native input slot.");
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }
  let descriptor, file;
  try {
    descriptor = openSync(path, "wx", 0o600);
    file = {
      path,
      identity: identity(fstatSync(descriptor, { bigint: true })),
    };
    token.files.set(name, file);
    writeFileSync(descriptor, text, "utf8");
    return file;
  } catch {
    if (descriptor !== undefined) {
      closeSync(descriptor);
      descriptor = undefined;
    }
    if (file) removeStagedFile(token, file);
    fail("NATIVE_STAGING", "Cannot prepare private native input.");
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** Remove only regular single-link files in the still-owned flat directory. */
export function removeStagedFile(token, file, { retire = false } = {}) {
  try {
    verifyNativeStaging(token, false);
    if (dirname(file.path) !== token.path) throw Error("Outside staging.");
    const name = basename(file.path);
    const owner = token.files.get(name);
    if (!owner || owner.path !== file.path)
      throw Error("Unowned staging input.");
    const reuse = token.reserveInputs && isNativeInputName(name) && !retire;
    const { stat, descriptor } = openRegularFile(file.path, {
      bigint: true,
      writable: reuse,
    });
    try {
      if (!same(stat, owner.identity) || !same(stat, file.identity))
        throw Error("Changed staging input.");
      if (reuse) {
        ftruncateSync(descriptor, 0);
        return;
      }
    } finally {
      closeSync(descriptor);
    }
    unlinkSync(file.path);
    token.files.delete(name);
  } catch {
    fail("NATIVE_CLEANUP", "Private native staging cleanup is incomplete.");
  }
}

/** Check bytes through the same handle whose complete identity was admitted. */
export function verifyStagedFile(token, file, text) {
  try {
    verifyNativeStaging(token, false);
    if (dirname(file.path) !== token.path) throw Error("Outside staging.");
    const { descriptor, stat } = openRegularFile(file.path, { bigint: true });
    try {
      if (
        !same(stat, file.identity) ||
        stat.size !== BigInt(Buffer.byteLength(text)) ||
        readFileSync(descriptor, "utf8") !== text
      )
        throw Error("Changed staging input.");
    } finally {
      closeSync(descriptor);
    }
  } catch {
    fail("NATIVE_STAGING", "Private native input changed before checking.");
  }
}

function closeNativeStaging(token) {
  try {
    verifyNativeStaging(token, false);
    const names = readdirSync(token.path);
    if (
      names.length !== token.files.size ||
      names.some((name) => !token.files.has(name))
    )
      throw Error("Unexpected staging contents.");
    for (const name of names) {
      removeStagedFile(token, token.files.get(name), { retire: true });
    }
    verifyNativeStaging(token, false);
    rmdirSync(token.path);
  } catch {
    fail("NATIVE_CLEANUP", "Private native staging cleanup is incomplete.");
  }
}
