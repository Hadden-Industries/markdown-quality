// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { takeSnapperPreimages, verifySnapperAssets } from "./snapper-assets.js";
import { OperationError, exceeds, fail } from "./contracts.js";
import { admitSnapperTool, manifest } from "./snapper-tool.js";
import { sentenceDefaults } from "./sentence-policy.js";
import { validateSentenceReport } from "./sentence-checks.js";

/** Validate the full approved import and export tables before instantiation. */
function validateSnapperModule(module, identity) {
  if (
    !(module instanceof WebAssembly.Module) ||
    !isDeepStrictEqual(WebAssembly.Module.imports(module), identity.imports) ||
    !isDeepStrictEqual(WebAssembly.Module.exports(module), identity.exports)
  )
    throw new OperationError(
      "TOOL_IDENTITY",
      "Unexpected Snapper WASM interface.",
    );
  return module;
}

/** Compile only the pinned module from a package-owned regular file. */
function loadSnapperModule(bytes, identity) {
  let module;
  try {
    module = new WebAssembly.Module(bytes);
  } catch {
    throw new OperationError(
      "TOOL_IDENTITY",
      "Snapper WASM failed to compile.",
    );
  }
  return validateSnapperModule(module, identity);
}

/** Import the verified glue preimage without another path lookup. */
async function importSnapperGlue(bytes) {
  try {
    return await import(
      "data:text/javascript;base64," + bytes.toString("base64")
    );
  } catch {
    throw new OperationError(
      "NATIVE_FAILURE",
      "Snapper WASM glue could not load.",
    );
  }
}

/** Instantiate an admitted module with the verified bindings in this worker. */
function initializeSnapper(glue, module, identity) {
  let exports;
  try {
    exports = glue.initSync({ module });
  } catch {
    throw new OperationError(
      "NATIVE_FAILURE",
      "Snapper WASM could not initialize.",
    );
  }
  const memory = exports.memory;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    !(memory.buffer instanceof ArrayBuffer) ||
    memory.buffer.byteLength !== identity.memory.initialPages * 65_536
  )
    throw new OperationError(
      "TOOL_IDENTITY",
      "Unexpected Snapper WASM memory.",
    );
  // The version call can grow the Rust allocator's linear memory.
  const initialBytes = memory.buffer.byteLength;
  let version;
  try {
    version = glue.version();
  } catch {
    throw new OperationError(
      "NATIVE_FAILURE",
      "Snapper WASM version probe failed.",
    );
  }
  if (version !== identity.version)
    throw new OperationError(
      "TOOL_VERSION",
      "Unexpected Snapper WASM version.",
    );
  return { glue, memory, version, initialBytes };
}

/** Own the only mutable Snapper instance and configuration in a document worker. */
export async function createSnapperRuntime(claim, verified) {
  const actual = admitSnapperTool(claim);
  const identity = manifest.engine;
  const bytes = takeSnapperPreimages(verified ?? verifySnapperAssets());
  const module = loadSnapperModule(bytes.wasm, identity);
  const glue = await importSnapperGlue(bytes.glue);
  const { memory } = initializeSnapper(glue, module, identity);
  const config = new glue.WasmConfig();
  config.set_format(glue.WasmFormat.Markdown);
  config.set_max_width(sentenceDefaults.max_width);
  let poisoned = false;

  function invoke(limit, operation) {
    if (poisoned)
      fail("NATIVE_FAILURE", "Snapper instance is no longer available.");
    let output;
    try {
      output = operation(config, limit ?? undefined);
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) poisoned = true;
      fail(
        "NATIVE_FAILURE",
        "Snapper WASM failed or exceeded its resource limits.",
      );
    }
    const bytes = Buffer.byteLength(output);
    if (exceeds(bytes, limit))
      fail("NATIVE_FAILURE", "Snapper output exceeds the selected size limit.");
    return { output, bytes };
  }

  return {
    identity: actual,
    format(text, budgets) {
      return invoke(
        budgets.maxSentenceFormatterOutputBytes,
        (settings, limit) => glue.formatText(text, settings, limit),
      ).output;
    },
    check(text, budgets, remainingBytes) {
      if (exceeds(Buffer.byteLength(text), budgets.maxDocumentBytes))
        fail(
          "DOCUMENT_LIMIT",
          "Snapper input exceeds the selected size limit.",
        );
      const { output, bytes } = invoke(remainingBytes, (settings, limit) =>
        glue.checkText(text, settings, undefined, limit),
      );
      return { report: validateSentenceReport(output, text), bytes };
    },
    get retireWorker() {
      // Keep at most an observed 16 MiB per idle worker after a heavy call.
      return poisoned || memory.buffer.byteLength >= 16 * 1024 * 1024;
    },
  };
}
