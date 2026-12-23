// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { continuationStart } from "../src/markdown-parser.js";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { printMarkdown } from "../src/markdown-printer.js";
import { processLogicalDocument } from "../src/quality.js";
import { protectOpaqueLiterals } from "../src/literal-protection.js";
import { formatSentences } from "../src/sentence-layout.js";
import {
  continuationPrefix,
  mappedEdits,
  verifySentenceEdits,
} from "../src/sentence-edit-verifier.js";
import {
  consumeLinePrefix,
  eligibleSourceGap,
  OffsetTable,
  paragraphs,
  sourceLines,
} from "../src/source-positions.js";
import { replaceFirst } from "./helpers.js";

test("ambiguous nested literals reject edits and leave unrelated prose editable", () => {
  for (const eol of ["\n", "\r\n"]) {
    const body = "Example: <pre>**first" + eol + "second**<pre/></pre></pre>";
    const outside = "**first" + eol + "second**";
    for (const text of [
      body + eol + eol + outside + eol,
      outside + eol + eol + body + eol,
    ]) {
      const start = text.indexOf(eol, text.indexOf("<pre>"));
      const edit = {
        kind: "join",
        start,
        end: start + eol.length,
        replacement: " ",
      };
      refused(text, [edit], apply(text, edit));
      const expected = text
        .replace(body, "LITERAL")
        .replace(outside, "**first second**")
        .replace("LITERAL", body);
      assert.equal(
        formatSentences(text, parse(text), { endOfLine: "preserve" }),
        expected,
      );
    }
  }
});

test("source-aware literal protection spans inline and paragraph boundaries", () => {
  for (const text of [
    "Example: **<code>first**\nsecond</code>\n",
    "Example: <pre>start<pre/></pre>\n\nfirst\nsecond\n",
  ]) {
    const start = text.lastIndexOf("\nsecond");
    const edit = { kind: "join", start, end: start + 1, replacement: " " };
    refused(text, [edit], apply(text, edit));
  }
});

test("the verifier rejects joins within literals spanning HTML blocks", () => {
  for (const source of [
    "Example: <pre>start\n\n<pre/>\n\n</pre>\n\n**first\nsecond**\n\n</pre>\n",
    "Example: <code>**first\nsecond**\n\n  </code>\n",
  ]) {
    for (const eol of ["\n", "\r\n"]) {
      const text = source.replaceAll("\n", eol);
      const start = text.indexOf(eol + "second**");
      const edit = {
        kind: "join",
        start,
        end: start + eol.length,
        replacement: " ",
      };
      refused(text, [edit], apply(text, edit));
    }
  }
});

test("the verifier rejects joins after comments, raw text and foreign elements", () => {
  for (const text of [
    "Example: <pre>start\n\n<div><!--\n\n<div></pre></div>\n--></div>\n\n**first\nsecond**\n\n</pre>\n",
    "Example: <textarea>*x</textarea>* <pre>**first\nsecond**</pre>\n",
    "<div><svg><title/></svg></div>\n\nExample: <code>**first\nsecond**\n\n</code>\n",
  ]) {
    const start = text.indexOf("\nsecond**");
    const edit = { kind: "join", start, end: start + 1, replacement: " " };
    refused(text, [edit], apply(text, edit));
  }
});

test("authored HTML context protects literal offsets without relying on layout", () => {
  for (const text of [
    "<div><!--\n\nExample: <!--x--> <pre>**first\nsecond**</pre>\n",
    "<div\n\nExample: <code>**first\nsecond**</code>\n",
    "[^unused]: <div><!--\n\nExample: <code>**first\nsecond**</code>\n",
    "Example: <textarea>**see <code>first\nsecond</code> here**</textarea>\n",
  ]) {
    const start = text.indexOf("\nsecond");
    const edit = { kind: "join", start, end: start + 1, replacement: " " };
    refused(text, [edit], apply(text, edit));
  }
});

