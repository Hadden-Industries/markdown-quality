# Companion retention and Windows consumer rehearsals

The retirement order is owner acceptance of the performance evidence, accepted core-only publication, protected completion of stable promotion, protected completion of the 3.0.4 restore, and protected completion of re-promotion of the same stable release.
Companion deprecation follows live verified stable readback after that sequence.
Credential withdrawal and native job retirement require the completed historical install and restoration proof.
The public versions and their tarballs remain available.

## Read-only retirement preview

Point the companion retirement inspector at an independently captured directory containing the three original packuments and the retained actual-byte readback.
The expected filenames are `packument.json`, `packument-linux-x64.json`, `packument-win32-x64.json` and `retained-byte-readback.json`.
Run `node scripts/companion-retirement.js --preview CAPTURE_DIRECTORY NEW_OUTPUT_DIRECTORY 4.0.0 MESSAGE` with an existing empty output directory.
Review the exact 24 targets, frozen preimages, message and 36 archive identities.
`stableLatestObserved` is a readback observation.
The preview carries no authorization.

The owner-approved decision for the provider boundary binds the plan digest and the independently acquired S005 originals.
Those originals include the stable qualification, release manifest, accepted decisions, canonical S004 admission, first stable completion, actual three-member restore completion and post-restore stable re-promotion completion.
Retain the exact `performance-admission.json` bound by the review, which records either fresh measurements or the retained-comparison waiver.
The schema-3 retirement approval identifies their exact digests and the owner-signed checkpoint refs in `historyRefs`.
Retain both immutable qualification subjects, the three independent completion jobs, their exact protected npm and GitHub writer records, and any original continuation lineage in those checkpoints.
The approved digests locate the two-platform install and check receipts or the retained rehearsal originals.
The provider boundary reopens the signed archive and confirms current GitHub latest, npm latest and public core bytes before each new intent.
An npm-only move back to v4 during re-promotion carries no deprecation authority.
The earlier pre-stage restore rehearsal proves the expected restoration procedure independently of this later release sequence.

The library allows a provider implementation to supply independently observed inventories and byte receipts.
The inspection CLI has no live effect adapter.
Inspect the durable journal with `node scripts/companion-retirement.js --journal PLAN_JSON JOURNAL_DIRECTORY`.
A request intent precedes each effect.
Interruption resumes through observed registry state and reconciles an already present approved message without repeating the request.
An unresolved intent stops progress.
Retain all original receipts and each journal entry.

## Restore evidence before and after publication

For a fresh rehearsal, complete and retain the old-family rehearsal before the pre-publication owner review.
Record the exact proposed core identity, original 3.0.4 source and version, and verified assignments of all three native-family defaults.
Keep the rehearsal as `legacy-restore-rehearsal.json` and pin its bytes in `readiness.restore.observedAssignmentsSha256`.
Use `schemaVersion` 1 and `kind` `pre-stage-restore-rehearsal`.
The `candidate` object matches `readiness.artifact`.
Record `restoreSource`, `restoreVersion`, `assignments` keyed by package, and the same `platforms` object as in the review.
Its `observedAt` must precede or equal the review's acceptance time.

For each of `win32-x64` and `linux-x64`, retain a `legacy-restore-PLATFORM.json` receipt with `schemaVersion` 1.
Record `source`, `version`, `platform`, and `host` with the selected `node`, `npm`, `platform` and `architecture`.
Key `archives` by the exact core and selected companion package names and retain both `sha256` and `integrity` for each.
Set `document` to the seeded dirty document path `fused.md`.
Record each following original filename and SHA-256 in the platform receipt's `originals` object.
Use the `legacy-restore-PLATFORM-` prefix on the actual files beside the platform receipt.

- `consumer-lock.json` is the independent original lock before either install.
  Retain the package locks after fresh install and offline replay as `fresh-lock.json` and `offline-lock.json`.
  Both must match the independent lock byte-for-byte, including its root and complete locked runtime dependency graph.
- `fresh-cache.json` and `offline-cache.json` record the original `cachePath`, `directoryIdentity`, `cacheIdentitySha256`, `capturedAt`, and observed `archiveUrls` before each install.
  Use an empty cache for fresh installation and a separate, fully primed cache for offline replay.
  Record the same fields after each run in `fresh-cache-after.json` and `offline-cache-after.json`.
  Use the absolute resolved cache path.
  Observe its `directoryIdentity` with `src/private-directory.js` and record the SHA-256 of that identity string as `cacheIdentitySha256`.
  Each run must keep the same physical cache from preimage to postimage.
