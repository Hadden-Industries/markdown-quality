// SPDX-License-Identifier: AGPL-3.0-only
import { createHeadingAnchorAllocator } from "./heading-slug.js";
import { lintDefaults } from "./preset.js";

const lineReference = /^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/u;
const customHeadingId = /\{#([^}\s]+)\}\s*$/u;
const directive =
  /^\s*(?:eslint|eslint-enable|eslint-disable(?:-line|-next-line)?)(?=\s|$)/u;

function options(name) {
  const setting = lintDefaults[`markdown/${name}`];
  return Array.isArray(setting) ? setting[1] : undefined;
}

/** Recognize authored tag and comment spans without repairing fragment markup. */
function htmlTokens(text, lexical = false) {
  // The configurable no-html rule also reports tag-like source spellings.
  // Never let one of those spellings consume a real element's attributes.
  const open = lexical
    ? /<!--|<(\/?)([a-z0-9]+(?:-[a-z0-9]+)*)/giu
    : /<!--|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/gu;
  const delimiter = /[>"']/gu;
  const lastClose = text.lastIndexOf(">");
  const tokens = [];
  let canCloseComment = true;
  for (let match; (match = open.exec(text));) {
    const start = match.index;
    const headEnd = open.lastIndex;
    if (match[0] === "<!--") {
      if (!canCloseComment) continue;
      const close = text.indexOf("-->", headEnd);
      if (close === -1) {
        canCloseComment = false;
        continue;
      }
      open.lastIndex = close + 3;
      tokens.push({
        start,
        end: open.lastIndex,
        comment: text.slice(headEnd, close),
      });
      continue;
    }
    const next = text[headEnd];
    if (
      headEnd > lastClose ||
      !(/[\s>]/u.test(next) || text.startsWith("/>", headEnd))
    )
      continue;
    delimiter.lastIndex = headEnd;
    let tail;
    for (let marker; (marker = delimiter.exec(text));) {
      if (marker[0] === ">") {
        tail = marker.index;
        break;
      }
      const quoteEnd = text.indexOf(marker[0], delimiter.lastIndex);
      if (quoteEnd === -1 || quoteEnd > lastClose) {
        open.lastIndex = marker.index + 1;
        break;
      }
      delimiter.lastIndex = quoteEnd + 1;
    }
    if (tail === undefined) continue;
    open.lastIndex = tail + 1;
    tokens.push({
      start,
      end: open.lastIndex,
      name: match[2].toLowerCase(),
      closing: match[1] === "/",
      // The attribute lexer consumes an adjacent slash only in an unquoted value.
      attributes: text.slice(headEnd, tail),
    });
  }
  return tokens;
}

function attributes(raw) {
  const result = [];
  for (const match of raw.matchAll(
    /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gu,
  )) {
    const [, name, doubleQuoted, singleQuoted, unquoted] = match;
    result.push({
      name: name.toLowerCase(),
      boundary: raw[match.index - 1],
      value: doubleQuoted ?? singleQuoted ?? unquoted ?? "",
      quoted: doubleQuoted !== undefined || singleQuoted !== undefined,
    });
  }
  return result;
}

/** Locate pairs in lexical order, skipping nested opens inside a matched pair. */
function* htmlHeadings(tokens, h1Only = false) {
  const nextClosing = Array(7);
  const pairs = new Map();
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index];
    const depth = /^h([1-6])/u.exec(token.name)?.[1];
    if (depth === undefined || (h1Only && depth !== "1")) continue;
    if (token.closing) {
      if (token.name.length === 2 && token.attributes.trim() === "")
        nextClosing[depth] = index;
    } else if (nextClosing[depth] !== undefined)
      pairs.set(index, nextClosing[depth]);
  }
  let end = -1;
  for (let start = 0; start < tokens.length; start++) {
    if (start > end && pairs.has(start)) {
      end = pairs.get(start);
      yield [start, end];
    }
  }
}

/** The selectable rules see comments as whitespace before any tag boundaries
 * are identified. Keep every authored UTF-16 column, including astral pairs. */
function maskComments(source) {
  if (!source.includes("<!--")) return source;
  const masked = [];
  let from = 0;
  while (from < source.length) {
    const open = source.indexOf("<!--", from);
    if (open < 0) break;
    const close = source.indexOf("-->", open + 4);
    if (close < 0) break;
    masked.push(
      source.slice(from, open),
      source.slice(open, close + 3).replace(/[^\r\n]/g, " "),
    );
    from = close + 3;
  }
  masked.push(source.slice(from));
  return masked.join("");
}

function htmlHeadingText(body) {
  let offset = 0;
  const parts = [];
  for (const token of htmlTokens(body, true)) {
    parts.push(body.slice(offset, token.start));
    offset = token.end;
  }
  parts.push(body.slice(offset));
  return parts.join("");
}

