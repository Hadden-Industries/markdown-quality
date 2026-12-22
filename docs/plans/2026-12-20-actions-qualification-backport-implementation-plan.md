# Markdown Quality Actions and qualification backport

**20 December 2026 · HISEW implementation plan · Revised draft · Proposed R2**

## Recommended decision

Enable a maintainer to test an unmerged v5 commit through the existing installed-only route.
Make a green result mean that every required recipient actually exercised the same package in both layouts.
Keep the diagnostic ineligible for PR acceptance, main reuse, publication and release recovery.

Start with a real recipient and its evidence reader.
Prove the rejection cases before widening dispatch.
Remove repeated transport bytes and routine recipient uploads only after that proof works without them.
**Keep the current promotion format by default.**
The source comparison found a better storage opportunity in the installed bundle.
A separate measurement must justify any change to promotion recovery.

| Slice | Deliverable                                                                 | Start condition                                                               |
| ----- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 001   | Establish a valid v5 reference lane and reproduce false success             | Read-only inventory now. Run the fixture after integration and authorization. |
| 002   | Bind the installed diagnostic to a branch commit, exact roster and producer | 001 proves a usable receipt and a clean source check.                         |
| 003   | Require both layouts and give a bounded failure explanation                 | 001 supplies the oracle. Integrate with 002 before enabling branch use.       |
| 004   | Contain stalls and reproduce an eligible failure independently              | 003 has a real phase signal and a preserved first failure.                    |
| 006   | Remove repeated input bytes and unnecessary diagnostic uploads              | 002 and 003 pass with original evidence. Repeat the 004 failure cases.        |
| 005   | Decide whether any promotion change is worth making                         | Independent measurement after 001. No writer change in this plan.             |

