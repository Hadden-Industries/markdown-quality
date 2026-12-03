// SPDX-License-Identifier: AGPL-3.0-only
/** Compact, raw, digest-bound evidence through the maintained Actions SDK. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  readFileSync,
  mkdtempSync,
  appendFileSync,
  constants,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { native, budgets } from "./qualification-process.js";
import { transientReadError } from "./github-evidence.js";
import { artifactLimits } from "./artifact-policy.js";
import {
  directoryIdentity,
  protectEmptyDirectory,
} from "../src/private-directory.js";

const digest = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
/** SDK acknowledgements may omit the prefix; downstream evidence uses one form. */
function canonicalArtifactDigest(value) {
  assert.match(
    value,
    /^(?:sha256:)?[a-f0-9]{64}$/u,
    "Invalid native artifact SHA256",
  );
  assert.ok(value.length === 64 || value.length === 71);
  return value.startsWith("sha256:") ? value : `sha256:${value}`;
}
export function bundleArtifactName(name) {
  assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,200}$/u);
  return name.endsWith(".zip") ? name : `${name}.zip`;
}

const maxSdkReply = 32 * 1024;
const sdkModes = ["sdk-upload", "sdk-lookup"];

function sdkArtifact(value, selectedName) {
  assert.ok(Number.isSafeInteger(value.id) && value.id > 0);
  assert.ok(Number.isSafeInteger(value.size) && value.size > 0);
  const name = value.name ?? selectedName;
  assert.equal(name, selectedName);
  return {
    id: value.id,
    digest: canonicalArtifactDigest(value.digest),
    size: value.size,
    name,
  };
}

function sdkDisposition(error) {
  const code = error?.code ?? error?.cause?.code;
  const timedOut = error?.name === "TimeoutError";
  const acceptedCode =
    typeof code === "string" && transientReadError({ code }) ? code : null;
  const httpStatus = error?.httpStatus ?? error?.statusCode ?? error?.status;
  return {
    code: timedOut ? "ETIMEDOUT" : acceptedCode,
    httpStatus:
      Number.isSafeInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599
        ? httpStatus
        : null,
  };
}

function safeSdkError(disposition) {
  const error = new Error("Artifact SDK operation failed");
  const { code, httpStatus } = sdkDisposition(disposition);
  if (code) error.code = code;
  if (httpStatus) error.httpStatus = httpStatus;
  return error;
}

function sdkReply(raw, mode, name) {
  assert.ok(typeof raw === "string" && Buffer.byteLength(raw) <= maxSdkReply);
  const reply = JSON.parse(raw);
  assert.ok(typeof reply?.ok === "boolean");
  assert.deepEqual(
    Object.keys(reply).sort(),
    reply.ok ? ["ok", "result"] : ["error", "ok"],
  );
  if (!reply.ok) {
    assert.deepEqual(Object.keys(reply.error).sort(), ["code", "httpStatus"]);
    assert.deepEqual(reply.error, sdkDisposition(reply.error));
    return { ok: false, error: reply.error };
  }
  const artifact = (value) => {
    assert.deepEqual(Object.keys(value).sort(), [
      "digest",
      "id",
      "name",
      "size",
    ]);
    return sdkArtifact(value, name);
  };
  if (mode === "sdk-upload")
    return { ok: true, result: artifact(reply.result) };
  assert.ok(Array.isArray(reply.result) && reply.result.length <= 1);
  return { ok: true, result: reply.result.map(artifact) };
}

/** Only an admitted structured reply crosses the SDK child boundary. */
export function invokeArtifactSdk(args, timeout, command = native) {
  const [mode, selected] = args;
  assert.ok(sdkModes.includes(mode));
  const name = mode === "sdk-upload" ? basename(selected) : selected;
  let received, failed;
  try {
    received = command(
      process.env.MARKDOWN_QUALITY_PRODUCER_NODE ?? process.execPath,
      [fileURLToPath(import.meta.url), ...args],
      { timeout, maxBuffer: maxSdkReply, phase: "artifact-sdk" },
    );
  } catch (error) {
    failed = error;
    received = error.stdout;
  }
  let reply;
  try {
    reply = sdkReply(received, mode, name);
  } catch {
    // Native errors contain raw process tails. Never reuse them as a cause.
    throw safeSdkError(failed ? { code: failed.code } : undefined);
  }
  if (!reply.ok) throw safeSdkError(reply.error);
  if (failed) throw safeSdkError({ code: failed.code });
  return reply.result;
}

