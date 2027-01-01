// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { runOracleCli } from "./command-failure.mjs";

await runOracleCli(import.meta, async () => {
  const [scope, sha256, report, ...extra] = process.argv.slice(2);
  assert(
    scope && sha256 && report && !extra.length,
    "Supply the scope file, its approved SHA-256 and the report file",
  );
  const { qualifyComparison } = await import("./qualification-admission.mjs");
  const assessment = await qualifyComparison(
    process.cwd(),
    scope,
    sha256,
    report,
  );
  return { report: assessment, exitCode: assessment.exitCode };
});
