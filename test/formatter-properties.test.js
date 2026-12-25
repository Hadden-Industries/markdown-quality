// SPDX-License-Identifier: AGPL-3.0-only
// Exercise the real print and sentence passes on independently composed Markdown.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { firstHarm, generatedDocuments } from "../scripts/search-pages.mjs";
import { parse } from "../src/analysis.js";
import { loadConfiguration } from "../src/configuration.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { prepareFormattedDocument } from "../src/formatting.js";
import { formatLayout } from "../src/literal-layout.js";
import {
  isLiteralParagraph,
  expressionGap,
  inlineExpressions,
  protectOpaqueLiterals,
} from "../src/literal-protection.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const structures = [
  "heading",
  "shortcut",
  "table",
  "quote",
  "list",
  "nested",
  "number",
  "display",
  "code",
  "price",
];
const documentModel = fc.record({
  blocks: fc.shuffledSubarray(structures, { minLength: 1 }),
  wraps: fc.shuffledSubarray(["emphasis", "strong", "delete", "link"]),
  symbol: fc.constantFrom("x", "θ", "𝑎", "x₁", "\\sqrt{3}", "2h^2", "2x"),
  operand: fc.constantFrom("y", "2n", "(a + b)", "\\$5"),
  operator: fc.constantFrom("+", "−", "=", "×"),
  width: fc.integer({ min: 2, max: 5 }),
  number: fc.integer({ min: 2, max: 99 }),
  quote: fc.constantFrom('"Yes!"', "“Indeed!”", "``Ready?''"),
});

// Keep each formula on one line: discretionary soft joins inside formulas
// have a different contract from the verbatim payloads generated here.
function render(model, eol) {
  const gap = " ".repeat(model.width);
  const math = `$${model.symbol}${gap}${model.operator}  ${model.operand}$`;
  const wrappers = {
    emphasis: (value) => `*read ${value} now*`,
    strong: (value) => `**check ${value} here**`,
    delete: (value) => `~~omit ${value} today~~`,
    link: (value) => `[see ${value} below](./notes)`,
  };
  const inline = model.wraps.reduce((value, key) => wrappers[key](value), math);
  const blocks = {
    heading: `## <em>Title</em> ${inline}<br>Page`,
    shortcut: `See [<b>A</b>] for ${inline}. Next.`,
    table: `| Name | Measure |\n| --- | --- |\n| Value | ${inline} |`,
    quote: `> Read ${inline}. Continue here.`,
    list: `- Check ${inline}. Proceed now.\n- Done.`,
    nested: `> - Keep ${inline}. Try again.`,
    number: `Use ${math} in case\n${model.number}.`,
    display: `$$\n${model.symbol}${gap}=  3. Next.\n$$`,
    code: `\`\`\`txt\nFirst!  Next. ${model.symbol}\n\`\`\``,
    price: `Price: $${model.number}. Use f(x)${math}.`,
  };
  const paragraphs = [
    "Ready! Continue here.\u00a0Stay close.",
    `She said ${model.quote} Read ${inline} and \`a  +  b\` for \\$5.`,
    ...model.blocks.map((key) => blocks[key]),
  ];
  if (model.blocks.includes("shortcut")) paragraphs.push("[<b>A</b>]: ./");
  const source = (paragraphs.join("\n\n") + "\n").replaceAll("\n", eol);
  return { source, math, occurrences: source.split(math).length - 1 };
}

// Only prose whitespace can vary in this grammar. Keep every other parsed
// attribute, including the actual link and shortcut reference semantics.
function semantic({ position, children, ...node }) {
  if (node.type === "text")
    node.value = node.value.replace(/[ \t\r\n]+/gu, " ");
  if (children) node.children = children.map(semantic);
  return node;
}

