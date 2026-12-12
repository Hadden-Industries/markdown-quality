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
    ["!a|b", ["a", "b", "c", "a|b"]],
    ["a|b", ["a", "b", "c", "a|b"]],
    ["!*.md", ["a.md", "a.md/", "a.md/x.md"]],
    ["*.*", ["\na.md", "a.\nmd", "a.", ".md"]],
    ["*/*.md", ["\na/a.md", "a/\n.md", "a/a.md/"]],
    ["**/!(*.draft).md*", ["guide.drafts.md", "guide.draft.md", "guide.md"]],
    ["!(**/temp/*).md", ["docs/temp/.md/a.md", "docs/new/notes.md"]],
    ['docs/"a"*', ["docs/a", "docs/abc", "docs/a.md"]],
    ["**/+(+(a)).md", ["docs/a.md", "docs/+(+(a)).md"]],
    ["**/dir*/**", ["dir.md", "dir/", "docs/dir/sub/page.md"]],
    ['**/*"draft"*.md', ["docs/other.md", "docs/.md", "docs/[abc].md"]],
    ['**/*"drafting"*.md', ["docs/other.md", "docs/draft.md"]],
    ['**/*"x"*.md', ["docs/file.md", "docs/.md", "docs/[.md"]],
    ['**/*"abcd"*.md', ["docs/.md", "docs/file.md"]],
    ['**/file*"[draft]"*.md', ["docs/file[draft].md", "docs/file[draft]x.md"]],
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

// Each file records a direct match and, where different, the exact exclusion
// subject. The remaining subjects exercise directory and extension probes.
const scopeCases = [
  [
    "docs/*/**",
    [
      ["docs/intro.md", false],
      ["docs/chapter/intro.md", true],
    ],
    [["docs/chapter/", true]],
  ],
  [
    "*/**",
    [
      ["README.md", false],
      ["docs/README.md", true],
    ],
  ],
  [
    "docs/**",
    [
      ["docs/intro.md", true],
      ["docset/intro.md", false],
    ],
    [
      ["docs", true],
      ["docs/", true],
    ],
  ],
  [
    "{**/generated/**,**/dist/**}",
    [
      ["pkg/site/dist/doc.md", true],
      ["pkg/site/generated/doc.md", true],
      ["pkg/site/distance/doc.md", false],
    ],
  ],
  [
    "{**/*.md,**/*.markdown}",
    [
      ["docs/api/index.md", true],
      ["docs/api/index.markdown", true],
      ["index.md", false],
    ],
    [["docs/api/index.\0", false]],
  ],
  [
    "x/@(a|**/b).md",
    [
      ["x/a.md", true],
      ["x/b.md", false],
      ["x/p/b.md", true],
      ["x/p/q/b.md", false],
    ],
  ],
  [
    "draft*",
    [
      ["drafts/guide.md", false],
      ["draft-notes.md", true],
    ],
    [["drafts/", false]],
  ],
  [
    "**/*.generated.md",
    [
      ["docs/file.generated.md/a.md", false, "docs/file.generated.md/"],
      ["docs/file.generated.md", true],
    ],
    [["docs/file.generated.md/", true]],
  ],
  [
    "docs/*?(.md)",
    [
      ["docs/sub/guide.md", false],
      ["docs/a.md", true],
    ],
    [["docs/", false]],
  ],
  [
    "**/*.md",
    [
      ["docs/\na.md", false],
      ["docs/a\n.md", true],
      ["docs/.md", true],
    ],
  ],
  [
    "**/+(doc|docs).md",
    [
      ["guide/docs.md", true],
      ["guide/docdocs.md", true],
      ["guide/docus.md", false],
    ],
  ],
  [
    "**/+(ab|abc).md",
    [
      ["guide/abc.md", true],
      ["guide/ababc.md", true],
      ["guide/abcd.md", false],
    ],
  ],
  [
    "**/+(doc|*).md",
    [
      ["guide/other.md", false],
      ["guide/doc.md", false],
      ["guide/+(doc|*).md", true],
    ],
  ],
  [
    "**/*(!(*.test)).md",
    [
      ["guide/a.md", false],
      ["guide/a.test.md", false],
      ["guide/*(!(*.test)).md", true],
    ],
  ],
  [
    "**/!(*.draft).@(md|markdown)",
    [
      ["guide.drafts.md", true],
      ["guide.draft.md", false],
      ["docs/guide.drafts.markdown", true],
      ["docs/guide.draft.markdown", false],
    ],
  ],
  [
    "**/!(*-generated).[mM][dD]",
    [
      ["docs/a-generated.MD", false],
      ["docs/a-generated.md", false],
      ["docs/a-generated-x.Md", true],
      ["docs/a.MD", true],
    ],
    [["docs/a.\0", false]],
  ],
  [
    "docs/!(**/draft/*.md)",
    [
      ["docs/a/draft/a.md", false, "docs/"],
      ["docs/a/final.md", true],
    ],
    [
      ["docs/draft/a.md", true],
      ["docs/a/draft/", true],
    ],
  ],
  [
    '**/"[draft]"*.md',
    [
      ["docs/[draft]intro.md", true],
      ["docs/dintro.md", false],
    ],
  ],
  [
    "**/[!]*.md",
    [
      ["docs/!important.md", true],
      ["docs/[!]important.md", true],
      ["docs/aimportant.md", false],
    ],
  ],
  [
    "**/guide(s)?.md",
    [
      ["guide.md", true],
      ["guides.md", true],
      ["guides1.md", false],
    ],
  ],
  [
    "**/[0-9]+-*.md",
    [
      ["docs/01-guide.md", true],
      ["docs/0-guide.md", true],
      ["docs/aa-guide.md", false],
    ],
  ],
  [
    "**/[0-9].md",
    [
      ["docs/[0-9].md", false],
      ["docs/2.md", true],
    ],
  ],
  [
    "**/[!abc].md",
    [
      ["docs/[!abc].md", false],
      ["docs/z.md", true],
      ["docs/a.md", false],
    ],
  ],
  [
    "**/[ab].md",
    [
      ["docs/[ab].md", true],
      ["docs/b.md", true],
      ["docs/z.md", false],
    ],
  ],
  [
    "**/draft(*.md",
    [
      ["docs/draft(1).md", true],
      ["docs/draft1).md", false],
      ["docs/draft(.md", true],
    ],
  ],
  [
    "docs/README.md|docs/CHANGELOG.md",
    [
      ["docs/README.md", true],
      ["docs/CHANGELOG.md", true],
      ["docs/sub/README.md", false],
    ],
  ],
  [
    ".*",
    [
      [".github/CONTRIBUTING.md", false, ".github/"],
      [".notes.md", true],
      ["docs/intro.md", false],
    ],
    [[".github/", true]],
  ],
  [
    "docs/{*.markdown,*.md",
    [
      ["README.md", false],
      ["docs/README.md", false],
      ["docs/{intro.markdown,page.md", false],
      ["docs/{*.markdown,*.md", true],
    ],
  ],
  [
    "**/!(*.draft).*.md",
    [
      ["docs/page.draft.md", false],
      ["docs/page.open.md", true],
    ],
  ],
  [
    "!(**/draft).en.md",
    [
      ["docs/draft.en.md", true],
      ["docs/report.en.md", true],
      ["docs/draft.en.markdown", false],
    ],
  ],
  [
    "docs/[0-9]+?*.md",
    [
      ["docs/intro.md", false],
      ["docs/01-intro.md", true],
    ],
  ],
  [
    "docs/+(draft-)?*.md",
    [
      ["docs/intro.md", false],
      ["docs/draft-intro.md", true],
      ["docs/draft-draft-intro.md", true],
    ],
  ],
  [
    "docs/**(.md|.markdown)",
    [
      ["docs/sub/intro.md", false, "docs/"],
      ["docs/intro.md", true],
      ["other/intro.md", false],
    ],
    [["docs/", true]],
  ],
  [
    "docs/@(**|archive).md",
    [
      ["docs/archive/notes.md", false],
      ["docs/notes.md", true],
      ["docs/archive.md", true],
    ],
  ],
  [
    "docs/**|README.md",
    [
      ["docs/sub/intro.md", false, "docs/"],
      ["docs/intro.md", true],
      ["README.md", true],
      ["other/README.md", false],
    ],
  ],
  [
    "docs/{**/**,README.md}",
    [
      ["docs/intro.md", false],
      ["docs/README.md", true],
      ["docs/api/intro.md", true],
    ],
    [
      ["docs/", false],
      ["docs/api/", true],
    ],
  ],
  [
    "**/*(?|draft).md",
    [
      ["docs/draft.md", true],
      ["docs/predraft.md", true],
      ["docs/other.md", false],
    ],
  ],
  [
    "!!*.md",
    [
      ["\nnotes.md", true],
      ["notes.md", true],
      ["draft/notes.md", false],
    ],
  ],
  [
    '**/*"[draft]"*.md',
    [
      // The pinned implementation uses different separator classes on
      // Windows and POSIX, even when the path uses forward slashes.
      ["docs/file[draft].md", process.platform !== "win32"],
      ["docs/file[d.md", process.platform !== "win32"],
      ["docs/file.md", false],
    ],
  ],
];

