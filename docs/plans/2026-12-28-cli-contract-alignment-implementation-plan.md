# Markdown Quality 5.0.0 CLI contract alignment with JSON Quality 2.0.0

**28 December 2026 · HISEW implementation plan · Proposed R2 · Decision round incorporated**

## Decision and starting point

One set of commands should let an author check a checkout, repair one file or pipe a buffer through either tool.
The name of the executable and the document change.
The way the caller specifies scope, authorizes a write and detects incomplete work stays the same.

The maintainer requested **full CLI alignment for 5.0.0 with no shims or backwards compatibility**.
This supersedes the earlier suggestion to keep the Markdown CLI's whole JSON report and automatic parent search.
Use the [2.0.0 CLI reference](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/docs/cli.md) and its tagged implementation for shared behavior.
Markdown owns the meaning of its documents, dependencies, diagnostics and trusted evidence.

[File and link decisions](#file-eligibility-and-incoming-links) · [Command matrix](#commands-and-effects) · [Delivery slices](#delivery-slices) · [Verification](#verification-map) · [Release and recovery](#integration-release-and-recovery)

**First action after acceptance and implementation authority.**
Start [SLICE-001](#slice-001--one-file-really-means-one-file) in a disposable fixture with two independently reformattable files.
Prove that dropping the only filename from `format --write a.md` cannot change either file.
Then prove that the named operation changes just `a.md` and that `--all` really can change both.
A parser that rejects every write would pass only the first of these checks.

| Handoff question             | Current answer                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What can start technically?  | SLICE-001 is technically specified. The file and backlink rules below govern all dependent cases.                                                                                                       |
| What is the document status? | A proposed requirements baseline. Record the selected file, its final digest, check, omissions and converged preview in the task handoff after each revision.                                           |
| Who can act?                 | The maintainer owns the product decisions and exact R2 baseline. This request covers the plan, its verification and decision rounds. It grants no implementation, publication or Git history authority. |
| What has been proved?        | Source inspection, reference identity checks and argument-parser observations only. The proposed behavior and its acceptance tests remain unverified.                                                   |

### File eligibility and incoming links

**Q1 · Eligibility for named repairs.**
The maintainer made the restriction conditional on JSON Quality enforcing file eligibility.
The reference enforces it for both physical operands and virtual names.
Its [suffix rules](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/src/json-paths.js) admit only lowercase `.json`, `.jsonld` and `.sarif` for repair.
Checks also accept `.jsonl` and `.ndjson`.
The [argument parser](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/src/cli-discovery.js) rejects unsupported names before policy loading.
An explicit name or a configuration entry cannot make an arbitrary file a JSON source.

Apply the same requirement for a recognized format to Markdown repairs.
Markdown has its own way to recognize documents without a standard suffix.
Use the [existing file classifier](../../src/documents.js) for both filesystem and policy-aware virtual repairs.

- A lowercase `.md` passes the format test.
  Other names require the root policy to opt in specifically by filename or extension.
  A literal `LICENSE` or `**/*.markdown` qualifies its matching inputs.
  A broad `**/*` alone does not.
- A second policy supplied by `--config` must also permit the repair.
  Neither a literal CLI operand nor a permissive override alone supplies the missing root opt-in.
  Exclusions, operational boundaries, MDX refusal and other protections still apply.
- Explicit Markdown checks and inspection retain the ability to read other eligible non-MDX text as GFM.
  This Markdown-specific read behavior gives no permission to repair.
  Discovery stays unchanged.

**Q2 · Incoming links during selected normalization.**
The maintainer agreed that `--update-links` authorizes a bounded search across the root once an anchor changes.
It does not require `--preflight=repository`.
Report the extra reads without linting unrelated files or widening the write set.
Named standalone and policy-aware virtual repairs may update self-links after a successful search.
Refuse any necessary edit outside the authorized set, including an incoming link in an excluded document.
An incomplete search cannot prove that all incoming references are safe.

### Inspected baseline

| Owner            | Observed input on 28 December 2026                                                                  | Consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown Quality | Clean `three-oh-five` at `413ee5bb9b4a29398f02decbad6eed2753064272`. The manifest declares `5.0.0`. | [The prior freeze](2026-12-19-v5-churn-free-completion-implementation-plan.md#where-things-stand-now) covers source `a8b0486e28d36d0820b2ceec4215592d18029ad1`. Changing the CLI reopens that candidate.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| JSON Quality     | Clean `main` and tag `v2.0.0` at `c7e439ae0b92cf67ef52d7f3641b03e03c239108`.                        | The development installation in this checkout reports 2.0.0. The CLI, discovery, commands, command-result, qualification entry point, configuration schema and event schema compared byte-for-byte equal to those sibling files.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| HISEW            | Clean `main` at `ca26d2918b3c0f1fd949043f731da4206be160f0`.                                         | Follow the [planning skill](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ca26d2918b3c0f1fd949043f731da4206be160f0/skills/hadden-industries-plan-software-change/SKILL.md), [engineering principles](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ca26d2918b3c0f1fd949043f731da4206be160f0/method/engineering-principles.md) and [methodology-only progression](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ca26d2918b3c0f1fd949043f731da4206be160f0/method/workflow-progression.md#continue-within-authority). No installed workflow engine or managed admission is involved. |

The [npm registry record](https://registry.npmjs.org/@hadden-industries%2fmarkdown-quality) returned `latest` 4.0.1 with no 5.0.0 entry during planning.
No local 5.0.0 tag was present.
Recheck the registry, pending stages, remote tags, actual base and working changes at implementation and before release.
If the coordinate has become immutable, hold publication and version-specific delivery for the maintainer.
Never replace released bytes or silently choose a different version.

The [November CLI plan](2026-11-05-cli-community-alignment-implementation-plan.md) and prior evidence remain historical.
This plan replaces their prospective CLI direction wherever it differs.
Retain the v5 formatter decisions, previously recorded limits, release controls and historical test evidence.
Work in Markdown Quality only.
Leave downstream migrations, sibling edits, new formatting rules and general SDK changes out of scope.
Keep the current trusted qualification standard and independent package deployment.

## The contract callers should see

### Commands and effects

These are target invocations.
From an npm project use `npm exec -- markdown-quality` before the arguments.
Use an argument array in automation.
For an npm script, npm consumes its own delimiter before the tool receives any literal operand delimiter.

| Arguments after `markdown-quality`                                  | Required scope and effect                                                                                                                          |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| No arguments, `-h`, `--help`, `-v`, `--version` or `COMMAND --help` | Print only the requested discovery text to stdout. No policy, Git, stdin, analysis or credential lookup. Command help also accepts `-h`.           |
| `check` or `check --all`                                            | Equivalent complete check of the Git worktree root and configured inventory.                                                                       |
| `check README.md "docs/my file.md"`                                 | Only those inputs and necessary dependencies. No complete repository verdict.                                                                      |
| `check -- ./docs/[draft].md --help.md`                              | Two literal names. No pattern expansion or option interpretation after the delimiter.                                                              |
| `format --dry-run a.md` or `normalize --write -- a.md b.md`         | Selected preflight. Preview prepares the real candidates with zero writes. Write can replace only changed eligible targets.                        |
| `format --write --preflight=repository a.md`                        | Check the complete repository with the proposed replacement for `a.md`. Only `a.md` may change. Both verbs and both effects support this modifier. |
| `normalize --dry-run --all` or `format --write --all`               | Complete Git preflight and all eligible targets for the requested operation.                                                                       |
| `check --stdin --ndjson`                                            | Raw UTF-8 check with default GFM policy and no filesystem context.                                                                                 |
| `check --stdin --stdin-filepath docs/a.md --root .`                 | Use supplied bytes under the named path's root policy.                                                                                             |
| `format --stdin` or `normalize --stdin --raw --stdin-filepath a.md` | Raw transform. Return admitted UTF-8 on stdout. A raw filename supplies identity only.                                                             |
| `format --stdin --stdin-filepath docs/a.md`                         | Policy-aware editor transform. No checkout writes.                                                                                                 |
| `inspect a.md --ndjson` or `inspect-profile --root . --ndjson`      | Explain selection and policy or the execution profile. Neither yields a content verdict.                                                           |

**DEC-001 · Parse one invocation before effects.**
Use the option and token rules in [JSON discovery](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/src/cli-discovery.js) and [command admission](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/src/commands.js).
The verb is the first positional before a terminator.
Allow options before the verb and among operands, including `--ndjson check a.md`.
Stop option recognition at the first real `--`.
Help and version stand alone except for exactly a verb followed by help.
No command inference from a pipe.

- Filesystem repairs require exactly one of `--write` and `--dry-run` and one of a nonempty literal list and `--all`.
  Missing, duplicate, empty or mixed selectors fail before policy loading, input or traversal.
  A valid full discovery finding zero documents is a reportable empty inventory.
- Reject `check --`, `format --write`, `normalize --dry-run --`, `--all --`, `--all a.md`, modes on checks, and preflight on checks, streams or `--all`.
  Accept both `--preflight=repository` and `--preflight repository` for named repairs only.
- Reject unknown options, repeated singleton flags even with equal values and unsupported negations.
  Reject values on booleans, empty or ill-formed option values, blank root or request ID and malformed scalars.
  Use `=` for a value starting with a hyphen other than the single `-`.
  The single `-` has no special stdin meaning.
  A consumed value or a literal named `--ndjson` cannot switch failure output.
- Remove `--files-json`, `--reconcile-inventory`, `--stdin-request`, `--json`, `--resource-limit-mode` and `--no-analyzer-limits` from the CLI.
  Retire replaced scalar spellings in the [control mapping](#resource-controls).
  Old invocations fail with exit 2 and concise guidance.
  Migrate active callers and remove obsolete routes, redundant parsers, aliases and alternate success reports.
  A historic spelling after `--` remains a filename.
- Keep `--strict` for diagnostics, `--update-links` for normalization and `--concurrency N` for analysis.
  Physical checks accept `--allow-hard-linked-document-reads` or `--reject-hard-linked-document-reads`, never both.
  Require a positive safe integer for concurrency.
  `--config` and `--execution-profile` select validated Markdown inputs only for policy-aware operations.
  They cannot relocate the root or replace trusted policy.
  A named config cannot override root exclusions or expand the set of writable files.
  For repairs require permission under both the root policy and the supplied config.
  Observe and revalidate both inputs, including verified absence of the root policy.
  Report the actual policy sources.
- `inspect` accepts filesystem check selection and configuration controls, with no stdin or repair effects.
  `inspect-profile` takes root, profile, relevant execution and reporting controls only.
  Reject irrelevant combinations in contextual help examples and tests.
  Keep these capabilities as distinct Markdown operations.

### Root, inventory and write authority

**DEC-002 · Bind the root once.**
Use `--root R` resolved from the invocation directory, otherwise the invocation directory itself.
Pass the resolved root explicitly through profile, configuration, worker and writer.
Do not search parents for CLI policy or silently ascend to a Git or package root.
The SDK keeps its separately documented discovery behavior.
Observe the chosen configuration or verified absence.
Invalid, unreadable or linked policy and stale absence fail with exit 2.

Normalize one leading `./` and native Windows relative separators at CLI admission.
Keep canonical root-relative forward-slash names internally.
Reject absolute, drive-qualified, UNC and escaping paths, empty or dot segments and residual backslashes.
Reject control characters, ill-formed Unicode and collisions after normalization.
Match physical spelling, containment and identity through the existing filesystem checks.
Reject directories, missing physical files, symlinks, junctions and unsafe aliases.
Refuse targets in Git administrative directories or a nested checkout.
Literal brackets and spaces must survive.
A glob passed literally never triggers recursive discovery.

| Request                                     | Required observation                                                                                                                                                                                                                    | Failure or limit                                                                                                                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Named check                                 | Use only the chosen root's policy and literal documents. Allow a standalone directory or subdirectory. Read an explicitly named ordinary exclusion as in JSON Quality.                                                                  | Operational boundaries, unsupported dialects and invalid objects remain refusals. Do not waive these when bypassing an ordinary exclusion.                                                                   |
| Full check, `--all` or repository preflight | Resolve the actual Git worktree root with host Git. Reconcile tracked regular files and discover the policy's working-tree inputs. Account for untracked inputs, omissions, pruned boundaries, conflicts and missing tracked documents. | Missing Git, an unverifiable root or a nested working directory is exit 2. Never claim completeness from a subdirectory.                                                                                     |
| Named repair                                | In a checkout require its actual root and bounded literal Git membership, spelling, index stage and ignore observations. In a proven standalone tree allow named repair without Git.                                                    | An ambiguous marker, bare administrative directory, conflicting environment, intervening worktree, failed Git inspection or authority change is exit 2. Never infer standalone status from a failed command. |
| Policy-aware virtual repair                 | Validate the virtual name, applicable policy, existing ancestors and relevant project scope without opening the physical file as content. The path may be absent.                                                                       | Do not let a nested root or a named profile defeat protection. Reject an ineligible target before reading input. No editor request authorizes an on-disk write.                                              |

**DEC-003 · Separate discovery, readability and replacement.**
Use [Markdown selection](../consumer-guide.md#selection-boundaries-and-omissions) for discovery and hard boundaries.
Enforce [Q1](#file-eligibility-and-incoming-links) before preparing a named repair, even for a preview.
Explicit checks may read eligible excluded inputs.
One ineligible named target fails the entire batch with exit 2 before replacement.
This includes excluded, protected, Git-ignored or ambiguous targets.
Honor Git's distinction between tracked files and ignored untracked files.
For `--all`, report known policy omissions and ineligible skips separately from eligible targets.
A corrupt inventory or unsafe traversal is an operational failure, never an ordinary skip.
A skipped file still subject to a check must satisfy its obligations.
Keep Markdown's existing rule for ordinary hard-linked check reads.
Repairs, previews and trusted inputs require the stronger single-link guarantee.

### Preflight and Markdown invariants

**DEC-004 · Model check scope and possible effects independently.**
A named operation usually sees the named documents, applicable controls and required link targets.
Record dependency reads without linting, formatting or recursively crawling their contents.
For `--preflight=repository`, check untouched peers against the check contract.
Assess them together with the actual proposed replacements.
An untouched peer with blocking drift yields exit 1 and zero writes, even when the requested verb could repair it.
A bad configuration or incomplete assessment yields exit 2.
In `--all`, eligible peers become targets.
A named repair can still address a file explicitly allowed outside ordinary discovery.
Include it exactly once in the proposed graph and report that distinction.
An excluded or otherwise protected target cannot become eligible through preflight.

A formatter preserves meaning, literals and Unicode spelling.
A normalizer edits eligible NFC spans and authorized local fragments, preserving other source bytes and layout.
Preserve the [existing residual-finding rules](../consumer-guide.md#composable-repairs).
Format may leave NFC findings and normalization may leave layout drift.
Neither may excuse an unrelated blocking diagnostic.
`--strict` promotes warnings even if presentation hides them.
An accepted preview with changes exits 0.
Only a fresh complete `check` establishes repository acceptance.

Use the actual GFM anchor model, duplicate suffix cascades, fragment encoding and protected HTML rules.
Without `--update-links` a changed anchor gives `ANCHOR_CHANGE_REQUIRES_UPDATE_LINKS` and exit 1.
Under [Q2](#file-eligibility-and-incoming-links), `--update-links` authorizes the search without repository preflight.
Skip the reverse search when no anchor changes.
Search every `.md` and opted-in document under the selected root, including ordinary exclusions.
Union those paths with all admitted named and virtual members, including files outside discovery.
Count each verified identity once and substitute virtual bytes for the corresponding physical source.
Stay outside hard operational boundaries.
Recheck membership and observations.
No external URL lookup is allowed.
Report external backlinks as unverified.

An incoming edit needed outside the write set gives `OUT_OF_SCOPE_REFERENCE`.
Refuse protected HTML edits, ambiguous references, unsafe structural changes, disabled NFC and unrepresentable edits.
Never widen the batch to repair a dependent file.
A policy-aware buffer substitutes its supplied bytes in that graph and can change only itself.

### Streams and raw Markdown

**DEC-005 · Make stdin explicit.**
A named stream uses project policy unless `--raw` is present.
An unnamed stream is raw by default.
Only a policy-aware stream takes `--root`, `--config` or `--execution-profile`.
For stdin reject filesystem names, a terminator, `--all`, `--preflight`, `--write` and `--dry-run`.
Reject a virtual path, `--raw` or `--contract` without `--stdin`.
Reject terminal input and validate syntax, applicable policy, path and resource controls before consuming a pipe.

- Raw mode uses package GFM defaults, even with a filename.
  It performs no project policy, Git, profile, directory or link-target reads.
  Verify same-document fragments using the supplied source.
  Mark filesystem-dependent checks as unassessed in coverage and human output.
  A raw verdict concerns intrinsic checks only.
  Refuse `--update-links` in raw mode and refuse anchor-changing raw normalization with guidance to supply a policy-aware path.
- `--contract JSON` requires explicit `--raw`.
  Define a closed Markdown source contract with optional canonical `path` and optional `format` whose only value is `gfm`.
  Use the package defaults for omitted values.
  A supplied path must agree with the canonical virtual name when both exist.
  Reject JSON framing types, project configuration, links to external policy, unknown members and contradictory paths.
  Use the same path and dialect validators as virtual admission.
- Policy-aware streams use the same explicit read and repair distinctions as named files.
  Check a virtual input under an ordinary exclusion and report the exclusion alongside its actual verdict.
  Refuse a virtual repair of that path with exit 2 before consuming stdin.
  Resolve relative links with supplied bytes taking precedence, including for self-references.
  It may read necessary dependencies.
  The supplied physical name must never be opened for its document bytes or replaced.
  A successful transformation produces only validated UTF-8 bytes after cleanup, with explanatory output on stderr.
  No BOM, newline, JSON wrapper or status prefix may be added by transport.
  Refuse malformed UTF-8 and record consumption through EOF.
  Never redirect output onto the input file.
- Stream checks support `--ndjson`.
  Stream transforms reject it.
  For both bytes and a structured logical report in one call, use the existing `processLogicalDocument` SDK operation.
  There is no second public CLI envelope.
  The worker's private bounded JSON/base64 framing still has its own cost and input validation.

### Machine output and exit contract

**DEC-006 · One public machine protocol.**
Human operations use stderr and keep stdout empty.
Discovery uses stdout.
`--quiet` suppresses routine success and progress only.
`--diagnostic-display-level info|warning|error` changes presentation, never the verdict.
Both conflict with `--ndjson`.
Preserve strict blocker counts, actionable failures, omitted scope, residual findings and partial writes.
Escape untrusted names and messages.
Keep raw policy, supplied content and invalid control values out of error text.

Use `--ndjson` for a versioned sequence of UTF-8 records on stdout.
Use the [reference event contract](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/schemas/event.schema.json) for common meanings and the [command outcome rules](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/src/command-result.js) for completion.
Publish a closed Markdown event schema at version 1 with a package schema export and supported validator.
JSON Quality event schema 7 and Markdown Quality result schema 7 describe different data.
Keep Markdown result schema 7 for its existing SDK and internal consumers.
Do not put a whole legacy result on each line or claim JSON Quality schema conformance.

| Operation                                   | Decisive record                         | Meaning                                                                 |
| ------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------- |
| Raw check                                   | `terminal`                              | Intrinsic input contract only                                           |
| Named check or policy-aware stdin check     | `selection-terminal`                    | Actual selection with dependencies                                      |
| Complete Git check or trusted qualification | `execution-terminal`                    | Whole declared check within its recorded trust scope                    |
| Format preview                              | `format-preview-terminal`               | Candidate preflight and remaining findings                              |
| Normalization preview                       | `normalization-preview-terminal`        | Candidate, NFC edits, anchor changes and backlink coverage              |
| Physical write                              | `write-terminal` or `write-failure`     | Confirmed effects and any uncertain destination                         |
| Inspection                                  | `inspection-terminal`                   | Markdown-specific selection or profile facts, no quality claim          |
| Operational failure                         | `failure` or applicable `write-failure` | Stage, stable code, last confirmed progress and usable recovery details |

Require one request identity, generated when omitted or supplied by `--request-id ID`.
Recover a supplied ID for early failure only from a single unambiguous valid option token.
Bind opening and decisive records to operation, `operationScope.kind`, policy origin and `completeRepositoryCheck`.
Use `repository`, `selected-files`, `stdin` and the Markdown-specific `immutable-git-markdown`, with `selectionBasis` of `named` or `all` on filesystem transforms.
Report the relevant engine, runtime, configuration and profile identities, effective limits and source observations.
Do not expose private absolute paths or document content as incidental telemetry.

Emit typed source, omission, dependency, diagnostic, candidate, change, preflight and write records as applicable.
Include canonical paths, original and proposed byte lengths and SHA-256 identities.
Report changed flags, counts and remaining findings.
Match JSON's decimal-string counts, including zero, and distinguish unknown counts.
For bulk repairs bind checked inputs and eligible originals separately.
Use the reference's UTF-8 path order and digest framing.
For NFC bind ordered changes to the original document, source spans and replacement identity.
Do not fabricate JSON pointers.
Report selected, assessed, omitted, skipped, changed, written and pending sets without double counting.
A repository check inside a transform is subordinate.
It cannot conclude the command.

The recipient must check sequence, subject, counters and exit as well as each record schema.
Reject a missing or duplicate final, an early success, swapped request, mismatched digest or invented write.
Reject inconsistent counts, invalid UTF-8, trailing records, a partial line, missing EOF or failed delivery.
Use ordered output with backpressure.
Hold decisive success through analysis shutdown and cleanup.
If the sink fails, return 2 even if a prefix or the final line escaped.
Never append a second report to a damaged stream.
Capture the producer status immediately, including `$LASTEXITCODE` in PowerShell.

| Exit | Required meaning                                                                                                                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Delivered discovery, inspection, satisfied check, accepted preview or completed transform. A transform may retain the explicitly allowed findings.                                                                               |
| 1    | Completed unsatisfied check, quality or candidate refusal, including unsafe Markdown edits and failing untouched peers. A refused write has zero confirmed writes.                                                               |
| 2    | Bad grammar, missing or protected input, configuration or authority failure, incomplete assessment, resource exhaustion, stale observation, cancellation, replacement, cleanup or delivery failure. May follow confirmed writes. |

Use the reference's distinction between a completed quality refusal and an incomplete operation.
A diagnostic severity, an early event or a successful downstream process cannot decide the exit.
A raw transform refused before delivery produces no source bytes.
Discard partial stdout on failure.

### Resource controls

**DEC-007 · Share the control grammar and preserve the resource being measured.**
Follow [JSON Quality resource controls](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/docs/resource-limits.md#api-cli-and-environment).
Derive scalar flags from the supported Markdown control inventory.
Use the same names for the same measurements, and retain separate names where population, unit or enforcement differs.

| Invocation surface                                                         | Markdown responsibility                                                                                                                                                                             |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--capacity-limits` or `--no-capacity-limits`                              | Inputs, paths, policy, document and inventory admission, diagnostic and delivery volumes.                                                                                                           |
| `--runtime-controls` or `--no-runtime-controls`                            | Time, cancellation, termination and applicable process or worker resources.                                                                                                                         |
| Positive decimal `N` or literal `null` on a scalar flag                    | Positive safe integer or explicit removal of that ceiling. Zero, signs, exponents, unsafe values and other sentinels fail.                                                                          |
| `--transform-controls JSON`                                                | Transform-only typed controls for `maximumSourceBytes`, `maximumOutputBytes`, `maximumNormalizationChanges` and `maximumWritePaths`. Enforce at source, candidate, NFC change and target admission. |
| `MARKDOWN_QUALITY_CAPACITY_LIMITS` and `MARKDOWN_QUALITY_RUNTIME_CONTROLS` | Optional process inputs accepting a JSON boolean or typed override object. Flags take precedence.                                                                                                   |
| `MARKDOWN_QUALITY_TRANSFORM_CONTROLS`                                      | A typed object overridden as a whole by the flag. Checks ignore the ambient transform value and reject the explicit option.                                                                         |

Map `--max-source-bytes`, `--max-total-source-bytes`, `--max-policy-bytes` and `--max-diagnostics` to the corresponding document, total document, configuration and total diagnostic limits.
Use `--max-tool-output-bytes` in place of `--max-output-bytes` for the complete delivery allowance and `--max-check-time-ms` for the aggregate operation deadline.
Keep `--max-request-bytes`, `--max-git-output-bytes` and `--max-git-time-ms` tied to their actual transports.
Keep Markdown-only `--max-profile-bytes`, dependency, worker and cleanup controls when their populations differ.
Do not equate V8 old space in MiB to managed bytes, or cleanup to termination grace.
Do not import JSONL record counts, native scratch, pointer limits or unsupported parser controls.
Reject unsupported fields.
Maintain a tested mapping from every supported flag to its actual enforcement and reported origin.

Preserve applicable package defaults, then configuration, then execution profile, then invocation.
Validate each supplied layer even when overridden, except for a replaced transform object.
An explicit positive group restores enabled defaults over a disabled ambient group.
A scalar supplied with a disabled group reinstates just that ceiling.
Resolve the two groups independently.
Keep invocation values fixed through bootstrap, worker transport, analysis, writer, failure delivery and cleanup.
Reuse the existing package limits as defaults for equivalent measures.
Only apply the reference's new correlation and transform defaults to matching units and populations.
Check them against the largest admitted Markdown fixtures and the existing documented overrides before adoption.
If they exclude supported work, resolve the affected resource choice before freezing it.
No hidden cap may replace an explicit unlimited selection.

Count actual serialized request and result framing and aggregate output across events.
Even early rejection requires bounded failure delivery under independently valid controls.
A single malformed field cannot erase another valid ceiling.
Separate the failed operation's deadline from the remaining cleanup and failure reporting work.
Do not relax trusted ceilings using untrusted input.
Only command-local or child-process environment values are in scope.

### Immutable Git qualification

**DEC-008 · Align the second executable without weakening its proof.**
`markdown-quality-qualify-git` shares discovery, `--request-id`, applicable capacity and runtime controls, and the four identity options `--trusted-root`, `--candidate-root`, `--trusted-commit-id` and `--candidate-commit-id`.
Provide their `MARKDOWN_QUALITY_` environment equivalents in uppercase with underscores.
Flags win.
With no operational inputs show help.
With any identity input require the complete invocation.
Reject operands, a terminator, selectors, transform options and `--ndjson`.
Syntax errors use stderr.
Admitted operations always emit NDJSON.

Retain the additional bindings enforced by [qualification](../../src/qualification.js).
These identify the producer, archive, workflow, profile, executables and private output.
The four common identities alone cannot satisfy that stronger contract.
Retain `--producer-commit-id`, `--core-archive-sha256`, `--workflow-commit-id`, `--profile`, `--git-executable-path`, `--python-executable-path` and `--output-root` with their actual validation and trusted defaults.
Preserve disjoint roots, immutable trees, observed samples, complete receipts and exact verified producer identity.
Do not run candidate code or accept an ordinary CLI check in place of trusted qualification.
A completed failing quality assessment is exit 1.
An absent, inconsistent or incomplete observation is exit 2.

## Why this design

### Risk and outcome

**MOT-001 · Observed.**
With filesystem writes disabled, the planning probes called the two local argument parsers on equivalent arguments.
[Markdown admission](../../src/cli-admission.js) accepted `format --write` with no file list, accepted `check --` with an empty list and refused `check a.md`.
[Current selection](../../src/documents.js) walks the root for an absent list.
[CLI tests](../../test/cli.test.js) deliberately expect success for explicit emptiness.
The tagged JSON parser rejected the first two invocations and selected the third.
This is strong evidence of the difference in admission.
The probes did not run either writer.
A second read-only probe compared the installed and tagged JSON parsers across 60 filename and command combinations.
They agreed on all named filesystem and stdin cases, including refusals for `LICENSE`, `file.txt` and `file.JSON`.
The Markdown classifier admitted `LICENSE` under a literal opt-in and rejected it under `**/*` alone.
The existing CLI still needs to enforce that test on named repairs.

**OUT-001 · Proposed.**
The maintainer should be able to give authors, editors and CI one recipe for the same intent.
During candidate qualification and the first authorized public readback, require zero unapproved replacements.
Every shared case must agree on route, permitted effects, stream, decisive outcome and exit.
Measure via independent fixtures, disk readback and process transcripts.
Changing defaults can inconvenience existing scripts and working-directory habits.
The maintainer has accepted that migration cost.
With the current interface, an omitted list can broaden a repair and an empty check can appear successful.
A failing unrelated peer, absent Git, different policy or editor identity can change the outcome.
Separate these conditions in the fixtures before attributing a difference to syntax.

The following routing assessment applies to the proposed product change.
The plan itself is the only requested workspace edit.

| Routing decision           | Basis and consequence                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Risk class                 | Proposed R2 under [risk routes](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ca26d2918b3c0f1fd949043f731da4206be160f0/method/risk-routes.md). Public breaking contract, multi-file writes, input authority, bounded execution and machine decisions. No high-assurance deployment obligation was identified. |
| Decision owner             | Markdown Quality maintainer for scope, accepted requirements, residual risk and release. An implementation lead integrates both binaries and all current repository readers.                                                                                                                                                            |
| Reasoning                  | Omitted lists and malformed wrappers are plausible. Successful exits can hide a selection error. Incomplete writes may only become visible on disk.                                                                                                                                                                                     |
| Potential blast radius     | A whole working tree, an editor buffer, a misclassified CI check or an invalid release receipt. No change to unrelated repositories.                                                                                                                                                                                                    |
| Reversibility              | An unreleased code change can be withdrawn. A rename, lost editor buffer or published package cannot be undone by changing a flag.                                                                                                                                                                                                      |
| Principal unknowns         | Scope propagation through the worker, preflight over a mixed graph, evidence timing and real package identity. The slice probes discriminate these.                                                                                                                                                                                     |
| Required artifacts         | Prior accepted exact requirements and decision revision, cumulative diff, independent expected cases, command and disk observations, review dispositions and release evidence tied to the tested archive. Use the existing task record.                                                                                                 |
| Required specialist lenses | Filesystem and policy authority, untrusted input, output protocol, resource lifetime and Windows delivery. SEC-01 applies to the changed parsing and write boundaries.                                                                                                                                                                  |
| Required verification      | Focused failure and success, affected regression, independent verification of the deployed interface, full source and installed obligations, and the applicable hosted release lanes.                                                                                                                                                   |
| Required human approvals   | The maintainer must accept the exact R2 baseline before implementation. Execution, any persistent environment edit, merge and publication retain their separate authority.                                                                                                                                                              |
| Maximum sensible autonomy  | Now, draft and verify the plan. During authorized implementation choose private organization and repair failures within the accepted outcome. No permission to relax protection, change release coordinates or publish.                                                                                                                 |
| Next lifecycle step        | Record accepted bytes and actual base, then apply the [implementation procedure](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ca26d2918b3c0f1fd949043f731da4206be160f0/skills/hadden-industries-implement-software-change/SKILL.md) when authorized.                                                         |

### Reuse and ownership

**DEC-009 · Keep each rule at its supported owner.**
The planning review examined existing tokenization, scope, verification, serialization and recovery mechanisms.
The controlling deployment constraint is one built-in-only first-party package from the [5.0.0 manifest](../../package.json).
JSON Quality is a separately released development reference.
Its private parser assumes JSON suffixes, native sessions, records and controls.
Its public exports do not provide a generic Markdown command interpreter.

| Need                   | Evidence and technical selection                                                                                                                                                                                                                                                                                                                    | Remaining local decision and counterexample                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tokenization           | Reuse [Node parseArgs](https://nodejs.org/api/util.html#utilparseargsconfig) with typed tokens on the [supported runtimes](../../assets/node-support.json). [Commander](https://github.com/tj/commander.js) 15.1.0 supports command and option parsing but introduces a runtime package and still leaves scope and failure recovery to this caller. | Admit negative options only for the two groups. A consumed string or a literal after `--` must never switch output or enable writes.                                              |
| Records and validation | Use built-in JSON, [NDJSON framing](https://github.com/ndjson/ndjson-spec#3-functional-specification), the existing [fixed-schema validator](../../src/schema-validation.js) and its [vocabulary](../../src/schema-definition.js). Keep the existing development [Ajv](https://ajv.js.org/json-schema.html) 8.20.0 check independent.               | Use closed draft-07 schemas with local references and supported keywords. Validate order, identities and effects separately. Two individually valid finals must fail as a stream. |
| Input and delivery     | Reuse strict decoding, [Node streams](https://nodejs.org/api/stream.html), [owned delivery](../../src/cli-streams.js) and its Windows output worker.                                                                                                                                                                                                | Bind EOF, cancellation, progress and terminal delivery to one operation. A successful child exit after a truncated report is insufficient.                                        |
| Files and Git          | Reuse [root and file validation](../../src/consumer-root.js), [host Git](../../src/host-git.js), [selection](../../src/documents.js) and [guarded replacement](../../src/replacement.js). Compare [reference authority](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/src/selected-authority.js).                                   | Supply selected membership and authority freshness without a full scan. An inaccessible ancestor marker cannot mean an ordinary standalone directory.                             |
| Markdown               | Reuse [configuration](../../src/configuration.js), [operation](../../src/operation.js), [link graph](../../src/link-graph.js), [NFC preparation](../../src/normalize-batch.js) and [validation](../../src/result-validation.js).                                                                                                                    | Separate target, assessed peer and dependency roles in one proposed graph. A check of the old bytes followed by a selected write misses a newly broken inbound link.              |

The [Node release record](https://nodejs.org/en/about/previous-releases) showed 26.15.1 as latest LTS and the local interpreter reported that version.
The checkout reference is 26.15.0.
Keep the repository pins and floor distinct from a local probe.
The npm latest records for [Commander](https://registry.npmjs.org/commander/latest) and [Ajv](https://registry.npmjs.org/ajv/latest) showed 15.1.0 and 8.21.0 respectively.
The former is unselected and the latter is a newer release than the existing test dependency.
Neither is a proposed adoption.
The [Node licence](https://github.com/nodejs/node/blob/main/LICENSE), the package's [AGPL-3.0-only terms](../../LICENSE) and [existing notices](../../THIRD-PARTY-NOTICES.md) govern the existing deployment.
Call installed built-ins and existing project code.
Copy no third-party or sibling implementation and redistribute no new runtime, generated parser or fixture corpus.

Research supports reuse for these operations.
Integration remains unproved.
No new third-party licence approval is claimed.
Reopen [software selection](https://github.com/Hadden-Industries/software-engineering-workflow/blob/ca26d2918b3c0f1fd949043f731da4206be160f0/method/software-selection.md) before introducing a new supplier, a validator outside the supported dialect, copied source or a new operation.
Resolve actual terms, notices and approval before any such adoption.

### How the decision reaches the effect

These are predicted edit locations, not prescribed private helper names.
Keep a single local authority for each shared decision.
Conform independently to the pinned JSON behavior through a development-only case matrix.
Do not require the sibling checkout, a registry lookup or an additional service at runtime.
When the reference changes, review the matrix against that revision deliberately.
Do not move 5.0.0's target with an unpinned development dependency.

1. **Admission.** [The CLI](../../src/cli.js) currently looks for `--json` in raw arguments and invokes [resource admission](../../src/cli-admission.js) separately.
   Derive help, effects, failure mode and resource recovery from one tokenization.
   Share one declaration of applicable options between the binaries.
   Keep the difference between an omitted list and an empty one until the operation is admitted.
2. **Execution.** [The bounded runner](../../src/execution.js) and [worker](../../src/execution-worker.js) currently forbid physical writes.
   Keep the public request and SDK key checks closed.
   Pass the admitted private scope and controls along this path for checks, previews and supplied inputs.
   Keep physical writes with the operation owner.
   Do not expose a caller-supplied switch that bypasses policy.
   Avoid constructing a fake root or a dummy file for raw input.
3. **Assessment.**
   Represent the target set, assessed inventory and observed dependencies separately.
   Today `selectDocuments` rejects combining an explicit selection with reconciliation.
   `analyzeOperation` uses the selected files for both analysis and candidate production.
   Compose the two sets before processing.
   Bind original observations once and use candidate bytes for targets and observed bytes for untouched peers.
   Resolve cross-document links against this complete view before authorizing the batch.
   A second implementation may use multiple passes if it proves the same coherent observations and bounds.
4. **Effects.**
   Finish analysis and stop workers.
   Settle protection, diagnostics, membership and freshness before reporting preflight.
   Immediately before each replacement, revalidate the destination, parent, temporary identity and authority.
   Recheck the relevant observations at that boundary.
   Advance observations of confirmed members to their acknowledged candidates.
   Never treat the writer's own earlier change as outside interference.
   Retain the existing cooperative-filesystem assumption.
   There is no transaction across files.
5. **Evidence.**
   The current writer returns settled paths after processing and the worker emits one private result.
   Extend internal observations where necessary to report progress and an uncertain path accurately.
   Use [result construction](../../src/result-construction.js) and the existing validator for their supported results.
   Keep additional command facts in the versioned CLI contract.
   Do not forge a schema-7 result for a scope it cannot represent.
   If a private transport cannot carry required facts, change its producer and reader together.
   A necessary public SDK schema change requires reconsideration of that scope.
6. **Delivery.**
   Reuse the owned sink and its failure channel.
   Stream records or bounded groups through a single supervised delivery lifetime per channel.
   Avoid a new child process per record.
   Acknowledgement of each group must precede reliance on it.
   A failure before commit stops effects.
   Failure after commit preserves the confirmed prefix, pending paths and any genuinely uncertain destination.

### Work and resource model

Count selected files and bytes, discovered entries, distinct link targets and incoming references separately.
Track edits, emitted bytes and confirmed replacements independently.
Cold policy, engine digest and worker setup occur once per invocation or owned worker.
Count them again across repeated editor requests.
Named ordinary work must avoid a repository walk, full Git inventory and unrelated document opens.
Literal Git queries can be batched.
A Git implementation may still inspect its own index.
Do not claim constant elapsed time.

A complete check or repository preflight pays for discovery and peer analysis.
An authorized reverse search pays for the actual reference population.
Current normalization eagerly builds that inventory whenever the switch is set.
Defer it until the first proven anchor change.
Reuse one index per invocation and revalidate the relevant observations before effects.
A new file or changed policy invalidates the dependent decision.
Avoid one walk per changed heading and one read per repeated reference.
Preserve separate freshness checks even if they repeat work.
Measure repeated validation cost across replacements before optimizing it.

The existing [execution defaults](../../src/execution-defaults.js) and [analyzer limits](../../src/analyzer-limits.js) cover different costs.
Count retained originals, decoded text, candidates, graph, worker frames and pending writes.
Include diagnostic serialization and undelivered output.
An event stream alone does not bound analysis memory.
Use actual opens, bytes, subprocess counts, peak retained state and completed records as observations.
Require the intended work and exact outputs under finite, raised and disabled controls.
No new latency or memory claim follows from these checks.

## Delivery slices

### Acceptance and quality scenarios

All rows serve OUT-001.
These are proposed hard acceptance conditions for this release.
The maintainer owns the thresholds.
The implementation lead supplies observed evidence and an independent verifier challenges it.
The last column names the observation to retain in the existing task and to use for installed or production diagnosis.
No new telemetry service is required.

| Trace                                           | Stimulus and risk                                                                                                                         | Required response and distinguishing observation                                                                                                                                                                                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| REQ-001 · AC-001 · QA-001 · DEC-001             | A wrapper loses its file list or supplies a repeated option. A wrong default could rewrite the tree.                                      | In a real child process, missing or mixed repair scope exits 2 with zero policy loads, stdin reads and replacements. A valid named write succeeds and preserves peer bytes. Capture argv boundaries, exit and independent readback.                                |
| REQ-002 · AC-002 · QA-002 · DEC-002             | A user runs from a nested directory, a Git-free folder or a damaged checkout. Scope can be misrepresented.                                | Named standalone work succeeds without Git. Full scope requires the verified root. Failed or ambiguous Git observations yield 2. Capture root, policy origin and actual Git queries.                                                                               |
| REQ-003 · AC-003 · QA-003 · DEC-003             | A named batch mixes a good file and an excluded, aliased or undeclared file. It could silently omit a requested repair.                   | Only `.md` or specifically opted-in targets qualify. Any ineligible named peer causes 2 and zero writes. An explicit check can assess an ordinary exclusion. Verify eligibility, omissions and disk bytes on both platforms.                                       |
| REQ-004 · AC-004 · QA-004 · DEC-004             | A heading changes, a peer drifts or an incoming reference requires an unauthorized edit.                                                  | `--update-links` allows a bounded search only for changed anchors. A blocking assessed peer or outside edit gives 1 and zero writes. A successful authorized graph resolves every affected local fragment. Observe anchor, dependency, peer and target identities. |
| REQ-005 · AC-005 · QA-005 · DEC-005             | An editor supplies different bytes from the file or a pipe splits a UTF-8 character. Wrong input or diagnostics could corrupt the buffer. | Correct bytes after EOF and cleanup, zero checkout writes and no raw project reads. Bad framing or delivery gives 2. Capture both streams, input identity, bytes and exit.                                                                                         |
| REQ-006 · AC-006 · QA-006 · DEC-006             | A consumer sees an incomplete, contradictory or prematurely successful record sequence.                                                   | Reject every inconsistent sequence. Only a matching complete stream and producer status count. Check request, terminal, scope, effects and recipient acceptance independently.                                                                                     |
| REQ-007 · AC-007 · QA-007 · DEC-007             | Many findings, blocked output or a tight budget could overrun limits or discard legitimate work.                                          | At the exact limit finish useful work. One unit beyond it refuse the affected operation. Raised or disabled limits restore the valid case. Record origin, stage, cumulative bytes, child shutdown and outcome.                                                     |
| REQ-008 · AC-008 · QA-008 · DEC-008             | An incomplete identity or substituted candidate attempts to establish trusted acceptance.                                                 | No candidate execution or acceptance on mismatched inputs. Accept only the complete observed window with the correct engine, producer, profile and commit identities. Verify actual receipts and exit.                                                             |
| REQ-009 · AC-009 · QA-009 · DEC-004 and DEC-006 | A later preimage changes or output stops after the first rename. Retry could overwrite intervening work.                                  | Exit 2, no further unauthorized effects, confirmed prefix preserved and uncertainty explicit when observable. Compare the receipt to independent bytes, modes, temporary files and worker termination.                                                             |
| REQ-010 · AC-010 · QA-010 · DEC-009             | A package consumer, oracle or release reader still expects the removed contract.                                                          | Both installed layouts invoke the intended binaries. No supported 5.0.0 path selects old syntax. Confirm exported schemas, actual recipients, archive membership, engine identity and drift checks.                                                                |

### Slice order and proof

Each slice runs through an observable caller and includes its negative case, relevant help and maintained tests.
Observe the intended failure first, correct the responsible rule, observe success and refactor under those checks.
Keep test expectations independent of the product parser and writer.
Locations below are existing unless identified as proposals.
Private decomposition may change.
The slices integrate into one breaking release.
Never publish an intermediate combination of old and new grammars.

#### SLICE-001 · One file really means one file

**Trace** REQ-001, REQ-002, REQ-009 and QA-001.
Create a temporary Git repository with `a.md` containing `_text_` followed by LF.
Give a second file independently repairable drift.
Use the maintained `*text*` plus LF expectation in the [installed corpus](../../scripts/qualify-minimal-consumer.js).
Use the real process in human mode.
Capture both streams and compare both files after each invocation on restored fixtures.

- `format --write`, `format --write --`, a repeated mode and `format --write --all a.md` each exit 2 before even a deliberately invalid root policy can take precedence.
- `format --dry-run a.md` proposes the expected bytes and leaves both originals.
  `format --write a.md` changes only the first.
  `format --write --all` changes both.
  Replace the peer with a failing document and prove the named path still succeeds.
- Accept `check a.md` and `check -- a.md` equally.
  Test a literal `--write` after the delimiter, options before the verb, empty delimiters and malformed options.
  Test help and version with a blocked stdin pipe that must remain unread.
  A boolean value or an option consumed as data cannot create an effect.

Change admission, routing and the immediate self-check callers together.
Update [package scripts](../../package.json) and [source verification](../../scripts/verify.js) to use explicit `--all` for bulk writes and the complete check grammar.
An approver may choose a table-driven or direct typed decision.
A wrapper that silently inserts `--all` for missing user operands fails AC-001.
Use V1 and repeat through V5.
On failure withhold the integrated CLI.
Do not restore the implicit route for one caller.

#### SLICE-002 · Carry file and root permissions through execution

**Trace** REQ-002, REQ-003 and REQ-007.
Depends on SLICE-001.
Exercise both repair verbs through named preview and write, ordinary checks and inspection.

- Put distinct policies in a parent and a subdirectory.
  A selected check uses the chosen directory.
  A nested full request and a nested write inside the worktree fail.
  With the actual root and a root-relative operand, the intended policy wins.
- Exercise a standalone fixture without Git, a real worktree and malformed metadata.
  Include a conflicted or disappearing tracked path, an ignored file and a nested repository.
  Reject injected Git context and stale identity.
  Confirm no global Git or environment changes.
- Use spaces, brackets, an option-like basename, Windows separators and `./`.
  Try duplicate canonical names, wrong case, escaping components and a directory.
  Use an opted-in `LICENSE`, a bare `LICENSE`, `notes.txt`, `.mdx`, a hard link, an ordinary exclusion and a hard operational boundary.
  Check which files were opened and which were eligible, separately.
- Contrast a named excluded check, a mixed named repair and full discovery.
  The selected read must not turn a protected repair into permission.
  Exercise both the bounded child and the in-process writer.
  Test a permissive override with no root opt-in and a restrictive override with a root opt-in.
  Both repairs must return 2 with zero writes.
  Prove a matching opt-in permits the repair and a broad wildcard alone still refuses it.
  Test lowercase `.md`, uppercase `.MD` with and without opt-in and a named non-MDX check without write eligibility.

Use V1 and V2.
Retain existing SDK cases for explicit empty selections and root discovery.
If required, extend the private transport to carry verified observations.
Reject a forged observation before any dependent operation.
Do not replace an absent observation with a guessed one.

#### SLICE-003 · Validate the proposed repository and limit the writer

**Trace** REQ-003, REQ-004 and REQ-009.
Depends on the ordinary paths in SLICE-002.
Start with a clean target after formatting, a separate drifting peer and a third document linking to the target.

| Fresh fixture                                             | Expected observation                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Named preview and write without repository preflight      | The unrelated peer is unopened. The selected candidate is identical in preview and write.                                  |
| Same target with repository preflight                     | The drifting untouched peer blocks with exit 1 and zero writes. After correcting that peer, only the named target changes. |
| `--all` with both targets repairable                      | Both change. An unsafe third target instead refuses the entire batch.                                                      |
| Empty valid inventory and a separate missing tracked file | The first reports zero accurately. The second exits 2. Neither implies an empty explicit list was accepted.                |

Apply the same matrix to normalization and to both spellings of preflight.
Exercise the [existing anchor cascade](../../test/normalize-command.test.js) with decomposed and precomposed headings.
Add an encoded fragment, a definition, an excluded incoming link and protected HTML.
Run `normalize --write --update-links a.md` without repository preflight.
Put an incoming link to the changed heading in an opted-in `LICENSE` and give an unrelated peer layout drift.
Require a reported backlink search, `OUT_OF_SCOPE_REFERENCE`, exit 1 and zero writes.
Add `LICENSE` to the named selection and repeat.
Both edits succeed without linting or changing the drifting peer.
Repeat in a standalone root and compare the preview with actual effects.
Remove the `LICENSE` opt-in and prove that naming both files now fails eligibility with exit 2 before any write.
With the opt-in restored and no anchor change, require zero reverse traversals even with `--update-links`.
Contrast a separate repository preflight where the same unrelated peer blocks the operation.
Preserve code and literal bytes and verify convergence in either repair order.
A clean check on the old tree followed by writing the candidate fails this test when the candidate breaks a fragment.

Change policy, membership, dependency content or a destination at the actual freshness boundary.
Interrupt between two replacements and exercise a cleanup failure.
Inspect the destination after each failure.
Use V2 and V3.
A progressive writer may stop after a confirmed prefix.
Never retry or roll the batch back automatically.

#### SLICE-004 · Filter one editor buffer without changing the checkout

**Trace** REQ-005, REQ-003 and REQ-004.
Depends on root and file decisions in SLICE-002.
Raw streams never authorize a backlink search.
Integrate virtual anchor handling with SLICE-003.

Run `check`, `format` and `normalize` on a pipe with no filename, an explicit raw identity and a policy-aware virtual name.
Use invalid project policy to prove raw isolation.
Test an ordinarily excluded virtual path with a failing buffer and a compliant disk file.
Its check returns 1 for the supplied bytes and its repair returns 2 with the pipe still unread.
Exercise a virtual `LICENSE` repair with and without root opt-in.
A policy-aware buffer with `--update-links` can repair a self-link after searching for incoming references.
An edit required in another file refuses the operation with no source output.
Use an absent path and different physical bytes to prove that supplied bytes take precedence.
Test split multibyte input, an empty stream, invalid UTF-8, TTY input and a pipe that never reaches EOF.
Verify raw coverage, exact byte output, refusal without leaked bytes and unchanged disk content.
Demonstrate that a raw contract with a conflicting or escaping path fails before consumption.

Replace the CLI envelope at the [formatter oracle](../../scripts/formatter-oracle/consumer-observation.mjs) with an independent byte observation and maintain the structured SDK observation.
Keep the same input, virtual identity, policy and expected output in both.
An SDK-only comparison cannot prove the public filter.
Use V1 and V3.
Leave a failed editor buffer untouched and retain the actionable diagnostic.

#### SLICE-005 · Deliver trustworthy events under real limits

**Trace** REQ-006, REQ-007 and REQ-009.
Begin with a named check after SLICE-001 and one real independent recipient.
All operation variants depend on SLICE-002 through SLICE-004.
Define the closed event and raw-contract schemas, package exports and sequence checks with that first reader.
Replace the whole-result CLI path at the cutover.
Do not add an old-output mode to keep a test green.

- Reconcile `--ndjson` through the [installed consumer](../../scripts/qualify-minimal-consumer.js), including original bytes, candidate identity, residuals, request, final and exit.
  Mutate one fact at a time in the recipient's fixture stream.
  Require rejection even if each isolated line is schema-valid.
- Check every exit family, inspection, diagnostic suppression versus strictness and malformed controls.
  Exercise late cancellation, duplicate identities and a valid request ID adjacent to an invalid option.
  Test blocked and broken pipes before and after a confirmed write on Windows and Linux.
- Exercise exact-limit, over-limit, overridden and unlimited cases.
  Cover bootstrap, request, analysis, dependency, output and cleanup.
  A disabled group with a single finite scalar must still enforce that scalar.
  Use a large legitimate report and many tiny records to expose per-event child creation or reset byte counts.
- Verify that an unrelated consumer can compile the exported schemas using the existing package test tools.
  Check both the structurally valid but wrong stream and a valid stream with an incorrect process status.

Use V1, V3 and V5.
When only the parent knows the final state, report interruption as incomplete.
Preserve the best available receipt.
If the proposed event flow cannot bind visible effects to the recipient, hold integration and revise that path.

#### SLICE-006 · Qualify immutable inputs with the aligned executable

**Trace** REQ-008, REQ-006 and REQ-007.
Depends on shared admission and delivery.
Test both installed discovery forms before operational imports.
Use immutable trusted and candidate fixtures.
Supply flags, process-local identity inputs, conflicting values and missing fields.
The selected flag must win.
Test an invalid profile, mismatched archive, modified candidate and incorrect workflow identity.
Exercise an overlapping output root, cancelled observer, missing receipt and broken final sink.

Trace [the executable](../../src/qualify-git-cli.js) through [staging](../../src/candidate-staging.js), [the qualification runner](../../src/qualification-runner.js), [the observer](../../assets/qualification/observe.py) and the existing receipt reader.
Keep the private observer protocol distinct from external events.
Use V4.
The result must agree with the verified window and child status.
Failure leaves no accepted qualification and preserves required diagnostic evidence.

#### SLICE-007 · Prove the package and retire old assumptions

**Trace** REQ-010 and every prior acceptance criterion.
Integrate all previous slices.
Use the [consumer map](#consumers-and-retirement) and V5 through V7.
Rebuild the core, install that exact archive into both supported layouts and exercise every shared command family.
Verify the actual executable paths, inherited shell arguments, output readers, schemas, identities and disk state.
Repeat the nonstandard filename and changed-anchor cases through the installed binaries.
Prove that a permitted backlink search alone never grants another write target.
Run a final search for obsolete spellings across shipped help, scripts, fixtures, active workflows and generated guides.
Classify each remaining use as a rejection case, independent SDK or private protocol, or historical evidence.
Any accepted legacy CLI route blocks delivery.

Independent fixture, documentation and recipient work can proceed in parallel once its meaning is settled.
One integration owner coordinates shared admission, operation, schema, delivery and release edits.
Avoid parallel changes to a shared decision with different assumptions.
Each slice must migrate its affected live readers or coordinate an indivisible cutover with them.
Intermediate work remains private until every applicable reader and release check passes.

## Consumers and retirement

The table identifies the closest live readers found in the initial inspection.
Recheck actual callers and fixtures against the cumulative diff.
A path prediction is not a reason to edit an unaffected module.

| Contract owner and receivers                                                                                                                                                                                                                                                               | Change in this release                                                                                                                                                                                 | Proof to preserve                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Admission](../../src/cli-admission.js), [human output](../../src/cli-output.js), package scripts and [verification driver](../../scripts/verify.js)                                                                                                                                       | Replace old switches and default scope, update version/help examples, derive command-specific help from the admitted options.                                                                          | Test direct argv, local npm executable resolution, scripts forwarding a delimiter and a missing list. No implicit whole-repository write.                                                  |
| [Result validation](../../src/result-validation.js), [comparison](../../src/report-comparison.js), [SDK](../../src/quality.js) and [central contracts](../centralized-contracts.md#contract-versions)                                                                                      | Preserve SDK result 7, configuration and execution 4, qualification 4 and archived comparison meanings. Keep new event and raw-input schemas independent.                                              | Test installed schema exports, current structural and semantic checks and historic snapshots. Reject a lone event as a complete SDK report.                                                |
| [Minimal consumer](../../scripts/qualify-minimal-consumer.js), [runtime](../../scripts/qualify-runtime.js), [distribution](../../scripts/qualify-distribution-sbom.js), [registry](../../scripts/qualify-public-registry.mjs) and [rehearsal](../../scripts/rehearse-markdown-consumer.py) | Replace single-object parsing and implicit selection. Separate Git fixtures from standalone fixtures. Validate real events, identities, exits and bytes.                                               | Preserve installed path, package, configuration origin, selection and engine checks. Include both qualifying and refusing examples.                                                        |
| [Oracle](../../scripts/formatter-oracle/consumer-observation.mjs), [first-party pairs](../../scripts/qualify-first-party-pairs.py) and [performance pairs](../../scripts/qualify-performance-pairs.py)                                                                                     | Distinguish current CLI stdout from worker telemetry and direct SDK results. Bind any historical invocation to the separately identified old artifact only.                                            | Keep historical observations immutable. Compare equivalent work and output. Record changed measurement boundaries. Never retry a failed v5 call with an old grammar.                       |
| [Package inventory](../../scripts/bundled-dependencies.js), [engine identity](../../src/engine-identity.js), [test impact policy](../../.test-impact.json) and [packaging tests](../../test/packaging.test.js)                                                                             | Keep both binaries, admitted flat `src/*.js` layout, schemas and all shipped source hashes. Update affected-process edges and their fixtures.                                                          | Reject a stale profile, missing schema, wrong binary, stale archive member or a new caller missing from affected selection.                                                                |
| [Version projection](../../scripts/project-package-version.js) and [release templates](../release-templates/README.md.in)                                                                                                                                                                  | Update the templates for README, contributing, consumer, centralized contracts, migration, trust, support and release guidance as applicable. Run `npm run sync:version` and check the rendered files. | Include a compact CLI reference, quoting for PowerShell and POSIX, explicit `--all`, stdin, exit meanings, editor limits, partial-write recovery and the intentional Markdown differences. |

Delete executable compatibility logic for 5.0.0.
Keep independent historical readers where they document or evaluate the artifact that actually produced the bytes.
No stored user data needs a backfill.
Existing downstream scripts and repositories are outside delivery scope.
They receive migration instructions and no runtime fallback.

## Verification map

The following are proposed uses of the [maintained commands](../../CONTRIBUTING.md#changes-and-verification), not results.
Use the checkout's pinned producer and consumer toolchains, repository Python and real platform prerequisites.
Check scripts for indirect persistent environment writes before executing.
Do not install or activate anything as part of this plan.

| ID  | Focus and command                                                                                                                                                                                          | Claim and limit                                                                                                                                                                                                                                                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | `node --test test/cli.test.js test/cli-community.test.js test/diagnostic-display.test.js`                                                                                                                  | Actual child-process admission, discovery, human streams, strictness, grammar, raw and virtual filters. Extend the existing cases.                                                                                                                                   |
| V2  | `node --test test/central-selection.test.js test/path-pattern-admission.test.js test/zero-config.test.js test/local-links.test.js test/normalize-command.test.js test/replacement.test.js`                 | Root policy, exact selection, target eligibility, candidate graph, refusal, preimages and interruption. Include real Git and standalone cases.                                                                                                                       |
| V3  | `node --test test/execution.test.js test/resource-limits.test.js test/resource-overrides.test.js test/remaining-resource-controls.test.js test/schema-validation.test.js test/generated-contracts.test.js` | Bounded transport, resource admission and schema coverage. Add proposed event, sequence and output-failure cases through the real CLI and an independent recipient.                                                                                                  |
| V4  | `node --test test/qualification.test.js test/qualification-evidence.test.js test/shared-qualification-admission.test.js test/candidate.test.js`                                                            | Trusted roots, staging, immutable identities, executable delivery and observer admission. A fake observer alone cannot establish real qualification.                                                                                                                 |
| V5  | `npm run check:version`, `npm run check:architecture` and the installed `qualifyMinimalConsumer` corpus with `selection` set to `cli`                                                                      | Resolve actual archives and a genuine dependency-only installation as in the packaging harness. Add a focused invocation there if needed. No invented npm switch. Verify both bin paths separately and exercise the full corpus before release.                      |
| V6  | `npm run check:affected -- --base 413ee5bb9b4a29398f02decbad6eed2753064272 --list` and the same command without `--list` when that is still the actual base                                                | Inspect cumulative selection and execute it. Replace the ID with the actual starting commit if rebased. [Selection rules](../dependency-graph-and-tests.md) send scripts, schemas, docs, manifest or impact-policy changes to full coverage. A list is no execution. |
| V7  | `npm run check:full` on clean integrated source, then the applicable hosted source and transported-package lanes                                                                                           | Cover source, JSON tooling, installed checks and qualification with real inputs. Respect the separate `check:source` and `check:qualification` ownership in CI. A source-only `npm test` run and `check:focused` cannot stand in for these.                          |

Use the [declared test matrix](../../hisew-verification.json) as an inventory reference.
Its `node:source-tests` runs the source test glob.
It does not prove installation, real observer behavior or publication.
Inspect actual skips and the verified archive and consumer-lock inputs of [the runner](../../scripts/verify.js).
Run the installed corpus on native Windows and Linux with spaces, non-ASCII and case distinctions.
Check short path spellings where available, blocked pipes and signal delivery.
Preserve the [runtime matrix](../../assets/node-support.json) including the supported floor, compatibility pins and reference lanes as defined by its resolver.
Reconcile versions immediately before execution.

**Independent oracles.**
Derive the shared cases from the tagged contract, [flexibility tests](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/tests/cli-flexibility.test.js), [selected effects](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/tests/selected-effects.test.js) and [native rewrite decision](https://github.com/Hadden-Industries/json-quality/blob/v2.0.0/native/core/source_rewrites.hpp).
Use paired scratch repositories with equivalent JSON and Markdown content.
Compare shared outcomes against the pinned 2.0.0 public binaries when their native prerequisites are available.
Compare semantic fields and effects rather than literal messages or unrelated language diagnostics.
Do not make normal Markdown installation depend on that comparison.

Hand-author expected bytes, anchor mappings, paths, permitted reads, terminal order and statuses.
Use independent file reads and a parser for delivered records, including mutation cases that retain valid syntax.
Instrument real process and filesystem boundaries to observe reads and effects.
Inject only difficult external events such as a late file change, sink failure, cancellation or clock advance.
Never substitute a mock formatter, fake successful write or product-generated expectation for the core assertion.

Each test owns an isolated temporary tree, subprocesses, pipes and candidate data from setup through teardown.
Restore fixtures between runs, close handles and reap children before deleting only the verified owned tree.
Retain a minimal private transcript with revision, platform, invocation and input identities.
Record the observed result, status and remaining gaps.
No source documents, secrets or real user projects belong in test evidence.

## Integration, release and recovery

1. **Start from accepted bytes.**
   Preserve the file and link decisions above in the exact requirements revision submitted for acceptance.
   Record the accepted revision, decision reference and starting diff.
   Keep the four handoff conclusions separate.
   Recheck invoked consumers, eligibility, scope and release availability on drift.
   Use only the installed `committing-to-git` skill's `commit create` workflow for authorized commits.
   Verify each signature and preserve the index and worktree if its documented recovery is blocked.
   Do not create a branch or worktree without permission.
2. **Prepare the candidate.**
   Finish the live migrations, project formatting, lint, documentation checks and focused proofs before expensive work.
   Inspect the cumulative diff including untracked inputs.
   Record the exact source, dependencies, runtime matrix, archive, schema and profile identities.
   Rebuild the first-party archive and regenerate the profile bound to its engine digest.
   Require the packed corpus measurements for 5.0.0 under [release coordinates](../../scripts/release-coordinates.js).
   The separate historical paired performance gate does not automatically apply to this backend.
3. **Reopen the freeze deliberately.**
   Preserve [the previous observations](2026-12-19-v5-churn-free-completion-implementation-plan.md#the-final-review-and-the-freeze) as history.
   The 24 and 12 cases and 1,141 held-back documents have already been opened.
   Reuse eligible material as regression evidence only.
   Do not reopen them as blind proof or adjust formatting rules for a CLI change.
   Reassess unchanged evidence against its actual inputs.
   Invalidate exact-source, engine, archive or workflow claims when their subjects change.
4. **Review and verify independently.**
   Apply bounded ordinary review to the integrated diff and the actual reader and effect paths.
   The independent verifier exercises success, scope refusal, interrupted write and broken delivery.
   Use the installed binaries and expectations derived independently of the author.
   The approved host owner records the scoped SEC-01 assessment on the frozen target, including coverage and gaps.
   Preserve the earlier v5 final review requirements where applicable.
   Missing mandatory assurance holds the affected decision.
   Recheck fixes and revisit stale evidence before final acceptance.
5. **Observe release.**
   The maintainer verifies the [CI trust and release controls](../ci-trust.md) against the exact candidate.
   Review test coverage, review disposition, archive readback and separate authority for merge and publication.
   The release owner observes each supported layout and platform, then the authorized anonymous registry readback.
   Check help, selection, raw and virtual output, protected refusals and final records.
   Verify installed hashes and actual effect counts.
   Never substitute a source run for a published artifact observation.
6. **Abort or recover.**
   Stop promotion on a widened write, incorrect success, lost receipt or inconsistent archive.
   Stale assurance or a failed required lane also holds promotion.
   Before publication withdraw the candidate.
   Rebuild or restore a known accepted source and toolchain through the authorized Git procedure.
   After publication stop further promotion and identify exposed versions.
   Arrange a separately authorized corrected release.
   A known-good pinned artifact requires its matching invocation.
   No tag move or package change restores edited documents.

For a partial write, stop automation and preserve original and current observations.
Compare each confirmed and uncertain destination with its original and candidate identities.
Treat a missing receipt as unknown.
Check concurrent edits and untracked files first.
Recover only from independently retained originals with owner authority.
Run a fresh preview and check before retrying.
Rehearse this sequence on disposable tracked and untracked examples, including interruption after the first rename.

**Replanning rule.**
Isolate any parity requirement that weakens trust, expands writes or prevents enforcing supported limits.
A required public SDK break also calls for reconsideration.
Bring the observed counterexample to the maintainer.
If a referenced helper moved, use its current owner and correct the prediction.
A failing test against a valid expected outcome calls for repair and focused rechecking.
Do not use a failing check to redefine success.
Keep independent slices moving within granted authority.
