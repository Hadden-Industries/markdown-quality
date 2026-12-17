// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { runOracleCli } from "./command-failure.mjs";

await runOracleCli(import.meta, async () => {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      mode: { type: "string" },
      "historical-evidence": { type: "string" },
      panel: { type: "boolean" },
    },
  });
  const { mode, "historical-evidence": evidence, panel } = values;
  const modeCount = tokens.filter(
    ({ kind, name }) => kind === "option" && name === "mode",
  ).length;
  assert(
    modeCount === 1 && (mode === "progress" || mode === "strict"),
    "Select exactly one explicit assessment mode",
  );
  assert(evidence, "Supply the admitted installed historical panel");
  const { assessComparison } = await import("./comparison-analysis.mjs");
  return assessComparison(mode, evidence, panel);
});
