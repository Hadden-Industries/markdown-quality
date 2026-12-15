// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { parse } from "./analysis.js";
import { canContinueWithHtml } from "./markdown-parser.js";
import { fail } from "./contracts.js";

/** Keep a standalone dollar-delimited display literal outside line layout.
 * This only recognizes its source boundary. No math renderer is involved.
 */
export function displayLiteral(source, node) {
  if (node.type !== "paragraph") return false;
  const { start, end } = node.position;
  if (!source.startsWith("$$", start.offset)) return false;
  const raw = source.slice(start.offset, end.offset).replace(/[ \t]+$/u, "");
  if (raw.length < 4 || !raw.endsWith("$$")) return false;
  return !raw.slice(2, -2).includes("$$");
}

export function isLineBreak(value) {
  return /^<br(?=[ \t\r\n/>])/iu.test(value);
}

// Prices have the same opening syntax as numeric expressions. Require
// an operator with a right operand attached to the leading number, or
// a TeX command. A leading decimal point does not change this rule.
function expressionKind(body) {
  const number =
    /^(?:\p{Nd}+(?:[.,]\p{Nd}+)?|[.,]\p{Nd}+)[\p{L}\p{M}]*[ \t\r\n]*/u.exec(
      body,
    );
  if (!number) return "symbolic";
  const rest = body.slice(number[0].length);
  // A factorial followed by a mathematical continuation belongs to
  // its operand. A rate followed by prose has no such confirmation.
  let tail = rest;
  // Coefficients in a sum are mathematical. A slash can also
  // introduce a unit after a suffixed price.
  const coefficient = /\p{L}/u.test(number[0]);
  while (!coefficient || tail.startsWith("/")) {
    const rate = /^[+−/-]\s*\p{L}{2,}(?:[ \t]+\p{L}+)*([.!?])\s+/u.exec(tail);
    if (!rate) break;
    tail = tail.slice(rate[0].length);
    if (rate[1] !== "!" || !mathContinuation(tail)) return "rate";
  }
  if (/^\\[a-zA-Z]/u.test(rest)) return "numeric";
  const op = /^[\p{Sm}^_*/-][ \t\r\n]*(?:[+−-][ \t\r\n]*)?/u.exec(rest);
  if (!op) return;
  // A symbol or group is a legitimate operand. A sentence stop
  // immediately after a price suffix cannot supply one.
  // Empty TeX groups can separate the operator from its operand.
  // They do not themselves count as a value.
  const right = rest
    .slice(op[0].length)
    .replace(/^(?:\{[ \t\r\n]*\}[ \t\r\n]*)+/u, "");
  // A column separator introducing a named field is prose. A bar
  // inside the right operand of another operator remains mathematical.
  if (op[0][0] === "|") {
    const field = /^\p{L}[\p{L}\p{M}\p{N} \t_-]*[:：]/u.exec(right);
    if (field && !definitionValue(right.slice(field[0].length))) return;
  }
  if (operandStart(right)) return "numeric";
}

// Check the local operands of a continuation. A prose fragment
// separated by a sentence stop cannot establish the next operand.
function mathContinuation(right) {
  if (/^(?:\\[a-zA-Z]|\p{Ps})/u.test(right)) return true;
  const op = /^[\p{Sm}^_*/-]\s*(?:[+−-]\s*)?/u.exec(right);
  return Boolean(op && operandStart(right.slice(op[0].length)));
}

function operandStart(right) {
  return /^(?:[\p{L}\p{N}\p{Sm}]|\p{Ps}\s*(?!\p{Pe})\S|\\\S|[.,]\p{Nd})/u.test(
    right,
  );
}

// A sign on a price is not a defining relation. Once established,
// a relation may have a number, variable or symbol on the right.
function definitionValue(value) {
  const right = value.trimStart();
  if (/^\\[a-zA-Z]/u.test(right)) return true;
  if (/^[+−±<>-]/u.test(right)) return false;
  const relation = /^\p{Sm}+/u.exec(right);
  return Boolean(
    relation && operandStart(right.slice(relation[0].length).trimStart()),
  );
}

