// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import picomatch from "picomatch";
import { createPathDecision, markdownPathPredicate } from "../src/documents.js";
import { compilePathPattern } from "../src/path-pattern.js";

const cases = [
  ["**/*.md", ["a.md", ".a.md", ".hidden/a.md"], ["a.MD", "a.mdx"]],
  ["docs/**/a?.md", ["docs/ab.md", "docs/.draft/ab.md"], ["docs/a.md"]],
  ["docs/*/a.md", ["docs/.draft/a.md"], ["docs/a.md", "docs/x/y/a.md"]],
  ["{README,docs/intro}.md", ["README.md", "docs/intro.md"], ["readme.md"]],
  ["docs/**/file{1..3}.md", ["docs/file2.md"], ["docs/file4.md"]],
  ["docs/[!a-c].md", ["docs/z.md"], ["docs/a.md", "docs/b.md", "docs/z/x.md"]],
  ["docs/[*]/x.md", ["docs/*/x.md"], ["docs/a/x.md"]],
  [
    "docs/@(draft|review).md",
    ["docs/draft.md", "docs/review.md"],
    ["docs/drafts.md"],
  ],
  ["docs/+(a|b).md", ["docs/abba.md"], ["docs/r.md"]],
  [
    "docs/?(pre-)view.md",
    ["docs/view.md", "docs/pre-view.md"],
    ["docs/pre-pre-view.md"],
  ],
  [
    "docs/*(pre-)view.md",
    ["docs/view.md", "docs/pre-pre-view.md"],
    ["docs/pre.md"],
  ],
  [
    "docs/!(draft).md",
    ["docs/final.md"],
    ["docs/draft.md", "docs/draft.md.md"],
  ],
  ["!draft.md", ["final.md", "docs/draft.md"], ["draft.md"]],
  ["!!draft.md", ["draft.md"], ["final.md"]],
  ["docs/+(a|aa).md", ["docs/+(a|aa).md"], ["docs/aaaa.md"]],
];

test("document selection agrees with the pinned matcher and authored glob examples", () => {
  for (const [pattern, accepted, refused] of cases) {
    const oracle = picomatch(pattern, { dot: true });
    const select = createPathDecision({ include: [pattern], exclude: [] });
    for (const [paths, expected] of [
      [accepted, true],
      [refused, false],
    ]) {
      for (const path of paths) {
        const label = `${JSON.stringify(pattern)} against ${JSON.stringify(path)}`;
        assert.equal(oracle(path), expected, label);
        assert.equal(select(path).decision === "selected", expected, label);
      }
    }
  }
});

test("scope keeps first exclusion and ancestor provenance, literal opt-in and the suffix probe", () => {
  const select = createPathDecision({
    include: ["**/*", "**/*.{markdown,MD}", "LICENSE"],
    exclude: ["docs/draft/", "docs/**"],
  });
  assert.deepEqual(select("docs/draft/chapter.md"), {
    path: "docs/draft/chapter.md",
    decision: "excluded",
    pattern: "docs/draft/",
    matchedPath: "docs/draft/",
  });
  assert.equal(select("a.MD").decision, "selected");
  assert.equal(select("LICENSE").decision, "selected");
  assert.equal(select("COPYING").decision, "not-included");
  assert.equal(select("image.png").decision, "not-included");
  assert.equal(markdownPathPredicate(["**/*"])(".draft/image.png"), false);
  assert.equal(
    markdownPathPredicate(["**/*.markdown"])(".draft/a.markdown"),
    true,
  );
});

test("compiled patterns agree across directory subjects, negation, ranges, and the extension probe", () => {
  const cases = [
    ["docs/**", ["docs", "docs/", "docs/.draft/a.md", "docset"]],
    ["docs/**/", ["docs", "docs/", "docs/a/", "docs/a.md"]],
    ["docs/*/", ["docs/", "docs/a/", "docs/a/b/"]],
    ["**/*.md", [".md", ".a.md", "a/.draft.md", "a/b.md/", "a.\0"]],
    ["docs/*.md", ["docs/a.md/", "docs/a.md", "docs/a.\0"]],
    ["**/*", ["a.\0", ".draft/a.\0", "docs/"]],
    ["docs/[*]/x.md", ["docs/[*]/x.md", "docs/*/x.md", "docs/a/x.md"]],
    ["[a-z].md", ["[a-z].md", "a.md", "z.md", "A.md"]],
    ["[^a].md", ["[^a].md", "a.md", "z.md", "A.md"]],
    ["[[:alpha:]].md", ["z.md", "é.md", "1.md"]],
    ["!draft.md", ["!draft.md", "draft.md", "draft.md/", "docs/draft.md"]],
    ["./!draft.md", ["draft.md", "a.md", "docs/draft.md"]],
    ["!(draft)", ["draft", "draftx", "draft/"]],
    ["!(draft).md", ["draft.md", "draftx.md", "final.md"]],
    ["!(*a).md", ["draft.md", "a.md.md", "draft.md.md"]],
    ["!(*.md).md", ["a.md", "a.md.md", "a.md.md-x.md"]],
    ["!(*a).{md,txt}", ["a.md", "b.txt", "a.md-v.txt", "draft.md.md"]],
    ["@(draft|!(a)).md", ["draft.md", "a.md", "ab.md", "b.md"]],
    ["x/!(!(a)).md", ["x/a.md", "x/ab.md", "x/b.md"]],
    ["@(foo|!(a))", ["a", "ab", "foo", "a/"]],
    ["{*.md,a/b/**}", ["a/b", "a/b/", "a/b/z", "draft.md"]],
    ["a{1..5..2}.md", ["a1.md", "a2.md", "a3.md", "a4.md", "a5.md"]],
    ["a/**/**/a.md", ["a/a.md", "a/.hidden/x/a.md", "a.md"]],
    ["a/**/*", ["a/\n", "a/.draft", "a/b/c"]],
    ["*(a|aa).md", ["*(a|aa).md", "aaaa.md", ".md"]],
    ["+(aa|a).md", ["+(aa|a).md", "aaaa.md", "aa.md"]],
  ];
  for (const [pattern, paths] of cases) {
    const oracle = picomatch(pattern, { dot: true });
    const matches = compilePathPattern(pattern);
    for (const path of paths)
      assert.equal(
        matches(path),
        oracle(path),
        JSON.stringify({ pattern, path }),
      );
  }
});

test("repeated alternatives and chained negations keep deterministic results", () => {
  const repeated = compilePathPattern("docs/" + "+(a|b*)".repeat(20) + "c.md");
  assert.equal(repeated("docs/" + "a".repeat(200) + "c.md"), true);
  assert.equal(repeated("docs/" + "a".repeat(200) + "x.md"), false);

  const chained = compilePathPattern("!(*draft).".repeat(20) + "md");
  assert.equal(chained("final.".repeat(20) + "md"), true);
  assert.equal(chained("final.".repeat(20) + "txt"), false);
});