/** Inspect one heading's parsed children in source order. */
function headingDetails(node, fingerprint, textContent) {
  const pending = [...node.children].reverse();
  const parts = [];
  const signature = [];
  while (pending.length) {
    const child = pending.pop();
    if (fingerprint) signature.push([child.type, child.value || null]);
    if (textContent && child.type !== "html" && child.value)
      parts.push(child.value);
    for (let index = (child.children?.length ?? 0) - 1; index >= 0; index--)
      pending.push(child.children[index]);
  }
  return {
    signature: fingerprint ? JSON.stringify(signature) : "",
    title: parts.join(""),
  };
}

function emptyDefinition(node) {
  if (node.type === "definition") return !node.url || node.url === "#";
  return node.children.every((child) => {
    if (child.type !== "html") return false;
    let offset = 0;
    for (const token of htmlTokens(child.value)) {
      if (
        token.comment === undefined ||
        child.value.slice(offset, token.start).trim()
      )
        return false;
      offset = token.end;
    }
    return !child.value.slice(offset).trim();
  });
}

function definitionRule(name) {
  const setting = options(name);
  return {
    allowed: new Set(
      setting.allowDefinitions.map((value) => value.toLowerCase()),
    ),
    allowedFootnotes: new Set(
      setting.allowFootnoteDefinitions.map((value) => value.toLowerCase()),
    ),
    footnotes: setting.checkFootnoteDefinitions,
  };
}

const duplicateSetting = definitionRule("no-duplicate-definitions");
const emptySetting = definitionRule("no-empty-definitions");
const unusedSetting = definitionRule("no-unused-definitions");

function checksDefinition(setting, node) {
  return node.type === "definition"
    ? !setting.allowed.has(node.identifier)
    : setting.footnotes && !setting.allowedFootnotes.has(node.identifier);
}