test("paired HTML code owns the complete interval through nested markup", async () => {
  for (const literal of [
    "<code>one\ntwo</code>",
    "<code>Pin<&mut\n<em>SomeType</em>></code>",
    '<CoDe title=">"><b>_foo_  x</b></CODE >',
    "<code>a  \nb</code>",
    "<code>First one. Second one. [foo](<https://example.com>)</code>",
    "<code><code>x</code>  y<!-- </code> -->  z</code>",
    '<code><i title="</code>">one  two</i></code>',
  ]) {
    const body = "Use " + literal + " here.";
    const input = body + " Next sentence.\n";
    const expected = body + "\nNext sentence.\n";
    assert.equal(formatSentences(input, parse(input)), expected);
    let text = input;
    for (const mode of ["format", "check", "format"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        mode,
        content: Buffer.from(text),
      });
      assert.deepEqual(report.errors, []);
      assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
      assert.deepEqual(
        report.diagnostics.filter((d) =>
          ["formatter", "sentence"].includes(d.source),
        ),
        [],
      );
      text = Buffer.from(report.document.contentBase64, "base64").toString();
      assert.equal(text, expected);
    }
  }
  const input = "Use <code>one\ntwo</code>.\n";
  const start = input.indexOf("\n");
  assert.throws(
    () =>
      verifySentenceEdits(
        input,
        parse(input),
        [{ kind: "join", start, end: start + 1, replacement: " " }],
        replaceFirst(input, "\n", " "),
      ),
    { code: "PRESERVATION" },
  );
  for (const tag of ["<em>", "<codec>"]) {
    const prose = "Use " + tag + "one\ntwo here.\n";
    assert.equal(
      formatSentences(prose, parse(prose)),
      replaceFirst(prose, "\n", " "),
    );
  }
  // A browser keeps an element open that nothing closes, whatever its slash.
  for (const tag of ["<code/>", "<code>"]) {
    const prose = "Use " + tag + "one\ntwo here.\n";
    assert.equal(formatSentences(prose, parse(prose)), prose);
  }
});

function split(text, gap, replacement = "\n") {
  const start = text.indexOf(gap);
  assert.notEqual(start, -1);
  return { kind: "split", start, end: start + gap.length, replacement };
}

function apply(text, { start, end, replacement }) {
  return text.slice(0, start) + replacement + text.slice(end);
}

function refused(text, edits, output, eol = "\n") {
  assert.throws(
    () => verifySentenceEdits(text, parse(text), edits, output, eol),
    { code: "PRESERVATION" },
  );
}

test("recovered prose needs exact authored bytes and never borrows a URL or decoded gap", () => {
  const text = "First item. Next [https://example.com] here.\n";
  const tree = parse(text);
  const children = tree.children[0].children;
  assert.deepEqual(
    children.map((n) => [n.type, !!n.position]),
    [
      ["text", false],
      ["link", false],
      ["text", false],
    ],
  );
  const start = text.indexOf(" Next");
  const gap = { kind: "split", start, end: start + 1, replacement: "\n" };
  verifySentenceEdits(text, tree, [gap], apply(text, gap));
  const stale = text.replace("First", "Other");
  assert.throws(
    () => verifySentenceEdits(stale, tree, [gap], apply(stale, gap)),
    { code: "PRESERVATION" },
  );
  const entity = text.replace(" Next", "&#32;Next");
  const decoded = { ...gap, end: start + 5 };
  refused(entity, [decoded], apply(entity, decoded));
  const address = text.indexOf("https:");
  const url = { ...gap, start: address, end: address + 1 };
  refused(text, [url], apply(text, url));
});

test("a task marker cannot lend the LF half of CRLF to the first leaf", async (t) => {
  for (const [text, start, end] of [
    ["> - [ ]\r\n>   Alpha.\r\n", 8, 9],
    ["- [x]\r\n  Alpha.\r\n", 6, 9],
  ])
    await t.test(JSON.stringify(text), () => {
      const change = { kind: "join", start, end, replacement: " " };
      refused(text, [change], apply(text, change));
    });
});

