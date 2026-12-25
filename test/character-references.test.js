// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parseFragment } from "parse5";
import {
  decodeReferences,
  decodeMarkdown,
  readCharacterReference,
} from "../src/character-references.js";
import { references } from "../src/named-references.js";

test("the complete HTML alphabet preserves legacy names only in their admitted contexts", () => {
  const names = Object.keys(references);
  assert.equal(names.length, 2231);
  const text = names.join(" ");
  const html = parseFragment(text).childNodes[0].value;
  assert.equal(decodeReferences(text, "html"), html);
  const markdown = fromMarkdown(text).children[0].children[0].value;
  assert.equal(decodeReferences(text), markdown);
  assert.deepEqual(readCharacterReference("🎉&NotEqualTilde;!", 2), {
    value: "≂̸",
    end: 17,
  });
  for (const value of [
    "&amp=1",
    "&amp",
    "&notin",
    "&not;in",
    "&copy99",
    "&bogus;",
    "&amp;lt;",
    "&amp&lt;",
    "&#128;",
    "&#x0000061",
  ]) {
    const element = parseFragment('<a id="' + value + '">').childNodes[0];
    assert.equal(
      decodeReferences(value, "attribute"),
      element.attrs[0].value,
      value,
    );
  }
});

test("Markdown escapes and numeric references decode once with scalar and digit limits", () => {
  const value =
    "&#0; &#1; &#13; &#128; &#xFFFF; &#x1FFFF; &#xFFFE; &#x20; &#x85; &#x80; &#127; &#xD800; &#1114112; &#x0000061; &#00000065; &#x000061; &amp; &amp";
  assert.equal(
    decodeMarkdown(value),
    fromMarkdown(value).children[0].children[0].value,
  );
  assert.equal(
    decodeMarkdown("\\&amp; &amp;copy; \\\\&copy;"),
    "&amp; &copy; \\©",
  );
  assert.equal(decodeReferences("&#" + "9".repeat(90000) + ";", "html"), "�");
  assert.equal(
    decodeReferences("&#x80; &#128; &#0; &notin", "html"),
    "€ € � ¬in",
  );
});
