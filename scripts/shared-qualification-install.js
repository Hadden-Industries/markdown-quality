// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readBoundedFile, safePath } from "../src/consumer-root.js";
import { decode, digest, exceeds, fail } from "../src/contracts.js";
import { executionEnvironment } from "../src/execution.js";
import {
  createPrivateDirectory,
  verifyPrivateDirectory,
} from "../src/private-directory.js";
import { npmCommand } from "./commands.js";
import { archiveDigests } from "./release-bytes.js";
import { corePackage, nativeReleasePackages } from "./release-identity.js";
import { releaseContract } from "./release-coordinates.js";
import { assertFirstPartyDependencies } from "./core-package-stage.js";

const memberName = (root, path) => relative(root, path).split(sep).join("/");

/** Use the strongest supported digest stated by this dependency's lock entry. */
function archiveIntegrity(integrity) {
  if (typeof integrity !== "string") return undefined;
  const hashes = integrity.trim().split(/\s+/u);
  for (const [algorithm, length] of [
    ["sha512", 64],
    ["sha384", 48],
    ["sha256", 32],
  ]) {
    const prefix = `${algorithm}-`;
    const stated = hashes.filter((hash) => hash.startsWith(prefix));
    if (!stated.length) continue;
    const expected = stated
      .map((hash) => hash.slice(prefix.length).split("?", 1)[0])
      .filter((value) => {
        if (value.length !== Math.ceil(length / 3) * 4) return false;
        const bytes = Buffer.from(value, "base64");
        return bytes.length === length && bytes.toString("base64") === value;
      });
    return expected.length ? { algorithm, expected } : undefined;
  }
  return undefined;
}

function httpsArchive(value) {
  if (
    typeof value !== "string" ||
    !value.startsWith("https://") ||
    !URL.canParse(value)
  )
    return false;
  const url = new URL(value);
  return !url.username && !url.password;
}

/** Prepare the exact approved npm graph and its local archives for private installation. */
export function readTrustedInstallInputs(trustedRoot, profile) {
  const { toolchain, trustedProducer } = profile;
  const lockFile = safePath(trustedRoot, toolchain.lockFile, { file: true });
  const graph = dirname(lockFile);
  if (
    basename(lockFile) !== "package-lock.json" ||
    lstatSync(join(graph, "npm-shrinkwrap.json"), { throwIfNoEntry: false })
  )
    fail(
      "LOCK_CHANGED",
      "Shared qualification requires a single canonical package-lock.json.",
    );
  const coreFile = safePath(trustedRoot, toolchain.coreArchive, { file: true });
  const read = (file) =>
    readBoundedFile(
      trustedRoot,
      file,
      profile.maxStagedDataBytes,
      "STAGING_LIMIT",
      "Trusted install input exceeds its admission bound.",
    ).bytes;
  const lockBytes = read(lockFile);
  if (digest(lockBytes) !== trustedProducer.lockSha256)
    fail(
      "LOCK_CHANGED",
      "Frozen trusted lock differs from the profile producer.",
    );
  const lock = JSON.parse(decode(lockBytes));
  const coreBytes = read(coreFile);
  const core = archiveDigests(coreBytes);
  const locked = lock.packages?.[`node_modules/${corePackage}`];
  if (
    ![2, 3].includes(lock.lockfileVersion) ||
    core.sha256 !== trustedProducer.coreArchiveSha256 ||
    core.integrity !== trustedProducer.coreArchiveIntegrity ||
    locked?.integrity !== core.integrity ||
    locked.version !== trustedProducer.packageVersion ||
    Object.keys(lock.packages).some((location) =>
      Object.values(nativeReleasePackages).some((name) =>
        location.endsWith(`node_modules/${name}`),
      ),
    )
  )
    fail(
      "PRODUCER_IDENTITY",
      "Trusted lock and core archive identities differ.",
    );

  const archives = new Map([[coreFile, coreBytes]]);
  let total = lockBytes.length + coreBytes.length;
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (location === "") continue;
    const local =
      typeof entry?.resolved === "string" && entry.resolved.startsWith("file:");
    const pin = archiveIntegrity(entry?.integrity);
    // npm may fetch missing bundled packages separately. A bundle flag alone
    // cannot bind the bytes of that fallback to the approved graph.
    if (
      entry?.link ||
      !location.startsWith("node_modules/") ||
      /[:\\]/u.test(location) ||
      location.split("/").some((part) => ["", ".", ".."].includes(part)) ||
      !pin ||
      (!local && !httpsArchive(entry?.resolved))
    )
      fail(
        "LOCK_CHANGED",
        `Trusted dependency requires a pinned local or HTTPS archive at ${location}.`,
      );
    if (!local) continue;
    const name = decodeURIComponent(entry.resolved.slice("file:".length));
    if (!name || /^[/\\]|[:\\\u0000-\u001f]/u.test(name))
      fail(
        "LOCK_CHANGED",
        "Local locked archives require relative, portable paths.",
      );
    const path = safePath(trustedRoot, resolve(graph, name), { file: true });
    if (entry === locked && path !== coreFile)
      fail(
        "PRODUCER_IDENTITY",
        "The effective core lock entry points to another archive.",
      );
    if (!archives.has(path)) {
      const bytes = read(path);
      total += bytes.length;
      if (exceeds(total, profile.maxStagedDataBytes))
        fail(
          "STAGING_LIMIT",
          "Trusted local archives exceed the install admission bound.",
        );
      archives.set(path, bytes);
    }
    if (
      entry !== locked &&
      !pin.expected.includes(
        createHash(pin.algorithm).update(archives.get(path)).digest("base64"),
      )
    )
      fail(
        "LOCK_CHANGED",
        `Local archive integrity differs from the frozen lock at ${location}.`,
      );
  }
  if (exceeds(total, profile.maxStagedDataBytes))
    fail(
      "STAGING_LIMIT",
      "Trusted local archives exceed the install admission bound.",
    );

  return {
    archives,
    coreFile,
    coreBytes,
    graph,
    lockBytes,
    lockMember: memberName(trustedRoot, lockFile),
  };
}

