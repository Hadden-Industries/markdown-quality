# Formatter oracle launch scope

This clarification applies to the development commands in SLICE-003 and their use by the SLICE-004 runner.
The [accepted formatter oracle plan](2026-12-17-formatter-oracle-implementation-plan.md) remains the authority for product outcomes, cumulative review, and release verification.

Successive reviews reproduced actual failures through Windows directory aliases, before operational imports completed, and when the reader closed stdout.
Later probes varied Node's syntax-check, eval, self-preload, and module-resolution options.
These probes are useful controls, but they do not represent the verification runner's launch profile.
Expanding support for combinations of those options delayed verification of the known formatter defects.

## Qualified execution

- The parent starts a fresh Node process with fixed arguments, an ordinary file entry point, default ESM resolution, and a controlled environment without inherited `NODE_OPTIONS`.
  The current development loop uses the repository's Node 26.15.0 pin.
  The frozen candidate still needs the required compatibility qualification.
- The parent accepts evidence only after reading one complete JSON result and checking that it matches the expected outcome and process exit.
  Empty, duplicate, malformed, truncated, and exit-inconsistent output are incomplete.
- The entry module follows Node's own main-module decision when the runtime exposes it.
  The older compatibility path compares physical filenames for ordinary direct launches.
  Tests cover real Windows aliases that resolve to the same file.
- Self-preloading the executable and changing Node's module resolution are outside the qualified profile.
  Fault-injection preloads remain test controls.
  They cannot establish promotion evidence.
- Saved generation reports record filesystem source fingerprints and resolved campaign settings.
  The parent compares the actual ordered cohort digest with the approved inventory.
  Imports of operational dependencies are guarded, and an unavailable observer remains incomplete.

The launch controls preserve the 155 legacy and 135 promoted inputs, the supplier-free replay, approved refusal and diagnostic outcomes, and the original and minimized witness bytes.
Product acceptance still depends on the real consumer comparison, the historical sensitivity panel, the open formatter regressions, and all required review and release gates.

## Review milestones

The maintainer approved a prospective cadence change at checkpoint `afe0069` after the launch-scope review series.
Keep small signed checkpoints and focused checks.
Run broader verification at integration and shared-contract changes.
Keep earlier transcripts and reconcile each verdict against its original target.

- Review the integrated consumer comparison and historical sensitivity work after SLICE-004 and SLICE-005.
  Include outstanding SLICE-003 repairs, all 72 historical cases, the four failure categories, and the negative controls.
- Review the production repairs after SLICE-006.
  Include the quotation matrix, the confirmed review inputs, earlier gains, and the applicable checkout Snapper comparisons.
- Review the frozen integrated package after SLICE-007.
  Include the reserved challenge, the required verification, and the full cumulative ordinary acceptance record.

At each milestone, run the signed full-SHA review and verify cumulative coverage of the scoped base-to-candidate range.
Require an explicit verdict and the exact diff read.
Use scoped earlier reviews for material safety, write, compatibility, or evidence-trust risks.
Group corrective findings before the next applicable review.
Keep any binding managed review in force and record any unmet intake requirement.
Start the final Codex Security review after ordinary issues are resolved.

## Integrated source assessment

Run the historical panel by supplying the retained archive observations to the assessment command.

```shell
node scripts/formatter-oracle/assess-comparison.mjs --mode progress --historical-evidence <admitted-observations.bin> --panel
```

The command checks the historical recording against its admitted digest and all 72 approved identities.
It recomputes the historical classifications, runs the current source observer, and reports the disposition for each case.
The E/01 result exposes the raw sentence, protected and restored coordinator, source SDK, and logical CLI stages.
Progress reports the measured results alongside outstanding routes.
Strict exits 2 while the fresh candidate install or isolated physical operations remain unavailable.

## Strict package admission

