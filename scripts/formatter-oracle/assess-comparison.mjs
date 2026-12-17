// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import {
  gradePublicObservation,
  replayCases,
} from "../formatter-oracle-contract.mjs";
import { runOracleCli } from "./command-failure.mjs";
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

async function replayHistoricalPanel(root, recorded, reference) {
  const source = sourceObservation(root);
  const rows = [];
  for (const item of replayCases) {
    const historical = await gradeHistoricalCase(
      item,
      recorded.get(item.id),
      reference,
      source.context.configuration,
    );
    const raw = gradeRawMeasurement(item, await source.observeRaw(item));
    const sdk = gradePublicObservation(
      item,
      await source.observeLogical(item),
      source.context,
    );
    const coordinator = await source.observeCoordinator(item.input);
    assert(
      coordinator.observed.length > 0,
      "Coordinator stage yielded no observation",
    );
    rows.push({
      id: item.id,
      category: historical.category,
      historical,
      source: {
        raw,
        sdk,
        coordinatorOutputMatches: coordinator.output === item.target,
      },
    });
  }
  const complete = rows.every(
    ({ historical, source: live }) =>
      historical.category !== "unavailable" &&
      live.raw.complete &&
      live.sdk.complete,
  );
  const correct = rows.every(
    ({ historical, source: live }) =>
      historical.category !== "unclassified" &&
      historical.sdk.failures.length > 0 &&
      live.raw.failures.length === 0 &&
      live.sdk.failures.length === 0 &&
      live.coordinatorOutputMatches,
  );
  return { complete, correct, rows };
}

await runOracleCli(import.meta, async () => {
  const { values } = parseArgs({
    options: {
      mode: { type: "string" },
      "historical-evidence": { type: "string" },
      panel: { type: "boolean" },
    },
  });
  const { mode, "historical-evidence": evidence, panel } = values;
  assert(
    mode === "progress" || mode === "strict",
    "Select an explicit assessment mode",
  );
  assert(evidence, "Supply the admitted installed historical panel");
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
      baseline: {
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
    "issued-4.0.1-install",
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
});
