# First-party Markdown Quality runtime

## Replan for sentence verification and handoff

**DEC-14, implementation reassessment of 13 December 2026.**
Keep DEC-13, the seven completed slices, the R3 route and the signed review schedule.
This is a scoped change to how the remaining sentence findings are evaluated.
The implementation goal remains an offline package with no production npm dependencies.

### Why the review kept growing

The first 15 native reviews from `3705858` through `1ce0245` returned 62 findings.
The last ten rounds all examined interactions among quotations, apostrophes, Markdown and citations.
From the first policy commit to that last reviewed revision, seven files gained 1,501 lines and lost 130.
The sentence tests alone gained 953 lines.
The tests and implementation changed together, so a passing focused suite on a single revision cannot settle whether the next proposed punctuation rule is useful.

Two probes reproduced failures to converge after a soft line joined.
One showed repeated scans across relative paths, with about four times the work when the number of paths doubled.
Five exposed disagreements between the authored and protected views of a document.
Six showed that a decision about one word could prevent useful edits elsewhere.
The other 48 concerned new sentence boundary examples.
Some exposed an actual violation of the guide.
None of these verdicts demonstrated a changed frozen corpus result, damage to a protected literal or a changed Markdown structure.
These are observations about the reviewed examples, not proof about arbitrary input.

The recurring error in the process was treating a new difference from the preceding commit as a new compatibility obligation.
Local exceptions for one apostrophe then changed how the next apostrophe was interpreted.
A marker used to protect literal text could also be mistaken for the original word.
Keep the fixes that separate authored text, editable gaps and parsed inline roles.
A wholesale rollback would lose verified fixes for convergence and repeated scanning.
Reproducing every undocumented legacy choice has no finite acceptance test.

### Remaining work and stopping rule

SLICE-007 continues to cover REQ-01 through REQ-08.
For REQ-04 and REQ-05, apply the following order to the current signed candidate.

1. Preserve the authoritative evidence.
   Hold the two published 4.0.1 comparisons, release examples, source mapping, positions, outputs and refusal expectations fixed.
   Confirm the production dependency closure and installed package independently of sentence policy.
2. Check safety and stability.
   A change to meaning, an altered literal, an unsafe or partial write, an unstable second pass, a broken resource limit or a demonstrated growth regression requires repair.
   Use actual public calls as well as direct sentence observations.
   Compare the protected and authored views and identify the first decision at which they disagree.
3. Check the documented v5 rules.
   A reproducible contradiction of an existing rule warrants a focused repair with an adjacent counterexample.
   In particular, keep a linked contraction attached, distinguish an initial followed by letters from one followed by an annotation, and keep enclosing punctuation with the correct quotation.
   Check the interaction through plain text and inline formatting.
4. Record the disposition of every review finding.
   A different soft wrap on an unlisted punctuation combination alone does not establish a defect.
   Identify the controlling rule, actual outcome and effect on the preceding checks.
   Retain a nonblocking example with its reason in the evidence record.
   Do not add a new public rule or a new golden output solely to match a parent revision.
5. Freeze the repair and its tests before the expensive checks.
   Verify the exact signed archive, affected selection, installed sentence suite, compatibility pins and all paired workloads.
   For every signed repair, run the prescribed native review and verify the exact diff read and substantive verdict.
   Reuse evidence only where the relevant inputs and scope are unchanged.
   If a material defect remains, repair its cause and review the new checkpoint.
   If the same issue recurs without new evidence or a different causal explanation, stop repeating that approach and record the unresolved obligation.
6. End ordinary implementation when the signed candidate passes the applicable checks and each finding is fixed or rejected with evidence.
   A policy dispute that changes the accepted contract belongs to the maintainer.
   Separate outstanding specialist, workflow and release obligations from the local product result.
   Keep the signed history and original review transcripts.

Retain the original logs and their digests before releasing their temporary directories.
After each run, check remaining consumers, process completion and recovery holds.
Use HISEW to retire spent task-owned scratch.
Keep the installed reference, frozen corpora and verified toolchain only while they are needed.
Preserve unresolved operations by their original identifiers.
Leave the Recycle Bin alone.
No hosted workflow, outside review, publication or push is authorized.

## Controlling amendment for sentence compatibility

