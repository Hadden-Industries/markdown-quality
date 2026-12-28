#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {
  admitCli,
  CliError,
  isEntrypoint,
  packageVersion,
  usage,
  cliFailureControls,
} from "./cli-admission.js";
import { writeFailure } from "./cli-streams.js";

export async function main(args = process.argv.slice(2)) {
  const started = performance.now();
  let result,
    admittedOptions,
    streamTransform = false,
    outputStarted = false,
    cancellation,
    timer;
  let failureDelivery = cliFailureControls();
  let outputCeiling = failureDelivery.maxOutputBytes;
  let json = false;
  let failureCommand = null;
  let cancel;
  try {
    const admitted = admitCli(args, false, {
      onTokens(tokens, command) {
        failureCommand = command;
        streamTransform =
          ["format", "normalize"].includes(command) &&
          tokens.some((t) => t.kind === "option" && t.name === "stdin");
        json = tokens.some(
          (token) =>
            token.kind === "option" &&
            token.name === "json" &&
            token.value === undefined,
        );
      },
      onControls(invocation) {
        failureDelivery = cliFailureControls(invocation);
        outputCeiling = failureDelivery.maxOutputBytes;
      },
    });
    if (admitted.discovery !== undefined || admitted.version) {
      const { writeOutput } = await import("./cli-streams.js");
      await writeOutput(
        process.stdout,
        admitted.version ? packageVersion() : admitted.discovery,
      );
      return;
    }
    const { command, values, files, raw, stdin, inputPath, invocation } =
      admitted;
    // Policy and root admission can fail before the operation builds its receipt.
    admittedOptions = {
      ...(values["dry-run"] ? { dryRun: true } : {}),
      ...(values["update-links"] ? { updateLinks: true } : {}),
      ...(files === undefined ? {} : { files }),
      ...(values.strict === undefined ? {} : { strict: values.strict }),
    };
    json = values.json ?? false;
    streamTransform = stdin && command !== "check";
    const [
      { analyzeOperation },
      { runQualityRequest },
      profiles,
      { resolveConsumerRoot },
      { resolveResourcePolicy },
      { decode, digest, OperationError },
      { validateRawResult, validateCliOutcome },
      { assertCliRoot, bindCliScope, cliOutcome, cliAuthority },
      { writeOutput, renderSummary },
    ] = await Promise.all([
      import("./operation.js"),
      import("./execution.js"),
      import("./execution-profile.js"),
      import("./consumer-root.js"),
      import("./resource-controls.js"),
      import("./contracts.js"),
      import("./result-validation.js"),
      import("./cli-scope.js"),
      import("./cli-output.js"),
    ]);
    const root = raw
      ? undefined
      : resolveConsumerRoot(values.root ?? process.cwd());
    if (!raw) assertCliRoot(root);
    const profileSnapshot = profiles.loadExecutionProfile({
      root,
      profile: raw ? {} : values["execution-profile"],
      invocation,
    });
    const resources = resolveResourcePolicy([
      profiles.profileLayer(profileSnapshot.value),
      invocation,
    ]);
    const limits = resources.executionLimits;
    let inputLimits = resources.analyzerLimits;
    outputCeiling = limits.maxOutputBytes;
    failureDelivery = {
      cleanupTimeoutMs: limits.cleanupTimeoutMs,
      maxOutputBytes: limits.maxOutputBytes,
    };
    cancellation = new AbortController();
    cancel = () =>
      cancellation.abort(
        new OperationError("CANCELLED", "Operation cancelled."),
      );
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    // Stdin cancellation has an established stream error code. Physical
    // invocations retain the execution timeout code used by the runner.
    const timeout = () =>
      cancellation.abort(
        new OperationError(
          stdin ? "CANCELLED" : "EXECUTION_TIMEOUT",
          "Operation exceeded its deadline.",
        ),
      );
    // Keep elapsed time separate from the policy sent to the worker. Synchronous
    // stages must check the same clock before effects even if timers cannot run.
    const end =
      limits.executionTimeoutMs === null
        ? Infinity
        : started + limits.executionTimeoutMs;
    function checkpoint() {
      if (performance.now() >= end) timeout();
      cancellation.signal.throwIfAborted();
    }
    function expire() {
      const remaining = end - performance.now();
      if (remaining <= 0) timeout();
      else timer = setTimeout(expire, Math.min(remaining, 2147483647));
    }
    checkpoint();
    if (Number.isFinite(end)) expire();
    if (command === "inspect-profile") {
      const report =
        JSON.stringify(
          profiles.resolveLoadedProfile(root, profileSnapshot, invocation),
        ) + "\n";
      checkpoint();
      await writeOutput(process.stdout, report, {
        signal: cancellation.signal,
        maxOutputBytes: limits.maxOutputBytes,
      });
      return;
    }
    if (
      profileSnapshot.value.runtimes &&
      profiles.resolveLoadedProfile(root, profileSnapshot, invocation).runtimes
        .node !== process.versions.node
    )
      throw new CliError(
        "RUNTIME_MISMATCH",
        "Installed Node differs from the execution profile.",
      );
    const request = {
      mode: command,
      ...(raw ? {} : { root }),
      ...admittedOptions,
      ...(values.config === undefined ? {} : { config: values.config }),
      ...(values.concurrency === undefined
        ? {}
        : { concurrency: Number(values.concurrency) }),
      analyzerLimits: invocation.analyzerLimits,
    };
    const cliScope = !raw
      ? bindCliScope(root, command, stdin ? [inputPath] : files, {
          virtual: inputPath,
          preflight: values.preflight === "repository",
        })
      : undefined;
    const trusted = {
      profileSnapshot,
      checkpoint,
      // Synchronous host Git cannot service the timer while blocked.
      gitTimeoutMs() {
        checkpoint();
        if (end === Infinity) return limits.gitTimeoutMs;
        return Math.max(
          1,
          Math.min(
            limits.gitTimeoutMs ?? Infinity,
            Math.ceil(end - performance.now()),
          ),
        );
      },
      transformControls: admitted.transformControls,
      raw,
      signal: cancellation.signal,
      ...(cliScope ? { cliScope, peers: [] } : {}),
    };
    let recheckInput;
    if (cliScope) {
      const { observeCliPolicies, loadConfiguration } =
        await import("./configuration.js");
      if (stdin) {
        // Bind both policies, path eligibility and checkout authority before reading.
        // The worker repeats admission against these observations after EOF.
        const options = { ...request, ...invocation };
        const context = loadConfiguration(options, trusted);
        inputLimits = context.resources.analyzerLimits;
        recheckInput = cliAuthority(context, options, trusted).admit({
          files: [inputPath],
        });
        trusted.policyObservations = context.observations.filter(
          (item) => item.role === "configuration",
        );
      } else
        trusted.policyObservations = observeCliPolicies(
          request,
          profileSnapshot,
          invocation,
        );
    }

    checkpoint();
    if (stdin) {
      if (process.stdin.isTTY)
        throw new CliError(
          "STDIN_TTY",
          "Pipe UTF-8 input: editor-output | markdown-quality format --stdin --stdin-filepath docs/a.md",
        );
      const chunks = [];
      let bytes = 0;
      const abortInput = () =>
        process.stdin.destroy(cancellation.signal.reason);
      cancellation.signal.addEventListener("abort", abortInput, { once: true });
      try {
        if (cancellation.signal.aborted)
          throw new CliError("CANCELLED", "Input was cancelled.");
        for await (const chunk of process.stdin) {
          bytes += chunk.length;
          checkpoint();
          const sourceLimit = admitted.transformControls?.maximumSourceBytes;
          if (sourceLimit != null && bytes > sourceLimit)
            throw new CliError(
              "TRANSFORM_LIMIT",
              "Input exceeds maximumSourceBytes.",
            );
          if (
            [
              inputLimits.maxDocumentBytes,
              inputLimits.maxTotalDocumentBytes,
            ].some((limit) => limit !== null && bytes > limit)
          )
            throw new CliError(
              "DOCUMENT_LIMIT",
              "Input exceeds the selected source byte limit.",
            );
          if (limits.maxRequestBytes !== null && bytes > limits.maxRequestBytes)
            throw new CliError(
              "REQUEST_LIMIT",
              "Input exceeds maxRequestBytes; internal JSON/base64 overhead also counts.",
            );
          chunks.push(chunk);
        }
      } finally {
        cancellation.signal.removeEventListener("abort", abortInput);
      }
      recheckInput?.();
      const content = Buffer.concat(chunks);
      decode(content);
      request.document = {
        path: inputPath ?? null,
        requestId: null,
        contentBase64: content.toString("base64"),
      };
    }
    const physicalWrite =
      !stdin &&
      ["format", "normalize"].includes(command) &&
      values.write === true;
    checkpoint();
    result = physicalWrite
      ? await analyzeOperation(
          {
            ...request,
            executionLimits: invocation.executionLimits,
          },
          null,
          trusted,
        )
      : await runQualityRequest(
          request,
          {
            ...invocation.executionLimits,
            ...(values["reject-hard-linked-document-reads"]
              ? { allowHardLinkedDocumentReads: false }
              : values["allow-hard-linked-document-reads"]
                ? { allowHardLinkedDocumentReads: true }
                : {}),
            signal: cancellation.signal,
          },
          trusted,
        );
    const outcome = trusted.cliScope ? cliOutcome(result, trusted) : undefined;
    if (outcome)
      validateCliOutcome(
        outcome,
        request,
        result.exitCode,
        trusted.policyObservations,
        cliScope.preflight,
      );
    else validateRawResult(result);
    if (!physicalWrite || result.exitCode !== 2) checkpoint();
    const delivery = {
      signal: cancellation.signal,
      maxOutputBytes: limits.maxOutputBytes,
    };
    async function deliver(stream, content) {
      if (physicalWrite && cancellation.signal.aborted) {
        // A settled writer already knows its effects. Give that receipt its own bounded delivery.
        const error = await writeFailure(
          content,
          { ...failureDelivery, maxOutputBytes: delivery.maxOutputBytes },
          stream,
        );
        if (error) throw error;
      } else {
        checkpoint();
        await writeOutput(stream, content, delivery);
      }
    }
    if (streamTransform && result.exitCode === 0) {
      const bytes = Buffer.from(result.document.contentBase64, "base64");
      const candidate = result.documentResults[0]?.candidate;
      if (
        result.document.decision === "selected" &&
        (!candidate ||
          candidate.outputSha256 !== digest(bytes) ||
          candidate.outputBytes !== bytes.length)
      )
        throw new CliError(
          "INVALID_RESULT",
          "Stream output differs from the verified candidate.",
        );
      // Explain exclusions and residual findings before exposing candidate bytes.
      const explanation = renderSummary(result, {
        raw,
        rootPolicy: trusted.rootPolicy,
        excluded: trusted.excluded,
        diagnosticLevel: values["diagnostic-display-level"],
        quiet: values.quiet,
      });
      await deliver(process.stderr, explanation);
      outputStarted = true;
      await deliver(process.stdout, bytes);
    } else if (json) {
      outputStarted = true;
      await deliver(
        process.stdout,
        JSON.stringify(
          raw
            ? { result, coverage: { filesystem: "unassessed" } }
            : trusted.excluded
              ? { ...outcome, excluded: true }
              : outcome?.peers.length ||
                  outcome?.rootPolicy ||
                  outcome?.outsideDiscovery
                ? outcome
                : result,
        ) + "\n",
      );
    } else
      await deliver(
        process.stderr,
        renderSummary(result, {
          raw,
          excluded: trusted.excluded,
          peers: trusted.peers,
          outsideDiscovery: outcome?.outsideDiscovery,
          rootPolicy: trusted.rootPolicy,
          diagnosticLevel: values["diagnostic-display-level"],
          quiet: values.quiet,
        }),
      );
    process.exitCode = result.exitCode;
  } catch (error) {
    if (error.code === "CANCELLED" && cancellation?.signal.aborted)
      error = cancellation.signal.reason;
    const code = String(error.code ?? "CLI_INPUT").startsWith("ERR_PARSE_ARGS")
      ? "CLI_INPUT"
      : (error.code ?? "CLI_INPUT");
    try {
      if (
        json &&
        !outputStarted &&
        !streamTransform &&
        !result?.writtenPaths.length
      ) {
        const { createInitialQualityResult } =
          await import("./result-construction.js");
        const failure = createInitialQualityResult(
          failureCommand,
          admittedOptions?.files !== undefined,
          admittedOptions,
        );
        failure.strict = admittedOptions?.strict ?? false;
        failure.errors = [{ code, message: error.message }];
        const deliveryError = await writeFailure(
          JSON.stringify(failure) + "\n",
          { ...failureDelivery, maxOutputBytes: outputCeiling },
          process.stdout,
        );
        if (deliveryError)
          await writeFailure(
            `${deliveryError.code ?? "CLI_FAILURE"}: Cannot deliver installed result metadata.\n`,
            failureDelivery,
          );
      } else {
        // Never mix an error report into a source stream or a partial JSON report.
        const { terminalText } = await import("./contracts.js");
        await writeFailure(
          `${code}: ${terminalText(error.message)}\n${code === "CLI_INPUT" ? usage(failureCommand) : ""}${result?.writtenPaths.length ? "Confirmed filesystem writes remain applied.\n" : ""}`,
          failureDelivery,
        );
      }
    } catch (metadataError) {
      await writeFailure(
        `${metadataError.code ?? "CLI_FAILURE"}: Cannot deliver installed result metadata.\n`,
        failureDelivery,
      );
    }
    process.exitCode = 2;
  } finally {
    clearTimeout(timer);
    if (cancel) {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
    }
  }
}
if (isEntrypoint(import.meta.url)) await main();
