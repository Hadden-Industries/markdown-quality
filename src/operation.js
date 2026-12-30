// SPDX-License-Identifier: AGPL-3.0-only
// Private operation owner shared by the public SDK, the CLI and the bounded transport.
import { createOperationalObserver } from "./operational-boundaries.js";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { parse } from "./analysis.js";
import { loadConfiguration, recheckObservations } from "./configuration.js";
import { cliAuthority } from "./cli-scope.js";
import { safePath } from "./consumer-root.js";
import {
  selectDocuments,
  readDocument,
  createPathDecision,
} from "./documents.js";
import { resolveEngineTool, verifyEngineSources } from "./engine-identity.js";
import { createDocumentAnalyzer } from "./document-analysis.js";
import { createDocumentAnalyzerPool } from "./document-analysis-pool.js";
import { replaceDocument, assertReplacementPreimage } from "./replacement.js";
import { effectivePolicy } from "./preset.js";
import { reportedResourcePolicy } from "./resource-controls.js";
import { heldDiagnostics } from "./formatting.js";
import { createLinkGraph } from "./link-graph.js";
import { createLinkTargetGuard } from "./local-links.js";
import { prepareNormalizeBatch } from "./normalize-batch.js";
import { changeRecords } from "./normalization.js";
import { createInitialQualityResult } from "./result-construction.js";
import {
  decode,
  digest,
  fail,
  OperationError,
  diagnosticBudget,
  residualAllowed,
  diagnosticCollector,
  exceeds,
} from "./contracts.js";

const utf8Signature = Buffer.from("\uFEFF");
const operationKeys = [
  "mode",
  "root",
  "config",
  "files",
  "reconciliationInventory",
  "concurrency",
  "strict",
  "analyzerLimits",
  "executionProfile",
  "executionLimits",
  "resourceLimitMode",
  "gitExecutablePath",
  "dryRun",
  "updateLinks",
  "allowHardLinkedDocumentReads",
];
/** Removed SDK spellings fail explicitly so they cannot silently restore a default. */
const removedOperationKeys = Object.freeze({
  inventory: "reconciliationInventory",
  limits: "analyzerLimits",
  gitExecutable: "gitExecutablePath",
});

/** Closed plain-data admission for operation options; unknown keys are refused. */
export function admitOperationOptions(options, extra = []) {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options))
  )
    fail("INVALID_OPTION", "Operation options must be a plain object.");
  for (const key of Object.keys(options)) {
    if (Object.hasOwn(removedOperationKeys, key))
      fail(
        "INVALID_OPTION",
        `Option ${key} was removed; use ${removedOperationKeys[key]}.`,
      );
    if (!operationKeys.includes(key) && !extra.includes(key))
      fail("INVALID_OPTION", "Unknown operation option: " + key);
  }
  for (const key of ["root", "config", "gitExecutablePath"])
    if (options[key] !== undefined && typeof options[key] !== "string")
      fail("INVALID_OPTION", `Option ${key} must be a string.`);
  for (const key of ["dryRun", "updateLinks", "allowHardLinkedDocumentReads"])
    if (options[key] !== undefined && typeof options[key] !== "boolean")
      fail("INVALID_OPTION", `Option ${key} must be a boolean.`);
  if (
    options.allowHardLinkedDocumentReads === true &&
    ![undefined, "check"].includes(options.mode)
  )
    fail(
      "INVALID_OPTION",
      "Allowing hard-linked document reads requires check mode.",
    );
  if (
    (options.updateLinks && (options.mode ?? "check") !== "normalize") ||
    (options.dryRun &&
      !["format", "normalize"].includes(options.mode ?? "check"))
  )
    fail(
      "INVALID_OPTION",
      "dryRun requires format or normalize; updateLinks requires normalize.",
    );
  if (
    options.executionLimits !== undefined &&
    (options.executionLimits === null ||
      typeof options.executionLimits !== "object" ||
      Array.isArray(options.executionLimits))
  )
    fail("INVALID_OPTION", "executionLimits must be an object.");
  if (
    options.analyzerLimits !== undefined &&
    options.analyzerLimits !== false &&
    (options.analyzerLimits === null ||
      typeof options.analyzerLimits !== "object" ||
      Array.isArray(options.analyzerLimits))
  )
    fail("INVALID_OPTION", "analyzerLimits must be false or an object.");
  return options;
}

