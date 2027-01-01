// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parseFragment } from "parse5";
import { htmlFacts, htmlPosition } from "../src/html-policy.js";
import { parseHtmlFragment } from "../src/html-fragment.js";

const cases = [
  [
    "overlapping script escape end 1",
    "<script><!--><script></script><img id=seen>",
    {
      ids: ["seen"],
      disallowed: [{ line: 1, column: 1, construct: "<script>" }],
      missingAlt: [{ line: 1, column: 31 }],
    },
  ],
  [
    "overlapping script escape end 2",
    "<script><!---><script></script><img id=seen>",
    {
      ids: ["seen"],
      disallowed: [{ line: 1, column: 1, construct: "<script>" }],
      missingAlt: [{ line: 1, column: 32 }],
    },
  ],
  [
    "nested and mismatched headings",
    "<h1 id=a>One<h2 id=b>Two</h2></h1><h3>Three</h4>",
    { ids: ["a", "b"], headingTexts: ["Two"] },
  ],
  [
    "unterminated quoted tag",
    "<a href=/one><img alt=z><div id='open <h1>Title</h1>",
    { hrefs: [{ line: 1, column: 1, href: "/one" }] },
  ],
  [
    "leading table cells use template context",
    "<td id=a><h1>Heading</h1></td><th id=b>Another</th>",
    { ids: ["a", "b"], headingTexts: ["Heading"] },
  ],
  [
    "table foster parenting changes fact order",
    "<table id=table>A<div id=foster><img></div><tr id=row><td id=cell><a href=/page><img></a></td></tr></table>",
    {
      ids: ["foster", "table", "row", "cell"],
      missingAlt: [
        { line: 1, column: 33 },
        { line: 1, column: 81 },
      ],
      unlabeledLinks: [{ line: 1, column: 67 }],
      hrefs: [{ line: 1, column: 67, href: "/page" }],
    },
  ],
  [
    "formatting reconstruction keeps the original ID and offset",
    "<b id=b><i id=i>foo</b>bar</i>",
    { ids: ["b", "i", "i"] },
  ],
  [
    "reparented formatting does not attribute an authored close to its synthetic copy",
    "lead <a id=a href=/one><p id=p><img alt=''></a>after",
    {
      ids: ["a", "p", "a"],
      hrefs: [
        { line: 1, column: 6, href: "/one" },
        { line: 1, column: 1, href: "/one" },
      ],
    },
  ],
  [
    "implicit anchor closure does not make an image label finding",
    "<a id=outer href=/outside><img src=a><a id=inner href=/inner><img src=b></a>",
    {
      ids: ["outer", "inner"],
      missingAlt: [
        { line: 1, column: 27 },
        { line: 1, column: 62 },
      ],
      unlabeledLinks: [{ line: 1, column: 38 }],
      hrefs: [
        { line: 1, column: 1, href: "/outside" },
        { line: 1, column: 38, href: "/inner" },
      ],
    },
  ],
  [
    "foreign integration, breakout and namespaced href",
    "<svg id=svg><a xlink:href=javascript:x></a><foreignObject><h1>In &amp;<img alt=alt></h1></foreignObject><img src=a></svg>",
    {
      ids: ["svg"],
      headingTexts: ["In &alt"],
      hrefs: [{ line: 1, column: 13, href: "javascript:x" }],
      disallowed: [{ line: 1, column: 13, construct: "href URL scheme" }],
      missingAlt: [{ line: 1, column: 105 }],
    },
  ],
  [
    "template text contributes to a heading but its image is not an ordinary descendant",
    "<h1><template><img alt=template></template>&amp;Title</h1><a href=/body><template><img></template></a><template><a href=/x><img></a></template>",
    {
      headingTexts: ["template&Title"],
      missingAlt: [
        { line: 1, column: 83 },
        { line: 1, column: 124 },
      ],
      unlabeledLinks: [{ line: 1, column: 113 }],
      hrefs: [
        { line: 1, column: 59, href: "/body" },
        { line: 1, column: 113, href: "/x" },
      ],
    },
  ],
  [
    "a template form closes through an intervening block before the next form",
    "<template><form id=x><div>foo</form><form id=y></form></template>",
    { ids: ["x", "y"] },
  ],
  [
    "a template form implicitly closes a heading without an authored heading end",
    "<template><form><h1>Title</form> after</h1></template>",
    {},
  ],
  [
    "a template form truncates an open paragraph and anchor",
    "<template><form><p><a href=x><img></form></a></template>",
    {
      hrefs: [{ line: 1, column: 20, href: "x" }],
      missingAlt: [{ line: 1, column: 30 }],
    },
  ],
  [
    "a form close inside a template leaves the enclosing form on the stack",
    "<form><template><form><h2>title</form></template>after</h2></form>",
    {},
  ],
  [
    "a template form leaves the outer document form pointer intact until its own close",
    "<form id=outer><template id=scope><form id=inner><p>one</form><h1>Inside</h1></template><form id=ignored></form><form id=next></form>",
    { ids: ["outer", "scope", "inner", "next"], headingTexts: ["Inside"] },
  ],
  [
    "a nested template ignores a form close outside its scope and reenters the body",
    "<template><form id=outer><template></form><h1>Inner</h1></template><h2>Outer</h2></form></template><h3>Reentry</h3>",
    { ids: ["outer"], headingTexts: ["Inner", "Outer", "Reentry"] },
  ],
  [
    "select suppresses markup without suppressing subsequent siblings",
    "<select id=s><option><img id=ignored><input id=i><img id=seen>",
    {
      ids: ["s", "i", "seen"],
      missingAlt: [{ line: 1, column: 50 }],
    },
  ],
  [
    "a table-cell close reprocesses out of select even without a table wrapper",
    "<td id=t><select id=s><option>Choice</td><img id=kept>",
    {
      ids: ["t", "s", "kept"],
      missingAlt: [{ line: 1, column: 42 }],
    },
  ],
  [
    "script double escape does not close at its literal script end",
    "<script><!--<script><a href='/ignored'><img></a></script><h1 id='ignored'>a</h1>--></script><h1 id='seen'>b</h1>",
    {
      ids: ["seen"],
      headingTexts: ["b"],
      disallowed: [{ line: 1, column: 1, construct: "<script>" }],
    },
  ],
  [
    "only the exact comment end closes a script escape",
    "<script><!--<script>--!></script><h1 id='ignored'>a</h1>--></script><h1 id='seen'>b</h1>",
    {
      ids: ["seen"],
      headingTexts: ["b"],
      disallowed: [{ line: 1, column: 1, construct: "<script>" }],
    },
  ],
  [
    "a script can start another escape after the first one",
    "<script><!--<script>--><!--<script></script><h1 id='ignored'>a</h1>--></script><h1 id='seen'>b</h1>",
    {
      ids: ["seen"],
      headingTexts: ["b"],
      disallowed: [{ line: 1, column: 1, construct: "<script>" }],
    },
  ],
  [
    "a script escape without an end hides the rest",
    "<script><!--<script></script><h1 id='ignored'>a</h1>",
    { disallowed: [{ line: 1, column: 1, construct: "<script>" }] },
  ],
  [
    "a lookalike tag name does not close raw text",
    "<style></ſtyle><img id=ignored></style><span id=seen></span>",
    {
      ids: ["seen"],
      disallowed: [{ line: 1, column: 1, construct: "<style>" }],
    },
  ],
  [
    "abrupt and malformed comments",
    "<!--><a href=/a><img></a><!---><h1>Title</h1><!-- hidden <div id=h> --!><h3 id=x>T</h3>",
    {
      ids: ["x"],
      headingTexts: ["Title", "T"],
      hrefs: [{ line: 1, column: 6, href: "/a" }],
      missingAlt: [{ line: 1, column: 17 }],
      unlabeledLinks: [{ line: 1, column: 6 }],
    },
  ],
  [
    "newlines, null handling and UTF-16 columns",
    "<h2 id='A\0B'>📝\0 &amp;</h2>\r\n📝<IMG>",
    {
      ids: ["A\ufffdB"],
      headingTexts: ["📝 &"],
      missingAlt: [{ line: 2, column: 3 }],
    },
  ],
  [
    "HTML duplicate attributes retain the first lexical value",
    "<a id=first ID=second href=/ok HREF='javascript:x'><img alt='' ALT=dup><img aria-hidden='TRUE'></a>",
    {
      ids: ["first"],
      hrefs: [{ line: 1, column: 1, href: "/ok" }],
      unlabeledLinks: [{ line: 1, column: 1 }],
    },
  ],
];

