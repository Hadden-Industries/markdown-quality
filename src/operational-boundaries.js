// SPDX-License-Identifier: AGPL-3.0-only
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { hasUnsupportedDialect } from "./canonical-path.js";
/** Hard operational boundaries: never enumerated, selected, read as link targets or
 * staged as candidate data. They are not ordinary exclusions, so `exclude: []`
 * cannot erase them. Tracked members remain visible as operational omissions.
 */
export const operationalDirectories = Object.freeze(
  new Set([".git", "node_modules", ".venv", "venv", ".hi"]),
);

/** Package-owned trusted staging inputs inside a qualification staging root. */
export const trustedStagingDirectory = ".markdown-quality-trusted-inputs";

/** Directory names pruned by discovery and refused for document reads. */
export const discoveryBoundaries = Object.freeze(
  new Set([...operationalDirectories, trustedStagingDirectory]),
);

/** Physical callers use native aliases. Git evidence can request exact spelling. */
export function operationalBoundary(path, platform = process.platform) {
  const parts = path.split("/");
  const index = parts.findIndex((name) =>
    discoveryBoundaries.has(filesystemName(name, platform)),
  );
  return index < 0 ? undefined : parts.slice(0, index + 1).join("/") + "/";
}

/** Only ordinary omissions in the candidate Markdown census can be read
 * as fragment targets outside a full qualification selection. */
export function eligibleQualificationDependency(path, decision) {
  return (
    (decision === "excluded" ||
      (decision === "not-included" && path.endsWith(".md"))) &&
    // Physical admission already applies native boundaries in createPathDecision.
    operationalBoundary(path, "git") === undefined &&
    !hasUnsupportedDialect(path)
  );
}

function filesystemName(name, platform = process.platform) {
  if (platform !== "win32") return name;
  // Trim only Win32's trailing dot and space aliases in one reverse pass.
  let end = name.length;
  while (name[end - 1] === "." || name[end - 1] === " ") end--;
  return name.slice(0, end);
}

/** Resolve an ambiguous folded reserved spelling without inspecting the protected entry. */
export function isOperationalEntry(directory, spelling, entries) {
  const name = filesystemName(spelling);
  const folded = name.toLowerCase();
  if (!discoveryBoundaries.has(folded)) return false;
  if (name === folded) return true;
  const names = entries ?? new Set(readdirSync(directory));
  if (!names.has(name)) return true;
  if (names.has(folded)) return false;
  // A known ordinary sibling lets us test the containing directory's case rules
  // without looking below the reserved boundary.
  for (const sibling of names) {
    if (discoveryBoundaries.has(filesystemName(sibling).toLowerCase()))
      continue;
    const alternate = sibling.replace(/[a-zA-Z]/u, (letter) =>
      letter === letter.toLowerCase()
        ? letter.toUpperCase()
        : letter.toLowerCase(),
    );
    if (alternate === sibling) continue;
    if (names.has(alternate)) return false;
    try {
      lstatSync(join(directory, alternate));
      return true;
    } catch (error) {
      return error.code !== "ENOENT";
    }
  }
  // A directory containing only an ambiguous reserved spelling cannot prove that
  // its case variants are independent. Keep it out of the document namespace.
  return true;
}
