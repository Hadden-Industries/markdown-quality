// SPDX-License-Identifier: AGPL-3.0-only
import { diagnosticCollector, exceeds, fail } from "./contracts.js";
import { diagnosticPosition } from "./markdown-inlines.js";

// Observed sentence policy, independent of the installed ICU segmentation data.
// A period-like mark is weaker than an emphatic or ideographic terminator.
const periods = new Set(".．․﹒");
const terminalMarks = /^[.!?．․﹒。！？｡؟։።।॥‼⁇⁈⁉﹗﹖]+$/u;
const lowering = /^\p{Lowercase}/u;
const letterOrDigit = /^[\p{L}\p{N}]/u;
const whitespace = /^\s/u;
const horizontal = /[^\S\r\n]/uy;
const lexeme =
  /\r\n|[\r\n]|[^\S\r\n]+|[.!?．․﹒。！？｡؟։።।॥‼⁇⁈⁉﹗﹖]+|[\p{L}\p{N}\p{M}]+|./uy;
const openings = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["（", "）"],
  ["【", "】"],
  ["‘", "’"],
  ["“", "”"],
  ["«", "»"],
  ["‹", "›"],
  ["「", "」"],
  ["『", "』"],
  ['"', '"'],
  ["'", "'"],
]);
const closingOnly = new Set(
  [...openings.values()].filter((value) => !openings.has(value)),
);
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
  "No",
  "Nos",
  "Ave",
  "Rd",
  "Blvd",
  "Dept",
  "vol",
  "pp",
  "p",
  "Ch",
  "Fig",
  "Figs",
  "Ref",
  "Refs",
  "Eq",
  "Eqs",
  "sec",
  "Sec",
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
  "nos",
  "dept",
  "ch",
  "fig",
  "figs",
  "ref",
  "refs",
  "eq",
  "eqs",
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
  "Vol",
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
  "image",
]);
const opaqueBlocks = new Set([
  "heading",
  "table",
  "code",
  "html",
  "yaml",
  "toml",
  "json",
  "definition",
]);

function sourceLines(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/gu))
    starts.push(match.index + match[0].length);
  return starts;
}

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

function* paragraphs(tree) {
  const pending = [{ node: tree, quotes: 0 }];
  while (pending.length) {
    const { node, quotes } = pending.pop();
    if (node.type === "paragraph") yield { node, quotes };
    else if (!opaqueBlocks.has(node.type)) {
      for (let index = (node.children?.length ?? 0) - 1; index >= 0; index--)
        pending.push({
          node: node.children[index],
          quotes: quotes + Number(node.type === "blockquote"),
        });
    }
  }
}

function consumeLinePrefix(text, cursor, end, quoteDepth) {
  // A text node can span physical quote/list continuation prefixes. The
  // parser already determined paragraph membership, including lazy lines.
  for (let quotes = 0; quotes < quoteDepth && cursor < end; quotes++) {
    let marker = cursor;
    while (text[marker] === " " && marker - cursor < 3) marker++;
    if (text[marker] !== ">" || marker >= end) break;
    cursor = marker + 1;
    if (text[cursor] === " " || text[cursor] === "\t") cursor++;
  }
  horizontal.lastIndex = cursor;
  const spaces = horizontal.exec(text);
  return spaces ? Math.min(end, horizontal.lastIndex) : cursor;
}

