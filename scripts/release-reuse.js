// SPDX-License-Identifier: AGPL-3.0-only
/** Promote authenticated original CI archives; never rebuild or execute their contents. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import {
  gitSnapshot,
  readRawProofOriginal,
  publishCiResult,
} from "./ci-command.js";
import {
  readCompletedAttemptInventories,
  selectQualificationArtifact,
} from "./github-job-execution.js";
import { acknowledgedArtifactReader } from "./artifact-upload-binding.js";
import { selectProof, verifyProof, repository } from "./ci-proof.js";
import {
  createQualificationEvidenceReader,
  createReleaseCollectionReader,
} from "./github-evidence.js";
import { downloadEvidence } from "./download-evidence.js";
import {
  readDeclaredProducerInputs,
  verifyArchiveBytes,
} from "./release-bytes.js";
import { verifyPromotion } from "./release-qualification.js";
import { verifyReleaseManifestMembership } from "./release-coordinates.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export { selectQualificationArtifact };

export function createReleaseReuseReader(token, { matrix, ...options } = {}) {
  const request = matrix
    ? createQualificationEvidenceReader(
        token,
        "reuse",
        {
          platforms: matrix.os.length,
          runtimes: matrix.node.length,
        },
        options,
      )
    : createReleaseCollectionReader(token, options);
  return readCompletedAttemptInventories(request);
}

/** Add promotion authorization to a new manifest; original manifest and archive bytes survive. */
export function promoteManifest({
  manifestBytes,
  receipt,
  selection,
  releaseSource,
  proofBytes,
}) {
  const original = JSON.parse(manifestBytes);
  assert.equal(
    original.promotion,
    undefined,
    "Do not promote an already promoted manifest",
  );
  assert.equal(original.source.head, receipt.snapshot.commit);
  assert.equal(original.source.tree, receipt.snapshot.tree);
  assert.deepEqual(original.qualificationMatrix, receipt.matrix);
  assert.equal(original.sbom.filename, "source-sbom.cdx.json");
  const contract = verifyReleaseManifestMembership(original, original.version);
  for (const archive of original.archives) {
    assert.match(
      archive.package,
      /^@hadden-industries\/markdown-quality(?:-win32-x64|-linux-x64)?$/u,
    );
    assert.equal(archive.version, original.version);
    assert.equal(
      archive.filename,
      `${archive.package.slice(1).replace("/", "-")}-${original.version}.tgz`,
    );
  }
  for (const lane of receipt.lanes) {
    assert.equal(lane.consumer.manifestSha256, hash(manifestBytes));
    assert.equal(lane.consumer.version, original.version);
    assert.deepEqual(
      lane.consumer.archives.map(({ package: name }) => name),
      Object.values(contract.members),
    );
    for (const archive of original.archives) {
      const matches = lane.consumer.archives.filter(
        (item) => item.package === archive.package,
      );
      assert.equal(matches.length, 1);
      assert.equal(matches[0].sha256, archive.sha256);
      if (contract.kind === "core-only") {
        // The archive summary binds SHA-256. Its independently retained
        // published-archive observation supplies the matching SRI.
        const observed = lane.consumer.records.filter(
          (item) => item.package === archive.package,
        );
        assert.equal(observed.length, 1);
        assert.equal(observed[0].sha256, archive.sha256);
        assert.equal(observed[0].integrity, archive.integrity);
      }
    }
  }
  const promoted = {
    ...original,
    promotion: {
      schemaVersion: 1,
      buildCommit: original.source.head,
      releaseCommit: releaseSource,
      tree: receipt.snapshot.tree,
      parents: receipt.snapshot.parents,
      buildManifestSha256: hash(manifestBytes),
      proofSha256: hash(proofBytes),
      run: selection.run.id,
      attempt: selection.proofAttempt ?? selection.run.run_attempt,
      pullRequest: selection.pr.number,
    },
  };
  verifyPromotion(promoted, releaseSource);
  return promoted;
}

