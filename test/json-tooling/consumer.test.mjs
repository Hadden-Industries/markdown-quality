// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { releaseQualificationDirectory } from "../../scripts/release-coordinates.js";
import {
  resolveJsonQualityPolicy,
  resolveJsonSourceContract,
} from "@hadden-industries/json-quality";

const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url)),
);
const packed = releaseQualificationDirectory(version);
const policy = resolveJsonQualityPolicy(
  JSON.parse(
    readFileSync(new URL("../../.json-quality.json", import.meta.url)),
  ),
);

test("repository policy keeps release JSON ordinary and pins only verified attribution exceptions", () => {
  for (const path of [
    "docs/releases/1.0.2.json",
    "docs/releases/1.0.3.json",
    "docs/releases/future.json",
  ]) {
    const contract = resolveJsonSourceContract(path, policy, { tracked: true });
    assert.equal(contract.excludeUntrackedSources, false);
    assert.equal(contract.formatContract, "prettier-json");
    assert.equal(contract.allowSourceRewrites, true);
    assert.equal(contract.normalization, "NFC");
    assert.deepEqual(contract.exceptions, []);
  }

  for (const path of [
    packed + "/release-manifest.json",
    packed + "/source-sbom.cdx.json",
    releaseQualificationDirectory("4.0.1") + "/wasm-build-evidence.json",
    releaseQualificationDirectory("4.0.1") + "/wasm-embedded-components.json",
  ]) {
    const contract = resolveJsonSourceContract(path, policy);
    assert.equal(contract.formatContract, "producer-json-indent", path);
    assert.equal(contract.allowSourceRewrites, false, path);
    assert.equal(contract.normalization, "NFC", path);
    assert.equal(contract.nfcExemptStringValues, undefined, path);
  }

  const originalNotices = resolveJsonSourceContract(
    "packages/linux-x64/cargo-notices.json",
    policy,
  );
  assert.equal(originalNotices.allowSourceRewrites, false);
  assert.deepEqual(originalNotices.nfcExemptStringValues, [
    {
      pointer: "/licenses/25/used_by/0/crate/authors/1",
      sha256:
        "f7a46979f4c152096032b17774ded243fdb9cfe324a381e8a8a4a2a8e32a2cc5",
      byteLength: "35",
    },
    {
      pointer: "/crates/92/package/authors/1",
      sha256:
        "f7a46979f4c152096032b17774ded243fdb9cfe324a381e8a8a4a2a8e32a2cc5",
      byteLength: "35",
    },
  ]);
  assert.equal(
    resolveJsonSourceContract(
      "dist/json-qualification/hadden-industries-markdown-quality-linux-x64-9.9.9-rc.1.tgz!/package/cargo-notices.json",
      policy,
    ).nfcExemptStringValues,
    undefined,
  );
});

test("current source policy carries no historical MPL member-format exception", () => {
  assert.deepEqual(policy.preserveSourcePresentation ?? [], []);
});

test("repository policy prunes untracked installations and protects tracked files", () => {
  for (const path of [
    "node_modules/a/node_modules/b/package.json",
    "packages/example/node_modules/a/package.json",
  ]) {
    assert.equal(
      resolveJsonSourceContract(path, policy).excludeUntrackedSources,
      true,
      path,
    );
    const tracked = resolveJsonSourceContract(path, policy, { tracked: true });
    assert.equal(tracked.excludeUntrackedSources, false, path);
    assert.equal(tracked.allowSourceRewrites, false, path);
  }
});