- In `fresh-install.json` and `offline-install.json`, retain the actual `argv`, `startedAt`, `completedAt`, `cachePreimageSha256`, `cachePostimageSha256`, `lockSha256`, `exitCode`, `offline`, and `lifecycleScripts` with value `disabled`.
  Use `npm ci --engine-strict --ignore-scripts --no-audit --no-fund --cache "$CachePath"` and add `--offline` for the replay.
  The command's explicit `--cache` value must match the captured path for that run.
  Include the original `npm ls --all --json` object as `graph` and record its arguments and exit code as `graphArgv` and `graphExitCode`.
  Both installed graphs must account for the complete locked locations without npm dependency problems.
- Under the `linux-x64` prefix, copy the exact `/etc/os-release` bytes to `os-release`.
  Record the original `uname -m` output in `machine-architecture.txt` on the admitted Ubuntu 26.04 x86-64 host.
- `check.json`, `format.json` and `recheck.json` retain the original Markdown Quality 3.0.4 JSON reports for the same document.
  The reader checks the published result schema and the stable release's pinned Node version.
  A check exits 1 with zero writes, formatting exits 0 and writes that document, and recheck exits 0 with zero writes.

Use the historical source checkout's verified 3.0.4 objects for the legacy result schema and package declarations.
If those objects are unavailable, retain the exact published `schemas/result.schema.json` and `package.json` from the official 3.0.4 core archive as `legacy-result.schema.json` and `legacy-core-package.json` in the evidence directory.

### Run the Ubuntu rehearsal in Actions

Dispatch [Rehearse the Ubuntu legacy restore](../.github/workflows/ubuntu-restore-rehearsal.yml) on `main` with the qualified candidate's run ID, attempt, and release-manifest SHA-256.
The job verifies the candidate and the pinned 3.0.4 archives, captures the Linux receipt, and verifies its originals before upload.
Download the evidence from the acknowledged artifact for that run and attempt, then reopen it with the same candidate coordinates.

```sh
node scripts/ubuntu-restore-rehearsal.js verify EVIDENCE CANDIDATE_RUN CANDIDATE_ATTEMPT MANIFEST_SHA256
```

Use the Linux receipt alongside the Windows receipt in the two-platform rehearsal record.

### Reuse retained restore evidence

The [retained evidence](../scripts/retained-restore-evidence.json) identifies the Windows offline cutover rehearsal and the original 3.0.4 registry qualification for Windows and Ubuntu.
The owner may waive repeating the rehearsal for the pinned 3.0.4 rollback archives.

Capture a fresh assignment readback as `legacy-restore-rehearsal.json` with `schemaVersion` 1 and `kind` `pre-stage-restore-readback`.
Record the current archive's `candidate` identity, `restoreSource`, `restoreVersion`, `assignments` and `observedAt` as above.
Capture it after the candidate qualification job completes and before owner review.
The observed npm `latest` for core must match the review's `guards.defaults` entry for core.
The staging workflow checks the live npm tag against that approved default before requesting a stage.
Staging, public qualification and archival use the same reviewed GitHub Actions run and attempt.
Generate `readiness.restore` using the readback and the owner's actual rationale.

```sh
node scripts/restore-reuse.js legacy-restore-rehearsal.json \
  "Accept the retained Windows rehearsal and the published rollback qualification."
```

Keep the original offline rehearsal receipt as `retained-windows-restore.json` in the retirement evidence directory.
The waiver binds the readback for the current archive and identifies the earlier rehearsal by its original digest.

### Complete and verify the protected restore

After protected stable readback is verified, authorize the actual 3.0.4 restoration with the observed stable release ID and v4 core default as its prior.
Retain that successful protected completion as `legacy-restore-completion.json`.
The later retirement approval pins the restore completion independently of the pre-stage rehearsal.
An attributable continuation must carry the original operation and its authenticated writer ancestry.

## Owner-operated deprecation and reconciliation

Use the original authenticated schema-3 approval JSON and independently obtained SHA-256 after the stable release has completed re-promotion.
Select a registry snapshot captured after that completion.
The next-intent command independently rechecks GitHub latest and the signed archive as well as npm latest and the exact public core bytes.
First use the read-only capture command in a new directory.
Its output includes the snapshot SHA-256.
Capture registry state within 15 minutes before each new manual intent.
The snapshot must follow or equal the latest authenticated reconciliation or refusal observation.
For an original full-byte inventory or final retention readback, add `--all-archives` to fetch and verify all 36 exact tarballs.
Supply the returned snapshot SHA as the final `--preview` argument when planning from a newly captured full-byte snapshot.

```powershell
node scripts/companion-retirement.js --capture FRESH_SNAPSHOT
node scripts/companion-retirement.js --manual-next PLAN_JSON JOURNAL_DIRECTORY APPROVAL_JSON APPROVAL_SHA EVIDENCE_DIRECTORY FRESH_SNAPSHOT SNAPSHOT_SHA
```

