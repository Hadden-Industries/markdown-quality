// SPDX-License-Identifier: AGPL-3.0-only
import { isDeepStrictEqual } from "node:util";
import { metadata } from "./contracts.js";

const sha256 = /^[a-f0-9]{64}$/u;
const fields = {
  sourceCommitId: /^[a-f0-9]{40}$/u,
  packageVersion: /^4\./u,
  coreArchiveSha256: sha256,
  coreArchiveIntegrity: /^sha512-[A-Za-z0-9+/]{86}==$/u,
  lockSha256: sha256,
};

/** Bind a receipt's complete producer to the independently admitted profile. */
export function matchesTrustedProducer(
  producer,
  declared,
  { requireClean = true } = {},
) {
  return Boolean(
    producer &&
    declared?.engine &&
    Object.keys(declared).length === Object.keys(fields).length + 1 &&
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
