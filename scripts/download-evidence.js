// SPDX-License-Identifier: AGPL-3.0-only
/** Download once, verify exact native metadata/digest, then bounded extraction. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRepositoryReader } from "./github-evidence.js";
import { native, budgets } from "./qualification-process.js";
import { artifactLimits } from "./artifact-policy.js";

export async function readEvidenceBytes({
  id,
  read,
  runId,
  repositoryId,
  headRepositoryId = repositoryId,
  headSha,
  expectedArtifact,
  maximum = artifactLimits.payloadBytes,
  now = Date.now,
  deadline = Math.min(read.deadline ?? Infinity, now() + budgets.collection),
}) {
  assert.ok(Number.isSafeInteger(id) && id > 0);
  const admit = (metadata) => {
    assert.equal(metadata.id, id);
    assert.match(metadata.digest, /^sha256:[a-f0-9]{64}$/u);
    if (expectedArtifact) {
      assert.equal(id, expectedArtifact.id);
      assert.equal(metadata.name, expectedArtifact.name);
      // The pinned stock stage uploader acknowledges ID, name and digest.
      if (Object.hasOwn(expectedArtifact, "size_in_bytes"))
        assert.equal(
          metadata.size_in_bytes,
          expectedArtifact.size_in_bytes,
          "Artifact size differs from the original acknowledgment",
        );
      assert.equal(
        metadata.digest,
        expectedArtifact.digest,
        "Artifact digest differs from the original acknowledgment",
      );
    }
    assert.equal(metadata.workflow_run.id, runId);
    assert.equal(metadata.workflow_run.repository_id, repositoryId);
    assert.equal(metadata.workflow_run.head_repository_id, headRepositoryId);
    assert.equal(metadata.workflow_run.head_sha, headSha);
    assert.ok(
      Number.isSafeInteger(metadata.size_in_bytes) &&
        metadata.size_in_bytes > 0 &&
        metadata.size_in_bytes <= maximum + artifactLimits.envelopeBytes,
    );
    if (metadata.expired === true) {
      const error = new Error(`Authenticated artifact ${id} has expired`);
      error.code = "EVIDENCE_ARTIFACT_EXPIRED";
      throw error;
    }
    assert.equal(metadata.expired, false);
  };
  const metadata = await read(`/actions/artifacts/${id}`, {
    pendingArtifact: true,
  });
  admit(metadata);
  const size = metadata.size_in_bytes,
    digest = metadata.digest;
  const bytes = await read(`/actions/artifacts/${id}/zip`, {
    raw: true,
    maximumBytes: maximum + artifactLimits.envelopeBytes,
  });
  assert.equal(bytes.length, size);
  assert.equal(
    `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    digest,
  );
  // Finish the shared network lookup before the separate extraction phase.
  // Provider conflict/expiry must fail before any payload is materialized.
  const retained = await read(`/actions/artifacts/${id}`, {
    pendingArtifact: true,
  });
  assert.equal(retained.digest, digest);
  assert.equal(retained.size_in_bytes, size);
  admit(retained);
  assert.ok(
    now() < deadline,
    "Artifact transfer budget exhausted before extraction",
  );
  return { bytes, metadata };
}

export async function downloadEvidence({
  destination,
  read,
  maximum = artifactLimits.payloadBytes,
  now = Date.now,
  deadline = Math.min(read.deadline ?? Infinity, now() + budgets.collection),
  ...options
}) {
  const { bytes, metadata } = await readEvidenceBytes({
    ...options,
    read,
    maximum,
    now,
    deadline,
  });
  const scratch = mkdtempSync(
      join(process.env.RUNNER_TEMP ?? tmpdir(), "artifact-download-"),
    ),
    archive = join(scratch, "payload.zip");
  writeFileSync(archive, bytes, { flag: "wx" });
  mkdirSync(destination, { recursive: true });
  const remaining = deadline - now();
  assert.ok(
    remaining > 0 && remaining <= budgets.collection,
    "Artifact transfer budget exhausted before extraction",
  );
  try {
    native(
      process.platform === "win32" ? "python" : "python3",
      [
        fileURLToPath(new URL("./extract-artifact.py", import.meta.url)),
        archive,
        destination,
        String(maximum),
      ],
      { timeout: remaining, phase: "artifact-extract" },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return metadata;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const deadline = Date.now() + budgets.collection - 2000;
  const pull =
    process.env.GITHUB_EVENT_NAME === "pull_request"
      ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
          .pull_request
      : null;
  const read = createRepositoryReader({
    repository: process.env.GITHUB_REPOSITORY,
    token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
    budgetMs: budgets.collection,
    deadline: deadline - budgets.pack,
  });
  await downloadEvidence({
    id: Number(process.argv[2]),
    destination: resolve(process.argv[3]),
    read,
    runId: Number(process.env.GITHUB_RUN_ID),
    repositoryId: Number(process.env.GITHUB_REPOSITORY_ID),
    headRepositoryId:
      pull?.head.repo.id ?? Number(process.env.GITHUB_REPOSITORY_ID),
    headSha: pull?.head.sha ?? process.env.GITHUB_SHA,
    deadline,
  });
}
