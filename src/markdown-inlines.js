// SPDX-License-Identifier: AGPL-3.0-only
import {
  decodeMarkdown,
  readCharacterReference,
} from "./character-references.js";

const backslash = "\\";
const horizontal = (character) => character === " " || character === "\t";
const newline = (character) => character === "\n" || character === "\r";
const space = (character) => horizontal(character) || newline(character);
const asciiPunctuation = (character) => {
  const code = character?.charCodeAt(0);
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  );
};

export function normalizeIdentifier(raw) {
  const trimmed = raw.replace(/[ \t\r\n]+/gu, " ").replace(/^ | $/gu, "");
  return trimmed.toLowerCase().toUpperCase().toLowerCase();
}

function runEnd(value, start, predicate) {
  while (start < value.length && predicate(value[start])) start++;
  return start;
}

function identicalEnd(value, start) {
  const kind = value[start];
  return runEnd(value, start, (character) => character === kind);
}

function lineEnd(value, start) {
  return start + (value[start] === "\r" && value[start + 1] === "\n" ? 2 : 1);
}

function inlineWhitespace(value, start) {
  return runEnd(value, start, space);
}

function labelAt(value, from) {
  let index = from;
  // CommonMark limits a label to 999 characters.
  let count = 0;
  while (index < value.length && count <= 999) {
    const character = value[index];
    if (character === "]")
      return { raw: value.slice(from, index), end: index + 1 };
    if (character === "[") return undefined;
    if (character === backslash && asciiPunctuation(value[index + 1])) {
      index += 2;
      count += 2;
    } else {
      index += value.codePointAt(index) > 0xffff ? 2 : 1;
      count++;
    }
  }
}

/** Candidate resource syntax begins at the opening parenthesis after a label. */
function resourceAt(value, opening) {
  const begin = inlineWhitespace(value, opening + 1);
  let index = begin;
  let url;
  if (value[index] === "<") {
    index++;
    const start = index;
    while (
      index < value.length &&
      value[index] !== ">" &&
      value[index] !== "<" &&
      !newline(value[index])
    ) {
      index +=
        value[index] === backslash && asciiPunctuation(value[index + 1])
          ? 2
          : 1;
    }
    if (value[index] !== ">") return undefined;
    url = decodeMarkdown(value.slice(start, index++));
  } else {
    let depth = 0;
    while (
      index < value.length &&
      !space(value[index]) &&
      value.charCodeAt(index) >= 0x20 &&
      value.charCodeAt(index) !== 0x7f
    ) {
      const character = value[index];
      if (character === backslash && asciiPunctuation(value[index + 1])) {
        index += 2;
        continue;
      }
      if (character === "(") {
        if (++depth > 32) return undefined;
      } else if (character === ")") {
        if (!depth) break;
        depth--;
      }
      index++;
    }
    if (depth) return undefined;
    url = decodeMarkdown(value.slice(begin, index));
  }
  const afterUrl = index;
  index = inlineWhitespace(value, index);
  if (value[index] === ")") return { end: index + 1, url, title: null };
  if (index === afterUrl) return undefined;
  const openingQuote = value[index];
  if (openingQuote !== "'" && openingQuote !== '"' && openingQuote !== "(")
    return undefined;
  const closingQuote = openingQuote === "(" ? ")" : openingQuote;
  const titleStart = ++index;
  while (index < value.length && value[index] !== closingQuote) {
    if (openingQuote === "(" && value[index] === "(") return undefined;
    index +=
      value[index] === backslash && asciiPunctuation(value[index + 1]) ? 2 : 1;
  }
  if (value[index] !== closingQuote) return undefined;
  const title = decodeMarkdown(
    value.slice(titleStart, index).replace(/(\r\n|[\r\n])[ \t]*/gu, "$1"),
  );
  index = inlineWhitespace(value, index + 1);
  if (value[index] === ")")
    return { end: index + 1, url, title: title || null };
}

