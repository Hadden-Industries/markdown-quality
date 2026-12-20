// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import {
  gradePublicObservation,
  replayCases,
} from "../formatter-oracle-contract.mjs";
import { sourceObservation } from "./consumer-observation.mjs";
import {
  assessFoundationCase,
  readFoundationSource,
} from "./foundation-assessment.mjs";
import { readHistoricalPanelEvidence } from "./historical-panel.mjs";
import {
  checkoutReference,
  gradeHistoricalCase,
  gradeRawMeasurement,
} from "./historical-sensitivity.mjs";

// DEC-01/06 and the independent symbolic-division control in
// test/dollar-grammar.test.js. Keep the historical price target immutable.
const mixedPrice = Object.freeze({
  id: "E/02a",
  line: 0,
  input: "Only $10 / h! Save 5$.\n",
  target: "Only $10 / h!\nSave 5$.\n",
});

export function currentSentenceExpectation(original) {
  if (!isDeepStrictEqual(original, mixedPrice)) return original;
  return {
    ...original,
    policy: "DEC-01/DEC-06",
    target: "Only $10 / h! Save 5$.\n",
  };
}

async function replayHistoricalPanel(root, recorded, reference) {
  const source = sourceObservation(root);
  const rows = [];
  for (const item of replayCases) {
    const pinned = await reference(item);
    const historical = await gradeHistoricalCase(
      item,
      recorded.get(item.id),
      () => pinned,
      source.context.configuration,
    );
    const expectation = currentSentenceExpectation(item);
    const raw = await source.observeRaw(item);
    const sdk = await source.observeLogical(item);
    const coordinator = await source.observeCoordinator(item.input);
    assert(
      coordinator.observed.length > 0,
      "Coordinator stage yielded no observation",
    );
    const grade = (target) => ({
      raw: gradeRawMeasurement(target, raw),
      sdk: gradePublicObservation(target, sdk, source.context),
      coordinatorOutputMatches: coordinator.output === target.target,
    });
    rows.push({
      id: item.id,
      category: historical.category,
      historical,
      source: grade(expectation),
      ...(expectation !== item && {
        expectation,
        originalSource: grade(item),
        currentReference: gradeRawMeasurement(expectation, pinned, "snapper"),
      }),
    });
  }
  const complete = rows.every(
    ({ historical, source: live }) =>
      historical.category !== "unavailable" &&
      live.raw.complete &&
      live.sdk.complete &&
      live.sdk.knownRepeatInput,
  );
  const correct = rows.every(
    ({ historical, source: live, currentReference }) =>
      historical.category !== "unclassified" &&
      (!currentReference || currentReference.failures.length === 0) &&
      historical.sdk.failures.length > 0 &&
      live.raw.failures.length === 0 &&
      live.sdk.failures.length === 0 &&
      live.coordinatorOutputMatches,
  );
  return { complete, correct, rows };
}

export async function assessComparison(mode, evidence, panel) {
  const recorded = readHistoricalPanelEvidence(evidence);
  const root = process.cwd();
  const item = replayCases.find(({ id }) => id === "E/01");
  const reference = await checkoutReference();
  const source = readFoundationSource(root, mode, item);
  let foundation = source;
  if (source.status === "complete") {
    const historical = await gradeHistoricalCase(
      item,
      recorded.get(item.id),
      reference,
      source.context.configuration,
    );
    foundation = {
      historicalSubject: {
        route: "retained-installed-sdk",
        head: recorded.get(item.id).head,
        historical,
      },
      candidate: { route: "source", identity: source.identity },
      ...assessFoundationCase(mode, item, historical, source),
    };
  }
  const historicalPanel =
    panel && foundation.status !== "incomplete"
      ? await replayHistoricalPanel(root, recorded, reference)
      : undefined;
  const unavailable = [
    "fresh-candidate-install",
    "isolated-physical-operations",
  ];
  const observedIncomplete =
    foundation.status === "incomplete" || historicalPanel?.complete === false;
  const observedAdverse =
    foundation.status === "adverse" || historicalPanel?.correct === false;
  const complete = !observedIncomplete && mode === "progress";
  return {
    report: { complete, mode, foundation, historicalPanel, unavailable },
    exitCode: complete ? Number(observedAdverse) : 2,
  };
}
