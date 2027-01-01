// SPDX-License-Identifier: AGPL-3.0-only
// Structural validation for fixed package and published report contracts.
// Domain requirements and installed producer identity remain with each caller.
import { prepareSchema, escapePointer, jsonKey } from "./schema-definition.js";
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

/** Compile once per fixed document. Retain details only for callers that
 * report individual errors. Never coerce or default input data. */
export function compileSchema(schema, { retainErrors = true } = {}) {
  const prepared = prepareSchema(schema);
  function validate(input) {
    // Input of a few megabytes can hold millions of errors, so keep their details
    // only for a caller that wants them. The count alone decides.
    const errors = [];
    let count = 0;
    const visiting = new Map();
    function dropErrors(offset) {
      count = offset;
      if (retainErrors) errors.length = offset;
    }
    function visit(rule, value, instancePath, schemaPath) {
      if (rule === true) return true;
      const start = count;
      function error(keyword, params, message) {
        count++;
        if (!retainErrors) return;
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
        const offset = count;
        const valid = visit(
          child,
          value,
          instancePath,
          schemaPath + "/" + keyword,
        );
        dropErrors(offset);
        return valid;
      };
      if (rule.not !== undefined && probe(rule.not, "not"))
        error("not", {}, "must NOT be valid");
      if (rule.anyOf) {
        const offset = count;
        if (
          rule.anyOf.some((child, i) =>
            visit(child, value, instancePath, schemaPath + "/anyOf/" + i),
          )
        )
          dropErrors(offset);
        else error("anyOf", {}, "must match a schema in anyOf");
      }
      if (
        rule.if &&
        probe(rule.if, "if") &&
        !visit(rule.then, value, instancePath, schemaPath + "/then")
      )
        error("if", { failingKeyword: "then" }, 'must match "then" schema');
      if (Number.isFinite(value)) {
        for (const [keyword, comparison, violated] of [
          ["maximum", "<=", value > rule.maximum],
          ["minimum", ">=", value < rule.minimum],
        ])
          if (violated)
            error(
              keyword,
              { comparison, limit: rule[keyword] },
              "must be " + comparison + " " + rule[keyword],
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
        if (rule.items !== undefined)
          for (let index = 0; index < value.length; index++)
            visit(
              rule.items,
              value[index],
              instancePath + "/" + index,
              schemaPath + "/items",
            );
        // Preserve the structural failure of a malformed item before deriving JSON keys.
        if (rule.uniqueItems && count === start) {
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
        if (
          rule.additionalProperties !== undefined &&
          rule.additionalProperties !== true
        ) {
          for (const key in value) {
            if (Object.hasOwn(rule.properties ?? {}, key)) continue;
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
      }
      return count === start;
    }
    const accepted = visit(schema, input, "", "#");
    validate.errors = retainErrors && !accepted ? errors : null;
    return accepted;
  }
  validate.errors = null;
  return validate;
}
