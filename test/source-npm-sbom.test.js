// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  generateSourceNpmSbom,
  verifySourceNpmSbom,
  verifyRecipientNpmSbom,
} from "../scripts/source-npm-sbom.js";

const integrity = "sha512-" + Buffer.alloc(64, 11).toString("base64");

test("the native source BOM preserves aliases, repeated versions, peer context and exact edges", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "mq-source-npm-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageJson = {
    name: "source-fixture",
    version: "1.0.0",
    dependencies: { parent: "1.0.0", target: "1.2.3", peer: "1.0.0" },
    devDependencies: { unshipped: "1.0.0" },
  };
  const entry = (name, version, fields = {}) => ({
    name,
    version,
    integrity,
    resolved:
      "https://registry.npmjs.org/" +
      name +
      "/-/" +
      name +
      "-" +
      version +
      ".tgz",
    ...fields,
  });
  const target = {
    dependencies: { helper: "^1.0.0" },
    peerDependencies: { peer: "^1.0.0", unavailable: "^1.0.0" },
    peerDependenciesMeta: { unavailable: { optional: true } },
  };
  const lock = {
    name: packageJson.name,
    version: packageJson.version,
    lockfileVersion: 3,
    packages: {
      "": packageJson,
      "node_modules/parent": entry("parent", "1.0.0", {
        dependencies: { foreign: "npm:target@1.2.3" },
      }),
      "node_modules/target": entry("target", "1.2.3", target),
      "node_modules/parent/node_modules/foreign": entry(
        "target",
        "1.2.3",
        target,
      ),
      "node_modules/parent/node_modules/foreign/node_modules/helper": entry(
        "helper",
        "1.0.0",
      ),
      "node_modules/helper": entry("helper", "1.1.0"),
      "node_modules/peer": entry("peer", "1.0.0"),
      "node_modules/unshipped": entry("unshipped", "1.0.0", { dev: true }),
    },
  };
  writeFileSync(join(root, "package.json"), JSON.stringify(packageJson));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify(lock));
  const sbom = await generateSourceNpmSbom(root);
  assert.equal((await verifySourceNpmSbom(sbom, root)).packages, 6);
  assert.equal(
    sbom.components.filter(({ name }) => name === "target").length,
    2,
  );
  assert.ok(!sbom.components.some(({ name }) => name === "unshipped"));
  const cdx = (ref) =>
    sbom.dependencies.find(({ ref: current }) => current === ref).dependsOn;
  assert.deepEqual(cdx("npm:node_modules/target"), [
    "npm:node_modules/helper",
    "npm:node_modules/peer",
  ]);
  assert.deepEqual(cdx("npm:node_modules/parent/node_modules/foreign"), [
    "npm:node_modules/parent/node_modules/foreign/node_modules/helper",
    "npm:node_modules/peer",
  ]);
  const alias = sbom.components.find(
    (value) =>
      value["bom-ref"] === "npm:node_modules/parent/node_modules/foreign",
  );
  assert.equal(alias.purl, "pkg:npm/target@1.2.3");
  for (const change of [
    (bom) => bom.components.pop(),
    (bom) => bom.components.push(structuredClone(bom.components[0])),
    (bom) =>
      bom.dependencies.find(({ ref }) => ref === "npm:.").dependsOn.pop(),
  ]) {
    const wrong = structuredClone(sbom);
    change(wrong);
    await assert.rejects(verifySourceNpmSbom(wrong, root));
  }
});

test("recipient locks must keep the original alias, optional and peer declarations before graph traversal", async () => {
  const archive = {
    package: "@fixture/candidate",
    version: "4.0.0",
    integrity: "sha512-fixture",
  };
  const shipped = {
    name: archive.package,
    version: archive.version,
    dependencies: { normal: "^2.0.0", alias: "npm:@fixture/original@^1.0.0" },
    optionalDependencies: { accelerator: "~3.0.0" },
    peerDependencies: { plugin: "^5.0.0" },
    peerDependenciesMeta: { plugin: { optional: true } },
  };
  for (const [field, replacement] of [
    [
      "dependencies",
      { ...shipped.dependencies, alias: "npm:@fixture/foreign@^1.0.0" },
    ],
    ["optionalDependencies", {}],
    ["peerDependencies", {}],
    ["peerDependenciesMeta", { plugin: { optional: false } }],
  ]) {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { name: "consumer", version: "1.0.0" },
        ["node_modules/" + archive.package]: {
          ...shipped,
          integrity: archive.integrity,
          [field]: replacement,
        },
      },
    };
    await assert.rejects(
      verifyRecipientNpmSbom(
        null,
        Buffer.from(JSON.stringify(lock)),
        archive,
        shipped,
      ),
      new RegExp(`Recipient core ${field} differ`, "u"),
    );
  }
});