function operandEvidence(body, kind) {
  if (kind !== "symbolic") return kind === "numeric";
  const word = /^\p{L}[\p{L}\p{N}\p{M}]*/u.exec(body);
  if (!word) {
    // A leading stop is weak only if it is followed by prose. The
    // expression can begin with unary punctuation or an interval.
    if (/^[\p{Pe}\p{Pf}]|^[\p{Sm}%]*[.!?,;:]\s/u.test(body))
      return (
        intervalBody(body) ||
        /^[!¬]\s*\p{L}[\p{L}\p{M}\p{N}]*\s*(?:\p{Sm}|$)/u.test(body)
      );
    return true;
  }
  const next = body.slice(word[0].length).trimStart();
  // A unit ratio before a sentence stop can begin on the closing
  // sign of the preceding literal. It supplies no independent evidence
  // when the candidate ends with a separate currency amount.
  if (
    /^\/[\p{L}\p{M}]+[\p{Pe}|]*[.!?]\s/u.test(next) &&
    /\s\p{Nd}+(?:[.,]\p{Nd}+)?$/u.test(body)
  )
    return false;
  return !next || mathContinuation(next.replace(/^[!′']+\s*/u, ""));
}

// Recognize the complete leading and trailing brackets and two
// endpoints before overriding a bracketed currency sign.
function intervalBody(body) {
  if (!body.startsWith("]") || !["[", "]"].includes(body.at(-1))) return false;
  const contents = body.slice(1, -1);
  const separator = contents.includes(";") ? ";" : ",";
  const endpoints = contents.split(separator);
  return (
    endpoints.length === 2 &&
    endpoints.every((endpoint) => {
      const term = endpoint.trim();
      return /^(?:[+−-]?\s*(?:\p{Nd}+(?:[.,]\p{Nd}+)?|[.,]\p{Nd}+|∞|\p{L}[\p{L}\p{M}\p{Nd}]*|\\[a-zA-Z]+))$/u.test(
        term,
      );
    })
  );
}

// Consume each unescaped bar once, never reusing a complete pair.
function terminalBarCloses(body) {
  let open = false,
    depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\") {
      i++;
      continue;
    }
    // A group-local infix bar cannot participate in a later top-level pair.
    if (/\p{Ps}/u.test(body[i])) depth++;
    if (/\p{Pe}/u.test(body[i]) && depth) depth--;
    if (depth || body[i] !== "|") continue;
    if (i === body.length - 1) return open;
    if (open) {
      open = false;
      continue;
    }
    // An infix separator between operands does not start an absolute
    // value. Look through padding only to the adjacent symbol.
    let before = i - 1;
    while (before >= 0 && /\s/u.test(body[before])) before--;
    if (
      before < 0 ||
      (before === i - 1 &&
        /[\p{L}\p{N}\p{Pe}]$/u.test(body.slice(Math.max(0, i - 2), i)) &&
        !/\s/u.test(body[i + 1])) ||
      /[\p{Ps}\p{Sm},;:*/-]/u.test(body[before]) ||
      (/\s/u.test(body[i - 1]) && !/\s/u.test(body[i + 1]))
    )
      open = true;
  }
  return false;
}

// Discover each interval between consecutive eligible dollar signs once.
// Two intervals may propose the same sign. Neither receives ownership yet.
function* expressionCandidates(text, start, end, softGap) {
  if (!text.slice(start, end).includes("$")) return;
  let left = -1,
    labelStart = false,
    joins;
  for (let i = start; i < end; i++) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      if (left >= 0) {
        const gap = softGap?.(text, i, end);
        if (!gap) left = -1;
        else {
          (joins ??= []).push(gap);
          i = gap.end - 1;
        }
      }
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < end && text[i + 1] !== "\r" && text[i + 1] !== "\n") i++;
      continue;
    }
    if (ch !== "$") continue;
    if (i + 1 < end && text[i + 1] === "$") {
      while (i + 1 < end && text[i + 1] === "$") i++;
      left = -1;
      continue;
    }
    // Include a complete scalar on either side, within this text node.
    const before = text.slice(Math.max(start, i - 2), i);
    const after = text.slice(i + 1, Math.min(end, i + 4));
    const opens =
      after && !/^\s/u.test(after) && !/[\p{L}\p{N}]$/u.test(before);
    // A field marker is a rendered singleton even when the opening
    // bracket is escaped. A leading interval bracket still has its own
    // operand when a nonempty interval follows the dollar.
    const currencyLabel =
      (before.endsWith("(") && after.startsWith(")")) ||
      (before.endsWith("[") && after.startsWith("]")) ||
      (before.endsWith("{") && after.startsWith("}"));
    if (left >= 0 && !/\s$/u.test(before) && !/^[.,]?\p{Nd}/u.test(after)) {
      const raw = text.slice(left + 1, i);
      // The gap map has already excluded hard breaks and explicit
      // continuations. Classify the spelling that the editor will see.
      const body = joins ? raw.replace(/[ \t\r\n]+/gu, " ") : raw;
      const kind = expressionKind(body);
      if (kind && (!(labelStart || currencyLabel) || intervalBody(body))) {
        // Flank evidence ranks competing pairs only. A complete isolated
        // expression may start with a negation or open interval.
        const credible = operandEvidence(body, kind);
        const pairedBar = body.endsWith("|") && terminalBarCloses(body);
        const operator = /(?:[\p{Ps}\p{Pi}\p{Sm}]|(?:^|\s)["'])$/u.test(before);
        // A following sentence boundary closes the expression even when
        // its final operand is a symbol, as in an unbounded interval.
        const terminal = /^(?:[\p{Pe}\p{Pf}]|[.!?,;:](?:\s|$))/u.test(after);
        const symbolOperand =
          /[\p{Sm}^_*/-][ \t]+\p{Sm}$/u.test(body) && !body.endsWith("|");
        const strong =
          credible &&
          (!opens ||
            terminal ||
            pairedBar ||
            intervalBody(body) ||
            symbolOperand ||
            !operator);
        yield { start: left, end: i + 1, joins, strong, credible };
      }
    }
    labelStart = currencyLabel;
    left = opens ? i : -1;
    joins = undefined;
  }
}