/** Keep dependency acquisition and checker execution inside one verified install. */
export async function withTrustedQualificationInstall(
  {
    trustedRoot,
    profile,
    readApproved,
    python,
    temporaryRoot = tmpdir(),
    install = npmCommand,
  },
  qualify,
) {
  if (digest(readApproved(profile.profilePath)) !== profile.profileSha256)
    fail(
      "PRODUCER_IDENTITY",
      "The execution profile differs from the approved trusted commit.",
    );
  const input = readTrustedInstallInputs(trustedRoot, profile);
  const packageMember = memberName(
    trustedRoot,
    join(input.graph, "package.json"),
  );
  const manifest = readApproved(packageMember);
  const temporary = join(
    realpathSync(temporaryRoot),
    `mq-checker-${randomUUID()}`,
  );
  const identity = createPrivateDirectory(temporary, profile.analyzerLimits);
  const stage = (member, bytes) => {
    const path = safePath(temporary, member, { missing: true });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    return path;
  };
  try {
    const packagePath = stage(packageMember, manifest);
    const lockPath = stage(input.lockMember, input.lockBytes);
    for (const [path, bytes] of input.archives)
      stage(memberName(trustedRoot, path), bytes);
    const graph = dirname(packagePath);
    install(
      [
        "ci",
        "--prefix",
        graph,
        "--global=false",
        "--workspaces=false",
        "--ignore-scripts",
        "--omit=optional",
        "--no-audit",
        "--no-fund",
      ],
      { cwd: graph },
    );
    verifyPrivateDirectory(temporary, identity);
    if (
      !input.lockBytes.equals(
        readBoundedFile(
          graph,
          lockPath,
          input.lockBytes.length,
          "LOCK_CHANGED",
          "Installed graph lock changed.",
        ).bytes,
      )
    )
      fail("LOCK_CHANGED", "Frozen trusted lock changed during acquisition.");

    const installed = safePath(graph, `node_modules/${corePackage}`);
    const entry = createRequire(packagePath).resolve(corePackage);
    safePath(installed, entry, { file: true });
    const archive = safePath(
      temporary,
      memberName(trustedRoot, input.coreFile),
      { file: true },
    );
    execFileSync(
      python,
      [
        "-I",
        "-B",
        fileURLToPath(new URL("./package-archive.py", import.meta.url)),
        "--verify-installed-core",
        archive,
        profile.trustedProducer.coreArchiveSha256,
        installed,
        memberName(installed, entry),
        corePackage,
        profile.trustedProducer.packageVersion,
      ],
      {
        cwd: temporary,
        env: executionEnvironment(),
        stdio: "pipe",
        timeout: profile.runtimeProbeTimeoutMs ?? 0,
        maxBuffer: profile.maxRuntimeProbeOutputBytes ?? Infinity,
        windowsHide: true,
      },
    );
    if (
      releaseContract(profile.trustedProducer.packageVersion).backend ===
      "first-party"
    ) {
      const metadata = JSON.parse(
        decode(
          readBoundedFile(
            installed,
            "package.json",
            profile.maxStagedDataBytes,
            "PRODUCER_IDENTITY",
            "Installed core metadata exceeds the admission bound.",
          ).bytes,
        ),
      );
      assertFirstPartyDependencies(metadata);
      if (lstatSync(join(installed, "node_modules"), { throwIfNoEntry: false }))
        fail(
          "PRODUCER_IDENTITY",
          "Unexpected nested dependencies in installed first-party core.",
        );
    }
    return await qualify(entry);
  } finally {
    verifyPrivateDirectory(temporary, identity);
    rmSync(temporary, { recursive: true });
  }
}
