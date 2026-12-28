// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDeadline } from "./execution-deadline.js";
import { defaultExecutionLimits } from "./execution-defaults.js";
const failedOutputs = new WeakSet();
const outputError = (code = "OUTPUT_FAILED") =>
  Object.assign(
    new Error(
      code === "CANCELLED"
        ? "Output delivery was cancelled or exceeded its deadline."
        : code === "OUTPUT_LIMIT"
          ? "Output exceeds maxOutputBytes."
          : "Output delivery failed.",
    ),
    { code },
  );
const chunkSize = 65536;

/** Exactly one unacknowledged IPC frame. The final close also checks the
 * writer exit, including a failure after the last callback. */
function outputChannel(stream) {
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("./cli-output-worker.js", import.meta.url)),
      stream === process.stderr ? "stderr" : "stdout",
    ],
    {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      serialization: "advanced",
      windowsHide: true,
      env: Object.fromEntries(
        ["SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"]
          .filter((key) => process.env[key])
          .map((key) => [key, process.env[key]]),
      ),
    },
  );
  let id = 0,
    pending,
    failure,
    closing = false;
  function fail(error) {
    if (failure) return;
    failure = error;
    failedOutputs.add(stream);
    child.kill();
  }
  child.on("error", fail);
  child.on("message", (message) => {
    if (!pending || message?.id !== id) return fail(outputError(message?.code));
    if (failure) return;
    pending.resolve();
    pending = undefined;
  });
  const closed = new Promise((resolve) => {
    child.once("close", (code) => {
      if (code !== 0 || !closing || pending) {
        failure ??= outputError();
        failedOutputs.add(stream);
        pending?.reject(failure);
      }
      resolve();
    });
  });
  return {
    checkpoint() {
      if (failure) throw failure;
      if (
        !child.connected ||
        child.exitCode !== null ||
        child.signalCode !== null
      )
        throw outputError();
    },
    async write(bytes, signal) {
      const abort = () => fail(outputError("CANCELLED"));
      signal?.addEventListener("abort", abort, { once: true });
      try {
        for (let i = 0; i < bytes.length; i += chunkSize) {
          if (failure) throw failure;
          if (signal?.aborted) throw outputError("CANCELLED");
          await new Promise((resolve, reject) => {
            pending = { resolve, reject };
            child.send(
              { id: ++id, bytes: bytes.subarray(i, i + chunkSize) },
              (error) => {
                if (error) fail(error);
              },
            );
          });
        }
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    },
    async close(signal) {
      const abort = () => fail(outputError("CANCELLED"));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      closing = true;
      if (child.connected && !failure)
        child.send({ end: true }, (error) => {
          if (error) fail(error);
        });
      await closed;
      signal?.removeEventListener("abort", abort);
      if (failure) throw failure;
    },
  };
}

/** A single invocation shares the exact byte allowance across channels.
 * Once the operation expires only an already settled receipt can use cleanup
 * time. Cancellation never authorizes an additional filesystem effect. */