/** Own the document-wide lint indexes for one parsed source snapshot. */
export function createBlockRules({ text, config, emit }) {
  const enabled = (name) => {
    const id = `markdown/${name}`;
    const rule = lintDefaults[id];
    const fallback = Array.isArray(rule) ? rule[0] : rule;
    return (config.lint[id] ?? fallback ?? "off") !== "off";
  };
  const report = (name, node) => emit(name, node.position.start.offset);
  const duplicateHeadings = enabled("no-duplicate-headings");
  const missingFragments = enabled("no-missing-link-fragments");
  const multipleH1 = enabled("no-multiple-h1");
  const duplicateDefinitions = enabled("no-duplicate-definitions");
  const unusedDefinitions = enabled("no-unused-definitions");
  const emptyDefinitions = enabled("no-empty-definitions");
  const noHtml = enabled("no-html");
  const altText = enabled("require-alt-text");
  const allowedLanguages = new Set(options("fenced-code-language").required);
  const used = [new Set(), new Set()];
  const definitions = [];
  const definitionNames = [new Set(), new Set()];
  const headings = new Set();
  const fragmentIds = new Set(["top"]);
  const allocateHeadingAnchor = createHeadingAnchorAllocator();
  const localFragments = [];
  // The preset's frontmatterTitle pattern never matches, so metadata doesn't
  // count as a heading for either heading-level check.
  let lastDepth = 0;
  let h1 = 0;

  function recordH1(location) {
    if (++h1 > 1) emit("no-multiple-h1", location);
  }

  function visitHtml(node) {
    const start = node.position.start.offset;
    const masked = maskComments(node.value);
    if (masked !== node.value)
      for (const item of htmlTokens(node.value)) {
        if (item.comment !== undefined && directive.test(item.comment))
          emit("parse", start + item.start);
      }
    const cooked = htmlTokens(masked);
    for (const item of cooked) {
      if (missingFragments && item.name && !item.closing) {
        // The selectable Markdown rule recognizes legacy id/name spellings
        // case-insensitively. The package's local-link rule keeps its own policy.
        const attrs = attributes(item.attributes);
        for (let index = attrs.length - 1; index >= 0; index--) {
          const { name, value } = attrs[index];
          if (name !== "id" && name !== "name") continue;
          const id = value.match(/^[^\s"'>]+/u)?.[0];
          if (!id) continue;
          fragmentIds.add(id.toLowerCase());
          break;
        }
      }
    }
    if (multipleH1)
      for (const [first] of htmlHeadings(cooked, true))
        recordH1(start + cooked[first].start);
    if (missingFragments)
      for (const [first, last] of htmlHeadings(cooked))
        fragmentIds.add(
          allocateHeadingAnchor(
            htmlHeadingText(
              masked.slice(cooked[first].end, cooked[last].start),
            ),
          ),
        );

    if (!noHtml && !altText) return;
    const raw = maskComments(text.slice(start, node.position.end.offset));
    if (noHtml)
      for (const token of htmlTokens(raw, true))
        if (token.name && !token.closing) emit("no-html", start + token.start);
    if (!altText) return;
    for (const token of raw === masked ? cooked : htmlTokens(raw)) {
      if (token.closing || token.name !== "img") continue;
      // The image rule treats the final slash as self-closing syntax.
      const attrs = attributes(token.attributes.replace(/\/$/u, ""));
      if (
        attrs.some(
          ({ name, value, boundary }) =>
            name === "aria-hidden" &&
            /[\s'"]/u.test(boundary ?? "") &&
            value.toLowerCase() === "true",
        )
      )
        continue;
      const alt = attrs.find(({ name }) => name === "alt");
      if (!alt || (alt.quoted && alt.value && !alt.value.trim()))
        emit("require-alt-text", start + token.start);
    }
  }

  return {
    visit(node) {
      const { type } = node;
      if (
        missingFragments &&
        (type === "definition" || type === "link") &&
        node.url.startsWith("#") &&
        node.url.length > 1
      )
        localFragments.push(node);
      switch (type) {
        case "code": {
          const first = text[node.position.start.offset];
          if (first === "`" || first === "~") {
            if (
              !node.lang ||
              (allowedLanguages.size && !allowedLanguages.has(node.lang))
            )
              report("fenced-code-language", node);
            if (node.lang && !node.meta) report("fenced-code-meta", node);
          }
          break;
        }
        case "heading": {
          if (lastDepth && node.depth > lastDepth + 1)
            report("heading-increment", node);
          lastDepth = node.depth;
          if (multipleH1 && node.depth === 1)
            recordH1(node.position.start.offset);
          if (duplicateHeadings || missingFragments) {
            const { signature, title } = headingDetails(
              node,
              duplicateHeadings,
              missingFragments,
            );
            if (duplicateHeadings) {
              if (headings.has(signature))
                report("no-duplicate-headings", node);
              headings.add(signature);
            }
            if (missingFragments)
              fragmentIds.add(
                allocateHeadingAnchor(
                  customHeadingId.exec(title)?.[1] ?? title,
                ),
              );
          }
          break;
        }
        case "html":
          visitHtml(node);
          break;
        case "definition":
        case "footnoteDefinition": {
          if (
            emptyDefinitions &&
            checksDefinition(emptySetting, node) &&
            emptyDefinition(node)
          )
            report("no-empty-definitions", node);
          if (
            duplicateDefinitions &&
            checksDefinition(duplicateSetting, node)
          ) {
            const names =
              definitionNames[Number(type === "footnoteDefinition")];
            if (names.has(node.identifier))
              report("no-duplicate-definitions", node);
            names.add(node.identifier);
          }
          if (unusedDefinitions && checksDefinition(unusedSetting, node))
            definitions.push(node);
          break;
        }
        case "link":
          if (!node.url || node.url === "#") report("no-empty-links", node);
          break;
        case "image":
          if (!node.url || node.url === "#") report("no-empty-images", node);
          if (!node.alt.trim()) report("require-alt-text", node);
          break;
        case "imageReference":
          if (!node.alt.trim()) report("require-alt-text", node);
          if (unusedDefinitions) used[0].add(node.identifier);
          break;
        case "linkReference":
          if (unusedDefinitions) used[0].add(node.identifier);
          break;
        case "footnoteReference":
          if (unusedDefinitions) used[1].add(node.identifier);
          break;
        case "table": {
          if (!enabled("table-column-count")) break;
          const count = node.children[0]?.children.length;
          for (const row of node.children.slice(1)) {
            const surplus = row.children[count];
            if (surplus) report("table-column-count", surplus);
            else if (
              options("table-column-count").checkMissingCells &&
              row.children.length < count
            ) {
              const end =
                row.children.at(-1)?.position.end ?? row.position.start;
              emit("table-column-count", {
                line: end.line,
                column: Math.max(1, end.column - 1),
              });
            }
          }
          break;
        }
      }
    },
    finish() {
      for (const node of definitions)
        if (
          !used[Number(node.type === "footnoteDefinition")].has(node.identifier)
        )
          report("no-unused-definitions", node);
      for (const node of localFragments) {
        let fragment = node.url.slice(1);
        try {
          fragment = decodeURIComponent(fragment);
        } catch {
          // This selectable compatibility rule tests malformed escapes literally.
        }
        if (
          !lineReference.test(fragment) &&
          !fragmentIds.has(fragment.toLowerCase())
        )
          report("no-missing-link-fragments", node);
      }
    },
  };
}
