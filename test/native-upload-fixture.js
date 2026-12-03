// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function fixtureBlob(path, data) {
  const bytes = Buffer.from(data);
  return {
    path,
    type: "file",
    encoding: "base64",
    size: bytes.length,
    sha: createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex"),
    content: bytes.toString("base64"),
  };
}

export function historicalUploadBlob(path, version) {
  const clean = path.split("?")[0].replace(/^\/contents\//u, "");
  const data =
    clean === "package.json"
      ? JSON.stringify({ version })
      : readFileSync(
          new URL(
            "./fixtures/native-artifact-history/" + clean.split("/").at(-1),
            import.meta.url,
          ),
        );
  return fixtureBlob(clean, data);
}

export function acknowledgement({ run, job, id, digest, role, workflow }) {
  const checkId = Number(job.check_run_url.split("/").at(-1));
  return {
    title: "markdown-quality-native-artifact-v1",
    annotation_level: "notice",
    path: workflow,
    start_line: 1,
    end_line: 1,
    message: JSON.stringify({
      role,
      runId: run.id,
      attempt: job.run_attempt,
      checkRunId: checkId,
      artifactId: id,
      artifactDigest: digest,
    }),
  };
}

export function nativeCheck(run, job, count) {
  const id = Number(job.check_run_url.split("/").at(-1));
  return {
    id,
    app: { id: 15368 },
    check_suite: { id: run.check_suite_id },
    head_sha: run.head_sha,
    details_url:
      "https://github.com/" +
      run.repository.full_name +
      "/actions/runs/" +
      run.id +
      "/job/" +
      job.id,
    status: "completed",
    conclusion: "success",
    output: { annotations_count: count },
  };
}
