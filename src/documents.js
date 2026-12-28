// SPDX-License-Identifier: AGPL-3.0-only
import { opendirSync, existsSync } from "node:fs";
import { join, relative, sep, dirname } from "node:path";
import { readBoundedFile, safePath } from "./consumer-root.js";
import { fail, exceeds, decode } from "./contracts.js";
import { compilePathPattern } from "./path-pattern.js";
import {
  isCanonicalRelativePath,
  hasUnsupportedDialect,
} from "./canonical-path.js";
import { defaultAnalyzerLimits } from "./analyzer-limits.js";
import { defaultExecutionLimits } from "./resource-controls.js";
import { packageConfigurationDefaults } from "./preset.js";
import { bindGitExecutable, readGit } from "./host-git.js";
import {
  isOperationalEntry,
  operationalBoundary,
} from "./operational-boundaries.js";
export { bindGitExecutable } from "./host-git.js";

/** Full repository requests reconcile tracked Markdown by default; data roots
 * without Git metadata can supply their immutable inventory explicitly.
 */
export function defaultReconciliationInventory(root, files, inventory) {
  if (inventory !== undefined || files !== undefined) return inventory;
  let directory = root;
  while (true) {
    if (existsSync(join(directory, ".git"))) return "git";
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function selectedPath(root, file, admitDirectory) {
  try {
    return safePath(root, file, { file: true, document: true, admitDirectory });
  } catch (error) {
    if (error.code === "ENOENT")
      fail("MISSING_DOCUMENT", "Selected document is missing: " + file);
    throw error;
  }
}

/** Canonical repository-relative spelling shared by selection and link targets. */
export function canonicalRelativePath(path) {
  if (!isCanonicalRelativePath(path))
    fail("UNSAFE_PATH", "Expected a canonical repository-relative path.");
  return path;
}

const includePolicies = new WeakMap();

function includePolicy(include) {
  if (!includePolicies.has(include)) {
    const patterns = include.map((pattern, index) =>
      compilePathPattern(pattern, `include[${index}]`),
    );
    const includes = (path) => patterns.some((matches) => matches(path));
    const markdownPath = (path) => {
      if (path.endsWith(".md")) return true;
      const slash = path.lastIndexOf("/") + 1;
      const dot = path.lastIndexOf(".");
      // NUL never occurs in an admitted pattern, so only a wildcard matches the probe.
      const probe = (dot > slash ? path.slice(0, dot) : path) + ".\0";
      return patterns.some((matches) => matches(path) && !matches(probe));
    };
    includePolicies.set(include, { includes, markdownPath });
  }
  return includePolicies.get(include);
}

/** Whether discovery treats a root-relative path as Markdown: every `.md` path, plus a
 * path an include pattern names specifically. A pattern opts in another extension or
 * name only when it would not also match the same path with a different extension, so
 * a `*.markdown` pattern or a literal `LICENSE` opts in while a broad directory pattern
 * never sweeps in images or other data. Resolved include lists are immutable, so the
 * compiled predicate is reused per list.
 */
export function markdownPathPredicate(
  include = packageConfigurationDefaults.include,
) {
  return includePolicy(include).markdownPath;
}

/** Dependencies can bypass ordinary exclusions, but the parser still requires GFM. */
function assertSupportedDialect(path) {
  if (hasUnsupportedDialect(path))
    fail(
      "UNSUPPORTED_DIALECT",
      "Selected file uses a Markdown dialect that is not GitHub Flavored Markdown: " +
        path,
    );
}

/** One path decision, including ancestor exclusions previously applied only by walking.
 * Hard operational boundaries are omissions for inventory accounting and refusals for
 * explicit selection; ordinary exclusions remain consumer-replaceable scope. Discovery
 * selects Markdown paths matched by include patterns; an explicitly named file is
 * checked as Markdown whatever its extension unless an exclusion omits it, and a named
 * or specifically included non-GFM dialect such as MDX is refused, never omitted.
 */
export function createPathDecision(config) {
  const { includes, markdownPath } = includePolicy(config.include);
  const exclusions = config.exclude.map((pattern, index) => ({
    pattern,
    matches: compilePathPattern(pattern, `exclude[${index}]`),
  }));
  const decide = (path, { explicit = false } = {}) => {
    canonicalRelativePath(path);
    const boundary = operationalBoundary(path);
    if (boundary !== undefined) {
      if (explicit)
        fail(
          "UNSAFE_SELECTION",
          "Selected path traverses operational filesystem state: " + path,
        );
      return {
        path,
        decision: "operational-boundary",
        pattern: null,
        matchedPath: boundary,
      };
    }
    const parts = path.split("/");
    const subjects = [
      path,
      ...parts
        .slice(0, -1)
        .map((_, index) => parts.slice(0, index + 1).join("/") + "/"),
    ];
    for (const { pattern, matches } of exclusions)
      for (const subject of subjects)
        if (matches(subject))
          return { path, decision: "excluded", pattern, matchedPath: subject };
    if (!explicit && (!markdownPath(path) || !includes(path)))
      return {
        path,
        decision: "not-included",
        pattern: null,
        matchedPath: null,
      };
    assertSupportedDialect(path);
    return { path, decision: "selected", pattern: null, matchedPath: null };
  };
  decide.markdownPath = markdownPath;
  return decide;
}

/** Native Git inventory is bounded metadata read through the bound host executable. */
export function readGitInventory(
  root,
  budgets,
  gitExecutablePath,
  decide,
  executionLimits = defaultExecutionLimits,
  trackedStages,
) {
  gitExecutablePath = bindGitExecutable(root, gitExecutablePath);
  const bytes = readGit(
    gitExecutablePath,
    root,
    ["ls-files", "--cached", "--stage", "-z"],
    {
      timeoutMs: executionLimits.gitTimeoutMs,
      checkpoint: executionLimits.checkpoint,
      maxOutputBytes:
        executionLimits.maxGitInventoryOutputBytes === undefined
          ? budgets.maxInventoryBytes
          : executionLimits.maxGitInventoryOutputBytes,
    },
  );
  const paths = [];
  for (const record of decode(bytes).split("\0").filter(Boolean)) {
    executionLimits.checkpoint?.();
    const match = /^(\d+) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/u.exec(record);
    if (!match || match[3] !== "0")
      fail("INVENTORY_FAILED", "Conflicted or invalid Git inventory.");
    if ((decide?.markdownPath ?? markdownPathPredicate())(match[4])) {
      // Private reverse snapshots also bind mode and index object, neither of
      // which belongs in the public path-decision report.
      if (trackedStages && decide(match[4]).decision === "selected")
        trackedStages.push(record);
      paths.push(match[4]);
      if (exceeds(paths.length, budgets.maxPathsPerSelectionStage))
        fail(
          "SELECTION_LIMIT",
          "Tracked Markdown inventory exceeds the file bound.",
        );
      if (
        match[1] !== "100644" &&
        match[1] !== "100755" &&
        decide?.(match[4]).decision === "selected"
      )
        fail(
          "UNSAFE_SELECTION",
          "Selected Git member is not a regular file: " + match[4],
        );
    }
  }
  return [...new Set(paths)].sort();
}

/** Snapshot physical discovery synchronously so guarded writers can verify it before publication. */
export function selectDocuments(
  context,
  files,
  {
    reconciliationInventory,
    gitExecutablePath,
    gitLimits,
    explicitRead = false,
    utf8Order = false,
    admitDirectory,
    discovery,
    stagedPath,
    trackedStages,
  } = {},
) {
  const { root, config } = context;
  const checkpoint = gitLimits?.checkpoint;
  checkpoint?.();
  let inventory = defaultReconciliationInventory(
    root,
    files,
    reconciliationInventory,
  );
  const budgets = config.analyzerLimits ?? defaultAnalyzerLimits;
  if (
    files !== undefined &&
    (!Array.isArray(files) ||
      files.some((p) => typeof p !== "string") ||
      exceeds(files.length, budgets.maxPathsPerSelectionStage))
  )
    fail(
      "INVALID_SELECTION",
      "Explicit files must be a bounded JSON string array.",
    );
  if (
    inventory !== undefined &&
    inventory !== "git" &&
    !Array.isArray(inventory)
  )
    fail("INVALID_INVENTORY", "Inventory must be Git or canonical path data.");
  const decide =
    discovery ??
    createPathDecision(explicitRead ? { ...config, exclude: [] } : config);
  let visited = 0;
  const candidates = [];
  let candidateBytes = 0;
  function addCandidate(path) {
    candidateBytes += Buffer.byteLength(path);
    if (exceeds(candidateBytes, budgets.maxInventoryBytes))
      fail("SELECTION_LIMIT", "Discovered path bytes exceed the limit.");
    candidates.push(path);
  }
  function walk(dir) {
    checkpoint?.();
    const directory = opendirSync(dir);
    try {
      while (true) {
        checkpoint?.();
        const entry = directory.readSync();
        if (!entry) break;
        // The guarded replacement owns just this entry, even under a *.tmp opt-in.
        if (stagedPath && join(dir, entry.name) === stagedPath) continue;
        if (exceeds(++visited, budgets.maxEnumeratedEntries))
          fail("SELECTION_LIMIT", "Directory entry limit exceeded.");
        if (isOperationalEntry(dir, entry.name)) continue;
        const path = join(dir, entry.name);
        const markdown = () =>
          decide.markdownPath(relative(root, path).split(sep).join("/"));
        if (entry.isSymbolicLink()) {
          if (markdown()) addCandidate(path);
          continue;
        }
        if (entry.isDirectory()) {
          // Enumerate names (never excluded file bytes) so omission provenance is complete.
          admitDirectory?.(path);
          walk(path);
        } else if (entry.isFile() && markdown()) addCandidate(path);
      }
    } finally {
      directory.closeSync();
    }
  }
  if (files === undefined) walk(root);
  else
    for (const file of files) {
      checkpoint?.();
      decide(file, { explicit: true });
      addCandidate(join(root, file));
    }
  checkpoint?.();
  const tracked =
    inventory === "git"
      ? readGitInventory(
          root,
          budgets,
          gitExecutablePath,
          decide,
          gitLimits ?? context.resources?.executionLimits,
          trackedStages,
        )
      : inventory;
  if (
    tracked !== undefined &&
    (files !== undefined ||
      !Array.isArray(tracked) ||
      tracked.some((p) => typeof p !== "string") ||
      new Set(tracked).size !== tracked.length ||
      exceeds(tracked.length, budgets.maxPathsPerSelectionStage))
  )
    fail(
      "INVALID_INVENTORY",
      "Inventory reconciliation requires a full bounded request.",
    );
  const accounting = (tracked ?? []).map((path) => {
    checkpoint?.();
    return decide(path);
  });
  for (const item of accounting) {
    checkpoint?.();
    if (item.decision === "operational-boundary") continue;
    if (item.decision === "selected" && item.path !== context.logicalPath)
      selectedPath(root, item.path, admitDirectory);
    addCandidate(join(root, item.path));
  }
  const selected = [],
    omissions = [];
  for (const path of [...new Set(candidates)].sort()) {
    checkpoint?.();
    const rel = relative(root, path).split(sep).join("/");
    const decision = decide(rel, { explicit: files !== undefined });
    if (decision.decision !== "selected") {
      const { decision: reason, ...details } = decision;
      omissions.push({ ...details, reason });
    } else {
      if (rel !== context.logicalPath) selectedPath(root, rel, admitDirectory);
      selected.push(rel);
    }
  }
  for (const item of accounting)
    if (item.decision === "operational-boundary") {
      const { decision: reason, ...details } = item;
      omissions.push({ ...details, reason });
    }
  omissions.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // The CLI commits and acknowledges physical identities in UTF-8 byte order.
  if (utf8Order)
    selected.sort((a, b) => {
      checkpoint?.();
      return Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
  if (exceeds(selected.length, budgets.maxPathsPerSelectionStage))
    fail("SELECTION_LIMIT", "Document count limit exceeded.");
  return {
    files: selected,
    omissions,
    mode: files === undefined ? "full" : "explicit",
    reconciliationDecisions: accounting,
    readDependencies: [],
  };
}

/** The operation supplies its link policy before opening any document contents. */
export function readDocument(
  root,
  file,
  budgets = defaultAnalyzerLimits,
  { allowHardLinks = true, admitDirectory, maximumSourceBytes = null } = {},
) {
  assertSupportedDialect(file);
  const transformBound =
    maximumSourceBytes !== null &&
    (budgets.maxDocumentBytes === null ||
      maximumSourceBytes < budgets.maxDocumentBytes);
  try {
    const admitted = readBoundedFile(
      root,
      file,
      transformBound ? maximumSourceBytes : budgets.maxDocumentBytes,
      transformBound ? "TRANSFORM_LIMIT" : "DOCUMENT_LIMIT",
      transformBound
        ? "Transform exceeds maximumSourceBytes."
        : "Document exceeds the size limit.",
      { allowHardLinks, document: true, admitDirectory },
    );
    return {
      ...admitted,
      observation: {
        role: "dependency",
        kind: "file",
        ...admitted.observation,
      },
    };
  } catch (error) {
    if (error.code === "ENOENT")
      fail("MISSING_DOCUMENT", "Selected document is missing: " + file);
    throw error;
  }
}