Only `ready-for-owner-request` identifies the next approved target and message.
Preserve the reported `intentSha256`.
Using the existing registry-owner session, the owner runs the exact one-version command and completes npm's interactive two-factor authentication.
Use the returned `package`, `version` and approved `message`.
[npm deprecate](https://docs.npmjs.com/cli/v11/commands/npm-deprecate/) · [npm two-factor authentication](https://docs.npmjs.com/accessing-npm-using-2fa/)

```powershell
npm deprecate "$Package@$Version" "$ApprovedMessage" --registry https://registry.npmjs.org/ --json --loglevel=http --fetch-retries=0 --color=false
```

Whether that command succeeds or returns an ambiguous result, capture another anonymous snapshot and reconcile the existing intent.
The importer independently checks the exact message and original SRI for the intended version, all 36 historical coordinates, the stable core and all unrelated labels and messages.
The snapshot must be acquired after the intent was recorded.

```powershell
node scripts/companion-retirement.js --capture AFTER_SNAPSHOT
node scripts/companion-retirement.js --reconcile PLAN_JSON JOURNAL_DIRECTORY APPROVAL_JSON APPROVAL_SHA EVIDENCE_DIRECTORY AFTER_SNAPSHOT AFTER_SNAPSHOT_SHA INTENT_SHA
```

After `reconciled`, use that snapshot with `--manual-next` for the next exact target.
An `unresolved` result keeps the prior intent pending and reserves no replacement request.
Retain the raw npm JSON response, HTTP log and later readbacks for owner reconciliation.
For a definitive `E401` or `EOTP` refusal of the exact package PUT, the owner can issue an authenticated refusal decision after a later snapshot confirms the original preimage.
The decision uses `schemaVersion` 1 and binds `owner`, `planSha256`, `approvalSha256`, `intentSha256`, `package`, `version`, `message` and `observedAt`.
Retain the original npm JSON text in `response` and bind it with `responseSha256`.
Always supply the complete `httpLog` and `httpLogSha256`, even when the JSON response includes the method and URL.
Keep npm's interactive owner two-factor flow available when recording the terminal output.
The full log must show only a definitive status 401 for the exact package PUT.
An `EOTP` or `E401` settlement can include the one immediate two-factor follow-up when both exact PUT responses are 401.
Transport retries, an incomplete trace, or an earlier write without a definitive response leave the intention unresolved.

```powershell
node scripts/companion-retirement.js --settle-refusal PLAN_JSON JOURNAL_DIRECTORY APPROVAL_JSON APPROVAL_SHA EVIDENCE_DIRECTORY AFTER_SNAPSHOT AFTER_SNAPSHOT_SHA INTENT_SHA REFUSAL_JSON REFUSAL_SHA
```

A recorded `refused` settlement opens a new `--manual-next` admission for that target with a fresh snapshot.
The new request receives a separate intent and keeps the refusal evidence intact.
When all 24 intents have reconciled, capture a final snapshot with `--all-archives` and pass it to `--manual-next` for full byte-readback closure.
All capture and reconciliation commands use anonymous reads and local journal files.

## Isolated Windows consumer replay

Use `python -B scripts/rehearse-markdown-consumer.py --help` for the maintained input flags.
It accepts a named project, the original Git repository and exact commit, the authenticated core-only release manifest, and a fresh or empty destination outside both source checkouts.
Use `--native-archive-directory` for the original public core and two companion 3.0.4 tarballs.
The qualifier compares their registry URLs, byte digests and SRIs with the unchanged native lock and frozen inventory.
It prepares two complete data snapshots, admits every Git blob, and installs the native lock byte-for-byte before comparing an exact core-only installation.
The candidate projection changes only the Markdown Quality dependency and its configuration schema and resource spellings.
Unrelated npm dependencies and original scoped documents retain their bytes.

The owned project commands run against the same physical data.
The receipt records the selected Node executable and npm entry point with their observed versions and SHA-256 digests.
It links raw installation and command output, exit statuses, and counts of selected documents and findings.
The Windows Job Object owns each command tree and retains partial output after a deadline.
For each available inspect command, compare the effective configuration, policy, selected documents and outcomes after the approved schema and resource-name migrations.
The JSON Quality format preview uses its installed Markdown Quality CLI because its authored format script selects write mode.
Compare the original README digest and byte count, proposed digest and byte count, dry-run mode and actual exit status.
Git-reading probe scripts use a separate bare index built directly from the pinned object.
For HISEW, provide a genuinely initialized disposable Store through `--hisew-store` so its existing Windows test preloader selects its physical Work role.
The flowchart renderer runs in its original check mode.

A rehearsal with an unpublished archive is consumer evidence.
Stable-public qualification and the authenticated provider restoration remain separate release observations.
