// SPDX-License-Identifier: AGPL-3.0-only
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

export function* paragraphs(tree) {
  const pending = [{ node: tree, quotes: 0 }];
  let occurrence = 0;
  while (pending.length) {
    const { node, quotes, task, indented, nestedQuote } = pending.pop();
    const slot = occurrence++;
    if (node.type === "paragraph")
      yield { node, quotes, task, slot, nestedQuote };
    else if (!opaqueBlocks.has(node.type)) {
      for (let index = (node.children?.length ?? 0) - 1; index >= 0; index--)
        pending.push({
          node: node.children[index],
          task:
            index === 0 &&
            node.type === "listItem" &&
            typeof node.checked === "boolean",
          quotes: quotes + Number(node.type === "blockquote"),
          indented:
            indented ||
            node.type === "listItem" ||
            node.type === "footnoteDefinition",
          nestedQuote: nestedQuote || (indented && node.type === "blockquote"),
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

// The parser determines which physical continuations belong to the same
// paragraph. A renderer may peel an entire admitted container indentation.
export function consumeLinePrefix(
  text,
  cursor,
  end,
  quoteDepth,
  deepPrefix = false,
) {
  for (let quote = 0; quote < quoteDepth && cursor < end; quote++) {
    let marker = cursor;
    if (deepPrefix) while (marker < end && horizontal(text[marker])) marker++;
    else
      while (marker < end && text[marker] === " " && marker - cursor < 3)
        marker++;
    if (text[marker] !== ">" || marker >= end) break;
    cursor = marker + 1;
    if (horizontal(text[cursor])) cursor++;
  }
  while (cursor < end && horizontal(text[cursor])) cursor++;
  return cursor;
}

// The printer sees one LF for each physical ending and its parsed
// continuation prefix. Sentence edits are verified on their own source.
export function printableText(source, start, end, quotes, deepPrefix = true) {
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
        : consumeLinePrefix(
            source,
            start + at,
            start + stop,
            quotes,
            deepPrefix,
          );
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
  nestedQuote = false,
) {
  if (
    end <= start ||
    start < left ||
    end > right ||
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
      consumeLinePrefix(text, line, right, quotes, nestedQuote) > start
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
    at = consumeLinePrefix(text, at, text.length, quotes, nestedQuote);
  }
  return at === end;
}

export function sourceLines(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/gu))
    starts.push(match.index + match[0].length);
  return starts;
}
