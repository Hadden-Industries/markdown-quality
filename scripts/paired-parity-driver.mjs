// SPDX-License-Identifier: AGPL-3.0-only
/** Untimed correctness observations on the frozen public fixture inputs. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const [packageRoot, backend, specPath, output] = process.argv.slice(2);
assert.ok(["native", "wasm", "first-party"].includes(backend));
const sentenceLimits = backend !== "native";
const spec = JSON.parse(readFileSync(specPath, "utf8"));
const require = createRequire(join(packageRoot, "package.json"));
const sdk = await import(
  pathToFileURL(require.resolve("@hadden-industries/markdown-quality"))
);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const write = (filename, report) =>
  writeFileSync(join(output, filename), JSON.stringify(report) + "\n", {
    flag: "wx",
  });

const logicalRoot = join(output, "logical-data");
mkdirSync(logicalRoot);
for (const fixture of spec.fixtures) {
  const input = Buffer.from(fixture.contentBase64, "base64");
  assert.equal(sha256(input), fixture.sha256);
  for (const mode of ["check", "format"]) {
    const report = sdk.validateQualityResult(
      await sdk.processLogicalDocument({
        root: logicalRoot,
        path: fixture.name + ".md",
        content: input,
        mode,
      }),
    );
    assert.notEqual(report.exitCode, 2, JSON.stringify(report.errors));
    assert.deepEqual(report.writtenPaths, []);
    write(fixture.name + "-" + mode + ".json", report);
  }
}

const faultRoot = join(output, "fault-data");
mkdirSync(faultRoot);
const fused = spec.fixtures.find(({ name }) => name === "fused");
const faultFile = join(faultRoot, "fused.md");
const faultBytes = Buffer.from(fused.contentBase64, "base64");
writeFileSync(faultFile, faultBytes, { flag: "wx" });
for (const [name, analyzerLimits] of [
  [
    "formatter-timeout",
    {
      [sentenceLimits
        ? "sentenceFormatterTimeoutMs"
        : "nativeInvocationTimeoutMs"]: 1,
      documentAnalysisTimeoutMs: null,
    },
  ],
  [
    "formatter-output",
    {
      [sentenceLimits
        ? "maxSentenceFormatterOutputBytes"
        : "maxNativeOutputBytes"]: 16,
    },
  ],
]) {
  const report = sdk.validateQualityResult(
    await sdk.runQuality({
      root: faultRoot,
      files: ["fused.md"],
      mode: "format",
      analyzerLimits,
    }),
  );
  assert.equal(report.exitCode, 2, name + " did not report failure");
  assert.equal(report.errors[0]?.code, "NATIVE_FAILURE");
  assert.deepEqual(report.writtenPaths, []);
  assert.ok(readFileSync(faultFile).equals(faultBytes));
  write(name + ".json", report);
}

const writeRoot = join(output, "second-pass-data");
mkdirSync(writeRoot);
for (const [name, body] of Object.entries(spec.writeInputs)) {
  const destination = join(writeRoot, name);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, body, { flag: "wx" });
}
const files = Object.keys(spec.writeInputs).sort();
const actual = () =>
  Object.fromEntries(
    files.map((file) => [file, sha256(readFileSync(join(writeRoot, file)))]),
  );
const first = sdk.validateQualityResult(
  await sdk.runQuality({ root: writeRoot, files, mode: "format" }),
);
assert.equal(first.exitCode, 0, JSON.stringify(first.errors));
assert.deepEqual(first.writtenPaths, files);
const firstPass = actual();
assert.deepEqual(firstPass, spec.writeExpected);
write("first-pass.json", first);
const second = sdk.validateQualityResult(
  await sdk.runQuality({ root: writeRoot, files, mode: "format" }),
);
assert.equal(second.exitCode, 0, JSON.stringify(second.errors));
assert.deepEqual(second.writtenPaths, []);
assert.deepEqual(actual(), firstPass);
write("second-pass.json", second);
