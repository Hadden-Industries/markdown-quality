// SPDX-License-Identifier: AGPL-3.0-only
// List-boundary recheck adapted from OwlAPI at 1cdc5a33b9538cce8ced88f21af18138da7a8923,
// scripts/documentation-quality.mjs, originally from universal-ontology at
// 58a306013d3701f59dfe34341e96fac5a011e3ed. Copyright 2026 Hadden Industries Ltd.
// Original MIT terms retained in LICENSES/MIT-universal-ontology.txt.
import { parse } from "./analysis.js";
import { diagnosticPosition } from "./markdown-inlines.js";
import { digest } from "./contracts.js";
/** Sentence policy does not own lines consisting entirely of literal content. */
function literalOnlyLines(text, syntax, memo) {
  const literal = new Set(),
    prose = new Set();
  function visit(node) {
    if (
      ["code", "inlineCode", "html", "yaml", "toml", "json"].includes(node.type)
    ) {
      for (
        let line = node.position.start.line;
        line <= node.position.end.line;
        line++
      )
        literal.add(line);
      return;
    }
    if (node.type === "text" && node.value.trim()) {
      const range = diagnosticPosition(node);
      if (!range) return;
      if (range.start.line === range.end.line) prose.add(range.start.line);
      else {
        // A text node can start with the newline after a multiline literal.
        // Count only nonempty parts on each physical row, independently
        // of any newline introduced by decoding a character reference.
        const rows = text
          .slice(range.start.offset, range.end.offset)
          .split(/\r\n|\r|\n/u);
        for (let i = 0; i < rows.length; i++)
          if (i === 0 ? rows[i].trim() : /[^>\s]/u.test(rows[i]))
            prose.add(range.start.line + i);
      }
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(memo ? memo.parse(text) : parse(text, syntax));
  return new Set([...literal].filter((line) => !prose.has(line)));
}

/** Retain only literal classification from the completed document-local parse. */
export function captureLiteralExclusions(text, syntax, memo) {
  return {
    sha256: digest(text),
    frontmatter: syntax?.frontmatter ?? "yaml",
    lines: [...literalOnlyLines(text, syntax, memo)],
  };
}

function admittedLiteralLines(text, syntax, snapshot) {
  if (
    snapshot?.sha256 === digest(text) &&
    snapshot.frontmatter === (syntax?.frontmatter ?? "yaml") &&
    Array.isArray(snapshot.lines) &&
    snapshot.lines.every(
      (line) =>
        Number.isSafeInteger(line) && line > 0 && line <= text.length + 1,
    )
  )
    return new Set(snapshot.lines);
  return literalOnlyLines(text, syntax);
}
// Keep the narrow historical list-continuation check independent of formatting.
// Mirrors OwlAPI's narrow container boundary and continuation recheck approach.
function listItem(line = "") {
  let offset = 0,
    quotes = 0;
  while (true) {
    const match = /^[ ]{0,3}> ?/u.exec(line.slice(offset));
    if (!match) break;
    offset += match[0].length;
    quotes++;
  }
  const match = /^( {0,3})(\d{1,9}[.)]|[-+*]) +(\S.*)$/u.exec(
    line.slice(offset),
  );
  if (!match) return undefined;
  return {
    prefix: line.slice(0, offset),
    quotes,
    indent: match[1].length,
    ordered: /^\d/u.test(match[2]),
    contentOffset: line.length - match[3].length,
    prose: match[3],
  };
}
export async function checkProse(engine, text, syntax, budgets) {
  return (
    await checkProseGroup(engine, [text], undefined, undefined, syntax, budgets)
  )[0];
}

/** Recheck complete independent list items in bounded groups, retaining finding order. */
export async function checkProseGroup(
  engine,
  texts,
  observer,
  admittedChecks,
  syntax,
  budgets,
  literalExclusions,
) {
  let checkMilliseconds = 0;
  async function check(inputs) {
    const owners = inputs.map((input) => input.owner);
    const uniqueOwners = [...new Set(owners)];
    observer?.start(uniqueOwners);
    const started = performance.now();
    let sentenceMilliseconds = 0;
    try {
      return await engine.checkGroup(
        inputs.map((input) => input.text),
        observer && {
          start: (indices) =>
            observer.start([...new Set(indices.map((index) => owners[index]))]),
          finish: (indices, elapsed) => {
            sentenceMilliseconds += elapsed;
            observer.finish(
              [...new Set(indices.map((index) => owners[index]))],
              elapsed,
            );
          },
        },
        budgets,
      );
    } finally {
      const elapsed = performance.now() - started;
      checkMilliseconds += elapsed;
      observer?.finish(
        uniqueOwners,
        Math.max(0, elapsed - sentenceMilliseconds),
      );
    }
  }
  const checked = new Array(texts.length);
  const unchecked = [];
  for (const [owner, text] of texts.entries()) {
    const admitted = admittedChecks?.[owner];
    if (admitted) checked[owner] = admitted;
    else unchecked.push({ text, owner });
  }
  if (unchecked.length) {
    const results = await check(unchecked);
    for (const [index, input] of unchecked.entries())
      checked[input.owner] = results[index];
  }
  const keep = checked.map((entry, index) => {
    const literals = entry.diagnostics.length
      ? admittedLiteralLines(texts[index], syntax, literalExclusions?.[index])
      : new Set();
    return entry.diagnostics.map((d) => !literals.has(d.line));
  });
  let pending = [],
    pendingBytes = 0;
  async function flush() {
    if (!pending.length) return;
    const items = pending;
    pending = [];
    pendingBytes = 0;
    const results = await check(items);
    for (const [index, result] of results.entries())
      keep[items[index].owner][items[index].finding] =
        result.diagnostics.length !== 0;
  }
  for (const [owner, text] of texts.entries()) {
    observer?.start([owner]);
    const started = performance.now(),
      previousChecks = checkMilliseconds;
    try {
      const lines = text.split(/\r?\n/u);
      for (const [finding, diagnostic] of checked[
        owner
      ].diagnostics.entries()) {
        if (!keep[owner][finding]) continue;
        const snippet = listRecheckSnippet(lines, diagnostic);
        if (snippet === null) continue;
        const bytes = Buffer.byteLength(snippet);
        if (
          pending.length === recheckGroupCapacity ||
          pendingBytes + bytes > proseRetentionBytes
        )
          await flush();
        pending.push({ text: snippet, owner, finding });
        pendingBytes += bytes;
      }
    } finally {
      // Sentence check groups already charge their participants. Attribute owned snippet
      // extraction separately, including time between successive rechecks.
      observer?.finish(
        [owner],
        Math.max(
          0,
          performance.now() - started - (checkMilliseconds - previousChecks),
        ),
      );
    }
  }
  await flush();
  return checked.map((entry, owner) =>
    entry.diagnostics.filter((_, index) => keep[owner][index]),
  );
}

const recheckGroupCapacity = 32;
// Retained snippets and native invocation inputs have separate byte policies.
const proseRetentionBytes = 4_194_304;
export function listRecheckSnippet(lines, d) {
  const index = d.line - 1,
    item = listItem(lines[index]);
  if (!item) return null;
  const previous = listItem(lines[index - 1]);
  const quotedNumber = d.rule === "fused" && item.quotes > 0 && item.ordered;
  const adjacent =
    d.rule === "wrap" &&
    previous &&
    previous.prefix === item.prefix &&
    previous.indent === item.indent &&
    previous.ordered === item.ordered;
  if (!quotedNumber && !adjacent) return null;
  const prose = [item.prose];
  for (let next = index + 1; next < lines.length; next++) {
    const line = lines[next];
    if (!line.startsWith(item.prefix) || listItem(line)) break;
    const content = line.slice(item.prefix.length),
      indent = item.contentOffset - item.prefix.length;
    if (!content.startsWith(" ".repeat(indent))) break;
    prose.push(content.slice(indent));
  }
  return prose.join("\n") + "\n";
}
