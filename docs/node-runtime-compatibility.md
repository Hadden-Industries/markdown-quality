# Node runtime compatibility

For local checks, builds and CI, use a security-patched Node.js release in a tested family.
Run `node --version` to see which version your shell uses.
The CLI and SDK run in Node.js, including in frontend projects that check Markdown as part of a build.

- [Choose a runtime for your project](#consumer-bounds)
- [Choose npm for a consumer or a source checkout](#contributor-and-consumer-npm)
- [Update the project’s runtime policy](#ci-and-tooling)

## Consumer bounds

<!-- node-support:start -->

Compatibility floor: Node >=22.17.0.
Tested LTS families: 22, 24, 26.
Other engine-compatible releases receive best-effort compatibility.
Producer npm: 12.2.3; consumer npm: 11.21.3.

Development/release reference: 26.15.0.

<!-- node-support:end -->

Use the minimum to check compatibility.
For everyday use, install the latest security update in your Node.js family.
The producer versions above apply when you build Markdown Quality itself.
You can install the package in an existing project without switching to that toolchain.

### Operating systems for the v5 core

Markdown Quality supports Windows x64 and Linux x64 with glibc 2.39 or later.
Both platforms run the same JavaScript archive.
The release checks exercise root and isolated installations on each platform.
The [support guide](support-and-release.md#supported-runtimes-and-platforms) lists the supported configurations.

Node.js has its own operating system requirements.
For x64, both Node.js releases list Windows 10 and Server 2016 or later as Tier 1 platforms.
The GNU/Linux requirement is kernel 4.18 and glibc 2.28 or later.
See the [minimum release’s platform table](https://github.com/nodejs/node/blob/v22.17.0/BUILDING.md#supported-platforms) and the [reference release’s platform table](https://github.com/nodejs/node/blob/v26.15.0/BUILDING.md#supported-platforms).
Markdown Quality’s release tests cover a narrower set of systems.

### Why the minimum matters on Windows

Node.js 22.13.0 could abort while opening a file whose name contains U+10000, before the CLI could report an error.
[Node.js 22.17.0](https://nodejs.org/en/blog/release/v22.17.0) includes libuv 1.51.0 with the [Windows path conversion fix](https://github.com/libuv/libuv/pull/4609).
Markdown Quality uses one minimum across both platforms.

### Contributor and consumer npm

**Using Markdown Quality in your project.**
Install it as a development dependency and keep your project’s lockfile.
The packed core omits contributor-only `devEngines` and `packageManager` declarations.
Consumer qualification uses the `consumerNpm` version from the [runtime policy](../assets/node-support.json) to exercise the oldest supported Node.js version.

**Building Markdown Quality.**
Use the checkout’s `.node-version` and the exact `producerNpm.version` from that policy to reproduce CI.
The generated `devEngines.packageManager` entry in [package.json](../package.json) enforces the contributor minimum before install, clean install and scripts.
The reference producer uses a single pinned toolchain for checks, packing and release qualification.

## CI and tooling

Change version values and platform labels in [assets/node-support.json](../assets/node-support.json).
The policy sets the minimum, tested LTS families, compatibility pins and producer reference.
It also selects the npm versions and GitHub-hosted runner images.
Regenerate the npm engine ranges, workflow bootstrap selections, `.node-version`, bootstrap JSON and the version list above.

```sh
npm run sync:node
npm install --package-lock-only --ignore-scripts
npm run sync:version
npm run check:node
npm run check:version
```

Review the root lock metadata and every generated change before committing.
The projector leaves dependency resolution to npm.
The full and product verification commands reject stale projections.
Historical release evidence and deliberately synthetic test policies retain their recorded values.

### How the matrix is built

The matrix contains the exact minimum, compatibility pins and producer reference on each supported operating system.
An imminent-LTS exception requires an explicit policy decision.
Matching another package’s runtime support does not designate a family as LTS.

The producer runs source-wide checks and isolated JSON tooling on the reference runtime.
Each consumer uses its selected runtime and npm to test runtime-specific behavior and both installations.
This separates the consumer minimum from the versions required by the repository’s JSON and packing tools.

The candidate manifest records the policy and matrix.
Every corresponding Windows and Linux job must pass for publication.
An eligible normal merge can reuse a completed run for unchanged archives through [release qualification](ci-trust.md#interpret-the-main-qualification-result).
The original policy, matrix and artifact identities must match.

## Qualification and scope

Use official Node.js distributions and verify their published SHA-256 digests.
Install the same archive at the project root and in an isolated project.
Enforce engine checks during fresh installation and offline lockfile replay.

Each lane tests public exports, schemas, logical document limits, exact formatting bytes and read-only checks.
It also verifies repeat formatting, literal preservation and file preservation after a refusal.
Reference lanes also run the [generated workloads](performance-qualification.md#packed-and-hosted-qualification).

The test harness uses `namedExports` for Node.js 22 and versions of 24 before 24.15, and `exports` on newer supported versions.
This distinction affects module mocks in tests only.

## Historical compatibility notes

These observations explain earlier runtime and tooling decisions.
The [October qualification plan](plans/2026-10-15-node-runtime-compatibility-qualification.md) records the original checks.
Published 1.0.3 metadata remains unchanged.

### Historical native and WebAssembly packages

The v4 core bundled the Snapper WebAssembly module.
The archived 3.0.4 Windows companion imported `VCRUNTIME140.dll` and Windows Universal CRT API sets.
The native Linux producer verified the executable’s symbols against the glibc 2.39 floor.
See the [native build inputs](../assets/native-build.json) and [native build verification](native-builds.md).

### Why the toolchains differ

The contributor minimum is a conservative known-working requirement.
A dry run on the source lockfile with an older consumer npm exhausted roughly 4 GiB of V8 heap.
The producer npm completed the same dry run.
The older invocation also inherited npm-wrapper configuration warnings.
The result cannot isolate the cause or establish a minimum for installing the packed product.

On 11 November 2026 a packed working checkout passed local Windows x64 checks with npm 11.21.2 and Node.js 26.13.0.
Both installations passed file hash verification, 81 CLI cases in total and offline `npm ci` replay.
The lockfiles stayed unchanged and lifecycle scripts were disabled.
That run used an uncommitted local archive.
It omitted registry acquisition, hosted platforms and the then-current minimum of Node.js 22.13.0.
Each release must qualify its own minimum Node.js and consumer npm pair.

### Why the Windows staging checks matter

The 15 October 2026 inspection covered all 158 locked production dependency entries in the earlier package.
Node.js 22.12.0 did not satisfy the ESLint graph.
[ESLint’s documented runtime support](https://eslint.org/docs/latest/use/migrate-to-10.0.0#nodejs--v2019-v21-v23-are-no-longer-supported) confirms its Node.js 22.13.0 and 24.0.0 boundaries.
Both versions passed the original single-document probes but failed native batch staging on Windows.

An exclusive-file test showed `fstat()` returning a nonzero device identity while `lstat()` returned zero for the same file.
The cleanup guard refused to remove a file whose identity appeared to have changed.
Upstream fixes addressed [Windows stat fields](https://github.com/libuv/libuv/commit/abe59d6319973cbff0686f41869cf8ae50bab1d2) and [volume serial-number consistency](https://github.com/libuv/libuv/pull/4698).

Node.js 22.17.0 and 24.2.0 first included libuv 1.51.0 in their respective families.
Node.js 26.0.0 already included libuv 1.52.1.
Those three versions passed the identity check.
Node.js 22.16.0 and 24.1.0 failed it.

The repair compares file identities and fingerprints from open handles, including the device identity.
Separate path checks reject non-files, links, multiple hard links and changes during opening.
Cleanup uses the original handle identity to avoid removing a replacement.
The checks can detect changes but cannot lock a file or guarantee an atomic snapshot.
That is why qualification includes multi-document staging.