function lastAtomMark(text, node) {
  if (!terminalAtomTypes.has(node.type)) return false;
  while (node.children?.length) {
    node = node.children.at(-1);
    if (node.type !== "text" && !terminalAtomTypes.has(node.type)) return false;
  }
  if (!node.position) return false;
  const { start, end } = node.position;
  let value;
  if (node.type === "image") {
    // Drop the URL/title entirely. A terminal is visible through a simple
    // image label only when the spelling of that label is independently clear.
    value = /^\x21\[([^\[\]\\]*)\]\(/u.exec(
      text.slice(start.offset, end.offset),
    )?.[1];
  } else
    value =
      node.type === "inlineCode"
        ? node.value
        : text.slice(start.offset, end.offset);
  const mark = value?.trimEnd().at(-1);
  return Boolean(mark && terminalMarks.test(mark));
}

/** A slash which faces content can open an opaque span. A later slash at the
 * end of content closes it. Code spans and standalone slash runs are separate
 * syntax, and an unmatched opener leaves ordinary prose alone. */
function slashSpans(text, paragraph) {
  const spans = [];
  const paragraphStart = paragraph.position.start.offset;
  const paragraphEnd = paragraph.position.end.offset;
  const source = text.slice(paragraphStart, paragraphEnd);
  if (!source.includes("/")) return spans;
  const lineBreak = /[\r\n]/gu;
  let opening,
    lineEnd = paragraphStart;
  for (const node of paragraph.children) {
    if (node.type === "break") opening = undefined;
    if (!node.position || node.type === "inlineCode") continue;
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    if (
      node.type !== "text" &&
      (opening === undefined || !["link", "image", "html"].includes(node.type))
    )
      continue;
    let swallowedMarkup = false;
    const body = text.slice(start, end);
    for (let index = body.indexOf("/"); index !== -1;) {
      const first = start + index;
      let cursor = first;
      if (first >= lineEnd) {
        opening = undefined;
        lineBreak.lastIndex = first - paragraphStart;
        const nextLine = lineBreak.exec(source);
        lineEnd = nextLine ? paragraphStart + nextLine.index : paragraphEnd;
      }
      while (cursor < end && text[cursor] === "/") cursor++;
      const left = text[first - 1] ?? "";
      const right = text[cursor] ?? "";
      const crossesMarkup = node.type !== "text" && !swallowedMarkup;
      if (
        opening !== undefined &&
        left &&
        !whitespace.test(left) &&
        (cursor - first === 1 || crossesMarkup)
      ) {
        // A span that enters link markup has already consumed its opening
        // syntax. Scan the rest as ordinary punctuation after a single closer.
        if (crossesMarkup) {
          cursor = first + 1;
          swallowedMarkup = true;
        }
        spans.push([opening, cursor]);
        opening = undefined;
      } else if (
        (node.type === "text" || swallowedMarkup) &&
        opening === undefined &&
        cursor - first === 1 &&
        left !== "\\" &&
        right &&
        !whitespace.test(right)
      ) {
        opening = first;
      }
      index = body.indexOf("/", cursor - start);
    }
  }
  return spans;
}

function* tokens(text, paragraph, quoteDepth, diagnostic) {
  const spans = slashSpans(text, paragraph);
  let spanIndex = 0,
    hiddenUntil = 0;
  for (const node of paragraph.children) {
    // A recovered range can attribute a diagnostic. Only a genuine
    // authored span may supply the whitespace for an edit.
    const range = diagnostic ? diagnosticPosition(node) : node.position;
    if (!range) {
      yield { kind: "hardBreak", start: paragraph.position.end.offset };
      continue;
    }
    const start = range.start.offset,
      end = range.end.offset;
    if (start < hiddenUntil && node.type !== "text") {
      while (spans[spanIndex]?.[0] < end) {
        const [from, to] = spans[spanIndex++];
        hiddenUntil = to;
        yield {
          start: from,
          end: to,
          kind: "atom",
          starter: false,
          mark: false,
        };
      }
      continue;
    }
    if (end <= hiddenUntil) continue;
    if (node.type !== "text") {
      yield {
        start,
        end,
        kind: node.type === "break" ? "hardBreak" : "atom",
        code: node.type === "inlineCode",
        starter: openingAtomTypes.has(node.type),
        mark: lastAtomMark(text, node),
        hold:
          node.type === "delete" &&
          text[start] === "~" &&
          text[start + 1] !== "~",
      };
      continue;
    }
    for (let cursor = Math.max(start, hiddenUntil); cursor < end;) {
      const offset = cursor;
      if (spans[spanIndex]?.[0] === cursor) {
        hiddenUntil = spans[spanIndex++][1];
        cursor = hiddenUntil;
        yield {
          start: offset,
          end: hiddenUntil,
          kind: "atom",
          starter: false,
          mark: false,
        };
        continue;
      }
      lexeme.lastIndex = cursor;
      const match = lexeme.exec(text);
      cursor = Math.min(end, match ? lexeme.lastIndex : cursor + 1);
      const raw = text.slice(offset, cursor);
      const lineBreak = raw === "\n" || raw === "\r" || raw === "\r\n";
      if (lineBreak) cursor = consumeLinePrefix(text, cursor, end, quoteDepth);
      yield {
        start: offset,
        end: cursor,
        raw,
        lineBreak,
        kind: lineBreak || whitespace.test(raw) ? "gap" : "text",
      };
    }
  }
}

function followsAbbreviation(text, start, paragraphStart) {
  // All admitted abbreviations are short. Bound lookbehind independently of
  // paragraph length, and include one extra code unit for a word boundary.
  const preceding = text.slice(Math.max(paragraphStart, start - 12), start);
  const word = /(?:^|[^\p{L}\p{N}.])([A-Za-z.]+)$/u.exec(preceding)?.[1];
  return (
    word !== undefined && (/^[A-Z]$/u.test(word) || abbreviations.has(word))
  );
}

function closingDelimiter(text, token, frames, afterSpace) {
  const raw = token.raw;
  const straight = raw === '"' || raw === "'";
  const contraction =
    raw === "'" &&
    !afterSpace &&
    letterOrDigit.test(text[token.start - 1] ?? "") &&
    letterOrDigit.test(text[token.end] ?? "");
  if (contraction) return null;
  if (frames.at(-1) === raw || closingOnly.has(raw)) return "close";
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

function starter(text, next, delimiter, paragraphEnd) {
  if (next.kind === "atom")
    return { valid: next.starter, lower: false, hold: next.hold };
  if (delimiter === "close") return { valid: false, lower: false, hold: false };
  const raw = next.raw;
  // A fresh line before an apparent Markdown block marker is not a safe edit.
  // Some markers still yield a fused finding even though the bytes must stay.
  if (/^[-+*]$/u.test(raw) && whitespace.test(text[next.end] ?? ""))
    return { valid: false, lower: false, hold: true };
  const hold = raw === "#" || raw === "~" || raw === "|" || raw === ">";
  if (
    terminalMarks.test(raw) ||
    /^[&,;:，；：、"'\u2019\p{Co}\p{Sc}\p{Pd}§]$/u.test(raw)
  )
    return { valid: false, lower: false, hold };
  let initial = raw;
  if (delimiter === "open") {
    let cursor = next.end;
    while (
      cursor < paragraphEnd &&
      (openings.has(text[cursor]) ||
        text[cursor] === " " ||
        text[cursor] === "\t")
    )
      cursor++;
    initial = text.slice(cursor, cursor + 2);
    if (!initial || /^[\r\n]/u.test(initial))
      return { valid: false, lower: false, hold };
  }
  return { valid: true, lower: lowering.test(initial), hold };
}

function wordAllowsWrap(raw) {
  return (
    typeof raw === "string" && lowering.test(raw) && !wrapExemptWords.has(raw)
  );
}

/** Identify editable gaps and findings by scanning the same paragraph ranges.
 * Findings may have no safe edit. Capture edits only from existing whitespace;
 * independently rescan the candidate when reporting or deciding write admission.
 */
function scanParagraph(text, paragraph, quotes, visit, diagnostic = false) {
  const { start, end } = paragraph.position;
  const frames = [];
  const alert = quotes
    ? /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r\n|\r|\n|$)/u.exec(
        text.slice(start.offset, end.offset),
      )
    : undefined;
  const alertEnd = start.offset + (alert?.[0].length ?? 0);
  let previous, gap;
  for (const token of tokens(text, paragraph, quotes, diagnostic)) {
    if (token.start < alertEnd) continue;
    if (token.kind === "hardBreak") {
      previous = gap = undefined;
      frames.length = 0;
      continue;
    }
    if (token.kind === "gap") {
      gap = gap
        ? {
            start: gap.start,
            end: token.end,
            lineBreak: gap.lineBreak || token.lineBreak,
          }
        : token;
      continue;
    }

    const delimiter =
      token.kind === "text"
        ? closingDelimiter(text, token, frames, Boolean(gap) || !previous)
        : null;
    if (previous) {
      if (gap?.lineBreak) {
        const intervening = quotes ? text.slice(gap.start, token.start) : "";
        const lineStart =
          1 +
          Math.max(
            intervening.lastIndexOf("\r"),
            intervening.lastIndexOf("\n"),
          );
        const explicitQuote =
          quotes > 0 &&
          lineStart > 0 &&
          /^[ \t]*>/u.test(intervening.slice(lineStart));
        if (!previous.mark && !explicitQuote)
          visit("join", { ...gap, end: token.start }, token);
        if (
          !previous.mark &&
          !wrapEndings.test(previous.raw ?? "") &&
          (previous.kind !== "atom" || explicitQuote) &&
          wordAllowsWrap(token.raw)
        )
          visit("wrap", gap, token);
      } else if (
        previous.mark &&
        !previous.abbreviation &&
        frames.length === 0 &&
        !(previous.promoted && token.kind === "atom")
      ) {
        const next = starter(text, token, delimiter, end.offset);
        // Unspaced strong marks are still findings. Visual repair cannot add
        // a new space to prose whose parsed text had no space.
        const separates =
          next.valid &&
          (previous.mark === "strong"
            ? Boolean(gap) || !next.hold
            : Boolean(gap) && (!next.lower || next.hold));
        if (separates) {
          visit("fused", gap, token);
          if (gap && !next.hold) visit("split", gap, token);
        }
      }
    }

    // The historical sentence policy also wraps a single code-space
    // after an unparenthesized operator before an ASCII capital. A single
    // CommonMark line ending and a single space have equal literal value.
    if (token.code) {
      const raw = text.slice(token.start, token.end);
      if (!/[()[\]{}]/u.test(raw)) {
        for (const hit of raw.matchAll(/[!?][+=]+ (?=[A-Z])/gu)) {
          const start = token.start + hit.index + hit[0].length - 1;
          const pad = { start, end: start + 1 };
          visit("fused", pad, { start });
          visit("split", pad, { start });
        }
      }
    }
    if (delimiter === "open") frames.push(openings.get(token.raw));
    if (delimiter === "close" && frames.at(-1) === token.raw) frames.pop();
    const direct = token.kind === "text" && terminalMarks.test(token.raw);
    const promoted =
      (token.kind === "atom" && token.mark) ||
      (delimiter === "close" && !gap && Boolean(previous?.mark));
    previous = {
      ...token,
      mark: direct
        ? [...token.raw].some((mark) => !periods.has(mark))
          ? "strong"
          : "weak"
        : promoted
          ? "weak"
          : null,
      promoted,
      abbreviation:
        direct &&
        token.raw === "." &&
        followsAbbreviation(text, token.start, start.offset),
    };
    gap = undefined;
  }
}

function continuationPrefix(text, paragraph, lineStarts) {
  const { start } = paragraph.position;
  return text
    .slice(lineStarts[start.line - 1], start.offset)
    .replace(/[^> \t]/gu, " ");
}

/** Layout-owned line prefixes belong to the same Markdown paragraph. A list
 * or quote marker on its first line becomes the proper continuation prefix.
 */
export function formatSentences(
  text,
  tree,
  { endOfLine = "lf", maximumBytes = null, detectionOnly = false } = {},
) {
  const starts = sourceLines(text);
  const eol =
    endOfLine === "crlf" || (endOfLine === "preserve" && text.includes("\r\n"))
      ? "\r\n"
      : "\n";
  const pieces = [];
  let bytes = 0;
  function append(piece) {
    bytes += Buffer.byteLength(piece);
    if (exceeds(bytes, maximumBytes))
      fail(
        "NATIVE_FAILURE",
        "Sentence output exceeds the selected size limit.",
      );
    pieces.push(piece);
  }
  let position = 0;
  for (const { node, quotes } of paragraphs(tree)) {
    const prefix = continuationPrefix(text, node, starts);
    scanParagraph(text, node, quotes, (kind, gap) => {
      if (kind !== "join" && kind !== "split") return;
      if (!detectionOnly) {
        append(text.slice(position, gap.start));
        append(kind === "join" ? " " : eol + prefix);
      }
      position = gap.end;
    });
  }
  if (position === 0) return text;
  if (detectionOnly) return null;
  append(text.slice(position));
  return pieces.join("");
}

/** Emit ordered, budgeted sentence findings; authored long-line findings
 * remain with the independent quality rule.
 */
export function auditSentenceLayout(text, tree, budgets) {
  const collector = diagnosticCollector(budgets);
  let starts;
  const seen = new Set();
  for (const { node, quotes } of paragraphs(tree)) {
    scanParagraph(
      text,
      node,
      quotes,
      (kind, _gap, token) => {
        if (kind !== "fused" && kind !== "wrap") return;
        const line = sourceLine((starts ??= sourceLines(text)), token.start);
        const key = line + ":" + kind;
        if (seen.has(key)) return;
        seen.add(key);
        collector.push({
          source: "sentence",
          rule: kind,
          line,
          column: 1,
          message: "Sentence layout: " + kind + ".",
          severity: "error",
        });
      },
      true,
    );
  }
  return collector.diagnostics.sort(
    (a, b) => a.line - b.line || a.rule.localeCompare(b.rule, "en"),
  );
}
