// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sourceObservation } from "../scripts/formatter-oracle/consumer-observation.mjs";
import { gradePublicObservation } from "../scripts/formatter-oracle-contract.mjs";
import { expectedOracleDiagnostic } from "../scripts/formatter-oracle/diagnostic.mjs";
import { gradeRawMeasurement } from "../scripts/formatter-oracle/historical-sensitivity.mjs";
import { parse } from "../src/analysis.js";
import { loadConfiguration } from "../src/configuration.js";
import {
  processLogicalDocument,
  validateQualityResult,
} from "../src/quality.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";
import { replaceFirst } from "./helpers.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const review = JSON.parse(
  readFileSync(
    new URL("./fixtures/formatter-oracle/review-a56e2df.json", import.meta.url),
    "utf8",
  ),
);
const clauseOwnershipReplay = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/formatter-oracle/clause-ownership-replay.json",
      import.meta.url,
    ),
    "utf8",
  ),
).cases;

// RD-04 and DEC-06 let the author identify a literal prefix price
// when an unescaped postfix amount could close math.
// Apply the same source edit to both halves of an already labelled pair.
// Leave the frozen rows, their provenance, aliases and diagnostic lines intact.
function explicitPrice(item) {
  function escapeOpening(value) {
    assert.match(value, /\$(?:10|30).*\$/su, item.id);
    return replaceFirst(value, "$", "\\$");
  }
  return {
    ...item,
    input: escapeOpening(item.input),
    target: escapeOpening(item.target),
  };
}

// An unopposed pair protects everything inside. Escape its opener to
// check the independent prose outcome on the same routes.
async function assertPriceContrast(observer, item) {
  await assertOutcome(observer, { ...item, target: item.input, line: 0 });
  await assertOutcome(observer, explicitPrice(item));
}

async function assertOutcome(observer, item) {
  const rawItem = item.rawTarget ? { ...item, target: item.rawTarget } : item;
  let measured = await observer.observeRaw(rawItem);
  if (item.rawWrapLine) {
    const fused = expectedOracleDiagnostic("fused", 1, "sentence");
    const wrap = expectedOracleDiagnostic("wrap", item.rawWrapLine, "sentence");
    assert.deepEqual(measured.first.diagnostics, [fused, wrap], item.id);
    measured = {
      ...measured,
      first: { ...measured.first, diagnostics: [fused] },
    };
  }
  if (item.rawFindings) {
    // The raw lazy continuation may join without diagnosing a fused
    // sentence. The first printer supplies the explicit quote prefix.
    assert.equal(measured.status, "completed", item.id);
    assert.equal(measured.preserved, true, item.id);
    assert.deepEqual(
      measured.first,
      {
        output: rawItem.target,
        wouldReformat: rawItem.input !== rawItem.target,
        diagnostics: item.rawFindings,
      },
      item.id,
    );
    assert.deepEqual(
      measured.repeat,
      { output: rawItem.target, wouldReformat: false, diagnostics: [] },
      item.id,
    );
  } else {
    const raw = gradeRawMeasurement(rawItem, measured);
    assert.deepEqual(raw, { complete: true, failures: [] }, item.id);
  }
  const coordinator = await observer.observeCoordinator(item.input);
  assert.equal(coordinator.output, item.target, item.id);
  const sdk = gradePublicObservation(
    item,
    await observer.observeLogical(item),
    observer.context,
  );
  assert.deepEqual(
    sdk,
    { complete: true, failures: [], knownRepeatInput: true },
    item.id,
  );
}

test("the 23 reviewed clause ownership witnesses stay exact at each route", async (t) => {
  const observer = sourceObservation(root);
  assert.equal(clauseOwnershipReplay.length, 23);
  assert.equal(new Set(clauseOwnershipReplay.map(({ id }) => id)).size, 23);
  const prices = new Set([
    "exact-06a",
    "exact-06b-degrees",
    "exact-06b-hours",
    "exact-07a",
    "exact-07b",
  ]);
  const paired = new Set([
    "exact-01",
    "exact-05",
    "cumulative-02",
    "cumulative-04",
  ]);
  for (const item of clauseOwnershipReplay)
    await t.test(item.id, () =>
      paired.has(item.id)
        ? assertPriceContrast(observer, item)
        : assertOutcome(
            observer,
            prices.has(item.id) ? explicitPrice(item) : item,
          ),
    );
});

test("the selective recovery inventory preserves the frozen product outcomes", async (t) => {
  const { cases, existingControls, excludedExploratory } = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/formatter-oracle/selective-recovery.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.equal(
    cases.filter(({ admission }) => admission === "required").length,
    22,
  );
  assert.equal(
    cases.filter(({ admission }) => admission === "control").length,
    7,
  );
  assert.equal(
    cases.filter(({ admission }) => admission === "outer-curly").length,
    8,
  );
  assert.equal(cases.length, 37);
  assert.equal(cases.filter(({ group }) => group === "dollar").length, 22);
  assert.equal(cases.filter(({ group }) => group === "quotation").length, 15);
  assert.equal(existingControls.length, 9);
  assert.equal(excludedExploratory.length, 7);
  const allIds = [
    ...cases.map(({ id }) => id),
    ...existingControls.map(({ id }) => id),
    ...excludedExploratory,
  ];
  assert.equal(new Set(allIds).size, allIds.length);
  const replayIds = new Set(clauseOwnershipReplay.map(({ id }) => id));
  const replayInputs = new Set(clauseOwnershipReplay.map(({ input }) => input));
  for (const { fixtureId } of existingControls)
    assert.ok(replayIds.has(fixtureId), fixtureId);
  assert.equal(
    new Set(existingControls.map(({ fixtureId }) => fixtureId)).size,
    9,
  );
  assert.equal(new Set(cases.map(({ input }) => input)).size, cases.length);
  for (const { id, input } of cases) assert.ok(!replayInputs.has(input), id);

  const observer = sourceObservation(root);
  const prices = new Set(["exact-03", "exact-05", "cumulative-05"]);
  for (const group of ["dollar", "quotation"]) {
    await t.test(group, async (groupTest) => {
      for (const item of cases.filter((entry) => entry.group === group)) {
        await groupTest.test(item.id, () => {
          if (item.id === "exact-02b" || item.id === "cumulative-03")
            return assertPriceContrast(observer, item);
          // The two stop-free pairs tie. The earlier one spans cm and (.
          if (item.id === "exact-04")
            return assertOutcome(observer, {
              ...item,
              rawTarget:
                "Compute $2  /  n^2.\nUse f(n)$cm and ($a  +  b$)kg.\n",
              target: "Compute $2 / n^2.\nUse f(n)$cm and ($a + b$)kg.\n",
            });
          // With the price explicitly literal, both separable stops
          // precede independent imperatives. The attached !Buy stays blocked.
          if (item.id === "cumulative-03-control")
            return assertOutcome(
              observer,
              explicitPrice({
                ...item,
                target: "Shirts: $10 (S/M/L)!\nBuy now.\nSave 5$.\n",
              }),
            );
          return assertOutcome(
            observer,
            prices.has(item.id) ? explicitPrice(item) : item,
          );
        });
      }
    });
  }
});

