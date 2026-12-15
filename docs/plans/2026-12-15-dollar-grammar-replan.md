# Dollar-delimited expressions and prices

## Scope and evidence

This R3 repair continues the [first-party plan](2026-12-12-first-party-markdown-quality.md), [sentence replan](2026-12-14-sentence-ownership-replan.md) and [cumulative verification](2026-12-15-cumulative-markdown-verification.md).
Preserve the historical baseline `2d7d0d00d68020f04ecf5520767cd5124379efdf` and the complete readback of its 134 signed implementation checkpoints.
Do not reset workflow ownership, waive a verification gate, publish or push.

The frozen suite matched on 2,250 inputs with 2,729 case IDs.
The next review reproduced eleven P2 findings across fifteen additional inputs.
Four examples altered mathematical spacing and one refused a valid formula.
Eleven missed an attached sentence and one missed an exterior break.
Some examples have multiple effects.
Snapper met eight of the requirements and issued 4.0.1 met five of those eight.
All three engines missed seven.
This is a release hold under the existing policy.

## Decision

Separate expression recognition and price recognition.
Both can consume the same lossless tokens.
Neither should call the other recursively, treat absence of an opposing signal as proof, or assign a delimiter in isolation.
Compute the ownership of a dollar sign once.
Use that result for checking, joining, printing and protected views.

The current classifier reads an operand start and several callers treat its reported end as the end of a complete term.
For a group that end can be just past the opening bracket.
A denominator can be only part of a call or power.
A field separator can be an infix or a bar surrounding a ratio.
Since an incorrect span becomes opaque to the rest of the formatter, one wrong decision can both normalize literal text and suppress a finding in ordinary prose.
Further changes to the order of those predicates trade failures.

## Frozen proof and scope

- Require all [15 review observations](../../test/dollar-grammar-cases.js) including both variants of 02, 06, 07 and 11.
  Use independent assertions for lines and exit codes.
  The retained baseline failed all fifteen.
  A required blocked edit is successful only with the mandatory finding, correct line, unchanged bytes and no writes.
  The capture harness must also assert empty written paths.
- Retain the 2,250 exact inputs and 2,729 IDs, the 307 targeted observations, every published corpus source, 694 development comparisons, 2,361 external examples and the previous independent controls.
  Keep the original data and IDs, including disputed punctuation and separate lint refusals.
  Combine by stage, input bytes, dialect, line endings and requested mode.
  Reject contradictory approved targets.
  Preserve source-specific IDs if the same example is measured in multiple ways.
- Keep the existing public API, diagnosis names, file selection, schema restrictions, resource budgets and dependency closure.
  Do not push, publish or add a runtime parser dependency.
  Keep the one-default mdreflow decisions in the external comparison.
- Decide each new finding by preservation, the written policy and independently demonstrated behavior.
  Treat any reference-only advantage on an agreed requirement as a failure.
  Never cancel it with another result.

## Proposed grammar and order

1. **Tokenize the supported source once.**
   Keep original source start and exclusive end, Unicode scalar, line, normalized editable gap and parsed text-node identity.
   Stop at hard breaks, protected objects, block transitions and explicit display delimiters.
   Keep original spellings of escapes, controls and dollar runs.
   Do not concatenate text across unrelated scopes.
   Bring forward the existing soft-gap and source-position maps.
2. **Read complete terms.**
   Build a bounded iterative stack for paired groups, commands with arguments, prefix signs, decimal and grouped numbers, identifiers, calls, bars, postfix operators and powers.
   Return the exclusive end of the last complete term and a distinct incomplete result.
   A compact arrow with an infinity operand, a numeric coefficient in a symbolic product and a denominator with an argument must consume all their tokens.
   Keep mathematical sign and empty-group evidence.
   Check relations with complete operands on both sides.
   A phrase after a complete expression can be an annotation.
   It cannot retroactively turn its operand into a price.
   Require explicit evidence for a factorial continuation beyond the mere presence of a word followed by a number.
