# Package filesystem security remediation

## Current direction

Planning revision 3, 30 November 2026.
The owner amended DEC-001 after the local-consumer benchmark to preserve the existing default for ordinary Markdown reads.
The requested outcome is a package that reads only authorised inputs, stops admitting file changes after cancellation, and can account for document copies and evidence through cleanup.
A caller must be able to tell which files actually changed.
The plan covers the cumulative filesystem audit.
Implementation, HISEW baseline admission and release are separate undertakings.

Markdown Quality was inspected at `b7927e84c8131bab3cdb5f4898a23f3530a7752b` on `three-oh-five`, version 3.0.4.
The private source report is `package-path-audit-b7927e84.md`, SHA-256 `9ffb7bc9dfb2889b9099fa65f1712b3c9d03ae18cf653f6fc5f5b250b7c404b3`.
Its inspection covered the 57 JavaScript modules, observer, invoked Snapper modes and locked direct dependency archives.
The report and its predecessor observations establish source behaviour.
An arbitrary outside-file overwrite, disclosure to another account and actual post-termination residue remain unverified.

The governing planning method was inspected at `ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2`.
The source skill was available in the adjoining checkout.
This Codex session exposed no installed HISEW launcher for a live Store status check, so current worktree applicability, an active execution and an accepted snapshot are unverified.
This file is a planning handoff.
The October remediation snapshot covered different alerts and gives this draft no implementation or release authority.
[Planning method](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2/skills/hadden-industries-plan-software-change/SKILL.md) · [Engineering principles](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2/method/engineering-principles.md) · [Earlier remediation baseline](consolidated-security-remediation-plan.md)

### Owner decisions

The owner settled DEC-001 through DEC-003 on 30 November 2026.
The later DEC-001 amendment supersedes revision 2's proposed default refusal.
An ordinary check allows hard-linked Markdown reads unless a trusted caller explicitly requests single-link inputs.

| Decision                               | Selected product contract                                                                                                                                                                                                                                           | Acceptance boundary                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DEC-001 · Hard-linked document content | Allow otherwise admissible hard-linked Markdown in ordinary read-only checks when `allowHardLinkedDocumentReads` is omitted or `true`. Explicit `false` refuses a multiply linked selected document or permitted Markdown dependency before its first content byte. | The setting applies only to check-mode document content. Repair targets and qualification retain single-link admission. Control files keep their separate trust policy.           |
| DEC-002 · Existing mounts              | An intentionally mounted subtree remains eligible beneath an operator-controlled root. The root may itself be a mount.                                                                                                                                              | The operator owns the namespace and permissions. Use a stable private input view without external aliases when physical storage isolation is required.                            |
| DEC-003 · Concurrent writers           | Ordinary in-place repair retains its cooperative-filesystem guarantee with stronger checks at reads and commits, cancellable admission and truthful partial effects.                                                                                                | A hostile writer able to rearrange the live namespace remains outside this guarantee. SLICE-007 qualifies the cooperative path on Windows and Linux, including its measured cost. |

