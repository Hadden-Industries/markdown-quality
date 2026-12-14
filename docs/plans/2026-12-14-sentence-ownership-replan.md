# Sentence ownership replan

## Decision and scope

This is the accepted R3 follow-up to REQ-04, REQ-05 and DEC-13/14 of the [first-party runtime plan](2026-12-12-first-party-markdown-quality.md).
The [linked apostrophe plan](2026-12-14-linked-apostrophe-ownership.md) supplies the earlier controls and research.
The inspected base is the clean signed commit `6c4482499aea03be91b10445c435daa7daeb7804`.
The maintainer requested implementation of the replan, resolution of the eight P2 findings and simulation of all cases before the implementation commit.
Include the ninth, P3 case as a counterexample for the same decision.
This work preserves the seven completed slices, the offline runtime, the zero production dependency requirement, the historical plan and the Node 26.15.0 policy.
Keep release on hold until the verification and review obligations are satisfied.

The intended outcome is that editing a quoted example cannot split the example internally, hide a later sentence or remove an authored boundary outside it.
Keep the [sentence policy](../consumer-guide.md#sentence-layout), preservation checks, refusal behavior, diagnostics and write protocol unchanged.
This is a repair to the reader of parsed Markdown.
It adds no expression language, report type, configuration, migration, backfill, runtime dependency or release operation.

## Evidence requiring a different approach

The six implementation reviews after `d83368e` returned 11, 10, 8, 6, 6 and 9 findings on different signed commits.
The two measured growth defects have permanent read-budget tests.
Changing a punctuation rule for one example repeatedly changed a different clause.
The most recent implementation stores a flag for whether a later mark could close something.
It cannot distinguish a closer inside an intervening group from one belonging to the current assignment.

The combined replay freezes both previous sets of public SDK inputs and their proposed results.
Each primary input has an authored counterpart.
The check runs check, format, repeat format and check of the expected result.
The cases deliberately concentrate failures and do not estimate their frequency in ordinary documents.

| Source    | Failures in the preceding 18 observations | Failures in the latest 22 observations | Total failures |
| --------- | ----------------------------------------: | -------------------------------------: | -------------: |
| `d83368e` |                                         5 |                                      5 |             10 |
| `906102f` |                                        14 |                                      0 |             14 |
| `6c44824` |                                         0 |                                     19 |             19 |

No rollback target satisfies both sets.
The earlier observations include padded durations, a possessive after a quoted key, encoded and supplementary letters, concatenation after an equals sign, punctuation following a blank, escaped speech and a linked surname.
Keep their expected outputs fixed throughout the repair.

## Acceptance and authority

The public guide, authored source positions and independent expected sentence boundaries govern the repair.
Past implementations are negative controls.
The reviewer examples specify intended boundaries independently of the current writer.
The existing tests in `test/sentence-visible-text.test.js` already cover the preceding nine pairs.
Exercise the remaining eleven pairs through the same helpers so both input layouts, parsed meaning, protected content and the SDK are observed.

| Review case                    | Required result and adjacent control                                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P2, assignment starting speech | A dot-prefixed filename and emphasized value have their own closing marks. Keep Save inside the speech and break before Next. A quoted key ending in equals can still stand alone. |
| P2, nested value               | The pair around blue belongs to the inner color assignment. The enclosing prompt keeps Then save and ends before Next. Preserve a value ending in equals before concatenation.     |
| P2, later possessive           | A quoted export command can end in equals. The apostrophe after users cannot reopen it. Break before Then restart and keep the padded duration control.                            |
| P2, parentheses                | A quoted button label inside parentheses cannot settle the outer message. Break before the second assignment and after the message.                                                |
| P2, opaque objects             | Both the image and the textless link block word evidence. The enclosing quotation survives the object. Preserve both external breaks and every literal byte.                       |
| P2, attached citation          | A padded closing mark can precede a numeric annotation. Keep the label attached and separate both external sentences.                                                              |
| P2, escaped contractions       | The escaped apostrophe within the contraction is internal. Keep Stay calm inside the value and break before both the assignment and Next.                                          |
| P2, annotated title            | A provisional ending on an earlier title is insufficient evidence of an enclosing utterance. Preserve the independent padded value and split before Set.                           |
| P3, punctuation literal        | A separately paired percent placeholder cannot supply the prior blank-value closer. Keep the quoted speech together and split before Next.                                         |

Do not add a new ambiguity diagnostic.
When the existing syntax leaves an ownership choice unresolved, retain the authored disputed gap and preserve independent decisions elsewhere.
An unambiguous violation requires a repair and a counterexample.
Neither a parent diff nor a new hypothetical wrap alone changes the policy.
The project owner decides any later change to what counts as a clean document.

## SLICE-001 · Resolve source intervals before emitting edits

This is one reversible behavior change comprising the following ordered steps.
Tests, implementation and proof belong together because a partial change to either delimiter path can contradict the other.
Commit this plan separately before implementation.
The implementation base is that documentation-only child of the inspected revision.

1. Reproduce the signed failure set through the public SDK.
   Extend the existing paired tests and observe the failing groups before editing production code.
   Keep the positive and adverse examples together and preserve the original refusal for a bare unresolved bracket reference.
2. Use the existing paragraph token stream in `src/sentence-layout.js` and the existing hints from `src/literal-protection.js`.
   Preserve offsets and distinguish a visible word boundary, an opaque payload, a hard break and a structural group.
   Classify straight quote spelling, internal apostrophes, contractions, citations and visible operators using the same evidence in both passes.
   Never obtain prose or delimiter evidence from an image description, URL, attribute or protection marker.
3. Replace the unscoped successor decision with group-local evidence about actual compatible marks.
   Preserve and restore parent state across subgroups.
   A hard break ends the scope.
   A word barrier alone need not end the enclosing quotation.
   Require a usable closer for an inner value and reserve an independent end for the outer value.
   Keep a provisional annotation recoverable until an independent pair confirms the next assignment.
   A later possessive, title annotation or unrelated opener cannot replace an established boundary.
   Prefer existing parsing and source positions over rescanning raw strings.
4. Share the confirmed decisions with diagnostics and layout.
   Build derived state once per paragraph and view, with lifetime limited to that source snapshot.
   Bound retained state by the paragraph tokens and delimiter depth.
   Avoid recursive backtracking, enumerating all parses and scanning overlapping suffixes.
   Keep the existing parse, meaning, convergence and write barriers in force.
   Do not special-case the example words or introduce a second production formatter.
5. Simulate the candidate before applying the implementation and then verify the applied bytes.
   Compare all 40 observations and the earlier 233 SDK controls, including deliberate overlap.
   Check the 34,043 generated exercises, both scalar-read budgets, structural identity, literal bytes, raw and protected results, repeat formatting, check agreement and absence of unexpected writes.
   Exercise variations of nested groups, hard breaks, adjacent quoting, citations and opaque objects.
   Inspect growth when the group count and nesting depth increase.
   Keep the 6,494 exploratory runs advisory and compare their differences without changing the original hypotheses.

The owning interface is the shared sentence scanner used by `auditSentenceLayout` and `formatSentences`.
The latter is reached through the protected layout path and the public logical document API.
The CLI and SDK must make the same decision on the same input.
Existing Markdown parsing supplies syntax, existing validation owns admissibility, and the independent Markdown reader in tests checks meaning.
Only the residual decision about editable prose gaps belongs here.
There is no need to change the parser, introduce a compatibility shim or select new software.
Private documents stay local.

## Permanent development comparison

The maintainer extended this slice to require independent proof of the two historical-only wins, `possessive` and `title`, and their authored counterparts.
Use the same runtime repair and keep the original 34 reviewed fixtures and classifications intact.
Share the 42 literal-layout inputs with their existing tests, including their line-ending choices.
Freeze the 233 synthetic SDK observations from `6c44824` as 232 distinct inputs, plus the 22 latest review observations.
Only the test strings, expected outputs and provenance belong in the repository.
Deduplicate by stage and exact input, rejecting conflicting expectations.

Pin Prettier 3.10.2 and the existing checkout-specific Snapper 0.11.9 identities.
Compare both engines for meaning, literal preservation and a stable second pass on 60 layout and 270 sentence inputs.
Score approved sentence bytes separately.
The 42 added layout inputs have no preferred style.
Report ties, differences, refusals and failures per engine.
Fail on any first-party preservation, stability or approved-output miss and on any comparator-only win.
One success cannot offset a loss on a different case.
Keep the published 4.0.1 comparison independent.
The development fixtures and reference engines stay out of the production package.

## Verification and release

Before the signed implementation checkpoint, run formatting, lint, source checks, the focused sentence suites, the combined replay, the generated scenarios, the formatter comparison and the independent oracle tests.
Require the 34-case oracle to retain its agreed results and zero regressions.
A changed expected output, disagreement across protection, loss of a literal, a repeated edit or growth beyond the read budget invalidates the candidate.
Use the failure to revise the responsible mechanism before committing.

Use the installed commit workflow with per-file reasons and verify the signature.
For each checkpoint, run the prescribed read-only native Astra Max review from the repository root.
Verify the exact patch and substantive verdict.
Reproduce material findings through a public call before acting.
Do not repeat an unchanged review seeking a different answer.
Only consider specialist review after ordinary review resolution on the final candidate.

Verify the clean signed package using the repository full and affected entry points, installed sentence suite, compatibility pins, both frozen corpora, published release comparisons and paired workloads.
Observe exact files, diagnostics, output bytes, writes, package identity and the production dependency closure.
No publication, push or external review is authorized.
The maintainer owns release acceptance.
Rollback before distribution is the whole signed repair, retaining its paired tests and evidence for a forward fix.

Use the existing HISEW execution and preserve its original evidence.
The earlier runtime change left a frozen verification matrix with a different inventory.
Review the selected native scope and use a supported replan when available.
Never substitute a source digest for a matrix approval or treat direct test logs as managed verification.
On interruption, read the current checkpoint, receipts and pending consumers before resuming.
Keep evidence and remove spent Work through HISEW with fallback disabled.
Record any specifically unavailable gate and keep the candidate out of release.
