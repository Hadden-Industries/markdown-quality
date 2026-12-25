// SPDX-License-Identifier: AGPL-3.0-only
import { hash } from "../release-bytes.js";
import {
  foundationCases,
  quotationCases,
} from "../formatter-oracle-contract.mjs";
import { resolveEngineTool } from "../../src/engine-identity.js";

export const foundationItems = new Map(
  [...foundationCases, ...quotationCases].map((item) => [item.id, item]),
);

export function foundationIdentity(mode, item, configuration) {
  const engine = resolveEngineTool();
  return {
    role: "candidate",
    route: "source",
    engine: engine.sourceSha256,
    configuration,
    mode,
    caseId: item.id,
    inputSha256: hash(item.input),
    node: process.versions.node,
  };
}
