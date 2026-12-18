// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { parse } from "./analysis.js";
import { canContinueWithHtml } from "./markdown-parser.js";
import { expressionAlternatives } from "./inline-expressions.js";
import { fail } from "./contracts.js";
import { continuingEllipsis, terminalMarks } from "./sentence-policy.js";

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

function fieldBoundary(text, start, end) {
  while (end > start && /[^\S\r\n]/u.test(text[end - 1])) end--;
  return end > start && /[:：]/u.test(text[end - 1]);
}

// Both stages assign ownership over the same editable gap. Explicit quote
// prefixes, hard breaks and sentence stops cannot join dollar operands.
export function expressionGap(text, start, end, quotes = 0) {
  // The printer puts a quote marker on every emitted continuation,
  // including a lazy line. Use that boundary in the source view too.
  if (quotes) return;
  let next = start + (text.startsWith("\r\n", start) ? 2 : 1);
  while (next < end && /[ \t]/u.test(text[next])) next++;
  if (next >= end || /\s/u.test(text[next])) return;
  let left = start;
  while (left > 0 && /[ \t]/u.test(text[left - 1])) left--;
  let first = left;
  while (first > 0 && terminalMarks.test(text[first - 1])) first--;
  if (
    first < left &&
    !continuingEllipsis(text.slice(first, left), text.slice(next, next + 2))
  )
    return;
  return { start: left, end: next };
}

// Discover each interval between consecutive eligible dollar signs once.
// Two intervals may propose the same sign. Neither receives ownership yet.
function* dollarProposals(text, start, end, softGap, ownership) {
  if (!text.slice(start, end).includes("$")) return;
  let left = -1,
    labelStart = false,
    amountField = false,
    fieldContinuation = -1,
    scopeStart = start,
    prefix = "",
    pending,
    joins;
  for (let i = start; i < end; i++) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      const gap = softGap?.(text, i, end);
      fieldContinuation = gap && fieldBoundary(text, start, i) ? gap.end : -1;
      if (!gap) {
        left = -1;
        scopeStart = i + 1;
      } else {
        if (left >= 0) (joins ??= []).push(gap);
        i = gap.end - 1;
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
    // Include the full first digit even after a sign and a decimal
    // separator, without crossing this text node.
    const before = text.slice(Math.max(start, i - 2), i);
    const gap =
      /[\r\n]/u.test(text[i + 1] ?? "") && softGap?.(text, i + 1, end);
    const after = gap
      ? " " + text.slice(gap.end, Math.min(end, gap.end + 31))
      : text.slice(i + 1, Math.min(end, i + 33));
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
      const { isolated, competing, amounts, amountLead } =
        expressionAlternatives(
          body,
          after,
          opens,
          labelStart || currencyLabel,
          amountField,
          { raw, prefix, start: left, end: i + 1, islands: Boolean(ownership) },
        );
      if (pending && (pending.isolated || pending.competing)) yield pending;
      if (amounts) ownership?.amounts.push(...amounts);
      pending = {
        start: left,
        end: i + 1,
        joins,
        isolated,
        competing,
        amountLead,
      };
    }
    labelStart = currencyLabel;
    left = opens ? i : -1;
    if (opens) prefix = text.slice(Math.max(scopeStart, i - 96), i);
    amountField = fieldContinuation === i || fieldBoundary(text, start, i);
    joins = undefined;
  }
  if (pending && (pending.isolated || pending.competing)) yield pending;
}

const leave = (proposal) =>
  proposal.isolated ??
  (Object.hasOwn(proposal, "isolated") ? undefined : proposal);
function withPosition(proposal, evidence) {
  return {
    start: proposal.start,
    end: proposal.end,
    joins: proposal.joins,
    ...evidence,
  };
}

export function* expressionCandidates(text, start, end, softGap) {
  for (const proposal of dollarProposals(text, start, end, softGap)) {
    const candidate = leave(proposal);
    if (candidate && !candidate.hold) yield withPosition(proposal, candidate);
  }
}

// A candidate faces the competing rank only when the independently chosen
// suffix actually uses its credible right neighbor. Keep the two best suffix
// scores and reconstruct in source order without copying any prefixes.
function* selectChain(chain, ownership) {
  const keep = new Uint8Array(chain.length);
  const usesCompetition = new Uint8Array(chain.length);
  let suffix = [0, 0, 0, 0],
    nonadjacent = suffix,
    nextCredible = false,
    nextComplete = false;
  const hold = (proposal) => Boolean(proposal && leave(proposal)?.hold);
  for (let i = chain.length - 1; i >= 0; i--) {
    const proposal = chain[i];
    const competitive = nextCredible && Object.hasOwn(proposal, "competing");
    const candidate =
      proposal.amountLead && nextComplete
        ? undefined
        : competitive
          ? proposal.competing
          : leave(proposal);
    const credible = Boolean(candidate?.credible);
    const after = suffix;
    if (
      candidate &&
      !candidate.hold &&
      (credible || (!hold(chain[i - 1]) && !hold(chain[i + 1])))
    ) {
      const proposed = [
        nonadjacent[0] + Number(candidate.strong),
        nonadjacent[1] + Number(credible),
        nonadjacent[2] + Number(candidate.independent === true),
        nonadjacent[3] + 1,
      ];
      const firstDifference = proposed.findIndex(
        (value, j) => value !== suffix[j],
      );
      if (
        firstDifference < 0 ||
        proposed[firstDifference] > suffix[firstDifference]
      ) {
        keep[i] = 1;
        usesCompetition[i] = Number(competitive);
        suffix = proposed;
      }
    }
    nonadjacent = after;
    nextCredible = Boolean(keep[i] && credible);
    nextComplete = nextCredible && candidate.complete === true;
  }
  for (let i = 0; i + 1 < chain.length; i++) if (keep[i]) keep[++i] = 0;
  for (let i = 0; i < chain.length; i++) {
    const proposal = chain[i];
    if (keep[i]) {
      const evidence = usesCompetition[i]
        ? proposal.competing
        : leave(proposal);
      // The public test seam also accepts already ranked plain candidates.
      yield Object.hasOwn(proposal, "isolated")
        ? withPosition(proposal, evidence)
        : proposal;
    } else {
      const next = chain[i + 1];
      if (
        keep[i + 1] &&
        next &&
        (usesCompetition[i + 1] ? next.competing : leave(next))?.complete &&
        proposal.amountLead
      )
        ownership?.amounts.push(proposal.amountLead);
      const gap = leave(proposal)?.hold;
      if (gap && !keep[i - 1] && !keep[i + 1])
        yield { start: gap.start, end: gap.end, authoredGap: true };
    }
  }
}

export function* disjointExpressions(candidates, ownership) {
  const chain = [];
  for (const candidate of candidates) {
    if (chain.length && chain.at(-1).end !== candidate.start + 1) {
      yield* selectChain(chain, ownership);
      chain.length = 0;
    }
    chain.push(candidate);
  }
  if (chain.length) yield* selectChain(chain, ownership);
}

/** Formula ranges and authored whitespace holds from the same source scope. */
export function dollarLayout(text, start, end, softGap, ownership) {
  return disjointExpressions(
    dollarProposals(text, start, end, softGap, ownership),
    ownership,
  );
}

export function* inlineExpressions(
  text,
  start = 0,
  end = text.length,
  softGap,
) {
  for (const range of dollarLayout(text, start, end, softGap)) {
    if (!range.authoredGap) yield range;
  }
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
