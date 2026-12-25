// SPDX-License-Identifier: AGPL-3.0-only
import { literalChildren } from "./literal-protection.js";
import { diagnosticPosition, recoveredProseRange } from "./markdown-inlines.js";
import { continuationStart } from "./markdown-parser.js";
export const opaqueBlocks = new Set([
  "heading",
  "table",
  "code",
  "html",
  "yaml",
  "toml",
  "json",
  "definition",
]);

const styledText = new Set(["strong", "emphasis", "delete", "link"]);

function styledContent(node) {
  // Only a full reference keeps its identifier separate from visible text.
  return (
    styledText.has(node.type) ||
    (node.type === "linkReference" && node.referenceType === "full")
  );
}

/** Recovered text needs exact spelling after removing only parser-proved
 * indentation. An escape, entity or unmatched source byte denies the edit. */
export function sentencePosition(text, node, block) {
  if (node.position) return node.position;
  const range = recoveredProseRange(node);
  if (!range) return;
  const { start, end } = range;
  const raw = text.slice(start.offset, end.offset);
  if (raw === node.value) return range;
  if (!block || !/[\n\r]/u.test(raw)) return;
  let at = start.offset,
    decoded = 0;
  for (const match of raw.matchAll(/\r\n?|\n/gu)) {
    const after = start.offset + match.index + match[0].length;
    if (!node.value.startsWith(text.slice(at, after), decoded)) return;
    decoded += after - at;
    at = continuationStart(block, after);
    if (
      at < after ||
      at > end.offset ||
      !/^[ \t]*$/u.test(text.slice(after, at))
    )
      return;
  }
  if (node.value.slice(decoded) === text.slice(at, end.offset)) return range;
}

/** Walk prose in source order, treating paired HTML code as one literal at
 * every depth. Leave recovered text for the caller's source proof. */
export function* textLeaves(text, parent) {
  const nested = parent.type !== "paragraph";
  if (nested && !styledContent(parent)) return;
  const stack = [{ children: literalChildren(text, parent), index: 0 }];
  while (stack.length) {
    const frame = stack.at(-1);
    if (frame.index === frame.children.length) {
      stack.pop();
      continue;
    }
    const child = frame.children[frame.index++];
    if (styledContent(child))
      stack.push({ children: literalChildren(text, child), index: 0 });
    else if (child.type === "text")
      yield {
        child,
        sibling: frame.children[frame.index],
        nested: nested || stack.length > 1,
      };
  }
}

/** In either traversal direction, only horizontal indentation after a
 * physical break can bridge a leaf and its parsed successor. */
export function leafEnd(text, right, sibling) {
  // A recovered sibling can bound the gap without granting edit access
  // to the sibling itself. Only sentencePosition can authorize a leaf.
  if (!sibling) return right;
  const start = diagnosticPosition(sibling)?.start.offset ?? right;
  return start > right &&
    /[\r\n]/u.test(text[right - 1]) &&
    /^[ \t]*$/u.test(text.slice(right, start))
    ? start
    : right;
}

export function* paragraphs(tree, omitted) {
  const pending = [{ node: tree, quotes: 0 }];
  let occurrence = 0;
  while (pending.length) {
    const { node, quotes, task } = pending.pop();
    const slot = occurrence++;
    if (node.type === "paragraph") yield { node, quotes, task, slot };
    else if (!opaqueBlocks.has(node.type)) {
      for (let index = (node.children?.length ?? 0) - 1; index >= 0; index--)
        if (node !== tree || !omitted?.has(index))
          pending.push({
            node: node.children[index],
            task:
              index === 0 &&
              node.type === "listItem" &&
              typeof node.checked === "boolean",
            quotes: quotes + Number(node.type === "blockquote"),
          });
    }
  }
}

// Source positions fit within one JavaScript string. Store ordered source
// extents off the object heap and materialize an entry only when consumed.
export class OffsetTable {
  constructor() {
    this.pages = [];
    this.length = 0;
  }
  add(first, second, tag = 0) {
    const index = this.length++,
      slot = index % 2048;
    if (slot === 0) this.pages.push(new Uint32Array(index === 0 ? 12 : 6144));
    const number = Math.floor(index / 2048);
    let page = this.pages[number];
    if (3 * slot === page.length) {
      const grown = new Uint32Array(page.length * 2);
      grown.set(page);
      page = this.pages[number] = grown;
    }
    page[3 * slot] = first;
    page[3 * slot + 1] = second;
    page[3 * slot + 2] = tag;
  }
  at(index, field) {
    return this.pages[Math.floor(index / 2048)][(index % 2048) * 3 + field];
  }
  *values() {
    for (let i = 0; i < this.length; i++) {
      const start = this.at(i, 0),
        end = this.at(i, 1);
      yield this.at(i, 2) ? { start, end, authoredGap: true } : { start, end };
    }
  }
}

