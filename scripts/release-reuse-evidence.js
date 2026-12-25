// SPDX-License-Identifier: AGPL-3.0-only
/** Verify retained evidence against its original subject before composing promotion evidence. */
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { verifyPromotion } from "./release-qualification.js";

import { releaseContract } from "./release-coordinates.js";
import { ubuntuRunner, windowsRunner } from "./runner-policy.js";
import { verifyRecipientOrigin } from "./distribution-recipient-origin.js";
import {
  reconcileFirstPartySboms,
  verifyRecipientSbom,
} from "./distribution-sbom.js";
import { comparisonCorePackage } from "./comparison-consumer-lock.js";
import { native } from "./commands.js";
import { budgets } from "./qualification-budgets.js";
import { releaseBytes, readDeclaredProducerInputs } from "./release-bytes.js";
import {
  sourceNpmCensus,
  verifyArchivedSourceNpmSbom,
  verifyRecipientNpmSbom,
} from "./source-npm-sbom.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Bind complete single-core coverage to the raw four recipient tuples and source census. */
export function verifyDistributionRecipientCoverage(
  release,
  inventory,
  { directory, manifestSha256, sourceDirectory = directory } = {},
) {
  const contract = releaseContract(release.version);
  if (contract.kind === "native") return;
  const firstParty = contract.backend === "first-party";
  assert.equal(inventory.schemaVersion, contract.manifestSchemaVersion);
  if (firstParty) {
    assert.deepEqual(inventory.coverage, [
      {
        package: "core",
        bundledPackages: 0,
        sourceSha256: release.engine.sourceSha256,
      },
    ]);
    assert.ok(!Object.hasOwn(inventory, "verifierTransportSha256"));
    assert.deepEqual(Object.keys(inventory.tools).sort(), [
      "cyclonedx",
      "syft",
    ]);
  }
  assert.equal(
    inventory.releaseQualification,
    "complete",
    "Incomplete distribution release qualification",
  );
  assert.equal(inventory.source, release.source.head);
  assert.equal(inventory.version, release.version);
  assert.match(manifestSha256, /^[a-f0-9]{64}$/u);
  assert.equal(inventory.manifestSha256, manifestSha256);
  const policy = release.runtimePolicy;
  const runners = [windowsRunner(policy), ubuntuRunner(policy)];
  assert.deepEqual(inventory.recipientCoverage, {
    required: runners,
    verified: runners,
    missing: [],
  });
  assert.deepEqual(
    Object.keys(inventory.recipientNpmGraphs).sort(),
    [...runners].sort(),
  );
  const payloads = new Map(
    inventory.payloads.map(({ name, sha256 }) => [name, sha256]),
  );
  assert.equal(
    payloads.size,
    inventory.payloads.length,
    "Duplicate distribution original",
  );
  const layouts = ["root", "isolated"];
  const required = [
    "core-distribution.cdx.json",
    "distribution-sbom.cdx.json",
    ...(firstParty ? [] : ["recipient-rust-audit.json.gz"]),
    ...runners.flatMap((runner) =>
      layouts.flatMap((layout) => [
        `consumer-${runner}-${layout}.cdx.json`,
        `consumer-${runner}-${layout}-package-lock.json`,
        `consumer-${runner}-${layout}-installation.json`,
      ]),
    ),
  ];
  for (const name of required) {
    assert.ok(
      payloads.has(name),
      `Missing independent distribution recipient evidence: ${name}`,
    );
    assert.match(payloads.get(name), /^[a-f0-9]{64}$/u);
  }
  const [core] = release.archives;
  assert.equal(release.sbom.filename, "source-sbom.cdx.json");
  const sourceBytes = releaseBytes(
    join(sourceDirectory, release.sbom.filename),
    4_194_304,
  );
  assert.equal(hash(sourceBytes), release.sbom.sha256);
  const sourceBom = JSON.parse(sourceBytes);
  assert.deepEqual(
    inventory.sourceNpmGraph,
    {
      sha256: release.sbom.sha256,
      complete: true,
      ...sourceNpmCensus(sourceBom),
    },
    "Source npm graph result differs from the original source census",
  );
  if (firstParty) {
    assert.ok(!payloads.has("recipient-rust-audit.json.gz"));
    assert.deepEqual(sourceNpmCensus(sourceBom), { packages: 0, edges: 0 });
  }
  const graphReceipts = new Set();
  const read = (name) => {
    const bytes = releaseBytes(join(directory, name), 8_388_608);
    assert.equal(
      hash(bytes),
      payloads.get(name),
      `Distribution original digest differs: ${name}`,
    );
    return bytes;
  };
  if (firstParty)
    reconcileFirstPartySboms(
      JSON.parse(read("core-distribution.cdx.json")),
      JSON.parse(read("distribution-sbom.cdx.json")),
      core,
      release.engine,
    );
  const recipients = runners.flatMap((runner, index) => {
    const records = inventory.recipientNpmGraphs[runner];
    assert.deepEqual(Object.keys(records).sort(), [...layouts].sort());
    const platform = ["win32-x64", "linux-x64"][index];
    return layouts.map((layout) => {
      const prefix = `consumer-${runner}-${layout}`;
      const receipt = verifyRecipientOrigin(
        {
          original: read(prefix + "-installation.json"),
          lockBytes: read(prefix + "-package-lock.json"),
          bomBytes: read(prefix + ".cdx.json"),
        },
        {
          layout,
          release,
          platform,
          manifestSha256:
            release.promotion?.buildManifestSha256 ?? manifestSha256,
          node: "v" + policy.reference,
          npm: policy.consumerNpm,
        },
      );
      for (const digest of [receipt.originSha256, receipt.bomSha256]) {
        assert.ok(
          !graphReceipts.has(digest),
          "Recipient originals were copied between host/layout slots",
        );
        graphReceipts.add(digest);
      }
      const bom = JSON.parse(receipt.bomBytes);
      verifyRecipientSbom(bom, release, platform);
      const graph = records[layout];
      assert.deepEqual(Object.keys(graph).sort(), [
        "identities",
        "originSha256",
        "packages",
      ]);
      assert.equal(graph.originSha256, receipt.originSha256);
      assert.equal(graph.identities, bom.components.length);
      if (firstParty) assert.equal(graph.packages, 1);
      assert.ok(
        Number.isSafeInteger(graph.packages) &&
          graph.packages >= graph.identities,
      );
      return { graph, bom, lock: receipt.lockBytes };
    });
  });
  return { core, sourceBom, recipients };
}

