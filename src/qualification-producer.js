// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { metadata } from "./contracts.js";

const sha256 = /^[a-f0-9]{64}$/u;
const fields = {
  sourceCommitId: /^[a-f0-9]{40}$/u,
  coreArchiveSha256: sha256,
  coreArchiveIntegrity: /^sha512-[A-Za-z0-9+/]{86}==$/u,
  lockSha256: sha256,
};

const packageVersions = {
  3: /^4\./u,
  4: /^5\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u,
};

function matchesEngine(engine, version, format) {
  if (format === 3)
    return (
      engine?.backend === "wasm" && engine.target === "wasm32-unknown-unknown"
    );
  return (
    engine?.backend === "first-party" &&
    engine.target === "node" &&
    engine.version === version &&
    typeof engine.sourceSha256 === "string" &&
    sha256.test(engine.sourceSha256) &&
    Object.keys(engine).length === 4
  );
}

/** Bind a receipt's complete producer to the independently admitted profile. */
export function matchesTrustedProducer(
  producer,
  declared,
  { requireClean = true, format = 4 } = {},
) {
  const versionPattern = packageVersions[format];
  return Boolean(
    producer &&
    versionPattern &&
    typeof declared?.packageVersion === "string" &&
    versionPattern.test(declared.packageVersion) &&
    producer.packageVersion === declared.packageVersion &&
    matchesEngine(declared?.engine, declared?.packageVersion, format) &&
    Object.keys(declared).length === Object.keys(fields).length + 2 &&
    Object.entries(fields).every(
      ([name, pattern]) =>
        typeof declared[name] === "string" &&
        pattern.test(declared[name]) &&
        producer[name] === declared[name],
    ) &&
    isDeepStrictEqual(producer.engine, declared.engine) &&
    isDeepStrictEqual(producer.package, {
      name: metadata.name,
      version: declared.packageVersion,
    }) &&
    producer.source?.head === declared.sourceCommitId &&
    (!requireClean ||
      (producer.source.clean === true &&
        typeof producer.source.tree === "string" &&
        /^[a-f0-9]{40}$/u.test(producer.source.tree) &&
        typeof producer.source.lockSha256 === "string" &&
        sha256.test(producer.source.lockSha256))),
  );
}