test("task-only separators use full source boundaries without changing public positions", () => {
  for (const marker of ["[ ]", "[x]"])
    for (const [prefix, continuation] of [
      ["- ", "  "],
      ["> - ", ">   "],
      ["> > - ", "> >   "],
    ])
      for (const eol of ["\n", "\r", "\r\n"]) {
        const first = prefix + marker;
        const input = first + eol + continuation + "Alpha." + eol;
        const tree = parse(input);
        assert.deepEqual(
          tree,
          fromMarkdown(input, {
            extensions: [gfm()],
            mdastExtensions: [gfmFromMarkdown()],
          }),
        );
        const [{ node, quotes }] = paragraphs(tree);
        const start = first.length;
        const lineStart = start + eol.length;
        const end = lineStart + continuation.length;
        assert.equal(continuationStart(node, lineStart), end);
        assert.equal(formatSentences(input, tree), input);
        const join = { kind: "join", start, end, replacement: " " };
        refused(input, [join], apply(input, join));
        if (eol === "\r\n") {
          assert.equal(
            eligibleSourceGap(
              input,
              start + 1,
              end,
              quotes,
              start + 1,
              input.length,
              node,
            ),
            false,
          );
          assert.equal(
            eligibleSourceGap(
              input,
              start,
              start + 1,
              quotes,
              start,
              start + 1,
              node,
            ),
            false,
          );
        }
        const padding = {
          kind: "split",
          start:
            lineStart +
            continuation.indexOf(" ", continuation.lastIndexOf(">") + 1),
          end,
          replacement: "\n" + prefix.replace("-", " ") + "    ",
        };
        refused(input, [padding], apply(input, padding));
        const body = first + " Alpha";
        const ordinary = body + eol + continuation + "beta." + eol;
        const full = {
          ...join,
          start: body.length,
          end: body.length + eol.length + continuation.length,
        };
        if (quotes) {
          const [{ node: owner }] = paragraphs(parse(ordinary));
          assert.ok(
            eligibleSourceGap(
              ordinary,
              full.start,
              full.end,
              quotes,
              0,
              ordinary.length,
              owner,
            ),
          );
          refused(ordinary, [full], apply(ordinary, full));
          continue;
        }
        assert.deepEqual(
          verifySentenceEdits(
            ordinary,
            parse(ordinary),
            [full],
            apply(ordinary, full),
            "\n",
            true,
          ).edits,
          [full],
        );
      }
});

test("a task-only line uses the established inline form through public check, format and repeat", async (t) => {
  for (const [first, continuation] of [
    ["> - [ ]", ">   "],
    ["- [x]", "  "],
  ])
    for (const eol of ["\n", "\r", "\r\n"])
      await t.test(JSON.stringify(first + eol), async () => {
        const input = first + eol + continuation + "Alpha." + eol;
        const expected = first + " Alpha.\n";
        let content = Buffer.from(input);
        for (const mode of ["check", "format", "format", "check"]) {
          const result = await processLogicalDocument({
            root: fileURLToPath(new URL("../", import.meta.url)),
            path: "docs/continuation.md",
            mode,
            content,
          });
          assert.deepEqual(result.errors, []);
          assert.deepEqual(result.writtenPaths, []);
          assert.equal(result.operationStatus, "completed");
          const layout = mode === "check" && content.toString() !== expected;
          assert.equal(result.exitCode, layout ? 1 : 0);
          assert.deepEqual(
            result.diagnostics.map(({ rule, line, column }) => [
              rule,
              line,
              column,
            ]),
            layout ? [["layout", 1, 1]] : [],
          );
          const output = Buffer.from(result.document.contentBase64, "base64");
          assert.deepEqual(
            output,
            mode === "check" ? content : Buffer.from(expected),
          );
          content = output;
        }
        assert.equal(
          printMarkdown(input, parse(input), { endOfLine: "crlf" }),
          expected.replaceAll("\n", "\r\n"),
        );
      });
});

test("task content boundaries protect actual display bytes and refuse edits inside them", async () => {
  const display = "$$a  =  b. Next$$";
  for (const box of ["[x]", "[ ]"])
    for (const quote of ["", "> ", "> > "])
      for (const eol of ["\n", "\r", "\r\n"])
        for (const separator of [" ", eol + quote + "  "]) {
          const marker = quote + "- " + box;
          const input = marker + separator + display + eol;
          const expected = marker + " " + display + "\n";
          const start = marker.length + separator.length;
          // The literal is owned by the constructor, independently of
          // isLiteralParagraph and the parser's public position on the task.
          const protectedView = protectOpaqueLiterals(input);
          assert(!protectedView.text.includes(display), input);
          assert.equal(protectedView.restore(protectedView.text), input);
          assert.equal(formatSentences(input, parse(input)), input);
          assert.equal(printMarkdown(input, parse(input)), expected);
          const [{ node }] = paragraphs(parse(input));
          const change = {
            kind: "split",
            start: start + 3,
            end: start + 5,
            replacement:
              "\n" + continuationPrefix(input, node, sourceLines(input)),
          };
          refused(input, [change], apply(input, change));
          if (eol !== "\r\n" || separator === " " || quote === "> > ") continue;
          let content = Buffer.from(input);
          for (const mode of ["check", "format", "format", "check"]) {
            const result = await processLogicalDocument({
              root: fileURLToPath(new URL("../", import.meta.url)),
              path: "docs/continuation.md",
              mode,
              content,
            });
            assert.deepEqual(result.errors, []);
            assert.deepEqual(result.writtenPaths, []);
            const check = mode === "check" && content.toString() !== expected;
            assert.equal(result.exitCode, check ? 1 : 0);
            assert.deepEqual(
              result.diagnostics.map(({ rule, line }) => [rule, line]),
              check ? [["layout", 1]] : [],
            );
            const output = Buffer.from(result.document.contentBase64, "base64");
            assert.equal(
              output.toString(),
              mode === "check" ? content.toString() : expected,
            );
            content = output;
          }
        }
});

