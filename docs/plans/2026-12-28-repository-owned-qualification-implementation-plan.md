# Retire the OwlAPI and WebVOWL qualification corpora before Markdown Quality 5.0.0

## Decision and handoff

**Draft for the maintainer, 28 December 2026.**
Replace the two external repository checkouts and their historical result files before landing 5.0.0.
Keep one way to add a regression test, regardless of where someone noticed the problem.
A useful reduction belongs beside the existing tests for that behavior.
If those tests already detect the failure, add nothing.

The previous [v5 completion plan](2026-12-19-v5-churn-free-completion-implementation-plan.md) records the freeze of `a8b0486`.
The maintainer has reopened the scope for this change and a CLI change in the same version.
The old checks still describe those bytes.
The new candidate needs a new freeze, review and qualification before merge.
Keep the existing release gates in force until the replacement passes.
After acceptance, v5 no longer requires runs against either public repository.
This replaces the continuing 130-document replay and the wider 217-file comparison.
Do not declare those checks retired on the strength of the draft.

**Q1 resolved by the maintainer on 28 December 2026.**
Generate both timed workloads locally and deterministically.
Keep real prose in the existing repository checks and the separate 6,109-document formatter comparison.
This keeps benchmark inputs stable across documentation edits and avoids maintaining another collection of pages.
The measurements establish a new baseline for the two generated workloads.
They cannot establish performance on either former consumer or a speedup over the old runs.

**CLI boundary.**
The planned alignment with JSON Quality is a separate public contract decision.
Retire obsolete invocations, verify the agreed CLI and qualify both changes on one candidate.
It does not choose new flags, new defaults for writes, new result schemas or a new exit policy.
The CLI owner must supply the agreed command and result examples before the combined release check.
The work to identify unique coverage can proceed independently.

### Starting evidence

The inspected worktree was clean on `three-oh-five` at `413ee5bb9b4a29398f02decbad6eed2753064272`.
The package declares `5.0.0`.
The signed candidate recorded in the earlier plan is `a8b0486e28d36d0820b2ceec4215592d18029ad1`.
Recheck the actual base, diff and changed readers before implementation.
Use this document directly with the repository.
The HISEW planning, routing, quality and evidence methods used here were inspected in `software-engineering-workflow` at `ca26d2918b3c0f1fd949043f731da4206be160f0`.
No managed execution is implied.

The following sizes come from the pinned Git trees and the selected paths in the two decompressed reports.
These are data points for workload design.
They are not product limits.

| Observation                                    |                                     OwlAPI |                                    WebVOWL |
| ---------------------------------------------- | -----------------------------------------: | -----------------------------------------: |
| Public revision                                | `073beefb7805130bc0452472d1a9c801471fbaf1` | `b0fe00404eedf12a59084871863500869474bd3a` |
| Tracked files                                  |                                      4,386 |                                      2,466 |
| Markdown files selected out of all Markdown    |                                   63 of 74 |                                  67 of 143 |
| Selected bytes                                 |                                  2,526,331 |                                  1,935,556 |
| Largest selected file in bytes                 |                                  1,074,885 |                                    184,389 |
| Findings in the historical report              |                                      5,829 |                                      3,625 |
| Approved v5 findings at the inspected revision |                                      5,846 |                                      3,644 |

