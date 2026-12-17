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
