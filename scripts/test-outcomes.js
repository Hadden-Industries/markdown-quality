// SPDX-License-Identifier: AGPL-3.0-only
import { realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

// The --test CLI sorts explicit paths. Start long suites early without changing
// the selected inventory or the order of the remaining files.
const priority = new Map([
  ["test/sentence-visible-text.test.js", 0],
  ["test/performance-observer.test.js", 1],
  ["test/sentence-layout.test.js", 2],
]);
// The minimum Node release lacks import.meta.main. Compare the resolved paths even when
// the invoking checkout is reached through a junction or symbolic link.
if (
  import.meta.main ??
  (process.argv[1] &&
    realpathSync.native(process.argv[1]) ===
      realpathSync.native(fileURLToPath(import.meta.url)))
) {
  const selected = process.argv.slice(2);
  if (!selected.length) throw new Error("Missing test inventory");
  // PowerShell startup under concurrent Windows load can exhaust real
  // deadlines in these suites. Drain them before starting other workers.
  const serial = [];
  const files = [];
  for (const file of selected) {
    if (
      process.platform === "win32" &&
      (file === "test/candidate.test.js" ||
        file === "test/private-directory.test.js")
    )
      serial.push(file);
    else files.push(file);
  }
  files.sort(
    (a, b) =>
      (priority.get(a) ?? priority.size) - (priority.get(b) ?? priority.size),
  );
  const ceiling = process.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES ? 5 : 7;
  const concurrency =
    process.platform === "win32"
      ? Math.max(1, Math.min(ceiling, availableParallelism() - 1))
      : true;
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGTERM", interrupt);
  process.on("SIGINT", interrupt);
  try {
    let failed = false;
    let incomplete = false;
    for (const group of [
      { files: serial, concurrency: 1 },
      { files, concurrency },
    ]) {
      if (controller.signal.aborted) break;
      if (!group.files.length) continue;
      const events = run({
        ...group,
        isolation: "process",
        signal: controller.signal,
      });
      let complete = false;
      events.on("test:summary", (summary) => {
        // A failing TODO can mask a later file-level error in the aggregate.
        if (summary.success !== true) failed = true;
        if (summary.file === undefined) complete = true;
      });
      await pipeline(events, testOutcomes, process.stdout, { end: false });
      if (!complete) incomplete = true;
    }
    process.exitCode =
      controller.signal.aborted || incomplete ? 2 : failed ? 1 : 0;
  } finally {
    process.off("SIGTERM", interrupt);
    process.off("SIGINT", interrupt);
  }
}

/** Native Node reporter: stream execution progress, outcomes and diagnostics without timing comparisons. */
export default async function* testOutcomes(events) {
  for await (const { type, data } of events) {
    if (type === "test:dequeue") {
      // Outcome events can be buffered behind an earlier test file. Dequeue
      // identifies work that has actually started even if that file hangs.
      yield (
        JSON.stringify({ type, file: data.file ?? null, name: data.name }) +
        "\n"
      );
    } else if (["test:pass", "test:fail"].includes(type)) {
      yield (
        JSON.stringify({
          type,
          file: data.file ?? null,
          name: data.name,
          line: data.line ?? null,
          column: data.column ?? null,
          skip: data.skip ?? false,
          todo: data.todo ?? false,
          failure: data.details?.error?.message ?? null,
        }) + "\n"
      );
      // Preserve native stacks, causes and assertion metadata separately from
      // stable outcome records consumed by affected-test comparisons.
      if (data.details?.error)
        yield (
          JSON.stringify({
            type: "test:diagnostic",
            file: data.file ?? null,
            message: inspect(data.details.error, { colors: false, depth: 5 }),
          }) + "\n"
        );
    } else if (
      ["test:stdout", "test:stderr", "test:diagnostic"].includes(type)
    ) {
      yield (
        JSON.stringify({
          type,
          file: data.file ?? null,
          message: data.message,
        }) + "\n"
      );
    }
  }
}