// Adjacent candidates conflict only at their shared dollar. Maximize
// independently supported spans, then all credible spans, then the
// total. A complete expression outranks a possible price conflict.
// Keep the earlier solution on a tie. Never copy a growing prefix.
function* selectChain(chain) {
  const keep = new Uint8Array(chain.length);
  let strong = 0,
    formulas = 0,
    priorFormulas = 0,
    total = 0,
    priorStrong = 0,
    priorTotal = 0;
  for (let i = 0; i < chain.length; i++) {
    const withStrong = priorStrong + Number(chain[i].strong);
    const withTotal = priorTotal + 1;
    const withFormulas = priorFormulas + Number(chain[i].credible);
    priorFormulas = formulas;
    priorStrong = strong;
    priorTotal = total;
    if (
      withStrong > strong ||
      (withStrong === strong &&
        (withFormulas > formulas ||
          (withFormulas === formulas && withTotal > total)))
    ) {
      keep[i] = 1;
      strong = withStrong;
      formulas = withFormulas;
      total = withTotal;
    }
  }
  // Recover the chosen intervals without recursion, then emit them in
  // source order. A retained pair retires its immediate predecessor.
  for (let i = chain.length - 1; i > 0; i--) if (keep[i]) keep[--i] = 0;
  for (let i = 0; i < chain.length; i++) if (keep[i]) yield chain[i];
}

export function* disjointExpressions(candidates) {
  const chain = [];
  for (const candidate of candidates) {
    if (chain.length && chain.at(-1).end !== candidate.start + 1) {
      yield* selectChain(chain);
      chain.length = 0;
    }
    chain.push(candidate);
  }
  if (chain.length) yield* selectChain(chain);
}

export function inlineExpressions(text, start = 0, end = text.length, softGap) {
  return disjointExpressions(expressionCandidates(text, start, end, softGap));
}

