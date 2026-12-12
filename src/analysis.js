// SPDX-License-Identifier: AGPL-3.0-only
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { checkLocalLinks, createSpellingObserver } from "./local-links.js";
import { diagnosticCollector } from "./contracts.js";
/** Parse selected front matter as opaque metadata, with original source positions. */
export function parse(text, syntax = { frontmatter: "yaml" }) {
  const matters =
    syntax.frontmatter === false
      ? []
      : syntax.frontmatter === "json"
        ? [{ type: "json", marker: "-", anywhere: false }]
        : [
            {
              type: syntax.frontmatter,
              marker: syntax.frontmatter === "toml" ? "+" : "-",
              anywhere: false,
            },
          ];
  return fromMarkdown(text, {
    extensions: [gfm({ singleTilde: true }), frontmatter(matters)],
    mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(matters)],
  });
}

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