function horizontal(char) {
  return char === " " || char === "\t";
}

/** Return the space after a list-shaped number that the printer must keep
 * inside a prose line. A second split can leave the number on its own row. */
export function numericContinuation(text, start) {
  let end = start;
  while (end - start < 9 && text[end] >= "0" && text[end] <= "9") end++;
  return end > start &&
    (text[end] === "." || text[end] === ")") &&
    horizontal(text[end + 1])
    ? end + 1
    : -1;
}

function bisectsCRLF(text, offset) {
  return text[offset - 1] === "\r" && text[offset] === "\n";
}

// The parser determines which physical continuations belong to the same
// paragraph. A renderer may peel an entire admitted container indentation.
export function consumeLinePrefix(text, cursor, end, quoteDepth, block) {
  if (block) cursor = Math.min(end, continuationStart(block, cursor));
  // Definitions and direct source-only callers lack an inline block.
  else
    for (let quote = 0; quote < quoteDepth && cursor < end; quote++) {
      let marker = cursor;
      while (marker < end && horizontal(text[marker])) marker++;
      if (text[marker] !== ">" || marker >= end) break;
      cursor = marker + 1;
      if (horizontal(text[cursor])) cursor++;
    }
  while (cursor < end && horizontal(text[cursor])) cursor++;
  return cursor;
}

// The printer sees one LF for each physical ending and its parsed
// continuation prefix. Sentence edits are verified on their own source.
export function printableText(source, start, end, quotes, block) {
  const raw = source.slice(start, end);
  if (!raw.includes("\r") && !(quotes ? /\n[ \t>]/u : /\n[ \t]/u).test(raw)) {
    return { value: raw };
  }
  const breaks = /\r\n|\r|\n/gu;
  let at = 0;
  const pieces = [];
  let fragment = [];
  for (;;) {
    const match = breaks.exec(raw);
    const stop = match?.index ?? raw.length;
    const sc =
      at === 0
        ? start
        : consumeLinePrefix(source, start + at, start + stop, quotes, block);
    fragment.push(source.slice(sc, start + stop));
    if (!match) break;
    fragment.push("\n");
    if (fragment.length >= 2048) {
      pieces.push(fragment.join(""));
      fragment = [];
    }
    at = breaks.lastIndex;
  }
  if (fragment.length) pieces.push(fragment.join(""));
  return { value: pieces.join("") };
}

// A caller supplies the proposed gap, not its parsing limit. Determine
// the whole continuation against the containing text leaf, including all
// quote markers and indentation before the next inline token.
export function eligibleSourceGap(
  text,
  start,
  end,
  quotes,
  left = 0,
  right = text.length,
  block,
) {
  if (
    end <= start ||
    start < left ||
    end > right ||
    bisectsCRLF(text, start) ||
    bisectsCRLF(text, end) ||
    (start > left && /[ \t\r\n]/u.test(text[start - 1])) ||
    /[ \t\r\n]/u.test(text[end] ?? "")
  )
    return false;
  // A space immediately after a continuation marker is part of the
  // preceding line break. A literal '>' in prose does not own it.
  if (quotes && start > left && text[start - 1] === ">") {
    let line = start - 1;
    while (
      line > left &&
      (horizontal(text[line - 1]) || text[line - 1] === ">")
    )
      line--;
    if (
      line > left &&
      /[\r\n]/u.test(text[line - 1]) &&
      consumeLinePrefix(text, line, right, quotes, block) > start
    )
      return false;
  }
  let at = start;
  while (at < end) {
    const char = text[at++];
    if (horizontal(char)) continue;
    if (char !== "\n" && char !== "\r") return false;
    if (char === "\r" && text[at] === "\n") {
      if (at === end) return false;
      at++;
    }
    at = consumeLinePrefix(text, at, text.length, quotes, block);
  }
  return at === end;
}

export function sourceLines(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/gu))
    starts.push(match.index + match[0].length);
  return starts;
}
