// SPDX-License-Identifier: AGPL-3.0-only
// Test-only allocation pressure for the actual verified Snapper instance.
import { writeFileSync } from "node:fs";
import { threadId } from "node:worker_threads";

WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
  construct(Instance, args, identity) {
    const instance = Reflect.construct(Instance, args, identity);
    const native = instance.exports;
    if (!native.wasmconfig_set_max_width) return instance;
    let configured = false;
    Object.defineProperty(instance, "exports", {
      value: {
        ...native,
        wasmconfig_set_max_width(...args) {
          const result = native.wasmconfig_set_max_width(...args);
          configured = true;
          return result;
        },
        __wbindgen_export(size, ...args) {
          if (configured && size >= 2_000_000) {
            const pages = native.memory.buffer.byteLength / 65_536;
            native.memory.grow(4096 - pages);
            try {
              return native.__wbindgen_export(size, ...args);
            } catch (error) {
              writeFileSync(
                new URL("./pressure-observed.json", import.meta.url),
                JSON.stringify({
                  threadId,
                  type: error.name,
                  bytes: native.memory.buffer.byteLength,
                }),
              );
              throw error;
            }
          }
          return native.__wbindgen_export(size, ...args);
        },
      },
    });
    return instance;
  },
});
