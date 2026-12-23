// SPDX-License-Identifier: AGPL-3.0-only
import { diagnosticCollector, exceeds, fail } from "./contracts.js";
import {
  phrasingTag,
  adjacentWordLimit,
  displayedEdges,
  displayLiteral,
  literalBlocks,
  literalRunEnd,
  literalChildren,
  dollarLayout,
  expressionGap,
  inlineExpressions,
  isLineBreak,
  isStandaloneHtmlComment,
  finalWordCharacter,
  endsOperand,
  hostFragment,
} from "./literal-protection.js";
import { attemptedImage, diagnosticPosition } from "./markdown-inlines.js";
import {
  continuationPrefix,
  mappedEdits,
  verifySentenceEdits,
} from "./sentence-edit-verifier.js";
import {
  consumeLinePrefix,
  leafEnd,
  sentencePosition,
  textLeaves,
  numericContinuation,
  opaqueBlocks,
  paragraphs,
  sourceLines,
} from "./source-positions.js";
import {
  continuingEllipsis,
  georgianInitial,
  lowering,
  numberedReferenceAbbreviations,
  sentenceLower,
  terminalMarks,
} from "./sentence-policy.js";
import { maximumLength as maximumReferenceLength } from "./named-references.js";
import {
  decodeMarkdown,
  readCharacterReference,
} from "./character-references.js";
import {
  canContinueWithHtml,
  completesDefinition,
  contentStart,
  continuationStart,
  opensFootnoteDefinition,
  parse,
} from "./markdown-parser.js";

// Observed sentence policy, independent of the installed ICU segmentation data.
// A period-like mark is weaker than an emphatic or ideographic terminator.
const periods = new Set(".．․﹒");
const letterOrDigit = /^[\p{L}\p{N}]/u;
const letter = /^\p{L}/u;
const casedInitial = /^\p{Cased}/u;
const casedEnding = /\p{Cased}\p{M}*$/u;
const georgianEnding =
  /[\u10d0-\u10fa\u10fd-\u10ff\u1c90-\u1cba\u1cbd-\u1cbf]\p{M}*$/u;
const wideOpening = /^[（【「『]$/u;
const emptyGroup =
  /\([ \t]*\)|\[[ \t]*\]|\{[ \t]*\}|（[ \t]*）|【[ \t]*】|「[ \t]*」|『[ \t]*』/uy;
const upperAfterGap = /\s*["'\p{Pi}「『]*\p{Uppercase}/uy;
const connectorWord = /\p{Pc}*[\p{L}\p{N}]/uy;
const whitespace = /^\s/u;
const horizontal = /[^\S\r\n]+/uy;
const lexeme =
  /\r\n|[\r\n]|[^\S\r\n]+|[.!?．․﹒。！？｡؟։።।॥‼⁇⁈⁉﹗﹖]+|[\p{L}\p{N}\p{M}]+|./uy;
const openings = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["（", "）"],
  ["【", "】"],
  ["‘", "’"],
  ["„", "“"],
  ["“", "”"],
  ["«", "»"],
  ["‹", "›"],
  ["「", "」"],
  ["『", "』"],
  ['"', '"'],
  ["'", "'"],
  ["``", "''"],
]);
// A low double opener admits either high double mark. Otherwise
// the left high mark retains its usual role as an opener.
function matchesDelimiter(expected, raw) {
  return expected === raw || (expected === "“" && raw === "”");
}

