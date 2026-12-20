# Markdown Quality v5.0.0 — Churn-Free Completion Implementation Plan

**Date:** 19 December 2026 **Package:** `@hadden-industries/markdown-quality` `5.0.0` (`engines.node: ">=22.13.0"`, active repository pin `26.15.0`, zero runtime npm dependencies, 20 `devDependencies`) **Repository:** `C:\Users\maksy\GitHub\markdown-quality` **Branch:** `three-oh-five` **Baseline Commits:**
- Signed HEAD (formatter): `e0e1c6279c5c00b3e0aa25b345f1d02a27ac98a4` (`fix(formatter): Preserve source ownership through layout`, 2026-12-18)
- Signed qualification hold: `fa787a871e695c7f8181bc26c0fa3ba99139a921` (`fix(qualification): Verify the producing admission and retained writer`, 2026-12-18)

**Release State at Plan Authorship:** Held.
Security review has not started.
The 24-case reserved holdout panel remains sealed.
No commits have been pushed.

This document is completely self-contained.
It records the verified state of the repository, the exact open defects, the root causes behind 203 commits of review churn, the formal architectural and specification decisions that resolve those causes, the exact files and symbols to change across three bounded milestones, all repository guardrails, and the verification and review exit criteria.

---

## 1. Non-Negotiable User Requirements and Constraints

Any agent executing this plan must obey every constraint below without exception:

1. **Zero third-party runtime dependencies:** `package.json` must have no `dependencies` field (or zero entries).
   Installed archive size and cold-start wins from replacing the 155 transitive packages of 4.0.1 must remain intact.
2. **Local signed commits only — NO pushes:** Use detailed per-file signed commits (matching the `committing-to-git` convention).
   Commit at slice/milestone boundaries before running native reviews.
3. **Immutable historical plan:** Never modify `docs/plans/2026-12-12-first-party-markdown-quality.md` or `LICENSE`.
4. **Node version policy:** Active repository pin is Node `26.15.0` (used exclusively during ordinary Milestone 1 and Milestone 2 iteration).
   Full multi-Node compatibility lanes (`22.13.0`, `22.23.5`, `24.23.0`, `26.15.0`) run in Milestone 3 final qualification.
5. **External benchmark policy:** Published `4.0.1` comparisons are permanently retired.
   Pinned checkout **Snapper** is the sole external sentence-formatting benchmark, and signed v5 measurements are the regression baseline.
   Legitimate Snapper wins must be matched or exceeded while preserving all previously approved v5 core gains (zero runtime deps, opaque HTML/link/image boundaries, escaped `\$` inside math, code-span preservation, performance/memory budgets).
6. **GUM and mdreflow corpora:** Non-commercial offline inclusion of GUM test data with provenance/license is approved.
   For `mdreflow`, keep one default policy, fix supported behavior, and document intentional policy differences separately.
7. **Methodology without HISEW engine:** Follow HISEW discipline (plan-driven slices, test-first reproduction, exact verification evidence, explicit holds), without invoking the HISEW runtime engine.
8. **Cleanup discipline:** Never permanently empty or alter the Windows Recycle Bin.
   Spent temporary scratch files may be moved to the Recycle Bin if permanent deletion is blocked by a command guard.
9. **Native review and Security sequencing:**
   - Run native Codex code review from the repository root using `gpt-6.3-astra` at `max` effort in read-only sandbox (`windows.sandbox=mxc`).
   - Count a review as complete only when the transcript proves the reviewer read the exact commit diff (and cumulative slice range when follow-ups occur) and returned a verdict.
   - Exit code `0` alone is insufficient.
   - Use milestone-based review cadence (one exact + cumulative review per completed milestone, not per micro-patch).
   - **No Security reviews until all normal code review issues are resolved** (never in parallel).
   - At the final candidate commit, run Codex Security using `gpt-6.3-astra` at `max` effort (falling back to `gpt-6.2-astra` at `max` effort only if blocked).
   - No external third-party review services.
10. **Reserved holdout integrity:** The 24-case reserved holdout panel stays sealed throughout Milestones 1 and 2 and is opened **once** at Milestone 3 candidate freeze.

---

## 2. Starting Repository State and Complete Open-Issue Inventory

### 2.1 Uncommitted Working Tree on `e0e1c62`

Five files are modified in the working tree on top of signed `e0e1c62` (index empty, unreviewed):
- `docs/plans/2026-12-17-formatter-oracle-implementation-plan.md` (+17 lines: `"Held formatter scope and bounded restoration"`)
- `src/expression-islands.js` (+87 / -21 lines: `TermFrames` off-heap `Uint32Array` frame stack in `completeMathCore`)
- `src/source-ownership.js` (+7 / -1 lines: `if (displayLiteral(text, node)) continue;` in `sourceOwnership`)
- `src/source-positions.js` (+18 / -5 lines: `OffsetTable.add` grows page 0 from 12 `Uint32`s / 48 bytes instead of allocating 24 KiB upfront)
- `test/formatter-source-mapped.test.js` (+27 lines: `"sparse source offsets grow through the fixed page boundaries"`)

On that uncommitted tree, the last aggregate run (`bounded-restoration-aggregate.log`) recorded **2,264 passed, 1 failed, 28 skipped**, with peak committed memory reduced on the 14,000-paragraph stress ladder from 561.6 MB (`e0e1c62`) to 194.1 MB (vs 170.4 MB on `363f417`).

### 2.2 Complete Inventory of All 39 Open Issues

#### Group 1 — Operational Aggregate Test Failure (1 issue)

- **`OP-01`** (`test/execution.test.js:267-327`, `src/execution.js:235-260`): `"nested CLI invocations discover the policy root before binding tracked inventory"` expected `'EXECUTION_TIMEOUT'` and received `'CLEANUP_FAILED'`.
  Under load with `executionTimeoutMs: 1`, `taskkill.exe /PID <pid> /T /F` races with a child process that has already exited before Node populates `child.exitCode`; `src/execution.js:252` checks `if (error && child.exitCode === null)` and overwrites the primary `EXECUTION_TIMEOUT` error with `CLEANUP_FAILED`.

#### Group 2 — Qualification / Publication-History P2 Findings Held at `fa787a8` (5 issues)

Both exact and cumulative Astra Max reviews on `fa787a8` (complete 9-file diff coverage) returned adverse verdicts with 5 distinct P2 findings, plus an unverified authentic historical archive readback gap:
- **`QUAL-01` \[P2\]** (`scripts/release-staging-evidence.js:163-168`): `verifyRetainedPredecessor` requires a named `stage` job and core request step with `conclusion === "skipped"` on no-write predecessors, rejecting valid admission-only/prewrite recovery predecessors where `stage` was skipped with `steps: []` or never created (which `publication-artifact.js`, `planPublicationOrigins`, and `verifyPublicationHistory` accept after `verifyNoPublicationEffects`).
- **`QUAL-02` \[P2\]** (`scripts/release-staging-evidence.js:118-126, 147-155`): `verifyRetainedWriter` filters `effects` by `origin.attempt` before checking uniqueness, hiding competing core staging effects across attempts; `verifyRetainedPredecessor` authenticates the predecessor independently, allowing a writing predecessor (e.g., run 13) distinct from the retained writer (run 12), whereas `verifyPublicationHistory` rejects it as a replaced origin.
- **`QUAL-03` \[P2\]** (`scripts/release-staging-evidence.js:113-117`, `scripts/publication-history.js:308, 345`): Both CLI paths in `scripts/publication-history.js` pass only `retainedRuns: [process.env.RECOVERY_RUN]`.
  When recovery crosses a controller version change through a no-write predecessor, `readScopedWriterRuns` excludes the earlier completed retained writer unless separately named.
- **`QUAL-04` \[P2\]** (`scripts/release-staging-evidence.js:59-64`): `retainedAdmission` compares only `admit.id` in the snapshot without validating the admission job's execution state/outcome or excluding possible writes in that snapshot, allowing contradictory failed-admission or successful-core-request snapshots to pass.
- **`QUAL-05` \[P2\]** (`scripts/release-staging-evidence.js:134-138`): `verifyRetainedWriter` checks only `entry.manifestSha256` and does not require a non-null, verified `entry.originsSha256` on the original writer when a no-write predecessor separates recovery from the writer.
- **`QUAL-EXT` (External Precondition):** Authentic pre-v5 historical archive readback and successor paired performance qualification remain unverified because no real historical recovery archives exist locally.

#### Group 3 — Formatter Native Review Findings on `e0e1c62` (35 itemized records across 18 exact + 22 cumulative findings)

The exact review had 18 findings (5 P1, 12 P2, 1 P3; incomplete verbatim coverage of `test/fixtures/formatter-oracle/source-mapped-witnesses.json` lines 101-280, 355-635, 722-946).
The cumulative review had 22 findings (11 P1, 11 P2; complete 16-path diff coverage).

**3A. Display math & memory/heap regressions (3 items; partially addressed in uncommitted restoration):**
- **`FMT-01`** (`exact-01` / `cumulative-01` \[P1\], `src/source-ownership.js:335-342`): Standalone `$$...$$` display paragraphs enter inline ownership planning despite `protectOpaqueLiterals` replacing them with inline-code placeholders, throwing `PRESERVATION` exit 2 (failed `test/sentence-visible-text.test.js:2306`).
- **`FMT-02`** (`cumulative-02` \[P1\], `src/expression-islands.js:160-164`): `completeMathCore` allocates JS frame + parent objects per nesting level, hitting `ERR_WORKER_OUT_OF_MEMORY` under the 128 MiB worker ceiling on the 750,000-level expression in `test/dollar-grammar.test.js:505`.
- **`FMT-03`** (`exact-06` / `cumulative-18` \[P2\], `src/source-positions.js:40-44`): `OffsetTable` allocates 24 KiB (6,144 `Uint32`s) per nonempty leaf (~24.6 MB for 1,000 `$x$` paragraphs; ~100.6 MB for 4,096 repetitions), outside V8 old-generation heap limits.

