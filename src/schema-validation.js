// SPDX-License-Identifier: AGPL-3.0-only
// Structural validation for package contracts and supplied report schemas.
// Domain requirements and installed producer identity remain with each caller.
import {
  prepareSchema,
  escapePointer,
  fragmentKey,
  jsonKey,
} from "./schema-definition.js";
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const has = (obj, key) => obj[key] !== undefined;

/** JSON equality ignores object key order, constructor realm and the sign of zero. */
function equalValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    // Missing elements must not satisfy an array constant by omission.
    for (let index = 0; index < a.length; index++)
      if (!Object.hasOwn(a, index) || !equalValue(a[index], b[index]))
        return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equalValue(a[k], b[k]))
  );
}

/** Index primitives directly. For structural values, use a sorted JSON encoding
 * so manifest record equality does not take a quadratic pairwise scan. */
function duplicate(items) {
  const values = new Map(),
    structures = new Map();
  for (let i = items.length - 1; i >= 0; i--) {
    const value = items[i];
    const complex = value !== null && typeof value === "object";
    const seen = complex ? structures : values;
    const key = complex ? jsonKey(value) : value;
    if (seen.has(key)) return { i, j: seen.get(key) };
    seen.set(key, i);
  }
  return null;
}

function isType(type, value) {
  switch (type) {
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return record(value);
    case "number":
      return Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    default:
      return typeof value === type;
  }
}

/** Compile once per fixed document. Each request owns its error list, including
 * errors retained when every branch fails. Never coerce or default input data. */
