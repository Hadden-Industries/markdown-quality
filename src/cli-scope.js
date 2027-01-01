// SPDX-License-Identifier: AGPL-3.0-only
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, parse, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { safePath, verifyGitBoundary } from "./consumer-root.js";
import { fail, decode } from "./contracts.js";
import { recordControlIdentity } from "./canonical-path.js";
import { bindGitExecutable, bindGitExclusions, readGit } from "./host-git.js";
import { fileIdentity } from "./regular-file.js";
import { directoryIdentity } from "./private-directory.js";
import { createOperationalObserver } from "./operational-boundaries.js";
import { createPathDecision, selectDocuments } from "./documents.js";
import { loadConfiguration, recheckObservations } from "./configuration.js";

function refuse(message) {
  fail("UNSAFE_SELECTION", message);
}
function metadata(directory, name) {
  return lstatSync(join(directory, name), {
    bigint: true,
    throwIfNoEntry: false,
  });
}

// A bare repo and a linked worktree's administration directory can both
// lack a .git child. Only absent metadata proves an ordinary directory.
function boundary(directory) {
  const head = metadata(directory, "HEAD");
  if (head?.isFile() || head?.isSymbolicLink()) {
    const objects = metadata(directory, "objects"),
      common = metadata(directory, "commondir");
    if (
      objects?.isDirectory() ||
      objects?.isSymbolicLink() ||
      common?.isFile() ||
      common?.isSymbolicLink()
    )
      refuse("Git administrative directories cannot own documents.");
  }
  const marker = metadata(directory, ".git");
  if (!marker) return null;
  if (!marker.isFile() && !marker.isDirectory())
    refuse("Ambiguous Git checkout boundary.");
  return fileIdentity(marker) + (marker.isFile() ? ":" + marker.ctimeNs : "");
}

// Check from the volume or share down. A nested Git marker cannot reset a
// protected ancestor, and the volume or share itself is not a document entry.
function assertOperationalBoundaries(path, observer) {
  let directory = parse(path).root;
  for (const name of path.slice(directory.length).split(sep)) {
    if (observer.operational(directory, name))
      refuse("The chosen root is inside operational filesystem state.");
    directory = join(directory, name);
  }
}

/** Guard profile reads and later scope observations, including native aliases. */
export function assertCliRoot(root, budgets, checkpoint) {
  const observer = createOperationalObserver(budgets, checkpoint);
  assertOperationalBoundaries(root, observer);
  const actual = realpathSync.native(root);
  if (actual !== root) assertOperationalBoundaries(actual, observer);
  return actual;
}

/** Bind the invocation's real root before the worker loses ambient context.
 * Named checks can run below a checkout without reading its index or policy.
 */
export function bindCliScope(
  root,
  mode,
  files,
  { preflight = false, exclusions, virtual } = {},
  budgets,
  checkpoint,
) {
  const full = files === undefined || preflight,
    repair = ["format", "normalize"].includes(mode);
  if (preflight && (!files?.length || !repair))
    refuse("Repository preflight requires named repair targets.");
  const actual = assertCliRoot(root, budgets, checkpoint);
  const identity = directoryIdentity(root);
  if (!full && !repair) {
    for (let dir = actual; ; dir = dirname(dir)) {
      if (boundary(dir) || dirname(dir) === dir) break;
    }
    return {
      ...(virtual ? { virtual } : {}),
      identity,
      actual,
      full,
      repair,
      marker: null,
    };
  }
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CEILING_DIRECTORIES",
  ])
    if (process.env[key] !== undefined)
      refuse("Conflicting Git environment: " + key);
  const marker = boundary(actual);
  if (!marker) {
    if (full) refuse("Full selection requires the actual Git worktree root.");
    for (let dir = dirname(actual); dir !== actual; dir = dirname(dir)) {
      if (boundary(dir)) refuse("Supply the Git worktree root with --root.");
      if (dirname(dir) === dir) break;
    }
  }
  if (marker && repair) {
    exclusions ??= bindGitExclusions();
    return {
      ...(virtual ? { virtual } : {}),
      identity,
      actual,
      full,
      repair,
      marker,
      exclusions,
      preflight,
    };
  }
  return {
    ...(virtual ? { virtual } : {}),
    identity,
    actual,
    full,
    repair,
    marker,
  };
}

/** Refuse traversal into another owner before opening documents or walking it. */
export function assertCliDirectory(directory) {
  if (boundary(directory))
    refuse("Nested Git checkout. Select its root explicitly.");
}

