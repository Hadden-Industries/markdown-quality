// SPDX-License-Identifier: AGPL-3.0-only
import { digest } from "./contracts.js";
/** The same Markdown and unlimited-width sentence policy for check and format. */
export const sentenceDefaults = Object.freeze({
  format: "markdown",
  max_width: 0,
  clause_breaks: false,
});

export const sentencePolicySha256 = digest(JSON.stringify(sentenceDefaults));
