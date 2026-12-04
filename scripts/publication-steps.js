// SPDX-License-Identifier: AGPL-3.0-only
/** Native effect names shared by origin planning and complete-attempt admission. */
import { releaseContract } from "./release-coordinates.js";
export const legacyPublicationSteps = [
  "Publish Windows package under pilot and verify integrity",
  "Publish Linux package under pilot and verify integrity",
  "Publish coherent core under pilot and verify integrity",
];
export const stagingSteps = [
  "Stage Windows package under pilot",
  "Stage Linux package under pilot",
  "Stage coherent core under pilot",
];

export const reviewedChannelStagingSteps = [
  "Stage Windows package under reviewed channel",
  "Stage Linux package under reviewed channel",
  "Stage coherent core under reviewed channel",
];
export const coreOnlyStagingSteps = [
  "Stage core-only archive under reviewed channel",
];

/** Original step names identify effects. Never reinterpret a mixed/partial inventory. */
export function stagingStepNames(job, version) {
  const active = (names) =>
    names.some((name) =>
      job.steps?.some(
        (step) => step.name === name && step.conclusion !== "skipped",
      ),
    );
  const nativeActive =
    active(stagingSteps) || active(reviewedChannelStagingSteps);
  const coreSteps =
    job.steps?.filter(({ name }) => coreOnlyStagingSteps.includes(name)) ?? [];
  if (coreSteps.length > 1) throw new Error("Duplicate core-only stage step");
  const coreActive = coreSteps.some(
    ({ conclusion }) => conclusion !== "skipped",
  );
  if (nativeActive && coreActive)
    throw new Error("Mixed native and core-only stage requests");
  if (version !== undefined && releaseContract(version).kind === "core-only") {
    if (nativeActive || coreSteps.length !== 1)
      throw new Error("Job does not identify the core-only release contract");
    return coreOnlyStagingSteps;
  }
  const inventories = [stagingSteps, reviewedChannelStagingSteps].filter(
    (names) =>
      names.some((name) => job.steps?.some((step) => step.name === name)),
  );
  if (coreActive || (coreSteps.length === 1 && inventories.length === 0)) {
    if (version !== undefined)
      throw new Error("Native release contains a core-only request");
    return coreOnlyStagingSteps;
  }
  if (inventories.length !== 1)
    throw new Error("Unknown or mixed staging step inventory");
  return inventories[0];
}
