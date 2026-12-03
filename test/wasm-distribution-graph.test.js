// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  reconcileWasmRuntimeEdges,
  verifiedWasmAuditGraph,
} from "../scripts/distribution-sbom.js";

const graph = {
  format: 1,
  packages: [
    {
      name: "root",
      version: "1.0.0",
      source: "local",
      root: true,
      dependencies: [1, 2],
    },
    { name: "dependency", version: "2.0.0", source: "crates.io" },
    {
      name: "build-only",
      version: "3.0.0",
      source: "crates.io",
      kind: "build",
    },
  ],
};

const fixture = () => ({
  components: [
    {
      "bom-ref": "crate-root",
      name: "root",
      version: "1.0.0",
      purl: "pkg:cargo/root@1.0.0",
    },
    {
      "bom-ref": "crate-dependency",
      name: "dependency",
      version: "2.0.0",
      purl: "pkg:cargo/dependency@2.0.0",
    },
  ],
});

test("membership-only Rust output is enriched by the original runtime graph", () => {
  const raw = Buffer.from(
    // json-identity-contract: bytes; owner: embedded Rust audit fixture; reason: Bind the exact serialized extractor output used by the digest check.
    JSON.stringify(graph),
  );
  const receipt = {
    bytes: raw.length,
    sha256: createHash("sha256").update(raw).digest("hex"),
  };
  const audit = verifiedWasmAuditGraph(raw, receipt);
  assert.throws(() =>
    verifiedWasmAuditGraph(
      Buffer.from(raw.toString().replace("local", "other")),
      receipt,
    ),
  );
  const bom = reconcileWasmRuntimeEdges(fixture(), audit, { enrich: true });
  assert.deepEqual(bom.dependencies, [
    { ref: "crate-root", dependsOn: ["crate-dependency"] },
    { ref: "crate-dependency", dependsOn: [] },
  ]);
  assert.equal(reconcileWasmRuntimeEdges(bom, audit), bom);
  bom.dependencies[0].dependsOn = [];
  assert.throws(
    () => reconcileWasmRuntimeEdges(bom, audit),
    /relationships differ/u,
  );
});

test("WASM graph validation refuses invalid indices, omitted reachable crates and altered claims", () => {
  for (const edges of [[-1], [3], [0], [1, 1], ["1"], [0.5], [2]]) {
    const changed = structuredClone(graph);
    changed.packages[0].dependencies = edges;
    assert.throws(
      () => reconcileWasmRuntimeEdges(fixture(), changed, { enrich: true }),
      /invalid embedded|omits paths/iu,
    );
  }
  const bad = fixture();
  bad.dependencies = [{ ref: "crate-root", dependsOn: ["build-only"] }];
  assert.throws(
    () => reconcileWasmRuntimeEdges(bad, graph, { enrich: true }),
    /relationships differ/u,
  );
});
