// SPDX-License-Identifier: AGPL-3.0-only
// Tree construction for static HTML observations in Markdown fragments. Parsed
// elements carry authored locations. Synthetic nodes and closures carry none.
import { decodeReferences } from "./character-references.js";

const words = (value) => new Set(value.split(/\s+/u));
const space = /[\t\n\f\r ]/u;
const onlySpace = /^[\t\n\f\r ]*$/u;
const alpha = /^[A-Za-z]$/u;
const tagDelimiter = /^[\t\n\f\r />]$/u;
const endings = /\r\n?/gu;
const lower = (value) =>
  value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
const normalizeNewlines = (value) => value.replace(endings, "\n");
const replaceNulls = (value) => value.replaceAll("\0", "\ufffd");

const voidTags = words(
  "area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr",
);
const rawTextTags = words("iframe noembed noframes noscript style xmp");
const rcdataTags = words("textarea title");
const headings = /^h[1-6]$/u;
const paragraphBlocks = words(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p section search summary ul",
);
const formattingTags = words(
  "a b big code em font i nobr s small strike strong tt u",
);
const tableGroups = words("tbody tfoot thead");
const cells = words("td th");
const tableContainers = words("table tbody tfoot thead tr");
const tableStarts = words("caption col colgroup tbody td tfoot th thead tr");
const headTags = words(
  "base basefont bgsound link meta noframes script style template title",
);
const impliedEnds = words("dd dt li optgroup option p rb rp rt rtc");
const specialTags = words(
  "address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dialog dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp",
);
const scopeBoundaries = words(
  "applet caption html table td th marquee object template",
);
const foreignBreakout = words(
  "b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var",
);
const mathTextIntegration = words("mi mo mn ms mtext");
const foreignHref = words(
  "xlink:actuate xlink:arcrole xlink:href xlink:role xlink:show xlink:title xlink:type xml:lang xml:space xmlns:xlink",
);

function attributeValue(value) {
  return decodeReferences(replaceNulls(normalizeNewlines(value)), "attribute");
}

/** Read a committed tag. Incomplete tags at EOF produce no element. */
function readTag(text, start, closing, separateTags = false) {
  let end = start + (closing ? 2 : 1);
  const nameStart = end;
  while (end < text.length && !tagDelimiter.test(text[end])) end++;
  const name = lower(replaceNulls(text.slice(nameStart, end)));
  const attrs = new Map();
  while (end < text.length) {
    while (space.test(text[end] ?? "")) end++;
    // In a projection of separate Markdown atoms, an unfinished tag
    // cannot claim the next opener as an unquoted attribute.
    if (separateTags && text[end] === "<") return { kind: "skip", end };
    if (text[end] === ">")
      return {
        kind: closing ? "end" : "start",
        name,
        attrs,
        start,
        end: end + 1,
      };
    if (text[end] === "/") {
      end++;
      if (text[end] === ">")
        return {
          kind: closing ? "end" : "start",
          name,
          attrs,
          start,
          end: end + 1,
          selfClosing: true,
        };
      continue;
    }
    if (end === text.length) break;
    const keyStart = end++;
    while (
      end < text.length &&
      !tagDelimiter.test(text[end]) &&
      text[end] !== "="
    )
      end++;
    const key = lower(replaceNulls(text.slice(keyStart, end)));
    while (space.test(text[end] ?? "")) end++;
    let value = "";
    if (text[end] === "=") {
      end++;
      while (space.test(text[end] ?? "")) end++;
      if (separateTags && text[end] === "<") return { kind: "skip", end };
      const quote = text[end];
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, end + 1);
        if (close === -1) break;
        value = text.slice(end + 1, close);
        end = close + 1;
      } else {
        const valueStart = end;
        while (end < text.length && !space.test(text[end]) && text[end] !== ">")
          end++;
        value = text.slice(valueStart, end);
      }
    }
    if (!attrs.has(key)) attrs.set(key, attributeValue(value));
  }
  return { kind: "skip", end: text.length };
}

