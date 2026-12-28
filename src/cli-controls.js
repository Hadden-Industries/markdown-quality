// SPDX-License-Identifier: AGPL-3.0-only
// Only pure inventories are available before operational metadata is loaded.
import { randomUUID } from "node:crypto";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";
import { defaultExecutionLimits } from "./execution-defaults.js";

/** JSON Quality v2.0.0 cli-failure.js uses UUIDs for uncorrelated failures.
 * Markdown also bounds generated identities, including the refusal itself. */
export function generatedRequestId(maximum) {
  const id = randomUUID();
  return maximum === null || maximum >= id.length
    ? id
    : id.replaceAll("-", "").slice(0, maximum);
}

const names = {
  maxDocumentBytes: "maxSourceBytes",
  maxTotalDocumentBytes: "maxTotalSourceBytes",
  maxConfigurationBytes: "maxPolicyBytes",
  maxTotalDiagnostics: "maxDiagnostics",
  maxOutputBytes: "maxToolOutputBytes",
  executionTimeoutMs: "maxCheckTimeMs",
  maxGitInventoryOutputBytes: "maxGitOutputBytes",
  maxGitTreeOutputBytes: "maxGitOutputBytes",
  gitTimeoutMs: "maxGitTimeMs",
};
const transformFields = [
  "maximumSourceBytes",
  "maximumOutputBytes",
  "maximumNormalizationChanges",
  "maximumWritePaths",
];
const groups = ["capacity-limits", "runtime-controls"];
export const groupFlags = groups.flatMap((group) => [group, "no-" + group]);

// Exclude unrelated comparison and evidence readers. Mandatory observation and
// staging bounds belong to the trusted qualification profile alone.
export function inventory(qualification) {
  const executionKeys = Object.keys(defaultExecutionLimits).filter(
    (key) =>
      ![
        "maxEvidenceInputBytes",
        "maxUnboundEvidenceSamples",
        "maxComparisonInputBytes",
        ...(qualification
          ? []
          : ["maxRuntimeProbeOutputBytes", "runtimeProbeTimeoutMs"]),
      ].includes(key),
  );
  return [
    ...Object.keys(defaultAnalyzerLimits),
    ...executionKeys,
    qualification ? "maxGitTreeOutputBytes" : "maxGitInventoryOutputBytes",
    "maxRequestIdCodePoints",
  ].map((key) => {
    const name = names[key] ?? key;
    const aggregate = qualification && name === "maxCheckTimeMs";
    return {
      key: aggregate ? name : key,
      name,
      flag: name
        .replace(/MiB/gu, "Mib")
        .replace(/[A-Z]/gu, (c) => "-" + c.toLowerCase()),
      scope:
        aggregate || key === "maxRequestIdCodePoints"
          ? "admission"
          : Object.hasOwn(defaultAnalyzerLimits, key)
            ? "analyzerLimits"
            : "executionLimits",
      group: /TimeoutMs$|MiB$|^maxMemo/u.test(key)
        ? "runtime-controls"
        : "capacity-limits",
    };
  });
}
export function scalarFlags(qualification) {
  return inventory(qualification).map((item) => item.flag);
}
/** Only an admitted trusted profile may lift the bootstrap default. */
export function applyQualificationMode({ admission, controlOrigins }, mode) {
  if (
    mode === "unlimited" &&
    !Object.hasOwn(controlOrigins, "maxCheckTimeMs")
  ) {
    admission.maxCheckTimeMs = null;
    controlOrigins.maxCheckTimeMs = "unlimited:execution-profile";
  }
}
export function controlHelp(qualification, transforms = false) {
  return (
    groupFlags.map((flag) => "--" + flag).join(", ") +
    ". Positive decimal N or null: " +
    scalarFlags(qualification)
      .map((flag) => "--" + flag)
      .join(", ") +
    ". MARKDOWN_QUALITY_CAPACITY_LIMITS and MARKDOWN_QUALITY_RUNTIME_CONTROLS accept JSON booleans or objects. Flags take precedence." +
    (!transforms
      ? ""
      : " Transform only: --transform-controls JSON replaces MARKDOWN_QUALITY_TRANSFORM_CONTROLS (" +
        transformFields.join(", ") +
        "). Omitted byte and target bounds follow document and selection limits. The default is 4096 NFC changes. Null disables an individual transform ceiling. Independent source, total and selection limits still apply.")
  );
}
const valid = (value) =>
  value === null || (Number.isSafeInteger(value) && value > 0);
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Validate independent controls even after a fault. Failure delivery must see
 * valid sibling ceilings before the first admission error is reported. */