Use the verification entry point with the independently approved scope digest and the completed comparison report.
Use a Node version admitted by the frozen candidate matrix.
Keep the scope, profile, revealed challenge, and report alongside the evidence, outside the package archive.

The scope and independent profile use version 2.
The profile lists the complete active roles in sorted order and declares the required stages `layout`, `physical`, `sdk` and `sentence`.
Require the candidate, pinned checkout Snapper for raw sentence measurements, and pinned Prettier for layout.
Include the signed first parent when claiming repair progress.
Every required stage has a mandatory candidate observation.
Use signed v5 gains and approved expectations for SDK and physical behavior.
Reject evidence carrying a retired role or stale profile before measuring any subject.

```shell
node scripts/verify.js --oracle-qualification <scope.json> <approved-scope-sha256> <report.json>
```

The scope records the approved obligations, role identities, repairs, and unresolved conflicts.
Resolve its input paths relative to the scope file.

| Scope input         | File or directory                                      |
| ------------------- | ------------------------------------------------------ |
| `profile`           | Frozen qualification profile bytes                     |
| `challenge`         | Revealed challenge manifest bytes                      |
| `candidateArchives` | Candidate archive directory with its producer manifest |
| `candidateConsumer` | Candidate consumer fixture prepared from that archive  |

Supply the profile and challenge digests in the approved scope.
The challenge input is the normalized inventory projected from the separately verified revealed manifest.
Its compact UTF-8 JSON frame contains the ordered `cases` with `id` and `inputSha256`, followed by LF.
Every revealed case needs a matching mandatory first-pass obligation.
For each applicable role, freeze the stage, operation, one-based pass, and input digest in the obligation's measurement key.
Every sentence obligation includes its own checkout Snapper measurement, and every layout obligation includes its own Prettier measurement.
Each peer measures the same stage, operation and pass as the candidate within that obligation.
First-pass input digests match across roles.
For a repeat, the scope names its `caseId` and `previousMeasurement`, which is the preceding observation in the same case, cohort, variant and stage.
Pass numbers are contiguous from the first measurement.
Ordinary repeats use the same operation.
For the SDK, the initial check and format use the authored input.
Both the format repeat and the post-format check consume the first format's output.
The measured predecessor supplies its `outputSha256` from actual output bytes for each role.
The repeat's independently frozen input digest must match that role's preceding output digest.
A completed adverse measurement can supply its actual output bytes when they are available.
Independent assertions on the same execution share its output identity.
Report missing and unavailable observations with their reasons even when a repeat cannot be linked.
The strict report records the scope digest, the same subject identities, the producer exit result, and each measured key with its status.
Use the pinned Prettier role for layout obligations and the locally verifiable signed first parent when comparing checkpoint progress.
The scope and report readers each admit up to 64 MiB for the combined inventory.
The verifier checks the clean signed checkout and producer lock, reopens the candidate archive and consumer lock, and checks the profile and challenge digests.
It requires one strict JSON result with the approved scope and subjects, then recomputes gaps from the complete observations.
An earlier signed tree, an omitted cohort, a changed reference identity, or an inconsistent exit cannot establish strict acceptance.
The command is one release check alongside the installed test matrix and required reviews.

## Coordinated repair checkpoints

Freeze the twelve exact product examples and eleven cumulative product examples from `cb2c502` before editing the formatter.
Record both convergence witnesses and preserve replay aliases.
Confirm the shallow Git gate with a known-parent fixture and a separate missing-parent refusal.
Pair every compared measurement against the same obligation.

Ask the side thread for its best-practice answer immediately when two mandatory outcomes conflict, the revised profile cannot enforce a gate, or a proposed repair trades a prior win.
Send the smallest pair and the first divergent stage before trying a second repair.
Report the case-level losses and unresolved rows before broader review, with the evidence preserving the prior wins.
After the grouped exact and cumulative verdicts, obtain a disposition before another corrective cycle or challenge reveal.
Combine coincident requests and continue independent work while awaiting advice.