**3B. Post-hoc cross-parse source-projection defects (6 items):**
- **`FMT-04`** (`cumulative-03` \[P1\], `src/source-ownership.js:61-65`): `shaped` collects only direct `paragraph > text` children; text inside `*emphasis*`, `[links]()`, headings, and table cells falls back to `dollarLayout` without island recognition (e.g., `*For h = 2: $2h^2  +  3. Total: 11$.*` collapses spaces).
- **`FMT-05`** (`exact-07` / `cumulative-04` \[P2/P1\], `src/source-ownership.js:353-360`): One multiline range with soft joins discards the entire leaf's ownership plan, causing `CONVERGENCE` exit 2 on `Tickets cost $10k + tax. Save 5$ today. See $x +\ny$.` and collapsing spaces / inserting LF in `First $x +\ny$. For h = 2: $2h^2  +  3. Total: 11$.`.
- **`FMT-06`** (`exact-08` / `cumulative-16` \[P2\], `src/source-positions.js:15-20`): DFS `occurrence++` counts heading inline nodes; masking inline HTML in a heading (`# Title<br>Page\n\nUse $x  +  y$.` or `## <em>Title</em>\n\nPay $5.\n`) shifts subsequent paragraph slots and throws `PRESERVATION`.
- **`FMT-07`** (`exact-09` \[P2\], `src/source-ownership.js:189-195`): Protecting HTML inside shortcut/collapsed reference labels (`See [<b>A</b>] for $x  +  y$. Next.\n\n[<b>A</b>]: ./`) alters intermediate AST shape and fails strict `atoms`/leaf-count comparison.
- **`FMT-08`** (`exact-10` / `cumulative-17` \[P2\], `src/source-ownership.js:91-98`): `align` rejects legitimate printer Markdown safety escapes outside protected ranges (`Use $x  +  y$ in case\n2.` / `Use $x$.\n2.\n` escaped as `2\.`), throwing `PRESERVATION`.
- **`FMT-09`** (`exact-11` \[P2\], `src/source-ownership.js:153`): Amount spans are checked by byte equality even though `printedRanges()` does not protect amounts from ordinary whitespace collapse (`Price: $10 + tax. Discount: −  5$.` throws `PRESERVATION`).

**3C. Dollar / formula vs. price heuristic conflicts (13 items):**
- **`FMT-10`** (`exact-02` \[P1\], `src/inline-expressions.js:1732`): Call-annotation test accepts any hyphen+letters, consuming `-x` in `Shirts: $10 (S/M/L). Use f(x)$-x  +  2$.`.
- **`FMT-11`** (`exact-03` \[P1\], `src/inline-expressions.js:1715-1722`): `independentTerminalAmount` treats capitalized label + number before `each` as a price, breaking `Compute $2  +  x1. Equation 2$ each time.`.
- **`FMT-12`** (`exact-04` \[P1\], `src/inline-expressions.js:1651-1659`): `chargeFrame` (`only`) misclassifies math group as price detail in `Use only $2  (x + y). Total: 6$.`.
- **`FMT-13`** (`exact-05` \[P1\], `src/inline-expressions.js:974`): Replacing `stops.has` with `periodOrEmphaticStop` dropped Unicode ellipsis `…`, suppressing refusal on `Rate: $10/night, 2 × \$10 = \$20… Hurry!Next. Save 5$.`.
- **`FMT-14`** (`cumulative-05` \[P1\], `src/literal-protection.js:169-176`): Price handoff checks `nextComplete` supplied only by the new core reader, losing shared `$` for implicit-product / TeX formulas (`Only $10k + tax. Use f(x)$m  n  =  2$.`, `$\sqrt{3}  +  y$`).
- **`FMT-15`** (`cumulative-06` \[P1\], `src/inline-expressions.js:1204-1208`): Restricting coefficient-argument evidence to `namedApplication` misclassifies `erf 2x` / `erfc 3y` mixed with TeX (`Compute $2  +  erf 2x  +  erfc 3y + \sqrt{2}. Case 2$.`).
- **`FMT-16`** (`cumulative-07` \[P1\], `src/inline-expressions.js:1820-1828`): Child operation overrides monetary field without outer math (`Price: $10 (1h - 2h). Case 5$ extra.`, `Price: $10 (B₆/B₁₂). Case 5$ extra.`).
- **`FMT-17`** (`cumulative-08` \[P1\], `src/inline-expressions.js:1943-1947`): Isolated fallback calls `evidence(false)`, bypassing signed-opener exclusion (`Price: $10 | n: n ∈ S. Hurry!Enter '$-5'.` exits 0).
- **`FMT-18`** (`cumulative-09` \[P1\], `src/inline-expressions.js:1366-1369`): `completeHost` promotes `Save` prose to formula caption (`It costs $10 | n: n ∈ {1, 2}!Buy now. Save 5$.` exits 0).
- **`FMT-19`** (`exact-12` \[P2\], `src/inline-expressions.js:1788-1793`): Child-detail exception requires `detailEnd`, missing break on `Adapter: $10 (110V-220V). Case 5$ extra.`.
- **`FMT-20`** (`exact-13` \[P2\], `src/expression-islands.js:127-134`): `Only $10k! Save 2k$ today.` parses `k!` as factorial and `Save 2k` as application.
- **`FMT-21`** (`cumulative-14` \[P2\], `src/inline-expressions.js:1713-1721`): `independentTerminalAmount` accepts only one capitalized word, failing `Tickets cost $10 + tax. Protective Case 5$ extra.`.
- **`FMT-22`** (`cumulative-15` \[P2\], `src/inline-expressions.js:1744-1752`): Colon-label alternative absorbs price column total in `Price: $10 | n: n ∈ {1, 2}. Total: 5$ today.`.

**3D. Quotation / speech scope conflicts (6 items):**
- **`FMT-23`** (`cumulative-10` \[P1\], `src/sentence-layout.js:802-810`): Preliminary scope walk pops balanced inner quotation when inch sign matches outer quote glyph (`exact/10a` with `12"` instead of `12”`; `exact/10b` removes LF).
- **`FMT-24`** (`cumulative-11` \[P1\], `src/sentence-layout.js:901-909`): Later numeric inch `12''` replaces earlier provisional comma closer in `He said ``Wait '', then left.\nHurry!Sale. The board is 12'' long.`.
- **`FMT-25`** (`exact-14` \[P2\], `src/sentence-layout.js:802-810`): Inch mark unwinds inner straight quote and closes outer curly frame early in `He said “She wrote "``Use 12” boards. Do it!''"”\nThen he left.`.
- **`FMT-26`** (`exact-15` \[P2\], `src/sentence-layout.js:901-912`): Empty assignment `name = ''` before comma wins as provisional TeX closer in `He said ``Set name = '', then press Enter. Wait here ''.`.
- **`FMT-27`** (`cumulative-12` \[P2\], `src/sentence-layout.js:566-572`): `texClosingEdge` rejects padded closer directly before Markdown citation (`He wrote ``Come here. Bring the book ''[^1].`).
- **`FMT-28`** (`cumulative-13` \[P2\], `src/sentence-layout.js:897-900`): Whitespace check discards balanced pair when both inner edges are padded (`He said `` Come here. Bring the book '', then left.`).

**3E. Oracle and edit-verifier integrity defects (7 items):**
- **`FMT-29`** (`exact-16` \[P2\], `src/literal-protection.js:116`): `inlineExpressions()` and `expressionCandidates()` stay on legacy classifier when no ownership collector is passed, so `scripts/formatter-oracle/generated-corpus.mjs` observes different spans than production formatting.
- **`FMT-30`** (`exact-17` \[P2\], `src/source-ownership.js:277-288`): Edits outside selectively retained leaves emit `undefined` `originStart`/`originEnd`/`authored` coordinates (`See $x$. **Check here.**   Next.`).
- **`FMT-31`** (`cumulative-19` \[P2\], `src/source-ownership.js:277-288`): `verify` accepts edits outside every mapped leaf, including replacing a space inside an unrelated fenced code block with LF; `repeated-occurrences` masks undefined coordinates via `.slice(-2)`.
- **`FMT-32`** (`cumulative-20` \[P2\], `src/source-positions.js:151-157`): `eligibleSourceGap` matches `/[^\S\r\n]/u` (accepting `\u00a0` NBSP as editable despite the sentence policy treating non-ASCII spaces as authored content).
- **`FMT-33`** (`cumulative-21` \[P2\], `src/inline-expressions.js:1921-1923`): Leading/terminal amounts established by `deriveDollarRoles` are discarded (`amounts: []`) when `resolveSourceIsland` does not independently return them.
- **`FMT-34`** (`cumulative-22` \[P2\], `test/formatter-source-mapped.test.js:320-326`): Repeat assertion runs only when `onVerifiedEdits` is called, passing silently with 0 invocations on all 6 blocked witness inputs.
- **`FMT-35`** (`exact-18` \[P3\], `src/sentence-layout.js:4513-4518`): `onVerifiedEdits` fires before restored-block validation (`sameBlocks` on restored document) rejects the candidate (e.g., `$x$ | B | Ready! Next <!-- | --> C.\n--- | ---\n`).

