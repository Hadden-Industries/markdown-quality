// SPDX-License-Identifier: AGPL-3.0-only
import { parentPort, workerData } from "node:worker_threads";
import { prepareFormattedDocument } from "./formatting.js";
import { checkLinks } from "./analysis.js";
import { lintDocument } from "./markdown-lint.js";
import { createSpellingObserver } from "./local-links.js";
import { diagnosticBudget, OperationError } from "./contracts.js";
import { checkTrailingWhitespace } from "./whitespace.js";
import { checkQualityRules } from "./quality-diagnostics.js";
import { createDocumentMemo } from "./document-memo.js";
import {
  checkProseGroup,
  captureLiteralExclusions,
} from "./prose-diagnostics.js";
import {
  checkSentences,
  bindSentenceCheck,
  matchesSentenceCheck,
} from "./sentence-checks.js";
import { createSentenceRuntime } from "./sentence-runtime.js";
import { admitEngineTool, verifyEngineSources } from "./engine-identity.js";
const { context, tool } = workerData;
let engine, runtime;

async function runFormatter(operation) {
  parentPort.postMessage({ formatterPhase: { kind: "start" } });
  const started = performance.now();
  try {
    if (!runtime) {
      runtime = createSentenceRuntime(engine.identity, context.config);
    }
    return operation(runtime);
  } finally {
    parentPort.postMessage({
      formatterPhase: {
        kind: "finish",
        elapsedMs: performance.now() - started,
      },
    });
  }
}

function createEngine() {
  let verified;
  return {
    identity: admitEngineTool(tool),
    format: (...args) => runFormatter((current) => current.format(...args)),
    checkGroup: (...args) =>
      runFormatter((current) => checkSentences(current, ...args)),
    admitsPrecheck(text, check) {
      if (!matchesSentenceCheck(this, text, check)) return false;
      if (!runtime) verified ??= verifyEngineSources();
      return true;
    },
  };
}

function respond(value) {
  parentPort.postMessage({
    ...value,
    retireWorker: false,
  });
}
// Directory-entry observations are reused for this invocation's documents only.
const spelling = createSpellingObserver(
  context.root,
  context.config.analyzerLimits,
);
function reported(error) {
  return {
    code: error instanceof OperationError ? error.code : "ANALYSIS_FAILURE",
    message:
      error instanceof OperationError
        ? error.message
        : "Document analysis failed.",
  };
}
function budgetObserver(elapsed) {
  return {
    start(indices) {
      const remainingMs =
        context.config.analyzerLimits.documentAnalysisTimeoutMs === null
          ? null
          : Math.min(
              ...indices.map(
                (index) =>
                  context.config.analyzerLimits.documentAnalysisTimeoutMs -
                  elapsed[index],
              ),
            );
      if (remainingMs !== null && remainingMs <= 0)
        throw new OperationError(
          "ANALYSIS_TIMEOUT",
          "Document analysis exceeded the selected time limit.",
        );
      parentPort.postMessage({ progress: true, remainingMs });
    },
    finish(indices, milliseconds) {
      for (const index of indices) elapsed[index] += milliseconds;
      this.start(indices);
    },
  };
}
parentPort.on(
  "message",
  async ({ text, file, mode, action, documents, precheck }) => {
    let memo;
    try {
      engine ??= createEngine();
      if (action === "precheck") {
        const elapsedMs = documents.map(() => 0),
          observer = budgetObserver(elapsedMs);
        const started = performance.now();
        let sentenceMs = 0;
        const reports = await engine.checkGroup(
          documents,
          {
            start: (indices) => observer.start(indices),
            finish(indices, milliseconds) {
              sentenceMs += milliseconds;
              observer.finish(indices, milliseconds);
            },
          },
          context.config.analyzerLimits,
        );
        const workerMs = performance.now() - started;
        observer.finish(
          documents.map((_, index) => index),
          Math.max(0, workerMs - sentenceMs),
        );
        const checks = reports.map((report, index) =>
          bindSentenceCheck(engine, documents[index], report),
        );
        respond({
          checks,
          elapsedMs,
          workerMs,
        });
        return;
      }
      if (action === "verify") {
        const elapsed = documents.map((document) => document.elapsedMs);
        if (
          elapsed.some(
            (milliseconds) =>
              !Number.isFinite(milliseconds) || milliseconds < 0,
          )
        )
          throw new OperationError(
            "ANALYSIS_FAILURE",
            "Invalid analysis deadline.",
          );
        const observer = budgetObserver(elapsed);
        const diagnostics = await checkProseGroup(
          engine,
          documents.map((document) => document.output),
          observer,
          documents.map((document) =>
            engine.admitsPrecheck(document.output, document.precheck)
              ? document.precheck.report
              : undefined,
          ),
          context.config.syntax,
          context.config.analyzerLimits,
          documents.map((document) => document.literalExclusions),
        );
        for (const findings of diagnostics)
          diagnosticBudget(findings, context.config.analyzerLimits);
        respond({ diagnostics });
        return;
      }
      memo = createDocumentMemo(
        context.config.syntax,
        context.resources?.executionLimits,
      );
      const formatted = await prepareFormattedDocument(
        text,
        context,
        engine,
        memo,
        precheck,
      );
      const proposed = mode === "format" ? formatted.output : text;
      // Normalization admission evaluates structural rules on its actual candidate
      // even when it is not canonically formatted.
      const canonical =
        mode === "format" || mode === "normalize" || formatted.output === text;
      const literalExclusions = captureLiteralExclusions(
        formatted.output,
        context.config.syntax,
        memo,
      );
      try {
        const whitespace = checkTrailingWhitespace(
          proposed,
          memo,
          context.config.analyzerLimits,
        );
        const links = checkLinks(context, proposed, file, memo, spelling);
        const diagnostics = [
          ...whitespace,
          ...(canonical
            ? lintDocument(proposed, memo.parse(proposed), context.config)
            : []),
          ...links.diagnostics,
          ...checkQualityRules(proposed, context.config, memo),
        ];
        diagnosticBudget(diagnostics, context.config.analyzerLimits);
        respond({
          output: formatted.output,
          diagnostics,
          whitespaceCount: whitespace.length,
          prechecked: formatted.prechecked,
          literalExclusions,
          links: { anchors: links.anchors, references: links.references },
        });
      } catch (error) {
        // Preserve prose-before-lint failure order; no provisional result is admitted.
        respond({
          output: formatted.output,
          deferredError: reported(error),
          prechecked: formatted.prechecked,
          literalExclusions,
        });
      }
    } catch (error) {
      respond({ error: reported(error) });
    } finally {
      memo?.dispose();
    }
  },
);