test("the 15 approved money and formula repairs pass independently at each route", async () => {
  const observer = sourceObservation(root);
  assert.equal(review.cases.length, 15);
  const paired = new Set(["06", "07", "10a", "10b", "11", "12"]);
  for (const { id, input, expected } of review.cases) {
    // Both pairs are stop-free. The nonnumeric cm pair wins.
    if (id === "review-a56e2df/03") {
      await assertOutcome(observer, {
        id,
        input,
        rawTarget: input,
        target: "Compute $2 (x), x ∈ (0, 1)$cm for 5$.\n",
        line: 0,
      });
      continue;
    }
    const check = paired.has(id.split("/").at(-1))
      ? assertPriceContrast
      : assertOutcome;
    await check(observer, {
      id,
      input,
      target: expected.output,
      line: expected.sentenceDiagnostics[0]?.[1] ?? 0,
    });
  }
});

test("monetary boundaries and mathematical annotations use distinct evidence", async (t) => {
  const observer = sourceObservation(root);
  const cases = new Map();
  for (const [id, input, target, line = 0, rawWrapLine] of [
    [
      "formula-prose-like-note",
      "Compute $2(x - y). First!Next. End tokens$.\n",
    ],
    ["formula-numeric-label", "Compute $2  (3x - 4y). Example 6$.\n"],
    ["formula-nested-calls", "Compute $2  (sin(x) + cos(y)). Case 2$.\n"],
    ["formula-related-calls", "Compute $2  +  sin(x) = cos(y). Case 2$.\n"],
    [
      "formula-text-argument",
      "Compute $2  +  \\text{net income} = x. Case 2$.\n",
    ],
    ["modular-term", "Compute $2  /  k! modulo 7$.\n"],
    ["unit-after-relation", "Compute $2 (x), x ∈ (0, 1)$kg for 5$.\n"],
    [
      "charge-and-time",
      "Price: $10 + delivery (24hrs). Wait!Next. I paid 7$.\n",
      undefined,
      1,
    ],
    [
      "single-character-price-note",
      "Price: $30 ［税］. Yes!Next. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "later-independent-amount",
      "Only $10 (tax + fees). Save 5$.\n",
      "Only $10 (tax + fees).\nSave 5$.\n",
    ],
    [
      "qualified-amount",
      "Only $10 (12oz). Save 5$.\n",
      "Only $10 (12oz).\nSave 5$.\n",
    ],
    [
      "qualified-amount-with-tail",
      "Try it for $10 (24h). Save 5$ today.\n",
      "Try it for $10 (24h).\nSave 5$ today.\n",
    ],
    [
      "imperative-equality",
      "Only $10! Buy 2 = 18$.\n",
      "Only $10!\nBuy 2 = 18$.\n",
    ],
    [
      "imperative-relation",
      "Only $10! Buy 2 → save another 5$.\n",
      "Only $10!\nBuy 2 → save another 5$.\n",
    ],
    [
      "price-column-diagnostic",
      "Price: $10 | Size: s ∈ {S, M}. Wait!Next. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "price-column-before-formula",
      "Price: $10 | Quantity: n ∈ {1, 2, 3}. Use (1)$x  +  y$.\n",
      "Price: $10 | Quantity: n ∈ {1, 2, 3}.\nUse (1)$x  +  y$.\n",
    ],
    ["factorial-product", "Compute $2x! sin 2x  =  y$.\n"],
    ["factorial-numeric-argument", "Compute $2  /  n! log 10 = y. Case 2$.\n"],
    ["membership-bar-power", "Compute $2  |n: n ∈ S|^2  =  8. Case 2$.\n"],
    ["membership-bar-definition", "Compute $2  |  n: n ∈ {2,4,6}. Case 2$.\n"],
    ["annotated-polynomial", "Compute $2  (3x - 4y - 5z). Case 2$.\n"],
    ["annotated-grouped-ratio", "Compute $2  (3x / 4y). Case 2$.\n"],
    ["annotated-repeated-variable", "Compute $2  (3x - 4x). Case 2$.\n"],
    [
      "mixed-unit-price-note",
      "Price: $10 (30m - 1h). Use (1)$x  +  y$.\n",
      "Price: $10 (30m - 1h).\nUse (1)$x  +  y$.\n",
    ],
    [
      "parenthesized-plural",
      "Price: $10 + service fee(s). Save 5$.\n",
      "Price: $10 + service fee(s).\nSave 5$.\n",
    ],
    [
      "parenthesized-plural-with-diagnostic",
      "Price: $10 + service fee(s). Wait!Next. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "implicit-function-product",
      "Compute $2  +  x sin(t) = y cos(t). Case 2$.\n",
    ],
    ["composed-function-call", "Compute $2  +  sin cos(x) = y. Case 2$.\n"],
    ["grouped-equation-reference", "Compute $2  (3x - 4y). See Eq. 3$.\n"],
    [
      "rate-membership-field",
      "Rate: $10/month | n: n ∈ {1, 2, 3}. Use (1)$x  +  y$.\n",
      "Rate: $10/month | n: n ∈ {1, 2, 3}.\nUse (1)$x  +  y$.\n",
    ],
    [
      "rate-membership-diagnostic",
      "Rate: $10/month | n: n ∈ {1, 2, 3}. Wait!Next. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "rate-ending-exclamation",
      "Only $10/h! Book 2 → save another 5$.\n",
      "Only $10/h!\nBook 2 → save another 5$.\n",
    ],
    [
      "scalar-range-price-note",
      "Adjustable stand: $10 (0°-90°). Save 5$.\n",
      "Adjustable stand: $10 (0°-90°).\nSave 5$.\n",
    ],
    [
      "time-range-price-note",
      "Only $10 (1h - 2h). Save 5$.\n",
      "Only $10 (1h - 2h).\nSave 5$.\n",
    ],
    [
      "scoped-membership-reference-with-unit",
      "Use $2  | n: n ∈ S. See f(n)$m/s^2. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "scoped-membership-reference-phrase-with-unit",
      "Use $2  | n: n ∈ S. See also f(n)$m/s^2. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "price-plural-before-independent-formula",
      "Price: $10 + log file(s). Wait!Next. Use (1)$x  +  y$.\n",
      undefined,
      1,
    ],
    [
      "price-size-before-independent-formula",
      "Price: $10 + extra size L shirt(s). Wait!Next. Use (1)$x  +  y$.\n",
      undefined,
      1,
    ],
    ["factorial-unnamed-function", "Compute $2x! erf 2x  =  y$.\n"],
    ["symbolic-angle-multiplier", "Compute $2π  (90° - 45°). Case 2$.\n"],
    ["indexed-angle-coefficient", "Compute $2  (3θ₁ - 45°). Case 2$.\n"],
    [
      "rate-before-short-sentence",
      "Rate: $10/h (cash). Book Now. 5$ deposit.\n",
      "Rate: $10/h (cash).\nBook Now.\n5$ deposit.\n",
    ],
    ["reference-after-quotient", "Compute $2/n^2  +  x. See Eq. 3$.\n"],
    ["compound-factorial-product", "Compute $2x! sin 2πx  =  0$.\n"],
    ["paired-unknown-functions", "Compute $2  +  erf x  =  erfc y. Case 2$.\n"],
    ["unit-equation", "Compute $2kg  +  3kg = 5kg. Case 2$.\n"],
    [
      "numeric-function-equation",
      "Compute $2  +  log 10 = log 1000. Example 2$.\n",
    ],
    [
      "rate-before-attached-call",
      "Rate: $10/month | n: n ∈ S. Use f(n)$x  +  y$.\n",
    ],
    [
      "rate-before-exterior-call",
      "Rate: $10/month | n: n ∈ {S, M}. Use f(n)$x  +  y$.\n",
      "Rate: $10/month | n: n ∈ {S, M}.\nUse f(n)$x  +  y$.\n",
    ],
    [
      "coefficient-like-price",
      "Only $10k! Buy 2x → save another 5$.\n",
      "Only $10k!\nBuy 2x → save another 5$.\n",
    ],
    [
      "rate-before-imperative",
      "Only $10/h! Log 2 → save another 5$.\n",
      "Only $10/h!\nLog 2 → save another 5$.\n",
    ],
    [
      "subscripted-price-note",
      "Vitamin packs: $10 (B₆/B₁₂). Wait!Next. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "angle-note-before-price-caption",
      "Adjustable stand: $10 (0°-90°). Case 5$ extra.\n",
      "Adjustable stand: $10 (0°-90°).\nCase 5$ extra.\n",
    ],
    [
      "numbered-equation-reference",
      "Compute $2  (3x - 4y). Equation No. 2$.\n",
    ],
    ["numbered-step-reference", "Compute $2  (3x - 4y). Step 2$.\n"],
    [
      "ordinary-time-abbreviation",
      "Price: $10 + tax (1). Wait a sec. 5$ deposit.\n",
      "Price: $10 + tax (1).\nWait a sec. 5$ deposit.\n",
    ],
    [
      "rate-comma-membership-fused",
      "Rate: $10/month, n ∈ {1, 2, 3}. Wait!Next. Use (1)$x  +  y$.\n",
      undefined,
      1,
    ],
    [
      "price-range-before-attached-call",
      "Price: $10 (1h - 2h). Use f(x)$x  +  y$.\n",
      "Price: $10 (1h - 2h).\nUse f(x)$x  +  y$.\n",
    ],
    [
      "price-column-before-caption",
      "Rate: $10/month | n: n ∈ {1, 2, 3}. Save 5$.\n",
      "Rate: $10/month | n: n ∈ {1, 2, 3}.\nSave 5$.\n",
    ],
    [
      "standalone-amount-after-membership-field",
      "Price: $10 | Size: s ∈ {S, M}. 5$ discount.\n",
      "Price: $10 | Size: s ∈ {S, M}.\n5$ discount.\n",
    ],
    ["indexed-power", "Compute $2  x₁^2 = 8. Extra terms$.\n"],
    ["indexed-implicit-product", "Compute $2 x₁  +  3 x₂$.\n"],
    ["factorial-tex-relation", "Compute $2x! sin 2x  \\leq  1$.\n"],
    ["factorial-congruence", "Compute $2x! sin 2x  ≡  0$.\n"],
    ["factorial-uppercase-name", "Compute $2x! SIN 2x  =  0$.\n"],
    ["factorial-symbolic-function", "Compute $2x! F 2x  =  0$.\n"],
    ["factorial-with-dual-use-variable", "Compute $2n! f 2m  =  y$.\n"],
    ["grouped-uppercase-functions", "Compute $2  (Log x - Log y). Case 2$.\n"],
    ["grouped-unlisted-functions", "Compute $2  (erf x + erfc x). Case 2$.\n"],
    [
      "abbreviated-reference-phrase",
      "Compute $2  (3x - 4y). Refer to Eq. 2$.\n",
    ],
    [
      "dimensional-annotation",
      "Compute $2  (30° - 45°). Case 2$ is the answer.\n",
    ],
    ["bound-denominator", "Compute $2/n^2  | n: n ∈ {1, 2, 3}. See Eq. 3$.\n"],
    [
      "quotient-call-before-unit",
      "Use $2/n,  n ∈ S. See f(n)$m/s^2. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "quotient-equality-before-unit",
      "Use $2/x,  x = 1. See f(x)$cm. I paid 5$.\n",
      "Use $2/x,  x = 1. See f(x)$cm.\nI paid 5$.\n",
    ],
    [
      "superscript-unit",
      "Use $2  | n: n ∈ S. See f(n)$m². I paid 5$.\n",
      "Use $2  | n: n ∈ S. See f(n)$m².\nI paid 5$.\n",
    ],
    ["attached-unit-with-prose", "Use $2  | n: n ∈ S. See f(n)$min for 5$.\n"],
    [
      "complete-formula-after-competing-unit-prefix",
      "Price: $10 | n: n ∈ {1, 2, 3}. Use f(n)$m/n  =  2$.\n",
      "Price: $10 | n: n ∈ {1, 2, 3}.\nUse f(n)$m/n  =  2$.\n",
    ],
    [
      "rate-before-formula-close-and-period",
      "Rate: $5/h. Use (1)$-2  (3x - 4y). See f(x)$.\n",
      "Rate: $5/h.\nUse (1)$-2  (3x - 4y). See f(x)$.\n",
    ],
    ["escaped-amount-operand", "Use $2  +  x + \\$5. See f(x)$cm for 5$.\n"],
    [
      "itemized-price-equality",
      "Phone: $10 + \\$2 sales tax = \\$12. Case 5$ extra.\n",
      "Phone: $10 + \\$2 sales tax = \\$12.\nCase 5$ extra.\n",
    ],
    [
      "fee-with-local-symbol",
      "Shipping: $10 + \\$5 (zone A). Save 5$ today.\n",
      "Shipping: $10 + \\$5 (zone A).\nSave 5$ today.\n",
    ],
    [
      "mixed-unit-price-range",
      "Price: $10 (30m - 1hr). Save 5$ today.\n",
      "Price: $10 (30m - 1hr).\nSave 5$ today.\n",
    ],
    [
      "price-caption-soft-continuation",
      "Adjustable stand: $10 (0°-90°). Case 5$\nextra.\n",
      "Adjustable stand: $10 (0°-90°).\nCase 5$ extra.\n",
      0,
      2,
    ],
    ["symbolic-host-in-colon-field", "Compute: $2  (3x - 4y). Example 6$.\n"],
    ["isolated-terminal-factorials", "Compute $2! n!$.\n"],
    ["approximate-symbolic-application", "Compute $2x! erf 2x  ≈  f(x)$.\n"],
    ["amount-like-right-coefficient", "Compute $2x! erf 2k  =  0$.\n"],
    [
      "dimensional-abbreviated-clause",
      "Compute $2  (30° - 45°). See Eq. 3$.\n",
    ],
    ["ordinary-math-caption", "Compute $2  (3x - 4y). Result 3$.\n"],
    [
      "complete-equation-reference-phrase",
      "Compute $2  +  erf x  =  erfc y. Proof in Section 2$.\n",
    ],
    [
      "rate-before-measured-command",
      "Only $10/h! Log 2h → save another 5$.\n",
      "Only $10/h!\nLog 2h → save another 5$.\n",
    ],
    [
      "quantity-qualifier-introduced-in-prose",
      "The stand costs $10 (0°-90°). Case 5$ extra.\n",
      "The stand costs $10 (0°-90°).\nCase 5$ extra.\n",
    ],
    [
      "textual-qualifier-introduced-in-prose",
      "A chair costs $10 (cash/credit). Table 5$ extra.\n",
      "A chair costs $10 (cash/credit).\nTable 5$ extra.\n",
    ],
    [
      "plural-price-caption",
      "Price: $10 + service fee(s). Case 5$ extra.\n",
      "Price: $10 + service fee(s).\nCase 5$ extra.\n",
    ],
    [
      "dimensional-call-with-compound-suffix",
      "Use $2  | n: n ∈ S. See f(n)$m/s^2 (at noon). Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "dimensional-call-with-unlisted-denominator",
      "Use $2  | n: n ∈ S. See f(n)$kg/mol. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "quotient-call-with-nested-unit-power",
      "Use $2/x,  x = 1. See f(x)$V/Hz^{1/2}. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "textual-rate-before-competing-expression",
      "Rate $10/month | n: n ∈ {1, 2, 3}. Use f(n)$m  n  =  2$.\n",
      "Rate $10/month | n: n ∈ {1, 2, 3}.\nUse f(n)$m  n  =  2$.\n",
    ],
    [
      "indexed-price-label-before-bang",
      "Vitamin packs: $10 B₆! One box = 5$.\n",
      "Vitamin packs: $10 B₆!\nOne box = 5$.\n",
    ],
    ["symbolic-host-after-colon", "Compute: $2  (3x - 4y). Example 6$.\n"],
    ["isolated-factorials", "Compute $2! n!$.\n"],
    ["approximate-factorial-application", "Compute $2x! erf 2x  ≈  f(x)$.\n"],
    ["amount-like-symbolic-coefficient", "Compute $2x! erf 2k  =  0$.\n"],
    [
      "numeric-factorial-tex-relation",
      "Compute $2/n! log 10 \\leq 1. Case 2$.\n",
    ],
    [
      "dimensional-abbreviated-reference",
      "Compute $2  (30° - 45°). See Eq. 3$.\n",
    ],
    [
      "numbered-section-reference-phrase",
      "Compute $2  +  erf x  =  erfc y. Proof in Section 2$.\n",
    ],
    [
      "rate-before-measured-imperative",
      "Only $10/h! Log 2h → save another 5$.\n",
      "Only $10/h!\nLog 2h → save another 5$.\n",
    ],
    [
      "currency-qualifier-without-colon",
      "The stand costs $10 (0°-90°). Case 5$ extra.\n",
      "The stand costs $10 (0°-90°).\nCase 5$ extra.\n",
    ],
    [
      "textual-currency-qualifier",
      "A chair costs $10 (cash/credit). Table 5$ extra.\n",
      "A chair costs $10 (cash/credit).\nTable 5$ extra.\n",
    ],
    [
      "plural-currency-qualifier",
      "Price: $10 + service fee(s). Case 5$ extra.\n",
      "Price: $10 + service fee(s).\nCase 5$ extra.\n",
    ],
    [
      "spelled-rate-before-competing-expression",
      "Rate $10/month | n: n ∈ {1, 2, 3}. Use f(n)$m  n  =  2$.\n",
      "Rate $10/month | n: n ∈ {1, 2, 3}.\nUse f(n)$m  n  =  2$.\n",
    ],
    [
      "indexed-product-before-instruction",
      "Vitamin packs: $10 B₆! One box = 5$.\n",
      "Vitamin packs: $10 B₆!\nOne box = 5$.\n",
    ],
    [
      "compound-unit-with-prose-qualifier",
      "Use $2  | n: n ∈ S. See f(n)$m/s^2 (at noon). Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "compound-unit-without-predeclared-denominator",
      "Use $2  | n: n ∈ S. See f(n)$kg/mol. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
    [
      "unit-and-exterior-stop-after-quotient",
      "Use $2/x,  x = 1. See f(x)$V/Hz^{1/2}. Alpha!Beta. I paid 5$.\n",
      undefined,
      1,
    ],
  ]) {
    const expected = { target: target ?? input, line, rawWrapLine };
    const prior = cases.get(input);
    if (prior) {
      assert.deepEqual(prior.expected, expected, id);
      prior.aliases.push(id);
    } else {
      cases.set(input, { expected, aliases: [id] });
    }
  }
  const mixedPrices = new Set([
    "later-independent-amount",
    "imperative-equality",
    "imperative-relation",
    "coefficient-like-price",
    "parenthesized-plural",
    "rate-ending-exclamation",
    "scalar-range-price-note",
    "angle-note-before-price-caption",
    "price-caption-soft-continuation",
    "quantity-qualifier-introduced-in-prose",
    "time-range-price-note",
    "rate-before-short-sentence",
    "rate-before-imperative",
    "ordinary-time-abbreviation",
    "price-column-before-caption",
    "standalone-amount-after-membership-field",
    "itemized-price-equality",
    "fee-with-local-symbol",
    "mixed-unit-price-range",
    "rate-before-measured-command",
    "textual-qualifier-introduced-in-prose",
    "plural-price-caption",
    "indexed-price-label-before-bang",
  ]);
  const paired = new Set([
    "charge-and-time",
    "single-character-price-note",
    "qualified-amount",
    "qualified-amount-with-tail",
    "price-column-diagnostic",
    "parenthesized-plural-with-diagnostic",
    "rate-membership-diagnostic",
    "subscripted-price-note",
  ]);
  // The right pair either has no stop or ties on operator evidence
  // and starts without a number. Only the printer collapses exposed gaps.
  const exposed = new Set([
    "scoped-membership-reference-with-unit",
    "scoped-membership-reference-phrase-with-unit",
    "quotient-call-before-unit",
    "superscript-unit",
    "attached-unit-with-prose",
    "escaped-amount-operand",
    "dimensional-call-with-compound-suffix",
    "quotient-call-with-nested-unit-power",
  ]);
  for (const [input, { expected, aliases }] of cases) {
    const id = "dollar-repair/" + aliases.join(",");
    if (paired.has(aliases[0])) {
      await t.test(id, () =>
        assertPriceContrast(observer, { id, input, ...expected }),
      );
      continue;
    }
    if (exposed.has(aliases[0])) {
      const rawTarget = [
        "escaped-amount-operand",
        "quotient-call-with-nested-unit-power",
      ].includes(aliases[0])
        ? input.replace(". See", ".\nSee")
        : input;
      await t.test(id, () =>
        assertOutcome(observer, {
          id,
          input,
          rawTarget,
          target: rawTarget.replaceAll("  ", " "),
          line: 0,
        }),
      );
      continue;
    }
    const item = { id, input, ...expected };
    await t.test(id, () =>
      assertOutcome(
        observer,
        aliases.some((alias) => mixedPrices.has(alias))
          ? explicitPrice(item)
          : item,
      ),
    );
  }
});

test("price field and mathematical evidence survive editable continuations", async () => {
  const observer = sourceObservation(root);
  const cases = new Map();
  for (const [id, prefix, body, target] of [
    [
      "angle-price",
      "Price:",
      "\\$10 (0°-90°). Case 5$ extra.",
      "Price: \\$10 (0°-90°).\nCase 5$ extra.\n",
    ],
    [
      "escaped-fee",
      "Shipping:",
      "\\$10 + \\$5 (zone A). Save 5$ today.",
      "Shipping: \\$10 + \\$5 (zone A).\nSave 5$ today.\n",
    ],
    [
      "price-field",
      "Rate:",
      "$10/month | n: n ∈ S. Use f(n)$m/n = 2$.",
      "Rate: $10/month | n: n ∈ S. Use f(n)$m/n = 2$.\n",
    ],
    [
      "symbolic-group",
      "Compute:",
      "$2  (3x - 4y). Case 2$.",
      "Compute: $2  (3x - 4y). Case 2$.\n",
    ],
    [
      "symbolic-binder",
      "Use:",
      "$2  | n: n ∈ S. See f(n)$m/s^2. Alpha!Beta. I paid 5$.",
      "Use: $2 | n: n ∈ S. See f(n)$m/s^2. Alpha!Beta. I paid 5$.\n",
    ],
    [
      "symbolic-binder-escaped",
      "Use:",
      "$2  | n: n ∈ S. See f(n)$m/s^2. Alpha!Beta. I paid 5\\$.",
      undefined,
    ],
    [
      "parenthesized-rate",
      "Adjustable stand:",
      "\\$10 (0°-90°). Case 5$ extra.",
      "Adjustable stand: \\$10 (0°-90°).\nCase 5$ extra.\n",
    ],
  ]) {
    for (const [opening, gap] of [
      ["space", " "],
      ["lf", "\n"],
      ["crlf", "\r\n"],
    ]) {
      for (const [closing, suffix] of [
        ["space", " "],
        ["lf", "\n"],
      ]) {
        const alias = id + "/" + opening + "/" + closing;
        const input =
          prefix +
          gap +
          body.replace(/\$ (?=extra\.|today\.)/u, "$" + suffix) +
          "\n";
        const line = target ? 0 : opening === "space" ? 1 : 2;
        const prior = cases.get(input);
        if (prior) {
          assert.equal(prior.target, target ?? input);
          assert.equal(prior.line, line);
          prior.aliases.push(alias);
        } else {
          cases.set(input, {
            input,
            target: target ?? input,
            line,
            aliases: [alias],
          });
        }
      }
    }
  }
  assert.equal(cases.size, 30);
  for (const item of cases.values()) {
    item.id = "opening-field/" + item.aliases.join(",");
    const coordinator = await observer.observeCoordinator(item.input);
    const observed = await observer.observeLogical(item);
    if (!item.line) {
      assert.equal(coordinator.output, item.target, item.id);
      assert.deepEqual(
        gradePublicObservation(item, observed, observer.context),
        { complete: true, failures: [], knownRepeatInput: true },
        item.id,
      );
      continue;
    }
    const again = await observer.observeCoordinator(coordinator.output);
    assert.equal(again.output, coordinator.output, item.id);
    const fused = expectedOracleDiagnostic(
      "fused",
      item.line,
      "sentence",
      "docs/sentence-example.md",
      "info",
    );
    const layout = expectedOracleDiagnostic(
      "layout",
      1,
      "formatter",
      "docs/sentence-example.md",
    );
    const target = item.input.replaceAll("\r\n", "\n");
    for (const [pass, result] of Object.entries(observed)) {
      const needsLayout = pass === "check" && item.input !== target;
      assert.equal(result.status, "completed", item.id);
      assert.equal(
        result.output,
        pass === "check" ? item.input : target,
        item.id,
      );
      assert.equal(result.exitCode, Number(needsLayout), item.id);
      assert.deepEqual(result.writes, [], item.id);
      assert.deepEqual(
        result.diagnostics,
        needsLayout ? [layout, fused] : [fused],
        item.id,
      );
    }
    assert.deepEqual(
      Object.keys(observed),
      ["check", "format", "repeat", "recheck"],
      item.id,
    );
  }
});

test("local formula ownership survives independent price and prose boundaries", async (t) => {
  const observer = sourceObservation(root);
  const mixedPrices = new Set([
    "voltage-range-in-amount",
    "degree-range-in-amount",
    "unlabeled-rate-before-independent-amount",
    "itemized-charge-with-unit-total",
    "quantity-alternatives-in-price",
    "compound-temperature-units-in-price",
  ]);
  for (const [id, input, target = input, line = 0] of [
    [
      "terminal-formula-after-rate",
      "Rate: $5/h. Alpha!Beta. Use (1)$-2  +  3. See f(x)$.\n",
      undefined,
      1,
    ],
    ["indexed-power-before-note", "Compute $2  x₁^2. Extra terms$.\n"],
    ["factorial-application-on-both-sides", "Compute $2x! sin 2x = cos x$.\n"],
    [
      "escaped-operand-in-equation",
      "Compute: $2  +  \\$5(1+r) = y. Case 2$.\n",
    ],
    ["formula-before-each", "Compute $2  (3x - 4y). Case 2$ each time.\n"],
    [
      "voltage-range-in-amount",
      "Only $10 (110V-220V). Save 5$ now.\n",
      "Only $10 (110V-220V).\nSave 5$ now.\n",
    ],
    [
      "degree-range-in-amount",
      "Price: $10 (0°-90°). Protective Case 5$ more.\n",
      "Price: $10 (0°-90°).\nProtective Case 5$ more.\n",
    ],
    [
      "nonstandard-rate-unit",
      "Rate: $10/night, n = 3. Use f(n)$x  +  y$.\n",
      "Rate: $10/night, n = 3.\nUse f(n)$x  +  y$.\n",
    ],
    ["explicit-quote-prefix", "> Price: $10/month\n> Use (1)$x  +  y$.\n"],
    [
      "signed-price-after-blocking-diagnostic",
      "Rate: $5/h. Alpha!Beta. Discount ($-5).\n",
      undefined,
      1,
    ],
    [
      "dimensional-reference-phrase",
      "Compute $2  (30° - 45°). See Equation 2$.\n",
    ],
    [
      "quotient-in-labeled-formula",
      "Compute: $2/n,  n = 3. Case 2$ each time.\n",
    ],
    [
      "unlabeled-rate-before-independent-amount",
      "Tiles cost $10/m^2 + tax. Save 5$ today.\n",
      "Tiles cost $10/m^2 + tax.\nSave 5$ today.\n",
    ],
    [
      "itemized-charge-with-unit-total",
      "Phone: $10 + \\$2 tax = \\$12. Save 5$ today.\n",
      "Phone: $10 + \\$2 tax = \\$12.\nSave 5$ today.\n",
    ],
    [
      "quantity-alternatives-in-price",
      "Adapter: $10 (110V/220V). Save 5$ today.\n",
      "Adapter: $10 (110V/220V).\nSave 5$ today.\n",
    ],
    [
      "compound-temperature-units-in-price",
      "Heater: $10 (30°C-60°C). Save 5$ today.\n",
      "Heater: $10 (30°C-60°C).\nSave 5$ today.\n",
    ],
  ]) {
    const item = { id, input, target, line };
    await t.test(id, () =>
      assertOutcome(observer, mixedPrices.has(id) ? explicitPrice(item) : item),
    );
  }
});

test("quotation, price and formula ownership preserve the six reviewed outcomes", async (t) => {
  const observer = sourceObservation(root);
  const cases = [
    {
      id: "textual-size-note",
      input: "Shirts: $10 (2T-4T or S). Hurry!Sale ends today. Save 5$.\n",
      line: 1,
    },
    {
      id: "rate-and-itemized-total",
      input: "Rate: \\$10/night, 2 × \\$10 = \\$20. Save 5$ today.\n",
      target: "Rate: \\$10/night, 2 × \\$10 = \\$20.\nSave 5$ today.\n",
      line: 0,
    },
    {
      id: "symbolic-denominator-with-reference",
      input: "Compute $2/m^2  +  x. See Equation 2$ each time.\n",
      line: 0,
    },
    {
      id: "dimensional-division-with-result",
      input: "Compute $2  (3V / 4A). Result 2$.\n",
      line: 0,
    },
    {
      id: "symbolic-host-with-escaped-total",
      input: "Compute $2x  +  \\$5 tax = \\$7. See Equation 2$.\n",
      line: 0,
    },
    {
      id: "padded-tex-close-before-citation",
      input: "He wrote ``Come here. Bring the book ''.¹\n",
      line: 0,
    },
  ];
  for (const item of cases) {
    await t.test(item.id, () =>
      item.id === "textual-size-note"
        ? assertPriceContrast(observer, { ...item, target: item.input })
        : assertOutcome(observer, {
            ...item,
            target: item.target ?? item.input,
          }),
    );
  }
});

test("escaped prices and unescaped degree expressions use the same rules in every sentence", async (t) => {
  const observer = sourceObservation(root);
  const cases = [
    ["The stand costs", "0°-90°", "Case", " extra"],
    ["A chair costs", "cash/credit", "Table", " extra"],
  ];
  for (const label of ["Case", "Table"]) {
    for (const suffix of ["", " extra"]) {
      cases.push(
        ["It costs", "0°-90°", label, suffix],
        ["It costs", "cash/credit", label, suffix],
      );
    }
  }
  const literals = new Set();
  for (const [prefix, detail, label, suffix] of cases) {
    const head = prefix + " $10 (" + detail + ").";
    const tail = label + " 5$" + suffix + ".\n";
    const input = head + " " + tail;
    await t.test(input.trimEnd(), () =>
      assertOutcome(
        observer,
        explicitPrice({
          id: "scoped-price-note",
          input,
          target: head + "\n" + tail,
          line: 0,
        }),
      ),
    );
    if (detail === "0°-90°") {
      for (const governor of [prefix, "Compute"])
        literals.add(governor + " $10 (" + detail + "). " + tail);
    }
  }
  // The pair is unopposed regardless of the governor or the slash operands.
  for (const prefix of ["Compute", "It costs"]) {
    const head = prefix + " $10 (cash/credit).";
    const tail = "Table 5$ extra.\n";
    await t.test("payment alternative after " + prefix, () =>
      assertOutcome(observer, {
        id: "opposing-note-reading",
        input: head + " " + tail,
        target: head + " " + tail,
        line: 0,
      }),
    );
    literals.add(prefix + " $10 (c/d). " + tail);
  }
  for (const input of new Set([
    ...literals,
    "It costs $10 (0°-90°).\nCase 5$.\n",
    "Compute $10 (0°-90°). Case 5$ extra.\n",
    "Compute: $2/n,  n = 3. Case 2$ each time.\n",
    "It costs $10 (3x - 4y). Table 5$.\n",
  ])) {
    await t.test(input.trimEnd(), () =>
      assertOutcome(observer, {
        id: "opposing-note-reading",
        input,
        target: input,
        line: 0,
      }),
    );
  }
});

test("literal expressions keep independent diagnostics and sentence edits visible", async () => {
  const observer = sourceObservation(root);
  const outsideProse =
    "Calculate $10 (cash/credit) for tiles!Offer ends today. Case 5$ extra.\n";
  await assertPriceContrast(observer, {
    id: "attached-prose-after-complete-operand",
    input: outsideProse,
    target: outsideProse,
    line: 1,
  });
  const unresolved = "Compute $2  (3V / 4A).  Save 7$. Next.\n";
  assert.equal(
    formatSentences(unresolved, parse(unresolved)),
    "Compute $2  (3V / 4A).  Save 7$.\nNext.\n",
  );
  assert.equal(
    (await observer.observeCoordinator(unresolved)).output,
    "Compute $2  (3V / 4A).  Save 7$.\nNext.\n",
  );
  for (const [sign, suffix, lines] of [
    ["$", "", [3]],
    ["$", " extra", [3]],
    ["\\$", "", [1, 3]],
    ["\\$", " extra", [1, 3]],
  ]) {
    const input =
      "It costs " +
      sign +
      "10 (0°-90°). Case 5$" +
      suffix +
      ".\n\nHurry!Sale.\n";
    const split = sign === "\\$";
    const target = split ? input.replace(". Case", ".\nCase") : input;
    assert.equal(formatSentences(input, parse(input)), target);
    assert.deepEqual(
      auditSentenceLayout(input, parse(input)),
      lines.map((line) =>
        expectedOracleDiagnostic(
          "fused",
          line,
          "sentence",
          undefined,
          line === 1 ? "error" : "info",
        ),
      ),
    );
    const passes = await observer.observeLogical({
      id: "independent-fused",
      input,
    });
    assert.deepEqual(Object.keys(passes), [
      "check",
      "format",
      "repeat",
      "recheck",
    ]);
    const path = "docs/sentence-example.md";
    for (const [pass, result] of Object.entries(passes)) {
      const pending = split && pass === "check";
      const residual = expectedOracleDiagnostic(
        "fused",
        split && !pending ? 4 : 3,
        "sentence",
        path,
        "info",
      );
      assert.equal(result.status, "completed");
      assert.equal(result.output, pending ? input : target);
      assert.equal(result.exitCode, Number(pending));
      assert.deepEqual(result.writes, []);
      assert.deepEqual(
        result.diagnostics,
        pending
          ? [expectedOracleDiagnostic("layout", 1, "formatter", path), residual]
          : [residual],
      );
    }
  }
});

test("first printing and sentence editing agree on opening field gaps", async (t) => {
  const observer = sourceObservation(root);
  async function assertRawField(id, input, target) {
    assert.deepEqual(await observer.observeRaw({ id, input, target }), {
      status: "completed",
      preserved: true,
      stable: true,
      exact: true,
      first: {
        wouldReformat: true,
        diagnostics: [expectedOracleDiagnostic("fused", 2, "sentence")],
        output: target,
      },
      repeat: { wouldReformat: false, diagnostics: [], output: target },
    });
  }
  const prefix = "Price:";
  const body = "$10 | n: n ∈ {1, 2, 3}. Use f(n)$m/n  =  2$.";
  const target = prefix + " " + body.replace(". Use ", ".\nUse ") + "\n";
  for (const [id, gap] of [
    ["space", " "],
    ["lf", "\n"],
    ["crlf", "\r\n"],
  ]) {
    await t.test(id, async () => {
      const input = prefix + gap + body + gap.replace(" ", "\n");
      const item = { id, input, target, line: 0 };
      assert.equal((await observer.observeCoordinator(input)).output, target);
      assert.deepEqual(
        gradePublicObservation(
          item,
          await observer.observeLogical(item),
          observer.context,
        ),
        { complete: true, failures: [], knownRepeatInput: true },
      );
    });
  }
  await t.test("explicit-crlf-output", async () => {
    const body = "$10 | n: n ∈ {1, 2, 3}. Use f(n)$m/n = 2$.";
    const input = prefix + "\r\n" + body + "\r\n";
    const target = prefix + " " + body.replace(". Use ", ".\r\nUse ") + "\r\n";
    const raw = (text) =>
      formatSentences(text, parse(text), { endOfLine: "crlf" });
    assert.equal(raw(input), target);
    assert.equal(raw(target), target);
    assert.deepEqual(auditSentenceLayout(input, parse(input)), [
      expectedOracleDiagnostic("fused", 2, "sentence"),
    ]);
    assert.deepEqual(auditSentenceLayout(target, parse(target)), []);
    const config =
      "test/fixtures/formatter-oracle/probe-crlf-configuration.json";
    const { provenance } = loadConfiguration({ root, config });
    const path = "docs/sentence-example.md";
    for (const [mode, source, output, exit] of [
      ["check", input, input, 1],
      ["format", input, target, 0],
      ["format", target, target, 0],
      ["check", target, target, 0],
    ]) {
      const requestId = "field-explicit-crlf";
      const result = validateQualityResult(
        await processLogicalDocument({
          root,
          config,
          path,
          mode,
          requestId,
          content: Buffer.from(source),
        }),
        {
          operation: mode,
          documentPath: path,
          requestId,
          selectionMode: "explicit",
        },
      );
      assert.equal(result.operationStatus, "completed");
      assert.equal(result.exitCode, exit);
      assert.equal(
        result.effectiveConfigurationSha256,
        provenance.effectiveConfigurationSha256,
      );
      assert.deepEqual(result.selection.files, [path]);
      assert.deepEqual(result.writtenPaths, []);
      assert.deepEqual(
        result.diagnostics,
        exit ? [expectedOracleDiagnostic("layout", 1, "formatter", path)] : [],
      );
      assert.deepEqual(
        Buffer.from(result.document.contentBase64, "base64"),
        Buffer.from(output),
      );
    }
  });
  await t.test("price-field-printer-preserves-formula", async () => {
    const input = "Price:\n$10 | n: n ∈ {1,2}. Use f(n)$x  =  1$.\n";
    const target = "Price: $10 | n: n ∈ {1,2}.\nUse f(n)$x  =  1$.\n";
    await assertRawField("field-printer-lf", input, target);
    const item = { id: "field-printer-lf", input, target, line: 0 };
    const coordinator = await observer.observeCoordinator(input);
    assert.equal(coordinator.observed[0].prepared, input);
    assert.equal(coordinator.output, target);
    assert.deepEqual(
      gradePublicObservation(
        item,
        await observer.observeLogical(item),
        observer.context,
      ),
      { complete: true, failures: [], knownRepeatInput: true },
    );
  });
});
