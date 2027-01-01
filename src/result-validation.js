// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { defaultConfigurationPath } from "./configuration.js";
import { types } from "node:util";
import { isCanonicalRelativePath } from "./canonical-path.js";
import { compileSchema } from "./schema-validation.js";
import { fail, metadata, digest, residualAllowed } from "./contracts.js";
import { engineIdentity } from "./engine-identity.js";
import { installedToolVersions } from "./tool-versions.js";

const schema = JSON.parse(
  readFileSync(
    new URL("../schemas/result.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = compileSchema(schema, { retainErrors: false });
const invalid = (message) => fail("INVALID_RESULT", message);

const isEnumerable = (value, key) =>
  Object.prototype.propertyIsEnumerable.call(value, key);

const constructorSource = (constructor) =>
  Function.prototype.toString.call(constructor);
const objectConstructorSource = constructorSource(Object);
const arrayConstructorSource = constructorSource(Array);

const exoticObjectChecks = [
  types.isDate,
  types.isRegExp,
  types.isNativeError,
  types.isBoxedPrimitive,
  types.isMap,
  types.isSet,
  types.isWeakMap,
  types.isWeakSet,
  types.isPromise,
  types.isAnyArrayBuffer,
  types.isArrayBufferView,
  types.isArgumentsObject,
  types.isGeneratorObject,
  types.isMapIterator,
  types.isSetIterator,
  types.isModuleNamespaceObject,
  types.isExternal,
  types.isCryptoKey,
  types.isKeyObject,
];

/** Match the object's own realm's built-in prototype, excluding subclasses and proxies. */
function nativePrototypeOf(value, localPrototype, expectedSource) {
  if (types.isProxy(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype === localPrototype) return prototype;
  if (prototype === null || types.isProxy(prototype)) return null;
  if (
    localPrototype === Object.prototype &&
    Object.getPrototypeOf(prototype) !== null
  )
    return null;
  if (localPrototype === Array.prototype && !Array.isArray(prototype))
    return null;
  const constructor = Object.getOwnPropertyDescriptor(
    prototype,
    "constructor",
  )?.value;
  return typeof constructor === "function" &&
    !types.isProxy(constructor) &&
    Object.getOwnPropertyDescriptor(constructor, "prototype")?.value ===
      prototype &&
    constructorSource(constructor) === expectedSource
    ? prototype
    : null;
}

function isOrdinaryRecord(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Array.isArray(value) ||
    exoticObjectChecks.some((check) => check(value))
  )
    return false;
  const prototype = nativePrototypeOf(
    value,
    Object.prototype,
    objectConstructorSource,
  );
  if (prototype === null) return false;
  if (
    Object.getOwnPropertyDescriptor(value, Symbol.toStringTag) !== undefined ||
    Object.getOwnPropertyDescriptor(prototype, Symbol.toStringTag) !== undefined
  )
    return false;
  return Object.prototype.toString.call(value) === "[object Object]";
}

/** Call after checking that every array index is present. */
function hasExtraArrayMembers(values) {
  const keys = Reflect.ownKeys(values);
  if (keys.length === values.length + 1) return false;
  return keys.some((key) => {
    if (!isEnumerable(values, key)) return false;
    if (typeof key !== "string") return true;
    const index = Number(key);
    return (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= values.length ||
      String(index) !== key
    );
  });
}

function isOrdinaryArray(values) {
  if (
    types.isProxy(values) ||
    !Array.isArray(values) ||
    nativePrototypeOf(values, Array.prototype, arrayConstructorSource) === null
  )
    return false;
  for (let index = 0; index < values.length; index++)
    if (!Object.hasOwn(values, index)) return false;
  return !hasExtraArrayMembers(values);
}

/** Compare ordered JSON arrays using the same rules in each realm. */
function sameOrderedItems(actual, expected) {
  if (
    types.isProxy(actual) ||
    types.isProxy(expected) ||
    !Array.isArray(actual) ||
    !Array.isArray(expected) ||
    actual.length !== expected.length ||
    !isOrdinaryArray(actual) ||
    !isOrdinaryArray(expected)
  )
    return false;
  for (let index = 0; index < expected.length; index++)
    if (actual[index] !== expected[index]) return false;
  return true;
}

/** Compare only the schema-admitted shape of the small installed engine identity. */
function matchesInstalledIdentity(actual, installed) {
  if (Array.isArray(installed)) return sameOrderedItems(actual, installed);
  if (installed === null || typeof installed !== "object")
    return actual === installed;
  if (!isOrdinaryRecord(actual)) return false;
  const keys = Object.keys(installed);
  return (
    Reflect.ownKeys(actual).filter((key) => isEnumerable(actual, key))
      .length === keys.length &&
    keys.every(
      (key) =>
        isEnumerable(actual, key) &&
        matchesInstalledIdentity(actual[key], installed[key]),
    )
  );
}

/** Repairs may leave only their declared residual condition unblocked: format the
 * ordinary NFC finding, normalize the presentation drift that format repairs.
 */
function blocking(report, diagnostic) {
  if (residualAllowed(report.operation, diagnostic)) return false;
  return (
    diagnostic.severity === "error" ||
    (report.strict && diagnostic.severity === "warning")
  );
}

/** Validate a report by JSON value across realms, optionally binding a request.
 * Returns the original validated report; validation is not a snapshot or attestation.
 */
export function validateQualityResult(report, expected = {}) {
  return validateReport(report, expected, new Set());
}

function validPolicy(policy, path, observed, allowAbsence) {
  const { configurationOrigin: origin, configurationBytesSha256: sha } = policy;
  return (
    origin &&
    Object.keys(origin).length === 3 &&
    origin.path === path &&
    origin.source === null &&
    observed?.member === path &&
    observed.role === "configuration" &&
    (origin.kind === "file"
      ? observed.kind === "file" &&
        observed.sha256 === sha &&
        typeof sha === "string" &&
        /^[a-f0-9]{64}$/u.test(sha)
      : allowAbsence &&
        observed.kind === "absent" &&
        origin.kind === "default-absent" &&
        sha === null)
  );
}

/** Private raw results have package defaults but no observed configuration file.
 * An anonymous buffer has a null identity, never an invented path. */
let rawValidator;
export function validateRawResult(report, expected = {}) {
  if (!rawValidator) {
    const rawSchema = structuredClone(schema);
    rawSchema.then.properties.configurationOrigin = { type: "null" };
    const fields = rawSchema.properties;
    const identity = { type: ["string", "null"] };
    fields.document.anyOf[1].properties.path = identity;
    fields.selection.properties.files = {
      type: "array",
      uniqueItems: true,
      items: identity,
    };
    for (const field of [
      "diagnostics",
      "documentResults",
      "proposedChanges",
      "anchorChanges",
    ])
      fields[field].items.properties.path = identity;
    rawValidator = compileSchema(rawSchema, { retainErrors: false });
  }
  if (
    (!report.document && report.operationStatus !== "failed") ||
    (report.document && report.document.decision !== "selected") ||
    report.configurationOrigin !== null ||
    report.configurationBytesSha256 !== null ||
    report.selection.readDependencies.length
  )
    invalid("Unexpected raw filesystem evidence.");
  return validateReport(report, expected, new Set(), rawValidator);
}

/** Private CLI frame. Only full assessments can include check-only peers.
 * The SDK entry point never accepts caller-supplied exceptions.
 */
export function validateCliOutcome(
  frame,
  request,
  exitCode = frame?.result?.exitCode,
  observations,
  preflight = false,
) {
  const named = new Set(request.files);
  if (
    !frame ||
    Object.keys(frame).length !== (preflight ? 6 : 5) ||
    typeof frame.selectionComplete !== "boolean" ||
    (!frame.selectionComplete &&
      (exitCode !== 2 ||
        frame.inputs?.length ||
        frame.result?.writtenPaths?.length)) ||
    !Array.isArray(frame.inputs) ||
    (preflight &&
      (!named.size ||
        !["format", "normalize"].includes(request.mode) ||
        !Array.isArray(frame.outsideDiscovery) ||
        new Set(frame.outsideDiscovery).size !==
          frame.outsideDiscovery.length ||
        frame.outsideDiscovery.some((path) => !named.has(path)))) ||
    !Object.hasOwn(frame, "rootPolicy") ||
    !Object.hasOwn(frame, "result") ||
    !Array.isArray(frame.peers)
  )
    invalid("Invalid CLI outcome.");
  const { result, peers, rootPolicy } = frame;
  const paths = new Set();
  for (const peer of peers) {
    if (
      !peer ||
      Object.keys(peer).length !== 2 ||
      typeof peer.path !== "string" ||
      (!["git-ignored", "policy-protected"].includes(peer.reason) &&
        !(preflight && peer.reason === "preflight")) ||
      paths.has(peer.path) ||
      (request.files !== undefined && (!preflight || named.has(peer.path))) ||
      !["format", "normalize"].includes(request.mode)
    )
      invalid("Invalid check-only peer.");
    paths.add(peer.path);
  }
  validateReport(
    result,
    {
      operation: request.mode,
      exitCode,
      ...(!request.document || result.document !== null || exitCode !== 2
        ? { documentPath: request.document?.path ?? null }
        : {}),
      ...(request.document ? { requestId: null } : {}),
      selectionMode:
        (!request.document && request.files === undefined) || preflight
          ? "full"
          : "explicit",
      dryRun: request.dryRun === true,
      updateLinks: request.updateLinks === true,
    },
    paths,
  );
  const selected = new Set(result.selection.files);
  const dependencies = result.selection.readDependencies;
  const inputs = new Map();
  const allowed = new Set([...selected, ...dependencies]);
  for (const input of frame.inputs) {
    if (
      !input ||
      Object.keys(input).length !== 3 ||
      !allowed.has(input.path) ||
      !isCanonicalRelativePath(input.path) ||
      inputs.has(input.path) ||
      typeof input.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(input.sha256) ||
      !Number.isSafeInteger(input.byteLength) ||
      input.byteLength < 0
    )
      invalid("Invalid CLI source observation.");
    inputs.set(input.path, input);
  }
  if (
    dependencies.some((path) => !inputs.has(path)) ||
    (request.mode === "inspect" && inputs.size)
  )
    invalid("CLI dependency observations disagree.");
  for (const { path, candidate, analysisStatus } of result.documentResults) {
    const observed = inputs.get(path);
    if (
      (analysisStatus === "completed" && !observed) ||
      (candidate &&
        (candidate.inputSha256 !== observed?.sha256 ||
          candidate.inputBytes !== observed.byteLength))
    )
      invalid("CLI original differs from its assessment.");
  }
  if (request.document && inputs.has(request.document.path)) {
    const bytes = Buffer.from(request.document.contentBase64, "base64");
    const observed = inputs.get(request.document.path);
    if (
      observed.byteLength !== bytes.length ||
      observed.sha256 !== digest(bytes)
    )
      invalid("CLI original differs from supplied bytes.");
  }
  if (
    dependencies.some((path) => selected.has(path)) ||
    new Set(dependencies).size !== dependencies.length ||
    result.anchorChanges.some(
      (change) => paths.has(change.path) || !selected.has(change.path),
    )
  )
    invalid("CLI assessment roles conflict.");
  // Compare to admission, never to files reopened after a partial repair.
  const beforeEffects =
    result.exitCode === 2 && result.writtenPaths.length === 0;
  if (result.configurationOrigin !== null || !beforeEffects) {
    const root = request.root ?? process.cwd();
    const path =
      request.config === undefined
        ? defaultConfigurationPath
        : relative(root, resolve(root, request.config)).split(sep).join("/");
    if (
      !validPolicy(
        result,
        path,
        observations?.[0],
        request.config === undefined,
      )
    )
      invalid("Invalid CLI policy identity.");
  }
  if (rootPolicy !== null || (request.config !== undefined && !beforeEffects)) {
    if (
      request.config === undefined ||
      !rootPolicy ||
      Object.keys(rootPolicy).length !== 2 ||
      !validPolicy(
        rootPolicy,
        defaultConfigurationPath,
        observations?.[1],
        true,
      ) ||
      (result.configurationOrigin?.path === defaultConfigurationPath &&
        rootPolicy.configurationBytesSha256 !== result.configurationBytesSha256)
    )
      invalid("Invalid composed CLI policy identity.");
  }
  if (
    result.strict !== (request.strict ?? false) ||
    (request.document
      ? peers.length ||
        (!beforeEffects && result.document?.decision !== "selected")
      : result.document !== null) ||
    (request.mode === "inspect" &&
      result.exitCode === 0 &&
      result.root !== resolve(request.root ?? process.cwd())) ||
    (request.files &&
      (!beforeEffects || result.documentResults.length > 0) &&
      !sameOrderedItems(
        result.selection.files.filter((path) => !paths.has(path)).sort(),
        [...request.files].sort(),
      ))
  )
    invalid("CLI outcome differs from the admitted request.");
  return frame;
}
function validateReport(report, expected, peers, validateSchema = validate) {
  if (!validateSchema(report))
    invalid("Quality result does not match the installed schema.");
  if (
    !matchesInstalledIdentity(report.tools, installedToolVersions()) ||
    report.package.name !== metadata.name ||
    report.package.version !== metadata.version ||
    !matchesInstalledIdentity(report.engine, engineIdentity)
  )
    fail(
      "RESULT_IDENTITY",
      "Quality result package or Markdown engine identity differs from the installed package.",
    );
  // A request that failed before admission has no document to bind; its caller
  // needs the real error. Every other report must prove its request identity.
  const unadmitted =
    report.document === null && report.operationStatus === "failed";
  for (const [key, actual] of Object.entries({
    operation: report.operation,
    exitCode: report.exitCode,
    configurationBytesSha256: report.configurationBytesSha256,
    effectiveConfigurationSha256: report.effectiveConfigurationSha256,
    selectionMode: report.selection.mode,
    documentPath: report.document?.path ?? null,
    ...(unadmitted ? {} : { requestId: report.document?.requestId ?? null }),
    dryRun: report.dryRun,
    updateLinks: report.updateLinks,
  }))
    if (Object.hasOwn(expected, key) && expected[key] !== actual)
      fail(
        "RESULT_IDENTITY",
        "Quality result does not match the requested " + key + ".",
      );
  const { selection, documentResults } = report;
  if (
    !isOrdinaryArray(selection.files) ||
    !isOrdinaryArray(documentResults) ||
    !isOrdinaryArray(report.writtenPaths)
  )
    invalid("Result path and document collections must be ordinary arrays.");
  // Scope is reused across diagnostics, omissions and per-document records;
  // indexing once avoids rescanning the whole selection for each item.
  const selectedPaths = new Set(selection.files);
  for (const path of peers)
    if (!selectedPaths.has(path)) invalid("Unselected check-only peer.");
  const repair = ["format", "normalize"].includes(report.operation);
  if (
    (!repair && report.dryRun) ||
    (report.operation !== "normalize" && report.updateLinks)
  )
    invalid("Repair controls do not belong to this operation.");
  if (report.document !== null) {
    const selected = report.document.decision === "selected";
    if (
      selection.mode !== "explicit" ||
      selection.reconciliationDecisions.length ||
      !sameOrderedItems(
        selection.files,
        selected ? [report.document.path] : [],
      ) ||
      (!selected &&
        !selection.omissions.some(
          (item) =>
            item.path === report.document.path &&
            item.reason === report.document.decision,
        )) ||
      report.writtenPaths.length
    )
      invalid("Logical identity and selection disagree.");
  }
  for (const record of documentResults) {
    if (peers.has(record.path)) {
      if (record.candidate !== null || record.writeStatus !== "not-requested")
        invalid("Check-only peer carries repair effects.");
      continue;
    }
    const candidate = record.candidate;
    if (candidate === null) {
      if (repair && ["completed", "previewed"].includes(report.operationStatus))
        invalid("Completed repair lacks a verified candidate.");
      continue;
    }
    if (
      !repair ||
      record.analysisStatus !== "completed" ||
      candidate.changed !==
        (candidate.inputSha256 !== candidate.outputSha256) ||
      (!candidate.changed && candidate.inputBytes !== candidate.outputBytes) ||
      (record.writeStatus === "written" && !candidate.changed) ||
      (record.writeStatus === "unchanged" && candidate.changed)
    )
      invalid("Candidate identity contradicts analysis or write effects.");
    if (
      report.document &&
      ["completed", "previewed", "refused"].includes(report.operationStatus)
    ) {
      const bytes = Buffer.from(report.document.contentBase64, "base64");
      const side =
        report.dryRun || report.operationStatus === "refused"
          ? "input"
          : "output";
      if (
        candidate[side + "Sha256"] !== digest(bytes) ||
        candidate[side + "Bytes"] !== bytes.length
      )
        invalid("Logical content disagrees with its candidate identity.");
    }
  }
  if (
    selectedPaths.size !== selection.files.length ||
    new Set(selection.reconciliationDecisions.map((d) => d.path)).size !==
      selection.reconciliationDecisions.length
  )
    invalid("Selection contains duplicate identities.");
  if (report.diagnostics.some((d) => !selectedPaths.has(d.path)))
    invalid("Diagnostic does not belong to the selected scope.");
  if (selection.omissions.some((item) => selectedPaths.has(item.path)))
    invalid("A selected path is also reported omitted.");
  for (const decision of selection.reconciliationDecisions)
    if ((decision.decision === "selected") !== selectedPaths.has(decision.path))
      invalid("Tracked path decision differs from actual selection.");
  const documentPaths = Array.from(documentResults, (record) => record.path);
  if (
    report.operationStatus !== "failed" &&
    !sameOrderedItems(documentPaths, selection.files)
  )
    invalid("Document results must describe every selected path in order.");
  if (
    new Set(documentPaths).size !== documentResults.length ||
    documentResults.some((record) => !selectedPaths.has(record.path))
  )
    invalid("Document results contain duplicate or unselected identities.");
  // writtenPaths is a projection of confirmed writes, never a second source of truth.
  const confirmedWrites = [];
  for (const record of documentResults)
    if (record.writeStatus === "written") confirmedWrites.push(record.path);
  if (!sameOrderedItems(report.writtenPaths, confirmedWrites))
    invalid("Written paths disagree with confirmed document writes.");
  const physical =
    ["format", "normalize"].includes(report.operation) &&
    !report.document &&
    !report.dryRun;
  if (
    !physical &&
    documentResults.some((record) => record.writeStatus !== "not-requested")
  )
    invalid(
      "A read-only, preview or logical operation reported write effects.",
    );
  if (report.exitCode === 2) {
    if (
      report.operationStatus !== "failed" ||
      !report.errors.length ||
      !["incomplete", "not-checked"].includes(report.qualityStatus) ||
      report.qualityBasis !== null
    )
      invalid("Operational failure lacks consistent failure evidence.");
    if (
      physical &&
      documentResults.some(
        (record) =>
          !peers.has(record.path) && record.writeStatus === "not-requested",
      )
    )
      invalid("A failed physical repair has unaccounted write state.");
    return report;
  }
  if (report.errors.length || report.operationStatus === "failed")
    invalid("Completed result carries operational failure evidence.");
  if (report.operation === "inspect") {
    if (
      report.operationStatus !== "completed" ||
      report.qualityStatus !== "not-checked" ||
      report.qualityBasis !== null ||
      report.exitCode !== 0 ||
      report.diagnostics.length ||
      documentResults.some(
        (record) => record.analysisStatus !== "not-requested",
      )
    )
      invalid("Inspection cannot claim a content verdict.");
    return report;
  }
  if (report.operation === "unknown")
    invalid("An unknown operation cannot complete.");
  const normalize = report.operation === "normalize";
  if (
    !normalize &&
    (report.refusals.length ||
      report.proposedChanges.length ||
      report.anchorChanges.length)
  )
    invalid("Only normalization reports refusals, proposed edits or anchors.");
  if ((report.backlinkCoverage !== null) !== report.anchorChanges.length > 0)
    invalid("Backlink coverage must accompany exactly the anchor changes.");
  if (
    report.proposedChanges.some(
      (change) =>
        peers.has(change.path) ||
        !selectedPaths.has(change.path) ||
        change.sourceByteEndExclusive - change.sourceByteStart !==
          change.beforeByteLength,
    )
  )
    invalid("A proposed edit has an inconsistent span or path.");
  // An early known policy refusal precedes content analysis.
  if (report.qualityStatus === "not-checked") {
    if (
      !normalize ||
      report.operationStatus !== "refused" ||
      report.exitCode !== 1 ||
      !report.refusals.length ||
      report.diagnostics.length ||
      report.qualityBasis !== null ||
      documentResults.some(
        (record) => record.analysisStatus !== "not-requested",
      ) ||
      (physical &&
        documentResults.some(
          (record) =>
            !peers.has(record.path) && record.writeStatus !== "refused",
        ))
    )
      invalid("An unanalyzed result must be a complete early policy refusal.");
    return report;
  }
  if (
    report.qualityStatus !== (report.diagnostics.length ? "findings" : "clean")
  )
    invalid("Quality status disagrees with the complete diagnostics.");
  if (documentResults.some((record) => record.analysisStatus !== "completed"))
    invalid("A completed verdict requires completed document analysis.");
  const blocked =
    report.refusals.length > 0 ||
    report.diagnostics.some((d) =>
      blocking(
        peers.has(d.path)
          ? { operation: "check", strict: report.strict }
          : report,
        d,
      ),
    );
  if (report.exitCode !== (blocked ? 1 : 0))
    invalid("Exit code and blocking diagnostics disagree.");
  const basis =
    report.operation === "check"
      ? "input"
      : physical && report.exitCode === 0
        ? "applied"
        : "candidate";
  if (report.qualityBasis !== basis)
    invalid("Quality basis disagrees with the operation and its effects.");
  if (report.operation === "check") {
    if (report.operationStatus !== "completed")
      invalid("A complete check reports completed operation status.");
    return report;
  }
  const status = report.dryRun
    ? "previewed"
    : blocked
      ? "refused"
      : "completed";
  if (report.dryRun && blocked) {
    if (report.operationStatus !== "refused")
      invalid("A blocked preview reports refusal.");
  } else if (report.operationStatus !== status)
    invalid("Repair operation status disagrees with its blockers.");
  if (physical) {
    const allowed = blocked ? ["refused"] : ["unchanged", "written"];
    if (
      documentResults.some(
        (record) =>
          !peers.has(record.path) && !allowed.includes(record.writeStatus),
      )
    )
      invalid("Physical repair write states disagree with admission.");
  }
  return report;
}

/** Quality gates admit only a complete check of the intended input; a successful
 * repair, preview or inspection receipt is never substitute check evidence.
 */
export function admitCheckEvidence(report, expected = {}) {
  validateQualityResult(report, expected);
  if (
    report.operation !== "check" ||
    report.document !== null ||
    report.dryRun ||
    report.updateLinks ||
    report.operationStatus !== "completed" ||
    report.qualityBasis !== "input" ||
    report.exitCode === 2 ||
    report.writtenPaths.length
  )
    fail(
      "INVALID_RESULT",
      "Quality acceptance requires a complete read-only check result.",
    );
  if (
    Object.hasOwn(expected, "files") &&
    !sameOrderedItems(report.selection.files, expected.files)
  )
    invalid("Check evidence differs from the intended physical selection.");
  return report;
}