async function verifyRecipientGraphs({ core, recipients }, shipped) {
  for (const { graph, bom, lock } of recipients) {
    const { originSha256, ...declared } = graph;
    assert.deepEqual(
      await verifyRecipientNpmSbom(bom, lock, core, shipped),
      declared,
      `Recipient npm graph differs from its original lock: ${originSha256}`,
    );
  }
}

/** Reopen the npm virtual graphs through the normal synchronous archive reader. */
export function verifyArchivedRecipientNpmGraphs(
  directory,
  manifestSha256,
  evidenceSha256,
) {
  native(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      "verify-recipients",
      resolve(directory),
      manifestSha256,
      evidenceSha256,
    ],
    {
      timeout: budgets.pack,
      maxBuffer: 256 * 1024,
    },
  );
}

async function verifyOriginalRecipientGraphs(
  directory,
  manifestSha256,
  evidenceSha256,
) {
  for (const pin of [manifestSha256, evidenceSha256])
    assert.match(pin, /^[a-f0-9]{64}$/u);
  const manifest = releaseBytes(
    join(directory, "release-manifest.json"),
    1_048_576,
  );
  const evidence = releaseBytes(
    join(directory, "distribution-evidence.json"),
    4_194_304,
  );
  assert.equal(hash(manifest), manifestSha256);
  assert.equal(hash(evidence), evidenceSha256);
  const release = JSON.parse(manifest);
  const reopened = verifyDistributionRecipientCoverage(
    release,
    JSON.parse(evidence),
    { directory, manifestSha256 },
  );
  assert.ok(reopened, "Expected the core-only recipient graph contract");
  const { core } = reopened;
  await verifyRecipientGraphs(
    reopened,
    comparisonCorePackage(core, join(directory, core.filename)),
  );
}

/** Reconcile the original dependency graphs before fresh collection or reuse. */
export async function verifyRetainedDistributionNpmGraphs(
  release,
  inventory,
  options,
) {
  const reopened = verifyDistributionRecipientCoverage(
    release,
    inventory,
    options,
  );
  if (!reopened) return;
  const { core, sourceBom } = reopened;
  const source = options.sourceDirectory ?? options.directory;
  const retained = readDeclaredProducerInputs(release, source);
  const metadata =
    retained.find(({ name }) => name === "build-package.json")?.bytes ??
    native(
      "git",
      ["--no-replace-objects", "show", `${release.source.head}:package.json`],
      { encoding: null, maxBuffer: 1_048_576 },
    );
  const lock =
    retained.find(({ name }) => name === "build-package-lock.json")?.bytes ??
    releaseBytes(join(source, "build-package-lock.json"), 1_048_576);
  assert.equal(hash(metadata), release.sourcePackageDigest);
  assert.equal(hash(lock), release.source.lockSha256);
  const shipped = comparisonCorePackage(core, join(source, core.filename));
  assert.deepEqual(inventory.sourceNpmGraph, {
    sha256: release.sbom.sha256,
    complete: true,
    ...(await verifyArchivedSourceNpmSbom(sourceBom, lock, metadata, shipped)),
  });
  await verifyRecipientGraphs(reopened, shipped);
}

/** Resolve original qualification files without granting them new producer identity. */
export function qualificationArtifactDirectory({
  release,
  frozen,
  run,
  name,
  download,
}) {
  assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u);
  // The caller authenticated the frozen release inputs; these files keep their original identity.
  return release.promotion
    ? join(frozen, "qualification-evidence", name)
    : download(run, name);
}

