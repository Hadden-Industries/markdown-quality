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
Hardware-accelerated Linux speedups are a release hypothesis.
The historical Linux experiment used software emulation.
The [owner decision tree](#owner-decision-tree) records the confirmed performance gate, thread model and registry retention policy.
This document authorizes planning.
Before implementation, freeze the accepted version of the plan against the actual candidate, establish ownership and record the applicable HISEW route.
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
ESM bundlers can eliminate unused JavaScript when the import structure permits it.
The npm download contains every shipped file.
Avoid global `sideEffects: false` claims unless proven for every affected entry point.
[Core manifest](../../package.json) · [Native resolver](../../src/native-tool.js) · [Public SDK](../../src/quality.js) · [Support policy](../support-and-release.md)

| Published 3.0.4 member | Unpacked bytes | SHA-512 SRI of the published tarball                                                              |
| ---------------------- | -------------: | ------------------------------------------------------------------------------------------------- |
| Core                   |      1,374,957 | `sha512-2YVWxoVT08deFuheG4GvmGPZYNs88sKl3cCarFYRHCEinvAM+KckfttubbMEN3plLzJJuTJ55MHy/nakHlytcg==` |
| Linux x64              |     43,210,168 | `sha512-v/B5yLiMVhBSGBoUV5Y+xyOB7LY6BhZyeYRO08/NUPwDXcyMs0oJuCMUKLKtkbZGsyf/wrHz62DwiJO/30TkkQ==` |
| Windows x64            |     45,754,301 | `sha512-/+fATMKrmf4guf5GAKEsL6Cs+swwn1UP4DzSHw6ojiYbcUrCmaBCE2iF+Tf66uyUPimQQY5T0C1sCfiKq34bgA==` |

The installed native executable SHA-256 values were `b8d1975d40fc28314ce0e1191b484960685c66f2dc2bca2f5352e5d7e5f4a429` on Linux and `11f8a035c85a3df479b07338b52b438e9e0160c3c0e7c1f3558bb4579230a9d2` on Windows.
Both binaries came from Snapper `0.11.9`.
The platform packages also carry rights, notices and build evidence.
[Tool manifest](../../assets/tool-manifest.json) · [Native build inputs](../../assets/native-build.json)

### Source selection and prototype reconstruction

Keep Snapper `v0.11.9`, commit `407c2beb04607f6ccb421e6f6418dcc00e4c1e94`, for the backend comparison.
Its upstream WASM interface exposes `formatText`, `formatRange`, `detectFormat` and `version`.
The native check diagnostics are available in Rust and require a WASM export.
At planning time `v0.11.10` was the latest upstream release.
The repository's separate next-build candidate records a false-clean sentence-boundary case in that release, and the upstream fix merged after the release.
Keep the upgrade and any behavioural changes separately attributable.
Keep a small, reviewed source patch bound to the exact upstream commit until a released upstream interface meets the same contract.
[Upstream WASM API](https://github.com/TurtleTech-ehf/snapper/blob/407c2beb04607f6ccb421e6f6418dcc00e4c1e94/src/wasm.rs) · [Upstream diagnostic routines](https://github.com/TurtleTech-ehf/snapper/blob/407c2beb04607f6ccb421e6f6418dcc00e4c1e94/src/check.rs) · [Next-build status](../native-builds.md) · [Upstream correction](https://github.com/TurtleTech-ehf/snapper/pull/531)

The prototype used Rust `1.98.1`, its `wasm32-unknown-unknown` standard library and `wasm-bindgen-cli 0.2.126`, matching the pinned `wasm-bindgen` crate.
The upstream `Cargo.toml` and `Cargo.lock` SHA-256 values are `58f9c619a86a9b8f1bb776c4c3022e393a5c596260cf44c5b40272833ec400ff` and `ae679d5bed2cf65a72e422448bb7de70f9893ae4755f1d87ee38b3c27cfeb85d`.
Build with the single `wasm` feature from the patched source and generate ESM glue using the web target.
Node loads verified local bytes through `initSync`.
The web target describes the generated binding format.
The supported host for Markdown Quality remains Node.

```sh
cargo build --locked --release --no-default-features --features wasm --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir <staged-core>/assets/wasm --out-name snapper --no-typescript target/wasm32-unknown-unknown/release/snapper_fmt.wasm
```

The experimental `checkText(input, config, longThreshold)` calls the pinned `build_splitter`, `format_text_with_splitter`, `check::resolve_long_threshold` and `check::collect_diagnostics`.
It returns `wouldReformat` from the byte comparison and the ordered `{kind, line, excerpt}` diagnostics from the original input.
Reuse these routines for production.
The native preset selects Markdown, unlimited line width (`0`), and clause breaks off.
The raw stdin checker uses the default long threshold of 120, and the historical grouped checker suppresses long advisories using 2,097,153.
Keep the existing public mapping that filters `long` and preserves `fused` and `wrap`, literal exclusions and the independent list-item rechecks.
Test Markdown with nested containers, intraword underscores, slash pairs, Unicode, escaped punctuation and code comments, including the feature differences when the WASM build omits native CLI, Rayon, neural, Pandoc and tree-sitter features.
[Sentence policy](../../src/native-policy.js) · [Prose diagnostics](../../src/prose-diagnostics.js) · [Pinned native check modes](https://github.com/TurtleTech-ehf/snapper/blob/407c2beb04607f6ccb421e6f6418dcc00e4c1e94/src/main.rs)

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

## Production design and compatibility

### D1 · Public surface and migration

Use ESM, the existing npm name and a major release because the execution-profile and producer-evidence contracts name separate native archives, and `nativeThreads` exposes real scheduling behaviour.
The source Node policy has a floor of `22.13.0`, compatibility pins `22.23.4` and `24.22.2`, and reference `26.13.1`, with producer npm `12.2.3` and transported consumer npm `11.21.2`.
Re-read [the policy](../../assets/node-support.json) at implementation and freeze its resolved matrix.
The initial deployment covers the current Windows x64 and glibc Linux x64 support line.
Use Ubuntu 26.04 for every new Linux proof and assert release and architecture inside the environment actually executing the tests.
Identify the baseline's supported glibc 2.39-or-later range and Windows x64 runtimes in the compatibility guide.
Distinguish Node's own host requirements from the retired executable's glibc symbols and Visual C++ dependencies.
Qualify any broader support claim separately.
Document a tree-shaking claim only after an ESM consumer bundle proves that a pure SDK import can omit unrelated engine assets and CLI effects.

Preserve deterministic layout, meaningful literal bytes, independent GFM and prose findings, links, NFC behaviour, complete attribution, exit 0/1/2, effective policy origins and guarded writes across normal inputs.
Preserve diagnostics from a stable precheck, second-pass convergence and the exact-input fast path.
Retain `tools.snapper` with the verified upstream version and `source: "snapper"` for its findings.
Put backend, module, glue and source/build identities in the appropriate versioned provenance, with explicit field migrations where the public contract changes.
Result comparison must retain its historical schema readers and interpretation of old reports.

The 3.0.4 contracts are configuration 3, effective configuration 3, result 5, execution 2 and comparison 3.
Version each contract whose meaning or required shape changes.
Regenerate the four affected analyzer-limit projections and all affected standalone public schemas from their owners, including the execution profile and qualified producer tuple.
Exercise `validateQualityResult` and `compareCheckReports` as consumers, including missing members, stale native tuples and mixed-version reports.
Give a 3.x user a migration table and one working example for repository config, SDK options, CLI, trusted execution profiles and programmatic Git qualification.
Use explicit versioned readers for historical evidence and explicit migration guidance for obsolete current input.
Keep the empty zero-config path working.
[Current contracts](../centralized-contracts.md) · [Schema generators](../../scripts/generate-schemas.js) · [Result validation](../../src/result-validation.js) · [Report comparison](../../src/report-comparison.js)

### D2 · Build, trust and distribution rights

Extend the existing controlled producer to build the single `wasm32-unknown-unknown` module and matching ESM glue once from locked source, the reviewed binding patch, pinned Rust/standard library and the matching verified wasm-bindgen binary.
Use the locked WASM-only Cargo feature graph.
Record the patch, source commit, Cargo manifest/lock, tool checksums, target, linker/profile, imports, exports, memory declarations, generated glue, module and final packed files by digest.
An independent cold build checks reproducibility or resolves explained toolchain-dependent differences before the accepted bytes are frozen.
Consume the identical frozen artifacts in all runtime lanes.
Installation must work with `--ignore-scripts --omit=optional` and ordinary offline lock replay.
A publisher stage receives trusted artifacts without building or fetching a formatter during install or runtime.

Reconcile the actual WASM module, generated bindings, Rust runtime, embedded data and shipped notices against the build graph, source JS SBOM, distribution SBOM and independently extracted recipient inventory.
Distinguish build-only components from shipped material.
Verify the actual licence and source-delivery obligations of each shipped component and retain their original notices and corresponding source, patch and build inputs.
The repository remains AGPL-3.0-only and Snapper's original MIT notice accompanies the shipped work.
The legacy native rights supplement, including its MPL source archive, belongs to its frozen native component set.
Determine the new distribution's obligations from its actual graph and bytes.
A copied legacy SBOM, the prototype's MIT notice alone or `cargo metadata` alone cannot establish that coverage.
Get independent rights/security disposition for the new build and recheck current official compiler/bindgen releases and advisories at adoption.
Lock and scope any tool upgrade separately from the port so its effect can be measured.
[Existing build and rights process](../native-builds.md) · [Security and retention policy](../../SECURITY.md) · [Distribution SBOM verifier](../../scripts/qualify-distribution-sbom.js)

Load the module and glue from the installed core with fixed package-owned paths and a trusted manifest.
Validate the exact bytes that are executed, expected upstream version and allowed imports/exports against that manifest.
Treat symlinks, mismatched digest, substituted glue, ABI/version mismatch, initialization errors and WASM traps as actionable operational failures.
Reject unapproved WASI, filesystem, network and host callbacks at the import boundary.
Explicitly pass verified local bytes or a verified compiled module to the loader.
Exercise the generated glue with network disabled and a failing `fetch` sentinel.
Avoid repeated full reads, hashes or per-document compilation while preserving the original identity at each trust boundary.
Each document worker gets its own mutable WASM instance.
Share a validated immutable module across workers only after proving lifecycle, compatibility and memory behaviour at the Node floor.
Measure copy/compile cost at concurrency 1 and at supported higher concurrency.
[Upstream JS deployment targets](https://wasm-bindgen.github.io/wasm-bindgen/reference/deployment.html) · [Node worker limits](https://nodejs.org/download/release/v22.13.0/docs/api/worker_threads.html#new-workerfilename-options)

### D3 · Preserve the worker, resource and write contracts

Replace Snapper resolution, invocation and grouped checks inside the existing document-analysis path.
Retain the worker pool's default concurrency of one, deterministic result and failure ordering, input ownership and serialized replacement.
Keep the current supervised CLI's cancellation and stdin-only handling, and the direct SDK's read, hard-link, root, parent, permission and preimage checks.
Validate marker restoration, parsed meaning, physical line endings and second-pass convergence before a candidate becomes writable.
Quiesce all workers before the first replacement and recheck cancellation at the existing commit boundary.
A failure after a prior successful replacement must still report the written and pending paths accurately.
Keep inspection and empty selections consistent with their existing identity checks.
Remove only staging exclusively owned by the Snapper subprocess path.
Candidate staging, evidence collection, the Python qualification observer and other approved host tools have separate callers.
[Formatter](../../src/formatting.js) · [Worker pool](../../src/document-analysis-pool.js) · [Supervised execution](../../src/execution-worker.js) · [Staging](../../src/native-staging.js) · [Private directories](../../src/private-directory.js)

Treat the following as migration contracts, including configuration, SDK overrides, execution-profile precedence, effective values and origin reporting.

| Existing control or rule                                                | Production requirement                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nativeInvocationTimeoutMs`, default 15,000 ms                          | Give the formatter invocation a backend-neutral name in the new contract. A group receives one deadline across initialization and all its documents. Carry forward the earlier enclosing document and operation deadlines. A controller outside the executing WASM stack can interrupt a stuck computation, await termination and reject a late reply. A post-return clock check alone is insufficient.    |
| `maxNativeOutputBytes`, default 8,388,608 bytes                         | Preserve per-invocation or per-group accounting, including framing. Specify the new check report's deterministic UTF-8 byte encoding and exact quota boundaries. Count or stream in the producer before converting an oversized string or diagnostic collection into JS. Document the 3.x wire-format difference wherever it changes an exact threshold, with explicit migration for that finite override. |
| `nativeThreads`, default 1, positive values or `null`                   | In 3.x this controls Rayon scheduling, including native file batches. Under Q2 the new major uses one WASM engine thread per document worker and removes `nativeThreads` from the current schema. Reject explicit legacy values with migration guidance. Document-worker concurrency remains the supported, independently configured parallelism control.                                                  |
| `nativeStagingAccessTimeoutMs` and `maxNativeStagingCommandOutputBytes` | Preserve the live Windows private-directory access budgets. They bound the identity and ACL tools used by candidate staging, qualification and evidence outputs even after Snapper file batching disappears. Update their descriptions and test all remaining callers.                                                                                                                                     |
| Finite values, lifted limits and `null`                                 | Preserve caller control and the established `resourceLimitMode: "unlimited"` policy for applicable ceilings. Retain the default 30-second document deadline and the distinction between an observed tree-memory qualification budget, a Node heap limit and a runtime hard bound. Refuse unsupported old keys with actionable guidance at the new schema boundary.                                         |

The prototype checked a compact JS serialization after allocating it and reset its timeout for each document.
Its module declares an initial 24 WASM pages of 64 KiB with no declared maximum.
The Node worker's 128 MiB old-generation limit excludes external ArrayBuffers, including WASM linear memory.
In the first slice measure large strings, dense diagnostics, many workers and repeated operations with the actual allocator and process tree.
Use bounded Rust-to-JS output construction, worker termination and explicit release of per-run state.
If the worker design fails an applicable finite limit, evaluate stronger isolation around a single long-lived engine per analysis operation, repeat the end-to-end comparisons and keep activation blocked until the promised limit is demonstrable.
Account for unavoidable platform limits separately from configurable package ceilings.
[Analyzer limits](../../src/analyzer-limits.js) · [Current control definitions](../plans/2026-11-02-public-naming-audit.md) · [Worker deadlines](../../src/document-analysis.js) · [Resource tests](../../test/remaining-resource-controls.test.js)

Validate the new check report inside the producer/consumer boundary.
Require exact fields, a boolean drift flag, recognised finding kinds, valid physical line ranges, an excerpt of at most 203 Unicode scalars, and one finding per defined kind and line.
Bind every input to one result with deterministic order.
Recheck accepted empty and omitted-clean conventions against an independent oracle.
An extra, duplicate, missing, over-budget or misattributed non-clean result invalidates the batch.
Exercise 31, 32 and 33 inputs, the existing 4 MiB grouped input boundary, empty documents, truncated output, clean reports at very small ceilings, a single huge input, and limits just below, at and above each boundary.
Preserve the per-group timeout and output budget when an internal loop processes individual documents.
Check failed-group behaviour, hard timeout with the outer document deadline lifted, explicit `null` overrides, cancellation during a physical write and successful retry in a fresh worker.
Bind a reusable precheck to the exact input, module, glue and sentence policy.
A cached clean report still supplies and validates its independent diagnostics.
[Current group validator](../../src/native-checks.js) · [Batch protocol tests](../../test/native-checks.test.js) · [Resource overrides](../../test/resource-overrides.test.js) · [Current branch security regression suite](../../test/security-remediation.test.js)

### D4 · Version the whole release and qualification contract

Choose the expected distribution shape from the trusted, versioned release contract and source-bound manifest.
For historical native releases, that contract requires the exact Windows companion, Linux companion and core in their original order with their original materials.
For the new release, it requires exactly the one named core, its archive SHA-256/SHA-512 SRI, the WASM/glue/build identities and the required source and rights materials.
Reject a new manifest with an extra native archive, an old manifest with a missing companion, mixed receipt versions, altered components, or an unexpected package name.
Archive count supplied by a caller, the absence of a file and an empty native list grant no authority to weaken validation.
Keep the current historical mapping of provider jobs and publication steps, public registries, signed source tags, release assets, journals, qualified prior labels and immutable digests.
Test old-shaped read/recovery and new-shaped production separately and then exercise a transition between them.
[Release membership](../../scripts/release-identity.js) · [Archive verifier](../../scripts/release-assets.js) · [Evidence reuse](../../scripts/release-reuse.js) · [Historical provider recovery](../../scripts/release-provenance-recovery.js)

Implement these changes through their owning paths.

| Consumer                                | Change and discriminating proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Package staging and version projection  | `stageCore` currently replaces two source `file:` optional edges with exact registry versions. `packRelease` verifies the native inventory, fixes Linux executable mode, packs both companions then the core. Project a clean new core manifest and lock, stage exactly the admitted WASM files and provenance, and pack once. Remove obsolete local companion manifests, generated-version targets, lock symlinks and the package-version-specific notices exception when their final current caller goes. Keep standalone historical readers and fixtures. Verify the unpacked file allowlist, two bins, Node exports and engine integrity with no Markdown companion installed.                                                                                                               |
| Git qualification CLI and SDK           | `qualifyGitMarkdown` and `markdown-quality-qualify-git` currently require source, core and host-native SHA-256 values, per-platform native archive paths and a matching npm lock. Version the trusted profile, producer identity, request, sample/window receipt and consumer validation together. Bind the real clean source, trusted candidate/trusted revisions, core bytes and SRI, embedded engine and glue, installed lock, observer and actual runtime. `nativeExecutableSha256` belongs to legacy records. Reject swapped origins, stale source identity, a dummy native hash, a mismatching lock or a receipt whose engine differs from the packed bytes. Exercise the normal two CLI entry points and SDK, trusted candidate-as-data staging, failure packaging and evidence readback. |
| Distribution and supply-chain evidence  | Generate matching source and distribution SBOMs and per-recipient inventories from the actual packed graph. Authenticate source materials for the new Rust patch, locked target graph, toolchain, generated outputs and notices. Independently extract and reconcile each file. Preserve source, notices and old native qualifications under their original identities. Test missing notices, substituted WASM/glue, omitted graph members and evidence supplied for the wrong release.                                                                                                                                                                                                                                                                                                          |
| Hosted, public and recovery controllers | Update reusable qualification, stage guard, step names, stage inventory, public acquisition, promotion/restore, archive collection and provenance recovery for the new member set. Source-controlled allowlists own each release shape. Match exact run, attempt, workflow revision, source and archive identities at continuation. Keep protections/approvals on the core, signed tag, scope, 2FA, aliases and immutable GitHub release. The v4 path stages the core once and proceeds only after independent verification. Legacy companion-stage recovery remains available for an attributable prior attempt.                                                                                                                                                                                |
| Documentation and consumer projections  | `docs/release-templates/*.in`, `docs/release-versions.json` and the version/node projection scripts own generated release docs, security and consumer instructions. Update the sources, regenerate once and inspect the projections. Reconcile all executable examples, runtime policies, staged-tarball instructions, restore examples and historical notes. Old signed notices, JSON Quality evidence and unrelated native floor fixtures keep their original meaning.                                                                                                                                                                                                                                                                                                                         |

Key implementation owners include [core staging](../../scripts/core-package-stage.js), [packing](../../scripts/pack.js), [version projections](../../scripts/project-package-version.js), [shared Git qualification](../../scripts/shared-qualification.mjs), [Git qualification CLI](../../src/qualify-git-cli.js), [qualification evidence](../../src/qualification-evidence.js), [distribution inventory](../../scripts/distribution-sbom.js), [release signing](../../scripts/release-attestation.js), [publication steps](../../scripts/publication-steps.js), [release operations](../../scripts/release-operation.js) and [documentation projections](../../scripts/release-documentation.js).
Names of new schema members are design work at those boundaries.
Give each fact one authoritative owner and update its writers, strict readers and migration fixtures together.
A second release family list, a dummy executable, a fake companion package or a bypass for missing evidence would leave the old and new consumers able to disagree.

### D5 · Qualify the product on Windows and Ubuntu 26.04

Run the exact packed core with the four Node pins in both OS lanes, using root and isolated installations on each lane.
That is eight OS/Node pairs and two layouts per pair.
Prove a fresh install with scripts disabled, a fresh install with the Markdown companions omitted, a cold-cache public fetch, and offline `npm ci` using the captured lock.
Test CLI `--version`/help, `check`, `format --dry-run` and actual writes, `normalize`, inspection, `processLogicalDocument`, report validation/comparison and the qualified Git path.
Cover explicit files, literal names, missing targets and fragments, invalid config, missing/tampered WASM or glue, concurrent workers, argv/stdin handling, and deterministic exit codes.
A consumer that separately installs another product may legitimately have its own native dependencies.
Use an independently installed core and its own production dependency graph to test the single-package claim.
Archive qualification and public registry qualification remain separate observations.
[Node and OS policy](../../assets/node-support.json) · [Qualification workflow](../../.github/workflows/qualification.yml) · [Both-layout tests](../../test/packed-qualification.test.js) · [Public registry qualifier](../../scripts/qualify-public-registry.mjs)

For new Linux timing, use hardware-assisted VirtualBox on Windows with VT-x, a prepared Ubuntu 26.04 amd64 image, an owned linked clone and authenticated host-local SSH, or a separately authorised hardware-backed Ubuntu 26.04 runner.
No Hyper-V enablement is part of this design.
The proposed HISEW plan `2026-12-03-reusable-linux-guest-implementation-plan.md` would let a worker discover the admitted base and snapshot, stage the exact candidate into a fresh Linux filesystem, run the declared workload and return original results to its Windows controller.
Keep provider, base image digest, `/etc/os-release`, architecture, logs confirming the acceleration backend, vCPU/RAM allocations, kernel, glibc, Node/npm, package digests, lock, warmup/cache state and workload digests with every job.
Run both native and WASM arms in the same guest under the same conditions.
Confirm Windows uses the genuine native Windows executable and Linux the genuine Linux ELF.
A working local guest and an admitted HISEW Linux witness are distinct deliverables.
Use existing authorized hosted qualification where its evidence policy applies.
Only the HISEW completed-run consumer can declare an eligible Linux result formally admitted once that extension has shipped.
A software-emulated run, a Windows wrapper exit and a plan document each have a different assurance scope.
[Current GitHub runner labels](https://github.com/actions/runner-images#available-images) · [VirtualBox linked clones and headless execution](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/vboxmanage.html)

Keep these existing gates on the reference runtime on each platform.

- Use the pinned public OwlAPI corpus `073beefb7805130bc0452472d1a9c801471fbaf1` and WebVOWL corpus `b0fe00404eedf12a59084871863500869474bd3a` as data.
  Use the retained complete native result oracles and approved translation of historical policy.
  OwlAPI has 63 selected files and 5,829 findings.
  WebVOWL has 67 and 3,625.
  Match exact selections, ordered records, counts, statuses, exit codes, corpus integrity and formatting outcomes.
  Verify both raw reports under their own schema; whitelist only explicitly versioned package, backend and policy-origin differences.
  Record every extra or missing field.
- Run six fresh Node processes for each full corpus on each reference platform with a warm filesystem, excluding setup/download.
  Each of the six must satisfy 30,000 ms and 536,870,912 bytes.
  With six samples the observed nearest-rank p95 is their maximum.
  Windows uses full Job Object peak commitment and Linux observes summed process-group RSS sampled every 10 ms.
  Retain all observations and failures, declare sampling limits, and guard against missing descendants.
  Preserve the existing `maxDocumentDiagnostics: null` maintainer setting for complete reports.
- Also run a same-host native/WASM paired experiment on current source. Alternate AB/BA order, predeclare workloads and comparison rules, time cold startup separately from initialized adapters, and retain raw wall/CPU/peak-memory and actual worker/process counts. Include the 32 clean, 32 dirty check, 32 dirty format-preview, one large public file through CLI/SDK, the direct engine comparators, both real corpora and an idempotent second format pass.
  Match the JS graph, candidate files and selected policy, including all 25 targeted fixtures.
  Record instrumentation runs separately.
  If noise obscures the result, use the existing bounded 15–30-pair extension and disclose the outcome.
- The previous approximately 20% full-corpus improvement target is an engineering objective.
  The 30-second/512-MiB gates and the owner's condition for an actual Linux speedup serve different purposes.
  Under Q1, require repeatable speedups on both Windows x64 and hardware-accelerated Ubuntu 26.04 x64 for the 32-file dirty SDK check and format preview.
  Require the real-corpus, clean, cold and large public CLI/SDK paths to satisfy their applicable existing ceilings and show no repeatable material regression.
  Determine repeatability from the predeclared paired observations, controls and uncertainty.
  A slowdown confined to the private 251 KiB direct-engine benchmark is acceptable when all public and full-corpus gates pass.
  Report its measured effect.
  Hold promotion for an inconclusive required speedup, a failed budget or a repeatable material public regression.

Use [the performance policy](performance-implementation-plan.md#6-benchmark-acceptance-and-oracle-ownership), [the maintained qualifier](../../scripts/qualify-performance.py), [the frozen oracle identities](../../test/fixtures/performance-oracles.json) and [the historical qualification method](../performance-qualification.md).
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
   Keep historical artifacts and corresponding sources, and keep the original three-member verifier/recovery contracts usable for their qualified generations.
2. **Deprecate the legacy versions.**
   Complete core-only public qualification and rehearse a restoration before deprecating the exact reviewed versions of the two named companions.
   Capture originals for each version, current dist-tags, deprecation messages and integrities.
   The owner approves the exact packages, versions and migration text under the registry's current credentials/2FA rules.
   The message should direct new or upgrading users to the qualified WASM core and tell pinned legacy installations to keep their matching companion.
   Include prereleases.
   After each attributable write, independently read back the message and original SRI for every intended version.
   A partial write or ambiguous response is reconciled from provider state before considering another request.
   A reversed deprecation can clear the warning under separately authorized rollback.
3. **Prove historical availability.**
   Use a fresh cache, the original core `3.0.4` lock and each supported platform's original native package to perform a real check/format.
   Include an older family member in historical-reader fixtures.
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

1. **SLICE-001 · A clean, private package formats and checks one document.**
   **REQ-001** delivers one offline-capable ESM archive under D1 and D2.
   The runtime and build owners freeze the published baseline and a clean, current native control with identical formatter source, public policy and JavaScript dependency graph.
   Build the reviewed Rust diagnostic export and generated ESM glue, bind their digests, and pack an unpublished candidate under an unambiguous experimental identity.
   Install it as a new consumer using the local tarball with lifecycle scripts disabled and optional dependencies omitted.
   **AC-001** checks an input containing `# Heading`, a blank line and `One sentence. Another sentence.` for one sentence per line, a true raw drift flag and a raw `fused` finding on line 3.
   Verify the exact UTF-8 bytes with the original final newline, the unchanged disk after `check`, a real `format --write`, and a clean second pass.
   **QA-001** changes the module or glue, removes the asset, supplies the wrong embedded version or attempts a runtime fetch.
   Each fails before accepting a result or writing a document.
   Pass an invalid input that the current native validator rejects through the new adapter and assert the owning operational failure.
   Freeze a reproducible build recipe and a difference report for current-branch versus published behaviour before expanding the port.
2. **SLICE-002 · The current CLI and SDK share a bounded WASM runtime.**
   **REQ-002** preserves behaviour, resource control and safe writes under D1 and D3.
   Port the selected invocation at the current worker boundary and implement D1–D3, including the single-threaded WASM engine and `nativeThreads` migration in Q2.
   Exercise the default and two document workers.
   Verify that explicitly providing the old `nativeThreads` key with `1`, a higher positive value or `null` produces the migration diagnostic.
   Preserve current on-disk, logical-document and stdin paths, cancellation, `normalize`, inspection, concurrency, strictness, hard-link policy, stale-input protection and per-file write reporting.
   **AC-002** compares full public objects with the appropriate schema and independent formatting/diagnostic oracles for the reference fixtures, all `v3.0.4` docs and relevant current security cases.
   Cover clean and dirty check-first paths, groups crossing 32, CRLF/empty/no-final-newline inputs, lists and protected spans, links whose directory changes, quota boundaries and simultaneous workers.
   **QA-002** induces a worker trap, timeout or lost group and verifies a truthful incomplete result and the exact boundary of any replacement.
   Verify an already-confirmed earlier replacement remains accounted for and a new request can succeed after termination.
   Inspect static imports and the actual process tree on the default CLI and SDK paths to establish zero Snapper subprocesses and zero Snapper scratch files.
   Preserve host ACL/setup operations still used elsewhere.
   Reuse applicable [execution](../../test/execution.test.js), [resource](../../test/resource-limits.test.js), [native check](../../test/native-checks.test.js) and [security](../../test/security-remediation.test.js) fixtures, extending them at these boundaries.
3. **SLICE-003 · One archive passes packaging and trusted Git qualification.**
   **REQ-003** binds every recipient and producer observation to the single-core artifact under D2 and D4.
   The packaging, security and qualifier owners implement D4 through the public `markdown-quality-qualify-git` command and `qualifyGitMarkdown`.
   Generate the versioned schemas, accurate source identity, target-specific component inventory, notices, SBOM, clean producer lock and core-only manifest.
   **AC-003** runs the real qualification against a committed data-only fixture in root and isolated layouts.
   Reopen source, core SRI, installed graph, embedded-module identity and observation originals from the returned evidence.
   **QA-003** sends a corrupt archive, swapped WASM file, old source identity, malformed observer output, unauthorized candidate script and truncated receipt through the same admission path and expects refusal.
   Native addresses, digests and rights material remain attached to their own historical release shape.
   Exercise a full historical three-member read/recovery fixture and a new one-member fixture in the same versioned reader.
   Relevant maintained entry points are `npm run check:version`, `node scripts/generate-schemas.js --check`, `npm run qualify:json:packages`, `node scripts/pack.js OUTPUT_DIRECTORY` and the [packed qualification](../../test/packed-qualification.test.js), [distribution SBOM](../../test/distribution-sbom.test.js) and [Git qualification sources](../../src/qualification.js).
4. **SLICE-004 · Demonstrate correctness and the user-visible speedup on both target systems.**
   **REQ-004** binds the performance claim to matched hosts, candidates, workloads and policy under D5 and Q1.
   Run the frozen new archive and controls under D5.
   **AC-004** requires a full hardware-backed Linux SDK row for each of the three 32-file workloads and the Linux fault probes, together with the paired Windows results.
   Exercise the true RSS/commit budget, hard deadlines, successful recovery and worker isolation on both hosts.
   **QA-004** verifies that the switch stays blocked when the packed product fails an established gate, diverges on an unapproved public outcome or lacks evidence of the agreed Linux improvement.
   In the converse fixture, retain the slower private 251 KiB measurement and keep the candidate eligible when every public condition passes.
   A fresh authorized Ubuntu 26.04 hosted run can supply its own scoped evidence if the proposed local guest is unavailable.
   Archive the reference corpus inputs, raw parity results, CI jobs, timing samples, code/profile identities and measurement method.
   Record the private large-input result and verify the corresponding public large-document check and format operations against Q1.
5. **SLICE-005 · Stage, approve, qualify and restore the core-only release.**
   **REQ-005** preserves the owner and evidence boundaries of public release and recovery under D4.
   The release owner versions the public controller contract for pack, qualification, stage-only npm publication, independent public verification, immutable archive, promotion and restoration.
   Exercise both modern and historical continuation paths with the [staged-tarball fixtures](../../test/staged-tarball.test.js), [CI reuse checks](../../test/release-reuse.test.js), [original provider recovery](../../test/release-provenance-recovery.test.js), [publication subjects](../../test/publication-subjects.test.js) and [promotion and restore](../../test/release-promotion.test.js).
   A missing observation after submission is an uncertain outcome to reconcile against its original run, attempt and provider state.
   Replaying a staging request, inferring success from a tag, or republishing an immutable name/version would invalidate that recovery.
   **AC-005** demonstrates a core-only pilot, an independently verified stable transition and restore across the old/new member boundary using disposable provider fixtures.
   **QA-005** supplies an extra member, a missing legacy companion or an interrupted stage and checks the corresponding refusal or attributable reconciliation.
   Existing release qualification expects a three-part numeric version on the protected main source and permits an owner-selected `pilot` channel.
   Confirm the unused version, protected controller, signed source tag, exact tarball and SRI, approvals, independent security/rights disposition, public anonymous availability on both platforms and release assets before changing `latest`.
   The original private `3.0.4-wasm.0` demonstrates an experiment and stays outside the production release identity.
   The current authority for a hosted run, npm stage, 2FA approval, GitHub archive or tag change belongs at that specific operation.
   [Publication workflow](../../.github/workflows/publish.yml) · [Qualifier](../../.github/workflows/qualification.yml) · [Operator runbook](../release-operations.md)
6. **SLICE-006 · Retire the companions with a proven legacy install and restore path.**
   **REQ-006** ends companion distribution for new releases and keeps all previously published core and companion versions installable.
   Exercise an exact candidate in representative consumer projects, then verify the stable core-only package and its member-free production dependency graph from a clean cache.
   Capture the old native family and control/consumer preimages, and exercise an attributable restore to the known good release using its original member set.
   **AC-006** confirms version and integrity readback for the full historical core and both companion inventories, plus clean installation and an actual check from the legacy locks on both supported platforms.
   Verify the new core installs independently; the registry owner records per-version deprecation only for the two companions after the qualified restore.
   Remove obsolete future native build, packaging and publication jobs only after their remaining historical verification/restore callers are accounted for.
   Keep the source, compiler/rights materials, three-member evidence readers and immutable artifacts needed by old recipients.
   Withdraw superseded native staging/publishing permissions from current automation after the intended recovery and archival needs have been reconciled.
   **QA-006** simulates an unexpected version, changed deprecation message, partially successful retirement and an attempted unpublish.
   Verify the journal protects unrelated state, the unpublish attempt makes zero provider writes, and the next core-only release acts only on its own member.

The runtime and qualifier owners can develop the strict new manifest/receipt fixtures and the deterministic output-budget tests in parallel after the interface and trust owners agree on the new contract.
The rights review and Linux guest preparation can start alongside SLICE-001.
SLICE-004 requires an identifiable packed candidate with meaningful public calls from SLICE-002 and a trustworthy packer from SLICE-003.
SLICE-005 needs the accepted result of SLICE-004 and the matching build, security and release originals.
SLICE-006 occurs only after the stable release and its restore route have been observed.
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

Ship a migration guide that names the exact package version, both removed optional dependency edges, control/schema changes, qualification profile example, supported runtimes, observed size, performance scope and recovery.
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
