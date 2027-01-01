# Implementation decisions and evidence

## V5 first-party core

For current behavior, start with the [documentation](README.md), [release notes](support-and-release.md) or [migration guide](migration-guide.md).
The sections below record decisions and test results for the versions named in each section.

The v5 core uses JavaScript, Node.js built-ins and shipped data.
There are no third-party npm runtime dependencies or WebAssembly payloads.
SDK results use schema 7, CLI events use schema 1, and execution and qualification use schema 4.
See [contract versions](centralized-contracts.md#contract-versions) and [trusted Git checks](ci-trust.md#check-a-consumer-pull-request).

The [first-party core plan](plans/2026-12-12-first-party-markdown-quality.md) records the parser, lint, layout and sentence policy decisions.
The [CLI plan](plans/2026-12-28-cli-contract-alignment-implementation-plan.md) covers the command changes.
The [qualification plan](plans/2026-12-28-repository-owned-qualification-implementation-plan.md) replaces the mandatory consumer checkouts with two generated workloads.
The [release runbook](release-operations.md) describes the archive, qualification and approval requirements.

## Cross-realm SDK repair

The [implementation plan](plans/2026-12-07-cross-realm-result-validation-implementation-plan.md) records the result contract and the regression cases for Jest and Node VM contexts.
The [release notes](support-and-release.md#cross-realm-validation-and-normalization) also cover the normalization repair.

## 4.0.0 source migration on 4 December 2026

The [Snapper migration](plans/2026-12-03-snapper-wasm-migration-implementation-plan.md) ships the formatter in the core package.
The [migration guide](migration-guide.md#from-304-to-400) covers changes for CLI and SDK users.
Windows qualification exercised the four supported Node versions in both installation layouts.
The [Windows benchmark record](performance-paired-qualification.md#build-470b2cf) identifies the measured build and its results.

Use the [4.0.0 release runbook](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/release-operations.md#core-only-staging-and-restore) for the original WebAssembly cutover and restoration contract.
The older writer procedures below describe their original releases.
The [immutable 3.0.4 release](https://github.com/Hadden-Industries/markdown-quality/releases/tag/v3.0.4) retains its approvals, package archives and build evidence.

## Version 3.0.4

ESLint and ESLint Markdown install as ordinary npm dependencies.
File selection and the development dependency analyzer use the patched Picomatch fork.
The packed CLI and SDK tests check KaTeX renderer reachability.
Release qualification retains the raw audit with its scoped exception.
[Read the 3.0.4 release notes](support-and-release.md#version-304) · [Read the KaTeX audit notice](katex-advisory.md)

The release workflows provision pinned npm before registry reads and require a successful archival writer for completion.
Release dispatch checks cover the full input JSON, and continuation uses authenticated original staging evidence and bounded signed history.
[Follow the release runbook](release-operations.md)

## 3.0.3 source record from 2026-11-16

Version 3.0.3 coordinated the core package and both native packages from the tagged 3.0.2 source.
The [release notes](support-and-release.md#version-303) cover the complete change set, and the [migration guide](migration-guide.md#from-302-to-303) gives upgrade and maintainer actions.
The source adds owner-signed writer reservations, current npm stage observations, bounded pilot retirement, exact artifact and staging recovery, legacy npm provenance recovery and retained-history verification.
Checkpoint schema 2 can retain several original qualified subjects.

The dependency refresh selects Node 26.13.1, ESLint 10.15.0, `glob` 14.0.6 and `fast-xml-parser` 5.12.1.
Bundle checks and third-party notices match the updated frozen graph.
The CLI and SDK contracts, schema versions and Snapper executable bytes carry forward from `v3.0.2`.

The source plans record [release-controller hardening](plans/2026-11-14-release-controller-hardening-and-pilot-retirement.md), [artifact promotion](plans/2026-11-16-release-artifact-promotion.md) and [JSON Quality workflow parity](plans/2026-11-16-json-quality-release-workflow-parity-implementation-plan.md).
The artifact promotion contract supersedes the earlier [evidence-reuse draft](plans/2026-11-14-release-qualification-evidence-reuse.md).
Treat each plan's proposals as pending until its implementation is recorded.
In particular, automatic checkpoint preparation remains disabled.

The dated records below describe checks against their original source and package families.

## Release artifact promotion recorded on 2026-11-16

Commits `7f8160d` and `ed55271` implement artifact promotion from baseline `79655986ead4e28b35e34c89c533420264601ee6`.
Ordinary CI retains complete qualification, recipient locks and distribution inventories for the original core and native archives.
A deliberate release request authenticates the ordinary merged PR, complete tree and ordered parents, runtime matrix, original producing attempts and artifact digests before reusing that evidence.
It preserves the original package bytes and build commit while recording the landed release commit separately.
Current security checks and owner-controlled publication remain required; unavailable evidence or `force-fresh` selects the complete fresh qualification graph.

Fresh packs retain the producer lock too.
Security refreshes verify the qualified source lock's digest and recover historical locks by exact source commit, rather than auditing a later controller's graph.
Archival reads the original candidate, recipient and performance records from the retained promotion bundle when the original CI artifacts expire.
Signed tags and corresponding source identify the authenticated landed commit; package provenance keeps the original build identity.

Local validation covered source/workflow/formatting checks, release and CI regressions, artifact and lock substitution, delayed archival, and real root and isolated installed consumers with offline execution and lock replay.
The final GPT-6 Astra Extra High source review and cumulative Codex Security review reported no remaining issues for `ed55271`.
These results do not establish a hosted Actions run, registry publication or downstream adoption for this source.

## Release qualification corrections recorded on 2026-11-16

Release preparation on 2026-11-16 found stale CI contract fixtures and a checkpoint size limit that could not retain the full 3.0.1 evidence.
The fixtures now include mandatory Distribution and target the fresh fallback's source gate.
Signed history transport compresses complete original records with a byte digest and bounded expansion; plaintext checkpoint readers remain compatible.
Checkpoint subjects retain admission receipts, owner decisions, locks and reconciliations; package builds and verbose performance records remain in the authenticated immutable release assets.
Re-export preserves an already authenticated subject's original representation, including legacy file supersets, so older and newer signed refs remain compatible.
The actual exporter retains that representation for single-target records and compares stable asset identities independently of download counters.
The transported producer lock uses the same exact npm-root-key policy as its original source lock.
These corrections require their own hosted acceptance before release.

## Release controller hardening and pilot retirement on 2026-11-15

The [hardening plan](plans/2026-11-14-release-controller-hardening-and-pilot-retirement.md) is implemented in source on `fix/release-controller` from baseline `18d9a9e`.
No registry, GitHub release, trusted-publisher or environment mutation was performed, and no live retirement has been admitted.
The work followed the HISEW implementation procedure without engine receipts, because the installed HISEW engine is registered for Codex only; no governed execution or verification record exists for this change.

| Requirement | Source result                                                                                                                                                                                | Proof                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| REQ-01      | Unchanged: bundled-dependency staging already keeps original declarations and lock bytes, and the archive readers already select historical and current formats.                             | Existing bundled-dependency, packed-qualification and GitHub release suites              |
| REQ-02      | Unchanged: both SHA-256 digest forms already canonicalize, and Markdown's skipped staging matrix job is reported as plain `retained` (run `42589874800`), so no alias was added.             | Existing evidence-transport and publication suites                                       |
| REQ-03      | A core staging attempt whose stage job failed only after its completed requests now reaches finalization, archival and history readers through one shared rule; its failed conclusion stays. | Publication-attempt test with five refusal cases; failed native writer export regression |
| REQ-04      | Unchanged: stale, misplaced and mismatched immutability observations and immutable archive recovery were already covered.                                                                    | Existing release-controls and GitHub release suites                                      |
| REQ-05      | `retire-pilot` is admitted, written natives first, completed without a GitHub writer and accepted by the history reader; the workflow gates the GitHub job on the admitted decision.         | Six controller tests, completion-binding test, workflow contract test                    |
| REQ-06      | npm's structured `E401` is retained in the journal, observed read-only as `rejected`, settled only by an exact owner record and repeated only by a fresh retirement naming that settlement.  | Two controller journey tests with adverse substitutions                                  |
| REQ-07      | Checkpoint schema 2 retains distinct subjects once each; one admission authenticates signed history once; one native tag read per package serves both guarded label families.                | Extended checkpoint, retained-target, history-read and label-read tests                  |
| REQ-08      | Protected-main, owner-intent, signature, security-refresh and service-isolation checks are unchanged, and every pre-effect refusal in the new tests asserts zero requests.                   | All release suites                                                                       |

DEC-01 keeps the native npm CLI and the existing family-label executor; no dependency was added.
DEC-02 keeps each rule with its owner: operation meaning in `release-operation.js`, completed staging requests in `publication-attempts.js`, journals and settlements in `release-effects.js`, retained subjects in `release-history.js`, strict legacy npm provenance recovery in `release-provenance-recovery.js` and the workflow gate in `check-workflows.js`.
DEC-03 measured counts are local: a guarded retirement observation reads three package tag sets instead of six, and an older-subject retirement admission authenticates signed history once instead of twice.
Hosted elapsed time, runner time, materializations and retained size were not measured and need the first live operations.

Deviations from the plan's text:

- The native request adds `--json` to `npm dist-tag rm|add`, so npm's own structured error, not parsed log text, supplies the rejection code.
- Each retirement removal rechecks controller, stage guards, GitHub latest and both label families; an older retired release's classification is rechecked at admission and writer start.
- Archive-input fallback now accepts identical copies of one retained subject across several signed checkpoints and refuses conflicting copies.
- The shared retained-identity check also requires the release to be immutable, non-draft and the recorded ID when partial recovery admits a target.
- Automatic checkpoint preparation was considered and not enabled, because a workflow-run trigger lacks the dispatch inputs the maintained reader authenticates.

Remaining steps before a live retirement:

- The seven October 2026 legacy `publish` runs (`37391073949` through `37490858990`) are now verified under `scripts/release-provenance-recovery.js` via `npm audit signatures` SLSA v1 provenance and strict failure-preemption rules (`37391073949` preempted by `37393670535`, `37393670535` published before step failure, `37408154658`–`37490858990` verified on npm); run `release-history.yml` and push an owner-signed `release-history-*` tag to seal both those recoveries and all active writer artifacts before Actions retention expires.
- Trusted-publisher dist-tag permission for all three packages, hosted qualification of this controller, CodeQL, Codex Security and the independent review route are not yet observed.

## Version 3.0.2

The tagged 3.0.2 source prepared synchronized core and native package metadata.
It included release CI convergence, dependency updates and the `fast-xml-parser >=5.12.0` development override.
Its source lock pinned JSON Quality and its Windows and Linux companions to 1.0.1 for repository checks.
Before each owner approval, the staged-tarball check compares downloaded bytes with the approved manifest's SHA-256 and SHA-512 SRI and retains the stage identity and observed digests.
The [release runbook](release-operations.md) defines exact-source qualification, publication and promotion.
Dated evidence below remains bound to its original candidate.

## Zero-config opinionated policy source

Version 4.0.0 requires no configuration file and applies the `authored-gfm@2` preset, with configuration schema 4, result schema 6, execution schema 3 and comparison schema 3.
Public names follow the naming migration: `processLogicalDocument`, `executeQualityRequest`, `stageCandidateData`, `qualifyGitMarkdown`, `compareCheckReports` and the `markdown-quality-qualify-git` bin.
Repository scripts are renamed to `check:formatting-and-markdown` and `check:dependency-audit`; `inspect:json` and `format:json:check` are removed.
The [centralized contracts guide](centralized-contracts.md) owns the current contract details; the dated sections below remain historical records of 1.0.x behavior.

## Consumer Node compatibility on 2026-10-15

The [runtime compatibility record](node-runtime-compatibility.md) records the dependency minima and qualification evidence.
The Windows path/handle device mismatch is handled through consistent native handle observations while retaining independent path-stability guards and full handle identity comparisons.
Installed qualification exercises native batch staging as well as single documents.
Consumer engines cover only these supported families.
CI additionally tests the latest release in each family and preserves the policy reference independently for development, packing, release and performance evidence.
Isolated JSON tooling runs on its own supported reference runtime after the product lane identity is recorded.

## JSON adoption candidate on 2026-10-15

The source integrates the public JSON Quality engine as a root devDependency, complete native/archive admission, guarded source formatting, serialization identity lint and mandatory product/package/CI gates.
That adoption selected a Node 26 minimum of 26.12.0, superseded by the compatibility qualification above; all ten root runtime dependencies already matched npm's latest versions at the 15 October registry lookup.
Both repository release JSON documents receive ordinary checks, with no directory-wide historical exemption.
The [JSON development guide](json-quality.md) records the exact original MPL member preservation and producer ownership.

Fresh [native run 38742809829](https://github.com/Hadden-Industries/markdown-quality/actions/runs/38742809829) passed on Windows and Linux from producer commit `5c0ea28670386d6456438061b20cc90770f9f912`.
Its raw cargo reports contain 3,598 Linux and 3,586 Windows identical boolean `doctest` duplicates; the recipient reports remove only that redundancy and conserve every typed value, array entry, component, licence and association.
The fresh reports pass strict JSON checks with the two exact original attribution pins.
The owner separately authorized the new [native acquisition prerelease](https://github.com/Hadden-Industries/markdown-quality/releases/tag/snapper-0.11.9-build.2), published as immutable with a verified signed tag at the producer commit above.
Both downloaded assets match their frozen hashes; GitHub release and individual asset attestations were verified.
Original component/runtime attribution and dependency graphs remain unchanged; the manifest binds the reused original rights assessment, independently reviewed typed-report conservation and current binary/provenance reconciliation.
Windows system DLL imports are unchanged and the Linux executable is byte-identical to its reconciled predecessor.
HISEW full verification passed for the implementation candidate, including actual packed consumers, 14 JSON integration tests and the complete 47-physical/28-native final JSON check.
Independent static follow-up found no remaining correction defect; the sealed security scan covered all 47 changed-path security items with no reportable finding.
The initial full-run failures and the broad review's missing coverage-label condition remain retained; the actual integration defects and the narrow reporting gap were addressed without changing old reports or lowering required checks.
Final delivery metadata receives the same gates before source publication; hosted push-triggered checks and exact remote readback remain separately attributable in the delivery record.
Immutable npm 1.0.3 and its published archives are unchanged.

## Current completion state on 2026-10-07

The original v1 implementation, performance delivery and five-repository rollout are complete.
The owner considers implementation complete, including the subsequent source follow-ups, notwithstanding the separately tracked deferred enhancements.
The released core and both native packages remain the coherent `1.0.3` tuple under npm `latest`, with the immutable GitHub release and exact evidence in [the release record](releases/1.0.3.json).
The two original pilots are closed in [pilot migrations](pilot-migrations.md); the three post-v1 adoptions are integrated as recorded below.
This consolidation records completed outcomes without changing accepted requirements, licensing, consumer decisions or release authority.
Earlier sections retain their original candidates and observation dates; pending statements there are historical unless repeated in the remaining-work list here.

### Completed consumer rollout

| Consumer                      | Integrated revision and delivery                                                                                                                                 | Completion evidence                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OwlAPI                        | `4f6adbd3a925ad2e0ccfc98550f216642957f870`, [PR #49](https://github.com/Hadden-Industries/owlapi/pull/49)                                                        | Exact `1.0.3` lock, incumbent CI and approved script rename; original pilot and subsequent upgrade boundaries retained below.                                                                                                                                                                                         |
| WebVOWL                       | `693e5aa22269aec4d5860e38c03abf559ccb32a4`, [PR #57](https://github.com/Hadden-Industries/webvowl/pull/57)                                                       | Manifest `>=1.0.3`, exact `1.0.3` lock and incumbent CI; its range is preserved, not rewritten as an exact manifest pin.                                                                                                                                                                                              |
| Software Engineering Workflow | [`41ae8b5f30a0566ff67042a8ebde174b0bdfe5ef`](https://github.com/Hadden-Industries/software-engineering-workflow/commit/41ae8b5f30a0566ff67042a8ebde174b0bdfe5ef) | Remote main and manifest readback confirm exact `1.0.3` and direct `format:markdown` / `check:markdown` integration; consumer verification remains owned there.                                                                                                                                                       |
| Steam Community BBCode        | `cc531317b03d272cec68c4f23d53b44edfb38a46`, [PR #15](https://github.com/MaksymShostak/steam-community-bbcode/pull/15), after bootstrap PR #13                    | [Integrated-main checks](https://github.com/MaksymShostak/steam-community-bbcode/actions/runs/37560321470) passed; the consumer reports 53 Markdown documents without exemptions, accepted platform windows, recovery and completed HISEW handoff.                                                                    |
| Universal Ontology            | `45fce47ce0b226cf4fd25b152f482758eeb268b8`, [PR #131](https://github.com/Hadden-Industries/universal-ontology/pull/131)                                          | [Integrated-main qualification](https://github.com/Hadden-Industries/universal-ontology/actions/runs/37594676432) and [CodeQL](https://github.com/Hadden-Industries/universal-ontology/actions/runs/37594675981) passed; the consumer reports 112 Markdown documents without exceptions and completed HISEW delivery. |

GitHub merge and run metadata were read back on 2026-10-07; the Steam and Universal Ontology main runs above succeeded on the stated integration commits, attempt 1.
Steam's accepted trusted window is [run 37558831490](https://github.com/MaksymShostak/steam-community-bbcode/actions/runs/37558831490), at candidate `7021703045f7ef4ef566d45d9543202ed715bdef`.
Universal Ontology's is [run 37590260350](https://github.com/Hadden-Industries/universal-ontology/actions/runs/37590260350), at candidate `e921e1ea26f1ab6b3287f41cb8c4ae071512ad79`.
Successful run identities do not themselves prove owner acceptance or every resource/recovery claim.
Those claims retain the originating Steam chat `01a1131f-0362-7f41-bcd9-f788e4d960cf` and Universal Ontology chat `01a113d0-8617-7c32-9234-e2ad4e5e024c` as their provenance.
Universal Ontology's accepted budget is 30 seconds and 1024 MiB; that consumer decision does not revise the producer's or original pilots' 512 MiB budget.
The later consumer scopes supersede the original migration table's proposed exclusions; preserve Steam's generated-reference tests and Universal Ontology's product checks without reinstating obsolete Markdown exclusions.

### Completed source work held from publication

The owner-authorized `concurrency` follow-up adds CLI/library opt-in document preparation concurrency, default `1`, without an upper numeric bound or performance-gain qualification.
Its [accepted follow-up](plans/performance-implementation-plan.md#owner-accepted-opt-in-concurrency-follow-up) retains ordered validation, cleanup and guarded serial writes; the [consumer guide](consumer-guide.md#opt-in-concurrency) explains the unreleased interface.
This source addition does not change immutable `1.0.3`, its fixed serial behavior or the publication hold.
Consumers own resource/performance choices; the original serial qualification budgets do not certify parallel counts.
Signed source [603a2b3](https://github.com/Hadden-Industries/markdown-quality/commit/603a2b34268a6447e01e8dce6678ffca92ff3b81) is on remote `main`, with [package qualification](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37603471445), [transported candidate qualification](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37603471451) and [CodeQL](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37603471096) all passed.
Independent Claude correctness/security review, the scoped native security scan and the completed HISEW handoff retain their existing task evidence.
The owner's repository-only `docs/research/**` and `docs/reviews/**` exclusions are included; other authored docs stay selected, and unrelated research bytes remain unchanged and uncommitted.

Signed source `7994fdb08efa4fc391f6e035c9fff17820635b58` qualifies the Node 22/24/26 matrix against one frozen candidate tuple on Windows and Linux.
That historical source's engines were `^22.23.3 || ^24.21.0 || >=26.10.0`; Node 26.10.0 was its qualified Current floor, not a claim about the first LTS version.
[Package qualification](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37539180714), [transported qualification](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37539180707) and [CodeQL](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37539179834) passed for that source.

The later JSON adoption selected Node 26.12.0 while retaining the Node 22/24 lines; the compatibility qualification above subsequently separates the consumer minima from its tooling reference.
Historical results do not qualify another candidate or its runtime floors; fresh verification and hosted results have their own source identities.

Signed source `a692068a1e5c60c38d9cc17d11511c0eea0c990a` adds contribution/conduct/security guidance, issue/PR templates, Dependabot proposals, GitHub metadata and direct-source Markdown dogfooding, without a self-dependency or branch/ruleset controls.
[Package qualification](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37547798813), [transported qualification](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37547798838) and [CodeQL](https://github.com/Hadden-Industries/markdown-quality/actions/runs/37547798382) passed for that source.
Its independent Claude Opus 5.5 medium review and narrow finding closure are retained in existing task evidence; source qualification does not publish npm metadata or upgrade consumers.

On 2026-10-07, npm readback still reports `latest: 1.0.3`, `pilot: 1.0.2` and published engines `>=24.21.0 <25`.
GitHub reports `v1.0.3` immutable and stable.
None of the later Node-matrix, community/dogfooding or opt-in concurrency source changes is shipped by that immutable release, regardless of the unchanged version field in the development checkout.

### Remaining work and explicit deferrals

No required implementation slice remains open.
The following are post-completion delivery/maintenance obligations or optional enhancements; they do not reopen the owner's completion decision.

- Keep the owner's publication hold.
  A future authorized release must use a new version, qualify its final source/archives, and follow the established signed-tag, GitHub draft, npm publication/readback and immutable-release completion process.
  No new release is authorized by this record.
- Universal Ontology's originating chat reported spent-branch and scratch cleanup still finishing.
  Its integration is complete; cleanup remains consumer-owned until that chat records its outcome.
- Continue the accepted monthly dependency review, security/support targets and evidence retention.
  These are maintained obligations rather than unfinished implementation slices.
- Ten optional enhancements are visible as individual GitHub issues in [the main plan's deferred lineage](plans/implementation-plan.md#deferred-enhancement-lineage).
  They cover changed/referrer checking, the composite Action, literal-layout and four lower-order optimizations, async native execution, ESLint caching and low-priority compilation/runtime research.
  Creating the issues does not authorize implementation, performance experiments or a release.
  The old two-worker deferral is superseded by the completed opt-in concurrency source follow-up; immutable `1.0.3` remains serial.

The original five-repository adoption list has no remaining integration.
Additional repositories need their own accepted migration scope and evidence.
This producer-side consolidation does not recertify consumer HISEW executions or manufacture fresh trusted-run acceptance, recovery or performance evidence.

## Retained release and original-pilot evidence on 2026-10-06

The following section retains its 6 October observation boundary.
Its separately paused upgrade proposals were subsequently superseded by the integrated 1.0.3 pilot closure, not reopened by this consolidation.

The coherent performance 1.0.3 tuple is published as npm `latest` for the core, Windows x64 and Linux x64 packages.
GitHub [v1.0.3](https://github.com/Hadden-Industries/markdown-quality/releases/tag/v1.0.3) is the stable/latest immutable release, with its signed exact-source tag and all twenty assets verified through the native GitHub CLI.
The [qualification record](releases/1.0.3.json) binds the original archives, source, native materials, complete platform reports and provider identities.
The package source is `92d6e9f61b5fffe6f33d8878ef8e2880ca187ac0`; the signed tag resolves to that source rather than a later documentation commit.
Both-platform source qualification `37489501992`, transported candidate `37489502029`, CodeQL `37489500750`, and complete registry/provenance qualification `37490858990` passed, each attempt 1.
All three original publication effects selected `latest` through the main-only trusted publisher; no existing version was republished or repacked.
All twenty GitHub assets retain their admitted hashes after stable/latest classification; native release verification passed again.
The original AGPL-3.0-only licence, native executable bytes, corresponding source and component notices are unchanged.

Bounded request-local reuse, native check batching and exact-input check-first formatting are included.
Independent prose and quoted-item/continuation rechecks, fresh local-target validation, literal preservation, convergence, limits and the strict authored whitespace policy remain active.
All twenty-four final hosted corpus observations stayed within the accepted 30-second and platform-specific 512 MiB budgets and retained their expected findings.
The runtime and release tooling retain their scoped independent assurance; the latest-choice delta received positive independent Antigravity static security/correctness review with no actionable findings.
Claude's quota-blocked attempt and Antigravity's earlier denied terminal attempt supplied no review and are retained as failed attempts.
The final source passed full local verification and both-platform hosted checks; the later editorial packaged-plan link correction was validated by actual packed installation and fresh full checks.
The owner's plan revision 8 decision authorizes this exact stable/latest release while leaving the paused consumer migrations under their separate scope and trusted-run gates.
Release availability does not accept or change either consumer cutover.

### Integrated 1.0.3 pilots

The owner requested closure of the pilot records after both independently managed consumer upgrades reached `main` on 2026-10-06.
OwlAPI [PR #49](https://github.com/Hadden-Industries/owlapi/pull/49) integrated candidate `d63f00ce61816b9e6614c53d627041b7598c35f9` as `4f6adbd3a925ad2e0ccfc98550f216642957f870`.
All twenty PR checks passed, including `CI / required` in [CI run 37504430078](https://github.com/Hadden-Industries/owlapi/actions/runs/37504430078), attempt 1, with CodeQL separately passing in run `37504425065`.
Its isolated tooling manifest pins exact `1.0.3`; the coordinated native packages are locked to the same version.
The approved `install:markdown` rename is integrated across its script, instructions, workflow callers and governance tests.

WebVOWL [PR #57](https://github.com/Hadden-Industries/webvowl/pull/57) integrated candidate `d99dfadf1db38be340cd8b13c80a23248864310a` as `693e5aa22269aec4d5860e38c03abf559ccb32a4`.
All thirteen hosted checks passed; [application/Markdown run 37501151711](https://github.com/Hadden-Industries/webvowl/actions/runs/37501151711), attempt 1, and separate CodeQL/dependency-review runs qualified that candidate.
Its manifest deliberately declares `>=1.0.3`; the committed lock fixes core, Windows x64 and Linux x64 to exact `1.0.3` and the original qualified archive integrities.
The updated candidate verifier checks the exact locked release against the installed package while retaining manifest/lock agreement and native identity checks.
The hosted Linux Markdown check reports all 67 documents clean with zero writes.

The [pilot record](pilot-migrations.md) now closes upgrade tracking for these actual integrations and supersedes the paused 1.0.2 proposals.
This documentation closure does not change WebVOWL's manifest range, amend the plan's exact-pin rule, or retroactively certify separate exact trusted-run owner acceptance, fresh six-run resource windows or a new recovery rehearsal for either upgrade.
The retained alpha.4 cutover/recovery evidence and the 1.0.3 producer qualification keep their original scopes.
Future consumer lock changes still need their own qualified upgrade; a satisfying manifest range does not accept a different tuple.

### Earlier registry delivery

The coordinated corrective 1.0.2 tuple remains published under `pilot`, with its complete Windows/Linux anonymous registry qualification retained as historical evidence.
The immutable alpha.4 tuple passed transported qualification in run `37313706547` and Windows/Linux anonymous root and isolated registry qualification in run `37316561023`.
No alpha.4 attestation or SLSA level is claimed.
The main-only hosted publisher has its exact environment and three native trusted-publisher mappings configured.
Transported 1.0.0 candidate `37391788069` passed on both platforms at source `80f58a5df39ec4f1840b46f01f83416540cee283`.
Publisher `37393670535` accepted the Windows 1.0.0 archive and created provenance, then its immediate registry readback failed while npm reported processing; Linux and core were not published.
The owner accepted completing the original unchanged tuple and requested durable resumable publication on 2026-10-06.
Windows's anonymous archive, installed-file identities and native npm signature/attestation verification passed at the original source and publication run/attempt.
The original tuple remains unpromoted; recovery publishes only packages proven unattempted and never republishes either retained native package.
Recovery run `37408154658` published the original Linux 1.0.0 archive, then stopped before core because npm installer metadata had not yet exposed the version.
The narrowly reviewed follow-up binds version, abbreviated installer and full installer metadata to the same exact integrity and five-minute deadline.
Core-only recovery `37409484508` is bound to the independently approved prior origin-map digest `81b2a8b896ecd9139c932ab76ba80a45c64da72ae701d52925138966910a8cc0`; all six hosted jobs passed.
It skipped both native publication steps and first-published only the original core archive.
Both Windows and Linux complete-tuple qualification passed anonymous archive hashes, root/isolated installed-file identities, native npm signatures/attestations at each exact recorded source/run/attempt, offline lock reinstallation and credential-free runtime.
Windows retains source `80f58a5df39ec4f1840b46f01f83416540cee283` and run `37393670535`, Linux retains source `b63589a24c2cf3e8eb5a36878697e2897a80ba66` and run `37408154658`, and core uses source `5916e4ffedcc3f1908403f28b2a3973070563ab3` and run `37409484508`, each attempt 1.
Native binaries, corresponding source, notices and the original AGPL-3.0-only licence bytes remain unchanged.

## Literal preservation repair on 2026-10-06

An ONI adoption report reproduced valid diff and Python fences failing with `PRESERVATION` when literal lines ended with spaces or contained only whitespace.
The guard prevented replacement, but these documents could neither pass checking nor be formatted.
Pinned Prettier 3.9.9 trims those spaces even with embedded-language formatting disabled; direct Snapper 0.11.9 leaves the same literal bodies unchanged.
The compatible repair protects whitespace-bearing code lines during each layout pass and removes protection before native analysis, without relaxing parsed-meaning preservation, convergence or independent prose checks.
Real native regressions cover checking without writes, exact formatting bytes and repeated-format convergence; layout cases cover quoted/list containers, indented fence-shaped literals, alternate fences, CRLF, EOF and authored marker collisions.
An injected native literal mutation must still fail preservation.
Paired Windows formatting checks on 63 retained OwlAPI and 66 retained WebVOWL documents matched alpha.4 output bytes and diagnostics exactly, with unchanged input hashes.
These representative historical corpora are compatibility evidence, not current-checkout or hosted pilot acceptance.
Under the accepted compatible-repair policy, shipped code changes require coordinated version 1.0.1; original 1.0.0 archives remain immutable and their recovery stays separate.
Dependency versions, preset defaults, schemas, native source/binaries/notices and the original licence identity remain unchanged.
The corrective source at `02d9f907eedca092c6f5db470e9f58e2613d9d41` passed complete source verification, consolidated and narrow EOF independent Antigravity reviews, 37 layout cases, 2,016 deterministic closure cases and the 129-document paired compatibility corpus.
Transported candidate `37411752643` passed both platforms using the same frozen manifest, SHA-256 `6864470caafeced9b5c0309c567735d8dbb9c3f37d135b88bae77a1f4e3e1123`.
All three 1.0.1 publication effects succeeded in run `37412118242`, attempt 1; its final registry jobs were skipped because GitHub propagated a skipped recovery ancestor through the successful publisher.
The narrow status-condition correction at `9d891b57c5007952dc43685f70d2947c65afd7a8` received positive independent Codex review after Antigravity's headless permission admission returned no review.
The failed Antigravity attempt remains retained and is not counted as positive evidence.
Exact source verification, hosted package qualification, transported qualification and CodeQL passed for the corrected publishing controls.
Fresh recovery `37413673170` uses the original 1.0.1 archives and independently admitted prior origin-map digest `c8d91d5c1f30c66a4331331c1fb3b50f5e1b1c0ccc83372fa0afdbb5f2854d57`.
No new package bytes, version or republication are part of that qualification recovery.
All six recovery jobs passed and all three publication steps were skipped.
Both retained and final platform reports passed original archive identities, root/isolated installed-file identities, native npm signature/attestation verification, offline lock reinstallation and credential-free runtime.
Every package retains its original source `02d9f907eedca092c6f5db470e9f58e2613d9d41`, publication run `37412118242` and attempt 1; the complete retained origin map has SHA-256 `b7ad2b3b2758cb62260ce6ebd11e7c1cc365bec592884785513726e6406928c5`.
The original 1.0.1 archives and qualification remain immutable; promotion now requires exact 1.0.2 pilot acceptance.

## Inline-code preservation correction on 2026-10-06

The ONI read-only registry prototype confirmed 1.0.1 restores its fenced-code examples, then isolated a separate `PRESERVATION` refusal when Snapper wraps the inline span `GameplayActivationState !=
Active`.
Maintained mdast retains code-span line-ending characters in `inlineCode.value`; CommonMark converts those line endings to spaces, as does the maintained mdast HTML handler.
The old guard compared raw node values and rejected this meaning-preserving wrap.
The 1.0.2 correction normalizes only CRLF, CR and LF to one space when comparing inline-code values; parser-handled delimiter padding and all other literal whitespace remain unchanged.
The real native regression checks read-only findings, exact formatting output and repeat-format convergence.
Injected changes to double spaces, tabs, non-breaking spaces, code characters and fenced-code newlines still fail preservation.
Shipped JavaScript changes require a new coordinated patch version; the published 1.0.1 tuple and its qualification remain immutable historical evidence.
Independent assurance, complete source and transported-archive verification, registry qualification and any exact 1.0.2 pilot adoption remain separate gates.
The narrow source correction received a positive independent Antigravity review with a 900-second response allowance and no actionable findings.
Canonical full source verification passed at signed source `183fd4ee75cdf5a7f053e00c1032e5d7891d075d`, alongside 28 independent CommonMark rendering cases and byte-identical results on the 129 retained pilot documents.
Transported candidate `37416589614` passed on both platforms with frozen manifest SHA-256 `650f9e13d80c762d8224bbdc67416f8f068eaa282387eba5d7b87b7e0ca42288`.
Publication `37417063198`, attempt 1, published all three original 1.0.2 archives and passed complete Windows/Linux registry qualification.
Each package retains the same source and publication run/attempt; the complete origin map has SHA-256 `f7e7407c3967f91957945bbf0e7fef92b9cb2e09712ebe67ce19515b153f2dc8`.
Both platform records passed anonymous raw archive identities, supported-package npm signatures/attestations, root/isolated installed-file identities, offline lock reinstallation and credential-free runtime.
No original archive was repacked or republished, and latest was not promoted.
The ONI chat received the exact npm version and verification record; its own adoption remains separately governed.
The ONI prototype's absence of the earlier timeout on repaired current input does not establish a general timeout repair; no timeout or link-policy waiver is included.

OwlAPI's alpha.4 cutover was accepted for exact candidate `8dc38edbff5929cf0d30b39b577838928f29d875` and trusted run `37338581639`, then normally integrated through PR #46 at `073beefb7805130bc0452472d1a9c801471fbaf1`.
Its LF guard is included in the incumbent test route; first-party provenance inputs reject checkout drift while original upstream notices retain their bytes.
WebVOWL's shadow bootstrap PR #53 was normally integrated at `9b5d984d68a52418b267f97f274fa4b1d196ec69` after all required checks passed.
Its corrected cutover was independently security-reviewed, passed both six-run windows in trusted run `37402366789` for candidate `f323cd387aea3dbeb8ece77f9786a307a079a4e8`, and received exact owner acceptance.
PR #54 normally integrated it at `efd631802a5f823be63d6d53faef8a3bef02c41b`; main application run `37403665403` passed 9,371 tests and all six jobs, and CodeQL `37403665395` passed all three languages and its gate.
Actual scoped restoration and reapplication remained below seven minutes; the initial raw-index serialization guard failure and semantic-index diagnosis remain retained, without claiming raw index preservation.
The retired final tooling JavaScript's obsolete ESLint operand and WebVOWL's `install:markdown` naming are corrected; the approved OwlAPI rename remains due.
Three unrelated owner files were preserved; the owner accepted closing WebVOWL's native execution as completed elsewhere after native full verification passed but its entire dirty checkout tree could not match published main for native delivery admission.
The closure retains all proof and the rejected handoff without claiming native certified delivery; both spent local Markdown branches were archived and removed, and their remote branches are absent.
Both pilots ultimately must qualify and accept the exact stable tuple before latest promotion.
The prepared 1.0.2 corrective scopes supersede the unaccepted 1.0.1 proposals and add only each consumer's isolated manifest and lock, composing OwlAPI's already approved rename.
Read-only Windows samples passed on 63 proposed OwlAPI documents and 67 proposed WebVOWL documents without writes or live checkout/environment changes.
All 154 third-party records in each 158-record isolated lock remain identical; the new pins and frozen core/platform archive integrities are independently reviewed before scope acceptance.
Owner acceptance of the concrete scopes and recovery plans, actual six-run hosted qualification, scoped restoration and separate exact trusted-run acceptance remain due for 1.0.2.

Authored evidence LF checks cover Git index and physical tracked bytes, including CRLF/mixed, Unicode and native Git fixtures.
The freezer rejects authored JSON CR bytes before hashing and emits explicit LF while preserving original hosted/upstream binary and notice bytes.
The final source follow-up received one bounded Antigravity attempt with a 900-second response allowance; its own timeout returned an empty final response and is retained as incomplete review.
The authorized independent Codex fallback reviewed all thirteen changed source/metadata/test files and supporting callers without an actionable finding.
One native Codex Security diff scan completed with no reportable findings; structural fixtures and static review do not replace real cryptographic or hosted acceptance.
The accepted revision 6 recovery snapshot continues in execution `a7903671-e599-4d25-b42f-d38fd7bf4485`; earlier execution and review records below remain historical.

## Retained implementation history

The user authorized draft 4 implementation, commits, pushes, and required configuration in this checkout on 2026-10-05.
The original six uncommitted files were retained in signed commit `755b863d7fdb4300ac32f876e4590987916803a7` before implementation.
Implementation began on `implement-markdown-quality` as originally requested.
On 2026-10-05 the owner requested direct continuation on `main` so public npm documentation links resolve through the default branch.
Local and remote `main` were fast-forwarded to `efa20ae592c05490ef063112be566b1067f057b5`, retaining the complete signed linear history without a merge or rewrite.
The owner performed the remote push after the installed direct-main guard blocked agent execution.
Implementation now continues on `main`.
The signed follow-up `e21e29f6f6cc905da1f7bb4ade0f4aa91357f832` was pushed after the owner approved a narrow DCG policy change making ordinary main pushes log-only; other destructive-operation rules remain enforced.
All three main workflow runs passed: package qualification `37296982491`, transported candidate qualification `37296982513`, and native selector qualification `37296982662`.
The selector qualification does not replace the release's frozen native binaries.
The owner selected retention of platform-specific packages after reviewing the combined-download tradeoff.
The spent local implementation branch was archived and removed through HISEW; the owner manually removed the remote ref after DCG separately blocked agent-driven remote deletion.
Remote readback observed only `main`, and the local retired-branch archive retains the original tip.
The owner subsequently requested public npm distribution after approved native authentication reached an E402 private-entitlement rejection.
The initial public candidate was `0.1.0-alpha.2`; core and both native manifests declare public access.
All three alpha.2 packages were published under the pilot tag, and fresh anonymous archive hashes matched the exact frozen tuple at `d7ec17783a2c894f2e94c904e29a51339fa6ddac`.
Windows root and isolated registry consumers passed.
Linux registry qualification in run `37290033405` failed: the Windows-produced archive stored the frozen Linux executable with mode `0644`.
The same hosted package tests passed because each platform packed its own local files; that proof did not cover the transported Windows-produced release archive.
The corrective immutable candidate is `0.1.0-alpha.3`.
Python's native tarfile library now assigns executable mode `0755` in the generated Linux npm archive and independently verifies every member byte remains unchanged before replacement.
The packer recomputes archive integrity after this bounded header correction.
The three original native executable/source/notice identities remain unchanged; no new native compilation or runtime installation is needed.
Regression cases cover Windows-generated mode `0644`, unchanged member content, a wrong executable digest, and a linked member rejected before archive mutation.
The rejected alpha.2 Linux result remains historical evidence; corrected transported archives and both registry platforms require fresh proof before pilots.
The same Windows-produced alpha.3 archives passed both Windows and Ubuntu 24.04 consumers in transported candidate run `37291588423`.
All three public alpha.3 publish commands succeeded; anonymous downloads match the exact frozen archive SHA-256 and SHA-512 integrity values.
Registry run `37292917165` initially encountered a Linux metadata 404 immediately after publication.
After fresh anonymous readback observed all three versions, one bounded failed-job rerun passed both Windows and Ubuntu 24.04 root and isolated installations.
The public registry qualification and readback do not establish pilot acceptance or stable promotion.
The original unpublished private alpha.1 archives and all failed publication responses remain retained external evidence.
Public installation requires no recipient credential or paid organization plan; fresh anonymous registry acquisition and both platform consumers replace private-recipient denial as the delivery proof.
The original tracked AGPL-3.0-only license digest is `8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef`.
The preexisting local CRLF checkout had digest `6f1e622c82a380075843bb084a7ec3b1f1d12a4a02526d75e78b0924a860aa75`.
The first hosted run exposed that line-ending difference in the initial guard.
The guard now binds the original repository blob, and the local license uses the same LF bytes.
The tracked `LICENSE` blob remains identical to the original repository revision.

HISEW personal registration is active with focused, affected, and full profiles.
The protected accepted requirement snapshot is `bce7dd7e-0e52-46b8-ba9e-aa09365fd8ae`.
R2 execution is `741e28c7-393f-45ae-8284-4a0e2fd6acc1`.
Refining the verification profiles rerouted the same accepted scope to execution `75684321-3987-4d14-bfcc-b8d132976e4b`.
The continued execution was `9a864ccd-82f7-4de9-a0d4-f648fcdc5127`.
Owner-authorized native build and notice inputs rerouted the same scope through `b6a72a50-3fe2-4654-b4c6-060f89bf59ea` to current execution `245bceec-2d47-49b3-83bd-fe6e80d7a126`.
Supplemental evidence belongs to the configured external task-artifact directory for chat `01a10942-8e9b-7b62-ae73-e6977b59718d`.
The owner-selected public distribution amendment is captured in protected snapshot `ed503186-c08d-4023-b9db-4029a97f9d63` and continues the same R2 scope in active execution `29adbc86-b10c-49fb-8591-b1a0e750f802`.
The required focused/affected/full command definitions and configuration inputs remain unchanged.

## Software selection refresh

Direct JS releases remain those in the software-selection record, refreshed from npm on 2026-10-05.
picomatch 4.0.7 supplies glob semantics; no custom glob grammar is introduced.
Snapper 0.11.9 supersedes the historical 0.11.7 selection.
The selected source is upstream commit `407c2beb04607f6ccb421e6f6418dcc00e4c1e94`.
Archive and executable identities are frozen in the shipped tool manifest.
Windows native execution was observed locally.
The upstream executable tuple passed both hosted platform suites and root/isolated packed consumers at commit `3493e3c28088a214bbafecce609f3ba73b4afc3b`, in run `37252375162`.
This evidence applies to the upstream binaries and must be repeated for the controlled build tuple.
Python zipfile/tarfile reads only named regular members after archive/member size and hash checks.
No upstream acquisition script is executed.

The implementation and qualification tests are authored here.
The narrow list-boundary recheck adapts OwlAPI's approach and retains its original MIT notice and revision attribution.
MIT JS components retain their upstream notices through npm installation.
Native compiled component coverage remains a registry-release gate.
The owner subsequently authorized controlled hosted builds of the same frozen source to establish attributable component evidence.
The [native build procedure](native-builds.md) preserves the local tool environment and records the source, lock, toolchain, embedded graph, original nested notices, and Rust runtime material.
The first hosted attempt rejected a stale extractor source lock.
The diagnosed correction uses the checksum-pinned published extractor crate and its immutable packaged lock, with `--locked` retained.
New executable hashes, independent rights reconciliation, and both platform qualifications remain mandatory.

The controlled native build completed on both platforms in run `37274204161` at source `722a0ab76bdae368b0f282f4a0e9ebee05ccdc59`.
Windows executable SHA-256 is `e10c4d3dcc0be7243a0daec06f2e14078cf108a4b3c63c5f4dde6c3dab6dd0e8`.
Linux executable SHA-256 is `b8d1975d40fc28314ce0e1191b484960685c66f2dc2bca2f5352e5d7e5f4a429`.
Three diagnosed failures were retained before this fourth and final bounded build attempt.
The native pipeline received one Antigravity review and one narrow correction follow-up, each allowed the requested 900-second response budget and finishing naturally.
The follow-up found no concrete correction-only defect.
An independent actual-artifact review verified embedded metadata, source checksums, MPL source, runtime notices and system imports.
Its original attribution findings are addressed by the separately authored, binary-bound [notice supplement](../assets/native-rights.json).
The supplement preserves original upstream license files, declared authors where no original copyright notice exists, and native per-file notices.
It accompanies the unchanged hosted evidence in both acquisition archives and npm native packages.
Independent repack verification passed for both eleven-file native archives, retaining the unchanged original nine hosted outputs.
Controlled-binary root and isolated packed consumers passed both Windows and Ubuntu 24.04 in hosted run `37280015212` at source `2800741212e3106702e42e2fb5b13e3e628b9605`.
The public metadata/version/documentation amendment requires fresh package qualification; the exact cleared native binary/source/notice hashes are retained.
Actual public registry readback remains a separate delivery gate.

## NSH-01 exception

The owner instructed: “Use owlapi's approach as recommended.”
This approval applies to Snapper 0.11.9's quoted ordered-item `fused` and matching adjacent-item `wrap` false positives.
Only recognized container boundaries qualify.
Recheck the complete item prose and indented continuation lines with the same native checker.
Any real finding or operational failure retains failure.
No broad list suppression is introduced.
Retain valid-list and genuine fused/continued-prose regressions.
Requalify or remove this exception on every native upgrade; upstream repair is the removal trigger.

The unlimited-width preset separately omits validated advisory `long` findings.
This is the selected length policy described by upstream CLI documentation, rather than a list compatibility exception.

## Historical completion boundary for revision 6

This section retains the earlier revision 6 assessment; the current 1.0.3 delivery and revision 8 owner decision are recorded above.

Revision 6 records the owner's accepted trusted-run boundary, pilot budgets and maintained support targets.
Its accepted snapshot is `ea52a437-0240-423b-93de-9c1140ae7d4d`, digest `cd95ef6aa2af3c0910366a655102b8bfe3d7c0e96b30c289c5f0f59d47af8876`.
The owner-authorized amendment continues the same R2 scope in active execution `07272002-8c09-47ba-bda7-513931395f7d`, superseding `29adbc86-b10c-49fb-8591-b1a0e750f802` without resetting the original repository baseline.
Preserve all existing OwlAPI and WebVOWL required checks; before each pilot merge the owner accepts the exact candidate and attributable trusted hosted run.
GitHub name/App selectors do not automatically enforce workflow identity.
GATE-05 uses six full valid runs per frozen corpus/platform, observed sample p95 at most 30 seconds, platform-specific 512 MiB memory budgets, zero unexpected failures/adjudicated false positives, and one task-owned restoration within 60 minutes.
Six paired Windows runs observed shared maxima of 24.904 seconds for OwlAPI's 63 documents and 19.439 seconds for WebVOWL's 66 documents.
Separate Windows Job Object measurements observed 407183360 and 366223360 committed bytes including the driver and descendants; no surviving descendants remained.
The slower relative timings remain retained evidence; these finite windows do not establish population rates or tail guarantees.
Linux corpus timing/memory, actual hosted pilot controls, accepted per-consumer manifests, duplicate-tool retirement, and timed recovery remain pending.
A disposable unchanged-input fixed-point optimization passed 23 existing preservation/contract tests; it is deferred and has not changed runtime or published package bytes.
The owner accepted private reporting, five-working-day acknowledgement and further five-working-day triage targets, severity-specific fix/mitigation targets, monthly manual dependency review, and maintained-lifetime-plus-three-years evidence retention.
GitHub private vulnerability reporting was read back as enabled on 2026-10-05; the existing organization security mailbox remains the fallback.

The consolidated source candidate received one Antigravity static review with Gemini 3.8 Flash on high reasoning.
It was allowed a 900-second response budget and 960-second process hierarchy budget and finished naturally after approximately 359 seconds.
An independent Codex correctness review and one standard Codex Security assessment also completed.
The security assessment identified two aggregate resource issues and terminal control output handling.
Corrections add owned input buffers, checking without retained preimages, aggregate output and diagnostic limits, bounded enumeration, and escaped text diagnostics.
Correctness corrections cover single-star scope, BOM check/format parity, directory roots, error privacy, fixed lint options, CRLF continuations, and packed CI documentation.
Regressions include a real multi-file operation with a narrowly injected filesystem rename failure and packed-document link checks.
Follow-up review is limited to the corrections and files omitted from Antigravity's initial coverage.
The Codex follow-up confirmed the four original corrections and found one additional document-budget boundary after the coordinator adds a layout finding.
The completed diagnostic array is now checked again before aggregation, with a boundary regression.
Antigravity's unsupported native-environment failure claim is not accepted: empty worker/native environments are deliberate, and actual native execution is tested independently.
The security report's original-snapshot warning is retained; Git confirmed the original reviewed source tree remained `65ba0febfbd50d73015221d32fc7a23ef4a50514` before corrections.

Internal source tests and local packed consumers do not establish stable v1.0.
Publisher authentication, public registry tuple readback and anonymous installation, exact native component rights/build inventory, both hosted platforms, independent assurance, two accepted pilot cutovers, and recovery proof remain required.
Optional Action, changed mode, and later fleet migrations are deferred under draft 4.
All statuses must be reconciled against actual verification and review evidence before final delivery.
