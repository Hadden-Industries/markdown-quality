// SPDX-License-Identifier: AGPL-3.0-only
import { fail } from "./contracts.js";
import { printMarkdown } from "./markdown-printer.js";
import { parse } from "./analysis.js";
import { isLiteralParagraph, literalChildren } from "./literal-protection.js";

/** Return split-array literal row indices, optionally collecting empty indented code rows. */
export function protectedLiteralRows(
  text,
  tree = parse(text),
  emptyIndentedRows = null,
) {
  const rows = text.split(/(\r\n|\r|\n)/u);
  const selected = new Set();
  function visit(node, quoteDepth = 0) {
    if (isLiteralParagraph(text, node)) {
      // Trailing bytes on the closing delimiter are outside the payload.
      for (
        let line = node.position.start.line;
        line < node.position.end.line;
        line++
      )
        selected.add((line - 1) * 2);
      return;
    }
    if (node.type === "blockquote") quoteDepth++;
    if (node.type === "code") {
      // The parser locates actual opening fences at their marker; indented code
      // starts at its indentation, even if its literal text resembles a fence.
      const opening = /^(`{3,}|~{3,})/u.exec(
        text.slice(node.position.start.offset),
      );
      let closing = rows[(node.position.end.line - 1) * 2];
      for (let quote = 0; quote < quoteDepth; quote++) {
        const prefix = /^[ \t]*>[ \t]?/u.exec(closing);
        if (!prefix) {
          closing = "";
          break;
        }
        closing = closing.slice(prefix[0].length);
      }
      closing = closing.replace(/^[ \t]+|[ \t]+$/gu, "");
      const closed =
        opening &&
        closing.length >= opening[1].length &&
        [...closing].every((character) => character === opening[1][0]) &&
        // A fence-shaped line can itself be literal content. The maintained
        // parser omits a real closer from its value; compare source/value line
        // counts rather than inferring valid closing indentation ourselves.
        (node.value === "" ||
          node.position.end.line -
            node.position.start.line -
            (node.position.end.column === 1 ? 1 : 0) >
            node.value.split(/\r\n|\r|\n/u).length);
      // An EOF position at column one names the following empty source row,
      // not another literal line. Marking it would add a newline to the value.
      const endLine =
        node.position.end.line -
        (closed || node.position.end.column === 1 ? 1 : 0);
      const valueRows =
        !opening && emptyIndentedRows ? node.value.split(/\r\n|\r|\n/u) : null;
      for (
        let line = node.position.start.line - (opening ? 0 : 1);
        line < endLine;
        line++
      ) {
        if (rows[line * 2] !== undefined) selected.add(line * 2);
        if (valueRows?.[line - node.position.start.line + 1] === "")
          emptyIndentedRows.add(line * 2);
      }
    }
    if (["html", "yaml", "toml", "json", "inlineCode"].includes(node.type)) {
      for (
        let line = node.position.start.line;
        line <= node.position.end.line;
        line++
      ) {
        // Only an actual payload ending on this row exempts its trailing bytes.
        // Inline literals followed by prose do not exempt that prose's suffix.
        if (
          line < node.position.end.line ||
          rows[(line - 1) * 2]?.length < node.position.end.column
        )
          selected.add((line - 1) * 2);
      }
    }
    for (const child of literalChildren(text, node)) visit(child, quoteDepth);
  }
  visit(tree);
  return selected;
}

/** Print protected source with a transient tree so cached originals survive. */
export async function formatLayout(text, options, memo, reveal) {
  if (options?.parser !== undefined && options.parser !== "markdown")
    fail("PRESERVATION", "Only the Markdown layout policy is supported.");
  const compute = () =>
    printMarkdown(
      text,
      memo ? memo.parse(text, false) : parse(text),
      options,
      reveal,
    );
  return memo ? memo.layout(text, options, compute) : compute();
}
