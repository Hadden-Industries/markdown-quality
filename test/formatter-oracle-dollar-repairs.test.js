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
  ]) {
    await assertOutcome(observer, {
      id: "dollar-repair/" + id,
      input,
      target: target ?? input,
      line,
    });
  }
});
