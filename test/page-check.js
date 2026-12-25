// SPDX-License-Identifier: AGPL-3.0-only
// Compare what a reader sees before and after formatting. No Markdown renderer
// takes part: the two in the comparison script disagree about some lists, and
// neither reads formulas. The project's parser supplies the blocks, and parse5
// decides where whitespace counts.
import { isDeepStrictEqual } from "node:util";
import { parseFragment } from "parse5";
import { parse } from "../src/analysis.js";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (text) => text.replace(/[&<>"]/gu, (char) => entities[char]);
const filteredTag =
  /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[\t\n\f\r />]|$))/giu;

// Write the tree as the HTML that GFM defines, with the footnotes at the end.
// A site can keep raw HTML as it is or filter it as GitHub does.
function render(tree, filtered) {
  const notes = [];
  const inside = (node, context) =>
    (node.children ?? []).map((child) => write(child, context)).join("");
  const element = (name, node, context) =>
    `<${name}>${inside(node, context)}</${name}>`;
  function write(node, context) {
    switch (node.type) {
      case "text":
        return escape(node.value);
      case "html": {
        const raw = filtered
          ? node.value.replace(filteredTag, "&lt;")
          : node.value;
        return context === "inline" ? raw : raw + "\n";
      }
      case "inlineCode":
        return `<code>${escape(node.value.replace(/\r\n?|\n/gu, " "))}</code>`;
      case "code":
        return `<pre><code>${escape(node.value)}\n</code></pre>\n`;
      case "break":
        return "<br>\n";
      case "thematicBreak":
        return "<hr>\n";
      case "emphasis":
        return element("em", node, "inline");
      case "strong":
        return element("strong", node, "inline");
      case "delete":
        return element("del", node, "inline");
      case "link":
      case "linkReference":
        return `<a href="${escape(node.url ?? node.identifier)}">${inside(node, "inline")}</a>`;
      case "image":
      case "imageReference":
        return `<img src="${escape(node.url ?? node.identifier)}" alt="${escape((node.alt ?? "").replace(/\s+/gu, " "))}">`;
      case "footnoteReference":
        return `<sup><a href="#${escape(node.identifier)}">1</a></sup>`;
      case "paragraph":
        return context === "tight"
          ? inside(node, "inline") + "\n"
          : element("p", node, "inline") + "\n";
      case "heading":
        return element("h" + node.depth, node, "inline") + "\n";
      case "blockquote":
        return element("blockquote", node, "block") + "\n";
      case "list": {
        const loose = node.spread || node.children.some((item) => item.spread);
        const name = node.ordered ? "ol" : "ul";
        return element(name, node, loose ? "loose" : "tight") + "\n";
      }
      case "listItem": {
        const task = typeof node.checked === "boolean";
        const content = inside(node, context);
        // One separator follows a checkbox, however the source spells it.
        return `<li>${task ? "<input>" + content.replace(/^(<p>)?[ \t\r\n]+/u, "$1") : content}</li>\n`;
      }
      case "table":
        return element("table", node, "block") + "\n";
      case "tableRow":
        return element("tr", node, "block") + "\n";
      case "tableCell":
        return element("td", node, "inline");
      case "footnoteDefinition":
        notes.push(`<li>${inside(node, "block")}</li>\n`);
        return "";
      case "definition":
      case "yaml":
        return "";
      default:
        throw new Error("Unexpected node: " + node.type);
    }
  }
  const body = inside(tree, "block");
  return notes.length ? `${body}<ol>\n${notes.join("")}</ol>\n` : body;
}

const literalElements = new Set([
  "code",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
  "pre",
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
]);

// List the page in document order. Whitespace counts only where HTML keeps it.
function read(html) {
  const page = [];
  function visit(node, literal) {
    if (node.nodeName === "#text")
      page.push(
        literal ? node.value : node.value.replace(/[ \t\r\n\f]+/gu, " "),
      );
    else if (node.nodeName === "#comment") page.push(["comment", node.data]);
    else {
      page.push([node.nodeName, node.attrs]);
      const keeps =
        literal ||
        literalElements.has(node.tagName) ||
        Boolean(
          node.attrs?.some(
            ({ name, value }) =>
              // A CSS escape can spell any name.
              name === "style" && /white-space|\\/iu.test(value),
          ),
        );
      for (const child of (node.content ?? node).childNodes ?? [])
        visit(child, keeps);
      page.push("/" + node.nodeName);
    }
  }
  const { childNodes } = parseFragment(html);
  // The line ending after the last block is not part of the page.
  const last = childNodes.at(-1);
  if (last?.nodeName === "#text" && /^[ \t\r\n\f]+$/u.test(last.value))
    childNodes.pop();
  for (const node of childNodes) visit(node, false);
  return page;
}

