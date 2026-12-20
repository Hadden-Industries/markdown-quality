// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/analysis.js";
import { protectOpaqueLiterals } from "../src/literal-protection.js";
import { formatSentences } from "../src/sentence-layout.js";
import {
  mappedEdits,
  verifySentenceEdits,
} from "../src/sentence-edit-verifier.js";
import {
  consumeLinePrefix,
  eligibleSourceGap,
  OffsetTable,
  paragraphs,
} from "../src/source-positions.js";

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
