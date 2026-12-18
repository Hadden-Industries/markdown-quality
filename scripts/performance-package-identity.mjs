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

function requireIdentity(identity, expectedVersion = identity.version) {
  if (
    identity.name !== packageName ||
    typeof identity.version !== "string" ||
    identity.version.length === 0 ||
    identity.version !== expectedVersion
  )
    throw new Error("Unexpected performance package identity.");
  return identity;
}

export function performancePackage(root, expectedVersion) {
  return requireIdentity(
    packageIdentity(realpathSync.native(root)),
    expectedVersion,
  );
}

export function performanceEntry(path, admitted, description) {
  const entry = realpathSync.native(path);
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    if (basename(directory).toLowerCase() === "node_modules") break;
    if (directory === admitted?.directory) return { entry, owner: admitted };
    if (existsSync(join(directory, "package.json"))) {
      const owner = packageIdentity(directory);
      if (admitted)
        throw new Error(
          description + " does not belong to the intended CLI package.",
        );
      return { entry, owner: requireIdentity(owner) };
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
