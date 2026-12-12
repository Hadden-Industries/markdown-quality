// SPDX-License-Identifier: AGPL-3.0-only
import * as prettier from "prettier";
import { fail, metadata } from "./contracts.js";

/** Actual installed maintained components expose their own version metadata. */
export function installedToolVersions(snapper) {
  const versions = {
    prettier: prettier.version,
    markdownLint: metadata.version,
    snapper,
  };
  if (
    Object.values(versions).some(
      (version) => typeof version !== "string" || !version,
    )
  )
    fail("TOOL_METADATA", "Installed tool version metadata is incomplete.");
  return versions;
}
