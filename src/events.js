// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { compileSchema } from "./schema-validation.js";
import { eventState, requireEvent } from "./event-state.js";
import { isCanonicalRelativePath } from "./canonical-path.js";
import { inventory } from "./cli-controls.js";
import { failureFacts } from "./event-contract.js";

const schema = JSON.parse(
  readFileSync(
    new URL("../schemas/event.schema.json", import.meta.url),
    "utf8",
  ),
);
// Compile the closed alternatives once. Dispatch by type avoids testing every
// unrelated record shape for each diagnostic in a large report.
const validators = new Map();
const shared = { ...schema.definitions };
for (const { $ref } of schema.anyOf) delete shared[$ref.split("/").at(-1)];
for (const { $ref } of schema.anyOf) {
  const shape = schema.definitions[$ref.split("/").at(-1)];
  const validate = compileSchema(
    { $schema: schema.$schema, definitions: shared, ...shape },
    { retainErrors: false },
  );
  for (const type of shape.properties.type.enum) {
    if (!validators.has(type)) validators.set(type, []);
    validators.get(type).push(validate);
  }
}

/** Validate one JSON record. This alone cannot establish command completion. */
export function validateMarkdownEvent(event) {
  requireEvent(
    validators.get(event?.type)?.some((validate) => validate(event)) &&
      event.requestId.isWellFormed(),
  );
  return event;
}
function validateOpening(open) {
  const expected = new Set(inventory(false).map((item) => item.name));
  if (open.operationScope?.selectionBasis)
    for (const key of [
      "maximumSourceBytes",
      "maximumOutputBytes",
      "maximumNormalizationChanges",
      "maximumWritePaths",
    ])
      expected.add(key);
  for (const item of open.limits) {
    if (item.name === "maxRequestIdCodePoints" && item.value !== null)
      requireEvent(Array.from(open.requestId).length <= Number(item.value));
    requireEvent(
      expected.delete(item.name) &&
        item.value !== "0" &&
        Number.isSafeInteger(Number(item.value)),
    );
  }
  requireEvent(!expected.size);
  const policy = ({
    configurationOrigin: origin,
    configurationBytesSha256: sha,
  }) =>
    origin &&
    isCanonicalRelativePath(origin.path) &&
    (origin.kind === "file") === (sha !== null);
  requireEvent(
    (["intrinsic", "profile"].includes(open.policyOrigin)
      ? open.configurationOrigin === null &&
        open.configurationBytesSha256 === null
      : policy(open)) &&
      (open.policyOrigin === "override"
        ? open.rootPolicy && policy(open.rootPolicy)
        : open.rootPolicy === null) &&
      (open.profile.path === null ||
        isCanonicalRelativePath(open.profile.path)) &&
      (open.profile.kind === "file") === (open.profile.bytesSha256 !== null),
  );
}

/** Read the original stdout bytes only after EOF. The caller must attest clean
 * delivery and pass the immediately observed producer status, even on failure.
 * Optional files identify named physical targets, including a named repair
 * with repository preflight. Unknown selection cannot prove target identity. */
export function validateMarkdownStream(
  bytes,
  { status, complete, requestId, operation, files } = {},
) {
  requireEvent(
    complete === true && bytes instanceof Uint8Array && bytes.at(-1) === 10,
  );
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const records = text
    .slice(0, -1)
    .split("\n")
    .map((line) => {
      requireEvent(!line.slice(0, -1).includes("\r"));
      return validateMarkdownEvent(JSON.parse(line));
    });
  const first = records[0];
  if (files !== undefined)
    requireEvent(
      records.length > 1 &&
        Array.isArray(files) &&
        files.length > 0 &&
        new Set(files).size === files.length &&
        files.every(
          (path) => typeof path === "string" && isCanonicalRelativePath(path),
        ) &&
        (first.operationScope?.kind === "selected-files" ||
          (first.operationScope?.kind === "repository" &&
            first.operationScope.selectionBasis === "named")),
    );
  requireEvent(
    (requestId === undefined || first.requestId === requestId) &&
      (operation === undefined || first.operation === operation),
  );
  if (records.length === 1) {
    const unknown = first.operationScope === null;
    const repair = ["format", "normalize"].includes(first.operation);
    requireEvent(
      status === 2 &&
        first.selectedPathCount === null &&
        first.recovery === failureFacts(first.code, first.stage).recovery &&
        [
          first.strict,
          first.dryRun,
          first.updateLinks,
          first.policyOrigin,
        ].every((value) => (value === null) === unknown) &&
        (unknown ||
          (first.operation !== "unknown" &&
            repair === (first.operationScope.selectionBasis !== undefined) &&
            (!first.dryRun || repair) &&
            (!first.updateLinks || first.operation === "normalize"))) &&
        first.type ===
          (first.operationScope?.selectionBasis && !first.dryRun
            ? "write-failure"
            : "failure"),
    );
    return records;
  }
  requireEvent(["selection", "execution"].includes(first.type));
  validateOpening(first);
  const state = eventState(first);
  for (let i = 1; i < records.length - 1; i++) state.accept(records[i]);
  const final = records.at(-1);
  requireEvent(
    isDeepStrictEqual(
      final,
      state.finish({
        status,
        files,
        code: final.code,
        stage: final.stage,
        uncertainPath: final.uncertainPath,
        backlinkCoverage: final.backlinkCoverage,
      }),
    ),
  );
  return records;
}
