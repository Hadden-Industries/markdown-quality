// SPDX-License-Identifier: AGPL-3.0-only
import { parse } from "./markdown-parser.js";
export { parse };
import { checkLocalLinks, createSpellingObserver } from "./local-links.js";
import { diagnosticCollector } from "./contracts.js";

/** Check local targets, exact path spelling and same-document fragments. Returns
 * diagnostics plus the document's anchors and cross-document references for the
 * invocation graph owner.
 */
export function checkLinks(context, text, file, memo, spelling) {
  const collector = diagnosticCollector(context.config.analyzerLimits);
  const tree = memo ? memo.parse(text) : parse(text, context.config.syntax);
  const links = checkLocalLinks(
    context,
    tree,
    file,
    collector,
    spelling ??
      createSpellingObserver(context.root, context.config.analyzerLimits ?? {}),
  );
  return { diagnostics: collector.diagnostics, ...links };
}
