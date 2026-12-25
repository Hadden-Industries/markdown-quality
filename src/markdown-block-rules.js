// SPDX-License-Identifier: AGPL-3.0-only
import { createHeadingAnchorAllocator } from "./heading-slug.js";
import { lintDefaults } from "./preset.js";

const lineReference = /^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/u;
const customHeadingId = /\{#([^}\s]+)\}\s*$/u;
const directive =
  /(?:^|<!--)\s*(?:eslint|eslint-enable|eslint-disable(?:-line|-next-line)?)(?=\s|$)/u;

function options(name) {
  const setting = lintDefaults[`markdown/${name}`];
  return Array.isArray(setting) ? setting[1] : undefined;
}

/** The Markdown rules observe source spellings. A separate fragment
 * reader owns the recovered document, link graph and accessibility facts.
 * Every rule starts with the same width-preserving comment mask.
 */
function maskComments(source, onComment) {
  if (!source.includes("<!--")) return source;
  let masked;
  let from = 0;
  for (;;) {
    const open = source.indexOf("<!--", from);
    if (open < 0) break;
    const close = source.indexOf("-->", open + 4);
    if (close < 0) break;
    onComment?.(open, source.slice(open + 4, close));
    // Allocate once. A replacement per code unit would create a rope of
    // tiny strings and can exhaust a worker on a single large comment.
    masked ??= Buffer.from(source, "utf16le");
    for (let i = open; i < close + 3; i++) {
      if (source[i] === "\r" || source[i] === "\n") continue;
      masked[i * 2] = 32;
      masked[i * 2 + 1] = 0;
    }
    from = close + 3;
  }
  return masked ? masked.toString("utf16le") : source;
}

// Index the first unquoted closing bracket from each suffix. A missing
// quote invalidates only a candidate starting before it. A later image
// still has its own complete start tag. Zero means no completion.
function tagEnds(text) {
  const ends = new Uint32Array(text.length + 1);
  let single = 0,
    double = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === "'") {
      ends[i] = single;
      single = ends[i + 1];
    } else if (ch === '"') {
      ends[i] = double;
      double = ends[i + 1];
    } else ends[i] = ch === ">" ? i + 1 : ends[i + 1];
  }
  return ends;
}

function* tags(text, kind) {
  const opener =
    kind === "image"
      ? /<img/giu
      : kind === "heading"
        ? /<\/?[a-z0-9]+(?:-[a-z0-9]+)*/giu
        : /<[a-z0-9]+(?:-[a-z0-9]+)*/giu;
  let ends;
  for (let match; (match = opener.exec(text));) {
    const start = match.index,
      from = opener.lastIndex;
    const first = text[from];
    let end;
    if (first === ">") end = from + 1;
    else if (first === "/") {
      let next = from + 1;
      if (kind === "heading")
        while (next < text.length && /\s/u.test(text[next])) next++;
      if (text[next] === ">") end = next + 1;
    } else if (first && /\s/u.test(first)) {
      ends ??= tagEnds(text);
      end = ends[from];
    }
    if (!end) continue;
    opener.lastIndex = end;
    yield { start, end, from };
  }
}

function headingText(body) {
  let start = 0;
  const parts = [];
  for (const tag of tags(body, "heading")) {
    parts.push(body.slice(start, tag.start));
    start = tag.end;
  }
  parts.push(body.slice(start));
  return parts.join("");
}

/** Match a heading's first subsequent explicit close at that depth.
 * H1 counts and slug collection are independent for nested markup. */
function* headingSpans(text, onlyH1) {
  // A separate monotone cursor per heading level bounds the scan even
  // for documents composed entirely of unmatched tags.
  const closes = Array(7);
  const endTags = /<\/h([1-6])\s*>/giu;
  let next = 0,
    bracket = -1;
  for (const start of text.matchAll(/<h([1-6])/giu)) {
    const depth = Number(start[1]);
    if (start.index < next || (onlyH1 && depth !== 1)) continue;
    if (bracket < start.index) bracket = text.indexOf(">", start.index + 3);
    if (bracket < 0) break;
    let close = closes[depth];
    if (close === null) continue;
    if (!close || close.index <= bracket) {
      endTags.lastIndex = bracket + 1;
      do {
        close = endTags.exec(text);
      } while (close && Number(close[1]) !== depth);
      closes[depth] = close;
    }
    if (!close) continue;
    yield { start: start.index, from: bracket + 1, to: close.index };
    next = close.index + close[0].length;
  }
}

function collectExplicitIds(text, ids) {
  let from = 0;
  for (;;) {
    const open = text.indexOf("<", from);
    if (open < 0) break;
    const close = text.indexOf(">", open + 1);
    const tag = text.slice(open + 1, close < 0 ? text.length : close);
    // A value can itself start another attribute-like spelling. Advance
    // through separators independently so the last nonempty one wins.
    let id;
    for (const match of tag.matchAll(
      /\s(?=(?:name|id)\s*=\s*['"]?([^"'\s>]+))/giu,
    ))
      if (match.index > 0) id = match[1];
    if (id) ids.add(id.toLowerCase());
    if (close < 0) break;
    from = close + 1;
  }
}

function hasAlternative(attrs) {
  // A final unquoted slash delimits the image tag only for this rule.
  for (const match of attrs.matchAll(/aria-hidden\s*=\s*/giu)) {
    if (!match.index || !/[\s"']/u.test(attrs[match.index - 1])) continue;
    const start = match.index + match[0].length;
    if (/^(?:"true"|'true'|true(?:\s|$))/iu.test(attrs.slice(start, start + 6)))
      return true;
  }
  for (let i = 0; i < attrs.length;) {
    const ch = attrs[i];
    if (ch === "'" || ch === '"') {
      const end = attrs.indexOf(ch, i + 1);
      if (end < 0) return false;
      i = end + 1;
      continue;
    }
    if (!/\s/u.test(ch)) {
      i++;
      continue;
    }
    const previous = attrs[i - 1];
    while (i < attrs.length && /\s/u.test(attrs[i])) i++;
    if (previous === "=" || attrs.slice(i, i + 3).toLowerCase() !== "alt")
      continue;
    i += 3;
    if (i < attrs.length && !/[\s=]/u.test(attrs[i])) continue;
    const quoted = /^\s*=\s*["']([^"']*)["']/u.exec(attrs.slice(i));
    return !quoted?.[1] || !!quoted[1].trim();
  }
  return false;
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
    return !maskComments(child.value).trim();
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
    const masked = maskComments(node.value, (offset, body) => {
      if (directive.test(body)) emit("parse", start + offset);
    });
    if (multipleH1)
      for (const match of headingSpans(masked, true))
        recordH1(start + match.start);
    if (missingFragments) {
      collectExplicitIds(masked, fragmentIds);
      for (const match of headingSpans(masked, false))
        fragmentIds.add(
          allocateHeadingAnchor(
            headingText(masked.slice(match.from, match.to)),
          ),
        );
    }
    if (!noHtml && !altText) return;
    const source = text.slice(start, node.position.end.offset);
    const raw = source === node.value ? masked : maskComments(source);
    if (noHtml)
      for (const tag of tags(raw, "element"))
        emit("no-html", start + tag.start);
    if (altText)
      for (const tag of tags(raw, "image")) {
        const end = raw[tag.end - 2] === "/" ? tag.end - 2 : tag.end - 1;
        if (!hasAlternative(raw.slice(tag.from, end)))
          emit("require-alt-text", start + tag.start);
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