const sortDiagnostics = (a, b) =>
  a.path < b.path
    ? -1
    : a.path > b.path
      ? 1
      : a.line - b.line ||
        a.column - b.column ||
        a.rule.localeCompare(b.rule, "en");

/** All supported Markdown under the root outside hard operational boundaries, including
 * tracked and ordinarily excluded files and every `.md` file whatever the include
 * scope: a read scope, never a write selection.
 */
function reverseInventory(
  context,
  options,
  admitDirectory,
  members,
  gitLimits,
) {
  const search = {
    ...context,
    config: {
      ...context.config,
      include: ["**/*.md", ...(context.cliInclude ?? context.config.include)],
      exclude: [],
    },
  };
  function snapshot(stagedPath) {
    const trackedStages = [];
    const inventory = selectDocuments(search, undefined, {
      trackedStages,
      gitLimits,
      stagedPath,
      admitDirectory,
      reconciliationInventory: options.reconciliationInventory,
      gitExecutablePath: options.gitExecutablePath,
    });
    // Include explicit and virtual members even when ordinary patterns miss them.
    const paths = new Set(inventory.files);
    for (const path of members.keys()) {
      gitLimits?.checkpoint?.();
      paths.add(path);
    }
    if (
      exceeds(
        paths.size,
        context.config.analyzerLimits.maxPathsPerSelectionStage,
      )
    )
      fail(
        "SELECTION_LIMIT",
        "Reverse inventory exceeds the document count limit.",
      );
    return { files: [...paths].sort(), trackedStages };
  }
  const original = snapshot();
  return {
    files: original.files,
    recheck(stagedPath) {
      if (!isDeepStrictEqual(original, snapshot(stagedPath)))
        fail(
          "DEPENDENCY_CHANGED",
          "The reverse-reference inventory changed during normalization.",
        );
    },
  };
}

function reportedError(error) {
  return {
    code: error instanceof OperationError ? error.code : "OPERATION_FAILED",
    message:
      error instanceof OperationError ? error.message : "Operation failed.",
  };
}

/** Run checking, inspection, or guarded formatting with explicit operation, quality
 * and per-document analysis/write states. `internal` carries trusted transport
 * snapshots only; public callers cannot supply it.
 */