## Direct verification after administrative closure

The maintainer directed administrative closure of the managed execution on December 17, 2026.
The closure receipt records the preserved evidence and ends the managed execution without verification credit.
Continue the accepted HISEW methodology, signed checkpoints, native Codex reviews, and artifact verification directly.
Retain the historical managed review and matrix results under their original dispositions.
Keep new package work separate from the retained managed Work.

## M2 ownership correction

The review of `ec98e248` found six regressions despite the passing frozen comparison and existing generated controls.
Keep the six reproductions, authored variants, and neighboring mathematical and monetary controls together.
Preserve the earlier requirements and review dispositions.

- Establish ownership from the complete local term or field.
  A symbolic operand can support an attached call.
  A confirmed quantity range can qualify a price.
  A membership binder owns its field and needs separate evidence before it can claim a dollar interval that extends beyond that field.
- At the completed mathematical extent, read a bounded numeric annotation as a unit.
  An abbreviated reference can belong to a formula.
  A price note cannot lend its group operators to the dollar interval.
  An ordinary word and a later equality cannot turn a rate-ending exclamation into a factorial.
- Resolve contextual curly word marks and numeric marks before closing a TeX scope.
  A distinct eligible TeX closer and adjacent curly closer can confirm the enclosure.
  Both layout passes use the same source offsets.

Require joint public and raw results on those controls, the earlier quotation and dollar sets, the retained historical panel, the frozen corpus, and resource tests.
Keep the package freeze and the reserved challenge pending until foreground findings have a disposition.

The review of `c10da028` showed that a general caption can still borrow the evidence of a complete price or rate.
When both readings are available, a recognized numbered reference or a complete mathematical call supplies evidence that a suffix belongs to the formula.
Match reference abbreviations through the same list as the sentence scanner.
Corroborate the local adjective, quantity, or symbolic role before classifying a parenthesized word.
In TeX speech, an inch mark can use the next eligible TeX close and its adjacent curly close.
A separate curly opener or another TeX endpoint in that scope ends the evidence.

The reviews of `dd49da8` also exposed ownership across price-field boundaries and missing qualification evidence checks.
Only arithmetic in the established host can justify a reference next to a competing price.
Use the bounded text after the dollar to distinguish an attached unit from a following expression.
Resolve balanced parentheses and straight quotation scopes before looking for the next eligible TeX pair.
Outside a clearly attached formula, the frozen `n ∈ S.` control keeps the authored gap.
The paired braced-set control requires its independent sentence break.

The reviews of `a6c7f8c` distinguished indexed mathematical factors from identically spelled price labels and exposed an editable line ending in a price continuation.
Keep the field and suffix evidence local to their source intervals, using the existing soft-gap interpretation in both passes.
Use the parsed extent of a unit and the following token before granting it precedence.
Recognize the established mathematical relation after an independently supported application, with the amount interpretation kept separate.
Both TeX endpoints belong to the same eligible scope.
An editable continuation may touch one endpoint without turning the other into a standalone delimiter example.

The `a6c7f8c` follow-up makes the opening and closing contexts part of the interval decision.
An opening field cue and a completed amount stay monetary unless the surrounding construction establishes an independent formula.
The same editable-gap interpretation applies before and after the dollar.
Measure soft continuations against separate raw diagnostics and the finalized SDK layout.

Project the approved blind manifest to a complete list of case IDs and input digests before constructing the strict scope.
A prepared role or a matching manifest digest without every revealed case cannot establish strict acceptance.

The `ebafda1` reviews showed that a price-field cue has to survive a soft continuation at the opening dollar.
The formatter now applies the editable-gap decision at that boundary, and distinguishes a complete symbolic host from a qualified or labeled amount.
An attached reference on a rate or labeled binder leaves an independently complete following expression eligible.
Editable whitespace can touch an otherwise supported TeX delimiter pair.
A standalone apostrophe example cannot supply the enclosing close merely because an earlier opener was attached.