function backtickRuns(value) {
  const byWidth = new Map();
  for (let start = value.indexOf("\x60"); start !== -1;) {
    const end = identicalEnd(value, start);
    const width = end - start;
    if (!byWidth.has(width)) byWidth.set(width, { starts: [], cursor: 0 });
    byWidth.get(width).starts.push(start);
    start = value.indexOf("\x60", end);
  }
  return byWidth;
}

function codeAt(value, start, afterOpening, runs, table) {
  const width = afterOpening - start;
  const runsAtWidth = runs.get(width);
  if (!runsAtWidth) return undefined;
  const { starts } = runsAtWidth;
  while (
    runsAtWidth.cursor < starts.length &&
    starts[runsAtWidth.cursor] < afterOpening
  )
    runsAtWidth.cursor++;
  const closing = starts[runsAtWidth.cursor];
  if (closing === undefined) return undefined;
  let content = value.slice(afterOpening, closing);
  if (
    /^[ \r\n]/u.test(content) &&
    /[ \r\n]$/u.test(content) &&
    /[^ \r\n]/u.test(content)
  )
    content = content.replace(/^(?:\r\n|[ \r\n])|(?:\r\n|[ \r\n])$/gu, "");
  if (table) content = content.replace(/\\[|]/gu, "|");
  return { type: "inlineCode", value: content, start, end: closing + width };
}

