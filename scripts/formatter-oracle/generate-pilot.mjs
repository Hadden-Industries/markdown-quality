// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runOracleCli } from "./command-failure.mjs";

function campaignFiles() {
  // Qualification independently checks the ordered returned cohort against
  // the reviewed digest after these filesystem snapshots agree.
  const files = {
    generatorSha256: "./pilot-generation.mjs",
    rendererSha256: "./generated-corpus.mjs",
    termsSha256: "../../test/dollar-grammar-cases.js",
    lockSha256: "../../package-lock.json",
  };
  return Object.fromEntries(
    Object.entries(files).map(([field, path]) => [
      field,
      createHash("sha256")
        .update(readFileSync(new URL(path, import.meta.url)))
        .digest("hex"),
    ]),
  );
}

await runOracleCli(import.meta, async () => {
  const [mode, seedText, path] = process.argv.slice(2);
  assert(
    typeof seedText === "string" && /^-?\d+$/u.test(seedText),
    "Supply an integer seed",
  );
  assert(
    process.argv.length <= 5 && (path === undefined || mode === "witness"),
    "Supply a path only when replaying a witness",
  );
  assert(
    ["training", "challenge", "witness"].includes(mode),
    "Choose training, challenge, or witness",
  );
  const files = campaignFiles();
  const { campaignMetadata, generatePilot, reduceEndpointWitness } =
    await import("./pilot-generation.mjs");
  const seed = Number(seedText);
  const report =
    mode === "witness"
      ? await reduceEndpointWitness(seed, path)
      : await generatePilot(seed, { challenge: mode === "challenge" });
  assert.deepEqual(
    campaignFiles(),
    files,
    "Campaign source or lock changed during generation",
  );
  return {
    report: {
      ...report,
      provenance: {
        ...campaignMetadata(mode, seed, path, report),
        sourceScope: "filesystem-snapshot-before-import-and-after-generation",
        ...files,
      },
    },
    exitCode: 0,
  };
});
