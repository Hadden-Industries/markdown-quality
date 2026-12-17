// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { runOracleCli } from "./command-failure.mjs";

await runOracleCli(import.meta.url, async () => {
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
  const { generatePilot, reduceEndpointWitness } =
    await import("./pilot-generation.mjs");
  const seed = Number(seedText);
  const report =
    mode === "witness"
      ? await reduceEndpointWitness(seed, path)
      : await generatePilot(seed, { challenge: mode === "challenge" });
  return { report, exitCode: 0 };
});
