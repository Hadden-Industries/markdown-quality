// SPDX-License-Identifier: AGPL-3.0-only
import { maximumLength, references } from "./named-references.js";

// HTML numeric reference recovery maps a subset of C1 controls through Windows-1252.
const c1 = [
  8364, 129, 8218, 402, 8222, 8230, 8224, 8225, 710, 8240, 352, 8249, 338, 141,
  381, 143, 144, 8216, 8217, 8220, 8221, 8226, 8211, 8212, 732, 8482, 353, 8250,
  339, 157, 382, 376,
];

function numeric(text, start, markdown) {
  let index = start + 2;
  const hex = text[index] === "x" || text[index] === "X";
  if (hex) index++;
  const first = index;
  const digit = hex ? /[\da-f]/iu : /\d/u;
  let point = 0;
  while (index < text.length && digit.test(text[index])) {
    if (markdown && index - first >= (hex ? 6 : 7)) return;
    if (point <= 0x10ffff)
      point =
        point * (hex ? 16 : 10) + Number.parseInt(text[index], hex ? 16 : 10);
    index++;
  }
  if (index === first || (markdown && text[index] !== ";")) return;
  if (text[index] === ";") index++;
  if (!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))
    point = 0xfffd;
  if (markdown) {
    if (
      (point < 32 && ![9, 10, 12, 13].includes(point)) ||
      (point >= 127 && point <= 159) ||
      (point >= 0xfdd0 && point <= 0xfdef) ||
      (point & 0xffff) >= 0xfffe
    )
      point = 0xfffd;
  } else if (point >= 128 && point <= 159) point = c1[point - 128];
  return { value: String.fromCodePoint(point), end: index };
}

/** Return a decoded spelling and its exclusive UTF-16 end, without rescanning the result. */
export function readCharacterReference(text, offset, mode = "markdown") {
  if (text[offset] !== "&") return;
  if (text[offset + 1] === "#")
    return numeric(text, offset, mode === "markdown");
  let end = offset + 1;
  while (
    end < text.length &&
    end - offset < maximumLength &&
    /[A-Za-z0-9]/u.test(text[end])
  )
    end++;
  if (text[end] === ";") end++;
  for (; end > offset + 1; end--) {
    if (text[end - 1] !== ";") {
      if (
        mode === "markdown" ||
        (mode === "attribute" &&
          end < text.length &&
          /[=A-Za-z0-9]/u.test(text[end]))
      )
        return;
    }
    const points = references[text.slice(offset, end)];
    if (points) return { value: String.fromCodePoint(...points), end };
  }
}

function decode(text, mode, escapes) {
  const matcher = escapes ? /&|\\[!-/:-@[-\x60{-~]/gu : /&/gu;
  let result = "",
    from = 0;
  for (const match of text.matchAll(matcher)) {
    const offset = match.index;
    const token =
      match[0] === "&"
        ? readCharacterReference(text, offset, mode)
        : { value: match[0][1], end: offset + 2 };
    if (!token) continue;
    result += text.slice(from, offset) + token.value;
    from = token.end;
  }
  return result + text.slice(from);
}

export function decodeReferences(value, mode = "markdown") {
  return decode(value, mode, false);
}

export function decodeMarkdown(value) {
  return decode(value, "markdown", true);
}