/** Private transport separates the assessment from the SDK's repair selection. */
export function cliOutcome(result, trusted) {
  return {
    result,
    selectionComplete: trusted.selectionComplete === true,
    inputs: trusted.inputs,
    peers: trusted.peers,
    rootPolicy: trusted.rootPolicy ?? null,
    ...(trusted.cliScope.preflight
      ? { outsideDiscovery: trusted.outsideDiscovery ?? [] }
      : {}),
  };
}

function exactPath(root, file, scope, operationalObserver) {
  const path = safePath(root, file, {
    document: true,
    file: true,
    admitDirectory: assertCliDirectory,
    missing: Boolean(scope.virtual),
    operationalObserver,
  });
  if (scope.virtual && !lstatSync(path, { throwIfNoEntry: false })) {
    let parent = dirname(path);
    while (!lstatSync(parent, { throwIfNoEntry: false }))
      parent = dirname(parent);
    if (
      relative(scope.actual, realpathSync.native(parent)) !==
      relative(root, parent)
    )
      refuse("Use exact parent spelling: " + file);
    return { physical: path, identity: null };
  }
  const physical = realpathSync.native(path);
  if (relative(scope.actual, physical).split(sep).join("/") !== file)
    refuse("Use the exact physical spelling: " + file);
  if (!scope.repair && !scope.virtual) return;
  const stat = lstatSync(path, { bigint: true });
  if (scope.repair && stat.nlink !== 1n)
    refuse("Repair requires a single-link document: " + file);
  return { physical, identity: fileIdentity(stat) };
}

function rejectCompetingNames(files, checkpoint) {
  // A batched literal icase query must not hide a second hit that a
  // singleton pathspec would see, including a file/directory collision.
  const folded = files.map((file) => {
    checkpoint?.();
    return file.replace(/[A-Z]/gu, (c) => c.toLowerCase());
  });
  const names = new Set(folded);
  if (names.size !== files.length) refuse("Competing Git path spellings.");
  for (const name of names) {
    checkpoint?.();
    for (let i = name.indexOf("/"); i !== -1; i = name.indexOf("/", i + 1))
      if (names.has(name.slice(0, i))) refuse("Competing Git path prefixes.");
  }
}

// Bound argv independently of the configured output ceiling. Literal icase
// pathspecs also surface competing index spellings on case-folding volumes.
function membership(root, git, limits, files, exclusions, virtual) {
  const rows = new Map();
  for (let offset = 0; offset < files.length;) {
    const batch = [];
    let size = 0;
    do {
      const file = files[offset++];
      batch.push(":(literal,icase)" + file);
      size += Buffer.byteLength(file) + 96;
    } while (
      offset < files.length &&
      size + Buffer.byteLength(files[offset]) + 96 <= 12000
    );
    function query(flags) {
      const bytes = readGit(
        git,
        root,
        ["ls-files", "--full-name", "-z", ...flags, "--", ...batch],
        {
          timeoutMs: limits.gitTimeoutMs,
          checkpoint: limits.checkpoint,
          maxOutputBytes: limits.maxGitInventoryOutputBytes,
          exclusions,
        },
      );
      const entries = decode(bytes, { preserveBOM: true }).split("\0");
      if (entries.pop() !== "") refuse("Incomplete Git membership.");
      return entries;
    }
    const pending = new Set(files.slice(offset - batch.length, offset));
    // A raw untracked pathname can begin with a valid stage header and tab.
    // Keep streams separate and require exactly one record across both.
    for (const row of query(["--cached", "--stage"])) {
      limits.checkpoint?.();
      const tab = row.indexOf("\t");
      const path = row.slice(tab + 1),
        stage = row.slice(0, tab);
      if (
        tab < 0 ||
        !/^100(?:644|755) [a-f0-9]+ 0$/u.test(stage) ||
        !pending.delete(path)
      )
        refuse("Ambiguous or conflicted Git membership: " + path);
      rows.set(path, stage);
    }
    for (const path of query(["--others"])) {
      limits.checkpoint?.();
      if (!pending.delete(path))
        refuse("Ambiguous untracked Git membership: " + path);
      rows.set(path, null);
    }
    // ls-files has no untracked row for an editor's as-yet unsaved document.
    if (virtual && pending.delete(virtual)) {
      const ignored = readGit(git, root, ["check-ignore", "--stdin", "-z"], {
        timeoutMs: limits.gitTimeoutMs,
        checkpoint: limits.checkpoint,
        maxOutputBytes: limits.maxGitInventoryOutputBytes,
        exclusions,
        input: virtual + "\0",
      });
      rows.set(virtual, ignored.length ? "ignored" : "absent");
    }
    if (pending.size) refuse("Git could not identify every selected document.");
    for (const path of query(["--others", "--ignored", "--exclude-standard"])) {
      limits.checkpoint?.();
      if (rows.get(path) !== null) refuse("Ambiguous ignored file: " + path);
      rows.set(path, "ignored");
    }
  }
  return rows;
}

