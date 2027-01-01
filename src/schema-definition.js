// SPDX-License-Identifier: AGPL-3.0-only

const draft7 = "http://json-schema.org/draft-07/schema#";
const supportedTypes = new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "object",
  "string",
]);
const vocabulary = new Set([
  "$comment",
  "$id",
  "$ref",
  "$schema",
  "additionalProperties",
  "anyOf",
  "const",
  "definitions",
  "enum",
  "if",
  "items",
  "maxItems",
  "maxLength",
  "maxProperties",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "not",
  "pattern",
  "properties",
  "required",
  "then",
  "type",
  "uniqueItems",
]);
const singleSchemas = ["additionalProperties", "if", "items", "not", "then"];
const countLimits = [
  "maxItems",
  "maxLength",
  "maxProperties",
  "minItems",
  "minLength",
];
const reference = /^#\/definitions\/([A-Za-z0-9._-]+)$/u;
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** JSON Pointer and its URI-fragment spelling have separate escape rules. */
export const escapePointer = (key) =>
  key.replaceAll("~", "~0").replaceAll("/", "~1");
export const fragmentKey = (key) => encodeURIComponent(escapePointer(key));

/** Produce one value key for enum and uniqueItems, independent of realm and object order. */
export function jsonKey(value, visiting = new Set()) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    Number.isFinite(value)
  )
    return JSON.stringify(value);
  if (typeof value !== "object" || visiting.has(value))
    throw new Error("Expected an acyclic JSON value.");
  visiting.add(value);
  const key = Array.isArray(value)
    ? "[" + [...value].map((item) => jsonKey(item, visiting)).join(",") + "]"
    : "{" +
      Object.keys(value)
        .sort()
        .map(
          (name) => JSON.stringify(name) + ":" + jsonKey(value[name], visiting),
        )
        .join(",") +
      "}";
  visiting.delete(value);
  return key;
}

function schemaError(path, message) {
  throw new Error("Invalid fixed package schema at " + path + ": " + message);
}

function schemaMap(schema, name, path) {
  if (!Object.hasOwn(schema, name)) return [];
  if (!record(schema[name]))
    schemaError(path, name + " requires a schema map.");
  return Object.entries(schema[name]);
}

function assertOperands(schema, path) {
  for (const key of ["$comment", "$id", "pattern"])
    if (Object.hasOwn(schema, key) && typeof schema[key] !== "string")
      schemaError(path, key + " requires a string.");
  if (Object.hasOwn(schema, "$schema") && schema.$schema !== draft7)
    schemaError(path, "unsupported dialect.");
  for (const key of countLimits)
    if (
      Object.hasOwn(schema, key) &&
      (!Number.isSafeInteger(schema[key]) || schema[key] < 0)
    )
      schemaError(path, key + " requires a nonnegative integer.");
  for (const key of ["minimum", "maximum"])
    if (Object.hasOwn(schema, key) && !Number.isFinite(schema[key]))
      schemaError(path, key + " requires a finite number.");
  for (const key of ["anyOf", "enum"])
    if (
      Object.hasOwn(schema, key) &&
      (!Array.isArray(schema[key]) || !schema[key].length)
    )
      schemaError(path, key + " requires a nonempty array.");
  if (
    Object.hasOwn(schema, "required") &&
    (!Array.isArray(schema.required) ||
      ![...schema.required].every((key) => typeof key === "string"))
  )
    schemaError(path, "required needs property names.");
  if (
    Object.hasOwn(schema, "uniqueItems") &&
    typeof schema.uniqueItems !== "boolean"
  )
    schemaError(path, "uniqueItems requires a boolean.");
  if (Object.hasOwn(schema, "if") !== Object.hasOwn(schema, "then"))
    schemaError(path, "if and then must appear together.");
}

/** Prepare only package-owned and integrity-checked schema documents.
 * Metadata IDs do not affect scope. A reference can name only a definition at
 * the top of its own document. The package's validator has no resource loader. */
export function prepareSchema(root) {
  const prepared = new Map();
  const active = new Set();
  const pending = [{ schema: root, path: "#" }];
  while (pending.length) {
    const { schema, path, leave } = pending.pop();
    if (leave) {
      active.delete(schema);
      continue;
    }
    if (typeof schema === "boolean") continue;
    if (!record(schema))
      schemaError(path, "expected a schema object or boolean.");
    if (active.has(schema))
      schemaError(path, "cyclic declarations are unsupported.");
    if (prepared.has(schema)) continue;
    active.add(schema);
    pending.push({ schema, leave: true });

    for (const key of Object.keys(schema))
      if (!vocabulary.has(key))
        schemaError(path, "unsupported keyword " + JSON.stringify(key) + ".");
    assertOperands(schema, path);
    const types = Object.hasOwn(schema, "type") ? [].concat(schema.type) : [];
    if (
      Object.hasOwn(schema, "type") &&
      (!types.length || ![...types].every((type) => supportedTypes.has(type)))
    )
      schemaError(path, "unsupported instance type.");

    let target;
    if (Object.hasOwn(schema, "$ref")) {
      const match =
        typeof schema.$ref === "string" && reference.exec(schema.$ref);
      if (
        !match ||
        !record(root.definitions) ||
        !Object.hasOwn(root.definitions, match[1])
      )
        schemaError(
          path,
          "expected a reference to a definition in this document.",
        );
      target = root.definitions[match[1]];
      pending.push({ schema: target, path: schema.$ref });
    }
    const properties = schemaMap(schema, "properties", path).map(
      ([key, child]) => [
        key,
        child,
        "/" + escapePointer(key),
        "/properties/" + fragmentKey(key),
      ],
    );
    for (const [, child, , location] of properties)
      pending.push({ schema: child, path: path + location });
    for (const [key, child] of schemaMap(schema, "definitions", path))
      pending.push({
        schema: child,
        path: path + "/definitions/" + fragmentKey(key),
      });
    for (const key of singleSchemas)
      if (Object.hasOwn(schema, key))
        pending.push({ schema: schema[key], path: path + "/" + key });
    if (schema.anyOf)
      for (const [index, child] of schema.anyOf.entries())
        pending.push({ schema: child, path: path + "/anyOf/" + index });
    prepared.set(schema, {
      types,
      target,
      properties,
      pattern:
        schema.pattern === undefined
          ? undefined
          : new RegExp(schema.pattern, "u"),
    });
  }
  return prepared;
}