3. **Read complete monetary constructions separately.**
   Reuse the number tokens.
   Recognize standalone amounts on either side of the currency mark, rates with a unit exponent, parenthetical notes, charge phrases and label/value columns.
   Partition columns before interpreting comparison operators, ranges or signed adjustments.
   Keep field names, tabs and note-internal stops in scope.
   A comparison or range inside a monetary column does not confer mathematical status on the entire price passage.
   A stop outside a closed price note can start a separate instruction.
   Record the endpoints and extent of each complete price, without shielding prose in between.
4. **Apply a single ordered decision.**
   A hard boundary disallows crossing.
   Reserve independently completed formulas with real start and end evidence before considering incomplete or punctuation-led alternatives.
   A confirmed monetary endpoint cannot shield an unrelated sentence or claim a neighboring confirmed expression.
   An attached unit belongs outside the preceding formula.
   A complete equation outranks a possible unit prefix.
   A confirmed quantity and imperative outrank an infix interpretation without an established mathematical left side.
   Preserve an established enclosure when appending unrelated text.
   Apply the linear disjoint-interval selector only to admissible alternatives, with named evidence classes and deterministic ties.
   Recheck that selected spans cannot overlap or share an endpoint.
5. **Leave genuine ties local.**
   No inferred crossing of prose, erasure of authored gaps or clean result from an incomplete interpretation.
   The existing policy governs the demonstrated examples.
   Where two complete readings of identical source demand incompatible edits, capture that exact pair with the two results.
   The owner decision would be whether a new refusal or a change to the default delimiter syntax is acceptable.
   Neither change is implied by permission to implement the existing policy.
   No such decision excuses a known miss in the 15 examples.

## Finite implementation and acceptance

### Slice A · Independent model and union

Write failing tests for the 15 inputs before touching the current classifier.
Verify the signed installation and both pinned references separately.
Assert per-stage line, rule, output, repeat, raw/protected equality and writing behavior.
Preserve a development-only model outside production resolution.
Use the known opposing cases as controls.
In particular pair the factorial and imperative, grouped and simple norm, signed and unsigned amount, range and congruence, function and nested note, powered unit and powered operand.
Freeze a distinct set of mixed controls before implementing the reader.

### Slice B · Complete token readers

Use first-party development modules to run both proposed readers alongside the current classifier on the whole union.
For every candidate report the two term extents, explicit terminal evidence, monetary endpoints, competing neighbors and the reason for the final decision.
Retain the tab and signed amount controls.
Generate terms from the grammar with zero, one and two nested groups crossed with postfix, power, relation and implied multiplication.
Couple those terms to real price starts, bare outer prose and unit suffixes.
Measure actual alternative intervals and both shared endpoints.
Reduce any mismatch by removing whole children while retaining the failing invariant.
No change to production behavior until this comparison passes.

### Slice C · Replace the old decision

Replace the overlapping predicates together only after the model proves the frozen union.
Keep one shared selection for raw and protected results.
Remove duplicate classification logic.
Verify the original 87,380 small-path patterns, monotonic token visits, bounded group stack, literal spacing, 5,308 spacing variations, growth families, refusal behavior and repeat stability.
Confirm exact published results for all 63 OwlAPI and 67 WebVOWL files under check, format and normalize.
Rebuild and install with no production dependencies.
Run fresh public comparisons on the signed archive including every negative case.
Run plan-required checks, the normal signed checkpoint and the exact native Astra Max review for each completed slice.
Record exact diff coverage and verdict independently.
Keep specialist review after ordinary resolution and require the HISEW matrix separately.

**Exit criterion.**
The baseline fails the 15-case gate.
Require all 15, every previously approved boundary, preservation, line and repeat invariants and zero new reference-only losses.
If the grammar cannot decide two irreconcilable interpretations, stop on the exact conflict.
Do not seed an unbounded series of individual punctuation amendments or rerun a review merely for a different verdict.