---

## 3. Root Causes of the 203-Commit Review Churn

Five compounding structural causes drove the churn across 100 `sentences`, 26 `formatter`, 18 `formatter-oracle`, and 9 `qualification` commits:

1. **Solving an undecidable open-world NLP problem with English wordlists:** `src/inline-expressions.js` (1,909 lines), `src/expression-islands.js` (274 lines), and `src/dollar-ownership.js` (235 lines) total 2,418 lines containing English vocabulary lists (`only`, `costs`, `priced`, `paid`, `save`, `total`, `discount`, `rebate`, `result`, `answer`, `Case`, `Equation`, electrical/rate units) trying to distinguish mixed unescaped prefix-dollar (`$10`) + postfix-dollar (`5$`) commercial receipts from TeX math.
   Verified Snapper behavior (`visible-checkout-snapper.json`) shows Snapper itself scored only 128/288 on those synthetic monetary cases (`price-257`: `Tickets cost $10 + tax. Save 5$ today.` is left unsplit by Snapper) and 60/96 on nested mixed-quote cases (`speech-545` is left unsplit by Snapper).
   Because no finite wordlist decides natural-language intent, every new heuristic rule breaks an opposing English phrase (`exact-03`, `exact-04`, `exact-13`, `cumulative-14`)—classic test-suite overfitting.
2. **Post-hoc cross-parse string alignment (`source-ownership.js`):** Instead of using an invariant lexical rule directly inside `markdown-printer.js` and `sentence-layout.js`, `e0e1c62` parsed documents 4+ times and attempted to align separate ASTs using DFS node counters (`occurrence++`), strict child-shape signatures (`atoms`), and whitespace-only character diffing (`align()`).
   Every legitimate Markdown transform—printer safety escapes (`2\.`), heading HTML masking, shortcut-reference HTML masking, whitespace normalization inside amounts, nested inline containers (`*...*`, `[...]`, headings, tables), and multiline math joins—immediately broke `align()` with `PRESERVATION` or `CONVERGENCE` (`FMT-01`, `FMT-03` through `FMT-09`, `FMT-30` through `FMT-35`).
3. **Split-brain publication-history validation:** Live admission (`scripts/publication-history.js`, `scripts/publication-origins.js`) and offline archive verification (`scripts/release-staging-evidence.js`) implement two independent copies of the same state-machine rules, causing all five P2 findings on `fa787a8` (`QUAL-01` through `QUAL-05`).
4. **Unbounded adversarial review without a formal specification boundary:** `docs/consumer-guide.md` stated informal prose examples rather than a closed lexical grammar.
   Feeding ~6,900 lines of intertwined heuristics to `gpt-6.3-astra` at Max effort with no formal boundary between in-spec defects and out-of-spec natural-language ambiguities guarantees unbounded findings.
5. **Unrelated Windows process-cleanup race (`OP-01`):** `src/execution.js:252` lacked the `process.kill(pid, 0)` → `ESRCH` liveness check already used by `test/affected-tests.test.js:69-70`.

---

## 4. Architectural and Specification Decisions

All implementation work in Milestones 1–3 obeys these six locked decisions:

### DEC-01: Closed, Purely Lexical Inline-Math Grammar (Zero English Wordlists, Pure GFM AST Preserved)

**Crucial Parser Boundary:** `src/markdown-parser.js` and `src/markdown-inlines.js` MUST remain 100% pure CommonMark/GFM (`mdast-util-from-markdown` parity is enforced by `test/markdown-parser.test.js` and `test/markdown-inlines.test.js`).
Inline math is NOT added as a new node type inside `parse()`.
Instead, a single pure, deterministic, linear-time lexical scanner (`src/inline-math.js`) scans **every CommonMark/GFM `text` node** (inside paragraphs, emphasis, strong, delete, links, headings, and table cells) identically across `src/markdown-printer.js`, `src/sentence-layout.js`, and `scripts/formatter-oracle/generated-corpus.mjs`.

**Formal Lexical Specification of `scanInlineMath(text, start, end, softGap)`:** Modelled directly on Pandoc `tex_math_dollars` + CommonMark flanking delimiter runs, with **zero English vocabulary lists**:

1. **Scope:** Operates strictly within one Markdown `text` node `[start, end)`.
   Display math (`$$...$$` standalone paragraphs) remains owned by `displayLiteral` and `protectOpaqueLiterals`.