/** Admit observed names after native separator resolution, independently of
 * rendering. Inspection has no policy inputs, and inline profiles have no file. */
export function assertCliControls({ origin }, observations) {
  const identities = new Map();
  function admit(path, sha) {
    if (!recordControlIdentity(identities, path, sha))
      refuse(
        "CLI control paths must be canonical and identify consistent inputs.",
      );
  }
  if (origin.kind !== "inline") admit(origin.path, origin.bytesSha256);
  for (const item of observations) admit(item.member, item.sha256 ?? null);
}

/** Reobserve the same boundary in the worker and writer. No caller-supplied
 * claim of standalone status substitutes for filesystem or Git inspection.
 */
export function cliAuthority(context, options, internal) {
  const scope = internal.cliScope;
  if (scope.virtual) options = { ...options, files: [scope.virtual] };
  const { root, resources, config } = context;
  const { checkpoint } = internal;
  checkpoint?.();
  const limits = {
    checkpoint,
    gitTimeoutMs: resources.executionLimits.gitTimeoutMs,
    maxGitInventoryOutputBytes:
      resources.executionLimits.maxGitInventoryOutputBytes,
  };
  const git = scope.marker
    ? bindGitExecutable(root, options.gitExecutablePath)
    : undefined;
  function verify() {
    checkpoint?.();
    if (
      !isDeepStrictEqual(
        scope,
        bindCliScope(
          root,
          options.mode,
          options.files,
          scope,
          config.analyzerLimits,
          checkpoint,
        ),
      )
    )
      refuse("The selected checkout changed.");
    if (git)
      verifyGitBoundary(root, {
        gitExecutablePath: git,
        gitTimeoutMs: limits.gitTimeoutMs,
        checkpoint,
        maxGitOutputBytes: limits.maxGitInventoryOutputBytes,
      });
  }
  verify();
  const policies = [config];
  if (options.config !== undefined) {
    checkpoint?.();
    const base = loadConfiguration(
      { ...options, config: undefined },
      internal,
      internal.policyObservations?.[1],
    );
    context.observations.push(
      ...base.observations.filter((item) => item.role === "configuration"),
    );
    policies.push(base.config);
    const { configurationOrigin, configurationBytesSha256 } = base.provenance;
    internal.rootPolicy = { configurationOrigin, configurationBytesSha256 };
  }
  if (
    internal.policyObservations &&
    !isDeepStrictEqual(
      internal.policyObservations,
      context.observations.filter((item) => item.role === "configuration"),
    )
  )
    fail("CONFIG_CHANGED", "CLI policy inputs changed after admission.");
  assertCliControls(context.profile, context.observations);
  recheckObservations(context.observations, undefined, checkpoint);
  const decisions = policies.map((policy) => createPathDecision(policy));
  if (scope.virtual)
    internal.excluded = decisions.some(
      (decide) =>
        decide(scope.virtual, { explicit: true }).decision === "excluded",
    );
  // Bind mounts can expose a single-link control under another real path.
  // Compare path stats on both sides because Windows handle devices can differ.
  const controlPaths = new Set(),
    controlIdentities = new Set();
  if (scope.repair)
    for (const item of context.observations) {
      if (scope.virtual && item.member === scope.virtual)
        refuse("A policy input cannot be a repair target.");
      if (item.kind !== "file") continue;
      const path = join(item.root, item.member);
      controlPaths.add(realpathSync.native(path));
      controlIdentities.add(fileIdentity(lstatSync(path, { bigint: true })));
    }
  // Worker context must stay structured-cloneable.
  context.cliInclude = policies.flatMap((policy) => policy.include);
  // Full assessment is the union of discovery obligations, with root exclusions
  // still binding. Only their intersection grants bulk write permission.
  let discovery = decisions[0];
  if (scope.full && policies.length === 2) {
    const [override, base] = decisions;
    discovery = (path) => {
      const rootDecision = base(path);
      return rootDecision.decision === "not-included"
        ? override(path)
        : rootDecision;
    };
    discovery.markdownPath = (path) =>
      base.markdownPath(path) || override.markdownPath(path);
  }
  const named = new Set(options.files);
  // Named .md targets outside include still belong to the proposed repository.
  // Use one discovery pass and the same decision for the walk and tracked paths.
  const ordinary = discovery;
  if (scope.preflight) {
    discovery = (path) =>
      named.has(path) ? decisions[0](path, { explicit: true }) : ordinary(path);
    discovery.markdownPath = ordinary.markdownPath;
  }
  const selectionOptions = {
    utf8Order: true,
    gitLimits: limits,
    discovery: scope.full ? discovery : undefined,
    explicitRead: !scope.repair && !scope.full,
    admitDirectory: assertCliDirectory,
    reconciliationInventory: scope.full ? "git" : undefined,
    gitExecutablePath: git,
  };
  return {
    selectionOptions,
    normalizationDisabled: policies.some(
      (policy) => policy.lint["quality/non-nfc-prose"] === "off",
    ),
    admit(
      selection,
      selectionObserver = createOperationalObserver(
        config.analyzerLimits,
        checkpoint,
      ),
    ) {
      checkpoint?.();
      const { files } = selection;
      if (scope.preflight) {
        const selected = new Set(files);
        for (const path of named) {
          checkpoint?.();
          if (!selected.has(path))
            refuse("Missing or ineligible named repair: " + path);
        }
        internal.outsideDiscovery = options.files.filter((path) => {
          checkpoint?.();
          return ordinary(path).decision === "not-included";
        });
      }
      if (git && scope.repair) rejectCompetingNames(files, checkpoint);
      const protectedPaths = new Set();
      function inspect(paths, operationalObserver, initial = false) {
        const identities = new Set();
        for (const path of paths) {
          checkpoint?.();
          const target = exactPath(root, path, scope, operationalObserver);
          if (!target) continue;
          if (scope.virtual && initial)
            context.virtualIdentity = target.identity;
          if (
            scope.virtual &&
            !initial &&
            context.virtualIdentity !== target.identity
          )
            refuse("Virtual target changed during analysis.");
          if (identities.has(target.identity))
            refuse("Multiple repair paths identify the same file: " + path);
          identities.add(target.identity);
          if (
            controlPaths.has(target.physical) ||
            controlIdentities.has(target.identity)
          ) {
            if (!initial && !protectedPaths.has(path))
              refuse("Repair target became a policy input: " + path);
            protectedPaths.add(path);
          }
        }
        return git && scope.repair
          ? membership(
              root,
              git,
              limits,
              paths,
              scope.exclusions,
              scope.virtual,
            )
          : new Map();
      }
      const original = inspect(files, selectionObserver, true);
      if (scope.repair)
        for (const path of files) {
          checkpoint?.();
          const reason =
            original.get(path) === "ignored"
              ? "git-ignored"
              : protectedPaths.has(path) ||
                  decisions.some(
                    (decide) =>
                      !decide.markdownPath(path) ||
                      decide(path, { explicit: named.has(path) }).decision !==
                        "selected",
                  )
                ? "policy-protected"
                : scope.preflight && !named.has(path)
                  ? "preflight"
                  : null;
          if (reason) {
            if (named.has(path))
              refuse("Ineligible repair (" + reason + "): " + path);
            internal.peers.push({ path, reason });
          }
        }
      return function recheck({ target, stagedPath } = {}) {
        verify();
        // Only preparation can narrow to one target. At each rename even a
        // clean named peer must still qualify, without widening discovery.
        const preparing = target && stagedPath === undefined;
        const operationalObserver = createOperationalObserver(
          config.analyzerLimits,
          checkpoint,
          stagedPath,
        );
        if (
          scope.full &&
          !preparing &&
          !isDeepStrictEqual(
            { ...selection, readDependencies: [] },
            selectDocuments(context, undefined, {
              ...selectionOptions,
              operationalObserver,
              stagedPath,
            }),
          )
        )
          refuse("Repository discovery changed during analysis.");
        for (const [path, value] of inspect(
          preparing ? [target] : files,
          operationalObserver,
        )) {
          checkpoint?.();
          if (original.get(path) !== value)
            refuse("Git membership changed: " + path);
        }
      };
    },
  };
}
