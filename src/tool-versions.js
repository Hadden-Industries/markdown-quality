// SPDX-License-Identifier: AGPL-3.0-only
import { metadata } from "./contracts.js";

/** Each provider ships with the installed package. */
export function installedToolVersions() {
  return {
    markdownLayout: metadata.version,
    markdownLint: metadata.version,
    sentenceLayout: metadata.version,
  };
}
