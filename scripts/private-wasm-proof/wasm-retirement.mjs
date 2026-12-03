// SPDX-License-Identifier: AGPL-3.0-only
// Test-only adapter check. A benign mocked error exercises refusal without memory pressure.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root] = process.argv.slice(2);
const load = (name) => import(pathToFileURL(join(root, "src", name)));
const [
  { createSnapperRuntime },
  { resolveSnapperTool },
  { defaultAnalyzerLimits },
] = await Promise.all(
  ["wasm-tool.js", "snapper-tool.js", "analyzer-limits.js"].map(load),
);

const Instance = WebAssembly.Instance;
let calls = 0,
  memory;
WebAssembly.Instance = new Proxy(Instance, {
  construct(target, args, identity) {
    const instance = Reflect.construct(target, args, identity);
    const original = instance.exports;
    if (!original.formatText) return instance;
    memory = original.memory;
    Object.defineProperty(instance, "exports", {
      value: {
        ...original,
        formatText() {
          calls++;
          throw new WebAssembly.RuntimeError("Benign adapter test error");
        },
      },
    });
    return instance;
  },
});
try {
  const adapter = await createSnapperRuntime(resolveSnapperTool());
  assert.equal(adapter.retireWorker, false);
  assert.throws(() => adapter.format("A sentence.\n", defaultAnalyzerLimits), {
    code: "NATIVE_FAILURE",
  });
  assert.equal(adapter.retireWorker, true);
  assert.ok(memory.buffer.byteLength < 16 * 1024 * 1024);
  assert.throws(
    () => adapter.format("Another sentence.\n", defaultAnalyzerLimits),
    {
      code: "NATIVE_FAILURE",
      message: "Snapper instance is no longer available.",
    },
  );
  assert.equal(
    calls,
    1,
    "The poisoned adapter must refuse a second engine call",
  );
  console.log(
    JSON.stringify({
      refusedAfterRuntimeError: true,
      called: calls,
      linearBytes: memory.buffer.byteLength,
    }),
  );
} finally {
  WebAssembly.Instance = Instance;
}
