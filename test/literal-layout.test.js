// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { formatLayout } from "../src/literal-layout.js";
import { parse } from "../src/analysis.js";

import {
  literalInputs,
  literalOptions,
} from "../scripts/formatter-oracle-literals.mjs";

const options = {
  parser: "markdown",
  proseWrap: "preserve",
  embeddedLanguageFormatting: "off",
  endOfLine: "lf",
  tabWidth: 2,
  plugins: [],
};
function literals(text) {
  const result = [];
  function visit(node) {
    if (node.type === "code")
      result.push({ lang: node.lang, meta: node.meta, value: node.value });
    for (const child of node.children ?? []) visit(child);
  }
  visit(parse(text));
  return result;
}
for (const [index, input] of literalInputs.entries())
  test(`literal layout case ${index + 1} retains code values and converges`, async () => {
    const selectedOptions = {
      ...options,
      ...literalOptions(input),
    };
    const output = await formatLayout(input, selectedOptions);
    assert.deepEqual(literals(output), literals(input));
    assert.equal(await formatLayout(output, selectedOptions), output);
  });
