// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "../scripts/commands.js";
import { artifactLimits } from "../scripts/artifact-policy.js";
import { repositoryPython } from "../scripts/python-target.js";
import { consumer } from "./helpers.js";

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

/** Write the same bounded ZIP format the production uploader and extractor use. */
export function qualificationZip(t, files) {
  const root = consumer(t);
  const input = join(root, "input");
  mkdirSync(input);
  const archive = join(root, "contents.zip");
  for (const [name, content] of Object.entries(files)) {
    const target = join(input, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  native(repositoryPython(), [
    "-B",
    fileURLToPath(new URL("../scripts/pack-artifact.py", import.meta.url)),
    input,
    archive,
    String(artifactLimits.proofBytes),
  ]);
  return readFileSync(archive);
}

/** Provider fixtures serve exact ACKs, independent metadata and redirected raw bodies. */
export function qualificationArtifactProvider({ fallback } = {}) {
  const artifacts = new Map(),
    source = new Map(),
    annotations = new Map(),
    checks = new Map();
  const requests = [];
  let nextId = 900;
  const add = ({
    run,
    job,
    role,
    name,
    workflow,
    bytes,
    artifactId,
    pad = 0,
  }) => {
    const id = artifactId ?? nextId++;
    const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    const artifact = {
      id,
      name,
      digest,
      size_in_bytes: bytes.length,
      expired: false,
      expires_at: "2099-12-03T00:00:00Z",
      created_at: new Date(Date.parse(job.completed_at) + 1_000).toISOString(),
      workflow_run: {
        id: run.id,
        repository_id: run.repository.id,
        head_repository_id: run.head_repository.id,
        head_sha: run.head_sha,
      },
    };
    assert.ok(!artifacts.has(id));
    artifacts.set(id, { artifact, bytes });
    const checkId = Number(job.check_run_url.split("/").at(-1));
    if (!annotations.has(checkId)) {
      annotations.set(
        checkId,
        Array.from({ length: pad }, () => ({ title: "Unrelated annotation" })),
      );
      checks.set(checkId, { run, job });
    }
    annotations
      .get(checkId)
      .push(acknowledgement({ run, job, id, digest, role, workflow }));
    return artifact;
  };
  const fetchImpl = async (target, options) => {
    const url = new URL(target);
    if (url.hostname === "artifacts.blob.core.windows.net") {
      assert.equal(options.headers?.Authorization, undefined);
      requests.push("redirect:" + url.pathname);
      return new Response(artifacts.get(Number(url.pathname.slice(1))).bytes);
    }
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(options.headers.Authorization, "Bearer fixture-token");
    const path =
      url.pathname.replace(
        /^\/repos\/Hadden-Industries\/markdown-quality/u,
        "",
      ) + url.search;
    requests.push(path);
    if (source.has(path)) {
      const item = source.get(path);
      return Response.json(typeof item === "function" ? item() : item);
    }
    const match = /^\/actions\/artifacts\/(\d+)(\/zip)?$/u.exec(path);
    if (match && artifacts.has(Number(match[1]))) {
      if (match[2])
        return new Response(null, {
          status: 302,
          headers: {
            Location: "https://artifacts.blob.core.windows.net/" + match[1],
          },
        });
      return Response.json(artifacts.get(Number(match[1])).artifact);
    }
    const check =
      /^\/check-runs\/(\d+)(?:\/annotations\?per_page=100&page=(\d+))?$/u.exec(
        path,
      );
    if (check && checks.has(Number(check[1]))) {
      const id = Number(check[1]),
        rows = annotations.get(id);
      if (check[2]) {
        const offset = (Number(check[2]) - 1) * 100;
        return Response.json(rows.slice(offset, offset + 100));
      }
      const { run, job } = checks.get(id);
      return Response.json(nativeCheck(run, job, rows.length));
    }
    if (fallback) return Response.json(await fallback(path));
    throw new Error("Unexpected qualification provider request " + path);
  };
  return { add, source, requests, checks, annotations, artifacts, fetchImpl };
}
