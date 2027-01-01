#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {
  admitCli,
  isEntrypoint,
  packageVersion,
  usage,
  cliFailureControls,
} from "./cli-admission.js";
import { applyQualificationMode } from "./cli-controls.js";
import { createDelivery, writeOutput } from "./cli-streams.js";
import { createDeadline } from "./execution-deadline.js";
import { defaultExecutionLimits } from "./execution-defaults.js";
import { earlyFailure } from "./event-contract.js";

// Adapted from JSON Quality v2.0.0 qualification-cli.js. A complete private
// observation precedes any public events. Never replay a damaged channel.
export async function main(args = process.argv.slice(2)) {
  const started = performance.now();
  const controller = new AbortController();
  const interruption = (code) => Object.assign(new Error(code), { code });
  const cancel = () => controller.abort(interruption("CANCELLED"));
  let admitted,
    requestId,
    deadline,
    delivery,
    stage = "input",
    discoveryStarted = false;
  let failureDelivery = cliFailureControls();
  function applyLimits(limits) {
    deadline?.dispose();
    deadline = createDeadline(
      admitted.admission.maxCheckTimeMs,
      () => interruption("EXECUTION_TIMEOUT"),
      started,
      controller,
    );
    failureDelivery = {
      cleanupTimeoutMs: limits.cleanupTimeoutMs,
      maxOutputBytes: limits.maxOutputBytes,
      signal: controller.signal,
      checkpoint: deadline.remaining,
    };
    deadline.remaining();
  }
  try {
    admitted = admitCli(args, true, {
      onRequestId(value) {
        requestId = value;
      },
      onControls(invocation) {
        failureDelivery = cliFailureControls(invocation);
      },
    });
    if (admitted.discovery !== undefined || admitted.version) {
      discoveryStarted = true;
      await writeOutput(
        process.stdout,
        admitted.version ? packageVersion() : admitted.discovery,
      );
      return;
    }
    const { values, invocation } = admitted;
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    applyLimits({ ...defaultExecutionLimits, ...invocation.executionLimits });
    const { runGitQualification } = await import("./qualification.js");
    deadline.remaining();
    let observation;
    const report = await runGitQualification(
      {
        candidateRoot: values["candidate-root"],
        trustedRoot: values["trusted-root"],
        candidateCommitId: values["candidate-commit-id"],
        trustedCommitId: values["trusted-commit-id"],
        gitExecutablePath: values["git-executable-path"],
        pythonExecutablePath: values["python-executable-path"],
        outputRoot: values["output-root"],
        profile: values.profile,
        resourceLimitMode: invocation.resourceLimitMode,
        executionLimits: invocation.executionLimits,
        producer: {
          sourceCommitId: values["producer-commit-id"],
          coreArchiveSha256: values["core-archive-sha256"],
        },
        workflow: {
          producerCommitId: values["workflow-commit-id"],
          callerRef: process.env.GITHUB_WORKFLOW_REF ?? null,
          runId: process.env.GITHUB_RUN_ID ?? null,
          attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
          job: process.env.GITHUB_JOB ?? null,
        },
      },
      {
        analyzerLimits: invocation.analyzerLimits,
        profileObserved(profile) {
          applyQualificationMode(admitted, profile.resourceLimitMode);
          applyLimits(profile);
        },
        signal: controller.signal,
        checkpoint: () => deadline.remaining(),
        analysisStarted() {
          stage = "analysis";
        },
        evidenceObserved(value) {
          observation = value;
        },
      },
    );
    const { commandEvents } = await import("./cli-events.js");
    deadline.remaining();
    const events = () => commandEvents({ requestId, admitted, ...observation });
    delivery = createDelivery(failureDelivery);
    delivery.reserve(events());
    deadline.remaining();
    const records = events();
    await delivery.records(records.prefix());
    deadline.remaining();
    delivery.checkpoint();
    await delivery.records([records.terminal()]);
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    process.exitCode = 2;
    if (discoveryStarted || delivery?.started) return;
    delivery ??= createDelivery(failureDelivery);
    if (!admitted) {
      await delivery.failure(
        "CLI_INPUT: " +
          JSON.stringify(error.message).slice(1, -1) +
          "\n" +
          usage(null, true),
      );
    } else {
      const code =
        controller.signal.reason?.code ?? error.code ?? "QUALIFICATION_FAILED";
      const failure = earlyFailure(
        requestId,
        admitted.command,
        admitted,
        code,
        stage,
      );
      await delivery.failure(JSON.stringify(failure) + "\n", process.stdout);
    }
  } finally {
    try {
      await delivery?.close();
    } catch {
      process.exitCode = 2;
    }
    if (controller.signal.aborted) process.exitCode = 2;
    deadline?.dispose();
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
if (isEntrypoint(import.meta.url)) await main();
