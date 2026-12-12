// SPDX-License-Identifier: AGPL-3.0-only
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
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

function normalizeUriEscapes(value, path, preserveDots = false) {
  return value.replace(/%([0-9a-f]{2})|%/giu, (match, hex) => {
    if (!hex) schemaError(path, "URI contains malformed percent-encoding.");
    const character = String.fromCharCode(Number.parseInt(hex, 16));
    if (
      /[A-Za-z0-9_~-]/u.test(character) ||
      (character === "." && !preserveDots)
    )
      return character;
    return "%" + hex.toUpperCase();
  });
}

function normalizeAuthority(authority, path) {
  const userEnd = authority.lastIndexOf("@") + 1;
  const parts = /^(\[[^\]]+\]|[^:[\]]*)(:\d*)?$/u.exec(
    authority.slice(userEnd),
  );
  if (!parts) schemaError(path, "URI authority is malformed.");
  let [, host, port = ""] = parts;
  if (host.startsWith("[")) {
    const literal = host.slice(1, -1);
    const zone = literal.indexOf("%25");
    const address = zone === -1 ? literal : literal.slice(0, zone);
    if (
      isIP(address) !== 6 &&
      !/^v[0-9a-f]+\.[A-Za-z0-9._~!$&'()*+,;=:-]+$/iu.test(literal)
    )
      schemaError(path, "URI host is malformed.");
    host =
      "[" +
      address.toLowerCase() +
      (zone === -1 ? "" : normalizeUriEscapes(literal.slice(zone), path)) +
      "]";
  } else {
    if (/[^\u0000-\u007f]/u.test(host)) {
      host = domainToASCII(host);
      if (!host) schemaError(path, "URI host is malformed.");
    }
    if (!/^[A-Za-z0-9._~!$&'()*+,;=%-]*$/u.test(host))
      schemaError(path, "URI host is malformed.");
    host = normalizeUriEscapes(host.toLowerCase(), path);
  }
  return normalizeUriEscapes(authority.slice(0, userEnd), path) + host + port;
}

function uriComponents(value, path) {
  const [, scheme = "", authority, uriPath, query, fragment = ""] =
    /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/u.exec(
      value,
    );
  // A relative path may use a colon only after its first path segment.
  // Check before decoding escapes so a percent-encoded scheme is refused.
  if (
    !scheme &&
    authority === undefined &&
    uriPath.split("/", 1)[0].includes(":")
  )
    schemaError(path, "URI scheme is malformed.");
  const escaped = (value, preserveDots) =>
    normalizeUriEscapes(value, path, preserveDots).replace(
      /[^\u0021-\u007e]+/gu,
      (characters) => encodeURIComponent(characters),
    );
  return {
    scheme: scheme.toLowerCase(),
    authority:
      authority === undefined ? undefined : normalizeAuthority(authority, path),
    path: escaped(uriPath, true),
    query: query === undefined ? undefined : escaped(query),
    fragment: escaped(fragment),
  };
}

/** Resolve literal dot segments without treating percent-encoded dots as path
 * navigation, including in rootless URIs such as URNs. */
function removeDotSegments(path) {
  let rooted = path.startsWith("/");
  const segments = (rooted ? path.slice(1) : path).split("/");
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
  return (rooted ? "/" : "") + output.join("/");
}

/** Resolve a URI reference against its owning resource (RFC 3986 §5.2).
 * A declaration under an anonymous root keeps its literal spelling. */
function resolveId(reference, base, path, literalDeclaration = false) {
  const next = uriComponents(reference, path);
  if (literalDeclaration) return normalizeId(reference);
  if (base) {
    const prior = uriComponents(base, path);
    if (!next.scheme) {
      next.scheme = prior.scheme;
      if (next.authority === undefined) {
        next.authority = prior.authority;
        if (!next.path) {
          next.path = prior.path;
          next.query ??= prior.query;
        } else if (!next.path.startsWith("/")) {
          const prefix =
            prior.authority !== undefined && !prior.path
              ? "/"
              : prior.path.slice(0, prior.path.lastIndexOf("/") + 1);
          next.path = removeDotSegments(prefix + next.path);
        } else next.path = removeDotSegments(next.path);
      } else next.path = removeDotSegments(next.path);
    } else next.path = removeDotSegments(next.path);
  }
  return normalizeId(
    (next.scheme ? next.scheme + ":" : "") +
      (next.authority === undefined ? "" : "//" + next.authority) +
      next.path +
      (next.query ?? "") +
      next.fragment,
  );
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

/** An assertion beside $ref keeps its own validation. Annotation-only pointer
 * nodes can be followed before choosing an independent or inline target. */
function referenceOnly(schema) {
  return (
    record(schema) &&
    Boolean(schema.$ref) &&
    Object.keys(schema).every(
      (key) =>
        key === "$ref" ||
        key === "$id" ||
        key === "$schema" ||
        key === "$async" ||
        key === "title" ||
        key === "description" ||
        key === "examples" ||
        key === "readOnly" ||
        key === "contentEncoding" ||
        key === "contentMediaType" ||
        key === "definitions" ||
        key === "$defs" ||
        (key !== "const" && literalMetadata.has(key)),
    )
  );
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
    const inline = scope.inline;
    if (inline?.index?.has(key)) return;
    if (inline) {
      for (const declarations of inline.pending) {
        inline.probes++;
        if (declarations.has(key)) return;
        // Index only when previous lookups paid at least as much as merging.
        // A scope backed by one large set can always use that set directly.
        if (inline.pending.length > 1 && inline.probes >= inline.size) {
          inline.index ??= new Set();
          for (const set of inline.pending)
            for (const name of set) inline.index.add(name);
          inline.pending = [];
          inline.probes = 0;
          inline.size = 0;
          if (inline.index.has(key)) return;
          break;
        }
      }
    }
    if (scope.required) scope.required.set(key, path);
    else
      schemaError(
        path,
        "required property " + JSON.stringify(key) + " is not declared.",
      );
  }

  function applyReference(scope, details) {
    const inline = (scope.inline ??= {
      seen: new Set(),
      pending: [],
      probes: 0,
      size: 0,
    });
    if (inline.seen.has(details.defined)) return;
    for (const [key, path] of details.required)
      requireDeclaration(scope, key, path);
    inline.seen.add(details.defined);
    if (details.defined.size) {
      inline.pending.push(details.defined);
      inline.size += details.defined.size;
    }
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
  const redirects = new Map();
  const resolvedAliases = new Map();
  const resolvedPointers = new Map();
  const declaredIds = new Set();
  const ancestors = new Set();
  const scopeDependent = new Set();
  const identifierUnder = new Map();
  const stack = [];
  let documentId;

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
        base = resolveId(node.$id, base, location, !base && location !== "#");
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
        if (!identifiers.has(base)) {
          identifiers.set(base, node);
          resolvedAliases.clear();
          resolvedPointers.clear();
          if (location !== "#" && base && !base.startsWith("#")) {
            const pointer = documentId + location;
            if (pointer !== base) redirects.set(base, pointer);
          }
        }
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
      if (location === "#") {
        documentId = stripFragment(base);
        identifiers.set(documentId, node);
      }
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

  // Named identifier aliases redirect to the authored occurrence. An
  // anonymous alias never overrides the corresponding structural pointer.
  function lookup(reference, path, followNamedAliases) {
    if (followNamedAliases && redirects.has(reference)) {
      const visited = new Set();
      while (redirects.has(reference)) {
        if (resolvedAliases.has(reference)) {
          reference = resolvedAliases.get(reference);
          break;
        }
        if (visited.has(reference))
          schemaError(path, "cyclic schema identifier redirect.");
        visited.add(reference);
        reference = redirects.get(reference);
      }
      for (const alias of visited) resolvedAliases.set(alias, reference);
    }
    const document = stripFragment(reference);
    const fragment = reference.slice(document.length + 1);
    if (fragment.startsWith("/")) {
      const pointer = readPointer(identifiers.get(document), fragment, path);
      if (pointer !== undefined)
        return { target: pointer, document, fragment, structural: true };
    }
    return {
      target: identifiers.get(reference),
      document,
      fragment,
      structural: false,
    };
  }

  // Only an active reference must resolve. Follow pointer-only declarations
  // before scope checking and leave ordinary recursive schemas to validation.
  function resolveReference(node) {
    const visited = new Set();
    let followNamedAliases = true;
    while (true) {
      const context = contexts.get(node);
      const path = context.path + "/$ref";
      const reference = resolveId(node.$ref, context.base, path);
      const { target, document, fragment, structural } = lookup(
        reference,
        path,
        followNamedAliases,
      );
      if (!schemaValue(target))
        schemaError(
          path,
          "unresolved local reference " + JSON.stringify(node.$ref) + ".",
        );
      if (record(target) && !entries.has(target))
        declare(target, "#" + fragment, document);
      if (
        !structural ||
        !referenceOnly(target) ||
        resolvedPointers.has(target)
      ) {
        const final = structural
          ? (resolvedPointers.get(target) ?? target)
          : target;
        for (const visitedNode of visited)
          resolvedPointers.set(visitedNode, final);
        return final;
      }
      if (visited.has(target))
        schemaError(path, "cyclic schema reference redirect.");
      visited.add(target);
      node = target;
      followNamedAliases = false;
    }
  }
  declare(root, "#", "");
  checkReachable(root, entries, contexts, resolveReference);
  return entries;
}
