// SPDX-License-Identifier: AGPL-3.0-only
import {
  displayLiteral,
  dollarLayout,
  expressionGap,
  literalChildren,
} from "./literal-protection.js";
import { digest, fail } from "./contracts.js";
import {
  consumeLinePrefix,
  numericContinuation,
  printableText,
} from "./source-positions.js";
import { approvedJoins } from "./sentence-layout.js";
import { emphasisMarker } from "./policy-formatting.js";
import { recoveredProseRange } from "./markdown-inlines.js";
import { contentStart, continuationIndent } from "./markdown-parser.js";

const eol = /\r\n|\r|\n/gu;
const horizontalEdges = /^[ \t]+|[ \t]+$/gu;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function sourceOf(text, node, quotes, block) {
  return printableText(
    text,
    contentStart(node),
    node.position.end.offset,
    quotes,
    block,
  ).value;
}

function lines(value) {
  return value.split(eol);
}

function fenceWidth(value, minimum, marker = "`") {
  let maximum = minimum - 1;
  const runs = marker === "~" ? /~+/gu : /\x60+/gu;
  for (const match of value.matchAll(runs))
    maximum = Math.max(maximum, match[0].length);
  return maximum + 1;
}

function codeSpan(value, heading, table) {
  value = lines(value).join(heading ? " " : "\n");
  if (table) value = value.replaceAll("|", "\\|");
  const widths = new Set();
  for (const match of value.matchAll(/\x60+/gu)) widths.add(match[0].length);
  let width = 1;
  while (widths.has(width)) width++;
  const marker = "\x60".repeat(width);
  const padded =
    value.startsWith("\x60") ||
    value.endsWith("\x60") ||
    (/^[ \n][\s\S]*[ \n]$/u.test(value) && /[^ \n]/u.test(value));
  return marker + (padded ? " " + value + " " : value) + marker;
}

