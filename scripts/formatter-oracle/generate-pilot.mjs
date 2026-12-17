// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runOracleCli } from "./command-failure.mjs";

function campaignFiles() {
  // Qualification independently checks the ordered returned cohort against
  // the reviewed digest after these filesystem snapshots agree.
  const generator = new URL(import.meta.resolve("./pilot-generation.mjs"));
  const renderer = pathToFileURL(
    realpathSync.native(
      fileURLToPath(new URL("./generated-corpus.mjs", generator)),
    ),
  );
  const fingerprint = (file) =>
    createHash("sha256")
      .update(readFileSync(new URL(file, generator)))
      .digest("hex");
  return {
    generatorSha256: fingerprint(generator),
    rendererSha256: fingerprint(renderer),
    diagnosticsSha256: fingerprint(new URL("./diagnostic.mjs", renderer)),
    termsSha256: fingerprint("../../test/dollar-grammar-cases.js"),
    lockSha256: fingerprint("../../package-lock.json"),
  };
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
      ...(mode === "witness" ? { witness: report } : report),
      provenance: {
        ...campaignMetadata(mode, seed, path, report),
        sourceScope: "filesystem-snapshot-before-import-and-after-generation",
        ...files,
      },
    },
    exitCode: 0,
  };
});
