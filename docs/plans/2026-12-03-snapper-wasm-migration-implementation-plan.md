# Ship Snapper WebAssembly in Markdown Quality and retire the native npm packages

**HISEW implementation plan · Owner design decisions confirmed 3 December 2026**

Publish one Node.js ESM package, `@hadden-industries/markdown-quality`, with a verified local Snapper WebAssembly module and its JavaScript bindings.
Someone installing that version should get the CLI, SDK and Git qualification capability with one Markdown Quality archive on either supported operating system.
Checking a repository must work offline with lifecycle scripts disabled.
A production switch depends on demonstrated end-to-end speedups on Windows x64 and hardware-accelerated Ubuntu 26.04 x64, complete correctness and resource evidence, and a working core-only release and recovery path.

The proposed cutover is the next available major version, `4.0.0` if still unused.
Keep every previously published version of the core and both companions installable from npm at its original name, version and tarball integrity.
Stop publishing new versions of `@hadden-industries/markdown-quality-linux-x64` and `@hadden-industries/markdown-quality-win32-x64` once the core-only release is qualified.
After public qualification and a proven restore, deprecate the reviewed versions of the two companions.
The [retirement procedure](#retiring-the-two-npm-packages) permits deprecation of the companion versions and prohibits unpublishing any core or companion version.

The owner selected the single-package direction and Ubuntu 26.04 for all new Linux testing.
Update the reference Node runtime from `26.13.1` to `26.14.0` before freezing the native control or qualifying any production WASM slice (`SLICE-000`), while leaving historical `26.13.1` prototype records verbatim.
Hardware-accelerated Linux speedups are a release hypothesis.
The historical Linux experiment used software emulation.
The [owner decision tree](#owner-decision-tree) records the confirmed performance gate, thread model and registry retention policy.
This document authorizes execution against the pinned baselines, interface contracts and acceptance criteria specified below; record branch ownership, sign-offs and applicable HISEW route records at gate activation.
Proposed R2 covers the runtime and breaking public contracts, with independent correctness, resource and platform verification.
Proposed R3 covers changes to release trust, restore authority and custody of the public release history.
Use the release owner and existing security, rights and provenance reviewers at the applicable boundaries.

## Baselines an implementer can reproduce

### Published product and implementation target

The measured public baseline was `3.0.4`.
Its tag peels to `01c86425337b8433ec0de5205fff373574ed62ae`.
The planning checkout was `three-oh-five` at `8407f6dc0a5d0fc85ba2210dc4b4ffe324ce6c36`, still declaring package version `3.0.4`.
Twenty-four runtime files differ between the tag and that checkout.
The later code adds supervised execution, safer file reads and replacement, cancellation, private-directory custody, and stronger candidate and qualification evidence handling.
Port at the current implementation boundary and measure a same-source native control as well as the immutable published product.
Record the actual clean source revision again when work starts.
[Published source](https://github.com/Hadden-Industries/markdown-quality/tree/v3.0.4) · [Operation](../../src/operation.js) · [Replacement](../../src/replacement.js) · [Git qualification](../../src/qualification.js)

The core already declares `"type": "module"` and maps the root export to its Node SDK.
Consumers install the core by name.
The published manifest declares both exact-version optional dependencies, and npm normally selects the eligible Windows x64 or glibc Linux x64 package.
The runtime locates its companion through package resolution, verifies its version and executable digest, and starts `snapper-fmt` as a child process.
Snapper supplies sentence-per-line layout and its prose checks.
Prettier, the GFM linter, Unicode repair, accessibility, links, filesystem safeguards and orchestration are separate existing responsibilities.
Keep public commands such as `check`, `format`, `normalize` and `inspect`, both CLI entry points, the public SDK and the Node-only export conditions.
Preserve the current support commitment for the first WASM release, including admission on supported hosts and the existing diagnostic on unsupported hosts.
Additional operating systems, architectures and browser support require their own qualification.
Tree-shaking and bundler dead-code elimination are explicitly out of scope for `4.0.0`.
The npm download contains every shipped file, and `package.json` must not claim global `sideEffects: false` unless proven across every public entry point in a dedicated follow-up.
[Core manifest](../../package.json) · [Native resolver](https://github.com/Hadden-Industries/markdown-quality/blob/6acd484acad11d335a140880878857332753a850/src/native-tool.js) · [Public SDK](../../src/quality.js) · [Support policy](../support-and-release.md)

| Published 3.0.4 member | Unpacked bytes | SHA-512 SRI of the published tarball                                                              |
| ---------------------- | -------------: | ------------------------------------------------------------------------------------------------- |
| Core                   |      1,374,957 | `sha512-2YVWxoVT08deFuheG4GvmGPZYNs88sKl3cCarFYRHCEinvAM+KckfttubbMEN3plLzJJuTJ55MHy/nakHlytcg==` |
| Linux x64              |     43,210,168 | `sha512-v/B5yLiMVhBSGBoUV5Y+xyOB7LY6BhZyeYRO08/NUPwDXcyMs0oJuCMUKLKtkbZGsyf/wrHz62DwiJO/30TkkQ==` |
| Windows x64            |     45,754,301 | `sha512-/+fATMKrmf4guf5GAKEsL6Cs+swwn1UP4DzSHw6ojiYbcUrCmaBCE2iF+Tf66uyUPimQQY5T0C1sCfiKq34bgA==` |

The installed native executable SHA-256 values were `b8d1975d40fc28314ce0e1191b484960685c66f2dc2bca2f5352e5d7e5f4a429` on Linux and `11f8a035c85a3df479b07338b52b438e9e0160c3c0e7c1f3558bb4579230a9d2` on Windows.
Both binaries came from Snapper `0.11.9`.
The platform packages also carry rights, notices and build evidence.
[Frozen native tool manifest](../../scripts/legacy-native-tool-manifest.json) · [Native build inputs](../../assets/native-build.json)

### Source selection and prototype reconstruction

Keep Snapper `v0.11.9`, commit `407c2beb04607f6ccb421e6f6418dcc00e4c1e94`, for the backend comparison.
Its upstream WASM interface exposes `formatText`, `formatRange`, `detectFormat` and `version`.
The native check diagnostics and output-budget checks are available in Rust and require a reviewed WASM export patch for production.
At planning time `v0.11.10` was the latest upstream release.
The repository's separate next-build candidate records a false-clean sentence-boundary case in that release, and the upstream fix merged after the release.
Keep the upgrade and any behavioural changes separately attributable.
Keep a small, reviewed source patch bound to the exact upstream commit until a released upstream interface meets the same contract.
[Upstream WASM API](https://github.com/TurtleTech-ehf/snapper/blob/407c2beb04607f6ccb421e6f6418dcc00e4c1e94/src/wasm.rs) · [Upstream diagnostic routines](https://github.com/TurtleTech-ehf/snapper/blob/407c2beb04607f6ccb421e6f6418dcc00e4c1e94/src/check.rs) · [Next-build status](../native-builds.md) · [Upstream correction](https://github.com/TurtleTech-ehf/snapper/pull/531)

The prototype used Rust `1.98.1`, its `wasm32-unknown-unknown` standard library and `wasm-bindgen-cli 0.2.126`, matching the pinned `wasm-bindgen` crate.
The upstream `Cargo.toml` and `Cargo.lock` SHA-256 values are `58f9c619a86a9b8f1bb776c4c3022e393a5c596260cf44c5b40272833ec400ff` and `ae679d5bed2cf65a72e422448bb7de70f9893ae4755f1d87ee38b3c27cfeb85d`.
Build with `cargo-auditable` (`0.7.7` per `scripts/release-sbom-tools.json`) using the single `wasm` feature from the patched source so `rust-audit-info` (`0.5.4`) and `syft` (`v1.54.1`) can inspect embedded crate metadata, and generate ESM glue using the web target.
Node loads verified local bytes through `initSync` after host verification rather than static import or `fetch`.
The web target describes the generated binding format.
The supported host for Markdown Quality remains Node.

```sh
cargo auditable build --locked --release --no-default-features --features wasm --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir <staged-core>/assets/wasm --out-name snapper --no-typescript target/wasm32-unknown-unknown/release/snapper_fmt.wasm
```

The experimental `checkText(input, config, longThreshold)` passed a `u32` threshold (truncating large safe-integer limits), returned values via `serde_wasm_bindgen::to_value` without an in-Rust byte ceiling and skipped `config.set_clause_breaks(false)`.
Production must extend the patch so both `checkText` (using explicit `Option<f64>` or explicit `suppressLong` handling and deterministic serialized output counting) and a bounded formatting entry point (checking output UTF-8 bytes before returning a JS string) enforce caller budgets inside Rust prior to JS allocation.
Reuse the pinned `build_splitter`, `format_text_with_splitter` and `check::collect_diagnostics` routines.
The native preset selects Markdown, unlimited line width (`0`), and clause breaks explicitly off (`false`).
All WASM `check` calls use the same prose-diagnostic normalization path (no `120` raw fallback or `2,097,153` CLI-threshold artifact), filtering `long`, preserving `fused` and `wrap`, enforcing physical trailing-newline-safe line counts (`text === "" ? 0 : text.split("\n").length - Number(text.endsWith("\n"))`), preserving literal exclusions and running independent list-item rechecks.
Test Markdown with nested containers, intraword underscores, slash pairs, Unicode, escaped punctuation and code comments, including the feature differences when the WASM build omits native CLI, Rayon, neural, Pandoc and tree-sitter features.
[Sentence policy](https://github.com/Hadden-Industries/markdown-quality/blob/6acd484acad11d335a140880878857332753a850/src/native-policy.js) · [Prose diagnostics](../../src/prose-diagnostics.js) · [Pinned native check modes](https://github.com/TurtleTech-ehf/snapper/blob/407c2beb04607f6ccb421e6f6418dcc00e4c1e94/src/main.rs)

The private `3.0.4-wasm.0` prototype packed 90 files, 881,415 bytes compressed and 3,136,924 bytes unpacked.
The comparable published core plus one companion totals 44,585,125 bytes on Linux or 47,129,258 bytes on Windows, excluding the common JavaScript dependencies.
The prototype WASM module was 1,739,854 bytes, SHA-256 `3fa69d8e547566b4d2f7d5b57079ac44fcdf54d0496a4dd6f5c4c6205921a0c9`.
The ESM glue was 15,404 bytes, SHA-256 `b7d45df72f187fca5566bd4750c91df383cc8b7a5dd0b269456783dd817d95a1`.
The private tarball SRI was `sha512-YztXr3xYofNRkW5mSY3+A4AZjpmEz/iJXj/OVtkmuf/+W0PSOnFDBiHN7O6G6eZtKDCMP/i2Q86W9egWZfpHyw==`.
It inherited a source identity and native qualification files from its published parent.
Its size and ordinary CLI smoke demonstrate feasibility.
A production release needs its own accurate source identity, rights material, qualification and measured final size.

The [source and measurement appendix](2026-12-03-snapper-wasm-prototype-evidence.zip) contains the exact two experimental patches, fixture/benchmark driver, per-input observations, all timing samples, package metadata, consumer locks and the follow-up Windows trace.
Its SHA-256 is `0b15156cca9b743d9be0181c3c038856d207eac3881e1794aa9c9206774db3b2`.
`REPLAY.md` identifies the public inputs and reconstruction steps, and `SHA256SUMS` identifies its other members.
The reference locks agree on 157 shared dependency records.
Only the local WASM tarball location was relocated in the portable consumer manifest and lock.
The packet contains text and source, with the old JS patch explicitly targeting the published core.
The decisions, obligations, inputs and results needed for implementation are recorded in this plan.

### What the measurements establish

On each system, all 72 engine inputs matched in formatted bytes, `wouldReformat` and ordered raw diagnostic kind, location and excerpt.
Those were 25 targeted fixtures and the 47 Markdown documents under `docs/` at the `v3.0.4` tag, 2,150,404 total bytes and 4,235 raw findings per backend.
A separate 256,518-byte input also matched.
All 57 Windows logical-document and batch SDK comparisons matched the fields inspected by the harness after excluding package version, including format candidate hashes, statuses and exits.
The two Windows backends both returned exit 2 and `NATIVE_FAILURE` in the one-millisecond timeout and 16-byte output-limit probes.
However, that 1 ms timeout probe ran against the 44-byte `fused.md` fixture with cold engine initialization, so it only demonstrated pre-call or post-return budget failure and did not prove interruption of a stuck mid-flight WASM call or full byte-budget enforcement inside Rust prior to JS allocation.
On Windows, the prototype's measured wall time also reflects differences between the WASM path and the `three-oh-five` native baseline: the baseline runs `src/execution-worker.js` with `stdinNativeChecks: true` (skipping `precheck()` in `src/operation.js`) and invokes `whoami.exe` plus `icacls.exe` for private temporary-directory hardening (`src/private-directory.js`), whereas WASM eliminated the Snapper subprocess and its per-check staging overhead.
A timed-out Windows write preserved input bytes and a retry produced the expected result.
An offline-capable Windows consumer installed the tarball with lifecycle scripts disabled, performed `format --write`, and checked the result clean.

Median elapsed milliseconds on Node `26.13.1` follow.
The Windows machine was a physical Core i9-12900K running Windows 11 x64.
The Linux comparison ran the published Linux x64 binary in Debian 13, glibc 2.41, under QEMU 10.2.0 TCG software emulation with four virtual CPUs.
There was one warm-up per backend and alternating order.
Windows used seven runs per CLI/SDK workload and nine per large-engine workload.
The Linux guest used three runs for each reported workload.

| Workload                               | Windows native | Windows WASM | Emulated Linux native | Emulated Linux WASM |
| -------------------------------------- | -------------: | -----------: | --------------------: | ------------------: |
| Cold CLI check, one clean file         |          984.2 |        936.9 |              15,441.4 |            14,933.9 |
| SDK check, 32 clean files              |          377.2 |        329.6 |            Unmeasured |          Unmeasured |
| SDK check, 32 files needing formatting |        1,582.1 |        302.7 |            Unmeasured |          Unmeasured |
| SDK format preview, same 32 files      |        1,692.4 |        375.7 |            Unmeasured |          Unmeasured |
| Direct adapter format, 256,518 bytes   |           72.7 |         50.9 |                 651.6 |               757.6 |
| Direct adapter check, 256,518 bytes    |          103.9 |         80.7 |               1,012.5 |             1,180.4 |

The first full Linux attempt hit an eight-minute whole-guest deadline before the driver wrote a completed report.
The shorter `engine-only` run deliberately skipped all SDK cases and both fault probes.
The guest's large-input WASM medians were 16.3% and 16.6% slower.
On Windows the same adapter calls saved 21.8 ms and 23.2 ms.
The native adapter includes the subprocess, pipes and report processing, whereas the warmed WASM adapter includes calls and data conversion inside the worker.
In a separate single Windows trace, the 32-file clean native check launched Snapper once.
The dirty check and dirty format preview each launched two check processes and 64 formatting processes, including convergence passes.
The dirty check spent 1,118.9 ms of 1,473.5 ms inside those calls, including Snapper's work.
WASM launched zero Snapper processes.
A fresh `snapper-fmt --version` cost a median 15.2 ms on that machine.
This supports the subprocess-cost explanation for Windows.
The guest combines native code generation, V8's WASM machine code, input/output conversion and TCG translation, so the cause and size of any hardware Linux difference remain open.

The private driver records most mismatches and resource outcomes and prints a summary even when they differ.
It also compares SDK report fields from the baseline side, which can miss new top-level candidate fields.
Read the recorded individual outcomes for the historical claim.
The production differential runner must fail on missing, extra or changed fields, incomplete coverage, unexpected exits, exceeded limits and changed bytes.
Checkpoint each workload and each platform during execution so an interrupted run retains its completed observations without passing its remaining obligations.

## Updating the reference Node runtime from 26.13.1 to 26.14.0

Update the repository's reference Node runtime pin from `26.13.1` to `26.14.0` in a standalone preparatory commit (`SLICE-000`) before freezing the `3.0.4` native baseline or starting any WASM runtime slice.
This separates runtime-pin drift from WASM behavioural changes and aligns every local, hosted CI, container and consumer test lane on the active Node `26.14.0` toolchain.
Preserve `26.13.1` verbatim in historical prototype records, signed `3.0.3`/`3.0.4` historical notes and the March–December prototype zip manifests so archived evidence remains attributable to its original runtime.

1. **Update the canonical source of truth.**
   Edit [the Node support manifest](../../assets/node-support.json) so `"reference"` changes from `"26.13.1"` to `"26.14.0"`, keeping `"floor": "22.13.0"`, `"compatibility": ["22.23.4", "24.22.2"]`, `"producerNpm": "12.2.3"` and `"consumerNpm": "11.21.2"` unchanged unless the release owner separately schedules another toolchain bump.

2. **Regenerate all generated Node projections from the manifest owner.**
   Run `npm run sync:node` (implemented in [the Node projection script](../../scripts/project-node-support.js)) rather than hand-editing generated targets.
   Verify the diff across `.node-version`, `.github/bootstrap-node.json`, [the Node compatibility guide](../../docs/node-runtime-compatibility.md), and every workflow `node-version:` literal scalar (such as `publish.yml` and `promote-release.yml`, alongside matrix expressions driven by `scripts/node-matrix.js`).
   Also inspect [the implementation status ledger](../../docs/implementation-status.md), `package.json`, `.github/bootstrap-node.json`, and non-projected references to confirm no live operational documentation still names `26.13.1` as current while historical notes keep `26.13.1`.

3. **Run the full Node policy and workflow test suite.**
   Verify parity via `npm run check:node` (which validates [the CI Node policy](../../scripts/ci-node-policy.js) and projected files), `npm run check:ci`, `npm run check:source`, `npm run check:full`, and the dedicated suites covering `test/node-support.test.js`, `test/node-projections.test.js`, and `test/workflows.test.js`.
   Confirm local `node --version` reports `v26.14.0` before recording the updated native control baseline.

```sh
npm run sync:node
npm run check:node
npm run check:ci
npm run check:source
npm run check:full
```

[Node support manifest](../../assets/node-support.json) · [Node projection script](../../scripts/project-node-support.js) · [Node matrix builder](../../scripts/node-matrix.js) · [CI Node policy](../../scripts/ci-node-policy.js)

## Production design and compatibility

### D1 · Public surface and migration

Use ESM, the existing npm name and a major release because the execution-profile and producer-evidence contracts name separate native archives, `nativeThreads` exposes real scheduling behaviour, and configuration, execution, result and CLI flags change breakingly.
After `SLICE-000` updates the runtime policy, the source Node matrix has a floor of `22.13.0`, compatibility pins `22.23.4` and `24.22.2`, and reference `26.14.0`, with producer npm `12.2.3` and transported consumer npm `11.21.2`.
Re-read [the policy](../../assets/node-support.json) at implementation and freeze its resolved matrix.
The initial deployment covers the current Windows x64 and glibc Linux x64 support line.
Use Ubuntu 26.04 for every new Linux proof and assert release and architecture inside the environment actually executing the tests.
Identify the baseline's supported glibc 2.39-or-later range and Windows x64 runtimes in the compatibility guide.
Distinguish Node's own host requirements from the retired executable's glibc symbols and Visual C++ dependencies.
Qualify any broader support claim separately.
Tree-shaking and bundler dead-code elimination remain explicitly out of scope for `4.0.0`; do not publish `sideEffects: false` claims unless a dedicated follow-up bundle proof establishes safety across every public entry point.

Preserve deterministic layout, meaningful literal bytes, independent GFM and prose findings, links, NFC behaviour, complete attribution, exit 0/1/2, effective policy origins and guarded writes across normal inputs.
Preserve diagnostics from a stable precheck, second-pass convergence and the exact-input fast path.
Retain `tools.snapper` with the verified upstream version (`0.11.9`) and `source: "snapper"` for its findings, preserving `effectiveIdentityPrefix` and `authored-gfm@2` compatibility rules.
Add explicit top-level `engine` provenance (backend, target, WASM digest, glue digest, upstream commit, patch digest and build metadata) in the versioned result and execution contracts.
Result comparison must retain its historical schema readers (supporting v1–v5 baseline results and v4+ WASM results) and interpretation of old reports.

Bump the public contract schema versions cleanly across all breaking shapes: `configuration` (`3` -> `4`), `effective-configuration` (`3` -> `4`), `result` (`5` -> `6`), and `execution` (`2` -> `3`), while keeping `comparison` (`3`) backwards-compatible or explicitly bumped only if comparison output adds required fields.
Regenerate all four analyzer-limit projections and every standalone public schema from their owners (`scripts/generate-schemas.js`), including the execution profile and qualified producer tuple.
Remove `--native-archive-sha256` from [the CLI admission boundary](../../src/cli-admission.js) and Git qualification inputs, returning actionable migration errors when legacy native flags or native config keys appear.
Keep the public `OperationError` diagnostic code contract stable across backends (`MISSING_TOOL`, `TOOL_IDENTITY`, `TOOL_VERSION`, `UNSUPPORTED_PLATFORM`, `NATIVE_FAILURE`, `NATIVE_REPORT`) and retire `NATIVE_STAGING` and `NATIVE_CLEANUP` from the active runtime path once subprocess Snapper staging is removed.
Exercise `validateQualityResult` and `compareCheckReports` as consumers, including missing members, stale native tuples and mixed-version reports.
Give a 3.x user a migration table and one working example for repository config, SDK options, CLI, trusted execution profiles and programmatic Git qualification.
Use explicit versioned readers for historical evidence and explicit migration guidance for obsolete current input.
Keep the empty zero-config path working.
[Current contracts](../centralized-contracts.md) · [Schema generators](../../scripts/generate-schemas.js) · [Result validation](../../src/result-validation.js) · [Report comparison](../../src/report-comparison.js)

### D2 · Build, trust and distribution rights

Extend the existing controlled producer to build the single `wasm32-unknown-unknown` module with `cargo auditable build` (`cargo-auditable 0.7.7`) and matching ESM glue once from locked source, the reviewed binding patch, pinned Rust/standard library and the matching verified wasm-bindgen binary (`0.2.126`).
Use the locked WASM-only Cargo feature graph and prove the four-link SBOM extraction chain in `SLICE-001` before advancing to production integration.
The links are `cargo-auditable 0.7.7`, `wasm-bindgen 0.2.126`, `rust-audit-info 0.5.4` and the separately pinned Syft verifier described below.
Record the patch, source commit, Cargo manifest/lock, tool checksums, target, linker/profile, imports, exports, memory declarations, generated glue, module and final packed files by digest.
An independent cold build checks reproducibility or resolves explained toolchain-dependent differences before the accepted bytes are frozen.
Consume the identical frozen artifacts in all runtime lanes.
Installation must work with `--ignore-scripts --omit=optional` and ordinary offline lock replay.
A publisher stage receives trusted artifacts without building or fetching a formatter during install or runtime.

Reconcile the actual WASM module, generated bindings, Rust runtime, embedded data and shipped notices against the build graph, source JS SBOM, distribution SBOM and independently extracted recipient inventory via updated [distribution inventory](../../scripts/distribution-sbom.js) and [distribution SBOM verifier](../../scripts/qualify-distribution-sbom.js) rules for a hybrid JS + WASM single core.
Distinguish build-only components from shipped material, and keep concise recipient notices inside the npm core tarball (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, Snapper's MIT notice and compact third-party Rust summaries) while storing full archival HTML/JSON build telemetry (such as `COPYRIGHT-library.html`, which alone adds ~1.51 MiB unpacked, and full Cargo/Syft SBOM JSON outputs) in GitHub release assets and evidence bundles.
Verify the actual licence and source-delivery obligations of each shipped component and retain their original notices and corresponding source, patch and build inputs.
The repository remains AGPL-3.0-only and Snapper's original MIT notice accompanies the shipped work.
The legacy native rights supplement, including its `MPL-SOURCE.tar.xz` source archive, belongs to its frozen native component set.
Determine the new distribution's obligations from its actual graph and bytes.
A copied legacy SBOM, the prototype's MIT notice alone or `cargo metadata` alone cannot establish that coverage.
Get independent rights/security disposition for the new build and recheck current official compiler/bindgen releases and advisories at adoption.
Lock and scope any tool upgrade separately from the port so its effect can be measured.
[Existing build and rights process](../native-builds.md) · [Security and retention policy](../../SECURITY.md) · [Distribution SBOM verifier](../../scripts/qualify-distribution-sbom.js)

#### WASM inventory verifier decision, 3 December 2026

The owner approved building a separate verifier from Syft `v1.54.1`, source commit `b254e6d92f28c3868a755f62fb3ca8f26e9fee76`, with discovery of `application/wasm` enabled in the Rust auditable-binary cataloger.
The stock Windows release detected 213 Rust crates in the frozen `3.0.4` Windows executable.
On the patched WASM with SHA-256 `26b7092bb8323df5e2234e19a41f082cab91999ddce437bde4169ad55ed397b8`, it detected zero in direct file, explicit Rust cataloger, directory and all-cataloger scans.
The `.dep-v0` section survived wasm-bindgen, and `rust-audit-info` recovered the same 48 runtime and 10 build-only crate records from both WASM stages.
The upstream Rust parser already reads the embedded section when its cataloger receives a WASM file.

Use the distinct `1.54.1+markdown-quality.wasm.1` build for WASM evidence.
Its pins bind the source archive, Go distribution, input lock, discovery patch and reproducible executable digest.
The Windows producer builds both Windows x64 and Linux x64 verifier executables from those inputs.
Ubuntu 26.04 SBOM jobs use the separately pinned Linux executable and qualify its execution on that platform.
Verify that executable before inventorying the exact WASM recovered independently from the private core archive.
The resulting Rust inventory must match the runtime records from `rust-audit-info`, with build-only records excluded and a missing metadata section causing qualification to fail.
The archived 3.x readers and stock Syft pins document how to verify the original native inventories.
[WASM verifier inputs](../../scripts/snapper-wasm-syft.json) · [Discovery patch](../../scripts/snapper-wasm-syft.patch) · [Verifier build](../../scripts/build-wasm-syft.py) · [Snapper WASM producer](../../scripts/build-wasm.py)

Fresh Snapper builds at each of two fixed Windows roots reproduced their respective raw module, final WASM, glue and embedded crate audit byte for byte.
Changing the absolute root changed the root Rust code-generation unit and linked code and data sections before wasm-bindgen.
The [build recipe](../../scripts/snapper-wasm-build.json) pins `C:\ProgramData\markdown-quality-wasm-build` as the canonical Windows root and records the admitted module and glue digests.
The producer creates that root exclusively using the repository's private-directory mechanism and requires the exact pinned output bytes.
An explicitly experimental build can run in a different fresh root and records its results without authorizing the resulting artifacts.
The private package stage requires a qualified producer receipt for the exact build recipe and artifacts.

For a qualified Windows run, provide the verified input archive directory and the pinned WASM Syft executable.
The producer uses the canonical root automatically.

```powershell
py -B scripts/build-wasm.py --inputs $verifiedInputs --syft-wasm $verifiedWasmSyft
```

An existing canonical directory causes an exclusive-creation refusal.
To retry a known good or interrupted run, match the directory to the operator's original invocation and creation observation.
Verify that the absolute path and its ancestors are regular directories, the directory owner is the build account and its protected ACL names the expected account.
Move that verified directory to a fresh task-owned evidence location before retrying.
Retain the command and logs, the applicable build receipt and output bytes, and the original directory path with the handoff.
If ownership or identity cannot be established, leave the existing directory untouched and resolve custody before another qualified build.

The producer independently walks the locked Cargo target and feature resolution from Snapper's root and compares its source, version and role records with the embedded audit.
Development edges are excluded, proc-macros and build dependencies enter build scope, and runtime reachability takes precedence for shared crates.
This accounts for conservative Cargo reachability alongside the separate notice and Rust standard-library evidence.

Split tool metadata lookup from WASM runtime loading so metadata queries, `inspect`, `--help` and non-Markdown paths never load the glue or compiled module eagerly (unlike static `import` in `src/result-construction.js` / `src/wasm-tool.js` paths).
Also eliminate duplicate `resolveTool()` calls on hot paths (such as the two calls inside `qualifyGitMarkdown` in `src/qualification.js`).
Inside document workers, load the module and glue from fixed package-owned paths via `openRegularFile` (rejecting symlinks and special files), compute and verify exact SHA-256 digests against `assets/tool-manifest.json` BEFORE executing any glue code, and load verified glue bytes via a verified local `data:` module import rather than static unhashed `import ... from "../assets/wasm/snapper.js"`.
Compile and validate the verified WASM bytes via `new WebAssembly.Module(verifiedBytes)`, inspect `WebAssembly.Module.imports(module)` and `WebAssembly.Module.exports(module)` against a strict manifest allowlist (rejecting any WASI, filesystem, network or unapproved host callbacks before instantiation), and instantiate with `initSync({ module })`.
Treat symlinks, mismatched digests, substituted glue, ABI/version mismatches, initialization errors and WASM traps as actionable operational failures (`TOOL_IDENTITY`, `TOOL_VERSION`, `NATIVE_FAILURE`).
Exercise the generated glue with network disabled and a failing `fetch` sentinel.
Avoid repeated full reads, hashes or per-document compilation while preserving the original identity at each trust boundary.
Give each document worker its own mutable `WebAssembly.Instance`, and benchmark a host-validated shared immutable `WebAssembly.Module` passed over worker messaging versus per-worker compilation at both Node `22.13.0` and `26.14.0` before deciding whether to share compiled code across workers.
Measure copy/compile cost at concurrency 1 and at supported higher concurrency.
[Upstream JS deployment targets](https://wasm-bindgen.github.io/wasm-bindgen/reference/deployment.html) · [Node worker limits](https://nodejs.org/download/release/v22.13.0/docs/api/worker_threads.html#new-workerfilename-options)

### D3 · Preserve the worker, resource and write contracts

Replace Snapper resolution, invocation and grouped checks inside the existing document-analysis path.
Remove `internal.stdinNativeChecks` from supervised CLI execution (`src/execution-worker.js` and `src/operation.js`) once subprocess batching retires so `precheck()` runs consistently across CLI and SDK under the WASM backend; document this explicitly as an intentional control delta from `3.0.4`.
Wire `AbortSignal` (`signal` in `src/operation.js`) directly to `closeAnalysis()` so mid-flight cancellation terminates active workers immediately rather than polling after return.
Retain the worker pool's default concurrency of one, deterministic result and failure ordering, input ownership and serialized replacement.
Keep the current supervised CLI's cancellation and stdin-only handling, and the direct SDK's read, hard-link, root, parent, permission and preimage checks.
Validate marker restoration, parsed meaning, physical line endings and second-pass convergence before a candidate becomes writable.
Quiesce all workers before the first replacement and recheck cancellation at the existing commit boundary.
A failure after a prior successful replacement must still report the written and pending paths accurately.
Keep inspection and empty selections consistent with their existing identity checks.
Remove only staging exclusively owned by the Snapper subprocess path.
Candidate staging, evidence collection, the Python qualification observer and other approved host tools have separate callers.
[Formatter](../../src/formatting.js) · [Worker pool](../../src/document-analysis-pool.js) · [Supervised execution](../../src/execution-worker.js) · [Staging](https://github.com/Hadden-Industries/markdown-quality/blob/6acd484acad11d335a140880878857332753a850/src/native-staging.js) · [Private directories](../../src/private-directory.js)

Treat the following as migration contracts, including configuration, SDK overrides, execution-profile precedence, effective values and origin reporting.

| Existing control or rule                                                | Production requirement                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nativeInvocationTimeoutMs`, default 15,000 ms                          | Rename to `sentenceFormatterTimeoutMs` (default 15,000 ms) in the v4 contract and reject the old key with migration guidance. A group receives one deadline across initialization and all its documents. Carry forward earlier enclosing document and operation deadlines. A host controller outside the executing WASM stack interrupts a stuck call via worker termination, awaits exit, poisons that instance and rejects late replies.                  |
| `maxNativeOutputBytes`, default 8,388,608 bytes                         | Rename to `maxSentenceFormatterOutputBytes` (default 8,388,608 bytes) in v4. Enforce exact UTF-8 byte ceilings inside Rust (`Option<f64>` / `u64`-safe accounting, never `u32` truncation) across BOTH `formatText` and diagnostic serialization in `checkText` BEFORE converting oversized strings or reports into JS objects, plus deterministic host framing accounting. Document any wire-format threshold difference with explicit migration examples. |
| `nativeThreads`, default 1, positive values or `null`                   | In 3.x this controls Rayon scheduling, including native file batches. Under Q2 the new major uses one WASM engine thread per document worker and removes `nativeThreads` from the v4 schema. Reject explicit legacy values with migration guidance. Document-worker concurrency remains the supported, independently configured parallelism control.                                                                                                        |
| `nativeStagingAccessTimeoutMs` and `maxNativeStagingCommandOutputBytes` | Rename to `privateDirectoryAccessTimeoutMs` and `maxPrivateDirectoryCommandOutputBytes` while preserving the live Windows private-directory ACL budgets (`whoami.exe` and `icacls.exe`). They bound identity and ACL hardening used by candidate staging, qualification and evidence outputs after Snapper file batching disappears. Update descriptions and test every remaining caller.                                                                   |
| Finite values, lifted limits and `null`                                 | Preserve caller control and `resourceLimitMode: "unlimited"` across applicable ceilings. Retain the default 30-second document deadline and distinguish observed process-tree memory (`maxProcessTreeRssMiB`), Node `maxWorkerOldGenerationMiB` (128 MiB) and WASM linear memory. Refuse obsolete keys with actionable migration guidance at the v4 schema boundary.                                                                                        |

The prototype checked a compact JS serialization after allocating it, omitted output-byte bounds on `formatText`, passed a truncating `u32` threshold, left `initialized = true` after a WASM trap, and reset its timeout per document.
Its module also declared an initial 24 WASM pages of 64 KiB (1.5 MiB) with no declared maximum (`wasm32` WebAssembly 1.0 linear memory never shrinks), while Node's 128 MiB `maxWorkerOldGenerationMiB` excludes external `ArrayBuffer` and WASM linear memory.
In `SLICE-001` measure large strings, dense diagnostics, concurrent workers and repeated runs with the actual allocator and process tree, enforce a calibrated maximum WASM memory ceiling (`--max-memory` or guarded allocation limit) plus automatic worker recycling above a high-water WASM linear-memory threshold, and permanently poison (`initialized = false`) any worker whose WASM instance traps (`panic = "abort"`) before terminating and replacing it.
If the worker design fails an applicable finite limit, evaluate stronger isolation around a single long-lived engine per analysis operation, repeat the end-to-end comparisons and keep activation blocked until the promised limit is demonstrable.
Account for unavoidable platform limits separately from configurable package ceilings.
[Analyzer limits](../../src/analyzer-limits.js) · [Current control definitions](../plans/2026-11-02-public-naming-audit.md) · [Worker deadlines](../../src/document-analysis.js) · [Resource tests](../../test/remaining-resource-controls.test.js)

Validate the new check report inside the producer/consumer boundary.
Set the pinned Rust `FormatConfig.clause_breaks` field explicitly to `false`, pass uniform `suppressLong` / `Option<f64>` bounds (never a `120` raw fallback or `2,097,153` CLI sentinel), and fix the physical line-count check to handle trailing newlines cleanly (`text === "" ? 0 : text.split("\n").length - Number(text.endsWith("\n"))`, avoiding the off-by-one bug seen in prototype `wasm-tool.js`).
Require exact fields, a boolean drift flag, recognised finding kinds, valid physical line ranges, an excerpt of at most 203 Unicode scalars, and one finding per defined kind and line.
Bind every input to one result with deterministic order, disallowing omitted-clean ambiguity so every clean entry carries explicit empty diagnostics and `wouldReformat: false`.
An extra, duplicate, missing, over-budget or misattributed non-clean result invalidates the batch.
Exercise 31, 32 and 33 inputs, the existing 4 MiB grouped input boundary, empty documents, truncated output, clean reports at very small ceilings, a single huge input, WASM traps followed by retry in a fresh replacement worker, and limits just below, at and above each boundary.
Preserve the per-group timeout and output budget when an internal loop processes individual documents.
Check failed-group behaviour, hard mid-flight infinite-loop / pathological-input timeout with the outer document deadline lifted, `AbortSignal` cancellation, explicit `null` overrides and cancellation during a physical write.
Bind a reusable precheck to `(inputIdentity, moduleSha256, glueSha256, sentencePolicyIdentity)`.
A cached clean report still supplies and validates its independent diagnostics.
[Current group validator](https://github.com/Hadden-Industries/markdown-quality/blob/6acd484acad11d335a140880878857332753a850/src/native-checks.js) · [Batch protocol tests](https://github.com/Hadden-Industries/markdown-quality/blob/6acd484acad11d335a140880878857332753a850/test/native-checks.test.js) · [Resource overrides](../../test/resource-overrides.test.js) · [Current branch security regression suite](../../test/security-remediation.test.js)

#### Physical SDK formatting around an HTML line break

On 3 December 2026 the owner approved consistent CLI and SDK formatting for a paragraph broken around `<br />`.
For the UTF-8 input `One\n<br />\nAnother one.\n`, the published 3.0.4 single-file CLI and logical-document SDK produced `One <br /> Another one.\n`.
The 3.0.4 physical batch SDK could report the original file clean.
The published multi-file CLI also left the original bytes intact when the file was checked, previewed and written in a three-document batch.
In these examples, `\n` represents a line feed.

The 4.0.0 physical check must report one `layout` finding for this fixture.
Its preview and write must produce the same bytes as the CLI and logical SDK, including the final newline.
A check of the written file must be clean.
Reuse a grouped clean result only when its input matches the protected text sent to the formatter.
Record this file's physical check and preview differences explicitly in the native comparison and continue to compare the remaining diagnostics, protected literals and corpus bytes against their original oracles.
[Consumer migration guide](../migration-guide.md#formatting-around-an-html-line-break)

### D4 · Version the whole release and qualification contract

Choose the expected distribution shape from the trusted, versioned release contract and source-bound manifest.
The cutover rollback target consists of the published 3.0.4 core, Windows companion and Linux companion with their original digests and corresponding source.
For the new release, it requires exactly the one named core, its archive SHA-256/SHA-512 SRI, the WASM/glue/build identities and the required source and rights materials.
Reject a new manifest with an extra native archive, an old manifest with a missing companion, mixed receipt versions, altered components, or an unexpected package name.
Archive count supplied by a caller, the absence of a file and an empty native list grant no authority to weaken validation.
Preserve the historical provider mappings, journals, approvals, signed source and release assets in their original releases and Git history for on-demand audit.
Test qualification and recovery of the current single-core operation, then exercise a fresh owner-authorized restoration of the pinned 3.0.4 target.
[Release membership](../../scripts/release-identity.js) · [Archive verifier](../../scripts/release-assets.js) · [Evidence reuse](../../scripts/release-reuse.js)

Implement these changes through their owning paths.

| Consumer                                | Change and discriminating proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Package staging and version projection  | `stageCore` currently replaces two source `file:` optional edges with exact registry versions. `packRelease` verifies the native inventory, fixes Linux executable mode, packs both companions then the core. Project a clean new core manifest and lock, stage only admitted WASM files and compact notices, add generated `assets/wasm/snapper.js` to `.prettierignore` so byte identity stays intact, update `.dependency-cruiser.json`, `scripts/architecture.js`, `scripts/bundled-dependencies.js` and `.test-impact.json`, and retire `assets/snapper.toml` / `scripts/generate-native-policy.js` once no preset caller remains. Remove obsolete local companion manifests, generated-version targets, lock symlinks and package-version notice exceptions when their last caller goes. Keep the published artifacts and source needed to reproduce historical results. Verify the unpacked file allowlist, two bins, Node exports and engine integrity without any Markdown companion installed.                                               |
| Git qualification CLI and SDK           | `qualifyGitMarkdown` and `markdown-quality-qualify-git` currently require source, core and host-native SHA-256 values, per-platform native archive paths and a matching npm lock. Version the trusted profile, producer identity, request, sample/window receipt and consumer validation together, removing `--native-archive-sha256` from `src/cli-admission.js` and eliminating the duplicate `resolveTool()` call in `src/qualification.js`. Bind real clean source, candidate/trusted revisions, core bytes and SRI, embedded engine and glue, installed lock, observer and actual runtime. `nativeExecutableSha256` belongs to legacy records. Reject swapped origins, stale source identity, dummy native hashes, mismatching locks or receipts whose engine differs from packed bytes. Exercise both CLI entry points, SDK, candidate staging, `scripts/qualify-performance.py` validation against `result.schema.json`, `scripts/performance-check.mjs` and evidence readback.                                                                 |
| Distribution and supply-chain evidence  | Generate matching source and distribution SBOMs and per-recipient inventories from the actual packed hybrid JS + WASM core using `cargo-auditable` (`0.7.7`) -> `wasm-bindgen` (`0.2.126`) -> `rust-audit-info` (`0.5.4`) -> the [D2 WASM inventory verifier](#wasm-inventory-verifier-decision-3-december-2026). Authenticate source materials for the Rust patch, locked target graph, toolchain, generated outputs and notices in `scripts/release-materials.json`. Update `scripts/distribution-sbom.js`, `scripts/qualify-distribution-sbom.js`, `scripts/collect-json-documents.py` (dropping current three-archive and `MPL-SOURCE.tar.xz` checks while retaining the original released materials) and `.json-quality.json` (updating `minimumDocuments` and `packages/*` exceptions). Keep full HTML/JSON archival build telemetry (`COPYRIGHT-library.html` adds ~1.51 MiB unpacked on its own) in release assets rather than the npm tarball. Test missing notices, substituted WASM/glue, omitted graph members and wrong-release evidence. |
| Hosted, public and recovery controllers | Refactor `.github/workflows/publish.yml` (replacing two-phase companion stages and `RECOVERY_RUN`/`RECOVERY_ORIGINS_SHA` gating with a single-phase `core-only` path) together with `scripts/check-workflows.js` (removing hardcoded 3-member step-name checks), `scripts/publication-steps.js`, `scripts/release-operation.js`, `scripts/release-stage-guards.js`, `scripts/release-assets.js`, `scripts/release-reuse.js`, `scripts/verify.js` and `.github/workflows/promote-release.yml`. Scope publication-stage inventory to the current single core. Resume its own unsettled operation against the original provider run, attempt, source and archive identities. Roll back the 4.0.0 cutover through the pinned 3.0.4 target and fresh owner approval. Retain protected credentials, signed tags, 2FA and immutable GitHub releases.                                                                                                                                                                                                          |
| Documentation and consumer projections  | `docs/release-templates/*.in`, `docs/release-versions.json`, `assets/node-support.json` and the version/node projection scripts own generated release docs, security and consumer instructions. Update the sources, regenerate once and inspect the projections. Reconcile all executable examples, runtime policies, staged-tarball instructions, restore examples and historical notes. Old signed notices, JSON Quality evidence and unrelated native floor fixtures keep their original meaning.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Key implementation owners include [core staging](../../scripts/core-package-stage.js), [packing](../../scripts/pack.js), [version projections](../../scripts/project-package-version.js), [shared Git qualification](../../scripts/shared-qualification.mjs), [Git qualification CLI](../../src/qualify-git-cli.js), [CLI admission](../../src/cli-admission.js), [qualification evidence](../../src/qualification-evidence.js), [distribution inventory](../../scripts/distribution-sbom.js), [distribution verifier](../../scripts/qualify-distribution-sbom.js), [release signing](../../scripts/release-attestation.js), [publication steps](../../scripts/publication-steps.js), [release operations](../../scripts/release-operation.js), [workflow checks](../../scripts/check-workflows.js), [dependency architecture](../../.dependency-cruiser.json), [JSON quality rules](../../.json-quality.json) and [documentation projections](../../scripts/release-documentation.js).
Names of new schema members are design work at those boundaries.
Give each fact one authoritative owner and update its writers, strict readers and migration fixtures together.
A second release family list, a dummy executable, a fake companion package or a bypass for missing evidence would leave the old and new consumers able to disagree.

#### Default npm channel for new releases

On 4 December 2026 the owner selected `latest` as the default dist-tag for a new release and as the intended channel for 4.0.0.
Use that channel for the private 4.0.0 core stage and bind it to the owner review, the exact tarball and SRI, the prior npm and GitHub defaults, and the original request.
A deliberate pilot requires an explicit `pilot` selection.
Interpret the current operation's stage journal using its recorded channel.
Previously completed approvals retain their original meaning in the archived evidence.

Before owner approval, complete both platform qualifications, the required rights and security dispositions, source and release-material verification, and the independent private staged-byte check.
Approval of that stage publishes the core to npm with `latest`.
Immediately reopen the public package bytes, provenance and dist-tag from both supported platforms before completing GitHub classification and immutable archival.
Keep the observed prior defaults and the qualified three-member 3.0.4 restore available throughout.
Reconcile an uncertain request against its original provider evidence and stop or restore through the protected owner route if public verification fails.
[OwlAPI private stage on latest](https://github.com/Hadden-Industries/owlapi/commit/9a95a18062ed473fd49ae411c74742bb3ae34184) · [OwlAPI private readback before approval](https://github.com/Hadden-Industries/owlapi/commit/dda3183d43533576ad9fd521ca48bc4a6b736d66)

#### Historical approvals and the 3.0.4 cutover

On 4 December 2026 the owner limited protected Actions to the current release and a fresh rollback of the 4.0.0 cutover to 3.0.4.
A current release can reuse compatible evidence for its exact source and recover an unsettled submission from its original provider state.
If earlier CI evidence cannot qualify the current candidate, qualify that candidate afresh.
Completed native approvals and their workflow revisions remain available for read-only audit in the original releases and Git history.
Remove historical publication, approval replay and native stage continuation from current Actions.

For a rollback, verify the original core and both companion tarballs against their pinned digests, the signed 3.0.4 source and its immutable GitHub release.
Read the live defaults and outstanding stages for the three target packages, and the current GitHub default.
Obtain fresh owner authorization for the exact label changes and reconcile any conflicting pending stage before writing.
Preserve existing companion labels when they already match the target.
Confirm the resulting defaults, package integrities and installation from the existing 3.0.4 consumer lock.
Historical public SDK result formats retain their versioned comparison readers.
[Original 3.0.4 release and audit records](https://github.com/Hadden-Industries/markdown-quality/releases/tag/v3.0.4) · [npm package and version retention](https://docs.npmjs.com/policies/unpublish/)

#### CI lessons from OwlAPI release qualification

OwlAPI recorded a valid upload that GitHub timestamped one second after the producing job finished.
For current release evidence, bind the artifact ID and digest acknowledged by the original job to its role, source, workflow run and attempt.
When GitHub copies a successful job into a later attempt, reopen the original execution and its acknowledgment.
Qualify the current source afresh when an earlier workflow lacks the current upload evidence.
[Original producer binding](https://github.com/Hadden-Industries/owlapi/commit/d306c19395eca2c6465ad1fc040f5ff9bc8e9a30) · [Upload clock offset and partial reruns](https://github.com/Hadden-Industries/owlapi/commit/d6309bf8692a153105a512c50a79b40210e055a7)

Keep the artifact SDK's diagnostic streams inside its child process.
Expose only the admitted upload identity and the error fields needed for bounded recovery.
[Artifact SDK output handling](https://github.com/Hadden-Industries/owlapi/commit/a9b6b50322c65c0adca81a81e95ffaad440ad79a)

Give each hosted test file an explicit owner and verify that the producer, runtime and installed-package groups cover the complete inventory.
Both installation layouts and every supported OS and Node pair still need their own observations.
Keep locked offline installation and fresh dependency resolution as separate consumer cases.
Budget the Windows verifier job for setup, all three sequential builds and the final upload.
[Distinct qualification coverage](https://github.com/Hadden-Industries/owlapi/commit/c1f4ce90eaf2e18039201119be11b7270bcb5eca) · [Sequential job budgets](https://github.com/Hadden-Industries/owlapi/commit/e9a59f233757e6489534c135d57500e710ce990d)

### D5 · Qualify the product on Windows and Ubuntu 26.04

Run the exact packed core with the four Node pins (`22.13.0`, `22.23.4`, `24.22.2` and `26.14.0` after `SLICE-000`) in both OS lanes, using root and isolated installations on each lane.
That is eight OS/Node pairs and two layouts per pair.
Prove a fresh install with scripts disabled, a fresh install with the Markdown companions omitted, a cold-cache public fetch, and offline `npm ci` using the captured lock.
Test CLI `--version`/help, `check`, `format --dry-run` and actual writes, `normalize`, inspection, `processLogicalDocument`, report validation/comparison and the qualified Git path.
Cover explicit files, literal names, missing targets and fragments, invalid config, missing/tampered WASM or glue, concurrent workers, argv/stdin handling, and deterministic exit codes.
A consumer that separately installs another product may legitimately have its own native dependencies.
Use an independently installed core and its own production dependency graph to test the single-package claim.
Archive qualification and public registry qualification remain separate observations.
[Node and OS policy](../../assets/node-support.json) · [Qualification workflow](../../.github/workflows/qualification.yml) · [Both-layout tests](../../test/packed-qualification.test.js) · [Public registry qualifier](../../scripts/qualify-public-registry.mjs)

For new Linux timing, run either hardware-assisted VirtualBox on Windows with VT-x (an owned Ubuntu 26.04 amd64 linked clone and authenticated host-local SSH) or a dedicated hardware-backed GitHub Actions `ubuntu-26.04` runner.
No Hyper-V enablement is part of this design.
Stage the exact candidate archive and control package into a clean Linux workspace inside that hardware-backed environment, verify host OS, kernel, glibc and CPU capabilities before running, and execute the matched paired workload harness returning raw observations and machine telemetry.
Keep provider, base image digest, `/etc/os-release`, architecture, logs confirming hardware acceleration, vCPU/RAM allocations, kernel, glibc, Node/npm, package digests, lock, warmup/cache state and workload digests with every job.
Run both native and WASM arms in the same environment under the same conditions.
Confirm Windows uses the genuine native Windows executable and Linux the genuine Linux ELF.
A local hardware-backed run and a hosted `ubuntu-26.04` workflow qualification run each carry explicit provenance matching their environment.
A software-emulated QEMU/TCG run is non-admissible for release promotion.
[Current GitHub runner labels](https://github.com/actions/runner-images#available-images) · [VirtualBox linked clones and headless execution](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/vboxmanage.html)

Keep these existing gates on the reference runtime (`Node 26.14.0`) on each platform.

- Use the pinned public OwlAPI corpus `073beefb7805130bc0452472d1a9c801471fbaf1` and WebVOWL corpus `b0fe00404eedf12a59084871863500869474bd3a` as data.
  Use the retained complete native result oracles and approved translation of historical policy.
  OwlAPI has 63 selected files and 5,829 findings.
  WebVOWL has 67 and 3,625.
  Match exact selections, ordered records, counts, statuses, exit codes, corpus integrity and formatting outcomes.
  Verify both raw reports under their own schema (`scripts/qualify-performance.py` validating candidate reports against `result.schema.json`); allow only explicitly versioned package, backend and policy-origin differences (including removal of `internal.stdinNativeChecks` precheck suppression on supervised CLI runs).
  Record every extra or missing field.
- Run six fresh Node processes for each full corpus on each reference platform with a warm filesystem, excluding setup/download.
  Each of the six must satisfy 30,000 ms and 536,870,912 bytes.
  With six samples the observed nearest-rank p95 is their maximum.
  Windows uses full Job Object peak commitment and Linux observes summed process-group RSS sampled every 10 ms.
  Retain all observations and failures, declare sampling limits, and guard against missing descendants.
  Preserve the existing `maxDocumentDiagnostics: null` maintainer setting for complete reports.
- Freeze `SLICE-001` through `SLICE-003` before running the paired same-host native/WASM benchmark suite.
  Alternate 15 AB/BA pairs per workload (extendable once to 30 paired observations under a single predeclared stopping rule if confidence intervals cross the gate), time cold startup separately from initialized adapters, and retain raw wall/CPU/peak-memory and actual worker/process counts.
  Include the 32 clean, 32 dirty check, 32 dirty format-preview, one large public file through CLI/SDK, the direct engine comparators, both real corpora and an idempotent second format pass.
  Match the JS graph, candidate files and selected policy, including all 25 targeted fixtures.
  Record instrumentation runs separately.
- Under Q1, evaluate median WASM/native wall-time ratios and two-sided 95% confidence intervals (bootstrap or Wilcoxon/Hodges-Lehmann on paired log-ratios): require a repeatable >=5% speedup (upper 95% CI ratio <= 0.95) on both Windows x64 and hardware-accelerated Ubuntu 26.04 x64 for both the 32-file dirty SDK check and the 32-file dirty format preview; require the real-corpus, clean, cold and large public CLI/SDK paths to satisfy their existing 30,000 ms and 512 MiB ceilings and show no repeatable material regression (upper 95% CI ratio <= 1.10, i.e., no >10% repeatable slowdown); a slowdown confined to the private 251 KiB direct-engine benchmark is acceptable when all public and full-corpus gates pass, with its measured effect retained.
  Hold promotion for an inconclusive required speedup, a failed budget or a repeatable material public regression.

Use [the performance policy](performance-implementation-plan.md#6-benchmark-acceptance-and-oracle-ownership), [the maintained qualifier](../../scripts/qualify-performance.py), [the frozen oracle identities](https://github.com/Hadden-Industries/markdown-quality/blob/413ee5bb9b4a29398f02decbad6eed2753064272/test/fixtures/performance-oracles.json) and [the historical qualification method](../performance-qualification.md).
The supplied prototype packet gives the exact 25 fixture inputs and raw timing series for repeating the experiment.
A candidate passes when its actual results meet the accepted criteria and independent oracles.

## Retiring the two npm packages

Registry observations were anonymous and read-only on 3 December 2026.
The core and both companions each had `latest=3.0.4`, one publicly listed maintainer, no deprecated versions, and the same twelve public versions.
The set is `0.1.0-alpha.2`, `0.1.0-alpha.3`, `0.1.0-alpha.4`, `1.0.0`, `1.0.1`, `1.0.2`, `1.0.3`, `2.0.0`, `3.0.0`, `3.0.1`, `3.0.3` and `3.0.4`.
Each core version pins both exact-version companions as optional dependencies.
The packages were first published on 5 October and the latest versions on 19 November 2026.
For the fixed period 26 November–2 December, npm counted 1,307 core, 757 Linux and 272 Windows downloads.
Downloads are usage signals and can include automated clients.
The searchable dependents index reported zero for each companion even though the published manifests establish the optional edges.
Public metadata cannot establish how the registry's private enforcement treats every historical or optional edge.
[Core history](https://registry.npmjs.org/@hadden-industries%2Fmarkdown-quality) · [Linux history](https://registry.npmjs.org/@hadden-industries%2Fmarkdown-quality-linux-x64) · [Windows history](https://registry.npmjs.org/@hadden-industries%2Fmarkdown-quality-win32-x64) · [Linux download observation](https://api.npmjs.org/downloads/point/2026-11-26:2026-12-02/@hadden-industries%2Fmarkdown-quality-linux-x64) · [Windows download observation](https://api.npmjs.org/downloads/point/2026-11-26:2026-12-02/@hadden-industries%2Fmarkdown-quality-win32-x64)

1. **End new native distribution.**
   Once the one-core candidate is qualified, the new release graph contains no platform-package build, stage or promotion.
   Verify anonymous core metadata, tarball integrity and the production dependency graph in both installer views.
   Exercise fresh and offline installations, check and format.
   Keep historical artifacts, corresponding sources and recorded approvals accessible at their published versions.
   Verify the three pinned 3.0.4 members when restoring the cutover.
2. **Deprecate the legacy versions.**
   Complete core-only public qualification and rehearse a restoration before deprecating all 24 exact reviewed targets (the 12 named versions across `@hadden-industries/markdown-quality-linux-x64` and `@hadden-industries/markdown-quality-win32-x64`).
   Capture originals for each version, current dist-tags, deprecation messages and integrities, and validate target selection and message formatting in a dry-run inventory pass first.
   The owner approves the exact 24 `package@version` targets and migration text under the registry's current credentials/2FA rules.
   The message should direct new or upgrading users to the qualified WASM core and tell pinned legacy installations to keep their matching companion.
   Include prereleases.
   After each attributable write, independently read back the message and original SRI for every intended version.
   A partial write or ambiguous response is reconciled from provider state before considering another request.
   A reversed deprecation can clear the warning under separately authorized rollback.
3. **Prove historical availability.**
   Use a clean npm cache, an unmodified consumer `package-lock.json` pinned to core `3.0.4`, and authentic public resolution on both supported platforms (without synthetic lockfile rewriting) to perform a real offline-locked `npm ci` plus fresh-cache registry resolution and run a real check/format.
   Check an older published family member against its recorded tarball integrity.
   Reconcile the frozen npm version inventory for the core and both companions with anonymous registry readback after deprecation.
   Verify every previously published version remains addressable with its recorded tarball integrity, including prereleases.
   Scope migration warnings to the two companions.
   A pinned project continues to install its exact historical core and matching binary.
   The existing `retire-pilot` operation changes aliases and serves a different purpose.
   JSON Quality's companions and other scoped packages belong to their own products.
4. **Enforce the retention decision.**
   Reject unpublish for every published version of the core and both companions before any registry request.
   Apply the same rule during recovery.
   At the planning date, npm's ordinary removal policy for long-published packages required zero public dependents, fewer than 300 downloads in the past week and one owner or maintainer.
   Linux exceeded the observed weekly threshold.
   The owner's retention policy applies regardless of future npm eligibility or download counts.
   A clean legacy installation needs its original public tarball.
   If the matching optional dependency is missing, Markdown Quality can fail at runtime with `MISSING_TOOL`.
   Use a provider fixture to prove that even an otherwise eligible version cannot be unpublished through this migration.

The maintained security line is the most recently accepted stable GitHub release unless the owner explicitly accepts another line.
Historical downloadability carries no automatic backport commitment.
Retain original release sources, build inputs, notices, rights evidence, recipient qualification and recovery material for the maintained lifetime plus at least three years after support ends and longer where obligations require it.
[Security policy](../../SECURITY.md) · [Release recovery](../release-operations.md) · [npm unpublish policy](https://docs.npmjs.com/policies/unpublish/) · [npm deprecation and reversal](https://docs.npmjs.com/deprecating-and-undeprecating-packages-or-package-versions/)

## Delivery slices, owners and acceptance

A slice closes on evidence from its final consumer.
Keep synthetic failures small, exercise the real OS/runtime, npm and Git contracts at their real boundaries, and use recorded fixtures where a live destructive operation would add no verification value.
The requirement, acceptance and adverse quality scenario identifiers below link the implementation work to its proof.

1. **SLICE-000 · Update the reference Node runtime to 26.14.0 and freeze controls.**
   **REQ-000** updates `assets/node-support.json` `"reference"` from `26.13.1` to `26.14.0` and regenerates every generated projection via `npm run sync:node` in a dedicated preparatory commit before any WASM slice begins.
   **AC-000** verifies `node --version` matches `v26.14.0`, passes `npm run check:node`, `npm run check:ci`, `npm run check:source`, `npm run check:full` and the Node/workflow test suites (`test/node-support.test.js`, `test/node-projections.test.js`, `test/workflows.test.js`), and freezes the clean current native baseline on Windows x64 and hardware-backed Ubuntu 26.04.
   **QA-000** checks that historical `26.13.1` records (prototype metrics and released `3.0.3`/`3.0.4` notes) stay untouched while live operational docs and workflows reference `26.14.0`, and verifies `npm run check:node` fails on simulated unprojected drift.
2. **SLICE-001 · A clean, private package formats and checks one document.**
   **REQ-001** delivers one offline-capable ESM archive under D1 and D2.
   The runtime and build owners freeze the published baseline and the clean `SLICE-000` native control with identical formatter source, public policy and JavaScript dependency graph.
   Extend the reviewed Rust patch so both `formatText` and `checkText` enforce `Option<f64>`/`u64`-safe UTF-8 byte ceilings prior to JS allocation and explicitly set `clause_breaks = false`.
   Build with `cargo auditable build` (`cargo-auditable 0.7.7`) and `wasm-bindgen 0.2.126`, prove the four-link SBOM extraction chain with the [D2 WASM inventory verifier](#wasm-inventory-verifier-decision-3-december-2026), separate pure manifest metadata from verified dynamic worker `data:` glue loading (`openRegularFile` + SHA-256 + `WebAssembly.Module.imports`/`exports` allowlist), and benchmark shared immutable `WebAssembly.Module` vs per-worker instantiation at Node `22.13.0` and `26.14.0`.
   Measure WASM linear-memory growth (including max-page calibration and high-water worker recycling) and confirm compact npm notices vs release-asset archival telemetry (omitting ~1.51 MiB `COPYRIGHT-library.html` from the core tarball).
   Install the unpublished candidate as a new consumer using `--ignore-scripts --omit=optional`.
   **AC-001** checks an input containing `# Heading`, a blank line and `One sentence. Another sentence.` for one sentence per line, a true raw drift flag, clean trailing-newline `sourceLines` calculation and a raw `fused` finding on line 3.
   Verify the exact UTF-8 bytes with the original final newline, the unchanged disk after `check`, a real `format --write`, and a clean second pass.
   **QA-001** swaps or removes the WASM module or glue, supplies a symlink, changes an import/export table entry, supplies the wrong embedded version, attempts a runtime `fetch` or induces a WASM trap and confirms the worker poisons itself and rejects before writing a document.
   Pass an invalid input that the current native validator rejects through the new adapter and assert the owning operational failure.
   Freeze a reproducible build recipe and a difference report for current-branch versus published behaviour before expanding the port.
3. **SLICE-002 · The current CLI and SDK share a bounded WASM runtime.**
   **REQ-002** preserves behaviour, resource control and safe writes under D1 and D3.
   Implement the v4 schema versions (`configuration: 4`, `effective-configuration: 4`, `result: 6`, `execution: 3`), top-level `engine` provenance, retained `tools.snapper`, renamed resource controls (`sentenceFormatterTimeoutMs`, `maxSentenceFormatterOutputBytes`, `privateDirectoryAccessTimeoutMs`, `maxPrivateDirectoryCommandOutputBytes`), removal of `nativeThreads` under Q2, removal of `internal.stdinNativeChecks` suppression in `src/execution-worker.js`, `AbortSignal` wiring to `closeAnalysis()`, and unified `suppressLong` prose normalization.
   Exercise one and multiple document workers.
   Verify that explicitly providing legacy `nativeThreads` (`1`, a higher integer or `null`), legacy timeout/byte keys or `--native-archive-sha256` fails with actionable migration diagnostics.
   Preserve current on-disk, logical-document and stdin paths, cancellation, `normalize`, inspection, concurrency, strictness, hard-link policy, stale-input protection and per-file write reporting.
   **AC-002** compares full public objects with the versioned schema and independent formatting/diagnostic oracles for the reference fixtures, all `v3.0.4` docs and relevant current security cases.
   Cover clean and dirty check-first paths, groups crossing 32, CRLF/empty/no-final-newline inputs, explicit empty diagnostics (no omitted-clean ambiguity), lists and protected spans, links whose directory changes, quota boundaries and simultaneous workers.
   **QA-002** induces a WASM trap, mid-flight timeout on pathological/infinite work (with outer document deadline lifted), `AbortSignal` cancellation or over-budget `formatText`/`checkText` output inside Rust and verifies a truthful incomplete result, clean worker termination/poisoning, exact write boundary accounting and retry in a fresh worker.
   Inspect static imports (confirming CLI help/inspect paths do not import WASM glue) and the actual process tree on default CLI and SDK paths to establish zero Snapper subprocesses and zero Snapper scratch files while preserving `whoami.exe`/`icacls.exe` private-directory hardening where still used.
   Reuse applicable [execution](../../test/execution.test.js), [resource](../../test/resource-limits.test.js), [native check](https://github.com/Hadden-Industries/markdown-quality/blob/6acd484acad11d335a140880878857332753a850/test/native-checks.test.js) and [security](../../test/security-remediation.test.js) fixtures, extending them at these boundaries.
4. **SLICE-003 · One archive passes packaging and trusted Git qualification.**
   **REQ-003** binds every recipient and producer observation to the single-core artifact under D2 and D4.
   The packaging, security and qualifier owners implement D4 through `markdown-quality-qualify-git` and `qualifyGitMarkdown` (with deduplicated `resolveTool()` lookup and `--native-archive-sha256` removed from `src/cli-admission.js`).
   Generate the versioned schemas, accurate source identity, target-specific component inventory, compact tarball notices, archival HTML/JSON SBOM telemetry, clean producer lock and core-only manifest, and update `.prettierignore`, `.dependency-cruiser.json`, `scripts/architecture.js`, `scripts/bundled-dependencies.js`, `.test-impact.json`, `.json-quality.json`, `scripts/collect-json-documents.py`, `scripts/release-materials.json`, `scripts/distribution-sbom.js`, `scripts/qualify-distribution-sbom.js`, and `assets/snapper.toml` / `scripts/generate-native-policy.js` retirement.
   **AC-003** runs real qualification against a committed data-only fixture in root and isolated layouts across the 8 OS/Node pairs (`22.13.0`, `22.23.4`, `24.22.2`, `26.14.0`).
   Reopen source, core SRI, installed graph, embedded-module identity, hybrid SBOM reconciliation and observation originals from returned evidence.
   **QA-003** sends a corrupt archive, swapped WASM/glue file, Prettier-modified glue, old source identity, malformed observer output, unauthorized candidate script and truncated receipt through admission and expects refusal.
   Native addresses, `MPL-SOURCE.tar.xz`, digests and rights material remain attached to historical `3.0.4` and earlier shapes.
   Exercise the new one-member qualification and verify the original three-package 3.0.4 rollback target against its pinned identities.
   Relevant maintained entry points include `npm run check:version`, `node scripts/generate-schemas.js --check`, `npm run qualify:json:packages`, `node scripts/pack.js OUTPUT_DIRECTORY`, `scripts/verify.js`, and the [packed qualification](../../test/packed-qualification.test.js), [distribution SBOM](../../test/distribution-sbom.test.js) and [Git qualification sources](../../src/qualification.js).
5. **SLICE-004 · Demonstrate correctness and the user-visible speedup on both target systems.**
   **REQ-004** freezes `SLICE-001` through `SLICE-003` artifacts before running matched qualification under D5 and Q1 on Windows x64 and hardware-accelerated Ubuntu 26.04 x64 (VT-x VirtualBox guest or dedicated `ubuntu-26.04` hosted runner).
   Verify `scripts/qualify-performance.py` validates candidate reports against `result.schema.json` and update `scripts/performance-check.mjs` telemetry for single-core WASM runs.
   **AC-004** delivers full Windows x64 and hardware-backed Ubuntu 26.04 paired AB/BA series (15–30 pairs) showing upper 95% CI WASM/native ratio <= 0.95 for both 32-file dirty SDK workloads, upper 95% CI <= 1.10 (and <= 30,000 ms / 512 MiB ceilings) across 6-run OwlAPI/WebVOWL corpora, clean, cold and large-file CLI/SDK paths, plus fault probes.
   **QA-004** verifies that the switch stays blocked when any paired speedup gate misses <= 0.95, a public path regresses > 10% (lower CI > 1.10) or a corpus budget/oracle fails, while keeping the candidate eligible if only the private 251 KiB direct-engine benchmark slows down.
   Archive the reference corpus inputs, raw parity results, CI jobs, timing samples, code/profile identities and measurement method.
6. **SLICE-005 · Stage, approve, qualify and restore the core-only release.**
   **REQ-005** preserves the owner and evidence boundaries of public release and recovery under D4.
   Refactor `.github/workflows/publish.yml` to a single-phase `core-only` path alongside `scripts/check-workflows.js`, `scripts/publication-steps.js`, `scripts/release-operation.js`, `scripts/release-stage-guards.js`, `scripts/release-assets.js`, `scripts/release-reuse.js`, `.github/workflows/promote-release.yml` and single-member `stageInventory` handling during publication.
   During a 3.0.4 rollback, check the three target packages for conflicting pending stages as specified in D4.
   Exercise current single-member staging, reuse of current evidence, recovery of its unsettled submission, and fresh owner-authorized restoration to the three pinned 3.0.4 packages.
   A missing observation after submission is an uncertain outcome to reconcile against its original run, attempt and provider state.
   Replaying a staging request, inferring success from a tag, or republishing an immutable name/version invalidates recovery.
   **AC-005** demonstrates private staging of 4.0.0 for `latest`, owner approval, independently verified public readback and stable archival, and restoration across the old/new member boundary using disposable provider fixtures.
   Exercise an explicitly selected pilot separately.
   **QA-005** supplies an extra member, a missing legacy companion or an interrupted stage and checks the corresponding refusal or attributable reconciliation.
   Before approving the private stage, confirm the unused version, protected controller, signed source tag, exact staged tarball and SRI, release materials, prior defaults, platform qualifications and independent security and rights dispositions.
   After approval, require anonymous availability and exact `latest` readback on both platforms before completing stable archival.
7. **SLICE-006 · Retire the companions with a proven legacy install and restore path.**
   **REQ-006** ends companion distribution for new releases and keeps all previously published core and companion versions installable.
   Exercise an exact candidate in representative consumer projects, then verify the stable core-only package and its member-free production dependency graph from a clean cache.
   Capture the old native family and control/consumer preimages, and exercise an attributable restore to `3.0.4` using its original three-member set.
   **AC-006** confirms version and integrity readback for all historical core and companion inventories, plus clean-cache installation from unmodified `3.0.4` lockfiles and real check runs on both supported platforms.
   The registry owner runs dry-run verification and executes 2FA-authenticated per-version deprecation across the 24 exact `package@version` companion targets only after the qualified restore succeeds.
   Verify the pinned 3.0.4 rollback and installation before withdrawing superseded companion OIDC/Trusted Publishing credentials or native build jobs.
   Keep the source, compiler and rights materials, archived publication evidence and immutable artifacts needed by old recipients.
   **QA-006** simulates an unexpected version, changed deprecation message, partially successful retirement and an attempted unpublish.
   Verify the journal protects unrelated state, the unpublish attempt makes zero provider writes, and the next core-only release acts only on its own member.

The runtime and qualifier owners can develop strict v4 manifest/receipt fixtures and deterministic output-budget tests in parallel once the interface and trust owners freeze the contract after `SLICE-000`.
The rights review, `cargo-auditable` SBOM proof and Linux host preparation can start alongside `SLICE-001`.
`SLICE-004` requires frozen `SLICE-001` through `SLICE-003` artifacts and meaningful public calls.
`SLICE-005` needs the accepted result of `SLICE-004` and the matching build, security and release originals.
`SLICE-006` occurs only after the stable release and its restore route have been observed.
The release owner integrates these boundaries into the existing protected workflows rather than introducing a second publisher.

## Consumer migration, rollback and halt conditions

The inspected JSON Quality, HISEW, OwlAPI and WebVOWL source checkouts each declared `@hadden-industries/markdown-quality` at `>=3.0.4` and locked the native 3.0.4 family.
A fresh resolution of that range admits a future major, while `npm ci` follows the saved lock.
Before promotion, test the actual resolver, npm version, channels and ranges used by the consumers.
Use explicit candidate pins and isolated lockfiles for rehearsals.
Align deliberately managed consumer ranges and templates to the major each project qualifies.
Keep unrelated dependency upgrades and unrelated repository writes under their owners.

| Consumer           | Representative entry points and acceptance                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSON Quality       | Run its `check:markdown`, `format:markdown` preview/equivalent on a disposable corpus, `inspect:markdown`, and the existing `tooling/markdown/check-planning-markdown.test.js` public `runQuality`/`validateQualityResult` probe. Update its Markdown tooling guide, resolved graph and Prettier override only if a measured migration needs them. Preserve JSON Quality's own native addon/executable packages and their release supply chain. |
| HISEW              | Run its `test:markdown` probes for exits 0/1/2, no writes, literal preservation and included/excluded scopes, and its repository `check:markdown` on the new Linux target and Windows. Exercise the generated flowchart README path using `processLogicalDocument` and `validateQualityResult`. HISEW's source-level affected-test provider for this repository also consumes `scripts/affected-tests.js` and `scripts/dependency-graph.js`.    |
| OwlAPI and WebVOWL | Use OwlAPI's Markdown checks and `test:markdown`, and WebVOWL's `check:docs`, with the exact installed core, normal repository policy and original protected documents. Retain the named frozen performance corpora as independent mandatory qualification. Live consumer adoption and changes to those repositories remain per-consumer decisions.                                                                                             |

Ship a migration guide that names the exact `4.0.0` version, both removed companion optional-dependency edges, bumped contract schemas (`configuration: 4`, `effective-configuration: 4`, `result: 6`, `execution: 3`), top-level `engine` provenance alongside retained `tools.snapper`, renamed resource controls (`sentenceFormatterTimeoutMs`, `maxSentenceFormatterOutputBytes`, `privateDirectoryAccessTimeoutMs`, `maxPrivateDirectoryCommandOutputBytes`), removed `nativeThreads` and `--native-archive-sha256`, Node `26.14.0` reference matrix, qualification profile example, observed size, performance scope and recovery.
For an accepted consumer pilot, retain the previous manifest, lock, profiles, workflows and document preimages together with unchanged sentinel files.
When a pilot requires timed restoration, keep the established 60-minute restoration target.
A provider label rollback affects future resolution.
Restore any changed consumer documents from their verified preimages, re-run the old pinned check, and read back the bytes and result.
For a stable rollback, restore only authorized labels and GitHub release classification according to the trusted prior shape, preserving native integrity and original receipts.
Do not try to turn an already-published WASM version into another binary.
Use a new version for a repaired candidate.
[Consumer recovery and publication history](../release-operations.md) · [Historical performance acceptance](performance-implementation-plan.md#6-benchmark-acceptance-and-oracle-ownership)

**Stop or replan** on diagnostic or byte drift beyond the documented schema migration, source/lock or glue mismatch, execution outside the admitted worker, an ineffective time/output limit, excess tree memory, Linux speedup evidence outside the target or within measurement noise, divergent Rust feature/rights evidence, an unqualified public Git path, ambiguous provider writes, or loss of availability or integrity for a published legacy version.
Preserve the original failure, retain a useful diagnostic and the last qualified release, fix its owning boundary and repeat only the affected scope plus any independently binding final check.
Historical pilot acceptance, the experimental tarball and approval of this plan are distinct from public release authorization.

## Owner decision tree

On 3 December 2026 the owner confirmed the three design decisions below for the single-package migration.

- **Q1 · Public performance determines promotion.**
  Both dirty-file SDK workloads must improve repeatably on Windows x64 and hardware-accelerated Ubuntu 26.04 x64.
  The frozen corpus time and memory gates apply, and representative public CLI and SDK checks, including large documents, must show no repeatable material regression.
  A slower private 251 KiB direct-engine benchmark is acceptable under those conditions and its measured outcome is retained.
- **Q2 · Remove `nativeThreads` in the WASM major.**
  Run one WASM engine thread per document worker.
  Reject explicitly supplied legacy thread settings with migration guidance and use the existing document-worker concurrency control for parallel files.
- **Q3 · Keep every old core and companion version on npm.**
  End new companion publication and deprecate the historical versions of the two companions after the qualified cutover and restore.
  Preserve exact-version installs, public tarballs, integrities and legacy lockfile recovery for all three package names.
  Unpublishing is outside the authorized migration and rollback operations.

These decisions settle the design questions.
The hardware-backed Linux measurements, public qualification and release approvals belong to implementation and delivery.
