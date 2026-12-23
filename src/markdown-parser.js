// SPDX-License-Identifier: AGPL-3.0-only
// Lines retain absolute UTF-16 offsets after each quote or list prefix is
// consumed. Tabs occupy one source character but up to four indent columns.
import { decodeMarkdown } from "./character-references.js";
import { normalizeIdentifier, parseInlines } from "./markdown-inlines.js";

function linesOf(source) {
  const lines = [];
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/gu)) {
    const start = starts.at(-1),
      end = match.index;
    lines.push(lineOf(source.slice(start, end), start, match[0]));
    starts.push(end + match[0].length);
  }
  if (starts.at(-1) < source.length)
    lines.push(lineOf(source.slice(starts.at(-1)), starts.at(-1), ""));
  function point(offset) {
    const n = segment(starts, offset);
    return { line: n + 1, column: offset - starts[n] + 1, offset };
  }
  return {
    lines,
    position: (from, to) => ({ start: point(from), end: point(to) }),
  };
}

function segment(starts, offset) {
  let low = 0,
    high = starts.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid;
  }
  return low;
}

function advance(column, ch) {
  return column + (ch === "\t" ? 4 - (column % 4) : 1);
}

function lineOf(raw, start, eol, column = 0, virtual = 0, inQuote = false) {
  let offset = 0,
    width = virtual;
  while (raw[offset] === " " || raw[offset] === "\t") {
    width = advance(column + width, raw[offset]) - column;
    offset++;
  }
  return {
    raw,
    start,
    end: start + raw.length,
    eol,
    column,
    virtual,
    inQuote,
    indent: width,
    head: start + offset,
    content: raw.slice(offset),
  };
}

function strip(line, columns) {
  let offset = 0,
    width = line.virtual;
  while (width < columns && line.start + offset < line.head) {
    width = advance(line.column + width, line.raw[offset]) - line.column;
    offset++;
  }
  return lineOf(
    line.raw.slice(offset),
    line.start + offset,
    line.eol,
    line.column + columns,
    Math.max(0, width - columns),
    line.inQuote,
  );
}

function after(line, marker) {
  const index = line.head - line.start + marker;
  return lineOf(
    line.raw.slice(index),
    line.start + index,
    line.eol,
    line.column + line.indent + marker,
    0,
    line.inQuote,
  );
}

function joinLines(lines) {
  return lines
    .map(
      ({ raw, eol, virtual }, i) =>
        " ".repeat(virtual) + raw + (i + 1 < lines.length ? eol : ""),
    )
    .join("");
}

// Store only the prefix extents actually removed by the container parser.
// Public tree fields and decoded inline values carry no hidden coordinates.
const prefixes = new WeakMap();
const taskSeparators = new WeakMap();

// A task-only marker owns its whole line ending and the container prefix
// on the next line, even when the public GFM position starts inside CRLF.
export function taskSeparator(node) {
  return taskSeparators.get(node);
}

// GFM positions describe the parsed tree. An edit or mask must start at
// the authored content after the entire task separator, even across CRLF.
export function contentStart(node) {
  return taskSeparator(node)?.end ?? node.position.start.offset;
}

export function continuationStart(block, lineStart) {
  const task = taskSeparator(block);
  if (task?.lineStart === lineStart) return task.end;
  return prefixes.get(block)?.get(lineStart) ?? lineStart;
}

function inlines(node, lines, ctx, table = false) {
  const offsets = [],
    starts = [],
    slices = [];
  let length = 0,
    removed;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const start = i ? line.start : line.head;
    if (i) {
      const previous = lines[i - 1];
      const lineStart = previous.end + previous.eol.length;
      if (start > lineStart) (removed ??= new Map()).set(lineStart, start);
    }
    // A tab crossing a container boundary contributes its remaining
    // columns to a literal even though it occupies just one source unit.
    let part =
      (i ? " ".repeat(line.virtual) : "") + line.raw.slice(start - line.start);
    if (i + 1 === lines.length) part = part.replace(/[ \t]+$/u, "");
    else part += line.eol;
    offsets.push(start);
    starts.push(length);
    slices.push(part);
    length += part.length;
  }
  if (removed) prefixes.set(node, removed);
  function authored(at, end) {
    const index = segment(starts, end ? at - 1 : at);
    return (
      offsets[index] +
      Math.max(0, at - starts[index] - (index ? lines[index].virtual : 0))
    );
  }
  const position = (from, to) =>
    ctx.position(authored(from, false), authored(to, true));
  ctx.pending.push(() => {
    node.children = parseInlines(slices.join(""), {
      position,
      columnAt: (at) => lines[segment(starts, at)].column,
      definitions: ctx.definitions,
      footnotes: ctx.footnotes,
      table,
    });
  });
}

