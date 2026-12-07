# Migrate a repository to Markdown Quality 4.0.0

Upgrade a repository from Markdown Quality 3.0.4 to `@hadden-industries/markdown-quality@4.0.0`.
Keep its intended document selection and required checks, and verify any changes in diagnostics or formatted bytes.
OwlAPI’s migration at `aaacb2cf9a15ff4c3ff95aecf49990c67c6df952` is the worked example.

## Identify the changes

| Area                      | 4.0.0 target                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| npm installation          | `>=4.0.0` development dependency and an exact 4.0.0 lock. The core bundles Snapper WebAssembly. |
| Repository policy         | `.markdown-quality.json` with `schemaVersion: 4` when explicit.                                 |
| Execution profile         | `.markdown-quality-execution.json` with `schemaVersion: 3` when explicit.                       |
| Machine reports           | Operation-result schema `6` and the `engine` identity.                                          |
| Trusted Git qualification | Single core archive and an authenticated schema-3 profile bound to the lock and Wasm engine.    |

Use the repository’s declared development runtime and package manager.
The 4.0.0 package requires Node.js `>=22.13.0`, and the supported platform families are Windows x64 and glibc Linux x64.
Keep the application’s public runtime support governed by its own contract.
[4.0.0 release](https://github.com/Hadden-Industries/markdown-quality/releases/tag/v4.0.0) · [Supported runtimes and platforms](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/support-and-release.md#supported-runtimes-and-platforms)

## 1. Record the baseline

1. Record the starting Git revision and unrelated edits.
   Record the Node, npm, and tool versions, the manifest and lock paths, and the root each launcher selects.
2. Locate active calls in wrappers, npm scripts, hooks, and editor tasks.
   Include SDK callers, CI jobs, and evidence generators.
   Include nested tooling manifests and locks when the project installs the tool separately.
3. Use the existing installation to capture effective policy, execution settings, selected paths, and exclusions.
   Keep the diagnostics and exit statuses from the current checks.
   Capture a full-discovery run and any explicit-file route used in CI or hooks.
4. Save the original manifests, locks, policy, execution profile, and workflow pins.
   Save the exact bytes of any document you may format.
   Record hashes for representative excluded files and unrelated edits so you can verify preservation.

Start the inventory from the consumer repository root.

```sh
node --version
npm --version
git --no-optional-locks status --short --branch
rg -n --hidden -g '!.git/**' -g '!node_modules/**' 'markdown-quality|nativeThreads|nativeInvocationTimeoutMs|maxNativeOutputBytes|nativeStagingAccessTimeoutMs|maxNativeStagingCommandOutputBytes|nativeArchiveSha256|native-archive-sha256' .
```

Use the consumer’s existing check and inspection scripts for baseline evidence.
For a root installation of 3.0.4 without aliases, run the installed CLI directly.

```sh
node ./node_modules/@hadden-industries/markdown-quality/src/cli.js inspect --root . --json
node ./node_modules/@hadden-industries/markdown-quality/src/cli.js inspect-profile --root . --json
node ./node_modules/@hadden-industries/markdown-quality/src/cli.js check --root . --json
```

Keep any machine report with its original schema, captured inputs, and tool identity.
For versions older than 3.0.4, apply the intervening contract changes in order before qualifying 4.0.0.
[Versioned migration reference](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/migration-guide.md)

## 2. Declare the minimum and install the core

Remove direct declarations for `@hadden-industries/markdown-quality-linux-x64` and `@hadden-industries/markdown-quality-win32-x64` where they belong to the upgraded tool installation.
Set `devDependencies["@hadden-industries/markdown-quality"]` to `">=4.0.0"` and lock the initial migration to 4.0.0.
For isolated tooling, run the package commands in the tooling directory and pass the consumer’s real root to the CLI.
The install requests 4.0.0 and uses a command-local save prefix for the manifest range.
[npm save-prefix](https://docs.npmjs.com/cli/v11/using-npm/config/#save-prefix)

```sh
npm install --save-dev --ignore-scripts --save-exact=false "--save-prefix=>=" @hadden-industries/markdown-quality@4.0.0
npm ls @hadden-industries/markdown-quality --depth=0
node ./node_modules/@hadden-industries/markdown-quality/src/cli.js --version
```

Verify that the manifest and root lock declaration both say `>=4.0.0`.
Verify that the resolved lock entry and installed core are both `4.0.0` for this migration.
Check the locked archive URL and SHA-512 integrity against the versioned registry metadata.
Confirm `assets/wasm/snapper_bg.wasm` and its bindings are present in the installed core.
Review the resolved graph for other dependency changes and confirm the upgraded core has no platform-companion edges.
[4.0.0 registry metadata](https://registry.npmjs.org/@hadden-industries%2Fmarkdown-quality/4.0.0)

Replay the lock in an authorized clean installation with lifecycle scripts disabled.
Use `npm ci --offline --ignore-scripts` when its archives are cached.
For a core-only proof in an isolated tooling installation, add `--omit=optional`.
Use the existing optional-dependency policy for the full consumer dependency graph.
A later lock refresh can resolve a newer version in the range.
Qualify that change against the newly resolved version.

## 3. Update policy and execution settings

Change an explicit `.markdown-quality.json` version from `3` to `4`.
An omitted version remains valid, and the `authored-gfm@2` preset name stays the same.
Carry the existing include patterns, exclusions, lint policy, and link-check settings across the migration.
Compare resolved selections because supplied include and exclude lists replace package defaults.

Change an explicit `.markdown-quality-execution.json` version from `2` to `3`.
Keep the repository’s existing deadlines and ceilings.
OwlAPI’s ordinary execution profile became the following.

```json
{
  "schemaVersion": 3,
  "executionTimeoutMs": 30000
}
```

Rename the existing `analyzerLimits` keys in policy, profiles, and SDK options.
Carry the values across.

| 3.x setting                          | 4.0.0 setting                           |
| ------------------------------------ | --------------------------------------- |
| `nativeInvocationTimeoutMs`          | `sentenceFormatterTimeoutMs`            |
| `maxNativeOutputBytes`               | `maxSentenceFormatterOutputBytes`       |
| `nativeStagingAccessTimeoutMs`       | `privateDirectoryAccessTimeoutMs`       |
| `maxNativeStagingCommandOutputBytes` | `maxPrivateDirectoryCommandOutputBytes` |

Remove `nativeThreads`, including a `null` value.
Each document worker uses one Snapper engine thread.
Document concurrency defaults to `1`.
Request a higher count with CLI `--concurrency N` or SDK `concurrency`, and verify its memory use and throughput.
The sentence formatter timeout covers engine initialization and work per group.
The execution profile still controls the operation deadline.
Effective limits resolve from package defaults through policy and profile to invocation overrides.
Inspect the origins before changing a limit.
[Configuration and worker controls](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/migration-guide.md#configuration-and-worker-controls)

### Update SDK and report consumers where used

Keep SDK callers on the Node ESM entry with their existing root and file options.
Validate fresh reports with schema `6` or the installed `validateQualityResult` export.
`tools.snapper` reports the formatter version.
Use `engine` for the backend and the Wasm, bindings, upstream source, patch, and build identities.
Keep archived schema-1 through schema-5 reports in their original form.
Use `compareCheckReports` with each report’s captured inputs and original schema for cross-version comparisons.
Its comparison output uses schema `3`.

```javascript
import { runQuality, validateQualityResult } from "@hadden-industries/markdown-quality";

const report = await runQuality({ root: process.cwd(), mode: "check" });
validateQualityResult(report);
process.exitCode = report.exitCode;
```

For a CLI adapter, parse `--json` from stdout and keep human diagnostics from stderr.
Treat incomplete delivery as an operational failure and discard partial stdout.
[Library API and result fields](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/consumer-guide.md#library-api)

### Update trusted Git qualification where used

Generate the trusted profile from the admitted 4.0.0 release manifest and its installed lock.
Use schema `3` with `toolchain.lockFile` and `toolchain.coreArchive`.
Set `trustedProducer.packageVersion`, `sourceCommitId`, `coreArchiveSha256`, `coreArchiveIntegrity`, `lockSha256`, and `engine` from the admitted inputs.
Use the admitted `engine` tuple to bind the backend, target, and Wasm and glue digests.
The tuple also binds the upstream revision, patch digest, and build identity.
An authored top-level `engine` declaration must match the installed engine and `trustedProducer.engine`.
Keep `runtimes`, `requiredConsecutiveSamples`, and the explicit `sampleTimeoutMs`, `maxObservedMemoryBytes`, `maxStagedDataBytes`, and `maxStagedEntries` settings.

Remove `--native-archive-sha256` from the qualification CLI and `producer.nativeArchiveSha256` from the SDK request.
Keep `--producer-commit-id` and `--core-archive-sha256`, or `producer.sourceCommitId` and `producer.coreArchiveSha256` in the SDK.
Retain the existing trusted and candidate commit bindings and use a fresh, separate evidence output directory.

Pin an existing reusable `.github/workflows/markdown-quality.yml` call to the full admitted producer commit.
Use the trusted toolchain paired with that commit.
Retain the owner-reviewed environment and read-only workflow permissions.
Only the independently approved checkout supplies executable code, the profile, and the dependency graph.
Treat the candidate checkout as input data.
[Trusted execution profile and invocation examples](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/centralized-contracts.md#one-trusted-execution-profile) · [CI trust](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/ci-trust.md)

## 4. Compare selection, diagnostics, and formatted bytes

Run the installed tool from the consumer root after the package, policy, and profile changes.
Use existing aliases where they already invoke these commands.

```sh
npm exec --offline -- markdown-quality inspect --root . --json
npm exec --offline -- markdown-quality inspect-profile --root . --json
npm exec --offline -- markdown-quality check --root . --json
```

Compare selected paths and omissions against the baseline before repairing any files.
Add `--reconcile-inventory git` when the required full check reconciles tracked files with discovery.
Preserve the distinction between full discovery and literal paths after `--`.
An empty `--` or `--files-json '[]'` selects zero files.
Exclusions still apply to explicit paths.
The report lists Markdown dependencies read for link checks separately from the format selection.

Exercise the normal command path in three disposable fixtures.
Use a clean document, a document with a blocking finding, and an invalid configuration.
The expected check exits are `0`, `1`, and `2` respectively.
Verify the checks leave document bytes intact.
When a caller uses `--strict`, include a warning fixture and verify it blocks even if the display threshold hides it.

For layout changes, preview the exact affected files, review their diff, then apply the same selection.
Replace the example path with an existing, approved file named relative to the consumer root.

```sh
npm exec --offline -- markdown-quality format --dry-run --root . -- docs/affected.md
npm exec --offline -- markdown-quality format --write --root . -- docs/affected.md
npm exec --offline -- markdown-quality check --root . -- docs/affected.md
```

One documented 4.0.0 change is a three-line paragraph containing `One`, `<br />`, and `Another one.`
The formatter now joins it as `One <br /> Another one.` with a trailing newline in both single-file and batch operation.
Review that change in the affected prose and rerun checks after formatting.
OwlAPI’s observed layout repair separated a qualification link and the following paragraph in `docs/performance/baseline.md`.

Use a content edit for a missing link, label, or alternative text.
Use `normalize --dry-run` and then `normalize --write` only when prose NFC normalization is intended.
Review changed anchors and affected backlinks before an approved `--update-links` operation.
Recheck code spans, link targets, domain literals, exclusions, and unrelated edits after repairs.
[Repair selection and diagnostics](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/consumer-guide.md#read-diagnostics-and-choose-a-repair)

## 5. Refresh the consumer’s evidence and instructions

Document the `>=4.0.0` minimum, the locked version, and the bundled formatter.
Keep the existing script and CI entry points when they still cover the intended scope.
Update tests and generators that assume native companions or a native backend.

If the repository tracks dependency evidence, run its existing acquisition and verification workflow.
Regenerate evidence from the resolved lock and authenticated archives.
Verify registry identity, tarball integrity and contents, and required licence and signature evidence.
Refresh derived material inventories and package-source bindings from those facts.
Preserve historical native attribution.
Keep any required human review pending until the reviewer approves the new facts.

### OwlAPI reference implementation

OwlAPI moved from a `>=3.0.4` declaration and a 3.0.4 lock to an exact 4.0.0 pin and reconciled root lock.
It kept the authored-document selection, npm commands, and 30-second execution deadline.
The material generator checks the manifest, lock, and installed version against the same exact pin.
It also checks the registry URL, integrity, and bundled Wasm file.
Its tests expect a single development-only Markdown Quality component.
When reusing the generator, validate the minimum range and its root lock declaration.
Check that the resolved version satisfies the range and that the installed version matches the lock.

OwlAPI refreshed `docs/provenance/npm-package-evidence.json` and its content-addressed evidence.
It regenerated `docs/provenance/third-party-material.json` and updated three fields in `docs/provenance/rights-inventory.json`.

- `package.scopeAuthority.sourceManifestSha256`
- `externalDependencies.inventoryFactsSha256`
- `review.factsSha256`

The rights record kept its pending human review status.
For another repository, use the corresponding evidence owners and checks.

```sh
npm run inspect:markdown
npm run inspect:markdown:profile
npm run check:markdown
npm run test:markdown
npm run verify:npm-evidence
node util/generate-third-party-material.mjs
npm test -- --runInBand --runTestsByPath util/generate-third-party-material.test.js
```

These commands are OwlAPI-specific.
Use `verify:npm-evidence` with the complete checkout and its authenticated evidence corpus.
The material generator checks the tracked inventory by default.
Use `--write` to regenerate it after acquisition.

## Verify completion

- The manifest and root lock declare `>=4.0.0`.
  The lock resolves to 4.0.0 for this migration, and that version runs on the supported development and CI hosts.
- Selection and omission results agree with the intended scope.
  Any changes are documented with the relevant path and reason.
- Root and explicit-file checks report the expected 0, 1, and 2 outcomes in their fixtures.
  The final required checks pass with complete results.
- Formatting previews and applied changes agree.
  Excluded files, domain literals, and unrelated edits match the retained baseline where applicable.
- SDK and qualification consumers validate their current schemas and immutable inputs.
  Required CI jobs use the approved dependency graph and still report their expected statuses.
- Any current dependency evidence matches the new lock.
  Record both versions, policy and profile changes, verification commands, and reviewed document diffs.

## Restore the prior installation if needed

Restore the migration-owned files from the saved baseline.
Include the manifest, lock, policy, profile, wrappers, workflow references, and generated evidence.
Restore the original bytes of files changed by formatting.
Use the previous runtime and replay the old lock with `npm ci --offline --ignore-scripts` when its archives are cached.
Use the 3.0.4 installation’s optional-dependency policy so npm restores the matching native companion.
Rerun the original checks and compare the selected paths, reports, and saved sentinel hashes.