/** Does a browser show the same page for both texts, with and without GitHub's
 * tag filter? */
export function showsSamePage(before, after) {
  const trees = [parse(before), parse(after)];
  return [false, true].every((filtered) =>
    isDeepStrictEqual(...trees.map((tree) => read(render(tree, filtered)))),
  );
}

// Code, HTML, images and bare links hold no formula. Front matter is no prose.
const opaque = new Set([
  "code",
  "html",
  "image",
  "imageReference",
  "inlineCode",
  "yaml",
]);
const lineBlocks = new Set(["heading", "paragraph"]);

// Markdown source cannot contain these characters. Each stands for a part of the
// source that matters only by its presence.
const literal = "\0",
  doubleDollar = "\u0001",
  lineEdge = "\u0002",
  blankLine = "\u0003",
  blockStart = "\u0004",
  greaterThan = "\u0005";

// Replace each literal, and mark where the content of a line block starts. A
// list marker or a task box in front of it is not part of the line.
function markSource(text, block) {
  let marked = "",
    from = block.position.start.offset;
  const pending = [block];
  while (pending.length) {
    const { type, position, children } = pending.pop();
    // A link that the parser recovers from plain text has no position.
    if (!position) continue;
    const { start, end } = position;
    if (opaque.has(type) || (type === "link" && text[start.offset] !== "[")) {
      marked += text.slice(from, start.offset) + literal;
      from = end.offset;
      continue;
    }
    if (lineBlocks.has(type)) {
      marked += text.slice(from, start.offset) + blockStart;
      from = start.offset;
    }
    pending.push(...(children ?? []).toReversed());
  }
  return marked + text.slice(from, block.position.end.offset);
}

// Spacing inside a formula has no meaning, with two exceptions. A blank line
// ends the formula, and a display formula has its dollars at the edge of a line.
function compact(marked) {
  return marked
    .replace(/\\[^]|\$+/gu, (run) => (run === "$$" ? doubleDollar : run))
    .replace(/(?:\r\n?|\n)[ \t>]*/gu, "\n")
    .replace(/\n{2,}/gu, `\n${blankLine}\n`)
    .replace(/[\n\u0004][ \t]*(?=\u0001)|(?<=\u0001)[ \t]*\n/gu, lineEdge)
    .replace(/[\s\u0004]+/gu, "");
}

// Dollars that pair up in one block are display formulas.
function displayFormulas(block) {
  const dollars = block.split(doubleDollar).length - 1;
  return dollars % 2
    ? []
    : (block.match(/\u0002?\u0001[^\u0001]*\u0001\u0002?/gu) ?? []);
}

// Markdown can also read the lines of one formula as several blocks. That is
// certain only if the first dollars start a line and no others stand nearby.
function splitDisplayFormulas(document) {
  const onlyPair =
    /^[^\u0001]*(\u0002\u0001[^\u0001]*\u0001\u0002?)[^\u0001]*$/u;
  return document
    .split(blankLine)
    .flatMap((lines) => lines.match(onlyPair)?.[1] ?? []);
}

const opens = /(?<![\p{L}\p{N}])\$(?!\s|$)/uy;
const closes = /(?<!\s)\$(?![.,]?\p{Nd})/uy;
// A site that reads formulas first sees a quote marker inside the formula, which
// breaks it there anyway. At a line start a greater-than sign looks the same.
const quotedLine = /\n[ \t]*>/u;

// The guide says which single dollars pair. Two pairs can share a dollar, and
// then the formatter chooses, so judge only a pair without such a neighbor.
function inlineFormulas(text) {
  const can = (pattern, index) => {
    pattern.lastIndex = index;
    return pattern.test(text);
  };
  const dollars = Array.from(text.matchAll(/\\.|\$+/gsu)).filter(([run]) =>
    run.startsWith("$"),
  );
  const pairs = [];
  for (let i = 1; i < dollars.length; i++) {
    const [open, close] = dollars.slice(i - 1, i + 1);
    pairs.push(
      open[0] === "$" &&
        close[0] === "$" &&
        close.index > open.index + 1 &&
        can(opens, open.index) &&
        can(closes, close.index)
        ? text.slice(open.index, close.index + 1)
        : undefined,
    );
  }
  return pairs.filter(
    (pair, i) =>
      pair && !pairs[i - 1] && !pairs[i + 1] && !quotedLine.test(pair),
  );
}