for (const [pattern, files, subjects = []] of scopeCases) {
  test(`matcher and selection preserve ${JSON.stringify(pattern)}`, () => {
    const oracle = picomatch(pattern, { dot: true });
    const matches = compilePathPattern(pattern);
    const include = createPathDecision({ include: [pattern], exclude: [] });
    const exclude = createPathDecision({
      include: ["**/*.md"],
      exclude: [pattern],
    });
    for (const [path, direct, matchedPath = direct ? path : null] of files) {
      const label = JSON.stringify({ pattern, path });
      assert.equal(oracle(path), direct, `oracle ${label}`);
      if (matchedPath !== null)
        assert.equal(oracle(matchedPath), true, `exclusion subject ${label}`);
    }
    for (const [subject, expected] of subjects)
      assert.equal(
        oracle(subject),
        expected,
        `oracle ${JSON.stringify({ pattern, subject })}`,
      );
    for (const [path, direct, matchedPath = direct ? path : null] of files) {
      assert.deepEqual(
        {
          direct: matches(path),
          include: include(path),
          exclude: exclude(path, { explicit: true }),
        },
        {
          direct,
          include: {
            path,
            decision: direct ? "selected" : "not-included",
            pattern: null,
            matchedPath: null,
          },
          exclude: {
            path,
            decision: matchedPath === null ? "selected" : "excluded",
            pattern: matchedPath === null ? null : pattern,
            matchedPath,
          },
        },
        JSON.stringify({ pattern, path }),
      );
    }
    for (const [subject, expected] of subjects)
      assert.equal(
        matches(subject),
        expected,
        JSON.stringify({ pattern, subject }),
      );
  });
}

test("repeated alternatives and chained negations keep deterministic results", () => {
  const repeated = compilePathPattern("docs/" + "+(a|b*)".repeat(20) + "c.md");
  assert.equal(repeated("docs/" + "a".repeat(200) + "c.md"), true);
  assert.equal(repeated("docs/" + "a".repeat(200) + "x.md"), false);

  const chained = compilePathPattern("!(*draft).".repeat(20) + "md");
  assert.equal(chained("final.".repeat(20) + "md"), true);
  assert.equal(chained("final.".repeat(20) + "txt"), false);
});
