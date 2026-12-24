// SPDX-License-Identifier: AGPL-3.0-only
import { templateDefinitions } from "./literal-protection.js";
import { lintDefaults } from "./preset.js";

const inlineContainers = new Set(["heading", "paragraph", "tableCell"]);
const opaqueMedia = new Set([
  "footnoteReference",
  "html",
  "image",
  "imageReference",
  "inlineCode",
  "inlineMath",
  "linkReference",
]);
const leftBracket = "[";
const rightBracket = "]";
const backslash = "\\";
const isLineTerminator = (character) =>
  /[\r\n\u2028\u2029]/u.test(character ?? "");
const isHorizontalSpace = (character) =>
  character === " " || character === "\t";

function labelsOf(tree) {
  const identifiers = new Set();
  const waiting = [tree];
  while (waiting.length) {
    const node = waiting.pop();
    if (node.type === "definition") identifiers.add(node.identifier);
    for (const child of node.children ?? []) {
      if (child.children || child.type === "definition") waiting.push(child);
    }
  }
  return identifiers;
}

function headingStarts(text, offset, emit) {
  for (let line = 0; line < text.length;) {
    let count = 0;
    while (text[line + count] === "#") count++;
    if (count > 0 && count <= 6 && !isHorizontalSpace(text[line + count]))
      emit("no-missing-atx-heading-space", offset + line);
    while (line < text.length && text[line] !== "\r" && text[line] !== "\n")
      line++;
    line++;
  }
}

function invalidLabels(raw, offset, firstOpenBracket, emit) {
  for (let start = raw.indexOf("]["); start !== -1;) {
    const close = raw.indexOf(rightBracket, start + 2);
    if (close === -1) return;
    if (
      close > start + 2 &&
      firstOpenBracket !== -1 &&
      firstOpenBracket < offset + start &&
      /^\s+$/u.test(raw.slice(start + 2, close))
    )
      emit("no-invalid-label-refs", offset + start + 1);
    start = raw.indexOf("][", close + Number(close > start + 2));
  }
}

/** Return a closing bracket or the complemented offset of a syntax break.
 * The left label restarts at an unescaped nested opener. */
function labelEnd(raw, start, right) {
  for (let index = start; index < raw.length; index++) {
    const character = raw[index];
    if (character === backslash) {
      if (index + 1 === raw.length || isLineTerminator(raw[index + 1]))
        return ~index;
      index++;
    } else if (character === rightBracket) return index;
    else if (!right && character === leftBracket) return ~index;
  }
  return ~raw.length;
}

function missingLabels(raw, offset, allowed, emit) {
  for (let cursor = 0; cursor < raw.length;) {
    if (raw[cursor] === backslash) {
      cursor += 2;
      continue;
    }
    if (raw[cursor] !== leftBracket) {
      cursor++;
      continue;
    }
    const left = cursor + 1;
    const leftEnd = labelEnd(raw, left, false);
    if (leftEnd < 0) {
      cursor = ~leftEnd;
      continue;
    }
    cursor = leftEnd + 1;
    let start = left;
    let end = leftEnd;
    if (raw[cursor] === leftBracket) {
      const rightEnd = labelEnd(raw, cursor + 1, true);
      if (rightEnd >= 0) {
        if (rightEnd > cursor + 1) {
          start = cursor + 1;
          end = rightEnd;
        }
        cursor = rightEnd + 1;
        if (start !== left && /^\s+$/u.test(raw.slice(start, end))) continue;
      }
    }
    const label = raw.slice(start, end).trim();
    if (end > start && !allowed.has(label))
      emit("no-missing-label-refs", offset + start, label);
  }
}

/** Docusaurus reads the brackets right after the name in a line of colons as the
 * title of a box, so they are no reference to a missing label. */
