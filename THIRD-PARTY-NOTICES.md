# Third-party notices

Package-owned implementation is AGPL-3.0-only.
The original repository license is retained byte-for-byte.
The narrow list-boundary recheck in `src/prose-diagnostics.js` adapts OwlAPI's approach at `1cdc5a33b9538cce8ced88f21af18138da7a8923`, originally from universal-ontology at `58a306013d3701f59dfe34341e96fac5a011e3ed`.
Copyright 2026 Hadden Industries Ltd; original MIT terms are retained in `LICENSES/MIT-universal-ontology.txt`.
The qualification tests are authored here.

The repository's [Code of Conduct](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/CODE_OF_CONDUCT.md) adapts the [Steam Community BBCode policy](https://github.com/MaksymShostak/steam-community-bbcode/blob/9db3103d71a4b3a608b9609dba10280890d873d7/CODE_OF_CONDUCT.md), derived from OwlAPI and Contributor Covenant 3.0.
That policy text retains CC BY-SA 4.0, its attribution and the indicated changes; it does not change the code's AGPL-3.0-only license.

The table records the source lockfile versions for npm packages and the shipped Snapper version.
Your project's npm lockfile records the versions used by your installation.

| Direct runtime dependency       | Version | Declared license                  |
| ------------------------------- | ------- | --------------------------------- |
| Prettier                        | 3.10.2  | MIT                               |
| mdast-util-from-markdown        | 2.1.0   | MIT                               |
| mdast-util-gfm                  | 3.1.0   | MIT                               |
| mdast-util-frontmatter          | 2.0.1   | MIT, Titus Wormer                 |
| micromark-extension-frontmatter | 2.0.0   | MIT, Titus Wormer                 |
| micromark-extension-gfm         | 3.0.0   | MIT                               |
| parse5                          | 8.1.1   | MIT, Ivan Nikulin                 |
| Snapper WebAssembly formatter   | 0.11.9  | MIT, Copyright 2026 Rohit Goswami |

Installed npm packages retain the upstream notice material present in their registry archives.
parse5 parses raw HTML fragments as static data for the package's finite HTML and anchor checks; its transitive `entities` 9.0.0 dependency retains its BSD-2-Clause notice by Felix Böhm.
parse5 8.1.0 (published 2026-11-01) and `entities` 9.0.0 (published 2026-10-29) were adopted by owner decision without the usual soak period.
The 2026-11-13 dependency refresh adopts parse5 8.1.1, including its upstream untrusted-input security fixes, and Prettier 3.10.1 under their unchanged MIT terms.