function commentEnd(text, start) {
  if (text[start] === ">") return start + 1;
  if (text.startsWith("->", start)) return start + 2;
  const marker = /--(?:!?)>/gu;
  marker.lastIndex = start;
  const close = marker.exec(text);
  return close ? marker.lastIndex : text.length;
}

function bogusCommentEnd(text, start) {
  const end = text.indexOf(">", start);
  return end === -1 ? text.length : end + 1;
}

function markup(text, start, cdata, separateTags = false) {
  const next = text[start + 1] ?? "";
  if (alpha.test(next)) return readTag(text, start, false, separateTags);
  if (next === "/") {
    const after = text[start + 2] ?? "";
    if (alpha.test(after)) return readTag(text, start, true, separateTags);
    if (after) return { kind: "skip", end: bogusCommentEnd(text, start + 2) };
  }
  if (next !== "!" && next !== "?") return undefined;
  if (text.startsWith("<!--", start))
    return { kind: "skip", end: commentEnd(text, start + 4) };
  if (cdata && text.startsWith("<![CDATA[", start)) {
    const close = text.indexOf("]]>", start + 9);
    return {
      kind: "text",
      value: normalizeNewlines(
        text.slice(start + 9, close === -1 ? undefined : close),
      ),
      end: close === -1 ? text.length : close + 3,
    };
  }
  return { kind: "skip", end: bogusCommentEnd(text, start + 2) };
}

/** Read contiguous cooked data up to the next real markup token. */
function readData(text, start, cdata) {
  let at = text.indexOf("<", start);
  while (at !== -1) {
    const after = text[at + 1] ?? "";
    if (
      alpha.test(after) ||
      after === "!" ||
      after === "?" ||
      (after === "/" && at + 2 < text.length)
    ) {
      if (at === start) return markup(text, at, cdata);
      break;
    }
    at = text.indexOf("<", at + 1);
  }
  const end = at === -1 ? text.length : at;
  return {
    kind: "text",
    value: decodeReferences(normalizeNewlines(text.slice(start, end)), "html"),
    end,
  };
}

/** Raw text only ends at the element's own end tag. Script additionally has
 * an escaped layer that can contain a double-escaped literal script tag. */
function rawEnd(text, start, name) {
  if (name === "plaintext") return text.length;
  const markers =
    name === "script"
      ? /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi
      : new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
  markers.lastIndex = start;
  let layer = 0;
  for (let match; (match = markers.exec(text));) {
    const word = lower(match[0]);
    if (word === "<!--") {
      if (layer === 0) layer = 1;
      // The final dashes of the opener can also begin the escape end.
      // Resume at the first dash, still strictly after the opening '<'.
      markers.lastIndex -= 2;
    } else if (word === "-->") layer = 0;
    else if (word === "<script") {
      if (layer === 1) layer = 2;
    } else if (layer === 2) layer = 1;
    else {
      const candidate = readTag(text, match.index, true);
      if (candidate.kind === "end") return match.index;
      return text.length;
    }
  }
  return text.length;
}

// The literal guard needs the authored tag stream, including unmatched
// closers. It never needs a reconstructed tree or formatting-element list.
export function* literalTagStream(text) {
  let cursor = 0;
  const foreign = [];
  while (cursor < text.length) {
    const start = text.indexOf("<", cursor);
    if (start < 0) return;
    if (text.startsWith("<?", start)) {
      const end = text.indexOf("?>", start + 2);
      if (end < 0) return;
      cursor = end + 2;
      continue;
    }
    const token = markup(text, start, true, true);
    cursor = token?.end ?? start + 1;
    if (token?.kind !== "start" && token?.kind !== "end") continue;
    const { name, kind, selfClosing } = token;
    if (name === "svg" || name === "math") {
      if (kind === "start" && !selfClosing) foreign.push(name);
      else if (kind === "end" && foreign.at(-1) === name) foreign.pop();
      continue;
    }
    if (name === "pre" || name === "code") {
      yield token;
      continue;
    }
    if (
      name !== "script" &&
      !rawTextTags.has(name) &&
      !rcdataTags.has(name) &&
      name !== "plaintext"
    )
      continue;
    if (foreign.length && selfClosing) continue;
    yield token;
    if (kind === "start") cursor = rawEnd(text, cursor, name);
  }
}

