// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from OwlAPI's bounded reader and retry-after handling (source register).
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { budgets } from "./qualification-budgets.js";
import { artifactLimits } from "./artifact-policy.js";

/** One bounded collection covers original job inventories and retained payload transfers. */
export function createReleaseCollectionReader(token, options = {}) {
  return createRepositoryReader({
    ...options,
    repository,
    token,
    budgetMs: budgets.collection,
    maximumRequests: 128,
  });
}

/** Size only the qualification collections that reopen a complete job/role matrix. */
export function qualificationRequestLimit(mode, { platforms, runtimes }) {
  // The runtime matrix reader independently admits the actual platform and
  // version values. Use its existing cardinality ceilings here, including when
  // opening a historical run before its retained manifest is available.
  assert.ok(
    Number.isSafeInteger(platforms) && platforms >= 1 && platforms <= 2,
  );
  assert.ok(Number.isSafeInteger(runtimes) && runtimes >= 1 && runtimes <= 12);
  const lanes = platforms * runtimes;
  const checks = 1 + artifactLimits.acknowledgementPages;
  // A full acknowledgement-bound transfer reads metadata for the ACK, before
  // and after the ZIP, plus the ZIP endpoint and its possible storage redirect.
  const transfer = 5;
  // The reference job binds the archive and seed; every lane binds its
  // installed proof. Each reference lane also owns a measured ZIP; its ACK
  // shares the same completed check.
  const ciOriginals = (lanes + platforms + 2) * transfer + (lanes + 1) * checks;
  switch (mode) {
    case "archive": {
      const artifacts = 2 * lanes + 3 * platforms + 4;
      const producers = 2 * lanes + 4;
      // Two runs' attempt inventories and workflow/package blobs. Four is the
      // maximum number of legacy stage origins including the continuation.
      const stageOrigins = 4;
      const provenanceReads = stageOrigins * 10 + 4;
      return (
        artifacts * transfer +
        producers * checks +
        2 * artifactLimits.releaseAttempts +
        provenanceReads +
        artifacts
      );
    }
    case "reuse":
    case "observe": {
      // Selection and independent re-selection, complete attempt inventories,
      // the compact receipt, reference package and lock, lane transport
      // metadata, current source/commit fences, and one bounded re-read margin.
      const proof =
        28 + 2 * checks + 3 * artifactLimits.ciAttempts + ciOriginals + 12;
      if (mode === "observe") return proof + 1 + 2 * platforms;
      const predecessors = lanes + 2 * platforms + 1;
      return (
        proof +
        (predecessors + 1) * transfer +
        (lanes + 2) * checks +
        artifactLimits.ciAttempts +
        predecessors
      );
    }
    case "record":
      // Three roster observations, all prior attempts, and repeated fresh
      // observations of the current attempt while acceptance is still running.
      // Lane ACKs and installed ACKs share their completed checks.
      const currentAttemptReads = 5 * lanes + 15;
      const compactTransfers = 3 * lanes; // ACK metadata, raw and redirect
      return (
        6 +
        artifactLimits.ciAttempts +
        currentAttemptReads +
        ciOriginals +
        compactTransfers +
        12
      );
    default:
      throw new Error("Unrecognized qualification evidence collection");
  }
}

export function createQualificationEvidenceReader(
  token,
  mode,
  matrix,
  options = {},
) {
  const { now = Date.now, deadline = now() + budgets.collection } = options;
  return repositoryReader({
    ...options,
    repository,
    token,
    now,
    deadline,
    budgetMs: budgets.collection,
    maximumRequests: qualificationRequestLimit(mode, matrix),
    shareDeadline: true,
  });
}

const transientCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
export const transientReadError = (error) =>
  error?.name === "TimeoutError" ||
  transientCodes.has(error?.code) ||
  transientCodes.has(error?.cause?.code);
const rateLimited = (response) =>
  response?.status === 429 ||
  (response?.status === 403 &&
    (response.headers.has("retry-after") ||
      response.headers.get("x-ratelimit-remaining") === "0"));
