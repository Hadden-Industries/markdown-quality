// SPDX-License-Identifier: AGPL-3.0-only
// This module must work during admission, before engine and policy loading.
import { commands } from "./cli-admission.js";

/** Request facts available before touching a checkout or reading stdin. */
export function requestFacts({ command, values, stdin, raw, files }) {
  if (command === "qualify-git")
    return {
      operation: command,
      operationScope: { kind: "immutable-git-markdown" },
      policyOrigin: "trusted-git",
      completeRepositoryCheck: false,
      strict: false,
      dryRun: false,
      updateLinks: false,
    };
  const operationScope = {
    kind: stdin
      ? "stdin"
      : files && !values.preflight
        ? "selected-files"
        : "repository",
  };
  if (["format", "normalize"].includes(command) && !stdin)
    operationScope.selectionBasis = files ? "named" : "all";
  return {
    operation: command,
    operationScope,
    policyOrigin: raw
      ? "intrinsic"
      : command === "inspect-profile"
        ? "profile"
        : values.config !== undefined
          ? "override"
          : "repository",
    completeRepositoryCheck:
      command === "check" && operationScope.kind === "repository",
    strict: values.strict ?? false,
    dryRun: values["dry-run"] ?? false,
    updateLinks: values["update-links"] ?? false,
  };
}

export function failureFacts(code, stage) {
  return {
    code: /^[A-Z][A-Z0-9_]*$/u.test(code) ? code : "CLI_FAILURE",
    stage,
    recovery:
      stage === "write"
        ? "Check confirmed and pending paths against the originals before retrying."
        : "Correct the reported failure and rerun the command.",
  };
}

/** Unknown scope and counts stay null when admission never completed. */
export function earlyFailure(requestId, command, admitted, code, stage) {
  const facts = admitted
    ? requestFacts(admitted)
    : {
        operation: commands.includes(command) ? command : "unknown",
        operationScope: null,
        policyOrigin: null,
        strict: null,
        dryRun: null,
        updateLinks: null,
      };
  return {
    schemaVersion: 1,
    requestId,
    ...facts,
    completeRepositoryCheck: false,
    type:
      facts.operationScope?.selectionBasis && !facts.dryRun
        ? "write-failure"
        : "failure",
    ...failureFacts(code, stage),
    selectedPathCount: null,
    writtenPathCount: "0",
  };
}
