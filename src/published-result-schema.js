// SPDX-License-Identifier: AGPL-3.0-only
// Only package-owned schema snapshots enter validation. Caller documents are
// compared to the selected snapshot as JSON data, never executed or compiled.
import { readFileSync } from "node:fs";
import { types } from "node:util";
import { canonicalJson, digest, fail, metadata } from "./contracts.js";
import { compileSchema } from "./schema-validation.js";

// Audited npm exports on 2026-12-13. Each row gives the snapshot filename,
// report generation, SHA-256 of canonical JSON and every published user of it.
// Match explicit versions, never a range or a caller-provided filename.
const snapshots = [
  [
    "1.0.3",
    1,
    "1bd5b92f75bbce8913ec699c2886fab0ff983a69e9e88c1171a9579082a0a7b5",
    [
      "0.1.0-alpha.2",
      "0.1.0-alpha.3",
      "0.1.0-alpha.4",
      "1.0.0",
      "1.0.1",
      "1.0.2",
      "1.0.3",
    ],
  ],
  [
    "2.0.0",
    4,
    "85026dbe2bc71f96d2a56ba34e9444ac034f02c5982eed2eaebe2353c98a9b2b",
    ["2.0.0"],
  ],
  [
    "3.0.0",
    5,
    "2c47011c7599adc1001c4791071d3bbffd4774b15662cb0b7acd341d40075084",
    ["3.0.0"],
  ],
  [
    "3.0.1",
    5,
    "a3cc97ed31c1ff49df75cbe4f273798e3d70ceb9a463746ebc5331e62bb5141d",
    ["3.0.1", "3.0.3", "3.0.4"],
  ],
  [
    "4.0.0",
    6,
    "44d1bd5a4cea73f4797cf676eb25e9d120838907d8f262cdd6753f39750ac7bf",
    ["4.0.0"],
  ],
  [
    "4.0.1",
    6,
    "a4916fa6a874a1cf780a4a7ce0fa7525057460a58b8ff4412e22a30e3cb55cba",
    ["4.0.1"],
  ],
];
const releases = new Map();
for (const [file, generation, fingerprint, versions] of snapshots)
  for (const version of versions)
    releases.set(version, { file, generation, fingerprint });

const cache = new Map();

/** Load each immutable published contract at most once per process. */
function openSnapshot({ file, generation, fingerprint }) {
  if (!cache.has(file)) {
    const schema = JSON.parse(
      readFileSync(
        new URL("../schemas/published/" + file + ".json", import.meta.url),
        "utf8",
      ),
    );
    if (
      digest(canonicalJson(schema)) !== fingerprint ||
      schema.properties.schemaVersion.const !== generation
    )
      fail(
        "INVALID_REPORT",
        "The installed historical schema differs from its published identity.",
      );
    cache.set(file, {
      schema,
      validate: compileSchema(schema, { retainErrors: false }),
    });
  }
  return cache.get(file);
}

/** Bound descent by the known document. Match values across realms and
 * object order while refusing sparse arrays, accessors and hidden extras. */
function sameDocument(actual, expected) {
  if (expected === null || typeof expected !== "object")
    return actual === expected;
  if (!actual || typeof actual !== "object" || types.isProxy(actual))
    return false;
  const array = Array.isArray(expected);
  if (Array.isArray(actual) !== array) return false;
  if (array && actual.length !== expected.length) return false;
  const keys = Object.keys(expected);
  if (Reflect.ownKeys(actual).length !== keys.length + Number(array))
    return false;
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(actual, key);
    if (
      !field?.enumerable ||
      !Object.hasOwn(field, "value") ||
      !sameDocument(field.value, expected[key])
    )
      return false;
  }
  return true;
}

/** Validate a report only under the exact schema exported for its release.
 * This identifies the format. Report contents still need semantic checks. */
export function validatePublishedReport(report, supplied) {
  const release = releases.get(report?.package?.version);
  if (
    !release ||
    report.package.name !== metadata.name ||
    report.schemaVersion !== release.generation
  )
    fail(
      "INVALID_REPORT",
      "Report does not identify a published Markdown Quality result schema.",
    );
  const reference = openSnapshot(release);
  if (!sameDocument(supplied, reference.schema))
    fail(
      "INVALID_REPORT",
      "Supplied schema differs from the exact published result schema for this package version.",
    );
  if (!reference.validate(report))
    fail("INVALID_REPORT", "Report does not match its published schema.");
}