// Read the element name of an already parsed inline HTML token.
// Attributes cannot contribute to a citation or a preceding word.
export function phrasingTag(value) {
  if (/^<wbr(?=[ \t\r\n/>])/iu.test(value)) return "word-break";
  if (/^<\/?a(?=[ \t\r\n/>])/iu.test(value))
    return value[1] === "/" ? "anchor-close" : "anchor-open";
  const match =
    /^<(\/?)(?:abbr|b|bdi|bdo|cite|code|data|del|dfn|em|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)(?=[ \t\r\n/>])/iu.exec(
      value,
    );
  return match ? (match[1] ? "close" : "open") : null;
}

// Three grouped digits, a decimal separator and one more digit.
// Keep protected code prefixes and authored text on the same bound.
export const adjacentWordLimit = 5;
export function endsOperand(value) {
  return /[\p{L}\p{M}\p{N}\p{Pc})\]]$/u.test(value);
}

function codeHints(value) {
  let prefix = "";
  let remaining = adjacentWordLimit;
  for (const point of value) {
    prefix += point;
    if (--remaining === 0) break;
  }
  return {
    prefix,
    operand: endsOperand(value),
    word: finalWordCharacter(value),
    host: hostFragment(value, true),
    last: value.trimEnd().at(-1) ?? "",
  };
}

// A fixed-size summary suffices even for a long protected identifier.
// Numeric fragments can join across nodes. Any other continuation turns
// a single initial, pronoun or decimal run into an ordinary word.
export function hostFragment(value, code = false) {
  let kind,
    digits = 0;
  for (let i = value.length; i > 0;) {
    const end = i;
    if (/[\uDC00-\uDFFF]/u.test(value[--i]) && i > 0) i--;
    const point = value.slice(i, end);
    if (!/[\p{L}\p{N}\p{M}\p{Pc}]/u.test(point))
      return {
        kind,
        digits,
        boundary: true,
        ellipsis: value === "...",
        rangeEnd: kind === "number" && value.endsWith("...", i + 1),
        dotted:
          /^[.,．]$/u.test(point) &&
          !(
            (!code || !kind) &&
            value.endsWith("...", i + 1) &&
            !/[\p{N}.]$/u.test(value.slice(Math.max(0, i - 4), i - 2))
          ),
      };
    if (!kind && /^[iI]$/u.test(point)) kind = "pronoun";
    else if (!kind && /^\p{L}$/u.test(point)) kind = "initial";
    else if ((!kind || kind === "number") && /^\p{Nd}$/u.test(point)) {
      kind = "number";
      digits++;
    } else return { kind: "other", boundary: true };
  }
  return { kind, digits, boundary: false };
}

export function finalWordCharacter(value) {
  return /([\p{L}\p{N}])\p{M}*$/u.exec(value)?.[1] ?? "";
}

