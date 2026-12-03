# Paired Snapper release qualification

Run [the paired qualifier](../scripts/qualify-performance-pairs.py) on Windows x64 and hardware-backed Ubuntu 26.04 AMD64 after the runtime and packaging slices are signed.
Both lanes use Node 26.14.0, the clean native control at commit 47e65d53dfd373ee5b087130ee2219e2c6797f35 and the same exact clean core-only candidate.
Keep both consumers' npm locks and install from the admitted archives with lifecycle scripts disabled.
Both installations must match all 157 frozen non-wrapper dependency records.
The verifier compares each installed package directory with the npm archive authenticated by that record’s integrity.

Provide the reference Node executable and npm 11.21.2 entry point through `--node` and `--npm-cli`.
Pass both installed consumer roots, sibling release manifests and their independently obtained SHA-256 digests using `--native-consumer`, `--native-manifest`, `--native-manifest-sha256`, `--wasm-consumer`, `--wasm-manifest` and `--wasm-manifest-sha256`.
Pass each independently hashed `package-lock.json` with `--native-lock-sha256` and `--wasm-lock-sha256`.
Supply the pre-populated offline npm cache via `--dependency-cache`.
Supply `--source-repository` for signature verification, `--candidate-commit` for the immutable candidate and `--output` for a new evidence directory.
`--prepare-only` admits and stages inputs without collecting performance samples.

Pass a parent directory with `owlapi` and `webvowl` through `--corpora`.
A Git checkout must match the pinned commit, index and actual tracked blob bytes.
For a data-only snapshot, supply its corresponding trusted Git object repository through `--owlapi-source` or `--webvowl-source`.
In either route the qualifier authenticates the complete tree before staging.
The absolute staging paths can differ across hosts.

## Ubuntu provenance

Pass an independently authenticated directory through `--ubuntu-provenance` and the approved SHA-256 of its `provenance.json` through `--ubuntu-provenance-sha256`.
The receipt has schema version 1 and an `originals` object mapping the exact filenames below to their independently recorded SHA-256 digests.
Preserve the original records from the host or provider.
The controller checks them against Ubuntu release, architecture, glibc, kernel, CPU, VM type and allocations read inside the executing guest.

