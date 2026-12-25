// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { manifest, resolveSnapperTool } from "../../src/snapper-tool.js";

function pinnedSource(path, expected) {
  const bytes = readFileSync(new URL(path, import.meta.url));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    expected,
    path,
  );
  return bytes.toString("utf8");
}

/** Admit the pinned adapter and manifest before starting a checkout observation. */
export async function checkoutSnapperRuntime() {
  const adapterPath = "../../src/wasm-tool.js";
  const adapterSha256 =
    "b96943aed925449fc976aec7636d165280eef197c86a1e2e8d3b14376527ce98";
  pinnedSource(adapterPath, adapterSha256);
  assert.deepEqual(
    manifest,
    JSON.parse(
      pinnedSource(
        "../../assets/tool-manifest.json",
        "c0bdfb46bc46043216d8fe3fc13610624e0c26623a83ec09d068c12b08879f09",
      ),
    ),
    "Loaded Snapper build manifest",
  );
  const { createSnapperRuntime } = await import(
    new URL(adapterPath, import.meta.url).href
  );
  pinnedSource(adapterPath, adapterSha256);
  const { formatterReferencePins } = await import("../compare-formatters.mjs");
  const tool = resolveSnapperTool();
  const { snapper, glueSha256, wasmSha256, sentencePolicySha256 } =
    formatterReferencePins;
  assert.deepEqual(
    [tool.version, tool.glueSha256, tool.wasmSha256, tool.sentencePolicySha256],
    [snapper, glueSha256, wasmSha256, sentencePolicySha256],
    "Checkout Snapper reference identity",
  );
  return createSnapperRuntime(tool);
}