// Within a display formula, only as many quote markers belong to the quotes as
// stand in front of its first dollars. Any further one means greater than, even
// where Markdown reads a quote.
function markOperators(marked) {
  let open = false,
    depth = 0;
  return (
    marked
      // The text of an empty task box starts within a Windows line ending.
      .replaceAll(`\r${blockStart}\n`, `\r\n${blockStart}`)
      .split(/\r\n?|\n/u)
      .map((line) => {
        let rest = line;
        for (let i = 0; !open || i < depth; i++) {
          const [marker] = /^[ \t]*>/u.exec(rest) ?? [];
          if (!marker) break;
          rest = rest.slice(marker.length);
        }
        const before = open;
        // So far to the right, the sign can be text as well as a quote marker. More
        // dollars leave no pair that is certain.
        if (open && /^(?: {4}|[ \t]*\t)[ \t>]*>[ \t]*$/u.test(line))
          return doubleDollar.repeat(2);
        const dollars = (rest.match(/\\[^]|\$+/gu) ?? []).filter(
          (run) => run === "$$",
        ).length;
        if (/^[ \t\u0004]*$/u.test(rest)) open = false;
        else if (dollars % 2) open = !open;
        if (open && !before) {
          const front = line.slice(0, line.indexOf("$$"));
          depth = front.split(">").length - 1;
        }
        return before ? rest.replace(/^([ \t]*)>/u, "$1" + greaterThan) : rest;
      })
      .join("\n")
  );
}

// The start of a text is the edge of a line, too.
const wholeDocument = (text) => "\n" + markSource(text, parse(text));

/** List the formulas of a text that its formatted version no longer has. A site
 * can read formulas before Markdown does, so only their spacing may change. */
export function damagedFormulas(before, after) {
  const formulas = [];
  const pending = [parse(before)];
  while (pending.length) {
    const node = pending.pop();
    if (lineBlocks.has(node.type) || node.type === "tableCell") {
      const marked = markSource(before, node);
      formulas.push(...displayFormulas(compact(marked)));
      formulas.push(...inlineFormulas(marked).map(compact));
    } else pending.push(...(node.children ?? []));
  }
  const document = wholeDocument(after);
  const plain = compact(document),
    marked = compact(markOperators(document));
  // A new blank line can change which dollars come first, so look for a formula
  // across several blocks from each line with double dollars, too.
  const lines = document.split("\n");
  const starts = lines.flatMap((line, i) => (line.includes("$$") ? [i] : []));
  const split = splitDisplayFormulas(
    compact(markOperators(wholeDocument(before))),
  ).filter(
    (formula) =>
      !marked.includes(formula) &&
      !starts.some((i) =>
        compact(markOperators("\n" + lines.slice(i).join("\n"))).includes(
          formula,
        ),
      ),
  );
  return Array.from(
    new Set([
      ...formulas.filter((formula) => !plain.includes(formula)),
      ...split,
    ]),
  ).filter((formula) => !formula.includes(literal));
}

// Python-Markdown and its extensions read this as the title of a box or a tab.
// The rows below belong to it if they are indented by four more columns.
const boxTitle =
  /^(?:(?:!!!|\?{3}\+?) ?(?:[\p{L}\p{N}_-]+(?: +[\p{L}\p{N}_-]+)*(?: +".*")?|".*")|={3}[+!]* +".*") *$/u;

function columns(prefix) {
  let count = 0;
  for (const char of prefix) count += char === "\t" ? 4 - (count % 4) : 1;
  return count;
}

// Where does the content of a list item start? The first row of the item tells.
function contentColumn(row, item) {
  const from = item.position.start.column - 1;
  const [, marker, space, content] = /^([-*+]|\d+[.)])([ \t]*)(.*)$/u.exec(
    row.slice(from),
  );
  const start = columns(row.slice(0, from) + marker);
  const width = columns(row.slice(0, from) + marker + space) - start;
  return start + (content && width < 5 ? width : 1);
}

