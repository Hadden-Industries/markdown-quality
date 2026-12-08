# Bind release corpus evidence to its qualifying run

**HISEW plan for the repair authorized on 2026-12-08.**
The inspected Markdown Quality base is `93e800b6c44a71c9e7a75425ad4d60ddbf7ef7f4`.
The requested scope is the six findings in the 22:12 review of that commit.
The user asked for an engine-managed implementation.
This execution uses the existing `three-oh-five` checkout.
HISEW closed the earlier cross-realm SDK execution administratively before starting this work.

## Route and accepted outcome

Use R2 because the changed evidence crosses hosted CI, release reuse, and archive verification and determines whether qualification can proceed.
The maintainer owns release policy and accepts the six findings as the scope of the repair.
Preserve optional benchmarks for minor and patch releases, required correctness checks, the explicit archived 4.0.0 evidence exception, and historical native archive compatibility.
This work concerns local changes, verification, and review.

## Qualifying evidence contract

A measured receipt binds the candidate package version, original build source, frozen OS and Node slot, producing run and attempt, and SHA-256 of the original report.
The compact measurements and maxima must agree with the reported originals.
The runner owns the original observations.
The authenticated build qualification proof owns the retained digest for each promoted slot.
An archive descriptor or filename carries a coordinate whose meaning must come from the frozen matrix.

- **REQ-01 and AC-01.**
  At archive admission, resolve the expected slot from the frozen matrix and verify the corresponding descriptor and report.
  For a promoted candidate, match the measured report digest and its presence to the same lane of the authenticated original CI proof.
  A valid two-platform archive passes.
  A conflicting slot or different original digest refuses before archive acceptance.
- **REQ-02 and AC-02.**
  During reuse, the downloaded original for each measured reference lane must exist and agree with its retained lane and current candidate.
  A valid pair promotes the existing archive.
  A missing or mismatched original causes the existing fresh fallback before any output is published.
- **REQ-03 and AC-03.**
  Fresh candidate qualification validates measured evidence before upload even when the workflow omits the reusable CI proof.
  Compare every original sample's package version before projection.
  Use the same receipt and sample checks that are required during readback.
  A correctly measured report passes.
  A different sample version, invalid measurement, missing sample, or mismatched aggregate refuses at the producer.
- **REQ-04 and AC-04.**
  Logs preserve the full quoted diagnostic filename when it fits the display budget.
  Shorten directory context first.
  The filename that fits alone but leaves insufficient space for an omission marker must survive.
  Keep the diagnostic rule, line, and bounded excerpts around the actual change.

## Contract trace and implementation strategy

- The measured runner writes the original with its per-sample version.
  The packed package qualifier invokes that runner on both reference platforms.
  Validate the raw measurement and the compact projection through the production qualifier, before emitting any candidate report.
  The optional CI receipt step uses the same measured-evidence contract.
- Release reuse authenticates its CI proof and downloads the measurement artifact from the producing job.
  Check the original in scratch through the shared measured-evidence reader before moving or reporting the reused qualification.
  Carry forward the source and artifact identities the workflow already verifies.
- Archive admission generates the expected candidate and registry report slots from the frozen matrix.
  Bind the report descriptor to its slot before looking up the original.
  Carry the return value of the existing build-evidence verifier into archive report validation.
  Keep the archived exception limited to recovery of its omitted incumbent field and preserve the original bytes.
- Keep diagnostic clipping local to the already bounded preview.
  Compare against the escaped display length, which includes quotes.
  Use the basename alone when the directory marker would displace it.

The affected readers are [CI receipt admission](../../scripts/ci-consumer.js), [fresh packed qualification](../../scripts/qualify-public-registry.mjs), [release reuse](../../scripts/release-reuse.js), [archival verification](../../scripts/release-assets.js), and the [Python observer](../../scripts/qualify-performance.py).
The shared original reader should enforce format, identity and observation invariants once.
Preserve the existing rules for deciding whether measurements are required.
The implementation uses the repository's existing release, verification, and artifact readers.

## Native verification declaration

The maintainer approved closing the blocked repair execution without verification credit and reopening it on this checkout with its eleven implementation edits preserved.
The new `hisew-verification.json` declares the local source-test suite as a native Node matrix using `test/*.test.js`.
This is the same 110-file set that `scripts/verification-suites.js` passes to Node for `npm test` when frozen package inputs are absent.
The declaration leaves the package scripts and their installed-package path intact.

Validate the new inventory against that source-file set.
The HISEW slice uses the `node:source-tests` check, with the six named test files covered inside its matrix.
The declaration uses the repository's existing 30-minute source-test limit.
Earlier diagnostic runs remain attributable to their original Work allocations.
The engine's current verification and review checkpoints govern this implementation commit.

## SLICE-001. Verify the same evidence at every release boundary

Deliver the measured evidence contract as one complete flow from fresh qualification through CI reuse and archive admission, together with the bounded failure message.
Land a signed local commit with file-by-file details after the engine records focused evidence.
Review that exact commit with the requested Astra Max reviewer.
Preserve any further formal assurance already selected for the final commit.

Verification uses the production readers and independently bound originals.
Engine-tracked verification covers the Node lane and CI-proof tests, release-payload and reuse tests, workflow checks, and observer tests that run the Python regression suite.
The acceptance checks for all six findings must run regardless of the availability of the full historical release tuple.

1. Exercise the fresh producer without a CI proof and verify that bad sample values or versions prevent the candidate result.
   Preserve the valid measured path and correctness-only patch path.
2. Run the existing provider-backed release reuse fixture with authentic artifact metadata and an original report of known bytes.
   Require rejection when its aggregate is absent or mismatched, with fresh qualification selected and no partial destination.
3. Exercise archived report admission with separately authored Linux and Windows reports.
   Check slot identity and the original CI lane digest against a separately frozen proof.
   Preserve the legitimate retained archive case.
   Keep always-runnable checks for the material decisions even when the full frozen payload fixture cannot run.
4. Exercise the case where a complete quoted basename fits by itself, the path is longer than the line budget, and there is insufficient space for the directory marker.
   Run the Python parity tests with optimization enabled.
5. Constrain HISEW's test selection to the maintained affected verification surface, record any artifact-dependent gaps, and verify source/workflow integrity.
   Replan this slice if a new consuming release decision or an inability to exercise a material boundary changes the required proof.

Likely verification files are `test/ci-proof.test.js`, `test/ci-lane.test.js`, `test/release-reuse.test.js`, `test/release-payload.test.js`, `test/workflows.test.js`, and `test/performance-observer.test.js` with its Python fixture.
The committed planning snapshot will name the selected literal files and check obligations.

## Release and recovery

None of the changes moves a registry label or publishes evidence.
The reusable fallback leaves the destination empty until checks complete.
Failed measured originals should identify the rejected contract in available workflow diagnostics.
Historical evidence remains available under its original identities.
Any required verification blocked by unavailable frozen assets stays visible in the HISEW handoff.
