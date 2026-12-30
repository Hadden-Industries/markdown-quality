// SPDX-License-Identifier: AGPL-3.0-only
import {
  closeSync,
  fstatSync,
  lstatSync,
  readSync,
  realpathSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fail } from "./contracts.js";
import { contained } from "./path-containment.js";
import { bindGitExecutable, readGit } from "./host-git.js";
import {
  createOperationalObserver,
  operationalBoundary,
} from "./operational-boundaries.js";
import { fileIdentity, openRegularFile } from "./regular-file.js";
import { directoryIdentity } from "./private-directory.js";
export { contained } from "./path-containment.js";

export function safePath(
  root,
  input,
  {
    missing = false,
    file = false,
    document = false,
    admitDirectory,
    operationalObserver,
    checkpoint,
  } = {},
) {
  if (
    typeof input !== "string" ||
    input.includes("\0") ||
    input.replace(/^[A-Za-z]:[\\/]/u, "").includes(":")
  )
    fail("UNSAFE_PATH", "Invalid path.");
  const path = resolve(root, input);
  if (!contained(root, path))
    fail("UNSAFE_PATH", "Path escapes the consumer root.");
  const parts = relative(root, path).split(sep).filter(Boolean);
  if (document && operationalBoundary(parts.join("/")))
    fail(
      "UNSAFE_SELECTION",
      "Documents cannot use operational filesystem state.",
    );
  if (parts.length === 0 && file && !lstatSync(root).isFile())
    fail("INVALID_FILE", "Expected a regular file.");
  if (document) operationalObserver ??= createOperationalObserver();
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    if (
      document &&
      operationalObserver.operational(current, parts[i], checkpoint)
    )
      fail(
        "UNSAFE_SELECTION",
        "Documents cannot use operational filesystem state.",
      );
    current = join(current, parts[i]);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (missing && error.code === "ENOENT") return path;
      throw error;
    }
    if (stat.isSymbolicLink())
      fail("UNSAFE_PATH", "Symbolic links and junctions are not supported.");
    const resolved = realpathSync(current);
    if (!contained(root, resolved))
      fail("UNSAFE_PATH", "Resolved path escapes the consumer root.");
    if (
      document &&
      operationalBoundary(relative(root, resolved).split(sep).join("/"))
    )
      fail(
        "UNSAFE_SELECTION",
        "Documents cannot use operational filesystem state.",
      );
    if (stat.isDirectory()) admitDirectory?.(current);
    if (i < parts.length - 1 && !stat.isDirectory())
      fail("UNSAFE_PATH", "A path parent is not a directory.");
    if (i === parts.length - 1 && file && !stat.isFile())
      fail("INVALID_FILE", "Expected a regular file.");
  }
  return path;
}

function observe(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    fail("UNSAFE_ROOT", "Cannot inspect consumer root metadata.");
  }
}

/** Confirm an observed .git entry denotes this directory's checkout through host Git. */
export function verifyGitBoundary(
  directory,
  { gitExecutablePath, gitTimeoutMs, maxGitOutputBytes, checkpoint },
) {
  let output;
  try {
    const git = bindGitExecutable(directory, gitExecutablePath);
    output = readGit(git, directory, ["rev-parse", "--show-toplevel"], {
      timeoutMs: gitTimeoutMs,
      maxOutputBytes: maxGitOutputBytes,
      checkpoint,
    });
  } catch (error) {
    if (error.code !== "INVENTORY_FAILED") throw error;
    fail(
      "UNSAFE_ROOT",
      "Cannot verify the observed Git checkout boundary with host Git.",
    );
  }
  // Host Git reports long Windows paths; only the native resolver also expands
  // 8.3 short names such as RUNNER~1, so both sides use it.
  let top;
  try {
    // Git appends one LF. Even CR and earlier LFs can belong to a POSIX name.
    top = realpathSync.native(
      resolve(output.toString("utf8").replace(/\n$/u, "")),
    );
  } catch {
    fail("UNSAFE_ROOT", "Host Git reported an inaccessible checkout root.");
  }
  if (top !== realpathSync.native(directory))
    fail(
      "UNSAFE_ROOT",
      "Observed Git metadata does not identify this directory's checkout.",
    );
}

/** Root identity is independent of configuration presence. An explicit root wins;
 * otherwise the nearest Git checkout, the nearest package root, then the invocation
 * directory. Package or configuration code is never executed.
 */
