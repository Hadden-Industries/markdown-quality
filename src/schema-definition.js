// SPDX-License-Identifier: AGPL-3.0-only
// Admit synchronous, document-local Draft 7 schemas before examining a report.
// The evaluator shares these predicates and never fetches a reference.

const draft7 = "http://json-schema.org/draft-07/schema";
const defaultDialect = "http://json-schema.org/schema";
const instanceTypes = new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string",
]);
const scalarType = {
  $id: "string",
  $schema: "string",
  $ref: "string",
  $comment: "string",
  title: "string",
  description: "string",
  contentEncoding: "string",
  contentMediaType: "string",
  format: "string",
  pattern: "string",
  minLength: "count",
  maxLength: "count",
  minItems: "count",
  maxItems: "count",
  minProperties: "count",
  maxProperties: "count",
  minimum: "number",
  maximum: "number",
  exclusiveMinimum: "number",
  exclusiveMaximum: "number",
  multipleOf: "positiveNumber",
  uniqueItems: "boolean",
  nullable: "boolean",
  $async: "boolean",
  readOnly: "boolean",
  examples: "array",
  required: "names",
  enum: "enum",
  type: "types",
};
const literalMetadata = new Set([
  "const",
  "default",
  "deprecated",
  "writeOnly",
  "contentSchema",
  "$vocabulary",
]);
const singleSchemas = new Set([
  "additionalItems",
  "contains",
  "additionalProperties",
  "propertyNames",
  "if",
  "then",
  "else",
  "not",
]);
const schemaArrays = new Set(["allOf", "anyOf", "oneOf"]);
const schemaMaps = new Set([
  "definitions",
  "$defs",
  "properties",
  "patternProperties",
]);
const typedKeywords = [
  ["number", "minimum maximum exclusiveMinimum exclusiveMaximum multipleOf"],
  ["string", "minLength maxLength pattern"],
  ["array", "items additionalItems contains minItems maxItems uniqueItems"],
  [
    "object",
    "properties patternProperties additionalProperties dependencies propertyNames required minProperties maxProperties",
  ],
];

const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const schemaValue = (value) => typeof value === "boolean" || record(value);
/** JSON Pointer uses a different escape alphabet from URI fragments. */
export const escapePointer = (key) =>
  key.replaceAll("~", "~0").replaceAll("/", "~1");
export const fragmentKey = (key) => encodeURIComponent(escapePointer(key));
const schemaError = (path, message) => {
  throw new Error("Invalid Draft 7 schema at " + path + ": " + message);
};

function isNameList(value) {
  return (
    Array.isArray(value) &&
    [...value].every((item) => typeof item === "string") &&
    new Set(value).size === value.length
  );
}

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

