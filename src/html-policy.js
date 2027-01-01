// SPDX-License-Identifier: AGPL-3.0-only
// Static facts from raw HTML in Markdown. Each Markdown HTML node is an independent
// fragment. An anchor's label is assessed only when the anchor closes inside that
// fragment. Nothing is executed, fetched, sanitized or rewritten.
import { parseHtmlFragment } from "./html-fragment.js";

/** GFM tagfilter elements. */
export const disallowedElements = Object.freeze(
  new Set([
    "title",
    "textarea",
    "style",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "script",
    "plaintext",
  ]),
);
/** Attributes whose values are URLs for this finite scheme policy. */
const urlAttributes = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "background",
  "cite",
  "longdesc",
  "data",
  "codebase",
  "xlink:href",
  "srcset",
]);
/** Reviewed placeholder alternatives; matched after trimming, collapsing whitespace
 * and lowercasing. Filename-like labels are not rejected generally.
 */
export const placeholderAlternatives = Object.freeze(
  new Set([
    "image",
    "img",
    "photo",
    "picture",
    "screenshot",
    "alt text",
    "image description",
    "alt",
    "graphic",
    "icon",
    "logo",
  ]),
);

export const normalizedLabel = (value) =>
  value.replace(/\s+/gu, " ").trim().toLowerCase();
export const meaningfulLabel = (value) => {
  const label = normalizedLabel(value);
  return label !== "" && !placeholderAlternatives.has(label);
};

/** URL scheme after the URL parser's ASCII tab/newline removal and C0/space trim. */
function scheme(value) {
  const stripped = value
    .replace(/[\t\n\r]/gu, "")
    .replace(/^[\u0000- ]+|[\u0000- ]+$/gu, "");
  return /^([a-z][a-z0-9+.-]*):/iu.exec(stripped)?.[1].toLowerCase();
}

/** Index text spans and ordinary image descendants in recovered tree order. */
function indexFragment(children) {
  const content = [];
  const nodes = [];
  const pending = children.toReversed().map((node) => ({ node }));
  let length = 0;
  while (pending.length) {
    const { node, exiting } = pending.pop();
    if (exiting) {
      node.endLabel = length;
      // Template children belong to their content fragment. They contribute
      // label text but are not ordinary image descendants of an outer anchor.
      node.containsImage =
        !(node.name === "template" && node.ns === "html") &&
        node.children.some(
          (child) => child.name === "img" || child.containsImage,
        );
    } else if (node.text !== undefined) {
      content.push(node.text);
      length += node.text.length;
    } else {
      nodes.push(node);
      node.startLabel = length;
      const alt = node.name === "img" ? node.attrs.get("alt") : undefined;
      if (alt) {
        content.push(alt);
        length += alt.length;
      }
      pending.push({ node, exiting: true });
      for (let index = node.children.length - 1; index >= 0; index--)
        pending.push({ node: node.children[index] });
    }
  }
  return { nodes, text: content.join("") };
}

function sourcePositions(text) {
  const startOfLine = [0];
  for (const match of text.matchAll(/\r\n|[\r\n]/gu))
    startOfLine.push(match.index + match[0].length);
  return (offset = 0) => {
    let start = 0;
    let end = startOfLine.length;
    while (end - start > 1) {
      const index = Math.floor((start + end) / 2);
      if (startOfLine[index] <= offset) start = index;
      else end = index;
    }
    return { line: start + 1, column: offset - startOfLine[start] + 1 };
  };
}

/** Parse one raw HTML node into bounded static facts with fragment-relative positions. */
export function htmlFacts(value) {
  const facts = {
    ids: [],
    headingTexts: [],
    disallowed: [],
    missingAlt: [],
    unlabeledLinks: [],
    hrefs: [],
  };
  const { nodes, text } = indexFragment(parseHtmlFragment(value));
  const position = sourcePositions(value);
  for (const node of nodes) {
    const { name, attrs: attributes } = node;
    const at = position(node.start);
    if (disallowedElements.has(name))
      facts.disallowed.push({ ...at, construct: `<${name}>` });
    for (const [name, attributeValue] of attributes) {
      if (/^on./iu.test(name))
        facts.disallowed.push({ ...at, construct: `${name} attribute` });
      if (urlAttributes.has(name)) {
        const candidates =
          name === "srcset"
            ? attributeValue
                .split(",")
                .map((part) => part.trim().split(/\s+/u)[0])
            : [attributeValue];
        if (
          candidates.some((url) =>
            ["javascript", "vbscript"].includes(scheme(url)),
          )
        )
          facts.disallowed.push({ ...at, construct: `${name} URL scheme` });
      }
    }
    if (attributes.has("id") && attributes.get("id") !== "")
      facts.ids.push(attributes.get("id"));
    if (name === "a" && attributes.has("name") && attributes.get("name") !== "")
      facts.ids.push(attributes.get("name"));
    if (/^h[1-6]$/u.test(name) && node.closed)
      facts.headingTexts.push(text.slice(node.startLabel, node.endLabel));
    // aria-hidden images are explicitly decorative to assistive technology.
    if (
      name === "img" &&
      !attributes.has("alt") &&
      attributes.get("aria-hidden")?.toLowerCase() !== "true"
    )
      facts.missingAlt.push(at);
    if (name === "a" && attributes.has("href")) {
      facts.hrefs.push({ ...at, href: attributes.get("href") });
      if (
        node.closed &&
        node.containsImage &&
        !meaningfulLabel(text.slice(node.startLabel, node.endLabel)) &&
        !meaningfulLabel(attributes.get("aria-label") ?? "")
      )
        facts.unlabeledLinks.push(at);
    }
  }
  return facts;
}

/** Map a fragment-relative position onto the Markdown node's source position. */
export function htmlPosition(node, at) {
  return at.line === 1
    ? {
        line: node.position.start.line,
        column: node.position.start.column + at.column - 1,
      }
    : { line: node.position.start.line + at.line - 1, column: at.column };
}
