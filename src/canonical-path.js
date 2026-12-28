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

/** A virtual identity and a discovered document use the same dialect rule. */
export function hasUnsupportedDialect(path) {
  return path.split("/").at(-1).toLowerCase().endsWith(".mdx");
}
