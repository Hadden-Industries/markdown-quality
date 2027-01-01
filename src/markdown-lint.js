// SPDX-License-Identifier: AGPL-3.0-only
// One document traversal shared by the structural and source-aware Markdown rules.
import { diagnosticCollector } from "./contracts.js";
import { markdownRuleDescriptions } from "./markdown-rule-descriptions.js";
import { createBlockRules } from "./markdown-block-rules.js";
import { createInlineRules } from "./markdown-inline-rules.js";

/** Resolve raw UTF-16 offsets lazily so documents without text diagnostics
 * need no extra line index. A CRLF counts as one physical line ending. */
function sourcePosition(text) {
  let starts;
  return (offset) => {
    if (!starts) {
      starts = [0];
      for (const match of text.matchAll(/\r\n|\r|\n/gu))
        starts.push(match.index + match[0].length);
    }
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - starts[low] + 1 };
  };
}

/** Check one canonical candidate. No rule mutates the tree, reads the
 * filesystem or accepts inline configuration. Returns budgeted findings. */
export function lintDocument(text, tree, config) {
  const collector = diagnosticCollector(config.analyzerLimits);
  const position = sourcePosition(text);
  function emit(name, location) {
    const directive = name === "parse";
    const rule = directive ? name : "markdown/" + name;
    const selected = directive ? "warn" : config.lint[rule];
    if (!selected || selected === "off") return;
    const { line, column } =
      typeof location === "number" ? position(location) : location;
    collector.push({
      source: "markdown",
      rule,
      line,
      column,
      message: directive
        ? "Markdown parsing failed."
        : markdownRuleDescriptions[rule],
      severity: selected === "warn" ? "warning" : selected,
    });
  }
  const context = { text, tree, config, emit };
  const blocks = createBlockRules(context);
  const inline = createInlineRules(context);
  const stack = [{ node: tree, parent: null }];
  while (stack.length) {
    const { node, parent } = stack.pop();
    blocks.visit(node, parent);
    inline.visit(node, parent);
    if (node.children) {
      for (let index = node.children.length - 1; index >= 0; index--)
        stack.push({ node: node.children[index], parent: node });
    }
  }
  blocks.finish();
  inline.finish();
  return collector.diagnostics.sort(
    (a, b) => a.line - b.line || a.column - b.column,
  );
}