function inspect(source) {
  const tree = parse(source);
  const payloads = [];
  const math = [];
  const leaves = [];
  function visit(node, parent, prefix = "", prose = false) {
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    if (
      isLiteralParagraph(source, node) ||
      ["code", "inlineCode", "html"].includes(node.type)
    ) {
      payloads.push([node.type, source.slice(start, end)]);
      return;
    }
    if (node.type === "text") {
      if (prose)
        leaves.push({ start, end, prefix, nested: parent !== "paragraph" });
      for (const range of inlineExpressions(
        source,
        start,
        end,
        expressionGap,
      )) {
        math.push(range);
        payloads.push(["math", source.slice(range.start, range.end)]);
      }
    }
    // The generator uses only explicit blockquotes and single-dash lists.
    if (node.type === "blockquote") prefix += "> ";
    if (node.type === "listItem") prefix += "  ";
    const editable =
      node.type === "paragraph" ||
      (prose &&
        !prefix.includes(">") &&
        ["strong", "emphasis", "delete", "link"].includes(node.type));
    for (const child of node.children ?? [])
      visit(child, node.type, prefix, editable);
  }
  visit(tree);
  return { tree, payloads, math, leaves };
}

function assertVerified(source, output, proof, eol) {
  const { leaves, math } = inspect(source);
  assert.equal(proof.status, output === source ? "unchanged" : "applied");
  const owner = (start, end) =>
    leaves.find((leaf) => leaf.start <= start && end <= leaf.end);
  assert.deepEqual(
    proof.ranges,
    math
      .filter(({ start, end }) => owner(start, end))
      .map(({ start, end }) => ({ start, end })),
  );
  if (output === source) assert.deepEqual(proof.edits, []);
  let rebuilt = "";
  let previous = 0;
  for (const { start, end, kind, replacement } of proof.edits) {
    assert(Number.isInteger(start) && Number.isInteger(end));
    assert(previous <= start && start < end);
    const leaf = owner(start, end);
    assert(leaf);
    if (leaf.nested) assert.equal(kind, "join");
    assert(!math.some((range) => start < range.end && end > range.start));
    assert.match(source.slice(start, end), /^[ \t\r\n]+$/u);
    if (kind === "join") {
      assert(source.slice(start, end).includes(eol));
      assert.equal(replacement, " ");
    } else {
      assert.equal(kind, "split");
      assert.equal(replacement, eol + leaf.prefix);
    }
    rebuilt += source.slice(previous, start) + replacement;
    previous = end;
  }
  assert.equal(rebuilt + source.slice(previous), output);
}

for (const [endOfLine, seed] of [
  ["lf", 45719],
  ["crlf", 90671],
]) {
  test(`generated Markdown (${endOfLine})`, async (t) => {
    const eol = endOfLine === "lf" ? "\n" : "\r\n";
    const setup = loadConfiguration({
      root,
      config: `test/fixtures/formatter-oracle/probe-${endOfLine === "lf" ? "" : "crlf-"}configuration.json`,
    });
    const runtime = createSentenceRuntime(resolveEngineTool(), setup.config);
    const engine = { ...runtime, admitsPrecheck: () => false };
    const campaign = { seed, numRuns: 100 };
    await t.test(
      "preserves opaque bytes and every authored math span in the first print",
      async () => {
        const seen = new Set();
        await fc.assert(
          fc.asyncProperty(documentModel, async (model) => {
            const { source, math, occurrences } = render(model, eol);
            const before = inspect(source);
            function record(node) {
              seen.add(node.type);
              if (node.referenceType === "shortcut") seen.add("shortcut");
              if (isLiteralParagraph(source, node)) seen.add("display");
              node.children?.forEach(record);
            }
            record(before.tree);
            assert(occurrences > 0);
            assert.deepEqual(
              before.math.map(({ start, end }) => source.slice(start, end)),
              Array(occurrences).fill(math),
            );
            const protectedInput = protectOpaqueLiterals(
              source,
              undefined,
              endOfLine,
            );
            const printed = protectedInput.restore(
              await formatLayout(protectedInput.text, { endOfLine }),
            );
            assert.deepEqual(inspect(printed).payloads, before.payloads);
          }),
          campaign,
        );
        for (const kind of [
          "paragraph",
          "heading",
          "emphasis",
          "strong",
          "delete",
          "link",
          "shortcut",
          "tableCell",
          "blockquote",
          "listItem",
          "inlineCode",
          "code",
          "html",
          "display",
        ])
          assert(seen.has(kind), kind);
      },
    );
    await t.test(
      "preserves semantics and opaque bytes through formatting and repeat",
      async () => {
        await fc.assert(
          fc.asyncProperty(documentModel, async (model) => {
            const { source } = render(model, eol);
            const before = inspect(source);
            const { output } = await prepareFormattedDocument(
              source,
              setup,
              engine,
            );
            assert(
              output.startsWith(
                `Ready!${eol}Continue here.\u00a0Stay close.${eol}`,
              ),
            );
            const after = inspect(output);
            assert.deepEqual(semantic(after.tree), semantic(before.tree));
            assert.deepEqual(after.payloads, before.payloads);
            assert.equal(
              (await prepareFormattedDocument(output, setup, engine)).output,
              output,
            );
          }),
          campaign,
        );
      },
    );
    await t.test(
      "reconstructs actual sentence outputs from eligible verified edits",
      async () => {
        await fc.assert(
          fc.asyncProperty(documentModel, async (model) => {
            const { source } = render(model, eol);
            const calls = [];
            await prepareFormattedDocument(source, setup, {
              ...engine,
              format(...args) {
                const proofs = [];
                const output = runtime.format(...args, (proof) =>
                  proofs.push(proof),
                );
                assert.equal(proofs.length, 1);
                assertVerified(args[0], output, proofs[0], eol);
                calls.push(proofs[0].status);
                return output;
              },
            });
            assert.deepEqual(calls, ["applied", "unchanged"]);
          }),
          campaign,
        );
      },
    );
  });
}