function treeShape(children, current) {
  return children.flatMap((node) => {
    const name = current ? node.name : node.tagName;
    if (!name) return [];
    return [
      {
        name: name.toLowerCase(),
        start: current ? node.start : node.sourceCodeLocation?.startOffset,
        closed: current
          ? node.closed
          : Boolean(node.sourceCodeLocation?.endTag),
        children: treeShape(
          current ? node.children : (node.content ?? node).childNodes,
          current,
        ),
      },
    ];
  });
}

for (const [label, source, expected] of cases) {
  test(`static HTML fragment handles ${label}`, () => {
    const former = parseFragment(source, { sourceCodeLocationInfo: true });
    assert.deepEqual(
      treeShape(parseHtmlFragment(source), true),
      treeShape(former.childNodes, false),
    );
    assert.deepEqual(htmlFacts(source), {
      ids: [],
      headingTexts: [],
      disallowed: [],
      missingAlt: [],
      unlabeledLinks: [],
      hrefs: [],
      ...expected,
    });
  });
}

test("fragment offsets map from an indented Markdown node", () => {
  const [first, second] = htmlFacts("<img>\r\n📝<img>").missingAlt;
  const node = { position: { start: { line: 4, column: 5 } } };
  assert.deepEqual(htmlPosition(node, first), { line: 4, column: 5 });
  assert.deepEqual(htmlPosition(node, second), { line: 5, column: 3 });
});