**DEC-13, maintainer decision of 13 December 2026.**
Version 5 owns a documented [sentence layout policy](../consumer-guide.md#sentence-layout).
Preserve the deployed behavior on the two frozen corpora and the release fixtures.
Preserve authored meaning on every input, hold unsafe edits, fix instability and keep the independent convergence, resource and write safeguards.
Outside the frozen cases, accept documented punctuation differences from 4.0.1.
This controls the scope of DEC-06, DEC-11, DEC-12, REQ-04, REQ-05 and the sentence checks in SLICE-006 and SLICE-007.
It leaves the selection, comparison, severity and release evidence contracts unchanged.

The original formatter sometimes holds edits across a document because a shortcut image label contains punctuation.
It can also choose a sentence break from a filename, fragment, optional title or the capitalization of a word after an empty link.
Reproducing those decisions made unrelated edits depend on metadata.
Treat images and links with no textual label as opaque inline boundaries.
Their descriptions, destinations and titles supply neither a sentence start nor a word to an earlier symbol.
Changing only those fields must not change sentence placement elsewhere.
Keep alternative text, destination and reference checks independent.

Use the parsed inline structure of shortcut references.
Read ordinary prose and code spans according to their Markdown roles.
Do not let encoded punctuation in a footnote identifier create an attached sentence stop.
Preserve authored rows for diagnostics and use only editable soft continuations when planning layout.
Document the treatment of escapes and symbols, including dot-prefixed file names.
The [migration guide](../migration-guide.md#version-5-sentence-layout) describes the consumer impact.

Keep the original signed characterization tests as historical evidence.
Change only the outside-fixture expectations superseded by this decision and add independent tests that vary image labels, destination spellings, titles, markup and line endings.
Compare the check results, format previews and normalization previews for all 130 selected documents against published 4.0.1.
Run the installed release examples, fault probes, repeat-write checks and all 12 local workload pairs.
Do not change an oracle or the diagnostic mapping to admit a mismatch.
Outside that evidence, assess a reported difference against the documented policy, stability, meaning, write safety and resource limits.
A difference in an undocumented punctuation heuristic alone does not require restoring it.

## Sentence preservation decisions from implementation

**DEC-12, implementation evidence of 13 December 2026.**
Preserve the deployed behavior under DEC-11 and make the edit criteria in REQ-04 and REQ-05 explicit for the first-party formatter.
Use original public SDK results for regression cases, including all 130 selected corpus documents and the paired release fixtures.
Check the source diagnostics separately from the formatted bytes.
An observed diagnostic alone does not grant permission to rewrite a span.

The published package can propose replacing a nonbreaking space with an ordinary line break and then fail its meaning check.
It can also propose moving an HTML block opener or comment to a fresh line, where the Markdown parser gives it different scope.
Do not reproduce those failed edits.
Keep nonbreaking separators as authored and check both sides of an editable gap before splitting it.
Preserve the distinction between an inline element, a block opener and a placeholder used during formatting.
Keep a footnote continuation at its structural indentation even when its label contains a greater-than sign.
Additional whitespace in a label must never become a quote prefix.

For sentence detection, distinguish the text visible to a reader from tag names, attributes and link destinations.
Keep the authored location of a shortcut reference, a footnote and a bare autolink.
Test the difference between a symbol attached to a word, a symbol with following prose and a standalone decoration.
Use the parser's own definition rules at a proposed line boundary.
Verify that each accepted candidate is stable on a second pass and still passes the independent preservation check.
If that check fails, keep the existing refusal and do not write.
These decisions apply to the tests for SLICE-006 and SLICE-007 and do not waive the corpus or release gates.

## Controlling amendment for the distributed formatter

**DEC-11, implementation evidence of 13 December 2026.**
The local 4.0.1 branch and the published package have different formatter patches.
Keep the signed local baseline and the original corpus observations.
For v5 formatting, preserve the behavior already shipped to consumers, including the [4.0.1 wrapped paragraph repair](https://github.com/Hadden-Industries/markdown-quality/blob/bc1039fc0bba3de115980c62551dd8ae9cb04a33/docs/support-and-release.md#wrapped-paragraph-formatting).
This resolves the difference in DEC-06 and the behavioral checks in SLICE-006 and SLICE-007.
No release or baseline history is being rewritten.

The original checkout used a module with SHA-256 `336241cb53be79a6ba4b7ee5a7b496ecb07fac63e6178ab809191bb5c7e27717`.
The npm archive verified against its registry SHA-512 integrity identifies source `bc1039fc0bba3de115980c62551dd8ae9cb04a33` and module `9281d86b8661bb409e8da429c674933ce2a4aba98733e51112f49c7f5728a6fc`.
Both report Snapper 0.11.9.
The published version treats slashes in Markdown as ordinary path or prose characters.
For example, `orange/white` before a relative link must not prevent a sentence break.

Use the [original reviewed additions](https://github.com/Hadden-Industries/markdown-quality/blob/bc1039fc0bba3de115980c62551dd8ae9cb04a33/test/fixtures/performance-oracles.json) as an independent check.
The archived reports retain all 5,829 OwlAPI and 3,625 WebVOWL findings in order.
The published package adds 16 layout and 148 fused findings on OwlAPI and 19 layout findings on WebVOWL.
The resulting totals must be 5,993 and 3,644 on the same 63 and 67 selected documents.
Verify the exact ordered additions, including their indices, paths, positions, severities and messages, against the independently published SHA-256 values.
Map `sentence` and `markdown` back to the original source names only for this check.
Retain raw results unchanged and include the reviewed digest on each applicable corpus receipt.
Do not accept a missing finding, a reordered finding, an unrelated new finding or a v4 performance waiver for v5.

The execution and package changes require a coherent local 5.0.0 identity before a trusted packed consumer can run.
SLICE-006 therefore includes the minimum version, archive and schema projections needed to execute those tests.
SLICE-007 completes workflow, proof, release and history routing.
No registry version reservation, publication, tag or hosted action follows from the local package version.

## Controlling amendment for report comparison

**DEC-10, maintainer decision of 13 December 2026.**
Restrict `compareCheckReports` to exact published Markdown Quality result schemas.
This replaces the open-ended caller-schema requirement of DEC-05 and SLICE-003 and supersedes its custom validation and identifier-resolution work.
Keep the two schema arguments as evidence of the original report contracts.
Require an exact JSON value match with the schema published for each reported package name and version.
An object's member order and JSON whitespace carry no meaning.
Array order, keywords, annotations and values do.
Only validate against package-owned, integrity-checked reference documents.
Never compile a caller's schema or resolve caller-controlled resource names.
Fail with `INVALID_REPORT` on an unsupported version, substituted schema or mismatched report before computing a comparison.
Keep the separate manifest, completed-check and scope requirements.

On 13 December the public npm version list contained 14 archives with six distinct exported schemas.
Read each archive without running it, verify the registry SHA-512 integrity, check the package identity and export, then fingerprint the result document.
The alpha and 1.x packages used result schema 1, version 2.0.0 used 4, the published 3.x packages used two variants of 5, and 4.0.0 and 4.0.1 used different forms of 6.
Do not infer eligibility from a Git tag, schema number, branch or development build.
Schema 2 and 3 reports can remain historical test data but cannot enter the public comparison.
There is no exemption for the local unpublished candidate.
Use installed-result validation and independent paired observations for that candidate.
For each later release, update the version mapping from an independently checked original before admitting its reports.
Preserve all previous mappings.

For AC-06 and QA-05, compare two genuine schema-1 check shapes, verify both 5 and 6 variants, and reject a permissive replacement, a changed keyword, a switched patch version, a fabricated package, and an unpublished schema.
Exercise the SDK and comparison command.
Keep independent structural and error comparisons with development Ajv for the fixed document vocabulary.
Remove speculative generic URI and schema implementations and their superseded positive tests.
Original signed checkpoints preserve their history.

## Controlling amendment for file selection

**DEC-09, maintainer decision of 12 December 2026.**
Version 5 has a documented first-party glob grammar.
Reject ambiguous or unsupported patterns before any write, preserve admitted syntax and verify existing consumer configurations.
This supersedes exact reproduction of every Picomatch quirk in DEC-05, AC-02 and SLICE-002.
Keep the original signed baseline for historical comparison.
The [consumer guide](../consumer-guide.md#selection-boundaries-and-omissions) owns the accepted grammar and migration examples.

The original matcher can ignore quoted text between stars, and its behavior can differ between Windows and POSIX for the same slash path.
An unmatched brace list cannot safely define an exclusion.
Do not silently recover either case or copy provider-specific wildcard encoding.
Admit the whole policy before inspecting the requested paths, even for an empty selection.
Report `INVALID_PATTERN` for either invalid list, with the list and entry identified.
Preserve the previous limit and configuration-error precedence.
Use the same parser for admission and matching with no filesystem enumeration or write during admission.
Keep explicit literal arguments independent of the glob grammar.

Extend QA-02 with an otherwise writable document and a malformed later exclusion.
Check the real SDK, logical request and CLI and require operational failure, no writes, and unchanged on-disk bytes.
Compare admitted pattern and ancestor decisions against the pinned development oracle on frozen corpora and existing consumer inputs.
Record unsupported consumer inputs and a concrete migration without editing downstream repositories.
Correctness of the documented grammar and preservation of valid file scope govern handoff.

## Implementation contract

On 12 December 2026 the maintainer requested a detailed plan and local implementation of the dependency removal proposed for Markdown Quality.
The intended result is a single, offline, Node.js ESM package whose runtime implementation belongs to this project.
An installation must need no other npm packages, postinstall build, separately downloaded code, companion executable or embedded third-party formatter.
Preserve the checks, repairs and failure boundaries that let a consumer use the tool unattended without losing authored bytes.

This plan starts at clean commit `5e86c2197af2846e3f2f4375e85f055e3c9eebb9` on `three-oh-five`, with local package version 4.0.1.
Treat that commit as a reproducible source incumbent.
No registry state is inferred.
The delivery boundary is signed, locally reviewed implementation checkpoints on this branch.
No branch creation, worktree creation, push, publication, consumer edits, registry changes, persistent environment changes or external review is in scope.
A future release owner controls promotion and rollback.
Keep historical releases and their verification inputs recoverable.

The implementation follows HISEW planning, implementation, engineering principles, software selection, resource governance and workflow progression at sibling revision `6ecc6a72`.
The installed Windows Dev engine is 0.1.0-dev.48.
Use **R2** for the public contracts, source changes on disk, concurrent workers, resource use and dependent installations.
Use **R3** for the cumulative undertaking because the release verifier decides which executable contents, identities and past evidence a consumer can trust.
The maintainer owns baseline and release decisions.
The implementation owner integrates the slices and records exact evidence.
Independent native review covers each committed implementation diff.
The final dedicated security assessment is a distinct, outstanding obligation until a qualified reviewer actually completes it.
Do not start it during ordinary reviews or treat a successful code review as that assessment.

## Evidence and economics

The [package manifest](../../package.json), [lock](../../package-lock.json) and [notices](../../THIRD-PARTY-NOTICES.md) describe different parts of the delivery.
At the inspected revision the lock contains 409 non-root package paths, of which 252 are development-only.
The 12 direct runtime dependencies reach 157 paths, 156 distinct name and version pairs and 151 actual package names.
All corresponding installed package versions matched the source lock on this Windows checkout.
The 157 directories contain 3,133 regular files totaling 32,400,953 bytes.
This measures logical file lengths, excluding nested package trees from each parent's measurement, then counting each reachable path once.
It excludes this project's own files, installation metadata, filesystem allocation and future replacement code.
Decimal MB values describe local installed bytes.
They do not estimate network transfer or another consumer's hoisting decisions.

| Direct dependencies replaced together           | Paths left | Files left | Bytes left |
| ----------------------------------------------- | ---------: | ---------: | ---------: |
| None                                            |        157 |      3,133 | 32,400,953 |
| Only the five direct syntax packages            |        157 |      3,133 | 32,400,953 |
| Prettier                                        |        156 |      3,077 | 20,913,988 |
| ESLint and its Markdown plugin                  |         74 |      1,605 | 15,792,142 |
| Both lint packages and Prettier                 |         73 |      1,549 |  4,305,177 |
| Both lint packages, Prettier and Ajv            |         68 |      1,009 |  2,991,871 |
| Both lint packages and the five syntax packages |         10 |        689 | 13,600,220 |
| All twelve                                      |          0 |          0 |          0 |

The two lint roots reach 149 paths together.
Their removal frees 83 because 64 parser paths, the slugger and a shared validation dependency still have other callers.
The Markdown plugin also brings in the math extension and KaTeX even though our lint policy leaves math disabled.
Replacing both lint roots and Prettier removes 28,095,776 bytes, about 86.7% of the current dependency footprint.
The five syntax packages together account for 2,191,922 bytes across 64 paths once linting is independent.
The full calculation groups each locked path by every direct dependency that reaches it and removes the path only when the last such dependency disappears.
The investigation compared the totals for all 128 combinations of seven groups.
Repeat the calculation against the staged package, production-only lock and clean installation at handoff.
These are displacement estimates, with no speedup claim.

The bundled Snapper 0.11.9 module contributes another 1,736,483 bytes, its bindings 14,458 and its two notice files 59,372.
The [original migration](2026-12-03-snapper-wasm-migration-implementation-plan.md) retired the need for installed platform companions.
Bundling the remaining packages would retain the external implementations and their provenance, update and testing obligations.
Keep the useful single-archive design and replace the providers.

## Decisions and software selection

These decisions resolve the engineering choices for this implementation.
The supported operations, source preservation, meaningful diagnostics and checked distribution determine whether a replacement is adequate.
Moving an import to development dependencies while resolving it from a parent installation fails that test.

### DEC-01. Own the runtime and reuse the platform

Retain the Node floor of 22.13.0, Windows x64 and glibc Linux x64 and the project's Node 22, 24 and 26 qualification lines.
The observed local Node is 26.15.0 and the repository reference pin is 26.14.0.
Keep the declared pins for reproducible before and after comparisons and record actual versions for every run.
Check the [Node release channels](https://nodejs.org/en/about/previous-releases) when qualifying current supported patches.
Keep Node filesystem, worker, crypto, URL, text decoding, Unicode normalization and existing Git inventory operations.
Retain the Python standard-library observer for qualification.
Keep code formatting, static checks, generators and independent comparison libraries in development tooling where required.
Exclude dev-only providers and examples from the published runtime and inspect resolved imports, dynamic loads, emitted code and assets.
No vendoring, generated copies of library source, hidden host fallback, npm peers, opt-in downloads, runtime monkey patches or compatibility aliases are approved.

The [original selection](software-selection.md) and [opinionated policy](2026-11-02-zero-config-opinionated-policy-implementation-plan.md) explain the incumbent's choices.
This undertaking changes their runtime sourcing decisions while retaining their product constraints.
Inspect the actual calls and sibling consumers before adding an implementation.
The local comparisons used JSON Quality at `a060fdc4` and OwlAPI at `05c66702`.
Their product exports do not include a general Markdown parser, HTML fragment reader or general schema engine.
Use their test and integration patterns without adding a runtime dependency on either project.

### DEC-02. Own lint decisions over the existing document model

[Analysis](../../src/analysis.js) currently parses for local checks and independently calls ESLint for linting.
[Configuration](../../src/configuration.js) admits the installed plugin's full rule set.
[The preset](../../src/preset.js) sets 19 of those rules, including two disabled ones.
The installed plugin also admits `markdown/fenced-code-meta` and `markdown/no-duplicate-headings`.
Preserve all 21 selectable IDs, their option semantics, locations, severity overrides and stable messages.
Keep the eleven existing quality rules separate.
Never let document directives change the selected rules.

ESLint 10.16.0 and @eslint/markdown 9.0.0 are the incumbent comparison pair.
A custom plugin would still instantiate a second parser and require the framework and its dependency tree.
Use one package-owned rule catalogue for configuration admission, evaluation and diagnostics.
Index headings, definitions, references and source lines once per analyzed text where multiple rules need them.
Keep the worker's existing distinction between original, proposed and canonical text.
Do not emit lint diagnostics for a noncanonical check input where linting is currently deferred.
Retain the existing order relative to whitespace, links, quality and prose findings, including deferred errors.

### DEC-03. Share one position-aware syntax model

The five incumbent roots are mdast-util-from-markdown 2.1.0, mdast-util-frontmatter 2.0.1, mdast-util-gfm 3.1.0, micromark-extension-frontmatter 2.0.0 and micromark-extension-gfm 3.0.0.
[Micromark](https://github.com/micromark/micromark) exposes source tokens and the [GFM extensions](https://github.com/micromark/micromark-extension-gfm) supply a strong comparison oracle.
[Markdown-it](https://github.com/markdown-it/markdown-it) offers extensible token rules but line ranges alone do not prove exact spelling offsets.
[The C reference](https://github.com/github/cmark-gfm/releases/tag/0.29.0.gfm.14) would introduce a native or WASM payload.
None provides a first-party tree shared across live diagnostics, byte-preserving repairs and sentence layout.
Keep the internal parse contract and migrate its callers together if a position or field changes.

Use [GFM 0.29-gfm](https://github.github.com/gfm/) for its published extensions and [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/) for common constructs with explicit adjudication of version differences against the product profile.
Support tables, tasks, single and double tilde deletion, autolinks, tag filtering, references, footnotes, nested containers, lazily continued paragraphs, escapes and hard breaks.
Preserve opaque YAML, TOML and JSON front matter in the configured first position, including the disabled setting.
Treat GitHub alerts, custom heading IDs, line anchors and the refusal of explicitly selected MDX as product policy.
Do not claim general GitHub rendering equivalence.

Recognize block structure, retain source slices and resolve definitions before dependent inline interpretation.
Preserve decoded values and raw UTF-16 offsets with one-based lines and columns, including CRLF, tabs, astral characters and entity spellings.
Keep source byte lengths and hashes in UTF-8.
The parser owns syntax and source ranges.
[Normalization](../../src/normalization.js), link rewriting, literal shielding and [semantic comparison](../../src/formatting.js) continue to own edit eligibility and preservation.
Compare source nodes, rendered facts and actual edits independently.
One parser agreeing with itself cannot establish correctness.

### DEC-04. Preserve HTML and anchor semantics

[HTML policy](../../src/html-policy.js) currently uses parse5 8.1.1 with source locations.
Each raw Markdown HTML node is an independent static fragment.
Use [HTML fragment parsing](https://html.spec.whatwg.org/multipage/parsing.html#parsing-html-fragments) and [named references](https://html.spec.whatwg.org/multipage/named-characters.html) for the subset of observations the product exposes.
Preserve comment, raw-text, template, foreign content, duplicate attribute, implicit close, character reference and malformed markup handling wherever they affect facts.
Compare locations, IDs, heading text, local hrefs, disallowed constructs, decorative images, missing alternatives and unlabeled image links.
An XML reader or tag-matching expression cannot provide HTML recovery or authored end-tag evidence.
Do not execute, fetch, sanitize or rewrite fragments.

Use a separately sourced and verified normative data table for full named-reference coverage where required.
Record source version or digest, permitted use, transformation and applicable notices before importing data.
Do not copy upstream executable decoders.
A Markdown entity requires its semicolon, while HTML context can change the decoding of the same spelling.
Keep explicit IDs case-sensitive and distinct from generated slugs.
Reproduce github-slugger 2.0.0 punctuation, Unicode and source-order collision behavior for both HTML and Markdown headings, including suffixes already used by authored headings.
Retain exact duplicate ambiguity, custom IDs, the special top target and line references.
Test downstream fragment resolution and dependent rewrites, including refusals.

### DEC-05. Preserve selection and schema admission

The JSON Quality repository selector offers a first-party ancestor traversal pattern but a narrower grammar and different dotfile behavior.
[Node path matching at the floor](https://nodejs.org/download/release/v22.13.0/docs/api/path.html#pathmatchesglobpath-pattern) does not expose the full configured Picomatch options.
Keep [document selection](../../src/documents.js) as the sole scope decision for full, explicit and logical operations and target classification.
Implement the DEC-09 grammar with case-sensitive matching, hidden names, globstars, braces, bracket classes and negation, supported extglobs and ancestor order.
Retain the specific-extension test including literal file names and the internal suffix probe.
The incumbent is the npm alias @ryotsu/picomatch 4.0.7.
Reject ambiguous repeated groups instead of silently treating them as literals.
Absolute paths, backslashes, parent traversal and NUL in user patterns must still fail before matching.

Use [Draft 7](https://json-schema.org/draft-07) and actual exported schema documents as the authority for structural admission.
JSON Quality's build-time standalone validator pattern separates compilation and execution.
[Ajv standalone output](https://ajv.js.org/standalone.html#requirement-at-runtime) may retain helper imports.
Keep Ajv 8.20.0 as an independent development oracle.
Use first-party validation of the supported schema vocabulary with build-time inventory and coverage checks.
A first-party compiler or interpreter is acceptable when it preserves the same outcomes and error detail without runtime code generation from input.
Keep the configuration, profile, result, input-manifest and identity checks distinct from domain validation.
Do not silently remove, coerce or default rejected values before the owning validator sees them.

[Report comparison](../../src/report-comparison.js) accepts two caller-supplied schemas.
Use DEC-10 to bind each supplied document to its published schema, then enforce report semantics, matching scopes, manifest uniqueness and input hashes.
Support the published schema snapshots under DEC-10 and their local references and combinators.
Never substitute the installed schema, ignore a constraint or fetch references.
The maintainer explicitly retired custom schemas and unpublished variants.

### DEC-06. Separate layout from sentence ownership

Prettier 3.10.2 supplies general layout while Snapper supplies sentence placement and independent diagnostics.
The project already owns [literal protection](../../src/literal-protection.js), trailing whitespace, canonical punctuation and layout policy, prose eligibility, list rechecks, semantic preservation and convergence.
A standalone Markdown-only Prettier bundle would reduce bytes but keep an independent parser and printer.
Use a source-aware printer for the existing fixed policy, preserving markers, table alignment, fences, list indentation, hard breaks, end-of-line selection, tab widths and opaque content as applicable.
Keep embedded formatting disabled.

Use the same Markdown prose ranges for checking and formatting.
[ECMA-402 boundaries](https://tc39.es/ecma402/#sec-findboundary) can vary by implementation.
Treat ICU sentence segmentation as a candidate only if it passes the supported runtime matrix.
Otherwise use explicit package rules over those ranges.
Preserve abbreviations, decimals, initials, quotes, links, non-Latin punctuation, independent list items, blank lines and container prefixes.
Retain unlimited sentence width, disabled clause splitting and the distinction between fused, wrapped and advisory long lines.
Formatting must retain decoded prose, preserve literals, converge on a second pass and undergo an independent prose check.
Normalization must change eligible prose only and leave every other source byte alone except approved dependent link edits.

### DEC-07. Make the migration explicit

Target the next major line, 5.0.0, for the first-party distribution.
Keep configuration schema 4 and `authored-gfm@2` while accepted inputs, severities and authored policy remain unchanged.
Keep the current export paths, CLI commands, exit codes, strictness, logical-buffer behavior and guarded write contract.
Use result schema 7 and execution schema 4 for the changed identities.
Keep comparison schema 3 while its representation remains valid.
Build the schemas from [their sources](../../scripts/schema-sources) with [the generator](../../scripts/generate-schemas.js).
Keep exact installed identity checks across realms.
Use explicit first-party component names and versions, a deterministic digest of the governed engine inputs, and the actual runtime Node, ICU and Unicode identities.
Do not report versions of programs no longer run.
Replace provider-specific policy and diagnostic source labels with accurate roles in the new contract.
Keep rule IDs stable.
Report and document changes of source as real changes in historical comparisons.
Preserve v1 to v3 historical batch admission, v4 to v6 effect semantics and the frozen v6 WASM evidence schema without loading the old engine.
Consumers must regenerate trusted producer profiles against the exact new archive.
Reject stale profiles, never relabel an old receipt.

### DEC-08. Keep release history verifiable

Separate the archive membership decision from the runtime capability in [release coordinates](../../scripts/release-coordinates.js).
Older native archives retain their companion requirements.
Version 4 retains its exact WASM payload and notices.
Version 5 requires a single first-party core.
Derive package staging, release payloads, verification, installation, notices, SBOM, qualification and recovery from that contract.
Retain archival readers and test fixtures outside the recipient.
Retire live WASM producer inputs, acquisition, Rust evidence and native transport obligations only once no live caller remains.
Keep original historical bytes and licences in their original evidence domains.
The verifier must reject both a missing required historical member and an unexpected current member.
Never weaken archive validation by treating a missing file as a version selector.

### Decisions after the draft walkthrough

The public profile and release readers make a single final schema switch preferable to issuing two incompatible shapes under schema 7.
This resolves the draft sequencing in SLICE-004 and SLICE-006.
Freeze v6 comparison evidence before changing the first live identity.
Use one explicit v7 contract for components with their actual roles and identities from SLICE-004 onwards.
Allow the accurately identified intermediate providers for development checkpoints only.
The installed validator must compare to the local build's exact identities, and the final recipient validator must accept only the complete first-party producer.
Keep intermediate packages out of the release path.

The scope includes the runtime implementation, not ownership of normative character data or the platform.
Prefer independently authored test cases and existing admitted fixtures.
Record any new data source separately with its digest, applicable [terms](https://whatwg.org/ipr-policy) and attribution before use.
Do not treat the licence of a parser as permission to redistribute its specification fixtures.
No new third-party library adoption or change of the project's licence is planned.
The deployed version identities in this record identify the incumbent, not a recommendation to adopt a superseded release.
No independent rights clearance is inferred.

Use the direct native review procedure requested by the maintainer, with a plan-only checkpoint followed by a signed commit per implementation slice.
Track literal scope from the helper's actual change units and the affected test inventory at each checkpoint.
Do not guess a future complete path list for a frozen engine arrangement.
The implementation baseline is the plan-only commit, with the original 4.0.1 commit retained for behavioral comparisons.
The first rollout test is an isolated packed consumer on each declared platform and installation layout.
An automated downstream migration, historical evidence rewrite or fallback to an ancestor installation is outside this undertaking.

## Requirements and proof

| ID             | Required behavior and acceptance                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| REQ-01 / AC-01 | A production-only installation has one project, no runtime dependency edges and zero embedded external implementations. Both bins and the SDK operate offline with scripts disabled and no parent dependency resolution. |
| REQ-02 / AC-02 | Supported policies retain file scope, matched pattern, ancestor, case and Git reconciliation. Unsupported patterns fail before any write under DEC-09.                                                                   |
| REQ-03 / AC-03 | All 21 selectable Markdown rules and existing quality rules retain applicable severity, rule, position, order and message. Disabled rules stay silent. A bad rule is refused.                                            |
| REQ-04 / AC-04 | Parsing supplies the decoded semantics and authored locations used by formatting, links, HTML, accessibility and NFC. Previously protected source remains protected.                                                     |
| REQ-05 / AC-05 | Successful format and normalize operations yield the expected exact candidate bytes and converge. Ambiguous changes, invalid input and failed preservation cause no unauthorized write.                                  |
| REQ-06 / AC-06 | The CLI and SDK admit equivalent configurations and requests. Reports validate across realms, preserve archived comparison semantics and bind live work to the real installed implementation.                            |
| REQ-07 / AC-07 | Existing wall-time, byte, path, diagnostic and memory policies remain meaningful under concurrency. Expired and over-budget work cannot produce a clean result or publish a partial candidate.                           |
| REQ-08 / AC-08 | Historical archive admission and fresh v5 release proof are separate, reproducible and verifiable on both supported platforms. Incorrect identities and stale results fail before promotion.                             |

### Quality scenarios

- **QA-01.**
  With only the production package installed, run version discovery, inspect, check, format preview, normalize, logical requests, result validation, comparison and a local Git qualification fixture.
  A missing dependency or undeclared import must be observable even when the producer has a populated dependency tree.
- **QA-02.**
  In a repository with hidden documents, excluded ancestors, extensionless files and case variants, compare full, explicit, logical and Git selections.
  An excluded malformed document must remain unread and unchanged.
  An explicit MDX input must fail.
- **QA-03.**
  Put a missing reference, a skipped heading level and an image without alt text beside a fenced example containing the same strings.
  Check exact line and column, overrides, disabled rules and strict versus ordinary exit behavior.
- **QA-04.**
  Combine CRLF, decomposed accents, astral text, character references, multiline code spans, quoted lists, front matter and raw HTML.
  Assert exact candidate bytes, preserved opaque regions, rendered labels, fragment collision order and second-pass identity.
  Refuse an ambiguous incoming link before the first write.
- **QA-05.**
  Pair original reports with matching schemas and manifests, then change one schema assertion, digest, engine field, input path, write claim or realm.
  Require the precise admission or refusal and verify no comparison writes.
- **QA-06.**
  Exercise many references to one target, deep containers, repeated delimiters, broad tables, large literal lines and many diagnostics.
  Check bounded worker termination, error ordering, exact limit boundaries, cancellation and repeated work through the public operation.
- **QA-07.**
  Check one historical native archive, one WASM archive and the new package.
  Change an expected member, source digest, policy, notice or installed identity.
  The corresponding verifier must reject the mismatch without changing historical evidence.

## Implementation slices

The integration owner is the implementing agent.
Each slice below is a local checkpoint with focused proof.
Only the complete, qualified set is a release candidate.
Use the named literal paths as the affected starting inventory, reconcile real changes at every checkpoint and use the repository's `node:source-tests` matrix for the named cases.
Test files introduced below are proposed until committed.
Focused commands use `node --test` with the listed files as separate arguments.
When a current check is in the native matrix select its exact job.
Run unrepresented probes through allocated Work.
Do not count mere command discovery as a passed check.

### SLICE-001. Freeze observable consumer behavior

**REQ-02 to REQ-07, AC-02 to AC-07, QA-02 to QA-06, DEC-02 to DEC-06.**
Use characterization before replacing any provider.
Exercise the real SDK in `test/runtime-parity.test.js` with independently specified inputs, outputs, diagnostics and refusals.
Cover formatting and normalization separately, hidden scope, literal safety, heading collisions, reference semantics and opaque front matter.
Keep independent historical schemas and real product-policy checks.
Add deliberately changed expectations or a controlled replay to demonstrate that lost positions, changed bytes and silently skipped checks are detected.
Check the parser and lint plugin views on representative source, including disabled front matter, without treating agreement alone as an oracle.
Run the new file and `test/formatting.test.js`, `test/normalization.test.js`, `test/central-selection.test.js` and `test/report-comparison.test.js` as applicable.
A baseline discrepancy triggers investigation before the affected replacement.
The fixture is development-only and can be reverted independently.

The [frozen corpus](https://github.com/Hadden-Industries/markdown-quality/blob/413ee5bb9b4a29398f02decbad6eed2753064272/test/fixtures/performance-oracles.json) covers 63 OwlAPI documents at `073beefb7805130bc0452472d1a9c801471fbaf1` and 67 WebVOWL documents at `b0fe00404eedf12a59084871863500869474bd3a`.
[Retained reports](https://github.com/Hadden-Industries/markdown-quality/blob/413ee5bb9b4a29398f02decbad6eed2753064272/test/fixtures/performance-incumbents/README.md) represent an older policy and independently bind 5,829 and 3,625 findings.
Preserve the original manifests and hashes.
Use [the corpus verifier](../../scripts/performance_corpus.py) to check complete inventories.
Capture the 4.0.1 results separately before changing providers when comparing changed policy or formatter bytes.
Extend the observation method of [the paired driver](https://github.com/Hadden-Industries/markdown-quality/blob/413ee5bb9b4a29398f02decbad6eed2753064272/scripts/paired-parity-driver.mjs) without reinterpreting its historical native and WASM results.
If exact originals are unavailable, continue fixture-based work and leave the corresponding corpus claim open.

### SLICE-002. Select documents and allocate anchors without external helpers

**After SLICE-001. REQ-02, REQ-04, REQ-05, AC-02, AC-04, AC-05, QA-02, QA-04, DEC-04, DEC-05.**
Replace the live calls in `src/documents.js` and `src/anchors.js`.
Preserve `src/configuration.js` admission and `src/local-links.js` and `src/normalize-batch.js` consumers.
Keep the two independent algorithms separately owned.
Prove the glob grammar and Unicode collision behavior against the pinned libraries in development plus hand-derived expectations.
Use `test/central-selection.test.js`, `test/markdown-extensions.test.js`, `test/anchors.test.js`, `test/local-links.test.js` and `test/normalize-command.test.js`.
Include a path whose inclusion changes with a dot prefix, a bracket literal and an authored heading that occupies a duplicate suffix.
Move direct dependencies to development as their last product imports disappear.
The plugin may still pull in the slugger transitively.
Check `package.json`, `package-lock.json`, the affected-test inventory and dependency assertions together.
An unexpected change to selected scope blocks cutover of the responsible helper.

### SLICE-003. Validate live inputs and archived reports independently

**After SLICE-001. REQ-06, REQ-07, AC-06, AC-07, QA-05, QA-06, DEC-05, DEC-07.**
Trace `src/configuration.js`, `src/execution-profile.js`, `src/result-validation.js` and `src/report-comparison.js` from unmodified input through domain refusal.
Use the actual emitted Draft 7 schemas.
Exercise type distinctions, Unicode length, equality, numeric bounds, arrays, extra properties, local references and combined conditions.
Reject an unknown configuration key, a stale producer and a caller-supplied schema that excludes an otherwise valid incumbent.
Run `test/contracts.test.js`, `test/execution.test.js`, `test/result-validation.test.js`, `test/report-comparison.test.js`, `test/generated-contracts.test.js` and changed-path tests.
Cover valid and invalid independently constructed cases with development Ajv.
Retain the existing cross-realm value checks.
Reject mismatches before retiring runtime Ajv.

### SLICE-004. Run the Markdown rule catalogue directly

**After SLICE-001 and SLICE-003. REQ-03, REQ-06, REQ-07, AC-03, AC-06, AC-07, QA-03, QA-05, DEC-02, DEC-07.**
Replace framework setup and dispatch in `src/analysis.js`, `src/operation.js`, `src/document-worker.js`, `src/configuration.js` and `src/preset.js`.
Keep independent comparisons against the frozen plugin with the same rule options.
For each rule require a positive and a clean case and verify off, info, warning and error handling through the public path.
Retain configuration checking for an empty selection.
Test a parse failure separately from a rule finding.
Use `test/quality.test.js`, `test/opinionated-defaults.test.js`, `test/disabled-quality-rules.test.js`, `test/document-analysis.test.js`, `test/zero-config.test.js` and the parity cases.
Move ESLint and the plugin to developer tooling only once their metadata imports have also gone.
Introduce the new live identity and schema in the same checkpoint where the first provider-specific reported identity disappears.
Include `src/tool-versions.js`, `src/result-construction.js`, `scripts/schema-sources/result.json`, generated results, the validator and the comparison reader.
Intermediate identities must accurately describe any retained incumbent components.
Keep intermediary builds private.

### SLICE-005. Parse and interpret authored Markdown and HTML

**After SLICE-002 and SLICE-004. REQ-03 to REQ-05, REQ-07, AC-03 to AC-05, AC-07, QA-03, QA-04, QA-06, DEC-03, DEC-04.**
Keep `src/analysis.js` and `src/html-policy.js` as entry points and exercise `src/document-memo.js`, `src/prose-runs.js`, `src/normalization.js`, `src/literal-layout.js`, `src/quality-diagnostics.js` and `src/link-graph.js`.
Compare new and incumbent parse facts outside production, starting with the smallest container, delimiter and reference cases that discriminate the design.
Add GFM extensions, front matter and fragment recovery before switching the real consumer.
Use `test/html-accessibility.test.js`, `test/nfc-policy.test.js`, `test/markdown-extensions.test.js`, `test/lists.test.js`, `test/literal-protection.test.js`, `test/local-links.test.js`, `test/document-memo.test.js` and parity tests.
Require exact ranges and equivalent semantic outcomes through normalization and link updating.
Switch only with an explained disposition for every mismatch.
Keep the six retired parser dependencies development-only for differential tests.
If conformance work exposes an unsupported construct, retain the previous checkpoint and repair the reader before accepting dependent printing.

### SLICE-006. Format layout and sentences with the same parsed source

**After SLICE-005. REQ-04 to REQ-07, AC-04 to AC-07, QA-04 to QA-06, DEC-03, DEC-06, DEC-07.**
Replace Prettier in `src/literal-layout.js` and the live Snapper engine in `src/document-worker.js`, `src/operation.js`, `src/sentence-checks.js` and `src/prose-diagnostics.js`.
Retain independent convergence and meaning checks in `src/formatting.js`.
Migrate active tool identity, caches and phase accounting together.
Keep the parent watchdog able to terminate unresponsive work.
Apply actual byte limits before transferring or retaining oversized results.
Validate all public consumers of the new engine, including `src/qualification.js`, `src/qualification-runner.js`, `src/qualification-evidence.js`, `assets/qualification/observe.py` and `scripts/schema-sources/execution.json`.
Run `test/formatting.test.js`, `test/literal-layout.test.js`, `test/whitespace.test.js`, `test/sentence-checks.test.js`, `test/normalization.test.js`, `test/document-analysis-pool.test.js`, `test/resource-limits.test.js`, `test/execution.test.js` and `test/qualification.test.js`.
Compare actual bytes at the CLI, SDK and disk boundaries.
Do not discard original WASM evidence during retirement.

### SLICE-007. Deliver and qualify the first-party archive

**After all earlier slices. REQ-01 to REQ-08, AC-01 to AC-08, QA-01 to QA-07, DEC-01, DEC-07, DEC-08.**
Update `package.json`, `package-lock.json`, `scripts/core-package-stage.js`, `scripts/pack.js`, `scripts/verify-staged-tarball.js`, `scripts/release-coordinates.js`, `scripts/release-assets.js`, `scripts/distribution-sbom.js`, `scripts/qualify-minimal-consumer.js`, `scripts/ci-consumer.js`, `scripts/verify.js` and the corresponding workflow, archive, cache and proof readers.
Review the installed package without source-tree resolution.
Require empty production dependencies, optional dependencies, peers, bundles and nested package directories.
Use a clean production-only lock and installed inventory as independent evidence.
Check both bins, exports, help, logical editing, clean and failing requests, trusted qualification and exact current identity.
Verify the old native and WASM historical paths with positive and negative fixtures.
Correct current notices, release templates, consumer migration instructions and generated documentation through their producers.
Leave prior version history factual.
Treat any version allocation and actual publication as separate release decisions.

Run `test/packaging.test.js`, `test/package-exports.test.js`, `test/packed-qualification.test.js`, `test/distribution-sbom.test.js`, `test/release-controls.test.js`, `test/release-history.test.js`, the full source matrix and final verification.
Measure packed bytes, unpacked bytes, installed files, production graph, cold CLI, warm SDK, throughput and peak memory against the same inputs and environment.
Retain the existing correctness and major-release performance obligations in [performance qualification](../performance-qualification.md).
The product owner can reject a small installation that is slower, less accurate or harder to operate.
Keep the last known qualified producer available until the new archive and restoration path are proven.

## Execution, proof and recovery

### Work and ownership

The order above is the integration order.
Independent work on matching, slug allocation, validation, syntax observations and test cases can proceed concurrently after its prerequisites.
One integrator owns shared manifests, schema projection, version, workers and release wiring.
Keep implementation and tests in the same signed slice.
Use test-first evidence for new behavior, characterization for the incumbent and preservation for equivalent provider swaps.
Exercise a real downstream caller before crediting a helper.
Use independent input and expected output, explicit negative controls and actual consumer installations.
Mock only genuine process, network or filesystem boundaries where a real failure cannot safely be induced.
Do not replace an expected result with the output of the candidate under test.

Retain the existing per-document memo with separate parse and layout budgets and disposal.
Key reuse to immutable source, syntax, policy and actual engine identity.
Reuse within the document, never across independently changing filesystem snapshots.
An edited candidate requires its own parse.
Pre-index references and line positions to prevent repeated whole-document scans.
Measure work against source length, container depth, delimiter count, references, targets, selected documents and required output size.
Account for simultaneous worker trees and transfers as well as cumulative work.
Avoid recursive unbounded host stack growth and repeated prefix copying.
Keep existing analyzer and execution limits, explicit overrides and unlimited mode.
Do not add an arbitrary new document, language or host ceiling to make a benchmark pass.

The parent owns admission, diagnostic ordering and write decisions.
Workers return data only.
Preserve complete batch validation before the first write, fresh path and file checks before each replacement, guarded root and link boundaries and accurate reporting of any completed prefix on interruption.
Do not claim atomic multi-file rollback.
After interruption compare the recorded paths and hashes with current bytes, preserve intervening user changes, and preview the remaining work again.
Keep untrusted source data local, perform no external resolution and keep private corpora out of published fixtures and logs.

### Checkpoints and acceptance

Commit the plan by itself and retain its exact digest as the baseline.
Use the installed committing-to-git workflow with literal scope, preauthorized detailed per-file messages and required signature verification.
Check each completed slice before committing.
Run the maintainer's native Codex review command from the repository root with its full signed SHA, read-only sandbox, hooks, apps and multi-agent disabled, GPT-6.3 Astra and Max effort.
Verify evidence that the reviewer read the exact diff and returned a verdict.
Exit status alone is insufficient.
Track each finding to a test, disposition or signed repair and review the exact repair.
No external reviewer may receive this source.
Do not run a dedicated security assessment before the final ordinary reviews and repairs are complete.
Keep its disposition separate from implementation, local verification and release acceptance.

Use `npm run check:affected` for repository impact, `npm run check:source` for source policy and `npm run check:full` for the integrated producer when its declared inputs exist.
Also check schema projection with `node scripts/generate-schemas.js --check` and version projection with `npm run check:version`.
These are observed entry points, not passing results.
Before expensive final checks freeze all generators and authorized formatting.
Record the actual revision, lock identity, platform, versions, fixture sources, observations and gaps in the execution record.
Distinguish unavailable hosted Windows and Linux slots from local results.
The maintainer receives local deliverables only.
Do not launch hosted workflows, push, publish or update another repository to satisfy a missing delivery gate.

### Rollout and reassessment

Compare the physical check manifests, exact file bytes, diagnostics and refusal cases on local consumer copies before any rollout.
Use the installed producer with lifecycle scripts disabled and a clean parent directory.
Reject unexplained differences in selection, edits, positions, diagnostics, status, resource behavior, archive contents or trusted source identity.
A changed public input, line-breaking policy, severity or resource default needs an explicit compatibility disposition.
Resolve private implementation choices against the observations above.
Do not silently lower conformance, omit a feature, waive proof or introduce a second runtime to work around a failed test.

On a failed cutover, withhold the candidate and continue with the last verified archive and matching lock, execution profile, schemas and evidence.
Recheck those bytes before resuming.
Never apply a new reader to relabel an old receipt or blindly restore user documents.
If the previous package cannot read a changed input, preserve it and prepare a forward correction.
Resume an interrupted implementation from the exact committed parent, current diff, native receipts and last reviewed SHA.
Reconcile stale evidence before continuing.
Retain original observations needed for follow-up and retire only task-owned scratch after its last consumer.