const closingOnly = new Set(
  [...openings.values()].filter((value) => !openings.has(value)),
);
const quoteCloser = /^(?:["'”’]|'')$/u;
const attachedOpener = /^(?:[({\['"“‘«‹]|``)$/u;
const wrapEndings = /[,;:)\]}、，；：）】]$/u;
const wrapExemptWords = new Set([
  "and",
  "or",
  "but",
  "nor",
  "yet",
  "so",
  "although",
  "because",
  "where",
  "when",
  "if",
  "while",
  "which",
  "who",
  "that",
  "unless",
  "as",
]);
const abbreviations = new Set([
  ...numberedReferenceAbbreviations,
  "Mr",
  "Mrs",
  "Ms",
  "Dr",
  "Prof",
  "Rev",
  "Gov",
  "Capt",
  "Sgt",
  "Gen",
  "Col",
  "Lt",
  "Adm",
  "Jr",
  "Sr",
  "St",
  "Ave",
  "Rd",
  "Blvd",
  "Dept",
  "pp",
  "p",
  "cf",
  "viz",
  "etc",
  "vs",
  "approx",
  "est",
  "e.g",
  "i.e",
  "a.m",
  "p.m",
  "Inc",
  "Ltd",
  "Corp",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
  "Mon",
  "Tue",
  "Wed",
  "Fri",
  "Sat",
  "Sun",
  "dept",
  "inc",
  "ltd",
  "corp",
  "Ed",
  "Eds",
  "misc",
  "et",
  "al",
  "ca",
  "pg",
  "pt",
  "pts",
  "Jun",
  "Jul",
  "Thu",
]);
const openingAtomTypes = new Set([
  "emphasis",
  "strong",
  "delete",
  "inlineCode",
  "image",
  "imageReference",
  "link",
  "linkReference",
  "footnoteReference",
]);
const terminalAtomTypes = new Set([
  "emphasis",
  "strong",
  "delete",
  "inlineCode",
  "link",
]);
function sourceLine(starts, offset) {
  let low = 0,
    high = starts.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle;
  }
  return low + 1;
}

function lastAtomMark(text, node, inlineEndings) {
  if (!terminalAtomTypes.has(node.type)) return false;
  while (node.children?.length) {
    node = node.children.at(-1);
    if (node.type !== "text" && !terminalAtomTypes.has(node.type)) return false;
  }
  if (!node.position) return false;
  const { start, end } = node.position;
  const value =
    node.type === "inlineCode"
      ? (inlineEndings?.get(end.offset)?.last ?? node.value)
      : text.slice(start.offset, end.offset);
  const mark = value?.trimEnd().at(-1);
  if (!mark || !terminalMarks.test(mark)) return false;
  return {
    mark: true,
    initial: node.type === "text" && /^[A-Z]\.$/u.test(value.trim()),
    abbreviated:
      node.type === "text" &&
      mark === "." &&
      followsAbbreviation(
        text,
        start.offset + value.trimEnd().length - 1,
        start.offset,
        false,
      ),
  };
}

// Emphasis around a single annotation does not erase the preceding
// quotation's stop. Never read a destination or an image as prose.
function unwrapEmphasis(node) {
  while (
    (node.type === "strong" || node.type === "emphasis") &&
    node.children.length === 1
  )
    node = node.children[0];
  return node;
}
function annotationLink(node) {
  node = unwrapEmphasis(node);
  return (
    (node.type === "link" || node.type === "linkReference") &&
    !opaqueInline(node) &&
    citationLabel(node)?.kind !== "initial"
  );
}

function inlineBoundary(text, node, { start, end }) {
  const offset = start.offset;
  return {
    start: offset,
    end: end.offset,
    kind: node.type === "break" ? "hardBreak" : "atom",
    code: node.type === "inlineCode",
    html: node.type === "html",
    footnote: node.type === "footnoteReference",
    starter: openingAtomTypes.has(node.type),
    opaque: opaqueBoundary(node),
    bareLabel:
      node.type === "link" &&
      !["<", "["].includes(text[offset]) &&
      (node.url.startsWith("mailto:") || text.startsWith("www.", offset)),
    shortcut: node.referenceType === "shortcut" ? node.type : undefined,
    hold:
      (node.type === "delete" &&
        text[offset] === "~" &&
        text[offset + 1] !== "~") ||
      (node.type === "inlineCode" && text.startsWith("\x60\x60\x60", offset)) ||
      opensFootnoteDefinition(text, offset),
  };
}

function joinableBreak(text, cursor, quotes) {
  let left = cursor - 1;
  while (left >= 0 && /[ \t\r]/u.test(text[left])) left--;
  let right = cursor + 1;
  if (text[cursor] === "\r" && text[right] === "\n") right++;
  while (right < text.length && /[ \t]/u.test(text[right])) right++;
  return (
    !(quotes && text[right] === ">") &&
    !whitespace.test(text[left] ?? "") &&
    !whitespace.test(text[right] ?? "")
  );
}

// Images and non-textual links are opaque boundaries. Neither the
// destination, title nor alternative text supplies a word to a neighbour.
function opaqueInline(node) {
  if (node.type === "literalRange") return true;
  if (node.type === "image" || node.type === "imageReference") return true;
  if (node.type !== "link" && node.type !== "linkReference") return false;
  return !hasVisibleText(node);
}

// Styling cannot turn a badge or an empty link into visible prose.
function opaqueBoundary(node) {
  return node.children ? !hasVisibleText(node) : opaqueInline(node);
}

function hasVisibleText(node) {
  const pending = [node];
  while (pending.length) {
    const current = pending.pop();
    if (
      (current.type === "text" || current.type === "inlineCode") &&
      current.value.trim()
    )
      return true;
    for (const child of current.children ?? []) pending.push(child);
  }
  return false;
}

// Case follows the first visible letter. Only authored, unescaped
// punctuation can turn a plain reference label into a sentence cue.
function labelWord(raw) {
  for (const match of raw.matchAll(/\\[!-\/:-@\x5b-\x60{-~]|[.!?]/gu))
    if (match[0].length === 1) return true;
  return /[\p{L}\p{N}]/u.exec(decodeMarkdown(raw))?.[0];
}

// A null cue means the search was blocked. A label with no word and no
// barrier instead yields undefined and may borrow following prose.
function referenceWord(text, node, range, diagnostic, quotes) {
  if (node.type === "footnoteReference")
    return labelWord(text.slice(range.start.offset + 2, range.end.offset - 1));
  let cursor = range.start.offset + 1;
  for (const child of node.children ?? []) {
    const span = diagnostic ? diagnosticPosition(child) : child.position;
    if (!span || child.type === "break" || opaqueInline(child)) return null;
    // Check the source between child nodes as well as their contents.
    // Explicit container markers can lie outside both inline spans.
    const end =
      child.type === "text" || child.type === "html"
        ? span.end.offset
        : span.start.offset;
    while (cursor < end) {
      if (
        (text[cursor] === "\n" || text[cursor] === "\r") &&
        (diagnostic || !joinableBreak(text, cursor, quotes))
      )
        break;
      cursor++;
    }
    if (child.type === "text") {
      const word = labelWord(text.slice(span.start.offset, cursor));
      if (word !== undefined) return word;
    }
    if (cursor < end) return null;
    if (openingAtomTypes.has(child.type)) return true;
  }
}

// Read one Markdown escape, character reference or Unicode scalar inside
// the authored text span. Do not interpret decoded text as fresh markup.
function visibleUnit(text, cursor, end) {
  if (cursor >= end) return;
  if (text[cursor] === "&") {
    const ref = readCharacterReference(text, cursor);
    if (ref && ref.end <= end) return ref;
  }
  if (
    text[cursor] === "\\" &&
    cursor + 1 < end &&
    /[!-/:-@[-`{-~]/u.test(text[cursor + 1])
  )
    cursor++;
  const value = String.fromCodePoint(text.codePointAt(cursor));
  return { value, end: cursor + value.length };
}

// The caller already consumed one or two dots. Inspect at most the
// remaining dot and slash, irrespective of how either was spelled.
function directoryEnd(text, cursor, end, allowParent) {
  let next = visibleUnit(text, cursor, end);
  if (allowParent && next?.value === ".")
    next = visibleUnit(text, next.end, end);
  return next?.value === "/" ? next.end : undefined;
}

// Read one text node. An empty string marks a stop, undefined means
// the node ran out of text and null defers to the next inline for a
// symbol. A rendered stop ends the search without creating an editable
// gap in the middle of a character reference.
function proseWord(text, start, end, diagnostic, quotes, symbol) {
  let separated = true;
  let numeric;
  for (let cursor = start; cursor < end;) {
    const raw = text[cursor];
    if (
      (raw === "\n" || raw === "\r") &&
      (diagnostic || !joinableBreak(text, cursor, quotes))
    )
      return numeric ?? "";

    const unit = visibleUnit(text, cursor, end);
    cursor = unit.end;
    for (const point of unit.value) {
      if (letter.test(point)) return point;
      if (letterOrDigit.test(point)) {
        if (!symbol) return point;
        numeric = "0";
      }
      if (point === "." && separated) {
        const path = directoryEnd(text, cursor, end, true);
        if (path !== undefined) {
          cursor = path;
          separated = true;
          continue;
        }
        if (
          !/^[\p{L}\p{N}_]/u.test(visibleUnit(text, cursor, end)?.value ?? "")
        )
          return numeric ?? "";
      } else if (terminalMarks.test(point)) return numeric ?? "";
      separated = whitespace.test(point);
    }
  }
  // Symbols prefer the case of an available word. An amount still
  // counts when the next citation or comment cannot supply that word.
  const inline = symbol?.nextInline;
  if (inline && inlineStarter(inline, true).valid) return null;
  return numeric;
}

// An empty comment or symbol-only label borrows evidence of a word from
// visible prose. Walk the parsed inlines once, in reverse. Audit sees only
// the authored row. Layout also sees through a soft break it can join.
function followingProse(text, children, quoteDepth, diagnostic) {
  const following = new Map();
  let word;
  for (let index = children.length - 1; index >= 0; index--) {
    const node = children[index];
    const range = diagnostic ? diagnosticPosition(node) : node.position;
    if (!range || node.type === "break" || opaqueInline(node)) {
      word = undefined;
      continue;
    }
    const start = range.start.offset,
      end = range.end.offset;
    if (diagnostic && range.start.line !== range.end.line) word = undefined;
    if (
      node.type === "html" ||
      node.type === "footnoteReference" ||
      node.referenceType === "shortcut"
    ) {
      following.set(node, word);
      if (node.type === "html") continue;
      const cue = referenceWord(text, node, range, diagnostic, quoteDepth);
      if (cue !== undefined) word = cue ?? undefined;
      continue;
    }
    if (node.type !== "text") {
      // Inline markup supplies a word boundary without exposing a URL,
      // code spelling or tag attribute to the case rule.
      if (openingAtomTypes.has(node.type)) word = true;
      continue;
    }
    const cue = proseWord(text, start, end, diagnostic, quoteDepth);
    if (cue !== undefined) word = cue || undefined;
  }
  return following;
}

// An uppercase utterance may supply its linked ending in any
// transparent wrapper. Inspect the label rather than its destination.
function uppercaseLabel(link, inlineEndings) {
  const parts = precedingText([link], 0, inlineEndings, true);
  for (;;) {
    const { done, value } = parts.next();
    if (done) return value === true;
    if (value.type !== "text" || /\p{Lowercase}/u.test(value.value))
      return false;
  }
}

// Character-reference terminators are not rendered punctuation.
// Look back over just the adjacent source word when decoding is needed.
function renderedWordBefore(text, end) {
  const floor = Math.max(0, end - maximumReferenceLength);
  const amp = text.slice(floor, end).lastIndexOf("&");
  if (amp < 0) return false;
  const start = floor + amp;
  const ref = readCharacterReference(text, start);
  if (!ref || ref.end !== end) return false;
  let prefix = start;
  while (prefix > 0 && text[prefix - 1] === "\\") prefix--;
  return (start - prefix) % 2 === 0 && /[\p{L}\p{N}]$/u.test(ref.value);
}

function clauseBeforeGap(text, end) {
  while (end > 0) {
    if (text[end - 1] !== ";") return /[,:!?，；：！？]/u.test(text[end - 1]);
    let start = end - 1;
    while (start > 0 && !whitespace.test(text[start - 1])) start--;
    const visible = decodeMarkdown(text.slice(start, end)).trimEnd();
    if (visible) return /[,;:!?，；：！？]$/u.test(visible);
    end = start;
    while (end > 0 && whitespace.test(text[end - 1])) end--;
  }
  return false;
}

// Distinguish an initial in a title from a pronoun at a clause edge.
// A transparent wrapper can contain the preceding clause too.
function clausePronoun(text, token, earlier, inlineEndings) {
  const begins =
    earlier?.raw === "‘" ||
    (earlier?.kind === "gap" && clauseBeforeGap(text, earlier.start));
  if (token.kind === "text") return begins && /^[iI]$/u.test(token.raw);
  if (!token.node) return false;
  const fragments = precedingText([token.node], 0, inlineEndings, true);
  let host = false;
  for (;;) {
    const part = fragments.next();
    if (part.done) return begins && host && part.value === true;
    if (part.value.type !== "text") return false;
    let value = part.value.value;
    if (!host) {
      if (!/[iI]$/u.test(value)) return false;
      host = true;
      value = value.slice(0, -1);
    }
    const left = value.trimEnd();
    if (left) return /[,;:!?，；：！？]$/u.test(left);
  }
}

function tokens(text, paragraph, quoteDepth, diagnostic, hints) {
  const prose = proseTokens(text, paragraph, quoteDepth, diagnostic, hints);
  return hints.texMarks ? withTexDelimiters(prose, hints.texMarks) : prose;
}

const texOpen = 1,
  texClose = 2,
  measurement = 3,
  literalMark = 4;
function* withTexDelimiters(prose, { start, marks }) {
  let next;
  for (const token of prose) {
    if (next !== undefined && token.start < next) continue;
    const role = marks[token.start - start];
    if (!role) yield token;
    else if (role === literalMark) yield { ...token, kind: "literal" };
    else {
      // Keep paired TeX marks distinct from literal Unicode quotes.
      next = token.start + 2;
      yield {
        ...token,
        kind: role === measurement ? "literal" : "text",
        raw: role === texOpen ? "``" : "''",
        end: next,
      };
    }
  }
}

function escapedMark(text, start) {
  let left = start;
  while (left && text[left - 1] === "\\") left--;
  return (start - left) % 2 !== 0;
}

const texNumericCitation = /\$\^(?:\{\p{Nd}+\}|\p{Nd}+)\$/uy;

const texBracketCitation = /\[\^?\p{Nd}+\]/uy;
// Match only a gap in the current text leaf. Parsed hard breaks, inline
// atoms, and explicit quote prefixes cannot participate in a soft join.
const texSpacing = /[ \t]*(?:\r\n?|\n)[ \t]*|[ \t]+/uy;

function texGapEnd(text, start, end) {
  texSpacing.lastIndex = start;
  return texSpacing.test(text) && texSpacing.lastIndex <= end
    ? texSpacing.lastIndex
    : start;
}

function texMeasurement(text, first, token) {
  if (
    !/\p{Nd}$/u.test(
      text.slice(Math.max(token.adjacent.start, first.start - 2), first.start),
    )
  )
    return false;
  const next = texGapEnd(text, token.end, token.textEnd);
  return (
    next > token.end &&
    next < token.textEnd &&
    (/^\p{Ll}/u.test(text.slice(next, Math.min(next + 2, token.textEnd))) ||
      (text[next] === "×" &&
        /^\p{Nd}/u.test(
          text.slice(texGapEnd(text, next + 1, token.textEnd), token.textEnd),
        )))
  );
}

function texClosingEdge(text, first, token, scopeEnd, contentEnd) {
  if (
    contentEnd > token.adjacent.start &&
    text[contentEnd - 1] === "=" &&
    texGapEnd(text, contentEnd, first.start) === first.start
  )
    return false;
  const after = text[token.end] ?? "";
  if (
    after === "." &&
    /^[\p{ID_Start}$_]/u.test(text.slice(token.end + 1, token.end + 3))
  ) {
    // A numeric citation may follow the period instead of a property.
    texNumericCitation.lastIndex = token.end + 1;
    return (
      texNumericCitation.test(text) &&
      texNumericCitation.lastIndex <= token.textEnd
    );
  }
  if (
    !whitespace.test(text[first.start - 1] ?? "") ||
    token.end === scopeEnd ||
    terminalMarks.test(after) ||
    closingOnly.has(after) ||
    quoteCloser.test(after) ||
    /[,;:\u2013\u2014-]/u.test(after)
  )
    return true;
  if (after === "[") {
    if (token.end === token.textEnd) {
      const next = token.adjacent.nodes[token.adjacent.index];
      return citationLabel(next)?.kind === "citation";
    }
    texBracketCitation.lastIndex = token.end;
    if (
      texBracketCitation.test(text) &&
      texBracketCitation.lastIndex <= token.textEnd
    )
      return true;
  }
  return (
    contentEnd > token.adjacent.start &&
    terminalMarks.test(text[contentEnd - 1])
  );
}

function texPairStart(text, first, token) {
  return (
    first?.kind === "text" &&
    token?.kind === "text" &&
    !first.escaped &&
    !token.escaped &&
    first.end === token.start &&
    first.textEnd === token.textEnd &&
    token.end === first.start + 2 &&
    first.raw === token.raw &&
    (token.raw === "`" || token.raw === "'") &&
    text[first.start - 1] !== token.raw &&
    text[token.end] !== token.raw &&
    !escapedMark(text, first.start)
  );
}

// An unmatched bracket cannot own a speech closer. Mark it before the
// speech pass, when later closers and sibling titles are still visible.
// A digit-adjacent directional close may be an inch mark only if a real
// surplus closer remains after reserving one per open title.
function markLiteralDelimiters(
  text,
  paragraph,
  quoteDepth,
  diagnostic,
  hints,
  markLiteral,
) {
  let brackets = new Uint32Array(8),
    depth = 0;
  let numeric = new Uint32Array(8),
    count = 0,
    open = 0;
  function grow(offsets) {
    const larger = new Uint32Array(offsets.length * 2);
    larger.set(offsets);
    return larger;
  }
  const start = paragraph.position.start.offset;
  function finish() {
    while (depth) markLiteral(brackets[--depth]);
    count = open = 0;
  }
  for (const token of proseTokens(
    text,
    paragraph,
    quoteDepth,
    diagnostic,
    hints,
  )) {
    if (token.kind === "hardBreak") finish();
    if (token.kind !== "text" || token.escaped) continue;
    const raw = token.raw;
    if (raw.length !== 1) continue;
    const offset = token.start - start + 1;
    if (/^[()[\]{}"]$/u.test(raw) && escapedMark(text, token.start)) {
      markLiteral(offset);
      continue;
    }
    if ("([{".includes(raw)) {
      if (depth === brackets.length) brackets = grow(brackets);
      brackets[depth++] = offset;
    } else if (depth && ")]}".includes(raw)) {
      if (openings.get(text[start + brackets[depth - 1] - 1]) === raw) depth--;
    } else if (raw === "“") open++;
    else if (raw === "”") {
      const digit = /\p{Nd}$/u.test(
        text.slice(Math.max(start, token.start - 2), token.start),
      );
      if (open) {
        open--;
        if (digit) {
          if (count === numeric.length) numeric = grow(numeric);
          numeric[count++] = offset;
        }
      } else if (digit) markLiteral(offset);
      else if (count) markLiteral(numeric[--count]);
    }
  }
  finish();
}

// Each frame owns both its confirmed delimiters and its provisional ends.
// Root is frame zero. Stack indices survive geometric growth; popping restores
// the previous owner in constant time even for mismatched delimiters.
const parentOfKind = 1,
  opener = 2,
  clauseCloser = 3,
  numericMark = 4,
  singleStart = 5,
  possibleEnd = 6,
  numericEnd = 7,
  frameWidth = 8;
const leftMarks = "([{（【“‘«‹「『\"'";
const rightMarks = ")]}）】”’»›」』\"'";

function texQuotationMarks(text, paragraph, quoteDepth, diagnostic, hints) {
  const start = paragraph.position.start.offset;
  const end = paragraph.position.end.offset;
  const source = text.slice(start, end);
  if (!source.includes("``") || !source.includes("''")) return;
  const top = new Uint32Array(leftMarks.length);
  let stack = new Uint32Array(frameWidth * 8);
  let frame = 0,
    marks,
    previous,
    contentEnd = start;
  function push(kind, offset) {
    frame += frameWidth;
    if (frame === stack.length) {
      const grown = new Uint32Array(stack.length * 2);
      grown.set(stack);
      stack = grown;
    }
    stack[frame] = kind;
    stack[frame + parentOfKind] = top[kind];
    stack[frame + singleStart] = leftMarks[kind] === "'" ? offset : 0;
    stack[frame + possibleEnd] = 0;
    stack[frame + numericEnd] = 0;
    top[kind] = frame;
  }
  function finish(close = stack[frame + clauseCloser]) {
    const open = stack[frame + opener];
    if (open && close) {
      marks ??= new Uint8Array(source.length);
      marks[open - 1] = texOpen;
      marks[close - 1] = texClose;
    }
    stack[frame + opener] =
      stack[frame + clauseCloser] =
      stack[frame + numericMark] =
        0;
  }
  function chooseEnd(earlier, later) {
    // Only a padded candidate remains provisional. An attached speech
    // end stays in its own clause even if an inch mark follows later.
    if (!earlier) return later;
    return whitespace.test(text[start + earlier - 2] ?? "") &&
      !whitespace.test(text[start + later - 2] ?? "")
      ? later
      : earlier;
  }
  function markLiteral(offset) {
    marks ??= new Uint8Array(source.length);
    marks[offset - 1] = literalMark;
  }
  function pop() {
    finish();
    top[stack[frame]] = stack[frame + parentOfKind];
    frame -= frameWidth;
  }
  function retireUnmatched(floor = 0) {
    if (!stack[frame + singleStart] || stack[frame + opener]) {
      pop();
      return;
    }
    // Resolve numeric titles and unmatched apostrophes together. An
    // enclosing matched frame is a hard floor for this retirement.
    // Each retired frame is visited at most twice, even for long elision runs.
    const last = frame;
    let pending = 0;
    do {
      const local = stack[frame + possibleEnd];
      if (local) pending = pending ? chooseEnd(local, pending) : local;
      pop();
    } while (
      frame > floor &&
      !stack[frame + opener] &&
      (stack[frame + singleStart] || stack[frame + numericEnd])
    );
    if (pending && stack[frame + opener]) {
      finish(chooseEnd(stack[frame + clauseCloser], pending));
      for (let child = frame + frameWidth; child <= last; child += frameWidth)
        if (stack[child + singleStart]) markLiteral(stack[child + singleStart]);
    }
  }
  function reset() {
    while (frame) retireUnmatched();
    finish();
  }
  markLiteralDelimiters(
    text,
    paragraph,
    quoteDepth,
    diagnostic,
    hints,
    markLiteral,
  );
  for (const token of proseTokens(
    text,
    paragraph,
    quoteDepth,
    diagnostic,
    hints,
  )) {
    const prior = previous;
    previous = token;
    if (
      prior &&
      prior.kind !== "gap" &&
      !(prior.raw === "'" && token.raw === "'")
    )
      contentEnd = prior.end;
    if (token.kind === "hardBreak") reset();
    if (
      token.kind !== "text" ||
      token.escaped ||
      marks?.[token.start - start] === literalMark
    )
      continue;
    const raw = token.raw;
    if (texPairStart(text, prior, token)) {
      const offset = prior.start - start + 1;
      if (raw === "`") {
        while (frame && stack[frame + numericEnd]) pop();
        finish();
        stack[frame + opener] = offset;
      } else if (texMeasurement(text, prior, token)) {
        marks ??= new Uint8Array(source.length);
        marks[offset - 1] = measurement;
      } else if (!texClosingEdge(text, prior, token, end, contentEnd)) continue;
      else {
        // A still-pending numeric close owns the end of its title when the
        // enclosing speech ends before any other matching close arrives.
        while (frame && stack[frame + numericEnd]) pop();
        if (!stack[frame + opener]) {
          if (stack[frame + singleStart])
            stack[frame + possibleEnd] = chooseEnd(
              stack[frame + possibleEnd],
              offset,
            );
          continue;
        }
        const opening = start + stack[frame + opener] - 1;
        if (contentEnd <= opening + 2) {
          finish();
          continue;
        }
        // A numeric mark inside a host can denote the host's actual end.
        // Confirm that the enclosing quotation has its own separate closer.
        if (
          stack[frame + numericMark] &&
          text[token.end] !== rightMarks[stack[frame]]
        )
          continue;
        const padded = whitespace.test(text[prior.start - 1] ?? "");
        if (padded && /[,;:\u2013\u2014-]/u.test(text[token.end] ?? "")) {
          // A clause-ending pair can also be the literal empty string in
          // speech. Only a later attached pair can settle that ambiguity.
          stack[frame + clauseCloser] ||= offset;
        } else finish(chooseEnd(stack[frame + clauseCloser], offset));
      }
      continue;
    }
    if (
      raw === "'" &&
      (text[token.start - 1] === "'" || text[token.end] === "'")
    )
      continue;
    const opens = leftMarks.indexOf(raw);
    const closes = rightMarks.indexOf(raw);
    if (opens < 0 && closes < 0) continue;

    const adjacent = prior?.end === token.start && prior.kind !== "gap";
    if (
      adjacent &&
      (raw === '"' || (raw === "”" && stack[top[closes] + opener])) &&
      /\p{Nd}$/u.test(prior.raw)
    ) {
      // Only a later close on this frame can prove that a numeric mark
      // was a measurement. Until then retain the latest possible close.
      if (frame && top[closes] === frame && !stack[frame + opener]) {
        if (stack[frame + numericEnd]) markLiteral(stack[frame + numericEnd]);
        stack[frame + numericEnd] = token.start - start + 1;
      } else if (top[closes] && stack[top[closes] + opener])
        stack[top[closes] + numericMark] = 1;
      continue;
    }
    if (raw === "’" && adjacent && internalCurlyMark(text, token, prior))
      continue;
    if (
      raw === "'" &&
      adjacent &&
      apostropheRole(text, token, prior, Boolean(top[closes])) === "internal"
    )
      continue;
    if (
      opens >= 0 &&
      (opens !== closes ||
        ((!top[opens] || !adjacent) &&
          delimiterRole(text, token, [], !adjacent) === "open"))
    ) {
      push(opens, token.start - start + 1);
    } else if (closes >= 0 && top[closes]) {
      while (stack[frame] !== closes) retireUnmatched(top[closes]);
      const numeric = stack[frame + numericEnd];
      pop();
      if (numeric) {
        // A second close can belong to an enclosing title of the same
        // kind. Reserve that structural pair before assigning an inch mark.
        // A TeX opener in the parent still needs its separate speech end.
        if (frame && frame === top[closes] && !stack[frame + opener])
          stack[frame + numericEnd] = numeric;
        else markLiteral(numeric);
      }
    }
  }
  reset();
  if (marks) return { start, marks };
}

// Read only the two runs touching a tight ellipsis. Each identifier
// can participate in at most two ranges, including in a long chain.
const rangeEndpoints = /(?<=([\p{ID_Continue}]+))\.\.\.([\p{ID_Continue}]+)/uy;
const indexSuffix = /(?<!\p{Nd})\p{Nd}+$/u;
function identifierRange(text, offset, start, end) {
  rangeEndpoints.lastIndex = offset;
  const match = rangeEndpoints.exec(text);
  if (
    !match ||
    offset - match[1].length < start ||
    rangeEndpoints.lastIndex > end
  )
    return false;
  const [, left, right] = match;
  const index = left.search(indexSuffix);
  return (
    index > 0 &&
    /^[\p{ID_Start}_]/u.test(left) &&
    right.search(indexSuffix) === index &&
    right.startsWith(left.slice(0, index))
  );
}

function* proseTokens(
  text,
  paragraph,
  quoteDepth,
  diagnostic,
  { inlineHtml, inlineEndings, auditChildren },
) {
  let visibleWords, curlyPairs;
  // A later source closer can confirm an apostrophe in a linked word.
  // Compute once per token stream, never by scanning each suffix.
  function followedByCurlyClose(offset) {
    if (!curlyPairs) {
      curlyPairs = new Set();
      // A digit group or linked name carries its own word evidence.
      // An ordinary annotation still needs a definite end. An elision
      // starts a word and cannot confirm the preceding title.
      const scopes = [];
      let stops = 0,
        pending = [],
        strong = [],
        words = [];
      let previous, before;
      for (const part of tokens(text, paragraph, quoteDepth, diagnostic, {
        inlineHtml,
        inlineEndings,
        auditChildren,
      })) {
        // A possessive inside another quotation cannot close the
        // earlier title. Restore its evidence on leaving the nested scope.
        if (part.kind === "hardBreak") scopes.length = 0;
        if (
          part.kind === "gap" &&
          ((previous?.mark && !previous.abbreviated) ||
            (terminalMarks.test(previous?.raw ?? "") &&
              !(
                previous.raw === "." &&
                followsAbbreviation(
                  text,
                  previous.start,
                  paragraph.position.start.offset,
                  false,
                )
              )))
        )
          stops++;
        // An attached stop can be diagnostic-only. It still separates
        // statements for the purpose of retiring weak quote evidence.
        if (
          part.kind === "text" &&
          letterOrDigit.test(part.raw) &&
          (letterOrDigit.test(before?.raw ?? "") ||
            before?.kind === "atom" ||
            (before?.raw === ";" &&
              renderedWordBefore(text, previous.start))) &&
          /^[!?！？]$/u.test(previous?.raw ?? "")
        )
          stops++;
        if (part.raw === "“") {
          scopes.push({ pending, strong, words, stops });
          stops = 0;
          pending = [];
          strong = [];
          words = [];
        } else if (part.raw === "”" && scopes.length)
          ({ pending, strong, words, stops } = scopes.pop());
        if (part.kind === "hardBreak" || part.raw === "‘")
          pending.length = strong.length = words.length = 0;
        const left = previous,
          earlier = before;
        before = left;
        previous = part;
        if (part.raw !== "’") continue;
        const host = wordBefore(text, part, left);
        const rendered = adjacentWord(text, part);
        const next = rendered.tail;
        const link = adjacentLink(part);
        // A leading word elision may follow a straight opening quote.
        // A numeric link after a closing quote or at a terminal boundary
        // is instead an annotation. Do not treat it as a new word.
        if (!host) {
          // A straight mark after a word closes the inner quotation.
          const opening =
            left?.kind === "text" &&
            openings.has(left.raw) &&
            (openings.get(left.raw) !== left.raw ||
              !earlier ||
              earlier.kind === "gap" ||
              earlier.kind === "hardBreak" ||
              openings.has(earlier.raw));
          const separated =
            !left || left.kind === "gap" || left.kind === "hardBreak";
          if ((opening || separated) && letterOrDigit.test(next)) continue;
          if (
            citationLabel(link)?.kind === "citation" &&
            ((opening && openings.get(left.raw) !== left.raw) ||
              (separated &&
                part.adjacent.nodes[part.adjacent.index + 1] &&
                !labelBoundary(
                  text,
                  part.adjacent.nodes[part.adjacent.index + 1],
                  diagnostic,
                )))
          )
            continue;
        }
        if (
          host &&
          !citationStartsAt(part) &&
          (link || letterOrDigit.test(next))
        ) {
          const word = linkedWordKind(text, part, left, host, next);
          // The leading group of a quantity has one to three digits.
          // A year or identifier before a file-size label cannot establish
          // a grouping on the strength of a later possessive alone.
          const digits =
            /^\p{Nd}/u.test(host) && /^\p{Nd}{3}(?!\p{Nd})/u.test(next);
          const leading = digits && link && hostKind(text, part, left, true);
          const group =
            digits && (!link || leading === "number" || leading === "range");
          const quantity =
            group &&
            (!link ||
              (leading === "number" && /^\p{Nd}{3}[.,]\p{Nd}/u.test(next)) ||
              (leading !== "range" &&
                completeLabelToken(link, part, true) &&
                /^\p{Nd}{3}(?:[.,]\p{Nd}|$)/u.test(next)));
          // A pronoun at the opening of speech and a linked ending
          // can be confirmed by an s-final word. An initial within a
          // title still needs a definite close, not a trailing possessive.
          const extended =
            link &&
            linkedEnding(text, part, left, link, rendered).extendedPronoun;
          if (
            quantity ||
            word === "name" ||
            (extended &&
              (sentenceLower(rendered.tail) ||
                (earlier?.raw === "‘" &&
                  uppercaseLabel(link, inlineEndings))) &&
              clausePronoun(text, left, earlier, inlineEndings))
          )
            strong.push({ at: part.start, stops });
          else if (word || group || extended) words.push(part.start);
          else if (
            !link ||
            !labelBoundary(
              text,
              part.adjacent.nodes[part.adjacent.index + 1],
              diagnostic,
            )
          )
            pending.push(part.start);
        } else {
          // A weak possessive is not an endpoint for a pending word.
          // The closing mark can follow an inline atom or a clause comma.
          const weak = trailingApostrophe(text, part, left);
          if (!weak) {
            for (const at of words) curlyPairs.add(at);
            words.length = 0;
            for (const at of pending) curlyPairs.add(at);
          }
          // A weak possessive cannot confirm through an independent sentence.
          for (const candidate of strong) {
            if (weak && stops - candidate.stops > 1) words.push(candidate.at);
            else curlyPairs.add(candidate.at);
          }
          pending.length = strong.length = 0;
        }
      }
    }
    return curlyPairs.has(offset);
  }
  function boundary(node, range) {
    const result = inlineBoundary(text, node, range);
    if (result.footnote || result.shortcut)
      result.referenceWord = referenceWord(
        text,
        node,
        range,
        diagnostic,
        quoteDepth,
      );
    if (result.html) {
      const original = inlineHtml?.get(result.start);
      const ending = inlineEndings?.get(result.end);
      result.wrapperEnd = original?.end;
      // Protected tags can span several tokens. Anchor this decision to the
      // start of the original tag, never the closing wrapper.
      const at = ending?.start ?? result.start;
      result.attachedBreak =
        (ending ? ending.lineBreak : isLineBreak(node.value)) &&
        at > paragraph.position.start.offset &&
        !whitespace.test(text[at - 1]);
      result.tagRole = ending ? ending.role : phrasingTag(node.value);
      result.comment =
        original?.comment ?? text.startsWith("<!--", result.start);
      result.hasWord =
        original?.hasWord ??
        (result.comment &&
          /[\p{L}\p{N}]/u.test(text.slice(result.start, result.end)));
    }
    if (
      result.comment ||
      result.footnote ||
      result.shortcut === "linkReference"
    ) {
      visibleWords ??= followingProse(text, children, quoteDepth, diagnostic);
      result.followingWord = visibleWords.get(node);
    }
    return result;
  }
  const children = auditChildren ?? literalChildren(text, paragraph);
  for (const [index, node] of children.entries()) {
    // A recovered atom must not reset an enclosing quotation or bracket.
    // Its source coordinates supply context, not permission to change a gap.
    const range = diagnosticPosition(node);
    if (!range) {
      yield { kind: "hardBreak", start: paragraph.position.end.offset };
      continue;
    }
    const start = range.start.offset,
      end = range.end.offset;
    if (node.type !== "text") {
      yield {
        ...boundary(node, range),
        ...lastAtomMark(text, node, inlineEndings),
        node,
        wordEnd:
          (text[end] === "'" ||
            text[end] === "’" ||
            text.startsWith("\\'", end)) &&
          visibleEnding(children, index, inlineEndings),
      };
      continue;
    }
    const readOnly = !diagnostic && !sentencePosition(text, node, paragraph);
    const following = children[index + 1];
    const nextInline =
      following?.position &&
      (openingAtomTypes.has(following.type) || following.type === "html")
        ? boundary(following, following.position)
        : undefined;
    const literals = dollarLayout(text, start, end, (source, at, limit) =>
      expressionGap(source, at, limit, quoteDepth),
    );
    let floors = 0;
    let literal = literals.next().value;
    for (let cursor = start; cursor < end;) {
      const offset = cursor;
      if (literal?.start === offset) {
        cursor = literal.end;
        yield {
          kind: "text",
          start: offset,
          end: cursor,
          raw: "$",
          formula: true,
          joins: readOnly ? undefined : literal.joins,
          textEnd: end,
          nextInline,
        };
        literal = literals.next().value;
        continue;
      }
      // Empty delimiters can extend a terminal run. Keep their source
      // bytes on the preceding line and inspect the gap after the group.
      if (
        openings.has(text[cursor]) &&
        terminalMarks.test(text[cursor - 1] ?? "")
      ) {
        emptyGroup.lastIndex = cursor;
        if (emptyGroup.test(text) && emptyGroup.lastIndex <= end) {
          cursor = emptyGroup.lastIndex;
          if (cursor - offset > 2) {
            // A padded option marker like ( ) can introduce a number.
            // Only a following capital preserves its sentence boundary.
            upperAfterGap.lastIndex = cursor;
            yield {
              start: offset,
              end: cursor,
              kind: "group",
              raw: text.slice(offset, cursor),
              mark:
                upperAfterGap.test(text) &&
                upperAfterGap.lastIndex <= paragraph.position.end.offset,
            };
          }
          continue;
        }
      }
      lexeme.lastIndex = cursor;
      const match = lexeme.exec(text);
      cursor = Math.min(end, match ? lexeme.lastIndex : cursor + 1);
      // Tokenize both dots and the slash together. A directory can start
      // new prose, but its own punctuation never starts another search.
      if (
        text[offset] === "." ||
        text[offset] === "\\" ||
        text[offset] === "&"
      ) {
        const first = visibleUnit(text, offset, end);
        if (first.value === ".")
          cursor = directoryEnd(text, first.end, end, true) ?? cursor;
      }
      // Keep the escaped mark and its source span together, so both
      // delimiter passes see the same preceding atom.
      const escapePrefix =
        text[offset] === "\\" && cursor === offset + 1 && cursor < end;
      const escaped = escapePrefix && text[cursor] === "'";
      if (escaped || (escapePrefix && text[cursor] === "\\")) cursor++;
      // A standalone quote character delimited by a pair of straight
      // quotes is a single literal token. All three units must belong to
      // this text node. Never consume a suffix of a longer quote run.
      if (
        (text[offset] === "'" || text[offset] === '"') &&
        offset + 2 < end &&
        /['"]/u.test(text[offset + 1]) &&
        text[offset + 2] === text[offset] &&
        (offset === paragraph.position.start.offset ||
          /[\s\p{Sm}]/u.test(text[offset - 1])) &&
        (offset + 3 === end ||
          /[\s\p{Sm}]/u.test(text[offset + 3]) ||
          terminalMarks.test(text[offset + 3]) ||
          wrapEndings.test(text[offset + 3]))
      )
        cursor = offset + 3;
      const raw = escaped ? "'" : text.slice(offset, cursor);
      // Only a paired floor in this text leaf can supply the closing
      // delimiter of a factorial. Leave prose exclamations as stops.
      if (raw === "⌊") floors++;
      if (raw === "⌋" && floors) floors--;
      const internal =
        (raw === "..." && identifierRange(text, offset, start, end)) ||
        (raw === "!" &&
          floors > 0 &&
          cursor < end &&
          text[cursor] === "⌋" &&
          /[\p{L}\p{Nd})]$/u.test(
            text.slice(Math.max(start, offset - 2), offset),
          ));
      const lineBreak = raw === "\n" || raw === "\r" || raw === "\r\n";
      if (lineBreak) {
        cursor = consumeLinePrefix(text, cursor, end, quoteDepth, paragraph);
        if (!quoteDepth && cursor === end && !readOnly)
          cursor = leafEnd(text, end, following);
      }
      yield {
        start: offset,
        end: cursor,
        raw,
        lineBreak,
        readOnly,
        textEnd: end,
        escaped,
        adjacent:
          raw === "'" || raw === "’" || raw === '"'
            ? {
                nodes: children,
                followedByCurlyClose,
                start,
                index: index + 1,
                diagnostic,
                inlineHtml,
                inlineEndings,
              }
            : undefined,
        nextInline,
        formulaAhead: literal !== undefined,
        kind:
          lineBreak || whitespace.test(raw)
            ? "gap"
            : internal
              ? "literal"
              : "text",
      };
    }
  }
}

function followsAbbreviation(text, start, paragraphStart, initials = true) {
  // All admitted abbreviations are short. Bound lookbehind independently of
  // paragraph length, and include one extra code unit for a word boundary.
  const preceding = text.slice(Math.max(paragraphStart, start - 12), start);
  const form = /(?:^|([^\p{L}\p{N}.]))([A-Za-z.]+)$/u.exec(preceding);
  if (!form) return false;
  const [, boundary, word] = form;
  return (
    abbreviations.has(word) ||
    (initials &&
      /^[A-Z]$/u.test(word) &&
      boundary !== "/" &&
      boundary !== "_" &&
      !/[\p{L}\p{N}][&-][A-Z]$/u.test(preceding))
  );
}

// An attached numeric label is a citation, not another letter of the
// preceding word. Inspect the label through emphasis, never its target.
function citationLabel(node) {
  if (node?.type === "footnoteReference") return { kind: "citation" };
  if (node?.type !== "link" && node?.type !== "linkReference") return null;
  const stack = [node.children.values()];
  let number = false;
  let padding = false;
  let initial = null;
  while (stack.length) {
    const { value: part, done } = stack.at(-1).next();
    if (done) {
      stack.pop();
    } else if (part.type === "text" || part.type === "inlineCode") {
      for (const point of part.value) {
        if (initial) {
          if (!/^\p{M}$/u.test(point)) return null;
          initial.decorated = true;
        } else if (/^[ \t\r\n]$/u.test(point)) padding = true;
        else if (/^\p{N}$/u.test(point)) {
          // A numeric label may have padding at either edge, even
          // when its digits span markup. A gap between digits is visible.
          if (number && padding) return null;
          number = true;
          padding = false;
        } else if (!number && !padding && letter.test(point))
          initial = {
            kind: "initial",
            tail: point,
            decorated: false,
            startsInCode: part.type === "inlineCode",
          };
        else return null;
      }
    } else if (
      part.type === "html" &&
      (part.value.startsWith("<!--") || phrasingTag(part.value))
    ) {
      continue;
    } else if (terminalAtomTypes.has(part.type) && part.children?.length) {
      stack.push(part.children.values());
    } else return null;
  }
  return number ? { kind: "citation" } : initial;
}

// Read the last visible base character, walking back over detached
// combining marks and transparent formatting. Top-level comments and
// citations separate words, even if they contain letters themselves.
function* precedingText(nodes, index, inlineEndings, throughOpening = false) {
  const stack = [{ nodes, index }];
  while (stack.length) {
    const current = stack.at(-1);
    if (current.index < 0) {
      stack.pop();
      continue;
    }
    const node = current.nodes[current.index--];
    const hint = inlineEndings?.get(node.position?.end.offset);
    if (hint || node.type === "html") {
      if (hint?.word !== undefined) {
        yield hint;
        continue;
      }
      const role = hint ? hint.role : phrasingTag(node.value);
      const comment = hint ? hint.comment : node.value.startsWith("<!--");
      if (
        role !== "close" &&
        role !== "anchor-close" &&
        role !== "word-break" &&
        !(throughOpening && (role === "open" || role === "anchor-open")) &&
        !(stack.length > 1 && comment)
      )
        return;
      // The protected wrapper can span several parsed nodes.
      if (hint) {
        while (
          current.index >= 0 &&
          current.nodes[current.index].position?.start.offset >= hint.start
        )
          current.index--;
      }
    } else if (node.type === "text" || node.type === "inlineCode") {
      yield node;
    } else if (
      (terminalAtomTypes.has(node.type) || node.type === "linkReference") &&
      node.children?.length &&
      citationLabel(node)?.kind !== "citation" &&
      !opaqueInline(node)
    ) {
      stack.push({ nodes: node.children, index: node.children.length - 1 });
    } else return;
  }
  // A suffix match requires complete traversal. Early returns above
  // report an opaque boundary even if some trailing text was visible.
  return true;
}

function visibleOperand(node, inlineEndings) {
  const { done, value: part } = precedingText([node], 0, inlineEndings).next();
  return !done && (part.operand ?? endsOperand(part.value));
}

function visibleEnding(nodes, index, inlineEndings) {
  for (const part of precedingText(nodes, index, inlineEndings)) {
    if (part.word !== undefined) return part.word;
    if (!/^\p{M}*$/u.test(part.value)) return finalWordCharacter(part.value);
  }
  return false;
}

function hostIndex({ index }, previous) {
  return previous?.opaque ? index - 3 : index - 1;
}

// Read the word, not just its last letter. The linked pronoun needs at
// most two scalars. A measurement needs a run of decimal digits all the
// way to a word boundary. Stop at an opaque object or any other word.
function hostKind(text, token, previous, group = false) {
  let digits = 0,
    range = false;
  const { nodes, index, inlineEndings, start } = token.adjacent;
  let kind;
  for (const part of precedingText(
    nodes,
    hostIndex(token.adjacent, previous),
    inlineEndings,
    true,
  )) {
    let fragment = part.host;
    if (part === nodes[index - 1]) {
      // Only decode the adjacent run. Include the boundary so it can
      // stop traversal before a preceding inline even for encoded text.
      let begin = token.start;
      while (begin > start && !/[\s'’]/u.test(text[begin - 1])) begin--;
      fragment = hostFragment(
        decodeMarkdown(text.slice(Math.max(start, begin - 1), token.end)).slice(
          0,
          -1,
        ),
      );
    }
    fragment ??= hostFragment(part.value, part.type === "inlineCode");
    if (range) {
      if (fragment.kind === "number")
        return digits > 3 ? "long-number" : "range";
      break;
    }
    if (group && fragment.ellipsis && digits) {
      range = true;
      continue;
    }
    if (group && fragment.dotted)
      return fragment.rangeEnd
        ? digits + fragment.digits > 3
          ? "long-number"
          : "range"
        : "other";
    if (group && fragment.kind === "number") digits += fragment.digits;
    if (fragment.kind) {
      if (kind && (kind !== "number" || fragment.kind !== "number"))
        return "other";
      kind = fragment.kind;
    }
    if (fragment.boundary) break;
  }
  return group && kind === "number" && digits > 3 ? "long-number" : kind;
}

// Iterate over visible text only. Stop at an image, a break, an
// empty link or any other boundary instead of reading its metadata.
function* adjacentText(
  token,
  {
    afterLabel = false,
    throughHtml = afterLabel,
    quoted = false,
    withinWrapper = false,
  },
) {
  if (!afterLabel)
    yield {
      start: token.end,
      end: token.textEnd,
      nodeIndex: token.adjacent.index,
    };
  const stack = [{ ...token.adjacent }];
  if (afterLabel) stack[0].index++;
  let emptyAnchor = false;
  let depth = 0;
  while (stack.length) {
    const current = stack.at(-1);
    const child = current.nodes[current.index++];
    if (child?.type === "text" || child?.type === "inlineCode")
      emptyAnchor = false;
    if (!child) {
      stack.pop();
    } else if (citationLabel(child)?.kind === "citation") {
      // In a quotation a citation can be the entire content. Its
      // payload is never word or delimiter evidence.
      if (quoted) {
        yield { citation: true };
        continue;
      }
      // A citation ends the word. Retain the position of a quote
      // immediately after it, without reading its label as prose.
      const next = current.nodes[current.index];
      if (stack.length === 1 && next?.type === "text") {
        const span = token.adjacent.diagnostic
          ? diagnosticPosition(next)
          : next.position;
        if (span)
          yield {
            citationEnd: {
              start: span.start.offset,
              end: span.start.offset + 1,
              textEnd: span.end.offset,
              adjacent: { ...current, index: current.index + 1 },
            },
          };
      }
      return;
    } else if (child.type === "html" && throughHtml) {
      // Only authored phrasing markup can continue a linked word.
      // Skip a protected wrapper as one unit without reading its marker.
      const hint = token.adjacent.inlineHtml?.get(child.position?.start.offset);
      const role = hint ? hint.role : phrasingTag(child.value);
      // Phrasing tags can wrap any part of the continuation. Neither
      // edge of a wrapper implies a boundary in the visible word.
      // A paired anchor without a label is a boundary just like []().
      // A visible child clears the pending opening, even inside emphasis.
      if (!role || (role === "anchor-close" && emptyAnchor)) return;
      if (
        withinWrapper &&
        !depth &&
        (role === "close" || role === "anchor-close")
      )
        return;
      if (role === "anchor-open") emptyAnchor = true;
      if (role === "open" || role === "anchor-open") depth++;
      else if (role === "close" || role === "anchor-close")
        depth = Math.max(0, depth - 1);
      if (hint) {
        while (
          current.index < current.nodes.length &&
          current.nodes[current.index].position?.start.offset < hint.end
        )
          current.index++;
      }
    } else if (child.type === "text" && stack.length === 1) {
      // Only top-level text participates in the delimiter scan.
      const span = token.adjacent.diagnostic
        ? diagnosticPosition(child)
        : child.position;
      if (!span) return;
      yield {
        start: span.start.offset,
        end: span.end.offset,
        wrapped: depth > 0,
        nodeIndex: current.index,
      };
    } else if (child.type === "text" || child.type === "inlineCode") {
      yield {
        code: child.type === "inlineCode",
        value:
          token.adjacent.inlineEndings?.get(child.position?.end.offset)
            ?.prefix ?? child.value,
      };
    } else if (
      (terminalAtomTypes.has(child.type) || child.type === "linkReference") &&
      child.children?.length &&
      !opaqueInline(child)
    ) {
      stack.push({ nodes: child.children, index: 0 });
    } else return;
  }
}

// Four visible characters cover a two-letter suffix, hyphen and letter.
// Retain the position of a source delimiter separately. A rendered
// apostrophe may be part of a name even when it cannot close a quote.
function adjacentWord(text, token, afterLabel = false, checkSuffix = true) {
  const word = { tail: "", delimiter: -1, startsInCode: false };
  let remaining = adjacentWordLimit;
  function append(value) {
    for (const point of value) {
      if (whitespace.test(point)) return false;
      word.tail += point;
      if (--remaining === 0) return false;
    }
    return true;
  }
  for (const { start, end, value, code, citationEnd } of adjacentText(token, {
    afterLabel,
  })) {
    if (citationEnd !== undefined) {
      // A second ending can follow a citation between contractions.
      // Inspect that suffix once, without following a chain recursively.
      if (
        word.delimiter < 0 &&
        text[citationEnd.start] === "'" &&
        (!checkSuffix ||
          !opaqueSuffix(adjacentWord(text, citationEnd, false, false), false))
      )
        word.delimiter = word.tail.length;
      break;
    }
    if (value !== undefined) {
      if (code && !word.tail) word.startsInCode = true;
      if (!append(value)) break;
      continue;
    }
    for (let cursor = start; cursor < end;) {
      const unit = visibleUnit(text, cursor, end);
      if (unit.value === "'" && text[cursor] !== "&" && word.delimiter < 0)
        word.delimiter = word.tail.length;
      if (!append(unit.value)) return word;
      cursor = unit.end;
    }
  }
  return word;
}

function opaqueSuffix(
  { tail, delimiter, startsInCode },
  inQuote,
  continuation = "",
) {
  if (startsInCode) return false;
  const suffix =
    /^(?:[sdmt]|ll|ve|re)(?![\p{L}\p{M}\p{N}]|['’][\p{L}\p{N}])/iu.exec(
      tail,
    )?.[0];
  if (!suffix || (!inQuote && suffix.length === delimiter)) return false;
  const rest = tail.slice(suffix.length) + continuation;
  if (suffix.toLowerCase() === "re" && rest.startsWith(":")) return false;
  // T-shirt and Re-enter open speech. The possessive in bird's-eye
  // remains attached even when a textless link separates it from bird.
  return suffix === "s" || !/^[-\u2010\u2011]\p{L}/u.test(rest);
}

// An empty object can interrupt a word without being part of it.
// Never infer a preceding word from a link destination or tag spelling.
function wordBefore(text, token, previous) {
  if (previous?.kind === "atom") {
    if (previous.wordEnd) return previous.wordEnd;
    if (!previous.opaque) return false;
    const { nodes, inlineEndings } = token.adjacent;
    return visibleEnding(
      nodes,
      hostIndex(token.adjacent, previous),
      inlineEndings,
    );
  }
  let end = token.start;
  if (text[end - 1] === "\\") end--;
  if (text[end - 1] === ";") {
    let i = end - 2;
    while (i >= 0 && /[a-zA-Z0-9#]/u.test(text[i])) i--;
    const ref = readCharacterReference(text, i);
    if (ref?.end === end) {
      let start = i;
      while (start > 0 && text[start - 1] === "\\") start--;
      return (i - start) % 2 === 0 && finalWordCharacter(ref.value);
    }
  }
  return finalWordCharacter(text.slice(Math.max(0, end - 2), end));
}

// Only this linked ending requires an independently confirmed pronoun.
function pronounEnding(label) {
  return /^m$/iu.test(label?.tail ?? "");
}

// Unresolved references remain prose. Skip an optional collapsed suffix
// and stop at the nearest bracket so successive labels never rescan a prefix.
function followsBracketedLabel(text, token) {
  const { nodes, index, start } = token.adjacent;
  let end = token.start - 1;
  if (end > start && text[end - 1] === "[") end -= 2;
  if (end < start || text[end] !== "]" || escapedMark(text, end)) return false;
  let content = false;
  let left = start;
  // The token's index points to the next sibling. Treat each contiguous
  // parsed inline as one unit. Brackets in attributes, destinations and
  // other inline syntax cannot supply either edge of the outer label.
  for (let sibling = index - 2; ; sibling--) {
    while (end > left) {
      end--;
      if (text[end] === "]") return false;
      if (text[end] === "[") return content && !escapedMark(text, end);
      if (!whitespace.test(text[end])) content = true;
    }
    if (sibling < 0) return false;
    const node = nodes[sibling];
    const range = diagnosticPosition(node);
    if (!range) return false;
    if (range.end.offset !== left) {
      // Recovered autolinks can start after stripped list indentation.
      // Cross exactly the separator the forward scan sees, keeping the
      // physical break in the text and the link itself opaque.
      if (
        node.type !== "text" ||
        leafEnd(text, range.end.offset, nodes[sibling + 1]) !== left
      )
        return false;
      end = range.end.offset;
    }
    left = range.start.offset;
    if (node.type === "text") continue;
    content = true;
    end = left;
  }
}

// Stop at either brace so successive Liquid endings inspect disjoint
// spans of the current text node. A bare %} is not a substitution.
function followsLiquidTag(text, token) {
  const end = token.start - 2;
  const { start } = token.adjacent;
  if (end < start || text[end] !== "%" || escapedMark(text, end)) return false;
  let content = false;
  for (let i = end - 1; i >= start; i--) {
    if (text[i] === "}") return false;
    if (text[i] === "{")
      return content && text[i + 1] === "%" && !escapedMark(text, i);
    if (!whitespace.test(text[i]) && text[i] !== "%") content = true;
  }
  return false;
}

// Use the same word classification in the delimiter stack and when
// locating paired closers. A Markdown node edge need not be a word edge.
function apostropheRole(text, token, previous, inQuote) {
  let linkedWord;
  const next =
    token.end === token.textEnd
      ? token.adjacent.nodes[token.adjacent.index]
      : undefined;
  if (inQuote && next) {
    const label = citationLabel(unwrapEmphasis(next));
    if (label?.kind === "citation") return "close";
    if (label?.kind === "initial") {
      const continuation = adjacentWord(text, token, true);
      const after = continuation.tail;
      const apostrophe = /^['’]\p{L}/u.test(after);
      const ending =
        apostrophe &&
        opaqueSuffix({ tail: after.slice(1), delimiter: -1 }, true);
      if (!letter.test(after) && (!apostrophe || ending)) {
        // Two independently valid endings need not form a compound
        // contraction. Only the linked forms 'd've and 't've do here.
        const left = wordBefore(text, token, previous);
        if (
          !label.decorated &&
          !label.startsInCode &&
          (!ending || !continuation.startsInCode) &&
          left
        ) {
          if (ending) {
            if (/^[dt]$/iu.test(label.tail) && /^['’]ve/iu.test(after))
              return "internal";
          } else if (opaqueSuffix(label, true, after)) {
            if (token.raw === "’" || /^nt$/iu.test(left + label.tail))
              return "internal";
            if (
              /^[sd]$/iu.test(label.tail) ||
              (pronounEnding(label) &&
                hostKind(text, token, previous) === "pronoun")
            )
              return "linked";
          }
        }
        return "close";
      }
      // Reuse the visible continuation. Reading from the apostrophe
      // again would stop at the very HTML that joined the word.
      if (!label.decorated) linkedWord = { ...label, tail: label.tail + after };
    }
  }
  if (
    previous?.end === token.start &&
    (previous.formula || previous.raw === "}" || previous.raw === "]")
  ) {
    const word = linkedWord ?? adjacentWord(text, token);
    if (
      previous.formula &&
      !word.startsInCode &&
      word.delimiter !== 2 &&
      /^(?:st|nd|rd|th)(?![\p{L}\p{M}\p{N}]|['’][\p{L}\p{N}])/u.test(word.tail)
    )
      return "internal";
    if (
      word.tail.startsWith("s") &&
      opaqueSuffix(word, inQuote) &&
      (previous.formula ||
        (previous.raw === "}"
          ? followsLiquidTag(text, token)
          : followsBracketedLabel(text, token)))
    )
      return "internal";
  }
  if (previous?.kind === "atom" && !previous.wordEnd) {
    const word = linkedWord ?? adjacentWord(text, token);
    if (opaqueSuffix(word, inQuote)) return "internal";
    if (letterOrDigit.test(word.tail)) return "open";
  } else {
    const left = wordBefore(text, token, previous);
    if (left) {
      // A word ending cannot open a straight quote just because the
      // source token ends in markup. Inside speech, ordinary decimal
      // digits can follow an elision, while superscripts annotate it.
      if (!inQuote) return "internal";
      const right = (linkedWord ?? adjacentWord(text, token)).tail;
      if (
        letter.test(right) ||
        (/^\p{Nd}/u.test(right) && (token.raw === "'" || /\p{Nd}/u.test(left)))
      )
        return "internal";
    }
  }
}

// An undefined cue means no gap. An empty string represents a gap
// followed by a boundary. Only adjacent rendered text can supply a cue.
function afterGap(text, token) {
  let gap = false;
  for (const { start, end, value, citationEnd, code, wrapped } of adjacentText(
    token,
    {
      throughHtml: true,
    },
  )) {
    if (citationEnd || code) break;
    // A word in a label or emphasis has no independent sentence case.
    if (value !== undefined) {
      if (value) return gap || whitespace.test(value) ? "" : undefined;
    } else {
      for (let cursor = start; cursor < end;) {
        const unit = visibleUnit(text, cursor, end);
        if (!whitespace.test(unit.value))
          return gap ? (wrapped ? "" : unit.value) : undefined;
        gap = true;
        cursor = unit.end;
      }
    }
  }
  return gap ? "" : undefined;
}

// A possible possessive or a measurement before continuing prose is
// insufficient evidence to link an earlier annotation to its host.
function trailingApostrophe(text, token, previous) {
  const left = wordBefore(text, token, previous);
  if (
    !/^[sS]$/u.test(left) &&
    !(/^\p{Nd}$/u.test(left) && hostKind(text, token, previous) === "number")
  )
    return false;
  const cue = afterGap(text, token);
  if (cue === undefined) return false;
  if (token.raw === "’") return /^[sS]$/u.test(left);
  return !casedInitial.test(cue) || sentenceLower(cue);
}

// A matching mark directly before more text can belong to a word
// or introduce another quotation. Use the original tag role even
// when protection substituted an inline atom.
function localMark(text, token, cursor, end, nodeIndex) {
  const nextNode = token.adjacent.nodes[nodeIndex];
  const next = visibleUnit(text, cursor + 1, end)?.value ?? "";
  // Use the event at this source position. Reconstructing the mark
  // from adjacent characters would lose its rendered word and group.
  const event = token.events?.get(cursor);
  if (event?.word && letterOrDigit.test(next))
    return event.internal ? "internal" : "open";
  if (event?.trailing) return "trailing";
  if (next) {
    if (letterOrDigit.test(next)) return "open";
    // A word separated from a punctuation literal owns neither mark.
    if (
      whitespace.test(text[cursor - 1] ?? "") &&
      !whitespace.test(next) &&
      !wrapEndings.test(next) &&
      !terminalMarks.test(next) &&
      !closingOnly.has(next) &&
      !/^\p{Sm}$/u.test(next)
    )
      return "open";
    return "close";
  }
  if (!nextNode) return "close";
  if (event?.word && event.annotation) return "close";
  if (
    event?.word &&
    (nextNode.type === "link" || nextNode.type === "linkReference")
  ) {
    if (event.role === "linked" || (event.internal && !event.canClose))
      return "internal";
    return "close";
  }
  const hint = token.adjacent.inlineHtml?.get(nextNode.position?.start.offset);
  if (hint || nextNode.type === "html") {
    const role = hint ? hint.role : phrasingTag(nextNode.value);
    return role === "open" || role === "anchor-open" ? "open" : "close";
  }
  return openingAtomTypes.has(nextNode.type) ? "open" : "close";
}

// A visible word can begin a quotation immediately. For an ambiguous
// separator, padding or annotation, require a local closing delimiter.
// Only a source quote can close the pair. A gap after a sentence stop
// ends the search unless the only thing left is the closing mark.
function opensContent(
  text,
  token,
  {
    operator,
    withinWrapper = false,
    requirePair = false,
    needsOuter = false,
  } = {},
) {
  let content = false,
    gap = false,
    terminal = false,
    pastStop = false,
    cited = false;
  for (const { start, end, value, citation, nodeIndex } of adjacentText(token, {
    throughHtml: true,
    quoted: true,
    withinWrapper,
  })) {
    if (citation || value !== undefined) {
      if (!citation && !value) continue;
      if (pastStop) return false;
      if (
        !content &&
        !gap &&
        !citation &&
        !requirePair &&
        !whitespace.test(value)
      )
        return true;
      if (citation) cited = true;
      content = true;
      terminal = false;
      continue;
    }
    for (let cursor = start; cursor < end;) {
      if (
        token.escaped &&
        text[cursor] === "\\" &&
        text[cursor + 1] === token.raw
      ) {
        const candidate = token.events?.get(cursor);
        if (candidate?.internal && !candidate.canClose) {
          cursor += 2;
          continue;
        }
        return candidate?.canClose && !pairedLiteral(candidate);
      }
      if (text[cursor] === token.raw) {
        // A subsequent opener or the apostrophe in a word is not
        // a closer for a pending operator or annotation.
        if (!gap && !requirePair) return true;
        const candidate = token.events?.get(cursor);
        if (!content && pairedLiteral(candidate)) return false;
        if (!content && operator === "=" && candidate?.canClose) return true;
        const role = localMark(text, token, cursor, end, nodeIndex);
        // Reserve a separate closing mark for the surrounding speech.
        if (role === "trailing")
          return (
            operator === "=" &&
            !cited &&
            (!needsOuter || independentEnd(nextUnclaimed(candidate?.next)))
          );
        if (role !== "internal") return role === "close";
        cursor++;
        continue;
      }
      const unit = visibleUnit(text, cursor, end);
      if (whitespace.test(unit.value)) {
        gap = true;
        if (terminal) pastStop = true;
      } else {
        if (pastStop) return false;
        if (letterOrDigit.test(unit.value)) {
          if (!gap && !requirePair) return true;
          if (!operator && !requirePair && !cited) return false;
        } else if (
          !content &&
          !gap &&
          !requirePair &&
          !wrapEndings.test(unit.value) &&
          !terminalMarks.test(unit.value) &&
          !closingOnly.has(unit.value)
        )
          return true;
        content = true;
        terminal =
          terminalMarks.test(unit.value) &&
          !(
            periods.has(unit.value) &&
            followsAbbreviation(text, cursor, token.end)
          );
      }
      cursor = unit.end;
    }
  }
  return false;
}

function beginsInnerSpeech(
  text,
  token,
  visible,
  previous,
  inner,
  operandQuote,
) {
  if (!visible || visible.kind === "gap" || visible.kind === "hardBreak")
    return !inner || opensContent(text, token);
  if (operandQuote !== undefined) return operandQuote;
  if (previous?.tagRole === "open" || previous?.tagRole === "anchor-open")
    return opensContent(text, token, { withinWrapper: true });
  return (
    visible.kind === "text" &&
    visible.raw !== "'" &&
    visible.raw !== '"' &&
    !closingOnly.has(visible.raw) &&
    !letterOrDigit.test(visible.raw) &&
    !terminalMarks.test(visible.raw) &&
    opensContent(text, token)
  );
}

function adjacentLink(token) {
  if (token.end !== token.textEnd) return;
  const node = token.adjacent.nodes[token.adjacent.index];
  const next = node && unwrapEmphasis(node);
  if (next?.type === "link" || next?.type === "linkReference") return next;
}

function startsSeparateValue(text, token, assignment, afterSpace, link) {
  if (token.escaped) return false;
  if (assignment) return true;
  // Padding followed immediately by external punctuation ends the value.
  if (
    !afterSpace ||
    (token.end < token.textEnd &&
      (terminalMarks.test(text[token.end]) ||
        wrapEndings.test(text[token.end])))
  )
    return false;
  return opensContent(text, token, { requirePair: Boolean(link) });
}

// Single initials are handled by citationLabel. A two-letter ending
// must occupy the entire visible label. A prefix from
// just one text node is insufficient when the label contains markup.
function completeLinkedEnding(link, token) {
  let tail = "";
  const parts = precedingText([link], 0, token.adjacent.inlineEndings, true);
  for (;;) {
    const { value: part, done } = parts.next();
    if (done) return part === true && /^(?:ll|ve|re)$/iu.test(tail);
    if (part.type !== "text" || part.value.length + tail.length > 2)
      return false;
    tail = part.value + tail;
  }
}

// A truncated word prefix cannot establish a role for an entire label.
function completeLabelToken(link, token, numeric = false) {
  const parts = precedingText([link], 0, token.adjacent.inlineEndings, true);
  let letters = false;
  for (;;) {
    const { done, value } = parts.next();
    if (done) return value === true;
    if (value.type !== "text") return false;
    if (numeric) {
      if (!/^[\p{Nd}.,]+$/u.test(value.value)) return false;
      continue;
    }
    // Read right to left. Punctuation may trail the ending, never
    // introduce a second word or a name following an initial.
    if (!(letters ? /^\p{L}+$/u : /^\p{L}*\p{P}*$/u).test(value.value))
      return false;
    letters ||= letter.test(value.value);
  }
}

function annotationCandidate(text, token, role, link) {
  if (!link || token.escaped || (role !== "linked" && role !== "internal"))
    return false;
  // A definite contraction or a continuing name is never an annotation.
  if (
    role === "internal" &&
    (citationLabel(link) || completeLinkedEnding(link, token))
  )
    return false;
  return !letter.test(adjacentWord(text, token, true).tail);
}

function recordValue(values, value, close) {
  if (value.annotation !== undefined) values.delete(value.annotation);
  values.set(value.start, "open");
  for (const at of value.escapes) values.set(at, "internal");
  value.escapes.length = 0;
  values.set(close, "close");
}

function confirmLinked(speech, paired) {
  if (!speech.endings) return;
  for (const offset of speech.endings) paired.add(offset);
  speech.endings = undefined;
}

// Use parsed inline roles, including the original roles under literal
// protection. A citation may be wrapped in emphasis or phrasing tags.
function citationStartsAt(token) {
  if (token.end !== token.textEnd) return false;
  for (const part of adjacentText(token, { throughHtml: true, quoted: true })) {
    if (part.start !== undefined && part.start === part.end) continue;
    return Boolean(part.citation);
  }
  return false;
}

// A word continuation needs evidence beyond two adjacent letters.
// An attached label and unspaced uncased prose can follow a real close.
function linkedWordKind(text, token, previous, host, tail) {
  const link = adjacentLink(token);
  if (!link || !letter.test(host || "") || !/^\p{L}\p{L}/u.test(tail)) return;
  const fragments = precedingText(
    [link],
    0,
    token.adjacent.inlineEndings,
    true,
  );
  // Fragments arrive right to left. A hyphen is internal only with
  // letters on both sides, even if emphasis splits the visible name.
  let rightLetter = false,
    needsLeft = false;
  for (;;) {
    const piece = fragments.next();
    if (piece.done) {
      if (piece.value !== true || needsLeft) return;
      break;
    }
    if (piece.value.type !== "text") return;
    const value = piece.value.value;
    for (let i = value.length; i > 0;) {
      const end = i;
      if (/[\uDC00-\uDFFF]/u.test(value[--i]) && i > 0) i--;
      const point = value.slice(i, end);
      if (/^\p{M}$/u.test(point)) continue;
      if (letter.test(point)) {
        rightLetter = true;
        needsLeft = false;
      } else if (rightLetter && /^[-‐‑]$/u.test(point)) {
        needsLeft = true;
        rightLetter = false;
      } else return;
    }
  }
  // Inspect the visible host, including any earlier inline fragments.
  // Source positions cannot be inferred from decoded character counts.
  const kind = hostKind(text, token, previous);
  if (kind !== "initial" && kind !== "pronoun") return;
  return /^\p{Lu}/u.test(host) && /^\p{Lu}/u.test(tail) ? "name" : "word";
}

function linkedEnding(text, token, previous, link, rendered) {
  const hostEnding = rendered && opaqueSuffix(rendered, true);
  const wholeEnding = hostEnding && completeLabelToken(link, token);
  // In a link spanning several words only an independently confirmed
  // host and ending can override the ordinary annotation interpretation.
  const pronounHost =
    hostEnding && hostKind(text, token, previous) === "pronoun";
  const extendedPronoun =
    pronounHost &&
    !wholeEnding &&
    pronounEnding({ tail: rendered.tail.replace(/[,;:]$/u, "") });
  return { wholeEnding, extendedPronoun, pronounHost };
}

function internalCurlyMark(text, token, previous) {
  const role = apostropheRole(text, token, previous, true);
  if (role !== "internal") return false;
  const word = adjacentWord(text, token);
  const link = adjacentLink(token);
  if (link) {
    const { wholeEnding, extendedPronoun } = linkedEnding(
      text,
      token,
      previous,
      link,
      word,
    );
    if (wholeEnding) return true;
    if (extendedPronoun)
      return token.adjacent.followedByCurlyClose(token.start);
  } else if (opaqueSuffix(word, true)) return true;
  if (
    /^\p{Nd}/u.test(word.tail) ||
    annotationCandidate(text, token, role, link)
  )
    return token.adjacent.followedByCurlyClose(token.start);
  return (
    casedInitial.test(word.tail) &&
    casedEnding.test(wordBefore(text, token, previous) || "")
  );
}

// A clause boundary can end an annotation without proving the end
// of the enclosing sentence. Keep that distinction through layout.
function labelBoundary(text, following, diagnostic) {
  if (following?.type !== "text") return false;
  const span = diagnostic ? diagnosticPosition(following) : following.position;
  if (!span) return false;
  const first = visibleUnit(text, span.start.offset, span.end.offset);
  if (!first) return false;
  if (wrapEndings.test(first.value)) return "clause";
  if (!terminalMarks.test(first.value)) return false;
  if (!periods.has(first.value)) return "stop";
  if (text.startsWith("...", span.start.offset)) {
    const gap = /[ \t\r\n]+/uy;
    gap.lastIndex = span.start.offset + 3;
    if (
      gap.test(text) &&
      gap.lastIndex < span.end.offset &&
      sentenceLower(text.slice(gap.lastIndex, gap.lastIndex + 2))
    )
      return "clause";
  }
  if (directoryEnd(text, first.end, span.end.offset, true) !== undefined)
    return false;
  const second = visibleUnit(text, first.end, span.end.offset);
  return !second || !letterOrDigit.test(second.value) ? "stop" : false;
}

// Share the leading-dot decision between operand and stop detection.
function continuesInlineName(text, token) {
  for (const part of adjacentText(token, { throughHtml: true })) {
    if (part.start === token.end) continue;
    const cue =
      part.value ??
      (part.start === undefined
        ? ""
        : visibleUnit(text, part.start, part.end)?.value);
    return letterOrDigit.test(cue ?? "");
  }
  return false;
}

// A stop immediately inside a closing quote is positive evidence
// for the exterior gap, even if an earlier word is still provisional.
function stopBeforeQuote(previous, gap) {
  return !gap && terminalMarks.test(previous?.raw ?? "");
}

function quoteEvent(
  text,
  token,
  previous,
  gap,
  operator,
  track,
  run,
  diagnostic,
  storage,
) {
  const role = gap ? undefined : apostropheRole(text, token, previous, true);
  const internal = role === "internal" || role === "linked";
  const link = adjacentLink(token);
  const attached = internal && annotationCandidate(text, token, role, link);
  const unit = visibleUnit(text, token.end, token.textEnd);
  const next = unit?.value;
  const left = gap ? false : wordBefore(text, token, previous);
  const following = token.adjacent.nodes[token.adjacent.index + 1];
  const citation = citationStartsAt(token);
  const boundary = link && labelBoundary(text, following, diagnostic);
  const terminalLabel = Boolean(boundary);
  const inlineContent = !next && Boolean(token.nextInline) && !citation;
  const opener =
    gap &&
    (letterOrDigit.test(next ?? "") || (inlineContent && !terminalLabel));
  const quotedRun = track.openRun === run;
  const previousAssignment =
    track.last?.operator === "=" &&
    track.last.hasImmediateContent &&
    !track.last.stop;
  // Label punctuation may be inside the link. Inspect the same visible
  // word used for ordinary contractions before treating it as an annotation.
  const rendered = attached && adjacentWord(text, token);
  const { wholeEnding, extendedPronoun, pronounHost } = linkedEnding(
    text,
    token,
    previous,
    link,
    rendered,
  );
  const suffix = role === "linked" || wholeEnding || extendedPronoun;
  const pronoun =
    (role === "linked" && pronounEnding(citationLabel(link))) ||
    extendedPronoun;
  const contraction = pronoun || (role === "internal" && suffix && pronounHost);
  const event = storage("edges", {
    token,
    role,
    internal,
    operator,
    run,
    inlineContent,
    gap,
    suffix,
    terminalLabel,
    sentenceLabel: boundary === "stop",
    // A confirmed contraction can span clause punctuation. A sentence
    // boundary still retires this evidence before the next operand.
    continuingWord:
      extendedPronoun ||
      ((contraction ||
        (role === "linked" && sentenceLower(rendered?.tail ?? ""))) &&
        boundary !== "stop"),
    joinedRight: /^[\p{L}\p{Nd}]/u.test(next ?? ""),
    afterStop: stopBeforeQuote(previous, gap),
    previousStop: track.cut,
    // The following stop of this child is not an intervening sentence.
    afterPunctuation: unit?.end,
    linkedWord:
      attached && linkedWordKind(text, token, previous, left, rendered.tail),
    numeric:
      /^\p{Nd}/u.test(left || "") &&
      hostKind(text, token, previous) === "number",
    // Only the preceding eligible mark in this group and spelling
    // can provide nesting evidence. The global list mixes scopes.
    adjacentOperator: Boolean(
      track.last?.operator && track.last.run === run && !track.completedGroup,
    ),
    precededByValue:
      track.last?.canClose &&
      track.last.token.start >= (track.cut ?? 0) &&
      !track.last.operator &&
      !track.last.attached,
    // An inline atom can supply the start of the assigned value. Only a
    // competing end after an earlier assignment can be its annotation.
    previousAssignment,
    followsAssignment:
      previousAssignment &&
      !(track.last.inlineContent && track.last.previousAssignment),
    stop: Boolean(
      next &&
      terminalMarks.test(next) &&
      (unit.end >= token.textEnd
        ? !(
            periods.has(next) &&
            token.nextInline &&
            continuesInlineName(text, token)
          )
        : whitespace.test(text[unit.end])),
    ),
    possessiveStop: /[sS]$/u.test(left || "") && terminalMarks.test(next ?? ""),
    weakEnd: /[sS]$/u.test(left || "") && whitespace.test(next ?? ""),
    hasImmediateContent: Boolean(
      (next && !whitespace.test(next) && next !== "'") ||
      (inlineContent && !terminalLabel),
    ),
    word: Boolean(left),
    enclosing: track.open,
    canClose: !opener && (!internal || attached),
    trailing: !gap && !internal && trailingApostrophe(text, token, previous),
    annotation: citation || (attached && terminalLabel),
    attached,
    contraction,
    pronoun: pronoun && !terminalLabel,
    standaloneLabel: attached && quotedRun,
    quotedKey:
      quotedRun &&
      (!next ||
        whitespace.test(next) ||
        (!track.completedGroup && terminalMarks.test(next))),
    prefix:
      gap &&
      next &&
      !whitespace.test(next) &&
      !wrapEndings.test(next) &&
      !closingOnly.has(next),
  });
  // Only provisional attachments can also end a quotation. Never
  // connect a contraction to the next mark as an independent opener.
  if (!internal || attached) {
    track.first ??= event;
    if (track.last) track.last.next = event;
    track.last = event;
    if (opener) track.open = true;
    else if (attached) {
      if (!event.pronoun) track.open = false;
    } else if (!operator) track.open = false;
    track.completedGroup = false;
  }
  track.openRun = opener ? run : undefined;
  return event;
}

// Values bind right to left within a single track. When close is set,
// skip is final, even when the resolved suffix has no successor.
function nextUnclaimed(event) {
  return event?.close ? event.skip : event;
}

// The gap-free suffix is computed with the same lifetime as skip.
function pairedLiteral(event) {
  return Boolean(event?.prefix && adjacentEnd(event));
}

function adjacentEnd(event) {
  const next = event.next;
  return Boolean(
    next &&
    event.run === next.run &&
    (next.close ? next.adjacentEnd : next.canClose),
  );
}

// An unrelated assignment or possessive cannot close an outer value.
function independentEnd(event) {
  return Boolean(
    event?.canClose &&
    event.operator !== "=" &&
    !event.close &&
    !event.trailing &&
    !(event.afterStop && event.joinedRight) &&
    !pairedLiteral(event),
  );
}

// Recompute outer speech state after inner operand intervals are bound.
function recomputeEnclosing(tracks) {
  for (const track of tracks) {
    let open = false;
    let skipUntil;
    for (let cur = track.first; cur; cur = cur.next) {
      if (skipUntil) {
        if (cur === skipUntil) skipUntil = undefined;
        continue;
      }
      cur.enclosing = open;
      if (cur.close) {
        skipUntil = cur.close;
        continue;
      }
      if (!cur.canClose) open = true;
      else if (cur.attached) {
        if (!cur.pronoun) open = false;
      } else open = false;
    }
  }
}

// Reject closing marks that follow an operator inside a value rather than
// opening a new operand, including before a sentence stop or dangling operator.
function canOpenOperand(text, event) {
  // A link followed by a complete assignment might instead close
  // a quoted command. Reserve a real end for each of the two scopes.
  if (event.terminalLabel && event.next?.close) {
    const inner = nextUnclaimed(event.next);
    if (
      !independentEnd(inner) ||
      ((event.enclosing || event.followsAssignment) &&
        !independentEnd(nextUnclaimed(inner.next)))
    )
      return false;
  }
  if (event.adjacentOperator && event.operator !== "=") return false;
  const { token } = event;
  const first = visibleUnit(text, token.end, token.textEnd);
  if (!first) return event.inlineContent || citationStartsAt(token);
  if (first.value === "'" && !token.escaped) return true;
  // An operator before a gap is also valid data when the value and
  // its containing quotation have independent source closers.
  if (/^\p{Sm}$/u.test(first.value) && event.run !== event.next?.run)
    return (
      /^[\s\p{Nd}]/u.test(
        visibleUnit(text, first.end, token.textEnd)?.value ?? "",
      ) &&
      independentEnd(event.next) &&
      independentEnd(nextUnclaimed(event.next?.next))
    );
  if (!terminalMarks.test(first.value)) return true;
  let cursor = first.end;
  for (let step = 0; step < 2; step++) {
    const unit = visibleUnit(text, cursor, token.textEnd);
    if (!unit) {
      // A leading dot can be the last text token before a styled name.
      if (step !== 0 || !periods.has(first.value) || !token.nextInline)
        return false;
      return continuesInlineName(text, token);
    }
    if (
      (unit.value === "'" && !token.escaped) ||
      (token.escaped && text[cursor] === "\\" && text[cursor + 1] === "'")
    )
      return true;
    if (step === 0 && !whitespace.test(unit.value)) return true;
    if (step === 1) return false;
    cursor = unit.end;
  }
  return false;
}

// A terminal may be inside the quotation, outside it or following a
// label. A number or possessive in a later sentence supplies no strong
// evidence that an earlier quotation was still open.
function atTerminal(mark) {
  return Boolean(mark && (mark.stop || mark.afterStop || mark.sentenceLabel));
}

function weakEnd(mark) {
  return Boolean(mark && (mark.numeric || mark.weakEnd));
}

// A punctuation literal and a terminal possessive are not independent
// witnesses for extending an earlier label.
function canSupplyOuterEnd(mark, confirmedWord = false) {
  return (
    independentEnd(mark) &&
    !(mark.gap && mark.hasImmediateContent && !mark.stop) &&
    (confirmedWord || !mark.possessiveStop)
  );
}
function directStop(mark) {
  return atTerminal(mark) && !weakEnd(mark) && !mark.joinedRight;
}

// Adjacency is logical. A complete assignment can intervene, but a mark with
// a remaining attachment or an open alternative still needs its own end.
function separateEnds(child, parent, linked = false) {
  return (
    atTerminal(child) &&
    (directStop(parent) ||
      (linked &&
        parent?.numeric &&
        parent.stop &&
        (!crossedStop(child, parent) ||
          (child.stop && child.afterPunctuation === parent.previousStop)))) &&
    (child.next === parent ||
      (child.next?.selfContained && child.next.skip === parent)) &&
    independentEnd(child) &&
    canSupplyOuterEnd(parent)
  );
}

// Stop evidence belongs to the gap where it occurred. A later
// assignment cannot reopen an annotated compact operand across it.
function crossedStop(left, right) {
  return right?.previousStop > left.token.start;
}

function continuation(mark) {
  return mark.suffix || Boolean(mark.linkedWord);
}

function completeAnnotation(mark) {
  return !continuation(mark) && crossedStop(mark, mark.next);
}

function reservedAnnotation(event) {
  const mark = event.close;
  if (!mark?.attached || mark.run !== event.run) return false;
  if (!mark.terminalLabel) return completeAnnotation(mark);
  // A comma can follow a genuine linked contraction. An independently
  // available speech end keeps that word inside the quotation.
  return (
    mark.sentenceLabel ||
    mark.role !== "linked" ||
    (!mark.contraction && !directStop(nextUnclaimed(mark.next)))
  );
}

// A sibling is a complete child and a distinct remaining parent end.
// Reject a pair if either mark has been assigned to a different interval.
// Resolve a linked suffix here, before either caller consumes the pair.
function siblingInterval(start) {
  if (!pairedLiteral(start) || start.close) return;
  let end = nextUnclaimed(start.next);
  if (!end?.canClose || end.close) return;
  if (end.attached && !end.terminalLabel) {
    const later = nextUnclaimed(end.next);
    const parent = nextUnclaimed(later?.next);
    if (
      extendsAttachment(end, later) &&
      (!atTerminal(later) ||
        end.role === "linked" ||
        end.linkedWord === "name") &&
      canSupplyOuterEnd(parent) &&
      // Past a sentence stop a measurement or possessive cannot prove
      // a parent end. Within the prompt a final number is ordinary data.
      !(later.afterStop && weakEnd(parent))
    )
      end = later;
    else if (end.pronoun) return;
  }
  const first = nextUnclaimed(end.next);
  // Leave the definite close with its owner across a possessive and
  // propagate the word decision when this interval is actually used.
  // Without a new sentence, a noun after a possessive can end the
  // current value even if the noun itself ends in s.
  const possessive =
    first?.weakEnd &&
    directStop(first.next) &&
    canSupplyOuterEnd(first.next, !crossedStop(first, first.next))
      ? first
      : undefined;
  const outer = possessive?.next ?? first;
  if (independentEnd(outer)) return { start, end, outer, possessive };
}

// A linked label retains its selected endpoint unless the proposed
// replacement is a free closer. A measurement in the following sentence
// cannot supply such a closer past terminal punctuation.
function extendsAttachment(current, proposed) {
  return (
    canSupplyOuterEnd(proposed, current.continuingWord) &&
    !(
      current.linkedWord === "word" &&
      crossedStop(current, proposed) &&
      weakEnd(proposed)
    ) &&
    !completeAnnotation(current) &&
    !(
      current.terminalLabel &&
      weakEnd(proposed) &&
      (current.sentenceLabel || !current.contraction)
    )
  );
}

function endAfterSiblings(next) {
  const end = nextUnclaimed(next);
  return siblingInterval(end)?.outer ?? end;
}

function bindEnd(event, closer) {
  event.skip = nextUnclaimed(closer.next);
  // A complete, unannotated intervening assignment owns both marks.
  // Cache this property with its successor to keep the lookup bounded.
  event.selfContained =
    !closer.attached &&
    // A compact value owns its end, including a final digit or s.
    (event.run === closer.run || (!closer.trailing && !closer.weakEnd)) &&
    !atTerminal(closer) &&
    (!closer.next?.close || closer.next.selfContained);
  event.adjacentEnd = adjacentEnd(closer);
  event.close = closer;
}

// Resolve innermost assignments first. The next unclaimed mark after
// a complete child can be reserved for its parent. Each step reads
// only neighbors already resolved, even in a deeply nested paragraph.
function bindValues(text, ordered, tracks) {
  for (let i = ordered.length - 1; i >= 0; i--) {
    const event = ordered[i];
    // The operator at a possible compact end has already been resolved.
    // If it did not open a nested operand, both endpoints belong here.
    if (event.localEnd && !event.localEnd.close) {
      bindEnd(event, event.localEnd);
      event.localRole = "open";
      event.close.localRole = "close";
      continue;
    }
    if (!event.operator || !canOpenOperand(text, event)) continue;
    let closer = nextUnclaimed(event.next);
    const enclosedAssignment =
      event.operator === "=" && event.followsAssignment;
    // A linked suffix is only a fallback close. Commit to the longer
    // interval before caching the successor seen by earlier openers.
    if (
      closer?.attached &&
      (!closer.terminalLabel ||
        closer.role === "linked" ||
        closer.continuingWord) &&
      (!event.precededByValue || closer.role === "linked")
    ) {
      const next = nextUnclaimed(closer.next);
      const child =
        ((closer.terminalLabel && !closer.continuingWord) ||
          !continuation(closer)) &&
        crossedStop(closer, next)
          ? undefined
          : siblingInterval(next);
      const later = child?.outer ?? next;
      const nested =
        event.adjacentOperator ||
        event.followsAssignment ||
        event.precededByValue ||
        event.enclosing;
      // A child at a stop requires a distinct parent end. Only a
      // self-contained assignment can intervene between confirmed ends.
      if (
        extendsAttachment(closer, later) &&
        (!nested ||
          (child && atTerminal(later)
            ? separateEnds(later, later.next, closer.contraction)
            : independentEnd(endAfterSiblings(later.next))))
      ) {
        event.child = child;
        closer = later;
      }
    }
    // A linked operand may contain its own quoted option. Step over
    // the option only with distinct ends for both operand and parent.
    if (event.terminalLabel) {
      const child = siblingInterval(closer);
      if (child && independentEnd(nextUnclaimed(child.outer.next))) {
        event.child = child;
        closer = child.outer;
      }
    }
    // A resolved child may be immediately followed by its sibling.
    // Forward its parent end only when this is the same interval.
    if (event.next?.sibling?.start && event.next.sibling.start === closer)
      closer = event.next.sibling.outer;
    if (!closer?.canClose) continue;
    // A value consisting solely of padding owns both marks. The second
    // mark must not be used to open a sibling around the following stop.
    const padded = event.operator === "=" && event.paddedEnd === closer;
    const needsContent =
      (!event.hasImmediateContent || event.quotedKey) && !enclosedAssignment;
    if (
      !padded &&
      (needsContent || event.adjacentOperator || event.terminalLabel) &&
      pairedLiteral(closer)
    )
      continue;
    const candidate = nextUnclaimed(closer.next);
    // Evidence past an independent stop belongs to the new component.
    const crossesStop = crossedStop(closer, candidate);
    // A compact child keeps its own paired end across a later command.
    // One run of leading padding can precede its content.
    const compact =
      event.run === closer.run ||
      padded ||
      (event.operator === "=" &&
        closer.run === event.run + 1 &&
        event.token.end < event.token.textEnd &&
        whitespace.test(text[event.token.end]));
    let sibling = (!closer.trailing || compact) && siblingInterval(candidate);
    if (
      sibling &&
      crossesStop &&
      weakEnd(closer) &&
      (!compact || (event.run !== closer.run && weakEnd(sibling.outer)))
    )
      sibling = undefined;
    const remaining = sibling ? sibling.outer : candidate;
    // A possible possessive is weak evidence. Accept a nested value
    // spanning whitespace only if it leaves a separate outer closer.
    const competingEnd =
      closer.trailing &&
      (event.enclosing ||
        enclosedAssignment ||
        (event.terminalLabel && closer.run !== event.run));
    // Two potential possessives do not prove a nested assignment,
    // even if the second one precedes a capitalized abbreviation.
    const ambiguousTail =
      !event.hasImmediateContent &&
      (competingEnd || closer.attached) &&
      remaining?.weakEnd;
    const outer =
      independentEnd(remaining) &&
      !ambiguousTail &&
      !(
        event.quotedKey &&
        !event.hasImmediateContent &&
        closer.weakEnd &&
        !remaining.afterStop
      );
    if (!padded && (event.adjacentOperator || competingEnd) && !outer) continue;
    // A compact value owns its end unless there is evidence of a
    // complete inner value and a distinct, non-possessive outer close.
    if (
      event.localCandidate &&
      ((event.terminalLabel && event.next?.close && !remaining?.afterStop) ||
        (!event.localCandidate.assigned &&
          !(
            event.hasImmediateContent &&
            closer.stop &&
            (!closer.numeric || remaining?.afterStop)
          )) ||
        !outer ||
        remaining.weakEnd ||
        pairedLiteral(closer))
    )
      continue;
    bindEnd(event, closer);
    if (event.operator === "=" && outer) {
      event.outer = remaining;
      event.sibling = sibling;
    }
  }
  recomputeEnclosing(tracks);
}

// Settle locally complete source intervals before resolving ambiguous
// apostrophes. Each bracket suspends its parent's candidates. A pair
// consumes both marks, and any competing opener in the same scope is
// retired. This permits nesting but never crossing or sharing an end.
function localIntervals(text, paragraph, quotes, diagnostic, hints) {
  const spans = new Map(),
    groups = [];
  let scope = {},
    previous,
    run = 0;
  function claim(start, right, assigned = false) {
    const span = { start, assigned };
    spans.set(start, span);
    spans.set(right.start, span);
  }
  for (const token of tokens(text, paragraph, quotes, diagnostic, hints)) {
    const gap =
      !previous || previous.kind === "gap" || previous.kind === "hardBreak";
    if (token.kind === "hardBreak") {
      groups.length = 0;
      scope = {};
    } else if (token.kind === "gap") run++;
    else if (token.kind === "text") {
      const raw = token.raw;
      if (raw === "'") {
        const internal =
          scope.double !== undefined &&
          !gap &&
          apostropheRole(text, token, previous, true) === "internal";
        if (!token.escaped && !internal) {
          const left = scope.single;
          // A compact literal ending in an assignment operator has
          // its own closing quote when the rest of the run is external.
          if (
            left &&
            left.run === run &&
            previous?.raw === "=" &&
            endsExpression(text, token)
          ) {
            claim(left.start, token, left.assigned);
            scope.single = undefined;
          } else
            scope.single =
              gap || /^\p{Sm}$/u.test(previous?.raw ?? "")
                ? { start: token.start, run, assigned: previous?.raw === "=" }
                : undefined;
        }
      } else if (raw === '"') {
        scope.single = undefined;
        const operand =
          previous?.raw === "=" &&
          token.end < token.textEnd &&
          !whitespace.test(text[token.end]) &&
          !wrapEndings.test(text[token.end]) &&
          !closingOnly.has(text[token.end]) &&
          (!terminalMarks.test(text[token.end]) ||
            (periods.has(text[token.end]) &&
              token.end + 1 < token.textEnd &&
              letterOrDigit.test(text[token.end + 1])));
        if (scope.double && !gap && !operand) {
          claim(scope.double.start, token);
          scope.double = scope.double.parent;
        } else if (scope.wide && delimiterRole(text, token, [], gap) === "open")
          scope.double = { start: token.start, parent: scope.double };
      } else if (
        scope.double &&
        previous?.start === scope.double.start &&
        (openings.has(raw) || closingOnly.has(raw)) &&
        token.end < token.textEnd &&
        text[token.end] === '"'
      ) {
        // A single quoted character is content, even when it can
        // otherwise begin or end a bracket group.
        spans.set(token.start, { literal: true });
      } else if (
        scope.single &&
        scope.single.start === previous?.start &&
        wideOpening.test(raw) &&
        quotedWideLiteral(text, token, previous, true, 1)
      ) {
        // The same quoted glyph is data for both group matching passes.
        scope.single = undefined;
      } else if (!matchesDelimiter(scope.close, raw) && openings.has(raw)) {
        groups.push(scope);
        scope = {
          start: token.start,
          close: openings.get(raw),
          wide: scope.wide || wideOpening.test(raw),
        };
      } else if (matchesDelimiter(scope.close, raw)) {
        // A numeric mark before a wide closer can denote a measurement
        // only if the containing wide group has a separate matching end.
        if (wideOpening.test(text[scope.start]))
          spans.set(scope.start, { balanced: true });
        scope = groups.pop();
      }
    }
    previous = token;
  }
  return spans;
}

// A token followed by external punctuation, an attached annotation or a
// complete concatenated operand has its own end. The next prose clause
// must not lend it a closing mark.
function endsExpression(text, token) {
  const link = adjacentLink(token);
  if (link)
    return Boolean(
      labelBoundary(
        text,
        token.adjacent.nodes[token.adjacent.index + 1],
        token.adjacent.diagnostic,
      ),
    );
  const first = visibleUnit(text, token.end, token.textEnd);
  if (!first) return false;
  let unit = first;
  if (/^\p{Sm}$/u.test(first.value)) {
    unit = visibleUnit(text, unit.end, token.textEnd);
    if (!unit || !letterOrDigit.test(unit.value)) return false;
    while (letterOrDigit.test(unit.value)) {
      unit = visibleUnit(text, unit.end, token.textEnd);
      if (!unit) return false;
    }
  }
  if (
    unit.end === token.textEnd &&
    token.nextInline &&
    periods.has(unit.value) &&
    continuesInlineName(text, token)
  )
    return false;
  return (
    (terminalMarks.test(unit.value) || wrapEndings.test(unit.value)) &&
    (unit.end === token.textEnd || whitespace.test(text[unit.end]))
  );
}

// Assign endpoints without deleting any intervening source tokens.
// Single-quote candidates are committed after inner operands are bound.
function scopedRole(spans, token) {
  const span = spans.get(token.start);
  if (span?.literal) return "internal";
  if (token.raw !== '"') return;
  if (span) return span.start === token.start ? "open" : "close";
}

// Exclude a wide opener/closer as quoted literal data only when the
// adjacent apostrophes actually quote that standalone character.
function quotedWideLiteral(text, token, previous, prevGap, openSingleQuotes) {
  if (
    !previous ||
    previous.raw !== "'" ||
    previous.escaped ||
    token.end >= token.textEnd ||
    text[token.end] !== "'"
  )
    return false;
  if (previous.closedSingle || (!prevGap && previous.word)) return false;
  const after = token.end + 1;
  if (after === token.textEnd) {
    const nextNode = token.adjacent?.nodes[token.adjacent.index];
    return !nextNode || !openingAtomTypes.has(nextNode.type);
  }
  const ch = visibleUnit(text, after, token.textEnd)?.value ?? "";
  if (letterOrDigit.test(ch)) return false;
  if (ch === "'") return openSingleQuotes > 1;
  return true;
}

// Save the previous position for each closing character. A successful
// unwind removes frames once. A failed search is a single lookup.
function wideStack(stack) {
  const nearest = new Map();
  let singles = 0,
    wide = -1;
  function push(frame) {
    frame.prior = nearest.get(frame.close);
    if (frame.wide) {
      frame.parentWide = wide;
      wide = stack.length;
    }
    if (frame.single) {
      singles++;
      frame.inWide = wide >= 0;
    }
    nearest.set(frame.close, stack.length);
    stack.push(frame);
  }
  function pop() {
    const frame = stack.pop();
    if (frame.wide) wide = frame.parentWide;
    if (frame.single) singles--;
    if (frame.prior === undefined) nearest.delete(frame.close);
    else nearest.set(frame.close, frame.prior);
    return frame;
  }
  function unwind(close) {
    const index = nearest.get(close);
    if (index === undefined) return false;
    while (stack.length > index) pop();
    return true;
  }
  return {
    push,
    pop,
    unwind,
    reset() {
      while (stack.length) pop();
    },
    get singles() {
      return singles;
    },
    get nestedSingle() {
      const at = nearest.get("'");
      return at !== undefined && stack[at].inWide;
    },
    get innerSingle() {
      return (nearest.get("'") ?? -1) > wide;
    },
  };
}

// Wide punctuation also occurs as quoted data. Resolve only matched
// wide delimiters in this paragraph, isolating inner quotation and
// delimiter subgroups so unmatched literals inside them cannot obstruct
// outer wide pairs.
function wideGroups(text, paragraph, quotes, diagnostic, hints) {
  const starts = new Set(),
    stack = hints.quoteStorage?.("wide", []) ?? [];
  const frames = wideStack(stack);
  let previous,
    prevGap = true;
  for (const token of tokens(text, paragraph, quotes, diagnostic, hints)) {
    const gap =
      !previous || previous.kind === "gap" || previous.kind === "hardBreak";
    if (token.kind === "hardBreak") {
      frames.reset();
    } else if (token.kind === "text") {
      const raw = token.raw;
      const span = hints.spans.get(token.start);
      if (span?.literal) {
        // A quoted bracket cannot change the matching stack.
      } else if (raw === "'" && span) {
        if (span.start === token.start)
          frames.push({ wide: false, single: true, close: "'" });
        else token.closedSingle = frames.unwind("'");
      } else if (raw === "'") {
        const role = gap
          ? undefined
          : apostropheRole(text, token, previous, frames.singles > 0);
        if (role !== "internal" && role !== "linked") {
          const topIsSingle = stack.at(-1)?.single === true;
          const hasInnerSingle = frames.innerSingle;
          const nextCh =
            token.end < token.textEnd
              ? (visibleUnit(text, token.end, token.textEnd)?.value ?? "")
              : "";
          const afterOpenDelim =
            !gap &&
            previous?.kind === "text" &&
            openings.has(previous.raw) &&
            previous.raw !== "'" &&
            previous.raw !== '"';
          const afterOperator =
            !gap &&
            (previous?.raw === "=" || /^\p{Sm}$/u.test(previous?.raw ?? ""));
          const canStartInner =
            role === "open" ||
            ((afterOperator || afterOpenDelim) &&
              Boolean(
                (nextCh &&
                  !whitespace.test(nextCh) &&
                  !terminalMarks.test(nextCh) &&
                  !wrapEndings.test(nextCh) &&
                  !closingOnly.has(nextCh)) ||
                (token.end === token.textEnd && token.nextInline),
              )) ||
            (gap &&
              !hasInnerSingle &&
              Boolean(
                (nextCh &&
                  !closingOnly.has(nextCh) &&
                  !wrapEndings.test(nextCh) &&
                  (!terminalMarks.test(nextCh) ||
                    text[token.end + 1] === "'")) ||
                (token.end === token.textEnd && token.nextInline),
              ));
          if (
            canStartInner &&
            (!topIsSingle || afterOperator || afterOpenDelim)
          ) {
            frames.push({ wide: false, single: true, close: "'" });
          } else if (
            hasInnerSingle ||
            afterOpenDelim ||
            (frames.nestedSingle && !trailingApostrophe(text, token, previous))
          ) {
            // A quoted opener may itself be data inside the inner
            // quotation. A possessive cannot cross the wide frame.
            // Defer a possible close beneath a wide opener. Its own
            // matching bracket wins over this provisional reading.
            if (!hasInnerSingle && !afterOpenDelim && stack.at(-1)?.wide)
              stack.at(-1).pendingSingle =
                hostKind(text, token, previous) === "number"
                  ? "measurement"
                  : "quote";
            else token.closedSingle = frames.unwind("'");
          }
        }
      } else if (
        raw === "’" &&
        !gap &&
        internalCurlyMark(text, token, previous)
      ) {
        // Word-internal curly apostrophe does not close an enclosing group.
      } else if (wideOpening.test(raw)) {
        if (!quotedWideLiteral(text, token, previous, prevGap, frames.singles))
          frames.push({
            wide: true,
            start: token.start,
            close: openings.get(raw),
          });
      } else if (/^[）】」』]$/u.test(raw)) {
        if (
          !quotedWideLiteral(text, token, previous, prevGap, frames.singles)
        ) {
          // An immediate closing apostrophe ends the inner literal,
          // even when it contains a copy of the enclosing wide opener.
          if (
            stack.at(-1)?.pendingSingle &&
            (stack.at(-1).close !== raw ||
              (previous?.raw === "'" &&
                (stack.at(-1).pendingSingle === "quote" ||
                  !hints.spans.get(stack[stack.at(-1).parentWide]?.start)
                    ?.balanced)))
          )
            frames.unwind("'");
          if (stack.at(-1)?.close === raw) starts.add(frames.pop().start);
        }
      } else if (raw === '"') {
        const group = stack.at(-1);
        const local = scopedRole(hints.spans, token);
        // A nested group may introduce its own double quote. A numeric
        // measurement does not open a new frame.
        const nested =
          group && !group.wide && !group.single && group.close !== '"';
        const opens = delimiterRole(text, token, [], gap) === "open";
        if (local === "open" || (!local && nested && opens))
          frames.push({ wide: false, close: '"' });
        else if (!frames.unwind('"') && !local && opens)
          frames.push({ wide: false, close: '"' });
      } else if (matchesDelimiter(stack.at(-1)?.close, raw)) {
        frames.pop();
      } else if (openings.has(raw)) {
        frames.push({ wide: false, close: openings.get(raw) });
      } else if (closingOnly.has(raw)) {
        frames.unwind(raw);
      }
      if (raw === "'")
        token.word = !gap && Boolean(wordBefore(text, token, previous));
    }
    prevGap = gap;
    previous = token;
  }
  return starts;
}

// Masked expressions are opaque here. Inspect actual rendered whitespace
// outside them, leaving source offsets and escaped ampersands intact.
function protectedSeparator(source) {
  for (let i = 0; i < source.length; i++) {
    if (
      source[i] === "\\" &&
      /^[!-/:-@[-\x60{-~]$/u.test(source[i + 1] ?? "")
    ) {
      i++;
      continue;
    }
    const ref = source[i] === "&" && readCharacterReference(source, i);
    if (/[^\S \t\r\n]/u.test(ref ? ref.value : source[i])) return i;
    if (ref) i = ref.end - 1;
  }
  return -1;
}

// An editable gap can change spelling. Use the adjacent lexical
// context in both passes. A fresh command assigning a value and an
// attached terminal are evidence against a personal initial.
function nameFollows(text, gap) {
  // Do not inspect a protected expression or an explicit quote
  // continuation. Stop at this node or its transparent right edge.
  const boundary = /[\r\n][ \t]*>/u.exec(text.slice(gap.end, gap.textEnd));
  const end = boundary ? gap.end + boundary.index : gap.textEnd;
  let source = text.slice(gap.end, end);
  if (gap.formulaAhead) {
    // Mask expression interiors without losing the remaining prose.
    let cursor = gap.end;
    const pieces = [];
    for (const span of inlineExpressions(
      text,
      cursor,
      end,
      (value, at, limit) => expressionGap(value, at, limit, 0),
    )) {
      pieces.push(text.slice(cursor, span.start), "\uFFFC");
      cursor = span.end;
    }
    pieces.push(text.slice(cursor, end));
    source = pieces.join("");
  }
  const separator = protectedSeparator(source);
  const tail = separator < 0 ? source : source.slice(0, separator);
  const name = /^[ \t\r\n]*\p{Lu}\p{L}*/u.exec(tail);
  if (!name) return false;
  const rest = tail.slice(name[0].length);
  // A transparent wrapper may hold the assignment target.
  if (
    !boundary &&
    separator < 0 &&
    gap.nextInline &&
    !gap.nextInline.opaque &&
    /^(?:=|[!?]\p{L})/u.test(
      text.slice(
        gap.nextInline.wrapperEnd ?? gap.nextInline.end,
        (gap.nextInline.wrapperEnd ?? gap.nextInline.end) + 3,
      ),
    ) &&
    /^[ \t\r\n]+[\p{L}\p{N}_-]*$/u.test(rest)
  )
    return false;
  if (/^[^.!?。！？]*[!?]\p{Lu}/u.test(rest)) return false;
  return !/^(?:[!?]\p{L}|[ \t\r\n]+[\p{L}\p{N}_-]+=)/u.test(rest);
}

// Each spelling has its own neighbors in the current group. A hard
// break ends every group. An opaque object interrupts the word alone.
function delimiterEvidence(
  text,
  paragraph,
  quotes,
  diagnostic,
  hints,
  opensGroup,
) {
  // Optional per-call collection wrappers let tests count actual reads,
  // including failed frame lookups and exhausted operand chains.
  const quoteStorage = hints.quoteStorage ?? ((kind, value) => value);
  const events = new Map(),
    frames = quoteStorage("frames", []),
    parents = [],
    ordered = [],
    tracks = [];
  let scope = {},
    previous,
    run = 0,
    operand = false,
    beforeGap,
    operator;
  for (const token of tokens(text, paragraph, quotes, diagnostic, hints)) {
    const gap =
      !previous || previous.kind === "gap" || previous.kind === "hardBreak";
    if (token.kind === "hardBreak") {
      frames.length = parents.length = 0;
      scope = {};
    }
    if (
      token.kind === "gap" ||
      token.kind === "hardBreak" ||
      (token.opaque && !token.tagRole)
    )
      run++;
    // Do not carry a close-capable word from across a potential sentence
    // boundary into the admission of a new, independent assignment.
    if (
      token.kind === "gap" &&
      ((previous?.mark &&
        !previous.abbreviated &&
        (!previous.initial || !nameFollows(text, token))) ||
        terminalMarks.test(previous?.raw ?? ""))
    ) {
      if (scope.plain) scope.plain.cut = token.start;
      if (scope.escaped) scope.escaped.cut = token.start;
    }
    // After an operator, a triple run can be an empty value followed
    // by a closing mark. Retain its own track until the suffix is bound.
    if (token.raw === "'''" && operator === "=" && scope.plain?.last)
      events.set(token.start, { before: scope.plain.last });
    if (token.kind === "text" && token.raw === "'") {
      const key = token.escaped ? "escaped" : "plain";
      let track = scope[key];
      if (!track) {
        track = scope[key] = {};
        tracks.push(track);
      }
      const event = quoteEvent(
        text,
        token,
        previous,
        gap,
        operator,
        track,
        run,
        diagnostic,
        quoteStorage,
      );
      events.set(token.start, event);
      if (
        previous?.kind === "gap" &&
        beforeGap?.operator === "=" &&
        beforeGap.next === event
      )
        beforeGap.paddedEnd = event;
      // The join pass and final scan can share immutable source ranges,
      // never mutable events. Bind only within one delimiter track.
      const span = hints.spans.get(token.start);
      if (span) {
        if (span.start === token.start) track.local = event;
        else if (track.local?.token.start === span.start) {
          event.localCandidate = span;
          track.local.localEnd = event;
          track.open = track.local.enclosing;
          track.local = undefined;
        }
      }
      if (operator || span?.start === token.start) ordered.push(event);
    } else if (token.kind === "text") {
      const internalCurly =
        token.raw === "’" &&
        !gap &&
        frames.at(-1) === "’" &&
        (internalCurlyMark(text, token, previous) ||
          trailingApostrophe(text, token, previous));
      const role = internalCurly
        ? null
        : (scopedRole(hints.spans, token) ??
          delimiterRole(text, token, frames, gap));
      if (role === "open" && opensGroup(token)) {
        frames.push(openings.get(token.raw));
        parents.push(scope);
        scope = {};
      } else if (
        role === "close" &&
        matchesDelimiter(frames.at(-1), token.raw)
      ) {
        frames.pop();
        scope = parents.pop();
        // A balanced child separates operators without creating a
        // whitespace gap inside a continuous quoted label.
        if (scope.plain) scope.plain.completedGroup = true;
        if (scope.escaped) scope.escaped.completedGroup = true;
      }
    }
    // Compound operators retain a rendered operand through tags.
    // Attribute text never contributes a character.
    if (!token.tagRole) {
      if (/^\p{Sm}$/u.test(token.raw ?? ""))
        operator = operand ? token.raw : undefined;
      else {
        operator = undefined;
        operand =
          token.kind === "atom"
            ? visibleOperand(token.node, hints.inlineEndings)
            : endsOperand(token.raw ?? "");
      }
    }
    if (token.kind !== "gap") beforeGap = events.get(token.start);
    previous = token;
  }
  bindValues(text, ordered, tracks);
  return { events, tracks };
}

function opensOperand(text, token, event, speech) {
  if (
    !event.operator ||
    !(
      (!token.escaped && event.operator === "=") ||
      speech.endings ||
      speech.insidePending ||
      speech.value ||
      speech.parent
    )
  )
    return;
  // A quoted key such as 'name=' can own the whole unbroken run.
  // Reserve two actual closers to admit an assignment at its start.
  if (event.quotedKey && !event.outer) return false;
  if (
    speech.value &&
    (!event.close ||
      ((speech.value.annotation === undefined ||
        !token.events?.get(speech.value.annotation)?.terminalLabel) &&
        !event.outer &&
        event.operator === "="))
  )
    return false;
  if (!event.close) return false;
  if (
    event.outer &&
    ((speech.value && event.paddedEnd === event.close) ||
      (event.enclosing && event.sibling))
  )
    return true;
  if (
    event.operator !== "=" &&
    (speech.value || speech.parent) &&
    !token.escaped &&
    !independentEnd(nextUnclaimed(event.close.next))
  )
    return false;
  if ((token.escaped || event.inlineContent) && event.operator === "=")
    return true;
  return opensContent(text, token, {
    operator: event.operator,
    needsOuter: Boolean(event.enclosing),
  });
}

// Index only on demand, once per paragraph. Inline markup never supplies
// raw quotation delimiters. A word-internal apostrophe does not break
// the association between an opening quote and a pair of source closers.
function indexQuotes(text, paragraph, quotes, diagnostic, hints) {
  let wide;
  function opensGroup(token) {
    return (
      !wideOpening.test(token.raw) ||
      (wide ??= wideGroups(text, paragraph, quotes, diagnostic, hints)).has(
        token.start,
      )
    );
  }
  const { events, tracks } = delimiterEvidence(
    text,
    paragraph,
    quotes,
    diagnostic,
    hints,
    opensGroup,
  );
  const paired = new Set(),
    siblings = new Map();
  const values = new Map();
  function keepSibling(interval, previous) {
    if (!interval) return;
    const { start, end, possessive } = interval;
    if (possessive) {
      siblings.set(possessive.token.start, undefined);
      values.set(possessive.token.start, "internal");
    }
    siblings.set(start.token.start, previous?.token.start);
    siblings.set(end.token.start, undefined);
    values.set(start.token.start, "open");
    values.set(end.token.start, "close");
  }
  // A sequence of compact choices can be part of a larger quotation.
  // Keep the candidate intervals provisional until a distinct stop and
  // closing mark settle the outer gap. Visit each event at most once.
  for (const track of tracks) {
    let hasParent = false;
    const pending = [];
    for (let mark = track.first; mark; mark = mark.next) {
      if (mark.close) {
        mark = mark.close;
        continue;
      }
      if (hasParent && mark.pronoun) continue;
      // A word-internal mark cannot end the inner speech. Only reserve
      // the longer interpretation if there are two distinct terminal ends.
      if (
        hasParent &&
        !mark.afterStop &&
        (mark.prefix || (mark.inlineContent && !mark.attached))
      ) {
        const first = nextUnclaimed(mark.next);
        const child = first?.linkedWord ? nextUnclaimed(first.next) : first;
        const parent = nextUnclaimed(child?.next);
        if (separateEnds(child, parent)) {
          pending.push({ start: mark, end: child });
          mark = child;
          continue;
        }
      }
      if (hasParent && pairedLiteral(mark)) {
        const end = nextUnclaimed(mark.next);
        if (
          end?.canClose &&
          (!end.linkedWord || end.terminalLabel) &&
          end.role !== "linked"
        ) {
          pending.push({ start: mark, end });
          mark = end;
          continue;
        }
      }
      if (hasParent && mark.afterStop && independentEnd(mark)) {
        for (const child of pending) keepSibling(child);
      }
      hasParent =
        (!mark.canClose && mark.prefix) ||
        (mark.operator === "=" && mark.hasImmediateContent);
      pending.length = 0;
    }
  }
  const frames = [];
  // A group owns its entire chain of quotations. Closing that group
  // restores its parent directly, regardless of how many attachments
  // were still ambiguous inside it.
  const groups = [];
  let speech = {},
    previous,
    visible;
  for (const token of tokens(text, paragraph, quotes, diagnostic, hints)) {
    const afterSpace =
      !previous || previous.kind === "gap" || previous.kind === "hardBreak";
    if (token.kind === "hardBreak") {
      frames.length = groups.length = 0;
      speech = {};
    } else if (siblings.has(token.start)) {
      // Only a sibling owned by this exact completed annotation can
      // retire the value. The matching close is already reserved.
      if (
        speech.value?.annotation !== undefined &&
        speech.value.annotation === siblings.get(token.start)
      )
        speech = speech.parent;
    } else if (token.raw === "'''" && events.has(token.start)) {
      // Beyond a stop, require a direct closing witness in this track.
      // An independent later value cannot lend us its own parent end.
      const next = events.get(token.start).before.next;
      const after = terminalMarks.test(text[token.end] ?? "")
        ? next?.afterStop && !next.joinedRight
          ? next
          : undefined
        : endAfterSiblings(next);
      if (!independentEnd(after)) values.set(token.start, "emptyTail");
    } else if (token.kind === "text" && token.raw === "'") {
      token.events = events;
      const evidence = events.get(token.start);
      const link = speech.value && adjacentLink(token);
      // A child ending together with its parent needs two distinct
      // source marks. Apply this to ordinary and linked words alike.
      if (
        afterSpace &&
        !token.escaped &&
        (evidence.prefix || evidence.inlineContent)
      ) {
        const inner = evidence.next;
        const outer = inner?.next;
        if (
          independentEnd(inner) &&
          independentEnd(outer) &&
          !inner.attached &&
          (inner.token.end === outer.token.start ||
            (inner.token.end + 1 === outer.token.start &&
              terminalMarks.test(text[inner.token.end])))
        ) {
          values.set(token.start, "open");
          values.set(inner.token.start, "close");
        }
      }
      const local = evidence.localRole;
      const localStart = local === "open";
      const operandQuote = local
        ? localStart
        : opensOperand(text, token, evidence, speech);
      // Keep a complete title with its attached label. The same
      // spelling within a word can still have a later speech closer.
      const successor = nextUnclaimed(evidence.next);
      // Resolve a quoted choice within a pending contraction before
      // interpreting a single-letter label as a word continuation.
      const priorLabel =
        speech.parent?.endings && events.get(speech.parent.endings.at(-1));
      const labelClose =
        evidence.standaloneLabel &&
        !speech.value &&
        evidence.role === "internal" &&
        ((!priorLabel?.pronoun ||
          separateEnds(successor, nextUnclaimed(successor?.next))) &&
        (evidence.linkedWord === "name" ||
          (evidence.linkedWord === "word" && successor?.afterStop))
          ? !successor?.canClose
          : evidence.terminalLabel ||
            !independentEnd(successor) ||
            successor.weakEnd ||
            successor.numeric);
      const pendingLabel = labelClose && priorLabel;
      if (labelClose) {
        values.set(token.start, "close");
        // Only an independent title settles a tentative earlier label.
        // A confirmed pronoun keeps its enclosing quotation instead.
        if (pendingLabel?.pronoun && speech.start !== undefined)
          values.set(speech.start, "open");
        else if (
          pendingLabel?.standaloneLabel &&
          !speech.parent.value &&
          evidence.terminalLabel
        )
          speech.parent.endings = undefined;
      }
      const reservedClose =
        local === "close" || speech.value?.reserved === token.start;
      const role =
        afterSpace || operandQuote
          ? undefined
          : labelClose || reservedClose
            ? "close"
            : evidence.role;
      const assignment =
        localStart ||
        (!token.escaped && operandQuote && evidence.operator === "=");
      // A paired sibling must not close the enclosing speech. Use
      // the same two source positions in the layout pass.
      // A completed annotated value cannot make a later, independent
      // quotation into its child.
      const parentValue =
        speech.value && !events.get(speech.value.annotation)?.terminalLabel;
      if (assignment && evidence.close && evidence.child)
        keepSibling(evidence.child);
      if (pendingLabel?.pronoun)
        keepSibling(siblingInterval(evidence.next), evidence);
      else if (
        assignment &&
        evidence.close &&
        (evidence.enclosing || (parentValue && evidence.outer))
      ) {
        keepSibling(
          evidence.sibling ?? siblingInterval(evidence.close.next),
          evidence.close,
        );
      }
      const innerOperatorLiteral =
        !local &&
        !token.escaped &&
        operandQuote &&
        evidence.operator !== "=" &&
        (speech.value || speech.parent) &&
        evidence.close &&
        independentEnd(nextUnclaimed(evidence.close.next));
      const nestedValue =
        (assignment && parentValue && (localStart || evidence.outer)) ||
        (innerOperatorLiteral && Boolean(speech.value));
      if (
        speech.value &&
        !nestedValue &&
        startsSeparateValue(text, token, assignment, afterSpace, link)
      ) {
        speech = speech.parent;
      } else if (
        speech.value &&
        (speech.value.annotation === undefined || speech.endings) &&
        role &&
        evidence.attached &&
        !reservedClose
      ) {
        confirmLinked(speech, paired);
        recordValue(values, speech.value, token.start);
        speech.value.annotation = token.start;
      }
      const pending = speech.endings || speech.insidePending;
      const closesPair =
        !afterSpace &&
        speech.candidate !== undefined &&
        token.end < token.textEnd &&
        text[token.end] === "'";
      // A value owns its quotes until an actual close. Escapes, soft
      // line breaks and inline markup are not alternate delimiters.
      if (
        token.escaped &&
        (speech.value ||
          (speech.insidePending &&
            speech.escaped === undefined &&
            !speech.endings &&
            !role))
      ) {
        // A literal mark inside an independent quotation cannot return
        // ownership to an earlier pending annotation.
        speech.value?.escapes.push(token.start);
      } else if (role === "linked") {
        (speech.endings ??= []).push(token.start);
      } else if (
        (assignment && (!speech.value || nestedValue)) ||
        innerOperatorLiteral
      ) {
        speech = {
          parent: speech,
          insidePending: Boolean(pending),
          value: {
            start: token.start,
            escapes: [],
            reserved:
              localStart ||
              reservedAnnotation(evidence) ||
              (nestedValue && evidence.outer)
                ? evidence.close?.token.start
                : undefined,
          },
        };
      } else if (
        pending &&
        !speech.value &&
        !role &&
        !closesPair &&
        beginsInnerSpeech(
          text,
          token,
          visible,
          previous,
          speech.insidePending,
          operandQuote,
        )
      ) {
        speech = {
          parent: speech,
          insidePending: true,
          start: token.start,
          escaped: token.escaped ? token.start : undefined,
        };
      } else if (role === "open") {
        if (previous.mark) {
          // Rejection means this mark closes the quotation. Acceptance
          // requires two closers, also proving a distinct outer close.
          confirmLinked(speech, paired);
          speech.candidate = token.start;
        } else speech = { parent: speech, insidePending: Boolean(pending) };
      } else if (
        role !== "internal" &&
        !(pending && !speech.value && trailingApostrophe(text, token, previous))
      ) {
        confirmLinked(speech, paired);
        if (speech.value) recordValue(values, speech.value, token.start);
        // Preserve the pair selected by this scan. Otherwise the layout
        // pass can treat an escaped opener as the outer speech's close.
        if (
          token.escaped &&
          speech.escaped !== undefined &&
          speech.parent?.endings
        ) {
          values.set(speech.escaped, "open");
          values.set(token.start, "close");
        }
        if (closesPair) {
          paired.add(speech.candidate);
          speech.candidate = undefined;
        } else {
          // A rejected attachment closes its definite group. Resolve
          // earlier pending attachments in this group before applying
          // the current delimiter, so none can be revived by later text.
          while (speech.candidate !== undefined && speech.parent)
            speech = speech.parent;
          speech = speech.parent ?? {};
        }
      }
    } else if (token.kind === "text") {
      // Speculative endings need word protection but do not open a
      // quotation or hide a real enclosing double-quote frame.
      const nested =
        speech.candidate !== undefined || speech.parent !== undefined;
      const protectsWords = nested || Boolean(speech.endings);
      const curly =
        protectsWords && token.raw === "’" && !afterSpace
          ? apostropheRole(text, token, previous, true)
          : undefined;
      const possessive =
        curly !== "close" &&
        (speech.parent || speech.endings) &&
        token.raw === "’" &&
        !afterSpace &&
        trailingApostrophe(text, token, previous);
      const nestedDouble =
        token.raw === '"' &&
        (nested || (speech.endings && afterSpace && opensContent(text, token)));
      const role =
        curly === "internal" || possessive
          ? null
          : (scopedRole(hints.spans, token) ??
            delimiterRole(text, token, nestedDouble ? [] : frames, afterSpace));
      if (role === "open" && opensGroup(token)) {
        frames.push(openings.get(token.raw));
        groups.push(speech);
        speech = {};
      } else if (
        role === "close" &&
        matchesDelimiter(frames.at(-1), token.raw)
      ) {
        frames.pop();
        speech = groups.pop();
      }
    }
    previous = token;
    if (!token.tagRole) visible = token;
  }
  return { paired, values, opensGroup };
}

function closingDelimiter(
  text,
  token,
  frames,
  afterSpace,
  previous,
  quoteIndex,
) {
  const raw = token.raw;
  if (
    raw === "'" &&
    (token.escaped ||
      /^\p{Sm}$/u.test(previous?.raw ?? "") ||
      frames.at(-1) === "'")
  ) {
    const value = quoteIndex().values.get(token.start);
    if (value) return value === "internal" ? null : value;
  }
  if (
    raw === "’" &&
    !afterSpace &&
    frames.at(-1) === "’" &&
    internalCurlyMark(text, token, previous)
  )
    return null;
  if (raw === "'" && !afterSpace) {
    const inQuote = frames.at(-1) === "'";
    const role = apostropheRole(text, token, previous, inQuote);
    if (role === "linked")
      return quoteIndex().paired.has(token.start) ? null : "close";
    if (role === "internal") return null;
    if (
      role === "open" &&
      inQuote &&
      previous.mark &&
      !quoteIndex().paired.has(token.start)
    )
      return "close";
    if (role) return role;
  }
  return delimiterRole(text, token, frames, afterSpace);
}

function delimiterRole(text, token, frames, afterSpace) {
  const raw = token.raw;
  const straight = raw === '"' || raw === "'";
  if (matchesDelimiter(frames.at(-1), raw) || closingOnly.has(raw))
    return "close";
  // A measurement attached to an astral digit also occupies a complete scalar.
  if (
    raw === '"' &&
    !afterSpace &&
    /\p{Nd}$/u.test(text.slice(Math.max(0, token.start - 2), token.start))
  )
    return null;
  if (
    openings.has(raw) &&
    (!straight ||
      afterSpace ||
      (!letterOrDigit.test(text[token.start - 1] ?? "") &&
        !terminalMarks.test(text[token.start - 1] ?? "")))
  )
    return "open";
  return null;
}

// A period can look past punctuation for the case of the next word. A
// symbol alone before another terminal is decoration, even after a strong
// stop. Never read a link destination or code spelling as surrounding prose.
// Only the formatting pass can look across a line it would itself join.
function followingWord(text, token, diagnostic, quotes) {
  const cue = proseWord(
    text,
    token.start,
    token.textEnd,
    diagnostic,
    quotes,
    token,
  );
  return cue === undefined ? "" : cue;
}

function inlineStarter(next, afterSymbol = false) {
  if (afterSymbol && next.html) {
    // A word can follow several tags, or be an autolink label.
    return {
      valid: !next.comment || next.hasWord || Boolean(next.followingWord),
      lower: !next.comment,
    };
  }
  if (next.opaque || next.referenceWord === null)
    return { valid: false, lower: false, hold: false };
  if (next.footnote || next.shortcut === "linkReference") {
    if (next.referenceWord === true)
      return { valid: true, lower: false, hold: next.hold, sentence: true };
    if (!next.referenceWord)
      return {
        valid: Boolean(next.followingWord),
        lower:
          typeof next.followingWord === "string" &&
          sentenceLower(next.followingWord),
        hold: next.hold,
      };
    const initial = next.referenceWord;
    return {
      valid: true,
      lower: sentenceLower(initial),
      hold: next.hold,
      initial,
    };
  }
  return { valid: next.starter, lower: false, hold: next.hold };
}

// Only a literal bracket pair in this text node can supply its own
// sentence. Layout can join soft lines, while diagnostics use source rows.
function bracketedSentence(text, token, canJoin) {
  let mark = false;
  for (let cursor = token.end; cursor < token.textEnd; cursor++) {
    const ch = text[cursor];
    if (ch === "[") return false;
    if (ch === "]") return mark;
    if ((ch === "\n" || ch === "\r") && !canJoin(cursor)) return false;
    if (/[.!?。！？]/u.test(ch)) mark = true;
  }
  return false;
}

function starter(
  text,
  next,
  delimiter,
  paragraphEnd,
  attached,
  diagnostic,
  quotes,
  canJoin,
) {
  if (next.formula) return { valid: true, lower: false, hold: false };
  if (next.kind === "atom") return inlineStarter(next);
  if (delimiter === "close") return { valid: false, lower: false, hold: false };
  const raw = next.raw;
  // A fresh line before an apparent Markdown block marker is not a safe edit.
  // Some markers still yield a fused finding even though the bytes must stay.
  if (/^[-+*]$/u.test(raw) && whitespace.test(text[next.end] ?? ""))
    return { valid: false, lower: false, hold: true };
  if (raw === "#" && /^\d/u.test(text[next.end] ?? ""))
    return { valid: false, lower: false, hold: false };
  // A run of connectors can start an identifier. A dangling connector
  // before punctuation cannot open a new sentence.
  if (/^\p{Pc}$/u.test(raw)) {
    connectorWord.lastIndex = next.end;
    if (!connectorWord.test(text) || connectorWord.lastIndex > paragraphEnd)
      return { valid: false, lower: false, hold: false };
  }
  const suffix = text.slice(next.end, next.end + 7);
  const heading = raw === "#" && /^#{0,5}(?:[ \t\r\n]|$)/u.test(suffix);
  const firstItem = /^0{0,8}1$/u.test(raw);
  const ordered =
    firstItem &&
    (/^\)[ \t](?=\S|[ \t])/u.test(suffix) ||
      /^\.[ \t]+[\p{Lowercase}]/u.test(suffix));
  const hold =
    heading ||
    ordered ||
    raw === "~" ||
    raw === "|" ||
    raw === ">" ||
    text.startsWith("\x60\x60\x60", next.start) ||
    opensFootnoteDefinition(text, next.start);
  if (
    terminalMarks.test(raw) ||
    (!attached &&
      delimiter !== "open" &&
      /^[&,;:，；：、"'\u2019\p{Co}\p{Pd}§]$/u.test(raw))
  )
    return { valid: false, lower: false, hold };
  let initial = raw;
  if (delimiter === "open" || attached) {
    let cursor = next.end;
    while (
      cursor < paragraphEnd &&
      (openings.has(text[cursor]) ||
        (!attached && (text[cursor] === " " || text[cursor] === "\t")))
    )
      cursor++;
    initial = text.slice(cursor, cursor + 2);
    // A soft break immediately after an opener will be joined. Let the
    // same text-node lookahead as other prefixes decide what follows.
    if (!initial || (attached && /^[\r\n]/u.test(initial)))
      return { valid: false, lower: false, hold };
    if (
      attached &&
      !letterOrDigit.test(initial) &&
      !terminalMarks.test(initial[0])
    )
      return { valid: false, lower: false, hold };
  }
  // A self-contained bracketed sentence can open a new line even when
  // the first visible letter is lowercase. A plain label cannot.
  if (raw === "[" && bracketedSentence(text, next, canJoin))
    return { valid: true, lower: false, hold, sentence: true };
  let prefix = false;
  // Parsed emphasis and code already have inline boundaries. Literal
  // markers are punctuation on both sides of a soft-line join.
  if (!letterOrDigit.test(initial)) {
    initial = followingWord(text, next, diagnostic, quotes);
    if (initial === null) {
      // The symbol would open the new line. Consult the following
      // inline for case and provenance, never for a replacement range.
      const inline = next.nextInline;
      const after = inlineStarter(inline, true);
      return {
        valid: after.valid,
        lower: after.lower,
        hold,
        sentence: !inline.html && !after.lower,
        inline,
      };
    }
    prefix = delimiter !== "open" && !attached && raw !== "*";
  }
  return {
    prefix,
    valid: Boolean(initial),
    lower: sentenceLower(initial),
    hold,
    initial,
  };
}

// Edit eligibility is stricter than the audit. An attached word may make
// the whole document uneditable, even inside a quoted sentence.
function startsSentence(text, previous, token, next, gap, diagnostic, quotes) {
  if (!next.valid || (previous.atomEnd && next.inline)) return false;
  if (previous.initial && gap && nameFollows(text, gap)) return false;
  const boundary = next.inline ?? token;
  if (
    previous.closedMark &&
    previous.mark === "weak" &&
    boundary.bareLabel &&
    (!next.inline || previous.closedMark === "weak") &&
    sentenceLower(text.slice(boundary.start, boundary.start + 2))
  )
    return false;
  if (previous.mark === "strong") return true;
  if (gap)
    return (
      !previous.abbreviation &&
      (!next.lower ||
        (previous.closedMark === "strong" &&
          !letterOrDigit.test(token.raw ?? "")))
    );
  if (
    previous.closedMark === "weak" &&
    /^\p{N}/u.test(token.raw ?? "") &&
    sentenceLower(followingWord(text, token, diagnostic, quotes) ?? "")
  )
    return false;
  if (previous.closedMark || previous.kind === "group")
    return (
      letterOrDigit.test(token.raw ?? "") &&
      (!next.lower || (!diagnostic && previous.closedMark === "strong"))
    );
  if (previous.promoted || next.lower || token.raw === "*") return false;

  if (!previous.abbreviation) {
    if (token.kind === "atom")
      return (
        !next.hold ||
        !lowering.test(text.slice(token.start + 1, token.start + 3))
      );
    if (next.sentence || next.prefix) return true;
  }
  // An uncased letter can begin a sentence immediately after a period.
  // An uppercase letter can also begin one after a noncased ending.
  return (
    letter.test(next.initial ?? "") &&
    (!previous.casedBefore ||
      !casedInitial.test(next.initial) ||
      georgianInitial.test(next.initial))
  );
}

function wordAllowsWrap(raw) {
  return (
    typeof raw === "string" && lowering.test(raw) && !wrapExemptWords.has(raw)
  );
}

// Directional pairs must close in source order. The high left mark can
// close a pending low quote or open a new conventional pair.
function balancedDirections(prose, ignoreInches) {
  const expected = [];
  let previous;
  for (const point of prose) {
    const inch = ignoreInches && point === "”" && /[\p{Nd}′″]/u.test(previous);
    previous = point;
    if (inch) continue;
    if (matchesDelimiter(expected.at(-1), point)) expected.pop();
    else if ("„“«‹「『（".includes(point)) expected.push(openings.get(point));
    else if ("”»›」』）".includes(point)) return false;
  }
  return expected.length === 0;
}

// Count only raw text leaves. A code span or a link destination cannot
// supply a missing delimiter, nor can two different leaves form a TeX mark.
function unresolvedSpeech(text, paragraph, auditChildren) {
  const { start, end } = paragraph.position;
  if (!text.slice(start.offset, end.offset).includes("``")) return false;
  const leaves = [];
  const stack = [(auditChildren ?? literalChildren(text, paragraph)).values()];
  while (stack.length) {
    const { value: node, done } = stack.at(-1).next();
    if (done) stack.pop();
    else if (node.type === "text") {
      const position = diagnosticPosition(node);
      if (position)
        leaves.push(text.slice(position.start.offset, position.end.offset));
    } else if (node.children) stack.push(literalChildren(text, node).values());
  }
  const prose = leaves.join(" ");
  const open = prose.indexOf("``");
  if (open < 0 || prose.indexOf("''", open + 2) < 0) return false;
  // Accept either reading of digit- or prime-adjacent inch marks.
  return !balancedDirections(prose, false) && !balancedDirections(prose, true);
}

// Read each paragraph once in display order. Carry terminal punctuation
// and its closing marks across text leaves, tags and comments. Only physical
// line endings can enter this set. Membership vetoes a join, never grants one.
function protectedBreaks(
  text,
  paragraph,
  { inlineHtml, inlineEndings, auditChildren },
) {
  const protectedLines = new Set();
  let stopped = false,
    closed = false,
    hidden = false,
    barrier = false;
  const pending = [];
  function visible(edges, delimited = false) {
    if (pending.length && edges.first) {
      if (/[\p{Lu}\p{N}]/u.test(edges.first))
        for (const at of pending) protectedLines.add(at);
      pending.length = 0;
    }
    if (edges.stopped !== undefined) {
      stopped = edges.stopped;
      closed = hidden = barrier = false;
    }
    if ((delimited || edges.closed) && stopped) closed = true;
  }
  function boundary(at) {
    if (barrier || (stopped && hidden)) protectedLines.add(at);
    if (barrier) pending.length = 0;
    else if (pending.length || (stopped && closed)) pending.push(at);
    stopped = closed = hidden = barrier = false;
  }
  const stack = [(auditChildren ?? literalChildren(text, paragraph)).values()];
  let skipUntil = 0;
  while (stack.length) {
    const { value: node, done } = stack.at(-1).next();
    if (done) {
      stack.pop();
      if (stopped) closed = true;
      continue;
    }
    const position = diagnosticPosition(node);
    if (position && position.start.offset < skipUntil) continue;
    // A reference supplies no starter of its own. Leave the pending
    // boundary for the visible prose that follows the citation.
    if (node.type === "footnoteReference" && pending.length) continue;
    if (node.type === "html" && position) {
      const at = position.start.offset;
      const hint = inlineHtml?.get(at);
      if (hint?.end) skipUntil = hint.end;
      const ending = inlineEndings?.get(hint?.end ?? position.end.offset);
      const edges = hint?.edges ?? node.edges;
      if (edges) {
        visible(edges, true);
        continue;
      }
      if (!(hint?.literal ?? node.literal)) {
        if (ending ? ending.lineBreak : isLineBreak(node.value)) {
          pending.length = 0;
          barrier =
            at > paragraph.position.start.offset &&
            !whitespace.test(text[at - 1]);
        }
        if (stopped) hidden = true;
        continue;
      }
    }
    if (node.type === "text" && position) {
      const start = node.position ? contentStart(node) : position.start.offset;
      const end = position.end.offset;
      // Only authored line endings own gaps. Decode each intervening run
      // independently so an entity cannot supply a physical line ending.
      if (position.start.line === position.end.line) {
        visible(displayedEdges(node.value));
        continue;
      }
      let from = start;
      for (const match of text.slice(start, end).matchAll(/\r\n?|\n/gu)) {
        const at = start + match.index;
        visible(displayedEdges(decodeMarkdown(text.slice(from, at))));
        boundary(at);
        from = continuationStart(paragraph, at + match[0].length);
      }
      visible(displayedEdges(decodeMarkdown(text.slice(from, end))));
    } else if (node.type === "inlineCode") {
      const hint = position && inlineEndings?.get(position.end.offset);
      visible(hint?.edges ?? displayedEdges(node.value), true);
    } else if (node.children?.length && !opaqueInline(node)) {
      stack.push(literalChildren(text, node).values());
    } else {
      stopped = closed = hidden = false;
      pending.length = 0;
      barrier = opaqueInline(node) || node.type === "break";
    }
  }
  return protectedLines;
}

function protectedGap(lines, text, gap) {
  let at = gap.start;
  while (at < gap.end && /[ \t]/u.test(text[at])) at++;
  return lines.has(at);
}

// Consume each styled atom at its position in the token stream so its joins
// stay ordered with paragraph edits without buffering or sorting the leaves.
function* styledJoins(text, atom, paragraph, protectedLines) {
  for (const { child, sibling } of textLeaves(text, atom)) {
    const position = sentencePosition(text, child, paragraph);
    if (!position || position.start.line === position.end.line) continue;
    const start = position.start.offset;
    const end = leafEnd(text, position.end.offset, sibling);
    const literals = dollarLayout(text, start, end, expressionGap);
    let literal = literals.next().value;
    for (let cursor = start; cursor < end; cursor++) {
      if (cursor === literal?.start) {
        if (literal.joins) yield* literal.joins;
        cursor = literal.end - 1;
        literal = literals.next().value;
      } else if (text[cursor] === "\r" || text[cursor] === "\n") {
        // The next sibling can supply a continuation, never an editable byte.
        const limit =
          sibling && diagnosticPosition(sibling)?.start.offset === end
            ? end + 1
            : end;
        const gap = expressionGap(text, cursor, limit);
        if (
          gap &&
          gap.start >= start &&
          gap.end <= end &&
          !(gap.end === end && sibling && opaqueBoundary(sibling)) &&
          !protectedLines.has(cursor)
        )
          yield gap;
        if (text.startsWith("\r\n", cursor)) cursor++;
      }
    }
  }
}

/** Identify editable gaps and findings by scanning the same paragraph ranges.
 * Findings may have no safe edit. Capture edits only from existing whitespace;
 * independently rescan the candidate when reporting or deciding write admission.
 */
function scanParagraph(
  text,
  paragraph,
  quotes,
  visit,
  diagnostic = false,
  hints = {},
  task = false,
  joinsOnly = false,
  decision = {},
) {
  if (displayLiteral(text, paragraph)) return;
  if (!joinsOnly && unresolvedSpeech(text, paragraph, hints.auditChildren))
    return false;
  const { inlineHtml } = hints;
  const { start, end } = paragraph.position;
  const protectedLines = () =>
    (decision.protectedLines ??= protectedBreaks(text, paragraph, hints));
  const frames = [];
  const alert = quotes
    ? /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r\n|\r|\n|$)/u.exec(
        text.slice(start.offset, end.offset),
      )
    : undefined;
  const alertEnd = start.offset + (alert?.[0].length ?? 0);
  // Whether a line joins depends on the delimiter stack, including
  // stops propagated through nested closing marks. Only a multiline
  // bracket needs the map. The preliminary pass never asks for starters.
  let joined;
  function canJoin(offset) {
    if (diagnostic) return false;
    if (!joined) {
      joined = new Set();
      scanParagraph(
        text,
        paragraph,
        quotes,
        (kind, gap) => {
          if (kind !== "join") return;
          for (let i = gap.start; i < gap.end; i++)
            if (text[i] === "\n" || text[i] === "\r") joined.add(i);
        },
        false,
        hints,
        task,
        true,
        decision,
      );
    }
    return joined.has(offset);
  }
  // Reuse the same source-offset decisions in the preliminary join pass.
  // Leave the original tokens visible to each phase, including any
  // protected escapes and structural groups inside a claimed pair.
  if (!Object.hasOwn(decision, "texMarks")) {
    decision.texMarks = texQuotationMarks(
      text,
      paragraph,
      quotes,
      diagnostic,
      hints,
    );
  }
  if (decision.texMarks) hints = { ...hints, texMarks: decision.texMarks };
  const intervals = () =>
    (decision.spans ??= localIntervals(
      text,
      paragraph,
      quotes,
      diagnostic,
      hints,
    ));
  function quoteIndex() {
    return (decision.pairs ??= indexQuotes(
      text,
      paragraph,
      quotes,
      diagnostic,
      {
        ...hints,
        spans: intervals(),
      },
    ));
  }
  let previous, gap;
  // A task marker precedes the paragraph's source start, preventing its
  // visible prefix from being parsed as a standalone link definition.
  let firstSplit = !task;
  let brackets = 0;
  for (const token of tokens(text, paragraph, quotes, diagnostic, hints)) {
    if (token.start < alertEnd) continue;
    if (token.kind === "hardBreak") {
      previous = gap = undefined;
      frames.length = 0;
      brackets = 0;
      continue;
    }
    if (token.kind === "gap") {
      gap = gap
        ? {
            start: gap.start,
            end: token.end,
            lineBreak: gap.lineBreak || token.lineBreak,
            readOnly: gap.readOnly || token.readOnly,
          }
        : token;
      continue;
    }

    if (token.opaque) {
      // Retain adjacency for a possessive apostrophe, never word evidence.
      previous = token;
      gap = undefined;
      continue;
    }
    // Wide quotation marks leave their contents in the prose stream.
    // An opening mark touching a terminal travels with that terminal.
    const wide = token.kind === "text" && wideOpening.test(token.raw);
    if (wide && previous?.mark && !gap) {
      previous.casedBefore = false;
      continue;
    }
    const closesEmpty =
      token.raw === "'''" &&
      frames.at(-1) === "'" &&
      quoteIndex().values.get(token.start) === "emptyTail";
    const delimiter = closesEmpty
      ? "close"
      : ((token.raw === '"' || decision.spans
          ? scopedRole(intervals(), token)
          : undefined) ??
        (token.kind === "text"
          ? closingDelimiter(
              text,
              token,
              frames,
              Boolean(gap) || !previous,
              previous,
              quoteIndex,
            )
          : null));
    // Nonbreaking spaces and other Unicode separators are authored
    // content. The Markdown preservation check folds only ASCII gaps.
    const editable =
      !gap ||
      (!gap.readOnly && !/[^ \t\r\n>]/u.test(text.slice(gap.start, gap.end)));
    if (previous && !previous.opaque && (editable || diagnostic)) {
      if (gap?.lineBreak) {
        const intervening = quotes ? text.slice(gap.start, token.start) : "";
        const lineStart =
          1 +
          Math.max(
            intervening.lastIndexOf("\r"),
            intervening.lastIndexOf("\n"),
          );
        const physicalStart = gap.start + lineStart;
        const explicitQuote =
          quotes > 0 &&
          lineStart > 0 &&
          (/^[ \t]*>/u.test(intervening.slice(lineStart)) ||
            (text[token.start] === ">" &&
              continuationStart(paragraph, physicalStart) > physicalStart));
        // A tentative quote role cannot by itself justify a join. Use
        // the same evidence in the preliminary pass and the edit pass.
        const ellipsis =
          token.kind === "text" && continuingEllipsis(previous.raw, token.raw);
        const continuation =
          !protectedGap(protectedLines(), text, gap) &&
          (!previous.mark || ellipsis) &&
          !previous.raw?.endsWith("…") &&
          !previous.possibleStop &&
          !previous.attachedBreak;
        if (
          continuation &&
          !previous.bracketEnd &&
          !explicitQuote &&
          gap.end === token.start
        )
          visit("join", gap, token);
        if (
          continuation &&
          !(previous.bracketEnd && quoteCloser.test(previous.raw)) &&
          !wrapEndings.test(previous.raw ?? "") &&
          (previous.kind !== "atom" || explicitQuote) &&
          wordAllowsWrap(token.raw)
        )
          visit("wrap", gap, token);
      } else if (
        !joinsOnly &&
        previous.mark &&
        token.kind !== "group" &&
        (frames.length === 0 ||
          (!diagnostic &&
            !gap &&
            brackets === 0 &&
            (token.shortcut === "linkReference" ||
              (token.kind === "text" &&
                (letterOrDigit.test(token.raw) ||
                  openings.has(token.raw)))))) &&
        (!token.footnote || gap || token.referenceWord === true) &&
        !(
          previous.promoted &&
          token.kind === "atom" &&
          !(gap && previous.closedMark)
        )
      ) {
        const attached =
          !gap &&
          token.kind === "text" &&
          delimiter !== "close" &&
          openings.has(token.raw);
        const next = starter(
          text,
          token,
          delimiter,
          end.offset,
          attached,
          diagnostic,
          quotes,
          canJoin,
        );
        if (
          gap &&
          token.html &&
          (previous.mark === "strong" || previous.closedMark === "strong")
        )
          next.valid = inlineHtml
            ? inlineHtml.get(token.start)?.canBreak === true
            : canContinueWithHtml(text.slice(token.start, token.end));
        const nestedLabel =
          frames.length &&
          ((token.raw === "[" && (text[token.end] === "[" || next.sentence)) ||
            (token.shortcut === "linkReference" && next.sentence));
        if (
          !nestedLabel &&
          startsSentence(text, previous, token, next, gap, diagnostic, quotes)
        ) {
          if (
            !diagnostic &&
            (!gap ||
              next.hold ||
              (firstSplit &&
                completesDefinition(text, start.offset, gap.start)))
          )
            return false;
          firstSplit = false;
          const attachedGroup =
            attached &&
            attachedOpener.test(token.raw) &&
            text[token.end] !== token.raw &&
            letterOrDigit.test(next.initial ?? "");
          const citation =
            !gap &&
            token.shortcut === "linkReference" &&
            letterOrDigit.test(next.initial ?? "");
          if (!attachedGroup && !citation && !previous.abbreviation)
            visit("fused", gap, token);
          if (gap && !next.hold) visit("split", gap, token);
        }
      }
    }

    // Resolve the expression and its preceding stop on the same pass.
    // A parsed hard break or inline element already ends the text node.
    const joins =
      token.joins ??
      (!quotes &&
      token.node?.children &&
      token.node.position?.start.line !== token.node.position?.end.line
        ? styledJoins(text, token.node, paragraph, protectedLines())
        : undefined);
    if (joins)
      for (const gap of joins) {
        // Dollar continuations can also supply joins. All producers must
        // respect the boundary in the displayed paragraph.
        if (protectedGap(protectedLines(), text, gap)) continue;
        visit("join", gap, { start: gap.end });
        visit("wrap", gap, { start: gap.end });
      }
    // Wide groups normally leave prose exposed. Inside a quoted
    // value, isolate their marks until the matching group closes.
    if (
      delimiter === "open" &&
      (!wide || (frames.at(-1) === "'" && quoteIndex().opensGroup(token)))
    ) {
      frames.push(openings.get(token.raw));
      if (token.raw === "[") brackets++;
    }
    const paired =
      closesEmpty ||
      (delimiter === "close" && matchesDelimiter(frames.at(-1), token.raw));
    if (paired) {
      frames.pop();
      if (token.raw === "]") brackets--;
    }
    const direct =
      token.kind === "text" &&
      terminalMarks.test(token.raw) &&
      !(token.raw === "!" && attemptedImage(paragraph.children, token.start));
    const ends = delimiter === "close" && !gap && Boolean(previous?.mark);
    const possibleStop =
      token.kind === "text" &&
      quoteCloser.test(token.raw) &&
      stopBeforeQuote(previous, gap);
    // Inside a literal label, a terminator protects the following line
    // break but does not request a new one. Unmatched closers are prose.
    const bracketEnd =
      (ends && paired && token.raw === "]") ||
      (delimiter === "close" && !gap && Boolean(previous?.bracketEnd));
    const atomEnd =
      (token.kind === "atom" && token.mark) ||
      (ends && !bracketEnd && previous.atomEnd);
    const annotation =
      !gap &&
      previous?.closedMark &&
      quoteCloser.test(previous.raw) &&
      token.kind === "atom" &&
      !token.mark &&
      annotationLink(token.node);
    const closedMark =
      ends && !bracketEnd && !atomEnd
        ? (previous.closedMark ?? previous.mark)
        : annotation
          ? previous.closedMark
          : null;
    const promoted =
      atomEnd || (token.kind === "group" && token.mark) || Boolean(closedMark);
    previous = {
      ...token,
      mark: direct
        ? [...token.raw].some((mark) => !periods.has(mark))
          ? "strong"
          : "weak"
        : closedMark && /^[）】」』]$/u.test(token.raw)
          ? closedMark
          : promoted
            ? "weak"
            : null,
      promoted,
      closedMark,
      atomEnd,
      bracketEnd,
      possibleStop,
      casedBefore:
        direct &&
        previous?.end === token.start &&
        previous.kind === "text" &&
        casedEnding.test(previous.raw) &&
        !georgianEnding.test(previous.raw),
      abbreviation:
        direct &&
        token.raw === "." &&
        followsAbbreviation(text, token.start, start.offset),
    };
    gap = undefined;
  }
}

function listContinuations(tree, inlineHtml) {
  const held = new Set();
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    const children = node.children ?? [];
    if (node.type === "listItem") {
      let sawParagraph = false;
      let interveningBlock;
      let sawCode = false;
      for (const child of children) {
        if (child.type === "paragraph") {
          if (
            interveningBlock &&
            (sawParagraph ||
              sawCode ||
              child.position.start.line <=
                interveningBlock.position.end.line + 1)
          )
            held.add(child);
          sawParagraph = true;
          interveningBlock = undefined;
        } else if (child.type !== "definition") {
          // A separate comment between paragraphs contributes no prose.
          // Keep any other intervening block and its existing hold.
          if (
            sawParagraph &&
            child.type === "html" &&
            (inlineHtml?.get(child.position.start.offset)?.blockComment ??
              isStandaloneHtmlComment(child.value))
          )
            continue;
          interveningBlock = child;
          sawCode ||= child.type === "code";
        }
      }
    }
    if (node.type !== "paragraph" && !opaqueBlocks.has(node.type)) {
      for (const child of children) pending.push(child);
    }
  }
  return held;
}

// A proposed line can become a table header or an ordered list only
// after the other gap decisions settle. Check the actual block hierarchy
// of the complete proposal. The caller still verifies meaning and bytes.
function sameBlocks(before, after) {
  const pending = [before, after];
  while (pending.length) {
    const right = pending.pop();
    const left = pending.pop();
    if (left.type !== right.type) return false;
    if (
      ![
        "root",
        "blockquote",
        "list",
        "listItem",
        "footnoteDefinition",
        "table",
        "tableRow",
      ].includes(left.type)
    )
      continue;
    if (left.children.length !== right.children.length) return false;
    for (let i = 0; i < left.children.length; i++)
      pending.push(left.children[i], right.children[i]);
  }
  return true;
}

function* indexedParagraphs(tree) {
  let index = 0;
  for (const paragraph of paragraphs(tree)) {
    while (
      index + 1 < tree.children.length &&
      tree.children[index + 1].position.start.offset <=
        paragraph.node.position.start.offset
    )
      index++;
    yield { ...paragraph, index };
  }
}

// Match by projected source start so a split or merged block cannot shift
// the comparison of every following sibling. Only edited blocks can be
// retried. The complete topology must still pass before any edit is used.
function changedBlocks(before, after, deltas, held) {
  let shift = 0,
    right = 0;
  for (const [index, block] of before.children.entries()) {
    const start = block.position.start.offset + shift;
    shift += deltas.get(index) ?? 0;
    if (!deltas.has(index)) continue;
    while (
      right < after.children.length &&
      after.children[right].position.start.offset < start
    )
      right++;
    const other = after.children[right];
    if (
      other?.position.start.offset !== start ||
      other.position.end.offset !== block.position.end.offset + shift ||
      !sameBlocks(block, other)
    )
      held.add(index);
  }
}

// A list-shaped number may stand alone only if the split immediately
// after it survives too. Hold the whole chain until its last split is safe.
function* printableGaps(text, pending) {
  let chain;
  let required = -1;
  for (const gap of pending) {
    if (gap.kind !== "split" || gap.start !== required) chain = undefined;
    required = gap.kind === "split" ? numericContinuation(text, gap.end) : -1;
    if (required >= 0) {
      (chain ??= mappedEdits()).add("split", gap);
      continue;
    }
    if (chain) yield* chain;
    chain = undefined;
    yield gap;
  }
}

/** Layout-owned line prefixes belong to the same Markdown paragraph. A list
 * or quote marker on its first line becomes the proper continuation prefix.
 */
export function formatSentences(text, tree, options = {}) {
  return decideSentences(text, tree, options).output;
}

// A marker can become a block if indentation is dropped during printing.
// Only completed, source-verified edits may authorize a join in this view.
export function approvedJoins(text, tree, options) {
  const joins = new Map();
  for (const edit of decideSentences(text, tree, options).edits)
    if (edit.kind === "join") joins.set(edit.start, edit.end);
  return joins;
}

// Keep the compact admitted edit stream for the diagnostic pass. Recording
// the verifier's full source trace is reserved for explicit observers.
function decideSentences(
  text,
  tree,
  {
    endOfLine = "lf",
    maximumBytes = null,
    detectionOnly = false,
    inlineHtml,
    inlineEndings,
    parseCandidate = parse,
    quoteStorage,
    restore,
    onVerifiedEdits,
  },
) {
  const starts = sourceLines(text);
  const eol =
    endOfLine === "crlf" || (endOfLine === "preserve" && text.includes("\r\n"))
      ? "\r\n"
      : "\n";
  const heldParagraphs = listContinuations(tree, inlineHtml);
  const literalIntervals = [];
  const literal = literalBlocks(text, tree, literalIntervals);
  const heldBlocks = new Set(literal);
  function finish(output, edits) {
    const changed = edits.length !== 0;
    const status = changed
      ? "applied"
      : heldParagraphs.size || heldBlocks.size
        ? "held"
        : "unchanged";
    if (changed || onVerifiedEdits) {
      const verified = verifySentenceEdits(
        text,
        tree,
        edits,
        output,
        eol,
        Boolean(onVerifiedEdits),
      );
      onVerifiedEdits?.({ status, ...verified });
    }
    return {
      // Even if all proposed edits were withdrawn, an oversized result must
      // never authorize the precheck shortcut around the formatter budget.
      output:
        detectionOnly &&
        (changed ||
          (maximumBytes !== null &&
            exceeds(Buffer.byteLength(output), maximumBytes)))
          ? null
          : output,
      edits,
      literal,
      literalIntervals,
      heldParagraphs,
      heldBlocks,
      starts,
    };
  }
  // A full parse can reveal interactions between neighboring edits. Bound
  // the number of complete attempts independently of the block count.
  for (let attempt = 0; attempt < 3; attempt++) {
    const pieces = [];
    const edits = mappedEdits();
    const deltas = new Map();
    let bytes = 0;
    function append(piece) {
      bytes += Buffer.byteLength(piece);
      if (!exceeds(bytes, maximumBytes)) pieces.push(piece);
    }
    let position = 0;
    for (const { node, quotes, task, index } of indexedParagraphs(tree)) {
      if (heldBlocks.has(index) || heldParagraphs.has(node)) continue;
      let pending;
      const editable = scanParagraph(
        text,
        node,
        quotes,
        (kind, gap) => {
          if (kind === "join" || kind === "split")
            (pending ??= mappedEdits()).add(kind, gap);
        },
        false,
        { inlineHtml, inlineEndings, quoteStorage },
        task,
      );
      // A late unsafe gap cancels earlier proposals in this paragraph.
      if (editable === false) {
        heldParagraphs.add(node);
        continue;
      }
      if (!pending) continue;
      const prefix = continuationPrefix(text, node, starts);
      let delta = deltas.get(index) ?? 0;
      for (const gap of printableGaps(text, pending)) {
        append(text.slice(position, gap.start));
        const replacement = gap.kind === "join" ? " " : eol + prefix;
        append(replacement);
        edits.add(gap.kind, gap);
        delta += replacement.length - (gap.end - gap.start);
        position = gap.end;
      }
      deltas.set(index, delta);
    }
    if (!edits.length) return finish(text, edits);
    append(text.slice(position));
    // Never reparse a truncated proposal. The actual format operation owns
    // its output limit. A precheck cannot admit any of these edits.
    if (exceeds(bytes, maximumBytes)) {
      if (detectionOnly)
        return {
          output: null,
          edits: [],
          literal,
          literalIntervals,
          heldBlocks,
          heldParagraphs,
          starts,
        };
      fail(
        "NATIVE_FAILURE",
        "Sentence output exceeds the selected size limit.",
      );
    }
    const candidate = pieces.join("");
    const parsed = parseCandidate(candidate);
    const previous = heldBlocks.size;
    if (!sameBlocks(tree, parsed))
      changedBlocks(tree, parsed, deltas, heldBlocks);
    else {
      // Restoring an opaque HTML span can expose a table pipe.
      const original = restore?.(text) ?? text;
      if (original === text) return finish(candidate, edits);
      const authored = parseCandidate(original);
      const restored = parseCandidate(restore(candidate));
      if (sameBlocks(authored, restored)) return finish(candidate, edits);
      if (authored.children.length === tree.children.length)
        changedBlocks(authored, restored, deltas, heldBlocks);
    }
    if (previous === heldBlocks.size || attempt === 2) {
      for (const index of deltas.keys()) heldBlocks.add(index);
      break;
    }
  }
  return finish(text, []);
}

// Lookahead and quote heuristics also inspect raw source between tokens.
// Build this view at most once, retaining every UTF-16 source offset.
function diagnosticSource(text, intervals) {
  const parts = [];
  let from = 0;
  for (const { start, end } of intervals) {
    parts.push(text.slice(from, start), "\uFFFC".repeat(end - start));
    from = end;
  }
  parts.push(text.slice(from));
  return parts.join("");
}

// Crossing intervals begin and end at HTML nodes. Keep Markdown containers
// crossing those edges and replace covered children with opaque atoms.
// Use the original paragraph for prefix maps and recovered image attempts.
function diagnosticChildren(text, paragraph, intervals, cursor) {
  const result = [];
  const stack = [
    { nodes: literalChildren(text, paragraph).values(), target: result },
  ];
  while (stack.length) {
    const { nodes, target } = stack.at(-1);
    const { value: node, done } = nodes.next();
    if (done) {
      stack.pop();
      continue;
    }
    const position = diagnosticPosition(node);
    if (!position) {
      target.push(node);
      continue;
    }
    const { start, end } = position;
    while (intervals[cursor]?.end <= start.offset) cursor++;
    const interval = intervals[cursor];
    if (!interval || interval.start >= end.offset) target.push(node);
    else if (
      !node.children ||
      (interval.start <= start.offset && end.offset <= interval.end)
    )
      target.push({ type: "literalRange", position });
    else {
      const children = [];
      target.push({ ...node, children });
      stack.push({
        nodes: literalChildren(text, node).values(),
        target: children,
      });
    }
  }
  return result;
}

/** Emit ordered, budgeted sentence findings. The runtime can also report
 * otherwise silent holds and reuse the format decision for its precheck.
 */
export function auditSentenceLayout(text, tree, budgets, options = {}) {
  const collector = diagnosticCollector(budgets);
  const {
    output,
    edits,
    literal,
    literalIntervals,
    heldBlocks,
    heldParagraphs,
    starts,
  } = decideSentences(text, tree, { ...options, detectionOnly: true });
  options.onDecision?.(output !== text);
  const proposals = edits[Symbol.iterator]();
  let next = proposals.next();
  // Settle duplicate findings before charging the exact serialized bytes.
  const row = new Map();
  let line;
  function flush() {
    for (const diagnostic of row.values()) collector.push(diagnostic);
    row.clear();
  }
  function reportHold({ position }, last = position.end) {
    const start = position.start.line;
    const end = Math.max(start, last.line - Number(last.column === 1));
    collector.push({
      source: "formatter",
      rule: "held",
      line: start,
      column: 1,
      severity: "info",
      message: `Kept lines ${start}–${end} as written.`,
    });
  }
  const reported = new Set();
  let masked;
  let interval = 0;
  function insideLiteral(at) {
    while (
      interval < literalIntervals.length &&
      literalIntervals[interval].end <= at
    )
      interval++;
    return literalIntervals[interval]?.start <= at;
  }
  for (const { node, quotes, index } of indexedParagraphs(tree)) {
    // Keep diagnostics before and after the literal even when the entire
    // containing block was held. Only its covered text is exempt.
    if (
      insideLiteral(node.position.start.offset) &&
      node.position.end.offset <= literalIntervals[interval].end
    )
      continue;
    const partial =
      literalIntervals[interval]?.start < node.position.end.offset;
    const auditChildren = partial
      ? diagnosticChildren(text, node, literalIntervals, interval)
      : undefined;
    let found = false;
    scanParagraph(
      partial ? (masked ??= diagnosticSource(text, literalIntervals)) : text,
      node,
      quotes,
      (kind, gap, token) => {
        if (kind !== "fused" && kind !== "wrap") return;
        if (insideLiteral(token.start)) return;
        found = true;
        const current = sourceLine(starts, token.start);
        if (line !== current) {
          flush();
          line = current;
        }
        while (gap && !next.done && next.value.start < gap.start)
          next = proposals.next();
        const admitted =
          gap &&
          !next.done &&
          next.value.start === gap.start &&
          next.value.end === gap.end &&
          next.value.kind === (kind === "wrap" ? "join" : "split");
        if (!row.has(kind) || admitted)
          row.set(kind, {
            source: "sentence",
            rule: kind,
            line,
            column: 1,
            message: "Sentence layout: " + kind + ".",
            severity: admitted ? "error" : "info",
          });
      },
      true,
      { auditChildren },
    );
    if (options.includeHolds) {
      if (found && heldBlocks.has(index)) reported.add(index);
      if (!found && !heldBlocks.has(index) && heldParagraphs.has(node))
        reportHold(node);
    }
  }
  flush();
  if (options.includeHolds)
    for (const block of heldBlocks) {
      if (literal.has(block)) {
        if (literal.has(block - 1)) continue;
        const last = literalRunEnd(literal, block);
        reportHold(tree.children[block], tree.children[last].position.end);
      } else if (!reported.has(block)) reportHold(tree.children[block]);
    }
  return collector.diagnostics.sort(
    (a, b) => a.line - b.line || a.rule.localeCompare(b.rule, "en"),
  );
}
