// SPDX-License-Identifier: AGPL-3.0-only
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runJsonQualityCli } from "@hadden-industries/json-quality";
import { native } from "./commands.js";

/** Apply repository path contracts to tracked files before any package is built. */
export function checkTrackedJson(root) {
  const inventory = native(
    "git",
    ["ls-files", "--cached", "--deduplicate", "-z"],
    {
      cwd: root,
      encoding: null,
    },
  );
  const files = new TextDecoder("utf-8", { fatal: true })
    .decode(inventory)
    .split("\0")
    .filter((path) => /\.(?:json|jsonl|ndjson)$/iu.test(path));
  if (files.length === 0) throw new Error("No tracked JSON files to check.");
  console.log(`Checking ${files.length} tracked JSON files.`);
  return runJsonQualityCli([
    "check-files",
    "--quiet",
    "--root",
    root,
    "--",
    ...files,
  ]);
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  process.exitCode = await checkTrackedJson(
    fileURLToPath(new URL("../", import.meta.url)),
  );