/** Keep opaque metadata/HTML and whitespace-sensitive code spans out of printers. */
export function protectOpaqueLiterals(
  text,
  memo,
  endOfLine,
  sentencePass = false,
) {
  const tree = memo ? memo.parse(text) : parse(text);
  const records = [];
  let maskedLabel = false;
  const seed = "MQ_OPAQUE_" + createHash("sha256").update(text).digest("hex");
  if (text.includes(seed))
    fail("PRESERVATION", "Literal protection collision.");
  function visit(node, inline = false, inHeading = false) {
    // Recovered GFM links have no independent authored span. They cannot
    // contain source literals and their surrounding block owns the bytes.
    if (!node.position && (node.type === "text" || node.type === "link"))
      return;
    // The sentence scanner treats links as atoms. It needs the authored
    // label both for reference lookup and for visible citation text.
    // Keep HTML and code protected for the independent layout pass.
    const link = node.type === "link" || node.type === "linkReference";
    if (link && sentencePass) return;
    const inlineContext =
      inline || ["paragraph", "heading", "tableCell"].includes(node.type);
    const start = node.position.start.offset,
      end = node.position.end.offset;
    const raw = text.slice(start, end);
    if (
      displayLiteral(text, node) ||
      ["yaml", "toml", "json", "html"].includes(node.type) ||
      // The printer folds code within a Setext heading before emitting ATX.
      // Restoring a raw newline there would terminate the heading early.
      (!inHeading &&
        node.type === "inlineCode" &&
        /[ \t](?:\r\n|\r|\n)/u.test(raw))
    ) {
      const marker = seed + "_" + records.length;
      const replacement =
        node.type === "inlineCode" || node.type === "paragraph"
          ? `\`${marker}\``
          : node.type === "html"
            ? // A comment placeholder can become a block in a loose list and
              // split a continued paragraph. Keep inline HTML inline for printers.
              inline
              ? `<span data-mq="${marker}"></span>`
              : `<!-- ${marker} -->`
            : `${node.type === "toml" ? "+++" : "---"}\n${marker}\n${node.type === "toml" ? "+++" : "---"}`;
      records.push({
        start,
        end,
        marker,
        replacement,
        raw,
        inlineHtml: inline && node.type === "html",
        code: node.type === "inlineCode" ? codeHints(node.value) : undefined,
        html: inline && node.type === "html" ? node.value : undefined,
      });
      return;
    }
    const before = records.length;
    for (const child of node.children ?? [])
      visit(child, inlineContext, inHeading || node.type === "heading");
    if (link && records.length !== before) maskedLabel = true;
  }
  visit(tree);
  // Source-order spans permit one assembly. Rebuilding a megabyte document per
  // inline HTML node made retained real corpora exceed the analysis deadline.
  const protectedPieces = [];
  // Keep the authored kind and comment visibility at the replacement
  // offset. Neither the wrapper's tag nor its marker is visible prose.
  const inlineHtml = new Map();
  const inlineEndings = new Map();
  let displacement = 0;
  let offset = 0;
  for (const record of records) {
    protectedPieces.push(text.slice(offset, record.start), record.replacement);
    const role = record.inlineHtml && phrasingTag(record.html);
    if (record.inlineHtml) {
      const { html } = record;
      inlineHtml.set(record.start + displacement, {
        canBreak: canContinueWithHtml(html),
        ...(role && {
          role,
          end: record.start + displacement + record.replacement.length,
        }),
        comment: html.startsWith("<!--"),
        hasWord: /[\p{L}\p{N}]/u.test(html),
      });
    }
    // A replacement may cover multiple tokens. The bounded prefix and
    // ending describe the original without granting access to edit it.
    if (record.inlineHtml || record.code) {
      const start = record.start + displacement;
      inlineEndings.set(start + record.replacement.length, {
        start,
        ...record.code,
        lineBreak: record.inlineHtml && isLineBreak(record.html),
        role,
        comment: record.inlineHtml && record.html.startsWith("<!--"),
      });
    }
    displacement += record.replacement.length - record.raw.length;
    offset = record.end;
  }
  protectedPieces.push(text.slice(offset));
  return {
    text: protectedPieces.join(""),
    inlineHtml,
    inlineEndings,
    sentenceView: maskedLabel
      ? () => protectOpaqueLiterals(text, memo, endOfLine, true)
      : undefined,
    restore(output) {
      const eol = endOfLine === "crlf" ? "\r\n" : "\n";
      const pieces = [],
        seen = new Set();
      let offset = 0;
      // Scan the collision-checked seed once; require every complete wrapper
      // exactly once, including markers a printer duplicated outside a wrapper.
      for (const match of output.matchAll(new RegExp(seed + "_(\\d+)", "gu"))) {
        const index = Number(match[1]);
        const record = records[index];
        if (!record || seen.has(index) || match[0] !== record.marker)
          fail("PRESERVATION", "Formatting changed opaque literal protection.");
        const needle = record.replacement.replace(/\r\n|\r|\n/gu, eol);
        const start = match.index - needle.indexOf(record.marker);
        const end = start + needle.length;
        if (start < offset || output.slice(start, end) !== needle)
          fail("PRESERVATION", "Formatting changed opaque literal protection.");
        seen.add(index);
        pieces.push(
          output.slice(offset, start),
          record.raw.replace(/\r\n|\r|\n/gu, eol),
        );
        offset = end;
      }
      if (seen.size !== records.length)
        fail("PRESERVATION", "Formatting changed opaque literal protection.");
      pieces.push(output.slice(offset));
      return pieces.join("");
    },
  };
}
