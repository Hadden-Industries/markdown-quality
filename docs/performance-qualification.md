# Performance qualification

Version 5.0.0 checks the installed SDK against two workloads generated from this repository.
Both reference platforms use the same documents, file selection and expected findings.
The separate CLI checks verify which files the commands read and write.

- [Reproduce the workloads](#reproduce-the-inputs-and-answers)
- [Interpret elapsed time and memory use](#measure-and-diagnose)
- [Verify the public commands](#exercise-public-commands-separately)
- [Read the historical comparisons](#historical-public-repository-comparisons)

## Packed and hosted qualification

For 5.0.0, the [qualification workflow](../.github/workflows/qualification.yml) packs one core archive with zero runtime npm dependencies.
Use both x64 reference lanes in the [runtime policy](../assets/node-support.json), currently Node 26.15.0 on Windows Server 2025 and Ubuntu 26.04.
The [qualification plan](plans/2026-12-28-repository-owned-qualification-implementation-plan.md) defines a baseline for these two workloads only.
Calibration cannot qualify an archive, establish a speedup or predict performance on a consumer project.

### Reproduce the inputs and answers

[Revision 1 definitions](../test/fixtures/performance-workloads.json) pin two workloads under `authored-gfm@2`.
The [generator](../scripts/performance_workloads.py) writes deterministic UTF-8 files with LF endings once per workload and host, outside the measured process.

- `large-document` selects 60 of 124 files (2,474,457 selected bytes).
  A 1,099,025-byte page stresses literal restoration and diagnostic volume.
  Expect 5,937 findings.
- `linked-tree` selects 65 of 4,500 files (1,970,162 selected bytes).
  Nested paths, excluded charts, non-Markdown siblings and local fragments exercise discovery and link resolution.
  Expect 4,640 findings.

Verify the sorted paths, lengths, file hashes, directory membership and policy before measurement and after each run.
Reject links, substituted bytes and extra entries.
The maintainer invocation overrides only the per-document diagnostic cap with `maxDocumentDiagnostics: null`.
Test the default 1,000-diagnostic refusal separately and keep the other limits active.

The [observer](../scripts/qualify-performance.py) locates the installed root package through its binary and calls the SDK's `runQuality` in check mode through [the driver](../scripts/performance-check.mjs).
Validate the unmodified schema 7 result with the installed SDK.
Check package, engine, invocation and effective configuration separately from the expected semantic digest.
Compare the full selection, omissions and document outcomes with the expected schedule.
Check diagnostic order, positions, sources, messages, severities and counts by rule.
Both workloads expect `completed`, `findings` and exit 1 with no operational errors or writes.
An informational notice alone does not establish that exit.

When a workload changes, revise its definition.
Derive the inventory and answers independently from the construction rules.
Verify the byte positions and full expansion.
Cross-check the results with an isolated, accepted implementation.
Resolve discrepancies against the written contract.
Get maintainer approval for the revised answers and digests before using them.
Never refresh expectations from the candidate.

### Measure and diagnose

For 5.0.0 run six fresh processes per workload on each reference OS (24 observations).
In each set of six the nearest-rank p95 is the maximum.
It must be at most 30,000 ms and peak process-tree memory must be at most 536,870,912 bytes (512 MiB).
Include the Python driver and descendants.
Windows records Job Object peak commitment.
Linux samples process-group and owned descendant RSS every 10 ms and may miss short peaks or count shared pages twice.
Compare results within the same platform and metric.

Stop on the first mismatch, unstable raw result digest, surviving descendant or budget failure.
Preserve every raw stdout and stderr stream, sample and process record without retries.
Locate the first changed path or finding before interpreting timings.
For overruns, inspect elapsed time, CPU and peak memory separately.
Distinguish these from generation, inventory checks, result size and upload costs.
See [release admission](release-operations.md#reuse-performance-evidence) for later releases and reuse.

### Exercise public commands separately

The SDK measurement excludes CLI parsing.
In both root and isolated installations, exercise the installed binary through `npm exec`.
As in JSON Quality, name literal paths or use `--all` for repository transforms.

For a root installation, run these commands from the Git root.

```sh
npm exec -- markdown-quality check --root .
npm exec -- markdown-quality format --dry-run --root . -- README.md
npm exec -- markdown-quality normalize --dry-run --root . --all
```

For an isolated installation, run these commands from `tooling/markdown` and point `--root` at the Git root.

```sh
npm exec -- markdown-quality check --root ../..
npm exec -- markdown-quality format --dry-run --root ../.. -- README.md
npm exec -- markdown-quality normalize --dry-run --root ../.. --all
```

Check the actual selection, including the default full check and refusal of empty explicit selections.
Exercise stdin, conflicting options, previews and writes on disposable inputs.
Inspect both streams, structured output, exit status and file bytes.
Keep unselected siblings unchanged and require zero further writes on repeat.

Use `npm run check:markdown` for current prose and `node scripts/real-documents.mjs` for the separate formatter comparison with its verified external cache.
Neither supplies benchmark inputs.
Keep small regressions with the behavior they protect, with independent expectations and an opposite control.
Check rights, attribution and notices before copying text or write an independent example.

## Historical 1.0.3 candidate

Date: 2026-10-06.
Candidate tuple: 1.0.3; publication and pilot adoption remain separate decisions.

The [accepted performance plan](plans/performance-implementation-plan.md) selects exact document reuse, bounded native checks and independent list rechecks first.
The conditional check-first slice is included because it demonstrated additional benefit with complete result and formatted-byte parity.
The 1.0.3 implementation retained one analysis worker, that release's native executables and dependency graph, AGPL-3.0-only, and the existing `authored-gfm@1` whitespace and local-link policies.

## Windows observations

The current-policy baseline is source `df9f6650011fda4f66c1ce15ef3c118c2f34208f`, rather than the older published whitespace policy.
All observations used Node 24.21.0, fresh processes, warm filesystem caches, complete frozen pilot trees and no installation or acquisition in the measured operation.
Six paired blocks per corpus alternated baseline/candidate order.
All observations, setup failures, source/corpus manifests and full result JSON remain in the task's external evidence store under `performance-implementation-20261006`.

| Comparison                                              | OwlAPI mean paired reduction | WebVOWL mean paired reduction |
| ------------------------------------------------------- | ---------------------------: | ----------------------------: |
| Memo and native batching versus current-policy baseline |                        36.5% |                         38.0% |
| Conditional check-first versus memo and batching        |                        12.9% |                         16.8% |

Percentile bootstrap intervals for the first comparison were 35.3–37.5% and 34.3–40.3%; intervals for the second were 9.3–16.0% and 11.2–22.3%.
These use 10,000 resamples with a fixed seed and six paired blocks; they describe these observations rather than a population guarantee.
Host load was higher in the first four check-first blocks; all samples were retained.
The two experiments have different host conditions, so their reductions must not be added or presented as a direct combined paired measurement.

The maximum observed check-first duration was 16.980 seconds for OwlAPI and 12.851 seconds for WebVOWL.
Peak Windows Job Object committed memory, including the fresh Python driver and all descendants, was 470,163,456 and 447,041,536 bytes respectively.
Both fit the accepted 30-second observed p95 and 512 MiB platform-specific budgets.
Six observations make the nearest-rank observed p95 the sample maximum; this is not a population percentile estimate.

Instrumented runs separately observed the actual analysis worker and retained its CPU and heap profiles.
Owned parse counts fell from 196 to 68 for OwlAPI and 208 to 75 for WebVOWL.
Native calls fell from 190 to 19 and 194 to 27, including complete independent list/continuation rechecks.
The check-first shortcut applied to 57 of 63 and 59 of 67 selected documents.
Actual native-stable reports still contribute their findings; native stability alone never authorizes suppression of prose diagnostics.
Whole-process counts fell from 382/390 to 46/62, including the measurement driver and Windows staging-access setup.

## Correctness and corpus identity

Every paired check produced the same complete public JSON bytes as the strict-policy baseline.
OwlAPI's three retained findings are a layout finding and trailing whitespace at lines 350 and 357 of its pinned Java CI rights review.
WebVOWL's four findings are a layout finding and trailing whitespace at lines 3–5 of its pre-registry decoupling design.
These are genuine existing strict-policy violations, rather than clean-corpus or false-positive claims.

Full baseline/candidate formatting on separate owned copies produced identical public results and all formatted file bytes across 4,386 OwlAPI and 2,466 WebVOWL files.
Only those two documents changed; a second formatting pass made no writes.
Original frozen corpora and consumer checkouts were preserved.
Fault tests exercise protocol attribution, unknown/duplicate findings, native/process bounds, staging configuration and identity changes, cleanup refusal, exhausted document budgets, and cancellation.
Existing semantic, literal, whitespace, physical local-link and replacement regression oracles remain active.

## Historical public repository comparisons

The following records describe the retired inputs and oracle checks at their original revisions.
OwlAPI and WebVOWL remain optional consumer trials.
Their trees, policies and reports are unnecessary for current qualification.

The earlier qualification workflow used the following public inputs.
Its full-corpus performance checks use complete public OwlAPI and WebVOWL revisions `073beefb7805130bc0452472d1a9c801471fbaf1` and `b0fe00404eedf12a59084871863500869474bd3a` as data.
No consumer code, configuration JavaScript, lifecycle scripts or private pilot overlay is executed or published.
Those public corpora differ from the separately frozen pilot proposals in nine/two metadata paths and one selected OwlAPI Markdown file; the Windows paired evidence above remains a separate workload.

The maintainer observer records six full runs per corpus/platform, every raw result, source revision and physical tracked-file manifest, before/after corpus identity, descendant quiescence, CPU and platform-specific memory measurements.
Each fresh Node process calls the installed package's public `runQuality` API through `scripts/performance-check.mjs`, selecting only `analyzerLimits: { maxDocumentDiagnostics: null }`.
The harness maps historical analyzer-limit leaf names to their current `analyzerLimits` keys.
This maintainer-owned override retains every finding on the complete public corpora without adding or editing their configuration files.
All other resolved consumer budgets remain active; consumer defaults and the 30-second/512 MiB qualification gates are unchanged.
Authored resource reports, qualification summaries and driver JSON status explicitly use UTF-8 with LF on every platform.
Raw child stdout and stderr retain the actual captured bytes; result identities hash those retained bytes.
Each candidate result must match the independently frozen baseline's complete diagnostics, selected paths, status and exit code under the versioned comparison rules.
Its package version and engine identity must match the installed candidate.
The v5 candidate emits schema 7 and identifies its lint and sentence findings with the `markdown` and `sentence` sources.
Retained oracle bytes keep their original identities and source labels.
The published 4.0.1 formatter corrected Markdown slash handling.
The [reviewed additions](https://github.com/Hadden-Industries/markdown-quality/blob/bc1039fc0bba3de115980c62551dd8ae9cb04a33/test/fixtures/performance-oracles.json) bind 164 extra OwlAPI findings and 19 extra WebVOWL findings in their original positions.
V5 keeps its own ordered additions and records `reviewedDiagnosticAdditionsSha256` for each corpus.
Its approved OwlAPI additions are 17 layout findings, for a total of 5,846 findings.
The formatter now splits all 148 previously fused lines across the two affected plans.
It no longer reports eight list paragraphs as kept, because nothing in them has to change.
WebVOWL retains 19 extra layout findings, for a total of 3,644.
The verifier translates the two versioned source labels only when reproducing that historical digest.
It also requires the entire original sequence and the updated counts by rule.

The revision-5 oracle in `test/fixtures/performance-oracles.json` replaces the earlier strict-whitespace report-schema-1 oracle.
It was frozen from source `763984e94f2122a949d2ad6f9bce5da9791015e8` with the explicit maintainer override, before the literal-protection optimization.
The complete historical reports are retained as compressed [correctness fixtures](https://github.com/Hadden-Industries/markdown-quality/blob/413ee5bb9b4a29398f02decbad6eed2753064272/test/fixtures/performance-incumbents/README.md), with their hosted acquisition provenance.
Before measuring a candidate, the qualifier verifies both complete canonical reports against those pre-existing oracle hashes, normalizing only package version.
Missing, corrupt or changed reports abort qualification.
CI uses this retained correctness evidence instead of installing and executing the unoptimized historical producer on each runner; no historical timing or memory measurement is reused as current candidate evidence.
The qualification report records `retainedIncumbentFullResultOracleVerified` and the verified full-result hash, rather than claiming a fresh historical execution.
The frozen corpus policies in `test/fixtures/performance-policies.json` are configuration schema 2 records.
The qualifier translates them into sparse schema 3 input with explicit `authored-gfm@1` severity overrides from `test/fixtures/performance-incumbent-severities.json`, so the frozen incumbents are compared like-for-like.
Intentional `authored-gfm@2` preset changes are adjudicated separately and never by rewriting the frozen oracle bytes.
The agreed policy fixtures establish the intentional style behavior; the corpus baseline detects any further result change from optimization.
OwlAPI selects 63 documents with 5,829 findings (5,799 line-length information, 24 heading-punctuation information, four layout errors and two whitespace errors); WebVOWL selects 67 with 3,625 findings (3,588 line-length information, 24 heading-punctuation information, ten layout errors and three whitespace errors).
The canonical hash authenticates all fields and findings of each retained historical report; candidate comparison uses the fields listed above because the translated fixture intentionally changes its effective configuration representation.
Finding, selection, status, exit-code and count parity are checked immediately after each observation so a mismatch stops before the remaining runs; compact counts do not replace complete diagnostic comparison.
It enforces the existing accepted timing and memory budgets and retains observations on failure without automatic retries.
Windows uses Job Object peak committed bytes; Linux samples summed process-group RSS every 10 ms, which may miss brief peaks and count shared pages more than once.
These metrics are declared independently and must not be compared as identical measures.
Hosted receipts and actual independent review reports gate delivery; this source record does not claim that merely defining the workflow qualifies the archives.

## Selected and deferred work

The historical 1.0.3 candidate included request-local owned syntax/layout reuse, private ephemeral external staging, bounded whole-document and list-item native checking, suppressed discarded long-line advisories, and the exact-input check-first shortcut.
Changing or unproven inputs retain the existing guarded formatting, semantic preservation and convergence pipeline.
Private staging is cleaned and the worker stopped before document replacement; inability to establish private staging retains the stdin path.
Abrupt host termination can leave private temporary files, as described in the [consumer guide](consumer-guide.md).

Commit `763984e` exposed whole-document copying for every opaque literal on the complete OwlAPI corpus, as well as an obsolete qualification oracle and an insufficient maintainer diagnostic allowance.
Opaque span protection and restoration now assemble each document in source order with a single marker scan, preserving literal payloads and rejecting missing, duplicate, malformed or unowned markers.
Further formatter/linter parsing work remains a separate measured follow-up.
A second analysis worker is not included: the largest observed Windows tree leaves only about 64 MiB under the accepted memory budget, less than one additional worker's configured heap allowance before its other allocations.
Lower-order selection/semantic/bookkeeping changes and compilation remain separate evidence-led follow-ups.
Recovery is the retained serial/per-document source baseline and each consumer's accepted preimage, rather than rewriting existing published archives or changing a pinned consumer via `latest`.