The grouped replay includes the earlier approved inputs and the actual new formula, price, TeX, and evidence-gate reproductions.
The scope records each first-pass observer's revealed input identity.
Layout obligations require the installed pinned Prettier observer.

The two-round reassessment trigger applies to this M3 correction.
The field replay crosses the same heads and suffixes with space, LF, and CRLF, and measures 27 distinct inputs across 36 labeled variants.
It checks the public operations, repeat bytes, actual writes, and required findings for both editable and author-preserving outcomes.
The grouped public replay retains finding aliases and executes identical input and expectation pairs once.
The corrective review reads the new signed patch and uses the verified cumulative coverage for the unchanged range.
If the same ownership failure recurs, retain the smallest conflicting pair and require new causal evidence before another correction.

The complete review of `983cc41` exposes a distinction the first correction missed.
A dollar that can lexically open a span does not by itself compete for the preceding close.
The scanner evaluates local terminal evidence and applies shared-endpoint precedence only when the following interval has independent evidence at that exact endpoint.
Both formatter stages use the same gap recognition, including atomic CRLF and explicit hard boundaries.
Local quantities, itemized charges, attached mathematical decoration, and the typed reference or operation they belong to supply distinct evidence.
An established TeX opener can pair with a padded closer before exterior punctuation.

Keep the exact product findings and their nearest opposing controls in the public replay.
The earlier repaired quantity ranges, equations, isolated factorials, and indexed price labels remain mandatory.
Qualification requires the initial measurement for each declared challenge observer and checks the applicable Prettier layout measurement before admitting a report.
The correction is eligible for a signed checkpoint only after the combined replay passes.

The `e868ee8` verdict retained real losses outside the first corrective replay.
The next source experiment retains the role of each numeric endpoint through the existing walks.
An equation reference binds its number to a complete expression.
A measured note or a completed itemized charge can establish a separate monetary endpoint.
A field delimiter supplies context when two expressions compete for a dollar, while an independently identified rate supplies monetary evidence.
Keep explicit blockquote prefixes as barriers during the first printer pass, and treat a dot attached to an identifier after apostrophes as part of that identifier's access syntax.
Verify initial challenge evidence at the comparison's operation, stage and pass.

Freeze the reviewed reproductions and their opposing controls together with the prior repairs before measuring the experiment.
If the experiment gives back an established result, retain the conflicting observations and withhold a signed product checkpoint.
Reveal the independent challenge only after freezing a candidate that satisfies the ordinary findings.

## Contextual dollar ownership after the M3 hold

The held `7ab84bf` classifier received identical local facts for a price with an angular note and a dimensional expression with a result caption.
Carry the governing prose and terminal phrase into the same local ownership decision.
Use the existing token table and Markdown scope boundaries.
A full formula can own its numbered reference.
A price can own its balanced note while visible prose leads to a separate amount.
Leave the disputed gap in place when those readings conflict, and continue checking independent prose.

The first disposable experiment resolved the six outstanding findings and lost two approved price edits.
The follow-up preserves the completed note's scope and uses an exterior amount qualifier as evidence for a measured note.
A textual note requires corroborating monetary prose inside that note.
The amount ends at its dollar, before the exterior qualifier.
Operators inside a consumed note supply no top-level algebraic evidence.
An explicit mathematical governor and independent algebra retain their existing roles.

The corrected disposable replay passed both original price cases, all six residuals, 36 prior review cases, 839 grammar cases, 54 contextual controls and 367 frozen consumer cases.
The same-note calculation, qualifier deletion, exchanged labels, independent fused finding and real shared endpoint passed.
The printer and sentence scanner share one dollar layout result for formula spans and authored whitespace holds.
The TeX closer handles an exterior superscript separately from a property identifier.
Keep the signed installed, corpus, comparative, resource and ordinary review gates before the reserved challenge or final Security review.
