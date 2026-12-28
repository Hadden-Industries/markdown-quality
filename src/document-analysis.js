// SPDX-License-Identifier: AGPL-3.0-only
import { Worker } from "node:worker_threads";
import { OperationError } from "./contracts.js";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";

/** Retain one protected worker and spend the formatter budget only during its work. */
export function createDocumentAnalyzer(context, tool, checkpoint) {
  const limits = context.config.analyzerLimits ?? defaultAnalyzerLimits;
  let worker, pending, retirement, closeReason;
  const stopped = () =>
    new OperationError("ANALYSIS_FAILURE", "Document analysis is unavailable.");
  const documentTimeout = () =>
    new OperationError(
      "ANALYSIS_TIMEOUT",
      "Document analysis exceeded the selected time limit.",
    );
  const formatterTimeout = () =>
    new OperationError(
      "NATIVE_FAILURE",
      "Sentence formatting exceeded the selected time limit.",
    );

  function settle(error, value) {
    if (!pending) return;
    const request = pending;
    pending = undefined;
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve(value);
  }

  function retire() {
    if (worker) {
      const owned = worker;
      worker = undefined;
      retirement = owned.terminate();
    }
    return retirement ?? Promise.resolve();
  }

  function close(reason) {
    closeReason ??= reason ?? stopped();
    settle(closeReason);
    return retire();
  }

  function failRequest(error) {
    clearTimeout(pending?.timer);
    void retire().then(
      () => settle(error),
      () => settle(error),
    );
  }

  function formatterEnd() {
    return pending.formatterStarted === undefined ||
      pending.formatterRemaining === null
      ? Infinity
      : pending.formatterStarted + pending.formatterRemaining;
  }

  function schedule() {
    clearTimeout(pending.timer);
    const engineEnd = formatterEnd();
    const end = Math.min(engineEnd, pending.documentEnd);
    if (!Number.isFinite(end)) return;
    const remaining = end - performance.now();
    if (remaining > 0) {
      pending.timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    } else {
      failRequest(
        engineEnd <= pending.documentEnd
          ? formatterTimeout()
          : documentTimeout(),
      );
    }
  }

  function formatterPhase(phase) {
    if (phase.kind === "start" && pending.formatterStarted === undefined) {
      pending.formatterStarted = performance.now();
    } else if (
      phase.kind === "finish" &&
      pending.formatterStarted !== undefined &&
      Number.isFinite(phase.elapsedMs) &&
      phase.elapsedMs >= 0
    ) {
      pending.formatterStarted = undefined;
      if (pending.formatterRemaining !== null) {
        pending.formatterRemaining -= phase.elapsedMs;
        if (pending.formatterRemaining < 0) {
          failRequest(formatterTimeout());
          return;
        }
      }
    } else {
      failRequest(
        new OperationError("ANALYSIS_FAILURE", "Invalid formatter progress."),
      );
      return;
    }
    schedule();
  }

  function updateDocumentDeadline(milliseconds) {
    if (
      !(limits.documentAnalysisTimeoutMs === null && milliseconds === null) &&
      (!Number.isFinite(milliseconds) ||
        milliseconds <= 0 ||
        (limits.documentAnalysisTimeoutMs !== null &&
          milliseconds > limits.documentAnalysisTimeoutMs))
    ) {
      failRequest(
        new OperationError("ANALYSIS_FAILURE", "Invalid analysis deadline."),
      );
      return;
    }
    pending.documentEnd =
      milliseconds === null ? Infinity : performance.now() + milliseconds;
    schedule();
  }

  function start() {
    const owned = new Worker(new URL("./document-worker.js", import.meta.url), {
      workerData: { context, tool },
      // Apply the selected V8 heap budget to every document worker.
      resourceLimits: {
        ...(limits.maxWorkerOldGenerationMiB === null
          ? {}
          : { maxOldGenerationSizeMb: limits.maxWorkerOldGenerationMiB }),
        ...(limits.workerStackMiB === null
          ? {}
          : { stackSizeMb: limits.workerStackMiB }),
      },
      env: {},
    });
    owned.on("message", (value) => {
      if (worker !== owned || !pending) return;
      if (performance.now() >= pending.documentEnd) {
        schedule();
        return;
      }
      if (value.formatterPhase) {
        formatterPhase(value.formatterPhase);
        return;
      }
      if (value.progress) {
        updateDocumentDeadline(value.remainingMs);
        return;
      }
      if (pending.formatterStarted !== undefined) {
        failRequest(
          new OperationError(
            "ANALYSIS_FAILURE",
            "Formatter progress did not finish.",
          ),
        );
        return;
      }
      const error = value.error
        ? new OperationError(value.error.code, value.error.message)
        : null;
      if (!value.retireWorker) {
        settle(error, value);
        return;
      }
      clearTimeout(pending.timer);
      void retire().then(
        () => settle(error, value),
        () =>
          settle(
            new OperationError(
              "ANALYSIS_FAILURE",
              "Document worker retirement failed.",
            ),
          ),
      );
    });
    owned.on("error", () => {
      if (worker !== owned) return;
      closeReason = new OperationError(
        "ANALYSIS_FAILURE",
        "Document analysis failed or exceeded its memory limit.",
      );
      settle(closeReason);
    });
    owned.on("exit", () => {
      if (worker !== owned) return;
      worker = undefined;
      closeReason ??= new OperationError(
        "ANALYSIS_FAILURE",
        "Document worker exited without a result.",
      );
      settle(closeReason);
    });
    return owned;
  }

  function request(data, milliseconds = limits.documentAnalysisTimeoutMs) {
    checkpoint?.();
    if (closeReason || pending) return Promise.reject(closeReason ?? stopped());
    return new Promise((resolve, reject) => {
      const documentEnd =
        milliseconds === null ? Infinity : performance.now() + milliseconds;
      worker ??= start();
      checkpoint?.();
      pending = {
        resolve,
        reject,
        documentEnd,
        formatterRemaining: limits.sentenceFormatterTimeoutMs,
      };
      schedule();
      if (worker) worker.postMessage(data);
    });
  }

  return {
    prepare(data, milliseconds = limits.documentAnalysisTimeoutMs) {
      if (
        !(limits.documentAnalysisTimeoutMs === null && milliseconds === null) &&
        (!Number.isFinite(milliseconds) ||
          milliseconds <= 0 ||
          (limits.documentAnalysisTimeoutMs !== null &&
            milliseconds > limits.documentAnalysisTimeoutMs))
      )
        return Promise.reject(documentTimeout());
      return request({ ...data, action: "prepare" }, milliseconds);
    },
    precheck(documents) {
      return request({ documents, action: "precheck" });
    },
    verify(documents) {
      return request({ documents, action: "verify" });
    },
    close,
  };
}