const shapes = {
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  number: Number.isFinite,
  positiveNumber: (value) => Number.isFinite(value) && value > 0,
  count: (value) => Number.isInteger(value) && value >= 0,
  array: Array.isArray,
  names: isNameList,
  types: (value) =>
    instanceTypes.has(value) ||
    (isNameList(value) &&
      value.length > 0 &&
      value.every((type) => instanceTypes.has(type))),
  enum: (value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    new Set([...value].map((item) => jsonKey(item))).size === value.length,
};

function typesOf(schema) {
  const types = schema.type === undefined ? [] : [].concat(schema.type);
  if (schema.nullable === true && !types.includes("null")) types.push("null");
  return types;
}

function patternOf(value, path) {
  try {
    return new RegExp(value, "u");
  } catch {
    schemaError(path, "invalid Unicode regular expression.");
  }
}

const stripFragment = (uri) => uri.split("#", 1)[0];
const normalizeId = (uri) => uri.replace(/#\/?$/u, "");
const absoluteUri = /^[a-z][a-z0-9+.-]*:/iu;
const anonymousBase = "https://local-schema.invalid/";

/** Normalize aliases before indexing them. Encoded path dots stay encoded so
 * resolving URI segments cannot turn them into authored dot segments. */
function normalizeUriEscapes(value, path) {
  const suffix = value.search(/[?#]/u);
  return value.replace(/%([0-9a-f]{2})|%/giu, (match, hex, offset) => {
    if (!hex) schemaError(path, "URI contains malformed percent-encoding.");
    const character = String.fromCharCode(Number.parseInt(hex, 16));
    if (
      /[A-Za-z0-9_~-]/u.test(character) ||
      (character === "." && suffix !== -1 && offset > suffix)
    )
      return character;
    return "%" + hex.toUpperCase();
  });
}

/** JSON Schema names resources with URIs, including rootless URN paths.
 * Resolve those paths without assigning them a hierarchical origin. */
function resolveOpaqueId(reference, base) {
  const colon = base.indexOf(":") + 1;
  const scheme = base.slice(0, colon);
  if (reference.startsWith("//")) return new URL(scheme + reference).href;
  const [, path, query = "", fragment = ""] =
    /^([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/u.exec(reference);
  const previous = stripFragment(base).slice(colon).split("?", 1)[0];
  if (!path) return scheme + previous + query + fragment;
  const merged = path.startsWith("/")
    ? path
    : previous.slice(0, previous.lastIndexOf("/") + 1) + path;
  let rooted = merged.startsWith("/");
  const segments = (rooted ? merged.slice(1) : merged).split("/");
  const output = [];
  for (const [index, segment] of segments.entries()) {
    if (segment !== "." && segment !== "..") {
      output.push(segment);
      continue;
    }
    if (segment === ".." && output.length) {
      output.pop();
      if (!output.length) rooted = true;
    }
    if (index === segments.length - 1 && output.length) output.push("");
  }
  return scheme + (rooted ? "/" : "") + output.join("/") + query + fragment;
}

/** Resolve identifiers as names only. Neither external schemas nor files load. */
function resolveId(reference, base, path) {
  reference = normalizeUriEscapes(reference, path);
  if (!reference || reference.startsWith("#"))
    return normalizeId(stripFragment(base) + reference);
  try {
    if (absoluteUri.test(reference))
      return normalizeId(new URL(reference).href);
    if (absoluteUri.test(base)) {
      const path = base.slice(base.indexOf(":") + 1);
      return normalizeId(
        path.startsWith("/")
          ? new URL(reference, base).href
          : resolveOpaqueId(reference, base),
      );
    }
    if (reference.startsWith("//") || base.startsWith("//"))
      return normalizeId(
        new URL(reference, new URL(base, anonymousBase)).href.slice(
          "https:".length,
        ),
      );
    const url = new URL(reference, new URL(base, anonymousBase));
    if (url.origin !== new URL(anonymousBase).origin)
      return normalizeId(url.href);
    const local = url.pathname + url.search + url.hash;
    return normalizeId(
      reference.startsWith("/") || base.startsWith("/")
        ? local
        : local.slice(1),
    );
  } catch {
    schemaError(
      path,
      "invalid schema identifier or reference " +
        JSON.stringify(reference) +
        ".",
    );
  }
}

function schemaEntries(value, path) {
  if (!record(value)) schemaError(path, "expected a schema map.");
  return Object.entries(value);
}

function schemaList(value, path) {
  if (!Array.isArray(value) || !value.length)
    schemaError(path, "expected a nonempty array of schemas.");
  return [...value].map((child, index) => [child, path + "/" + index]);
}

/** Check operand shapes even in declarations that the instance cannot reach.
 * The strict pass below follows only active schema positions and reference use. */
function definition(schema, path) {
  const children = [];
  for (const [keyword, operand] of Object.entries(schema)) {
    const location = path + "/" + keyword;
    if (Object.hasOwn(scalarType, keyword)) {
      if (!shapes[scalarType[keyword]](operand))
        schemaError(location, "invalid " + keyword + " operand.");
    } else if (
      singleSchemas.has(keyword) ||
      (keyword === "items" && !Array.isArray(operand))
    ) {
      children.push([operand, location]);
    } else if (schemaArrays.has(keyword) || keyword === "items") {
      for (const member of schemaList(operand, location)) children.push(member);
    } else if (schemaMaps.has(keyword) || keyword === "dependencies") {
      for (const [key, child] of schemaEntries(operand, location)) {
        const childPath = location + "/" + fragmentKey(key);
        if (keyword !== "dependencies" || !Array.isArray(child))
          children.push([child, childPath]);
        else if (!isNameList(child))
          schemaError(childPath, "invalid property dependency.");
      }
    }
  }
  if (
    schema.$schema &&
    ![draft7, defaultDialect].includes(normalizeId(schema.$schema))
  )
    schemaError(
      path,
      "unsupported dialect " + JSON.stringify(schema.$schema) + ".",
    );
  if (schema.$async)
    schemaError(path, "asynchronous validation is unsupported.");
  return children;
}

function isKnownKeyword(keyword) {
  return (
    Object.hasOwn(scalarType, keyword) ||
    literalMetadata.has(keyword) ||
    singleSchemas.has(keyword) ||
    schemaArrays.has(keyword) ||
    schemaMaps.has(keyword) ||
    keyword === "items" ||
    keyword === "dependencies"
  );
}

function readPointer(root, fragment, path) {
  let node = root;
  for (const part of fragment.slice(1).split("/")) {
    let key;
    try {
      key = decodeURIComponent(part)
        .replaceAll("~1", "/")
        .replaceAll("~0", "~");
    } catch {
      schemaError(path, "invalid URI fragment encoding.");
    }
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, key))
      return undefined;
    node = node[key];
  }
  return node;
}

function admitsType(types, type) {
  return (
    types.includes(type) || (type === "integer" && types.includes("number"))
  );
}

function checkKeywords(schema, entry, inherited, path) {
  for (const key of Object.keys(schema)) {
    if (!isKnownKeyword(key))
      schemaError(
        path,
        "unknown or unsupported keyword " + JSON.stringify(key) + ".",
      );
  }
  if (schema.format !== undefined)
    schemaError(
      path,
      "unknown or unsupported format " + JSON.stringify(schema.format) + ".",
    );
  const { types } = entry;
  if (schema.nullable !== undefined && schema.type === undefined)
    schemaError(path, '"nullable" requires an explicit "type".');
  if (schema.nullable === false && types.includes("null"))
    schemaError(path, '"nullable: false" conflicts with type "null".');
  if (types.length > 1 && (types.length !== 2 || !types.includes("null")))
    schemaError(
      path,
      "strict types only allow a single type or a nullable union.",
    );
  if (inherited.length && types.some((type) => !admitsType(inherited, type)))
    schemaError(path, "declared type is incompatible with its enclosing type.");
  const context = types.length ? types : inherited;
  for (const [type, keywords] of typedKeywords) {
    if (
      !context.includes(type) &&
      !(type === "number" && context.includes("integer"))
    ) {
      const keyword = keywords
        .split(" ")
        .find((key) => Object.hasOwn(schema, key));
      if (keyword)
        schemaError(
          path,
          "strict types require type " + type + " for " + keyword + ".",
        );
    }
  }
  if (Array.isArray(schema.items)) {
    const count = schema.items.length;
    if (
      schema.minItems !== count ||
      (schema.maxItems !== count && schema.additionalItems !== false)
    )
      schemaError(
        path,
        "strict tuples require matching minItems and maxItems or additionalItems: false.",
      );
  } else if (schema.additionalItems !== undefined)
    schemaError(path, '"additionalItems" requires tuple items.');
  if (
    schema.if === undefined
      ? schema.then !== undefined || schema.else !== undefined
      : schema.then === undefined && schema.else === undefined
  )
    schemaError(path, '"if" requires "then" or "else", which require "if".');
  for (const [key] of entry.properties) {
    if (entry.patterns.some(([regex]) => regex.test(key)))
      schemaError(
        path,
        "property " + JSON.stringify(key) + " also matches patternProperties.",
      );
  }
  return context;
}

const referenceKeywords = new Set([
  "$ref",
  "$dynamicRef",
  "$dynamicAnchor",
  "$recursiveRef",
  "$recursiveAnchor",
]);

/** The incumbent inlines only targets without reference keywords anywhere
 * in their value tree. Memoize the raw graph traversal, including shared data
 * behind metadata keywords, before compiling strict declaration scopes. */
function hasReferences(root, inspected) {
  const active = new Set();
  const pending = [{ value: root }];
  while (pending.length) {
    const { value, children } = pending.pop();
    if (children) {
      inspected.set(
        value,
        children.some((child) => active.has(child) || inspected.get(child)),
      );
      active.delete(value);
    } else if (!inspected.has(value)) {
      const entries = Object.entries(value);
      if (entries.some(([key]) => referenceKeywords.has(key))) {
        inspected.set(value, true);
        continue;
      }
      const nested = entries
        .map(([, child]) => child)
        .filter((child) => child !== null && typeof child === "object");
      active.add(value);
      pending.push({ value, children: nested });
      for (const child of nested)
        if (!active.has(child) && !inspected.has(child))
          pending.push({ value: child });
    }
  }
  return inspected.get(root);
}

/** Preserve strict type context on the same instance and reset it when an
 * applicator moves to a member. References compile independently of that type. */
function checkReachable(root, entries, contexts, resolveReference) {
  const independentReferences = new Set([root]);
  const inlineScopes = new Map();
  const inspected = new WeakMap();
  const checkedMembers = new Map();
  const work = [{ schema: root, types: [], scope: { defined: new Set() } }];

  function requireDeclaration(scope, key, path) {
    if (scope.defined.has(key)) return;
    for (const declarations of scope.inlined ?? [])
      if (declarations.has(key)) return;
    if (scope.required) scope.required.set(key, path);
    else
      schemaError(
        path,
        "required property " + JSON.stringify(key) + " is not declared.",
      );
  }

  function applyReference(scope, details) {
    if (scope.inlined?.has(details.defined)) return;
    for (const [key, path] of details.required)
      requireDeclaration(scope, key, path);
    (scope.inlined ??= new Set()).add(details.defined);
  }

  while (work.length) {
    const { schema, types, scope, action } = work.pop();
    if (action) {
      action();
      continue;
    }
    if (typeof schema === "boolean") continue;
    const entry = entries.get(schema);
    const { path } = contexts.get(schema);
    const context = checkKeywords(schema, entry, types, path);
    const same = (child) => {
      if (record(child)) work.push({ schema: child, types: context, scope });
    };
    const member = (child, memberType) => {
      if (!record(child)) return;
      if (!checkedMembers.has(child)) checkedMembers.set(child, new Set());
      const checkedTypes = checkedMembers.get(child);
      if (checkedTypes.has(memberType)) return;
      checkedTypes.add(memberType);
      work.push({
        schema: child,
        types: memberType === undefined ? [] : [memberType],
        scope: { defined: new Set() },
      });
    };

    if (schema.required?.length)
      work.push({
        action() {
          for (const key of schema.required) {
            if (!Object.hasOwn(schema.properties ?? {}, key))
              requireDeclaration(scope, key, path);
          }
        },
      });
    member(schema.contains);
    member(schema.additionalItems);
    for (const item of Array.isArray(schema.items)
      ? schema.items
      : [schema.items])
      member(item);
    for (const [, child] of entry.patterns) member(child);
    for (const [, child] of entry.properties) member(child);
    if (entry.properties.length)
      work.push({
        action() {
          for (const [key] of entry.properties) scope.defined.add(key);
        },
      });
    for (let index = entry.dependencies.length - 1; index >= 0; index--) {
      const child = entry.dependencies[index][1];
      if (!Array.isArray(child)) same(child);
    }
    member(schema.propertyNames, "string");
    member(schema.additionalProperties);
    same(schema.else);
    same(schema.then);
    same(schema.if);
    for (const keyword of ["allOf", "oneOf", "anyOf"]) {
      for (let index = (schema[keyword]?.length ?? 0) - 1; index >= 0; index--)
        same(schema[keyword][index]);
    }
    same(schema.not);
    if (schema.$ref !== undefined && entry.target === undefined)
      entry.target = resolveReference(schema);
    if (record(entry.target)) {
      const target = entry.target;
      if (hasReferences(target, inspected)) {
        // Recursive or separately compiled targets do not declare properties
        // in an invoking schema's scope.
        if (!independentReferences.has(target)) {
          independentReferences.add(target);
          work.push({
            schema: target,
            types: [],
            scope: { defined: new Set() },
          });
        }
        continue;
      }
      const details = inlineScopes.get(target);
      if (!details) {
        const summary = {
          defined: new Set(),
          required: new Map(),
        };
        inlineScopes.set(target, summary);
        work.push({
          action() {
            applyReference(scope, summary);
          },
        });
        work.push({ schema: target, types: [], scope: summary });
      } else {
        applyReference(scope, details);
      }
    }
  }
}

/** Admit a synchronous Draft 7 schema and retain compiled assertions keyed by
 * original schema object. Each call owns its document and identifier scope. */
export function prepareSchema(root) {
  const entries = new Map();
  const contexts = new Map();
  const identifiers = new Map();
  const declaredIds = new Set();
  const ancestors = new Set();
  const scopeDependent = new Set();
  const identifierUnder = new Map();
  const stack = [];

  function declare(schema, path, inheritedBase) {
    stack.push({ schema, path, inheritedBase });
    while (stack.length) {
      const task = stack.pop();
      const node = task.schema;
      const location = task.path;
      if (task.leave) {
        ancestors.delete(node);
        const owner =
          node.$id === undefined
            ? task.children.find(([child]) => identifierUnder.has(child))?.[0]
            : node;
        if (owner)
          identifierUnder.set(
            node,
            owner === node ? node.$id : identifierUnder.get(owner),
          );
        // A shared entry needs one base if its subtree resolves any relative
        // identifier or reference. Other fragments are independent of scope.
        if (
          [node.$id, node.$ref].some(
            (value) => value !== undefined && !absoluteUri.test(value),
          ) ||
          task.children.some(([child]) => scopeDependent.has(child))
        )
          scopeDependent.add(node);
        continue;
      }
      if (!schemaValue(node))
        schemaError(location, "expected a schema object or boolean.");
      if (typeof node === "boolean") continue;
      if (ancestors.has(node))
        schemaError(
          location,
          "cyclic schema objects require a reference instead.",
        );
      const children = definition(node, location);
      let base = task.inheritedBase;
      if (node.$id !== undefined) {
        base = resolveId(node.$id, base, location);
        if (base === draft7 || base === defaultDialect)
          schemaError(
            location,
            "schema identifier shadows the Draft 7 dialect.",
          );
        if (declaredIds.has(base))
          schemaError(
            location,
            "ambiguous schema identifier " + JSON.stringify(base) + ".",
          );
        declaredIds.add(base);
        // A nested empty identifier must not replace its resource root.
        if (!identifiers.has(base)) identifiers.set(base, node);
      }
      if (entries.has(node)) {
        if (contexts.get(node).base !== base && scopeDependent.has(node))
          schemaError(
            location,
            "relative identifiers or references in a shared schema require one identifier scope.",
          );
        const identifier = identifierUnder.get(node);
        if (identifier !== undefined)
          schemaError(
            location,
            "ambiguous schema identifier " + JSON.stringify(identifier) + ".",
          );
        continue;
      }
      if (location === "#") identifiers.set(stripFragment(base), node);
      contexts.set(node, { base, path: location });
      entries.set(node, {
        types: typesOf(node),
        target: undefined,
        pattern:
          node.pattern === undefined
            ? undefined
            : patternOf(node.pattern, location + "/pattern"),
        patterns: Object.entries(node.patternProperties ?? {}).map(
          ([value, child]) => {
            const suffix = "/patternProperties/" + fragmentKey(value);
            return [patternOf(value, location + suffix), child, suffix];
          },
        ),
        properties: Object.entries(node.properties ?? {}).map(
          ([key, child]) => [
            key,
            child,
            "/" + escapePointer(key),
            "/properties/" + fragmentKey(key),
          ],
        ),
        dependencies: Object.entries(node.dependencies ?? {}),
      });
      ancestors.add(node);
      stack.push({ schema: node, children, leave: true });
      for (let index = children.length - 1; index >= 0; index--) {
        const [child, childPath] = children[index];
        stack.push({ schema: child, path: childPath, inheritedBase: base });
      }
    }
  }

  // A definitions map can describe unused, externally identified records.
  // Only an active reference must be resolvable inside this document.
  function resolveReference(node) {
    const context = contexts.get(node);
    const path = context.path + "/$ref";
    const reference = resolveId(node.$ref, context.base, path);
    const document = stripFragment(reference);
    const fragment = reference.slice(document.length + 1);
    // Named resource aliases join the URI index. Anonymous local aliases are
    // consulted only after structural lookup in the caller's document.
    const alias = identifiers.get(reference);
    let target = alias;
    if (fragment.startsWith("/") && (!document || alias === undefined)) {
      const pointer = readPointer(identifiers.get(document), fragment, path);
      if (pointer !== undefined) target = pointer;
    }
    if (!schemaValue(target))
      schemaError(
        path,
        "unresolved local reference " + JSON.stringify(node.$ref) + ".",
      );
    if (record(target) && !entries.has(target))
      declare(target, "#" + fragment, document);
    return target;
  }
  declare(root, "#", "");
  checkReachable(root, entries, contexts, resolveReference);
  return entries;
}