test("a missing or shifted scanner range cannot excuse a proposed change to a known formula", () => {
  for (const literal of [
    "$2  /  log(AB). Case 2$",
    "$2  +  log (2+3). Case 2$",
    "$2x  =  4. See Eqs. 2 and 3$",
    "$2/xy  =  \\$5,  xy  >  0. Case 2$",
  ]) {
    const source = "Compute " + literal + ".\n";
    const start = "Compute ".length + literal.indexOf("  ");
    const change = { kind: "split", start, end: start + 2, replacement: "\n" };
    refused(source, [change], apply(source, change));
  }
});

const prefixes = [
  [
    "tab-expanded inner quote",
    "> > Alpha\n> \t> beta.\n",
    "> > Alpha\n> > beta.\n",
    true,
  ],
  [
    "deep lazy marker",
    "- Outer\n  - > Alpha\n        > beta.\n",
    "- Outer\n  - > Alpha\n    >     > beta.\n",
    false,
  ],
  [
    "distinct structural marker and entity",
    "- > Alpha\n  > beta\n  > &gt; gamma.\n",
    "- > Alpha\n  > beta\n  > &gt; gamma.\n",
    true,
  ],
  [
    "joined line before an entity",
    "- > Alpha beta\n  > &gt; gamma.\n",
    "- > Alpha beta\n  > &gt; gamma.\n",
    false,
  ],
];

test("container prefixes are local to the physical continuation", async (t) => {
  for (const [label, source, printed, wrap] of prefixes) {
    await t.test(label, () => {
      for (const eol of ["\n", "\r\n", "\r"]) {
        const input = source.replaceAll("\n", eol);
        const tree = parse(input);
        assert.equal(formatSentences(input, tree), input);
        assert.equal(printMarkdown(input, tree), printed);
        assert.equal(printMarkdown(printed, parse(printed)), printed);
      }
    });
    await t.test(label + " SDK round trip", async () => {
      let content = Buffer.from(source);
      for (const mode of ["check", "format", "format", "check"]) {
        const result = await processLogicalDocument({
          root: fileURLToPath(new URL("../", import.meta.url)),
          path: "docs/continuation.md",
          mode,
          content,
        });
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.writtenPaths, []);
        // An explicit quote keeps its soft wrap. Only a layout change
        // pending in check mode makes this operation fail.
        const diagnostics = [];
        const needsLayout = mode === "check" && content.toString() !== printed;
        if (needsLayout) diagnostics.push(["layout", 1, 1, "error"]);
        if (wrap) diagnostics.push(["wrap", 2, 1, "info"]);
        assert.equal(result.exitCode, needsLayout ? 1 : 0);
        assert.deepEqual(
          result.diagnostics.map(({ rule, line, column, severity }) => [
            rule,
            line,
            column,
            severity,
          ]),
          diagnostics,
        );
        assert.equal(result.operationStatus, "completed");
        if (mode === "format") {
          const { candidate } = result.documentResults[0];
          assert.equal(
            candidate.outputSha256,
            createHash("sha256").update(printed).digest("hex"),
          );
          assert.equal(candidate.outputBytes, Buffer.byteLength(printed));
        }
        const output = Buffer.from(result.document.contentBase64, "base64");
        assert.deepEqual(
          output,
          mode === "check" ? content : Buffer.from(printed),
        );
        content = output;
      }
    });
  }
});

test("a later visible marker cannot disguise a complete but protected quote prefix", () => {
  const text = "- > Alpha\n  > beta\n  > &gt; gamma.\n";
  const candidate = "- > Alpha beta\n  > &gt; gamma.\n";
  const full = { kind: "join", start: 9, end: 14, replacement: " " };
  assert.equal(
    eligibleSourceGap(
      text,
      full.start,
      full.end,
      1,
      0,
      text.length,
      [...paragraphs(parse(text))][0].node,
    ),
    true,
  );
  refused(text, [full], candidate);
  for (let end = 10; end < 14; end++) {
    const partial = { ...full, end };
    refused(text, [partial], apply(text, partial));
  }
  const tab = "> > Alpha\n> \t> beta.\n";
  const edit = { ...split(tab, "\n> \t> ", " "), kind: "join" };
  assert.equal(
    eligibleSourceGap(
      tab,
      edit.start,
      edit.end,
      2,
      0,
      tab.length,
      [...paragraphs(parse(tab))][0].node,
    ),
    true,
  );
  refused(tab, [edit], "> > Alpha beta.\n");
  const cut = { ...edit, end: tab.lastIndexOf(">") };
  refused(tab, [cut], apply(tab, cut));
});