const thematic =
  /^(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,})[ \t]*$/u;
const atx = /^(#{1,6})(?=[ \t]|$)/u;
const underline = /^(=+|-+)[ \t]*$/u;
const footnote = /^\[\^((?:\\[\[\]\\]|[^\s[\]\\]|\\(?![\[\]\\])){1,999})\]:/u;
// HTML tag names fold ASCII case only. Unicode case folding also accepts
// letters such as long s, turning ordinary prose into an HTML block.
const tagBlock =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \t>]|\/>|$)/i;
const singleTag =
  /^<(?:\/[a-z][\da-z-]*[ \t]*|[a-z][\da-z-]*(?:[ \t]+[a-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|[^"'\x60<>= \t]+))?)*[ \t]*\/?)>[ \t]*$/i;

const contains = (end) => (line) => line.includes(end);

/** Does this line start an HTML block? Return the test for its last line, or
 * true if a blank line ends it. CommonMark ends a comment only at "-->", even
 * though a browser also accepts "--!>". */
function htmlBlock(value, interrupt) {
  if (value[0] !== "<") return;
  if (/^<(?:script|pre|style|textarea)(?=[ \t>]|$)/i.test(value))
    return (line) => /<\/(?:script|pre|style|textarea)>/i.test(line);
  if (value.startsWith("<!--")) return contains("-->");
  if (value.startsWith("<?")) return contains("?>");
  if (value.startsWith("<![CDATA[")) return contains("]]>");
  if (/^<![a-z]/i.test(value)) return contains(">");
  if (tagBlock.test(value) || (!interrupt && singleTag.test(value)))
    return true;
}

function fenceStart(content) {
  const match = /^(\x60{3,}|~{3,})(.*)$/u.exec(content);
  if (match && !(match[1][0] === "\x60" && match[2].includes("\x60")))
    return match;
}

function listMarker(line) {
  if (line.indent >= 4) return;
  const match = /^(\d{1,9}[.)]|[*+-])(?=[ \t]|$)/u.exec(line.content);
  if (!match || thematic.test(line.content)) return;
  const mark = match[1],
    ordered = mark.length > 1;
  const rest = after(line, mark.length);
  const padding =
    rest.indent >= 1 && rest.indent <= 4 && rest.content ? rest.indent : 1;
  return {
    ordered,
    bullet: mark.at(-1),
    number: ordered ? Number.parseInt(mark, 10) : null,
    width: line.indent + mark.length + padding,
    rest: strip(rest, padding),
  };
}

/** A prospective line can open a definition before any reference resolves. */
export function opensFootnoteDefinition(source, offset) {
  return source.startsWith("[^", offset) && footnote.test(source.slice(offset));
}

/** Continuation rows inherit four columns, independent of the label spelling. */
export function footnoteContinuation(prefix) {
  const start = prefix.indexOf("[^");
  if (start < 0) return prefix;
  const match = footnote.exec(prefix.slice(start));
  if (!match) return prefix;
  const rest = prefix.slice(start + match[0].length).replace(/^[ \t]+/u, "");
  return prefix.slice(0, start) + "    " + rest;
}

/** Only an opening inline element can safely follow a new prose break. */
export function canContinueWithHtml(raw) {
  return (
    /^<[a-zA-Z]/u.test(raw) && !htmlBlock(raw.split(/[\r\n]/u, 1)[0], true)
  );
}

function startsBlock(line, interrupt = true) {
  if (!line.content) return true;
  if (line.indent >= 4) return !interrupt;
  const s = line.content;
  if (
    s[0] === ">" ||
    atx.test(s) ||
    thematic.test(s) ||
    fenceStart(s) ||
    footnote.test(s) ||
    htmlBlock(s, interrupt)
  )
    return true;
  const list = listMarker(line);
  return (
    !!list &&
    (!interrupt ||
      ((!list.ordered || list.number === 1) && !!list.rest.content))
  );
}

/** Could this line of prose start or restyle a block at the margin? The
 * parser admitted it as prose because of its indentation, or because the row
 * above it has a different number of cells. */
export function needsIndent(content) {
  if (!content) return false;
  const line = lineOf(content, 0, "");
  return (
    startsBlock(line) ||
    underline.test(content) ||
    Boolean(columnAlignments(line))
  );
}

// Track the current leaf while collecting containers. A missing list
// indent or quote prefix can continue a paragraph, never an unfinished
// literal, table or heading. Consume each prefix once on demand.
// A line already marked lazy was admitted for the innermost open
// paragraph by an ancestor. Its descendants must not rescan their prefixes.
function continuation() {
  let index = 0,
    mode,
    previous,
    literal;
  const prefixes = [];
  // A definition can span its own destination, label and title lines.
  // Retain a possible definition prefix until an underline makes the
  // distinction from a paragraph observable.
  let definitions;
  function prose(line) {
    if (mode !== "paragraph")
      definitions = line.content.startsWith("[") ? [] : undefined;
    mode = "paragraph";
    previous = line;
    definitions?.push(line);
  }
  return (body) => {
    for (; index < body.length; index++) {
      let line = body[index];
      if (line.lazy) {
        // A lazy row can itself head a table when the next delimiter
        // belongs to this container. It also displaces the prior row.
        literal = literalState(undefined, line);
        if (literal === undefined) prose(line);
        else mode = previous = undefined;
        continue;
      }
      let depth = 0;
      for (const prefix of prefixes) {
        if (prefix === ">") {
          if (line.indent >= 4 || !line.content.startsWith(">")) break;
          const rest = after(line, 1);
          line = strip(rest, Math.min(1, rest.indent));
        } else {
          if (prefix.empty && !line.content) break;
          if (line.indent < prefix.width && line.content) break;
          prefix.empty = false;
          line = strip(line, prefix.width);
        }
        depth++;
      }
      if (depth < prefixes.length) {
        if (
          mode === "paragraph" &&
          !startsBlock(line) &&
          !listMarker(line) &&
          (line.indent >= 4 || !htmlBlock(line.content, false))
        ) {
          prose({ ...line, lazy: true });
          continue;
        }
        prefixes.length = depth;
        mode = literal = previous = undefined;
      }
      if (literal) {
        literal = literalState(literal, line);
        continue;
      }
      if (mode === "table" && !startsBlock(line, false)) continue;
      if (mode === "paragraph") {
        if (
          line.indent < 4 &&
          underline.test(line.content) &&
          !definitionsOnly(definitions)
        ) {
          mode = previous = undefined;
          continue;
        }
        if (!startsBlock(line)) {
          if (previous && tableHeader([previous, line], 0)) mode = "table";
          else {
            if (line.indent < 4 && underline.test(line.content))
              definitions = undefined;
            prose(line);
          }
          continue;
        }
      }
      mode = previous = undefined;
      while (line.content && line.indent < 4) {
        if (line.content.startsWith(">")) {
          prefixes.push(">");
          const rest = after(line, 1);
          line = strip(rest, Math.min(rest.indent, 1));
          continue;
        }
        const marker = listMarker(line);
        if (marker) {
          prefixes.push({ width: marker.width, empty: !marker.rest.content });
          line = marker.rest;
          continue;
        }
        const note = footnote.exec(line.content);
        if (note) {
          prefixes.push({ width: 4, empty: false });
          const rest = after(line, note[0].length);
          line = strip(rest, rest.indent);
          continue;
        }
        break;
      }
      literal = literalState(undefined, line);
      if (literal === undefined && !startsBlock(line, false)) {
        prose(line);
      }
    }
    return mode === "paragraph";
  };
}

function definitionsOnly(lines) {
  if (!lines?.length) return false;
  const preview = { definitions: new Set(), position: () => undefined };
  for (let i = 0; i < lines.length;) {
    if (lines[i].content[0] !== "[") return false;
    const match = definition(lines, i, preview);
    if (!match) return false;
    i = match.next;
  }
  return true;
}

/** Reuse the block parser before a break could turn prose into a reference. */
export function completesDefinition(source, start, end) {
  if (source[start] !== "[") return false;
  const prefix = source.slice(start, end);
  return prefix.includes("]:") && definitionsOnly(linesOf(prefix).lines);
}

function closesFence(row, marker) {
  return (
    row.indent < 4 &&
    row.content.startsWith(marker) &&
    /^(?:\x60+|~+)[ \t]*$/u.test(row.content)
  );
}

// Only prose may continue across a missing list indent or quote prefix,
// even when the last line of a multiline literal looks like ordinary prose.
// A false state marks the closing line itself.
function literalState(state, line) {
  if (state?.marker) return closesFence(line, state.marker) ? false : state;
  if (state?.close === true) return line.content ? state : undefined;
  if (state?.close) return state.close(line.raw) ? false : state;
  if (line.indent >= 4) return;
  const marker = fenceStart(line.content)?.[1];
  if (marker) return { marker };
  const close = htmlBlock(line.content, false);
  if (close) return close !== true && close(line.raw) ? false : { close };
}

function finishLiteral(body, literal, following, ctx, quoted) {
  if (!literal || literal.close === true) return;
  const last = body.at(-1);
  // A nested container can finish precisely where an outer one ends.
  following ??= ctx.lines[ctx.position(last.end, last.end).end.line];
  const container =
    following &&
    ((following.indent < 4 && following.content.startsWith(">")) ||
      listMarker(following));
  last.literalEol =
    !!container ||
    (!quoted && !last.inQuote && last.end + last.eol.length === ctx.length);
}

function quote(lines, index, ctx) {
  const canContinue = continuation();
  const body = [];
  let next = index,
    literal;
  while (next < lines.length) {
    const line = lines[next];
    if (line.indent < 4 && line.content.startsWith(">")) {
      const rest = after(line, 1);
      const inner = strip(rest, Math.min(rest.indent, 1));
      inner.quoted = true;
      inner.inQuote = true;
      literal = literalState(literal, inner);
      body.push(inner);
    } else if (
      !startsBlock(line) &&
      !listMarker(line) &&
      (line.lazy || canContinue(body))
    ) {
      body.push({ ...line, lazy: true });
    } else break;
    next++;
  }
  finishLiteral(body, literal, lines[next], ctx, true);
  const end = body.at(-1);
  const node = {
    type: "blockquote",
    children: [],
    position: ctx.position(
      lines[index].head,
      lines[next]?.inQuote && listMarker(lines[next])
        ? lines[next].start
        : end.end + (end.literalEol ? end.eol.length : 0),
    ),
  };
  ctx.finished.push(() => {
    const final = node.children.at(-1)?.position.end;
    if (final?.offset > node.position.end.offset) node.position.end = final;
  });
  ctx.blocks.push({ lines: body, node });
  return { node, next };
}

function itemBody(lines, index, width, first, ctx, footnoteBody = false) {
  const canContinue = continuation();
  const body = [first];
  let literal = literalState(undefined, first);
  let next = index + 1,
    blank = !first.content;
  while (next < lines.length) {
    const line = lines[next];
    if (!line.content) {
      if (!footnoteBody && blank && body.length === 1) {
        while (next < lines.length && !lines[next].content) next++;
        break;
      }
      blank = true;
      body.push(strip(line, width));
    } else if (!line.lazy && line.indent >= width) {
      // If an outer quote or item prefix was absent, the indentation
      // belongs to the lazy line. It cannot satisfy an inner list marker.
      const inner = strip(line, width);
      blank = false;
      body.push(inner);
    } else if (
      !blank &&
      !startsBlock(line) &&
      !listMarker(line) &&
      (line.lazy || canContinue(body))
    ) {
      body.push({ ...line, lazy: true });
    } else break;
    literal = literalState(literal, body.at(-1));
    next++;
  }
  finishLiteral(body, literal, lines[next], ctx, false);
  if (!literal || literal.close === true)
    while (body.length > 1 && !body.at(-1).content) body.pop();
  return { body, next };
}

function listBlock(lines, index, first, ctx) {
  const node = {
    type: "list",
    ordered: first.ordered,
    start: first.number,
    spread: false,
    children: [],
  };
  let next = index,
    marker = first;
  while (marker?.bullet === first.bullet) {
    const start = next;
    const item = itemBody(lines, start, marker.width, marker.rest, ctx);
    next = item.next;
    marker = next < lines.length ? listMarker(lines[next]) : undefined;
    const tail = item.body.at(-1);
    const end = tail.literalEol
      ? marker?.bullet === first.bullet
        ? marker.rest.start
        : tail.end + tail.eol.length
      : tail.end;
    const child = {
      type: "listItem",
      spread: false,
      checked: null,
      children: [],
      position: ctx.position(lines[start].head, end),
    };
    ctx.blocks.push({ lines: item.body, node: child });
    node.children.push(child);
    ctx.finished.push(() => {
      const final = child.children.at(-1)?.position.end;
      if (final?.offset > child.position.end.offset) child.position.end = final;
      if (child.position.end.offset > node.position.end.offset)
        node.position.end = child.position.end;
    });
    if (marker?.bullet === first.bullet && next > start + item.body.length)
      node.spread = true;
  }
  // Empty quote continuations may close a nested list after its last item.
  let end = node.children.at(-1).position.end.offset;
  if (
    next > index + 1 &&
    !lines[next - 1].content &&
    lines[next - 1].quoted &&
    next < lines.length
  )
    end = lines[next - 1].end;
  node.position = ctx.position(lines[index].head, end);
  return { node, next };
}

function codeBlock(lines, index, fence, ctx, afterQuote = false) {
  const line = lines[index];
  const node = { type: "code", lang: null, meta: null };
  let next = index;
  if (fence) {
    const [, marker, info] = fence;
    const header = /^[ \t]*([^ \t]+)(?:[ \t]+([^ \t].*))?/u.exec(info);
    if (header) {
      node.lang = decodeMarkdown(header[1]);
      if (header[2]) node.meta = decodeMarkdown(header[2]);
    }
    next++;
    const body = [];
    while (next < lines.length) {
      const row = lines[next];
      if (closesFence(row, marker)) break;
      body.push(strip(row, line.indent));
      next++;
    }
    node.value = joinLines(body);
    const closed = next < lines.length;
    if (closed) next++;
    const last = lines[next - 1];
    node.position = ctx.position(
      line.head,
      last.end +
        (!closed &&
        (last.literalEol ?? last.end + last.eol.length === ctx.length)
          ? last.eol.length
          : 0),
    );
  } else {
    while (
      next < lines.length &&
      (!afterQuote || next === index) &&
      (!lines[next].content || lines[next].indent >= 4)
    )
      next++;
    while (lines[next - 1].indent < 4) next--;
    node.value = joinLines(
      lines.slice(index, next).map((row) => strip(row, 4)),
    ).replace(/(?:\r\n|\r|\n)$/u, "");
    node.position = ctx.position(line.start, lines[next - 1].end);
  }
  return { node, next };
}

function html(lines, index, close, ctx) {
  let next = index;
  while (next < lines.length) {
    const line = lines[next];
    if (close === true && !line.content) break;
    next++;
    if (close !== true && close(line.raw)) break;
  }
  const last = lines[next - 1];
  const trailing =
    close !== true &&
    !close(last.raw) &&
    (last.literalEol ?? last.end + last.eol.length === ctx.length)
      ? last.eol
      : "";
  return {
    node: {
      type: "html",
      value: joinLines(lines.slice(index, next)) + trailing,
      position: ctx.position(lines[index].start, last.end + trailing.length),
    },
    next,
  };
}

// Keep the separator on the left edge of the following cell. The first
// and last cells own the optional outer pipes and final whitespace.
function cells(line) {
  const text = line.content;
  const pipes = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "|") pipes.push(i);
  }
  const boundaries = pipes.filter((i) => i > 0);
  if (
    pipes.length &&
    pipes.at(-1) > 0 &&
    /^[ \t]*$/u.test(text.slice(pipes.at(-1) + 1))
  )
    boundaries.pop();
  boundaries.push(text.length);
  let offset = 0;
  return boundaries.map((end) => {
    const start = offset;
    offset = end;
    const first = start + (text[start] === "|" ? 1 : 0);
    const last =
      end === text.length &&
      pipes.at(-1) >= first &&
      /^[ \t]*$/u.test(text.slice(pipes.at(-1) + 1))
        ? pipes.at(-1)
        : end;
    return {
      start: line.head + start,
      end: line.head + end,
      line: lineOf(text.slice(first, last), line.head + first, ""),
    };
  });
}

// Read the row that separates a table's header from its body. Each cell holds
// only dashes, with a colon on the side to which the column aligns.
function columnAlignments(row) {
  if (!/^[|:\-][|:\- \t]*$/u.test(row.content) || !/[|:]/u.test(row.content))
    return;
  const align = [];
  for (const cell of cells(row)) {
    const s = cell.line.content.trimEnd();
    if (!/^:?-+:?$/u.test(s)) return;
    align.push(
      s.startsWith(":")
        ? s.endsWith(":")
          ? "center"
          : "left"
        : s.endsWith(":")
          ? "right"
          : null,
    );
  }
  return align;
}

function tableHeader(lines, index) {
  const head = lines[index],
    row = lines[index + 1];
  if (
    !row ||
    head.indent >= 4 ||
    row.indent >= 4 ||
    row.lazy ||
    listMarker(row)
  )
    return;
  const align = columnAlignments(row);
  if (align?.length === cells(head).length) return align;
}

function table(lines, index, align, ctx) {
  const children = [];
  let next = index;
  do {
    const row = lines[next];
    const columns = cells(row).map(({ start, end, line }) => {
      const node = {
        type: "tableCell",
        children: [],
        position: ctx.position(start, end),
      };
      inlines(node, [line], ctx, true);
      return node;
    });
    children.push({
      type: "tableRow",
      children: columns,
      position: ctx.position(row.head, row.end),
    });
    next += next === index ? 2 : 1;
  } while (next < lines.length && !startsBlock(lines[next], false));
  return {
    node: {
      type: "table",
      align,
      children,
      position: ctx.position(lines[index].head, lines[next - 1].end),
    },
    next,
  };
}

// Definitions may span a label, a destination on the next line, and a
// quoted title. Only consume a second-line title if it is complete.
function definition(lines, index, ctx) {
  const continues = (index) => {
    const line = lines[index];
    return (
      line &&
      !startsBlock(line) &&
      !(!line.lazy && line.indent < 4 && underline.test(line.content)) &&
      !tableHeader(lines, index)
    );
  };
  const first = lines[index];
  let label = "",
    i = index,
    rest = first.content.slice(1);
  for (;;) {
    const match = /^(?:\\.|[^\[\]\\]|\\$)*/u.exec(rest)[0];
    label += match;
    if (label.length > 1998) return;
    rest = rest.slice(match.length);
    if (rest.startsWith("]:")) break;
    if (rest || !continues(i + 1)) return;
    label += lines[i].eol;
    rest = lines[++i].raw;
  }
  const identifier = normalizeIdentifier(label);
  if (!identifier || [...label].length > 999) return;
  rest = rest.slice(2).replace(/^[ \t]+/u, "");
  if (!rest) {
    if (!continues(i + 1)) return;
    rest = lines[++i].content;
  }
  let destination = "";
  if (rest[0] === "<") {
    const match = /^<((?:\\.|[^<>\\])*)>/u.exec(rest);
    if (!match) return;
    destination = match[1];
    rest = rest.slice(match[0].length);
  } else {
    let depth = 0,
      j = 0;
    for (; j < rest.length; j++) {
      if (rest[j] === "\\" && /[()\\]/u.test(rest[j + 1])) {
        j++;
        continue;
      }
      if (rest[j] === "(") depth++;
      if (rest[j] === ")" && --depth < 0) return;
      if (/[\x00-\x20\x7f]/u.test(rest[j])) break;
    }
    if (!j || depth) return;
    destination = rest.slice(0, j);
    rest = rest.slice(j);
  }
  if (rest && !/^[ \t]/u.test(rest)) return;
  rest = rest.replace(/^[ \t]+/u, "");
  const same = !!rest;
  let title = null;
  let row = same ? i : i + 1;
  let part = same ? rest : continues(row) ? lines[row].content : undefined;
  const opener = part?.[0];
  if (opener === '"' || opener === "'" || opener === "(") {
    const end = opener === "(" ? ")" : opener;
    let value = "";
    outer: for (let column = 1; ;) {
      for (; column < part.length; column++) {
        const ch = part[column];
        if (ch === end) {
          if (/^[ \t]*$/u.test(part.slice(column + 1))) {
            i = row;
            title = decodeMarkdown(value);
          }
          break outer;
        }
        if (ch === "(" && opener === "(") break outer;
        if (ch === "\\" && column + 1 < part.length) value += part[column++];
        value += part[column];
      }
      if (!continues(row + 1)) break;
      value += lines[row].eol;
      part = lines[++row].content;
      column = 0;
    }
  }
  if (title === null && same) return;
  ctx.definitions.add(identifier);
  return {
    node: {
      type: "definition",
      identifier,
      label: decodeMarkdown(label),
      title: title || null,
      url: decodeMarkdown(destination),
      position: ctx.position(first.head, lines[i].end),
    },
    next: i + 1,
  };
}

function footnoteDefinition(lines, index, marker, ctx) {
  const line = lines[index],
    raw = after(line, marker[0].length);
  const { body, next } = itemBody(
    lines,
    index,
    4,
    strip(raw, raw.indent),
    ctx,
    true,
  );
  const identifier = normalizeIdentifier(marker[1]);
  ctx.footnotes.add(identifier);
  const node = {
    type: "footnoteDefinition",
    identifier,
    label: decodeMarkdown(marker[1]),
    children: [],
    position: ctx.position(line.head, body.at(-1).end),
  };
  ctx.blocks.push({ lines: body, node });
  return { node, next };
}

function paragraph(lines, index, parent, ctx) {
  let next = index + 1,
    depth = 0;
  while (next < lines.length) {
    const line = lines[next];
    if (!line.lazy && line.indent < 4 && underline.test(line.content)) {
      depth = line.content.startsWith("=") ? 1 : 2;
      break;
    }
    if (
      startsBlock(line) ||
      (line.lazy && line.indent < 4 && htmlBlock(line.content, false)) ||
      (line.indent < 4 && tableHeader(lines, next))
    )
      break;
    next++;
  }
  const body = lines.slice(index, next);
  if (depth) next++;
  const first = body[0];
  let separator;
  if (!depth && parent.type === "listItem" && !parent.children.length) {
    const task = /^\[([ \txX])\](?:[ \t]|$)/u.exec(first.content);
    if (task && (first.content.slice(3).trim() || body.length > 1)) {
      parent.checked = task[1].toLowerCase() === "x";
      if (/^ {2,}$/u.test(first.content.slice(3))) {
        const rest = after(first, 3);
        body[0] = { ...rest, head: rest.start };
      } else if (/^[ \t]*$/u.test(first.content.slice(3))) {
        separator = Object.freeze({
          start: first.end,
          lineStart: first.end + first.eol.length,
          end: body[1].head,
        });
        body.shift();
      } else {
        const rest = after(first, 4);
        body[0] = { ...rest, head: rest.start };
      }
    }
  }
  const node = {
    type: depth ? "heading" : "paragraph",
    children: [],
    position: ctx.position(body[0].head, lines[next - 1].end),
  };
  if (depth) node.depth = depth;
  if (depth) {
    // Consecutive definitions belong to the same setext source block.
    for (let i = parent.children.length - 1; i >= 0; i--) {
      const prior = parent.children[i];
      if (
        prior.type !== "definition" ||
        prior.position.end.line + 1 !== node.position.start.line
      )
        break;
      node.position.start = prior.position.start;
    }
  }
  if (separator) taskSeparators.set(node, separator);
  inlines(node, body, ctx);
  if (body[0] !== first)
    ctx.pending.push(() => {
      // When no initial text node absorbed task padding, the parent range
      // still includes the task marker, but its inline children never do.
      const child = node.children[0];
      if (child?.type !== "text")
        node.position.start = ctx.position(first.head, first.head).start;
      else if (separator && child.position) {
        // A task ending its physical line consumes one separator character.
        const start = ctx.position(first.end, first.end).start;
        start.offset++;
        start.column++;
        child.position.start = node.position.start = start;
        child.value = first.eol.slice(1) + child.value;
        taskSeparators.set(child, separator);
      }
    });
  return { node, next };
}

function block(lines, index, parent, ctx) {
  const line = lines[index],
    s = line.content;
  if (line.indent >= 4) {
    if (
      index &&
      lines[index - 1].content &&
      parent.children.at(-1)?.type === "definition"
    ) {
      if (s.startsWith("[")) {
        const result = definition(lines, index, ctx);
        if (result) return result;
      }
      return paragraph(lines, index, parent, ctx);
    }
    // Without an intervening blank the first indented row closes the
    // preceding quote. The subsequent block has a new source boundary.
    return codeBlock(
      lines,
      index,
      null,
      ctx,
      parent.children.at(-1)?.type === "blockquote" &&
        !!lines[index - 1]?.content,
    );
  }
  if (s[0] === ">") return quote(lines, index, ctx);
  const fence = fenceStart(s);
  if (fence) return codeBlock(lines, index, fence, ctx);
  const continuedDefinition =
    !line.lazy &&
    index > 0 &&
    lines[index - 1].content &&
    parent.children.at(-1)?.type === "definition";
  // A delimiter interrupts a preceding definition block before the
  // next line is reconsidered as standalone HTML or a table header.
  const close = htmlBlock(s, continuedDefinition && !tableHeader(lines, index));
  if (close) return html(lines, index, close, ctx);
  const position = ctx.position(line.head, line.end);
  const heading = atx.exec(s);
  if (heading) {
    const depth = heading[1].length;
    const node = { type: "heading", depth, children: [], position };
    const raw = s.slice(depth).replace(/[ \t]+#+[ \t]*$/u, "");
    inlines(node, [lineOf(raw, line.head + depth, "")], ctx);
    return { node, next: index + 1 };
  }
  if (thematic.test(s))
    return { node: { type: "thematicBreak", position }, next: index + 1 };
  const marker = listMarker(line);
  if (marker && (!continuedDefinition || startsBlock(line)))
    return listBlock(lines, index, marker, ctx);
  const note = footnote.exec(s);
  if (note) return footnoteDefinition(lines, index, note, ctx);
  const align = tableHeader(lines, index);
  if (align) return table(lines, index, align, ctx);
  if (s[0] === "[") {
    const result = definition(lines, index, ctx);
    if (result) return result;
  }
  return paragraph(lines, index, parent, ctx);
}

function frontmatter(root, lines, mode, ctx) {
  if (!mode || !lines.length) return 0;
  const boundary = mode === "toml" ? /^\+\+\+[ \t]*$/u : /^---[ \t]*$/u;
  if (!boundary.test(lines[0].raw)) return 0;
  for (let i = 1; i < lines.length; i++) {
    if (boundary.test(lines[i].raw)) {
      root.children.push({
        type: mode,
        value: joinLines(lines.slice(1, i)),
        position: ctx.position(0, lines[i].end),
      });
      return i + 1;
    }
  }
  return 0;
}

/** Resolve every label before parsing inline references. Use an explicit
 * container stack so deep block nesting does not grow the JS call stack. */
export function parse(text, syntax = { frontmatter: "yaml" }) {
  const source = text.replace(/^\ufeff/u, "").replaceAll("\0", "\ufffd");
  const { lines, position } = linesOf(source);
  const root = {
    type: "root",
    children: [],
    position: position(0, source.length),
  };
  const ctx = {
    position,
    length: source.length,
    lines,
    definitions: new Set(),
    footnotes: new Set(),
    blocks: [],
    pending: [],
    finished: [],
  };
  ctx.blocks.push({
    node: root,
    lines,
    start: frontmatter(root, lines, syntax.frontmatter, ctx),
  });
  while (ctx.blocks.length) {
    const { node, lines: body, start = 0 } = ctx.blocks.pop();
    let index = start,
      blank = false;
    while (index < body.length) {
      if (!body[index].content) {
        index++;
        blank = true;
        continue;
      }
      if (blank && node.type === "listItem" && node.children.length)
        node.spread = true;
      const result = block(body, index, node, ctx);
      node.children.push(result.node);
      index = result.next;
      blank = !body[index - 1].content;
    }
  }
  for (const resolve of ctx.pending) resolve();
  for (const finish of ctx.finished.reverse()) finish();
  return root;
}