/** Original package and qualification records remain independently hash-addressable. */
export function verifyBuildEvidence(release, directory) {
  verifyPromotion(release, release.promotion.releaseCommit);
  const build = readFileSync(join(directory, "build-manifest.json"));
  const proof = readFileSync(join(directory, "build-qualification.json"));
  assert.equal(hash(build), release.promotion.buildManifestSha256);
  assert.equal(hash(proof), release.promotion.proofSha256);
  const { promotion, ...original } = release;
  assert.deepEqual(JSON.parse(build), original);
  const receipt = JSON.parse(proof);
  assert.equal(receipt.schemaVersion, 2);
  assert.equal(receipt.runId, promotion.run);
  assert.equal(receipt.runAttempt, promotion.attempt);
  assert.equal(receipt.pullRequest, promotion.pullRequest);
  assert.equal(receipt.snapshot.commit, promotion.buildCommit);
  assert.equal(receipt.snapshot.tree, promotion.tree);
  assert.deepEqual(receipt.snapshot.parents, promotion.parents);
  assert.deepEqual(receipt.matrix, release.qualificationMatrix);
  assert.equal(receipt.mode, "FULL");
  assert.equal(receipt.repository, repository);
  return receipt;
}

/** Reuse immutable inventory bytes; only the enclosing promotion subject changes. */
export async function reuseDistributionEvidence(directory, output) {
  const bytes = readFileSync(join(directory, "release-manifest.json"));
  const release = JSON.parse(bytes);
  const receipt = verifyBuildEvidence(release, directory);
  const producing = receipt.executions.find(
    (item) => item.job.name === "Distribution",
  );
  assert.ok(producing);
  const originalDirectory = join(
    directory,
    "qualification-evidence",
    `release-distribution-${producing.runAttempt}`,
  );
  const evidenceBytes = readFileSync(
    join(originalDirectory, "distribution-evidence.json"),
  );
  const original = JSON.parse(evidenceBytes);
  assert.equal(original.source, release.source.head);
  assert.equal(original.version, release.version);
  assert.equal(original.manifestSha256, release.promotion.buildManifestSha256);
  await verifyRetainedDistributionNpmGraphs(release, original, {
    directory: originalDirectory,
    sourceDirectory: directory,
    manifestSha256: release.promotion.buildManifestSha256,
  });
  mkdirSync(output);
  for (const payload of original.payloads) {
    assert.match(payload.name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u);
    const payloadBytes = readFileSync(join(originalDirectory, payload.name));
    assert.equal(hash(payloadBytes), payload.sha256);
    writeFileSync(join(output, payload.name), payloadBytes, { flag: "wx" });
  }
  writeFileSync(
    join(output, "build-distribution-evidence.json"),
    evidenceBytes,
    { flag: "wx" },
  );
  writeFileSync(
    join(output, "distribution-evidence.json"),
    JSON.stringify(
      {
        ...original,
        manifestSha256: hash(bytes),
        reused: {
          run: release.promotion.run,
          attempt: producing.runAttempt,
          manifestSha256: original.manifestSha256,
          evidenceSha256: hash(evidenceBytes),
        },
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
}

/** Copy only the admitted platform's original recipient observations, never execute them. */
export function retainRecipientEvidence(directory, output) {
  const release = JSON.parse(
    readFileSync(join(directory, "release-manifest.json")),
  );
  const receipt = verifyBuildEvidence(release, directory);
  mkdirSync(output);
  for (const os of release.qualificationMatrix.os) {
    assert.match(os, /^[a-z0-9.-]+$/u);
    const name = `recipient-${os}`;
    const input = join(directory, "qualification-evidence", name);
    assert.ok(readdirSync(input).includes("root-package-lock.json"));
    const reference = receipt.lanes.find(
      (lane) =>
        lane.lane.os === os &&
        lane.lane.node === release.runtimePolicy.reference,
    );
    assert.ok(reference, "Missing original recipient lane");
    for (const layout of ["root", "isolated"]) {
      const observation = reference.consumer.records.find(
        (record) => record.layout === layout,
      );
      assert.ok(observation);
      assert.equal(
        hash(readFileSync(join(input, `${layout}-package-lock.json`))),
        observation.lockSha256,
        "Retained recipient lock changed",
      );
    }
    cpSync(input, join(output, name), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, directory, output, evidenceSha256] = process.argv.slice(2);
  if (mode === "verify-recipients") {
    assert.equal(process.argv.length, 6);
    try {
      await verifyOriginalRecipientGraphs(
        resolve(directory),
        output,
        evidenceSha256,
      );
    } catch (error) {
      process.stderr.write(error.message + "\n");
      process.exitCode = 1;
    }
  } else {
    assert.equal(process.argv.length, 5);
    if (mode === "recipients")
      retainRecipientEvidence(resolve(directory), resolve(output));
    else {
      assert.equal(mode, "distribution");
      await reuseDistributionEvidence(resolve(directory), resolve(output));
    }
  }
}
