// SPDX-License-Identifier: AGPL-3.0-only
// Invocation-owned graph of cross-document fragment references. A link from A to B
// is checked against B's proposed output when B is in the batch and against captured
// original content otherwise. Targets are read as dependencies only: they are never
// linted, formatted or recursively traversed, and graph cycles cannot cause a crawl.
import { createOperationalObserver } from "./operational-boundaries.js";
import { lstatSync } from "node:fs";
import { safePath } from "./consumer-root.js";
import { fileIdentity } from "./regular-file.js";
import { parse } from "./analysis.js";
import { collectAnchors, createFragmentResolver } from "./anchors.js";
import { decode, exceeds, fail, diagnosticExcerpt } from "./contracts.js";
import { readDocument } from "./documents.js";
import { qualityRuleDefaults } from "./preset.js";

export function createLinkGraph(
  context,
  {
    admitBytes,
    checkpoint,
    allowHardLinks = true,
    admitDirectory,
    reportReverseReads = false,
  },
) {
  const { root, config } = context;
  const budgets = config.analyzerLimits;
  const operationalObserver = createOperationalObserver(budgets, checkpoint);
  const bounded = (value) =>
    diagnosticExcerpt(value, budgets.maxLinkDiagnosticCodePoints);
  const batch = new Map();
  const dependencies = new Map();
  const pending = [];
  const observations = [];
  // Reverse scanning comes first. Retain compact anchors and the same observation
  // for any later forward reference, without holding the dependency's parse tree.
  function indexDependency(path) {
    checkpoint?.();
    if (exceeds(dependencies.size + 1, budgets.maxReadDependencyDocuments))
      fail(
        "DEPENDENCY_LIMIT",
        "Unique link dependencies exceed maxReadDependencyDocuments.",
      );
    // Hard operational boundaries and size ceilings apply to dependency reads too.
    if (
      context.virtualIdentity &&
      fileIdentity(
        lstatSync(
          safePath(root, path, {
            document: true,
            file: true,
            admitDirectory,
            operationalObserver,
          }),
          { bigint: true },
        ),
      ) === context.virtualIdentity
    )
      fail("UNSAFE_SELECTION", "A dependency aliases the supplied document.");
    const { bytes, observation } = readDocument(root, path, budgets, {
      allowHardLinks,
      admitDirectory,
      operationalObserver,
      checkpoint,
    });
    admitBytes(bytes.length, observation);
    checkpoint?.();
    const tree = parse(decode(bytes), config.syntax);
    const anchors = collectAnchors(tree);
    const document = { anchors, resolveFragment: undefined };
    dependencies.set(path, document);
    observations.push(observation);
    return tree;
  }
  return {
    /** Index each distinct non-member once during the initial reverse pass. */
    indexDependency,
    /** Register a batch member's anchors from the content this operation proposes. */
    addDocument(path, anchors, references) {
      batch.set(path, { anchors, resolveFragment: undefined });
      if (references.length) pending.push({ path, references });
    },
    /** Resolve every pending reference once the whole batch is known. */
    resolve(report) {
      operationalObserver.clearEvidence();
      const severity =
        config.lint["quality/unresolved-local-fragment"] ??
        qualityRuleDefaults["quality/unresolved-local-fragment"];
      for (const { path, references } of pending)
        for (const reference of references) {
          checkpoint?.();
          const target = reference.target;
          if (!batch.has(target) && !dependencies.has(target))
            indexDependency(target);
          const document = batch.get(target) ?? dependencies.get(target);
          // Index only referenced targets; many selected documents have no inbound links.
          document.resolveFragment ??= createFragmentResolver(document.anchors);
          const verdict = document.resolveFragment(reference.fragment);
          if (verdict === "resolved" || severity === "off") continue;
          report({
            path,
            source: "quality",
            rule: "quality/unresolved-local-fragment",
            line: reference.line,
            column: reference.column,
            severity: severity === "warn" ? "warning" : severity,
            message:
              verdict === "ambiguous"
                ? `Local fragment #${bounded(reference.fragment)} matches more than one explicit anchor in ${bounded(reference.target)}.`
                : `Local fragment #${bounded(reference.fragment)} does not match a heading or supported anchor in ${bounded(reference.target)}.`,
          });
        }
    },
    get readDependencies() {
      // SDK result 7 lists forward targets. The private CLI assessment also
      // accounts for reverse-only reads, including ordinary exclusions.
      const paths = [];
      for (const [path, dependency] of dependencies)
        if (reportReverseReads || dependency.resolveFragment) paths.push(path);
      return paths.sort();
    },
    observations,
  };
}