test("the callback reports only the final disposition after restoring opaque blocks", () => {
  const text = "$x$ | B | Ready! Next <!-- | --> C.\n--- | ---\n";
  const view = protectOpaqueLiterals(text, undefined, "lf");
  assert.notEqual(view.text, text);
  const observe = (source, options = {}) => {
    const calls = [];
    const output = formatSentences(source, parse(source), {
      ...options,
      onVerifiedEdits: (value) => calls.push(value),
    });
    assert.equal(calls.length, 1);
    return { output, ...calls[0] };
  };
  const options = {
    inlineHtml: view.inlineHtml,
    inlineEndings: view.inlineEndings,
  };
  const proposed = observe(view.text, options);
  assert.equal(proposed.status, "applied");
  assert.equal(
    proposed.output,
    view.text.replace("Ready! Next", "Ready!\nNext"),
  );
  const ranges = [{ start: 0, end: 3 }];
  assert.deepEqual(observe(view.text, { ...options, restore: view.restore }), {
    output: view.text,
    status: "held",
    ranges,
    edits: [],
  });
  assert.deepEqual(observe("$x$.\nNext.\n"), {
    output: "$x$.\nNext.\n",
    status: "unchanged",
    ranges,
    edits: [],
  });
  assert.deepEqual(observe("$x$.\nAlpha!Beta.\n"), {
    output: "$x$.\nAlpha!Beta.\n",
    status: "held",
    ranges,
    edits: [],
  });
});

test("the parsed sentence view owns every edit, including unprotected paragraphs and repeated text", () => {
  const text =
    "First.  Next.\n\nSee $x$. **Check here.**   Next.\n\nSee $x$. **Check here.**   Next.\n";
  const edits = [...text.matchAll(/ {2,3}(?=Next)/gu)].map(
    ({ index, 0: gap }) => ({
      kind: "split",
      start: index,
      end: index + gap.length,
      replacement: "\n",
    }),
  );
  const expected = text.replaceAll(/ {2,3}(?=Next)/gu, "\n");
  const ranges = [...text.matchAll(/\$x\$/gu)].map(({ index }) => ({
    start: index,
    end: index + 3,
  }));
  const tree = parse(text);
  assert.equal(edits.length, 3);
  const compact = mappedEdits();
  for (const edit of edits) compact.add(edit.kind, edit);
  for (const source of [edits, compact])
    assert.deepEqual(
      verifySentenceEdits(text, tree, source, expected, "\n", true),
      { edits, ranges },
    );
  assert.deepEqual(verifySentenceEdits(text, tree, [], text, "\n", true), {
    edits: [],
    ranges,
  });
  refused(text, edits, expected.replace("First", "Other"));
  refused(text, [], expected);
  refused(text, edits, expected + "extra");
  refused(text, edits.slice(1), expected);
  refused(text, edits.toReversed(), expected);
  refused(text, [edits[0], ...edits], expected);
});

test("a gap must belong to direct paragraph prose even when another paragraph contains math", () => {
  for (const body of [
    "# Title  words",
    "Title  words\n===",
    "```\ncode  words\n```",
    "    code  words",
    "| left  words | b |\n| --- | --- |",
    "**Bold  words**",
    "[Link  words](url)",
    "`Code  words`",
    '<span title="two  words">body</span>',
    "$$display  words$$",
    "Math $x  + y$.",
  ]) {
    const text = "See $x$.\n\n" + body + "\n";
    const change = split(text, "  ");
    const output = apply(text, change);
    refused(text, [change], output);
    const compact = mappedEdits();
    compact.add("split", change, parse(text).children[0], 0);
    refused(text, compact, output);
  }
  const slots = (heading) =>
    [...paragraphs(parse(heading + "\n\nPlain. Next.\n"))].map(
      ({ slot }) => slot,
    );
  assert.deepEqual(slots("# Title<br>Page"), slots("# Title"));
});

