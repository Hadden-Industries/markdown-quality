// SPDX-License-Identifier: AGPL-3.0-only
/** Shared lexical check. Filesystem spelling and identity still require safePath. */
export function isCanonicalRelativePath(path) {
  return (
    typeof path === "string" &&
    !path.includes("\\") &&
    !path.includes(":") &&
    !path.includes("\0") &&
    !path
      .split("/")
      .some((part) => part === ".." || part === "." || part === "")
  );
}

/** A control observed in multiple roles must retain one canonical name and
 * byte identity. A null digest records a verified absence. */
export function recordControlIdentity(identities, path, sha) {
  if (!isCanonicalRelativePath(path) || !path.isWellFormed()) return false;
  if (identities.has(path)) return identities.get(path) === sha;
  identities.set(path, sha);
  return true;
}

/** A virtual identity and a discovered document use the same dialect rule. */
export function hasUnsupportedDialect(path) {
  return path.split("/").at(-1).toLowerCase().endsWith(".mdx");
}
