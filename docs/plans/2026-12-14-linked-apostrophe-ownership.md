# Linked apostrophes and empty anchors

## Scope and decision

This is one corrective slice under REQ-04, REQ-05 and DEC-13/14 of the [runtime plan](2026-12-12-first-party-markdown-quality.md).
The maintainer requested all three findings on signed `6a72a0110a688a37291696c345e4000eb23f53f0` fixed after simulation.
The initial worktree was clean.
Retain R3 because the same choices affect diagnostics and in-place repairs of private Markdown.
Keep existing review, preservation, performance and release boundaries.
No new runtime dependencies, configuration, report changes or external review.

The last three approaches inferred speech from a following space, the next plain-text span, or a single preceding character.
Each lost information that the parser already had.
Reading farther into the next clause to guess a particular sentence ending would make an unrelated later edit relevant.
Extending the letter-pair list would still mistake the end of a title for a pronoun.

[Unicode text segmentation](https://www.unicode.org/reports/tr29/#Apostrophe) identifies ambiguity between apostrophes and quotation marks.
[Cambridge English Grammar Today](https://dictionary.cambridge.org/grammar/british-grammar/contractions/) distinguishes the first-person short form of am from endings shared by multiple subjects.
[CommonMark inline HTML](https://spec.commonmark.org/0.31.2/#raw-html) gives the parser individual tags.
The [HTML word-break element](https://html.spec.whatwg.org/multipage/text-level-semantics.html#the-wbr-element) adds a break opportunity.
These references inform the design.
The existing v5 rules and accepted examples govern layout.

## One change and its proof

1. Reproduce the twelve installed observations on the source SDK before editing the formatter.
   Freeze them alongside the previous 29 controls, including the two deferred readings.
   The linked s and d must split before Next and retain an authored split.
   Taxi followed by linked M and Example followed by linked Q and a textless anchor must each admit both subsequent breaks.
2. In the sentence scanner, distinguish a complete visible host from its last character.
   Use actual quotation ownership for ambiguous linked endings.
   A separate closing quotation can supply evidence across markup or more than one sentence.
   A new quotation, hard break, literal or unrelated group must not supply a closer for the old one.
   Keep the existing compound, numeric, protected code and independent-initial decisions.
3. Preserve the original anchor role across literal protection.
   Keep a textless anchor opaque even when its only children are formatting tags or break opportunities.
   Text-bearing anchors may continue the word.
   Destinations, attributes and protection markers never contribute letters.
   Keep source offsets and distinguish markup edges from word boundaries.
4. Simulate the candidate in memory before applying it.
   Cross plain and decorated hosts, visible and empty labels, punctuation, authored breaks, independent annotations and unrelated later text.
   Compare raw and protected results, repeat formatting, SDK findings, writes and parsed meaning.
   Keep the oracle independent of implementation and retain failures.
   Check the cost of long runs of candidates and transparent markup.
   Avoid repeated suffix scans.
5. Exercise the focused tests, existing sentence suite, 34-case formatter comparison, broader project checks and installed candidate.
   Keep both frozen corpora and published release comparisons unchanged.
   Commit the passing slice locally before the exact-SHA native review.
   Preserve the actual verdict and any remaining blockers.
   New examples need a demonstrated contract violation or preservation failure under DEC-14.
   Do not repeat an unchanged review to obtain a different verdict.

No data migration is required.
Rollback is the complete corrective slice before distribution, retaining the original baseline and review evidence.
An ambiguous reading alone does not justify expanding the grammar.
If simulation shows a broken invariant, correct the shared decision before committing.