test("the verifier derives continuation prefixes from the real container and rejects forged edit metadata", () => {
  const text = "> - Item.  Next.\r\n";
  const change = split(text, "  ", "\r\n>   ");
  const expected = apply(text, change);
  assert.deepEqual(
    verifySentenceEdits(text, parse(text), [change], expected, "\r\n", true)
      .edits,
    [change],
  );
  for (const replacement of [
    "\n>   ",
    "\r\n",
    "\r\n> ",
    "\r\n>    ",
    "x",
    null,
    undefined,
  ]) {
    const bad = {
      ...change,
      replacement,
      quotes: 0,
      paragraph: parse("Plain.\n").children[0],
    };
    refused(text, [bad], apply(text, bad), "\r\n");
  }
  for (const bad of [
    { kind: "replace" },
    { start: -1 },
    { end: change.start },
    { start: change.start + 0.5 },
    { end: text.length + 1 },
  ]) {
    refused(text, [{ ...change, ...bad }], expected, "\r\n");
  }
  refused(text, [change], expected, "bogus");
});

test("only complete ASCII gaps and physical endings are editable", () => {
  for (const space of ["\u00a0", "\u202f", "\u3000", "\u2003", "\f", "\v"]) {
    const text = "A." + space + "Next.\n";
    const edit = split(text, space);
    assert.equal(eligibleSourceGap(text, edit.start, edit.end, 0), false);
    assert.equal(consumeLinePrefix("\t" + space, 0, 2, 0), 1);
    refused(text, [edit], apply(text, edit));
  }
  for (const eol of ["\r", "\n", "\r\n"]) {
    const text = "Alpha" + eol + "\t beta.\n";
    const edit = { ...split(text, eol + "\t ", " "), kind: "join" };
    assert.deepEqual(
      verifySentenceEdits(
        text,
        parse(text),
        [edit],
        apply(text, edit),
        "\n",
        true,
      ).edits,
      [edit],
    );
  }
  assert.ok(eligibleSourceGap("\r\n> \t", 0, 5, 1));
  assert.equal(eligibleSourceGap("\r\n> \t", 0, 5, 0), false);
  assert.equal(eligibleSourceGap("\r\n", 0, 1, 0), false);
  assert.equal(eligibleSourceGap("\r\n", 1, 2, 0), false);
  const hard = "Alpha  \nBeta.\n";
  const join = { ...split(hard, "  \n", " "), kind: "join" };
  refused(hard, [join], apply(hard, join));
});

test("a continuation consumes the complete physical gap in its actual container", () => {
  for (const eol of ["\n", "\r\n", "\r"]) {
    for (const [prefix, continuation] of [
      ["> ", "> "],
      ["> > ", "> >   "],
      ["> - ", ">   "],
      ["- Outer" + eol + "  - ", "    "],
      ["> - Outer" + eol + ">   - ", ">     "],
      ["- Outer" + eol + "  - > ", "    > "],
      ["", "\t  "],
    ]) {
      const gap = eol + continuation;
      const text = prefix + "Alpha" + gap + "beta." + eol;
      const start = prefix.length + "Alpha".length;
      const end = start + gap.length;
      const edit = { kind: "join", start, end, replacement: " " };
      const expected = apply(text, edit);
      if (prefix.includes(">")) {
        const { node, quotes } = [...paragraphs(parse(text))].at(-1);
        assert.equal(
          eligibleSourceGap(text, start, end, quotes, 0, text.length, node),
          true,
        );
        refused(text, [edit], expected);
      } else {
        assert.deepEqual(
          verifySentenceEdits(text, parse(text), [edit], expected, "\n", true)
            .edits,
          [edit],
        );
      }
      for (let stop = start + 1; stop < end; stop++) {
        const partial = { ...edit, end: stop };
        refused(text, [partial], apply(text, partial));
      }
      if (prefix.includes(">")) {
        // The sentence planner independently holds explicit quote continuations.
        assert.equal(formatSentences(text, parse(text)), text);
      } else {
        assert.equal(formatSentences(text, parse(text)), expected);
      }
    }
  }
});

test("no edit may omit the leading or trailing part of its whitespace", () => {
  for (const [text, kind, gap, replacement] of [
    ["Alpha. \t  Next.\n", "split", " \t  ", "\n"],
    ["Alpha \r\n\t  beta.\n", "join", " \r\n\t  ", " "],
  ]) {
    const edit = { ...split(text, gap, replacement), kind };
    assert.equal(formatSentences(text, parse(text)), apply(text, edit));
    for (const partial of [
      { ...edit, start: edit.start + 1 },
      { ...edit, end: edit.end - 1 },
    ]) {
      refused(text, [partial], apply(text, partial));
    }
  }
  const text = "> Alpha\n> beta.\n";
  const partial = { kind: "join", start: 7, end: 8, replacement: " " };
  refused(text, [partial], "> Alpha > beta.\n");
  const cut = { kind: "split", start: 9, end: 10, replacement: "\n> " };
  refused(text, [cut], apply(text, cut));
});