export async function analyzeOperation(
  options = {},
  document = null,
  internal = {},
) {
  const mode = options?.mode ?? "check";
  const concurrency =
    options?.concurrency === undefined ? 1 : options.concurrency;
  const result = createInitialQualityResult(
    mode,
    Boolean(internal.cliScope?.virtual) ||
      (options?.files !== undefined && !internal.cliScope?.preflight),
    options ?? {},
  );
  const repair = mode === "format" || mode === "normalize";
  const dryRun = options?.dryRun === true;
  const physicalWrite = repair && !document && !dryRun;
  const allowHardLinks =
    mode === "check" && options?.allowHardLinkedDocumentReads !== false;
  const { signal } = internal;
  // The CLI owns its deadline. Preserve that typed cause through analyzer
  // shutdown without exposing arbitrary AbortSignal reasons in SDK reports.
  const cancellation = () =>
    signal?.aborted &&
    signal.reason instanceof OperationError &&
    signal.reason.code === "EXECUTION_TIMEOUT"
      ? signal.reason
      : new OperationError("CANCELLED", "Markdown operation was cancelled.");
  function assertActive() {
    internal.checkpoint?.();
    if (signal?.aborted) throw cancellation();
  }
  let analyzer,
    analysisClose,
    analysisRequested = false;
  const records = new Map();
  // Keep the actual descriptor reads across worker shutdown. A later path
  // read could already refer to a replacement, including our own write.
  if (internal.cliScope) {
    internal.inputs = [];
    internal.selectionComplete = false;
  }
  let peers = new Set();
  async function closeAnalysis(reason) {
    if (analyzer) await (analysisClose ??= analyzer.close(reason));
  }
  function abortAnalysis() {
    // The operation's finally block observes this same termination promise.
    void closeAnalysis(cancellation()).catch(() => {});
  }
  signal?.addEventListener("abort", abortAnalysis, { once: true });
  function setRecords(paths) {
    result.documentResults = paths.map((path) => {
      const record = {
        path,
        analysisStatus: "not-requested",
        writeStatus: "not-requested",
        candidate: null,
      };
      records.set(path, record);
      return record;
    });
  }
  try {
    assertActive();
    admitOperationOptions(options, document ? ["mode"] : []);
    if (options.strict !== undefined && typeof options.strict !== "boolean")
      fail("INVALID_STRICT", "Strict must be a boolean.");
    result.strict = options.strict ?? false;
    if (!["check", "format", "inspect", "normalize"].includes(mode))
      fail("INVALID_OPERATION", "Unknown operation.");
    if (!Number.isInteger(concurrency) || concurrency < 1)
      fail(
        "INVALID_CONCURRENCY",
        "Concurrency must be an integer of at least 1.",
      );
    const context = loadConfiguration(
      options,
      internal,
      internal.policyObservations?.[0],
    );
    assertActive();
    result.policy = effectivePolicy(context.config);
    result.resourcePolicy = reportedResourcePolicy(context.resources);
    Object.assign(result, context.provenance);
    result.configuration = context.config;
    if (mode === "inspect") result.root = context.root;
    const budgets = context.config.analyzerLimits;
    const gitLimits = {
      ...context.resources.executionLimits,
      checkpoint: assertActive,
    };
    const authority = internal.cliScope
      ? cliAuthority(context, options, internal)
      : undefined;
    const selectionObserver = createOperationalObserver(budgets, assertActive);
    if (document) {
      if (
        !Buffer.isBuffer(document.content) ||
        (document.requestId !== null &&
          typeof document.requestId !== "string") ||
        options.files !== undefined ||
        options.reconciliationInventory !== undefined
      )
        fail(
          "INVALID_DOCUMENT",
          "Logical requests require bytes, a path and an optional string request identity.",
        );
      if (
        exceeds(document.content.length, budgets.maxDocumentBytes) ||
        exceeds(document.content.length, budgets.maxTotalDocumentBytes)
      )
        fail(
          "DOCUMENT_LIMIT",
          "Logical content exceeds the selected input bound.",
        );
      const decision =
        internal.raw || internal.cliScope?.virtual
          ? { decision: "selected", path: document.path }
          : createPathDecision(context.config)(document.path, {
              explicit: true,
            });
      result.document = {
        path: document.path,
        requestId: document.requestId,
        decision: decision.decision,
        contentBase64: document.content.toString("base64"),
      };
      const { decision: reason, ...details } = decision;
      result.selection = {
        mode: "explicit",
        files: reason === "selected" ? [document.path] : [],
        omissions: reason === "selected" ? [] : [{ ...details, reason }],
        reconciliationDecisions: [],
        readDependencies: [],
      };
      if (reason === "selected" && !internal.raw && !authority)
        safePath(context.root, document.path, {
          missing: true,
          operationalObserver: selectionObserver,
          file: true,
          document: true,
        });
      context.logicalPath = document.path;
    } else
      result.selection = selectDocuments(
        context,
        internal.cliScope?.preflight ? undefined : options.files,
        {
          operationalObserver: selectionObserver,
          gitLimits,
          reconciliationInventory: options.reconciliationInventory,
          gitExecutablePath: options.gitExecutablePath,
          ...authority?.selectionOptions,
        },
      );

    // Explicit omissions are observed facts even if policy refuses the batch.
    // A full repair still needs admission to separate targets and peers.
    if (authority && !internal.cliScope.full) {
      internal.selectionComplete = true;
      if (result.selection.omissions.length)
        fail("UNSAFE_SELECTION", "Every named repair must be eligible.");
    }
    const recheckAuthority = authority?.admit(
      result.selection,
      selectionObserver,
    );
    selectionObserver.clearEvidence();
    if (internal.cliScope) internal.selectionComplete = true;
    const admitDirectory = authority?.selectionOptions.admitDirectory;
    peers = new Set(internal.peers?.map((item) => item.path));
    // Both selected files and check-only peers rely on local target metadata
    // that must remain current through preview and publication.
    const linkTargets =
      authority && repair && !document
        ? createLinkTargetGuard(context.root, budgets, {
            admitDirectory,
            checkpoint: assertActive,
            published: (path) => records.get(path)?.writeStatus === "written",
          })
        : undefined;
    if (linkTargets) context.observeLinkTargets = true;
    const memberMode = (file) => (peers.has(file) ? "check" : mode);
    setRecords(result.selection.files);
    assertActive();
    // Existing raised and null Markdown limits carry through to transforms.
    // These are additional bounds. Never let them enlarge analyzer authority.
    const transform = internal.transformControls && {
      maximumSourceBytes: budgets.maxDocumentBytes,
      maximumOutputBytes: budgets.maxDocumentBytes,
      maximumWritePaths: budgets.maxPathsPerSelectionStage,
      ...internal.transformControls,
    };
    function admitTransform(field, count) {
      if (transform && exceeds(count, transform[field]))
        fail("TRANSFORM_LIMIT", "Transform exceeds " + field + ".");
    }
    if (!document)
      admitTransform(
        "maximumWritePaths",
        result.selection.files.length - peers.size,
      );
    // A zero selection needs no tool resolution.
    if (result.selection.files.length === 0 || mode === "inspect") {
      if (result.selection.files.length) {
        resolveEngineTool();
        verifyEngineSources();
      }
      recheckAuthority?.();
      recheckObservations(context.observations, undefined, assertActive);
      result.operationStatus = dryRun ? "previewed" : "completed";
      result.qualityStatus = mode === "inspect" ? "not-checked" : "clean";
      result.qualityBasis =
        mode === "inspect"
          ? null
          : physicalWrite
            ? "applied"
            : repair
              ? "candidate"
              : "input";
      result.exitCode = 0;
      return result;
    }
    // An intentional NFC exemption is not silently re-enabled by a repair request.
    if (
      mode === "normalize" &&
      (authority?.normalizationDisabled ??
        context.config.lint["quality/non-nfc-prose"] === "off")
    ) {
      recheckAuthority?.();
      recheckObservations(context.observations, undefined, assertActive);
      result.refusals.push({
        code: "NFC_RULE_DISABLED",
        message:
          "quality/non-nfc-prose is off, an intentional exemption; enable it (info, warn or error) to request normalization.",
        path: null,
        line: null,
        column: null,
      });
      if (physicalWrite)
        for (const record of result.documentResults)
          if (!peers.has(record.path)) record.writeStatus = "refused";
      result.operationStatus = "refused";
      result.exitCode = 1;
      return result;
    }
    assertActive();
    const tool = resolveEngineTool();
    analysisRequested = true;
    analyzer =
      concurrency === 1
        ? createDocumentAnalyzer(context, tool, assertActive)
        : createDocumentAnalyzerPool(
            () => createDocumentAnalyzer(context, tool, assertActive),
            concurrency,
          );
    const candidates = [];
    const normalized = new Map();
    const collector = diagnosticCollector(budgets, true);
    result.diagnostics = collector.diagnostics;
    let total = 0,
      outputTotal = 0;
    // The NFC batch and the analysis formatter each produce a distinct output
    // population. Neither can borrow room from the other or the source budget.
    function admitOutput(batchBytes, bytes) {
      if (exceeds(bytes, budgets.maxDocumentBytes))
        fail("DOCUMENT_LIMIT", "Output document exceeds the size limit.");
      const next = batchBytes + bytes;
      if (exceeds(next, budgets.maxTotalDocumentBytes))
        fail("BATCH_LIMIT", "Total output document bytes exceed the limit.");
      return next;
    }
    // A single-link file may still be exposed by competing bind mounts. Check
    // handle identities across both roles before treating them as distinct inputs.
    const identities = new Set();
    const admitBytes = (bytes, observation) => {
      if (internal.cliScope)
        internal.inputs.push({
          path: observation?.member ?? document.path,
          sha256: observation?.sha256 ?? digest(document.content),
          byteLength: bytes,
        });
      if (authority && repair && observation) {
        if (identities.has(observation.identity))
          fail(
            "UNSAFE_SELECTION",
            "Multiple document paths identify the same file: " +
              observation.member,
          );
        identities.add(observation.identity);
      }
      total += bytes;
      if (exceeds(total, budgets.maxTotalDocumentBytes))
        fail(
          "BATCH_LIMIT",
          "Total document and link-dependency bytes exceed the limit.",
        );
    };
    const graph = createLinkGraph(context, {
      checkpoint: assertActive,
      admitBytes,
      reportReverseReads: Boolean(authority),
      allowHardLinks,
      admitDirectory,
    });
    const strictReadObservations = [];
    let prepared = [],
      preparedBytes = 0;
    let inputs = [],
      inputBytes = 0;
    async function flushPrepared() {
      if (!prepared.length) return;
      assertActive();
      const group = prepared;
      prepared = [];
      preparedBytes = 0;
      const verified = await analyzer.verify(
        group.map(({ formatted, elapsedMs, precheck }) => ({
          output: formatted.output,
          elapsedMs,
          precheck: formatted.prechecked ? precheck : undefined,
          literalExclusions: formatted.literalExclusions,
        })),
      );
      for (const [index, { file, item, formatted }] of group.entries()) {
        assertActive();
        if (formatted.deferredError)
          fail(formatted.deferredError.code, formatted.deferredError.message);
        const outputBytes = Buffer.byteLength(formatted.output);
        outputTotal = admitOutput(outputTotal, outputBytes);
        let prose = heldDiagnostics(
          verified.diagnostics[index],
          formatted.held,
        );
        // Verification checks the formatted bytes. Check and normalize report
        // their own input coordinates, before any earlier paragraph split.
        if (formatted.inputInfo) {
          prose = [
            ...prose.filter((d) => d.severity !== "info"),
            ...formatted.inputInfo,
          ];
        }
        const diagnostics = [
          ...formatted.diagnostics.slice(0, formatted.whitespaceCount),
          ...prose,
          ...formatted.diagnostics.slice(formatted.whitespaceCount),
        ];
        // Check reports input drift; normalize reports its candidate's remaining
        // presentation drift, which only format repairs.
        if (
          (memberMode(file) === "check" &&
            !item.bytes.equals(Buffer.from(formatted.output))) ||
          (memberMode(file) === "normalize" &&
            normalized.get(file) !== formatted.output)
        )
          diagnostics.push({
            source: "formatter",
            rule: "layout",
            line: 1,
            column: 1,
            severity: "error",
            message: "Document requires formatting.",
          });
        diagnosticBudget(diagnostics, budgets);
        for (const d of diagnostics) collector.push({ path: file, ...d });
        graph.addDocument(
          file,
          formatted.links.anchors,
          formatted.links.references,
        );
        records.get(file).analysisStatus = "completed";
        linkTargets?.add(formatted.links.targets);
        if (peers.has(file)) continue;
        if (mode === "format")
          admitTransform("maximumOutputBytes", outputBytes);
        if (mode === "format")
          candidates.push({ file, item, output: formatted.output });
        // Normalization writes its own source-edited candidate, never a printer pass.
        if (mode === "normalize")
          candidates.push({ file, item, output: normalized.get(file) });
      }
    }
    async function flushInputs() {
      if (!inputs.length) return;
      assertActive();
      const group = inputs;
      inputs = [];
      inputBytes = 0;
      const started = performance.now();
      const checks = await analyzer.precheck(
        group.map((record) => record.original),
      );
      assertActive();
      const overheadMs = Math.max(
        0,
        performance.now() - started - checks.workerMs,
      );
      const parallel =
        concurrency > 1
          ? await analyzer.prepareGroup(
              group.map(({ original, file }, index) => ({
                data: {
                  text: original,
                  file,
                  mode: memberMode(file),
                  precheck: checks.checks[index],
                },
                milliseconds:
                  budgets.documentAnalysisTimeoutMs === null
                    ? null
                    : budgets.documentAnalysisTimeoutMs -
                      overheadMs -
                      checks.elapsedMs[index],
              })),
            )
          : undefined;
      for (const [index, { file, item, original }] of group.entries()) {
        assertActive();
        const precheck = checks.checks[index];
        let elapsedMs = overheadMs + checks.elapsedMs[index];
        let formatted;
        try {
          if (parallel) {
            if (parallel[index].error) throw parallel[index].error;
            formatted = parallel[index].formatted;
            elapsedMs += parallel[index].elapsedMs;
          } else {
            const started = performance.now();
            formatted = await analyzer.prepare(
              { text: original, file, mode: memberMode(file), precheck },
              budgets.documentAnalysisTimeoutMs === null
                ? null
                : budgets.documentAnalysisTimeoutMs - elapsedMs,
            );
            elapsedMs += performance.now() - started;
          }
        } catch (error) {
          await flushPrepared();
          throw error;
        }
        // Batching work units bound retained candidate payloads; they are not
        // resource ceilings and do not change verdicts.
        const retainedBytes =
          item.bytes.length +
          Buffer.byteLength(formatted.output) +
          Buffer.byteLength(
            JSON.stringify(formatted.literalExclusions ?? null),
          );
        if (
          prepared.length >= 32 ||
          preparedBytes + retainedBytes > 4 * 1024 * 1024 ||
          formatted.deferredError
        )
          await flushPrepared();
        prepared.push({ file, item, formatted, elapsedMs, precheck });
        preparedBytes += retainedBytes;
        if (formatted.deferredError) await flushPrepared();
      }
      await flushPrepared();
    }
    const readObserver = createOperationalObserver(budgets, assertActive);
    const readMember = (file) => {
      assertActive();
      const item = document
        ? { bytes: document.content }
        : readDocument(context.root, file, budgets, {
            allowHardLinks,
            checkpoint: assertActive,
            operationalObserver: readObserver,
            maximumSourceBytes: peers.has(file)
              ? null
              : transform?.maximumSourceBytes,
            admitDirectory,
          });
      if (
        (peers.has(file) || (mode === "check" && !allowHardLinks)) &&
        item.observation
      )
        strictReadObservations.push(item.observation);
      admitBytes(item.bytes.length, item.observation);
      return { item, text: decode(item.bytes) };
    };
    let members, batch, reverse;
    if (mode === "normalize") {
      // The complete proposed batch, including dependent fragment edits, is known
      // before any member is analyzed or written.
      members = new Map(
        result.selection.files.map((file) => [file, readMember(file)]),
      );
      batch = prepareNormalizeBatch(
        context,
        [...members]
          .filter(([file]) => !peers.has(file))
          .map(([path, { text }]) => ({ path, text })),
        {
          checkpoint: assertActive,
          updateLinks: options.updateLinks === true,
          admitTransform,
          // Only a proven anchor change authorizes widening the read scope.
          listReverseInventory() {
            reverse = reverseInventory(
              context,
              options,
              admitDirectory,
              members,
              authority?.selectionOptions.gitLimits ?? gitLimits,
            );
            return reverse.files;
          },
          readTree: (path) =>
            members.has(path)
              ? parse(members.get(path).text, context.config.syntax)
              : graph.indexDependency(path),
        },
      );
      let normalizedBytes = 0;
      for (const [path, plan] of batch.plans) {
        assertActive();
        // Decoding removes one UTF-8 signature. NFC edits operate on the body
        // but must preserve every original byte outside the authorized spans.
        const member = members.get(path);
        member.prefixBytes = member.item.bytes
          .subarray(0, utf8Signature.length)
          .equals(utf8Signature)
          ? utf8Signature.length
          : 0;
        const output = member.prefixBytes
          ? "\uFEFF" + plan.output
          : plan.output;
        const bytes = Buffer.byteLength(output);
        admitTransform("maximumOutputBytes", bytes);
        normalizedBytes = admitOutput(normalizedBytes, bytes);
        normalized.set(path, output);
      }
    }
    for (const file of result.selection.files) {
      assertActive();
      let item, original;
      try {
        if (members) {
          ({ item } = members.get(file));
          original = peers.has(file)
            ? members.get(file).text
            : batch.plans.get(file).output;
        } else ({ item, text: original } = readMember(file));
      } catch (error) {
        await flushInputs();
        throw error;
      }
      if (
        inputs.length >= 32 ||
        inputBytes + item.bytes.length > 4 * 1024 * 1024
      ) {
        await flushInputs();
        readObserver.clearEvidence();
      }
      inputs.push({ file, item, original });
      inputBytes += item.bytes.length;
    }
    await flushInputs();
    await flushPrepared();
    // Quiesce every analysis worker before admitting any write.
    await closeAnalysis();
    assertActive();
    // Cross-document fragments use every proposed batch output and captured
    // dependency content, never a partially written mixture.
    graph.resolve((diagnostic) => collector.push(diagnostic));
    result.selection.readDependencies = graph.readDependencies;
    const observations = [
      ...context.observations,
      ...graph.observations,
      ...strictReadObservations,
    ];
    result.diagnostics.sort(sortDiagnostics);
    // Refuse stale success: policy and dependency inputs must still match.
    assertActive();
    recheckAuthority?.();
    const preimages = createOperationalObserver(budgets, assertActive);
    recheckObservations(observations, admitDirectory, assertActive, preimages);
    linkTargets?.recheck();
    if (repair && !document)
      for (const candidate of candidates) {
        assertActive();
        assertReplacementPreimage(
          context.root,
          candidate.item,
          "DEPENDENCY_CHANGED",
          assertActive,
          preimages,
        );
      }
    for (const candidate of candidates) {
      assertActive();
      const output = Buffer.from(candidate.output);
      records.get(candidate.file).candidate = {
        inputSha256:
          candidate.item.observation?.sha256 ?? digest(candidate.item.bytes),
        inputBytes: candidate.item.bytes.length,
        outputSha256: digest(output),
        outputBytes: output.length,
        changed: !candidate.item.bytes.equals(output),
      };
    }
    reverse?.recheck();
    if (batch) {
      for (const [path, plan] of batch.plans) {
        assertActive();
        result.proposedChanges.push(
          ...changeRecords(
            path,
            plan.text,
            plan.edits,
            "prose-nfc",
            members.get(path).prefixBytes,
          ),
        );
      }
      result.anchorChanges.push(...batch.anchorChanges);
      result.refusals.push(
        ...batch.refusals.map(({ code, message, path, line, column }) => ({
          code,
          message,
          path: path ?? null,
          line: line ?? null,
          column: column ?? null,
        })),
      );
      if (batch.anchorChanges.length)
        // A local inventory never proves the absence of external callers.
        result.backlinkCoverage = {
          inventoriedDocuments: batch.inventoriedDocuments,
          externalReferences: "unverified",
        };
    }
    assertActive();
    const blocked =
      result.refusals.length > 0 ||
      result.diagnostics.some(
        (d) =>
          (d.severity === "error" ||
            (result.strict && d.severity === "warning")) &&
          (peers.has(d.path) || !residualAllowed(mode, d)),
      );
    result.qualityStatus = result.diagnostics.length ? "findings" : "clean";
    result.qualityBasis = mode === "check" ? "input" : "candidate";
    if (blocked) {
      if (physicalWrite)
        for (const record of result.documentResults)
          if (!peers.has(record.path)) record.writeStatus = "refused";
      result.operationStatus = mode === "check" ? "completed" : "refused";
      result.exitCode = 1;
      return result;
    }
    if (dryRun) {
      // A preview is complete analysis with zero source writes, never write authority.
      result.operationStatus = "previewed";
      result.exitCode = 0;
      return result;
    }
    if (document) {
      if (repair)
        result.document.contentBase64 = Buffer.from(
          candidates[0].output,
        ).toString("base64");
    } else if (physicalWrite) {
      const changed = [];
      // A later rename still relies on clean targets, pending originals and
      // confirmed outputs whenever the proposal spans multiple documents.
      const targetObservations = new Map();
      for (const candidate of candidates) {
        assertActive();
        if (authority)
          targetObservations.set(candidate.file, candidate.item.observation);
        const record = records.get(candidate.file);
        if (candidate.item.bytes.equals(Buffer.from(candidate.output)))
          record.writeStatus = "unchanged";
        else {
          record.writeStatus = "pending";
          changed.push(candidate);
        }
      }
      // Never enter replacement while a preflight or previous publication
      // acknowledgement is outstanding. The guards below run after each wait.
      assertActive();
      if (internal.beforeWrites) await internal.beforeWrites(result);
      for (const candidate of changed) {
        if (signal) await yieldTurn();
        assertActive();
        recheckAuthority?.({ target: candidate.file });
        if (authority)
          recheckObservations(context.observations, undefined, assertActive);
        const published = await replaceDocument(
          context.root,
          candidate.item,
          candidate.output,
          {
            signal,
            checkpoint: assertActive,
            budgets,
            validateCommit: (stagedPath, operationalObserver) => {
              recheckAuthority?.({ target: candidate.file, stagedPath });
              reverse?.recheck(stagedPath);
              linkTargets?.recheck(stagedPath);
              // The replacement owner checks the current destination last.
              targetObservations.delete(candidate.file);
              recheckObservations(
                targetObservations.values(),
                admitDirectory,
                assertActive,
                operationalObserver,
              );
              recheckObservations(
                observations,
                admitDirectory,
                assertActive,
                operationalObserver,
              );
            },
            onUncertain() {
              if (internal.cliScope) internal.uncertainPath = candidate.file;
            },
            onPublished() {
              // Preserve the receipt even if observing or closing the file fails.
              records.get(candidate.file).writeStatus = "written";
              result.writtenPaths.push(candidate.file);
            },
          },
        );
        if (authority) {
          const { outputSha256, outputBytes } = records.get(
            candidate.file,
          ).candidate;
          targetObservations.set(candidate.file, {
            ...candidate.item.observation,
            ...published,
            sha256: outputSha256,
            size: outputBytes,
          });
        }
        if (internal.afterWrite) await internal.afterWrite(candidate.file);
      }
      result.qualityBasis = "applied";
    }
    assertActive();
    result.operationStatus = "completed";
    result.exitCode = 0;
  } catch (error) {
    result.errors.push(reportedError(error));
    if (internal.cliScope) {
      const selected = new Set(result.selection.files);
      result.selection.readDependencies = internal.inputs
        .map(({ path }) => path)
        .filter((path) => !selected.has(path));
    }
  } finally {
    signal?.removeEventListener("abort", abortAnalysis);
    try {
      await closeAnalysis();
    } catch (error) {
      result.exitCode = 2;
      result.errors.push(reportedError(error));
    }
  }
  if (result.exitCode === 2 || result.errors.length) {
    result.exitCode = 2;
    result.operationStatus = "failed";
    result.qualityStatus = analysisRequested ? "incomplete" : "not-checked";
    result.qualityBasis = null;
    for (const record of result.documentResults) {
      if (analysisRequested && record.analysisStatus === "not-requested")
        record.analysisStatus = "incomplete";
      if (
        physicalWrite &&
        !peers.has(record.path) &&
        record.writeStatus === "not-requested"
      )
        record.writeStatus = "refused";
    }
  }
  return result;
}
