// SPDX-License-Identifier: AGPL-3.0-only
export const opaqueBlocks = new Set([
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
    const { node, quotes, task } = pending.pop();
    const slot = occurrence++;
    if (node.type === "paragraph") yield { node, quotes, task, slot };
    else if (!opaqueBlocks.has(node.type)) {
      for (let index = (node.children?.length ?? 0) - 1; index >= 0; index--)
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
    if (slot === 0) this.pages.push(new Uint32Array(6144));
    const page = this.pages[Math.floor(index / 2048)];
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
  printer = false,
) {
  for (let quote = 0; quote < quoteDepth && cursor < end; quote++) {
    let marker = cursor;
    if (printer) while (marker < end && horizontal(text[marker])) marker++;
    else
      while (marker < end && text[marker] === " " && marker - cursor < 3)
        marker++;
    if (text[marker] !== ">" || marker >= end) break;
    cursor = marker + 1;
    if (horizontal(text[cursor])) cursor++;
  }
  while (
    cursor < end &&
    (printer ? horizontal(text[cursor]) : /[^\S\r\n]/u.test(text[cursor]))
  )
    cursor++;
  return cursor;
}

// Record copied content runs in original UTF-16 offsets. The single LF
// between adjacent runs is the view of one physical line ending and its
// parsed continuation prefix.
export function printableText(source, start, end, quotes) {
  const raw = source.slice(start, end);
  if (!raw.includes("\r") && !(quotes ? /\n[ \t>]/u : /\n[ \t]/u).test(raw)) {
    return {
      value: raw,
      fromSource: (offset) =>
        offset >= start && offset <= end ? offset - start : undefined,
      toSource: (offset) =>
        offset >= 0 && offset <= end - start ? start + offset : undefined,
    };
  }
  const breaks = /\r\n|\r|\n/gu,
    runs = new OffsetTable();
  let at = 0,
    local = 0;
  const pieces = [];
  let fragment = [];
  for (;;) {
    const match = breaks.exec(raw);
    const stop = match?.index ?? raw.length;
    const sc =
      at === 0
        ? start
        : consumeLinePrefix(source, start + at, start + stop, quotes, true);
    const length = start + stop - sc;
    runs.add(sc, local, length);
    fragment.push(source.slice(sc, start + stop));
    if (!match) break;
    fragment.push("\n");
    if (fragment.length >= 2048) {
      pieces.push(fragment.join(""));
      fragment = [];
    }
    local += length + 1;
    at = breaks.lastIndex;
  }
  if (fragment.length) pieces.push(fragment.join(""));
  function map(offset, from, to) {
    let low = 0,
      high = runs.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (runs.at(mid, from) <= offset) low = mid;
      else high = mid;
    }
    const distance = offset - runs.at(low, from);
    if (distance >= 0 && distance <= runs.at(low, 2))
      return runs.at(low, to) + distance;
  }
  return {
    value: pieces.join(""),
    fromSource: (offset) => map(offset, 0, 1),
    toSource: (offset) => map(offset, 1, 0),
  };
}

export function eligibleSourceGap(text, start, end, quotes) {
  if (end <= start) return false;
  let at = start;
  while (at < end) {
    const char = text[at++];
    if (/[^\S\r\n]/u.test(char)) continue;
    if (char !== "\n" && char !== "\r") return false;
    if (char === "\r" && text[at] === "\n") {
      if (at === end) return false;
      at++;
    }
    at = consumeLinePrefix(text, at, end, quotes);
  }
  return true;
}

export function sourceLines(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/gu))
    starts.push(match.index + match[0].length);
  return starts;
}