export function discoverConsumerRoot(
  root,
  {
    cwd = process.cwd(),
    gitExecutablePath,
    gitTimeoutMs = null,
    maxGitOutputBytes = null,
  } = {},
) {
  let method;
  if (root !== undefined && root !== null) {
    if (typeof root !== "string" || root === "" || root.includes("\0"))
      fail("UNSAFE_ROOT", "Consumer root must be a nonempty path.");
    root = resolve(cwd, root);
    method = "explicit";
  } else {
    const start = resolve(cwd);
    let packageRoot;
    for (let directory = start; ;) {
      const git = observe(join(directory, ".git"));
      if (git) {
        if (git.isSymbolicLink() || (!git.isDirectory() && !git.isFile()))
          fail(
            "UNSAFE_ROOT",
            "Git metadata must be a directory or a worktree/submodule file.",
          );
        verifyGitBoundary(directory, {
          gitExecutablePath,
          gitTimeoutMs,
          maxGitOutputBytes,
        });
        root = directory;
        method = "git";
        break;
      }
      if (packageRoot === undefined) {
        const manifest = observe(join(directory, "package.json"));
        if (manifest?.isFile() && !manifest.isSymbolicLink())
          packageRoot = directory;
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    if (method === undefined) {
      method = packageRoot === undefined ? "cwd" : "package";
      root = packageRoot ?? start;
    }
  }
  let rootStat;
  try {
    rootStat = lstatSync(root);
  } catch {
    fail("UNSAFE_ROOT", "Consumer root is missing or inaccessible.");
  }
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    realpathSync(root) !== root
  )
    fail(
      "UNSAFE_ROOT",
      "Consumer root must be a real directory without linked parents.",
    );
  return { root, method };
}

/** Resolve the same consumer identity before any subprocess executable binding. */
export function resolveConsumerRoot(root, options) {
  return discoverConsumerRoot(root, options).root;
}

/** Read a rooted regular file, or stream its digest when revalidating an observation.
 * File and parent identity snapshots are serialisable across the bounded transport.
 */
export function readBoundedFile(
  root,
  input,
  maxBytes,
  code,
  message,
  {
    allowHardLinks = false,
    document = false,
    expected,
    operationalObserver,
    admitDirectory,
    checkpoint,
  } = {},
) {
  const rootIdentity = directoryIdentity(root);
  const path = safePath(root, input, {
    file: true,
    document,
    admitDirectory,
    operationalObserver,
    checkpoint,
  });
  const member = relative(root, path).split(sep).join("/");
  const parentIdentity =
    dirname(path) === root ? rootIdentity : directoryIdentity(dirname(path));
  let opened;
  try {
    opened = openRegularFile(path, { bigint: true, allowHardLinks });
  } catch (error) {
    if (error.code === "HARD_LINK" || error.code === "INVALID_FILE")
      fail(error.code, error.message);
    throw error;
  }
  const { descriptor, stat } = opened;
  try {
    const identity = fileIdentity(stat);
    const linkCount = String(stat.nlink);
    const mode = String(stat.mode);
    if (
      expected &&
      (expected.root !== root ||
        expected.member !== member ||
        expected.identity !== identity ||
        expected.rootIdentity !== rootIdentity ||
        expected.parentIdentity !== parentIdentity ||
        expected.linkCount !== linkCount ||
        expected.mode !== mode ||
        BigInt(expected.size) !== stat.size)
    )
      fail(code, "File identity, permissions, or size changed.");
    const bound = expected?.size ?? maxBytes;
    if (bound !== null && stat.size > BigInt(bound)) fail(code, message);
    const hash = createHash("sha256");
    const chunks = [];
    const digestBuffer = expected ? Buffer.allocUnsafe(65_536) : null;
    let size = 0;
    while (bound === null || size < bound) {
      checkpoint?.();
      const length = bound === null ? 65_536 : Math.min(65_536, bound - size);
      const buffer = digestBuffer ?? Buffer.allocUnsafe(length);
      const count = readSync(descriptor, buffer, 0, length, null);
      if (count === 0) break;
      size += count;
      const chunk = buffer.subarray(0, count);
      hash.update(chunk);
      if (!expected) chunks.push(chunk);
    }
    // EOF and exact-bound reads have no next iteration to check the deadline.
    checkpoint?.();
    const after = fstatSync(descriptor, { bigint: true });
    if (bound !== null && after.size > BigInt(bound)) fail(code, message);
    if (
      after.size !== BigInt(size) ||
      after.mtimeNs !== stat.mtimeNs ||
      after.ctimeNs !== stat.ctimeNs ||
      after.nlink !== stat.nlink
    )
      fail(code, "File changed while being read.");
    const sha256 = hash.digest("hex");
    if (expected && sha256 !== expected.sha256)
      fail(code, "File contents changed.");
    // Keep the exact preimage without retaining a shared Buffer pool slab.
    const bytes = expected ? null : Buffer.alloc(size);
    if (bytes) {
      let offset = 0;
      for (const chunk of chunks) offset += chunk.copy(bytes, offset);
    }
    return {
      path,
      stat,
      bytes,
      observation: {
        root,
        member,
        rootIdentity,
        parentIdentity,
        identity,
        linkCount,
        mode,
        size,
        sha256,
        maxBytes,
        allowHardLinks,
        document,
      },
    };
  } finally {
    closeSync(descriptor);
  }
}
