// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const packageName = "@hadden-industries/markdown-quality";

function packageIdentity(directory) {
  const { name, version } = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  );
  if (version === "4.0.1")
    throw new Error("Live 4.0.1 corpus measurements are retired.");
  return { directory, name, version };
}

export function performancePackage(root, expectedVersion) {
  const identity = packageIdentity(realpathSync.native(root));
  if (
    identity.name !== packageName ||
    typeof identity.version !== "string" ||
    !identity.version.startsWith("5.") ||
    identity.version !== expectedVersion
  )
    throw new Error("Unexpected performance package identity.");
  return identity;
}

export function performanceEntry(path, admitted, description) {
  const entry = realpathSync.native(path);
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    if (basename(directory).toLowerCase() === "node_modules") break;
    if (directory === admitted.directory) return { entry, owner: admitted };
    if (existsSync(join(directory, "package.json"))) {
      // Preserve the explicit retirement refusal for nested 4.0.1 installations.
      packageIdentity(directory);
      throw new Error(
        description + " does not belong to the intended CLI package.",
      );
    }
    if (directory === dirname(directory)) break;
  }
  throw new Error("No package manifest owns the performance entry.");
}

export function performanceSdk(path, admitted) {
  const require = createRequire(pathToFileURL(path));
  const { entry } = performanceEntry(
    require.resolve(packageName),
    admitted,
    "Resolved SDK",
  );
  return import(pathToFileURL(entry));
}
