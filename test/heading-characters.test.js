// SPDX-License-Identifier: AGPL-3.0-only
// Pin GitHub's character classification separately from runtime lowercasing.
import assert from "node:assert/strict";
import test from "node:test";
import { slug } from "github-slugger";
import { isHeadingCharacter } from "../src/heading-characters.js";

test("the heading alphabet retains combining marks and historical word characters", () => {
  for (const value of ["A", " ", "-", "_", "\u0301", "中", "Ⅳ", "‿", "𐐀"])
    assert.equal(isHeadingCharacter(value.codePointAt(0)), true, value);
  // U+1E290 was first assigned in Unicode 14. The anchor profile is frozen at 13.
  for (const value of ["\n", "\u00a0", ".", "—", "²", "☃", "🧭", "\u{1e290}"])
    assert.equal(isHeadingCharacter(value.codePointAt(0)), false, value);
});

test("every Unicode scalar receives the incumbent heading classification", () => {
  // Compare small chunks to keep failures local and retain every scalar in order.
  for (let start = 0; start < 0x110000; start += 512) {
    const characters = [];
    let actual = "";
    for (let point = start; point < start + 512; point++) {
      if (point >= 0xd800 && point <= 0xdfff) continue;
      const value = String.fromCodePoint(point);
      characters.push(value);
      if (isHeadingCharacter(point)) actual += point === 32 ? "-" : value;
    }
    assert.equal(
      actual,
      slug(characters.join(""), true),
      "Block U+" + start.toString(16),
    );
  }
});
