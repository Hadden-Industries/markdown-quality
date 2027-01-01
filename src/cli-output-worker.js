// SPDX-License-Identifier: AGPL-3.0-only
// Windows inherited pipes can block inside write(). The command owns the
// deadline and can terminate this process without blocking its own event loop.
const output = process.argv[2] === "stderr" ? process.stderr : process.stdout;
let failed = false;
function fail(error) {
  if (failed) return;
  failed = true;
  process.exitCode = 2;
  if (process.connected) {
    process.send({ code: error.code ?? "OUTPUT_FAILED" });
    process.disconnect();
  }
}
output.on("error", fail);
process.on("message", ({ id, bytes, end }) => {
  if (end) {
    process.disconnect();
    return;
  }
  if (failed) return;
  // A callback certifies this chunk. A false write additionally requires drain.
  let completed = false,
    ready = false;
  function acknowledge() {
    if (completed && ready && !failed && process.connected)
      process.send({ id });
  }
  try {
    ready = output.write(bytes, (error) => {
      if (error) return fail(error);
      completed = true;
      acknowledge();
    });
    if (!ready)
      output.once("drain", () => {
        ready = true;
        acknowledge();
      });
  } catch (error) {
    fail(error);
  }
});
