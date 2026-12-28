// SPDX-License-Identifier: AGPL-3.0-only
// Pure wire constructors shared by transport and the event recipient.
export function stdinDocument(path, contentBase64) {
  return { path: path ?? null, requestId: null, contentBase64 };
}

// Virtual check events disclose digests but may omit the file lengths.
// Fractional zeros give every safe byte count the same wire width while
// JSON.parse restores the exact integer for the worker's snapshot recheck.
const sizeWidth = String(Number.MAX_SAFE_INTEGER).length + 2;
function fixedSize(observation) {
  if (observation?.kind !== "file") return observation;
  const { size } = observation;
  if (!Number.isSafeInteger(size) || size < 0)
    throw new Error("Invalid observation size.");
  return {
    ...observation,
    size: JSON.rawJSON((String(size) + ".").padEnd(sizeWidth, "0")),
  };
}

export function executionFrame(
  request,
  internal,
  profileSnapshot,
  invocation,
  allowHardLinkedDocumentReads,
) {
  const virtualCheck =
    request.mode === "check" && request.document && internal.cliScope?.virtual;
  const observations = (items) =>
    virtualCheck ? items?.map(fixedSize) : items;
  return {
    request,
    internal: {
      raw: internal.raw,
      transformControls: internal.transformControls,
      cliScope: internal.cliScope,
      policyObservations: observations(internal.policyObservations),
      profileSnapshot: {
        origin: profileSnapshot.origin,
        value: profileSnapshot.value,
        observation: virtualCheck
          ? fixedSize(profileSnapshot.observation)
          : profileSnapshot.observation,
        runtimeObservations: observations(profileSnapshot.runtimeObservations),
      },
      profileOrigin: internal.profileOrigin,
      trustedPolicy: internal.trustedPolicy,
      allowHardLinkedDocumentReads,
      invocation: {
        resourceLimitMode: invocation.resourceLimitMode,
        executionLimits: invocation.executionLimits,
      },
    },
  };
}
