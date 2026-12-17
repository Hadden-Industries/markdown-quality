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
  Include the quotation matrix, the 15 open review inputs, earlier gains, and the applicable Snapper and issued 4.0.1 comparisons.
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
Strict exits 2 while a fresh candidate install, an issued 4.0.1 SDK install, or isolated physical operations remain unavailable.
