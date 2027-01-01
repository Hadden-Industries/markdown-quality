// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  canonicalJson,
  deepFreeze,
  digest,
  fail,
  metadata,
  packageRoot,
} from "./contracts.js";
import { sentencePolicySha256 } from "./sentence-policy.js";

// Source checkouts additionally contain evidence readers and the retired v4
// adapter for reproducing historical observations. npm excludes those files.
const development = new Set([
  "qualification-evidence.js",
  "snapper-tool.js",
  "snapper-assets.js",
  "wasm-tool.js",
  "wasm-report.js",
]);
function sourceDigests() {
  const entries = readdirSync(new URL("./", import.meta.url), {
    withFileTypes: true,
  });
  const sources = {};
  for (const entry of entries.sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    const { name } = entry;
    if (!name.endsWith(".js") || development.has(name)) continue;
    if (!entry.isFile() || !/^[a-z0-9-]+\.js$/u.test(name))
      fail("TOOL_IDENTITY", "Invalid engine source entry.");
    const path = "src/" + name;
    sources[path] = digest(readFileSync(new URL(path, packageRoot)));
  }
  return sources;
}

export const engineSources = deepFreeze(sourceDigests());
export function verifyEngineSources() {
  if (!isDeepStrictEqual(engineSources, sourceDigests()))
    fail("TOOL_IDENTITY", "Installed engine sources have changed.");
  return engineSources;
}

/** Derive the same engine identity from the installed or transported inventory. */
export function engineIdentityFor(version, sources) {
  return {
    backend: "first-party",
    target: "node",
    version,
    sourceSha256: digest(canonicalJson(sources)),
  };
}
export const engineIdentity = deepFreeze(
  engineIdentityFor(metadata.version, engineSources),
);
export const engineIdentitySchema = deepFreeze({
  type: "object",
  additionalProperties: false,
  required: ["backend", "target", "version", "sourceSha256"],
  properties: {
    backend: { const: "first-party" },
    target: { const: "node" },
    version: {
      type: "string",
      pattern: "^5\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?$",
    },
    sourceSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
  },
});

export function resolveEngineTool() {
  const linux =
    process.platform === "linux" &&
    process.report.getReport().header.glibcVersionRuntime;
  if (process.arch !== "x64" || (process.platform !== "win32" && !linux))
    fail(
      "UNSUPPORTED_PLATFORM",
      "Only Windows x64 and glibc Linux x64 are supported.",
    );
  return deepFreeze({
    ...engineIdentity,
    key: process.platform + "-" + process.arch,
    sentencePolicySha256,
  });
}

export function admitEngineTool(claim) {
  const actual = resolveEngineTool();
  if (claim?.version !== actual.version)
    fail("TOOL_VERSION", "Stale Markdown engine worker version.");
  if (!isDeepStrictEqual(claim, actual))
    fail("TOOL_IDENTITY", "Stale Markdown engine worker identity.");
  return actual;
}