export function retryDelay(response, attempt, now, random = Math.random) {
  const hint = response?.headers?.get("retry-after");
  const seconds = hint?.trim() ? Number(hint) : NaN;
  const retry = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(hint) - now;
  const reset =
    Number(response?.headers?.get("x-ratelimit-reset")) * 1000 - now;
  const exhausted = response?.headers?.get("x-ratelimit-remaining") === "0";
  return Math.max(
    1000 * 2 ** attempt * (1 + random() * 0.25),
    Number.isFinite(retry) ? retry : 0,
    exhausted && Number.isFinite(reset) ? reset : 0,
    rateLimited(response) &&
      !Number.isFinite(retry) &&
      !(exhausted && Number.isFinite(reset))
      ? 60000
      : 0,
  );
}

/** Read retries never encompass JSON/schema/provenance admission or writes.
 * A known artifact ID may opt into delayed metadata visibility; ordinary 404s
 * remain terminal and the same request/deadline budget owns every attempt.
 */
export function createRepositoryReader(options = {}) {
  assert.ok(
    options.maximumRequests === undefined || options.maximumRequests <= 128,
  );
  return repositoryReader(options);
}

function repositoryReader({
  repository,
  token,
  fetchImpl = fetch,
  now = Date.now,
  sleep = delay,
  random = Math.random,
  budgetMs = budgets.read,
  deadline = now() + budgetMs,
  accept = "application/vnd.github+json",
  maximumDownloadBytes = artifactLimits.collectionBytes,
  maximumRequests = 64,
  shareDeadline = false,
} = {}) {
  assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u);
  assert.ok(token, "Read-only GitHub token unavailable");
  assert.ok([budgets.read, budgets.collection].includes(budgetMs));
  assert.ok(Number.isSafeInteger(maximumRequests) && maximumRequests > 0);
  assert.ok(
    Number.isSafeInteger(maximumDownloadBytes) && maximumDownloadBytes > 0,
  );
  const downloadLimit = Math.min(
    maximumDownloadBytes,
    artifactLimits.collectionBytes,
  );
  const end = Math.min(deadline, now() + budgetMs);
  let requests = 0,
    bytesRead = 0,
    metadataBytesRead = 0,
    downloadBytesRead = 0;
  const limit = () =>
    Object.assign(new Error("GitHub evidence lookup budget exhausted"), {
      code: "LOOKUP_LIMIT_EXCEEDED",
    });
  const read = async (
    path,
    {
      raw = false,
      maximumBytes = artifactLimits.proofBytes,
      pendingArtifact = false,
    } = {},
  ) => {
    assert.ok(
      path === "" || /^\/[A-Za-z0-9_./?=&%-]+$/u.test(path),
      "Invalid repository evidence path",
    );
    assert.ok(!path.includes("..") && !path.includes("//"));
    assert.equal(typeof pendingArtifact, "boolean");
    assert.ok(
      !pendingArtifact ||
        (!raw && /^\/actions\/artifacts\/[1-9]\d*$/u.test(path)),
      "Delayed visibility applies only to exact artifact metadata IDs",
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = end - now();
      if (requests >= maximumRequests || remaining <= 0) throw limit();
      requests++;
      let response, bytes;
      try {
        response = await fetchImpl(
          `https://api.github.com/repos/${repository}${path}`,
          {
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(remaining),
            headers: {
              Accept: accept,
              Authorization: `Bearer ${token}`,
              "X-GitHub-Api-Version": "2026-03-10",
            },
          },
        );
        if (raw && response.status === 302) {
          const location = new URL(response.headers.get("location"));
          assert.ok(
            location.protocol === "https:" &&
              !location.username &&
              !location.password &&
              !location.hash &&
              (location.hostname.endsWith(".blob.core.windows.net") ||
                location.hostname.endsWith(".actions.githubusercontent.com")),
            "Unexpected artifact storage origin",
          );
          await response.body?.cancel();
          if (++requests > maximumRequests || now() >= end) throw limit();
          // Never forward the GitHub credential to signed object-storage URLs.
          response = await fetchImpl(location, {
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.timeout(end - now()),
          });
        }
        if (!response.ok)
          throw Object.assign(
            new Error(`GitHub evidence HTTP ${response.status}`),
            {
              httpStatus: response.status,
              headers: response.headers,
              retryable:
                (pendingArtifact && response.status === 404) ||
                [408, 500, 502, 503, 504].includes(response.status) ||
                rateLimited(response),
            },
          );
        assert.ok(response.body, "Missing GitHub evidence body");
        let size = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          size += chunk.byteLength;
          bytesRead += chunk.byteLength;
          if (raw) downloadBytesRead += chunk.byteLength;
          else metadataBytesRead += chunk.byteLength;
          if (
            size > maximumBytes ||
            metadataBytesRead > artifactLimits.metadataBytes ||
            downloadBytesRead > downloadLimit ||
            now() >= end
          )
            throw limit();
          chunks.push(chunk);
        }
        bytes = Buffer.concat(chunks);
      } catch (error) {
        if (attempt === 2 || !(error.retryable || transientReadError(error)))
          throw error;
      } finally {
        if (response?.body && !response.bodyUsed)
          await response.body.cancel().catch(() => {});
      }
      if (bytes !== undefined) {
        if (now() >= end) throw limit();
        return raw
          ? bytes
          : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      }
      const wait = retryDelay(response, attempt, now(), random);
      console.error(
        JSON.stringify({
          phase: "github-evidence-read",
          state: "retry",
          attempt: attempt + 1,
          requests,
          bytesRead,
          metadataBytesRead,
          downloadBytesRead,
          delayMs: Math.ceil(wait),
          remainingMs: end - now(),
        }),
      );
      if (wait >= end - now())
        throw Object.assign(limit(), {
          retryAt: now() + wait,
          httpStatus: response?.status,
          headers: response?.headers,
        });
      await sleep(wait);
    }
  };
  if (shareDeadline) Object.defineProperty(read, "deadline", { value: end });
  return read;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const budgetMs = process.argv.includes("--binary")
      ? budgets.collection
      : budgets.read;
    const read = createRepositoryReader({
      repository: process.env.GITHUB_REPOSITORY ?? repository,
      token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
      accept: process.argv.includes("--sarif")
        ? "application/sarif+json"
        : "application/vnd.github+json",
      budgetMs,
      deadline: Date.now() + budgetMs - 2000,
    });
    const path = process.argv[2];
    if (process.argv[3] === "--paginate") {
      const pages = [];
      for (let page = 1; page <= 100; page++) {
        const result = await read(
          `${path}${path.includes("?") ? "&" : "?"}page=${page}`,
        );
        pages.push(result);
        const items = Array.isArray(result)
          ? result
          : Object.values(result).find(Array.isArray);
        assert.ok(items, "Missing paginated collection");
        if (items.length < 100) {
          console.log(JSON.stringify(pages));
          break;
        }
        assert.ok(page < 100, "GitHub pagination bound exceeded");
      }
    } else if (process.argv.includes("--binary")) {
      const maximumBytes = Number(
        process.env.MARKDOWN_QUALITY_ARTIFACT_MAXIMUM_BYTES ??
          artifactLimits.proofBytes,
      );
      assert.ok(
        Number.isSafeInteger(maximumBytes) &&
          maximumBytes > 0 &&
          maximumBytes <= artifactLimits.collectionBytes,
      );
      process.stdout.write(await read(path, { raw: true, maximumBytes }));
    } else console.log(JSON.stringify(await read(path)));
  } catch (error) {
    console.error(
      JSON.stringify({
        githubEvidenceError: {
          message: error.message,
          code: error.code,
          httpStatus: error.httpStatus,
        },
      }),
    );
    process.exitCode = 1;
  }
}
