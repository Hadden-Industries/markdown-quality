// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sourceObservation } from "../scripts/formatter-oracle/consumer-observation.mjs";
import { gradePublicObservation } from "../scripts/formatter-oracle-contract.mjs";
import { gradeRawMeasurement } from "../scripts/formatter-oracle/historical-sensitivity.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const review = JSON.parse(
  readFileSync(
    new URL("./fixtures/formatter-oracle/review-a56e2df.json", import.meta.url),
    "utf8",
  ),
);

async function assertOutcome(observer, item) {
  const raw = gradeRawMeasurement(item, await observer.observeRaw(item));
  assert.deepEqual(raw, { complete: true, failures: [] }, item.id);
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

test("the 15 approved money and formula repairs pass independently at each route", async () => {
  const observer = sourceObservation(root);
  assert.equal(review.cases.length, 15);
  for (const { id, input, expected } of review.cases) {
    await assertOutcome(observer, {
      id,
      input,
      target: expected.output,
      line: expected.sentenceDiagnostics[0]?.[1] ?? 0,
    });
  }
});

test("monetary boundaries and mathematical annotations use distinct evidence", async () => {
  const observer = sourceObservation(root);
  for (const [id, input, target, line = 0] of [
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
  ]) {
    await assertOutcome(observer, {
      id: "dollar-repair/" + id,
      input,
      target: target ?? input,
      line,
    });
  }
});
