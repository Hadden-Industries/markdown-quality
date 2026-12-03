// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { hash } from "../scripts/release-bytes.js";

const policy = JSON.parse(
  readFileSync(
    new URL("../scripts/paired-performance-workloads.json", import.meta.url),
  ),
);

/** Produce the canonical workload decision shape for disposable release providers. */
export function pairedReleaseFixture() {
  return Object.fromEntries(
    Object.entries(policy.workloads).map(([workload, limit]) => [
      workload,
      {
        workload,
        limit,
        status: limit === null ? "recorded" : "passed",
        pairs: policy.firstPairs,
        wasmMaxMs: 120,
        wasmMaxProcessMs: 520,
        wasmMaxTreeBytes: 36 * 1024 * 1024,
        lower95: 0.75,
        median: 0.8,
        upper95: 0.85,
        bootstrapSeed: JSON.rawJSON(
          BigInt("0x" + hash(workload).slice(0, 16)).toString(),
        ),
        bootstrapResamples: policy.bootstrapResamples,
      },
    ]),
  );
}

/** Keep Python's integer seed bytes when a fixture rewrites another field. */
export function decodePairedReleaseFixture(raw) {
  return JSON.parse(raw, (name, value, context) =>
    name === "bootstrapSeed" ? JSON.rawJSON(context.source) : value,
  );
}
