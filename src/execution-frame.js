// SPDX-License-Identifier: AGPL-3.0-only
// Pure wire constructors shared by transport and the event recipient.
export function stdinDocument(path, contentBase64) {
  return { path: path ?? null, requestId: null, contentBase64 };
}

export function executionFrame(
  request,
  internal,
  profileSnapshot,
  invocation,
  allowHardLinkedDocumentReads,
) {
  return {
    request,
    internal: {
      raw: internal.raw,
      transformControls: internal.transformControls,
      cliScope: internal.cliScope,
      policyObservations: internal.policyObservations,
      profileSnapshot: {
        origin: profileSnapshot.origin,
        value: profileSnapshot.value,
        observation: profileSnapshot.observation,
        runtimeObservations: profileSnapshot.runtimeObservations,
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