export function createDelivery({
  signal,
  checkpoint,
  maxOutputBytes = null,
  cleanupTimeoutMs = defaultExecutionLimits.cleanupTimeoutMs,
} = {}) {
  const channels = new Map();
  // A receipt may already be awaiting acknowledgement when cleanup starts.
  const cleanupSignal = new AbortController();
  let used = 0,
    cleanup;
  function startCleanup() {
    cleanup ??= createDeadline(
      cleanupTimeoutMs,
      () => outputError("CANCELLED"),
      performance.now(),
      cleanupSignal,
    );
  }
  function cleanupCheckpoint() {
    cleanup?.remaining();
  }
  if (signal?.aborted) startCleanup();
  else signal?.addEventListener("abort", startCleanup, { once: true });
  function check(size) {
    if (maxOutputBytes !== null && size > maxOutputBytes - used)
      throw outputError("OUTPUT_LIMIT");
  }
  async function write(stream, content, receipt = false) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
    check(bytes.length);
    if (!bytes.length) return;
    if (receipt) cleanupCheckpoint();
    else checkpoint?.();
    const active = receipt ? cleanupSignal.signal : signal;
    if (active?.aborted) throw outputError("CANCELLED");
    if (failedOutputs.has(stream)) throw outputError();
    if (!channels.has(stream)) channels.set(stream, outputChannel(stream));
    used += bytes.length;
    await channels.get(stream).write(bytes, active);
  }
  return {
    write,
    check,
    /** A worker can exit between acknowledgements while no write is pending. */
    checkpoint() {
      for (const channel of channels.values()) channel.checkpoint();
    },
    /** Settled failures share one cleanup deadline, unlike ordinary write acknowledgements. */
    startCleanup,
    cleanupCheckpoint,
    /** Reuse the same channel and remaining allowance even when a raw
     * transform already delivered its explanation before stdout failed. */
    async failure(content, stream = process.stderr) {
      startCleanup();
      try {
        await write(stream, content, true);
        return null;
      } catch (error) {
        return error;
      }
    },
    get started() {
      return used > 0;
    },
    get remaining() {
      return maxOutputBytes === null ? null : maxOutputBytes - used;
    },
    reserve(records, receipt = false) {
      // Measure one record at a time without retaining a second encoded report.
      let size = 0;
      for (const record of records) {
        if (receipt) cleanupCheckpoint();
        else {
          checkpoint?.();
          for (const channel of channels.values()) channel.checkpoint();
        }
        size += Buffer.byteLength(JSON.stringify(record)) + 1;
        check(size);
      }
      records.checkDelivery?.(size);
    },
    async records(records, receipt = false) {
      let chunks = [],
        size = 0;
      for (const record of records) {
        if (receipt) cleanupCheckpoint();
        else checkpoint?.();
        const line = Buffer.from(JSON.stringify(record) + "\n");
        if (size && size + line.length > chunkSize) {
          await write(process.stdout, Buffer.concat(chunks, size), receipt);
          chunks = [];
          size = 0;
        }
        if (line.length >= chunkSize)
          await write(process.stdout, line, receipt);
        else {
          chunks.push(line);
          size += line.length;
        }
      }
      if (size)
        await write(process.stdout, Buffer.concat(chunks, size), receipt);
    },
    async close(recovery) {
      try {
        startCleanup();
        const outcomes = await Promise.allSettled(
          [...channels.values()].map((writer) => writer.close(cleanup.signal)),
        );
        const failure = outcomes.find((item) => item.status === "rejected");
        if (failure) {
          // Keep the original deadline armed through rendering, delivery
          // and shutdown of the alternative sink. Never retry a failed pipe.
          if (
            recovery &&
            !failedOutputs.has(process.stderr) &&
            !process.stderr.destroyed
          ) {
            cleanupCheckpoint();
            const message = await recovery();
            cleanupCheckpoint();
            await writeOutput(process.stderr, message, {
              signal: cleanup.signal,
              maxOutputBytes: this.remaining,
            });
          }
          throw failure.reason;
        }
      } finally {
        signal?.removeEventListener("abort", startCleanup);
        cleanup.dispose();
      }
    },
  };
}
/** Own output independently of worker cleanup, and await every delivered chunk. */
export async function writeOutput(
  stream,
  content,
  { signal, maxOutputBytes = null } = {},
) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  if (signal?.aborted)
    throw Object.assign(
      new Error("Output delivery was cancelled or exceeded its deadline."),
      { code: "CANCELLED" },
    );
  if (maxOutputBytes !== null && bytes.length > maxOutputBytes)
    throw Object.assign(new Error("Output exceeds maxOutputBytes."), {
      code: "OUTPUT_LIMIT",
    });
  if (bytes.length === 0) return;
  if (stream === process.stdout || stream === process.stderr) {
    try {
      const writer = outputChannel(stream);
      try {
        return await writer.write(bytes, signal);
      } finally {
        await writer.close(signal);
      }
    } catch (error) {
      failedOutputs.add(stream);
      throw error;
    }
  }
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    await new Promise((resolve, reject) => {
      const failed = (error) => {
        cleanup();
        reject(error);
      };
      const cancelled = () => {
        const error = Object.assign(
          new Error("Output delivery was cancelled or exceeded its deadline."),
          { code: "CANCELLED" },
        );
        stream.destroy();
        failed(error);
      };
      const cleanup = () => {
        stream.removeListener("error", failed);
        signal?.removeEventListener("abort", cancelled);
      };
      stream.once("error", failed);
      signal?.addEventListener("abort", cancelled, { once: true });
      if (signal?.aborted) {
        cancelled();
        return;
      }
      stream.write(bytes.subarray(offset, offset + 65536), (error) => {
        // Writable emits its error after invoking the callback. Keep the once
        // listener until that event so EPIPE cannot become an unhandled error.
        if (error) {
          signal?.removeEventListener("abort", cancelled);
          reject(error);
        } else {
          cleanup();
          resolve();
        }
      });
    });
  }
}

/** A failed sink is not retried. Failure text has the existing cleanup allowance,
 * independent of the expired operation, and never recursively reports failure. */
export async function writeFailure(
  message,
  {
    cleanupTimeoutMs = defaultExecutionLimits.cleanupTimeoutMs,
    maxOutputBytes = defaultExecutionLimits.maxOutputBytes,
  } = {},
  stream = process.stderr,
) {
  if (failedOutputs.has(stream))
    return Object.assign(new Error("Output sink already failed."), {
      code: "OUTPUT_FAILED",
    });
  const cleanup = createDeadline(cleanupTimeoutMs, () =>
    outputError("CANCELLED"),
  );
  try {
    await writeOutput(stream, message, {
      signal: cleanup.signal,
      maxOutputBytes,
    });
    return null;
  } catch (error) {
    /* The operational exit remains authoritative when no error sink works. */
    return error;
  } finally {
    cleanup.dispose();
  }
}