const bodyModes = new Map([
  ["table", "table"],
  ["caption", "caption"],
  ["colgroup", "column"],
  ["tbody", "group"],
  ["thead", "group"],
  ["tfoot", "group"],
  ["tr", "row"],
  ["td", "cell"],
  ["th", "cell"],
  ["select", "select"],
]);

function namespaceIntegration(node) {
  if (node.ns === "svg")
    return ["foreignobject", "desc", "title"].includes(node.name);
  if (node.ns === "math" && node.name === "annotation-xml")
    return ["text/html", "application/xhtml+xml"].includes(
      lower(node.attrs.get("encoding") ?? ""),
    );
  return false;
}

/** Build the static fragment rooted in a template parsing context. */
export function parseHtmlFragment(text) {
  const root = {
    children: [],
    mode: "template",
    ns: "html",
    name: "",
    index: 0,
  };
  const stack = [root];
  const open = new Map();
  const formatting = [];
  let lastTemplate = root;
  let form;
  let offset = 0;
  let dropLeadingLine = false;
  let rawText;

  const current = () => stack.at(-1);
  const isOpen = (node) => stack[node.index] === node;
  const openNamed = (name) => open.get(name)?.at(-1);
  const special = (node) =>
    node.ns === "html"
      ? specialTags.has(node.name)
      : namespaceIntegration(node) ||
        (node.ns === "math" &&
          (mathTextIntegration.has(node.name) ||
            node.name === "annotation-xml"));

  function indexNode(node, index) {
    node.index = index;
    if (!open.has(node.name)) open.set(node.name, []);
    open.get(node.name).push(node);
    if (node.name === "template" && node.ns === "html") lastTemplate = node;
  }

  function push(node) {
    indexNode(node, stack.length);
    stack.push(node);
  }

  function reindex() {
    open.clear();
    lastTemplate = root;
    for (let index = 1; index < stack.length; index++)
      indexNode(stack[index], index);
  }

  function pop() {
    const node = stack.pop();
    open.get(node.name).pop();
    if (node === lastTemplate) lastTemplate = openNamed("template") ?? root;
    return node;
  }

  function close(node, token) {
    if (!node || !isOpen(node)) return;
    while (stack.length > node.index) pop();
    if (
      node.start !== undefined &&
      token?.kind === "end" &&
      token.name === node.name
    )
      node.closed = true;
  }

  function scoped(names, scope = "general") {
    if (typeof names === "string" && !openNamed(names)) return undefined;
    for (let index = stack.length - 1; index > 0; index--) {
      const node = stack[index];
      if (node.ns === "html") {
        if (
          typeof names === "string" ? node.name === names : names.has(node.name)
        )
          return node;
        if (scope === "table") {
          if (
            node.name === "html" ||
            node.name === "table" ||
            node.name === "template"
          )
            break;
        } else if (
          scopeBoundaries.has(node.name) ||
          (scope === "list" && (node.name === "ol" || node.name === "ul")) ||
          (scope === "button" && node.name === "button")
        )
          break;
      } else if (scope !== "table" && special(node)) break;
    }
    return undefined;
  }

  function clearTo(names) {
    while (
      stack.length > 1 &&
      !(current().ns === "html" && names.has(current().name))
    )
      pop();
  }

  function place(target, foster) {
    if (!foster || target.ns !== "html" || !tableContainers.has(target.name))
      return [target];
    const table = openNamed("table");
    if (!table || lastTemplate.index > table.index) return [lastTemplate];
    if (table.parent) return [table.parent, table];
    return [stack[table.index - 1]];
  }

  function append(node, parent, before) {
    if (node.parent) {
      const siblings = node.parent.children;
      siblings.splice(siblings.indexOf(node), 1);
    }
    node.parent = parent;
    if (before && before === parent.children.at(-1)) {
      // Fostered siblings normally go just before the active, last table.
      parent.children[parent.children.length - 1] = node;
      parent.children.push(before);
    } else if (before)
      parent.children.splice(parent.children.indexOf(before), 0, node);
    else parent.children.push(node);
  }

  function element(token, ns = "html", foster = false) {
    const attrs =
      ns === "html"
        ? token.attrs
        : new Map(
            [...token.attrs].map(([key, value]) => [
              foreignHref.has(key) ? key.slice(key.indexOf(":") + 1) : key,
              value,
            ]),
          );
    const node = {
      name: token.name,
      ns,
      attrs,
      start: token.start,
      closed: false,
      children: [],
      mode:
        ns === "html"
          ? token.name === "template"
            ? "template"
            : (bodyModes.get(token.name) ?? current().mode)
          : current().mode,
    };
    append(node, ...place(current(), foster));
    if (ns === "html" ? !voidTags.has(token.name) : !token.selfClosing)
      push(node);
    return node;
  }

  function implicit(name, foster = false) {
    return element({ name, attrs: new Map() }, "html", foster);
  }

  function clone(node) {
    return {
      name: node.name,
      ns: node.ns,
      attrs: node.attrs,
      start: node.start,
      mode: node.mode,
      closed: false,
      children: [],
    };
  }

  function addText(value, foster) {
    if (!value) return;
    const [parent, before] = place(current(), foster);
    const previous = !before
      ? parent.children.at(-1)
      : before === parent.children.at(-1)
        ? parent.children.at(-2)
        : parent.children[parent.children.indexOf(before) - 1];
    if (previous?.text !== undefined) previous.text += value;
    else append({ text: value }, parent, before);
  }

  function clearFormatting() {
    const marker = formatting.lastIndexOf(null);
    formatting.length = marker === -1 ? 0 : marker;
  }

  function reconstruct(foster) {
    let index = formatting.length - 1;
    if (index < 0 || !formatting[index] || isOpen(formatting[index])) return;
    while (index >= 0 && formatting[index] && !isOpen(formatting[index]))
      index--;
    for (index++; index < formatting.length; index++) {
      const node = clone(formatting[index]);
      node.mode = current().mode;
      append(node, ...place(current(), foster));
      push(node);
      formatting[index] = node;
    }
  }

  function formattingIndex(name) {
    for (let index = formatting.length - 1; index >= 0; index--) {
      const node = formatting[index];
      if (!node) break;
      if (node.name === name) return index;
    }
    return -1;
  }

  function retainFormatting(node) {
    const equivalent = [];
    for (
      let index = formatting.length - 1;
      index >= 0 && formatting[index];
      index--
    ) {
      const other = formatting[index];
      if (
        other.name === node.name &&
        other.attrs.size === node.attrs.size &&
        [...node.attrs].every(([key, value]) => other.attrs.get(key) === value)
      )
        equivalent.push(index);
    }
    if (equivalent.length >= 3) formatting.splice(equivalent.at(-1), 1);
    formatting.push(node);
  }

  function genericEnd(token) {
    if (!openNamed(token.name)) return;
    for (let index = stack.length - 1; index > 0; index--) {
      const node = stack[index];
      if (node.name === token.name && node.ns === "html") {
        close(node, token);
        return;
      }
      if (special(node)) return;
    }
  }

  /** Reconstruct and reparent formatting around misnested block elements. */
  function adopt(token) {
    for (let pass = 0; pass < 8; pass++) {
      const formatIndex = formattingIndex(token.name);
      if (formatIndex < 0) {
        genericEnd(token);
        return;
      }
      const entry = formatting[formatIndex];
      if (!isOpen(entry)) {
        formatting.splice(formatIndex, 1);
        return;
      }
      if (!scoped(entry.name)) return;
      const blockIndex = stack.findIndex(
        (node, index) => index > entry.index && special(node),
      );
      if (blockIndex === -1) {
        close(entry, token);
        formatting.splice(formatIndex, 1);
        return;
      }
      const block = stack[blockIndex];
      const ancestor = stack[entry.index - 1];
      let carried = block;
      let bookmark = formatIndex;
      for (let index = blockIndex - 1; index > entry.index; index--) {
        const prior = stack[index];
        const activeIndex = formatting.indexOf(prior);
        if (activeIndex === -1 || blockIndex - index > 3) {
          if (activeIndex >= 0) {
            formatting.splice(activeIndex, 1);
            if (activeIndex < bookmark) bookmark--;
          }
          stack.splice(index, 1);
        } else {
          const replacement = clone(prior);
          replacement.start = undefined;
          stack[index] = replacement;
          formatting[activeIndex] = replacement;
          if (carried === block) bookmark = activeIndex + 1;
          append(carried, replacement);
          carried = replacement;
        }
      }
      append(carried, ...place(ancestor, true));
      const replacement = clone(entry);
      // The moved copy is synthetic. The authored close belongs to the
      // original formatting element, even though its children were moved.
      replacement.start = undefined;
      if (entry.start !== undefined && token.kind === "end")
        entry.closed = true;
      for (const child of block.children) child.parent = replacement;
      replacement.children = block.children;
      block.children = [];
      append(replacement, block);
      const oldIndex = formatting.indexOf(entry);
      formatting.splice(oldIndex, 1);
      formatting.splice(bookmark - Number(oldIndex < bookmark), 0, replacement);
      stack.splice(entry.index, 1);
      stack.splice(stack.indexOf(block) + 1, 0, replacement);
      reindex();
    }
  }

  function closeP() {
    close(scoped("p", "button"));
  }

  function textElement(token, foster) {
    element(token, "html", foster);
    rawText = token.name;
    if (rawText === "textarea") dropLeadingLine = true;
  }

  function startBody(token, foster) {
    let { name } = token;
    if (
      ["html", "head", "body", "frameset", "frame"].includes(name) ||
      tableStarts.has(name)
    )
      return;
    if (name === "image") {
      name = "img";
      token = { ...token, name };
    }
    if (name === "template") {
      element(token, "html", foster);
      formatting.push(null);
      return;
    }
    if (
      name === "script" ||
      rawTextTags.has(name) ||
      rcdataTags.has(name) ||
      name === "plaintext"
    ) {
      if (name === "xmp" || name === "plaintext") closeP();
      if (name === "xmp" || name === "iframe") reconstruct(foster);
      textElement(token, foster);
      return;
    }
    if (headTags.has(name)) {
      element(token, "html", foster);
      return;
    }
    if (
      paragraphBlocks.has(name) ||
      headings.test(name) ||
      ["pre", "listing", "hr", "table", "form"].includes(name)
    ) {
      if (name === "form" && form && lastTemplate === root) return;
      closeP();
      if (
        headings.test(name) &&
        current().ns === "html" &&
        headings.test(current().name)
      )
        pop();
      const node = element(token, "html", foster);
      if (name === "form" && lastTemplate === root) form = node;
      if (name === "pre" || name === "listing") dropLeadingLine = true;
      return;
    }
    if (name === "li" || name === "dd" || name === "dt") {
      const names = name === "li" ? listItems : descriptionItems;
      if ([...names].some(openNamed))
        for (let index = stack.length - 1; index > 0; index--) {
          const prior = stack[index];
          if (prior.ns === "html" && names.has(prior.name)) {
            close(prior);
            break;
          }
          if (special(prior) && !["address", "div", "p"].includes(prior.name))
            break;
        }
      closeP();
      element(token, "html", foster);
      return;
    }
    if (name === "button") close(scoped("button"));
    if (name === "a" || name === "nobr") {
      if (name === "a" ? formattingIndex("a") !== -1 : scoped("nobr")) {
        const prior = formatting[formattingIndex(name)];
        adopt(token);
        if (prior && formatting.includes(prior))
          formatting.splice(formatting.indexOf(prior), 1);
        if (prior && isOpen(prior)) {
          stack.splice(prior.index, 1);
          reindex();
        }
      }
    }
    if (name === "option" || name === "optgroup") {
      if (current().name === "option" && current().ns === "html") pop();
    }
    if (name === "rb" || name === "rtc" || name === "rt" || name === "rp") {
      if (scoped("ruby"))
        while (
          impliedEnds.has(current().name) &&
          !(current().name === "rtc" && (name === "rt" || name === "rp"))
        )
          pop();
    }
    reconstruct(foster);
    const priorMode = current().mode;
    const node = element(
      token,
      name === "svg" ? "svg" : name === "math" ? "math" : "html",
      foster,
    );
    if (name === "select") node.selectInTable = selectTableModes.has(priorMode);
    if (formattingTags.has(name)) retainFormatting(node);
    if (name === "applet" || name === "marquee" || name === "object")
      formatting.push(null);
  }

  function endTemplate(token) {
    if (lastTemplate !== root) {
      close(lastTemplate, token);
      clearFormatting();
    }
  }

  function endForm(token) {
    const active = scoped("form");
    if (lastTemplate !== root) {
      // Templates close their own in-scope form and its open children. They
      // do not consult or clear the ordinary fragment's form pointer.
      close(active, token);
      return;
    }
    if (form && form === active) {
      while (current().ns === "html" && impliedEnds.has(current().name)) pop();
      stack.splice(form.index, 1);
      form.closed = true;
      reindex();
    }
    form = undefined;
  }

  function endBody(token, foster) {
    const { name } = token;
    if (name === "body" || name === "html") return;
    if (name === "template") endTemplate(token);
    else if (formattingTags.has(name)) adopt(token);
    else if (headings.test(name)) close(scoped(headingTags), token);
    else if (name === "p") {
      close(scoped("p", "button") ?? implicit("p", foster), token);
    } else if (name === "li") close(scoped("li", "list"), token);
    else if (
      name === "dd" ||
      name === "dt" ||
      name === "button" ||
      paragraphBlocks.has(name) ||
      ["pre", "listing"].includes(name)
    )
      close(scoped(name), token);
    else if (name === "form") endForm(token);
    else if (name === "applet" || name === "marquee" || name === "object") {
      const node = scoped(name);
      if (node) {
        close(node, token);
        clearFormatting();
      }
    } else if (name === "br") {
      startBody(
        { ...token, kind: "start", attrs: new Map(), start: undefined },
        foster,
      );
    } else genericEnd(token);
  }

  function body(token, foster = false) {
    if (token.kind === "text") {
      const value = token.value.replaceAll("\0", "");
      if (value) {
        reconstruct(foster);
        addText(value, foster);
      }
    } else if (token.kind === "start") startBody(token, foster);
    else endBody(token, foster);
  }

  function table(token, mode) {
    const start = token.kind === "start";
    const end = token.kind === "end";
    const { name } = token;
    if (name === "template" || (start && ["script", "style"].includes(name))) {
      body(token);
      return false;
    }
    if (mode === "cell" || mode === "caption") {
      const targets = mode === "cell" ? cells : captions;
      if (end && targets.has(name)) {
        const member = scoped(name, "table");
        if (member) {
          close(member, token);
          clearFormatting();
        }
        return false;
      }
      if (
        (start && tableStarts.has(name)) ||
        (end &&
          (name === "table" ||
            (mode === "cell" && (tableGroups.has(name) || name === "tr"))))
      ) {
        if (end && !scoped(name, "table")) return false;
        const member = scoped(targets, "table");
        if (member) {
          close(member);
          clearFormatting();
          return true;
        }
        return false;
      }
      if (!(
        end &&
        [
          "body",
          "html",
          "col",
          "colgroup",
          "caption",
          "td",
          "th",
          "tr",
          "tbody",
          "tfoot",
          "thead",
        ].includes(name)
      ))
        body(token);
      return false;
    }
    if (mode === "column") {
      if (token.kind === "text" && onlySpace.test(token.value))
        addText(token.value, false);
      else if (start && name === "col") element(token);
      else if (end && name === "colgroup")
        close(scoped("colgroup", "table"), token);
      else if (!(end && name === "col") && current().name === "colgroup") {
        pop();
        return true;
      }
      return false;
    }
    if (mode === "row") {
      if (start && cells.has(name)) {
        clearTo(rowContext);
        element(token);
        formatting.push(null);
        return false;
      }
      if (
        (start && (name === "tr" || outerTableStarts.has(name))) ||
        (end && (name === "tr" || name === "table" || tableGroups.has(name)))
      ) {
        if (end && tableGroups.has(name) && !scoped(name, "table"))
          return false;
        const row = scoped("tr", "table");
        if (row) close(row, token);
        return Boolean(row && !(end && name === "tr"));
      }
      if (
        end &&
        ["body", "html", "caption", "col", "colgroup", "td", "th"].includes(
          name,
        )
      )
        return false;
    }
    if (mode === "group") {
      if (start && (name === "tr" || cells.has(name))) {
        clearTo(groupContext);
        if (name === "tr") element(token);
        else implicit("tr");
        return name !== "tr";
      }
      if (
        (start && outerTableStarts.has(name)) ||
        (end && (name === "table" || tableGroups.has(name)))
      ) {
        const group = scoped(
          end && tableGroups.has(name) ? name : tableGroups,
          "table",
        );
        if (group) close(group, token);
        return Boolean(group && !(end && tableGroups.has(name)));
      }
      if (
        end &&
        [
          "body",
          "html",
          "caption",
          "col",
          "colgroup",
          "td",
          "th",
          "tr",
        ].includes(name)
      )
        return false;
    }

    if (token.kind === "text" && tableContainers.has(current().name)) {
      if (onlySpace.test(token.value)) addText(token.value, false);
      else body(token, true);
    } else if (
      start &&
      [
        "caption",
        "colgroup",
        "col",
        "tbody",
        "tfoot",
        "thead",
        "td",
        "th",
        "tr",
      ].includes(name)
    ) {
      clearTo(tableContext);
      if (name === "col" || cells.has(name) || name === "tr") {
        implicit(name === "col" ? "colgroup" : "tbody");
        return true;
      }
      element(token);
      if (name === "caption") formatting.push(null);
    } else if (name === "table") {
      const tableNode = scoped("table", "table");
      if (tableNode) close(tableNode, token);
      return Boolean(tableNode && start);
    } else if (
      start &&
      name === "input" &&
      lower(token.attrs.get("type") ?? "") === "hidden"
    )
      element(token);
    else if (start && name === "form") {
      if (!form && lastTemplate === root) {
        form = element(token);
        pop();
      }
    } else if (!(
      end &&
      [
        "body",
        "html",
        "caption",
        "col",
        "colgroup",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
      ].includes(name)
    ))
      body(token, true);
    return false;
  }

  function select(token) {
    const { name } = token;
    const start = token.kind === "start";
    const target = openNamed("select");
    const tableToken = target?.selectInTable && selectTableTags.has(name);
    if (tableToken && !start && !scoped(name, "table")) return false;
    if (token.kind === "text") addText(token.value.replaceAll("\0", ""), false);
    else if (name === "script" || name === "template") body(token);
    else if (
      name === "option" ||
      name === "optgroup" ||
      (start && name === "hr")
    ) {
      if (
        current().name === "option" &&
        (start || (name === "optgroup" && stack.at(-2)?.name === "optgroup"))
      )
        pop();
      if (
        (name === "optgroup" || name === "hr") &&
        current().name === "optgroup"
      )
        close(current(), token);
      if (start) element(token);
      else if (name === "option" && current().name === name)
        close(current(), token);
    } else if (
      name === "select" ||
      (start && ["input", "keygen", "textarea"].includes(name)) ||
      tableToken
    ) {
      if (target) {
        close(target, token);
        return name !== "select";
      }
    }
    return false;
  }

  function inForeignContent(token) {
    const node = current();
    return (
      node.ns !== "html" &&
      !(
        token.kind !== "end" &&
        (namespaceIntegration(node) ||
          (node.ns === "math" &&
            mathTextIntegration.has(node.name) &&
            !["mglyph", "malignmark"].includes(token.name)) ||
          (node.ns === "math" &&
            node.name === "annotation-xml" &&
            token.name === "svg"))
      )
    );
  }

  function foreign(token) {
    const { name } = token;
    if (token.kind === "text") {
      addText(replaceNulls(token.value), false);
      return true;
    }
    if (
      (token.kind === "start" &&
        (foreignBreakout.has(name) ||
          (name === "font" &&
            ["color", "face", "size"].some((key) => token.attrs.has(key))))) ||
      (token.kind === "end" && (name === "br" || name === "p"))
    ) {
      while (
        current().ns !== "html" &&
        !namespaceIntegration(current()) &&
        !(current().ns === "math" && mathTextIntegration.has(current().name))
      )
        pop();
      return false;
    }
    if (token.kind === "start") element(token, current().ns);
    else {
      for (let index = stack.length - 1; index > 0; index--) {
        const node = stack[index];
        if (node.ns === "html") return false;
        if (node.name === name) {
          close(node, token);
          break;
        }
      }
    }
    return true;
  }

  while (offset < text.length) {
    if (rawText) {
      const name = rawText;
      const end = rawEnd(text, offset, name);
      let value = replaceNulls(normalizeNewlines(text.slice(offset, end)));
      if (rcdataTags.has(name)) value = decodeReferences(value, "html");
      if (dropLeadingLine && value.startsWith("\n")) value = value.slice(1);
      dropLeadingLine = false;
      addText(value, false);
      offset = end;
      rawText = undefined;
      if (offset < text.length) {
        const token = readTag(text, offset, true);
        close(current(), token);
        offset = token.end;
      }
      continue;
    }
    const node = current();
    const token = readData(
      text,
      offset,
      node.ns !== "html" &&
        !namespaceIntegration(node) &&
        !(node.ns === "math" && mathTextIntegration.has(node.name)),
    );
    offset = token.end;
    if (
      dropLeadingLine &&
      token.kind === "text" &&
      token.value.startsWith("\n")
    )
      token.value = token.value.slice(1);
    dropLeadingLine = false;
    if (token.kind === "skip") continue;
    if (inForeignContent(token) && foreign(token)) continue;
    let reprocess = true;
    while (reprocess) {
      reprocess = false;
      const mode = current().mode;
      if (mode === "template") {
        if (
          token.kind === "text" ||
          token.name === "template" ||
          (token.kind === "start" && headTags.has(token.name))
        )
          body(token);
        else if (token.kind === "start") {
          const name = token.name;
          lastTemplate.mode =
            name === "col"
              ? "column"
              : cells.has(name)
                ? "row"
                : name === "tr"
                  ? "group"
                  : outerTableStarts.has(name)
                    ? "table"
                    : "body";
          reprocess = true;
        }
      } else if (mode === "body") body(token);
      else if (mode === "select") reprocess = select(token);
      else reprocess = table(token, mode);
    }
  }
  return root.children;
}

const listItems = words("li");
const descriptionItems = words("dd dt");
const headingTags = words("h1 h2 h3 h4 h5 h6");
const captions = words("caption");
const outerTableStarts = words("caption col colgroup tbody tfoot thead");
const tableContext = words("html table template");
const groupContext = words("html tbody tfoot thead template");
const rowContext = words("html tr template");
const selectTableTags = words("caption table tbody tfoot thead tr td th");
const selectTableModes = words("table caption column group row cell");