const schemeLink = /^[A-Za-z][A-Za-z0-9.+-]{1,31}:[^\u0000-\u0020<>]*$/u;
const emailAtom = /^[A-Za-z0-9.!#$%&'*/=?^_\x60{|}~+-]+$/u;
const dnsLabel = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/u;

function angleAutolink(value, start) {
  const end = runEnd(
    value,
    start + 1,
    (character) => character !== "<" && character !== ">" && !space(character),
  );
  if (value[end] !== ">") return undefined;
  const spelling = value.slice(start + 1, end);
  if (schemeLink.test(spelling)) return { end: end + 1, spelling, prefix: "" };
  const at = spelling.indexOf("@");
  if (
    at > 0 &&
    emailAtom.test(spelling.slice(0, at)) &&
    spelling
      .slice(at + 1)
      .split(".")
      .every((label) => dnsLabel.test(label))
  )
    return { end: end + 1, spelling, prefix: "mailto:" };
}

const htmlTerminals = [
  ["<!--", "-->"],
  ["<?", "?>"],
  ["<![CDATA[", "]]>"],
];

function htmlAt(value, start, lastTerminals) {
  if (value.startsWith("<!-->", start)) return start + 5;
  if (value.startsWith("<!--->", start)) return start + 6;
  for (const [prefix, terminal] of htmlTerminals) {
    if (!value.startsWith(prefix, start)) continue;
    if (lastTerminals.get(terminal) < start + prefix.length) return undefined;
    const at = value.indexOf(terminal, start + prefix.length);
    return at === -1 ? undefined : at + terminal.length;
  }
  const index = start + 1;
  if (value[index] === "!") {
    if (!/[A-Za-z]/u.test(value[index + 1] ?? "")) return undefined;
    const end = value.indexOf(">", index + 2);
    return end === -1 ? undefined : end + 1;
  }
  const close = tagClose(value, index);
  if (close !== undefined) return close + (value[close] === "/" ? 2 : 1);
}

// Only the attribute scanner can tell a closing slash from the last
// character of an unquoted value such as data-dir=/tmp/.
export function selfClosingTag(value) {
  return value.endsWith("/>") && tagClose(value, 1) === value.length - 2;
}

function tagClose(value, index) {
  const closing = value[index] === "/";
  if (closing) index++;
  if (!/[A-Za-z]/u.test(value[index] ?? "")) return undefined;
  index = runEnd(value, index + 1, (character) =>
    /[A-Za-z0-9-]/u.test(character),
  );
  while (index < value.length) {
    const beforePadding = index;
    index = inlineWhitespace(value, index);
    if (value[index] === ">" || (!closing && value.startsWith("/>", index)))
      return index;
    if (
      closing ||
      index === beforePadding ||
      !/[A-Za-z_:]/u.test(value[index] ?? "")
    )
      return undefined;
    index = runEnd(value, index + 1, (character) =>
      /[A-Za-z0-9_.:-]/u.test(character),
    );
    const afterName = index;
    index = inlineWhitespace(value, index);
    if (value[index] !== "=") {
      index = afterName;
      continue;
    }
    index = inlineWhitespace(value, index + 1);
    if (value[index] === '"' || value[index] === "'") {
      const end = value.indexOf(value[index], index + 1);
      if (end === -1) return undefined;
      index = end + 1;
    } else {
      const end = runEnd(
        value,
        index,
        (character) => !space(character) && !/["'=<>\x60]/u.test(character),
      );
      if (end === index) return undefined;
      index = end;
    }
  }
}

function inlineHtmlValue(raw, start, columnAt) {
  return raw.replace(/(\r\n|[\n\r])([ \t]+)/gu, (_, ending, indent, offset) => {
    const base = columnAt(start + offset + ending.length);
    let columns = 0;
    let consumed = 0;
    while (columns < 3 && consumed < indent.length) {
      columns += indent[consumed++] === "\t" ? 4 - ((base + columns) % 4) : 1;
    }
    return (
      ending + " ".repeat(Math.max(0, columns - 3)) + indent.slice(consumed)
    );
  });
}

function characterBefore(value, offset) {
  if (!offset) return "";
  const previous = value.charCodeAt(offset - 1);
  const high = value.charCodeAt(offset - 2);
  return value.slice(
    previous >= 0xdc00 && previous <= 0xdfff && high >= 0xd800 && high <= 0xdbff
      ? offset - 2
      : offset - 1,
    offset,
  );
}

const unicodeWhite = (character) =>
  !character || /[\p{Zs}\t\n\f\r]/u.test(character);
const unicodePunctuation = (character) => /[\p{P}\p{S}]/u.test(character);

function delimiterAt(value, start, end) {
  const marker = value[start];
  // The pinned parser classifies adjacent source code units. An astral
  // symbol's surrogate at the edge of a run is not punctuation.
  const before = value[start - 1] ?? "";
  const after = value[end] ?? "";
  const whiteBefore = unicodeWhite(before);
  const whiteAfter = unicodeWhite(after);
  const punctuationBefore = unicodePunctuation(before);
  const punctuationAfter = unicodePunctuation(after);
  const left =
    !whiteAfter && (!punctuationAfter || whiteBefore || punctuationBefore);
  const right =
    !whiteBefore && (!punctuationBefore || whiteAfter || punctuationAfter);
  return {
    marker,
    count: end - start,
    opens: left && (marker !== "_" || !right || punctuationBefore),
    closes: right && (marker !== "_" || !left || punctuationAfter),
    start,
    end,
  };
}

function append(list, part) {
  part.previous = list.tail;
  part.next = undefined;
  list.tail.next = part;
  list.tail = part;
  return part;
}

function unlink(list, part) {
  part.previous.next = part.next;
  if (part.next) part.next.previous = part.previous;
  else list.tail = part.previous;
}

function wrapDelimiters(list, opener, closer, width) {
  opener.end -= width;
  closer.start += width;
  const first = opener.next;
  const inner = first === closer ? undefined : first;
  if (inner) {
    inner.previous = undefined;
    closer.previous.next = undefined;
  }
  const span = {
    type:
      opener.marker === "~" ? "delete" : width === 2 ? "strong" : "emphasis",
    start: opener.end,
    end: closer.start,
    inner,
    previous: opener,
    next: closer,
  };
  opener.next = span;
  closer.previous = span;
  if (opener.start === opener.end) unlink(list, opener);
  if (closer.start === closer.end) unlink(list, closer);
}

function openerClass(part) {
  return part.marker === "~"
    ? part.count
    : (part.count % 3) * 2 + Number(part.closes);
}

function compatible(opener, closer) {
  if (closer.marker === "~") return opener.count === closer.count;
  if (!(opener.closes || closer.opens)) return true;
  return (
    (opener.count + closer.count) % 3 !== 0 ||
    (opener.count % 3 === 0 && closer.count % 3 === 0)
  );
}

/** Resolve emphasis over one bracket scope. A constant number of buckets
 * keeps searches bounded even if every opposing delimiter is incompatible. */
function resolveDelimiters(list, marks, floor) {
  const buckets = new Map();
  const open = [];
  for (let index = floor; index < marks.length; index++) {
    const closer = marks[index];
    let byClass = buckets.get(closer.marker);
    if (!byClass) {
      byClass = Array.from({ length: 6 }, () => []);
      buckets.set(closer.marker, byClass);
    }
    while (closer.closes && closer.start < closer.end) {
      let opener;
      for (const bucket of byClass) {
        while (bucket.length && !bucket.at(-1).live) bucket.pop();
        const possible = bucket.at(-1);
        if (
          possible &&
          compatible(possible, closer) &&
          (!opener || possible.start > opener.start)
        )
          opener = possible;
      }
      if (!opener) break;
      while (open.at(-1) !== opener) open.pop().live = false;
      const width =
        closer.marker === "~" ||
        (opener.end - opener.start > 1 && closer.end - closer.start > 1)
          ? 2
          : 1;
      wrapDelimiters(
        list,
        opener,
        closer,
        closer.marker === "~" ? opener.count : width,
      );
      if (opener.start === opener.end) open.pop().live = false;
    }
    if (closer.opens && closer.start < closer.end) {
      closer.live = true;
      open.push(closer);
      byClass[openerClass(closer)].push(closer);
    }
  }
  marks.length = floor;
}

function referenceAt(value, opener, close, definitions) {
  if (!definitions.size) return undefined;
  const left = value.slice(opener.label, close);
  const following =
    value[close + 1] === "[" ? labelAt(value, close + 2) : undefined;
  if (value[close + 1] === "[" && !following) return undefined;
  if (!following?.raw && opener.squareInside) return undefined;
  const raw = following?.raw || left;
  const identifier = normalizeIdentifier(raw);
  if (!identifier || !definitions.has(identifier)) return undefined;
  const referenceType = following
    ? following.raw
      ? "full"
      : "collapsed"
    : "shortcut";
  return {
    end: following?.end ?? close + 1,
    label: decodeMarkdown(raw),
    identifier,
    referenceType,
  };
}

function plainAlt(first, value) {
  const pieces = [];
  const lists = [first];
  while (lists.length) {
    const token = lists.pop();
    if (!token) continue;
    lists.push(token.next);
    if (token.inner) lists.push(token.inner);
    else if (!token.type || token.type === "bare")
      pieces.push(
        token.value ?? decodeMarkdown(value.slice(token.start, token.end)),
      );
    else if (token.type === "inlineCode" || token.type === "html")
      pieces.push(token.value);
    else if (token.type === "angle") pieces.push(token.spelling);
  }
  return pieces.join("");
}

const barePrefix = /https?:\/\/|www\./iy;
const emailRun = /[A-Za-z0-9_.+-]+@[A-Za-z0-9_.-]+/y;
const emailPart = /[A-Za-z0-9_.+-]/u;
const trailingUrl = /[?!.,:*_'"\]~;]/u;
const domainCharacter = /[\p{L}\p{N}_.\x60-]/u;
const domainStart = /[\p{L}\p{N}\x60]/u;

function trimUrl(value, start, end) {
  let balance = 0;
  for (let i = start; i < end; i++) {
    if (value[i] === "(") balance++;
    else if (value[i] === ")") balance--;
  }
  while (end > start) {
    const previous = value[end - 1];
    if (previous === ")") {
      if (balance >= 0) break;
      end--;
      balance++;
    } else if (previous === ";") {
      let candidate = end - 2;
      while (candidate >= start && /[A-Za-z0-9]/u.test(value[candidate]))
        candidate--;
      end = value[candidate] === "&" ? candidate : end - 1;
    } else if (trailingUrl.test(previous)) end--;
    else break;
  }
  return end;
}

function emailAt(value, start, before) {
  if (emailPart.test(value[start]) && (!before || !emailPart.test(before))) {
    emailRun.lastIndex = start;
    const match = emailRun.exec(value)?.[0];
    if (match) {
      const spelling = match.replace(/[.]+$/u, "");
      const domain = spelling.slice(spelling.indexOf("@") + 1);
      const labels = domain.split(".");
      if (
        labels.length > 1 &&
        /[A-Za-z]$/u.test(domain) &&
        labels.every(Boolean)
      ) {
        return {
          end: start + spelling.length,
          spelling,
          prefix: "mailto:",
          // Bare mail uses GFM's literal alphabet. Only angle autolinks
          // require DNS labels. A non-alphanumeric after a dot is found
          // by the decoded-text pass instead of the positioned tokenizer.
          virtual: before === "/" || /\.[_-]/u.test(domain),
        };
      }
    }
  }
}

function bareAt(value, start, decoded = false) {
  const before = characterBefore(value, start);
  // A directly authored address takes priority over www. In decoded
  // fallback text, test for a web URL first but retain alternative mail.
  const email = emailAt(value, start, before);
  if (!decoded && email && !email.virtual) return email;
  if (!before || !/[\p{L}\p{N}]/u.test(before)) {
    barePrefix.lastIndex = start;
    const prefix = barePrefix.exec(value)?.[0];
    const domain = start + (prefix?.length ?? 0);
    if (prefix && domainStart.test(value[domain] ?? "")) {
      // Decoded text tests the ASCII domain prefix for eligibility.
      // Keep any Unicode suffix in the actual link, including IDNs.
      const alphabet = decoded ? /[a-zA-Z0-9_.-]/u : domainCharacter;
      const domainEnd = runEnd(value, domain, (character) =>
        alphabet.test(character),
      );
      const www = prefix.toLowerCase() === "www.";
      // In recovered prose the URL extends through internal brackets.
      // Only a punctuation suffix at the end of its token is discarded.
      if (decoded) {
        const host = value.slice(www ? start : domain, domainEnd);
        if (
          !host.includes(".") ||
          host
            .split(".")
            .slice(-2)
            .some(
              (part) => part && (/_/u.test(part) || !/[a-z0-9]/iu.test(part)),
            )
        )
          return email;
        let limit = domainEnd;
        while (limit < value.length && !/[ \t\r\n]/u.test(value[limit]))
          limit++;
        let end = limit;
        while (end > domain && /[!"&'),.:;<>?\]}]/u.test(value[end - 1])) end--;
        if (end <= domain) return;
        let unmatched = 0;
        for (let i = domain; i < end; i++) {
          if (value[i] === "(") unmatched++;
          else if (value[i] === ")") unmatched--;
        }
        for (let i = end; unmatched > 0 && i < limit; i++) {
          if (value[i] === ")") {
            unmatched--;
            end = i + 1;
          }
        }
        return {
          end,
          limit,
          spelling: value.slice(start, end),
          prefix: www ? "http://" : "",
        };
      }
      let end = domainEnd;
      while (
        end < value.length &&
        !unicodeWhite(value[end]) &&
        value[end] !== "<" &&
        !(value[end] === "]" && value[end + 1] === "(")
      )
        end++;
      end = trimUrl(value, domain, end);
      const host = value.slice(domain, Math.min(domainEnd, end));
      const lastLabels = host.split(".").slice(-2);
      if (host && !lastLabels.some((label) => label.includes("_"))) {
        return {
          end,
          spelling: value.slice(start, end),
          prefix: www ? "http://" : "",
          // An unescaped label opener is already on the bracket stack
          // and cannot enter this direct path. An escaped one is prose.
          virtual: www && before && !/[\s*_~(\[]/u.test(before),
        };
      }
    }
  }
  return email;
}

function appendRaw(list, start, end, deferred = false) {
  if (end === start) return;
  if (list.tail.raw && list.tail.end === start) {
    list.tail.end = end;
    list.tail.deferred ||= deferred;
  } else append(list, { raw: true, start, end, deferred });
}

function footnoteAt(value, start, footnotes) {
  if (!value.startsWith("[^", start) || !footnotes.size) return undefined;
  const label = labelAt(value, start + 2);
  if (!label?.raw || /[ \t\r\n]/u.test(label.raw)) return undefined;
  const identifier = normalizeIdentifier(label.raw);
  if (footnotes.has(identifier)) {
    return {
      type: "footnoteReference",
      identifier,
      label: decodeMarkdown(label.raw),
      start,
      end: label.end,
    };
  }
}

function joinLink(list, opener, target, type) {
  const inner = opener.token.next;
  if (inner) inner.previous = undefined;
  list.tail = opener.token.previous;
  append(list, { ...target, type, start: opener.token.start, inner });
}

function appendText(nodes, value, range) {
  if (!value) return;
  const previous = nodes.at(-1);
  if (previous?.type === "text") {
    previous.value += value;
    if (previous.position && range) previous.position.end = range.end;
    return previous;
  }
  const node = { type: "text", value, position: range };
  nodes.push(node);
  return node;
}

// Diagnostic coordinates are separate from authored edit ranges. When a
// text node is split after decoding, walk its original spelling once in
// order, accounting for escapes, references and stripped continuation space.
const recoveredRanges = new WeakMap();
const recoveredProse = new WeakSet();
export function diagnosticPosition(node) {
  return node.position ?? recoveredRanges.get(node);
}

/** Only the plain siblings of recovered links can supply a candidate range.
 * The caller must still prove its spelling against the physical source. */
export function recoveredProseRange(node) {
  if (recoveredProse.has(node)) return recoveredRanges.get(node);
}

function recoveredSpans(source, rawIndex, text, position) {
  let decoded = 0;
  let aligned = true;
  function span(node, end) {
    if (!aligned) return;
    let from = rawIndex;
    const begin = decoded;
    while (decoded < end) {
      // The inline pass strips physical continuation indentation before
      // decoding entities. A following &Tab; or &#32; must therefore map
      // to the reference itself, not to an identical indentation unit.
      if (rawIndex > 0 && newline(source[rawIndex - 1])) {
        rawIndex = runEnd(source, rawIndex, horizontal);
        if (decoded === begin) from = rawIndex;
      }
      const ch = source[rawIndex];
      let token;
      if (ch === "&") token = readCharacterReference(source, rawIndex);
      else if (ch === backslash && asciiPunctuation(source[rawIndex + 1]))
        token = { end: rawIndex + 2, value: source[rawIndex + 1] };
      if (token && text.startsWith(token.value, decoded)) {
        rawIndex = token.end;
        decoded += token.value.length;
      } else if (ch === text[decoded]) {
        decoded++;
        rawIndex++;
      } else if (horizontal(ch)) {
        rawIndex++;
        if (begin === decoded) from = rawIndex;
      } else {
        aligned = false;
        return;
      }
    }
    if (decoded !== end) {
      aligned = false;
      return;
    }
    const range = position(from, rawIndex);
    recoveredRanges.set(node, range);
    if (node.type === "link") recoveredRanges.set(node.children[0], range);
  }
  return span;
}

function recoverAutolinks(nodes, decodedNodes, value, position) {
  const recovered = [];
  for (const node of nodes) {
    if (!decodedNodes.has(node)) {
      recovered.push(node);
      continue;
    }
    const text = node.value;
    const map = recoveredSpans(value, decodedNodes.get(node), text, position);
    let start = 0,
      hasTrail = false;
    function plain(end) {
      if (start === end) return;
      const part = { type: "text", value: text.slice(start, end) };
      if (hasTrail) part.position = undefined;
      map(part, end);
      recoveredProse.add(part);
      recovered.push(part);
    }
    for (let index = 0; index < text.length; index++) {
      const match = bareAt(text, index, true);
      if (!match) continue;
      plain(index);
      const link = {
        type: "link",
        title: null,
        url: match.prefix + match.spelling,
        position: undefined,
        children: [
          { type: "text", value: match.spelling, position: undefined },
        ],
      };
      map(link, match.end);
      recovered.push(link);
      start = match.end;
      hasTrail = match.limit > match.end;
      index = (match.limit ?? match.end) - 1;
    }
    if (!start) recovered.push(node);
    else plain(text.length);
  }
  nodes.length = 0;
  for (const node of recovered) nodes.push(node);
}

function materialize(first, value, position) {
  const nodes = [];
  const decodedNodes = new WeakMap();
  const frames = [{ token: first, nodes, linkLabel: false, virtual: false }];
  while (frames.length) {
    const frame = frames.at(-1);
    const token = frame.token;
    if (!token) {
      if (frame.recheck)
        recoverAutolinks(frame.nodes, decodedNodes, value, position);
      frames.pop();
      continue;
    }
    frame.token = token.next;
    const { type, start, end, inner } = token;
    if (start === end && !type) continue;
    const span = position(start, end);
    if (!type || (type === "bare" && frame.linkLabel)) {
      const raw = value.slice(start, end);
      const decoded = token.value ?? decodeMarkdown(raw);
      const text = appendText(
        frame.nodes,
        decoded,
        frame.virtual ? undefined : span,
      );
      if (text && !frame.linkLabel) {
        if (text.value.length === decoded.length) frame.textStart = start;
        if (token.deferred || raw !== decoded) {
          decodedNodes.set(text, frame.textStart);
          frame.recheck = true;
        }
      }
      frame.virtual = false;
      continue;
    }
    if (type === "bare" || type === "angle") {
      const link = {
        type: "link",
        title: null,
        url: token.prefix + token.spelling,
        children: [{ type: "text", value: token.spelling }],
      };
      if (token.virtual) {
        const previous = frame.nodes.at(-1);
        if (previous?.type === "text") delete previous.position;
        link.position = undefined;
        link.children[0].position = undefined;
        frame.virtual = true;
      } else {
        link.position = span;
        link.children[0].position =
          type === "angle" ? position(start + 1, end - 1) : span;
        frame.virtual = false;
      }
      frame.nodes.push(link);
      continue;
    }
    frame.virtual = false;
    const node = { type };
    for (const key of [
      "url",
      "title",
      "identifier",
      "label",
      "referenceType",
      "value",
    ])
      if (Object.hasOwn(token, key)) node[key] = token[key];
    node.position = span;
    frame.nodes.push(node);
    if (type === "image" || type === "imageReference") {
      node.alt = plainAlt(inner, value);
    } else if (
      type !== "inlineCode" &&
      type !== "html" &&
      type !== "break" &&
      type !== "footnoteReference"
    ) {
      node.children = [];
      if (inner)
        frames.push({
          token: inner,
          nodes: node.children,
          virtual: false,
          linkLabel:
            frame.linkLabel || type === "link" || type === "linkReference",
        });
    }
  }
  return nodes;
}

// The exclamation mark of a matched image label followed by an invalid
// destination still introduces markup. Do not treat it as a prose stop.
const imageAttempts = new WeakMap();
export function attemptedImage(children, offset) {
  return imageAttempts.get(children)?.has(offset) ?? false;
}

/** Parse one logical inline slice. Block prefixes are absent from value, but
 * its UTF-16 offsets are projected back into the authored source. */
export function parseInlines(
  value,
  {
    position,
    columnAt = () => 0,
    definitions = new Set(),
    footnotes = new Set(),
    table = false,
  },
) {
  value = value.replaceAll("\0", "\ufffd");
  const sentinel = {};
  const list = { tail: sentinel };
  const brackets = [];
  let attempts;
  const delimiters = [];
  const codeRuns = backtickRuns(value);
  const htmlEnds = new Map(
    htmlTerminals.map(([, terminal]) => [
      terminal,
      value.lastIndexOf(terminal),
    ]),
  );
  let links = 0;
  let index = 0;
  const raw = (start, end) => {
    appendRaw(list, start, end, brackets.length > 0);
  };
  while (index < value.length) {
    const start = index;
    const character = value[index];
    const next = value[index + 1];
    if (
      horizontal(character) ||
      newline(character) ||
      (character === backslash && newline(next))
    ) {
      const afterPadding = runEnd(value, index, horizontal);
      const escapedBreak = character === backslash;
      const at = escapedBreak ? index + 1 : afterPadding;
      if (newline(value[at])) {
        const end = lineEnd(value, at);
        const hard =
          escapedBreak ||
          (at - start >= 2 && !value.slice(start, at).includes("\t"));
        if (hard) append(list, { type: "break", start, end });
        else raw(at, end);
        index = runEnd(value, end, horizontal);
      } else {
        raw(index, afterPadding);
        index = afterPadding;
      }
      continue;
    }
    if (character === backslash && asciiPunctuation(next)) {
      raw(index, index + 2);
      index += 2;
      continue;
    }
    if (character === "\x60") {
      const afterOpening = identicalEnd(value, start);
      const code = codeAt(value, start, afterOpening, codeRuns, table);
      if (code) {
        append(list, code);
        index = code.end;
      } else {
        raw(start, afterOpening);
        index = afterOpening;
      }
      continue;
    }
    if (character === "<") {
      const angle = angleAutolink(value, start);
      if (angle) {
        append(list, { type: "angle", start, ...angle });
        index = angle.end;
        continue;
      }
      const end = htmlAt(value, start, htmlEnds);
      if (end !== undefined) {
        append(list, {
          type: "html",
          start,
          end,
          value: inlineHtmlValue(value.slice(start, end), start, columnAt),
        });
        index = end;
        continue;
      }
    }
    if (character === "[" || (character === "!" && next === "[")) {
      const image = character === "!";
      const at = image ? start + 1 : start;
      const footnote = footnoteAt(value, at, footnotes);
      const hasImageTarget =
        footnote &&
        image &&
        ((value[footnote.end] === "(" && resourceAt(value, footnote.end)) ||
          referenceAt(value, { label: at + 1 }, footnote.end - 1, definitions));
      const parent = brackets.at(-1);
      if (parent) parent.squareInside = true;
      if (footnote && !hasImageTarget) {
        if (image) raw(start, at);
        append(list, footnote);
        index = footnote.end;
      } else {
        const label = at + 1;
        const token = append(list, { start, end: label });
        brackets.push({
          token,
          label,
          floor: delimiters.length,
          image,
          links,
          squareInside: false,
        });
        index = label;
      }
      continue;
    }
    if (character === "]" && brackets.length) {
      const opener = brackets.pop();
      if (opener.image || opener.links === links) {
        const resource =
          next === "(" ? resourceAt(value, index + 1) : undefined;
        const target =
          resource ?? referenceAt(value, opener, index, definitions);
        if (target) {
          resolveDelimiters(list, delimiters, opener.floor);
          const type = opener.image ? "image" : "link";
          joinLink(list, opener, target, resource ? type : type + "Reference");
          if (!opener.image) links++;
          index = target.end;
          continue;
        }
        if (opener.image && next === "(") {
          const at = opener.token.start;
          (attempts ??= new Set()).add(position(at, at + 1).start.offset);
        }
      }
      append(list, { start, end: start + 1 });
      index++;
      continue;
    }
    // Keep the label's punctuation available to the inline grammar. A bare
    // URL in an unresolved label is recovered from the resulting text nodes.
    const bare = !brackets.length && bareAt(value, index);
    if (bare && !bare.virtual) {
      append(list, { type: "bare", start, ...bare });
      index = bare.end;
      continue;
    }
    if (character === "*" || character === "_" || character === "~") {
      const end = identicalEnd(value, start);
      if (character !== "~" || end - start <= 2) {
        const delimiter = append(list, {
          ...delimiterAt(value, start, end),
          deferred: Boolean(bare?.virtual),
        });
        if (delimiter.opens || delimiter.closes) delimiters.push(delimiter);
      } else raw(start, end);
      index = end;
      continue;
    }
    if (bare?.virtual) appendRaw(list, start, start + 1, true);
    else raw(start, start + 1);
    index++;
  }
  resolveDelimiters(list, delimiters, 0);
  const result = materialize(sentinel.next, value, position);
  if (attempts) imageAttempts.set(result, attempts);
  return result;
}
