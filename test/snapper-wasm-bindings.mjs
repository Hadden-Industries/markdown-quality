// SPDX-License-Identifier: AGPL-3.0-only
// Run against the two original files emitted by wasm-bindgen in a private build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";

const [gluePath, modulePath, mode, targetPath] = process.argv.slice(2);
assert.ok(gluePath && modulePath, "Supply the glue and WASM module paths.");
const bytes = await readFile(modulePath);
const module = new WebAssembly.Module(bytes);

function readU32(cursor) {
  let value = 0;
  let shift = 0;
  let byte;
  do {
    byte = bytes[cursor.offset++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
  } while (byte & 0x80);
  return value;
}

function* sections() {
  const cursor = { offset: 8 };
  while (cursor.offset < bytes.length) {
    const start = cursor.offset;
    const id = bytes[cursor.offset++];
    const size = readU32(cursor);
    const payload = cursor.offset;
    const end = payload + size;
    yield { id, start, payload, end };
    cursor.offset = end;
  }
}

// The engine validates the binary. Its API exposes the memory export name.
function memoryDeclaration() {
  const section = [...sections()].find(({ id }) => id === 5);
  assert.ok(section, "Missing memory declaration.");
  const cursor = { offset: section.payload };
  assert.equal(readU32(cursor), 1, "The module must define one memory.");
  const flags = readU32(cursor);
  assert.ok(flags === 0 || flags === 1, "Expected unshared wasm32 memory.");
  const initialPages = readU32(cursor);
  const maximumPages = flags === 1 ? readU32(cursor) : null;
  assert.equal(
    cursor.offset,
    section.end,
    "Unexpected memory declaration bytes.",
  );
  return { initialPages, maximumPages };
}

if (mode === "--describe") {
  const sections = WebAssembly.Module.customSections(module, ".dep-v0");
  assert.equal(
    sections.length,
    1,
    "Exactly one auditable section is required.",
  );
  console.log(
    JSON.stringify({
      imports: WebAssembly.Module.imports(module),
      exports: WebAssembly.Module.exports(module),
      memory: memoryDeclaration(),
      auditableSectionSha256: createHash("sha256")
        .update(new Uint8Array(sections[0]))
        .digest("hex"),
    }),
  );
  process.exit(0);
}
if (mode === "--omit-audit") {
  const kept = [bytes.subarray(0, 8)];
  let removed = 0;
  for (const { id, start, payload, end } of sections()) {
    if (id === 0) {
      const cursor = { offset: payload };
      const nameLength = readU32(cursor);
      if (
        bytes.toString("utf8", cursor.offset, cursor.offset + nameLength) ===
        ".dep-v0"
      ) {
        removed++;
        continue;
      }
    }
    kept.push(bytes.subarray(start, end));
  }
  assert.equal(removed, 1, "The negative control must remove one section.");
  const stripped = Buffer.concat(kept);
  const negativeModule = new WebAssembly.Module(stripped);
  assert.equal(
    WebAssembly.Module.customSections(negativeModule, ".dep-v0").length,
    0,
  );
  await writeFile(targetPath, stripped, { flag: "wx" });
  process.exit(0);
}
assert.equal(mode, undefined);
const glue = await readFile(gluePath);
globalThis.fetch = () => {
  throw new Error("Snapper attempted a runtime fetch");
};
const { WasmConfig, WasmFormat, checkText, formatText, initSync, version } =
  await import(`data:text/javascript;base64,${glue.toString("base64")}`);
initSync({ module });

const input = "# Heading\n\nOne sentence. Another sentence.\n";
const formatted = "# Heading\n\nOne sentence.\nAnother sentence.\n";

function withMarkdownConfig(run) {
  const config = new WasmConfig();
  try {
    config.set_format(WasmFormat.Markdown);
    config.set_max_width(0);
    return run(config);
  } finally {
    config.free();
  }
}

test("the pinned formatter enforces an exact UTF-8 output ceiling", () => {
  assert.equal(version(), "0.11.9");
  withMarkdownConfig((config) => {
    const unicodeInput = input.replace("One sentence", "One café sentence");
    const expected = formatted.replace("One sentence", "One café sentence");
    const bytes = Buffer.byteLength(expected);
    assert.ok(bytes > expected.length);
    assert.equal(formatText(unicodeInput, config, bytes), expected);
    assert.throws(
      () => formatText(unicodeInput, config, bytes - 1),
      /formatted output exceeds its byte limit/u,
    );
    assert.equal(formatText(unicodeInput, config, 2 ** 32 + 1), expected);
    assert.equal(formatText(unicodeInput, config, undefined), expected);
    assert.equal(formatText("", config, 0), "");
  });
});

test("checks serialize exact complete findings within the caller's byte limit", () => {
  withMarkdownConfig((config) => {
    const unicodeInput = input.replace("One sentence", "One café sentence");
    const expected = {
      wouldReformat: true,
      diagnostics: [
        {
          line: 3,
          kind: "fused",
          excerpt: "One café sentence. Another sentence.",
        },
      ],
    };
    const bytes = Buffer.byteLength(JSON.stringify(expected));
    assert.deepEqual(
      JSON.parse(checkText(unicodeInput, config, undefined, bytes)),
      expected,
    );
    assert.throws(
      () => checkText(unicodeInput, config, undefined, bytes - 1),
      /check output exceeds its byte limit/u,
    );
    assert.deepEqual(
      JSON.parse(checkText(unicodeInput, config, undefined, 2 ** 32 + 1)),
      expected,
    );
    assert.deepEqual(JSON.parse(checkText(formatted, config)), {
      wouldReformat: false,
      diagnostics: [],
    });
  });
});

test("checks preserve meaningful thresholds and accept explicit suppression", () => {
  const input = "One sentence, and a clause. Another sentence.\n";
  withMarkdownConfig((config) => {
    assert.equal(
      formatText(input, config),
      "One sentence, and a clause.\nAnother sentence.\n",
    );
    const kinds = (threshold) =>
      JSON.parse(checkText(input, config, threshold)).diagnostics.map(
        ({ kind }) => kind,
      );
    assert.deepEqual(kinds(12), ["fused", "long"]);
    assert.deepEqual(kinds(undefined), ["fused"]);
    assert.deepEqual(kinds(2 ** 32 + 1), ["fused"]);
    assert.deepEqual(kinds(Number.MAX_SAFE_INTEGER), ["fused"]);
  });
});

test("the ABI rejects invalid JavaScript numeric limits", () => {
  withMarkdownConfig((config) => {
    for (const invalid of [-1, 1.5, 2 ** 53, Infinity, NaN]) {
      assert.throws(
        () => formatText(input, config, invalid),
        /output byte limit must be a nonnegative safe integer/u,
      );
      assert.throws(
        () => checkText(input, config, invalid),
        /long threshold must be a nonnegative safe integer/u,
      );
    }
  });
});