// Find the rows of all paragraphs, headings and tables. Tell what stands in
// front of their text: the markers of the containers in the first row, and only
// quote markers below it. A further row can stand outside every container.
function proseRows(rows, tree) {
  const found = [];
  const pending = [{ node: tree, quotes: 0 }];
  while (pending.length) {
    const { node, quotes, outer, above, below } = pending.pop();
    const { type, position, children = [] } = node;
    if (lineBlocks.has(type) || type === "table") {
      const marks = new RegExp(`^(?:[ \\t]*>){0,${quotes}}`, "u");
      const from = position.start.line;
      for (let line = from; line <= position.end.line; line++) {
        const row = rows[line - 1];
        const own =
          line === from
            ? row.slice(0, position.start.column - 1)
            : marks.exec(row)[0];
        const indent = /^[ \t]*/u.exec(row.slice(own.length))[0];
        const column = columns(/^[ \t]*/u.exec(row)[0]);
        found.push({
          index: line - 1,
          block: node,
          marks: own + indent,
          // A no-break space at the end is a part of the text.
          text: row.slice((own + indent).length).replace(/[ \t]+$/u, ""),
          outside:
            line > from &&
            outer !== undefined &&
            (outer === ">" ? !/^ {0,3}>/u.test(row) : column < outer),
          // Does the row touch another one, in its block or in the next?
          above: line > from || above,
          below: line < position.end.line || below,
        });
      }
      continue;
    }
    let container = outer;
    if (outer === undefined && type === "blockquote") container = ">";
    if (outer === undefined && type === "footnoteDefinition") container = 4;
    if (outer === undefined && type === "listItem")
      container = contentColumn(rows[position.start.line - 1], node);
    const touches = (one, other) =>
      one?.position.end.line + 1 === other?.position.start.line;
    for (const [i, child] of children.entries())
      pending.push({
        node: child,
        quotes: quotes + Number(type === "blockquote"),
        outer: container,
        above: touches(children[i - 1], child),
        below: touches(child, children[i + 1]),
      });
  }
  return found.sort((a, b) => a.index - b.index);
}

const rowsOf = (text) => text.split(/\r\n?|\n/u);

// List each box with its rows, and each row of colons that starts or ends one.
// Only prose can hold such a row, and an indented row right below colons belongs
// to them.
function boxes(text) {
  const rows = rowsOf(text);
  const found = [];
  for (const { index, marks, text: title, outside } of proseRows(
    rows,
    parse(text),
  )) {
    const colons = title.startsWith(":::");
    if (!colons && !boxTitle.test(title)) continue;
    const box = [colons && outside ? title + " (outside)" : title];
    // The content stands in the same quotes as the title.
    const quotes = marks.split(">").length - 1;
    const inside = new RegExp(`^((?:[ \\t]*>){${quotes}}[ \\t]*)(.*)$`, "u");
    for (const row of rows.slice(index + 1)) {
      const [, indent, content] = inside.exec(row) ?? [];
      const depth = columns(indent ?? "") - columns(marks);
      if (indent === undefined || (content && depth < 4)) break;
      if (colons && !content) break;
      box.push(content && " ".repeat(depth) + content.trimEnd());
    }
    found.push(box.join("\n").trimEnd());
  }
  return found;
}

/** List the boxes and tabs of MkDocs, Docusaurus and similar tools that only one
 * of two texts has. GFM reads them as prose and code, so its page cannot tell. */
export function damagedBoxes(before, after) {
  if (!/!!!|\?\?\?|===|:::/u.test(before + after)) return [];
  const [left, right] = [boxes(before), boxes(after)];
  return isDeepStrictEqual(left, right)
    ? []
    : [
        ...left.filter((box) => !right.includes(box)),
        ...right.filter((box) => !left.includes(box)),
        `${left.length} before, ${right.length} after`,
      ];
}