test("wrapped list and styled prose join without crossing protected boundaries", async () => {
  for (const [input, expected = input] of [
    [
      "- Write the review to\n  \x60out.md\x60 in the folder.\n",
      "- Write the review to \x60out.md\x60 in the folder.\n",
    ],
    [
      "- To start, read\n  [the guide](https://example.com) in full.\n",
      "- To start, read [the guide](https://example.com) in full.\n",
    ],
    [
      "The setting is **off by\ndefault** here.\n",
      "The setting is **off by default** here.\n",
    ],
    [
      "The setting is [off by\ndefault](https://example.com) here.\n",
      "The setting is [off by default](https://example.com) here.\n",
    ],
    ["> The setting is **off by\n> default** here.\n"],
    ["Run \x60tool\n--flag\x60 first.\n"],
    [
      "Apply *this\nsetting* and ~~another\nsetting~~. Next.\n",
      "Apply *this setting* and ~~another setting~~.\nNext.\n",
    ],
    [
      "An **example $a  +\nb$ in\nbold** here.\n",
      "An **example $a  + b$ in bold** here.\n",
    ],
    ["Say **“Stop!”\nNext.**\n"],
    ["**One sentence.\nAnother.**\n"],
    [
      "[![a](https://example.com/a)](https://example.com)\n[![b](https://example.com/b)](https://example.com)\n",
    ],
  ]) {
    const observations = [];
    assert.equal(
      formatSentences(input, parse(input), {
        onVerifiedEdits: (r) => observations.push(r),
      }),
      expected,
    );
    assert.equal(observations.length, 1);
    let restored = input;
    for (const edit of observations[0].edits.toReversed())
      restored = apply(restored, edit);
    assert.equal(restored, expected);
    for (const mode of ["format", "check"]) {
      const report = await processLogicalDocument({
        root: fileURLToPath(new URL("../", import.meta.url)),
        path: "docs/sentence-example.md",
        mode,
        content: Buffer.from(mode === "format" ? input : expected),
      });
      assert.deepEqual(report.errors, []);
      assert.equal(report.exitCode, 0, JSON.stringify(report.diagnostics));
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        expected,
      );
    }
  }
});

test("the nested verifier admits complete soft joins and forbids splits and opaque edits", () => {
  for (const [text, gap] of [
    ["- Read\n  [the guide](guide.md).\n", "\n  "],
    ["The setting is [off by\ndefault](a.md) here.\n", "\n"],
    ["**Alpha\r\nbeta**\r\n", "\r\n"],
    ["- Choose *an\n  option*.\n", "\n  "],
    ["Use **one\ntwo [https://example.com] here**.\n", "\n"],
    ["**Use \x60tool\x60\nnow**.\n", "\n"],
    ["*Open [it](here)\nnow*.\n", "\n"],
    ["- Run\n  <code>tool</code> now.\n", "\n  "],
    ["*See [one](a) and\n[two](b).*\n", "\n"],
    ["- [https://a.com][ref] site, Bitcoin\n  Core users.\n", "\n  "],
  ]) {
    const change = { ...split(text, gap, " "), kind: "join" };
    const expected = apply(text, change);
    assert.equal(formatSentences(text, parse(text)), expected);
    assert.deepEqual(
      verifySentenceEdits(text, parse(text), [change], expected, "\n", true)
        .edits,
      [change],
    );
    if (gap.length > 1) {
      const partial = { ...change, end: change.end - 1 };
      refused(text, [partial], apply(text, partial));
    }
  }
  for (const [text, gap] of [
    ["Run \x60one\ntwo\x60.\n", "\n"],
    ["> **One\n> two**\n", "\n> "],
    ["> One\n> two\n", "\n> "],
    ["One\ntwo\n===\n", "\n"],
    ["A | B\n--- | ---\nx | y\n", "\n"],
    ["**one  \ntwo**\n", "  \n"],
    ["**<code>one\ntwo</code>**\n", "\n"],
    ["Use **one\ntwo &amp; [https://example.com] here**.\n", "\n"],
  ]) {
    const change = { ...split(text, gap, " "), kind: "join" };
    refused(text, [change], apply(text, change));
  }
  for (const text of [
    "**One. Two.**\n",
    "[One. Two.](a.md)\n",
    "*One. Two.*\n",
  ]) {
    const change = split(text, " ");
    refused(text, [change], apply(text, change));
  }
});