/** A manual request reconstructs merge facts from Git; PR association remains provider-authenticated. */
export function mergeQualificationContext(environment, snapshot) {
  assert.equal(environment.GITHUB_REPOSITORY, repository);
  assert.equal(environment.GITHUB_REF, "refs/heads/main");
  assert.equal(environment.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(snapshot.commit, environment.GITHUB_SHA);
  assert.equal(
    snapshot.parents.length,
    2,
    "Reuse requires an ordinary two-parent merge",
  );
  const repositoryId = Number(environment.GITHUB_REPOSITORY_ID);
  assert.ok(Number.isSafeInteger(repositoryId) && repositoryId > 0);
  return {
    repository,
    repositoryId,
    runId: Number(environment.GITHUB_RUN_ID),
    runAttempt: Number(environment.GITHUB_RUN_ATTEMPT),
    sha: snapshot.commit,
    snapshot,
    eventName: "push",
    event: {
      ref: "refs/heads/main",
      after: snapshot.commit,
      before: snapshot.parents[0],
      forced: false,
      created: false,
      deleted: false,
      repository: {
        id: repositoryId,
        full_name: repository,
        default_branch: "main",
      },
    },
  };
}

/** Reject changed archives and retain the original manifest alongside the promotion descriptor. */
export function retainPromotedManifest(
  directory,
  promoted,
  manifestBytes,
  proofBytes,
) {
  for (const archive of promoted.archives)
    verifyArchiveBytes(
      readFileSync(join(directory, archive.filename)),
      archive,
    );
  assert.equal(
    hash(readFileSync(join(directory, promoted.sbom.filename))),
    promoted.sbom.sha256,
  );
  readDeclaredProducerInputs(promoted, directory);
  writeFileSync(join(directory, "build-manifest.json"), manifestBytes, {
    flag: "wx",
  });
  writeFileSync(join(directory, "build-qualification.json"), proofBytes, {
    flag: "wx",
  });
  writeFileSync(
    join(directory, "release-manifest.json"),
    JSON.stringify(promoted, null, 2) + "\n",
  );
}

/** A reuse miss falls back before publishing outputs; no partially admitted candidate survives. */
export async function reuseQualification({
  environment = process.env,
  snapshot = gitSnapshot(),
  matrix,
  read,
  destination,
  download = downloadEvidence,
  readRelease,
  now = Date.now,
}) {
  assert.equal(
    existsSync(destination),
    false,
    "Reuse output must be a new directory",
  );
  const scratch = mkdtempSync(
    join(tmpdir(), "markdown-quality-release-reuse-"),
  );
  let admitted = false;
  try {
    const ctx = mergeQualificationContext(environment, snapshot);
    assert.equal((await read("/git/ref/heads/main")).object.sha, ctx.sha);
    const selection = await selectProof({ ctx, read, now: now() });
    const { receipt, bytes: proofBytes } = await readRawProofOriginal(
      selection.artifact,
      read,
    );
    // These are recorded supported-platform contracts, not newly allocated runners.
    const hosts = matrix.os.map((os) => ({
      ...receipt.lanes.find((lane) => lane.lane.os === os)?.host,
      lane: os,
    }));
    await verifyProof({
      ctx,
      matrix,
      hosts,
      selection,
      receipt,
      read,
      now: now(),
      readRelease,
    });
    const nativeBinding = selection.proofAttempt !== undefined;
    let legacyInventory;
    if (!nativeBinding) {
      legacyInventory = await read(
        `/actions/runs/${selection.run.id}/artifacts?per_page=100`,
      );
      assert.equal(
        legacyInventory.total_count,
        legacyInventory.artifacts.length,
      );
      assert.ok(legacyInventory.total_count < 100);
    }
    const transfer = async (artifact, path) =>
      download({
        id: artifact.id,
        destination: path,
        read,
        runId: selection.run.id,
        repositoryId: ctx.repositoryId,
        headSha: selection.run.head_sha,
        expectedArtifact: artifact,
      });
    const acknowledged = acknowledgedArtifactReader(read, selection.run, {
      now,
    });
    const archives = join(scratch, "archives");
    const transport = receipt.lanes[0].transport;
    if (nativeBinding) {
      const producing = receipt.executions.find(
        ({ job }) => job.name === "Product / Reference producer",
      );
      assert.ok(producing, "Missing the original reference producer");
      const artifact = await acknowledged({
        execution: producing,
        role: "qualified-producer",
        name: transport.name,
        workflow: ".github/workflows/qualification.yml",
      });
      assert.deepEqual(
        Object.fromEntries(
          Object.keys(transport).map((field) => [field, artifact[field]]),
        ),
        transport,
        "Reference archive transport differs from its native acknowledgement",
      );
    }
    await transfer(transport, archives);
    const manifestBytes = readFileSync(join(archives, "release-manifest.json"));
    const promoted = promoteManifest({
      manifestBytes,
      receipt,
      selection,
      releaseSource: ctx.sha,
      proofBytes,
    });
    assert.equal(promoted.version, environment.RELEASE_VERSION);
    const artifacts = [];
    const execution = (name) => {
      const matches = receipt.executions.filter(
        (item) => item.job.name === name,
      );
      assert.equal(matches.length, 1, `Missing original ${name}`);
      return matches[0];
    };
    for (const os of matrix.os) {
      for (const node of matrix.node) {
        const reference = node === promoted.runtimePolicy.reference;
        const producer = execution(`Product / Qualify ${os} / Node ${node}`);
        artifacts.push([
          reference ? `candidate-${os}` : `candidate-${os}-${node}`,
          producer,
        ]);
        if (reference)
          artifacts.push(
            [`recipient-${os}`, producer],
            [`performance-${os}`, producer],
          );
      }
    }
    const distribution = execution("Distribution");
    const distributionName = `release-distribution-${distribution.runAttempt}`;
    artifacts.push([distributionName, distribution]);
    for (const [name, producer] of artifacts) {
      const artifact = nativeBinding
        ? await acknowledged({
            execution: producer,
            name,
            role: producer === distribution ? "release-distribution" : name,
            workflow:
              producer === distribution
                ? ".github/workflows/ci.yml"
                : ".github/workflows/qualification.yml",
          })
        : selectQualificationArtifact(
            legacyInventory.artifacts,
            name,
            producer,
          );
      await transfer(artifact, join(scratch, "evidence", name));
    }
    retainPromotedManifest(archives, promoted, manifestBytes, proofBytes);
    if (promoted.sourcePackageFilename === undefined) {
      const producerLockPath = join(archives, "build-package-lock.json");
      const retainedLock = existsSync(producerLockPath);
      const producerLock = readFileSync(
        retainedLock ? producerLockPath : "package-lock.json",
      );
      assert.equal(hash(producerLock), promoted.source.lockSha256);
      if (!retainedLock)
        writeFileSync(producerLockPath, producerLock, { flag: "wx" });
    }
    assert.equal((await read("/git/ref/heads/main")).object.sha, ctx.sha);
    admitted = true;
    cpSync(archives, destination, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    cpSync(
      join(scratch, "evidence"),
      join(destination, "qualification-evidence"),
      { recursive: true },
    );
    return {
      reused: "true",
      source: promoted.source.head,
      originalRun: selection.run.id,
      originalAttempt: selection.proofAttempt ?? selection.run.run_attempt,
      distribution: `release-distribution-${distribution.runAttempt}`,
    };
  } catch (error) {
    // An output failure is a failed job, never permission to run another route.
    if (admitted) throw error;
    return {
      reused: "false",
      reason: String(error.message)
        .split("\n")[0]
        .replace(/[^a-zA-Z0-9 .,:_()/-]/gu, "")
        .slice(0, 200),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const matrix = JSON.parse(process.env.RELEASE_MATRIX);
  const read = createReleaseReuseReader(process.env.GH_TOKEN, { matrix });
  const result =
    process.env.FORCE_FRESH === "true"
      ? { reused: "false", reason: "Owner requested fresh qualification" }
      : await reuseQualification({
          matrix,
          read,
          destination: resolve(process.argv[2]),
        });
  publishCiResult(
    result,
    result.reused === "true"
      ? `REUSED: original CI ${result.originalRun}/${result.originalAttempt}; archives unchanged; no source, native, runtime or performance matrices repeated.`
      : `FRESH_REQUIRED: ${result.reason}. Running full qualification.`,
  );
}
