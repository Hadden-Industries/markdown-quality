# Markdown Quality documentation

Start with [one file](../README.md#check-one-file) or [upgrade an existing project](migration-guide.md).
If you’re choosing a version, check the [release notes and supported platforms](support-and-release.md).

## Check and repair Markdown

1. [Install the package](consumer-guide.md#installation) and [choose which files to check](consumer-guide.md#choose-a-command-and-scope).
2. [Read the diagnostics](consumer-guide.md#read-diagnostics-and-choose-a-repair) to decide what needs attention.
3. [Preview changes](consumer-guide.md#preview-and-apply-changes) before you write.
   Use [formatting](consumer-guide.md#sentence-layout) for layout and [normalization](consumer-guide.md#nfc-policy-and-normalization) for Unicode in prose.
4. Check the result.
   If a write stops partway through, [review which files changed](consumer-guide.md#partial-write-recovery) before retrying.

## Understand a result

- **A file is missing.** [Inspect discovery and exclusions](consumer-guide.md#explain-a-missing-file) and [check your patterns](consumer-guide.md#version-5-glob-patterns).
- **Text stayed on the same line.**
  See [when a break is safe](consumer-guide.md#when-a-break-is-safe) and how Markdown Quality handles [quotation marks](consumer-guide.md#quotations-and-word-endings) and [math](consumer-guide.md#inline-math-and-prices).
- **A link fails.** [Check local paths and fragments](consumer-guide.md#links-fragments-path-case-and-read-dependencies) or [review changed heading anchors](consumer-guide.md#review-anchor-changes).
- **A check reached a limit.** [Inspect the active policy](centralized-contracts.md#inspect-the-active-policy) before [adjusting limits](consumer-guide.md#execution-profiles-and-resource-controls).

## Configure a project

- [Start with a small configuration](consumer-guide.md#sparse-configuration) and [review rule defaults](consumer-guide.md#rule-defaults).
- [Check image descriptions, link text and HTML](consumer-guide.md#static-accessibility-and-html-policy).
- [Choose Node.js and npm versions](node-runtime-compatibility.md#consumer-bounds).

## Integrate with editors and CI

- [Format an editor buffer](consumer-guide.md#editor-buffers-and-virtual-filenames) or [use the Node.js SDK](consumer-guide.md#library-api).
- [Validate CLI events](consumer-guide.md#validate-machine-output) and [read SDK results](consumer-guide.md#result-schema-7-essentials).
- [Match schema versions](centralized-contracts.md#contract-versions) or [compare archived checks](consumer-guide.md#published-report-comparison).
- [Check a pull request with trusted tooling](ci-trust.md#check-a-consumer-pull-request) and [verify the installed results](ci-trust.md#verify-the-installed-results).

## Get help and contribute

[Report a bug or suggest a change](../CONTRIBUTING.md#proposals-and-release-boundaries).
For security concerns, [report privately](../SECURITY.md#report-a-vulnerability).
For an older lockfile, see the [KaTeX advisory](katex-advisory.md).

Maintainers can [set up a source checkout](../CONTRIBUTING.md#development-setup), [choose tests](dependency-graph-and-tests.md#inspect-or-execute-an-affected-set), [run JSON checks](json-quality.md), [measure performance](performance-qualification.md#packed-and-hosted-qualification) or [manage a release](release-operations.md).