At the inspected 3.0.4 revision, `readDocument` checks that the opened handle represents a regular file.
Its check-mode path imposes no link-count restriction.
Cross-document dependencies use that reader.
For a selected physical repair target, `readMember` currently reads the document and then rejects a link count other than one.
DEC-001 preserves the check default and introduces a compatible way to request stricter reads.
Moving the repair refusal before payload access remains a separate fix.
Existing ordinary callers need no migration for the read default.
[Document reader](../../src/documents.js) · [Check and repair dispatch](../../src/operation.js) · [Dependency reader](../../src/link-graph.js) · [Selection contract](../consumer-guide.md#selection-boundaries-and-omissions) · [Compatibility policy](../support-and-release.md#compatibility-and-versioning)

### Risk and authority

Proposed HISEW route **R2**.
Maksym Shostak is the accountable maintainer.
The implementation owner integrates the slices, an independent verifier owns the behavioural oracles, and security and platform reviewers assess the frozen change across Windows and Linux.
The maintainer owns compatibility decisions, release disposition and any residual risk.
[Security policy](../../SECURITY.md) · [HISEW risk routes](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2/method/risk-routes.md)

The present route triggers are persistent file changes, filesystem authorisation, sensitive document bytes, public contracts, cross-process and cross-system workflows, concurrency, availability/performance and difficult reversal.
Disclosure or an already committed user-file change cannot be undone by reverting source.
The available evidence establishes no financial, safety-critical, regulatory, critical-infrastructure or externally mandated controlled-assurance trigger.
The implementation route record should bind these judgments and the sensitive scopes `trust-boundary`, `input-limits` and `availability` to the accepted undertaking.
Reassess if a regulated consumer, a stronger isolation contract or a new privileged component changes the assurance obligation.

At an authorised implementation start, inspect the actual installed engine and worktree, settle the exact UTF-8 plan/requirements bytes and their digest with the owner, and use the selected route's source snapshot, behaviour acceptance and change-specific obligations.
Keep the accepted source revision, candidate, original receipts, review dispositions and limitations together.
The plan file, prior audit and ordinary command output each have a different evidentiary role.
A HISEW receipt requires actual admission by the active engine.
Use the existing checkout and separately authorised Git, environment, review and delivery scope.
[Engine invocation](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2/method/engine-invocation.md) · [Verification obligations](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2/method/verification-obligations.md)

## Scope and design ownership

| Audit item                                                                                                          | Disposition in this plan                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency, configuration, profile and repair-member rereads lose ancestor admission or their original byte ceiling | Repair the complete read lifecycle in SLICE-001, including originally absent inputs and multiple writes.                                                                |
| Local-link spelling and existence checks can observe protected directory metadata                                   | Enforce the document policy before filesystem observation in SLICE-002. Keep legitimate excluded dependency reads.                                                      |
| Hard links share file content across names, and repair currently reads before refusing                              | Preserve ordinary reads by default. Enforce explicit check-only refusal and role-specific single-link admission before payload access in SLICE-003.                     |
| CLI cancellation can leave physical repairs running or lose a truthful partial result                               | Carry cancellation through the real CLI, commit decision and output in SLICE-004.                                                                                       |
| Killing a bounded or observer-owned check can leave private native copies                                           | Give cleanup to a surviving owner or use the existing stdin path in SLICE-005.                                                                                          |
| Qualification staging and evidence inherit destination permissions, and report/log I/O uses pathnames               | Harden creation, writing, readback and projection in SLICE-006. Keep successful originals and attributable failure evidence.                                            |
| Bind mounts, mutable ancestors and remaining pathname-based replacement operations                                  | Preserve deliberate mounts and strengthen the cooperative observation and publication boundaries under DEC-002/003 in SLICE-007.                                        |
| Report comparison covers selected bytes while dependency content can affect diagnostics                             | Preserve the historical comparator and qualify stronger equivalence claims in SLICE-008.                                                                                |
| External Git metadata/tools, private temp storage, native config, host observation and trusted output roots         | Preserve these explicit capabilities. Prove ordinary Markdown cannot select a tool, output root or extra reader. Cover them in SLICE-005 through SLICE-009.             |
| Installed dependency drift, missing exact published archive, package/CI/consumer evidence                           | Qualify a freshly built, immutable candidate tuple in SLICE-009. Historical tarballs, cache hashes and passing source tests do not establish deployment or publication. |

**Shared authority.**
The consumer-root and selection modules own namespace decisions.
The regular-file and bounded-reader modules own handle observations and byte admission.
The operation owns write selection and per-file status.
The supervisor owns process lifetime.
The qualification driver owns its separate input and output roots.
The report schema and validator own public result meaning.
Share decisions at these seams across CLI, SDK, workers and the observer.
Preserve intentional independent validation at a process, language or evidence boundary, and cover those paired implementations with the same outcomes.
The source locations below are predicted edit seams.
Private function names and file splits remain implementation choices.
[Public exports](../../src/quality.js) · [File admission](../../src/regular-file.js) · [Qualification contracts](../centralized-contracts.md)

**Preserved behaviour.**
A selected root can be a checkout subdirectory.
Maintain Git worktree/submodule discovery, non-Git fallback, explicit lists, canonical logical paths, per-file repair and exits 0/1/2.
Keep the distinction between authored selection exclusions and hard operational directories.
A permitted unselected document can supply a link dependency.
Only selected files can be written.
Logical requests return supplied or transformed buffer bytes.
Previews and bounded requests have zero checkout writes.
Explicit unlimited resource policy changes eligible ceilings only.
The caller owns its OS permissions, trusted installation, executables and cross-user access decisions.
This change introduces no new hosted service, identity system, global environment setting or automatic cleanup of other runs.
[Consumer guide](../consumer-guide.md) · [CI trust decision](../ci-trust.md)

## Delivery slices and proof

Each slice below has a requirement, an acceptance condition and an independent quality scenario.
The proposed decisions identified from DEC-004 onward apply established policy and engineering practice.
They do not require separate owner interviews.

### SLICE-001. Retain authority and limits through freshness checks

**REQ-001 / DEC-004.**
A file read at final admission must be authorised and bounded to the same extent as its initial read.
Carry the authorised root, canonical member, role, observed presence, handle identity where available, admitted length, digest and effective role-specific ceiling across the observation.
A missing default remains absent only under its original admissible parent chain.
An explicitly named missing control file remains an error.
Keep these details private to the operation.

Use the existing selection, path and descriptor checks before rereading.
Check identity and size on the opened object, enforce the captured ceiling while reading, and compare the digest of exactly the bytes consumed.
Use incremental hashing when no content is needed.
Preserve configuration bootstrap authority, profile byte bounds and document bounds independently.
A recorded length can reject growth even under an explicitly unlimited policy.
Repeated verification of the same admitted input does not double-count that document against the logical batch allowance.
Preserve the distinct Windows path-versus-handle identity treatment already encoded by the regular-file reader.
[Configuration](../../src/configuration.js) · [Execution profiles](../../src/execution-profile.js) · [Link dependency capture](../../src/link-graph.js) · [Reverse dependency capture](../../src/normalize-batch.js)

**AC-001 / QA-001.**
Unchanged present and absent inputs complete with their prior verdicts.
A changed identity, length, digest, link status or parent admission fails at the proper barrier, including equal bytes on a different object when identity is required.
Finite and deliberately unlimited configurations remain distinguishable.
Independently record file identity, bytes consumed and user-file bytes in bounded fixtures.
Check the zero-write outcome before the first replacement, plus the exact completed prefix if a later barrier fails.
Exercise ordinary checks, zero/inspect paths that recheck policy, normalisation and multi-file repairs.
[Resource tests](../../test/resource-limits.test.js) · [Link tests](../../test/local-links.test.js) · [Operation barriers](../../src/operation.js)

### SLICE-002. Apply the protected-directory rule before link metadata access

**REQ-002 / DEC-005.**
A link, image, definition, fragment check or reverse-reference pass may expose only admissible file metadata.
Apply the operational-directory decision during resolution, before listing, opening or inspecting a protected directory or any of its children.
Resolve spelling within authorised ancestors.
A missing, linked or differently spelled protected target must not disclose child names, existence or canonical spelling.
Keep the authorised private qualification-policy reader distinct from document and link lookup.

Reuse the operational-boundary owner and existing link parser.
Apply the rule to decoded components, actual filesystem spelling and case aliases where the platform treats names as identical.
Preserve independent names on a case-sensitive filesystem, same-document fragments, legitimate case diagnostics and ordinary excluded-but-readable dependencies.
A glob exclusion is a selection decision, not a confidentiality policy.
[Operational boundaries](../../src/operational-boundaries.js) · [Link lookup and spelling](../../src/local-links.js) · [Document selection](../../src/documents.js)

**AC-002 / QA-002.**
Checking a protected target yields the same appropriate refusal or diagnostic regardless of its contents.
An independent observation of filesystem calls confirms no metadata or bytes were requested below the protected boundary.
Published in-scope links, headings, excluded dependencies, root-relative policy, Git inventory accounting and trusted overlays still work.
Exercise both main and worker paths on the supported filesystems.
[Link tests](../../test/local-links.test.js) · [Selection tests](../../test/central-selection.test.js)

### SLICE-003. Make single-link admission optional for ordinary document reads

**REQ-003 / DEC-001.**
Ordinary `check` accepts otherwise valid regular Markdown regardless of link count by default.
The same policy applies to permitted disk dependencies of physical and logical checks.
A trusted caller can require a single link before the first content read.
A supplied logical buffer is already caller data.
During physical or logical repair, preview and reverse-reference processing, keep disk inputs single-link.
Configuration, profiles, runtime declarations, qualification, staging, evidence and executable admission retain their own trust decisions.
Metadata-only inspection gains no permission to read contents.

**Proposed setting.**
Expose one boolean, `allowHardLinkedDocumentReads`.
Omission and explicit `true` are equivalent for ordinary checks.
Explicit `false` selects single-link-only document reads.
Preserve the proposed CLI flag `--allow-hard-linked-document-reads` for explicit `true` and add `--reject-hard-linked-document-reads` for `false`.
Both flags set the same value.
Reject a check invocation that supplies both.
For `runQuality` the SDK boolean belongs to the trusted caller.
For `executeQualityRequest` it belongs in the separate trusted options argument and is bound into the package-owned worker frame.
A logical `check` uses the same trusted authority.
Document bytes, the raw request envelope, discovered project configuration/profiles and candidate data cannot change that policy.
Operators who require single-link inputs can persist the restrictive flag in their trusted launcher or CI job.
[Runner admission](../../src/execution.js) · [CLI admission](../../src/cli-admission.js) · [Control ownership](../centralized-contracts.md#one-trusted-execution-profile)

Resolve the permissive default only when reading ordinary check-mode document content.
With the option omitted, other operations follow their own admission rules.
Reject an explicit `true` for write, preview, inspect-only or qualification invocations before consuming file contents.
Under either check policy, root, ancestry, regular-file identity, byte-limit and freshness checks still apply.
Capture the link count and effective policy with the initial handle observation and preserve them at recheck.
Use the descriptor's existing `fstat` for the link-count decision.
Keep the stricter per-role readers and their operational refusals.
Bind the check policy at the trusted invocation and preserve schema 5 records and historical configuration digests.
[Document reader](../../src/documents.js) · [Regular-file checks](../../src/regular-file.js) · [Repair admission](../../src/operation.js)

**AC-003 / QA-003.**
For a stable multiply linked selected member and a separate multiply linked Markdown dependency, the same ordinary check with omission and with explicit `true` yields identical diagnostics, dependency reporting, exit and unchanged source bytes.
With explicit `false` either multiply linked input is refused before any of its content is read.
Verify that single-link controls still succeed in all three cases and that untrusted input cannot relax an explicit `false`.
Physical repairs and their previews still refuse a multiply linked target on omission, and an explicit `true` cannot authorise repair or qualification.
Cover both CLI spellings, conflicting flags, direct SDK, bounded runner, logical check dependencies and changed link counts at recheck.
Document the preserved default and how a caller can require single-link reads.
Compare both policies through the real caller during candidate qualification.
[Quality tests](../../test/quality.test.js) · [File-handle tests](../../test/regular-file.test.js) · [Runner tests](../../test/execution.test.js)

### SLICE-004. Make a handled cancellation authoritative for physical CLI repair

**REQ-004 / DEC-006.**
Carry the CLI's existing abort signal through in-process `format` and `normalize`.
Stop admitting new replacements once cancellation is observed.
Let the event loop process a pending signal between file commit decisions.
Check again before committing a prepared replacement and clean up its owned temporary file on refusal.
The completed rename is the commit point.
Record its path immediately.
Preserve the successful prefix and every remaining file's actual state.
The package cannot promise a final receipt after the entire writer or host disappears.

Use the existing per-file replacement guard, result schema 5, operational `CANCELLED` failure and bounded output helpers.
Deliver the real partial result on a usable sink even when the work signal is already aborted.
Preserve the single output-frame contract once delivery has begun.
A cancellation after the last completed commit cannot erase its effects.
Distinguish a failed delivery from a failed write.
No durable journal or batch rollback is needed for this contract.
[CLI dispatch](../../src/cli.js) · [Replacement](../../src/replacement.js) · [Output](../../src/cli-streams.js) · [Result validation](../../src/result-validation.js)

**AC-004 / QA-004.**
Cancellation observed before the first commit gives zero changed files.
After a committed prefix, the filesystem, `writtenPaths`, pending/refused records and exit 2 agree.
An uninterrupted repair still converges and a second run is idempotent.
Exercise one real physical invocation per repair mode, an actual delivered signal on hosts that support it, a portable control-boundary check on both platforms, and broken or already-started output.
Use independent before/after file bytes as the primary oracle.
A conditional signal skip cannot establish signal delivery on that platform.
[Cancellation tests](../../test/execution.test.js) · [Partial writes](../../test/replacement.test.js) · [CLI output tests](../../test/cli-community.test.js)

### SLICE-005. Give temporary Markdown copies a surviving cleanup owner

**REQ-005 / DEC-007.**
Grouped native checks may write private document copies only where an owner outside the relevant termination boundary can account for them.
For an owned bounded request, establish a private per-request location and retained creation identity before sending any payload.
Pass only the required capability through the package's trusted internal frame.
The supervisor settles descendants, removes only its recorded files and reports incomplete cleanup as an operational failure.
Ordinary in-process operation retains its existing private staging and stdin behaviour where ownership is sound.

Prove ownership separately for the public bounded runner and inherited qualification.
On Linux the observer normally survives termination of the sample group.
On Windows the observer itself belongs to the Job it may terminate.
An arbitrary inherited runner has no outside-owner handshake.
Select the existing stdin path **before payload creation** wherever no surviving owner or reliable descendant settlement can be established.
Preserve the error from an already admitted native group.
Never rerun it as stdin after failure.
Bind cleanup to creation-time identities, including config files and recognised input names.
Directory scanning by prefix or adopting the identity found during final cleanup cannot establish ownership.
[Runner](../../src/execution.js) · [Native checks](https://github.com/Hadden-Industries/markdown-quality/blob/a0c0510ffc0474f28719ec81f6c93b1cf5bca3d0/src/native-checks.js) · [Staging](https://github.com/Hadden-Industries/markdown-quality/blob/a0c0510ffc0474f28719ec81f6c93b1cf5bca3d0/src/native-staging.js) · [Observer](../../assets/qualification/observe.py)

**AC-005 / QA-005.**
For a multi-document run, independently observe actual staging or the pre-payload fallback, child/descendant settlement, and the supervisor-owned directory after success, cancellation, timeout, overflow and native error.
No accepted cleanup-success result may leave private document copies.
An unrelated entry survives unchanged, and a lost identity yields a truthful failure.
Normal grouped and stdin output must agree on diagnostics, order, exit and file bytes.
Retained qualification evidence has its own lifecycle.
Power loss and termination of every possible owner remain explicit limits.
[Staging tests](https://github.com/Hadden-Industries/markdown-quality/blob/a0c0510ffc0474f28719ec81f6c93b1cf5bca3d0/test/native-staging.test.js) · [Native parity](https://github.com/Hadden-Industries/markdown-quality/blob/a0c0510ffc0474f28719ec81f6c93b1cf5bca3d0/test/native-checks.test.js) · [Observer tests](../../test/qualification-observer.py)

### SLICE-006. Protect qualification outputs from creation through readback

**REQ-006 / DEC-008.**
Make newly owned raw staging, observer and compact projection roots private before their first payload.
Reuse the existing POSIX owner-permission and Windows current-SID ACL mechanism, adapted to persistent evidence and cross-process inheritance.
Preserve the caller's existing parent directory.
Candidate, trusted and output roots stay disjoint, and output creation stays exclusive.
On failure to establish privacy for retained outputs, stop before copying.
Stdin fallback belongs only to optional temporary native staging.

Reuse the bounded, single-link evidence reader for JS readback and projection, and enforce the same contract in the separately shipped Python observer.
Protect request, window, sample receipts and both logs at their actual create/open/read boundaries.
Bind size, regular type, single link, containment and identity to the same opened object.
Validate each sample index against its expected position and derive the receipt location from that validated index before opening it.
Hash and parse the same bounded bytes.
Create output exclusively or publish a completed owned file within its validated private directory.
Private output permissions apply to new evidence and scratch.
User documents retain their admitted ownership and mode.
Preserve the original successful bytes, failed-prefix/truncation metadata, manifests, retention and the authorised upload reader.
Losing permission or identity must remain visible.
Existing historical evidence is read using its versioned contract, with no bulk permission rewrite or deletion.
[Staging](../../src/candidate-staging.js) · [Qualifier](../../src/qualification.js) · [Sample runner](../../src/qualification-runner.js) · [Evidence projection](../../src/qualification-evidence.js)

**AC-006 / QA-006.**
The same runner account can create, read and project evidence on both systems.
Independently inspect effective POSIX permissions or Windows ACL inheritance before payload writes and on retained children.
A changed or oversized report fails bounded admission before its contents can affect a verdict.
Original success files remain byte-identical, failed oversized logs retain their allowed prefix and original length, and private Markdown stage content stays out of uploaded projections.
Validate with real filesystem/evidence consumers and retain the existing 7/14/30-day hosted retention semantics.
[Projection tests](../../test/qualification-evidence.test.js) · [Qualification tests](../../test/qualification.test.js) · [Evidence contract](../centralized-contracts.md)

### SLICE-007. Establish the supported root boundary at the actual effect

**REQ-007 / DEC-002 / DEC-003.**
For the accepted ordinary contract, revalidate admitted ancestry at sensitive reads and final replacement.
Use already-open handles for content, mode and sync where supported.
Verify the originally created temporary object and its parent before publication or cleanup.
Where a pathname operation remains, describe its actual observation window.
A rooted name cannot establish who authorised a mounted subtree.
The operator must control that namespace for the ordinary contract to apply.

Preserve explicit host Git/Python bindings, enclosing Git metadata, the installation-relative native formatter and private scratch.
The SDK's top-level Git executable option is an operator capability.
The ordinary logical-document envelope accepts only its documented data fields.
A less-trusted request must pass through that data boundary, with host-selected tools, selection roots and write authority supplied separately.
Test that candidate data and reported paths cannot configure a child executable or output root, alongside a positive test of the legitimate external Git binding.
No new identity service or global executable allowlist is required.
[Host Git binding](../../src/host-git.js) · [Public runner admission](../../src/execution.js)

Exercise root-relative selection, legitimate mounted subtrees and per-file replacement through the supported OS interfaces.
A same-filesystem volume-number comparison does not establish mount identity.
Ordinary operation has no default mount prohibition.
The observed parent and created-file identities must remain valid at each cooperative boundary, and a detected change triggers the existing operational failure and write accounting.
A future guarantee against hostile live mutation would require a new owner decision and separate platform feasibility work.

**AC-007 / QA-007.**
Use a representative real selection, dependency read and guarded physical replacement on Windows and Linux.
Independently observe the namespace, file identities, bytes, committed prefix and cancellation result on disposable data.
Confirm a deliberately mounted in-root subtree is usable where the OS and operator permit it, including a mount used as the root.
Confirm unrelated outside names and disallowed redirects stay refused.
Measure the original versus strengthened observation and commit paths on local consumer inputs, including one changed file and a sparse batch.
Report checkpoint and filesystem costs separately.
A private read-only snapshot proves only the read claim.
No new native helper, mount ban or hostile-directory write guarantee is part of this change.
[Node filesystem API](https://nodejs.org/download/release/v22.13.0/docs/api/fs.html) · [Linux path resolution](https://man7.org/linux/man-pages/man2/openat2.2.html) · [Windows reparse policy](https://learn.microsoft.com/en-us/windows/win32/fileio/reparse-points-and-file-operations)

### SLICE-008. Keep report and dependency-evidence claims precise

**REQ-008 / DEC-009.**
Preserve comparison schema 3, historical result schemas 1–5 and the selected-file digest preimage.
Report paths and caller-supplied identities remain data.
Make clear in the consumer and maintainer contracts that selected-file equality does not establish equality of unselected dependency bytes or existence-only link observations.
Trace each consumer that actually asserts stronger equivalence.
Where needed, project the relevant file identities from both independently verified frozen input manifests.
Compare the union of observed content dependencies against both originals or report insufficient evidence.
The whole-stage digest includes directories and the policy overlay, which may legitimately differ between checker versions.

**AC-008 / QA-008.**
Historical comparisons still return their defined selected-file result.
A change in an unselected dependency cannot produce a stronger claim of equal inputs without independent byte evidence.
A valid comparison across different policy overlays remains possible.
Missing historical evidence stays explicitly unavailable.
Do not reinterpret an old digest or backfill records from current checkout bytes.
If no current consumer asks for stronger equivalence, the contract clarification and regression are the complete change.
A new public stronger comparator would be a separate feature decision.
[Comparison](../../src/report-comparison.js) · [Dependency capture](../../src/link-graph.js) · [Evidence manifests](../../src/qualification-evidence.js) · [Comparison tests](../../test/report-comparison.test.js)

### SLICE-009. Qualify one candidate and hand off the actual evidence

**REQ-009 / DEC-010.**
Reconcile the original source, lock, current runtime manifest and frozen core/Windows/Linux package tuple.
At audit time the local ESLint and ESLint Markdown installs were older than the committed lock, although all 12 cached direct archives and both local native executables matched their respective pins.
Retained local core tarballs were 3.0.0 and 3.0.2.
Prove the new candidate with its actual installed bytes and identities.
Use existing frozen archive, distribution, recipient and native qualification consumers.
When shipped docs change, edit their owning release templates and regenerate the projections through existing tooling.
Select release classification from the accepted observable changes.
Existing published archives and historical receipts remain immutable.
[Core packaging](../../scripts/core-package-stage.js) · [Package qualification](../../scripts/qualify-runtime.js) · [Promotion contract](2026-11-16-release-artifact-promotion.md)

**AC-009 / QA-009.**
Demonstrate the accepted scenarios on the actual installed package family across the repository's Windows and glibc Linux x64 matrix, with the existing exact Node floor, compatibility pins and reference producer.
Compare installed CLI and SDK results, operational failures and legitimate repairs with independent filesystem originals.
Retain candidate identities, platform outcomes, omissions, private cleanup evidence and qualified scope.
A missing platform, a mismatched install or a skip of a required case stays open.
The existing release pipeline owns hosted and public-recipient claims when those actions are separately authorised.
[Node policy](../../assets/node-support.json) · [Supported platforms](../support-and-release.md#supported-runtimes-and-platforms) · [Installed CI lanes](../../.github/workflows/qualification.yml)

## Local performance measurements

On 30 November 2026 a planning benchmark used 11 local consumer repositories, including OwlAPI and WebVOWL.
Their root package manifests declare Markdown Quality and a check command.
The read and repair workloads used frozen local Git objects for 672 selected regular Markdown documents totalling 11,175,249 bytes.
Each corpus used its committed include/exclude policy.
The selected path sets also agreed with an independent Git index/pathspec check at acquisition.
This is a Windows/NTFS filesystem experiment on Node 26.13.1.
It measures the proposed operations before package implementation.
The retained raw measurements predate the DEC-001 amendment.
The `current` control already permitted hard links.
The `strict` and `allowed` treatments below are identified by behaviour so their numbers remain comparable across the change in default.

| Workload across the 11 consumers                                              |                         Median paired difference | Interpretation                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | -----------------------------------------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DEC-001 · Explicit single-link restriction (`false`, measured `strict` arm)   |                                        −32.84 ms | Two identical control reads differed by 28.21 ms in the median. The paired differences span both signs. A speed gain or dependable wall-time penalty cannot be inferred.                                       |
| DEC-001 · Allow hard-linked reads (omitted or `true`, measured `allowed` arm) |                                        −28.40 ms | Both policies use the existing handle stat. The isolated field check measured +2.03 ns/file for allowing reads and +2.24 ns/file for single-link-only reads, within the 6.75 ns/file repeat-control variation. |
| DEC-001 · Additional before/after leaf identity checks                        | +17.43 ms across 672 opens with strict admission | With permissive admission, the same identity checks measured +18.99 ms. The absolute repeat-control difference was 15.78 ms.                                                                                   |
| DEC-003 · One strengthened freshness reread of every selected file            |                                       +233.07 ms | All eight paired blocks were slower, by 205.93–424.75 ms. The actual operation checks its observed inputs, whose population depends on the request.                                                            |
| DEC-003 · Guarded replacement of one changed file in each repository          |                        +6.18 ms across 11 writes | All eight blocks were slower. A cancellation checkpoint alone measured +1.93 ms.                                                                                                                               |
| DEC-003 · Guarded replacement of up to twelve changed files per repository    |                      +61.05 ms across 123 writes | About 0.50 ms per changed file and +14.40% for this replacement phase. The paired delta was positive in all eight blocks. The checkpoint-only variant measured +8.95 ms.                                       |

Eight paired blocks ran in separate Node processes with warmed inputs and balanced treatment order.
Two identical controls were included in the admission and replacement comparisons.
Read outcomes were checked against SHA-256.
Physical samples applied the same approved one-byte change to private copies, verified each postimage and restored the original outside timing.
The cooperative variant added an event-loop checkpoint, retained and rechecked parent and temporary identities, and used handle-based permission setting.
Acquisition, parsing, native formatting, result delivery and setup/restore time were outside these measurements.

A second eight-block experiment used actual file metadata at the same 672 selected local paths.
All were present and single-link in every block.
A separate private two-name fixture exercised the expected allow and pre-read refusal outcomes.
Two consumer checkouts advanced before the metadata supplement.
The primary file-byte and write samples remain bound to their original commits.
The private evidence bundle `benchmark-20261130-q1-q3` contains the corpus commits, manifest hashes, per-consumer results, all block values, measurement code and cleanup checks.
Its report `BENCHMARK.md` has SHA-256 `c546928030834d8ea6d3f934505715d31cb1d3ed44f0f0ba773afc31b62638b1`.

**Implementation consequence.**
Use the opened descriptor's existing link count in SLICE-003.
In SLICE-001 and SLICE-007, measure how many ancestry walks and dependency rereads occur at each write barrier.
Share observations only within a proven validity interval.
The measured cost is grounds to profile repeated work, and preserves the accepted admission and cancellation requirements.

**Candidate proof still due.**
Compare a real baseline and candidate on identical locked dependencies and private copies of the frozen local inputs.
Exercise omitted, explicit `true` and explicit `false` CLI/SDK check cases, one-file and sparse physical `format` and `normalize`, a no-change second pass and the bounded runner.
Verify selected paths, outputs, expected refusals, write accounting and memory separately from elapsed time.
Repeat the existing Windows/Linux qualification and capture timings for the actual altered entry points.
The planning measurements establish neither full-package latency nor release-budget compliance.

## Ordering, proof and handoff

SLICE-001 precedes the shared content admission in SLICE-003 and the affected portions of SLICE-006/007.
SLICE-002 and SLICE-004 can be developed independently of each other.
SLICE-005 and SLICE-006 share the private-directory establishment decision, while cleanup and evidence retention remain separate.
Assign one integration owner for that shared code.
SLICE-008 can use the current verified manifest contract independently.
SLICE-009 follows the integrated candidate.
The accepted product branches are closed.
Proof design can proceed during implementation once its requirements baseline is admitted.
Shared edits to operation, reader or result ownership are sequenced at integration.

**Proof cadence.**
First exercise the affected real entry in an authorised isolated environment using dummy data, trusted installed tools, bounded filesystem instrumentation and original bytes, actual mode/ACLs and process observations.
Test doubles may hold a controlled commit barrier or simulate an unavailable provider.
They cannot establish OS containment, signal delivery, descendant quiescence, DACL inheritance or package integrity.
Each slice claims only the property its oracle measures.
Select focused files from the links in its section.
For example, `node --test test/replacement.test.js test/execution.test.js` covers the existing replacement and execution families once their missing criteria have been added.

Use `npm run check:affected -- --base <full-base-commit> --list` to inspect actual scope, then use the maintained affected selection and `npm run check:source` as appropriate.
The repository's full fallback includes changed documentation and boundary files.
Qualify the frozen candidate once using `npm run check:full` and its binding platform and installed-package obligations.
The source-only runner and the direct performance harness cover different claims.
These are verified command declarations, not passing results for this plan.
[Affected runner](../../scripts/affected-tests.js) · [Verification runner](../../scripts/verify.js) · [Test inventory](../../scripts/verification-suites.js) · [Test impact declarations](../../.test-impact.json)

**Work and resource proof.**
Revalidating all dependencies at every required write barrier can multiply bytes read by the number of changed files.
Stream digests, reuse immutable inputs only within a proven lifetime, and count actual opens, bytes, native launches and retained copies through the public entry.
Keep existing finite limits and explicit `null` semantics.
Preserve existing six-observation corpus gates, 30,000 ms and 512 MiB under their defined measurement.
That harness calls the direct installed SDK.
Separately compare the changed bounded CLI and inherited qualification routes on both platforms with the same corpus and semantic oracle.
A faster helper, guessed ceiling or timing from a different caller does not qualify a route.
If the proven private route misses an accepted gate, compare stdin and safe batching, then reopen only the unresolved capacity/ownership tradeoff.
[Performance contract](../performance-qualification.md) · [Performance observer](../../scripts/qualify-performance.py) · [Measured SDK entry](../../scripts/performance-check.mjs)

**Rollout and recovery.**
Exercise a small private fixture through both operations before the installed matrix, and distribute only an exact reviewed candidate under existing release authority.
Observe actual changed/pending file counts, clean or uncertain process settlement, cleanup failure, output privacy, admitted input sizes and comparison claim scope.
Keep document content, unnecessary absolute paths, secrets and ambient environments out of diagnostics.
Abort promotion for a boundary failure, unknown write disposition, unsuccessful private cleanup, a required skip or incompatible historical output.
A source reversion can stop further rollout.
Restore user files only from an authorised known-good original after reconciling the recorded prefix.
Retain private uncertain scratch for attributable recovery under its owner.
Preserve historical evidence and disclose any confirmed prior exposure privately through the existing security process.
Avoid a shared-temp sweep or automatic edits to other users' files.

At handoff, an independent verifier reconciles REQ/AC/QA-001 through 009 with the frozen candidate and the strongest supported platform assertions.
Obtain the route-selected ordinary review and native security disposition for the changed boundaries, record exact coverage and fallback limitations, and retain the original evidence under the selected HISEW procedure.
An unresolved runtime, rights, ownership or privacy premise keeps only the dependent claim open.
Reserve release or rollback authority for the maintainer.
No branch, worktree, persistent environment change, publication or public disclosure follows from this draft.
[Security review ownership](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ae24571dd0bd6bb2cdb80a52c804715ba7a2e0a2/method/security-review-procedures.md)
