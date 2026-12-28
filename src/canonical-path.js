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