test("full references preserve their identifier when the displayed words join", () => {
  const suffix = "\n\n[guide]: guide.md\n[read more]: more.md\n";
  for (const [label, expected = label] of [
    ["[read\nmore][guide]", "[read more][guide]"],
    ["[read\n\x60more\x60][guide]", "[read \x60more\x60][guide]"],
    ["[read\nmore][]"],
    ["[read\nmore]"],
    ["[read more][guide]"],
  ]) {
    const text = label + suffix;
    const tree = parse(text);
    const original = tree.children[0].children[0];
    assert.equal(original.type, "linkReference");
    const actual = formatSentences(text, tree);
    assert.equal(actual, expected + suffix);
    const target = parse(actual).children[0].children[0];
    assert.equal(target.identifier, original.identifier);
    assert.equal(target.label, original.label);
    assert.equal(formatSentences(actual, parse(actual)), actual);
    if (original.referenceType !== "full") {
      const gap = { ...split(text, "\n", " "), kind: "join" };
      refused(text, [gap], apply(text, gap));
    }
  }
});

test("lazy joins preserve adjacent inline atoms and independent visible punctuation", () => {
  const nested = "- Outer\n  - > Alpha\n        > beta.\n";
  assert.equal(formatSentences(nested, parse(nested)), nested);
  const visible = { ...split(nested, "\n        > ", " "), kind: "join" };
  refused(nested, [visible], apply(nested, visible));
  for (const [input, expected] of [
    ["> Alpha\nbeta.\n", "> Alpha beta.\n"],
    ["> Alpha\n    > beta.\n", "> Alpha > beta.\n"],
    ["- Alpha\r\n  beta.\r\n", "- Alpha beta.\r\n"],
    ["- Alpha\n  **beta**. Next.\n", "- Alpha **beta**.\n  Next.\n"],
    ["**Alpha**\ncontinues.\n", "**Alpha** continues.\n"],
    ["Alpha\n**continues**.\n", "Alpha **continues**.\n"],
    ["Alpha.   **Next**.\n", "Alpha.\n**Next**.\n"],
  ]) {
    assert.equal(formatSentences(input, parse(input)), expected);
  }
  for (const [text, gap] of [
    ["- Alpha\n  **beta**.\n", "\n "],
    ["> Alpha\n> **beta**.\n", "\n> "],
    ["> Alpha\n    > beta.\n", "\n    > "],
  ]) {
    for (const part of ["\n", gap]) {
      const bad = { ...split(text, part, " "), kind: "join" };
      refused(text, [bad], apply(text, bad));
    }
  }
});

test("only declared soft joins may cross a protected expression, preserving the next literal", () => {
  for (const eol of ["\n", "\r\n"]) {
    const first = "$x +" + eol + "y$";
    const last = "$x  +  y$";
    const text = "First " + first + ". Next " + last + "." + eol;
    const edit = { ...split(text, eol, " "), kind: "join" };
    const expected = apply(text, edit);
    const proof = verifySentenceEdits(
      text,
      parse(text),
      [edit],
      expected,
      eol,
      true,
    );
    assert.deepEqual(
      proof.ranges.map(({ start, end }) => text.slice(start, end)),
      [first, last],
    );
    const forged = split(text, "  ", eol);
    for (const bad of [
      forged,
      { ...forged, kind: "join", replacement: " " },
      { ...edit, kind: "split", replacement: eol },
    ]) {
      refused(text, [bad], apply(text, bad), eol);
    }
  }
});

test("sparse position storage grows only on demand and retains full-page addressing", () => {
  const rows = new OffsetTable();
  assert.deepEqual(rows.pages, []);
  for (let n = 0; n < 4098; n++) {
    rows.add(n * 3, n * 3 + 2, n % 4);
    if (n === 0) assert.equal(rows.pages[0].byteLength, 48);
    if (n === 4) assert.equal(rows.pages[0].length, 24);
  }
  assert.deepEqual(
    rows.pages.map((page) => page.length),
    [6144, 6144, 6144],
  );
  for (let n = 0; n < rows.length; n++)
    assert.deepEqual(
      [0, 1, 2].map((field) => rows.at(n, field)),
      [n * 3, n * 3 + 2, n % 4],
    );
});
