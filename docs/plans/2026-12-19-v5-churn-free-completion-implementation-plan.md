# Markdown Quality v5.0.0 — Churn-Free Completion Implementation Plan

## Current direction for 30 December 2026

The [approved repository-owned qualification plan](2026-12-28-repository-owned-qualification-implementation-plan.md) supersedes incompatible checks throughout this document, including Slice 3B and QUAL-EXT.
Keep the 130 selected documents and 217 public files as historical evidence only.
Use the [revision 1 workloads](../performance-qualification.md#packed-and-hosted-qualification) for packed SDK checks and measure both on each reference lane.
Verify installed CLI selection, previews, writes and repeat behavior separately.
Keep the independent real-document comparison, authenticated archive readback and all applicable final reviews.
The retired 4.0.1 comparison requires no successor.
Earlier verdicts apply only to their recorded inputs.

**Date:** 19 December 2026 **Package:** `@hadden-industries/markdown-quality` `5.0.0` (`engines.node: ">=22.13.0"`, active repository pin `26.15.0`, zero runtime npm dependencies, 20 `devDependencies`) **Repository:** `C:\Users\maksy\GitHub\markdown-quality` **Branch:** `three-oh-five` **Baseline Commits:**
- Signed HEAD (formatter): `e0e1c6279c5c00b3e0aa25b345f1d02a27ac98a4` (`fix(formatter): Preserve source ownership through layout`, 2026-12-18)
- Signed qualification hold: `fa787a871e695c7f8181bc26c0fa3ba99139a921` (`fix(qualification): Verify the producing admission and retained writer`, 2026-12-18)

**Release State at Plan Authorship:** Held.
Security review has not started.
The 24-case reserved holdout panel remains sealed.
No commits had been pushed when this plan was written.
The [controlling revision of 23 December 2026](#controlling-revision-of-23-december-2026) is the current plan.
It builds on the [revision of 22 December](#controlling-revision-of-22-december-2026), whose Steps 1 to 8 are done.

This document is completely self-contained.
It records the verified state of the repository, the exact open defects, the root causes behind 203 commits of review churn, the formal architectural and specification decisions that resolve those causes, the exact files and symbols to change across three bounded milestones, all repository guardrails, and the verification and review exit criteria.

---

## Controlling Revision of 23 December 2026

**This section is the current plan for the remaining work.**
Steps 1 to 8 of the [revision of 22 December](#controlling-revision-of-22-december-2026) are done, and its decisions stand unless this section changes them.
This section replaces Step 9, adds to the review contract and wins wherever older text disagrees.
Six decisions change earlier approvals, and the maintainer accepted all of them on 23 December 2026.
Five more, RD-20 to RD-24, followed on 24 December 2026.
They are listed under [What the Maintainer Decided](#what-the-maintainer-decided).

### Where Things Stand Now

Steps 9.1 to 9.9 are done, and the candidate is frozen at signed `a8b0486e28d36d0820b2ceec4215592d18029ad1`.
Every local check passes there, and so does every hosted check.
The 13 findings of the [review](#step-99-review-once) are repaired.
The rule for template commands is [simpler](#after-the-check-of-the-repairs), and the last check of the reviewer left four [known limits](#known-limits), none of which changes a text.
The [final review and the freeze](#the-final-review-and-the-freeze) are done, and all sealed sets are open and passed.
The [security review](#the-security-review) is done as well, and its repairs are part of the candidate.
Only the merge and the publication remain, and both need the maintainer's approval.
[Step 9.7](#step-97-pass-all-local-checks) and [Step 9.8](#step-98-run-the-hosted-checks-early) list the results.
The sections up to the new decisions describe the state before these steps and the trial behind them.

### How to Finish

1. Stop repairing review findings one at a time.
   Each of the seven rounds fixed what the previous one reported and then found about as much again.
2. Replace the mechanisms behind those findings with a few short rules that leave doubtful text as written.
   This removes more code than it adds.
3. Protect formulas.
   The current head damages formulas in 39 real documents of the frozen set, and no check or review has noticed.
4. Let a program search for damage, and ask a reviewer once, at the end.
5. Run the hosted checks before that review, then freeze and release.

Items 2 and 3 were built and measured as a trial on 23 December 2026.
The results come first.
A second agent then rebuilt Steps 9.2 to 9.5 from this text alone and got the same results on the frozen set.
The finished code differs from the trial where the new checks, a comparison of every real document or a second reading showed a defect.
Each step below says where.

### Where Things Stood Before

| Area                | State at signed `0372742aa0f96aea63ebf7c9377d91f2b9af8c43`                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Steps 1 to 8        | Done. A second computer reproduced the totals of the frozen comparison exactly.                                             |
| Step 9, formatter   | Seven reviews, all with the verdict incorrect. They reported 13, 9, 7, 8, 10, 11 and 12 findings. The last twelve are open. |
| Step 9, publication | Not reviewed yet.                                                                                                           |
| Step 10             | Not started. Linux, the other Node versions and the packed limits are untested.                                             |
| Branch              | Sixteen signed commits after `dce9ecb`, all on GitHub. `main` is still at `bfea3a4`.                                        |

The next table formats the same 60,000 generated documents with each commit.
They mix prose with awkward raw HTML, and [Step 9.1](#step-91-add-the-missing-checks) says how they are made and judged.

| Commit    | What it is              | Documents whose page changes, per 100,000 |
| --------- | ----------------------- | ----------------------------------------: |
| `f876bf8` | Before the first review |                                     5,802 |
| `bd2c791` | First repair            |                                     5,802 |
| `8f7e663` | Second repair           |                                     5,747 |
| `60ab658` | Redesign                |                                     4,325 |
| `7378a4b` | Third repair            |                                     4,785 |
| `f510aab` | Fourth repair           |                                     4,678 |
| `0372742` | Fifth repair            |                                     1,822 |
| Trial     | The rules below         |                                         0 |

A longer search with the trial covered one million documents: 300,000 with awkward HTML, 300,000 with common HTML, 300,000 with formulas and 100,000 with other Markdown.
It found no changed page, damaged formula, unstable second format, crash or refusal.

| Frozen set, open part, 4,968 documents                                    | `0372742`          | Trial              |
| ------------------------------------------------------------------------- | ------------------ | ------------------ |
| Refusals, confirmed page changes, second-format changes, remaining errors | 0                  | 0                  |
| Documents with a damaged formula                                          | 39                 | 0                  |
| Sentence breaks that only Snapper makes                                   | 56                 | 57                 |
| Wrapped lines that only Snapper joins                                     | 341                | 344                |
| Authored breaks lost after a stop                                         | 3                  | 1                  |
| Sentence breaks that only v5 makes                                        | 22,044             | 22,019             |
| Blocks kept as written                                                    | 21 in 17 documents | 39 in 27 documents |

- In the held-back part the trial leaves 19 breaks and 121 joins to Snapper and loses no authored break.
  The four safety checks stay at zero there too.
- The 694 pinned comparisons and all 217 Markdown files in the two pinned public repositories give the same results with both.
- The full test suite passes with the trial, except for 35 expected results that the new rules change on purpose.
  They are listed under [Expected Test Changes](#expected-test-changes).
- The trial removes 207 net lines from `src` and formats the frozen set about 7% faster.
- All of this ran on Windows x64 with Node 26.15.0.

### Why the Reviews Did Not Converge

1. **The formatter imitates an HTML parser.**
   It must know which whitespace a browser keeps, and each construct that it reads differently is a P1 finding.
   An imitation always has one more gap.
2. **The repairs created findings.**
   Four inputs, rebuilt from the descriptions of the last P1 findings, change a page at `0372742`.
   Three of them gave the right result before the first review, and the repair at `f510aab` broke them.
   The fourth was fixed at `7378a4b` and broken again at `0372742`.
   A [2026 study](https://arxiv.org/abs/2609.10123) of repeated repairs by language models describes the same cycle, and [another](https://arxiv.org/abs/2607.05197) finds most of the gains in the first three or four rounds.
3. **Two stages decide the same line break.**
   The printer asks the sentence pass whether a line may join, and both must then agree after every tab, prefix and wrapper.
4. **The reviews looked at the wrong surface.**
   Six of the last twelve findings cannot reach a user, because a later check stops them or because they are in the comparison script.
   Damaged formulas in real documents went unseen, because both renderers in the gate treat a formula as plain text.
5. **A reviewer did the work of a program.**
   In 20 seconds a generator found 788 different inputs whose page changes at `0372742`, and two renderers confirmed each of them.

### New Decisions

#### RD-13: Format only where raw HTML is certain

The formatter never changes a word, only whitespace and Markdown markers.
Whitespace in prose matters only inside an element that keeps it, and only raw HTML can put prose into such an element.
So the formatter does not need to know what odd HTML means.
It only needs to know that nothing is left open.

The rule, as the guide should state it:

- Ordinary tags such as `<div>`, `<br>`, `<kbd>` and `<img>` do not affect the text around them.
- `code`, `iframe`, `math`, `noembed`, `noframes`, `noscript`, `pre`, `script`, `style`, `svg`, `textarea`, `title` and `xmp` keep their contents as written.
  Each must end in the paragraph or HTML block that starts it, with only inline tags in between.
- Formatting stops at the first block where that is not so, where a tag or comment is unfinished, where `<plaintext>` starts or where a `style` attribute sets `white-space`.
  That block and everything after it stay as written, and so does every footnote.
  The result says so once, as information.

This replaces the exemption for an unmatched `<code>` tag.
A browser [keeps such a tag open](https://html.spec.whatwg.org/multipage/parsing.html#the-list-of-active-formatting-elements) in the paragraphs that follow.
In a first sample at `0372742`, such tags caused about 94% of the page changes that two renderers confirmed.

The rule stops in 7 of the 4,968 open documents, in 4 of the 1,141 held-back ones and in 3 of 6,236 local ones.
All kept blocks together hold 0.11% of the text in the open part and 0.40% in the held-back part.
The obsolete `<listing>` element is left out on purpose, because the Rust book uses `<Listing>` as its own component on 64 pages.

#### RD-14: Keep every formula as written

RD-04 says that everything between two dollar signs stays as written.
Today that holds only inside one text node, so Markdown's own rules still reach into many formulas:

| Source                                        | Result at `0372742`                      | Cause                                                                                                  |
| --------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `$\{a\}_{k=1}^n$ and $\{b\}_{k=1}^n$`         | `$\{a\}*{k=1}^n$ and $\{b\}*{k=1}^n$`    | Markdown reads the text between the underscores as emphasis, and the printer writes emphasis with `*`. |
| `$$`, `a`, `=`, `b` and `$$` on five lines    | The heading `# $$ a` and the line `b $$` | Markdown reads `=` as a heading underline. The equals sign is lost.                                    |
| `1. & a` and `4. & b` between two `$$` lines  | `1. & a` and `2. & b`                    | Markdown reads a numbered list.                                                                        |
| `defined as:` with a line `$$…$$` right below | One line                                 | The sentence pass joins the soft break, so a display formula turns into an inline one.                 |

In the open part this changes 65 formulas in 32 documents and moves display formulas onto a text line in 12.
Together that is 39 documents, about 8% of those with formulas.
GitHub already misreads the first three shapes, so its page stays the same.
The sites that these documents come from read formulas first, and they would lose them.
Prettier [has the same kind of defect](https://github.com/prettier/prettier/issues/20199) and labels it a bug.

The rule:

- A paragraph with a pair of double dollars stays as written.
- So does a paragraph in which a formula contains anything but plain text, such as emphasis or a link.
  RD-04 decides which dollar signs pair, now applied to the whole paragraph.
- A heading or table with such a formula stays as written as a whole.
  So does every block that Markdown makes out of one display formula.
- No line break ends a formula for this rule, not even after a stop or a hard break.
  A site that reads formulas first does not stop there either.
  Such a break still ends the pair for the layout, as RD-04 and RD-15 say.

#### RD-15: Keep every line break after a stop

This replaces rule 2 of RD-05 and the words "a sentence end before the line break" in RD-04.

An authored line break stays when the last visible character before it is a sentence stop.
Closing marks, spaces, tags, comments and footnote references after the stop do not count.
What follows the break does not matter.
One exception remains from the guide: three periods directly before a lowercase letter can rejoin.
A formula ends at such a break.

The formatter no longer has to look ahead for the next visible word, which is where each round found another case.
Among the 4,968 open documents this leaves one more wrapped line.

#### RD-16: The printer never joins lines

Some lines stay prose only because they are indented, such as `- more text` eight columns in.
The printer now keeps four spaces in front of such a line, in every container and on every print.
It asks the parser's own `startsBlock`, so there is no second list of markers.
The sentence pass alone decides whether the line joins, and `Some text\n        - more text\n` still becomes `Some text - more text\n`.
In a block quote such a line now stays separate, as RD-07 already says for every other quoted line.

#### RD-17: Judge what a user can see

A review finding counts only if `format` or `check` shows it through the command line or the SDK, or if a release script shows it.
The printer, the sentence pass, the verifier and the comparison script called on their own do not count.
A defect in the comparison script counts only if it changes a total on the frozen set.

#### RD-18: Search with a program, review once

A page change is a property that a program can test, so a program should look for it.
[Black](https://github.com/psf/black/blob/main/scripts/fuzz.py) formats generated source every day and requires the same syntax tree and a stable second format.
[mdformat](https://mdformat.readthedocs.io/en/stable/users/installation_and_usage.html) compares the rendered page before and after unless the user turns that off.
If a search of `n` documents finds nothing, the true rate is [below 3 in `n`](<https://en.wikipedia.org/wiki/Rule_of_three_(statistics)>) with 95% confidence, for documents made the same way.

One review follows, over the formatter and the publication change together.
It does not have to come back empty.
[Step 9.9](#step-99-review-once) says what happens to a finding.

#### RD-19: Run the hosted checks before the last review

Nothing from this branch has run on Linux or on another Node version.
If those runs need a source change after the last review, that change needs another review.
CI starts when a pull request to `main` is marked ready for review, so open one as a draft and mark it ready before the review.

#### RD-20: Put no backslash after a lone number

A line with nothing but a number and a full stop, such as `38.` at the end of a wrapped sentence, keeps its characters.
Until `8f822fb` the printer wrote `38\.`, so that the line could not start a list.
GFM does not need that, because an empty list item cannot interrupt a paragraph.
The reference parser reads such a line the same with and without the backslash in 5,292 surroundings.
This replaces what older sections of this plan say about `2\.`, and a backslash that the author wrote still stays.

#### RD-21: Keep the boxes and tabs of other tools

MkDocs, Docusaurus and similar tools show some lines as a box or a tab, and GFM reads the same lines as prose and code.
Until `73e9bd1` the formatter joined these lines, as Snapper does, and the site then showed no box.
That broke the boxes in 350 of the 4,968 open documents, and now it breaks none in either part.

- A title such as `!!! note "Title"`, `??? note "Title"` or `=== "Tab"` on a line of its own stays as written, together with the indented text below it.
- A line that starts with `:::` stays alone and unchanged, and the text between two such lines is formatted.
- A list or quotation that contains a box of MkDocs stays as written as a whole.
  So does a block with a line of colons if the next line is indented by four more columns.
  Until RD-22 a list with any line of colons stayed as written, too.

The formatter does not read a MkDocs box as Markdown, because that needs a second parser.
The documentation of [Docusaurus](https://docusaurus.io/docs/markdown-features/admonitions) warns of the same damage by Prettier.
`mdformat` has separate add-ons that keep such boxes, for example for [MkDocs](https://pypi.org/project/mdformat-mkdocs/).

The kept blocks grow from 0.11% to 1.59% of the text in the open part, and from 0.40% to 1.69% in the held-back part.
About half of that is text that GFM reads as indented code, so the formatter never treated it as prose.
The maintainer therefore raised the limit under [When to Stop and Ask Again](#when-to-stop-and-ask-again) from 1% to 2%.

#### RD-22: Keep template commands and the lines around them

Jekyll, Hugo and similar tools replace commands such as `{% include a.md %}` and `{{ page.title }}` before Markdown reads the page.
Until `ce5b3c6` the formatter joined a line with only such a command to the text next to it, as Snapper does.
The included text then started inside a line, and link definitions below the command stopped working.

- A line with nothing but commands and HTML stays alone, and so do the link definitions right below it.
  The attribute lines of kramdown, such as `{:.note}`, count as commands and stay next to their block.
- If such a line, or a line of colons, stands outside the list or quote above it, it stays outside.
  In GitHub Docs such a line often inserts the next numbered step.
- No character of a command changes, and no line breaks inside it.
  Where Markdown reads a part of a command in another way, for example as a table row, the whole block stays as written.
- `check` accepts the link definitions below a command.
  It cannot see the labels that an included file defines, so such a site has to switch off `markdown/no-missing-label-refs`.

An independent check finds damaged commands in 1,981 of the 4,968 open documents at `ce5b3c6`, and in none now.
With the default settings 419 of them were written that way, and most of the others were refused because of missing labels.
By the rules the kept blocks stay at 1.59% of the text in the open part, and at 1.65% together with the blocks that a guard holds.
Snapper joins 9,485 of these lines, and one shared reason in the frozen comparison covers them all.
The external tool `mdreflow` expects the same result for Hugo.

The maintainer also decided to repair tables with HTML in a cell.
The printer measured each cell with the long marker that stands for a tag, so 149 tables in 82 open documents became too wide and did not line up.

#### RD-23: Format every list paragraph, and read `.NET` as a word

The gate compares the formatter with Snapper 0.11.9, so it cannot show a sentence end that both miss.
On 24 December 2026 the open documents were also formatted with Snapper 0.14.1, which finds more of them.
Inside the same pipeline it added 846 breaks in 327 documents that the formatter lacked, and two rules of the formatter explained 667 of them.

| Cause                                                                                         | Missed breaks |
| --------------------------------------------------------------------------------------------- | ------------: |
| A list paragraph behind a nested list, a code block or another block stayed as written        |           564 |
| A stop with a letter right behind it kept the whole paragraph, even for `.NET` and `0..N`     |           103 |
| Speech in directional quotation marks stays together, as RD-05 and the guide say              |            81 |
| Others, mostly a matter of taste such as references in brackets, and some mistakes of Snapper |            98 |

- Every paragraph of a list item is formatted, whatever block stands above it.
  The old rule copied the published release, and no harm was behind it.
- The dots of a name such as `.NET` and of a range such as `0..N` are no stops.
  A real missing space, as in `Stop!Then go.`, still keeps the paragraph as written and gives a notice.

Both changes add 648 breaks in 398 open documents and remove none.
Of these, 120 were read, and all are right.
Snapper 0.14.1 stays outside the gate, whose pinned version is 0.11.9.
Used alone, it damages boxes in 308 open documents and template commands in 1,999.

#### RD-24: Keep every character of a template command, even if more than 2% stays as written

The review of Step 9.9 found that the formatter still changed text inside template commands, and RD-22 had promised otherwise.
An exact comparison shows this in 212 of the 4,968 open documents at `9e0b074`, and in none now.
Nearly all of them are newsletters with one long command, whose lines joined.
In some of them `_don't_` became `*don't*`, too.
The earlier check missed this, because it folded spaces and line breaks and compared each Markdown block by itself, as the formatter did.

- A command with several lines keeps every block that it touches as written, also across blank lines.
  Nothing that Markdown finds in a page limits a command, not even code.
- Liquid, Jinja and Hugo each read the raw text in their own way, and the formatter keeps what any of them would read.
  Liquid ends a command at the first closer.
  Jinja skips a closer within quotation marks and has comments with `{#`.
  Hugo skips one within double quotation marks and backticks.
- Each opener counts by itself, whatever another command contains, because an example of an opener can stand in front of a real command.
- If a layout would change a command within one line, its block stays as written.
- The code between `{% highlight %}` and `{% endhighlight %}` stays as written, and so does code between two such shortcodes of Hugo.
  No open document contains this, and no review reported it.
- The check compares each command exactly and reads the document as a whole.

By the rules the kept blocks now hold 2.90% of the text in the open part and 3.02% in the held-back part.
The maintainer therefore raised the limit under [When to Stop and Ask Again](#when-to-stop-and-ask-again) from 2% to 3.5%.
That text belongs to the template tool, and no layout of it is certain to be safe.

### What the Maintainer Decided

The maintainer accepted the first six recommendations on 23 December 2026 and the last three on 24 December 2026.
The last column records what the alternative would have meant.
On the same day the maintainer approved every commit message, every push and pull of `three-oh-five` and every configuration change that these steps need.
The draft pull request of Step 9.8 is approved too, including marking it ready for review so that the hosted checks start.
A merge into `main` still needs approval.

| Decision                                                                                           | Outcome  | If declined                                                                                 |
| -------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------- |
| RD-13: stop formatting where raw HTML leaves something open, including after an unmatched `<code>` | Accepted | The formatter keeps imitating an HTML parser, and each gap is another P1 finding.           |
| RD-14: keep a whole paragraph as written when Markdown reaches into its formula                    | Accepted | Formulas on sites that read them before Markdown keep breaking.                             |
| RD-15: a line break after a stop always stays                                                      | Accepted | The lookahead stays, with a new finding for each thing that can follow a break.             |
| RD-17: only what `format` or `check` shows a user counts as a finding                              | Accepted | Internal functions and the comparison script keep producing blockers that no user can meet. |
| RD-18: one more review, which does not have to come back empty                                     | Accepted | Step 9 stays open, because the agreed review allowance is used up.                          |
| RD-19: open a draft pull request and run the hosted checks before that review                      | Accepted | Linux and the other Node versions are first tested when a repair costs another review.      |
| RD-20: put no backslash after a lone number                                                        | Accepted | The formatter keeps adding a backslash to ordinary text, in 12 open documents.              |
| RD-21: keep the boxes and tabs of other tools, even if more than 1% of the text stays as written   | Accepted | Sites built with MkDocs or Docusaurus lose their boxes, in 350 open documents.              |
| RD-22: keep template commands and the lines around them                                            | Accepted | Sites built with templates lose links and numbered steps, in up to 1,981 open documents.    |
| RD-23: format every list paragraph, and read the dots of `.NET` and `0..N` as part of a word       | Accepted | 398 open documents keep long lines, and a later version reformats them.                     |
| RD-24: keep every character of a template command, even if more than 2% of the text stays          | Accepted | The text inside commands changes in 212 open documents.                                     |

RD-16 needs no decision, because it gives the results that RD-06 and RD-07 already ask for.

### Order of the Remaining Work

| Step | Result                                                           | Needs             |
| ---- | ---------------------------------------------------------------- | ----------------- |
| 9.1  | The missing checks exist and fail on the current head (done)     | nothing           |
| 9.2  | Raw HTML rule (done)                                             | 9.1, RD-13        |
| 9.3  | The printer keeps indentation and never joins (done)             | 9.2               |
| 9.4  | Line breaks after a stop stay (done)                             | 9.3, RD-15        |
| 9.5  | Formulas stay as written (done)                                  | 9.4, RD-14        |
| 9.6  | The guide and the accepted differences match the rules (done)    | 9.5               |
| 9.7  | All local checks pass (done)                                     | 9.6               |
| 9.8  | Hosted checks pass on Linux and each supported Node (done)       | 9.7, RD-19        |
| 9.9  | One review of the formatter and the publication change (done)    | 9.8, RD-17, RD-18 |
| 10   | Freeze and release, as in [Step 10](#step-10-freeze-and-release) | 9.9               |

Do the steps one after another, because they edit the same files.
Make one signed commit for each step and update its tests in the same commit.
Start each step with failing examples.
Section 6 applies to all of them.

#### Step 9.1: Add the missing checks

**Done on 23 December 2026.**

- **Files:** `test/page-check.js` holds both checks, and `scripts/search-pages.mjs` holds the generators and the search.
  `test/formatter-properties.test.js`, `scripts/real-documents.mjs` and `test/real-documents.test.js` use them.
- **Page check:** it does not depend on a Markdown renderer.
  The two renderers in the gate disagree about some lists, and neither reads formulas.
  1. The project's parser reads the document, and each node becomes the HTML that GFM defines for it.
     Raw HTML stays unchanged, and the footnotes come at the end.
  2. This happens twice: once as it is, and once with `&lt;` in place of the `<` of each tag that [GFM filters](https://github.github.com/gfm/#disallowed-raw-html-extension-).
  3. `parse5` reads both, and the check lists the elements, attributes, comments and text.
     Text counts exactly inside `code`, `iframe`, `noembed`, `noframes`, `noscript`, `plaintext`, `pre`, `script`, `style`, `textarea`, `title` and `xmp`, and inside an element whose `style` sets `white-space`.
     All other whitespace folds.
  4. The page is unchanged when both lists are the same before and after.
- **Formula check:** it looks for each formula of the source in the output and ignores spacing.
  A display formula also has to keep its dollars at the start or end of a line.
  The check judges only what is certain:
  - two single dollars that pair by the published rule and share no dollar with another pair;
  - double dollars that pair up within one block;
  - one pair of double dollars across several blocks without a blank line, when the first one starts a line.
- **Generators:** `fast-check` draws 4 to 15 fragments and shrinks each failure.
  The four kinds are awkward HTML, common HTML, formulas and other Markdown.
  RD-21 added a fifth, for boxes, and RD-22 a sixth, for template commands.
- **In `npm test`:** 2,000 documents of each kind with a fixed seed.
  A kind that still fails is marked `todo` with the step that repairs it, and that step removes the mark.
- **Long run:** `node scripts/search-pages.mjs <documents of each kind> <seed>`.
  Four million documents take less than ten minutes on 16 logical processors.
- **Box check, since RD-21:** it lists each box and tab with its lines and compares both lists.
  It finds the boxes in the source text, independently of the formatter.
- **Command check, since RD-22:** it lists each template command and each line that another tool reads on its own, with its place outside a list or a quote.
- **In the gate:** damaged formulas, boxes and commands count in both parts of the frozen set, and the gate requires zero.

On the unchanged formatter the checks fail as they should:

| Kind                       | Changed pages per 100,000 | Damaged formulas per 100,000 |
| -------------------------- | ------------------------: | ---------------------------: |
| Awkward HTML               |               about 1,700 |                            0 |
| Common HTML                |               about 1,100 |                            0 |
| Formulas                   |                         0 |                 about 53,000 |
| Other Markdown             |                         0 |                    about 400 |
| Frozen set, open part      |               0 documents |           92 in 39 documents |
| Frozen set, held-back part |               0 documents |           27 in 10 documents |

The formula check also found two gaps in the trial, which Step 9.5 closes:

- A formula inside a paragraph that consists of one bold, italic or linked text was not protected.
- A sentence break could put double dollars at the start of a line, and the next format then read a display formula there.

#### Step 9.2: Install the raw HTML rule

**Done on 23 December 2026.**

- **Tokens:** `src/html-fragment.js` is back at its state of `f876bf8`, with one new function, `rawTokens`.
  It reads one raw HTML value as a browser does and reports a tag or comment that the value does not finish.
- **Rule:** in `src/literal-protection.js`, `openLiteral` finds the first block where RD-13 stops formatting.
  `literalBlocks` keeps everything from there on, and `literalPairs` finds the elements that end in the paragraph that starts them.
  They replace `inlinePairs`, `literalOwners` and the search for overlapping intervals.
- **Audit:** `auditSentenceLayout` skips each kept block, so a run of kept blocks gives one finding.
  `diagnosticSource`, `diagnosticChildren`, `insideLiteral`, `literalIntervals`, `auditChildren` and the `literalRange` node type are gone.
- **Result:** these examples hold, and the search finds no changed page in either kind of HTML:

| Input                                                        | Result                                 |
| ------------------------------------------------------------ | -------------------------------------- |
| `> <!DOCTYPE html\n\nUse <code>first\nsecond</code> here.\n` | unchanged, one `info` finding          |
| `<pre><a title= </pre>\n\nfirst\nsecond\n`                   | unchanged, one `info` finding          |
| `Use <code> here.\n\nfirst\nsecond\n`                        | unchanged, one `info` finding          |
| `<script><pre></script>\n\nfirst\nsecond\n`                  | unchanged, one `info` finding          |
| `Use <code>first\nsecond</code> now. Then stop.\n`           | splits after `now.` and keeps the code |
| `<div title="a > b">\n\nfirst\nsecond\n`                     | joins the last two lines               |

#### Step 9.3: Keep indentation in the printer

**Done on 23 December 2026.**

- **Printer:** `indentMarkers` puts four spaces in front of each line of prose that could start or restyle a block at the margin.
  It runs on every text node outside headings and tables, and it replaces the escape for `>` in a quote.
- **Parser:** `needsIndent` answers that question with the parser's own `startsBlock` and its own test for the second row of a table, so there is no second list of markers.
  The prefix map stores offsets again, as it did at `f876bf8`.
- **Removed:** `indentedMarkers`, `acceptsJoin`, `approvedJoins`, `continuationIndent`, the `joins` arguments and the `sentenceView` option of the printer.
  The sentence pass alone decides whether a line joins.
- **Literal nodes:** a paired inline literal prints from the source text without its container prefix.
- **Indented code:** the printer drops the blank lines that the parser keeps at the end of a block without a fence.
  CommonMark leaves them out, and the guard then keeps the block as written.
- **Changed from the trial:** a comparison of every real document with the previous commit found two defects that the totals had hidden.
  - The trial indented a line with only colons.
    `:::` closes an admonition in Docusaurus and VuePress, and four spaces in front of it break the box.
    That happened in 41 open documents.
  - The trial skipped a line whose break directly follows styled text, a link or code.
    The guard then kept the whole paragraph as written.
- **Real documents:** four open documents differ from the previous commit.
  In one, list-like lines in a quote stay separate.
  In one, an indented code block stays as written.
  The other two contain MkDocs boxes, which stay as written since [RD-21](#rd-21-keep-the-boxes-and-tabs-of-other-tools).
- **Result:** these examples hold, a second direct print changes nothing, and the other three examples in RD-06 still pass:

| Input                              | Result                            |
| ---------------------------------- | --------------------------------- |
| `Some text\n        - more text\n` | `Some text - more text\n`         |
| `Stop.\n        - more text\n`     | `Stop.\n    - more text\n`        |
| `> a\n    - b\n`                   | `> a\n>     - b\n`                |
| `- a\n===\n`                       | `- a ===\n`                       |
| `one\n    > two\n`                 | `one > two\n`                     |
| `- [ ] Stop.\n        - more\n`    | `- [ ] Stop.\n          - more\n` |

#### Step 9.4: Keep line breaks after a stop

**Done on 23 December 2026.**

- **Rule:** `endsWithStop` says whether a text ends with a sentence stop once closing marks and invisible characters are left out.
  `protectedBreaks` carries that answer through a paragraph, past tags, comments and footnote references.
  A break stays when the answer is yes and the source character before the break is not the stop itself.
  The sentence pass already keeps a break directly after a stop.
- **Formulas:** `expressionGap` ends a formula at a break after a stop.
  It decodes the line first, so `&period;` counts as a stop.
- **Lookahead:** a comment or a footnote mark no longer borrows a word from behind a break that stays.
  Without this, `Ready! [^†]` above `Next.` got a second break, in front of the mark.
- **Changed from the trial:** the trial joined a line after an encoded stop or an encoded space, and it kept a whole paragraph as written where the lookahead and the rule disagreed.
- **Result:** these examples hold.
  All 22,640 combinations of 30 stops, 20 kinds of text around them, 5 containers and 8 following texts keep their break.

| Input                                          | Result    |
| ---------------------------------------------- | --------- |
| `He left.[^1]\n† Next word.\n\n[^1]: Note.\n`  | unchanged |
| `He asked “Why?”\nand left.\n`                 | unchanged |
| `Text <em>Stop!</em><a id="end"></a>\nNext.\n` | unchanged |
| `Wait...\nwhat happens next is unclear.\n`     | one line  |
| `The setting is **off by\ndefault** here.\n`   | one line  |

- **Real documents:** nine open documents differ from the previous commit, in ten places.
  In each one a break after a stop now stays where the author put it.

#### Step 9.5: Keep formulas as written

**Done on 23 December 2026.**

- **Paragraphs:** `isLiteralParagraph` keeps a paragraph as written if it has a pair of double dollars, or if a formula in it reaches past one text node.
  It replaces `displayLiteral`, whose name covered only display formulas.
  The printer, the sentence pass, the verifier and the mask already left such a paragraph alone.
- **Other blocks:** `splitFormulaBlocks` finds headings and tables with such a formula, and the blocks that Markdown makes out of one display formula.
  `literalBlocks` keeps them.
- **Guard:** a sentence break must not put double dollars at the start of a line where they then read as a display formula.
  The coordinator checks its result for that and keeps the block as written.
- **Changed from the trial:** the guard is new, and a formula inside a paragraph of one bold, italic, struck or linked text is now protected too.
- **Result:** these examples hold with LF and CRLF, and in lists, task items, quotes and footnotes no formula changes.
  A split display formula there keeps its whole top-level block, so other sentences in that block are not split either.

| Input                                                       | Result                                      |
| ----------------------------------------------------------- | ------------------------------------------- |
| `Let $\{a\}_{k=1}^n$ and $\{b\}_{k=1}^n$ be given.\n`       | unchanged                                   |
| `See $[u^k](\sigma_f\sigma_g)$ here.\n`                     | unchanged                                   |
| `$$\na\n=\nb\n$$\n\nAfter. More text.\n`                    | splits after `After.` and keeps the formula |
| `$$\n1. & a\n4. & b\n$$\n`                                  | unchanged                                   |
| `The sum is\n$$\na\n- b\n$$\n`                              | unchanged                                   |
| `Costs $$ here.\n\nOther text. More text.\n\nAnd $$ too.\n` | splits after `Other text.`                  |

- **Search:** 400,000 new generated documents show no harm.
- **Real documents:** no formula changes in either part of the frozen set.
  51 open documents differ from the previous commit.
  In most of them a formula gets its authored characters or lines back.
  In a few, a paragraph that names a token twice, such as `$NFTT`, stays as written because the two dollars pair.
- **Extended on 24 December 2026:** the repeated search of Step 9.7 found more cases, and `5c1c97f` and `8f822fb` close them.
  A formula was not recognized past a line that starts with a no-break space, past a stop at the end of a line or past a hard break.
  A line with nothing but a number and a full stop also got a backslash inside a formula, and since RD-20 it gets none anywhere.
  The formula check had excused the last three cases and is stricter now.
  No open real document changed.

#### Step 9.6: Update the guide and the accepted differences

**Done on 23 December 2026.**

- **Guide:** `docs/release-templates/consumer-guide.md.in` states the four rules, and `npm run sync:version` carried them into the guide.
  - "Wrapped lines" has the rule in RD-15.
  - "Raw HTML" is a new section with the rule in RD-13.
  - "Inline math and prices" has the rule in RD-14.
  - "When a break is safe" has the rule in RD-16.
- **Examples:** the test for the guide's examples now covers one example of each rule.
- **Accepted differences:** four entries are new, and two no longer occur.
  Three sample breaks have new judgments.

| Document       | Paragraph and offset | Kind              | Reason                                                                                    |
| -------------- | -------------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| `5d8cfbababec` | 2, 144               | `snapperJoin`     | The line ends with an omission in brackets, and RD-15 keeps the break.                    |
| `e225e779384c` | 7, 254               | `snapperJoin`     | Only stray quotation marks stand between the last stop and the break, and RD-15 keeps it. |
| `974fcb311f87` | 20, 138 and 71, 352  | `snapperJoin`     | Only a zero-width space stands between the last stop and the break, and RD-15 keeps it.   |
| `bebb0dfbd5dd` | 25, 79               | `authoredRemoval` | Removed, because the break after `dbg!` now stays.                                        |
| `06c79d13d84d` | 10, 677              | `authoredRemoval` | Removed, because the break now stays.                                                     |
| `f24561256760` | 16, 374              | sample            | Right.                                                                                    |
| `3e5276e1b0da` | 8, 295               | sample            | Right.                                                                                    |
| `6f29b400aae2` | 146, 21              | sample            | Wrong. The break separates an author from the title in a reference.                       |

The three differences in `b619358411ad` that the trial showed do not occur any more.

#### Step 9.7: Pass all local checks

**Done on 23 December 2026** at signed `58737f1bba8842db70f6072c62240e8706321f87`, on Windows x64 with Node 26.15.0 and npm 12.2.3.

| Check                                                                  | Result                                                                                       |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm run check:source`, `npm run check:architecture`, dependency graph | passed, 78 shipped modules, no new finding                                                   |
| `npm test`                                                             | 3,307 passed, 0 failed                                                                       |
| `node scripts/real-documents.mjs`                                      | passed in both parts, with no unexplained difference and no unjudged sample                  |
| `node scripts/search-pages.mjs 1000000 970001`                         | no harm in 4,000,000 generated documents, in less than five minutes                          |
| `node scripts/compare-formatters.mjs`                                  | 694 comparisons identical to `0372742`, with no success that only Snapper achieved           |
| All 217 Markdown files at the two pinned public commits                | same output and same findings as `0372742`, and these files include the 130 pinned documents |

| Frozen set                                                                | `0372742`, open | Now, open | `0372742`, held back | Now, held back |
| ------------------------------------------------------------------------- | --------------: | --------: | -------------------: | -------------: |
| Refusals, confirmed page changes, second-format changes, remaining errors |               0 |         0 |                    0 |              0 |
| Damaged formulas                                                          |              92 |         0 |                   27 |              0 |
| Sentence breaks that only Snapper makes                                   |              56 |        56 |                   19 |             19 |
| Wrapped lines that only Snapper joins                                     |             341 |       345 |                  121 |            121 |
| Authored breaks lost after a stop                                         |               3 |         1 |                    1 |              0 |
| Sentence breaks that only v5 makes                                        |          22,044 |    22,049 |                5,103 |          5,080 |
| Blocks kept as written                                                    |              21 |        38 |                   12 |             16 |

- `src` has 172 fewer lines than at `0372742`, and the open documents format about 5% faster.
- A second reading of the finished module found one more defect, which the short generated documents could not show.
  A paragraph or list with several hundred thousand parts crashed the search for formulas.
  `58737f1` repairs it and adds a test.
- The twelve findings of the last review, rebuilt from its report, behave as [the table below](#what-happens-to-the-twelve-findings) says.

**Repeated on 24 December 2026** at signed `66ca2e62c3a13485fd46c020429eb983208af0fc`, after the repairs of Step 9.8 and RD-20.
The results are the same, apart from these additions:

- The search with the new seed 980001 found one damaged formula in 4,000,000 documents, and 990001 raised one more alarm.
  [Step 9.5](#step-95-keep-formulas-as-written) says what followed.
  With the stricter check, the seeds 994001 to 998001 show no harm in 16,800,000 documents.
  After RD-20, the seeds 999001 to 1002001 show none in another 16,000,000 documents.
  The seed 1003001 then raised one false alarm, for a display formula at the start of a document, and `0a0b5f2` corrects the check.
  Since `66ca2e6` only this check, its test and this plan have changed.
- RD-20 changes 16 lines in 12 open documents, and each of them only loses its backslash.
- `npm test` passes 3,286 tests and fails none.
- `npm test` leaves out the JSON tests (`npm run test:json`) and the tests of the packed core, and the first hosted run failed there.
  A repeat of this step covers them too.
  `npm run check:qualification` runs both and writes to `dist`, so use a separate clone.
- Do not start `npm test` with `--silent`.
  npm hands that setting to the npm calls inside the tests, and two tests then miss their timing messages.

**Repeated again on 24 December 2026** at signed `f4abc7bf9f3a13fcba6875d9bb18fa896feb63d3`, after RD-21:

- `npm test` passes 3,294 tests and fails none, and every earlier test passes unchanged.
- The frozen comparison passes in both parts, and no box is damaged.
  Snapper now joins 372 lines that the formatter keeps apart, because 36 lines of colons stay alone.
- 20 places of the fixed sample are new: 17 are right, two are wrong and one is a matter of taste.
  One wrong kind is new, a break after `no.` in a reference such as `10, no. 3`.
  Nine open documents contain that text.
- The search now has five kinds of documents, so a full run covers 5,000,000.
  The seed 1200001 raised one false alarm, for a formula around an empty task box.
  With the corrected check, 1300001 found one damaged formula, behind a task box and several spaces.
  `9ce0a4f` keeps such a formula as written and adds both shapes to the generator, and 1400001 then shows no harm.
  Neither does 1500001 in another 2,000,000 documents.
- The pinned comparisons and all 217 public files give the same results as at `73e9bd1`.

**Repeated a third time on 24 December 2026** at signed `7b29eea8644dcb6cff84c559468c42dc18fe167a`, after RD-22 and the repair of tables:

- `npm test` passes 3,306 tests and fails none.
- The frozen comparison passes in both parts, with no new place in the fixed sample.
- The held-back part first showed one damaged command, and nobody looked at that document.
  A broader search with longer documents found more shapes, and after their repair the total is zero.
  The generator now contains these shapes, and `test/formatter-properties.test.js` lists them.
- That search also found two older gaps, a footnote inside a list behind open HTML and a formula whose last dollars Markdown reads as a link destination.
  `d312b3b` closes both.
- The search now has six kinds of documents, so a full run covers 6,000,000.
  The seed 2100001 found one more shape in three of them, a table with an unfinished command, and `7b29eea` closes it.
  The seed 2200001 then shows no harm.
- The pinned comparisons and all 217 public files give the same results as at `ce5b3c6`.

**Repeated a fourth time on 24 December 2026** at signed `c0966affbc9afa4c248c5e9df81a66e609f2d5d0`, after RD-23:

- `npm test` passes 3,307 tests and fails none.
- The frozen comparison passes in both parts, and nothing is damaged.
  54 places of the fixed sample are new, and all are right.
  47 stored exceptions are gone, because the shared reason of RD-22 had already replaced them.
- The kept blocks still hold 1.59% of the text in the open part, and no document keeps a different block.
- The seed 2500001 shows no harm in 6,000,000 generated documents.
- The pinned comparisons give the same results as at `929f0ee`.
  All 217 public files keep the same output, and two of them get fewer notices.

`9e0b074` then removes a value that only the old list rule read, together with its test in `test/literal-protection.test.js`.
All 6,109 real documents keep the same text and the same 347,526 findings, and `npm test` passes 3,306 tests and fails none.

Text that ends up in `docs/consumer-guide.md` belongs in `docs/release-templates/consumer-guide.md.in`.
`npm run sync:version` writes the guide from that template, and `npm run check:source` refuses a guide that differs.

**Repeated a fifth time on 24 December 2026** at signed `315b932c740dc3b6eaf30d9aa7e27601092c2fc2`, after the repairs of the review:

- `npm test` passes 3,313 tests and fails none.
- The frozen comparison passes in both parts with the stricter checks, and nothing is damaged.
- The search has the new shapes, and the seed 2800001 finds four rare cases in 6,000,000 generated documents, all of them with template commands.
- The pinned comparisons, the pinned OwlAPI and WebVOWL findings and the output of all 217 public files are the same as before.

**Repeated a sixth time on 25 December 2026** at signed `404a111eb54270356d1d398238bcc462dc5ddfa4`, after the simplification:

- `npm test` passes 3,321 tests and fails none.
- The frozen comparison passes in both parts, and nothing is damaged.
  The independent check of the commands now reads a page as each of the three tools does.
  All of these documents keep the same text and the same lines as written as at `19dd415`.
- The search shows no harm in 6,000,000 generated documents, half of them with the seed 3200001 and half with 4200001.
  The four earlier cases are gone.
- The pinned comparisons, the pinned OwlAPI and WebVOWL findings and the output of all 217 public files are the same as before.

**Repeated a seventh time on 25 December 2026** at the frozen `a8b0486`:

- `npm test` passes 3,326 tests and fails none.
  `npm run check:full` packed and installed the package at `9653c11` and passed 3,344.
- The frozen comparison passes in both parts, and all 6,109 real documents keep the same text and the same findings as at `404a111`.
- The search shows no harm in 6,000,000 generated documents, half of them with the seed 9200001 and half with 10200001.
  At `9653c11` the seeds 7200001 and 8200001 had found three rare cases among 1,000,000 templates and none among 5,000,000 other documents.
  None of their shapes occurs in an open document, and they are [known limits](#known-limits).
- The pinned OwlAPI and WebVOWL findings are the same as before.

If a later search finds something, leave that text as written, add its shape to the generator and start again with a new seed.
Do not teach the formatter to handle the case.
Check `node --version` before each run.
The proof tests accept only the pinned versions, and a package manager can upgrade Node unasked.

#### Step 9.8: Run the hosted checks early

**Done on 24 December 2026** with [pull request 56](https://github.com/Hadden-Industries/markdown-quality/pull/56), which is a draft again.

1. Push the branch, open a draft pull request to `main` and mark it ready for review once.
2. Repair what fails and repeat Step 9.7.
   Marking the pull request ready again starts the checks on the repaired commit.
3. Return the pull request to draft.
   Marking it ready again in Step 10 runs the same checks on the final commit.

| Run                                                                                  | Commit    | Result                                                                                 |
| ------------------------------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------- |
| [1](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51443378064)  | `03b15e1` | The reference job failed, so no other job started. The code scan reported 25 findings. |
| [2](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51448128172)  | `687819a` | Both repairs work. Each of the eight jobs passed all but one to three of 2,719 tests.  |
| [3](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51451968974)  | `ea9a5b9` | All 18 jobs pass, and the code scan reports no finding.                                |
| [4](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51458105762)  | `8f822fb` | All 18 jobs pass, and the code scan reports no finding.                                |
| [5](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51465931877)  | `66ca2e6` | All 18 jobs pass, and the code scan reports no finding. Repeated for RD-20.            |
| [6](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51496148009)  | `f4abc7b` | All 18 jobs pass, and the code scan reports no finding. Repeated for RD-21.            |
| [7](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51516708356)  | `13bba81` | All 18 jobs pass, and the code scan reports no finding. Repeated for RD-22.            |
| [8](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51523148588)  | `7b29eea` | All 18 jobs pass, and the code scan reports no finding. Repeated for the last shape.   |
| [9](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51552521975)  | `c0966af` | Both Node 26.15.0 jobs fail at the pinned OwlAPI findings. The code scan is clean.     |
| [10](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51593024506) | `9e0b074` | All 18 jobs pass, and the code scan reports no finding. Repeated for the new findings. |
| [11](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51639778458) | `315b932` | All 18 jobs pass, and the code scan reports no finding. Repeated for the review.       |
| [12](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51680069604) | `19dd415` | All 18 jobs pass. Repeated for the simplification.                                     |
| [13](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51686637037) | `404a111` | All 18 jobs pass, and the code scan reports no finding. Repeated for the last repairs. |
| [14](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51716129926) | `9653c11` | All 18 jobs pass, and the code scan reports no finding. Repeated for the first freeze. |
| [15](https://github.com/Hadden-Industries/markdown-quality/actions/runs/51727044015) | `a8b0486` | All 18 jobs pass, and the code scan reports no finding. This is the final candidate.   |

##### The pinned OwlAPI findings

The hosted check compares every finding in two public repositories with a pinned list, and the maintainer approves each change to it.
For OwlAPI, `f202c3b` pinned 17 layout findings and eight notices that a list paragraph was kept as written.
RD-23 removes the rule behind these notices, so run 9 refused the shorter list.

The maintainer approved the new list on 24 December 2026, and `3f3b3cc` pins it.
The total falls from 5,854 to 5,846.
All 5,829 frozen findings stay in order, WebVOWL is unchanged, and the formatter writes both affected files exactly as before.

At the maintainer's request only the affected checks ran again, on Windows with Node 26.15.0:

- The check that had failed passes for both repositories.
- So does each test that reads one of the five changed files: 259 in 13 JavaScript files, six for the JSON tools and 43 in Python.

No separate hosted job covers only this check on a branch.
To run it locally before a push that changes findings, extract both repositories at their pinned commits and start `python scripts/qualify-performance.py --correctness-only`.

None of the defects that these runs found is in the rules of Steps 9.2 to 9.5.

- **A memory limit.**
  `npm run format:json` may use a fixed amount of memory, and the frozen list of real documents needs more than that.
  `06c38d3` raises the limit from 128 to 256 MiB.
- **The code scan.**
  Three findings were in shipped code and 22 in tests, all false alarms.
  `scripts/qualify-release-security.js` still refuses any finding for the released source, and a dismissed alert counts too.
  `4311091` and `687819a` therefore write these lines in a form that the scan can follow, without a change in behaviour.
  GitHub also shows a summary named `CodeQL`.
  In run 4 it says "neutral", because GitHub made it before the JavaScript scan had uploaded its result.
  The release script reads the three results themselves.
- **Four tests that assumed something about the machine.**
  One compared a short Windows path with the long one, one expected the engine to start within a millisecond, and two started a script in a way that Node 22.23.5 does not support.
  `ea9a5b9` repairs the tests, and the code under test did not have to change.

The packed core stays far below its limits of 30 seconds and 512 MiB.
Its slowest run took 8.7 seconds and 336 MiB, on Linux with OwlAPI, and all expected findings match.

Leave the open dependency updates for `main` until 5.0.0 is out, because each merge forces another rebase under RD-11.

#### Step 9.9: Review once

The review covers the net change from `dce9ecb` to the commit that passed Steps 9.7 and 9.8, including the publication change of Step 8.
It follows the [review contract](#review-contract) with these changes:

1. A finding blocks only if a script reproduces it through `format` or `check`, or through a release script, and it is one of the harms that the contract lists.
2. The review does not have to come back empty.
   Record every other finding as a known limit and close it.
3. For a blocking finding in the formatter, leave that text as written, add its shape to the generator and repeat Step 9.7.
   For one in the publication scripts, repair it or cover it with the recovery table in RD-08.
4. The reviewer then checks those repairs once.
   If that check finds another blocking defect, stop for the maintainer.

**Reviewed on 24 December 2026.**
Codex reviewed `dce9ecb` to `9e0b074` with `gpt-6.3-astra` at `max` effort in one read-only session.
Its transcript shows all 25,626 changed lines that are not blank, apart from the frozen list of real documents, which is the same as at `f876bf8`.
It reported 13 findings, all of them reproduced, and `03a3007` and `315b932` repair them:

| Finding                                                                             | Repair                                                                                   |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A `<![CDATA[` section in a graphic hides an apparent end tag                        | Formatting stops there.                                                                  |
| A CSS escape spells `white-space` in another way                                    | Formatting stops at a `style` attribute with a backslash.                                |
| Double dollars behind an even run of backslashes count as escaped                   | Only an odd run escapes a dollar.                                                        |
| A line with only `>` within a display formula counts as blank                       | Hold what either reading finds.                                                          |
| Spaces inside a template command fold                                               | RD-24                                                                                    |
| A template command across several blocks is formatted                               | RD-24                                                                                    |
| A reference to a footnote that stays as written reads as plain text                 | The block that refers to a kept definition stays as written, too.                        |
| A cancelled staging job without a runner blocks each further staging                | Such a job made no request. Without this, a new run was refused as well.                 |
| A rerun is refused, because its stage inventory is older than the failed attempt    | `docs/release-operations.md` says to start a new run with a fresh inventory. That works. |
| Two spaces in the title of a Docusaurus box fold                                    | A line of colons keeps every space, or its block stays as written.                       |
| A label without a destination counts as defined, and one below the label as missing | Read the whole definition, over several lines.                                           |
| The search for the title of a box takes minutes in a 2 MB document                  | Look back only as far as the line can match.                                             |
| `".NET"` in quotation marks gives a notice                                          | The dot can follow a quotation or emphasis mark.                                         |

The independent checks had the same blind spots as the formatter for six of these, so they are stricter now.
They read escapes and quote markers on their own, compare commands exactly and look for sentence errors that remain after formatting.
The last one showed an older defect, an error that remained next to unfinished HTML at the end of a list, and that is repaired, too.

##### After the check of the repairs

Codex checked the repairs once, with the same settings and complete coverage.
It confirmed that all 13 findings are resolved and reported eleven more, and all of them reproduce.
None of the eleven occurs in any of the 4,968 open documents.

| Cause                                                                                  | Findings |
| -------------------------------------------------------------------------------------- | -------: |
| The search for commands leaves out Markdown code and HTML, or ends a command too early |        4 |
| Definitions that go on in further lines, which only that repair accepted               |        4 |
| An escaped dollar in front of double dollars                                           |        1 |
| An attribute line that stays as written loses the block below it                       |        1 |
| One notice for each kept block uses up the limit of 1,000 findings                     |        1 |

The fifth condition under [When to Stop and Ask Again](#when-to-stop-and-ask-again) was therefore met, and the first two causes return as a family.
Item 6 of the [review contract](#review-contract) then asks for a narrower rule, and the maintainer chose this one on 24 December 2026:

1. Read commands in the raw text as template tools do, without Markdown.
   Keep every block that any reading touches over several lines.
2. Accept a definition below a command only if it is complete in its own line.
   Any other one keeps its block as written, and `check` reports it.
3. Repair the other three findings, two gaps in the independent checks and the four cases of the search.
4. Have the reviewer check this simplification once more.
   After that, a finding that occurs in no real document becomes a known limit.

`06485b6` and `19dd415` contain this change.
At most 100 notices now name kept blocks, and the last one covers the rest.

**Checked on 25 December 2026.**
Codex read every changed line from `315b932` to `19dd415` and confirmed that all eleven findings are resolved.
It reported 14 more and two gaps in the independent checks, and all of them reproduce.
Only one of them occurs in an open document: `check` missed the 31 definitions below a command with several lines in one newsletter.

`404a111` repairs that one, both gaps and nine others, among them every finding that changed a text:

- Each template tool has its own openers and quotation marks, so the syntax of one no longer hides a command of another.
- Every pass starts behind the front matter.
- Definitions count below a command with several lines, and below a definition with its title in the next line.
- Code stays as written if the printer would change its fence and a command goes on in it.
- After the kept blocks return, the formatter compares the commands of the whole document once more.
  A separate search with broken commands found this gap.

The other four became [known limits](#known-limits).

##### The final review and the freeze

Item 4 of [Step 10](#step-10-freeze-and-release) accepts a review as the final one only if no source file has changed since.
On 25 December 2026 Codex therefore read each later commit, with the same settings and complete coverage:

| Commit    | Blocking findings | What followed                                                                                                    |
| --------- | ----------------: | ---------------------------------------------------------------------------------------------------------------- |
| `404a111` |                 5 | `c3f58f3` lets no opener hide another command, and it reads a long listing only once. Three became known limits. |
| `c3f58f3` |                 3 | `0a9a668` keeps an attribute line with a command next to its block. Two became known limits.                     |
| `0a9a668` |                 2 | Both were new in that commit. `9653c11` defines once what an attribute list of kramdown is.                      |
| `9653c11` |                 0 | Frozen for the first time. Three unlikely cases became known limits.                                             |
| `a8b0486` |                 0 | Repairs of the security review, and the second and final freeze.                                                 |

None of these findings occurs in an open document.
The maintainer decided on the same day how this ends: from the freeze on, a finding that only a constructed text shows becomes a known limit, even if it changes a text.
Only a finding in a real document, or a crash, still stops the release.

`9653c11` was frozen at 05:35 on 25 December 2026, before anyone opened a sealed case.
A second build of its package from another folder had the same bytes.

The sealed sets were then opened once:

- **24 cases of 17 December.**
  Their generator and seed stood only in the log of a side session, and the rebuilt set matches all five checksums that were published before.
  None of the cases is in this repository.
  All 24 texts come out as predicted.
  Eight cases expect an error for `Watch!Listen`, and v5 reports it as `info`, as RD-03 and the guide have said since 22 December.
- **12 cases of 18 December.**
  The checksum matches, and all 12 cases pass.
- **1,141 held-back documents.**
  None is damaged.
  Of 5,086 breaks that only v5 makes, 57 were read, and all are right.
  Of the 18 that only Snapper makes, seven are wrong: five in `48 C.F.R. §`, one after the Czech abbreviation `např.` and one after the name `ink!`.
  The other 11 are real sentence ends that v5 misses, such as one before a name in lower case.
  No rule promises them, and no rule may change for a sealed case.

These sets are no longer blind, so they cannot serve as independent evidence again.
After the repairs of the security review all three gave the same results once more.

`a8b0486` was frozen at 06:56 on 25 December 2026.
Its package has the SHA-256 `8d654086dece935e22103a4fc604923a6d487fc8675ed10bd699dfce53b0ee6a`.
It contains no runtime dependency and no install script.

##### The security review

`gpt-6.3-astra` declined the task on 25 December 2026 before it read a file.
`gpt-6.2-astra` therefore did the review at `max` effort with the Codex Security plugin, as [Slice 3D](#slice-3d--final-codex-security-review-strictly-sequential) allows.
It covered the whole change from `bfea3a4` to `9653c11`.
Its transcript shows all 37,843 changed lines under `src`, `scripts`, `.github`, `assets` and `schemas` and in the package files, and it accounts for each of the 362 changed files.

It found no critical and no high problem, no way from a document to running code, and no way from an ordinary pull request to the published package.
It reported seven findings of medium and one of low severity, and each was checked again by hand:

- Two are repaired in `a8b0486`.
  The same reviewer then checked both repairs and calls them fixed.
- Four are minor or concern only development tools, and they wait until 5.0.0 is out.
- Two did no harm when measured.

`SECURITY.md` asks to disclose details only after a release contains the fix, so this public plan names none.
The maintainer has the full report.

The review also noticed that the guide named an old version of the execution profile.
That is corrected, and a test now compares the guide with the program.

### What Happens to the Twelve Findings

The inputs were rebuilt from the report, because its logs are not in the repository.
Repeat each one with the original reproducer before closing it.

| Finding                              | Can a user meet it?                         | Result with this plan                                                   |
| ------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------- |
| 1. Declarations                      | Yes, the page changes                       | Kept as written. Step 9.2                                               |
| 2. Unquoted attribute                | Yes, the page changes                       | Kept as written. Step 9.2                                               |
| 3. Incomplete quoted attribute       | Yes, the page changes                       | Kept as written. Step 9.2                                               |
| 4. SVG integration                   | No, the HTML policy refuses the write       | Kept as written. Step 9.2                                               |
| 5. Footnote budget                   | Only as a different number of findings      | One finding covers the kept text, so nothing is left to count. Step 9.2 |
| 6. Quote prefix                      | No                                          | One prefix. Step 9.3                                                    |
| 7. Task padding                      | No                                          | Four spaces on every print. Step 9.3                                    |
| 8. Quoted marker in a dollar span    | No                                          | Four spaces, and no escape inside the formula. Step 9.3                 |
| 9. Leading multiplication            | Yes, but only in spacing that no page shows | Known limit. The formula ends at the stop before the break. RD-15       |
| 10. Symbol following a footnote      | Yes, a line break is lost                   | The break stays. Step 9.4                                               |
| 11. Decoded line feed                | No, comparison script                       | Known limit. No total on the frozen set changes.                        |
| 12. Synthetic versus authored marker | No, comparison script                       | Known limit. No total on the frozen set changes.                        |

### Expected Test Changes

These 38 results change on purpose.
The trial changed one more, `empty inline line`, which now stays as it was.
**Any other test that changes is a defect.**
For each one, record the old result, the new result and the rule, as in Step 4.

| Rule  | Count | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RD-13 |    11 | In `test/sentence-layout.test.js`: `referenced footnote`, `independent prose` and `footnote close` in the authored HTML context, `indented pre close`, `block tag with apparent close in attributes`, `pre stops at the closing block`, and the three tests about a held container, one contiguous literal and literal punctuation. In `test/formatting.test.js`: `paired inline literals never capture intervening top-level blocks`. In `test/formatter-edit-verifier.test.js`: only the unmatched `<code/>` and `<code>` in `paired HTML code owns the complete interval through nested markup`.                                   |
| RD-14 |     2 | `the oracle uses the same text-node scopes as the printer` in `test/inline-math.test.js` and `mixed prices span prose within a single leaf until escaped` in `test/sentence-model.test.js`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| RD-15 |     2 | In `test/sentence-layout.test.js`: `symbol-only labels see prose past an editable soft break without moving raw findings` and `sentence checks keep authored findings even when a gap cannot be edited`.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| RD-16 |    19 | Eight tests in `test/markdown-printer.test.js` that expect the printer to join or to repeat the authored indentation. In `test/sentence-layout.test.js`: `declined ordered marker`, `unresolved speech before marker`, `lazy quote marker`, `lazy quote number`, `sentence edits do not turn continued prose into a list or a table` and `block previews include joined marker padding, absorbed table rows and restored literal pipes`. In `test/formatter-edit-verifier.test.js`: `deep lazy marker`, its SDK round trip and their parent. In `test/formatter-source-mapped.test.js`: `literal continuation marker` and its parent. |
| RD-20 |     4 | `continuation` and `marker` in `test/formatter-source-mapped.test.js`, `a number starting a list-like continuation cannot leave an error after printing` in `test/sentence-layout.test.js`, and `hard breaks and literal block starters survive the complete document pipeline` in `test/external-sentence-corpus.test.js`. The last one is an example of `mdreflow`, which escapes such a number. Its stored target stays as it is.                                                                                                                                                                                                  |

RD-21 changes no earlier result.
The `directive-fence` example of `mdreflow` was a permitted difference and now has to match.
RD-22 changes one result of RD-21, a list right above a line of colons, which is now formatted.
The `hugo-shortcodes` example of `mdreflow` was a permitted difference, too, and now has to match.
RD-23 changes two tests in `test/sentence-layout.test.js` that pinned the old list rule: `a comment cannot conceal a different list block` and `a list continuation across a block preserves edits outside the list`.
They expected such paragraphs unchanged, the second one with a notice, and now expect one sentence per line.
RD-24 changes four tests, because a line break or a space inside a command now counts.
In `test/formatting.test.js` these are the case with a line of colons inside a command in `text that only resembles a template command is formatted as before`, one case of `a line with only template commands stays apart` and one of `format and check agree about a command next to a comment with several lines`.
In `test/real-documents.test.js` two cases of `the command check sees what a template engine would lose` moved from allowed to damaged.
The maintainer also approved removing `a comment mask keeps the original block kind for list continuation checks`, which read a value that nothing else used.

### Known Limits

Record these in the review and close them.
Do not add a rule for them.

- White space that a class or a style sheet controls, and the obsolete `<listing>` element.
- A formula that continues after a stop at the end of a line, such as `$(a!)` above `*2 + y$`.
  Its spacing can change, but its characters do not.
- Malformed Markdown on which parsers disagree: an unclosed fence at the end of a list item, a lone `|` below a table, and a list item that starts with blank lines.
  The two renderers in the gate both objected to 37 of 100,000 generated documents of that kind, and GitHub's own renderer to 6 of those.
- An inline code span that continues on a line with too little indentation for its list item.
  The parser keeps that indentation as spaces in the code, in one open document.
- Formulas between `\(` and `\)` or between `\[` and `\]`, because RD-04 covers only dollar signs.
  Six open documents use them, and none of their characters change.
- A line with only a template command that belongs to the outer item of a nested list.
  The formatter indents it to the inner item.
  Seven open documents contain such a line, and none of these commands inserts text.
- Labels that an included file defines, because `check` does not read templates.
- Findings of the last checks around template commands.
  None of them occurs in an open document, and none damages a command or crashes the program:
  - A list below an attribute line that stays as written, with more than 1,000 places for a sentence break, is refused with `DIAGNOSTIC_LIMIT`.
  - With more than 100 kept places of two kinds, one place can stay without a notice.
  - `check` reports a definition as missing if the line above it holds nothing but a command in an HTML element such as `<code>`.
  - An incomplete definition whose label contains code or emphasis gets only the notice about its block.
  - `check` can report a definition as missing if an example such as `{#` in code stands above it and its closer below it.
  - `check` can accept a definition behind a line that starts with quoted prose, behind a destination with several lines or behind a Unicode line separator.
  - A sentence right below a kept definition and `<br>` can stay unsplit and is then reported as an error.
  - An attribute line that contains a comment over several lines can keep a sentence unsplit, which is then reported as an error.
  - A document with a kept block and tens of thousands of paragraphs can exceed the memory of the worker and is then refused with `ANALYSIS_FAILURE`.
  - An opener without any closer in the page, written as character references in an address or a title, turns into the plain characters.
  - In inline code over several lines, a line with nothing but a command can lose its own line in the source, but the page shows the same code.
- Other syntax that GFM does not define, such as definition lists in two open documents.
- A formula that starts in the destination of a link definition, such as `[a]: $b`.
  No open document contains one.
- The text inside a MkDocs box, which stays as written.
- A `style` attribute with `white-space: nowrap`, and an inline SVG with shapes inside.
  Both stop formatting, although neither can keep whitespace in the text that follows.
  This happens in three open documents.
- Sentence breaks inside emphasis, including text that Markdown takes for emphasis.
- Sentence ends that the comparison with Snapper 0.14.1 also showed, each in a few documents: a sentence that starts with `.NET`, with a name such as `macOS` or `xDOT`, or with code behind a bold label.
  The formatter also breaks after `Op.` in `Op. 46`, and an apostrophe such as `'til` can hide a sentence end.

### Not Yet Tested

- The frozen comparison and the long search ran only on Windows x64 with Node 26.15.0, because the hosted checks do not include them.
- The page check relies on the project's parser for the blocks.
  An error that the parser makes both before and after stays invisible to it, and only the two renderers in the gate can catch that.
- The 130 pinned documents were compared through their repositories, not through the packed replay.
- Nobody has opened a formatted page in MkDocs, Docusaurus, Jekyll or Hugo.
  The box check uses the patterns from the source code of the first two, and the command check uses the published syntax.

### When to Stop and Ask Again

1. The checks of Step 9.1 do not fail on `0372742` as described.
2. A test outside the list above changes, or the kept blocks hold more than 3.5% of the text in the open part.
3. The search finds a case that cannot be closed by leaving more text as written.
4. A hosted check fails for a reason that needs a new formatter rule.
5. The check of the repairs after the last review finds another blocking defect.

---

## Controlling Revision of 22 December 2026

**Steps 1 to 8 of this section are done.**
The [revision of 23 December](#controlling-revision-of-23-december-2026) replaces Step 9 and wins where the two disagree.
This section replaces the open parts of sections 1 to 7 and wins wherever they disagree.
The older sections remain as the record of earlier decisions and finished work.
Some decisions here change earlier approvals, so they need the maintainer's yes before the steps that depend on them.
They are listed under [What the Maintainer Decides](#what-the-maintainer-decides).

### The Way Forward

1. Keep the first-party formatter and finish it.
2. Judge it on real documents, and use generated strings as regression tests of written rules.
3. Limit how far one doubtful spot can spread.
   A block or paragraph that cannot be edited safely stays as written, and the rest of the document is still formatted.
4. Replace the ranking of prices and formulas with a short, published rule.
5. Join the wrapped lines that Snapper joins and v5 leaves.
   They are the most common way in which v5 is behind, and no review has reported them.
6. Return the publication scripts to the form they had when v5 was packaged.
   All eleven open publication findings are in code added after that.
7. Review each part against written rules, with at most two repair rounds.
8. Freeze, qualify and release.
   The branch already sits on the current `main`.

### Where Things Stand

| Area                 | State at signed `294443a2af16ed44c38e35f061f12146fd7ef7b8`                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formatter            | Slices 2A to 2F are built. Eleven review findings are open, covering 16 inputs.                                                                                     |
| Publication          | Slice 1A is done. Eleven findings are open at `3127580`. None can occur on an ordinary first attempt.                                                               |
| Release gate         | 5.0.0 cannot be staged. The gate asks for performance evidence and refuses the only kind that exists, because the 4.0.1 comparison is retired.                      |
| Review               | Every checkpoint review so far found new defects. Security review has not started. Both holdout panels are sealed.                                                  |
| Last full source run | 3,569 tests passed, 0 failed and 26 were skipped. All 130 pinned documents were unchanged. None of 694 pinned comparisons had a success that only Snapper achieved. |

The next table compares v5 with a trial build of the formatter changes in this revision.
It covers 6,236 distinct Markdown files (86 MB) from installed npm packages and local repositories.
The set is not public, and few of its documents contain much math.
The rules below were also shaped on it, so it supports the choices here but cannot serve as the release gate.

| Measured on 22 December 2026                                          | v5 at `294443a`         | Trial build            |
| --------------------------------------------------------------------- | ----------------------- | ---------------------- |
| Documents refused                                                     | 48                      | 0                      |
| Documents whose rendered page changes                                 | 0                       | 0                      |
| Documents that change again on a second format                        | 0                       | 0                      |
| Documents where one paragraph stops all sentence edits                | 204                     | 0                      |
| Documents with a block left as written because it cannot be formatted | none, they are refused  | 3                      |
| Sentence findings that `format` leaves behind                         | 13,035 in 327 documents | 2,451 in 256 documents |
| Lines wrapped inside a sentence that only Snapper joins               | 1,570 in 333 documents  | 28 in 27 documents     |
| Sentence breaks that only Snapper makes, without its clear mistakes   | 290 in 29 documents     | 10 in 8 documents      |
| Correct authored sentence breaks that v5 removes                      | 8                       | 0                      |

The count of wrapped lines leaves out two kinds that v5 keeps on purpose: badges that each have their own line, and line endings inside code.
Pinned Snapper, run in the same pipeline, refuses 56 of these documents and leaves 35,055 findings in 908.
None of the 16 inputs from the open formatter findings changes a rendered page.

### Why Earlier Rounds Did Not Converge

1. **No test on real documents said which findings matter.**
   The generated suites grew to 50,508 checks, and none of them held a believable price competing with a formula.
   The shapes in the open formatter findings occur in none of the 6,236 documents, while the wrapped lines occur in 333.
2. **The ranking of prices and formulas has no written rule.**
   `src/inline-math.js` weighs annotations, units, operands and charges.
   Nobody can say in advance which answer is right, so no finding can be ruled out and each repair invites the next one.
3. **One doubtful spot affects the whole document.**
   A rare defect in one paragraph therefore looks like a serious one.
4. **The publication scripts were hardened against histories that a first attempt cannot produce.**
   They grew by 2,778 added lines in 24 commits after packaging, and nine review rounds in a row found defects in the added code.
5. **An empty review was the finish line.**
   A strong reviewer can always construct another unusual sentence.
   Acceptance needs written rules and a fixed test set instead.

### Decisions

#### RD-01: Judge the formatter on real documents

v5 must not be behind pinned Snapper on the frozen set of real documents from Step 1.
Each sentence break that only Snapper makes there, and each wrapped line that only Snapper joins, is fixed, shown to be a Snapper mistake, or accepted by the maintainer by name.
A generated string blocks a release only if it shows changed content, a refusal, a crash, unstable output or a broken written rule.
This replaces the words "on any case" in DEC-06, Tier 1, item 3.

Established formatter replacements work this way.
The [oxc formatter policy](https://github.com/oxc-project/oxc/blob/main/crates/oxc_formatter_core/FORMATTER_POLICY.md) puts safety first, its own rules second and the pinned older formatter third, and it records every intended difference.

#### RD-02: Keep a failure inside its block

`format` never refuses a whole document because of one block.
A block that cannot be formatted keeps its authored bytes, and a paragraph that cannot be edited keeps its authored line breaks.
If even the remaining change cannot be verified, the whole document stays as written and the result says so.
The preservation and convergence checks stay as strict as they are now.

#### RD-03: Make `format` satisfy `check`

A finding is an `error` only when `format` would change that place.
Any other finding of the same rule is reported as `info`, which the result schema already allows and which never blocks a write.
After `format` succeeds, `check` on its output reports no `sentence` or `formatter` error.

Today an ordinary block quote wrapped by hand makes `format` exit with status 1 and write nothing.
Japanese or Chinese text with two sentences on a line does the same, because no line break can be added there without a visible space.

#### RD-04: Use one closed, published math rule

**Changed on 23 December 2026:** [RD-14](#rd-14-keep-every-formula-as-written) applies the rule to a whole paragraph, and [RD-15](#rd-15-keep-every-line-break-after-a-stop) ends a formula at a line break after a stop, but only for the layout.

This replaces the last bullet of DEC-01 rule 5, all of DEC-01 rule 6 and the interval selector.
[Pandoc's `tex_math_dollars`](https://pandoc.org/MANUAL.html) is the closest published model: it looks only at neighboring characters and offers an escape.
Such a rule is sometimes wrong.
It is still better than a ranking, because anyone can check a result against it.

The rule, as the guide should state it:

- A single dollar sign can open math when the next character is not a space and the previous one is not a letter or digit.
- It can close math when the previous character is not a space and no digit follows, not even after a period or comma.
- A dollar sign that could open before a number, as in `$-5`, never closes.
- `\$` and runs of two or more dollar signs never delimit inline math, and `($)`, `[$]` and `{$}` stay text.
  An escaped bracket is different: the signs in `\[$]0, 1[$\]` delimit an interval.
- Math can continue over an ordinary soft line break.
  A hard break, a quote continuation, a heading boundary or a sentence end before the line break stops it.
- Each opening sign pairs with the next single dollar sign if that one can close.
  Everything between the two stays as written.
- Two pairs can share a dollar sign.
  The formatter then takes pairs with no sentence end inside first, next those with a math operator before their first sentence end, and then the rest.
  Within each of these groups it takes as many pairs as fit, then as few as possible that start with a number, then the earliest.
- A sentence end is a stop, any closing marks, a space and a capital letter, or an ideographic stop.
  Math operators are signs such as `=`, `+` or `^`, TeX commands, raised or lowered digits, and `-`, `*` or `/` between spaces.
- The rule does not read words.
  In a paragraph that contains both `$10` and `5$`, the text between them counts as math and stays as written.
  Write prices as `$5`, or escape the sign as `\$10`.

Replace the 502 lines of `src/inline-math.js` with this code.
It keeps the present tests for opening and closing signs and replaces only the ranking.
The figures in this section were measured with exactly this logic.

```js
// SPDX-License-Identifier: AGPL-3.0-only
const number = /^[+−-]?[.,]?\p{Nd}/u;

/** Visit each adjacent single-dollar pair in one positioned Markdown text leaf.
 * The callback owns CRLF and the full indentation of editable continuations.
 */
export function* expressionCandidates(
  text,
  start = 0,
  end = text.length,
  softGap,
) {
  let left = -1,
    joins;
  for (let i = start; i < end; i++) {
    const c = text[i];
    if (c === "\\" && i + 1 < end && !/[\r\n]/u.test(text[i + 1])) {
      i++;
      continue;
    }
    if (c === "\n" || c === "\r") {
      const gap = softGap?.(text, i, end);
      if (gap) {
        if (left >= 0) (joins ??= []).push(gap);
        i = gap.end - 1;
      } else {
        left = -1;
        if (c === "\r" && i + 1 < end && text[i + 1] === "\n") i++;
      }
      continue;
    }
    if (c !== "$") continue;
    if (i + 1 < end && text[i + 1] === "$") {
      while (i + 1 < end && text[i + 1] === "$") i++;
      left = -1;
      continue;
    }
    const before = text.slice(Math.max(start, i - 2), i);
    const after = text.slice(i + 1, Math.min(end, i + 6));
    const singleton =
      (before.endsWith("(") && after.startsWith(")")) ||
      (before.endsWith("[") &&
        after.startsWith("]") &&
        !(before === "\\[" && /^\][\p{N}\\+−-]/u.test(after))) ||
      (before.endsWith("{") && after.startsWith("}"));
    const opens =
      after.length > 0 &&
      !/^\s/u.test(after) &&
      !/^[\p{L}\p{N}]$/u.test(
        before.slice(/[\uDC00-\uDFFF]/u.test(before.at(-1)) ? -2 : -1),
      ) &&
      !singleton;
    if (
      left >= 0 &&
      !singleton &&
      i > left + 1 &&
      !/\s$/u.test(before) &&
      !/^[.,]?\p{Nd}/u.test(after) &&
      !(opens && number.test(after))
    )
      yield { start: left, end: i + 1, joins };
    left = opens ? i : -1;
    joins = undefined;
  }
}

// A stop, optional closing marks, a gap and a capital: prose, not math.
const boundary = /[.!?…][)\]}"'”’»]*\s+["'“‘«([{]*\p{Lu}|[。！？]/u;

const operator =
  /[=<>^_+−×÷±∓√∑∏∫∂∇∞≤≥≠≈≡∈∉⊂⊆⊃⊇→←↔⇒⇔∀∃¬·⋅⁰¹²³⁴-⁹₀-₉]|\\[A-Za-z]|\s[-*/]\s/u;

/** 0: no sentence end inside. 1: one after a math operator. 2: any other. */
function level(text, { start, end }) {
  const body = text.slice(start + 1, end - 1);
  const stop = body.search(boundary);
  if (stop < 0) return 0;
  return operator.test(body.slice(0, stop)) ? 1 : 2;
}

/** Neighbors share a dollar. Prefer a better level, then more pairs, then
 * fewer that start with a number, then the earliest. */
function* choose(chain, text) {
  const n = chain.length;
  if (n === 1) return yield chain[0];
  const levels = Uint8Array.from(chain, (pair) => level(text, pair));
  const taken = new Uint8Array(n + 2);
  const take = new Uint8Array(n);
  for (let at = 0; at < 3; at++) {
    let next = [0, 0],
      later = next;
    for (let k = n - 1; k >= 0; k--) {
      take[k] = 0;
      const best = next;
      if (levels[k] === at && !taken[k] && !taken[k + 2]) {
        const { start } = chain[k];
        const digit = number.test(text.slice(start + 1, start + 5)) ? 1 : 0;
        const gain = [later[0] + 1, later[1] + digit];
        if (gain[0] > next[0] || (gain[0] === next[0] && gain[1] <= next[1])) {
          take[k] = 1;
          next = gain;
        }
      }
      later = best;
    }
    for (let k = 0; k < n; k++) if (take[k]) taken[++k] = 1;
  }
  for (let k = 0; k < n; k++) if (taken[k + 1]) yield chain[k];
}

/** Protect every pair that could be math. Two pairs cannot share a dollar. */
export function* scanInlineMath(text, start = 0, end = text.length, softGap) {
  let chain = [];
  for (const pair of expressionCandidates(text, start, end, softGap)) {
    if (chain.length && chain.at(-1).end !== pair.start + 1) {
      yield* choose(chain, text);
      chain = [];
    }
    chain.push(pair);
  }
  if (chain.length) yield* choose(chain, text);
}
```

What changes, compared with the ranking.
In this and the later tables, `·` marks a space inside a formula:

| Text                                             | v5 at `294443a`                          | Closed rule                             |
| ------------------------------------------------ | ---------------------------------------- | --------------------------------------- |
| `It costs $5. The next one costs $10.`           | breaks after `$5.`                       | same                                    |
| `It costs $10/month. Use x=$a + b$.`             | breaks after `month.`                    | same                                    |
| `Use $E = mc^2. Extra terms$ here. Then stop.`   | breaks after `here.`                     | same                                    |
| `Rate: $5/h. Use f(x)$x··^··2. See Equation 2$.` | removes formula spaces and splits inside | breaks after `$5/h.`, keeps the formula |
| `It costs $10/month. I paid 5$.`                 | breaks after `month.`                    | leaves the line as written              |

The last row is the price of the rule.
Snapper leaves that line unsplit too.

- None of 563 real documents with a dollar sign changes.
- The five formulas that DEC-06 keeps as mandatory tests give the same result as before.
- The project's tests format 221,115 distinct strings with a dollar sign.
  The result changes for 1,117 of them (0.5%), and 1,109 of those mix the `$10` and `5$` styles.
- Snapper finds a break that the rule misses in 171 strings, all in the mixed style.
- Two shapes without mixed prices are worse than Snapper.
  In `Compute $2··/··n^2. Use f(n)$cm and ($a··+··b$)kg.` both split the first formula, but the rule also removes the double spaces from the second.
  In `Rate $5/h,$E··=··mc^2. Extra terms$.` the rule splits the formula and Snapper keeps it.
  Record both as known limits and add no case for them.

#### RD-05: Leave unresolved quotations as written

**Changed on 23 December 2026:** [RD-15](#rd-15-keep-every-line-break-after-a-stop) replaces rule 2.

DEC-02 stays, with three small rules.
All approved tests for TeX-style quotations pass unchanged with them.

1. A paragraph with a TeX-style quotation keeps its line breaks when its other directional quotes or full-width parentheses do not pair up.
   A curly `”` straight after a digit or prime may be an inch mark, so also accept a paragraph that pairs up without those marks.
2. The formatter never joins an authored line break that follows a sentence stop and a closing mark when the next word starts with a capital letter or digit.
3. A single capital joined to a word by `&` or `-` is not an initial.
   `Q&A.` and `PROV-O.` can end a sentence, while `J.` and `J.-P.` cannot.

```js
const directional = ["“”", "«»", "‹›", "「」", "『』", "（）"];

/** `prose` is the paragraph's raw text nodes, joined by spaces. */
function unresolvedSpeech(prose) {
  const open = prose.indexOf("``");
  if (open < 0 || prose.indexOf("''", open + 2) < 0) return false;
  const balanced = (value) =>
    directional.every(
      ([left, right]) =>
        value.split(left).length === value.split(right).length,
    );
  return (
    !balanced(prose) &&
    !balanced(prose.replace(/(?<=[\p{Nd}′″])”/gu, ""))
  );
}

/** `before` and `after` are the few characters around an authored line break. */
function authoredBoundary(before, after) {
  return (
    /[.!?…。！？][ \t]?[)\]}"'”’»*_~]+$/u.test(before) &&
    /^["'“‘«([{*_]*[\p{Lu}\p{N}]/u.test(after)
  );
}

/** `preceding` ends with the capital before the period. */
const joinedCapital = (preceding) =>
  /[\p{L}\p{N}][&-][A-Z]$/u.test(preceding);
```

#### RD-06: Remove the common causes of refusal

**Changed on 23 December 2026:** [RD-16](#rd-16-the-printer-never-joins-lines) reaches the result of the second row without a join in the printer.

Three small fixes prevent 45 of the 48 refusals.
Containment under RD-02 covers the rest.

| Input                               | Documents | Cause                                                                                            | Fix                                                                                                                                                                                                                  |
| ----------------------------------- | --------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `- One\n\n  More text.\n- Two\n`    | 28        | The printer adds a blank line between items of an already loose list. The page is the same.      | In `semantic` in `src/formatting.js`, treat a list as loose when the list or any item is spread, and give every item that value. [CommonMark](https://spec.commonmark.org/0.31.2/#lists) defines looseness this way. |
| `Some text\n        - more text\n`  | 12        | A continuation line indented by four or more columns starts a new block once its indent is gone. | In `normalizeProse` in `src/markdown-printer.js`, join the line to the words before it. Do this for list markers, heading markers, setext underlines and code fences, as already done for numbers.                   |
| `Choose one **_or_** the other.\n`  | 5         | Writing the emphasis with `*` gives `***or***`, which swaps the nesting.                         | Keep underscores for emphasis that is the only child of strong text, in both `src/markdown-printer.js` and `src/policy-formatting.js`.                                                                               |
| `- item\n</example>\n` and `* --\n` | 3         | Rare parser corner cases.                                                                        | None. Leave them to RD-02.                                                                                                                                                                                           |

#### RD-07: Join wrapped lines in lists and in styled text

The guide promises one sentence per line, but v5 leaves two kinds of wrapped line:

- In a list item, a line stays separate when the next one starts with code, a link or emphasis.
  This accounts for 1,274 of the 1,570 lines.
- A line that wraps inside bold, italic or link text is never joined.
  This accounts for the other 296.

Both come from DEC-03, item 2, which accepts an edit only inside one text node directly under the paragraph.
Widen that rule by these two cases and keep every other check in `verifySentenceEdits`.
Add two helpers to `src/source-positions.js`:

```js
const styledText = new Set(["strong", "emphasis", "delete", "link"]);

/** Text leaves in source order, including those inside styled or linked text. */
export function* textLeaves(parent, nested = false) {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.type === "text" && child.position)
      yield { child, nested, sibling: parent.children[i + 1] };
    else if (styledText.has(child.type)) yield* textLeaves(child, true);
  }
}

/** A list item's indentation before an inline sibling belongs to the gap. */
export function leafEnd(text, child, sibling) {
  const right = child.position.end.offset;
  const start = sibling?.position?.start.offset ?? right;
  return start > right &&
    /[\r\n]/u.test(text.slice(right - 1, start)) &&
    /^[ \t\r\n]*$/u.test(text.slice(right, start))
    ? start
    : right;
}
```

- **Verifier:** in `src/sentence-edit-verifier.js`, walk `textLeaves` instead of the paragraph's direct children, and use `leafEnd` as the right limit of a text node.
  In nested text accept only joins.
- **Lists:** in `scanParagraph` in `src/sentence-layout.js`, outside block quotes, accept a join when only indentation lies between the gap and the next token.
  Extend the gap to that token.
- **Styled text:** in `formatSentences`, also join each line break in nested text that `expressionGap` accepts and that rule 2 of RD-05 does not keep.
  Inside math, take only the breaks that the math rule returns in `joins`.
  Sort the paragraph's edits by position before applying them.

Line breaks in block quotes and inside code stay as written, and so does one badge per line.

#### RD-08: Return the publication scripts to their packaged form

This replaces DEC-04, Slices 1B to 1D and DEC-06, Tier 1, item 6.
Restore the publication scripts and their tests from signed `2bf8a24adc27434dbce2417a09eefd6d306e6bdd`, the last commit before the hardening.
That removes 8,074 lines, adds 388 and removes the code that contains all eleven open findings.

- The scripts on `main` published 4.0.0 and 4.0.1.
  Packaging v5 changed seven of them, with 161 added and 39 removed lines.
- A registry version is written once.
  [npm never accepts the same name and version again](https://docs.npmjs.com/cli/v11/commands/npm-publish), so the registry itself shows what happened.
- [Staged publishing](https://docs.npmjs.com/staged-publishing) keeps a version private until the maintainer approves it with two-factor authentication.
  A mistake before that approval reaches nobody.
- The restored staging script already compares npm's returned digest with the archive.
  After any error it records the outcome as unknown and tells the maintainer to inspect npm by hand, not to repeat the request.

If a release stops halfway, use this table instead of code that reconstructs past attempts:

| What npm and GitHub show                           | Action                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| The version is absent and nothing is staged        | Stage the same archive again.                                        |
| The version or stage exists and its digest matches | Do not upload. Continue with the next step.                          |
| The version or stage exists and its digest differs | Stop and ask the maintainer.                                         |
| An upload was refused but no version is visible    | Treat it as pending. Wait, then inspect the staged versions by hand. |
| npm is complete and the GitHub release is missing  | Run only the GitHub release step.                                    |

#### RD-09: Let 5.0.0 set the performance baseline

5.0.0 needs no paired comparison with an older version.
It qualifies on the existing [packed-corpus checks](../performance-qualification.md#packed-and-hosted-qualification): 30 seconds and 512 MiB, six runs per corpus, on Windows x64 and Linux x64.
Its measurements become the baseline for later releases.

#### RD-10: Review against written rules, at most twice

The [review contract](#review-contract) replaces the triage rubric in DEC-06 and item 5 of section 7.

#### RD-11: Keep the branch on top of `main`

`main` accepts only pull requests that are up to date with it, and only merge commits.
On 23 December 2026 the branch was rebased onto `main` at `bfea3a46511bbfcb15cde12fb0c01b1c48e611b0`, as the maintainer asked.
It has no merge commits, so the pull request gives `main` one merge commit for the release.
Do not merge `main` into the branch.
If `main` moves before the pull request merges, rebase again and ask the maintainer before the forced push.

The rebase keeps what 4.0.1 added to `main`, with two exceptions:

- v5 compares itself with the Snapper module whose results were reviewed.
  Its SHA-256 is `336241cb53be79a6ba4b7ee5a7b496ecb07fac63e6178ab809191bb5c7e27717`.
  `main` rebuilt that module for 4.0.1, so a separate commit puts the reviewed one back.
  Never exchange the two.
- `main` checks the source before its WebAssembly verifier job.
  v5 has no such job and checks the source in the fresh release workflow instead.

Records, comments and commit messages now cite the rebased commits.
Reviews and measurements from before the rebase ran on the original commits, which made the same changes without the 4.0.1 work from `main`.
The signed tag `three-oh-five-before-rebase` keeps the originals.
Five old hashes remain, because tests fix the names that contain them and because the 12 December plan must not change:

| Old hash  | Where it remains                                                            | Commit now |
| --------- | --------------------------------------------------------------------------- | ---------- |
| `a56e2df` | The fixture `review-a56e2df.json` and its case names                        | `2eff8ae`  |
| `cb2c502` | Case names with `cb2c502-installed`, `cb2c502-native` or `approved-cb2c502` | `308f8ee`  |
| `e1a7984` | Case names with `e1a7984-shadow`                                            | `c421549`  |
| `3705858` | The 12 December plan                                                        | `57e3ec3`  |
| `1ce0245` | The 12 December plan                                                        | `eafaa79`  |

#### RD-12: Keep the first-party engine

Do not port Snapper or ship its WebAssembly build.
A port means about 10,700 lines of Rust with defects of their own.
The WebAssembly build would bring back a third-party binary and refuses more documents than v5.
Snapper stays a pinned development benchmark.

### What the Maintainer Decides

| Decision                                                                                            | Recommended | If declined                                                                       |
| --------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------- |
| RD-01: "not behind Snapper" is measured on real documents                                           | Accept      | Any generated string can still block the release.                                 |
| RD-02 and RD-03: hold only the failing block, and report what `format` cannot fix as `info`         | Accept      | One wrapped block quote still stops `format` from writing anything.               |
| RD-04: the closed math rule with its known costs, and new expected results for about 124 math tests | Accept      | The ranking stays, and the eight open math inputs each need another ranking case. |
| RD-08: the publication rollback                                                                     | Accept      | The eleven findings are repaired in the added code and reviewed again.            |
| RD-09: 5.0.0 sets the performance baseline                                                          | Accept      | 5.0.0 cannot be staged.                                                           |
| RD-10: a finding blocks only under the review contract, with at most two repair rounds              | Accept      | Reviews keep the older rubric with one repair round and no fixed list of harms.   |

RD-05 to RD-07 need no decision.
They repair defects, and section 1, item 5 already requires v5 to match Snapper where Snapper is right.
Steps 1 and 3 can start now.

### Order of Work

| Step | Result                                                         | Needs           | Can run beside |
| ---- | -------------------------------------------------------------- | --------------- | -------------- |
| 1    | Real-document gate                                             | nothing         | 3, 8           |
| 2    | Failures stay in their block, and `check` agrees with `format` | 1, RD-02, RD-03 | 8              |
| 3    | Common refusals fixed                                          | nothing         | 1, 8           |
| 4    | Closed math rule                                               | 1, RD-01, RD-04 | 8              |
| 5    | Quotation and initial rules                                    | 1               | 8              |
| 6    | Wrapped lines joined                                           | 1               | 8              |
| 7    | Shorter guide                                                  | 2, 4, 5, 6      | 8              |
| 8    | Publication rollback and performance policy                    | RD-08, RD-09    | 1 to 7         |
| 9    | One review of the formatter, one of publication                | 7, 8            | nothing        |
| 10   | Freeze, qualify, release                                       | 9               | nothing        |

Steps 2 to 6 edit the same few files, so do them one after another.
Commit each step separately.
The guardrails in section 6 apply to every step.

#### Step 1: Freeze a set of real documents

- **Files:** create `test/fixtures/real-documents/manifest.json`, `test/fixtures/real-documents/accepted-differences.json`, `scripts/real-documents.mjs` and `test/real-documents.test.js`.
- **Set:** list public npm packages and public Git repositories by exact version or commit and digest, with the path and SHA-256 of each Markdown file.
  Store no document text, because each document has its own license.
  Choose sources without looking at how v5 formats them.
  Aim for at least 5,000 distinct documents, including several hundred each with math, with prices, with Chinese or Japanese text, and with many quotations.
  Record the real counts.
- **Held-back part:** set aside each document whose path has a SHA-256 that starts with `0`, `1` or `2`, about one fifth.
  Until Step 10 the script reports only totals for them, and nobody designs a fix from them.
- **Checks per document:**
  1. `format` does not refuse the document.
  2. The rendered page is the same before and after.
     Ask a second, independent renderer before calling a difference real, because `micromark` splits an indented code block that directly follows a list item.
  3. A second `format` changes nothing.
  4. `check` on the output reports no `sentence` or `formatter` error.
  5. Each of these has an entry with a reason in `accepted-differences.json`: a sentence break that only Snapper makes, a line wrapped inside a sentence that only Snapper joins, and an authored break after a finished sentence that only v5 removes.
     One entry can cover a whole kind, such as one badge per line.
- **Check on a sample:** draw 300 breaks that only v5 adds, one per document, with a fixed seed.
  Mark each as right, wrong or a matter of taste, and fix or record every wrong kind.
  In a first sample of 120, one was wrong: v5 breaks before the bracket in ``Support `import defer ...` (#1682)``.
- **Running it:** the script downloads into a cache outside the repository and verifies every digest.
  It is not part of `npm test`.
  Run it at every checkpoint and on the final archive.
- **Done when:** a run on unchanged `294443a` reports refusals, whole-document holds and wrapped lines.
  If it reports none, the set does not measure the problem and needs other sources.

**Step 1 complete, 23 December 2026.**
The starting revision is signed `dce9ecb` on `three-oh-five`.
Its formatter and checkout Snapper files match signed `294443a`.
The maintainer accepted all the recommendations above and extended the possessive rule on 23 December.
An unresolved bracketed Markdown reference followed immediately by the possessive ending `'s` does not open a quotation.
In `[Label][]'s addresses. Next item.`, the old formatter left the sentences together and the extended rule splits them after `addresses.`

The manifest pins 6,109 distinct UTF-8 documents from eight GitHub repositories and nine npm packages.
Before formatting, we selected regular Markdown files of 512 to 49,152 bytes with NFC paths, deduplicated by SHA-256 and took at most 1,800 files from GitHub Docs in ascending SHA-256 order of `5.0.0/` followed by the path.
The comparison hashes the upstream path alone for the held-back partition.
Of the 6,109 files, lexical indicators found 682 with math, 229 with prices, 1,329 with Chinese or Japanese text and 2,341 with at least five quotations.
These indicators can count examples in code and math as prices.
The price count falls short of the desired several hundred.

Run `node scripts/real-documents.mjs` separately with the project Python environment and PowerShell 7 available for the independent Markdig check.
The script verifies archives in the external cache and each member before comparison.
It compares the same guarded formatter pipeline with both sentence engines, the second format and the output prose check.
A difference in the final newline outside the last HTML block does not change the page.
The sample uses the fixed seed `markdown-quality-5.0.0-sample-1` and one break per open document.
The initial 300 decisions were 291 right, four matters of taste and five wrong.
The wrong breaks separate an alphabetical marker or a reference number from its entry, divide company suffixes or detach a publication credit.
The fixture records those reasons separately from accepted differences.
Open differences keep the gate red until they are resolved or accepted under RD-01.

The baseline measured 4,968 open documents and 1,141 held-back documents.
The open set had 118 refusals, 1,538 whole-document sentence holds, 56,162 errors after formatting, 562 Snapper-only splits, 5,522 Snapper-only joins and one authored sentence break lost.
No output changed on the second pass.
There were no independently confirmed page changes.
The renderers disagreed about a trailing blank line in a code block in the GitHub CLI extension guide.
The held-back totals were 25 refusals, 344 whole-document sentence holds, 12,182 errors, 139 Snapper-only splits and 1,457 Snapper-only joins.
There were no confirmed page changes, repeat changes or lost authored sentence breaks in those totals.

After the possessive change, 542 open Snapper-only splits remained, 20 fewer than before.
No new Snapper-only differences appeared.
Open v5-only splits rose from 4,874 to 4,880.
One sampled document drew a different break, also judged right.
The output check reported 56,188 errors, up 26 in nine documents that already had errors.
The held-back totals changed to 138 Snapper-only splits, 1,146 v5-only splits and 12,188 errors.
The refusal, whole-document hold, join, authored removal, page and repeat counts stayed the same.
Step 1 establishes the baseline and leaves all 6,065 open differences for resolution.

#### Step 2: Keep failures local and make `check` agree with `format`

- **Files:** `src/formatting.js`, `src/sentence-layout.js`, `src/operation.js`, `docs/consumer-guide.md` and the tests named below.
- **Layout stage,** in `prepareFormattedDocument`:
  1. Format the whole document as now.
  2. After `PRESERVATION` or `CONVERGENCE`, and no other error, format each top-level block alone and mark the ones that fail.
  3. Replace each marked block with a one-line HTML comment that does not occur in the text, format the rest, and put the authored bytes back with LF line endings.
  4. Run the preservation and convergence checks on the complete result.
  5. If they fail, return the document unchanged and marked as held.
- **Sentence stage,** in `formatSentences`:
  1. Remove the whole-document holds for `preservesListStructure(tree)` and for `editable === false`.
     Skip only the affected paragraph.
  2. When the block structure differs after the edits, skip every top-level block that differs and try again.
     Allow a small fixed number of tries, then return the text unchanged, so that a hostile document cannot cause quadratic work.
- **Findings:** report each held block once as `formatter/held` with severity `info` and its line range.
  In `auditSentenceLayout`, use the same edit decision as `formatSentences`, and give a finding severity `error` only when that decision is an edit.
- **Tests:** about 15 tests expect the old whole-document behavior.
  They are in `test/sentence-layout.test.js` (8), `test/formatting.test.js` (2), `test/serialization-identity.test.js` (2), `test/opinionated-defaults.test.js` (1), `test/formatter-edit-verifier.test.js` (1) and `test/formatter-source-mapped.test.js` (1).
  Tests that inject a wrong printer result must still prove that the guard fires.
  Let them assert that the block is held, its bytes are unchanged and the finding is reported.
- **Done when** these examples and checks 1 to 4 of Step 1 pass, and a document of 1,000 failing blocks finishes in time proportional to its length:

| Input                                                     | Result                                                                        |
| --------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Alpha!Beta.\n\nFirst one. Second one.\n`                 | The second paragraph is split. The first is unchanged with an `info` finding. |
| `- item\n</example>\n\nFirst one. Second one.\n`          | The second paragraph is split. The list is unchanged with an `info` finding.  |
| `> A long sentence that the author\n> wrapped by hand.\n` | Unchanged, `info` finding, exit status 0 for both `format` and `check`.       |
| `これは文です。次の文です。\n`                            | Unchanged, `info` finding, exit status 0 for both `format` and `check`.       |

**Step 2 complete, 23 December 2026.**
The maintainer approved treating paired inline HTML `<code>` tags and all enclosed text and markup as a literal.
The Rust book exposed an authored newline inside such a pair that both renderers saw change to a space.
The printer, sentence scanner, verifier, whitespace policy and emphasis normalization now share the same reading of the parsed tags.
A number that the printer must rejoin no longer creates a tentative sentence error.
A number on its own row still keeps its independent break.

The four required examples and the task display in the findings table pass.
The stress test alternates two kinds of independently failing list blocks and checks every range and the unrelated final split.
At 250, 500 and 1,000 failing blocks, the sentence engine received 136,407, 273,157 and 546,657 bytes.
One local run took 462, 722 and 1,392 milliseconds respectively after a 50-block warm-up.
The repeatable test checks growth in processed bytes because wall time varies with host load.

The following changes to prior expectations apply to all cases in the named groups.
The original inputs, historical results and reference obligations remain intact.

| Tests                                                                          | Old result                                                                                 | New result                                                                                                                    | Rule            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Sentence layout, sentence model and list continuations                         | One unsafe paragraph suppressed every edit                                                 | Independent paragraphs split, with the held text unchanged and detection reporting pending work                               | RD-02           |
| Formatting and serialization identity                                          | A changed literal, reordered children or a changed parsed value threw a preservation error | The guard fires, keeps the original bytes and reports the held range                                                          | RD-02           |
| Opinionated defaults and whitespace                                            | Adjacent ordered lists failed the operation and an unsafe trim refused the write           | Keep both originals with information and no write                                                                             | RD-02 and RD-03 |
| Edit verifier and block previews                                               | A wrapped quote or unsafe split prevented delivery of other layout edits                   | The quote or boundary stays put, but safe table and prefix layout reaches the caller                                          | RD-02 and RD-03 |
| Source-mapped witnesses, dollar grammar, inline math and sentence-visible text | A retained fused or wrap finding gave exit 1 and refused formatting                        | Keep its coordinates, use `info` and exit 0 unless independent errors remain                                                  | RD-03           |
| Dollar repair wrappers and visible text                                        | A blocked paragraph prevented a nearby split, tab normalization or LF delivery             | Apply independent edits, report pending layout on input and retain information on the corresponding line of each output       | RD-02 and RD-03 |
| Live formatter oracle, generated replay and assessment                         | An uneditable boundary required error severity and a refused proposal                      | Require informational severity, successful original-byte delivery and independent rejection of inconsistent proposal evidence | RD-03           |
| Real-document controls                                                         | A tight boundary held the document and a malformed list caused refusal                     | The independent split survives and the list is held locally                                                                   | RD-02           |

In the open set, no file was refused, changed a second time, changed its page in both renderers or retained a sentence or formatter error.
One renderer disagreement remains.
The sentence stage made no edit after a local hold in 114 documents.
Layout retained 153 ranges in 120 documents, including six whole documents.
These counts distinguish an unchanged sentence pass from a complete document fallback.
The open differences comprise 169 Snapper-only splits, 4,510 Snapper-only joins and eight lost authored boundaries.
The new sample judged 246 breaks right, 47 wrong and seven matters of taste.
The recorded wrong kinds include documentation directives, citations, abbreviations, a quoted question and a literal question mark.
The held-back totals also had zero refusals, confirmed page changes, repeat changes and remaining errors, with 42 Snapper-only splits, 1,228 Snapper-only joins and no lost authored boundaries.

The maintainer approved three extensions after the first Step 2 comparison.
A complete possessive after a paired Liquid tag and a possessive or ordinal after closed inline math no longer open speech.
Previously a later sentence stayed on the same line in each case.
A recovered link remains an atom and a matched image label with an invalid destination keeps its opening punctuation.
Only surrounding plain text whose complete source spelling is independently verified supplies editable gaps.
Previously the recovery or the image opener could cancel an unrelated split.
The parser still exposes the same GFM tree and the verifier rejects unmatched source bytes, decoded gaps and link interiors.

Under RD-03 the multilingual runtime parity case now keeps its line 3 diagnostic as information and succeeds instead of exiting 1.
The raw oracle records informational severity on unchanged tight and nonbreaking boundaries.
The tight case was equivalent to pinned Snapper and is now an intentional divergence.
The nonbreaking case remains an improvement.
Both reference results stay unchanged.

With the three approved corrections, the open set retains 58 Snapper-only splits, 4,500 Snapper-only joins and eight lost authored boundaries.
No new differences appeared.
The one replacement sample is a correct split between independent sentences.
The held-back totals retain 17 Snapper-only splits and 1,219 joins.
Both sets still have zero refusals, confirmed page changes, repeat changes and remaining errors.

#### Step 3: Fix the common refusals

- **Files:** `src/formatting.js`, `src/markdown-printer.js`, `src/policy-formatting.js` and their tests.
- **Changes:** the three fixes in RD-06.
- **Done when:** the first three inputs in RD-06 format without a held block, their pages are unchanged and a second format changes nothing.
  The expected results are `- One\n\n  More text.\n\n- Two\n`, `Some text - more text\n` and the unchanged `Choose one **_or_** the other.\n`.

**Step 3 complete, 23 December 2026.**
All 13 guarded examples initially required a hold, including the three RD-06 examples.
The corrected list comparison calculates looseness independently at every list level.
Adding a blank line to a genuinely tight outer list still trips the guard even when its inner list is loose.
The printer checks indentation before removing it and joins prose that would otherwise become a marker.
It preserves the nesting of an emphasis node that is the only child of strong text.
All 13 cases now match their expected bytes without a hold, render the same page and repeat unchanged.

The open set went from 153 retained layout ranges in 120 documents to 21 in 17 documents.
Whole-document fallbacks fell from six to five.
No refusals, confirmed page changes, repeat changes or remaining errors appeared.
The comparison now includes one additional split inside styled block quote text and one additional join between links in a list.
That leaves 59 Snapper-only splits, 4,501 joins and eight authored breaks lost.
The eight new sample judgments include six correct breaks and two misplaced breaks in documentation directives.
The held-back totals show 12 retained ranges in seven files, with no change to the four safety checks.

#### Step 4: Install the closed math rule

- **Files:** `src/inline-math.js` and its tests.
  Afterwards remove `selectChain` and `selectExpressions` from `src/sentence-policy.js` and `disjointExpressions` from `src/literal-protection.js`, with their tests in `test/sentence-visible-text.test.js`, if nothing else uses them.
- **Reference check:** add a second, slow implementation to `test/inline-math.test.js`.
  Let it list every set of pairs that share no dollar sign and choose by the order in RD-04.
  Compare it with the scanner on short random strings over `$`, `\`, `a`, `2`, `.`, `!`, `=`, `+`, brackets, spaces and line breaks.
- **Existing tests:** about 124 expect a choice of the old ranking.
  They are in `test/inline-math.test.js` (52), `test/formatter-oracle-dollar-repairs.test.js` (29), `test/formatter-source-mapped.test.js` (12), `test/dollar-grammar.test.js` (9), `test/sentence-model.test.js` (7), `test/sentence-visible-text.test.js` (7), `test/dollar-reader.test.js` (5) and `test/formatter-oracle-contract.test.js` (3).
  For each one, record the old result, the new result and the clause that decides it.
  Never add a clause to save a test.
- **Done when:** the math inputs in the [findings table](#open-findings-and-what-closes-them) give the listed results, the memory and time tests pass, and Step 1 shows no Snapper-only break caused by a dollar sign.

**Step 4 complete, 23 December 2026.**
The eight open cases pass, and the exhaustive reference agrees on 2,000 short leaves and 1,000 generated chains.
The dense worker, heap and bounded scanning tests passed.
All Step 1 comparison counts match Step 3.
None of the 59 open Snapper-only splits occurs in a paragraph containing a dollar sign.
Across the 893 open documents containing dollar signs, only one formatted output differed from the signed Step 3 implementation.
It joined a line after a documentation directive and kept the formula bytes.
The separate replay that needs external historical evidence remains unverified.

**Expectation changes under RD-04.**
The eight open math examples failed every stage of their delivery tests at `c219722`.
The two independent property tests also failed there, reducing to `$2$` and `$a! A=+$a+$`.
They now enumerate every compatible set on short leaves and compare the selected intervals and continuation gaps with the scanner.
The three tests of the retired ranking functions gave way to these checks.
No archived observation or historical input changed.

**Current reading of the historical controls.**
The raw stage preserves ordinary spaces.
The printer folds them outside protected spans.
The archive keeps its original obligations and the current comparison checks its own target and the independently pinned Snapper result.

| Historical cases                                                                          | Prior target                                         | Current target                                                      | Rule                                                             |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `A/02`, `A/13`, `B/02a`, `B/02b`, `B/03`, `D/04`, `D/05`, `E/02b`, `E/07`, `E/12`, `E/13` | Unchanged with a fused notice                        | Unchanged without a finding                                         | The only adjacent pair protects its interior                     |
| `E/02a`                                                                                   | The historical split before Save was already retired | Keep the single line under RD-04                                    | The only pair wins                                               |
| `A/05`, `A/06`                                                                            | Keep spacing, with a fused finding in A/06           | Split before See and fold exposed spaces, with no remaining finding | The unit has no stop in A/05 and wins the nonnumeric tie in A/06 |
| `C/07`                                                                                    | Keep the formula                                     | Split before Extra and fold exposed spaces                          | The price and comma form the stop-free pair                      |
| `D/12a`, `D/12b`                                                                          | Keep the formula                                     | Keep one line and fold the exposed spaces                           | The nonnumeric start wins the stop-free tie                      |

The E/12 foundation check previously required a diagnostic where Snapper had none.
It now requires both engines to stay clean, and the negative controls introduce a spurious finding or a false exit.
C/12 and C/13 retain the original findings because a sentence end before a closing quote prevents a multiline pair.
The comma example C/07 and the conflicting second formula in selective recovery `exact-04` are the two known limits recorded under RD-04.

For `test/inline-math.test.js`, the raw sentence pass keeps spacing.
The printer and SDK collapse repeated ordinary spaces outside selected spans.
A new break below produces an editable finding and a clean repeat.

| Case or family                                                                                                                                                                                    | Old result                                                                                   | New result                                                                                                       | Deciding RD-04 clause                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `detached count before a second prose clause`                                                                                                                                                     | No pair, break before Wait                                                                   | Protect `$10 + tax (1). Wait a sec. 5$`, no break                                                                | An isolated adjacent pair wins even across sentence ends                                                   |
| `exact-1`                                                                                                                                                                                         | Both outside pairs unchanged                                                                 | Protect `$+$`, break before each Eq.                                                                             | The connector has no stop, both outside pairs have stops                                                   |
| `E02`, `symbolic`, `bridge-0` through `bridge-3`, `bridge-8` through `bridge-11`, and `a connecting operator cannot displace two nonoverlapping expressions` for all four operators               | Both outside pairs unchanged                                                                 | Protect only the dollar-wrapped connector, break before Case                                                     | The right pair contains a stop, then the connector beats the numeric left pair among stop-free pairs       |
| `operand, connector and annotation choices preserve both outside formulas` with any nonempty annotation and operand `x̄`, `(ab + 3)`, `log(2+3)` or `f(∞)`, all paddings, connectors and relations | Both outside pairs unchanged                                                                 | Protect only the dollar-wrapped connector, break before Case, Equation or See                                    | A combining mark or closing parenthesis permits reopening, then the same stop and numeric tie breaks apply |
| `price prompts exercise actual competition and preserve the authored right operand`, all 900 rows                                                                                                 | Required credibility labels including incomplete candidates, right pair and break before Use | Exact candidates, right only for space-ended prompt and both for all other prompts, same selected pair and break | Whitespace prevents closing, otherwise the right pair wins on stop level or nonnumeric start               |
| `shared signs leave complete right expressions and signed amounts available`, nightly rate                                                                                                        | No pair, fused finding on line 1                                                             | Protect from `$10/night` through `5$`, no finding                                                                | Escaped inner dollars do not interrupt the only pair                                                       |

For `test/dollar-reader.test.js`, each span includes both signs.

| Case or family                                                                                                                                                                                                                   | Old result      | New result                              | Deciding RD-04 clause                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `numeric spellings are prices alone and operands in equations`, all seven bare numbers between signs                                                                                                                             | No pair         | Whole input                             | An isolated pair needs no operator                                                                |
| `coefficient, group and unit roles survive adjacent instructions`, interval ending in `(0, 1)` with `cm for a one-time fee of 5$.`, all three variables and prefixes                                                             | Numeric formula | `$cm for a one-time fee of 5$`          | Closing parenthesis permits reopening, both pairs lack stops and the unit starts without a number |
| `counts and annotations do not confer arithmetic evidence on their own` (24), `charge qualifiers cannot hide a separate amount` (54), `measurement and alternative phrases remain local to the price` (36), every mixed spelling | No pair         | Opening amount through the final dollar | The only adjacent pair wins regardless of prose, escaped dollars or sentence ends                 |

**Dollar grammar (`test/dollar-grammar.test.js`).**
The historical tuples and all four digests remain fixed.
The following cases use the new expectations for the live routes.

- Selected spans and SDK examples `07a`, `07b`, `08`, `09`, `10`, `11b`, `dollar-mixed/{column,discount}` and selected spans `amount-0` through `amount-95` move from unpaired with a fused notice to one protected span with no notice and unchanged bytes.
  The same notice disappears for coefficient and group `02,13`, established products `04,05`, complete annotations `02b,07,12,13`, reviewed reader `01b,04,06b,07b`, adjacent charges `02a,02b,03` and terminal ownership prices 2, 4 and 6–11 (one-based).
  The next eligible suffix closes the prefix across prose, ignoring escaped signs.
- Selected spans and SDK `11a` and `dollar-mixed/imperative` move from a break before `Save` to unchanged bytes under that same pair.
  Escaped and prefix controls retain the break.
- Selected spans `term-199,219,239` move from the numeric limit to `$m/s² for .50$`, retaining the exterior informational finding.
  Both spans lack stops, so the nonnumeric start wins.
  Established products `12a,12b` likewise protect `$then pay 5$` and collapse the doubled arithmetic spaces.
- Selected spans and SDK `03`, coefficient and group `06` and reviewed reader `08` move from an intact formula and a fused notice to the unit through the final price, a break before `See` and no fused notice.
  Both spans have an operator before the first stop, so the nonnumeric unit wins.
  Coefficient and group `05` gains that break from unchanged text because the unit through the price has no stop.
  The SDK also collapses the exposed double spaces around `+` in all four cases.
- Independent products `07` moves from intact text to single spaces around `=` and a break before `Extra`.
  Stop-free `$5/h,$` precedes the competing formula with an internal stop.

**Sentence model (`test/sentence-model.test.js`).**

- Generated documents with `$2  +  ln x. See f(x)$m/s²` and `I paid 5$.` across every price, context and held state move from a preserved formula and separate final sentence to a protected unit through the price.
  Both spans have operators before stops, so the nonnumeric start wins.
  Printing collapses the arithmetic spaces and layout breaks before `See` except inside `Use (`.
- Ordinary prices (all non-singletons), independent price and equation prose controls and currency note scopes (all amounts and introductions) move from no span and a fused notice to a prefix-through-suffix span and no fused notice within a leaf.
  The next eligible sign closes even across prose.
  Emphasis still separates layout leaves and retains the fused notice, and escaping the suffix still prevents pairing.
- Shared endpoints add left candidates for the tax-included and per-ticket frames across all symbolic starts, prefixes and tails because the next sign can close regardless of words.
  Counts for neither, left only, right only and both change from `180/162/108/54` to `72/270/72/90`.
  For every frame and prefix with `$2  +  ln x. See f(x)$`, the two stop-free unit tails now win over the formula with a stop.
- Later amounts across all prefixes move from formula to suffix when a numeric formula ends in a non-letter, non-number before its sign and the tail through the amount is stop-free and starts without whitespace (unit, closing parenthesis or comma).
  A stop-free span wins outright or by its nonnumeric start.
  The `ln x` formula with `m/s²` also loses for all four tails with an intervening stop by the operator tie above.
  In those four tails the attached sentence becomes protected, exposing breaks after the leading price where present and before `See` outside parentheses.
  Other tails retain the exterior informational finding.
- Punctuation-led prose replaces the retired `independent: false` flag check with the exact second candidate `$. Alpha!Beta. I paid 5$`.
  The first pair still wins because only it has an operator before its first stop.

**Visible text changes in `test/sentence-visible-text.test.js`**

Line numbers identify the tests at `c219722`.

- L1403 (`$10+`, `$10.50+`, `$𝟙𝟘+`) and L1863 (`prices[0..20]`, all 21 rows in the revised table) went from unchanged with `fused` on line 1 to unchanged with no findings because adjacent signs pair across prose, ignoring escaped signs.
- L1500 (`gapExamples[0]`) joined after `Unit` and split after `4.` → join only because the ordinary soft gap continues the pair through `5$`.
- L1705 (`m/s². I paid 5$`) split before `I` → split before `See` because both pairs have operators before a stop (`+` and `²`) and the second avoids a numeric start.
- L1806 (`m/s for 5$`) unchanged → split before `See` because the second pair has no sentence end and outranks the first.
  In both unit cases, sentence layout keeps the double spaces around `+` and document formatting reduces them to single spaces in the exposed prose.
- L1819 (`Unit\tprice`) reported `fused` and normalized the tab with a check failure → clean in both modes with the tab preserved because the adjacent signs enclose both the tab and the attached sentence.
- L1863 (`$.99...\nfor now`) unchanged with `fused` and `wrap` on line 2 → only `wrap` on line 2 and a join because the lowercase continuation permits a pair spanning the gap.
- L2347 (`A second item is 10$`) split before both `A` and `Next` → split only before `Next` because the adjacent pair protects the first gap.
- Escaping the opening price restores the old price outcomes in each contrast.

**Dollar repairs and source mapping under RD-04**

The frozen cases, aliases and research hashes retain their historical meanings.
“Clean” means unchanged bytes and no sentence finding.
Where the printer removes padding, the raw sentence pass keeps those spaces.
Escaped contrasts retain the prior prose checks.

| Test family and IDs                                                                                                                                                                                                                                                                | Old result                                                               | New result                                                         | Deciding RD-04 clause                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Clause ownership `exact-01`, `cumulative-02`                                                                                                                                                                                                                                       | Split twice after the rate and instruction                               | Clean                                                              | The sole eligible pair protects both stops                                                       |
| Clause ownership `exact-05`, `cumulative-04`, selective recovery `exact-02b`, `cumulative-03`                                                                                                                                                                                      | Retain fused information on line 1                                       | Clean                                                              | The sole eligible pair protects attached punctuation                                             |
| Selective recovery `exact-04`                                                                                                                                                                                                                                                      | Protect both formulas                                                    | Split before Use and collapse padding in both formulas             | Stop-free pairs precede the pair containing a stop, then the earliest tie wins around `cm and (` |
| `review-a56e2df/03`                                                                                                                                                                                                                                                                | Keep both double spaces                                                  | Collapse both                                                      | Of two stop-free pairs the nonnumeric `cm` opener wins                                           |
| `review-a56e2df/{06,07,10a,10b,11,12}`                                                                                                                                                                                                                                             | Retain fused information on line 1                                       | Clean                                                              | One pair protects through the closing sign, including after US, skipping escaped signs           |
| `dollar-repair/{qualified-amount,qualified-amount-with-tail}`, payment alternative after Compute and It costs                                                                                                                                                                      | Split before Save or Table                                               | Clean                                                              | No words distinguish a price from a single eligible pair                                         |
| `dollar-repair/{charge-and-time,single-character-price-note,price-column-diagnostic,parenthesized-plural-with-diagnostic,rate-membership-diagnostic,subscripted-price-note}`, `textual-size-note-retains-fused` (now `textual-size-note`), `attached-prose-after-complete-operand` | Retain fused information on line 1                                       | Clean                                                              | The sole eligible pair protects attached punctuation                                             |
| `dollar-repair/{scoped-membership-reference-with-unit,scoped-membership-reference-phrase-with-unit,quotient-call-before-unit,dimensional-call-with-compound-suffix,compound-unit-with-prose-qualifier}`                                                                            | Keep padding and fused information                                       | Collapse padding and clear the finding                             | Membership and power give equal operator priority, then the nonnumeric unit wins                 |
| `dollar-repair/{quotient-call-with-nested-unit-power,unit-and-exterior-stop-after-quotient}`                                                                                                                                                                                       | Keep padding and fused information                                       | Split before See, collapse padding and clear the retained finding  | Equality and power tie, then the nonnumeric unit wins                                            |
| `dollar-repair/superscript-unit`                                                                                                                                                                                                                                                   | Split before I paid                                                      | Keep one line and collapse padding                                 | Raised digit and membership tie, then the nonnumeric unit wins                                   |
| `dollar-repair/attached-unit-with-prose`                                                                                                                                                                                                                                           | Clean                                                                    | Collapse padding                                                   | The stop-free unit pair wins                                                                     |
| `dollar-repair/escaped-amount-operand`                                                                                                                                                                                                                                             | Clean                                                                    | Split before See and collapse padding                              | The escaped sign is skipped and the stop-free unit pair wins                                     |
| `opening-field/symbolic-binder/{space,lf,crlf}/{space,lf}`                                                                                                                                                                                                                         | Hold the opening gap and fused information on line 1 or 2, delivering LF | Join the field, collapse padding, deliver LF and clear the finding | Membership and power tie, then the nonnumeric unit wins                                          |
| Source mapped `exact/04b`, `exact/07`, `cumulative/10a`                                                                                                                                                                                                                            | Split before Save or Get                                                 | Clean                                                              | A lone pair protects even an ideographic stop                                                    |
| Source mapped `exact/06`, `cumulative/10b`, `cumulative/12`, `cumulative/13`, `control/indexed-price-note`, `{lf,crlf}/later-paragraph-fused` (unescaped now `later-paragraph-paired`)                                                                                             | Retain fused information on line 1 or wrapper line 3                     | Clean                                                              | The sole eligible pair protects attached punctuation                                             |
| Source mapped `exact/08`                                                                                                                                                                                                                                                           | Clean                                                                    | Split before See and collapse padding                              | The stop-free pair starting with `-volt` wins                                                    |
| Source mapped `ordinary spacing`                                                                                                                                                                                                                                                   | Split before Discount and collapse spaces                                | Clean                                                              | The sole eligible pair protects the stop and padding                                             |

#### Step 5: Add the quotation and initial rules

- **Files:** `src/sentence-layout.js` and its tests.
- **Changes:** the three rules in RD-05.
  Apply rules 1 and 2 in both `formatSentences` and `auditSentenceLayout`, and rule 3 in `followsAbbreviation`.
- **Done when:** every approved quotation test passes unchanged and these examples hold:

| Input                                                                      | Result                            |
| -------------------------------------------------------------------------- | --------------------------------- |
| `The owner chose **“Accept the limit.”**\nThe note records that choice.\n` | unchanged, v5 now joins the lines |
| `He asked “Why?”\nand left.\n`                                             | unchanged                         |
| `The run ends with a Q&A. A later step sends the notes.\n`                 | breaks after `Q&A.`               |
| `The export uses PROV-O. Each record has a source.\n`                      | breaks after `PROV-O.`            |
| `The essay is by J.-P. Martin. It is long.\n`                              | breaks only after `Martin.`       |

Two known differences remain after this step.
Snapper breaks after the bracket in `A key for each tag (e.g. !!null, !!int ...). Yaml output is shown.` and v5 does not.
v5 breaks before the bracket in ``Support `import defer ...` (#1682)`` and Snapper does not.
Fix each with one rule about an ellipsis before a bracket, or record it.
Of the nine other breaks that only Snapper makes, one is a Snapper mistake.
Eight format like Snapper once their sentence stands alone, so reduce them from the whole paragraph.

**Step 5 complete, 23 December 2026.**
Nine quotation and initial examples failed on the signed Step 4 parent.
The quotation tests retain their approved expectations.
The additional cases require the three RD-05 rules in the raw formatter, audit and SDK.
A recovered autolink supplies diagnostic text only when its range is known.

The eight open lost-break reports reduced to three causes.
One break followed a closing quote inside strong text.
Five followed a sentence stop and one or more invisible HTML comments, including a multiline comment.
The old gate test observed a lost break in that case.
It now checks that comments cannot turn a sentence end into a continuation and still verifies detection of a removed boundary independently.
The remaining two are correct joins across a bracketed omission and an unfinished bracketed phrase.
The fixture identifies both by document, paragraph and gap.

The frozen set differs from the original trial.
The parenthetical YAML example and the code example before an issue number above remain documented limitations.
The earlier trial's nine other differences do not identify cases in this set.

The open set went from 59 to 54 Snapper-only splits.
The 13 additional Snapper-only joins in the 4,514 total cross real sentence boundaries.
One follows an omission in brackets and the other 12 follow comments.
The comparison now identifies each by name and location.
No correct authored break was lost in the eight reviewed cases.
The held-back totals show 16 Snapper-only splits, 1,219 joins and no lost breaks.
Both sets still pass the four safety checks.

#### Step 6: Join wrapped lines

- **Files:** `src/source-positions.js`, `src/sentence-edit-verifier.js`, `src/sentence-layout.js` and their tests.
- **Changes:** RD-07.
- **Existing tests:** one expects the old result, "lazy joins preserve adjacent inline atoms and independent visible punctuation" in `test/formatter-edit-verifier.test.js`.
- **Done when:** the verifier still rejects an edit inside code, a heading, a table or a block quote, Step 1 shows no wrapped line without an accepted reason, and these examples hold:

| Input                                                  | Result    |
| ------------------------------------------------------ | --------- |
| ``- Write the review to\n  `out.md` in the folder.\n`` | one line  |
| `- To start, read\n  [the guide](guide.md) in full.\n` | one line  |
| `The setting is **off by\ndefault** here.\n`           | one line  |
| `The setting is [off by\ndefault](a.md) here.\n`       | one line  |
| `> The setting is **off by\n> default** here.\n`       | unchanged |
| ``Run `tool\n--flag` first.\n``                        | unchanged |

The 28 lines that remain wrap inside reference-style link text, or directly after code or a link inside styled text.
Fix or record them under check 5 of Step 1.

**Step 6 complete, 23 December 2026.**
The first trial reduced the 4,514 open Snapper-only joins to 505.
Joining the displayed text of full reference links, carrying the next styled sibling as context and checking recovered list indentation against parser positions removed 153 more.
The identifier of a full reference stays separate.
Shortcut and collapsed labels retain their authored text.
The second trial contained 352 joins, 54 splits and two correctly joined mid-sentence omissions.
The fixture explained 363 locations, leaving 16 joins and 29 splits for the maintainer.
No refusals, independently confirmed page changes, repeat changes or remaining errors appeared in the second trial.

The Step 1 list probe and lazy-join test previously required a wrap before an inline atom.
RD-07 now joins the complete gap and the verifier still rejects partial indentation.
The visible-text test formerly kept the display wrap in all three reference forms.
RD-07 now joins the full reference and reports the input wrap on line 2, while shortcut and collapsed identifiers stay unchanged.
Nested text now contributes protected math ranges to the generated verification test, with only joins eligible inside styled text.
The old quote-prefix tests admitted complete explicit prefixes in the verifier even though the planner preserved them.
They now prove the physical gap is complete and require the verifier to refuse the join as well.

On 23 December the maintainer accepted 24 exact locations by document, paragraph and offset for 5.0.0.
The fixture distinguishes those decisions from protected boundaries and demonstrated Snapper mistakes.
The other 21 locations require four corrections.

- Recognize the low Czech opening quote and its high closer without changing the conventional curly pair.
- Keep an ellipsis within two adjacent identifiers that have the same stem and decimal suffixes.
- Treat a factorial before the closing floor delimiter as part of the mathematical notation.
- Allow an independently verified list continuation after a standalone HTML comment.
  Keep the original kind of a masked block so an element such as `<div>` cannot acquire this permission.

All 21 differences disappeared in the five affected documents.
Releasing the held paragraph also joined one more continuation in a template assignment.
Eleven other differences surfaced inside paired Czech speech.
The reference breaks those quotations internally and keeps equivalent high-quote controls together.
The fixture records those reference errors separately from the 24 named acceptances.
The final open comparison accounts for all 397 differences, comprising 57 splits, 338 joins and the two mid-sentence omissions.
All 300 open sample judgments have been recorded.
The held-back totals show 19 splits, 122 joins and no lost breaks.
Both sets still have zero refusals, confirmed page changes, unstable second passes and remaining sentence or formatter errors.

#### Step 7: Shorten the guide to the written rules

- **Files:** `docs/consumer-guide.md` and `docs/release-templates/CONTRIBUTING.md.in`.
- **Changes:** replace the math bullet with the rule in RD-04 and add the RD-05 rules to the quotation bullet.
  Replace the paragraph that says one sentence can stop edits throughout the document with the behavior in RD-02.
  Say which wrapped lines stay as written, and explain what an `info` finding means.
  Update the contributing advice about refused writes with `sentence/fused` findings.
- **Done when:** every rule that a review may enforce is in the guide, and both files pass the Markdown check.

**Step 7 complete, 23 December 2026.**
The maintained consumer guide and contributing templates now describe the approved rules and retained findings.
The sentence section shrank from 10,735 to 9,250 UTF-16 code units.
The new example test failed on the old guide and passes against the formatter.
The release projection and both generated Markdown documents pass their checks at the published paths.
Checking unexpanded templates in their storage directory reports the same nine guide and eleven contributing link errors on the signed parent and the revised files.
The templates rely on substitution of release variables and on relative links from the destination directory.
The formatter and the real-document decision files are unchanged from Step 6.

#### Step 8: Restore the publication scripts and set the baseline

- **Restore from `2bf8a24adc27434dbce2417a09eefd6d306e6bdd`:**
  - in `scripts/`: `publication-history.js`, `publication-origins.js`, `publication-artifact.js`, `publication-attempts.js`, `release-history.js`, `release-staging-recovery.js`, `release-staging-evidence.js`, `release-assets.js`, `release-continuation.js`, `stage-release-package.js`, `release-controller.js` and `release-operation.js`;
  - in `test/`: `core-only-release.test.js`, `publication-attempts.test.js`, `publication-history-fixture.js`, `publication.test.js`, `release-continuation.test.js`, `release-controller.test.js`, `release-fixture.js`, `release-history.test.js`, `release-payload-fixture.js`, `release-payload.test.js` and `release-staging.test.js`.
- **Delete:** `scripts/publication-history-verifier.js` and `test/publication-history-parity.test.js`.
- **Documentation:** remove the paragraph about schema 2 origin maps from `docs/release-operations.md`, and add the recovery table from RD-08.
- **One loss to check:** the rollback drops `matchesRecoveryTarget` and `primaryRecoveryArchiveOptions`, which let a partial recovery read an older core archive.
  Rehearse one partial recovery with the restored scripts.
  If it cannot read the 4.0.1 archive, keep those two functions, their callers and their tests.
- **Performance policy:** in `scripts/release-coordinates.js`, let `requiresReleasePerformance` return `false` when the release contract's backend is `first-party`.
  Update the tests and the sentence in `docs/performance-paired-qualification.md` that calls the policy open.
- **Done when:** `npm run graph:dependencies`, `npm run check:architecture`, `npm run check:source` and the complete test suite pass, and the readiness check accepts a 5.0.0 candidate without paired evidence.
  Run the release tests with the project's Python environment active, because several need it.

**Step 8 completed on 23 December 2026.**
All 23 restored files match signed `2bf8a24` byte for byte, and both later verification files are gone.
Before restoration all 23 differed and both later files were present.
The restored controller twice admitted the original 4.0.1 archive in an isolated partial recovery using the signed history and 20 verified release assets.
It refused a changed journal and a changed package, so neither recovery helper was retained.
The 5.0.0 rehearsal reached one simulated registry request and refused a replay.
No provider received a write.

The old test required the first-party review to reject missing paired evidence.
RD-09 now admits a fresh 5.0.0 review with neither comparison field, rejects incomplete evidence and still requires the measured restore.
The producer selects measured corpus runs without looking up a comparison, and both reference lanes reject correctness-only results.
The focused checks passed 325 tests with 12 skips.
The dependency graph, architecture, source checks and full suite passed.
The real-document gate retained the Step 7 totals and no unexplained differences.
The rehearsals do not establish hosted qualification or the packed time and memory limits.

**Approved correction before Step 9, 23 December 2026.**
The first-party OwlAPI check previously required 5,993 findings, including 16 extra layout errors and 148 fused lines.
The signed formatter now produces 5,854 findings.
Every one of the 5,829 frozen findings remains in order.
The 25 additions are 17 layout errors and eight informational holds.
The previous count test rejected this report and the CI reader accepted the obsolete digest for v5.

RD-02 and RD-03 allow the formatter to split 138 fused lines in `docs/implementation-plan.md` and ten in `docs/ontology-lifecycle-capability-implementation-plan.md` in the pinned OwlAPI tree.
All 148 splits preserve the text, all eight ranges remain intact and both pages render the same.
The second plan now has editable layout drift, which accounts for the extra layout finding.
The second format writes nothing.
The maintainer approved a separate first-party pin and rule counts after validation.
The historical pins, frozen reports, 3,644 WebVOWL findings and resource gates are unchanged.

#### Step 9: Review each part once

**Replaced on 23 December 2026.**
Steps 9.1 to 9.9 of the [current revision](#order-of-the-remaining-work) take over.
The text below is the record of the seven reviews up to `0372742`.

Review the formatter (Steps 1 to 7) and the publication change (Step 8) as two checkpoints under the review contract.
Before each one, run the full source checks, the 130 pinned documents, the external corpora and the Step 1 gate.

##### Approved resumption of Step 9 on 23 December 2026

###### Maintainer-approved continuation after `60ab658`

The guarded review of the redesign covered 93 paths from `dce9ecb` and the 14 changed paths from `f087614`.
It confirmed all seven preceding findings corrected.
The lead reproduced two new P1 and six P2 findings at signed `60ab65899cdf743b4788c7bd11ec76e9db9e28a5`.
That head passed 831 focused tests and 3,210 full tests with 27 skips.

On 23 December the maintainer authorized continued correction and up to three further reviews if needed.
Keep the existing route and original base.
The first review covers this correction and its direct effects.
Resolve reproduced findings in a separate signed correction before dependent work.
Use the final cumulative ordinary review for the publication checkpoint when the formatter settles.
Stop for the maintainer if the allowance runs out with a required review or blocker outstanding.
All other stop conditions, protected files, limits and release exclusions still apply.

Test the eight failures before changing their owners.
Keep the public operation, raw sentence pass, verifier, printer and independent comparison consistent at these boundaries.

- A block-level slash opener inside an inline preformatted region released text early.
  An indented closing tag lost code content or held later independent prose.
  Under RD-02, use parsed HTML boundaries across both scopes and retain uncertain content.
- A single literal spanning 1,001 paragraphs exceeded the diagnostic budget.
  Count one contiguous hold before applying the existing ceiling and keep distinct findings chargeable.
- A declined ordered marker lost indentation and became a list in the printer.
  Preserve its structure under RD-05 and RD-06.
- A decoded closer, visible code and an empty markup line each hid a finished sentence.
  Use displayed characters and the actual source coordinates, carrying the RD-05 boundary until visible text resolves it.
- Reinterpreting an escaped opening tag as a block hid a removal at offset 20.
  Preserve the identities of the original inline tokens through the comparison under Step 1 check 5.

Use the same focused and full checks, physical corpora, source checks, 694 comparisons and real-document gate before crediting the signed correction.
Retain all earlier evidence and count each new native session against the approved allowance.

The eight findings failed their initial examples at `60ab658`.
The correction reads authored HTML tags before tree repair, shares the contiguous literal range between formatting and diagnostics and preserves indentation for declined ordered markers that can interrupt prose.
The visible boundary scan uses decoded characters and code hints while retaining physical source offsets.
The independent comparison carries original HTML ranges through paragraph projection.
The 18 targeted cases pass, including the 1,001-paragraph example with one hold.
An independent replay passed 44 LF and CRLF cases and the verifier rejected ten attempted literal joins.
The 399 open differences and all 300 sample decisions are identical to the preceding checkpoint.
Open holds fell from 28 ranges in 23 documents to 21 in 17, including the same five whole-document fallbacks.
The 1,141 anonymous documents have 19 reference-only splits and 121 reference-only joins.
Neither partition has refusals, confirmed page changes, repeat edits or remaining sentence or formatter errors.

The first additional review covered 94 paths from `dce9ecb` and the 848-line correction from `60ab658` to `7378a4b`.
That head passed 874 focused tests and 3,228 full tests with 27 skips.
The review confirmed the previous eight corrections and found three P1 and seven P2 cases.
All ten reproduced.

The next correction keeps a single interpretation of HTML in source order across Markdown blocks, nested styles, comments, raw text and foreign elements.
Separate scans had released literal content early in all three P1 cases.
RD-02 protects the complete interval.
The held quotation used to hide distinct findings outside the literal.
RD-03 still charges those findings, while the literal contributes just one hold.
The printer retains the columns left by a partially consumed tab and uses the original indentation for recovered prose when a marker join is declined.
The first trial control expected an authored break before a hyphen and lowercase continuation after a quotation.
RD-05 protects capitals and digits there, and RD-06 joins that eligible marker.
An independent control keeps the indentation when the preceding stop prevents a join.
Displayed endings now govern dollar continuations, HTML code and TeX quotation starters under RD-04 and RD-05.

The independent comparison now distinguishes synthetic delimiters from the same characters in authored prose.
It found one additional open removal inside a full reference label.
The exclamation mark belongs to the Rust macro name `dbg!` and the lowercase word that follows continues the phrase under RD-07.
The 400 explained differences comprise 56 splits, 341 joins and three removals.
The held-back totals show 19 splits, 121 joins and one removal.
Both partitions still report zero refusals, confirmed page changes, repeat edits and remaining sentence or formatter errors.

The second additional review covered 95 paths from `dce9ecb` through `f510aab` and the 963-line correction from `7378a4b`.
The signed correction passed 1,787 focused tests and 3,246 full tests with 27 skips.
The reviewer confirmed the preceding ten examples corrected and reported four P1 and seven P2 findings.
All eleven reproduced.

The third correction removes document-wide HTML tree construction from literal detection.
The old formatting-element scan made 124,750 comparisons for 500 unpaired openers and 499,500 for 1,000.
The new lexical pass makes zero comparisons in that loop at both sizes.
It preserves comment endings, incomplete tag boundaries and raw text, and keeps each footnote's HTML state separate from the body.
RD-02 protects the complete literal range.
RD-03 excludes covered punctuation before auditing the surrounding paragraph so it cannot hide independent findings.

RD-06 now preserves indentation in container-relative columns and carries a declined marker through a selected dollar range.
RD-04 preserves the spacing after a factorial and a multiplication operator because a freestanding operator cannot close emphasis.
Under RD-05 a footnote reference can defer the starter decision to the next visible word.
The comparison now retains evidence of a finished quotation through nonbreaking padding at the original projected offset.
An unused footnote still blocks writing under its lint rule.
The separate control references the footnote to verify the successful public edit.

The 400 explained open differences and all 300 judgments are unchanged.
Open candidate-only splits decreased from 22,049 to 22,044.
Both sets retain their previous safety totals.

The third additional review covered 95 paths from `dce9ecb` through `0372742` and the 900-line correction from `f510aab`.
The signed correction passed 1,802 focused tests and 3,261 full tests with 27 skips.
The reviewer confirmed the preceding eleven examples corrected and reported four P1 and eight P2 findings.
All twelve reproduced, and four inputs behind three P1 findings changed the page through the public operation.
The approved review allowance is used up, so the open findings moved to the [current revision](#what-happens-to-the-twelve-findings).

###### Starting point of the redesign

**SLICE-009 covers one redesign of the formatter and its independent comparison.**
The maintainer approved the revised plan and resumed implementation after the two repair rounds stopped.
Keep the selected methodology-only route, the original signed review base `dce9ecb` and the existing publication checkpoint.
Start from clean signed `8f7e663369124228ef111fc8a42616d1e3d03bbb` on `three-oh-five`.
The second repair review covered the 93 paths from the original base and the 721-line repair from `bd2c791`.
Its verdict was incorrect.
All nine preceding examples were corrected, but all seven new findings reproduced, including a confirmed page change.
The earlier 3,184 passing tests, 27 skips and clean frozen comparison establish the starting point only.

The remaining decision is whether a particular authored gap can be edited.
The printer currently answers from one text leaf before the sentence pass sees the paragraph.
The sentence pass separately inspects raw punctuation, sibling endings and hidden HTML wrappers.
Those answers diverge when a quote, a comment and a marker occur together.
Earlier fixes moved the error to the next wrapper combination.
The revised design gives the printer access only to edits approved for the exact parsed input.
Retain the source when that proof fails.

###### Basis for the design

- [CommonMark parsing](https://spec.commonmark.org/0.31.2/#appendix-a-parsing-strategy) resolves block structure and references before inlines.
  [GFM list items](https://github.github.com/gfm/#list-items) and [line breaks](https://github.github.com/gfm/#hard-line-breaks) make the container, marker, indentation and hard-break syntax material.
  A printer that strips indentation can create a block even when the original gap belonged to prose.
- [HTML syntax](https://html.spec.whatwg.org/multipage/syntax.html#start-tags) and [the pre element](https://html.spec.whatwg.org/multipage/grouping-content.html#the-pre-element) explain why a slash cannot release preformatted content.
  Preserve uncertain literal intervals before any normalization.
  Whitespace folding in the semantic comparison cannot prove that a preformatted newline survived.
- [DOM descendant text](https://dom.spec.whatwg.org/#concept-descendant-text-content) follows text in tree order.
  [Unicode sentence boundaries](https://www.unicode.org/reports/tr29/#Sentence_Boundaries) treat closing punctuation and spacing as context.
  Use these principles to carry a visible stop through markup.
  RD-05 and the consumer guide decide the actual breaks, including permitted padding, initials and quotations.
- [Unist positions](https://github.com/syntax-tree/unist#point) give offsets in UTF-16 code units.
  Keep a separate source interval for each gap even when markup supplies no visible word.
  [Prettier's printer design](https://prettier.io/docs/technical-details) separates the representation of a break from its output.
  Reuse the existing compact edit stream for that purpose.
  The parser, scanner, literal masks and verifier already ship with the package.
  No dependency, public tree field, schema or installation changes are needed.
- [Property testing](https://fast-check.dev/docs/introduction/what-is-property-based-testing/) motivates varying the placement of wrappers independently of the expected words.
  Keep minimal failing examples with exact expected bytes alongside the combinations.
  A second pass alone would accept the stable but destructive preformatted result.

###### Implementation and evidence

The lead owns integration and the signed local checkpoint.
The following parts form a single tested change because a partial printer or comparison can conceal the same loss.

1. Reproduce the seven findings before editing runtime code.
   Exercise the raw sentence pass, the public logical operation, its independent check, the second pass and the page comparison where applicable.
   Keep the earlier 22 regressions and ordinary editable controls.
2. In `src/literal-protection.js`, bound literal spans from parsed tag tokens.
   Protect the full outer interval when a nested opener can consume its closer.
   An isolated unmatched code tag keeps its existing prose behavior.
   Reject a proposed edit within a protected interval independently in the source verifier.
3. In `src/sentence-layout.js` and `src/source-positions.js`, follow the displayed suffix and next word in source order through nested formatting, parsed tags and invisible comments.
   Respect hard breaks, badges, literal boundaries, quote prefixes and hidden destinations.
   Use the same decision for plain and styled joins, diagnostic admission and any preliminary join scan.
   Permit a recovered sibling to bound a gap only when its missing bytes are exactly the verified continuation indentation.
   Decide the possessive and the join on that same input, or leave the paragraph intact.
4. In `src/markdown-printer.js`, treat marker detection as a request.
   Consume only a matching join from the completed sentence decision, after paragraph holds and source verification.
   Preserve a declined break and avoid promoting its marker to a new block.
   Reuse at most one approval set per printed source view and discard it after that view.
   Pass original mask metadata through the layout caller when needed.
   Never reuse a decision across different source bytes, masks or trees.
   Keep the bounded reparse, resource limits and local fallback.
5. In `scripts/real-documents.mjs`, determine the visible sentence ending independently of the formatter.
   Tags, empty anchors and comments contribute no words.
   Retain the original three-way alignment, existing paragraph offsets, fixture identities and anonymous partition totals.
   Keep all 300 judgments and investigate each changed difference against RD-01.

The regression cases must distinguish these outcomes.

- `Example: <pre>**first\nsecond**<pre/></pre>` must keep its literal newline.
  Previously both renderers reported a changed page while the public operation succeeded.
- `**Say “*Stop!*”\n2. next**` and the deeply indented marker after unresolved TeX speech must keep their breaks under RD-05.
  The printer formerly joined them.
  Ordinary deeply indented prose markers still join under RD-06.
- Keep the break before `Next.` after `„<em>Stop!</em>“`, a quoted stop with a comment inside emphasis and a padded closer inside HTML.
  All three used to join.
  A quoted title without a stop can still continue.
- In `- [Contact\n  a@b.org][]'s addresses. Next item.`, the earlier direct pass split only on its second call.
  Verify stable first-pass behavior, unchanged address bytes and the two-space continuation before `Next` when edited.
- For `<em>Stop!</em><a id="end"></a>\nNext.`, the independent comparison formerly reported nothing.
  Removing the break must report `authoredRemoval` at offset 30.
  A real word in the anchor must change that decision.

Run the relevant sentence, printer, literal, verifier, parser, property and real-document tests.
Apply section 6 and run `npm run check:source`, `npm test` and `node scripts/real-documents.mjs` before signing.
Recheck the 694 comparisons, GUM, mdreflow and all 130 pinned documents before each review.
The two approved corpus reports still require their exact order and counts.
Check the full pinned range and the precise redesign delta in one guarded native review.
Earlier verdicts and repair counts remain in the record.
If a reproducible blocker survives this approved redesign, stop for the maintainer.
When settled, the final cumulative review runs from the original base through the final signed head and includes the publication change.
Retain failed evidence and the last signed head on interruption.
A change to the approved rules, corpus expectations, review authority or any other stop condition returns to the maintainer.
Keep Step 10, the deferred backport, external reviews and both holdout panels out of scope.

###### Implementation measurements on 23 December 2026

The plan was signed at `f087614` before implementation.
Sixteen of the first 18 new tests failed on the previous formatter.
Both ordinary prose controls passed.
The eight reported inputs now pass through the direct and public paths with LF and CRLF.
Marker batches of 16, 32 and 64 examples each required one candidate parse for the printer's approval set.
The source verifier also rejects a forged join in a literal that crosses an emphasis or paragraph boundary.

Two independent renderers showed that a blank line after an unclosed outer `pre` does not end its whitespace-sensitive region.
The first proposed control expected the next paragraph to rejoin.
RD-02 instead requires preserving that paragraph until the element closes.
The positive control now closes both elements and the preceding paragraph can still be edited.
The old masking test expected only three comment properties.
It now checks the same three plus the original literal classification and the complete wrapper end required by the shared decision.
The comparison uses micromark's inline token positions because a repaired HTML fragment can omit an end tag whose opener precedes the paragraph.

The gate explains all 399 open differences, comprising 56 Snapper-only splits, 341 Snapper-only joins and two mid-sentence omissions.
One newly observed reference join combined two complete sentences across a line break element.
The guide keeps those sentences on separate lines.
Two figure boundaries and one styled quotation now agree in open document `b619358411ad60bcab503c6066539e358926735bb2c778566270d52d66865511`.
The earlier acceptance at paragraph 79, offset 100 remains part of the decision history at `8f7e663`.
The open set has 28 held ranges across 23 documents, including five whole-document fallbacks.
The anonymous totals show 19 splits, 121 joins and no lost breaks.
Neither partition reported a refusal, confirmed page change, repeat edit or remaining sentence or formatter error.
One renderer disagreement remains on the open set.
Step 9 clearance still requires the bounded redesign verdict and the final cumulative ordinary review.

**Formatter review and first repair round, 23 December 2026.**
The read-only native GPT-6.3 Astra Max review of `dce9ecb` through `f876bf8` covered 55 paths and 39,398 diff lines.
The verdict was incorrect with three P1 and ten P2 findings.
All thirteen reproduced before repair.
The pinned replay accepted 5,854 OwlAPI and 3,644 WebVOWL findings in order after the separately approved qualification correction at `f202c3b`.
All 694 formatter comparisons were stable with no reference-only success.

| Former result                                                                                               | Required result and rule                                                                                  |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Styled joins changed preformatted HTML and code with a slash at the end of an unquoted attribute            | Preserve the paired contents literally under RD-02 and the approved code rule.                            |
| A numeric split relied on a second split that the printer discarded                                         | Keep the unsplittable chain and report information under RD-03.                                           |
| Nested joins combined badges, an attached break or a stop followed by a comment                             | Retain these authored boundaries under RD-07.                                                             |
| Czech closers lost an authored break and misclassified paragraphs with TeX quotations                       | Apply RD-05 with both accepted high closers.                                                              |
| Marker normalization joined explicit quote continuations                                                    | Keep their breaks under RD-07 and continue to join eligible lazy lines.                                   |
| A recovered list gap stopped short of the following inline and a styled unresolved label hid a possessive   | Verify the complete gap under RD-07 and recognize the bracketed host under the approved possessive rule.  |
| The gate ignored anonymous safety failures, missed some authored removals and accepted too many diagnostics | Apply Step 1 checks to both partitions, count all supported stops and enforce the public document budget. |

The 26 focused examples and controls include direct sentence results, public formatting, a second pass and an independent check.
The first trial held two extra blocks in an open document because they lacked a quote prefix.
The repair distinguishes authored prefixes from lazy continuations.

**Second formatter repair round, 23 December 2026.**
The bounded native review retained `dce9ecb` through `bd2c791` as context and assessed the 830-line repair from `f202c3b`.
It confirmed the thirteen examples corrected and returned one P1 and eight P2 findings on related inputs.
All nine reproduced.
The first repair passed 691 focused tests and 3,161 full tests with 27 skips.

The second repair narrows the behavior that recurred.
Apparent self-closing syntax no longer releases paired preformatted or code content under RD-02.
The printer no longer joins numeric continuations independently of other marker lines.
Only a verified gap with preceding text in the same leaf is eligible.
RD-05 requires ordered directional pairs and keeps a visible stop through nested styling and comments.
RD-07 keeps badge lines through textless wrappers and accepts a proved gap up to a recovered sibling.
The unresolved possessive rule now uses contiguous parsed inlines without inspecting attribute or destination brackets.
The Step 1 comparison now sees a stop before closing HTML and applies the combined diagnostic budget, including hold notices.
The isolated comparison checks same-document fragments without resolving external files against the checkout.

All 12 wraps after quoted reference titles rejoin.
The decision file records six newly protected sentence endings across closing tags, emphasis and comments.
Two old differences before numbered lines after Chinese full stops no longer occur.
The open set now has 57 reference-only splits, 342 reference-only joins and two mid-sentence omissions, with all 401 differences explained.
There are 29 held ranges in 25 open documents, including five whole-document fallbacks.
The aggregate held-back totals show 19 splits, 121 joins and no lost breaks.
Neither partition has refusals, confirmed page changes, repeat edits or remaining sentence or formatter errors.

#### Step 10: Freeze and release

1. Fetch `origin` and check that the branch contains `origin/main`.
   If it does not, follow RD-11 and repeat [Step 9.7](#step-97-pass-all-local-checks).
2. With the maintainer's approval, push the branch, mark the pull request from [Step 9.8](#step-98-run-the-hosted-checks-early) ready again and let the required `CI / acceptance` check pass.
3. Freeze the candidate.
   Reveal the held-back documents from Step 1 and open the sealed holdout panels once.
   Fix a failure only if it breaks a written rule or changes content.
   Never change a rule to suit a holdout case.
4. Follow Slices 3B to 3D for package checks, all Node versions, the final review and then the Security review.
   The review of [Step 9.9](#step-99-review-once) counts as the final review if no source file has changed since.
   **Items 1 to 4 are done** for `a8b0486`, and [the final review and the freeze](#the-final-review-and-the-freeze) lists the results.
5. Merge with a merge commit, stage 5.0.0, approve it with two-factor authentication, verify the public version and finish the GitHub release.

### Review Contract

**Changed on 23 December 2026:** [RD-17](#rd-17-judge-what-a-user-can-see) narrows item 2, and [Step 9.9](#step-99-review-once) replaces items 4 and 5 for the last review.

1. The scope is the written rules in the guide and `docs/release-operations.md`, plus the changed code.
2. A finding blocks only if a script reproduces it and it is one of these:
   - the rendered page or literal content changes;
   - the program crashes, hangs, refuses a document or exceeds a budget;
   - a second format changes the output;
   - a written rule is broken;
   - a check in Step 1 fails.
3. Each finding states the input, the result, the expected result and the rule that says so.
   Without a rule or one of the harms above, record it as a known limit and close it.
4. The first round covers the full change.
   A later round covers only the repair and the code it affects.
5. There are at most two repair rounds per checkpoint.
6. If a defect family returns after its repair, remove or narrow that behavior so the text stays as written.
   Do not add another special case.
7. Keep the existing rules for reviewers: one combined read-only session per checkpoint, complete coverage of the change, and Security only after ordinary review is clean.

### Open Findings and What Closes Them

| Finding                                                                 | v5 at `294443a`                                     | Result with this revision                          | Closed by       |
| ----------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------- | --------------- |
| `Compute $2··/··x². See eq. 2$.` and the same with `=··\|x\|`           | removes formula spaces and splits inside            | unchanged                                          | Step 4          |
| `Compute $2··+··sin (-2). Case 2$.` and the same with `/··max (2, 3)`   | removes formula spaces and splits inside            | unchanged                                          | Step 4          |
| `Compute $2··f(x). Case 2$.`                                            | removes formula spaces and splits inside            | unchanged                                          | Step 4          |
| `Rate: $10/month (US). Hurry!Next. Use f(x)$x··+··y$.`                  | removes formula spaces                              | unchanged                                          | Step 4          |
| `Rate: $5/h. Use f(x)$x··^··2. See Equation 2$.`                        | removes formula spaces and splits inside            | breaks only after `$5/h.`                          | Step 4          |
| `Price: $10 - \$5. Use f(x)$x··+··y$.`                                  | removes formula spaces                              | breaks only after `\$5.`                           | Step 4          |
| `He said “``Use 12” boards. Read “Chapter 2” now!''”\nNext.`            | splits the quotation and joins the next line        | unchanged                                          | Step 5          |
| `He said ``Wait! Type « here.''\nNext.`, and the same with `「` or `（` | splits the quotation and joins the next line        | unchanged                                          | Step 5          |
| `He said `` Wait! Do it! ''\nThen he left.`                             | joins the next line                                 | unchanged                                          | Step 5          |
| The same text on one line                                               | does not split                                      | does not split, although Snapper does: known limit | Review contract |
| `9. Test\n1. [x]\n   $$\n       > 0\n   $$\n`                           | refuses the document                                | unchanged                                          | Step 2          |
| `- [x] $$\n      > 0\n      $$\n`                                       | correct, and wrong only when the printer runs alone | correct                                            | Review contract |

The eleven publication findings are npm responses and step inventories for attempts that did not run, native ownership, older predecessor journals, setup retry archives, companion digests, repository identity, restore-waiver authority, acquired archive identity, artifact IDs without a receipt, and duplicate stage IDs.
Step 8 removes the code that contains them.

### Not Yet Tested

- The trial build ran on the 6,236 documents and on the 32 formatter test files.
  In those files 140 tests expect the older behavior: 124 for math, 15 for whole-document holds and one for joins.
  All others pass, including every quotation test.
- The trial did not run on the full suite, the architecture check, Linux or another Node version.
- RD-03 has not been built.
  The trial still reported leftover findings as errors.
- The time and memory cost of holding many blocks has not been measured.
- The rollback was tried in a separate clone.
  The release tests that could run there passed, but the full suite, the architecture check and a release rehearsal did not run.
- The performance policy change has not been built.
- Few of the documents contain much math, which is why Step 1 asks for more.

### When to Stop and Re-Plan

**The third condition was met on 23 December 2026.**
The current revision has [its own list](#when-to-stop-and-ask-again).

1. The Step 1 gate shows a Snapper-only result or a changed page that the written rules cannot explain.
2. The closed math rule damages formulas in ordinary documents of the new set.
3. A second repair round still leaves a blocking finding.
4. The restored publication scripts cannot complete a rehearsal of 5.0.0.

---

## 1. Non-Negotiable User Requirements and Constraints

Any agent executing this plan must obey every constraint below without exception:

1. **Zero third-party runtime dependencies:** `package.json` must have no `dependencies` field (or zero entries).
   Installed archive size and cold-start wins from replacing the 155 transitive packages of 4.0.1 must remain intact.
2. **Signed commits, and no merge into `main` without approval:** Use detailed per-file signed commits (matching the `committing-to-git` convention).
   Commit at slice/milestone boundaries before running native reviews.
   Pushes needed a separate approval until 23 December 2026.
   On that day the maintainer approved every push and pull of `three-oh-five` that this plan needs, and the draft pull request of Step 9.8.
3. **Immutable historical plan:** Never modify `docs/plans/2026-12-12-first-party-markdown-quality.md` or `LICENSE`.
4. **Node version policy:** Active repository pin is Node `26.15.0` (used exclusively during ordinary Milestone 1 and Milestone 2 iteration).
   Full multi-Node compatibility lanes (`22.13.0`, `22.23.5`, `24.23.0`, `26.15.0`) run in Milestone 3 final qualification.
5. **External benchmark policy:** Published `4.0.1` comparisons are permanently retired.
   Pinned checkout **Snapper** is the sole external sentence-formatting benchmark, and signed v5 measurements are the regression baseline.
   Legitimate Snapper wins must be matched or exceeded while preserving all previously approved v5 core gains (zero runtime deps, opaque HTML/link/image boundaries, escaped `\$` inside math, code-span preservation, performance/memory budgets).
6. **GUM and mdreflow corpora:** Non-commercial offline inclusion of GUM test data with provenance/license is approved.
   For `mdreflow`, keep one default policy, fix supported behavior, and document intentional policy differences separately.
7. **Methodology without HISEW engine:** Follow HISEW discipline (plan-driven slices, test-first reproduction, exact verification evidence, explicit holds), without invoking the HISEW runtime engine.
8. **Cleanup discipline:** Never permanently empty or alter the Windows Recycle Bin.
   Spent temporary scratch files may be moved to the Recycle Bin if permanent deletion is blocked by a command guard.
9. **Native review and Security sequencing:**
   - Run native Codex code review from the repository root using `gpt-6.3-astra` at `max` effort in read-only sandbox (`windows.sandbox=mxc`).
   - Count a review as complete only when the transcript proves the reviewer read the exact commit diff (and cumulative slice range when follow-ups occur) and returned a verdict.
   - Exit code `0` alone is insufficient.
   - Use milestone-based review cadence (one exact + cumulative review per completed milestone, not per micro-patch).
   - **No Security reviews until all normal code review issues are resolved** (never in parallel).
   - At the final candidate commit, run Codex Security using `gpt-6.3-astra` at `max` effort (falling back to `gpt-6.2-astra` at `max` effort only if blocked).
   - No external third-party review services.
10. **Reserved holdout integrity:** The 24-case reserved holdout panel stays sealed throughout Milestones 1 and 2 and is opened **once** at Milestone 3 candidate freeze.

---

## 2. Starting Repository State and Complete Open-Issue Inventory

### 2.1 Uncommitted Working Tree on `e0e1c62`

Five files are modified in the working tree on top of signed `e0e1c62` (index empty, unreviewed):
- `docs/plans/2026-12-17-formatter-oracle-implementation-plan.md` (+17 lines: `"Held formatter scope and bounded restoration"`)
- `src/expression-islands.js` (+87 / -21 lines: `TermFrames` off-heap `Uint32Array` frame stack in `completeMathCore`)
- `src/source-ownership.js` (+7 / -1 lines: `if (displayLiteral(text, node)) continue;` in `sourceOwnership`)
- `src/source-positions.js` (+18 / -5 lines: `OffsetTable.add` grows page 0 from 12 `Uint32`s / 48 bytes instead of allocating 24 KiB upfront)
- `test/formatter-source-mapped.test.js` (+27 lines: `"sparse source offsets grow through the fixed page boundaries"`)

On that uncommitted tree, the last aggregate run (`bounded-restoration-aggregate.log`) recorded **2,264 passed, 1 failed, 28 skipped**, with peak committed memory reduced on the 14,000-paragraph stress ladder from 561.6 MB (`e0e1c62`) to 194.1 MB (vs 170.4 MB on `363f417`).

### 2.2 Complete Inventory of All 39 Open Issues

#### Group 1 — Operational Aggregate Test Failure (1 issue)

- **`OP-01`** (`test/execution.test.js:267-327`, `src/execution.js:235-260`): `"nested CLI invocations discover the policy root before binding tracked inventory"` expected `'EXECUTION_TIMEOUT'` and received `'CLEANUP_FAILED'`.
  Under load with `executionTimeoutMs: 1`, `taskkill.exe /PID <pid> /T /F` races with a child process that has already exited before Node populates `child.exitCode`; `src/execution.js:252` checks `if (error && child.exitCode === null)` and overwrites the primary `EXECUTION_TIMEOUT` error with `CLEANUP_FAILED`.

#### Group 2 — Qualification / Publication-History P2 Findings Held at `fa787a8` (5 issues)

Both exact and cumulative Astra Max reviews on `fa787a8` (complete 9-file diff coverage) returned adverse verdicts with 5 distinct P2 findings, plus an unverified authentic historical archive readback gap:
- **`QUAL-01` \[P2\]** (`scripts/release-staging-evidence.js:163-168`): `verifyRetainedPredecessor` requires a named `stage` job and core request step with `conclusion === "skipped"` on no-write predecessors, rejecting valid admission-only/prewrite recovery predecessors where `stage` was skipped with `steps: []` or never created (which `publication-artifact.js`, `planPublicationOrigins`, and `verifyPublicationHistory` accept after `verifyNoPublicationEffects`).
- **`QUAL-02` \[P2\]** (`scripts/release-staging-evidence.js:118-126, 147-155`): `verifyRetainedWriter` filters `effects` by `origin.attempt` before checking uniqueness, hiding competing core staging effects across attempts; `verifyRetainedPredecessor` authenticates the predecessor independently, allowing a writing predecessor (e.g., run 13) distinct from the retained writer (run 12), whereas `verifyPublicationHistory` rejects it as a replaced origin.
- **`QUAL-03` \[P2\]** (`scripts/release-staging-evidence.js:113-117`, `scripts/publication-history.js:308, 345`): Both CLI paths in `scripts/publication-history.js` pass only `retainedRuns: [process.env.RECOVERY_RUN]`.
  When recovery crosses a controller version change through a no-write predecessor, `readScopedWriterRuns` excludes the earlier completed retained writer unless separately named.
- **`QUAL-04` \[P2\]** (`scripts/release-staging-evidence.js:59-64`): `retainedAdmission` compares only `admit.id` in the snapshot without validating the admission job's execution state/outcome or excluding possible writes in that snapshot, allowing contradictory failed-admission or successful-core-request snapshots to pass.
- **`QUAL-05` \[P2\]** (`scripts/release-staging-evidence.js:134-138`): `verifyRetainedWriter` checks only `entry.manifestSha256` and does not require a non-null, verified `entry.originsSha256` on the original writer when a no-write predecessor separates recovery from the writer.
- **`QUAL-EXT` (External Precondition):** Authentic pre-v5 historical archive readback and successor paired performance qualification remain unverified because no real historical recovery archives exist locally.

#### Group 3 — Formatter Native Review Findings on `e0e1c62` (35 itemized records across 18 exact + 22 cumulative findings)

The exact review had 18 findings (5 P1, 12 P2, 1 P3; incomplete verbatim coverage of `test/fixtures/formatter-oracle/source-mapped-witnesses.json` lines 101-280, 355-635, 722-946).
The cumulative review had 22 findings (11 P1, 11 P2; complete 16-path diff coverage).

**3A. Display math & memory/heap regressions (3 items; partially addressed in uncommitted restoration):**
- **`FMT-01`** (`exact-01` / `cumulative-01` \[P1\], `src/source-ownership.js:335-342`): Standalone `$$...$$` display paragraphs enter inline ownership planning despite `protectOpaqueLiterals` replacing them with inline-code placeholders, throwing `PRESERVATION` exit 2 (failed `test/sentence-visible-text.test.js:2306`).
- **`FMT-02`** (`cumulative-02` \[P1\], `src/expression-islands.js:160-164`): `completeMathCore` allocates JS frame + parent objects per nesting level, hitting `ERR_WORKER_OUT_OF_MEMORY` under the 128 MiB worker ceiling on the 750,000-level expression in `test/dollar-grammar.test.js:505`.
- **`FMT-03`** (`exact-06` / `cumulative-18` \[P2\], `src/source-positions.js:40-44`): `OffsetTable` allocates 24 KiB (6,144 `Uint32`s) per nonempty leaf (~24.6 MB for 1,000 `$x$` paragraphs; ~100.6 MB for 4,096 repetitions), outside V8 old-generation heap limits.

**3B. Post-hoc cross-parse source-projection defects (6 items):**
- **`FMT-04`** (`cumulative-03` \[P1\], `src/source-ownership.js:61-65`): `shaped` collects only direct `paragraph > text` children; text inside `*emphasis*`, `[links]()`, headings, and table cells falls back to `dollarLayout` without island recognition (e.g., `*For h = 2: $2h^2  +  3. Total: 11$.*` collapses spaces).
- **`FMT-05`** (`exact-07` / `cumulative-04` \[P2/P1\], `src/source-ownership.js:353-360`): One multiline range with soft joins discards the entire leaf's ownership plan, causing `CONVERGENCE` exit 2 on `Tickets cost $10k + tax. Save 5$ today. See $x +\ny$.` and collapsing spaces / inserting LF in `First $x +\ny$. For h = 2: $2h^2  +  3. Total: 11$.`.
- **`FMT-06`** (`exact-08` / `cumulative-16` \[P2\], `src/source-positions.js:15-20`): DFS `occurrence++` counts heading inline nodes; masking inline HTML in a heading (`# Title<br>Page\n\nUse $x  +  y$.` or `## <em>Title</em>\n\nPay $5.\n`) shifts subsequent paragraph slots and throws `PRESERVATION`.
- **`FMT-07`** (`exact-09` \[P2\], `src/source-ownership.js:189-195`): Protecting HTML inside shortcut/collapsed reference labels (`See [<b>A</b>] for $x  +  y$. Next.\n\n[<b>A</b>]: ./`) alters intermediate AST shape and fails strict `atoms`/leaf-count comparison.
- **`FMT-08`** (`exact-10` / `cumulative-17` \[P2\], `src/source-ownership.js:91-98`): `align` rejects legitimate printer Markdown safety escapes outside protected ranges (`Use $x  +  y$ in case\n2.` / `Use $x$.\n2.\n` escaped as `2\.`), throwing `PRESERVATION`.
- **`FMT-09`** (`exact-11` \[P2\], `src/source-ownership.js:153`): Amount spans are checked by byte equality even though `printedRanges()` does not protect amounts from ordinary whitespace collapse (`Price: $10 + tax. Discount: −  5$.` throws `PRESERVATION`).

**3C. Dollar / formula vs. price heuristic conflicts (13 items):**
- **`FMT-10`** (`exact-02` \[P1\], `src/inline-expressions.js:1732`): Call-annotation test accepts any hyphen+letters, consuming `-x` in `Shirts: $10 (S/M/L). Use f(x)$-x  +  2$.`.
- **`FMT-11`** (`exact-03` \[P1\], `src/inline-expressions.js:1715-1722`): `independentTerminalAmount` treats capitalized label + number before `each` as a price, breaking `Compute $2  +  x1. Equation 2$ each time.`.
- **`FMT-12`** (`exact-04` \[P1\], `src/inline-expressions.js:1651-1659`): `chargeFrame` (`only`) misclassifies math group as price detail in `Use only $2  (x + y). Total: 6$.`.
- **`FMT-13`** (`exact-05` \[P1\], `src/inline-expressions.js:974`): Replacing `stops.has` with `periodOrEmphaticStop` dropped Unicode ellipsis `…`, suppressing refusal on `Rate: $10/night, 2 × \$10 = \$20… Hurry!Next. Save 5$.`.
- **`FMT-14`** (`cumulative-05` \[P1\], `src/literal-protection.js:169-176`): Price handoff checks `nextComplete` supplied only by the new core reader, losing shared `$` for implicit-product / TeX formulas (`Only $10k + tax. Use f(x)$m  n  =  2$.`, `$\sqrt{3}  +  y$`).
- **`FMT-15`** (`cumulative-06` \[P1\], `src/inline-expressions.js:1204-1208`): Restricting coefficient-argument evidence to `namedApplication` misclassifies `erf 2x` / `erfc 3y` mixed with TeX (`Compute $2  +  erf 2x  +  erfc 3y + \sqrt{2}. Case 2$.`).
- **`FMT-16`** (`cumulative-07` \[P1\], `src/inline-expressions.js:1820-1828`): Child operation overrides monetary field without outer math (`Price: $10 (1h - 2h). Case 5$ extra.`, `Price: $10 (B₆/B₁₂). Case 5$ extra.`).
- **`FMT-17`** (`cumulative-08` \[P1\], `src/inline-expressions.js:1943-1947`): Isolated fallback calls `evidence(false)`, bypassing signed-opener exclusion (`Price: $10 | n: n ∈ S. Hurry!Enter '$-5'.` exits 0).
- **`FMT-18`** (`cumulative-09` \[P1\], `src/inline-expressions.js:1366-1369`): `completeHost` promotes `Save` prose to formula caption (`It costs $10 | n: n ∈ {1, 2}!Buy now. Save 5$.` exits 0).
- **`FMT-19`** (`exact-12` \[P2\], `src/inline-expressions.js:1788-1793`): Child-detail exception requires `detailEnd`, missing break on `Adapter: $10 (110V-220V). Case 5$ extra.`.
- **`FMT-20`** (`exact-13` \[P2\], `src/expression-islands.js:127-134`): `Only $10k! Save 2k$ today.` parses `k!` as factorial and `Save 2k` as application.
- **`FMT-21`** (`cumulative-14` \[P2\], `src/inline-expressions.js:1713-1721`): `independentTerminalAmount` accepts only one capitalized word, failing `Tickets cost $10 + tax. Protective Case 5$ extra.`.
- **`FMT-22`** (`cumulative-15` \[P2\], `src/inline-expressions.js:1744-1752`): Colon-label alternative absorbs price column total in `Price: $10 | n: n ∈ {1, 2}. Total: 5$ today.`.

**3D. Quotation / speech scope conflicts (6 items):**
- **`FMT-23`** (`cumulative-10` \[P1\], `src/sentence-layout.js:802-810`): Preliminary scope walk pops balanced inner quotation when inch sign matches outer quote glyph (`exact/10a` with `12"` instead of `12”`; `exact/10b` removes LF).
- **`FMT-24`** (`cumulative-11` \[P1\], `src/sentence-layout.js:901-909`): Later numeric inch `12''` replaces earlier provisional comma closer in `He said ``Wait '', then left.\nHurry!Sale. The board is 12'' long.`.
- **`FMT-25`** (`exact-14` \[P2\], `src/sentence-layout.js:802-810`): Inch mark unwinds inner straight quote and closes outer curly frame early in `He said “She wrote "``Use 12” boards. Do it!''"”\nThen he left.`.
- **`FMT-26`** (`exact-15` \[P2\], `src/sentence-layout.js:901-912`): Empty assignment `name = ''` before comma wins as provisional TeX closer in `He said ``Set name = '', then press Enter. Wait here ''.`.
- **`FMT-27`** (`cumulative-12` \[P2\], `src/sentence-layout.js:566-572`): `texClosingEdge` rejects padded closer directly before Markdown citation (`He wrote ``Come here. Bring the book ''[^1].`).
- **`FMT-28`** (`cumulative-13` \[P2\], `src/sentence-layout.js:897-900`): Whitespace check discards balanced pair when both inner edges are padded (`He said `` Come here. Bring the book '', then left.`).

**3E. Oracle and edit-verifier integrity defects (7 items):**
- **`FMT-29`** (`exact-16` \[P2\], `src/literal-protection.js:116`): `inlineExpressions()` and `expressionCandidates()` stay on legacy classifier when no ownership collector is passed, so `scripts/formatter-oracle/generated-corpus.mjs` observes different spans than production formatting.
- **`FMT-30`** (`exact-17` \[P2\], `src/source-ownership.js:277-288`): Edits outside selectively retained leaves emit `undefined` `originStart`/`originEnd`/`authored` coordinates (`See $x$. **Check here.**   Next.`).
- **`FMT-31`** (`cumulative-19` \[P2\], `src/source-ownership.js:277-288`): `verify` accepts edits outside every mapped leaf, including replacing a space inside an unrelated fenced code block with LF; `repeated-occurrences` masks undefined coordinates via `.slice(-2)`.
- **`FMT-32`** (`cumulative-20` \[P2\], `src/source-positions.js:151-157`): `eligibleSourceGap` matches `/[^\S\r\n]/u` (accepting `\u00a0` NBSP as editable despite the sentence policy treating non-ASCII spaces as authored content).
- **`FMT-33`** (`cumulative-21` \[P2\], `src/inline-expressions.js:1921-1923`): Leading/terminal amounts established by `deriveDollarRoles` are discarded (`amounts: []`) when `resolveSourceIsland` does not independently return them.
- **`FMT-34`** (`cumulative-22` \[P2\], `test/formatter-source-mapped.test.js:320-326`): Repeat assertion runs only when `onVerifiedEdits` is called, passing silently with 0 invocations on all 6 blocked witness inputs.
- **`FMT-35`** (`exact-18` \[P3\], `src/sentence-layout.js:4513-4518`): `onVerifiedEdits` fires before restored-block validation (`sameBlocks` on restored document) rejects the candidate (e.g., `$x$ | B | Ready! Next <!-- | --> C.\n--- | ---\n`).

---

## 3. Root Causes of the 203-Commit Review Churn

Five compounding structural causes drove the churn across 100 `sentences`, 26 `formatter`, 18 `formatter-oracle`, and 9 `qualification` commits:

1. **Solving an undecidable open-world NLP problem with English wordlists:** `src/inline-expressions.js` (1,909 lines), `src/expression-islands.js` (274 lines), and `src/dollar-ownership.js` (235 lines) total 2,418 lines containing English vocabulary lists (`only`, `costs`, `priced`, `paid`, `save`, `total`, `discount`, `rebate`, `result`, `answer`, `Case`, `Equation`, electrical/rate units) trying to distinguish mixed unescaped prefix-dollar (`$10`) + postfix-dollar (`5$`) commercial receipts from TeX math.
   Verified Snapper behavior (`visible-checkout-snapper.json`) shows Snapper itself scored only 128/288 on those synthetic monetary cases (`price-257`: `Tickets cost $10 + tax. Save 5$ today.` is left unsplit by Snapper) and 60/96 on nested mixed-quote cases (`speech-545` is left unsplit by Snapper).
   Because no finite wordlist decides natural-language intent, every new heuristic rule breaks an opposing English phrase (`exact-03`, `exact-04`, `exact-13`, `cumulative-14`)—classic test-suite overfitting.
2. **Post-hoc cross-parse string alignment (`source-ownership.js`):** Instead of using an invariant lexical rule directly inside `markdown-printer.js` and `sentence-layout.js`, `e0e1c62` parsed documents 4+ times and attempted to align separate ASTs using DFS node counters (`occurrence++`), strict child-shape signatures (`atoms`), and whitespace-only character diffing (`align()`).
   Every legitimate Markdown transform—printer safety escapes (`2\.`), heading HTML masking, shortcut-reference HTML masking, whitespace normalization inside amounts, nested inline containers (`*...*`, `[...]`, headings, tables), and multiline math joins—immediately broke `align()` with `PRESERVATION` or `CONVERGENCE` (`FMT-01`, `FMT-03` through `FMT-09`, `FMT-30` through `FMT-35`).
3. **Split-brain publication-history validation:** Live admission (`scripts/publication-history.js`, `scripts/publication-origins.js`) and offline archive verification (`scripts/release-staging-evidence.js`) implement two independent copies of the same state-machine rules, causing all five P2 findings on `fa787a8` (`QUAL-01` through `QUAL-05`).
4. **Unbounded adversarial review without a formal specification boundary:** `docs/consumer-guide.md` stated informal prose examples rather than a closed lexical grammar.
   Feeding ~6,900 lines of intertwined heuristics to `gpt-6.3-astra` at Max effort with no formal boundary between in-spec defects and out-of-spec natural-language ambiguities guarantees unbounded findings.
5. **Unrelated Windows process-cleanup race (`OP-01`):** `src/execution.js:252` lacked the `process.kill(pid, 0)` → `ESRCH` liveness check already used by `test/affected-tests.test.js:69-70`.

---

## 4. Architectural and Specification Decisions

All implementation work in Milestones 1–3 obeys these six locked decisions:

### DEC-01: Closed, Purely Lexical Inline-Math Grammar (Zero English Wordlists, Pure GFM AST Preserved)

**Revised on 22 December 2026, subject to the maintainer's decision.**
[RD-04](#rd-04-use-one-closed-published-math-rule) replaces the last bullet of rule 5, all of rule 6 and the interval selector in rules 5 and 8.

**Crucial Parser Boundary:** `src/markdown-parser.js` and `src/markdown-inlines.js` MUST remain 100% pure CommonMark/GFM (`mdast-util-from-markdown` parity is enforced by `test/markdown-parser.test.js` and `test/markdown-inlines.test.js`).
Inline math is NOT added as a new node type inside `parse()`.
Instead, a single pure, deterministic, linear-time lexical scanner (`src/inline-math.js`) scans **every CommonMark/GFM `text` node** (inside paragraphs, emphasis, strong, delete, links, headings, and table cells) identically across `src/markdown-printer.js`, `src/sentence-layout.js`, and `scripts/formatter-oracle/generated-corpus.mjs`.

**Formal Lexical Specification of `scanInlineMath(text, start, end, softGap)`:** Modelled directly on Pandoc `tex_math_dollars` + CommonMark flanking delimiter runs, with **zero English vocabulary lists**:

1. **Scope:** Operates strictly within one Markdown `text` node `[start, end)`.
   Display math (`$$...$$` standalone paragraphs) remains owned by `displayLiteral` and `protectOpaqueLiterals`.
2. **Escapes and multi-dollar runs:**
   - Backslash-escaped `\$` (odd count of preceding `\`) is ordinary literal content inside or outside math—never an opener or closer (preserving v5's verified advantage over Snapper on `math-51`: `Compute $2 + (x + y) + x + \$5. Case 2$.`).
   - Runs of two or more unescaped `$` (`$$`, `$$$`) are not single-dollar inline math delimiters and reset any open single-dollar candidate.
3. **Line breaks inside a `text` node:**
   - A line break permitted by `softGap(text, at, end)` (an ordinary soft continuation inside a non-quoted, non-heading paragraph without a hard break or sentence-terminal stop before the break) may occur inside an inline-math candidate and is recorded in `joins`.
   - Any other line break (hard break, blockquote continuation, heading, or line ending after a sentence stop) terminates any open inline-math candidate.
4. **Opening single `$` at offset `i`:** Valid opener iff ALL hold:
   - Not preceded immediately by an unescaped word character (`[\p{L}\p{N}]` unless escaped).
   - Immediately followed (at `i + 1`) by a non-whitespace character (not `[ \t\r\n]` and not end-of-node).
   - Not a bracketed singleton currency marker `($)`, `[$]`, `{$}`.
5. **Closing single `$` at offset `j` (`j > i + 1`):** Valid closer iff ALL hold:
   - Immediately preceded (at `j - 1`) by a non-whitespace character (not `[ \t\r\n]`).
   - NOT immediately followed (at `j + 1`) by a Unicode decimal digit `\p{Nd}`, nor by `[.,]\p{Nd}` (Pandoc currency exclusion: `$5. Next item costs $10.` fails closing at `$10` on BOTH left-space and right-digit rules).
   - NOT immediately followed by an unescaped signed numeric amount (`[+−-][.,]?\p{Nd}`) when `j` itself is a valid opener (reserving `$-5` as an independent opener even without a winning right neighbor — resolves `FMT-17`).
   - NOT immediately followed by a word character (`\p{L}`) when `j` is also a valid opener preceded by a punctuation/group closer (preventing `Use f(x)$x + y$` from closing at `f(x)$` — resolves `FMT-10` and `FMT-14` without any English words).
     Explicitly: if `j` is immediately followed by an alphabetic symbol or TeX command (`[\p{L}\\]`) or unary sign + symbol/digit (`[+−-][\p{L}\p{N}\\]`) that starts a valid right-hand math span, `j` prefers opening the right-hand span over closing a left-hand span that starts with a bare number (and the existing weighted interval selector `selectChain` chooses between competing adjacent intervals cleanly).
6. **Single purely syntactic currency guard (no English words):**
   - If the span interior `[i + 1, j)` begins with a number (`[+−-]?[.,]?\p{Nd}`), it is admitted as inline math iff it contains at least one **purely syntactic mathematical structure**:
     - a TeX control sequence (`\\[A-Za-z]+`), OR
     - an explicit math operator/relation/superscript/subscript/Unicode math symbol (`[=<>^_×÷±∓√∑∏∫∂∇∞≤≥≠≈≡∈∉⊂⊆⊃⊇→←↔⇒⇔∀∃¬·⋅]`, superscript/subscript Unicode digits/letters), OR
     - a binary arithmetic operator (`[+−*/-]`) connecting mathematical operands where the span does NOT cross an ordinary sentence stop (`.!?…。！？`) followed by multi-word natural-language prose ending in a bare number.
     - Specifically: a span starting with a plain number followed by a sentence stop (`.`, `!`, `?`, `…`, `。`, `！`, `？`) and ending in a plain number is **not** math unless its pre-stop core is a complete syntactic mathematical expression (containing a variable/symbol, TeX command, or equation/relation).
   - **No English wordlists anywhere:** Delete `charged`, `chargeAction`, `labeledAmount`, `resultCaption`, `handoffAction`, `calculation`, `numberedReferenceLabels`, `measurementUnit`, `electricalUnit`, `textualRateUnit`.
7. **Explicitly documented out-of-scope author responsibility (in `docs/consumer-guide.md`):**
   - Standard prefix currency (`$5. Next item costs $10.`, `$10k and $20k`) never pairs as math under Rules 4–5.
   - Mixing an unescaped prefix currency `$10` and an unescaped postfix currency `5$` in the same paragraph (e.g., `Tickets cost $10 + tax. Save 5$ today.`, `Price: $10 (1h - 2h). Case 5$ extra.`) is **explicitly documented as ambiguous syntax**—matching Pandoc and GitHub Flavored Markdown, authors escape literal currency as `\$` (e.g., `\$10` or `5\$`) or use consistent prefix notation (`$5`).
8. **Linear time and O(1) JS heap guarantee:**
   - `scanInlineMath` performs a single forward pass over `[start, end)` plus bounded `selectChain` DP on adjacent dollar intervals (already verified against 3.67M subsets).
   - No recursive object-per-depth expression tree is constructed; parenthesis/brace balance (if checked) uses a single integer depth counter (O(1) memory even at 750,000 nesting levels — resolves `FMT-02` permanently).

**Invariance property (why cross-parse `align()` becomes unnecessary):** Because `markdown-printer.js` emits matched `scanInlineMath` ranges byte-for-byte verbatim and only normalizes horizontal whitespace runs (`  ` → ` `) or adds Markdown block-start escapes (`2\.`, `\#`) *outside* matched ranges, non-whitespace adjacency around every `$` delimiter is preserved across `formatLayout`.
Therefore `scanInlineMath` produces identical math spans before and after `markdown-printer.js` in paragraphs, emphasis, links, headings, and table cells (`FMT-04` through `FMT-09`, `FMT-29`).

### DEC-02: Closed, Linear-Time Quotation Scope Grammar

**Extended on 22 December 2026.**
[RD-05](#rd-05-leave-unresolved-quotations-as-written) adds three small rules.

Replace the ad-hoc multi-pass provisional lookahead in `src/sentence-layout.js:560-925` (`texScopeEnds`, `texMeasurementMarks`, `texQuotationMarks`) with a **single closed, linear-time delimiter-stack resolver** per paragraph:

1. **Supported paired quotation delimiters:**
   - Directional pairs: `“...”`, `‘...’`, `«...»`, `‹...›`, `「...」`, `『...』`, and TeX-style ` `...'' ``.
   - Symmetric pairs: `"..."` and `'...'` (with contraction/possessive apostrophe exclusion via existing local adjacent-word rules documented in `docs/consumer-guide.md`).
2. **Closed stack rules:**
   - Each open quote pushes one frame `{ kind, start }` onto a flat `Uint32Array` stack (O(depth) off-heap bytes, zero per-frame JS objects).
   - **Numeric measurement marks (`"`, `”`, `''`):** Immediately preceded by a Unicode digit `\p{Nd}` with no intervening whitespace:
     - Never unwinds an enclosing quote frame of a *different* kind (`FMT-23`, `FMT-25`).
     - Inside an open TeX ` ` `` frame, a numeric `12''` followed by a space and lowercase/unit prose (`12'' long`) is a measurement mark, never a closer replacing an earlier valid closer (`FMT-24`).
   - **TeX ` `...'' `` closing rules:**
     - Accepts balanced speech even when padded on one or both inner edges (`FMT-28`), excluding only the bare empty delimiter pair ` `` '' ` with no non-whitespace content between them.
     - Accepts a closing `''` immediately before punctuation, paragraph end, OR a parsed Markdown citation/footnote token (`[^1]`, `[1]`) without admitting property accesses like `''.length` (`FMT-27`).
     - A `''` immediately preceded by `=` (with optional horizontal space, e.g. `name = ''`) is treated as an empty string literal, not a TeX speech closer (`FMT-26`).
3. **Explicitly documented out-of-scope boundary (in `docs/consumer-guide.md`):**
   - Arbitrarily nested mixed ASCII/curly/TeX quotes with ambiguous same-glyph measurement marks or unquoted code assignments are out of scope for heuristic inference; authors should use curly quotes or inline code spans (`` `name = ''` ``), and the formatter guarantees safe preservation of authored breaks without `PRESERVATION`/`CONVERGENCE` errors.

### DEC-03: Remove Post-Hoc `align()` Projection; Use Direct AST-Bound Sentence Edit Verification

**Extended on 22 December 2026.**
[RD-07](#rd-07-join-wrapped-lines-in-lists-and-in-styled-text) widens item 2, rule 2 for two kinds of join.
If the maintainer accepts it, [RD-02](#rd-02-keep-a-failure-inside-its-block) limits a held proposal to its block or paragraph.

1. **Delete cross-parse projection:** Remove `planView`, `align`, `measuredLeaf`, `shaped`, and `OffsetTable`-based leaf re-matching across `formatLayout` from `src/source-ownership.js` and `src/formatting.js`.
   - `src/formatting.js` no longer computes `sourceOwnership(text, tree(text))` before `layoutPolicy` or projects it across `protectedLayout` and `sentenceInput`.
   - `src/markdown-printer.js:128-190` (`normalizeText`) calls `scanInlineMath(raw, 0, raw.length, softGap)` directly for **every** `text` leaf (paragraphs, emphasis, strong, delete, links, headings, table cells).
   - Multiline `inlineMath` ranges retain their `joins` locally without discarding sibling ranges in the same leaf (`FMT-05`).
   - `displayLiteral` paragraphs are already masked by `protectOpaqueLiterals` and skipped by `paragraphs()` (`FMT-01`).
   - `src/source-positions.js:12-31` (`paragraphs(tree)`) adds `"heading"` to `opaqueBlocks` (or skips descending into headings), ensuring heading inline nodes never enter paragraph iteration (`FMT-06`).
2. **Direct AST-bound sentence edit verifier (`src/sentence-edit-verifier.js`):** Replaces `ownership.verify(...)` in `src/sentence-layout.js:4420-4526` with a pure, direct verifier on the **actual** `sentenceInput` string and its parsed AST `tree`:
   - Collects eligible paragraph `text` leaf extents `[leaf.start, leaf.end)` and their `scanInlineMath` protected sub-ranges directly from `tree` (using compact flat `Uint32Array` arrays grown geometrically from 16 entries — never 24 KiB per leaf, eliminating `FMT-03`).
   - Verifies every proposed edit `{ kind: "split" | "join", start, end, replacement }` in strict source order:
     1. `start >= previous && end > start && end <= text.length`.
     2. `[start, end)` lies completely inside an eligible paragraph `text` leaf (NEVER inside fenced code, headings, tables, opaque placeholders, or `inlineMath` spans — resolves `FMT-30`, `FMT-31`).
     3. `eligibleSourceGap(text, start, end, quotes)` accepts **ONLY** ASCII horizontal whitespace (`" "` and `"\t"`), line endings (`\r\n`, `\n`, `\r`), and valid blockquote/list continuation prefixes—explicitly rejecting `\u00a0` (NBSP) and all other non-ASCII whitespace (`FMT-32`).
     4. `replacement` equals the exact allowed string (`" "` for `join`; `eol + continuationPrefix(...)` for `split`).
     5. Byte-for-byte untouched slices between edits reconstruct `candidate` identically.
   - **Post-validation reporting (`FMT-34`, `FMT-35`):**
     - `formatSentences` runs `sameBlocks(tree, parseCandidate(candidate))` AND (when `restore` is provided) `sameBlocks(parseCandidate(restore(text)), parseCandidate(restore(candidate)))` **BEFORE** invoking `onVerifiedEdits`.
     - `onVerifiedEdits` is always invoked with a structured disposition `{ status: "applied" | "unchanged" | "held", edits, ranges }` so callers distinguish a refused/held proposal (`status: "held"`) from a verified zero-edit repeat (`status: "unchanged"`, `edits: []`).

### DEC-04: Single Shared Publication-History Verification Kernel

**Revised on 22 December 2026, subject to the maintainer's decision.**
[RD-08](#rd-08-return-the-publication-scripts-to-their-packaged-form) replaces this decision.

Extract one pure, side-effect-free verification module `scripts/publication-history-verifier.js` implementing a canonical finite state machine over normalized publication history records, used by **both** live admission (`scripts/publication-history.js`, `scripts/publication-origins.js`) and offline archive verification (`scripts/release-staging-evidence.js`):

1. **Transitive writer collection (`QUAL-03`):**
   - In `scripts/publication-history.js:308` and `345`, compute `retainedRuns` as the deduplicated union of `process.env.RECOVERY_RUN` and every `record.run` where `record.state === "retained"` in `publication-origins.json`.
   - Pass that complete `retainedRuns` list to `readPublicationHistory` so an earlier completed writer run is always collected even across controller version changes separated by a no-write predecessor.
2. **Unified admission snapshot verification (`QUAL-04`):**
   - `verifyAdmissionSnapshot(admissionEntry, { run, admissionAttempt, admitJob, completedAttempts, origins, qualified })`:
     - Calls `verifyFirstStagingAttempt`.
     - Locates the `admit` job in `admissionEntry.attempts.at(-1).jobs.jobs`, verifies `id === admitJob.id`, verifies `status === "in_progress"` (matching the live executing admission job, rejecting failed/completed contradictory snapshots), AND verifies no `stage`/`publish` job in that snapshot has any attempted/completed write step (`attemptedPublicationJobs` equals 0).
     - Verifies no prior attempt in `completedAttempts.slice(0, -1)` has any staging effect.
     - Verifies `originsSha256` matches either `qualified.originsSha256` (same attempt) or the rebound planned-attempt serialization (stage-only rerun).
3. **Unified unique-writer & predecessor-chain verification (`QUAL-01`, `QUAL-02`, `QUAL-05`):**
   - `verifyRetainedHistoryChain(history, { origin, recovery, version, manifestSha256 })`:
     - Collects ALL completed staging effects across ALL runs in `history` matching the same `version` (never filtering by `origin.attempt` before checking uniqueness).
     - Asserts **at most one** distinct authenticated core staging effect exists across all attempts of the retained writer run (`effects.length === 1`), matching `origin.run`, `origin.attempt`, `origin.source`, and non-skipped `coreStagingRequest`.
     - Requires the retained writer entry to supply BOTH `entry.manifestSha256 === manifestSha256` AND a non-null 64-hex `entry.originsSha256` (verified against the original artifact during collection — fixes `QUAL-05`).
     - For `recovery` (immediate predecessor):
       - If `String(recovery.run) === String(origin.run)`: must be that exact single writing effect (`String(recovery.attempt) === String(origin.attempt)`), with matching `manifestSha256` and `originsSha256 === recovery.originsSha256`.
       - If `String(recovery.run) !== String(origin.run)`: **must have zero publication effects** (`verifyNoPublicationEffects(recoveryEntry, { run: recovery.run, attempt: recovery.attempt, source: recoveryEntry.run.head_sha })`).
         This uniformly accepts BOTH skipped-stage predecessors (`stage` with skipped steps or `steps: []`) AND prewrite/admission-only predecessors where `stage` was never created (`QUAL-01`), while strictly rejecting any second writing predecessor run (`QUAL-02`).
       - Any non-null `manifestSha256` or `originsSha256` on a no-write predecessor must match `manifestSha256` / `recovery.originsSha256`.
4. **External precondition boundary (`QUAL-EXT`):**
   - Missing real pre-v5 historical release archives are explicitly documented as an external operational precondition rather than mocked into fake passing readbacks.

### DEC-05: Windows Process-Tree Cleanup Liveness Check

In `src/execution.js:237-260`:
- Inside the `execFile(taskkill.exe, ...)` callback, when `error` is truthy and `child.exitCode === null`:
  - Probe process existence with `let alive = true; try { process.kill(child.pid, 0); } catch (probe) { if (probe.code === "ESRCH") alive = false; }`.
  - Raise `CLEANUP_FAILED` **only** if `alive === true` (matching `test/affected-tests.test.js:69-70`).
  - If the child already exited (`alive === false`), preserve the original `failure` (`EXECUTION_TIMEOUT`, `CANCELLED`, or `REPORT_LIMIT`).

### DEC-06: Two-Tier Test Oracle & Review Triage Stopping Rule

**Revised on 22 December 2026, subject to the maintainer's decision.**
[RD-01](#rd-01-judge-the-formatter-on-real-documents) replaces Tier 1, item 3, and [RD-08](#rd-08-return-the-publication-scripts-to-their-packaged-form) replaces item 6.
The [review contract](#review-contract) replaces the triage rubric.

To end review churn permanently, divide verification into two explicit tiers and enforce a strict review triage rubric:

**Tier 1 — Mandatory Release Gates (100% pass required):**
1. **Real-world corpora:** All **130 pinned real documents** (63 OwlAPI + 67 WebVOWL) pass check, format, normalize, and repeat with zero differences from approved expectations and zero repeat writes.
2. **External corpora:** All **2,361 external cases** (38 `mdreflow` + 1,431 GUM sentences + 892 GUM pairs) pass with documented intentional policy differences only.
3. **Legitimate Snapper parity:** Zero legitimate Snapper-only advantages on any case obeying the published CommonMark/GFM/Pandoc/SemBr specification (excluding verified Snapper bugs such as breaking `\$` inside math or Snapper's own upstream test failures).
4. **Core v5 gains preserved:** Zero runtime dependencies, opaque HTML/link/image boundaries, `\$` inside math, code-span preservation, display `$$...$$` opacity, linear time, and bounded worker memory (<128 MiB at 750,000 nesting and 14,000 sparse paragraphs).
5. **Metamorphic property-based fuzzing (`fast-check`, already in `devDependencies`):** Deterministic seeded property suite testing arbitrary generated Markdown ASTs (combining paragraphs, headings, emphasis, links, tables, blockquotes, lists, code spans, HTML, `$...$`, `$$...$$`, quotes, NBSP, escapes) for four universal invariants:
   - **Idempotence:** `format(format(x)) === format(x)` (zero `CONVERGENCE` failures).
   - **Semantic preservation:** `semantic(parse(format(x))) === semantic(parse(x))` (zero `PRESERVATION` failures on valid Markdown).
   - **Opacity:** All `inlineCode`, `code`, `html`, `displayMath`, and matched `scanInlineMath` payloads remain byte-identical.
   - **Resource bounds:** Linear runtime growth and bounded heap/external memory.
6. **Dual-path qualification parity:** Producer (`publication-history.js`) and archive reader (`release-staging-evidence.js`) produce identical accept/reject decisions across all synthetic state-machine graphs.
7. **Sealed holdout (Milestone 3 only):** Open the 24-case reserved holdout panel **once** at candidate freeze.

**Tier 2 — Retired / Reclassified Overfitted Probes:** Any synthetic fixture whose sole purpose was enforcing an English semantic wordlist (`Tickets cost $10 + tax. Save 5$ today.`, `Price: $10 (1h - 2h). Case 5$ extra.`, `Protective Case 5$ extra.`, `Only $10k! Save 2k$ today.`, `Use only $2 (x + y). Total: 6$.`, 4-deep mixed ASCII/curly/TeX/inch nests) is **reclassified**:
- Cases where Snapper itself does not split them and that rely on unescaped mixed `$10 ... 5$` currency are updated to either assert the closed lexical rule (or test the author-escaped `\$` / prefix `$5` form) and moved out of mandatory failure gates.
- Cases representing genuine Pandoc/GFM math (`Formula: $2  +  (x + y) + x₁ + x₂. Case 2$.`, `Compute $2  +  x1. Equation 2$ each time.`, `*For h = 2: $2h^2  +  3. Total: 11$.*`, `Use $x  +  y$ in case\n2.`, `Price: $10. Use f(x)$x  +  y$.`) remain **mandatory Tier 1 tests**.

**Native Review Triage Rubric (Stop-Churn Gate):** After each milestone's native `gpt-6.3-astra` Max review, classify every finding strictly into one of two buckets:
- **Bucket 1 — In-Spec Defect (MUST FIX before advancing):** Specification violation against `docs/consumer-guide.md`, `PRESERVATION`/`CONVERGENCE`/OOM crash, security/integrity gap, quadratic time or unbounded memory, legitimate Snapper regression, or producer/archive-reader divergence.
- **Bucket 2 — Out-of-Spec Ambiguity (RECORD & CLOSE — DO NOT PATCH):** Contrived natural-language ambiguity explicitly placed outside the closed lexical grammar in `docs/consumer-guide.md` (e.g., unescaped postfix `5$` after prefix `$10`, ambiguous nested ASCII/inch/assignment quotes).
  Record the disposition alongside the review transcript; never reintroduce English wordlists.

---

## 5. Phased Implementation Plan (3 Milestones)

### Milestone 0: Pre-Flight Working-Tree Hygiene (Before Any Code Changes)

1. Confirm `git branch --show-current` is `three-oh-five` and `git rev-parse HEAD` is `e0e1c6279c5c00b3e0aa25b345f1d02a27ac98a4`.
2. Archive a read-only patch backup of the 5 currently uncommitted files on `e0e1c62` outside the repository (e.g., `C:\Users\maksy\.codex\visualizations\2026\12\12\01a26b80-84fe-7f90-a6f6-42a15bcfc1ad\formatter-oracle-source-mapped\uncommitted-restoration-backup.patch`) so no work is lost, then restore those 5 files (`git checkout -- docs/plans/2026-12-17-formatter-oracle-implementation-plan.md src/expression-islands.js src/source-ownership.js src/source-positions.js test/formatter-source-mapped.test.js`) so Milestone 1 begins on a clean working tree with zero unrelated formatter diff noise.
3. Commit `docs/plans/2026-12-19-v5-churn-free-completion-implementation-plan.md` as a standalone signed plan commit (`docs(plans): Plan churn-free v5 completion`) before Milestone 1 code edits so `npm pack` and `check:architecture` see a clean tracked tree.

---

### Milestone 1: Operational Cleanup and Unified Publication-History Verification

**Slice 1A is done.**
[Step 8](#step-8-restore-the-publication-scripts-and-set-the-baseline) of the controlling revision replaces Slices 1B to 1D if the maintainer accepts RD-08.

**Goal:** Resolve `OP-01` and all 5 qualification P2 findings (`QUAL-01` through `QUAL-05`), achieve a clean Milestone 1 native review, and permanently close the qualification hold (excluding external pre-v5 historical archives `QUAL-EXT`).

#### Slice 1A — Fix Windows `taskkill.exe` Race (`OP-01`)

- **Files:** `src/execution.js`, `test/execution.test.js`
- **Changes:**
  1. In `src/execution.js:237-260`, check `process.kill(child.pid, 0)` inside the `taskkill.exe` error callback when `child.exitCode === null`; only replace `failure` with `CLEANUP_FAILED` when the process is still alive (probe error code !== `"ESRCH"`).
  2. In `test/execution.test.js`, add a deterministic mocked unit test verifying that when `taskkill.exe` fails on an already-exited PID (`ESRCH`) during `executionTimeoutMs`, the reported error code remains `EXECUTION_TIMEOUT`, while a failing `taskkill.exe` on a still-live PID still reports `CLEANUP_FAILED`.
- **Verification:** `node --test test/execution.test.js` passes 100% across 5 consecutive runs.

#### Slice 1B — Extract Shared Publication-History Verification Kernel (`QUAL-01` through `QUAL-05`)

- **Files:**
  - Create `scripts/publication-history-verifier.js`
  - Edit `scripts/publication-history.js`
  - Edit `scripts/release-staging-evidence.js`
  - Verify `scripts/publication-origins.js` and `scripts/publication-attempts.js` imports respect `.dependency-cruiser.json` (zero circular imports in `scripts/`, and foundation scripts listed in `shared-tooling-stays-independent` never import high-level orchestrators).
- **Exact changes:**
  1. Create `scripts/publication-history-verifier.js` importing only low-level helpers (`./release-bytes.js`, `./publication-attempts.js`, `./publication-steps.js`, `./release-coordinates.js`).
     Export:
     - `collectRetainedRunIds(map, recoveryRun)`: returns deduplicated array of non-empty string run IDs from `[recoveryRun, ...map.records.filter(r => r.state === "retained").map(r => r.run)]`.
     - `verifyAdmissionSnapshot({ origins, qualified, version, provider, snapshot })`: verifies `authenticatePublicationAttempts`, `verifyCompletedCoreStage`, `verifyFirstStagingAttempt`, verifies snapshot's `admit` job matches `admit.id` AND has `status === "in_progress"` (rejecting failed/completed contradictory snapshots) AND has zero attempted staging/publish jobs in that snapshot, verifies prior attempts have zero staging effects, and verifies `originsSha256` (exact or rebound planned attempt).
     - `verifyRetainedHistoryChain({ history, origin, recovery, version, manifestSha256 })`:
       - Verifies unique retained writer entry in `history` matching `origin.run`; computes `completedPublicationEffects(writerEntry)` and asserts `effects.length === 1` BEFORE checking `String(effects[0].run_attempt) === String(origin.attempt)` (`QUAL-02`), `effects[0].head_sha === origin.source`, `coreStagingRequest(effects[0], version).conclusion !== "skipped"`, `writerEntry.manifestSha256 === manifestSha256`, AND non-null 64-hex `writerEntry.originsSha256` (`QUAL-05`).
       - Verifies no other completed run in `history` for the same `manifestSha256` has a competing core staging effect (`QUAL-02`).
       - Verifies `recovery` predecessor:
         - If `String(recovery.run) === String(origin.run)`: asserts `String(recovery.attempt) === String(origin.attempt)` and `writerEntry.originsSha256 === recovery.originsSha256`.
         - If `String(recovery.run) !== String(origin.run)`: calls `verifyNoPublicationEffects(recoveryEntry, { run: recovery.run, attempt: recovery.attempt, source: recoveryEntry.run.head_sha })` (`QUAL-01` & `QUAL-02`), rejecting any second writing predecessor while accepting both skipped-stage and admission-only/prewrite predecessors where `stage` was skipped or never created; checks optional non-null `manifestSha256` and `originsSha256`.
  2. Update `scripts/publication-history.js`:
     - Lines 308 and 345: replace `retainedRuns: [process.env.RECOVERY_RUN]` with `retainedRuns: collectRetainedRunIds(map, process.env.RECOVERY_RUN)` (`QUAL-03`).
     - In `verifyPublicationHistory`: reuse the shared unique-effect and predecessor-chain assertions from `scripts/publication-history-verifier.js` so live admission and archive readback cannot diverge.
  3. Update `scripts/release-staging-evidence.js`:
     - Replace local `retainedAdmission`, `verifyRetainedWriter`, and `verifyRetainedPredecessor` logic with calls to `verifyAdmissionSnapshot` and `verifyRetainedHistoryChain` from `./publication-history-verifier.js`.

#### Slice 1C — Dual-Path State-Machine Parity Tests

- **Files:** `test/publication-history-parity.test.js` (new), `test/release-continuation.test.js`, `test/core-only-release.test.js`, `test/publication-history-fixture.js`
- **Tests to add:** Parameterized matrix executing BOTH live admission (`verifyPublicationHistory` / `readPublicationHistory`) and archived verification (`verifyRetainedStageHistory`) on the same synthetic graph fixtures and asserting identical accept/reject outcomes:
  1. Valid 2-run recovery (writer run 12 → current run 13).
  2. Valid 3-run recovery via skipped-stage no-write predecessor (`steps: []`).
  3. Valid 3-run recovery via admission-only / prewrite predecessor (no `stage` job created) (`QUAL-01`).
  4. Valid 3-run recovery crossing controller version change (verifying `collectRetainedRunIds` retains writer run 12 alongside `RECOVERY_RUN=13`) (`QUAL-03`).
  5. Valid stage-only rerun (`admissionAttempt < currentAttempt`).
  6. Rejected: competing core staging effects in writer attempt 1 and attempt 2 (`QUAL-02`).
  7. Rejected: distinct writing predecessor run 13 alongside retained writer run 12 (`QUAL-02`).
  8. Rejected: contradictory admission snapshot with failed `admit` job or completed core request step (`QUAL-04`).
  9. Rejected: original writer with `originsSha256: null` in 3-run recovery (`QUAL-05`).

#### Slice 1D — Milestone 1 Verification, Commit, and Native Review

1. Run `npm run graph:dependencies` (updates `.test-impact.json` for `scripts/publication-history-verifier.js` and `test/publication-history-parity.test.js`).
2. Run:
   - `npm run check:architecture`
   - `npm run format:code:check`
   - `npm run lint:json:identity`
   - `node --test test/execution.test.js test/publication-history-parity.test.js test/release-continuation.test.js test/core-only-release.test.js test/publication.test.js test/publication-attempts.test.js test/release-history.test.js`
3. Create signed commit(s) for Milestone 1 (`fix(execution): Preserve timeout errors when taskkill races child exit` and `refactor(qualification): Unify publication-history verification kernel`).
4. Run exact + cumulative (`308f8ee..HEAD` on qualification/execution paths) native Astra Max review.
   Verify 100% verbatim diff coverage in the review transcript.
   Fix any Bucket 1 (in-spec) findings in at most one consolidated follow-up commit and re-verify before advancing to Milestone 2.

**Sequencing amendment approved on 20 December 2026.**
The maintainer authorized independent Milestone 2 source work, testing and ordinary review while Milestone 1 remains held at signed `3127580ce39708611537c6805f31a1704407a510`.
All six exact findings and seven cumulative findings remain open, with two overlaps giving eleven distinct blockers.
They cover npm responses and step inventories on purported nonexecutions, native ownership, older predecessor journals, setup retry ZIPs, companion digests, repository identity, restore-waiver authority, acquired ZIP identity, receipt-free artifact IDs and duplicate stage IDs.
Resolve all eleven and complete Milestone 1 verification before Milestone 3, candidate freeze or release.
The amendment changes sequencing only.
Keep both holdouts sealed and defer Security until ordinary review issues are resolved.

---

### Milestone 2: Formal Specification, Pure Lexical Inline-Math Scanner, Closed Quotation Stack, and Direct AST-Bound Edit Verifier

**Slices 2A to 2F are built.**
Steps 1 to 7 of the [controlling revision](#order-of-work) replace the open review and repair work below.

**Goal:** Eliminate ~2,000+ lines of brittle English-wordlist heuristics and post-hoc cross-parse `align()` machinery, resolve all 35 formatter findings (`FMT-01` through `FMT-35`), preserve 100% of Tier 1 obligations, pass metamorphic `fast-check` fuzzing, and close Milestone 2 with a clean native review under the triage rubric.

#### Slice 2A — Publish Closed Formal Specification in `docs/consumer-guide.md`

- **File:** `docs/consumer-guide.md` (`## Sentence layout` / `### What counts as prose`)
- **Changes:**
  1. Replace the informal inline-math paragraph (lines 244–249) with the exact closed lexical rules from DEC-01 (opening `$`, closing `$`, `\$` escapes, `$$` display exclusion, multiline soft-gap joining, single syntactic digit-start guard, and explicit author-escape policy for mixed bare `$10 ... 5$` currency in one paragraph, referencing Pandoc/GFM convention).
  2. Document the closed quotation/speech stack rules and out-of-scope boundary from DEC-02 (paired quotes, numeric measurements, padded TeX ` `...'' ``, citations after closers, `name = ''` exclusion, and explicit author guidance to use curly quotes or inline code for ambiguous nested ASCII/inch/assignment quotes).
  3. Ensure every sentence in `docs/consumer-guide.md` is on its own line (`node src/cli.js check --root . docs/consumer-guide.md` passes with 0 findings).

#### Slice 2B — Implement `src/inline-math.js` and Delete English Semantic Wordlists

- **Files:**
  - Create `src/inline-math.js` (~120–180 lines max, zero external imports beyond `./contracts.js` / `./sentence-policy.js` if needed, zero circular imports).
  - Edit `src/literal-protection.js` to delegate `dollarProposals`, `dollarLayout`, `inlineExpressions`, and `expressionCandidates` to `src/inline-math.js` (keeping `selectChain` / `disjointExpressions` interval selection for competing adjacent dollar endpoints, and ensuring `inlineExpressions()` and `expressionCandidates()` run the exact same production selector as formatting — resolving `FMT-29`).
  - Delete `src/dollar-ownership.js` and `src/expression-islands.js`.
  - Remove or slim `src/inline-expressions.js` (if any narrow lexical helper is still imported by retained unit tests, fold it into `src/inline-math.js` and delete obsolete reader internals alongside Tier 2 tests; confirm zero unused modules remain in `src/` because `scripts/architecture.js` checks every shipped `.js` module).
- **Exact invariants of `src/inline-math.js`:**
  - Implements DEC-01 Rules 1–8 verbatim.
  - Handles Unicode ellipsis `…` alongside `.!?。！？` in the stop set (`FMT-13`).
  - Recognizes implicit products, TeX commands (`\sqrt{3}`, `erf 2x`, `erfc 3y`), subscripts (`x₁`, `x₂`), and escaped `\$` inside math (`FMT-14`, `FMT-15`).
  - Reserves signed numeric openers (`$-5`) even without a winning right neighbor (`FMT-17`).
  - Uses integer depth counters (never per-depth JS frame objects) so 750,000-level nesting runs in O(n) time and O(1) heap (`FMT-02`).
  - Returns `{ start, end, joins }` spans directly; never needs `amounts` or English prose classification (`FMT-10` through `FMT-22`, `FMT-33`).

#### Slice 2C — Wire Single `scanInlineMath` Uniformly Into Printer and Sentence Layout

- **Files:**
  - `src/markdown-printer.js`
  - `src/formatting.js`
  - `src/literal-layout.js`
  - `src/sentence-runtime.js`
  - `src/sentence-layout.js`
- **Exact changes:**
  1. `src/markdown-printer.js:128-190`:
     - Remove imports of `sourceOwnership` and `leaf?.printedRanges()`.
     - In `normalizeText(raw, heading, quotes)`, call `dollarLayout(raw, 0, raw.length, heading || quotes ? undefined : expressionGap)` (backed by `src/inline-math.js`) on **every** `text` leaf (paragraphs, emphasis, strong, delete, links, headings, table cells — resolves `FMT-04`).
     - Outside matched math ranges, keep all existing Markdown layout normalizations and safety escapes (`2\.`, `\#`) unchanged (`FMT-08`, `FMT-09`).
  2. `src/formatting.js:68-135`:
     - Remove `sourceOwnership` import, `ownershipFor`, `sourcePlan`, and `.project(...)` calls across `layoutPolicy` and `sentencePolicy`.
     - Pipeline simplifies cleanly to: `normalizeTrailingWhitespace` → `canonicalizeEmphasis` → `protect` → `layoutPolicy` (`formatLayout` + `restore` + `canonicalizePolicy`) → `sentencePolicy` (`engine.format` + `restore` + `normalizeTrailingWhitespace` + `layoutPolicy`) → `semantic` preservation check → second-pass convergence check.
  3. `src/literal-layout.js:94-105`:
     - Remove the unused `ownership` parameter from `formatLayout` so `memo.layout` caching works uniformly.
  4. `src/sentence-runtime.js:6-96`:
     - Remove `sourceOwnership` import and calls; pass `onVerifiedEdits` directly to `formatSentences`.
  5. `src/sentence-layout.js:1166-1199, 3132`:
     - Remove `ownership?.byStart` fallback split; call `dollarLayout(text, start, end, (source, at, limit) => expressionGap(source, at, limit, quoteDepth))` directly on every paragraph `text` leaf.
     - Ensure multiline `inlineMath` ranges join their own `joins` locally without discarding sibling `inlineMath` ranges in the same leaf (`FMT-05`).

#### Slice 2D — Replace Quotation Scope Lookahead With Closed Linear-Time Delimiter Stack

- **File:** `src/sentence-layout.js:550-930`
- **Changes:**
  1. Replace `texScopeEnds`, `texMeasurementMarks`, and `texQuotationMarks` with the closed delimiter-stack implementation from DEC-02 using flat `Uint32Array` stacks (no `typedFrame` flag toggling between legacy and ownership modes).
  2. Implement the four concrete fixes from DEC-02:
     - Numeric measurement marks (`12"`, `12”`, `12''`) never unwind a differently typed enclosing quote frame (`FMT-23`, `FMT-25`) and never supersede an earlier valid TeX closer (`FMT-24`).
     - Empty assignment `= ''` is excluded as a TeX closer (`FMT-26`).
     - `texClosingEdge` admits parsed Markdown citations (`[^1]`, `[1]`) after padded closers while continuing to reject property accesses (`''.length`) (`FMT-27`).
     - Padded speech inside both TeX delimiters (` `` Come here. Bring the book '' `) is retained whenever non-whitespace content exists between them (`FMT-28`).

#### Slice 2E — Replace Post-Hoc `source-ownership.js` With Direct AST-Bound Sentence Edit Verifier

- **Files:**
  - `src/source-positions.js`
  - Replace `src/source-ownership.js` with lean direct verifier (`src/sentence-edit-verifier.js` exporting `continuationPrefix`, `mappedEdits`, and `verifySentenceEdits`, then delete `src/source-ownership.js`)
  - `src/sentence-layout.js:4420-4567`
  - `scripts/formatter-oracle/generated-corpus.mjs`
- **Exact changes:**
  1. `src/source-positions.js:2-31`:
     - Add `"heading"` to `opaqueBlocks` so `paragraphs(tree)` never descends into headings (`FMT-06`).
     - Keep `OffsetTable` initial page small (12 `Uint32`s / 48 bytes growing geometrically up to 6,144 — `FMT-03`).
     - Fix `eligibleSourceGap(text, start, end, quotes)` (lines 159–173) and `consumeLinePrefix` (line 94) to permit **ONLY** ASCII horizontal whitespace (`char === " " || char === "\t"`), never `/[^\S\r\n]/u` (which matched `\u00a0` NBSP — `FMT-32`).
  2. Direct edit verifier `verifySentenceEdits(text, tree, edits, candidate, eol)`:
     - Collects all eligible paragraph `text` leaf extents (excluding `displayLiteral` paragraphs — `FMT-01`) and their `dollarLayout` protected spans directly from `(text, tree)`.
     - Asserts every edit in `edits` is ordered, non-overlapping, contained strictly within an eligible paragraph `text` leaf, disjoint from all `inlineMath` spans, passes ASCII-only `eligibleSourceGap`, uses the exact allowed `replacement`, and reconstructs `candidate` byte-for-byte (`FMT-30`, `FMT-31`, `FMT-32`).
  3. `src/sentence-layout.js:4420-4526`:
     - Run `sameBlocks(tree, parseCandidate(candidate))` AND restored-document `sameBlocks(parseCandidate(restore(text)), parseCandidate(restore(candidate)))` **BEFORE** invoking `onVerifiedEdits` (`FMT-35`).
     - On early hold (`!preservesListStructure(tree)`, `editable === false`, or failed `sameBlocks`), invoke `onVerifiedEdits?.({ status: "held", edits: [], ranges })` when a callback is provided; on zero edits, invoke `onVerifiedEdits?.({ status: "unchanged", edits: [], ranges })`; on admitted edits, invoke `onVerifiedEdits?.({ status: "applied", edits: verifiedEdits, ranges })` (`FMT-34`).
  4. `scripts/formatter-oracle/generated-corpus.mjs`:
     - Verify `observeGeneratedCase` and `hasCompetingEndpoints` call the exact production `inlineExpressions` / `expressionCandidates` backed by `src/inline-math.js` (`FMT-29`).

#### Slice 2F — Reclassify Tier 2 Synthetic Fixtures and Add Metamorphic `fast-check` Property Suite

- **Files:**
  - Audit and update: `test/dollar-grammar-cases.js`, `test/dollar-grammar.test.js`, `test/dollar-reader.test.js`, `test/formatter-source-mapped.test.js`, `test/fixtures/formatter-oracle/source-mapped-witnesses.json`, `test/sentence-model.test.js`, `test/formatter-oracle-dollar-repairs.test.js`
  - Add new regression tests covering EVERY in-spec finding from `e0e1c62`: `FMT-01` through `FMT-15`, `FMT-17`, `FMT-23` through `FMT-35`.
  - Create `test/formatter-properties.test.js` using `fast-check` (`5.0.0`, already in `devDependencies`) with deterministic fixed seeds covering:
    1. Random Markdown documents with paragraphs, headings (with inline HTML), emphasis, strong, links, shortcut references (with inline HTML), tables, blockquotes, lists, code spans, `$...$`, `$$...$$`, quotes, NBSP, and numeric line-start escapes (`2.`).
    2. Universal invariants asserted on every generated input:
       - `prepareFormattedDocument` never throws `PRESERVATION` or `CONVERGENCE` on valid Markdown;
       - Second pass is byte-identical (`format(format(x)) === format(x)`);
       - Semantic AST equality (`semantic(parse(x)) === semantic(parse(format(x)))`);
       - Every `inlineCode`, `code`, `html`, `displayLiteral`, and matched `inlineMath` payload is preserved verbatim;
       - No `\u00a0` (NBSP) is ever replaced by `\n`;
       - Verified edit coordinates always fall inside eligible paragraph text leaves.
    3. Bounded memory & linear scaling assertions: 750,000-level nested parentheses under the 128 MiB worker ceiling (`FMT-02`), and 14,000 sparse `$x$` paragraphs staying under 200 MiB peak committed bytes (`FMT-03`).
- **Tier 2 reclassification rule:**
  - Do NOT delete legitimate math, prefix-price (`$5. Next item costs $10.`), competing-endpoint (`Price: $10. Use f(x)$x + y$.`), or legitimate Snapper parity cases.
  - Only reclassify/update synthetic probes that required English wordlists for mixed unescaped prefix `$10` + postfix `5$` (`price-257`, `Tickets cost $10 + tax. Save 5$ today.`, `Protective Case 5$ extra.`, `110V-220V ... Case 5$ extra.`, `Only $10k! Save 2k$ today.`) to test the documented author-escaped (`\$`) / prefix (`$5`) form and explicitly assert the closed lexical grammar behavior on the unescaped form.

#### Slice 2G — Milestone 2 Verification, Commit, and Triage-Gated Native Review

1. Run `npm run graph:dependencies` to update `.test-impact.json` for added/deleted modules.
2. Run the full source verification battery on Node `26.15.0`:
   - `npm run check:architecture` (must confirm zero cycles, zero dev-dep imports from `src/`, zero unshipped imports, and accurate shipped module count)
   - `npm run format:code:check`
   - `npm run lint:json:identity`
   - `npm run check:markdown`
   - `npm run check:source`
   - `npm test` (target: 0 failures across the entire suite, including `test/formatter-properties.test.js`, `test/external-sentence-corpus.test.js`, `test/sentence-visible-text.test.js`, `test/markdown-parser.test.js`, `test/markdown-inlines.test.js`)
   - Run the 130-document real corpus comparison (63 OwlAPI + 67 WebVOWL): must produce 0 unexpected differences and 0 repeat writes.
   - Run the pinned checkout Snapper oracle comparison: must confirm 0 legitimate Snapper-only advantages.
3. Create clean signed Milestone 2 commit(s) with detailed per-file messages.
4. Run Milestone 2 exact + cumulative (`363f417..HEAD` or slice base to HEAD) native `gpt-6.3-astra` Max review; verify 100% verbatim diff coverage in transcripts.
5. Apply the DEC-06 triage rubric:
   - Fix all Bucket 1 (in-spec) findings in **at most one** consolidated repair commit and re-run review to confirm clean Bucket 1 status.
   - Record any Bucket 2 (out-of-spec natural-language ambiguity) findings in the review disposition without adding wordlists.

#### Approved bounded Milestone 2 source replan after `42cc91d`

The maintainer authorized one additional signed review checkpoint for the fifteen exact and cumulative findings at `42cc91d`.
Freeze the reported inputs and their nearest passing contrasts before replacing the affected mechanisms.
Use one streaming structural reading for operand, operator, annotation and shared-delimiter decisions without allocating a normalized formula body.
Use the parser's per-line source extents for rendering and complete-gap checks, keeping its public tree unchanged.
Resolve nested measurements and consecutive elisions against confirmed enclosing quotes.
Verify the existing suites, the physical corpus, pinned comparisons and memory controls on the combined change.
Run exact and cumulative ordinary review once and hold on any remaining in-spec defect.
The eleven Milestone 1 findings still block Milestone 3, freeze and release.

#### Milestone 2 source replan after `4d08806`

Both adverse reviews remain evidence, with 13 exact and 12 cumulative records.
The maintainer authorized a new bounded implementation through the research handoff.
Freeze expectations before runtime edits and reproduce the failures locally.
The initial investigation found 17 raw checkout-only successes among 22 primary formatter inputs, two additional first-print losses and two separate incomplete task-gap admissions.
An unconditional numeric handoff sacrificed the optimum on 134 of 510 abstract equal-weight paths.
Removing the numeric flag alone lost all six rate controls.

1. Compare compact and direct selection to exhaustive independent subsets.
   Rank complete expressions ahead of connectors and use a viable right reading only against a weak price reading.
   Require both outer intervals across all 48 bridge contrasts and the right interval plus exterior split on six rates.
2. Keep core operands and relations independent of annotations and charge labels.
   Preserve Unicode, escaped punctuation and authored spacing in bounded streaming storage.
3. Resolve structural quotation pairs before assigning measurement marks or transferring elided speech endings.
   Verify full physical task continuations before clipping to a leaf.
   Keep parser fields stable.
4. Generate crossed controls independently with shrinking.
   Require exact intervals, first print, raw and coordinator results, SDK diagnostics, exits, repeat and no writes.
   Preserve prior source, 694 comparisons, 72 dual labels, 640 visible outcomes, 192 explicit prices, 130 documents and resource gates.
5. Sign only on combined success.
   Review the exact signed change and full cumulative range from `3127580` once.
   Hold on any surviving Bucket 1 issue.
   No change to Milestone 1, sealed sets, freeze, Security or release.

---

### Authorized source integration after `7244c73`

The maintainer authorized integration of the nine-file formatter patch with SHA-256 `c375c9efbe026c92e9e4ba7155dda3eb762d34c97bd6a61cf6f5883936065dbf`.
Verify all nine proposed hashes and retain the prior eleven grouped reports and the incomplete standalone observations.
The two added contexts each expose 96 wrong selections among 4,209 inputs on the signed parent.
Require zero wrong selections with actual competing endpoints, independent display and quotation controls, the full source checks and physical corpus replay before signing.

Use one read-only GPT-6.3 Astra Max reviewer session per checkpoint.
Require distinct substantive verdicts for the exact signed commits and cumulative range from the approved slice base.
Map byte-identical patch reuse and confirm full verbatim coverage.
Hold on any surviving in-scope defect without a review rerun.
The eleven separate Milestone 1 blockers remain in force before Milestone 3, either sealed set, Security or release.

---

### Milestone 3: Candidate Freeze, Holdout Reveal, Multi-Node Qualification, and Final Security Review

[Step 10](#step-10-freeze-and-release) of the controlling revision sets the order around these slices.

**Goal:** Prove installed-package behavior across all supported Node runtimes, evaluate the sealed holdout once, pass final code review and Codex Security review, and reach release readiness.

#### Slice 3A — Candidate Freeze and One-Time Holdout Reveal

1. Verify clean `git status` and valid Git commit signatures for all Milestone 1 and 2 commits.
2. Open the 24-case reserved holdout panel **once** against the frozen candidate.
3. Evaluate every holdout case against `docs/consumer-guide.md` and legitimate pinned Snapper behavior:
   - Any Bucket 1 failure (crash, spec violation, legitimate Snapper loss) requires one bounded fix + re-verification before proceeding.
   - Any case testing retired Tier 2 unescaped mixed `$10 ... 5$` English heuristics is recorded as out-of-spec per DEC-01/DEC-06 without reintroducing wordlists.

#### Slice 3B — Fresh Tarball Pack and Full Multi-Node Qualification

Apply the [30 December direction](#current-direction-for-30-december-2026) in place of the old consumer document requirement below.

1. Build a fresh package tarball (`npm pack`) and install it into a clean isolated consumer directory:
   - Verify **zero** runtime npm dependencies (`package.json` + installed `node_modules` tree).
   - Verify package size, cold-start latency, and 130 physical OwlAPI + WebVOWL documents (check, format, normalize, repeat with 0 repeat writes).
2. Run `npm run check:qualification` and `npm run check:full` across all supported Windows Node lanes (`22.13.0`, `22.23.5`, `24.23.0`, `26.15.0`) and verify standalone corpus performance/memory budgets.

#### Slice 3C — Final Native Code Review Gate

1. Run final exact + cumulative native Codex review (`gpt-6.3-astra` Max, `windows.sandbox=mxc`) on the frozen candidate commit.
2. Independently verify the transcript contains 100% of the Git patch bytes for every changed file (including fixture files — do not accept partial fixture coverage).
3. Confirm zero unresolved Bucket 1 findings before starting Security.

#### Slice 3D — Final Codex Security Review (Strictly Sequential)

1. Start Codex Security scan **only after** Slice 3C is complete and clean.
2. Run Codex Security using `gpt-6.3-astra` at `max` effort (fallback `gpt-6.2-astra` at `max` effort only if blocked).
3. Resolve any genuine security finding, re-run affected tests + native code review + Security verification if code changed.
4. Confirm:
   - Working tree clean, all commits signed, no pushes performed.
   - Spent temporary scratch cleaned up (moved to Recycle Bin only if permanent deletion is blocked; Recycle Bin itself never emptied).
   - External precondition (`QUAL-EXT`: authentic pre-v5 historical release archives and retired 4.0.1 paired performance successor) documented accurately in release readiness notes.

---

## 6. Repository-Specific Pitfalls and Guardrails

1. **`mdast-util-from-markdown` parser parity:** Never emit custom `inlineMath` / `displayMath` nodes from `src/markdown-parser.js` or `src/markdown-inlines.js`; `test/markdown-parser.test.js` and `test/markdown-inlines.test.js` assert exact GFM `mdast` parity.
2. **`.dependency-cruiser.json` and `scripts/architecture.js`:**
   - `src/` must never import from `scripts/`, `test/`, or `devDependencies`, and must have zero circular imports (`runtime-cycles`).
   - Low-level scripts in `scripts/` (listed in `shared-tooling-stays-independent`) must never import high-level orchestrators (`pack`, `release-assets`, `verify-publication`, `verify`, etc.), and `scripts/` should have zero circular imports (`authoring-cycles`).
   - Every `.js` file under `src/` is staged into the npm tarball and validated against the dependency graph; delete obsolete files rather than leaving dead files behind.
3. **`.test-impact.json` synchronization:** Whenever files are added, renamed, or deleted in `src/`, `scripts/`, or `test/`, run `npm run graph:dependencies` and verify `npm run check:architecture` and `node --test test/affected-tests.test.js`.
4. **ESLint JSON identity rule (`npm run lint:json:identity`):** `eslint --max-warnings 0 src scripts test eslint.config.mjs` enforces `json-quality/no-json-stringify-identity`.
   Avoid `JSON.stringify` for identity digests unless justified with the repository's canonical serializer or explicit documented contract comment.
5. **Markdown self-formatting (`npm run check:markdown`):** Every `.md` file edited or created (including `docs/consumer-guide.md` and this plan) must obey one-sentence-per-line semantic line breaks and zero lint errors.
6. **`LICENSE` integrity check:** `scripts/verify.js` asserts the exact SHA-256 of `LICENSE` (`8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef`); never touch `LICENSE`.
7. **Clean tree for `npm pack` / architecture checks:** Untracked scratch files inside the repository root fail package inventory checks; put any temporary test scratch outside the repository (e.g., OS `tmpdir()`).
8. **Native review transcript verification:** Do not treat exit code `0` as a completed review; verify every modified file's full line range appears in the reviewer transcript.
9. **Tracked JSON (`npm run check:source`):** Since the rebase, this check also runs JSON Quality on every tracked JSON file, so new JSON fixtures must pass it.

---

## 7. Re-Plan Triggers (Stop and Re-Plan Rather Than Improvising)

Halt implementation and escalate for a targeted re-plan if any of the following occurs:

1. **Legitimate Snapper regression under DEC-01:** The closed lexical inline-math rule fails a legitimate mathematical expression or standard prefix-price sentence in the 130 real documents, the 2,361 GUM+mdreflow cases, or pinned checkout Snapper that cannot be resolved without adding an English wordlist.
2. **Invariance break across `markdown-printer.js`:** Metamorphic `fast-check` fuzzing uncovers a valid Markdown input where `scanInlineMath` changes its matched spans before vs. after `formatLayout` (indicating an actual printer mutation at a `$` boundary that cannot be fixed cleanly inside `markdown-printer.js`).
3. **Shared publication-history kernel conflict:** Unifying `scripts/publication-history.js` and `scripts/release-staging-evidence.js` reveals an intentional semantic difference between live admission and archived verification not documented in `docs/release-operations.md` or existing release tests.
4. **Architecture rule violation:** `npm run check:architecture` flags a cycle or forbidden boundary edge that requires splitting an existing `scripts/` module beyond `scripts/publication-history-verifier.js`.
5. **More than one follow-up review cycle per milestone:** If a milestone's single follow-up repair commit still returns Bucket 1 (in-spec) findings from native review, stop immediately rather than entering a third repair loop.
   The [review contract](#review-contract) of 22 December 2026 proposes two repair rounds per checkpoint instead.
