// SPDX-License-Identifier: AGPL-3.0-only
// One development parser mapping for tree parity and formatter comparison.
// Use an explicit empty list to disable micromark's default YAML syntax.
export function referenceMatters(syntax) {
  const type = syntax?.frontmatter ?? "yaml";
  return type === false
    ? []
    : [{ type, marker: type === "toml" ? "+" : "-", anywhere: false }];
}