Heading anchors use character categories and alphabetic properties from the [Unicode 13 character database](https://www.unicode.org/Public/13.0.0/ucd/).
The generated ranges in `src/heading-characters.js` retain the [Unicode copyright and permission notice](LICENSES/Unicode-3.0.txt).
The development command `node scripts/generate-heading-characters.js --check` verifies the two pinned source digests and reproduces the ranges.
Development tests compare the results with github-slugger 2.0.0 under its ISC licence.
ESLint 10.16.0 and ESLint Markdown 9.0.0 are MIT-licensed development tools.
The [OpenJS Foundation notice](LICENSES/MIT-eslint-markdown.txt) covers the stable rule descriptions retained in the public diagnostic vocabulary.
The development-only conformance fixtures in `test/fixtures/unicode/` are the unchanged Unicode `NormalizationTest.txt` files for Unicode 16.0.0 and 17.0.0, stored gzip-compressed with their original SHA-256 identities.

They are © Unicode, Inc. under the Unicode License V3, retained in `test/fixtures/unicode/LICENSE-Unicode-3.0.txt`, and are not shipped in consumer archives.
Development tests use Ajv 8.20.0 under MIT to check the package's first-party schema validator.
Development analysis uses dependency-cruiser 18.9.0 under MIT, copyright 2016-2026 Sander Verweij.
Its installed `LICENSE` retains the original permission and copyright notice; no analyzer source is vendored or modified.

The exact developer dependency graph and its integrity identities are frozen in the lockfile, and installed transitive components retain their own upstream notices.
The compatible developer refresh also adopts `graceful-fs` 4.2.12 under its upstream BlueOak-1.0.0 terms instead of the earlier ISC declaration; its complete `LICENSE.md` is retained in the installed archive.
The development-only transitive dependency `bare-buffer` 3.7.4 declares Apache-2.0 and is excluded from the consumer shipment.
Acorn 8.19.0 is explicitly declared for the conservative syntax guard; its installed MIT notice credits the contributors listed in its AUTHORS file.

micromark 4.0.3 and micromark-extension-math 3.1.0 are explicitly declared for security regression tests; their installed MIT notices credit Titus Wormer.
The source checkout retains the developer scripts and analyzer dependencies.
The development-only Actions cache-poisoning query copies GitHub CodeQL at commit `a1575b98a8cc19bcfa7bb6cb41be688cb3dae65c` under its original MIT terms, retained in `.github/codeql/actions/LICENSE-MIT.txt`.

Its stock query metadata and body are unchanged except for importing the repository's approval model; the complete stock rule inventory remains mandatory.
This personal development adoption does not claim organizational rights clearance or change the package's AGPL-3.0-only terms.

The directly adopted front-matter extensions retain their original MIT copyright and permission notices in their installed `license` files.
Their terms permit use, modification and distribution subject to retaining those notices; this implementation imports them without vendoring or changing their source.
The lockfile freezes their exact integrity identities.
The producer's scoped dependency override resolves KaTeX 0.19.1, which uses Commander 15.1.0 in the lockfile.

Their installed `LICENSE` files retain the original MIT terms and copyright notices: Khan Academy and other contributors (KaTeX), and TJ Holowaychuk (Commander).
Those terms permit use and redistribution subject to retaining the notices.
The published 4.0.1 package resolved ESLint Markdown and its dependencies through the consumer's npm lockfile.
[KaTeX dependency advisory](https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/katex-advisory.md)

Development tooling and comparison tests resolve `picomatch` to `@ryotsu/picomatch@4.0.7` from npm.
This MIT-licensed fork retains the upstream license and patches CVE-2026-112366.
[Fork source](https://github.com/ryotsu-kankichi/secured-picomatch/tree/ef699ef45d5ad5ad976fb30d2939b4c814b7ca01) · [Picomatch advisory](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)

## Snapper in the core package

The core includes the bound Snapper WebAssembly module and its generated JavaScript glue.
It includes a backport of [the upstream Markdown inline-emphasis fix](https://github.com/TurtleTech-ehf/snapper/pull/531) to Snapper 0.11.9.
[Snapper's original license](assets/wasm/LICENSE.snapper) remains the authority for Snapper.
The [recipient notice](NOTICE) includes the original Unicode data attribution for regex-syntax and the original copyright notices for unicode-segmentation and unicode-width.
The [Rust notices](assets/wasm/THIRD_PARTY_RUST_NOTICES.txt) include the licenses of reconciled runtime crates and the Rust standard-library license texts.
Release materials bind those files to the module and retain the exact upstream source, binding patch, target graph and full Rust copyright and Cargo notice reports.

## Historical native packages

The 3.x native packages retain `LICENSE.snapper` and a fixed executable/repack component record.
The AGPL declaration applies to the packaging implementation and does not relabel upstream executable bytes.

Controlled native build run `38742809829`, published as the `snapper-0.11.9-build.2` acquisition prerelease, binds Snapper source, Cargo inputs, Rust toolchain and the exact Windows/Linux executable hashes.
It retains the original component/runtime notices and dependency graphs reconciled for the earlier run `37274204161`; its recipient Cargo reports remove only duplicate boolean `doctest` entries and conserve every typed value, component, license and association.

Both native packages retain the original component inventories, complete harvested notices, official Rust runtime copyright report and unchanged MPL-2.0 `webpki-roots` 0.25.4 source.
The separately recorded [3.0.4 rights supplement](https://github.com/Hadden-Industries/markdown-quality/blob/v3.0.4/assets/native-rights.json) restores original notices omitted from published crate archives, including native per-file copyright comments.

Every native archive and package includes its exact `rights-evidence.json` and readable `SUPPLEMENTAL-NOTICES.txt`.
Independent reconciliation cleared the identified attribution gaps; the original hosted evidence remains unchanged.
Registry distribution still requires actual platform and packed-consumer qualification, restricted publication and readback.
No complete rights clearance or SLSA level is claimed from a hash or upstream MIT declaration alone.

Primary authorities: [Snapper license](https://github.com/TurtleTech-ehf/snapper/blob/v0.11.9/LICENSE), [Snapper source manifest](https://github.com/TurtleTech-ehf/snapper/blob/v0.11.9/Cargo.toml), [npm lock semantics](https://docs.npmjs.com/cli/v12/configuring-npm/package-lock-json/), and [AGPL text](https://www.gnu.org/licenses/agpl.en.html).
