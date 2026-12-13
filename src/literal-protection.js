// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { parse } from "./analysis.js";
import { canContinueWithHtml } from "./markdown-parser.js";
import { fail } from "./contracts.js";

/** Keep a standalone dollar-delimited display literal outside line layout.
 * This only recognizes its source boundary. No math renderer is involved.
 */
export function displayLiteral(source, node) {
  if (node.type !== "paragraph") return false;
  const { start, end } = node.position;
  if (!source.startsWith("$$", start.offset)) return false;
  const raw = source.slice(start.offset, end.offset).replace(/[ \t]+$/u, "");
  if (raw.length < 4 || !raw.endsWith("$$")) return false;
  return !raw.slice(2, -2).includes("$$");
}

// Only closing phrasing tags can carry a preceding word through to
// adjacent prose. Attributes, comments and standalone elements cannot.
export function closesInlineTag(raw) {
  return /^<\/(?:a|abbr|b|bdi|bdo|cite|code|data|del|dfn|em|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)[ \t\r\n]*>$/iu.test(
    raw,
  );
}

export function endsWithWord(value) {
  return /[\p{L}\p{N}]\p{M}*$/u.test(value);
}

/** Keep opaque metadata/HTML and whitespace-sensitive code spans out of printers. */
export function protectOpaqueLiterals(
  text,
  memo,
  endOfLine,
  sentencePass = false,
) {
  const tree = memo ? memo.parse(text) : parse(text);
  const records = [];
  let maskedLabel = false;
  const seed = "MQ_OPAQUE_" + createHash("sha256").update(text).digest("hex");
  if (text.includes(seed))
    fail("PRESERVATION", "Literal protection collision.");
  function visit(node, inline = false, inHeading = false) {
    // Recovered GFM links have no independent authored span. They cannot
    // contain source literals and their surrounding block owns the bytes.
    if (!node.position && (node.type === "text" || node.type === "link"))
      return;
    // The sentence scanner treats links as atoms. It needs the authored
    // label both for reference lookup and for visible citation text.
    // Keep HTML and code protected for the independent layout pass.
    const link = node.type === "link" || node.type === "linkReference";
    if (link && sentencePass) return;
    const inlineContext =
      inline || ["paragraph", "heading", "tableCell"].includes(node.type);
    const start = node.position.start.offset,
      end = node.position.end.offset;
    const raw = text.slice(start, end);
    if (
      displayLiteral(text, node) ||
      ["yaml", "toml", "json", "html"].includes(node.type) ||
      // The printer folds code within a Setext heading before emitting ATX.
      // Restoring a raw newline there would terminate the heading early.
      (!inHeading &&
        node.type === "inlineCode" &&
        /[ \t](?:\r\n|\r|\n)/u.test(raw))
    ) {
      const marker = seed + "_" + records.length;
      const replacement =
        node.type === "inlineCode" || node.type === "paragraph"
          ? `\`${marker}\``
          : node.type === "html"
            ? // A comment placeholder can become a block in a loose list and
              // split a continued paragraph. Keep inline HTML inline for printers.
              inline
              ? `<span data-mq="${marker}"></span>`
              : `<!-- ${marker} -->`
            : `${node.type === "toml" ? "+++" : "---"}\n${marker}\n${node.type === "toml" ? "+++" : "---"}`;
      records.push({
        start,
        end,
        marker,
        replacement,
        raw,
        inlineHtml: inline && node.type === "html",
        codeWordEnd:
          node.type === "inlineCode" ? endsWithWord(node.value) : undefined,
      });
      return;
    }
    const before = records.length;
    for (const child of node.children ?? [])
      visit(child, inlineContext, inHeading || node.type === "heading");
    if (link && records.length !== before) maskedLabel = true;
  }
  visit(tree);
  // Source-order spans permit one assembly. Rebuilding a megabyte document per
  // inline HTML node made retained real corpora exceed the analysis deadline.
  const protectedPieces = [];
  // Keep the authored kind and comment visibility at the replacement
  // offset. Neither the wrapper's tag nor its marker is visible prose.
  const inlineHtml = new Map();
  const inlineEndings = new Map();
  let displacement = 0;
  let offset = 0;
  for (const record of records) {
    protectedPieces.push(text.slice(offset, record.start), record.replacement);
    if (record.inlineHtml) {
      const { raw } = record;
      inlineHtml.set(record.start + displacement, {
        canBreak: canContinueWithHtml(raw),
        comment: raw.startsWith("<!--"),
        hasWord: /[\p{L}\p{N}]/u.test(raw),
      });
    }
    // A replacement may cover multiple tokens. Record only the
    // boundary role at its end, without exposing code to sentence edits.
    if (record.inlineHtml || record.codeWordEnd !== undefined) {
      const start = record.start + displacement;
      inlineEndings.set(start + record.replacement.length, {
        start,
        word: record.codeWordEnd,
        closing: record.inlineHtml && closesInlineTag(record.raw),
        comment: record.inlineHtml && record.raw.startsWith("<!--"),
      });
    }
    displacement += record.replacement.length - record.raw.length;
    offset = record.end;
  }
  protectedPieces.push(text.slice(offset));
  return {
    text: protectedPieces.join(""),
    inlineHtml,
    inlineEndings,
    sentenceView: maskedLabel
      ? () => protectOpaqueLiterals(text, memo, endOfLine, true)
      : undefined,
    restore(output) {
      const eol = endOfLine === "crlf" ? "\r\n" : "\n";
      const pieces = [],
        seen = new Set();
      let offset = 0;
      // Scan the collision-checked seed once; require every complete wrapper
      // exactly once, including markers a printer duplicated outside a wrapper.
      for (const match of output.matchAll(new RegExp(seed + "_(\\d+)", "gu"))) {
        const index = Number(match[1]);
        const record = records[index];
        if (!record || seen.has(index) || match[0] !== record.marker)
          fail("PRESERVATION", "Formatting changed opaque literal protection.");
        const needle = record.replacement.replace(/\r\n|\r|\n/gu, eol);
        const start = match.index - needle.indexOf(record.marker);
        const end = start + needle.length;
        if (start < offset || output.slice(start, end) !== needle)
          fail("PRESERVATION", "Formatting changed opaque literal protection.");
        seen.add(index);
        pieces.push(
          output.slice(offset, start),
          record.raw.replace(/\r\n|\r|\n/gu, eol),
        );
        offset = end;
      }
      if (seen.size !== records.length)
        fail("PRESERVATION", "Formatting changed opaque literal protection.");
      pieces.push(output.slice(offset));
      return pieces.join("");
    },
  };
}