export async function recoverableUpload({
  name,
  sha256,
  size,
  upload,
  lookup,
  now = Date.now,
  sleep = delay,
  deadline = now() + budgets.upload,
}) {
  assert.equal(canonicalArtifactDigest(sha256), sha256);
  const end = Math.min(deadline, now() + budgets.upload);
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (now() >= end)
      throw new Error("Artifact upload/reconciliation budget exhausted");
    const selected =
      attempt === 1
        ? name
        : /\.[a-z]+$/u.test(name)
          ? name.replace(/(\.[a-z]+)$/u, `-recovery-${attempt}$1`)
          : `${name}-recovery-${attempt}`;
    let failure, result;
    try {
      result = await upload(selected, end - now());
    } catch (error) {
      failure = error;
    }
    if (!failure) {
      assert.ok(Number.isSafeInteger(result.id) && result.id > 0);
      const observedDigest = canonicalArtifactDigest(result.digest);
      assert.equal(observedDigest, sha256);
      assert.equal(result.size, size);
      return {
        id: result.id,
        digest: observedDigest,
        size: result.size,
        name: selected,
      };
    }
    // An interrupted write has an unknown provider outcome. Only complete,
    // read-only lookups may establish adoption or absence before a fresh name.
    for (let observation = 0; observation < 3; observation++) {
      if (now() >= end)
        throw new Error("Artifact reconciliation budget exhausted", {
          cause: failure,
        });
      const matches = await lookup(selected, end - now());
      assert.ok(
        Array.isArray(matches) && matches.length <= 1,
        "Conflicting artifact candidates",
      );
      if (matches.length) {
        const found = matches[0];
        assert.ok(Number.isSafeInteger(found.id) && found.id > 0);
        const observedDigest = canonicalArtifactDigest(found.digest);
        assert.equal(observedDigest, sha256, "Artifact digest differs");
        assert.equal(found.size, size, "Artifact size differs");
        return {
          id: found.id,
          size: found.size,
          digest: observedDigest,
          name: selected,
          reconciled: true,
        };
      }
      if (observation < 2) {
        const wait = 1000 * 2 ** observation;
        if (wait >= end - now()) throw failure;
        await sleep(wait);
      }
    }
    if (
      !transientReadError(failure) &&
      ![408, 429, 500, 502, 503, 504].includes(failure.httpStatus)
    )
      throw failure;
  }
  throw new Error("Artifact upload attempt bound exhausted");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const began = Date.now();
  const [mode, selectedPath, retention = "30"] = process.argv.slice(2);
  let pathOrName = selectedPath;
  if (sdkModes.includes(mode)) {
    const reply = process.stdout.write.bind(process.stdout);
    // SDK masks and diagnostic streams are private to the worker. They are
    // unnecessary in the runner because no underlying SDK text is forwarded.
    const discard = (_message, encoding, callback) => {
      const completed = typeof encoding === "function" ? encoding : callback;
      if (typeof completed === "function") queueMicrotask(completed);
      return true;
    };
    process.stdout.write = process.stderr.write = discard;
    try {
      const { DefaultArtifactClient } = await import("@actions/artifact");
      const client = new DefaultArtifactClient();
      let result;
      if (mode === "sdk-upload") {
        const name = basename(pathOrName);
        const uploaded = await client.uploadArtifact(
          name,
          [pathOrName],
          dirname(pathOrName),
          { skipArchive: true, retentionDays: Number(retention) },
        );
        result = sdkArtifact(uploaded, name);
      } else {
        const listed = await client.listArtifacts({ latest: false });
        assert.ok(listed.artifacts.length < 1000, "Incomplete artifact lookup");
        const matching = listed.artifacts.filter(
          (value) => value.name === pathOrName,
        );
        assert.ok(matching.length <= 1, "Conflicting artifact candidates");
        result = matching.map((value) => sdkArtifact(value, pathOrName));
      }
      reply(JSON.stringify({ ok: true, result }) + "\n");
    } catch (error) {
      reply(JSON.stringify({ ok: false, error: sdkDisposition(error) }) + "\n");
      process.exitCode = 1;
    }
  } else {
    assert.ok(["upload", "bundle"].includes(mode));
    const maximum =
      mode === "bundle"
        ? artifactLimits.payloadBytes
        : artifactLimits.proofBytes;
    let scratch, scratchIdentity;
    try {
      if (mode === "bundle") {
        const name = bundleArtifactName(process.argv[5]);
        scratch = mkdtempSync(
          join(process.env.RUNNER_TEMP, "artifact-transport-"),
        );
        scratchIdentity = directoryIdentity(scratch);
        protectEmptyDirectory(scratch);
        pathOrName = join(scratch, name);
        native(
          process.platform === "win32" ? "python" : "python3",
          [
            fileURLToPath(new URL("./pack-artifact.py", import.meta.url)),
            selectedPath,
            pathOrName,
            String(maximum),
          ],
          { timeout: budgets.upload, phase: "artifact-pack" },
        );
      }
      const stat = lstatSync(pathOrName);
      assert.ok(
        stat.isFile() &&
          !stat.isSymbolicLink() &&
          stat.size <=
            (mode === "bundle"
              ? maximum + artifactLimits.envelopeBytes
              : maximum),
        "Evidence must be a bounded regular file",
      );
      const bytes = readFileSync(pathOrName),
        sha256 = digest(bytes),
        name = basename(pathOrName);
      const result = await recoverableUpload({
        name,
        sha256,
        size: bytes.length,
        deadline: began + budgets.upload,
        upload: (selected, timeout) => {
          assert.equal(
            digest(readFileSync(pathOrName)),
            sha256,
            "Evidence changed during upload",
          );
          const path =
            selected === name
              ? pathOrName
              : join(dirname(pathOrName), selected);
          if (path !== pathOrName)
            copyFileSync(pathOrName, path, constants.COPYFILE_EXCL);
          return invokeArtifactSdk(["sdk-upload", path, retention], timeout);
        },
        lookup: (selected, timeout) =>
          invokeArtifactSdk(["sdk-lookup", selected], timeout),
      });
      console.log(JSON.stringify(result));
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(
          process.env.GITHUB_OUTPUT,
          `artifact-id=${result.id}\nartifact-name=${result.name}\nartifact-digest=${result.digest}\n`,
        );
    } finally {
      if (scratchIdentity) {
        assert.equal(
          directoryIdentity(scratch),
          scratchIdentity,
          "Transport directory identity changed",
        );
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  }
}
