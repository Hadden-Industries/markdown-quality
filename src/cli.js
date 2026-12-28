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
import { createDelivery, writeFailure } from "./cli-streams.js";

export async function main(args = process.argv.slice(2)) {
  const started = performance.now();
  let result,
    admittedOptions,
    trusted,
    streamTransform = false,
    outputStarted = false,
    cancellation,
    timer;
  let failureDelivery = cliFailureControls();
  let delivery;
  let ndjson = false,
    admitted,
    requestId,
    stage = "admission";
  let failureCommand = null;
  let cancel;
  function effectSummary() {
    let effects = "";
    if (result && (result.writtenPaths.length || trusted?.uncertainPath)) {
      const pending = result.documentResults.filter(
        (record) =>
          record.writeStatus === "pending" &&
          record.path !== trusted.uncertainPath,
      ).length;
      effects = `Filesystem effects. Pending: ${pending}. Uncertain: ${JSON.stringify(trusted.uncertainPath ?? null)}. Confirmed: ${JSON.stringify(result.writtenPaths)}.\n`;
    }
    return effects;
  }
  try {
    admitted = admitCli(args, false, {
      onRequestId(value) {
        requestId = value;
      },
      onTokens(tokens, command) {
        failureCommand = command;
        streamTransform =
          ["format", "normalize"].includes(command) &&
          tokens.some((t) => t.kind === "option" && t.name === "stdin");
        ndjson = tokens.some(
          (token) =>
            token.kind === "option" &&
            token.name === "ndjson" &&
            token.value === undefined,
        );
      },
      onControls(invocation) {
        failureDelivery = cliFailureControls(invocation);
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
    ndjson = values.ndjson ?? false;
    stage = "input";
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
      { renderSummary },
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
      delivery?.checkpoint();
    }
    function expire() {
      const remaining = end - performance.now();
      if (remaining <= 0) timeout();
      else timer = setTimeout(expire, Math.min(remaining, 2147483647));
    }
    checkpoint();
    if (Number.isFinite(end)) expire();

    delivery = createDelivery({
      ...failureDelivery,
      signal: cancellation.signal,
    });
    const { commandEvents } = ndjson ? await import("./cli-events.js") : {};
    function events(context) {
      return commandEvents({ requestId, admitted, resources, ...context });
    }
    function reserve(records, receipt = false) {
      if (delivery.remaining === null) return;
      // Measure one record at a time without retaining a second encoded report.
      let size = 0;
      for (const record of records) {
        if (receipt) delivery.cleanupCheckpoint();
        else checkpoint();
        size += Buffer.byteLength(JSON.stringify(record)) + 1;
        delivery.check(size);
      }
    }
    async function sendEvents(context, receipt = false) {
      // Like JSON Quality v2.0.0 cli-failure.js, account for the complete
      // encoding before touching the sink, even after execution has expired.
      if (delivery.remaining !== null) reserve(events(context), receipt);
      outputStarted = true;
      await delivery.records(events(context), receipt);
    }
    if (command === "inspect-profile") {
      const profile = profiles.resolveLoadedProfile(
        root,
        profileSnapshot,
        invocation,
      );
      if (ndjson) {
        await sendEvents({ profile, trusted: { profileSnapshot } });
        return;
      }
      const report = values.quiet
        ? ""
        : JSON.stringify({
            profileOrigin: profile.profileOrigin,
            profileSha256: profile.profileSha256,
            runtimes: profile.runtimes,
            resourceLimitMode: profile.resourceLimitMode,
            analyzerLimits: profile.analyzerLimits,
            executionLimits: limits,
          }) + "\n";
      checkpoint();
      outputStarted = true;
      await delivery.write(process.stderr, report);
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
    trusted = {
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
    stage = "analysis";
    let ledger,
      deliveryError,
      reported = 0;
    async function acknowledge(records, receipt = false) {
      try {
        outputStarted = true;
        await delivery.records(records, receipt);
      } catch (error) {
        deliveryError = error;
        throw error;
      }
    }
    if (physicalWrite && ndjson) {
      trusted.beforeWrites = async (provisional) => {
        const context = { result: provisional, trusted, request };
        try {
          if (delivery.remaining !== null) {
            const planned = provisional.documentResults
              .filter((record) => record.writeStatus === "pending")
              .map((record) => record.path);
            reserve(
              events({
                ...context,
                result: { ...provisional, exitCode: 0, writtenPaths: planned },
              }),
            );
          }
          ledger = events(context);
          await acknowledge(ledger.prefix({ preflight: true }));
        } catch (error) {
          deliveryError = error;
          throw error;
        }
      };
      trusted.afterWrite = async (path) => {
        await acknowledge([ledger.written(path)], true);
        reported++;
      };
    }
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
    if (deliveryError) throw deliveryError;
    const settledFailure = result.exitCode === 2;
    if (settledFailure) delivery.startCleanup();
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
    if (!settledFailure) checkpoint();
    async function deliver(stream, content) {
      if (!settledFailure) checkpoint();
      await delivery.write(stream, content, settledFailure);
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
      delivery.check(Buffer.byteLength(explanation) + bytes.length);
      await deliver(process.stderr, explanation);
      outputStarted = true;
      await deliver(process.stdout, bytes);
    } else if (ndjson) {
      if (ledger) {
        // A post-rename observation or close can fail before afterWrite.
        for (const path of result.writtenPaths.slice(reported))
          await acknowledge([ledger.written(path)], true);
        await acknowledge([ledger.terminal()], settledFailure);
      } else await sendEvents({ result, trusted, request }, settledFailure);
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
        }) + (physicalWrite && result.exitCode === 2 ? effectSummary() : ""),
      );
    process.exitCode = result.exitCode;
  } catch (error) {
    delivery ??= createDelivery(failureDelivery);
    if (error.code === "CANCELLED" && cancellation?.signal.aborted)
      error = cancellation.signal.reason;
    const code = String(error.code ?? "CLI_INPUT").startsWith("ERR_PARSE_ARGS")
      ? "CLI_INPUT"
      : (error.code ?? "CLI_INPUT");
    try {
      if (
        ndjson &&
        !outputStarted &&
        !streamTransform &&
        !result?.writtenPaths.length
      ) {
        const { earlyFailure } = await import("./event-contract.js");
        const failure = earlyFailure(
          requestId,
          failureCommand,
          admitted,
          code,
          stage,
        );
        const deliveryError = await delivery.failure(
          JSON.stringify(failure) + "\n",
          process.stdout,
        );
        if (deliveryError)
          await delivery.failure(
            `${deliveryError.code ?? "CLI_FAILURE"}: Cannot deliver installed result metadata.\n`,
          );
      } else {
        // Never mix an error report into a source stream or a partial JSON report.
        const { terminalText } = await import("./contracts.js");
        const effects = effectSummary();
        await delivery.failure(
          `${code}: ${terminalText(error.message)}\n${code === "CLI_INPUT" ? usage(failureCommand) : ""}${effects}`,
        );
      }
    } catch (metadataError) {
      await delivery.failure(
        `${metadataError.code ?? "CLI_FAILURE"}: Cannot deliver installed result metadata.\n`,
      );
    }
    process.exitCode = 2;
  } finally {
    try {
      await delivery?.close();
      if (cancellation?.signal.aborted) process.exitCode = 2;
    } catch {
      if (ndjson && result?.writtenPaths.length && process.exitCode !== 2)
        await writeFailure(
          "OUTPUT_FAILED: Writer shutdown failed.\n" + effectSummary(),
          { ...failureDelivery, maxOutputBytes: delivery.remaining },
        );
      process.exitCode = 2;
    }
    clearTimeout(timer);
    if (cancel) {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
    }
  }
}
if (isEntrypoint(import.meta.url)) await main();
