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
    [
      "!(*.draft).@(md|markdown)",
      ["guide.md", "guide.markdown", "guide.draft.md", "guide.draft.markdown"],
    ],
    [
      "!(*.draft).[mM][dD]",
      ["guide.MD", "guide.md", "guide.draft.md", "guide.draft.MD"],
    ],
    ["!(*a).md", ["draft.md", "a.md.md", "draft.md.md"]],
    ["!(*.md).md", ["a.md", "a.md.md", "a.md.md-x.md"]],
    ["!(*a).{md,txt}", ["a.md", "b.txt", "a.md-v.txt", "draft.md.md"]],
    ["{*.md,a/b/**}", ["a/b", "a/b/", "a/b/z", "draft.md"]],
    ["a/**/**/a.md", ["a/a.md", "a/.hidden/x/a.md", "a.md"]],
    ["a/**/*", ["a/.draft", "a/b/c"]],
    ["!*.md", ["a.md", "a.md/", "a.md/x.md"]],
    ["*.*", ["a.", ".md"]],
    ["*/*.md", ["a/a.md/"]],
    ["**/dir*/**", ["dir.md", "dir/", "docs/dir/sub/page.md"]],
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
      ["docs/.md", true],
      ["docs/README.MD", false],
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
    "**/[!]*.md",
    [
      ["docs/!important.md", true],
      ["docs/[!]important.md", true],
      ["docs/aimportant.md", false],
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
    ".*",
    [
      [".github/CONTRIBUTING.md", false, ".github/"],
      [".notes.md", true],
      ["docs/intro.md", false],
    ],
    [[".github/", true]],
  ],
  [
    "docs/?(.)README.md",
    [
      ["docs/.README.md", true],
      ["docs/README.md", true],
      ["docs/other/README.md", false],
    ],
  ],
  [
    "docs/file{.,-}draft.md",
    [
      ["docs/file.draft.md", true],
      ["docs/file-draft.md", true],
      ["docs/filedraft.md", false],
    ],
  ],
  [
    "!./draft.md",
    [
      ["draft.md", false],
      ["other.md", true],
    ],
  ],
  [
    "docs/[!]].md",
    [
      ["docs/a.md", true],
      ["docs/].md", false],
    ],
  ],
  [
    "docs/!(v?.draft).md",
    [
      ["docs/v12.draft.md", true],
      ["docs/v1.draft.md", false],
    ],
  ],
  [
    "docs/{draft,intro}/",
    [
      ["docs/draft/guide.md", false, "docs/draft/"],
      ["docs/review/guide.md", false],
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

test("documented bracket members match literal punctuation", () => {
  for (const [pattern, path] of [
    ["docs/[[]*.md", "docs/[draft.md"],
    ["docs/[]]*.md", "docs/]draft.md"],
    ["docs/[!]*.md", "docs/!draft.md"],
    ["docs/[*]*.md", "docs/*draft.md"],
    ['docs/["]*.md', 'docs/"draft.md'],
  ]) {
    const matches = compilePathPattern(pattern);
    assert.equal(matches(path), true, pattern);
    assert.equal(matches("docs/plain.md"), false, pattern);
  }
});

const rejectedPatterns = [
  '**/*"[draft]"*.md',
  "docs/README.md|docs/CHANGELOG.md",
  "docs/guide(notes).md",
  "!!*.md",
  "docs/[abc.md",
  "docs/[z-a].md",
  "docs/[].md",
  "docs/@(draft|ready.md",
  "docs/{*.markdown,*.md",
  "docs/file{1..5..2}.md",
  "docs/file{01..03}.md",
  "docs/file{3..1}.md",
  "docs/{draft,}.md",
  "docs/{../other,inside}/file.md",
  "docs/{one,../x}/file.md",
  "docs/{a,{b,c}}/file.md",
  "docs/[[:bogus:]].md",
  "**/*(?|draft).md",
  "**/!(?*.draft).md",
  'docs/*"📝example"*.md',
  "docs/@(draft|).md",
  "docs/@(draft|ready)+.md",
  "docs/@(draft|ready)?.md",
  "docs/[0-9]+-*.md",
  "**/*(!(*.test)).md",
  "x/@(a|**/b).md",
  "docs/!(**/draft/*.md)",
  "docs/**(.md|.markdown)",
  "docs/dir**/guide.md",
  "docs/***/guide.md",
  "**/!(*.draft).*.md",
  "**/+(a|aa).md",
  "**/+(doc|*).md",
  "**/+(*.draft).md",
  "docs/{**,README}.md",
  "docs/!(*.draft).!(txt)",
  "docs/!(*.draft)-!(private).en.md",
  "docs/!(*.draft)-!(private)-!(internal).en.md",
  "docs/!(*.draft).{md,html/index.md}",
  "docs/!(*.md).m{d,/index.md}",
  "docs/!(*.md).m{/index.md,d}",
  "docs/!(*.md).{md,m/index.md}",
  "docs/!(*.draft){.md,.}",
  "docs/!(*.draft).?(txt)",
  "?(docs){/guide.md,/index.md}",
  "docs/+(..|draft)/guide.md",
  "docs/*(sub)/guide.md",
  "docs/+(.)/guide.md",
  "docs/pre{**,archive}/guide.md",
  "docs/!(*.draft){.en,.fr}.md",
  "docs/!(v?.draft).en.md",
  "docs/{draft/,intro}/guide.md",
  "{C:/private/**,docs/**}",
  "docs/file{1..5..2,7}.md",
  "!./!draft.md",
  "!./../draft.md",
  "+(📝|📝📝).md",
];

for (const pattern of rejectedPatterns) {
  test(`V5 glob grammar rejects ${JSON.stringify(pattern)}`, () => {
    assert.throws(() => compilePathPattern(pattern), {
      code: "INVALID_PATTERN",
    });
  });
}

test("glob policy reports the invalid entry in each list before matching", () => {
  for (const list of ["include", "exclude"]) {
    const policy = { include: ["**/*.md"], exclude: [] };
    policy[list] = ["docs/accepted.md", "docs/{*.markdown,*.md"];
    assert.throws(() => createPathDecision(policy), {
      code: "INVALID_PATTERN",
      message: new RegExp(String.raw`\b${list}\[1\]`, "u"),
    });
  }
});

test("a complete negated extension can precede alternative directory separators", () => {
  const grouped = "docs/!(draft*).notes{/guide.md,/index.md}";
  const ordinary = "docs/!(draft*).notes/{guide.md,index.md}";
  for (const pattern of [grouped, ordinary]) {
    const oracle = picomatch(pattern, { dot: true });
    const select = createPathDecision({
      include: ["**/*.md"],
      exclude: [pattern],
    });
    for (const [file, excluded] of [
      ["docs/final.notes/index.md", true],
      ["docs/final.notes/guide.md", true],
      ["docs/draft.notes/index.md", false],
      ["docs/final.notes/readme.md", false],
    ]) {
      assert.equal(oracle(file), excluded);
      assert.equal(
        select(file, { explicit: true }).decision,
        excluded ? "excluded" : "selected",
      );
    }
  }
});

test("repeated alternatives and chained negations keep deterministic results", () => {
  const independent = "docs/!(draft*)-!(private*)";
  for (const name of ["guide-final.md", "draft-final.md", "guide-private.md"]) {
    const path = "docs/" + name;
    assert.equal(
      compilePathPattern(independent)(path),
      picomatch(independent, { dot: true })(path),
    );
  }
  const repeated = compilePathPattern("docs/" + "+(a|b*)".repeat(20) + "c.md");
  assert.equal(repeated("docs/" + "a".repeat(200) + "c.md"), true);
  assert.equal(repeated("docs/" + "a".repeat(200) + "x.md"), false);

  const chained = compilePathPattern("!(draft)/".repeat(20) + "*.md");
  assert.equal(chained("final/".repeat(20) + "x.md"), true);
  assert.equal(chained("final/".repeat(19) + "draft/x.md"), false);
});
