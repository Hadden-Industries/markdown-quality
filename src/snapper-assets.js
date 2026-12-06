// SPDX-License-Identifier: AGPL-3.0-only
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OperationError, packageRoot } from "./contracts.js";
import { readBoundedFile } from "./consumer-root.js";
import { directoryIdentity } from "./private-directory.js";
import { manifest } from "./snapper-tool.js";

const root = resolve(fileURLToPath(packageRoot));
const assets = join(root, "assets");

/** Read one complete, pinned preimage through the package's regular-file boundary. */
export function readSnapperAsset(kind) {
  const name = kind === "wasm" ? "snapper_bg.wasm" : "snapper.js";
  const member = "assets/wasm/" + name;
  const expected = manifest.engine[kind];
  let file;
  try {
    const assetsIdentity = directoryIdentity(assets);
    file = readBoundedFile(
      root,
      member,
      expected.bytes,
      "TOOL_IDENTITY",
      "Snapper artifact exceeds its recorded size.",
    );
    if (
      directoryIdentity(root) !== file.observation.rootIdentity ||
      directoryIdentity(assets) !== assetsIdentity ||
      directoryIdentity(dirname(file.path)) !== file.observation.parentIdentity
    )
      throw new OperationError(
        "TOOL_IDENTITY",
        "Snapper artifact ancestry changed.",
      );
  } catch (error) {
    const code = error.code === "ENOENT" ? "MISSING_TOOL" : "TOOL_IDENTITY";
    throw new OperationError(
      code,
      "Snapper artifact is unavailable or unsafe: " + name,
    );
  }
  if (
    file.observation.size !== expected.bytes ||
    file.observation.sha256 !== expected.sha256
  )
    throw new OperationError(
      "TOOL_IDENTITY",
      "Snapper artifact digest or size differs: " + name,
    );
  return file.bytes;
}

/** Nonempty inspection checks both immutable assets without loading their runtime. */
export function verifySnapperAssets() {
  const verified = Object.freeze({});
  preimages.set(verified, {
    wasm: readSnapperAsset("wasm"),
    glue: readSnapperAsset("glue"),
  });
  return verified;
}

const preimages = new WeakMap();

/** Reuse the exact handle-read bytes once, while keeping them private. */
export function takeSnapperPreimages(verified) {
  const bytes = preimages.get(verified);
  if (!bytes)
    throw new OperationError(
      "TOOL_IDENTITY",
      "Snapper artifact preimage is unavailable.",
    );
  preimages.delete(verified);
  return bytes;
}