export function readControls(
  { values, tokens },
  command,
  qualification,
  delivery,
  bad,
) {
  const invocation = {
    origin: "invocation",
    analyzerLimits: {},
    executionLimits: {},
  };
  const entries = inventory(qualification);
  // Command-only constraints do not enter SDK or worker options.
  const admission = {
    maxRequestIdCodePoints: 1024,
    ...(qualification
      ? { maxCheckTimeMs: defaultExecutionLimits.executionTimeoutMs }
      : {}),
  };
  const layers = { ...invocation, admission };
  let error;
  function invalid(message) {
    error ??= message;
  }
  function parse(text, label) {
    try {
      return JSON.parse(text);
    } catch {
      invalid(label + " requires JSON.");
    }
  }
  const controlOrigins = {};
  function assign(item, value, origin = "invocation") {
    controlOrigins[item.name] = origin;
    layers[item.scope][item.key] = value;
    if (qualification && item.name === "maxGitOutputBytes")
      invocation.executionLimits.maxGitInventoryOutputBytes = value;
  }
  for (const group of groups) {
    const fields = entries.filter((item) => item.group === group);
    const env = "MARKDOWN_QUALITY_" + group.replaceAll("-", "_").toUpperCase();
    const ambient =
      process.env[env] === undefined ? true : parse(process.env[env], env);
    if (typeof ambient !== "boolean" && !object(ambient))
      invalid(env + " requires a boolean or control object.");
    if (object(ambient))
      for (const [name, value] of Object.entries(ambient)) {
        const item = fields.find((field) => field.name === name);
        if (!item || !valid(value)) invalid("Invalid " + env + " field.");
        else assign(item, value, "environment");
      }
    // Never let a malformed or repeated group replace an admitted failure budget.
    const switches = tokens.filter(
      (token) =>
        token.kind === "option" &&
        (token.name === group || token.name === "no-" + group),
    );
    const usable = switches.length === 1 && switches[0].value === undefined;
    if (switches.length && !usable)
      invalid("Choose one --" + group + " setting.");
    const on = usable && values[group] === true,
      off = usable && values["no-" + group] === true;
    if (off || (!on && ambient === false)) {
      for (const field of fields)
        assign(field, null, off ? "invocation" : "environment");
      // The group also disables the checker. A later scalar restores only
      // the qualifier's aggregate command deadline.
      if (qualification && group === "runtime-controls")
        invocation.executionLimits.executionTimeoutMs = null;
    }
  }
  const scalars = new Map();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const field = entries.find((item) => item.flag === token.name);
    if (!field) continue;
    const raw = scalars.get(field) ?? [];
    raw.push(token.value);
    scalars.set(field, raw);
  }
  for (const [field, raw] of scalars) {
    if (raw.length > 1) invalid("Repeated --" + field.flag + ".");
    for (const text of raw) {
      const value = text === "null" ? null : Number(text);
      if (value !== null && (!/^[1-9][0-9]*$/u.test(text) || !valid(value))) {
        invalid(
          "--" + field.flag + " requires a positive safe integer or null.",
        );
        continue;
      }
      // A repeated flag cannot grant a larger error budget. Keep every
      // independently valid restriction regardless of token order.
      const current = layers[field.scope][field.key];
      if (raw.length === 1 || (value !== null && value < (current ?? Infinity)))
        assign(field, value);
    }
  }
  delivery.onControls?.(invocation);
  {
    // Recover a single genuine token even on a later syntax error. Never echo
    // a consumed flag, duplicate ID or a value exceeding an admitted ceiling.
    const ids = tokens.filter(
      (token) => token.kind === "option" && token.name === "request-id",
    );
    const id = ids.length === 1 ? ids[0] : undefined;
    const value =
      id?.value?.trim() &&
      id.value.isWellFormed() &&
      (id.inlineValue || !id.value.startsWith("-") || id.value === "-")
        ? id.value
        : undefined;
    const maximum = admission.maxRequestIdCodePoints;
    const oversized =
      value && maximum !== null && Array.from(value).length > maximum;
    delivery.onRequestId?.(
      !value || oversized ? generatedRequestId(maximum) : value,
    );
    if (oversized)
      bad("Request identity exceeds --max-request-id-code-points.");
  }
  const requestLimit = Object.hasOwn(
    invocation.executionLimits,
    "maxRequestBytes",
  )
    ? invocation.executionLimits.maxRequestBytes
    : defaultExecutionLimits.maxRequestBytes;
  function admitJson(text) {
    if (
      typeof text === "string" &&
      requestLimit !== null &&
      Buffer.byteLength(text) > requestLimit
    )
      bad("Structured input exceeds maxRequestBytes.");
  }
  admitJson(values.contract);
  let transformControls;
  if (!qualification && ["format", "normalize"].includes(command)) {
    const text = Object.hasOwn(values, "transform-controls")
      ? values["transform-controls"]
      : process.env.MARKDOWN_QUALITY_TRANSFORM_CONTROLS;
    admitJson(text);
    const overrides =
      text === undefined ? {} : parse(text, "Transform controls");
    if (!object(overrides)) invalid("Transform controls require an object.");
    else
      for (const [key, value] of Object.entries(overrides))
        if (!transformFields.includes(key) || !valid(value))
          invalid("Invalid transform control.");
    for (const key of Object.keys(overrides ?? {}))
      controlOrigins[key] = Object.hasOwn(values, "transform-controls")
        ? "invocation"
        : "environment";
    transformControls = { maximumNormalizationChanges: 4096, ...overrides };
  } else if (Object.hasOwn(values, "transform-controls"))
    invalid("--transform-controls requires format or normalize.");
  if (error) bad(error);
  return { invocation, transformControls, controlOrigins, admission };
}