// Liquid, Jinja, Hugo and kramdown read these before Markdown or instead of it. A
// row of colons counts even inside an unfinished one.
const command =
  /(?:\{%(?:(?!\n:::)[^])*?%|\{\{(?:(?!\n:::)[^])*?\}|\{#(?:(?!\n:::)[^])*?#|\{:(?:"[^"\n]*"|'[^'\n]*'|(?!\n:::)[^"'}])*(?=\})|\{:(?:(?!\n:::)[^])*?)\}/gu;
const collapse = (value) => value.replace(/[\s>]+/gu, " ").trim();

// List each command of a document exactly as written, wherever Markdown sees code,
// a tag or a blank line. Liquid ends a command at the first closer. Jinja skips a
// closer within quotation marks, and only Jinja has comments with `{#`. Hugo skips
// one within double quotation marks and backticks, and its comments can hold any
// text. The text of a highlighted part counts, and the front matter does not. Start
// at each opener, because an example can stand in front of a real command.
const exactCommands = [
  /\{%[^]*?%\}|\{\{[^]*?\}\}/gu,
  /\{#[^]*?#\}|\{%(?:"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|%(?!\})|[^"'%])*%\}|\{\{(?:"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|\}(?!\})|[^"'}])*\}\}/gu,
  /\{%(?:"(?:\\[^]|[^"\\])*"|\x60[^\x60]*\x60|%(?!\})|[^"\x60%])*%\}|\{\{(?:"(?:\\[^]|[^"\\])*"|\x60[^\x60]*\x60|\}(?!\})|[^"\x60}])*\}\}/gu,
  /\{\{-? *\/\*[^]*?\*\/ *-?\}\}/gu,
  /\{%[-+]? *highlight\b[^]*?\{%[-+]? *endhighlight *[-+]?%\}/gu,
  /\{\{(?<kind>[<%]) *highlight\b[^]*?\{\{\k<kind> *\/ *highlight *[>%]\}\}/gu,
];
const listCommands = (text) => {
  const body = text
    .replace(/\r\n?/gu, "\n")
    .replace(/^---[ \t]*\n(?:[^]*?\n)??---[ \t]*(?:\n|$)/u, "");
  return exactCommands.map(({ source }) =>
    Array.from(
      body.matchAll(new RegExp(`(?=(${source}))`, "gu")),
      ([, value]) => value,
    ),
  );
};

/** Find the rows of a block that another tool reads on their own: a row of
 * colons, a run of rows with nothing but commands, and each row right below such a
 * run that looks like a link definition or completes one. */
export function* rowsReadAlone(rows) {
  // HTML and then each command outside it become one character, and one more for
  // each further row.
  const mask = (char) => (value) =>
    char + "\u0001".repeat(value.split(/[\n\u0001]/u).length - 1);
  const masked = rows
    .join("\n")
    .replace(
      /(?<!\\)(?:<!--[^]*?--!?>|<\/?[a-z][a-z0-9-]*(?:[\s/][^<>]*)?>)/giu,
      mask("\u0002"),
    )
    .replace(command, mask("\0"));
  let defines = false,
    above = false,
    first = 0;
  for (const line of masked.split("\n")) {
    const last = first + line.split("\u0001").length;
    const only = /^[\0-\u0002\s]*$/u.test(line) && line.includes("\0");
    const colons = line.startsWith(":::");
    const label =
      (defines || line.includes("\0")) && /^\[[^\]]+\]:\s*(.*)$/u.exec(line);
    // The destination or the title can stand in the row below.
    const definition =
      Boolean(label) ||
      (!only && !colons && (above === "" || (above && /^["'(]/u.test(line))));
    above = label ? label[1] : above === "" && line;
    if (only || definition || colons) yield { first, last, colons };
    defines = only || (defines && definition);
    first = last;
  }
}

// List the template commands of a document, and the rows that count as a whole.
function templates(text) {
  const rows = rowsOf(text);
  const blocks = Map.groupBy(proseRows(rows, parse(text)), (row) => row.block);
  const commands = [],
    alone = [];
  for (const [block, found] of blocks) {
    const texts = found.map((row) => row.text);
    // The exact comparison covers every other kind of command.
    for (const [value] of texts.join("\n").matchAll(command))
      if (value.startsWith("{:"))
        commands.push([collapse(value), value.split("\n").length]);
    // HTML cannot go on in the next row of a table.
    const alones =
      block.type === "table"
        ? texts.flatMap((row, i) =>
            Array.from(rowsReadAlone([row]), (found) => ({
              ...found,
              first: i,
              last: i + 1,
            })),
          )
        : rowsReadAlone(texts);
    for (const { first, last, colons } of alones) {
      if (colons) continue;
      const value = collapse(texts.slice(first, last).join(" "));
      // An attribute list belongs to the block above it, or else below it.
      const touches =
        /^\{:(?:(?:"[^"]*"|'[^']*'|[^{}"'])*|[^{}]*)\}$/u.test(value) &&
        block.type === "paragraph"
          ? [found[first].above || (found[last - 1].below && "below")]
          : [];
      alone.push(JSON.stringify([value, found[first].outside, ...touches]));
    }
  }
  return { commands, alone };
}

/** List what a template engine or kramdown would no longer find in the formatted
 * text: a command with its characters, or a row that such a tool reads alone. */
export function damagedCommands(before, after) {
  if (!/\{[%{#:]/u.test(before + "\n" + after)) return [];
  const [left, right] = [templates(before), templates(after)];
  const lost = left.commands
    .filter(([value, breaks], i) => {
      const [other, others] = right.commands[i] ?? [];
      return value !== other || others > breaks;
    })
    .map(([value]) => value);
  const exact = listCommands(after);
  for (const [i, list] of listCommands(before).entries())
    if (!isDeepStrictEqual(list, exact[i]))
      lost.push(list.find((value, at) => value !== exact[i][at]) ?? "more");
  // A sentence break can leave another command alone, so look for each in turn.
  let next = 0;
  for (const row of left.alone) {
    const at = right.alone.indexOf(row, next);
    if (at < 0) lost.push(row);
    else next = at + 1;
  }
  return lost;
}