2. **Escapes and multi-dollar runs:**
   - Backslash-escaped `\$` (odd count of preceding `\`) is ordinary literal content inside or outside math—never an opener or closer (preserving v5's verified advantage over Snapper on `math-51`: `Compute $2 + (x + y) + x + \$5. Case 2$.`).
   - Runs of two or more unescaped `$` (`$$`, `$$$`) are not single-dollar inline math delimiters and reset any open single-dollar candidate.
3. **Line breaks inside a `text` node:**
   - A line break permitted by `softGap(text, at, end)` (an ordinary soft continuation inside a non-quoted, non-heading paragraph without a hard break or sentence-terminal stop before the break) may occur inside an inline-math candidate and is recorded in `joins`.
   - Any other line break (hard break, blockquote continuation, heading, or line ending after a sentence stop) terminates any open inline-math candidate.
4. **Opening single `$` at offset `i`:** Valid opener iff ALL hold:
   - Not preceded immediately by an unescaped word character (`[\p{L}\p{N}]` unless escaped).
   - Immediately followed (at `i + 1`) by a non-whitespace character (not `[ \t\r\n]` and not end-of-node).
   - Not a bracketed singleton currency marker `($)`, `[$]`, `{$}`.
5. **Closing single `$` at offset `j` (`j > i + 1`):** Valid closer iff ALL hold:
   - Immediately preceded (at `j - 1`) by a non-whitespace character (not `[ \t\r\n]`).
   - NOT immediately followed (at `j + 1`) by a Unicode decimal digit `\p{Nd}`, nor by `[.,]\p{Nd}` (Pandoc currency exclusion: `$5. Next item costs $10.` fails closing at `$10` on BOTH left-space and right-digit rules).
   - NOT immediately followed by an unescaped signed numeric amount (`[+−-][.,]?\p{Nd}`) when `j` itself is a valid opener (reserving `$-5` as an independent opener even without a winning right neighbor — resolves `FMT-17`).
   - NOT immediately followed by a word character (`\p{L}`) when `j` is also a valid opener preceded by a punctuation/group closer (preventing `Use f(x)$x + y$` from closing at `f(x)$` — resolves `FMT-10` and `FMT-14` without any English words).
     Explicitly: if `j` is immediately followed by an alphabetic symbol or TeX command (`[\p{L}\\]`) or unary sign + symbol/digit (`[+−-][\p{L}\p{N}\\]`) that starts a valid right-hand math span, `j` prefers opening the right-hand span over closing a left-hand span that starts with a bare number (and the existing weighted interval selector `selectChain` chooses between competing adjacent intervals cleanly).
6. **Single purely syntactic currency guard (no English words):**
   - If the span interior `[i + 1, j)` begins with a number (`[+−-]?[.,]?\p{Nd}`), it is admitted as inline math iff it contains at least one **purely syntactic mathematical structure**:
     - a TeX control sequence (`\\[A-Za-z]+`), OR
     - an explicit math operator/relation/superscript/subscript/Unicode math symbol (`[=<>^_×÷±∓√∑∏∫∂∇∞≤≥≠≈≡∈∉⊂⊆⊃⊇→←↔⇒⇔∀∃¬·⋅]`, superscript/subscript Unicode digits/letters), OR
     - a binary arithmetic operator (`[+−*/-]`) connecting mathematical operands where the span does NOT cross an ordinary sentence stop (`.!?…。！？`) followed by multi-word natural-language prose ending in a bare number.
     - Specifically: a span starting with a plain number followed by a sentence stop (`.`, `!`, `?`, `…`, `。`, `！`, `？`) and ending in a plain number is **not** math unless its pre-stop core is a complete syntactic mathematical expression (containing a variable/symbol, TeX command, or equation/relation).
   - **No English wordlists anywhere:** Delete `charged`, `chargeAction`, `labeledAmount`, `resultCaption`, `handoffAction`, `calculation`, `numberedReferenceLabels`, `measurementUnit`, `electricalUnit`, `textualRateUnit`.
7. **Explicitly documented out-of-scope author responsibility (in `docs/consumer-guide.md`):**
   - Standard prefix currency (`$5. Next item costs $10.`, `$10k and $20k`) never pairs as math under Rules 4–5.
   - Mixing an unescaped prefix currency `$10` and an unescaped postfix currency `5$` in the same paragraph (e.g., `Tickets cost $10 + tax. Save 5$ today.`, `Price: $10 (1h - 2h). Case 5$ extra.`) is **explicitly documented as ambiguous syntax**—matching Pandoc and GitHub Flavored Markdown, authors escape literal currency as `\$` (e.g., `\$10` or `5\$`) or use consistent prefix notation (`$5`).
8. **Linear time and O(1) JS heap guarantee:**
   - `scanInlineMath` performs a single forward pass over `[start, end)` plus bounded `selectChain` DP on adjacent dollar intervals (already verified against 3.67M subsets).
   - No recursive object-per-depth expression tree is constructed; parenthesis/brace balance (if checked) uses a single integer depth counter (O(1) memory even at 750,000 nesting levels — resolves `FMT-02` permanently).

**Invariance property (why cross-parse `align()` becomes unnecessary):** Because `markdown-printer.js` emits matched `scanInlineMath` ranges byte-for-byte verbatim and only normalizes horizontal whitespace runs (`  ` → ` `) or adds Markdown block-start escapes (`2\.`, `\#`) *outside* matched ranges, non-whitespace adjacency around every `$` delimiter is preserved across `formatLayout`.
Therefore `scanInlineMath` produces identical math spans before and after `markdown-printer.js` in paragraphs, emphasis, links, headings, and table cells (`FMT-04` through `FMT-09`, `FMT-29`).

### DEC-02: Closed, Linear-Time Quotation Scope Grammar

Replace the ad-hoc multi-pass provisional lookahead in `src/sentence-layout.js:560-925` (`texScopeEnds`, `texMeasurementMarks`, `texQuotationMarks`) with a **single closed, linear-time delimiter-stack resolver** per paragraph:

1. **Supported paired quotation delimiters:**
   - Directional pairs: `“...”`, `‘...’`, `«...»`, `‹...›`, `「...」`, `『...』`, and TeX-style ` `...'' ``.
   - Symmetric pairs: `"..."` and `'...'` (with contraction/possessive apostrophe exclusion via existing local adjacent-word rules documented in `docs/consumer-guide.md`).
2. **Closed stack rules:**
   - Each open quote pushes one frame `{ kind, start }` onto a flat `Uint32Array` stack (O(depth) off-heap bytes, zero per-frame JS objects).
   - **Numeric measurement marks (`"`, `”`, `''`):** Immediately preceded by a Unicode digit `\p{Nd}` with no intervening whitespace:
     - Never unwinds an enclosing quote frame of a *different* kind (`FMT-23`, `FMT-25`).
     - Inside an open TeX ` ` `` frame, a numeric `12''` followed by a space and lowercase/unit prose (`12'' long`) is a measurement mark, never a closer replacing an earlier valid closer (`FMT-24`).
   - **TeX ` `...'' `` closing rules:**
     - Accepts balanced speech even when padded on one or both inner edges (`FMT-28`), excluding only the bare empty delimiter pair ` `` '' ` with no non-whitespace content between them.
     - Accepts a closing `''` immediately before punctuation, paragraph end, OR a parsed Markdown citation/footnote token (`[^1]`, `[1]`) without admitting property accesses like `''.length` (`FMT-27`).
     - A `''` immediately preceded by `=` (with optional horizontal space, e.g. `name = ''`) is treated as an empty string literal, not a TeX speech closer (`FMT-26`).
3. **Explicitly documented out-of-scope boundary (in `docs/consumer-guide.md`):**
   - Arbitrarily nested mixed ASCII/curly/TeX quotes with ambiguous same-glyph measurement marks or unquoted code assignments are out of scope for heuristic inference; authors should use curly quotes or inline code spans (`` `name = ''` ``), and the formatter guarantees safe preservation of authored breaks without `PRESERVATION`/`CONVERGENCE` errors.

### DEC-03: Remove Post-Hoc `align()` Projection; Use Direct AST-Bound Sentence Edit Verification

1. **Delete cross-parse projection:** Remove `planView`, `align`, `measuredLeaf`, `shaped`, and `OffsetTable`-based leaf re-matching across `formatLayout` from `src/source-ownership.js` and `src/formatting.js`.
   - `src/formatting.js` no longer computes `sourceOwnership(text, tree(text))` before `layoutPolicy` or projects it across `protectedLayout` and `sentenceInput`.
   - `src/markdown-printer.js:128-190` (`normalizeText`) calls `scanInlineMath(raw, 0, raw.length, softGap)` directly for **every** `text` leaf (paragraphs, emphasis, strong, delete, links, headings, table cells).
   - Multiline `inlineMath` ranges retain their `joins` locally without discarding sibling ranges in the same leaf (`FMT-05`).
   - `displayLiteral` paragraphs are already masked by `protectOpaqueLiterals` and skipped by `paragraphs()` (`FMT-01`).
   - `src/source-positions.js:12-31` (`paragraphs(tree)`) adds `"heading"` to `opaqueBlocks` (or skips descending into headings), ensuring heading inline nodes never enter paragraph iteration (`FMT-06`).
2. **Direct AST-bound sentence edit verifier (`src/sentence-edit-verifier.js`):** Replaces `ownership.verify(...)` in `src/sentence-layout.js:4420-4526` with a pure, direct verifier on the **actual** `sentenceInput` string and its parsed AST `tree`:
   - Collects eligible paragraph `text` leaf extents `[leaf.start, leaf.end)` and their `scanInlineMath` protected sub-ranges directly from `tree` (using compact flat `Uint32Array` arrays grown geometrically from 16 entries — never 24 KiB per leaf, eliminating `FMT-03`).
   - Verifies every proposed edit `{ kind: "split" | "join", start, end, replacement }` in strict source order:
     1. `start >= previous && end > start && end <= text.length`.
     2. `[start, end)` lies completely inside an eligible paragraph `text` leaf (NEVER inside fenced code, headings, tables, opaque placeholders, or `inlineMath` spans — resolves `FMT-30`, `FMT-31`).
     3. `eligibleSourceGap(text, start, end, quotes)` accepts **ONLY** ASCII horizontal whitespace (`" "` and `"\t"`), line endings (`\r\n`, `\n`, `\r`), and valid blockquote/list continuation prefixes—explicitly rejecting `\u00a0` (NBSP) and all other non-ASCII whitespace (`FMT-32`).
     4. `replacement` equals the exact allowed string (`" "` for `join`; `eol + continuationPrefix(...)` for `split`).
     5. Byte-for-byte untouched slices between edits reconstruct `candidate` identically.
   - **Post-validation reporting (`FMT-34`, `FMT-35`):**
     - `formatSentences` runs `sameBlocks(tree, parseCandidate(candidate))` AND (when `restore` is provided) `sameBlocks(parseCandidate(restore(text)), parseCandidate(restore(candidate)))` **BEFORE** invoking `onVerifiedEdits`.
     - `onVerifiedEdits` is always invoked with a structured disposition `{ status: "applied" | "unchanged" | "held", edits, ranges }` so callers distinguish a refused/held proposal (`status: "held"`) from a verified zero-edit repeat (`status: "unchanged"`, `edits: []`).

### DEC-04: Single Shared Publication-History Verification Kernel

Extract one pure, side-effect-free verification module `scripts/publication-history-verifier.js` implementing a canonical finite state machine over normalized publication history records, used by **both** live admission (`scripts/publication-history.js`, `scripts/publication-origins.js`) and offline archive verification (`scripts/release-staging-evidence.js`):

1. **Transitive writer collection (`QUAL-03`):**
   - In `scripts/publication-history.js:308` and `345`, compute `retainedRuns` as the deduplicated union of `process.env.RECOVERY_RUN` and every `record.run` where `record.state === "retained"` in `publication-origins.json`.
   - Pass that complete `retainedRuns` list to `readPublicationHistory` so an earlier completed writer run is always collected even across controller version changes separated by a no-write predecessor.
2. **Unified admission snapshot verification (`QUAL-04`):**
   - `verifyAdmissionSnapshot(admissionEntry, { run, admissionAttempt, admitJob, completedAttempts, origins, qualified })`:
     - Calls `verifyFirstStagingAttempt`.
     - Locates the `admit` job in `admissionEntry.attempts.at(-1).jobs.jobs`, verifies `id === admitJob.id`, verifies `status === "in_progress"` (matching the live executing admission job, rejecting failed/completed contradictory snapshots), AND verifies no `stage`/`publish` job in that snapshot has any attempted/completed write step (`attemptedPublicationJobs` equals 0).
     - Verifies no prior attempt in `completedAttempts.slice(0, -1)` has any staging effect.
     - Verifies `originsSha256` matches either `qualified.originsSha256` (same attempt) or the rebound planned-attempt serialization (stage-only rerun).
3. **Unified unique-writer & predecessor-chain verification (`QUAL-01`, `QUAL-02`, `QUAL-05`):**
   - `verifyRetainedHistoryChain(history, { origin, recovery, version, manifestSha256 })`:
     - Collects ALL completed staging effects across ALL runs in `history` matching the same `version` (never filtering by `origin.attempt` before checking uniqueness).
     - Asserts **at most one** distinct authenticated core staging effect exists across all attempts of the retained writer run (`effects.length === 1`), matching `origin.run`, `origin.attempt`, `origin.source`, and non-skipped `coreStagingRequest`.
     - Requires the retained writer entry to supply BOTH `entry.manifestSha256 === manifestSha256` AND a non-null 64-hex `entry.originsSha256` (verified against the original artifact during collection — fixes `QUAL-05`).
     - For `recovery` (immediate predecessor):
       - If `String(recovery.run) === String(origin.run)`: must be that exact single writing effect (`String(recovery.attempt) === String(origin.attempt)`), with matching `manifestSha256` and `originsSha256 === recovery.originsSha256`.
       - If `String(recovery.run) !== String(origin.run)`: **must have zero publication effects** (`verifyNoPublicationEffects(recoveryEntry, { run: recovery.run, attempt: recovery.attempt, source: recoveryEntry.run.head_sha })`).
         This uniformly accepts BOTH skipped-stage predecessors (`stage` with skipped steps or `steps: []`) AND prewrite/admission-only predecessors where `stage` was never created (`QUAL-01`), while strictly rejecting any second writing predecessor run (`QUAL-02`).
       - Any non-null `manifestSha256` or `originsSha256` on a no-write predecessor must match `manifestSha256` / `recovery.originsSha256`.
4. **External precondition boundary (`QUAL-EXT`):**
   - Missing real pre-v5 historical release archives are explicitly documented as an external operational precondition rather than mocked into fake passing readbacks.

### DEC-05: Windows Process-Tree Cleanup Liveness Check

In `src/execution.js:237-260`:
- Inside the `execFile(taskkill.exe, ...)` callback, when `error` is truthy and `child.exitCode === null`:
  - Probe process existence with `let alive = true; try { process.kill(child.pid, 0); } catch (probe) { if (probe.code === "ESRCH") alive = false; }`.
  - Raise `CLEANUP_FAILED` **only** if `alive === true` (matching `test/affected-tests.test.js:69-70`).
  - If the child already exited (`alive === false`), preserve the original `failure` (`EXECUTION_TIMEOUT`, `CANCELLED`, or `REPORT_LIMIT`).

### DEC-06: Two-Tier Test Oracle & Review Triage Stopping Rule

To end review churn permanently, divide verification into two explicit tiers and enforce a strict review triage rubric:

**Tier 1 — Mandatory Release Gates (100% pass required):**
1. **Real-world corpora:** All **130 pinned real documents** (63 OwlAPI + 67 WebVOWL) pass check, format, normalize, and repeat with zero differences from approved expectations and zero repeat writes.
2. **External corpora:** All **2,361 external cases** (38 `mdreflow` + 1,431 GUM sentences + 892 GUM pairs) pass with documented intentional policy differences only.
3. **Legitimate Snapper parity:** Zero legitimate Snapper-only advantages on any case obeying the published CommonMark/GFM/Pandoc/SemBr specification (excluding verified Snapper bugs such as breaking `\$` inside math or Snapper's own upstream test failures).
4. **Core v5 gains preserved:** Zero runtime dependencies, opaque HTML/link/image boundaries, `\$` inside math, code-span preservation, display `$$...$$` opacity, linear time, and bounded worker memory (<128 MiB at 750,000 nesting and 14,000 sparse paragraphs).
5. **Metamorphic property-based fuzzing (`fast-check`, already in `devDependencies`):** Deterministic seeded property suite testing arbitrary generated Markdown ASTs (combining paragraphs, headings, emphasis, links, tables, blockquotes, lists, code spans, HTML, `$...$`, `$$...$$`, quotes, NBSP, escapes) for four universal invariants:
   - **Idempotence:** `format(format(x)) === format(x)` (zero `CONVERGENCE` failures).
   - **Semantic preservation:** `semantic(parse(format(x))) === semantic(parse(x))` (zero `PRESERVATION` failures on valid Markdown).
   - **Opacity:** All `inlineCode`, `code`, `html`, `displayMath`, and matched `scanInlineMath` payloads remain byte-identical.
   - **Resource bounds:** Linear runtime growth and bounded heap/external memory.
6. **Dual-path qualification parity:** Producer (`publication-history.js`) and archive reader (`release-staging-evidence.js`) produce identical accept/reject decisions across all synthetic state-machine graphs.
7. **Sealed holdout (Milestone 3 only):** Open the 24-case reserved holdout panel **once** at candidate freeze.

**Tier 2 — Retired / Reclassified Overfitted Probes:** Any synthetic fixture whose sole purpose was enforcing an English semantic wordlist (`Tickets cost $10 + tax. Save 5$ today.`, `Price: $10 (1h - 2h). Case 5$ extra.`, `Protective Case 5$ extra.`, `Only $10k! Save 2k$ today.`, `Use only $2 (x + y). Total: 6$.`, 4-deep mixed ASCII/curly/TeX/inch nests) is **reclassified**:
- Cases where Snapper itself does not split them and that rely on unescaped mixed `$10 ... 5$` currency are updated to either assert the closed lexical rule (or test the author-escaped `\$` / prefix `$5` form) and moved out of mandatory failure gates.
- Cases representing genuine Pandoc/GFM math (`Formula: $2  +  (x + y) + x₁ + x₂. Case 2$.`, `Compute $2  +  x1. Equation 2$ each time.`, `*For h = 2: $2h^2  +  3. Total: 11$.*`, `Use $x  +  y$ in case\n2.`, `Price: $10. Use f(x)$x  +  y$.`) remain **mandatory Tier 1 tests**.

**Native Review Triage Rubric (Stop-Churn Gate):** After each milestone's native `gpt-6.3-astra` Max review, classify every finding strictly into one of two buckets:
- **Bucket 1 — In-Spec Defect (MUST FIX before advancing):** Specification violation against `docs/consumer-guide.md`, `PRESERVATION`/`CONVERGENCE`/OOM crash, security/integrity gap, quadratic time or unbounded memory, legitimate Snapper regression, or producer/archive-reader divergence.
- **Bucket 2 — Out-of-Spec Ambiguity (RECORD & CLOSE — DO NOT PATCH):** Contrived natural-language ambiguity explicitly placed outside the closed lexical grammar in `docs/consumer-guide.md` (e.g., unescaped postfix `5$` after prefix `$10`, ambiguous nested ASCII/inch/assignment quotes).
  Record the disposition alongside the review transcript; never reintroduce English wordlists.

---

## 5. Phased Implementation Plan (3 Milestones)

### Milestone 0: Pre-Flight Working-Tree Hygiene (Before Any Code Changes)

1. Confirm `git branch --show-current` is `three-oh-five` and `git rev-parse HEAD` is `e0e1c6279c5c00b3e0aa25b345f1d02a27ac98a4`.
2. Archive a read-only patch backup of the 5 currently uncommitted files on `e0e1c62` outside the repository (e.g., `C:\Users\maksy\.codex\visualizations\2026\12\12\01a26b80-84fe-7f90-a6f6-42a15bcfc1ad\formatter-oracle-source-mapped\uncommitted-restoration-backup.patch`) so no work is lost, then restore those 5 files (`git checkout -- docs/plans/2026-12-17-formatter-oracle-implementation-plan.md src/expression-islands.js src/source-ownership.js src/source-positions.js test/formatter-source-mapped.test.js`) so Milestone 1 begins on a clean working tree with zero unrelated formatter diff noise.
3. Commit `docs/plans/2026-12-19-v5-churn-free-completion-implementation-plan.md` as a standalone signed plan commit (`docs(plans): Plan churn-free v5 completion`) before Milestone 1 code edits so `npm pack` and `check:architecture` see a clean tracked tree.

---

### Milestone 1: Operational Cleanup and Unified Publication-History Verification

**Goal:** Resolve `OP-01` and all 5 qualification P2 findings (`QUAL-01` through `QUAL-05`), achieve a clean Milestone 1 native review, and permanently close the qualification hold (excluding external pre-v5 historical archives `QUAL-EXT`).

#### Slice 1A — Fix Windows `taskkill.exe` Race (`OP-01`)

- **Files:** `src/execution.js`, `test/execution.test.js`
- **Changes:**
  1. In `src/execution.js:237-260`, check `process.kill(child.pid, 0)` inside the `taskkill.exe` error callback when `child.exitCode === null`; only replace `failure` with `CLEANUP_FAILED` when the process is still alive (probe error code !== `"ESRCH"`).
  2. In `test/execution.test.js`, add a deterministic mocked unit test verifying that when `taskkill.exe` fails on an already-exited PID (`ESRCH`) during `executionTimeoutMs`, the reported error code remains `EXECUTION_TIMEOUT`, while a failing `taskkill.exe` on a still-live PID still reports `CLEANUP_FAILED`.
- **Verification:** `node --test test/execution.test.js` passes 100% across 5 consecutive runs.

#### Slice 1B — Extract Shared Publication-History Verification Kernel (`QUAL-01` through `QUAL-05`)

- **Files:**
  - Create `scripts/publication-history-verifier.js`
  - Edit `scripts/publication-history.js`
  - Edit `scripts/release-staging-evidence.js`
  - Verify `scripts/publication-origins.js` and `scripts/publication-attempts.js` imports respect `.dependency-cruiser.json` (zero circular imports in `scripts/`, and foundation scripts listed in `shared-tooling-stays-independent` never import high-level orchestrators).
- **Exact changes:**
  1. Create `scripts/publication-history-verifier.js` importing only low-level helpers (`./release-bytes.js`, `./publication-attempts.js`, `./publication-steps.js`, `./release-coordinates.js`).
     Export:
     - `collectRetainedRunIds(map, recoveryRun)`: returns deduplicated array of non-empty string run IDs from `[recoveryRun, ...map.records.filter(r => r.state === "retained").map(r => r.run)]`.
     - `verifyAdmissionSnapshot({ origins, qualified, version, provider, snapshot })`: verifies `authenticatePublicationAttempts`, `verifyCompletedCoreStage`, `verifyFirstStagingAttempt`, verifies snapshot's `admit` job matches `admit.id` AND has `status === "in_progress"` (rejecting failed/completed contradictory snapshots) AND has zero attempted staging/publish jobs in that snapshot, verifies prior attempts have zero staging effects, and verifies `originsSha256` (exact or rebound planned attempt).
     - `verifyRetainedHistoryChain({ history, origin, recovery, version, manifestSha256 })`:
       - Verifies unique retained writer entry in `history` matching `origin.run`; computes `completedPublicationEffects(writerEntry)` and asserts `effects.length === 1` BEFORE checking `String(effects[0].run_attempt) === String(origin.attempt)` (`QUAL-02`), `effects[0].head_sha === origin.source`, `coreStagingRequest(effects[0], version).conclusion !== "skipped"`, `writerEntry.manifestSha256 === manifestSha256`, AND non-null 64-hex `writerEntry.originsSha256` (`QUAL-05`).
       - Verifies no other completed run in `history` for the same `manifestSha256` has a competing core staging effect (`QUAL-02`).
       - Verifies `recovery` predecessor:
         - If `String(recovery.run) === String(origin.run)`: asserts `String(recovery.attempt) === String(origin.attempt)` and `writerEntry.originsSha256 === recovery.originsSha256`.
         - If `String(recovery.run) !== String(origin.run)`: calls `verifyNoPublicationEffects(recoveryEntry, { run: recovery.run, attempt: recovery.attempt, source: recoveryEntry.run.head_sha })` (`QUAL-01` & `QUAL-02`), rejecting any second writing predecessor while accepting both skipped-stage and admission-only/prewrite predecessors where `stage` was skipped or never created; checks optional non-null `manifestSha256` and `originsSha256`.
  2. Update `scripts/publication-history.js`:
     - Lines 308 and 345: replace `retainedRuns: [process.env.RECOVERY_RUN]` with `retainedRuns: collectRetainedRunIds(map, process.env.RECOVERY_RUN)` (`QUAL-03`).
     - In `verifyPublicationHistory`: reuse the shared unique-effect and predecessor-chain assertions from `scripts/publication-history-verifier.js` so live admission and archive readback cannot diverge.
  3. Update `scripts/release-staging-evidence.js`:
     - Replace local `retainedAdmission`, `verifyRetainedWriter`, and `verifyRetainedPredecessor` logic with calls to `verifyAdmissionSnapshot` and `verifyRetainedHistoryChain` from `./publication-history-verifier.js`.

#### Slice 1C — Dual-Path State-Machine Parity Tests

- **Files:** `test/publication-history-parity.test.js` (new), `test/release-continuation.test.js`, `test/core-only-release.test.js`, `test/publication-history-fixture.js`
- **Tests to add:** Parameterized matrix executing BOTH live admission (`verifyPublicationHistory` / `readPublicationHistory`) and archived verification (`verifyRetainedStageHistory`) on the same synthetic graph fixtures and asserting identical accept/reject outcomes:
  1. Valid 2-run recovery (writer run 12 → current run 13).
  2. Valid 3-run recovery via skipped-stage no-write predecessor (`steps: []`).
  3. Valid 3-run recovery via admission-only / prewrite predecessor (no `stage` job created) (`QUAL-01`).
  4. Valid 3-run recovery crossing controller version change (verifying `collectRetainedRunIds` retains writer run 12 alongside `RECOVERY_RUN=13`) (`QUAL-03`).
  5. Valid stage-only rerun (`admissionAttempt < currentAttempt`).
  6. Rejected: competing core staging effects in writer attempt 1 and attempt 2 (`QUAL-02`).
  7. Rejected: distinct writing predecessor run 13 alongside retained writer run 12 (`QUAL-02`).
  8. Rejected: contradictory admission snapshot with failed `admit` job or completed core request step (`QUAL-04`).
  9. Rejected: original writer with `originsSha256: null` in 3-run recovery (`QUAL-05`).

#### Slice 1D — Milestone 1 Verification, Commit, and Native Review

1. Run `npm run graph:dependencies` (updates `.test-impact.json` for `scripts/publication-history-verifier.js` and `test/publication-history-parity.test.js`).
2. Run:
   - `npm run check:architecture`
   - `npm run format:code:check`
   - `npm run lint:json:identity`
   - `node --test test/execution.test.js test/publication-history-parity.test.js test/release-continuation.test.js test/core-only-release.test.js test/publication.test.js test/publication-attempts.test.js test/release-history.test.js`
3. Create signed commit(s) for Milestone 1 (`fix(execution): Preserve timeout errors when taskkill races child exit` and `refactor(qualification): Unify publication-history verification kernel`).
4. Run exact + cumulative (`308f8ee..HEAD` on qualification/execution paths) native Astra Max review.
   Verify 100% verbatim diff coverage in the review transcript.
   Fix any Bucket 1 (in-spec) findings in at most one consolidated follow-up commit and re-verify before advancing to Milestone 2.

**Sequencing amendment approved on 20 December 2026.**
The maintainer authorized independent Milestone 2 source work, testing and ordinary review while Milestone 1 remains held at signed `3127580ce39708611537c6805f31a1704407a510`.
All six exact findings and seven cumulative findings remain open, with two overlaps giving eleven distinct blockers.
They cover npm responses and step inventories on purported nonexecutions, native ownership, older predecessor journals, setup retry ZIPs, companion digests, repository identity, restore-waiver authority, acquired ZIP identity, receipt-free artifact IDs and duplicate stage IDs.
Resolve all eleven and complete Milestone 1 verification before Milestone 3, candidate freeze or release.
The amendment changes sequencing only.
Keep both holdouts sealed and defer Security until ordinary review issues are resolved.

---

### Milestone 2: Formal Specification, Pure Lexical Inline-Math Scanner, Closed Quotation Stack, and Direct AST-Bound Edit Verifier

**Goal:** Eliminate ~2,000+ lines of brittle English-wordlist heuristics and post-hoc cross-parse `align()` machinery, resolve all 35 formatter findings (`FMT-01` through `FMT-35`), preserve 100% of Tier 1 obligations, pass metamorphic `fast-check` fuzzing, and close Milestone 2 with a clean native review under the triage rubric.

#### Slice 2A — Publish Closed Formal Specification in `docs/consumer-guide.md`

- **File:** `docs/consumer-guide.md` (`## Sentence layout` / `### What counts as prose`)
- **Changes:**
  1. Replace the informal inline-math paragraph (lines 244–249) with the exact closed lexical rules from DEC-01 (opening `$`, closing `$`, `\$` escapes, `$$` display exclusion, multiline soft-gap joining, single syntactic digit-start guard, and explicit author-escape policy for mixed bare `$10 ... 5$` currency in one paragraph, referencing Pandoc/GFM convention).
  2. Document the closed quotation/speech stack rules and out-of-scope boundary from DEC-02 (paired quotes, numeric measurements, padded TeX ` `...'' ``, citations after closers, `name = ''` exclusion, and explicit author guidance to use curly quotes or inline code for ambiguous nested ASCII/inch/assignment quotes).
  3. Ensure every sentence in `docs/consumer-guide.md` is on its own line (`node src/cli.js check --root . docs/consumer-guide.md` passes with 0 findings).

#### Slice 2B — Implement `src/inline-math.js` and Delete English Semantic Wordlists

- **Files:**
  - Create `src/inline-math.js` (~120–180 lines max, zero external imports beyond `./contracts.js` / `./sentence-policy.js` if needed, zero circular imports).
  - Edit `src/literal-protection.js` to delegate `dollarProposals`, `dollarLayout`, `inlineExpressions`, and `expressionCandidates` to `src/inline-math.js` (keeping `selectChain` / `disjointExpressions` interval selection for competing adjacent dollar endpoints, and ensuring `inlineExpressions()` and `expressionCandidates()` run the exact same production selector as formatting — resolving `FMT-29`).
  - Delete `src/dollar-ownership.js` and `src/expression-islands.js`.
  - Remove or slim `src/inline-expressions.js` (if any narrow lexical helper is still imported by retained unit tests, fold it into `src/inline-math.js` and delete obsolete reader internals alongside Tier 2 tests; confirm zero unused modules remain in `src/` because `scripts/architecture.js` checks every shipped `.js` module).
- **Exact invariants of `src/inline-math.js`:**
  - Implements DEC-01 Rules 1–8 verbatim.
  - Handles Unicode ellipsis `…` alongside `.!?。！？` in the stop set (`FMT-13`).
  - Recognizes implicit products, TeX commands (`\sqrt{3}`, `erf 2x`, `erfc 3y`), subscripts (`x₁`, `x₂`), and escaped `\$` inside math (`FMT-14`, `FMT-15`).
  - Reserves signed numeric openers (`$-5`) even without a winning right neighbor (`FMT-17`).
  - Uses integer depth counters (never per-depth JS frame objects) so 750,000-level nesting runs in O(n) time and O(1) heap (`FMT-02`).
  - Returns `{ start, end, joins }` spans directly; never needs `amounts` or English prose classification (`FMT-10` through `FMT-22`, `FMT-33`).

#### Slice 2C — Wire Single `scanInlineMath` Uniformly Into Printer and Sentence Layout

- **Files:**
  - `src/markdown-printer.js`
  - `src/formatting.js`
  - `src/literal-layout.js`
  - `src/sentence-runtime.js`
  - `src/sentence-layout.js`
- **Exact changes:**
  1. `src/markdown-printer.js:128-190`:
     - Remove imports of `sourceOwnership` and `leaf?.printedRanges()`.
     - In `normalizeText(raw, heading, quotes)`, call `dollarLayout(raw, 0, raw.length, heading || quotes ? undefined : expressionGap)` (backed by `src/inline-math.js`) on **every** `text` leaf (paragraphs, emphasis, strong, delete, links, headings, table cells — resolves `FMT-04`).
     - Outside matched math ranges, keep all existing Markdown layout normalizations and safety escapes (`2\.`, `\#`) unchanged (`FMT-08`, `FMT-09`).
  2. `src/formatting.js:68-135`:
     - Remove `sourceOwnership` import, `ownershipFor`, `sourcePlan`, and `.project(...)` calls across `layoutPolicy` and `sentencePolicy`.
     - Pipeline simplifies cleanly to: `normalizeTrailingWhitespace` → `canonicalizeEmphasis` → `protect` → `layoutPolicy` (`formatLayout` + `restore` + `canonicalizePolicy`) → `sentencePolicy` (`engine.format` + `restore` + `normalizeTrailingWhitespace` + `layoutPolicy`) → `semantic` preservation check → second-pass convergence check.
  3. `src/literal-layout.js:94-105`:
     - Remove the unused `ownership` parameter from `formatLayout` so `memo.layout` caching works uniformly.
  4. `src/sentence-runtime.js:6-96`:
     - Remove `sourceOwnership` import and calls; pass `onVerifiedEdits` directly to `formatSentences`.
  5. `src/sentence-layout.js:1166-1199, 3132`:
     - Remove `ownership?.byStart` fallback split; call `dollarLayout(text, start, end, (source, at, limit) => expressionGap(source, at, limit, quoteDepth))` directly on every paragraph `text` leaf.
     - Ensure multiline `inlineMath` ranges join their own `joins` locally without discarding sibling `inlineMath` ranges in the same leaf (`FMT-05`).

#### Slice 2D — Replace Quotation Scope Lookahead With Closed Linear-Time Delimiter Stack

- **File:** `src/sentence-layout.js:550-930`
- **Changes:**
  1. Replace `texScopeEnds`, `texMeasurementMarks`, and `texQuotationMarks` with the closed delimiter-stack implementation from DEC-02 using flat `Uint32Array` stacks (no `typedFrame` flag toggling between legacy and ownership modes).
  2. Implement the four concrete fixes from DEC-02:
     - Numeric measurement marks (`12"`, `12”`, `12''`) never unwind a differently typed enclosing quote frame (`FMT-23`, `FMT-25`) and never supersede an earlier valid TeX closer (`FMT-24`).
     - Empty assignment `= ''` is excluded as a TeX closer (`FMT-26`).
     - `texClosingEdge` admits parsed Markdown citations (`[^1]`, `[1]`) after padded closers while continuing to reject property accesses (`''.length`) (`FMT-27`).
     - Padded speech inside both TeX delimiters (` `` Come here. Bring the book '' `) is retained whenever non-whitespace content exists between them (`FMT-28`).

#### Slice 2E — Replace Post-Hoc `source-ownership.js` With Direct AST-Bound Sentence Edit Verifier

- **Files:**
  - `src/source-positions.js`
  - Replace `src/source-ownership.js` with lean direct verifier (`src/sentence-edit-verifier.js` exporting `continuationPrefix`, `mappedEdits`, and `verifySentenceEdits`, then delete `src/source-ownership.js`)
  - `src/sentence-layout.js:4420-4567`
  - `scripts/formatter-oracle/generated-corpus.mjs`
- **Exact changes:**
  1. `src/source-positions.js:2-31`:
     - Add `"heading"` to `opaqueBlocks` so `paragraphs(tree)` never descends into headings (`FMT-06`).
     - Keep `OffsetTable` initial page small (12 `Uint32`s / 48 bytes growing geometrically up to 6,144 — `FMT-03`).
     - Fix `eligibleSourceGap(text, start, end, quotes)` (lines 159–173) and `consumeLinePrefix` (line 94) to permit **ONLY** ASCII horizontal whitespace (`char === " " || char === "\t"`), never `/[^\S\r\n]/u` (which matched `\u00a0` NBSP — `FMT-32`).
  2. Direct edit verifier `verifySentenceEdits(text, tree, edits, candidate, eol)`:
     - Collects all eligible paragraph `text` leaf extents (excluding `displayLiteral` paragraphs — `FMT-01`) and their `dollarLayout` protected spans directly from `(text, tree)`.
     - Asserts every edit in `edits` is ordered, non-overlapping, contained strictly within an eligible paragraph `text` leaf, disjoint from all `inlineMath` spans, passes ASCII-only `eligibleSourceGap`, uses the exact allowed `replacement`, and reconstructs `candidate` byte-for-byte (`FMT-30`, `FMT-31`, `FMT-32`).
  3. `src/sentence-layout.js:4420-4526`:
     - Run `sameBlocks(tree, parseCandidate(candidate))` AND restored-document `sameBlocks(parseCandidate(restore(text)), parseCandidate(restore(candidate)))` **BEFORE** invoking `onVerifiedEdits` (`FMT-35`).
     - On early hold (`!preservesListStructure(tree)`, `editable === false`, or failed `sameBlocks`), invoke `onVerifiedEdits?.({ status: "held", edits: [], ranges })` when a callback is provided; on zero edits, invoke `onVerifiedEdits?.({ status: "unchanged", edits: [], ranges })`; on admitted edits, invoke `onVerifiedEdits?.({ status: "applied", edits: verifiedEdits, ranges })` (`FMT-34`).
  4. `scripts/formatter-oracle/generated-corpus.mjs`:
     - Verify `observeGeneratedCase` and `hasCompetingEndpoints` call the exact production `inlineExpressions` / `expressionCandidates` backed by `src/inline-math.js` (`FMT-29`).

#### Slice 2F — Reclassify Tier 2 Synthetic Fixtures and Add Metamorphic `fast-check` Property Suite

- **Files:**
  - Audit and update: `test/dollar-grammar-cases.js`, `test/dollar-grammar.test.js`, `test/dollar-reader.test.js`, `test/formatter-source-mapped.test.js`, `test/fixtures/formatter-oracle/source-mapped-witnesses.json`, `test/sentence-model.test.js`, `test/formatter-oracle-dollar-repairs.test.js`
  - Add new regression tests covering EVERY in-spec finding from `e0e1c62`: `FMT-01` through `FMT-15`, `FMT-17`, `FMT-23` through `FMT-35`.
  - Create `test/formatter-properties.test.js` using `fast-check` (`5.0.0`, already in `devDependencies`) with deterministic fixed seeds covering:
    1. Random Markdown documents with paragraphs, headings (with inline HTML), emphasis, strong, links, shortcut references (with inline HTML), tables, blockquotes, lists, code spans, `$...$`, `$$...$$`, quotes, NBSP, and numeric line-start escapes (`2.`).
    2. Universal invariants asserted on every generated input:
       - `prepareFormattedDocument` never throws `PRESERVATION` or `CONVERGENCE` on valid Markdown;
       - Second pass is byte-identical (`format(format(x)) === format(x)`);
       - Semantic AST equality (`semantic(parse(x)) === semantic(parse(format(x)))`);
       - Every `inlineCode`, `code`, `html`, `displayLiteral`, and matched `inlineMath` payload is preserved verbatim;
       - No `\u00a0` (NBSP) is ever replaced by `\n`;
       - Verified edit coordinates always fall inside eligible paragraph text leaves.
    3. Bounded memory & linear scaling assertions: 750,000-level nested parentheses under the 128 MiB worker ceiling (`FMT-02`), and 14,000 sparse `$x$` paragraphs staying under 200 MiB peak committed bytes (`FMT-03`).
- **Tier 2 reclassification rule:**
  - Do NOT delete legitimate math, prefix-price (`$5. Next item costs $10.`), competing-endpoint (`Price: $10. Use f(x)$x + y$.`), or legitimate Snapper parity cases.
  - Only reclassify/update synthetic probes that required English wordlists for mixed unescaped prefix `$10` + postfix `5$` (`price-257`, `Tickets cost $10 + tax. Save 5$ today.`, `Protective Case 5$ extra.`, `110V-220V ... Case 5$ extra.`, `Only $10k! Save 2k$ today.`) to test the documented author-escaped (`\$`) / prefix (`$5`) form and explicitly assert the closed lexical grammar behavior on the unescaped form.

#### Slice 2G — Milestone 2 Verification, Commit, and Triage-Gated Native Review

1. Run `npm run graph:dependencies` to update `.test-impact.json` for added/deleted modules.
2. Run the full source verification battery on Node `26.15.0`:
   - `npm run check:architecture` (must confirm zero cycles, zero dev-dep imports from `src/`, zero unshipped imports, and accurate shipped module count)
   - `npm run format:code:check`
   - `npm run lint:json:identity`
   - `npm run check:markdown`
   - `npm run check:source`
   - `npm test` (target: 0 failures across the entire suite, including `test/formatter-properties.test.js`, `test/external-sentence-corpus.test.js`, `test/sentence-visible-text.test.js`, `test/markdown-parser.test.js`, `test/markdown-inlines.test.js`)
   - Run the 130-document real corpus comparison (63 OwlAPI + 67 WebVOWL): must produce 0 unexpected differences and 0 repeat writes.
   - Run the pinned checkout Snapper oracle comparison: must confirm 0 legitimate Snapper-only advantages.
3. Create clean signed Milestone 2 commit(s) with detailed per-file messages.
4. Run Milestone 2 exact + cumulative (`363f417..HEAD` or slice base to HEAD) native `gpt-6.3-astra` Max review; verify 100% verbatim diff coverage in transcripts.
5. Apply the DEC-06 triage rubric:
   - Fix all Bucket 1 (in-spec) findings in **at most one** consolidated repair commit and re-run review to confirm clean Bucket 1 status.
   - Record any Bucket 2 (out-of-spec natural-language ambiguity) findings in the review disposition without adding wordlists.

#### Approved bounded Milestone 2 source replan after `42cc91d`

The maintainer authorized one additional signed review checkpoint for the fifteen exact and cumulative findings at `42cc91d`.
Freeze the reported inputs and their nearest passing contrasts before replacing the affected mechanisms.
Use one streaming structural reading for operand, operator, annotation and shared-delimiter decisions without allocating a normalized formula body.
Use the parser's per-line source extents for rendering and complete-gap checks, keeping its public tree unchanged.
Resolve nested measurements and consecutive elisions against confirmed enclosing quotes.
Verify the existing suites, the physical corpus, pinned comparisons and memory controls on the combined change.
Run exact and cumulative ordinary review once and hold on any remaining in-spec defect.
The eleven Milestone 1 findings still block Milestone 3, freeze and release.

#### Milestone 2 source replan after `4d08806`

Both adverse reviews remain evidence, with 13 exact and 12 cumulative records.
The maintainer authorized a new bounded implementation through the research handoff.
Freeze expectations before runtime edits and reproduce the failures locally.
The initial investigation found 17 raw checkout-only successes among 22 primary formatter inputs, two additional first-print losses and two separate incomplete task-gap admissions.
An unconditional numeric handoff sacrificed the optimum on 134 of 510 abstract equal-weight paths.
Removing the numeric flag alone lost all six rate controls.

1. Compare compact and direct selection to exhaustive independent subsets.
   Rank complete expressions ahead of connectors and use a viable right reading only against a weak price reading.
   Require both outer intervals across all 48 bridge contrasts and the right interval plus exterior split on six rates.
2. Keep core operands and relations independent of annotations and charge labels.
   Preserve Unicode, escaped punctuation and authored spacing in bounded streaming storage.
3. Resolve structural quotation pairs before assigning measurement marks or transferring elided speech endings.
   Verify full physical task continuations before clipping to a leaf.
   Keep parser fields stable.
4. Generate crossed controls independently with shrinking.
   Require exact intervals, first print, raw and coordinator results, SDK diagnostics, exits, repeat and no writes.
   Preserve prior source, 694 comparisons, 72 dual labels, 640 visible outcomes, 192 explicit prices, 130 documents and resource gates.
5. Sign only on combined success.
   Review the exact signed change and full cumulative range from `3127580` once.
   Hold on any surviving Bucket 1 issue.
   No change to Milestone 1, sealed sets, freeze, Security or release.

---

### Authorized source integration after `7244c73`

The maintainer authorized integration of the nine-file formatter patch with SHA-256 `c375c9efbe026c92e9e4ba7155dda3eb762d34c97bd6a61cf6f5883936065dbf`.
Verify all nine proposed hashes and retain the prior eleven grouped reports and the incomplete standalone observations.
The two added contexts each expose 96 wrong selections among 4,209 inputs on the signed parent.
Require zero wrong selections with actual competing endpoints, independent display and quotation controls, the full source checks and physical corpus replay before signing.

Use one read-only GPT-6.3 Astra Max reviewer session per checkpoint.
Require distinct substantive verdicts for the exact signed commits and cumulative range from the approved slice base.
Map byte-identical patch reuse and confirm full verbatim coverage.
Hold on any surviving in-scope defect without a review rerun.
The eleven separate Milestone 1 blockers remain in force before Milestone 3, either sealed set, Security or release.

---

### Milestone 3: Candidate Freeze, Holdout Reveal, Multi-Node Qualification, and Final Security Review

**Goal:** Prove installed-package behavior across all supported Node runtimes, evaluate the sealed holdout once, pass final code review and Codex Security review, and reach release readiness.

#### Slice 3A — Candidate Freeze and One-Time Holdout Reveal

1. Verify clean `git status` and valid Git commit signatures for all Milestone 1 and 2 commits.
2. Open the 24-case reserved holdout panel **once** against the frozen candidate.
3. Evaluate every holdout case against `docs/consumer-guide.md` and legitimate pinned Snapper behavior:
   - Any Bucket 1 failure (crash, spec violation, legitimate Snapper loss) requires one bounded fix + re-verification before proceeding.
   - Any case testing retired Tier 2 unescaped mixed `$10 ... 5$` English heuristics is recorded as out-of-spec per DEC-01/DEC-06 without reintroducing wordlists.

#### Slice 3B — Fresh Tarball Pack and Full Multi-Node Qualification

1. Build a fresh package tarball (`npm pack`) and install it into a clean isolated consumer directory:
   - Verify **zero** runtime npm dependencies (`package.json` + installed `node_modules` tree).
   - Verify package size, cold-start latency, and 130 physical OwlAPI + WebVOWL documents (check, format, normalize, repeat with 0 repeat writes).
2. Run `npm run check:qualification` and `npm run check:full` across all supported Windows Node lanes (`22.13.0`, `22.23.5`, `24.23.0`, `26.15.0`) and verify standalone corpus performance/memory budgets.

#### Slice 3C — Final Native Code Review Gate

1. Run final exact + cumulative native Codex review (`gpt-6.3-astra` Max, `windows.sandbox=mxc`) on the frozen candidate commit.
2. Independently verify the transcript contains 100% of the Git patch bytes for every changed file (including fixture files — do not accept partial fixture coverage).
3. Confirm zero unresolved Bucket 1 findings before starting Security.

#### Slice 3D — Final Codex Security Review (Strictly Sequential)

1. Start Codex Security scan **only after** Slice 3C is complete and clean.
2. Run Codex Security using `gpt-6.3-astra` at `max` effort (fallback `gpt-6.2-astra` at `max` effort only if blocked).
3. Resolve any genuine security finding, re-run affected tests + native code review + Security verification if code changed.
4. Confirm:
   - Working tree clean, all commits signed, no pushes performed.
   - Spent temporary scratch cleaned up (moved to Recycle Bin only if permanent deletion is blocked; Recycle Bin itself never emptied).
   - External precondition (`QUAL-EXT`: authentic pre-v5 historical release archives and retired 4.0.1 paired performance successor) documented accurately in release readiness notes.

---

## 6. Repository-Specific Pitfalls and Guardrails

1. **`mdast-util-from-markdown` parser parity:** Never emit custom `inlineMath` / `displayMath` nodes from `src/markdown-parser.js` or `src/markdown-inlines.js`; `test/markdown-parser.test.js` and `test/markdown-inlines.test.js` assert exact GFM `mdast` parity.
2. **`.dependency-cruiser.json` and `scripts/architecture.js`:**
   - `src/` must never import from `scripts/`, `test/`, or `devDependencies`, and must have zero circular imports (`runtime-cycles`).
   - Low-level scripts in `scripts/` (listed in `shared-tooling-stays-independent`) must never import high-level orchestrators (`pack`, `release-assets`, `verify-publication`, `verify`, etc.), and `scripts/` should have zero circular imports (`authoring-cycles`).
   - Every `.js` file under `src/` is staged into the npm tarball and validated against the dependency graph; delete obsolete files rather than leaving dead files behind.
3. **`.test-impact.json` synchronization:** Whenever files are added, renamed, or deleted in `src/`, `scripts/`, or `test/`, run `npm run graph:dependencies` and verify `npm run check:architecture` and `node --test test/affected-tests.test.js`.
4. **ESLint JSON identity rule (`npm run lint:json:identity`):** `eslint --max-warnings 0 src scripts test eslint.config.mjs` enforces `json-quality/no-json-stringify-identity`.
   Avoid `JSON.stringify` for identity digests unless justified with the repository's canonical serializer or explicit documented contract comment.
5. **Markdown self-formatting (`npm run check:markdown`):** Every `.md` file edited or created (including `docs/consumer-guide.md` and this plan) must obey one-sentence-per-line semantic line breaks and zero lint errors.
6. **`LICENSE` integrity check:** `scripts/verify.js` asserts the exact SHA-256 of `LICENSE` (`8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef`); never touch `LICENSE`.
7. **Clean tree for `npm pack` / architecture checks:** Untracked scratch files inside the repository root fail package inventory checks; put any temporary test scratch outside the repository (e.g., OS `tmpdir()`).
8. **Native review transcript verification:** Do not treat exit code `0` as a completed review; verify every modified file's full line range appears in the reviewer transcript.

---

## 7. Re-Plan Triggers (Stop and Re-Plan Rather Than Improvising)

Halt implementation and escalate for a targeted re-plan if any of the following occurs:

1. **Legitimate Snapper regression under DEC-01:** The closed lexical inline-math rule fails a legitimate mathematical expression or standard prefix-price sentence in the 130 real documents, the 2,361 GUM+mdreflow cases, or pinned checkout Snapper that cannot be resolved without adding an English wordlist.
2. **Invariance break across `markdown-printer.js`:** Metamorphic `fast-check` fuzzing uncovers a valid Markdown input where `scanInlineMath` changes its matched spans before vs. after `formatLayout` (indicating an actual printer mutation at a `$` boundary that cannot be fixed cleanly inside `markdown-printer.js`).
3. **Shared publication-history kernel conflict:** Unifying `scripts/publication-history.js` and `scripts/release-staging-evidence.js` reveals an intentional semantic difference between live admission and archived verification not documented in `docs/release-operations.md` or existing release tests.
4. **Architecture rule violation:** `npm run check:architecture` flags a cycle or forbidden boundary edge that requires splitting an existing `scripts/` module beyond `scripts/publication-history-verifier.js`.
5. **More than one follow-up review cycle per milestone:** If a milestone's single follow-up repair commit still returns Bucket 1 (in-spec) findings from native review, stop immediately rather than entering a third repair loop.
