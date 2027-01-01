// SPDX-License-Identifier: AGPL-3.0-only
// Repository-local link targets: containment, existence, exact path spelling and
// fragment references. Nothing is fetched; site routes, directory index files and
// extensionless targets are never inferred.
import { lstatSync, realpathSync } from "node:fs";
import {
  posix,
  basename,
  dirname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { directoryIdentity } from "./private-directory.js";
import { visitDirectoryEntries } from "./directory-entries.js";
import { fileIdentity } from "./regular-file.js";
import { contained } from "./path-containment.js";
import {
  isOperationalEntry,
  operationalBoundary,
} from "./operational-boundaries.js";
import {
  exceeds,
  fail,
  diagnosticExcerpt,
  OperationError,
} from "./contracts.js";
import { collectAnchors, createFragmentResolver } from "./anchors.js";
import { qualityRuleDefaults } from "./preset.js";
import { markdownPathPredicate } from "./documents.js";

const slash = (path) => path.split(sep).join("/");

/** Split URL structure first: the fragment begins at the first `#`; a query is only
 * a `?` before it. Path and fragment are each percent-decoded exactly once.
 */
export function parseLocalTarget(url) {
  if (
    typeof url !== "string" ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(url) ||
    url.startsWith("//")
  )
    return null;
  const hash = url.indexOf("#");
  const beforeFragment = hash < 0 ? url : url.slice(0, hash);
  const rawPath = beforeFragment.split("?")[0];
  const rawFragment = hash < 0 ? null : url.slice(hash + 1);
  let fragment = null,
    malformedFragment = false;
  if (rawFragment !== null)
    try {
      fragment = decodeURIComponent(rawFragment);
    } catch {
      malformedFragment = true;
    }
  return { rawPath, rawFragment, fragment, malformedFragment };
}

/** Resolve URL spelling lexically before consulting any filesystem metadata. */
export function resolveLocalPath(root, from, rawPath, policy) {
  const decoded = decodeURIComponent(rawPath);
  if (/[\\:\0]/u.test(decoded)) fail("UNSAFE_PATH", "Invalid local link path.");
  if (decoded.startsWith("/") && policy.rootRelative === "reject")
    fail("UNSAFE_PATH", "Root-relative links require explicit root policy.");
  const absolute = decoded.startsWith("/")
    ? resolve(root, "." + decoded)
    : resolve(root, dirname(from), decoded);
  if (!contained(root, absolute))
    fail("UNSAFE_PATH", "Local link escapes the consumer root.");
  const member = slash(relative(root, absolute));
  if (operationalBoundary(member))
    fail("UNSAFE_PATH", "Local link uses operational filesystem state.");
  return member;
}

/** Index each observed directory once, retaining live lstat checks per component. */
export function createSpellingObserver(
  root,
  budgets,
  admitDirectory,
  stagedPath,
  checkpoint,
) {
  const entries = new Map();
  let observed = 0;
  function list(directory) {
    if (!entries.has(directory)) {
      // Match repository discovery's exclusion of our own pending replacement.
      const stagedName =
        stagedPath && dirname(stagedPath) === directory
          ? basename(stagedPath)
          : undefined;
      const exact = new Set();
      const folded = new Map();
      visitDirectoryEntries(directory, checkpoint, ({ name }) => {
        if (name === stagedName) return;
        if (exceeds(++observed, budgets.maxEnumeratedEntries))
          fail(
            "LINK_LIMIT",
            "Link target spelling observation exceeds the entry limit.",
          );
        exact.add(name);
        const key = name.toLowerCase();
        // A folded collision is ambiguous; exact spelling still takes precedence.
        folded.set(key, folded.has(key) ? null : name);
      });
      entries.set(directory, { exact, folded });
    }
    return entries.get(directory);
  }
  /** Return null for exact spelling, the expected root-relative spelling for a
   * unique case-insensitive match, or undefined when no entry matches.
   */
  return function spelling(relativePath, observe) {
    if (operationalBoundary(relativePath)) return undefined;
    let identity = directoryIdentity(root);
    const parts = relativePath.split("/").filter(Boolean);
    let directory = root;
    const expected = [];
    let mismatch = false;
    for (const [index, part] of parts.entries()) {
      const names = list(directory);
      if (names.exact.has(part)) expected.push(part);
      else {
        const match = names.folded.get(part.toLowerCase());
        if (match === undefined || match === null) return undefined;
        expected.push(match);
        mismatch = true;
      }
      const name = expected.at(-1);
      if (isOperationalEntry(directory, name, names.exact)) return undefined;
      directory = join(directory, name);
      // Never observe through a linked or non-directory component, even when it
      // was reached by a case-insensitive match the literal path check skipped.
      const leaf = observe && index === parts.length - 1;
      const stat = lstatSync(directory, leaf ? { bigint: true } : undefined);
      if (
        stat.isSymbolicLink() ||
        (index < parts.length - 1 && !stat.isDirectory())
      )
        return undefined;
      if (!contained(root, realpathSync(directory))) return undefined;
      if (stat.isDirectory()) admitDirectory?.(directory);
      if (leaf) identity = fileIdentity(stat);
    }
    const actual = mismatch ? expected.join("/") : relativePath;
    observe?.(actual, identity);
    return mismatch ? actual : null;
  };
}

// A conflicting observation stays invalid even if the original name returns.
export function retainLinkTarget(targets, path, actual, identity) {
  const previous = targets.get(path);
  if (!previous) targets.set(path, { actual, identity });
  else if (previous.actual !== actual || previous.identity !== identity)
    previous.identity = null;
}

// An unsafe path is a target verdict. Other operation failures leave the
// observation incomplete and must reach the caller unchanged.
function propagateObservationFailure(error) {
  if (error instanceof OperationError && error.code !== "UNSAFE_PATH")
    throw error;
}

/** Recheck the original link spelling and leaf identity without opening assets.
 * Already published documents have a stronger, handle-based output observation.
 */
export function createLinkTargetGuard(
  root,
  budgets,
  { admitDirectory, checkpoint, published },
) {
  const targets = new Map();
  return {
    add(observations) {
      for (const [path, { actual, identity }] of observations) {
        checkpoint();
        retainLinkTarget(targets, path, actual, identity);
      }
    },
    recheck(stagedPath) {
      const spelling = createSpellingObserver(
        root,
        budgets,
        admitDirectory,
        stagedPath,
        checkpoint,
      );
      for (const [path, target] of targets) {
        checkpoint();
        let valid = false;
        try {
          spelling(path, (actual, identity) => {
            valid =
              target.actual === actual &&
              (target.identity === identity || published(actual));
          });
        } catch (error) {
          propagateObservationFailure(error);
        }
        if (!valid) fail("DEPENDENCY_CHANGED", "A local link target changed.");
      }
    },
  };
}

function severity(config, rule) {
  const selected = config.lint?.[rule] ?? qualityRuleDefaults[rule];
  return selected === "warn" ? "warning" : selected;
}

/** Check local targets and same-document fragments in one parsed document. Returns
 * cross-document fragment references for the invocation graph owner to resolve
 * against proposed batch outputs or captured dependency content.
 */
export function checkLocalLinks(context, tree, file, collector, spelling) {
  const { config, root } = context;
  const bounded = (
    value,
    maximum = config.analyzerLimits.maxLinkDiagnosticCodePoints,
  ) => diagnosticExcerpt(value, maximum);
  const filesystem = config.links.checkLocalTargets;
  const fragmentRule = severity(config, "quality/unresolved-local-fragment");
  const caseRule = severity(config, "quality/local-path-case-mismatch");
  const anchors = collectAnchors(tree);
  let fragmentResolver;
  // Documents without local fragments need no lookup indexes.
  const resolveFragment = (fragment) =>
    (fragmentResolver ??= createFragmentResolver(anchors))(fragment);
  const references = [];
  const push = (rule, level, node, message, at = node.position.start) => {
    if (level === "off") return;
    collector.push({
      source: rule.startsWith("quality/") ? "quality" : "links",
      rule: rule.startsWith("links/") ? rule.slice(6) : rule,
      line: at.line,
      column: at.column,
      message,
      severity: level,
    });
  };
  function fragmentFinding(node, target, fragment, verdict, at) {
    push(
      "quality/unresolved-local-fragment",
      fragmentRule,
      node,
      verdict === "ambiguous"
        ? `Local fragment #${bounded(fragment)} matches more than one explicit anchor in ${bounded(target)}.`
        : `Local fragment #${bounded(fragment)} does not match a heading or supported anchor in ${bounded(target)}.`,
      at,
    );
  }
  function visit(node) {
    if (["code", "inlineCode", "yaml", "toml", "json"].includes(node.type))
      return;
    if (["link", "image", "definition"].includes(node.type) && node.url) {
      const target = parseLocalTarget(node.url);
      if (target) {
        const links = node.type !== "image";
        if (target.rawPath === "") {
          // Same-document fragments are checked even without filesystem checks.
          if (links && target.rawFragment !== null) {
            if (target.malformedFragment)
              push(
                "quality/unresolved-local-fragment",
                fragmentRule,
                node,
                "Local fragment has malformed percent-encoding.",
              );
            else {
              const verdict = resolveFragment(target.fragment);
              if (verdict !== "resolved")
                fragmentFinding(
                  node,
                  "this document",
                  target.fragment,
                  verdict,
                );
            }
          }
        } else if (context.raw) {
          // A relative URL can name the buffer itself even without a root.
          let decoded;
          try {
            decoded = decodeURIComponent(target.rawPath);
          } catch {
            return;
          }
          if (
            links &&
            file !== null &&
            !decoded.startsWith("/") &&
            posix.join(posix.dirname(file), decoded) === file &&
            target.rawFragment !== null
          ) {
            const verdict = target.malformedFragment
              ? "missing"
              : resolveFragment(target.fragment);
            if (verdict !== "resolved")
              fragmentFinding(
                node,
                file,
                target.fragment ?? target.rawFragment,
                verdict,
                node.position.start,
              );
          }
        } else if (filesystem) checkTarget(node, target, links);
      }
    }
    for (const child of node.children ?? []) visit(child);
  }
  function checkTarget(node, target, links) {
    try {
      const relativePath = resolveLocalPath(
        root,
        file,
        target.rawPath,
        config.links,
      );
      if (context.logicalPath === relativePath) {
        if (links && target.rawFragment !== null) {
          if (target.malformedFragment)
            fragmentFinding(
              node,
              relativePath,
              target.rawFragment,
              "missing",
              node.position.start,
            );
          else {
            const verdict = resolveFragment(target.fragment);
            if (verdict !== "resolved")
              fragmentFinding(
                node,
                relativePath,
                target.fragment,
                verdict,
                node.position.start,
              );
          }
        }
        return;
      }
      const expected = spelling(relativePath);
      if (expected === undefined) throw new Error("Missing target.");
      if (expected !== null) {
        push(
          "quality/local-path-case-mismatch",
          caseRule,
          node,
          `Local target spelling differs from the directory entry; expected ${bounded(expected, config.analyzerLimits.maxPathDiagnosticCodePoints)}.`,
        );
        return;
      }
      const stat = lstatSync(join(root, relativePath));
      if (!stat.isFile() && !stat.isDirectory())
        throw new Error("Target is not a file or directory.");
      if (
        links &&
        target.rawFragment !== null &&
        stat.isFile() &&
        markdownPathPredicate(context.cliInclude ?? config.include)(
          relativePath,
        )
      ) {
        if (target.malformedFragment)
          push(
            "quality/unresolved-local-fragment",
            fragmentRule,
            node,
            "Local fragment has malformed percent-encoding.",
          );
        else if (target.fragment !== "" && fragmentRule !== "off")
          references.push({
            target: relativePath,
            fragment: target.fragment,
            line: node.position.start.line,
            column: node.position.start.column,
          });
      }
    } catch (error) {
      propagateObservationFailure(error);
      push(
        "links/local-target",
        "error",
        node,
        "Local target is missing, invalid, linked, or outside the root.",
      );
    }
  }
  visit(tree);
  return { anchors, references };
}
