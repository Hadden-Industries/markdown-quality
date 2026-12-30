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
import { createDeadline, cancellationCause } from "./execution-deadline.js";
import { createDelivery } from "./cli-streams.js";

export async function main(args = process.argv.slice(2)) {
  const started = performance.now();
  let result,
    admittedOptions,
    trusted,
    streamTransform = false,
    outputStarted = false,
    cancellation;
  let failureDelivery = cliFailureControls();
  let delivery;
  let ndjson = false,
    admitted,
    requestId,
    stage = "admission";
  let failureCommand = null;
  let cancel;
  // Adapt JSON Quality v2.0.0 cli-failure.js and cli-messages.js. Choose
  // one complete escaped report against the shared remaining allowance before
  // touching stderr. A damaged sink cannot be used to try a shorter report.
  async function recoveryReport(message) {
    if (!result || (!result.writtenPaths.length && !trusted?.uncertainPath))
      return message;
    const { terminalText } = await import("./contracts.js");
    const pending = result.documentResults.filter(
      (record) =>
        record.writeStatus === "pending" &&
        record.path !== trusted.uncertainPath,
    ).length;
    const uncertain = terminalText(
      JSON.stringify(trusted.uncertainPath ?? null),
    );
    const confirmed = terminalText(JSON.stringify(result.writtenPaths));
    const effects = `Filesystem effects. Pending: ${pending}. Uncertain: ${uncertain}. Confirmed: ${confirmed}.\n`;
    const counts = `Confirmed: ${result.writtenPaths.length}. Pending: ${pending}. Uncertain: `;
    const remaining = delivery.remaining;
    return (
      [
        message + effects,
        effects,
        counts + uncertain + ".\n",
        counts + Number(Boolean(trusted.uncertainPath)) + ".\n",
      ].find(
        (report) =>
          remaining === null || Buffer.byteLength(report) <= remaining,
      ) ?? ""
    );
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
      { stdinDocument },
      profiles,
      { resolveConsumerRoot },
      { bootstrapCeiling, resolveResourcePolicy },
      { decode, digest, OperationError },
      { validateRawResult, validateCliOutcome },
      {
        assertCliRoot,
        assertCliControls,
        bindCliScope,
        cliOutcome,
        cliAuthority,
      },
      { renderSummary },
    ] = await Promise.all([
      import("./operation.js"),
      import("./execution.js"),
      import("./execution-frame.js"),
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
    // The profile can change the resolved deadline, but cannot refund time
    // spent reading itself or replace an explicit invocation limit.
    const controller = new AbortController();
    function applyDeadline(maximum) {
      cancellation?.dispose();
      cancellation = createDeadline(
        maximum,
        () =>
          new OperationError(
            stdin ? "CANCELLED" : "EXECUTION_TIMEOUT",
            "Operation exceeded its deadline.",
          ),
        started,
        controller,
      );
      cancellation.remaining();
    }
    applyDeadline(bootstrapCeiling("executionTimeoutMs", [invocation]));
    if (!raw)
      assertCliRoot(
        root,
        {
          maxEnumeratedEntries: bootstrapCeiling("maxEnumeratedEntries", [
            invocation,
          ]),
        },
        cancellation.remaining,
      );
    cancel = () =>
      cancellation.abort(
        new OperationError("CANCELLED", "Operation cancelled."),
      );
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    const profileSnapshot = profiles.loadExecutionProfile(
      { root, profile: raw ? {} : values["execution-profile"], invocation },
      cancellation.remaining,
    );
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
    applyDeadline(limits.executionTimeoutMs);
    function checkpoint() {
      const remaining = cancellation.remaining();
      delivery?.checkpoint();
      return remaining;
    }
    delivery = createDelivery({
      ...failureDelivery,
      checkpoint: cancellation.remaining,
      signal: cancellation.signal,
    });
    const { commandEvents } = ndjson ? await import("./cli-events.js") : {};
    function events(context) {
      return commandEvents({ requestId, admitted, resources, ...context });
    }
    async function sendEvents(context, receipt = false) {
      // Like JSON Quality v2.0.0 cli-failure.js, account for the complete
      // encoding before touching the sink, even after execution has expired.
      delivery.reserve(events(context), receipt);
      outputStarted = true;
      await delivery.records(events(context), receipt);
    }
    // Sample and deadline relationships also constrain sparse profiles.
    const profile = profiles.resolveLoadedProfile(
      root,
      profileSnapshot,
      invocation,
      "ordinary",
      checkpoint,
    );
    if (command === "inspect-profile") {
      assertCliControls(profileSnapshot, profileSnapshot.runtimeObservations);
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
      profile.runtimes.node !== process.versions.node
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
    checkpoint();
    const cliScope = !raw
      ? bindCliScope(
          root,
          command,
          stdin ? [inputPath] : files,
          {
            virtual: inputPath,
            preflight: values.preflight === "repository",
          },
          inputLimits,
          checkpoint,
        )
      : undefined;
    trusted = {
      profileSnapshot,
      checkpoint,
      transformControls: admitted.transformControls,
      raw,
      signal: cancellation.signal,
      ...(cliScope ? { cliScope, peers: [] } : {}),
    };
    let recheckInput;
    if (cliScope) {
      const { observeCliPolicies, loadConfiguration } =
        await import("./configuration.js");
      checkpoint();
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
      } else {
        trusted.policyObservations = observeCliPolicies(
          request,
          profileSnapshot,
          invocation,
          checkpoint,
        );
        assertCliControls(profileSnapshot, [
          ...profileSnapshot.runtimeObservations,
          ...trusted.policyObservations,
        ]);
      }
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
      checkpoint();
      recheckInput?.();
      const content = Buffer.concat(chunks);
      decode(content);
      request.document = stdinDocument(inputPath, content.toString("base64"));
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
    function humanSummary(report) {
      return renderSummary(report, {
        raw,
        excluded: trusted.excluded,
        peers: trusted.peers,
        outsideDiscovery: cliScope
          ? cliOutcome(report, trusted).outsideDiscovery
          : undefined,
        rootPolicy: trusted.rootPolicy,
        diagnosticLevel: values["diagnostic-display-level"],
        quiet: values.quiet,
      });
    }
    if (physicalWrite) {
      trusted.beforeWrites = async (provisional) => {
        const context = { result: provisional, trusted, request };
        try {
          // Validate the entire prospective receipt before exposing a prefix
          // or authorizing a replacement, including with unlimited output.
          if (ndjson || delivery.remaining !== null) {
            const planned = provisional.documentResults
              .filter((record) => record.writeStatus === "pending")
              .map((record) => record.path);
            const success = {
              ...provisional,
              exitCode: 0,
              operationStatus: "completed",
              qualityBasis: "applied",
              writtenPaths: planned,
            };
            if (ndjson)
              delivery.reserve(events({ ...context, result: success }));
            else delivery.check(Buffer.byteLength(humanSummary(success)));
          }
          if (!ndjson) return;
          ledger = events(context);
          await acknowledge(ledger.prefix({ preflight: true }));
        } catch (error) {
          deliveryError = error;
          throw error;
        }
      };
      if (ndjson)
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
        physicalWrite && settledFailure
          ? await recoveryReport(humanSummary(result))
          : humanSummary(result),
      );
    process.exitCode = result.exitCode;
  } catch (error) {
    delivery ??= createDelivery(failureDelivery);
    error = cancellationCause(cancellation?.signal, error);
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
        await delivery.failure(
          await recoveryReport(
            `${code}: ${terminalText(error.message)}\n${code === "CLI_INPUT" ? usage(failureCommand) : ""}`,
          ),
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
      await delivery?.close(
        ndjson && result?.writtenPaths.length && process.exitCode !== 2
          ? () => recoveryReport("OUTPUT_FAILED: Writer shutdown failed.\n")
          : undefined,
      );
      if (cancellation?.signal.aborted) process.exitCode = 2;
    } catch {
      process.exitCode = 2;
    }
    cancellation?.dispose();
    if (cancel) {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
    }
  }
}
if (isEntrypoint(import.meta.url)) await main();