// Escape entity-like spellings once, after decoding the original source.
function escapeLinkValue(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replace(/&(?=(?:[A-Za-z][A-Za-z0-9]*|#[xX]?[A-Fa-f0-9]+);)/gu, "\\&");
}

function unbalanced(url) {
  let depth = 0;
  for (const char of url) {
    if (char === "(") depth++;
    if (char === ")" && --depth < 0) return true;
  }
  return depth !== 0;
}

function escapedDestination(url, definition) {
  const value = escapeLinkValue(url);
  if (
    !value ||
    /[ \t\r\n<>]/u.test(value) ||
    (definition ? unbalanced(url) : /[()]/u.test(value))
  )
    return "<" + value.replace(/[<>]/gu, "\\$&") + ">";
  return value;
}

function titleSuffix(title) {
  if (title == null) return "";
  const quote = title.includes('"') && !title.includes("'") ? "'" : '"';
  return (
    " " +
    quote +
    escapeLinkValue(lines(title).join("\n")).replaceAll(quote, "\\" + quote) +
    quote
  );
}

function recoveredHeading(raw) {
  // Recover the source spelling of synthetic autolinks without treating
  // either ATX closing hashes or a Setext underline as title content.
  const content = /^#{1,6}(?:[ \t]|$)/u.test(raw)
    ? raw.replace(/^#{1,6}/u, "").replace(/[ \t]+#+[ \t]*$/u, "")
    : raw.replace(/\n[ \t]*(?:=+|-+)[ \t]*$/u, "");
  return normalizeText(content, true);
}

function definitionLabel(raw) {
  for (let index = 0; index < raw.length - 1; index++) {
    if (raw[index] === "\\") index++;
    else if (raw[index] === "]" && raw[index + 1] === ":")
      return raw.slice(0, index + 2);
  }
  fail("PRESERVATION", "Definition label has no authored delimiter.");
}

function precedingLabel(raw, end) {
  for (let index = end - 1; index >= 0; index--)
    if (raw[index] === "[") {
      let slashes = 0;
      while (raw[index - slashes - 1] === "\\") slashes++;
      if (slashes % 2 === 0) return index;
    }
  return -1;
}

function imageLabel(raw) {
  const runs = new Map(),
    next = new Map();
  for (const match of [...raw.matchAll(/\x60+/gu)].reverse()) {
    const index = match.index;
    const width = match[0].length;
    if (runs.has(width)) next.set(index, runs.get(width) + width);
    runs.set(width, index);
  }
  let depth = 1;
  for (let index = 2; index < raw.length; index++) {
    if (raw[index] === "\\") index++;
    else if (next.has(index)) index = next.get(index) - 1;
    else if (raw[index] === "[") depth++;
    else if (raw[index] === "]" && --depth === 0) return raw.slice(2, index);
  }
  fail("PRESERVATION", "Image label has no final authored bracket.");
}

// printableText removes indentation. Match physical continuations against
// the authored line, then carry only their LF offsets into prose layout.
function indentedMarkers(text, node, block, raw, { quotes, acceptsJoin }) {
  if (!node.position || !/\n[-0-9+*#=~\x60]/u.test(raw)) return;
  const source = text.slice(contentStart(node), node.position.end.offset);
  const marker =
    /(?:[-+*](?=[ \t\r\n]|$)|#{1,6}(?=[ \t\r\n]|$)|(?:-+|=+)[ \t]*(?=[\r\n]|$)|~{3,}|\x60{3,}[^\x60\r\n]*(?=[\r\n]|$))/uy;
  let cursor = 0,
    joins;
  for (const match of source.matchAll(eol)) {
    const at = raw.indexOf("\n", cursor);
    cursor = at + 1;
    const start = contentStart(node) + match.index + match[0].length;
    const right = consumeLinePrefix(
      text,
      start,
      node.position.end.offset,
      quotes,
      block,
    );
    // Container normalization can move a tab to a different tab stop.
    // At the document margin the original whitespace is already stable.
    const columns = continuationIndent(block, start);
    const indent =
      columns === undefined ? text.slice(start, right) : " ".repeat(columns);
    marker.lastIndex = right;
    // A lazy line has no authored quote prefix. The printer must decide
    // whether to join it before supplying a prefix of its own.
    const numberEnd = numericContinuation(raw, at + 1);
    // GFM permits an ordered list starting at one to interrupt a paragraph.
    // Keep its indentation when the sentence decision declines the join.
    const structural =
      (/^(?: {4}| {0,3}\t)/u.test(indent) && marker.test(text)) ||
      (numberEnd >= 0 && Number(raw.slice(at + 1, numberEnd - 1)) === 1);
    if (!structural && numberEnd < 0) continue;
    let left = start - match[0].length;
    while (left > contentStart(node) && /[ \t]/u.test(text[left - 1])) left--;
    if (acceptsJoin(left, right)) (joins ??= new Map()).set(at, " ");
    else if (structural) (joins ??= new Map()).set(at, "\n" + indent);
  }
  return joins;
}

function normalizeText(raw, heading, quotes, joins) {
  let offset = 0;
  const pieces = [];
  const softGap = heading || quotes ? undefined : expressionGap;
  const prose = (part) => normalizeProse(part, heading, joins, offset);
  for (const range of dollarLayout(raw, 0, raw.length, softGap)) {
    pieces.push(prose(raw.slice(offset, range.start)));
    // A selected expression protects literal spacing. Only an approved
    // marker join replaces a whole gap. A declined break keeps even the
    // whitespace before its LF and regains its structural indentation.
    let from = range.start;
    if (joins && !heading && range.joins)
      for (const gap of range.joins) {
        const lf = raw.indexOf("\n", gap.start);
        const replacement = joins.get(lf);
        if (replacement === undefined) continue;
        const start = replacement === " " ? gap.start : lf;
        pieces.push(raw.slice(from, start), replacement);
        from = gap.end;
      }
    pieces.push(raw.slice(from, range.end));
    offset = range.end;
  }
  if (!offset) return prose(raw);
  pieces.push(prose(raw.slice(offset)));
  return pieces.join("");
}

function normalizeProse(raw, heading, joins, offset) {
  if (joins && !heading)
    return raw.replace(/[ \t]*\n[ \t]*|[ \t]+/gu, (gap, at) => {
      const lf = gap.indexOf("\n");
      if (lf < 0) return " ";
      return joins.get(offset + at + lf) ?? "\n";
    });
  const spaced = raw.replace(/[ \t]*\n[ \t]*/gu, heading ? " " : "\n");
  return spaced.replace(/[ \t]+/gu, " ");
}

function renderInlines(text, block, context) {
  const children = literalChildren(text, block);
  const { quotes, heading, table } = context;
  function renderChildren(node, identifier) {
    return literalChildren(text, node)
      .map((child, index, siblings) =>
        render(child, index, siblings, identifier, node),
      )
      .join("");
  }
  const render = (child, index, siblings, identifier = false, parent) => {
    // Recovered prose has lost its indentation and may contain decoded
    // syntax. Print the authored spelling for marker candidates. Only
    // acceptsJoin can authorize changing a physical break in that range.
    const position =
      !child.position &&
      child.type === "text" &&
      !heading &&
      !table &&
      /[\r\n][-0-9+*#=~\x60]/u.test(child.value) &&
      recoveredProseRange(child);
    const node = position ? { ...child, position } : child;
    const raw = node.position
      ? sourceOf(text, node, quotes, block)
      : (node.value ?? "");
    switch (node.type) {
      case "text": {
        let plain = normalizeText(
          raw,
          heading,
          quotes,
          indentedMarkers(text, node, block, raw, context),
        );
        // A lazy continuation can start with a literal greater-than sign.
        // It must not become a new quote after canonical indentation.
        if (quotes) plain = plain.replaceAll("\n>", "\n\\>");
        // A numeric marker at the edge of a label is still followed by
        // inline syntax. Limit standalone number escapes to paragraph text.
        if (siblings === children && !heading && !table)
          plain = plain.replace(/\n([0-9]{1,9})\.(?=\n|$)/gu, "\n$1\\.");
        // A hard break loses indentation even inside emphasis or a link.
        // Shortcut and collapsed labels must retain their identifier.
        if (
          !identifier &&
          siblings?.[index - 1]?.type === "break" &&
          /^#{1,6}(?:[ \t]|$)/u.test(plain)
        )
          plain = "\\" + plain;
        return context.taskContinuation
          ? plain.replaceAll("\n", "\n" + context.taskContinuation)
          : plain;
      }
      case "break":
        if (heading)
          fail("PRESERVATION", "An ATX heading cannot contain a hard break.");
        return "\\\n" + (context.taskContinuation ?? "");
      case "inlineCode":
        // The fixed layout uses a lazy continuation for an operator break
        // inside a code span. Inserting a quote or list prefix there would
        // change its literal payload on the next parse.
        return codeSpan(node.value, heading, table).replace(
          /([!?][+=]+)\n(?=[A-Z])/gu,
          (_, operator) => operator + context.literalBreak,
        );
      case "html":
        if (heading && /[\r\n]/u.test(node.value))
          fail("PRESERVATION", "An ATX heading cannot contain multiline HTML.");
        return lines(node.value).join("\n");
      case "emphasis":
      case "strong":
      case "delete": {
        const marker =
          node.type === "strong"
            ? "**"
            : node.type === "delete"
              ? /^~~/u.test(raw)
                ? "~~"
                : "~"
              : emphasisMarker(parent);
        return marker + renderChildren(node, identifier) + marker;
      }
      case "footnoteReference":
        return raw;
      case "link":
      case "image":
      case "linkReference":
      case "imageReference": {
        const image = node.type.startsWith("image");
        const prefix = image ? "![" : "[";
        // GFM literal autolinks and authored angle autolinks preserve spelling.
        if (node.type === "link" && (!raw.startsWith("[") || !node.position))
          return raw || node.children.map(render).join("");
        const label = image
          ? imageLabel(raw)
          : renderChildren(
              node,
              identifier ||
                node.referenceType === "shortcut" ||
                node.referenceType === "collapsed",
            );
        if (node.referenceType === "shortcut") return prefix + label + "]";
        if (node.referenceType === "collapsed") return prefix + label + "][]";
        if (node.referenceType === "full") {
          const index = precedingLabel(raw, raw.length - 1);
          if (index < 0)
            fail("PRESERVATION", "Reference label has no authored brackets.");
          return prefix + label + "]" + raw.slice(index);
        }
        // Destinations and titles came from decoded values. Restore table
        // escaping on the resource only, leaving the authored label intact.
        const resource =
          escapedDestination(node.url, false) + titleSuffix(node.title);
        return (
          prefix +
          label +
          "](" +
          (table ? resource.replaceAll("|", "\\|") : resource) +
          ")"
        );
      }
      default:
        fail(
          "PRESERVATION",
          "No layout rule for inline node " + node.type + ".",
        );
    }
  };
  return children.map(render).join("");
}

function displayWidth(value) {
  let width = 0;
  for (const { segment } of segmenter.segment(value)) {
    if (/^[\p{M}\u200b-\u200f]$/u.test(segment)) continue;
    const point = segment.codePointAt(0);
    const wide =
      /\p{Emoji_Presentation}|\uFE0F/u.test(segment) ||
      (point >= 0x1100 &&
        (point <= 0x115f ||
          point === 0x2329 ||
          point === 0x232a ||
          (point >= 0x2e80 && point <= 0xa4cf) ||
          (point >= 0xac00 && point <= 0xd7a3) ||
          (point >= 0xf900 && point <= 0xfaff) ||
          (point >= 0xfe10 && point <= 0xfe6f) ||
          (point >= 0xff01 && point <= 0xff60) ||
          (point >= 0xffe0 && point <= 0xffe6) ||
          (point >= 0x20000 && point <= 0x3fffd)));
    width += wide ? 2 : 1;
  }
  return width;
}

function renderTable(text, table, context) {
  const widths = [];
  const rows = table.children.map((row) =>
    row.children.map((cell, index) => {
      const value = renderInlines(text, cell, {
        ...context,
        table: true,
      }).replace(horizontalEdges, "");
      const width = displayWidth(value);
      widths[index] = Math.max(widths[index] ?? 3, width);
      return { value, width };
    }),
  );
  const delimiter = rows[0].map((cell, column) => {
    const alignment = table.align[column];
    const left = alignment === "left" || alignment === "center" ? ":" : "";
    const right = alignment === "right" || alignment === "center" ? ":" : "";
    return (
      left + "-".repeat(widths[column] - left.length - right.length) + right
    );
  });
  const printed = rows.map((row) =>
    row.map(({ value, width }, column) => {
      const extra = widths[column] - width;
      const alignment = table.align[column];
      const left =
        alignment === "right"
          ? extra
          : alignment === "center"
            ? Math.floor(extra / 2)
            : 0;
      return " ".repeat(left) + value + " ".repeat(extra - left);
    }),
  );
  printed.splice(1, 0, delimiter);
  return printed.map((row) => "| " + row.join(" | ") + " |").join("\n");
}

function prefixRows(value, first, continuation, empty = "") {
  const rows = lines(value);
  return (
    first +
    rows[0] +
    rows
      .slice(1)
      .map((row) => "\n" + (row ? continuation + row : empty))
      .join("")
  );
}

/** Print the package layout from the parsed document. Sentence placement and
 * the independent preservation/convergence checks belong to the caller. */
export function printMarkdown(
  text,
  tree,
  { endOfLine = "lf", tabWidth = 2, sentenceView } = {},
) {
  let joins;
  function acceptsJoin(start, end) {
    joins ??= approvedJoins(text, tree, { endOfLine, ...sentenceView });
    return joins.get(start) === end;
  }
  const eolBytes =
    endOfLine === "crlf" || (endOfLine === "preserve" && text.includes("\r\n"))
      ? "\r\n"
      : "\n";
  function blocks(
    children,
    context,
    tight = false,
    document = false,
    listItem,
  ) {
    const output = [];
    let prior;
    let bullet = "-";
    for (const node of children) {
      if (prior && node.position.end.offset < prior.position.end.offset)
        fail("PRESERVATION", "Markdown blocks are out of source order.");
      if (
        prior?.type === "list" &&
        node.type === "list" &&
        prior.ordered &&
        node.ordered
      )
        fail(
          "PRESERVATION",
          "Canonical dots would merge adjacent ordered lists; consolidate them or add an explicit separating block.",
        );
      bullet =
        prior?.type === "list" &&
        !prior.ordered &&
        node.type === "list" &&
        !node.ordered
          ? bullet === "-"
            ? "*"
            : "-"
          : "-";
      if (prior) {
        const adjacent =
          node.position.start.line === prior.position.end.line + 1;
        const continuation =
          (tight && adjacent) ||
          (adjacent && prior.type === "paragraph" && node.type === "list") ||
          (prior.type === "definition" && node.type === "definition") ||
          (prior.type === "html" && node.type === "html" && adjacent);
        output.push(continuation ? "\n" : "\n\n");
      }
      const taskContinuation =
        !prior && listItem?.task && node.type === "paragraph"
          ? " ".repeat(listItem.task.length)
          : "";
      const blockContext = taskContinuation
        ? { ...context, taskContinuation }
        : context;
      const value = block(node, blockContext, bullet, document && !prior);
      if (!listItem) output.push(value);
      else if (prior) {
        const { indent } = listItem;
        const first = value && !value.startsWith("\n") ? indent : "";
        output.push(prefixRows(value, first, indent));
      } else {
        const { marker, task, width, indent } = listItem;
        // A leading fence opens at the marker's content column. Extra
        // indentation on its own rows would become part of the code value.
        const rowIndent = node.type === "code" ? " ".repeat(width) : indent;
        const firstValue = task + value;
        output.push(
          firstValue || children.length > 1
            ? prefixRows(firstValue, marker.padEnd(width), rowIndent)
            : marker,
        );
      }
      prior = node;
    }
    return output.join("");
  }

  function block(node, context, bullet, opening) {
    switch (node.type) {
      case "paragraph":
        if (
          displayLiteral(text, node) ||
          node.children.some((child) => !child.position)
        )
          return sourceOf(text, node, context.quotes, node);
        return renderInlines(text, node, context).replace(horizontalEdges, "");
      case "heading": {
        const value = node.children.some((child) => !child.position)
          ? recoveredHeading(sourceOf(text, node, context.quotes, node))
          : renderInlines(text, node, { ...context, heading: true });
        // A trailing, space-delimited hash run would be parsed as the
        // optional ATX closing sequence. Protect its first literal hash.
        const title = value
          .replace(horizontalEdges, "")
          .replace(/(^|[ \t])(#+)$/u, "$1\\$2");
        return "#".repeat(node.depth) + (title ? " " + title : "");
      }
      case "thematicBreak":
        if (context.listMarker)
          return context.listMarker === "*" ? "___" : "***";
        return opening ? "***" : "---";
      case "blockquote":
        return lines(
          blocks(node.children, {
            ...context,
            quotes: context.quotes + 1,
          }),
        )
          .map((row) => (row ? "> " + row : ">"))
          .join("\n");
      case "list":
        return node.children
          .map((item, index) => {
            const marker = node.ordered ? node.start + index + "." : bullet;
            // One space after the marker sets the item's content column.
            // Further blocks can add up to three columns before they
            // would be parsed as indented code.
            const width = marker.length + 1;
            // After a nested marker on the opening line, wider padding
            // could absorb the next sibling into the inner list.
            const continuation =
              item.children.length > 1 && item.children[0].type !== "list"
                ? Math.min(width + 3, Math.max(width, tabWidth))
                : width;
            const indent = " ".repeat(continuation);
            const task =
              item.checked === true
                ? "[x] "
                : item.checked === false
                  ? "[ ] "
                  : "";
            const value = blocks(
              item.children,
              { ...context, listMarker: marker },
              !item.spread,
              false,
              { marker, task, width, indent },
            );
            const prior = node.children[index - 1];
            const separator = !prior
              ? ""
              : prior.spread ||
                  item.position.start.line > prior.position.end.line + 1
                ? "\n\n"
                : "\n";
            return separator + (value || marker);
          })
          .join("");
      case "code": {
        const value = lines(node.value).join("\n");
        const language = node.lang
          ? node.lang + (node.meta ? " " + node.meta : "")
          : "";
        const fence = language.includes("\x60")
          ? "~".repeat(fenceWidth(value, 3, "~"))
          : "\x60".repeat(fenceWidth(value, 3));
        const emptyRow = node.position.end.line > node.position.start.line + 1;
        return (
          fence +
          language +
          "\n" +
          (value || emptyRow ? value + "\n" : "") +
          fence
        );
      }
      case "html":
        return lines(node.value).join("\n");
      case "yaml":
      case "toml":
      case "json":
        return lines(
          text.slice(node.position.start.offset, node.position.end.offset),
        ).join("\n");
      case "table":
        return renderTable(text, node, context);
      case "definition": {
        const raw = sourceOf(text, node, context.quotes);
        const label = definitionLabel(raw);
        return (
          label +
          " " +
          escapedDestination(node.url, true) +
          titleSuffix(node.title)
        );
      }
      case "footnoteDefinition": {
        const raw = sourceOf(text, node, context.quotes);
        const label = definitionLabel(raw);
        const value = blocks(node.children, { ...context, footnote: true });
        if (!value) return label;
        if (
          node.children.length === 1 &&
          node.children[0].type === "paragraph" &&
          !value.includes("\n")
        )
          return label + " " + value;
        return label + "\n" + prefixRows(value, "    ", "    ");
      }
      default:
        fail(
          "PRESERVATION",
          "No layout rule for block node " + node.type + ".",
        );
    }
  }

  // NUL is replaced during parsing. Choose a delimiter absent even from
  // raw source slices that the printer emits byte-for-byte.
  const literalBreak = text.includes("\0") ? "\0MQ_" + digest(text) : "\0";
  if (text.includes(literalBreak))
    fail("PRESERVATION", "Inline code delimiter collision.");
  const output = blocks(
    literalChildren(text, tree),
    {
      quotes: 0,
      literalBreak,
      acceptsJoin,
    },
    false,
    true,
  );
  return output
    ? (output.replaceAll(literalBreak, "\n") + "\n").replaceAll("\n", eolBytes)
    : "";
}
