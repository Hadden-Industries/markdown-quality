// SPDX-License-Identifier: AGPL-3.0-only
import { isHeadingCharacter } from "./heading-characters.js";

/** Compute a heading's base anchor from its rendered text. */
function headingSlug(text) {
  const characters = [];
  for (const character of text.toLowerCase())
    if (isHeadingCharacter(character.codePointAt(0)))
      characters.push(character === " " ? "-" : character);
  return characters.join("");
}

/** Allocate unique heading anchors within one document, in source order. */
export function createHeadingAnchorAllocator() {
  const nextSuffixByAnchor = new Map();
  return (text) => {
    const base = headingSlug(text);
    let anchor = base;
    let suffix = nextSuffixByAnchor.get(base);
    if (suffix !== undefined) {
      // Other headings may already occupy suffixed anchors. Resume at the
      // previous search position because occupied anchors are never released.
      do {
        anchor = `${base}-${suffix}`;
        suffix++;
      } while (nextSuffixByAnchor.has(anchor));
      nextSuffixByAnchor.set(base, suffix);
    }
    nextSuffixByAnchor.set(anchor, 1);
    return anchor;
  };
}
