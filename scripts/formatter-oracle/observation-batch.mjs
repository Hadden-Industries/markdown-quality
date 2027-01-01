// SPDX-License-Identifier: AGPL-3.0-only
// Transport proof for a single frozen subject and run identity.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function decodeObservationLine(text) {
  if (typeof text !== "string" || !text.endsWith("\n")) return null;
  const line = text.slice(0, text.endsWith("\r\n") ? -2 : -1);
  if (/[\r\n]/u.test(line)) return null;
  try {
    const result = JSON.parse(line);
    return result && typeof result === "object" && !Array.isArray(result)
      ? result
      : null;
  } catch {
    return null;
  }
}

export function encodeObservationBatch(identity, records) {
  const lines = [
    { type: "identity", identity },
    ...records.map(({ key, observation }) => ({
      type: "measurement",
      key,
      observation,
    })),
  ]
    .map((frame) => JSON.stringify(frame) + "\n")
    .join("");
  return (
    lines +
    JSON.stringify({
      type: "complete",
      count: records.length,
      digest: digest(lines),
    }) +
    "\n"
  );
}

export function admitObservationBatch(text, expected, exitCode) {
  const incomplete = (reason) => ({ status: "incomplete", reason });
  if (exitCode !== 0 || typeof text !== "string" || !text.endsWith("\n"))
    return incomplete("unsettled-worker");
  const lines = text.slice(0, -1).split("\n");
  let frames;
  try {
    frames = lines.map((line) => JSON.parse(line));
  } catch {
    return incomplete("malformed-worker-frame");
  }
  // Canonical framing rejects duplicate object keys and ambiguous byte forms.
  const canonical = frames.map((frame) => JSON.stringify(frame));
  if (!isDeepStrictEqual(canonical, lines))
    return incomplete("noncanonical-worker-frame");
  const first = frames.shift();
  const last = frames.pop();
  if (
    first?.type !== "identity" ||
    !isDeepStrictEqual(first.identity, expected.identity)
  )
    return incomplete("wrong-subject");
  const tail = lines.slice(0, -1).join("\n") + "\n";
  if (
    last?.type !== "complete" ||
    last.count !== frames.length ||
    last.digest !== digest(tail)
  )
    return incomplete("unverified-worker-footer");
  const keys = new Set(expected.keys);
  if (!keys.size || keys.size !== expected.keys.length)
    return incomplete("invalid-expected-measurements");
  for (const frame of frames)
    if (
      frame?.type !== "measurement" ||
      !keys.delete(frame.key) ||
      frame.observation === null ||
      typeof frame.observation !== "object"
    )
      return incomplete("unexpected-or-duplicate-measurement");
  if (keys.size) return incomplete("missing-measurement");
  return { status: "complete", records: frames };
}