export function compileSchema(schema) {
  const prepared = prepareSchema(schema);
  function validate(input) {
    const errors = [];
    const visiting = new Map();
    function visit(rule, value, instancePath, schemaPath) {
      if (rule === true) return true;
      const start = errors.length;
      function error(keyword, params, message) {
        errors.push({
          instancePath,
          schemaPath: schemaPath + "/" + keyword,
          keyword,
          params,
          message,
        });
      }
      if (rule === false) {
        error("false schema", {}, "boolean schema is false");
        return false;
      }
      const node = prepared.get(rule);
      if (rule.$ref !== undefined) {
        let active = visiting.get(rule);
        if (!active) visiting.set(rule, (active = new Set()));
        if (active.has(value))
          throw new Error("Circular schema reference without input progress");
        active.add(value);
        visit(node.target, value, instancePath, rule.$ref);
        active.delete(value);
      }
      if (node.types.length && !node.types.some((type) => isType(type, value)))
        error("type", { type: rule.type }, "must be " + rule.type);
      if (Object.hasOwn(rule, "const") && !equalValue(value, rule.const))
        error(
          "const",
          { allowedValue: rule.const },
          "must be equal to constant",
        );
      if (rule.enum && !rule.enum.some((item) => equalValue(item, value)))
        error(
          "enum",
          { allowedValues: rule.enum },
          "must be equal to one of the allowed values",
        );

      // Only a failed disjunction should expose the errors of rejected branches.
      const probe = (child, keyword) => {
        const offset = errors.length;
        const valid = visit(
          child,
          value,
          instancePath,
          schemaPath + "/" + keyword,
        );
        errors.length = offset;
        return valid;
      };
      if (rule.not !== undefined && probe(rule.not, "not"))
        error("not", {}, "must NOT be valid");
      if (rule.anyOf) {
        const offset = errors.length;
        if (
          rule.anyOf.some((child, i) =>
            visit(child, value, instancePath, schemaPath + "/anyOf/" + i),
          )
        )
          errors.length = offset;
        else error("anyOf", {}, "must match a schema in anyOf");
      }
      if (rule.oneOf) {
        const offset = errors.length,
          passing = [];
        for (const [i, child] of rule.oneOf.entries()) {
          if (visit(child, value, instancePath, schemaPath + "/oneOf/" + i))
            passing.push(i);
          if (passing.length === 2) break;
        }
        if (passing.length === 1) errors.length = offset;
        else
          error(
            "oneOf",
            { passingSchemas: passing.length ? passing : null },
            "must match exactly one schema in oneOf",
          );
      }
      if (rule.allOf)
        for (const [i, child] of rule.allOf.entries())
          visit(child, value, instancePath, schemaPath + "/allOf/" + i);
      if (rule.if !== undefined) {
        const branch = probe(rule.if, "if") ? "then" : "else";
        if (
          rule[branch] !== undefined &&
          !visit(rule[branch], value, instancePath, schemaPath + "/" + branch)
        )
          error(
            "if",
            { failingKeyword: branch },
            'must match "' + branch + '" schema',
          );
      }

      if (Number.isFinite(value)) {
        for (const [keyword, comparison, violated] of [
          ["maximum", "<=", value > rule.maximum],
          ["minimum", ">=", value < rule.minimum],
          ["exclusiveMaximum", "<", value >= rule.exclusiveMaximum],
          ["exclusiveMinimum", ">", value <= rule.exclusiveMinimum],
        ])
          if (violated)
            error(
              keyword,
              { comparison, limit: rule[keyword] },
              "must be " + comparison + " " + rule[keyword],
            );
        if (
          rule.multipleOf !== undefined &&
          !Number.isInteger(value / rule.multipleOf)
        )
          error(
            "multipleOf",
            { multipleOf: rule.multipleOf },
            "must be multiple of " + rule.multipleOf,
          );
      }
      function lengthBounds(size, kind, noun) {
        for (const [prefix, adverb, failed] of [
          ["max", "more", size > rule["max" + kind]],
          ["min", "fewer", size < rule["min" + kind]],
        ]) {
          if (failed) {
            const keyword = prefix + kind,
              limit = rule[keyword];
            error(
              keyword,
              { limit },
              "must NOT have " + adverb + " than " + limit + " " + noun,
            );
          }
        }
      }
      if (typeof value === "string") {
        if (rule.minLength !== undefined || rule.maxLength !== undefined) {
          let length = 0;
          for (let index = 0; index < value.length; length++) {
            // Schema length counts code points, even when a value spans two UTF-16 units.
            index += value.codePointAt(index) > 0xffff ? 2 : 1;
          }
          lengthBounds(length, "Length", "characters");
        }
        if (node.pattern && !node.pattern.test(value))
          error(
            "pattern",
            { pattern: rule.pattern },
            'must match pattern "' + rule.pattern + '"',
          );
      }
      if (Array.isArray(value)) {
        lengthBounds(value.length, "Items", "items");
        const tuple = Array.isArray(rule.items);
        if (
          tuple &&
          rule.additionalItems === false &&
          value.length > rule.items.length
        )
          error(
            "additionalItems",
            { limit: rule.items.length },
            "must NOT have more than " + rule.items.length + " items",
          );
        if (rule.items !== undefined) {
          for (let index = 0; index < value.length; index++) {
            const additional = tuple && index >= rule.items.length;
            if (
              additional &&
              (rule.additionalItems === false ||
                rule.additionalItems === undefined)
            )
              break;
            const child = additional
              ? rule.additionalItems
              : tuple
                ? rule.items[index]
                : rule.items;
            const suffix = additional
              ? "additionalItems"
              : tuple
                ? "items/" + index
                : "items";
            visit(
              child,
              value[index],
              instancePath + "/" + index,
              schemaPath + "/" + suffix,
            );
          }
        }
        if (rule.contains !== undefined) {
          const offset = errors.length;
          if (
            value.some((item, index) =>
              visit(
                rule.contains,
                item,
                instancePath + "/" + index,
                schemaPath + "/contains",
              ),
            )
          )
            errors.length = offset;
          else
            error(
              "contains",
              { minContains: 1 },
              "must contain at least 1 valid item(s)",
            );
        }
        // The key encoder accepts JSON only. A malformed manifest entry or
        // path already has a structural error that the caller must receive.
        if (rule.uniqueItems && errors.length === start) {
          const pair = duplicate(value);
          if (pair)
            error(
              "uniqueItems",
              pair,
              "must NOT have duplicate items (items ## " +
                pair.j +
                " and " +
                pair.i +
                " are identical)",
            );
        }
      }
      if (record(value)) {
        if (
          rule.maxProperties !== undefined ||
          rule.minProperties !== undefined
        )
          lengthBounds(Object.keys(value).length, "Properties", "properties");
        for (const missingProperty of rule.required ?? [])
          if (!has(value, missingProperty))
            error(
              "required",
              { missingProperty },
              "must have required property '" + missingProperty + "'",
            );
        for (const [property, dependency] of node.dependencies) {
          if (!has(value, property)) continue;
          if (Array.isArray(dependency)) {
            for (const key of dependency)
              if (!has(value, key))
                error(
                  "dependencies",
                  {
                    property,
                    missingProperty: key,
                    depsCount: dependency.length,
                    deps: dependency.join(", "),
                  },
                  "must have " +
                    (dependency.length === 1 ? "property " : "properties ") +
                    dependency.join(", ") +
                    " when property " +
                    property +
                    " is present",
                );
          } else
            visit(
              dependency,
              value,
              instancePath,
              schemaPath + "/dependencies/" + fragmentKey(property),
            );
        }
        if (rule.propertyNames !== undefined)
          for (const key in value) {
            if (
              !visit(
                rule.propertyNames,
                key,
                instancePath,
                schemaPath + "/propertyNames",
              )
            )
              error(
                "propertyNames",
                { propertyName: key },
                "property name must be valid",
              );
          }
        if (
          rule.additionalProperties !== undefined &&
          rule.additionalProperties !== true
        ) {
          for (const key in value) {
            if (
              Object.hasOwn(rule.properties ?? {}, key) ||
              node.patterns.some(([regex]) => regex.test(key))
            )
              continue;
            if (rule.additionalProperties === false)
              error(
                "additionalProperties",
                { additionalProperty: key },
                "must NOT have additional properties",
              );
            else
              visit(
                rule.additionalProperties,
                value[key],
                instancePath + "/" + escapePointer(key),
                schemaPath + "/additionalProperties",
              );
          }
        }
        for (const [key, child, suffix, location] of node.properties)
          if (has(value, key))
            visit(
              child,
              value[key],
              instancePath + suffix,
              schemaPath + location,
            );
        for (const [pattern, child, location] of node.patterns)
          for (const key in value)
            if (pattern.test(key))
              visit(
                child,
                value[key],
                instancePath + "/" + escapePointer(key),
                schemaPath + location,
              );
      }
      return errors.length === start;
    }
    const accepted = visit(schema, input, "", "#");
    validate.errors = accepted ? null : errors;
    return accepted;
  }
  validate.errors = null;
  return validate;
}