[Entry rules](#entry-rules) · [Cost comparison](#matched-comparison) · [Checks](#verification-and-release-handoff)

The original five slice IDs remain stable.
SLICE-006 separates transport optimization from the release decision.
The recommended delivery order is **001 → 002 and 003 → 004 → 006**.
The workflow maintainer owns their integration.
The release custodian owns 005 and may close it with no change.
One maintainer should coordinate shared workflow and test edits even when investigations proceed independently.

## Critical review of the original draft

| Priority | What could go wrong                                                                                                                                      | Required correction                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Blocking | A test process can exit successfully after skipping the frozen cases or selecting one layout. A success-only JSON file would then repeat the assumption. | Check the required test outcomes and reopen the originals for both layouts before reporting success.                    |
| Blocking | A valid-looking manifest and a supported matrix can belong to a different commit or a different set of pins.                                             | Compare the head, tree, clean checkout, runtime policy and exact resolved matrix against independent inputs.            |
| Blocking | An unsupported manual dispatch can leave every applicable job skipped. A partial rerun can also relabel an old execution.                                | Reject invalid requests explicitly. Join each required job to its real producing execution and input before completion. |
| High     | Applying the clean-source validator to the current in-checkout download can reject a valid candidate.                                                    | Put diagnostic inputs and evidence in separate fresh runner directories outside the checkout. Preserve the clean check. |
| High     | Removing the evidence directory along with the upload can silently disable evidence generation.                                                          | Keep job-local originals through validation. Decide remote retention separately.                                        |
| High     | A diagnostic wrapper can miss child output, nested npm timeouts or a Python process left running.                                                        | Test the actual outer launcher and the inner runner separately. Require a quiescent process tree before cleanup.        |
| High     | A smaller promotion ZIP can strand a recovery reader or cost more in references than it saves.                                                           | Measure the target's actual repeated members first. Prefer a single verified core in routine transport.                 |

## Baseline and authority

The owner commissioned a plan and this review.
This document proposes implementation decisions.
It grants no authority to edit the target, create a branch, commit, push, dispatch a workflow or change a service.
No release, repository settings, permission expansion or historical artifact deletion is part of this work.

The dependency-removal task `01a26b80-84fe-7f90-a6f6-42a15bcfc1ad` was active during review.
Keep this controlling draft outside both repositories until it completes.
Confirm the integration tip with the Markdown Quality maintainer before moving this file.
Use `docs/plans/2026-12-20-actions-qualification-backport-implementation-plan.md` in that checkout.
Resolve any destination collision and preserve unrelated work.
The observed local branch had a removed upstream.

- Markdown Quality remote main was `bfea3a46511bbfcb15cde12fb0c01b1c48e611b0`.
  It still had a separate verifier prerequisite.
  A dispatch there cannot qualify the in-progress v5 tree.
- The previous draft used `29691695928b80cbe5835b7e9e894bccee052c1f`.
  This review pinned `5dc2f9ed94c14d2cb7ae0882f22e959c8c56513c` on `three-oh-five`.
  It also inspected the recovery delta through `a48ee02f90f8e6ea446ed3ed06d0ee79e46a99f5`.
  Only the publication and recovery implementation and related tests changed between the latter two inspection points.
  Recovery now checks the executing uploader, original bytes and attempt inventories across phases.
  These commits are evidence of ongoing work.
  Recheck successors before adoption.
- JSON Quality donor `c7e439ae0b92cf67ef52d7f3641b03e03c239108` includes the diagnostic investigation at `6ad73714d866bafddbc4e681cb875106cabb7aaa`.
  [Run 49527755937](https://github.com/Hadden-Industries/json-quality/actions/runs/49527755937) isolated a Windows metadata mismatch.
  Its Windows gate failed.
  Use its method of isolating one variable and preserving the original failure.
  Markdown Quality has no demonstrated need for that package's native writer, ACL experiments or NTFS requirement.

Coordinate with `docs/plans/2026-12-19-v5-churn-free-completion-implementation-plan.md`.
Its revision of 22 December 2026 affects this plan in three ways:

- 5.0.0 does not wait for this backport.
  Do the read-only inventory in SLICE-001 at any time, and everything else after 5.0.0 ships.
- The revision proposes to return the publication scripts to their packaged form.
  If the maintainer accepts, `scripts/publication-history-verifier.js` and `test/publication-history-parity.test.js` no longer exist, so drop them from SLICE-005 and from check V5.
- SLICE-001 to SLICE-004 and SLICE-006 do not depend on the eleven open publication findings.
  Only SLICE-005 has to wait for the settled recovery contract.

Keep its historical evidence holds, external comparison policy, reserved formatter cases and review boundaries intact.
The backport has no reason to open a reserved corpus.
Carry forward the existing compact evidence and reuse contracts in `docs/plans/compact-qualification-evidence.md`, `docs/plans/ci-verification-reuse.md` and `docs/release-operations.md`.
Do not inherit past publication authority from those plans.

Use methodology-only HISEW, with the sibling `software-engineering-workflow` planning guidance inspected at `2300da3b5952003a69aae2ab867376a8e3eba7ac`.
Apply `method/workflow-progression.md`, `method/engineering-principles.md`, `method/architecture-and-performance.md` and `method/resource-governance.md`.
Confirm the applicable route and accepted baseline before editing.
R2 reflects the cost of reversing changes to cross-job acceptance and durable recovery.
Keep native assessment ownership with the existing project process.
Reassess any request for new authority or different release eligibility.

## Scope and design decisions

**DEC-01 · Keep one entry point.**
The existing manual caller already resolves policy.
Use it for reviewed same-repository branch code with no additional service privileges.
A result from a branch-controlled workflow describes that revision.
It cannot certify the trustworthiness of its own controller.
Retain separate authority for the full check even when subject bytes and all installed outcomes agree.
If independent approval of untrusted code is required, stop that extension for a separate design.

**DEC-02 · Validate at the final reader.**
The source policy selects the exact matrix.
Existing archive, frozen consumer and layout readers own validation.
Keep one authority for each question.
Preserve historical matrix admission.
Do not derive an expected value from the output under test or discard a refused field during translation.

**DEC-03 · Separate evidence from reporting.**
Evidence used to decide a job stays available until the decision.
Public diagnostics contain fixed categories.
Durable evidence keeps its current authenticated origin.
A job summary, an npm cache and an artifact name each serve different purposes.
None establishes identity by itself.

**DEC-04 · Keep the product fixed.**
Preserve v5's first-party core, zero runtime dependencies, CLI, SDK, engine, package membership and support policy.
Exclude `src/`, distributed `assets/qualification/observe.py`, dependency changes and regenerated product code.
Exclude donor binaries, sibling dependencies, retired verifier paths and compatibility shims.
Use existing pinned tools and actions from `docs/release/action-versions.json`.
Both packages declare AGPL-3.0-only.
Preserve source attribution and check applicable notices for any adapted code.
No new provider or library is selected.
If an implementation requires one, reopen software selection and rights review for that decision.

### What to reuse from JSON Quality

| Donor at the pinned revision                                     | Adopt in Markdown Quality                                                                     | Boundary to preserve                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `.github/workflows/installed-qualification.yml`                  | Explicit event SHA, producer outputs and lost-input guidance in 002                           | Keep the existing registered manual caller. No JSON native restore step.                 |
| `scripts/qualify-installed.js` and `scripts/qualify-package.js`  | Fixed child status, bounded details, remaining deadlines and a verdict for each layout        | Markdown's two installed test files and SDK and CLI window readers remain authoritative. |
| `scripts/diagnose-windows-rewrite.js`                            | Reproduce an isolated operation after a failure, preserving the original verdict              | Select Markdown-specific controls. Do not copy Windows permission experiments.           |
| `scripts/writer-evidence.js` and `scripts/promotion-transfer.js` | Check eligibility before omission, restore independently, retain full evidence on uncertainty | A reference must live as long as its reader. No JSON writer schema or activation.        |

Prefer extracting an existing target operation over parallel launchers or validators.
Local and affected-test readers still need the general reporter, so isolate diagnostic output.
Keep alternate reporting behind the existing diagnostic route and test that the same assertions execute.

## Acceptance and proof map

| Contract                     | Acceptance criterion                                                                       | Deciding observer                                                      | Proof               |
| ---------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ------------------- |
| REQ-01 · exact subject       | AC-01 · the requested commit, workflow and installed archive agree, with no release effect | Maintainer comparing the dispatch, checkout and archive receipt        | QA-01, QA-02        |
| REQ-02 · complete execution  | AC-02 · every expected OS and Node pair proves both layouts using one admitted generation  | Each lane's existing layout reader, then the diagnostic completion job | QA-01, QA-02, QA-03 |
| REQ-03 · useful failure      | AC-03 · the primary failure remains visible without arbitrary private content              | Operator reading the job log and summary                               | QA-03, QA-04        |
| REQ-04 · bounded comparisons | AC-04 · timeout, refusal and incomplete control remain distinguishable on both OS families | Runtime test owner observing process closure and unchanged inputs      | QA-04               |
| REQ-05 · efficient custody   | AC-05 · fewer measured bytes where duplication exists and unchanged recovery decisions     | Workflow maintainer for 006 and release custodian for 005              | QA-05, QA-06        |

### Inspected v5 reference case

Use `assets/node-support.json` and `scripts/node-matrix.js` at the chosen candidate.
The observed policy yields two OS labels, `ubuntu-26.04` and `windows-2025-vs2026`, crossed with `22.13.0`, `22.23.5`, `24.23.0` and `26.15.0`.
Reference Node is `26.15.0`, producer npm is `12.2.3` and consumer npm is `11.21.3`.
These are fixture expectations for the pinned revision.
Regenerate them from the integrated policy if it changes.

For the inspected eight lanes, a full diagnostic must account for **16 layout results**.
Each layout covers package installation and separate installed Git SDK and CLI windows.
At six samples per window this gives **32 windows and 192 sample receipts**.
Expect four base offline installations per lane because the two test files each install both layouts.
Do not remove their isolation to meet a cost target.
The counts detect missing work.
The existing readers determine whether the contents are valid.

## SLICE-001 · Prove one real v5 recipient first

**REQ-01, REQ-02, REQ-05 · DEC-02 · QA-01.**
Establish the smallest complete positive case and a counterexample before changing workflow behavior.
The source inspection is complete for the pinned revisions.
Real v5 execution remains outstanding.

1. Record the chosen target SHA, tree, workflow revisions, package family, policy, environment and suite membership.
   Compare the actual target to the recorded v5 tip and main.
   Resolve a changed reader before changing its producer.
   Leave a still-required legacy prerequisite in place.
2. In an authorized clean checkout use the current producer setup and package policy.
   Follow the existing `pack`, `prepare-core-consumer` and `verify` operations of `scripts/installed-diagnostic.js`.
   Use the reference Node lane, pinned consumer npm and fresh scratch outside the checkout.
   Keep the producer's originals read-only during measurement.
   Give each recipient its own writable cache copy.
   Inject the consumer npm path explicitly.
   Do not let the reference runtime silently supply a different npm.
3. Run the current two-file diagnostic and the installed partition on identical inputs in fresh directories.
   Use `scripts/verify-inputs.js` to admit the source and consumer, then reopen the real layout evidence with `installedLayoutContext` and `readInstalledLayoutEvidence` from `scripts/installed-layout-evidence.js`.
   Compare the selected tests, installed bytes, command results, layout identities and window invariants.
   Fresh Git fixture IDs and timing values can legitimately differ.
   Verify their internal bindings independently.
4. Force a missing isolated receipt, a skipped required suite and a different clean source with a well-formed manifest.
   The final proposed reader must reject each.
   A bare process exit is an intentionally weak comparison.
   Record whether the current entry already rejects each case.
   Avoid claiming an observed failure from source inspection alone.

**Exit.**
A positive case must traverse the actual consumer boundary.
If the existing installed partition supplies the same behavior, reuse it.
If setup, reporting or admission differs, preserve the current assertions.
Extract only the shared invocation into the existing verification owner.
Without a positive case, record the first differing phase and keep the gate closed.
Read-only storage work can continue.
Clean only newly allocated scratch after owned children settle.

## SLICE-002 · Bind manual dispatch to one observed generation

**REQ-01, REQ-02 · DEC-01, DEC-02 · QA-02.**
Depends on 001.
The primary seams are `.github/workflows/main-qualification.yml`, `.github/workflows/installed-qualification.yml`, `scripts/ci-node-policy.js`, `scripts/installed-diagnostic.js` and `scripts/check-workflows.js`.
Keep the reusable workflow's single `matrix` input.
Do not expose a caller-supplied executable, alternate checkout, release flag or arbitrary runner selection.

### Entry rules

| Event and requested mode                                                                      | Permitted work                                 | Deciding result                                         |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| Push to main                                                                                  | Existing host observation and reuse decision   | Existing reuse or explicit full-required outcome        |
| Non-draft PR ready for review targeting main                                                  | Existing `ci.yml` path                         | Existing CI acceptance                                  |
| Manual on main, full or its declared default                                                  | Existing full caller                           | Existing full decision                                  |
| Manual on a maintained branch including main, installed-only                                  | Diagnostic matrix and reusable diagnostic only | Installed diagnostic complete                           |
| Manual on a tag, full away from main, invalid choice, foreign repository or mismatched caller | No producer, recipient or full suite           | Explicit refused request, never a successful diagnostic |

A workflow intentionally serving a different event may skip its diagnostic route.
For an invalid manual combination, give the operator a failing admission result even if the remaining jobs are skipped.
Change the present negative full predicate to an affirmative full choice with the current default.
Update the literal assertions in `test/governance.test.js` and `test/workflows.test.js` together.
Retain `ci.yml`'s own independent main and PR checks.

Use the existing manual workflow path registered on main.
The inspected main dispatcher offers a default of `full`.
Supply `qualification=installed-only` explicitly for every trial.
The [dispatch event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch) identifies the commit that received the branch dispatch.
A human-selected SHA can differ if the branch moves before dispatch.
Compare the returned run's head SHA with the intended SHA before crediting it.
A mismatch requires a new request.
A later move must not change any checkout in the running job.

Check the repository, event, ref type, mode and expected caller before repository-owned setup.
Pin each diagnostic checkout to the event SHA with stored credentials disabled.
Verify HEAD before invoking local actions.
Apply this to matrix resolution, family, producer, every recipient and any new completion checkout.
Use a runner-provided check before setup and the project-pinned runtime for project modules.
Retain read-only contents and Actions access.
Limit the job token to steps that require provider reads.
Do not pass inherited secrets, OIDC, a release environment, writer credentials or a self-hosted runner.
The approved operator must review the branch workflow itself.
A branch can change its own YAML.
Do not rely on a condition inside editable branch code to enforce repository policy.

### Bindings at each boundary

1. **Matrix to scheduler.**
   Run `npm run ci:node-policy` on the checked-out source.
   Clear inherited lane selectors for this full installed route.
   Have the producer validate the requested matrix, then require exact equality with `resolveQualificationMatrix()`.
   `validateFrozenMatrix` alone allows a different supported patch satisfying family coverage.
   Only emit the admitted matrix from the producer.
   Fan out using that output instead of the original input.
   Check OS label, actual platform and architecture, exact Node and pinned consumer npm in the receiving job.
2. **Producer to transport.**
   Keep one successful pack and one prepared consumer per generation.
   Use `.github/actions/upload-evidence/action.yml` for ID, actual acknowledged name and SHA-256.
   Add the producing attempt from the job context.
   Carry these as small job outputs, including recovery names.
   Require positive IDs and the expected diagnostic role.
   Carry the same producer ID into the diagnostic job label or an equivalently verifiable provider field.
   Tie the label and the download argument to one expression and test divergence.
   The observed action supports a recovered name.
   Never infer the acknowledged object from the nominal name.
3. **Transport to installation.**
   Pass the expected name and digest to the existing `readEvidenceBytes` contract via `expectedArtifact`.
   The current `.github/actions/download-evidence/action.yml` passes the ID and destination to `scripts/download-evidence.js`.
   Extend that boundary for this route.
   Keep existing ID-only callers compatible.
   Require a complete expected tuple when supplied.
   Reject a partial tuple.
   Preserve run, repository, head repository, SHA, size, expiry, digest and bounded extraction checks.
   Extract into empty external job scratch, replacing the current checkout-relative `diagnostic-archives` and `diagnostic-layouts` destinations.
   Resolve absolute paths once for JavaScript and shell consumers.
   Leave the tested tree clean throughout admission.
4. **Manifest to source.**
   Compose `admitVerificationArchives` with `verifyInstalledDiagnosticArchives`.
   The former checks the checkout and exact policy.
   The latter verifies publication bytes.
   Use the same immutable directory and compare the admitted manifest bytes across any reread.
   Apply the clean-source check only to a route with external inputs.
   Full CI currently uses checkout-relative transports.
   Do not insert this assertion unconditionally into a shared entry or weaken it with ignore rules.
   Keep the source lock check, package identity, first-party inventory and tarball integrity from `readFrozenCoreInputs`.
   If any source, policy or content identity changes, stop before invoking installed code.
5. **Job to completion.**
   Require the existing producer and matrix results plus the lane proofs in 003.
   The final job currently sees two aggregate results and has no checkout.
   If it needs project modules, add a pinned checkout and runtime within its five-minute limit.
   Explicitly account for every expected lane once.
   Compare the policy roster with the [provider job inventory](https://docs.github.com/en/rest/actions/workflow-jobs), using read-only access.
   Require the same run and head, with successful family and producer jobs.
   Require one successful execution per expected pair and the matching producer ID.
   Account separately for the running completion job, caller and intentionally skipped unrelated jobs.
   A missing, extra, duplicate, cancelled or skipped required lane fails.
   A truncated page cannot establish completeness.
   Count only required diagnostic roles.
   Never accept skipped requirements because other jobs were intentionally skipped.
   Do not collect a shared [matrix output](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idoutputs) whose final value depends on completion order.

### Rerun and registration decisions

Use `scripts/github-job-execution.js` for `sameJobExecution`, `originalExecution` and settled attempt reuse.
Adapt the bounded registration pattern from `scripts/ci-proof.js`.
Its PR-only event, workflow, job names and receipt authority stay unchanged.
Use `scripts/github-evidence.js` for repository reads.
Share completed inventories within one decision.
Refresh unsettled observations within the existing completion deadline.
Do not cache a registering inventory as final.
Bound history by the existing CI attempt policy, currently eight.
Reject incomplete or ambiguous history.

| Observation                                                                           | Outcome                                                                                                      |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| One recipient reruns, original producer survives, same artifact ID and verified bytes | Run that recipient against the original. Count earlier lanes only with matching execution and generation.    |
| A copied job has a new display attempt or provider ID                                 | Use original execution facts. New labels alone cannot prove a fresh run.                                     |
| Producer executes again or input identity differs                                     | Require a complete roster consuming the new generation. Reject mixed results even when payload hashes match. |
| Authenticated expiry                                                                  | Explain that a full producer and recipient rerun is required. Do not silently repack.                        |
| Missing artifact, unavailable API, corrupted bytes or ambiguous job identity          | Fail with its own category. Do not label every error as expiry or select a same-name substitute.             |

A [GitHub rerun](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) preserves event ref and commit.
That fact alone cannot identify the original producer.
Use a real single-lane rerun to observe nested job names, per-attempt rows and retained outputs.
If the provider cannot establish the join, refuse partial credit and require a complete new run.
Do not add per-lane artifacts simply to make the experiment pass.

**QA-02.**
Exercise all entry rows and the rerun table.
Change a compatibility patch while retaining major coverage.
Swap an internally valid package from another SHA.
Try an empty matrix, a duplicate lane, a recovered upload, a stale API listing and an all-skipped request.
Use fixtures for provider responses and the existing action contracts for real byte admission.
Prove the old release reader still rejects a diagnostic with matching hashes in `test/github-release.test.js`.
Abort by restoring the main-only diagnostic guard.
A full-only hotfix must not grant an unverified diagnostic credit.

## SLICE-003 · Make successful layouts observable and failures useful

**REQ-02, REQ-03 · DEC-02, DEC-03 · QA-03.**
Develop against the 001 fixture.
Review with the completion path in 002.
Keep remote reporting until 006.
If a failed job produced no eligible files, skip its optional upload and preserve the primary failure.
Introduce the following lane state transitions in the diagnostic owner.

| State          | Evidence needed to advance                                                  | On failure                                                                         |
| -------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Admitted       | Validated transport, source, matrix, frozen receipt, selected runtime       | Stop before any installed process                                                  |
| Running        | Fresh evidence root and known phase for each required test and layout       | Keep the first cause and identify incomplete siblings                              |
| Tests complete | Successful child closure and the required current cases actually ran        | Reject missing, skipped, todo, interrupted or failing required work                |
| Reopened       | Valid package record and both SDK and CLI windows for both distinct layouts | Reject stale, substituted, incomplete or malformed records                         |
| Reported       | Diagnostic-only classification and successful required cleanup              | Fail on an incomplete decision. Preserve earlier failures if reporting also fails. |

**Close the skip path.**
The current direct `node --test` call selects two files.
`test/frozen-core-consumer.js` allows both inputs to be absent and permits a single layout via `MARKDOWN_QUALITY_ACCEPTANCE_LAYOUT`.
That is useful for source tests and isolated investigations.
Require both frozen paths and a fresh `MARKDOWN_QUALITY_ACCEPTANCE_EVIDENCE` for this gate.
Refuse an inherited single-layout override.
Expected historical-native skips on current v5 inputs remain legal.
A legitimate local subset must stay available without earning a whole-matrix result.

Use the installed partition from `scripts/verification-suites.js`.
Share its execution with `scripts/verify.js --ci-installed-qualification` when the 001 comparison permits it.
That runner's installed partition checks the consumer.
Retain the source and archive checks from 002.
Cover both `test/packaging.test.js` and `test/packed-qualification.test.js` including their negative assertions.
A window written before a later negative assertion fails is insufficient.
Require both the test verdict and successful evidence reopening.

**Keep the evidence reader.**
Use a fresh path under the actual OS, architecture, Node and layout.
Reopen `package/installed.json`, `git-qualification/sdk` and `git-qualification/cli` through the target layout reader.
Check the installed inventory, graph, engine, package version, commands, lock and original receipt identities.
Verify each window's request, sample order, digests, host, linked trusted and candidate commits.
Require zero residual descendants and verify the CLI workflow binding.
A repeated root record cannot substitute for isolated evidence.
The expected lock paths are `package-lock.json` and `tooling/markdown/package-lock.json`.
Keep the CLI and SDK distinction.
Do not generate expected values from the new summary.
Preserve the exact `installedDiagnosticReport` scope and `not-release-or-pr-qualification` admission value.
Create the report only after the actual verdict.
Do not log its full fixture.

**Report at the owner.**
The standard `scripts/test-outcomes.js` reporter includes child output and error text.
`scripts/commands.js` also retains raw tails for existing consumers.
Keep these contracts stable.
Add an installed diagnostic consumer of structured progress that forwards only approved fields.
Record the last started operation per test file and layout before calling it.
Interleaved tests must not overwrite one shared last-check value.
Use a small bounded record per phase and a final summary per layout.
Allow fixed scope, OS label, pinned versions, layout, phase and public failure code.
Include a numeric exit, timeout or signal category and run link where available.
Use a constant fallback for anything else.
Do not parse free text into an acceptance decision.
Exclude raw stacks, file contents, arbitrary test names, local paths and command arguments.
Do not forward provider responses or workflow commands.
Drain child streams under existing limits.
Truncate diagnostic detail explicitly and fail on incomplete required evidence.

**QA-03.**
Extend `test/test-outcomes.test.js`, `test/runtime-qualification.test.js` and `test/qualification-evidence.test.js` according to their existing roles.
Test a silent exit zero, one missing input, two absent inputs, one layout and a late assertion failure.
Try stale files, a swapped SDK receipt, a missing sixth sample, large stderr and simulated workflow commands.
Observe the real terminal status as well as the summary.
Repeat with the relevant historical tests intentionally skipped.
If this path fails, preserve the original tests and restore the earlier logging path without relaxing acceptance.

## SLICE-004 · Bound the process tree and explain a failure independently

**REQ-03, REQ-04 · DEC-03, DEC-04 · QA-04.**
Depends on 003.
First demonstrate the timeout path with a real stalled child.
Add the independent control only after the primary result survives cleanup.

### Map the real time budget

| Boundary at the inspected revision | Current limit or behavior                                                                                        | Required change or proof                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Diagnostic jobs                    | Matrix 20 min, family 10 min, producer 40 min, installed 60 min, completion 5 min                                | Keep each job's own deadline. Setup and transfer consume time before the tests start.                                  |
| Evidence transfer                  | Upload step 5 min, download step 15 min                                                                          | Keep the bounded SDK, metadata and extraction checks. Do not spend the full job budget again.                          |
| Installed suite                    | Direct test invocation has no separate suite timeout. The verification wrapper allows 30 min for a test process. | Confirm measured fit before routing through it. Do not give each nested command another full budget.                   |
| Consumer install                   | Up to 20 min per npm install and a separate version check                                                        | Account for repeated installations in both test files. Preserve offline operation and pinned npm.                      |
| Direct and npm CLI                 | Math stdin case 30 s, minimal npm exec 120 s, packed Git CLI 180 s                                               | Observe the actual spawn sites including `scripts/qualify-minimal-consumer.js`, which bypasses the common npm wrapper. |
| Packed Git SDK and CLI             | Six samples per window, 30 s execution and 60 s sample settings in the fixture                                   | Keep the inner qualification contract. An aggregate outer timeout is independent of these limits.                      |

Capture the installed job's start before expensive setup.
Subtract cleanup and reporting time from the remaining budget.
Cap each operation at the smaller of that allowance and its own limit.
Use elapsed time within a process.
Bound any propagated expiry by the caller's remaining allowance.
Do not start a child if no positive budget remains.
A timeout value that disables enforcement is invalid.
Retain concurrent test execution unless measurement shows contention and the serial alternative still fits.
Measure cold and warm runs with both files active.
Report the critical path and the sum of work separately.
If good cases cannot fit, present measured options to the workflow owner before changing coverage or deadlines.

`scripts/commands.js` uses synchronous children.
Its launch options alone cannot demonstrate descendant termination.
The installed SDK, the public bin and the npm parent cross distinct process boundaries.
Inspect `scripts/windows-job-source.py`, `test/windows-job.py` and the existing rehearsal owner before selecting containment.
Do not edit the shipped observer to supervise an outer npm process.
A synchronous child that handles termination can outlive its timeout.
Enforce an independent outer limit.
On timeout, stop launching work and terminate the owned tree within the reserve.
Wait for pipe closure and verify no owned processes remain.
Never target processes by name.
Do not remove scratch still used by a child or retry an uncertain operation.
Record unconfirmed cleanup as incomplete and preserve the original failure.
Hard runner termination can prevent a final record.
An absent terminal result cannot count as success.

### One independent control

Run only after a classified installed product failure, verified transport, confirmed cleanup and enough remaining time.
Use a fresh disposable root, an independent copy of the admitted frozen inputs and the failing runtime and layout.
Use `readAcceptanceCore().install` in an empty root and verify the installed tree before invoking it.
Keep the original job failed.
Bound the comparison to one reproduction per failed lane.
Do not rerun the entire matrix or upload a second archive.
A cancellation, exhausted deadline, failed setup, unavailable archive or unverified input precludes this control.

- For CLI formatting, run the installed bin with the same stdin and an independent expected result.
  The current math-text case in `test/packaging.test.js` expects byte-preserved text and a successful exit.
  For an npm resolution failure, exercise the npm entry point using the same offline flags and working directory.
- For a Git SDK or bin failure, keep the same committed candidate bytes and verified trusted producer.
  Replay the failing public entry point only, without earlier corpus setup.
  Preserve the required sample window and toolchain.
  A shortened observation cannot imply a successful qualification.
- Compare version, layout, physical scratch location class, engine, expected exit, actual category and cleanup status.
  Resolve aliases before comparing.
  Record booleans or fixed classes only.
  Never expose raw paths, credentials, identities or permission descriptors.
  Do not assume the temporary volume from its drive letter.
  Record matched failure, different failure, passed control, unavailable or incomplete separately.
  If behavior depends on platform conditions, isolate the smallest differing input before assigning product ownership.

**QA-04.**
Exercise a silent stall, handled POSIX termination, a descendant retaining a pipe and an open Windows handle.
Test budget exhaustion and cancellation between phases.
Use real processes in owned scratch.
Verify the last phase, original exit classification, bounded return, no surviving child and untouched sentinels.
Test Unicode and short path aliases plus a changed directory identity.
Run failing and successful controls beside a failed primary.
Place the executable tests in the runtime partition and demonstrate their actual selection on Windows and Linux.
A failed setup control must not suppress other observations.
Disable the comparison if it exceeds its budget.
Keep the primary gate and diagnostics.

## SLICE-006 · Keep one useful copy of each diagnostic input

**REQ-05, REQ-02 · DEC-02, DEC-03 · QA-06.**
Depends on 002 and 003.
Use two reversible changes with separate before and after measurements.
Do not combine this work with a promotion schema migration.

### A. Change the diagnostic projection, preserve the consumer

The current producer creates the archive in `diagnostic/archives/`.
`prepareFrozenCoreConsumer` also writes the same archive into `seed/archives/` for the producer's npm installation.
The workflow copies that seed recursively into `diagnostic/consumer/`, then copies the content cache.
`scripts/pack-artifact.py` stores individual entries with `ZIP_STORED`.
Different member paths still cost bytes even if the files have the same digest.

The receiving authority `readFrozenCoreInputs` reads the archive from the archive directory.
It reads the declaration and lock from the seed, checks `consumer-fixture.json` and returns the verified archive.
`frozenCoreConsumer.install` materializes that archive at the lock's expected relative path in each new installation.
This makes the transported seed archive the first removal candidate.

1. Inventory the actual ZIP by member path, size, mode and digest.
   Prove the two archive entries are identical.
   Check the external readers and the cache contents independently.
   Preserve the producer's original seed and its preparation checks.
2. Project the verified archive set, consumer receipt, seed declaration, seed lock and required cache content.
   Omit only the verified duplicate seed tarball.
   Fail on unclassified required inputs.
   Keep the manifest, build lock, source originals, nonduplicate records and exact file references.
   Do not replace the two paths with a hard link, junction or symlink.
3. Reopen through the actual downloader, frozen consumer and layout readers.
   Replay on clean runners without a pre-existing global cache or a registry fallback.
   First omit only the duplicate.
   Separately test an empty private cache for v5.
   Remove cache content only if every pin and layout works from the verified archive alone.
   If a reader needs the cache, retain it as an opaque npm-owned input.
   Do not edit its internals.
4. The full `qualification.yml` copies the same seed into a separate consumer transport.
   Keep its existing wire format in this rollout.
   Share a projection helper only when the two input contracts genuinely coincide.
   Any later adoption there must pass `scripts/ci-proof.js`, `scripts/ci-command.js`, the release collector, and the registry and formatter-oracle readers.
   Equal input bytes alone cannot substitute for separate original artifact identities.

### B. Remove an upload only after its last reader is known

The current success path attempts one producer upload and one stock report upload for each recipient.
The latter uses `always()` and `if-no-files-found: error`.
It can produce a secondary error when execution fails before the report exists.
The repository search located these diagnostic output names in the diagnostic workflow.
That does not settle external use.

| Item                                                         | Reader and decision                              | Retention decision                                                                                               |
| ------------------------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Installed diagnostic transport                               | All recipients of one producer generation        | One day, immutable producer ID. Expiry requires a fresh complete run.                                            |
| Local package, SDK and CLI originals                         | Reopened by 003 before the lane passes           | Keep through verification and any eligible comparison. Clean owned scratch afterwards.                           |
| Diagnostic report and layout upload                          | Operator or separately identified machine reader | Use bounded log and job summary if no further reader. Otherwise preserve the exact required subset and lifetime. |
| Full installed, producer and consumer evidence               | Full CI and proof readers                        | Preserve current one-day or 30-day selection according to release and proof modes.                               |
| Shared Markdown workflow, public registry and writer history | Independent contracts and downstream operators   | Preserve their existing policies and identities. No blanket retention edit.                                      |

If there is no remote reader, remove the diagnostic per-lane upload and the now-unread report file.
Keep the diagnostic scope in the final status, the verified local records and the scope-rejection tests.
Keep the existing report function if still used.
Retire a genuinely unused helper with its callers.
Preserve a compatible minimal record under its existing identity until the last external reader migrates.
An unknown reader holds only this removal.
Do not migrate required records into human logs.

**QA-06.**
Compare full and projected ZIPs using the same source, policy, OS, npm, input bytes and retained lifetime.
Test hidden and unexpected members, wrong case, changed locks and corrupt tarballs.
Exercise cache misses, duplicate member paths and partial reruns.
The source and recipient decisions must remain identical in valid and invalid cases.
Confirm both valid layouts and refusal of altered inputs before installation.
With no remaining remote reader and no recovery retries, eight lanes should need one successful upload instead of nine.
Keep actual retry and orphaned upload counts in the measurement.
Rollback by restoring the old producer projection and compatible report upload together with any dependent readers.
Reuse an older original only when still admitted.
Never replace an acknowledged artifact in place.

## SLICE-005 · Decide whether a promotion change is justified

**REQ-05 · DEC-03 · QA-05.**
The default decision is to keep the current writer format.
Measure independently after 001.
Wait for the v5 history and recovery contracts to stabilize before testing a changed representation.
This replaces the original draft's open-ended proposal to deploy compact writers.
The approved planning scope includes the investigation and a decision rule.
Any production format change needs its own accepted amendment.

### What the target actually transfers

`.github/workflows/promote-release.yml` uses separate 90-day directories.
`scripts/release-controller.js` and `scripts/release-effects.js` determine the bytes.

| Role                          | Contents and uniqueness                                                                                | Final reader or reason to keep                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Admission                     | New `admission.json` and the acquired original `qualification.json`                                    | Both writers authenticate admission. An earlier source outside the run may expire or have different custody. |
| npm writer                    | Original `operation.json`, its own `effects.jsonl` and sealed `npm-result.json` when successful        | GitHub writer, completion and history need the original decision and effect state.                           |
| Optional GitHub writer        | Same approved decision bytes when applicable, independent journal and `github-result.json` when sealed | The GitHub result binds the npm result. One service cannot vouch for the other.                              |
| Completion and reconciliation | Original writer contexts, observations, continuation or reconciliation information                     | Read-only verification and signed recovery need phase-specific identities and bytes.                         |

The common whole-file candidate between the two writers is `operation.json`.
Repeated fields in results do not prove an interchangeable file.
Admission's copy of `qualification.json` is a different question about lifetime across runs.
JSON Quality's `scripts/writer-evidence.js` and `scripts/promotion-transfer.js` demonstrate conditional compaction and a standalone fallback.
Do not transplant their custody model, the 98.3% fixture result or a new format into Markdown Quality on that basis.

### Custody and interruption tests

Trace `scripts/promotion-handoff.js` into `scripts/acquire-completion-inputs.js` and `scripts/release-retained-artifacts.js`.
Exercise both authenticated live downloads and signed retained history.
Keep original admission, npm and optional GitHub IDs with their own producing attempts.
Bind repository, source, controller, workflow, run, executing job, phase and role.
Verify decision digest, artifact name, digest, size and member bytes.
Check the appropriate service result against its journal and expected context before the next effect.
Keep the existing rule for equivalent repeated observations of one retained identity.
Reject conflicting observations or reused identities across unrelated producers.

The v5 publication path is a separate regression boundary.
Check `scripts/publication-artifact.js`, `scripts/publication-history-verifier.js`, its live and archive callers and `scripts/release-staging-recovery.js`.
Retain the distinction between an unallocated job followed by a fresh upload and a copied earlier execution.
A different run, phase, prior inventory or receipt must not acquire authority through a matching digest alone.
Do not confuse `scripts/publication-history.js` and `scripts/release-staging-evidence.js` with the promotion completion reader.
Preserve the documented `QUAL-EXT` hold for unavailable historical evidence.
Real historical release readback needs authentic inputs.
Synthetic parity alone cannot clear it.

| Failure point                                    | Required result                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Before the first effect                          | Refuse an incomplete admission. No external mutation.                                                                                 |
| Intent flushed, provider outcome unknown         | Retain the original journal and require existing read-only reconciliation. Never retry a write to create evidence.                    |
| npm sealed, GitHub absent                        | Accept absence only when the operation explicitly omits that writer. Otherwise stop before completion.                                |
| Upload response lost or later attempt relabelled | Authenticate the exact original object and execution. An ambiguous response cannot justify another service effect.                    |
| Live object expired                              | Exercise the existing verified signed-history path in empty scratch. Missing or conflicting originals keep recovery blocked.          |
| Compact dependency unavailable                   | Before emitting a new representation, keep the full original. After emission, require an authenticated, byte-exact restore or refuse. |

Run the existing controller, promotion and history fixtures with independent expected decisions.
Use real files and actual validators.
Substitute only disposable provider responses, clocks and the existing publication-effect test doubles.
Assert zero real writes.
Check the exact member inventory, byte equality, final acceptance decision and original service interaction counts.
Include npm-only, two-writer, interrupted, competing and continued operations.
Test prior-attempt substitution, missing or corrupt originals, expiry and conflicting signed observations.
Require agreement between the live and retained readers on every supported version.
Keep the existing five-minute completion budget.
Count reference lookups and restoration against the actual consuming deadline.

**Decision.**
If the full path is small, duplication is incidental or recovery is unproven, retain full records.
Record the reason and close 005.
If net savings are material against the measured recurring workload, prepare a separate versioned proposal.
Specify the version discriminator, original lifetime, restore limits, member map and failure semantics.
Identify all readers before selecting a writer.
Require legacy full readback, rejection of unknown versions and a reader-first rollout.
Retain existing originals without backfill.
Disable new writes first on rollback and keep readers for every emitted version.
Never shorten historical retention or change publication approval to reach a storage target.

## Measurement and acceptance record

The following read-only observations were collected on 20 December 2026.
They identify which comparisons are possible.
They are not v5 savings estimates.

- The active manual entry was workflow `403730287`.
  The filtered workflow history returned zero manual dispatches.
  There is no observed hosted installed-only baseline in that query.
- [PR run 48036892423](https://github.com/Hadden-Industries/markdown-quality/actions/runs/48036892423) at `d51d7ec3` used 4.0.1.
  Its 31 listed artifacts totalled 144,330,512 bytes.
  Eight installed ZIPs totalled 20,753,612 bytes.
  The consumer ZIP was 25,486,384 bytes.
  The separate WASM verifier ZIP alone was 94,300,898 bytes.
  Its retirement is outside this backport.
- [Promotion run 42696314580](https://github.com/Hadden-Industries/markdown-quality/actions/runs/42696314580) at `c00e7f9e` used 3.0.1.
  Three listed artifacts totalled 15,477 bytes.
  Their roles differ from the current workflow.
  This sample cannot justify a new v5 promotion format.

### Matched comparison

Use an unmodified v5 fixture and the same verified pack bytes in each arm.
If no published baseline exists, compare the two transport projections locally and keep the hosted result pending.
Compare three arms on the same input.

1. A retains the current bundle and reports.
2. B omits only the seed archive copy.
3. C adds the approved report changes to B.

Evaluate cache omission separately.
Repeat with a no-duplication input and a failing recipient.
Keep npm, matrix, inputs, artifact policy, cache temperature and runtime limits fixed for each pair.

Record source and tree, toolchain, package and lock digests, role and producer execution for each arm.
Record artifact IDs, sizes, retention, consuming jobs, transfer attempts, elapsed time and peak scratch.
Compare the verdicts and reconstructed file inventories.
Use [GitHub artifact metadata](https://docs.github.com/en/rest/actions/artifacts) for actual stored sizes, creation and expiry.
Report measured downloads separately from predicted fan-out.
When logs cannot establish a count, mark it unknown.
Never interpret absent data as zero.
Record the material observations in the existing task evidence.
Do not upload a mirror of the logs.

- Stored bytes are the sum of unique provider object sizes, including any surviving recovery objects.
  Equal payloads under two IDs occupy two objects.
  Byte-hours are size times retained hours summed per object.
  Distinguish planned expiry from observed lifetime.
- Removing D bytes from one bundle saves D stored bytes per successful generation.
  Before retries, N complete downloads save N times D bytes.
  Count recipient report savings separately.
  A job-local cache or shared upload does not eliminate each download.
- Inventory a bounded set of members once per immutable input within a decision.
  Hash work grows with bytes read.
  Include directory entries, archive creation, extraction, cache warming and extra installs.
  Scope reuse to immutable bytes.
  Never reuse a successful admission across changed attempts, policy or input identities.
- Preserve the inspected limits in `scripts/artifact-policy.js` and `scripts/pack-artifact.py`.
  They include 2 MiB proof, 512 MiB payload, 1 GiB collection and a 4,096-entry pack limit.
  Both storage and restored size matter.
  Keep the existing size, path, file type and extraction limits.
  Do not disable a limit or silently omit required work to fit.

Require lower stored bytes and projected byte-hours on the duplicate case.
Preserve verdicts and recovery.
Reject unbounded additional work.
Require an explanation for additional downloads, higher peak scratch or longer critical paths before rollout.
A small sample supports only its observed measurements.
No cost or throughput claim follows from artifact count alone.

## Verification and release handoff

The following are planned checks from the target root, not claims that implementation has passed.
Resolve the repository's Python environment, paired producer tools and consumer npm first.
No persistent machine or user settings are required by the plan.

| Check                   | Target and purpose                                                                                                                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 · route              | `npm run check:ci` and `node --test test/workflows.test.js test/governance.test.js test/node-support.test.js test/github-release.test.js` cover entry rules, exact policy and refusal of diagnostic release credit.                                                                            |
| V2 · bytes and attempts | `node --test test/verification-inputs.test.js test/evidence-transport.test.js test/ci-proof.test.js test/ci-lane.test.js` covers clean source binding, substitution, recovery and original attempts.                                                                                           |
| V3 · installed          | `node scripts/verify.js --ci-installed-qualification` under the matched frozen environment below, followed by both layout readbacks. Compare against `node --test test/packaging.test.js test/packed-qualification.test.js` with the same inputs and separate fresh output.                    |
| V4 · observations       | `node --test test/test-outcomes.test.js test/runtime-qualification.test.js test/qualification-evidence.test.js test/generated-windows-job.test.js` plus real hosted runtime process tests.                                                                                                     |
| V5 · recovery           | `node --test test/release-controller.test.js test/release-promotion.test.js test/release-history.test.js test/release-job-artifacts.test.js test/core-only-release.test.js test/publication-history-parity.test.js test/release-staging.test.js` with the existing isolated provider fixtures. |
| V6 · integration        | `npm run check:version`, `npm run check:source`, `npm run check:markdown`, `npm test` and the authorized full project gate via `npm run check:full`. Run the required installed matrix separately.                                                                                             |

For V3 set `MARKDOWN_QUALITY_FROZEN_ARCHIVES` and `MARKDOWN_QUALITY_FROZEN_CONSUMER` together to the admitted directories.
Use the pinned absolute `MARKDOWN_QUALITY_CONSUMER_NPM`, preserve `MARKDOWN_QUALITY_PRODUCER_NODE` and `MARKDOWN_QUALITY_PRODUCER_NPM` as a pair, and allocate a fresh `MARKDOWN_QUALITY_ACCEPTANCE_EVIDENCE`.
Leave `MARKDOWN_QUALITY_ACCEPTANCE_LAYOUT` unset for acceptance.
Keep `NODE_QUALIFICATION_MATRIX` equal to the canonical policy when required.
Do not inject historical archive inputs into the current route.
Confirm actual test-file selection and required subtest outcomes.
`npm test` without frozen inputs takes the source-test route.
Its success cannot replace V3.

### Checkpoints and rollout

1. **001 · V2 and V3.**
   Freeze the integration baseline and record the real positive and negative outcomes.
   Preserve the earlier draft's requirements and link any accepted amendment to its prior identity.
2. **002 · V1 and V2.**
   Exercise dispatch fixtures and the provider join.
   Keep the main-only guard until 003 is ready.
   **003 · V2, V3 and V4.**
   Prove rejection on a missing layout and a late failure.
   Update `docs/release-templates/ci-trust.md.in` and `docs/release-templates/release-operations.md.in` with the operator route and evidence boundaries.
   Use `scripts/release-documentation.js` and the existing version projection to keep the rendered documents consistent.
   Review the projected diff for unrelated changes.
3. **004 · V3 and V4.**
   Demonstrate failure isolation and bounded cleanup on both systems before enabling the comparison by default.
   Preserve the original acceptance checks if the comparison is unavailable.
4. **006 · V2, V3, V4 and V6.**
   On an authorized branch, observe a positive full diagnostic and a deliberate test-only failure.
   Observe a recipient-only retry without changing the commit.
   Compare the exact provider records and stored bytes.
   Keep production mode unchanged.
   Use local provider fixtures for expiry and interruption unless genuine historical evidence is available.
   Do not delete live artifacts to force an expiry case.
5. **005 · V5.**
   The release custodian records retain-full or the prerequisite evidence for a new proposal.
   This decision cannot block the diagnostic-only delivery.

Use the project's plan and slice commit procedure once implementation is authorized.
Keep detailed signed checkpoints and unrelated changes separate.
Review the complete affected range after corrections.
Require an actual diff read and verdict before crediting review.
Use the project's existing final assurance sequence after normal review findings are resolved.
Record any unavailable assurance or hosted evidence as pending.
Do not use a successful diagnostic to clear the v5 completion plan, a release hold or a historical restore requirement.

### Stop and recovery rules

Stop on privilege drift, false success, stale source selection or an unaccounted consumer.
Missing recovery bytes or unconfirmed process cleanup also stop the affected rollout.
Return the diagnostic entry to main-only if necessary.
Retain the earlier full transport until its replacement is proven.
A revert can stop future execution but cannot undo a provider mutation or recover deleted evidence.
No such effect is needed to validate this plan.

For a reproducible package failure, preserve the original failing gate.
Give the product maintainer the SHA, archive and lock digests, runtime and first failed boundary.
Include the independent control, bounded observations and uncertainty.
Do not change the product or its normal fixtures to obtain a passing workflow.
If a controlled experiment cannot separate environment and product, label the cause unresolved.

**Readiness.**
The diagnostic design is ready for reconciliation and the 001 experiment after the edit hold and authorization clear.
No external action is approved.
No package or promotion format decision is required to begin the read-only inventory.
A newly discovered external report consumer defers the relevant removal only.
Reopen decisions on changed package families, trust boundaries, retention obligations or recovery semantics.
