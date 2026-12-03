# Paired Snapper release qualification

Run [the paired qualifier](../scripts/qualify-performance-pairs.py) on Windows x64 and hardware-backed Ubuntu 26.04 AMD64 after the runtime and packaging slices are signed.
Both lanes use Node 26.14.0, the clean native control at commit 47e65d53dfd373ee5b087130ee2219e2c6797f35 and the same exact clean core-only candidate.
Keep both consumers' npm locks and install from the admitted archives with lifecycle scripts disabled.
The non-wrapper dependency records must agree.

Provide the actual Node executable and consumer npm entry point through `--node` and `--npm-cli`.
Pass both installed consumer roots, sibling release manifests and their independently obtained SHA-256 digests using `--native-consumer`, `--native-manifest`, `--native-manifest-sha256`, `--wasm-consumer`, `--wasm-manifest` and `--wasm-manifest-sha256`.
Supply `--source-repository` for signature verification, `--candidate-commit` for the immutable candidate and `--output` for a new evidence directory.
`--prepare-only` admits and stages inputs without collecting performance samples.

Pass a parent directory with `owlapi` and `webvowl` through `--corpora`.
A Git checkout at the pinned revision works directly.
For a data-only snapshot, supply its corresponding trusted Git object repository through `--owlapi-source` or `--webvowl-source`.
The latter route checks the complete tree and each blob against Git.

## Ubuntu provenance

Pass an independently authenticated directory through `--ubuntu-provenance` and the approved SHA-256 of its `provenance.json` through `--ubuntu-provenance-sha256`.
The receipt has schema version 1 and an `originals` object mapping the exact filenames below to their independently recorded SHA-256 digests.
Preserve the original records from the host or provider.
The controller checks them against Ubuntu release, architecture, glibc, kernel, CPU, VM type and allocations read inside the executing guest.

- For `provider: "windows-virtualbox-vtx"`, retain `VBox.log` and the running clone's complete `VBoxManage showvminfo --machinereadable` output as `machine.txt`.
  Bind the clone using `vmUuid`, `linkedClone: true`, the parent image's `baseImageSha256`, and an `ssh` object.
  The latter records the host-local `endpoint`, `strictHostKeyChecking: true`, `guestKeySha256` for the first two fields of the verified guest Ed25519 public key joined by one space, and the guest's complete `guestConnection` value from the authenticated SSH session.
  Keep the parent image and original SSH admission with host custody.
  The VM log must show an active VT-x implementation on Windows.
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

The qualifier first runs the six full-corpus candidate checks under the retained full-report oracles.
It then runs 15 alternating native/WASM and WASM/native pairs per workload.
The shared gate allows a single extension to 30 pairs when the first two-sided 95% confidence interval crosses the published threshold.
All public candidate arms must also fit 30,000 ms and 512 MiB.
The direct adapters warm once in separate workers and report their ratios for context.
Fresh public processes use the staged warm filesystem.
Setup, acquisition and independent installed-schema validation are outside the timed interval.

Keep each lane's complete output directory.
Windows records Job Object peak commitment and counts all owned processes.
Linux samples process-group and owned descendant RSS every 10 ms, including the public CLI's detached supervisor child.
Samples can miss short-lived processes or peaks and count shared pages multiple times.
SDK and corpus reports include actual worker creation events.
The direct adapter reports its dedicated worker.
The unmodified CLI records process telemetry.

For release admission, invoke the paired controller with `--admit-release`, both directories through `--windows` and `--ubuntu`, and their approved `--windows-evidence-sha256` and `--ubuntu-evidence-sha256` values for the respective `evidence.json` originals.
Provide the signed `--candidate-commit`, `--source-repository` and independently approved `--wasm-manifest-sha256`.
This reopens both sets of raw reports, Ubuntu originals and pair ledgers, recomputes the shared gate and requires identical workload, dependency, candidate and behavioral identities across both lanes.
Incomplete evidence blocks release admission.