const boxTitle = /(?<=(?:^|[\r\n])[ \t>]*:{3,}[ \t]*[\p{L}\p{N}_-]+\[)/uy;
function isBoxTitle(text, label) {
  // Read backwards from the label only as far as the line can match.
  boxTitle.lastIndex = label;
  return boxTitle.test(text);
}

function emphasisMarkers(text, start, end, pending, emit) {
  for (let index = start; index < end;) {
    const character = text[index];
    if (character === backslash) {
      index += 2;
      continue;
    }
    if (character !== "*" && character !== "_") {
      index++;
      continue;
    }
    let next = index + 1;
    while (next < end && next < index + 3 && text[next] === character) next++;
    const marker = text.slice(index, next);
    const previous = pending.get(marker);
    if (previous === undefined) pending.set(marker, index);
    else {
      if (isHorizontalSpace(text[previous + marker.length]))
        emit("no-space-in-emphasis", previous);
      if (isHorizontalSpace(text[index - 1]))
        emit("no-space-in-emphasis", index - 2);
      pending.delete(marker);
    }
    index = next;
  }
}

function htmlTag(raw) {
  let index = 1;
  const closing = raw[index] === "/";
  if (closing) index++;
  if (!raw[index] || raw[index] === "!" || raw[index] === ">") return undefined;
  const start = index++;
  while (raw[index] && !/[/\s>]/u.test(raw[index])) index++;
  return { name: raw.slice(start, index).toLowerCase(), closing };
}

function addMask(masks, start, end) {
  const previous = masks.at(-1);
  if (previous && start <= previous[1])
    previous[1] = Math.max(previous[1], end);
  else masks.push([start, end]);
}

function maskBlock(text, block) {
  if (!block.masks.length) return text.slice(block.start, block.end);
  const pieces = [];
  let cursor = block.start;
  for (const [start, end] of block.masks) {
    pieces.push(text.slice(cursor, start), " ".repeat(end - start));
    cursor = end;
  }
  pieces.push(text.slice(cursor, block.end));
  return pieces.join("");
}

/** A reverse pass locates the first unescaped closing bracket in a URL.
 * Match candidate label/destination pairs in source order without rescans. */
function reversedMedia(raw, offset, emit) {
  if (!raw.includes(")[")) return;
  const bracketEnds = new Uint32Array(raw.length + 2);
  for (let index = raw.length - 1; index >= 0; index--) {
    const character = raw[index];
    if (character === rightBracket) bracketEnds[index] = index + 1;
    else if (character === backslash) {
      if (index + 1 < raw.length && !isLineTerminator(raw[index + 1]))
        bracketEnds[index] = bracketEnds[index + 2];
    } else if (character !== "\r" && character !== "\n")
      bracketEnds[index] = bracketEnds[index + 1];
  }
  // A label can contain only one nested pair. Once a third pair opens,
  // the oldest candidate cannot recover, even after its children close.
  const openings = [];
  const matches = new Map();
  let depth = 0;
  for (let index = 0; index < raw.length; index++) {
    const character = raw[index];
    if (character === backslash) {
      const top = openings.at(-1);
      if (top && isLineTerminator(raw[index + 1])) top.lineEscape = true;
      index++;
    } else if (character === "(") {
      depth++;
      if (openings.length === 2) openings.shift();
      openings.push({ index, depth, lineEscape: false });
    } else if (character === ")" && depth) {
      const closingDepth = depth--;
      if (openings.at(-1)?.depth !== closingDepth) continue;
      const opener = openings.pop();
      if (opener.lineEscape || raw[index + 1] !== leftBracket) continue;
      const end = bracketEnds[index + 2];
      if (end && raw[end] !== "(") matches.set(opener.index, end);
    }
  }
  for (let index = 0; index < raw.length; index++) {
    const end = matches.get(index);
    if (end !== undefined) {
      emit("no-reversed-media-syntax", offset + index);
      index = end - 1;
    }
  }
}

function inlinePadding(raw, index) {
  while (isHorizontalSpace(raw[index])) index++;
  if (raw[index] === "\r" && raw[index + 1] === "\n") index += 2;
  else if (raw[index] === "\n" || raw[index] === "\r") index++;
  while (isHorizontalSpace(raw[index])) index++;
  return index;
}

/** Recognize the raw resource destination the rule compares with identifiers.
 * The AST's decoded URL would change the handling of entities and angle brackets. */
function mediaDestination(raw, start, stopAtLineEnd) {
  const begin = inlinePadding(raw, start);
  const close = raw.length - 1;
  let end = begin;
  if (raw[end] === "<") {
    const angleEnd = raw.indexOf(">", end + 1);
    if (angleEnd === -1) return undefined;
    end = angleEnd + 1;
  } else {
    while (
      end < close &&
      raw[end] !== "(" &&
      raw[end] !== ")" &&
      !(stopAtLineEnd && (raw[end] === "\n" || raw[end] === "\r")) &&
      !isHorizontalSpace(raw[end])
    )
      end++;
  }
  if (end === begin) return undefined;
  let tail = inlinePadding(raw, end);
  if (tail !== close) {
    const delimiter = raw[tail];
    if (delimiter !== '"' && delimiter !== "'" && delimiter !== "(")
      return undefined;
    tail = raw.indexOf(delimiter === "(" ? ")" : delimiter, tail + 1);
    if (tail === -1 || inlinePadding(raw, tail + 1) !== close) return undefined;
  }
  return raw.slice(begin, end);
}

function referenceDestination(raw) {
  const start = raw.startsWith("![") ? 2 : raw.startsWith("[") ? 1 : 0;
  if (!start || !raw.endsWith(")")) return undefined;
  let depth = 0;
  for (let index = start; index < raw.length - 1; index++) {
    const character = raw[index];
    if (character === backslash) {
      const escaped = raw[++index];
      if (escaped === undefined || (!depth && isLineTerminator(escaped)))
        return undefined;
    } else if (character === "(") {
      if (++depth > 1) return undefined;
    } else if (character === ")") {
      if (--depth < 0) return undefined;
    } else if (!depth && character === rightBracket && raw[index + 1] === "(") {
      // Keep the original raw spelling when it is already a complete
      // destination. A multiword title on the next line may require
      // the line ending itself to delimit the destination.
      const destination =
        mediaDestination(raw, index + 2, false) ??
        mediaDestination(raw, index + 2, true);
      if (destination !== undefined) return destination;
    }
  }
  return undefined;
}

function normalizedIdentifier(raw) {
  const collapsed = raw.replace(/[ \t\r\n]+/gu, " ").replace(/^ | $/gu, "");
  return collapsed.toLowerCase().toUpperCase().toLowerCase();
}

/** Evaluate inline lint policy on raw UTF-16 offsets from the shared document
 * tree. visit receives nodes in preorder. finish flushes the last container. */
export function createInlineRules({ text, tree, config, emit }) {
  const enabled = (rule) => config.lint?.["markdown/" + rule] !== "off";
  const checkMissing = enabled("no-missing-label-refs");
  const checkInvalid = enabled("no-invalid-label-refs");
  const checkReferenceUrl = enabled("no-reference-like-urls");
  const checkEmphasis = enabled("no-space-in-emphasis");
  const checkReversed = enabled("no-reversed-media-syntax");
  const checkBare = enabled("no-bare-urls");
  const checkHeadingStarts = enabled("no-missing-atx-heading-space");
  const identifiers =
    checkMissing || checkReferenceUrl ? labelsOf(tree) : new Set();
  const allowed = checkMissing
    ? new Set([
        ...identifiers,
        ...lintDefaults["markdown/no-missing-label-refs"][1].allowLabels,
      ])
    : undefined;
  const definitions =
    checkMissing || checkBare ? templateDefinitions(text, tree) : [];
  const defined = new Set(
    definitions.flatMap(({ label }) =>
      label === undefined ? [] : [normalizedIdentifier(label)],
    ),
  );
  let definition = 0;
  const firstOpenBracket = checkInvalid ? text.indexOf(leftBracket) : -1;
  let block;

  function finish() {
    if (!block) return;
    for (const offset of block.bare) emit("no-bare-urls", offset);
    if (checkReversed) reversedMedia(maskBlock(text, block), block.start, emit);
    block = undefined;
  }

  return {
    visit(node, parent) {
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (start === undefined || end === undefined) return;
      if (block && start >= block.end) finish();
      if (inlineContainers.has(node.type)) {
        if (checkHeadingStarts && node.type === "paragraph")
          headingStarts(text.slice(start, end), start, emit);
        if (checkEmphasis || checkReversed || checkBare)
          block = {
            node,
            start,
            end,
            markers: new Map(),
            masks: [],
            bare: [],
            tag: undefined,
          };
      }
      if (node.type === "text") {
        if (checkInvalid || checkMissing) {
          const raw = text.slice(start, end);
          if (checkInvalid) invalidLabels(raw, start, firstOpenBracket, emit);
          if (checkMissing)
            missingLabels(raw, start, allowed, (rule, offset, label) => {
              if (
                !isBoxTitle(text, offset) &&
                !defined.has(normalizedIdentifier(label))
              )
                emit(rule, offset);
            });
        }
        if (block && checkEmphasis && parent === block.node)
          emphasisMarkers(text, start, end, block.markers, emit);
      }
      if (
        checkReferenceUrl &&
        identifiers.size &&
        (node.type === "link" || node.type === "image")
      ) {
        const destination = referenceDestination(text.slice(start, end));
        if (
          destination !== undefined &&
          identifiers.has(normalizedIdentifier(destination))
        )
          emit("no-reference-like-urls", start);
      }
      if (!block) return;
      if (checkReversed && opaqueMedia.has(node.type))
        addMask(block.masks, start, end);
      if (checkBare && node.type === "html") {
        const tag = htmlTag(text.slice(start, end));
        if (tag?.closing && block.tag === tag.name) {
          block.tag = undefined;
          block.bare.length = 0;
        } else if (tag && !tag.closing && block.tag === undefined)
          block.tag = tag.name;
      } else if (checkBare && node.type === "link") {
        while (definitions[definition]?.end <= start) definition++;
        if (definitions[definition]?.start <= start) return;
        const raw = text.slice(start, end);
        if (
          node.url === raw ||
          node.url === "http://" + raw ||
          node.url === "mailto:" + raw
        ) {
          if (block.tag === undefined) emit("no-bare-urls", start);
          else block.bare.push(start);
        }
      }
    },
    finish,
  };
}
