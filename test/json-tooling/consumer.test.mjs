// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkTrackedJson } from "../../scripts/check-tracked-json.mjs";
import { native } from "../../scripts/commands.js";
import { hash } from "../../scripts/release-bytes.js";
import { releaseQualificationDirectory } from "../../scripts/release-coordinates.js";
import { consumer } from "../helpers.js";
import {
  openJsonRepositorySession,
  resolveJsonQualityPolicy,
  resolveJsonSourceContract,
} from "@hadden-industries/json-quality";

const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url)),
);
const packed = releaseQualificationDirectory(version);
const policyBytes = readFileSync(
  new URL("../../.json-quality.json", import.meta.url),
  "utf8",
);
const policy = resolveJsonQualityPolicy(JSON.parse(policyBytes));

async function* stream(...entries) {
  yield* entries;
}

test("a completed empty native inventory still needs verified authority and every required output", async (t) => {
  const config = JSON.parse(policyBytes);
  const packageBytes = Buffer.from(JSON.stringify({ version }, null, 2) + "\n");
  const pin = {
    path: "package.json",
    sha256: hash(packageBytes),
    byteLength: String(packageBytes.length),
  };
  const root = consumer(t, {
    ".markdown-quality.json": "{}\n",
    "package.json": packageBytes,
  });
  native("git", ["init", "--quiet"], { cwd: root });

  assert.equal(config.nativeSources[0].minimumDocuments, 0);
  async function check(authorities, requiredOutputs = [], minimumDocuments) {
    const selected = structuredClone(config);
    if (minimumDocuments !== undefined)
      selected.nativeSources[0].minimumDocuments = minimumDocuments;
    writeFileSync(
      join(root, ".json-quality.json"),
      JSON.stringify(selected, null, 2) + "\n",
    );
    const session = await openJsonRepositorySession({
      root,
      requiredOutputs,
      nativeProviders: {
        repositoryEvidence: async () => ({
          authorities: stream(...authorities),
          inventory: stream(),
          documents: stream(),
        }),
      },
    });
    try {
      const events = [];
      for await (const event of session.check()) events.push(event);
      return events;
    } finally {
      await session.close();
    }
  }

  const events = await check([pin]);
  const terminal = events.at(-1);
  assert.equal(terminal.type, "execution-terminal");
  assert.equal(terminal.schemaVersion, 7);
  assert.equal(terminal.inventoryComplete, true);
  assert.equal(terminal.contractSatisfied, true);
  assert.deepEqual(
    events
      .filter(({ type }) => type === "source")
      .map(({ path }) => path)
      .sort(),
    [".json-quality.json", ".markdown-quality.json", "package.json"],
  );
  await assert.rejects(check([]), { code: "census-native-authority-missing" });
  await assert.rejects(check([{ ...pin, sha256: "0".repeat(64) }]), {
    code: "source-identity-digest",
  });
  await assert.rejects(
    check([{ ...pin, byteLength: String(packageBytes.length + 1) }]),
    {
      code: "source-identity-length",
    },
  );
  await assert.rejects(check([pin], [], 1), {
    code: "census-provider-minimum",
  });
  const outputs = ["release-manifest.json", "source-sbom.cdx.json"].map(
    (file) => packed + "/" + file,
  );
  await assert.rejects(
    check([pin], outputs),
    /Missing required generated JSON/u,
  );
  for (const path of outputs) {
    await assert.rejects(check([pin], [path]), {
      message: `Missing required generated JSON: ${path}`,
    });
  }
});

test("the source gate checks tracked JSON with no generated evidence", async (t) => {
  const file = "tracked input.json";
  const root = consumer(t, {
    ".json-quality.json": policyBytes,
    [file]: '{\n  "enabled": true\n}\n',
    "untracked.json": "broken JSON\n",
  });
  native("git", ["init", "--quiet"], { cwd: root });
  native("git", ["add", "--", ".json-quality.json", file], { cwd: root });
  assert.equal(await checkTrackedJson(root), 0);

  writeFileSync(join(root, file), '{"enabled":true}\n');
  assert.equal(await checkTrackedJson(root), 1);

  writeFileSync(
    join(root, file),
    '{\n  "enabled": true,\n  "enabled": false\n}\n',
  );
  assert.equal(await checkTrackedJson(root), 1);
});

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
