// SPDX-License-Identifier: AGPL-3.0-only
// These data sets retain their own licenses. See fixtures/sentence-boundaries/NOTICE.txt.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

function load(name, sha256) {
  const file = new URL(
    "./fixtures/sentence-boundaries/" + name + ".json.gz",
    import.meta.url,
  );
  const bytes = gunzipSync(readFileSync(file), {
    maxOutputLength: 1024 * 1024,
  });
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, name);
  return JSON.parse(bytes.toString("utf8"));
}

export const mdreflow = load(
  "mdreflow",
  "1ff749e2440fa8b959d8610d68576875b45c9de72e5eb5719719bdab3950b6f7",
);
export const gum = load(
  "en-gum",
  "721a18e6ca2b0156de7999c8665764b159e374bebd609dcfd12d174b76c1621a",
);

// Group on exact input bytes. Keep all source identifiers, even where an
// utterance recurs. Conflicting annotations must never silently pick a winner.
export function externalCases() {
  const byInput = new Map();
  function add(kind, id, input, output) {
    const prior = byInput.get(input);
    if (prior) {
      assert.equal(prior.expected.output, output, id);
      prior.origins.push(id);
    } else {
      byInput.set(input, {
        kind,
        id,
        input,
        expected: { output },
        stage: "sentence",
        ...(kind === "markdown" &&
          input.startsWith("+++\n") && {
            options: { syntax: { frontmatter: "toml" } },
          }),
        origins: [id],
      });
    }
  }
  for (const { name, input, expected } of mdreflow.pairs) {
    add("markdown", "mdreflow/" + name, input, expected);
  }
  for (const doc of gum.documents) {
    for (const paragraph of doc.paragraphs) {
      for (const row of paragraph) {
        const text = gum.texts[row.text] + "\n";
        add("single", "gum/" + row.id, text, text);
      }
    }
  }
  // Derived positives use actual neighboring sentences. Never cross a
  // document, paragraph or speaker change, or concatenate deduplicated text.
  for (const doc of gum.documents) {
    for (const paragraph of doc.paragraphs) {
      for (let i = 1; i < paragraph.length; i++) {
        const left = paragraph[i - 1],
          right = paragraph[i];
        if (left.speaker !== right.speaker) continue;
        const a = gum.texts[left.text],
          b = gum.texts[right.text];
        add(
          "pair",
          "gum/" + left.id + "+" + right.id,
          a + " " + b + "\n",
          a + "\n" + b + "\n",
        );
      }
    }
  }
  return [...byInput.values()];
}
