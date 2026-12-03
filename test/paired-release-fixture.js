// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";

const policy = JSON.parse(
  readFileSync(
    new URL("../scripts/paired-performance-workloads.json", import.meta.url),
  ),
);

/** Produce the canonical workload decision shape for disposable release providers. */
export function pairedReleaseFixture() {
  return Object.fromEntries(
    Object.entries(policy).map(([workload, limit]) => [
      workload,
      {
        workload,
        limit,
        status: limit === null ? "recorded" : "passed",
      },
    ]),
  );
}