test("a reader sees no harm in the shapes that a search or a review found once", async () => {
  for (const source of [
    // Markdown reads the last dollars as the destination of a link.
    "$$\na\n- [b]:\n$$\n",
    // The open comment reaches the footnote, which follows the body.
    "- [^1]: a\nb\n\n> <!-- c\nd -->\n",
    "- [ ] \n{% a %}\n",
    "- a\n:::\n    b\n",
    "# a\n{:.b}\n{% c _d_ %}\n",
    "***\n{:.a}\n***\n",
    "# a\n{:.b}\n$$\nc\n$$\n",
    "a {{ b }}\n\n[^1]: \\\n{{ b }}\n",
    "{%\n:::a\n{% b %} :::\n",
    "{% a\n  b %}<c\nd> e\n",
    '{{<a b="{{ c }}">\n| - |\n[d]: {{ e }}/f\n',
    // The review of 24 December 2026 found these.
    "<pre><svg><![CDATA[> </svg></pre>]]></svg>\n\na\nb\n\n</pre>\n",
    '<div style="white\\2d space:pre">\n\na\nb\n\n</div>\n',
    "$$\n\\{a\\}_{i} + \\{b\\}_{j}\\\\$$\n",
    "- $$\n  x\n  >\n  y\n  =\n  z\n  $$\n",
    '{% if a == "b  c" %}\n[d]: e\n{% endif %}\n',
    '{% assign a = "\n# __*b*__\n" %}\n',
    "First. [^1] below.\n\n[^1]: <code>\n",
    "**Done.[^1]\nNext.**\n\n[^1]: <code>\n",
    ":::note[a  b]\nc.\n:::\n",
    // The spaces between two attributes have no meaning.
    "{:.a  .b}\n1. c\n",
    "{% highlight a %} _b_ {% endhighlight %}\n",
    // A mask hides the line ending in the comment and the command in the tag.
    "- :::note<!-- a\nb -->\n| - |\n{% c %} d. E.\n",
    '{{<a href="{{ b }}">\n  - C! {{ d | e }}\n{% f %}\n',
    '> [a]: b "C. D"{% e %}\n"F. G"\n',
    "Open {{ and close <code>}}</code>.\n\nOne. Two.\n\n{{ a }}\n",
    // The dollars pair one after another in the document.
    "- > $$\n> \\\\$$\n    >\n$$ >> a\n  >> a\n\n- > $$\n",
    "1. > $$\n> --- \\\\$$\n    > \n  $$\n> 0\n",
    "> $$\n    >\n> $$\n> >> a\n- \\\\$$\n",
  ])
    assert.equal(await firstHarm(source), undefined, source);
});

// These documents mix prose with fragments that Markdown, a browser and a
// formula reader can each understand differently.
for (const [kind, documents] of Object.entries(generatedDocuments))
  test(`a reader sees no harm in formatted ${kind}`, () =>
    fc.assert(
      fc.property(documents, async (source) => {
        assert.equal(await firstHarm(source), undefined);
      }),
      { seed: 20261223, numRuns: 2000 },
    ));