- For `provider: "windows-virtualbox-vtx"`, retain the running clone’s current `VBoxManage showvminfo <uuid> --log 0` output as `VBox.log` and complete `VBoxManage showvminfo <uuid> --machinereadable` output as `machine.txt`.
  Use a distinct clone-specific hardware UUID equal to the clone UUID.
  Bind the clone using `vmUuid`, `linkedClone: true`, the parent image's `baseImageSha256`, and an `ssh` object.
  The latter records the host-local `endpoint`, `strictHostKeyChecking: true`, `guestKeySha256` for the first two fields of the verified guest Ed25519 public key joined by one space, and the guest's complete `guestConnection` value from the authenticated SSH session.
  Retain the parent image and original SSH admission under host custody.
  In the receipt’s `boot` object, record the guest `id` from `/proc/sys/kernel/random/boot_id`, integer `epoch` from the `btime` row of `/proc/stat` in the same authenticated session, and exact `logOpened` timestamp from the selected log.
  The qualifier checks the logged hardware UUID, original running-state transition and current guest boot, and requires active VT-x on Windows.
  [VirtualBox release logs](https://docs.oracle.com/en/virtualization/virtualbox/7.0/user/Troubleshooting.html)
- For `provider: "github-hosted-ubuntu-26.04"`, use the dedicated x64 `ubuntu-26.04` label.
  Retain the authenticated workflow run attempt's jobs response as `jobs.json` with its exact `runAttemptJobsUrl` in the receipt.
  Retain the original runner-images release response for the measured `ImageVersion` as `image.json`.
  The controller binds the provider job, attempt, commit and image to the running hosted context and observed hardware VM type.
  Keep the provider's final Set up job log alongside the returned qualification.
  [GitHub-hosted runners](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners) · [Workflow job originals](https://docs.github.com/en/rest/actions/workflow-jobs) · [Runner image releases](https://github.com/actions/runner-images/releases)

Ubuntu preparation fails when the required original provenance is missing or the observed guest uses software emulation.
The expected provenance digest comes from the authenticated runner or host custody process.

## Measurements and release admission

The qualifier first checks all 25 pinned prototype inputs in both installed SDKs, exercises formatter timeout and output limits, and verifies that a real second format pass preserves the first pass’s output.
It then runs the six full-corpus candidate checks under the retained full-report oracles.
It then runs 15 alternating native/WASM and WASM/native pairs per workload.
The shared gate allows a single extension to 30 pairs when the first two-sided 95% confidence interval crosses the published threshold.
All public candidate arms must also fit 30,000 ms and 512 MiB.
The direct adapters warm once in separate workers and report their ratios for context.
Fresh public processes use the staged warm filesystem.
Dirty SDK claims time the initialized `runQuality` call.
Cold CLI and SDK claims use full process wall time.
The public time ceiling uses full process wall time for all public workloads.
Setup, acquisition and independent installed-schema validation are outside the timed interval.

Keep each lane's complete output directory.
Windows records Job Object peak commitment and counts all owned processes.
Linux samples process-group and owned descendant RSS every 10 ms, including the public CLI's detached supervisor child.
Samples can miss short-lived processes or peaks and count shared pages multiple times.
SDK and corpus reports include actual worker creation events, and each direct adapter reports its dedicated worker.
Separate CLI probes trace actual worker starts and finishes in the supervised child.
Retain the process receipt even for a failed arm.
CPU totals for a Linux timeout include the measured process and reaped child processes.

For release admission, invoke the paired controller with `--admit-release`, both directories through `--windows` and `--ubuntu`, and their approved `--windows-evidence-sha256` and `--ubuntu-evidence-sha256` values for the respective `evidence.json` originals.
Provide the signed `--candidate-commit`, `--source-repository` and independently approved `--wasm-manifest-sha256`.
This reopens both sets of manifests and archives, lockfiles, pinned corpus and prototype inputs, raw results, worker traces, Ubuntu originals and pair ledgers.
It recomputes the shared gate and requires matching workload, dependency, candidate and behavioral identities across both lanes.
Incomplete evidence blocks release admission.

## Recorded Windows qualification

The Windows x64 run compared the signed native control `47e65d53` with the core-only candidate `af76bdea` under Node 26.14.0 and npm 11.21.2.
Both installed arms used the same 157 shared dependency records.
The benchmark driver was frozen at `873ad9fb`.
All ten required workloads passed after 15 paired observations each.
The two direct-engine comparisons also recorded 15 pairs, bringing the total to 180.

The SDK rows below measure the initialized call.
The corpus rows measure the public check.
Each ratio divides elapsed WASM time by the paired native time.

| Workload                    | Median ratio | Upper 95% bound | Maximum allowed upper bound |
| --------------------------- | -----------: | --------------: | --------------------------: |
| 32 dirty files, SDK check   |        0.290 |           0.294 |                        0.95 |
| 32 dirty files, SDK preview |        0.321 |           0.442 |                        0.95 |
| OwlAPI                      |        1.036 |           1.064 |                        1.10 |
| WebVOWL                     |        0.832 |           0.854 |                        1.10 |

Across all required public workloads, the maximum WASM process duration was 14.53 seconds and the maximum Windows Job Object peak commitment was 420.1 MiB.
The 825,363-byte candidate archive has SHA-256 `116c20fabeac568c400154b7500747c280e08056000df78e16cf80fdbe817f9c`.
The original Windows `evidence.json` has SHA-256 `6da47fc23adc39787e721953bbb07207cf2f1db2c059c96b25353c7432b9e3dc`.
Release admission also requires the independently measured hardware-backed Ubuntu 26.04 lane.