The 130 selected documents are external data.
The two checked-in gzip files are complete historical check results.
The [current packed checks](../performance-qualification.md#packed-and-hosted-qualification) compare every selected path and ordered diagnostic, including 17 and 19 reviewed additions, exit and outcome.
Both historical reports return exit 1 with findings.
Of the 9,454 original findings, 9,387 concern long prose lines.
That concentration tells us little about the distinct combinations of syntax, paths and effects.

Two observations make a simple deletion unsafe.

- A complete OwlAPI check [exposed repeated copying of the whole document for each protected literal](../performance-qualification.md#selected-and-deferred-work).
  One document alone accounts for 2,664 historical findings.
- On 24 December the [hosted check rejected the disappearance of eight notices](2026-12-19-v5-churn-free-completion-implementation-plan.md#the-pinned-owlapi-findings).
  The change was intentional and approved.
  A comparison of output bytes alone would have missed it.

The repository itself has 72 tracked Markdown files totalling 3,076,797 bytes at the inspected head.
The largest is 278,050 bytes.
These are tracked totals before exclusions.
The independent [real-document manifest](../../test/fixtures/real-documents/manifest.json) has 6,109 files from 17 sources, selected in the 512 to 49,152 byte range.
That comparison exercises rendering and repeated formatting on real prose.
It covers neither a million-byte file nor a whole linked repository.
It cannot prove packed memory use or exact consumer findings.

### Purpose, authority and risk

**MOT-001.**
The maintainer wants the package to qualify independently of two consumers while keeping one test methodology.
Today CI depends on two Git trees, historical severity overrides and individual diagnostic changes.
Keeping them preserves a familiar comparison but prolongs the coupling through a public contract change.

**OUT-001.**
For 5.0.0, contributors should be able to reproduce the mandatory corpus inputs from this checkout alone.
The release owner should see no required fetches or paths for either consumer.
Each distinct behavior must remain covered under the same resource ceilings.
Check workflow inputs, selected cases, fresh evidence, reuse and archive readback at cutover.
Recheck the untimed route at the first subsequent non-major qualification.
Consumers lose the claim that these exact two revisions were checked on every candidate.
They keep their own CI and can still evaluate a package voluntarily.
Measure hosted elapsed time and peak memory separately from setup.
A smaller input, runner change or simultaneous CLI change can explain a faster run.
Do not claim a speedup from unlike measurements.

**Risk class and owner.**
Route the implementation as R2.
The Markdown Quality maintainer owns the baseline, coverage trade-off and release decisions.
One integrator owns the producer, consumers and cutover.
A green partial check could admit a bad public package on both operating systems.
A stale report may be hard to detect after promotion.
Before publication the team can restore versioned inputs.
After publication package bytes are immutable.

Keep the accepted requirements and decisions with focused tests and independent verification.
Review the workflow and resource measurements and repeat the scoped security assessment on the final candidate.
Apply the existing trust-boundary and input-limit controls to generated paths, archive admission and evidence reuse.
This draft authorizes no implementation, commit, push, hosted dispatch, merge or publication.
Leave sibling projects, pilot decisions and downstream CI alone.
Preserve product rules, public SDK, dependency policy and unrelated external test collections.

## Requirements and proof

Each row names a hard condition.
The maintainer owns acceptance.
The integration reviewer checks the indicated adverse case independently of the writer.
Use existing test output, qualification reports, job summaries and authenticated archive records.
No new service or production telemetry is needed.

| Requirement and decision                                      | Acceptance criterion                                                                                                                             | Quality scenario and verification                                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REQ-001. One test methodology, DEC-001                        | AC-001. Every distinct obligation has an existing or ordinary new test, with no case selected by donor name.                                     | QA-001. During migration, lose one diagnostic while keeping formatted bytes. The owning assertion fails. An equivalent second origin adds no duplicate case.               |
| REQ-002. Local, reproducible inputs, DEC-002                  | AC-002. Both hosts reconstruct the same complete manifests, policies and expected results without donor data.                                    | QA-002. On a clean runner, change one excluded file, target or policy byte, or insert a linked directory. Admission fails before credit. An unchanged rebuild passes.      |
| REQ-003. Meaningful packed work, DEC-002 and DEC-003          | AC-003. Both locally generated workloads meet all correctness and resource gates for the installed candidate.                                    | QA-003. On each reference host, reject a shortened selection, a lost or reordered finding, one over-budget sample, timeout or live descendant. A valid six-run set passes. |
| REQ-004. Trust across release boundaries, DEC-003 and DEC-004 | AC-004. Fresh qualification, CI acceptance, reuse and archive readback agree on the same inputs, candidate and evidence.                         | QA-004. Swap lanes or give v5 a valid older report. Refuse it at the first receiving boundary. The original historical reader still admits its own unchanged proof.        |
| REQ-005. Preserve JSON verification, DEC-005                  | AC-005. All expected package members reach JSON Quality with their original identities. No performance report is needed for routine JSON checks. | QA-005. A clean source check can have no packed members. After packing, a missing member, altered digest, incomplete stream or absent required output fails.               |
| REQ-006. Qualify the combined release, DEC-006                | AC-006. The agreed CLI and installed SDK pass on the same final archive. Documentation, tests, proof and recovery refer to that version.         | QA-006. A command with the right exit but wrong scope or an extra write fails in the installed consumer. A correct run passes in both layouts.                             |

Prevent silent loss, unexpected writes and false acceptance first.
Reproducibility and the existing resource ceilings remain mandatory.
Fewer downloads and less maintenance are benefits.
They never compensate for a failed condition.

## Design decisions

### DEC-001. A case belongs to the behavior it protects

The project already has a common discipline across several kinds of tests.
The [contribution rules](../../CONTRIBUTING.md#changes-and-verification) require independent expected results, real consumers and explicit failures.
The [formatter design](2026-12-17-formatter-oracle-implementation-plan.md#dec-03--one-owner-per-rule) separates approved expectations from observations.
The [test inventory](../../scripts/verification-suites.js) selects the suites.
Use those owners.
Do not force a filesystem failure through a sentence fixture or create a single new universal fixture format.

For each candidate gap, identify the operation, configuration, input bytes, path context and observable outcome.
Compare those obligations against the tests, including their assertions.
Exact duplicates can share execution only in the same context.
Different text with the same distinguishing observation rarely justifies another case.
The same bytes under a different exclusion, link target, line ending or write mode can warrant a separate assertion.

1. State a plausible faulty behavior and the rule that distinguishes it from allowed behavior.
   Check the smallest existing example and an opposite control.
   An absent string or a new donor path proves no gap.
2. If the suite already rejects that fault, cite the test in the migration evidence and stop.
   If a fixture exercises it without asserting the outcome, add the missing assertion there.
3. Otherwise reduce the observation to the smallest independent example.
   Prefer freshly authored, neutral prose and paths.
   Keep the interacting context that triggers the fault and a neighboring input that must still work.
   Derive the answer from the guide, Markdown semantics, independently marked boundaries or explicit filesystem policy.
   A candidate result, historical count or a comparison win alone cannot decide correctness.
4. Demonstrate sensitivity with an earlier failing implementation if available.
   Otherwise use an isolated adverse observation or controlled fault.
   Prove the valid control passes.
   A test already green on the parent records newly protected behavior, not a bug fix.
   Escalate a real product defect under the ordinary product decision process.
5. Keep provenance in the existing evidence or the owning fixture's usual attribution fields.
   For copied expression, inspect the exact revision, file rights, attribution and notices before incorporation.
   If clearance is absent, use an independently written example or hold the case.
   Preserve multiple legitimate origin links without duplicating test execution.

| Distinct obligation                                      | Existing home and proof                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout, sentence break or literal                        | Use the applicable table in `scripts/formatter-oracle-cases.mjs`, `formatter-oracle-sentences.mjs` or `formatter-oracle-literals.mjs` under `scripts/`. Exercise `compare-formatters.mjs` and `test/formatter-oracle.test.js`. Preserve input, options, exact output, diagnostics and the reason for any approved reference difference. |
| Source ranges, coordinated edits or refusal              | Use the relevant `test/formatter-source-mapped.test.js`, `test/sentence-layout.test.js` or `test/formatting.test.js` alongside its existing controls. Check the original and the actual second pass.                                                                                                                                    |
| Discovery, links, resource limits or writes              | Use the ordinary consumer fixtures and real paths in `test/central-selection.test.js`, `test/local-links.test.js`, `test/resource-limits.test.js` or `test/cli.test.js`. Check inclusion, omissions, errors, changed bytes and untouched siblings as applicable.                                                                        |
| Generated interaction, external text or known difference | Use the existing generated-case replay when its model applies. Keep the existing sentence origins, real-document manifest and reviewed differences under their own rules. A new small regression does not join a frozen historical cohort merely by having an external origin.                                                          |
| Scale or transport only                                  | Exercise it with the existing performance observer or JSON tooling tests. A large repetition is a workload dimension, not thousands of new syntax tests.                                                                                                                                                                                |

For the list notices, check whether a test catches an unwanted notice with **identical output**.
If so, retain that test alone.
Otherwise add the exact diagnostic expectation to the smallest relevant list example.
Never restore the eight retired notices as a new expectation.

The initial formatter inventory checks 60 layout and 634 sentence cases.
Keep old identities, archived readings, distinct-input checks and incumbent gains.
Explain each legitimate change to a live inventory by case.
Recompute only the affected obligations against independent expectations.
Never relax counts, rewrite a sealed history or refresh snapshots from the candidate.
Keep donor directories, runners, exceptions and permanent mapping files out of the suite.

### DEC-002. Separate repeatable load from evolving prose

Generate the large document and linked tree entirely from repository-owned fixture definitions.
These two profiles take the two existing measurement slots in the same observer.
Their inputs must stand alone even if SLICE-001 adds no regressions.
No distilled case needs a workload identity, digest record, special approval or hosted job of its own.
Give the workloads descriptive identities such as `large-document` and `linked-tree`.

| Generated profile | Construction target for the first calibration                                                                                                                                                                                                                                                         | Failure it must expose                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Large document    | Around 2.5 MB selected across roughly 60 files, including one 1.1 MB plan. Mix individually varied paragraphs, thousands of inline literals, lists, tables, links, repeated protected strings and long lines. Concentrate more than 1,000 findings in that file and exercise thousands overall.       | Repeated whole-document copying per literal, missed restoration, lost diagnostics or truncation masked by a short run.  |
| Linked tree       | Around 4,500 regular files across nested directories, roughly 65 selected pages totalling about 2 MB, many excluded Markdown files, non-Markdown siblings, filenames with spaces, wildcard exclusions, hundreds of local links, fragments and table rows. Include clean and deliberately dirty pages. | Skipped traversal, changed glob scope, broken target resolution, incomplete finding order or an unexpectedly clean run. |

Calibrate against both originals before fixing exact sizes.
The shapes above are design targets, not new public limits.
Mix valid and broken links, literal names, layout changes, informational findings and a real error.
Include excluded files whose accidental selection would be obvious.
Vary content and destinations enough to defeat a repeated-paragraph shortcut.
Keep case collisions and platform-dependent names in their existing platform tests.
Use UTF-8, LF, explicit ordering and deterministic identifiers.
Make bytes independent of filesystem order, locale, time, installation paths and random-library versions.

Use the current preset and explicit scope rules for new fixtures.
Do not import the historical lint overrides or translate old configuration names into the new policy.
Keep the existing maintainer-only `maxDocumentDiagnostics: null` override for the high-volume observation.
The [ordinary limits](../../src/analyzer-limits.js) still cap a document at 1,000 diagnostics, a run at 10,000 and diagnostic JSON at 4 MiB.
Prove the default refusal separately.
Keep all other resource and error checks operative.
If the design overruns a budget, diagnose the source and revisit the workload or the implementation before accepting it.
Never hide the overrun by truncating the expected result.

Use the existing programmatic fixture pattern in `scripts/qualify-performance-pairs.py`, especially `fixture` and `basic_workloads`, and the staging checks in `scripts/performance_corpus.py`.
The former already emits real files and independent expected outcomes.
Its 256,518-byte repeated example and explicit file list cannot exercise discovery at this scale.
Reuse the file-writing operation at a shared lower boundary if useful.
Do not call the retired paired producer or change its historical preimages.
Compose existing Python file, hashing, temporary-directory and JSON operations with bounded fixture repetition.
Keep the existing Node test and installed package drivers.
The existing fast-check model generates and shrinks interactions.
Here both hosts need a fixed physical tree.
A new generator framework, parser, archive reader or benchmarking product is unnecessary.

Use `npm run check:markdown` for live repository prose.
Keep `scripts/real-documents.mjs` as the wider independent formatter comparison with its existing cache and digest checks.
Do not add its downloads to package qualification.
Neither workload may depend on the live documentation, a frozen copy of authored pages or the external cache.

### DEC-003. One workload definition, independently checked answers

Keep one reviewed definition per workload in the existing qualification fixture area.
Include identity, revision, construction parameters, scope and limits.
Pin the exact inventory, policy and expected result digests.
Use those same records from the Python producer and the Node evidence consumer.
Keep release-family selection at `scripts/release-coordinates.js` and the existing mode selection at `scripts/performance-reuse.js`.
The fixtures must not set the release thresholds or select executable code.

For each workload, establish exact expectations before testing the candidate.

- Enumerate the expected selected paths from authored fixture categories independently of the product globber.
  Specify each ordered diagnostic by path, source, rule, severity, position and message.
  Require counts by rule, expected exit, quality and operation status and empty operational errors.
  Explicitly distinguish an informational notice from a blocking finding.
  Do not infer the exit solely from a nonzero diagnostic count.
- For repeated records, expand reviewed examples and positions using the known construction schedule.
  Check the first, last and transition positions against the physical bytes.
  Verify the full expansion independently.
  A compact digest can stand for the full sequence if the expected records are reproducible.
  Show the first difference on failure.
  No second Markdown implementation is needed.
- Reproduce the full results with the accepted pre-change implementation in isolation.
  Resolve disagreement against the written contract.
  Obtain maintainer approval of the fixed answers and their digest before admitting results.
  Use the known baseline as corroboration.
  The candidate being judged must never write its own answers.
- Reuse the installed SDK's `validateQualityResult` on the unmodified public record.
  Separately compare the expected semantic fields and package identity.
  Use a raw result digest for repeatability and an independent semantic digest for the expected answer.
  A changed package version cannot erase a diagnostic difference.

Stage once per workload per host in an exclusively owned directory, outside the measured process.
Represent generated data honestly with its own inventory kind and definition version.
Never fabricate a Git revision, tree or consumer name.
Hash sorted relative paths, lengths and file digests with the existing inventory encoding.
Bind the effective policy and invocation controls to the same workload.
Inspect regular files, membership and directories before the first run and after each child exits.
Reject traversal, aliases, links, junctions, conflicting names, extra entries, substituted bytes or changed policy.
Never execute fixture code or load configuration from a donor.
Preserve the checks on package ownership, interpreter, trusted host tools and installed SDK provenance.

Keep `scripts/qualify-performance.py` as the process owner.
The installed root layout calls `scripts/performance-check.mjs`, which uses `runQuality` in check mode.
The CLI path locates the installed package.
This measurement does not invoke the public CLI parser.
Continue the separate root and isolated consumer checks.

- For 5.0.0, use six fresh processes per workload on **each** reference OS, 24 observations altogether.
  The maximum elapsed time in each set of six must be at most 30,000 milliseconds.
  Peak measured process-tree memory must stay within 536,870,912 bytes.
  This is the existing observed nearest-rank p95 and peak rule.
  Retain Windows Job Object peak commitment and Linux sampled process-group RSS as distinct metrics.
  Keep every sample, raw result, stderr and process record.
  Require zero live descendants and no retries.
- Later minor and patch releases keep one untimed check per workload per reference OS.
  Validate any optional measured evidence as before.
  Correctness-only evidence cannot satisfy 5.0.0.
  Keep the [retired 4.0.1 comparison](../performance-paired-qualification.md#retired-first-party-paired-measurement) retired.
- Count construction, inventory verification, process time, result size and artifact upload separately.
  Generate once, write each path once, stream hashes and compare ordered findings in one pass.
  Rechecking staged files between samples is deliberate.
  Bound cost by entries, bytes, links, literal count and emitted diagnostics separately.
  Inspect the 64 MiB report reader and current transport caps before fixing workloads.
  Keep staging directories out of uploads.
  Never reuse a previous sample's result or a mutable tree across candidates.

### DEC-004. Change the release evidence at every reader

Use the [existing evidence flow](2026-12-08-release-corpus-evidence-implementation-plan.md#qualifying-evidence-contract).
Keep the current public package result distinct from internal qualification records.
Introduce a new revision of the internal corpus record for the new meaning.
Use the same revision in original reports and both compact projections.
Do not bump the public SDK schema for this change.

1. The trusted release contract determines the expected workload family.
   Current first-party qualification requires exactly the new pair.
   An older release or explicitly historical replay uses its exact original contract.
   A report cannot select a more permissive validator by naming an old version.
   Reject mixed, missing, duplicate, extra or relabelled workloads and missing required fields.
2. Bind workload revision, physical manifest, policy, invocation and expected result by digest.
   Record the observed result digest and complete comparison verdict.
   Preserve package, engine, source, OS, Node, Python, layout and lock identity.
   Keep run, attempt and job bindings at the layers that own them.
   Do not reuse `incumbentResultSha256WithoutVersion` or `reviewedDiagnosticAdditionsSha256` for unrelated data.
   Derive these identities from the admitted package, observed environment and authenticated job records.
   Preserve the original report digest and sample fields for measured evidence.
   Preserve the old fields only where an older reader actually requires them.
3. In `scripts/qualify-public-registry.mjs` check the installed package and the original evidence before reporting.
   Compare required fields against trusted inputs, including the expected status and exit.
   Keep the schema revision internal to the changed corpus evidence.
   In `scripts/ci-consumer.js` share workload identity checks between correctness and measured evidence.
   Validate measured originals, project them and compare each compact claim to the authenticated original.
   Recompute maxima and reject unequal result digests within a workload.
   Check the correctness projection against the trusted expectation even when no timing artifact exists.
4. Trace receipts through `scripts/ci-proof.js`, `scripts/release-reuse.js` and `scripts/release-assets.js`.
   Check the matching frozen platform slot and archive identity before admitting a promotion.
   Missing or mismatched reuse evidence takes the existing fresh path before publication.
   An invalid fresh result or archive fails closed.
   A valid manifest with a swapped Linux report must still fail.
5. Preserve authenticated native and WASM history, including the narrow archived missing-field exception.
   Keep its exact allowlist of manifest, run, attempt, proof, OS and report identities in `scripts/performance-reuse.js`.
   Never apply that exception to the new format or rewrite signed old payloads.
   Earlier v5 trials are historical observations only.
   Even a matching version string cannot make them eligible for this release.

The old paired readers in `scripts/qualify-performance-pairs.py` and `scripts/qualify-first-party-pairs.py` import the performance owner and can reopen historical data.
Inspect both import and replay paths before removing module-level loads.
Preimage verification currently compares the archived `*-incumbent.json` files with the original decompressed bytes.
Use the authenticated archived originals for replay.
Keep both byte and canonical identity checks with the original policy and revision pins.
Retain only metadata needed by supported old readers in their existing historical policy area.
No new path may fetch a retired fixture to import a module, run current tests or verify a current release.

The following SHA-256 values identify the **decompressed bytes at the inspected head** for migration checks.
Compressed files, normalized results and earlier releases have separate identities.

| File              | Decompressed SHA-256                                               |
| ----------------- | ------------------------------------------------------------------ |
| `owlapi.json.gz`  | `7dc99ff615c9e46c542fa7c9de301bf686a1ac8af498d3ba69a2df87827228e9` |
| `webvowl.json.gz` | `8f04ce164e6be819fa384b116da04a6dd2c46c4b675cfd659b309405dd2cb9a4` |

Prove readback of a real supported archive with its own pins before deletion.
If a reader needs additional bytes, locate them in verified retained evidence and prove recovery from there.
If unavailable, hold deletion of those bytes and report the exact blocked reader.
Do not treat a synthetic test or an unauthenticated Git lookup as proof of restore.

### DEC-005. Retire the incidental JSON dependency

The two reports currently provide the minimum of two native documents in `.json-quality.json`.
The Python collector admits them through the performance module, and a dedicated writer reformats them.
The installed `@hadden-industries/json-quality` 2.0.0 configuration schema permits zero.
Its native provider defaults to one if the field is omitted and requires fragments of at most 65,536 bytes.

- Remove the report paths, their authority entries and the performance import from `scripts/collect-json-documents.py`.
  Retire `scripts/format-performance-incumbents.mjs` and its exceptional writer allocation when the last input retires.
  Update the native source owner, reason and minimum together.
  Do not disable the provider, broadly exclude archives or add a permanent dummy source to keep the count at two.
- Set the unconditional minimum to zero for a fresh checkout with no packed outputs.
  Prove the existing shared checker accepts the completed empty member inventory with its authority stream.
  With a release manifest, require the exact tuple and every eligible member of the verified package inventory.
  An empty or partial stream in that case must fail, even if all provider phases agree on the omission.
  Use the existing package inventory as the independent reference.
  Close any gap at the repository provider or package consumer before lowering the minimum.
- Keep `scripts/qualify-json-packages.mjs` responsible for the mandatory manifest and SBOM and `scripts/runRepositoryJsonQuality.mjs` responsible for the ordinary root check.
  Preserve native source admission, package membership, engine identity, exclusions and presentation rules.
  No patch to JSON Quality is needed.
- Extend the existing temporary compressed package fixture in `test/json-tooling/native-stream.test.mjs`.
  Generate a valid JSON member larger than two fragments with UTF-8 crossing a boundary.
  Assert independently known bytes, identity, ordered delivery, fragment bounds and explicit completion.
  Exercise cancellation while paused, early EOF in a member, missing terminal frame and a changed archive.
  Make the pause and truncation tests independent of the first real document in the worktree.
  Use `test/json-tooling/cli.test.mjs` and `consumer.test.mjs` for actual packed source events and rejection of missing outputs.
  Retire gzip-only tests only where no standalone gzip operation survives.

### DEC-006. Qualify the CLI and SDK together

The working comparison is the JSON Quality checkout at `c7e439ae0b92cf67ef52d7f3641b03e03c239108`.
Its examples distinguish literal operands from `--all` for repository transforms.
The current Markdown CLI accepts `format --dry-run --root .` without operands.
These are observations, not approval of any changed default.

The CLI owner supplies before and after cases for no operands, explicit empty selection and named paths.
Also cover the whole repository, stdin, conflicting options, previews and writes.
Include stdout and stderr, help, JSON shape, exit status, errors, changed bytes and no-write decisions.
Keep an unselected dirty sibling beside a selected file.
A refused command must not widen scope, print a success or write anything.
Check the installed command against the accepted examples, including `format` and `normalize` followed by a repeat with no further writes.
Exercise `check` and inspect the real selected paths.
Preserve existing SDK expectations unless that contract is explicitly reopened.

Use `test/cli.test.js` and `scripts/qualify-minimal-consumer.js` with its `selection` value `cli` for focused checks.
Then run the full installed cases through `test/packaging.test.js` and `scripts/qualify-public-registry.mjs`.
Update maintained callers together, including package scripts, verifier, fixtures and workflow commands.
Update help, README and the owning guide templates.
Review the separate `markdown-quality-qualify-git` binary only for actual shared changes.
Do not simulate the final CLI by translating old arguments or changing the installed SDK check into a CLI benchmark.
Reopen affected expectations and evidence bindings if result or engine semantics change.

### Reuse and rights

This design replaces test inputs and changes the repository's acceptance policy using capabilities already present.
The selected operations and their consumers are identified in DEC-001 through DEC-006.
The source is AGPL-3.0-only.
Keep the locked development tools, Node test runner and Python standard library.
Reuse the JSON Quality public API and package archive reader.
The measured package retains zero production dependencies.
The local code supplies only the specific workload data, independent answers and integration of the new identities.
No new third-party adoption or import of donor documents is proposed.

If implementation needs a new archive format, parser or measurement backend, stop that choice.
Compare the supported project, platform and maintained external alternatives.
Check current applicable versions, validators, licensing and deployment limits before selecting anything.
Retain the existing rights inventory and notices for independent uses of code or data.
A matching project name or a shared author is insufficient grounds for removal.

## Delivery sequence

The paths below are predicted edit and verification points.
Follow the actual caller if a file has moved.
The workload decision is settled.
Start with SLICE-001 to identify any missing coverage and verify historical recovery.
Implementation requires an accepted R2 baseline and separate authority.
One integrator controls the shared inventory, evidence contracts, workflow and final candidate.
Independent CLI work and archive recovery checks may proceed alongside coverage analysis.
Serialize changes to shared witnesses.

### SLICE-001. Account for the coverage before removal

**REQ-001 and REQ-004, AC-001 and AC-004, QA-001 and QA-004.**

Start with the exact two revisions and reports in the starting evidence.
Verify their tree identities and original reports with the existing qualifier.
Use data-only snapshots in controlled scratch space.
Do not run consumer code, touch live consumer files or publish corpus text.
Use the pre-change owner before removing any flags or inputs.

1. Reproduce the pinned check with an admitted pre-change package.
   The current driver accepts `--node`, `--cli`, `--corpora`, `--output` and `--correctness-only`.
   Supply the actual installed CLI path and both pinned checkout roots under the corpus directory.
   For verified snapshots, also set the matching `--owlapi-source` and `--webvowl-source`.
   A source import is insufficient for the installed claim.
2. Account for all 130 selected and 87 unselected Markdown paths.
   Check include and exclude policies, link targets, diagnostic groups and distinct interactions.
   Check the earlier 217-file observation separately from selection.
   Use the existing physical consumer helpers on disposable copies.
   Compare check, format and normalize previews, actual writes, refusals, protected ranges and second passes.
   Include the two long plans with the 148 formerly fused lines and the removed list notices.
   Inspect both successes and negative cases.
3. Record each distinct obligation and the detecting assertion or missing witness in ordinary change evidence.
   Report the number of additions, including zero, and unresolved observations.
   Use DEC-001 to make only warranted ordinary test changes.
   Account for historical readers and prove recovery before marking any input disposable.

**First distinguishing check.**
Keep the selected count and output bytes constant but remove one expected diagnostic or substitute one selected path.
The old comparison and the proposed witness for that obligation must reject the change at their respective boundaries.
A one-for-one copy of the old text adds no proof.
An existing test that rejects the same fault is sufficient.
If no witness exists, retain the old gate while reducing the example.

**Exit and reversal.**
An independent reviewer can trace every retired obligation to retained coverage or the explicit loss of consumer claims.
An unexplained difference blocks the affected removal.
Keep useful independent tests even if later migration stops.

### SLICE-002. Demonstrate both workloads through the installed package

**REQ-002 and REQ-003, AC-002 and AC-003, QA-002 and QA-003. Depends on SLICE-001.**

Deliver both workload definitions, their independent expectations and the existing observer's ability to run them.
Use the normal performance tests and a non-publishing qualification exercise.
Leave the old required producer in place until the consuming path is ready.
Do not add a permanent second mode or third workflow.

- Rebuild twice in unrelated roots and compare the entire inventories, controls and answers.
  Vary the surrounding documentation and leave the real-document cache unavailable during generation.
  Both workload manifests and expected results must remain identical.
  Pass each through the root installation, raw SDK validation and semantic comparison.
  Perturb an exclusion, duplicate a path, remove a link target and exchange adjacent findings in separate tests.
- Compare the old and new work once on the same admitted pre-CLI build, host class and runtime.
  Use both reference platforms before approving replacement.
  Record observed workload dimensions, setup, time, memory, full results and each mismatch.
  Compare the work exercised, not equality of findings across unrelated text.
  The old measurements are calibration evidence only.
- Vary literal count at similar file size and tree fan-out at similar selected bytes.
  Verify literal protection, traversal of the mixed tree and complete large results.
  Pruning an excluded directory is valid if the selected set and link resolution are correct.
  A faster run caused by skipping the expensive operation invalidates the design.
  If underrepresented, revise the fixture and repeat the affected calibration before fixing its identity.

**Exit and reversal.**
Approve exact input and answer identities only after independent reproduction.
Preserve old results and required checks on either failure.
Reproduce an unavailable pre-change package through the ordinary build and admission route.
If that fails, record a blocked calibration.
Never substitute a timing claim from a different host or a comparison against 4.0.1.

### SLICE-003. Switch the producer and every release reader together

**REQ-002 through REQ-004, AC-002 through AC-004, QA-002 through QA-004. Depends on SLICE-002.**

Carry a real measured original and an untimed example through DEC-004 before changing required workflow selection.
Update the producer, both projections, admission and workflow contract in the same integrated change.

- In `.github/workflows/qualification.yml` replace the two checkout steps with local preparation for the existing reference modes.
  Remove obsolete mandatory external input arguments from the active call chain.
  Keep preparation behind the existing mode decision in `scripts/performance-reuse.js`.
  Use `scripts/qualify-public-registry.mjs` to request the existing correctness or measurement path.
  Build the fixed local inputs through the qualifier instead of accepting arbitrary caller-supplied fixture roots.
  Keep a missing required workload fatal even when no path argument is supplied.
  Preserve reference selection, candidate ownership, frozen locks, permissions, timeouts and OS matrix.
  Keep upload binding and failure retention.
  A non-reference lane must not prepare or measure either tree.
- Use the existing CI lane and release fixtures to exercise one valid pair and independent corruptions at each reader.
  Test wrong policy, missing workload, five samples, a bad maximum and stale package.
  Include a mismatched report digest and a cross-attempt receipt.
  Verify correct fallback before any output is promoted and rejection of a bad archived original.
- Run a fresh authorized hosted candidate with no local or remote dependency on the two consumers.
  Check both workloads in both reference jobs.
  Retain all observations under the existing artifact roles and verify CI acceptance.
  Verify downstream dry readback without publishing.
  Retain authentic old replay evidence under its original conditions.

**Exit and reversal.**
No mixed generation is admissible.
Failure keeps the release on hold.
If needed before publication, restore the former producer, policy, fixture references, readers and workflow together.
Never make both generations acceptable for the same fresh candidate.

### SLICE-004. Remove the obsolete inputs and prove JSON coverage

**REQ-001, REQ-004 and REQ-005 with their matching criteria and scenarios.**
Depends on SLICE-003 and proven historical readback.

First pass the multi-fragment, empty-source and real-package checks in DEC-005.
Then remove both historical report files from active test material and their dedicated presentation command.
Move only metadata required for historical replay.
Check the fixture README, `performance-oracles.json`, `performance-policies.json` and `performance-incumbent-severities.json`.
Find every remaining reader before moving or removing a file.
A successful historical import with the reports absent must not silently bypass a promised replay.
Retire obsolete live-only comparison logic, special test expectations and workflow fixtures.
Retain unrelated historical validation and independent counterexamples.

Search source, dotfiles, tests, templates and workflow assertions for old names, revisions, digest fields and paths.
Classify each remaining reference by actual use.
Check `test/text-output.py`, `test/release-fixture.js` and `test/release-payload-fixture.js` for implicit loads.
Preserve the UTF-8 and LF checks when the observer input changes.
Check links in the 3 December Snapper and 12 December first-party plans as well as current documentation.
Retarget historical links to the original files at the inspected commit if their targets retire.
Do not rewrite historical results or exclude a document to hide a broken link.
History, optional trials in `scripts/release-acceptance.js`, consumer examples and credits may still require the names.
Preserve downstream checks, their repositories and unrelated Unicode and sentence corpora.
Verify imports and ordinary runs in a clean tree without the gzip files or a stale package cache.
Neither local checkouts nor network access to the two donors may be necessary.

**Exit and reversal.**
Only genuine historical and independent uses remain.
The provider still refuses broken archives and streams.
On readback or JSON failure, preserve the failing bytes.
Restore the affected inputs and consumers together until repaired.

### SLICE-005. Qualify and freeze one combined 5.0.0 candidate

**REQ-001 through REQ-006 and all corresponding criteria and scenarios.**
Depends on SLICE-004 and the accepted CLI change.

Integrate the CLI cases and commands in DEC-006.
Update `docs/performance-qualification.md`, `docs/performance-paired-qualification.md`, `docs/ci-trust.md`, `docs/release-operations.md` and the current direction in the v5 completion plan.
Explain the new baseline, refresh policy, failure diagnosis and the limits of the new claim.
Preserve dated results and previously accepted decisions as history.
Follow version projection for generated documentation.

Run the consolidated checks below on the actual source and archive.
Reconcile all older v5 decisions with the new scope.
Repeat relevant real-document verification and the final candidate checks.
Previously revealed holdouts can be replayed as regressions but cannot become blind again.
Keep unchanged evidence where its exact subject and inputs remain valid.
Have an independent reviewer assess the net change and exercise the strongest counterexamples.
Use the approved native security workflow on the frozen change for the new path, archive, CLI and CI trust boundaries.
Retain private evidence separately.
Close confirmed failures at the owning rule and repeat affected checks.
A stale scan or a scan that did not run grants no credit.

**Exit and reversal.**
Present one qualified source and package identity with the independent review results.
Include both measured reports, CLI results and historical restore proof.
A source or contract change after review reopens affected checks.
Before publication withhold the candidate on failure.
After publication preserve immutable bytes and follow the [release runbook](../release-operations.md) for a supported restore or forward fix.
A label change cannot undo user file writes.

## Verification and operating instructions

Use the repository root and the locked development dependencies.
Consult `assets/node-support.json` for the actual matrix.
The inspected matrix uses Node 22.13.0, 22.23.5, 24.23.0 and reference 26.15.0 on Windows and Ubuntu x64.
The producer uses npm 12.2.3 and the consumer uses npm 11.21.3.
Use the repository `.venv` or the approved hosted environment with stable Python meeting `.python-version`, currently 3.15.2.
Direct Node tests which spawn `python` need that interpreter first on the child process path.
Keep temporary settings process-local.
Verify the actual runtime and authority for each operation.
Do not infer a hosted pass from the planner's installed versions.

These are maintained entry points at the inspected revision, not executed implementation results.
Use focused tests while changing each path and the broader checks at integration.
A selected test file cannot establish that an optional case ran.
Record skips, missing inputs, actual command, source, environment and outcome.

| Check                      | Invocation and observation                                                                                                                                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1. Ordinary cases         | `node --test test/formatter-oracle.test.js test/external-sentence-corpus.test.js test/formatter-source-mapped.test.js test/formatting.test.js test/sentence-layout.test.js` checks reviewed examples and real processing. Run the owning selection, link or resource test from DEC-001 as applicable. |
| V2. Workload and observer  | `node --test test/performance-observer.test.js test/generated-windows-job.test.js` reaches the Python qualification, snapshot and paired tests and checks the generated Windows observer boundary. Preserve historical refusals and verify new members, samples and process cleanup.                  |
| V3. Evidence and workflows | `node --test test/workflows.test.js test/ci-lane.test.js test/ci-proof.test.js test/release-reuse.test.js test/release-payload.test.js test/core-only-release.test.js` and `npm run check:ci` exercise exact job scope, evidence, reuse and archive controls. Add adverse cases to these owners.      |
| V4. JSON                   | Exercise `npm run check:json` before packing in a clean source environment. Then run `npm run qualify:json:packages`, `npm run test:json` and `npm run check:json` in that order. Inspect required output events, actual members, refusals and terminal completion.                                   |
| V5. Public behavior        | `node --test test/cli.test.js test/real-documents.test.js` verifies the CLI and the real-document harness. `node scripts/real-documents.mjs` performs the separate full comparison with its verified external cache. Check the report and process outcome.                                            |
| V6. Integration            | `npm run check:source`, `npm run check:architecture`, `npm run check:version`, `npm test` and `npm run check:full` cover different scopes. Use `npm run check:qualification` for the qualification profile when required. Reuse an identical completed check where permitted.                         |
| V7. Actual release         | Run the approved hosted workflow, inspect every required lane and exercise fresh and reused evidence through the release readers. Verify package membership, public commands, signed source, audit and restore evidence before any authorized release.                                                |

Use `npm run check:affected -- --base 413ee5bb9b4a29398f02decbad6eed2753064272 --list` to inspect coverage if that is still the actual implementation base.
Use the confirmed full base for execution without `--list`.
Verify the actual selected jobs, including the Python tests spawned from `test/performance-observer.test.js`.
The full domains in `.test-impact.json` include scripts, fixture data, docs and workflows.
For each slice record the source and artifact identities, selected check IDs, outcomes and remaining gaps.
Use V1 and historical V3 for SLICE-001, V2 for SLICE-002 and V2, V3 and V7 for SLICE-003.
Use V2 through V4 for SLICE-004 and V1 through V7 for the combined decision.
V7 for SLICE-003 stops at non-publishing readback.
Expect broader coverage and check any new indirect relationship.
Keep `scripts/verification-suites.js`, `scripts/verify.js` and `hisew-verification.json` consistent with actual consumers.
The HISEW JavaScript file inventory alone cannot prove Python, JSON, installed or hosted coverage.
For transported tests, supply `MARKDOWN_QUALITY_FROZEN_ARCHIVES` and `MARKDOWN_QUALITY_FROZEN_CONSUMER` together.
Both must come from the same admitted build.

### Failure, recovery and stopping rules

Report the workload, definition digest, host, candidate, phase, first mismatch and observation number.
Keep private inputs out of public summaries.
Retain original observations, failures and binding records under current policy.
A partial run stays incomplete.
After interruption let the observer settle its descendants and identify the last complete attempt.
Verify all owned paths and start a fresh set in a new directory.
Never splice samples across attempts.
Remove only spent, owned staging files after their consumers finish.
Preserve unrelated work and any unique evidence.

Hold any slice with an unowned case, unrepresentative load or unauthenticated policy or signature.
Also hold dependent work if historical readback fails or the agreed CLI invalidates an expectation.
Continue independent analysis.
Reopen only the affected decision on new evidence.
A failing valid assertion calls for diagnosis before changing expectations.
No recurring manual donor replay, new release ceremony or automatic snapshot refresh remains after cutover.

Retirement is complete when active qualification needs neither the old checkouts nor their report fixtures.
Before landing, the maintainer must see evidence for all six criteria on the combined candidate.
Actual merge, staging, publication and downstream adoption remain separate actions.
