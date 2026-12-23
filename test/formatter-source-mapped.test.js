// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sourceObservation } from "../scripts/formatter-oracle/consumer-observation.mjs";
import { gradePublicObservation } from "../scripts/formatter-oracle-contract.mjs";
import { expectedOracleDiagnostic } from "../scripts/formatter-oracle/diagnostic.mjs";
import { parse } from "../src/analysis.js";
import { loadConfiguration } from "../src/configuration.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import { prepareFormattedDocument } from "../src/formatting.js";
import { protectOpaqueLiterals } from "../src/literal-protection.js";
import { printMarkdown } from "../src/markdown-printer.js";
import {
  processLogicalDocument,
  validateQualityResult,
} from "../src/quality.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { verifySentenceEdits } from "../src/sentence-edit-verifier.js";
import { replaceFirst } from "./helpers.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const { cases, research } = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/formatter-oracle/source-mapped-witnesses.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const hash = (value) =>
  // eslint-disable-next-line json-quality/no-json-stringify-identity -- The research commitment pins the ordered UTF-8 array of exact triples.
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const logicalPath = "docs/sentence-example.md";
const coordinates = (values) =>
  values.map(({ rule, line, column }) => [rule, line, column]);
const passes = [
  ["check", "check"],
  ["format", "format"],
  ["repeat", "format"],
  ["recheck", "check"],
];

function protectedSentence(input, endOfLine = "lf") {
  const protectedInput = protectOpaqueLiterals(input, undefined, endOfLine);
  const view = protectedInput.sentenceView?.() ?? protectedInput;
  const syntax = parse(view.text);
  const output = formatSentences(view.text, syntax, {
    ...view,
    endOfLine,
  });
  return view.restore(output);
}

test("the source-mapped review inventory retains both exact research cohorts", () => {
  assert.equal(cases.length, 40);
  assert.equal(new Set(cases.map(({ input }) => input)).size, 40);
  assert.equal(new Set(cases.map(({ id }) => id)).size, 40);
  const aliases = new Map();
  for (const item of cases)
    for (const alias of item.aliases ?? []) {
      assert(!aliases.has(alias), alias);
      aliases.set(alias, item);
    }
  const cohorts = ["p1", "further"].map((group) => {
    const rows = research.orderedAliases[group].map((alias) => {
      const row = aliases.get(alias);
      assert(row, alias);
      return [alias.split("/").at(-1), row.input, row.target];
    });
    assert.equal(rows.length, research[group].count);
    assert.equal(hash(rows), research[group].orderedTripleSha256);
    return rows;
  });
  assert.equal(hash(cohorts.flat()), research.combinedOrderedTripleSha256);
});

test("reviewed source ranges retain literal bytes and independent sentence findings", async (t) => {
  const observer = sourceObservation(root);
  const { setup, engine } = wrapperEngine("lf");
  const limits = setup.config.analyzerLimits;
  const observeRaw = (text) => ({
    ...engine.check(text, limits).report,
    output: engine.format(text, limits),
  });
  // A lone eligible pair protects even a price followed by a postfix amount.
  // Escape the price separately to retain the historical prose checks.
  const mixed = new Set([
    "control/indexed-price-label",
    "control/indexed-price-note",
    "exact/04b",
    "exact/06",
    "exact/07",
    "cumulative/09a",
    "cumulative/10a",
    "cumulative/10b",
    "cumulative/12",
    "cumulative/13",
  ]);
  const rows = cases.flatMap((item) => {
    // The pair starting at -volt has no sentence end. The exposed prefix
    // splits in the sentence pass and loses padding only in the printer.
    if (item.id === "exact/08")
      return [
        {
          ...item,
          mode: "edit",
          rawFindings: [{ rule: "fused", line: 1 }],
          firstPrint:
            "Use $2 (3V - 1V). See f(x)$-volt batteries for 5$ each.\n",
          rawTarget:
            "Use $2  (3V - 1V).\nSee f(x)$-volt batteries for 5$ each.\n",
          target: "Use $2 (3V - 1V).\nSee f(x)$-volt batteries for 5$ each.\n",
        },
      ];
    if (!mixed.has(item.id)) return [item];
    const literal = (s) => s.replace("$10", "\\$10");
    return [
      { ...item, target: item.input, rawFindings: [], mode: "clean" },
      {
        ...item,
        id: item.id + "/escaped",
        input: literal(item.input),
        target: literal(item.target),
      },
    ];
  });
  for (const item of rows)
    await t.test(item.id, async () => {
      const { input, target, rawTarget = target, mode } = item;
      const rawInitial = item.rawFindings.map(({ rule, line }) =>
        expectedOracleDiagnostic(
          rule,
          line,
          "sentence",
          undefined,
          mode === "blocked" ? "info" : "error",
        ),
      );
      const rawRepeat = mode === "blocked" ? rawInitial : [];
      const first = observeRaw(input);
      assert.deepEqual(first, {
        output: rawTarget,
        diagnostics: rawInitial,
        wouldReformat: rawTarget !== input,
      });
      assert.deepEqual(observeRaw(first.output), {
        output: rawTarget,
        diagnostics: rawRepeat,
        wouldReformat: false,
      });
      assert.equal(protectedSentence(input), rawTarget);
      for (const [source, expected] of [
        [
          input,
          mode === "edit"
            ? "applied"
            : mode === "blocked"
              ? "held"
              : "unchanged",
        ],
        [rawTarget, mode === "blocked" ? "held" : "unchanged"],
      ]) {
        const reports = [];
        assert.equal(
          formatSentences(source, parse(source), {
            onVerifiedEdits: (report) => reports.push(report),
          }),
          rawTarget,
        );
        assert.equal(reports.length, 1);
        assert.equal(reports[0].status, expected);
        if (expected !== "applied") assert.deepEqual(reports[0].edits, []);
      }
      if (item.aliases?.some((alias) => alias.startsWith("research:")))
        assert.equal(
          printMarkdown(input, parse(input)),
          item.firstPrint ?? input,
        );
      const result = await prepareFormattedDocument(input, setup, engine);
      assert.equal(result.output, target);
      const scenario = {
        ...item,
        line: mode === "blocked" ? item.rawFindings[0].line : 0,
      };
      const publicResult = await observer.observeLogical(scenario);
      assert.deepEqual(
        gradePublicObservation(scenario, publicResult, observer.context),
        { complete: true, failures: [], knownRepeatInput: true },
      );
      for (const [pass, record] of Object.entries(publicResult)) {
        assert.equal(record.operationStatus, "completed", pass);
        if (mode === "blocked") assert.equal(record.exitCode, 0, pass);
        assert.deepEqual(record.writes, []);
        assert.deepEqual(record.errors, []);
      }
    });
});

function wrapperEngine(endOfLine) {
  const config =
    "test/fixtures/formatter-oracle/probe-" +
    (endOfLine === "crlf" ? "crlf-" : "") +
    "configuration.json";
  const setup = loadConfiguration({ root, config });
  const runtime = createSentenceRuntime(resolveEngineTool(), setup.config);
  const engine = { ...runtime, admitsPrecheck: () => false };
  return { config, setup, engine };
}

function wrapperCases(eol) {
  const inputs = [
    [
      "indexed",
      "Formula: $2  +  (x + y) + x₁ + x₂. Case 2$.",
      "Formula: $2  +  (x + y) + x₁ + x₂. Case 2$.",
    ],
    [
      "amounts",
      "Tickets cost $10k + tax. Save 5\\$ today.",
      "Tickets cost $10k + tax.\nSave 5\\$ today.",
    ],
    [
      "shared",
      "Price: $10 + zone A fees. Use f(x)$x  +  y$.",
      "Price: $10 + zone A fees.\nUse f(x)$x  +  y$.",
    ],
  ];
  const shapes = [
    ["list", "- ", "  ", 1],
    ["quote", "> ", "> ", 1],
    ["separate-paragraph", "Intro.\n\n", "", 3],
    ["list-in-quote", "> - ", ">   ", 1],
  ];
  const ending = eol === "crlf" ? "\r\n" : "\n";
  const convert = (value) => value.replaceAll("\n", ending);
  const rows = [];
  for (const [shape, prefix, continuation, line] of shapes)
    for (const [name, body, expected] of inputs) {
      const input = convert(prefix + body + "\n");
      const target = convert(
        prefix + expected.replaceAll("\n", "\n" + continuation) + "\n",
      );
      rows.push({
        id: shape + "/" + name,
        input,
        target,
        firstPrint: input,
        rawTarget: target,
        lines: target === input ? [] : [line],
      });
    }

  const [, shared, sharedExpected] = inputs[2];
  const listAndQuote = "- " + shared + "\n\n> " + shared + "\n";
  const splitListAndQuote =
    "- " +
    replaceFirst(sharedExpected, "\n", "\n  ") +
    "\n\n> " +
    replaceFirst(sharedExpected, "\n", "\n> ") +
    "\n";
  rows.push({
    id: "repeated-occurrences",
    input: convert("Intro  text. Next.\n\n" + listAndQuote),
    firstPrint: convert("Intro text. Next.\n\n" + listAndQuote),
    rawTarget: convert("Intro  text.\nNext.\n\n" + splitListAndQuote),
    target: convert("Intro text.\nNext.\n\n" + splitListAndQuote),
    lines: [1, 3, 5],
  });

  const hardBreak = "\\" + "\nKeep `$5   + price$` literal. ";
  const input = convert(
    "Read [the note](./) first. " + shared + hardBreak + "Next.\n",
  );
  const target = convert(
    "Read [the note](./) first.\n" +
      sharedExpected +
      hardBreak.trimEnd() +
      "\nNext.\n",
  );
  rows.push({
    id: "link-code-hard-break",
    input,
    target,
    rawTarget: target,
    firstPrint: input,
    lines: [1, 2],
  });

  const paired = convert("Intro.\n\nShirts: $10 (S/M/L)!Buy now. Save 5$.\n");
  rows.push({
    id: "later-paragraph-paired",
    input: paired,
    target: paired,
    rawTarget: paired,
    firstPrint: paired,
    lines: [],
  });
  const blocked = paired.replace("$10", "\\$10");
  rows.push({
    id: "later-paragraph-fused",
    input: blocked,
    target: blocked,
    rawTarget: blocked,
    firstPrint: blocked,
    lines: [3],
    blocked: true,
  });
  return rows;
}

async function assertWrapperLogical(row, config) {
  let delivered;
  for (const [pass, mode] of passes) {
    const authored = pass === "check" || pass === "format";
    const requestId = row.id + ":" + pass;
    const report = await processLogicalDocument({
      root,
      config,
      path: logicalPath,
      mode,
      requestId,
      content: Buffer.from(authored ? row.input : delivered),
    });
    validateQualityResult(report, {
      operation: mode,
      requestId,
      documentPath: logicalPath,
      selectionMode: "explicit",
    });
    // A public layout finding describes the whole document. A surviving
    // sentence finding retains its physical line, even in a later paragraph.
    const findings = row.blocked
      ? [["fused", 3, 1]]
      : pass === "check" && row.target !== row.input
        ? [["layout", 1, 1]]
        : [];
    assert.equal(report.operationStatus, "completed");
    if (row.blocked && mode === "format") {
      const { candidate } = report.documentResults[0];
      assert.equal(candidate.changed, false);
      assert.equal(
        candidate.outputSha256,
        createHash("sha256").update(row.input).digest("hex"),
      );
      assert.equal(candidate.outputBytes, Buffer.byteLength(row.input));
    }
    assert.equal(report.exitCode, Number(!row.blocked && findings.length > 0));
    if (row.blocked) assert.equal(report.diagnostics[0].severity, "info");
    assert.deepEqual(coordinates(report.diagnostics), findings);
    assert.deepEqual(report.selection.files, [logicalPath]);
    assert.deepEqual(report.writtenPaths, []);
    assert.deepEqual(report.errors, []);
    const output = Buffer.from(
      report.document.contentBase64,
      "base64",
    ).toString("utf8");
    assert.equal(output, pass === "check" ? row.input : row.target);
    if (pass === "format") delivered = output;
  }
}

test("source-mapped wrappers preserve physical lines, scopes, and literal bytes", async (t) => {
  for (const endOfLine of ["lf", "crlf"]) {
    const { config, setup, engine } = wrapperEngine(endOfLine);
    for (const row of wrapperCases(endOfLine))
      await t.test(endOfLine + "/" + row.id, async () => {
        const syntax = parse(row.input);

        assert.equal(
          printMarkdown(row.input, syntax, { endOfLine }),
          row.firstPrint,
        );
        let proof;
        const raw = formatSentences(row.input, syntax, {
          endOfLine,
          onVerifiedEdits: (value) => {
            proof = value;
          },
        });
        assert.equal(raw, row.rawTarget);
        assert.deepEqual(
          coordinates(auditSentenceLayout(row.input, syntax)),
          row.lines.map((line) => ["fused", line, 1]),
        );
        assert.equal(protectedSentence(row.input, endOfLine), row.rawTarget);
        assert.equal(
          (await prepareFormattedDocument(row.input, setup, engine)).output,
          row.target,
        );
        const repeats = [];
        assert.equal(
          formatSentences(raw, parse(raw), {
            endOfLine,
            onVerifiedEdits: (value) => repeats.push(value),
          }),
          raw,
        );
        assert.equal(repeats.length, 1);
        assert.deepEqual(repeats[0].edits, []);
        assert.equal(repeats[0].status, row.blocked ? "held" : "unchanged");
        if (row.id === "repeated-occurrences")
          assertRepeatedCoordinates(row, proof, endOfLine);
        await assertWrapperLogical(row, config);
      });
  }
});

function assertRepeatedCoordinates(row, rawProof, endOfLine) {
  const literal = "$x  +  y$";
  const occurrences = (source, part) => [
    source.indexOf(part),
    source.lastIndexOf(part),
  ];
  const checkRanges = (source, ranges) =>
    assert.deepEqual(
      ranges.map(({ start, end }) => [start, end]),
      occurrences(source, literal).map((start) => [
        start,
        start + literal.length,
      ]),
    );
  checkRanges(row.input, rawProof.ranges);

  let projectedProof;
  assert.equal(
    formatSentences(row.firstPrint, parse(row.firstPrint), {
      endOfLine,
      onVerifiedEdits: (value) => {
        projectedProof = value;
      },
    }),
    row.target,
  );
  checkRanges(row.firstPrint, projectedProof.ranges);
  for (const [source, proof] of [
    [row.input, rawProof],
    [row.firstPrint, projectedProof],
  ]) {
    const expected = [
      source.indexOf(" Next."),
      ...occurrences(source, " Use f(x)"),
    ];
    assert.deepEqual(
      proof.edits.map(({ start, end }) => [start, end]),
      expected.map((start) => [start, start + 1]),
    );
  }
}

test("a printer whitespace change keeps an independent sentence edit anchored to the actual sentence input", () => {
  const original = "Buy  for $10 (B₆/B₁₂). Use f(x)$x  +  y$.\n";
  const printed = "Buy for $10 (B₆/B₁₂). Use f(x)$x  +  y$.\n";
  const expected = "Buy for $10 (B₆/B₁₂).\nUse f(x)$x  +  y$.\n";
  const syntax = parse(original);
  assert.equal(printMarkdown(original, syntax, {}), printed);
  let proof;
  const parsed = parse(printed);
  const verify = (edits, candidate) =>
    verifySentenceEdits(printed, parsed, edits, candidate, "\n", true);
  assert.equal(
    formatSentences(printed, parsed, {
      onVerifiedEdits: (value) => {
        proof = value;
      },
    }),
    expected,
  );
  assert.deepEqual(proof.edits, [
    { kind: "split", start: 21, end: 22, replacement: "\n" },
  ]);
  assert.deepEqual(
    proof.ranges.map(({ start, end }) => printed.slice(start, end)),
    ["$x  +  y$"],
  );
  assert.deepEqual(verify([], printed).edits, []);
  assert.throws(
    () => verify([{ start: 32, end: 34, replacement: " " }], printed),
    { code: "PRESERVATION" },
  );
  assert.throws(
    () => verify([{ start: 0, end: 1, replacement: " " }], printed),
    { code: "PRESERVATION" },
  );
  assert.throws(() => verify([], expected), {
    code: "PRESERVATION",
  });
  const repeat = parse(expected);
  assert.equal(
    formatSentences(expected, repeat, {
      onVerifiedEdits: (value) => assert.deepEqual(value.edits, []),
    }),
    expected,
  );
});

test("opaque markup, line-start escapes and adjacent formulas survive both layout passes", async (t) => {
  const { setup, engine } = wrapperEngine("lf");
  const literal = "$2h^2  +  3. Total: 11$";
  for (const [name, input, target = input] of [
    ["heading", "# Title<br>Page\n\nUse $x  +  y$.\n"],
    [
      "literal continuation marker",
      "> Alpha\n    > $x  +  y$.\n",
      "> Alpha\n>     > $x  +  y$.\n",
    ],
    ["nested continuation marker", "- Outer\n  - > Alpha\n    > $x  +  y$.\n"],
    ["paired heading tags", "## <em>Title</em>\n\nPay $5.\n"],
    [
      "shortcut label",
      "See [<b>A</b>] for $x  +  y$. Next.\n\n[<b>A</b>]: ./\n",
      "See [<b>A</b>] for $x  +  y$.\nNext.\n\n[<b>A</b>]: ./\n",
    ],
    [
      "continuation",
      "Use $x  +  y$ in case\n2.\n",
      "Use $x  +  y$ in case 2\\.\n",
    ],
    ["marker", "Use $x$.\n2.\n", "Use $x$.\n2\\.\n"],
    ["ordinary spacing", "Price: $10 + tax. Discount: −  5$.\n"],
    [
      "escaped price spacing",
      "Price: \\$10 + tax. Discount: −  5$.\n",
      "Price: \\$10 + tax.\nDiscount: − 5$.\n",
    ],
    [
      "soft join",
      "First $x +\ny$. For h = 2: " + literal + ".\n",
      "First $x + y$.\nFor h = 2: " + literal + ".\n",
    ],
    [
      "price plus soft join",
      "Tickets cost $10k + tax. Save 5$ today. See $x +\ny$.\n",
      "Tickets cost $10k + tax. Save 5$ today.\nSee $x + y$.\n",
    ],
    [
      "explicit price plus soft join",
      "Tickets cost $10k + tax. Save 5\\$ today. See $x +\ny$.\n",
      "Tickets cost $10k + tax.\nSave 5\\$ today.\nSee $x + y$.\n",
    ],
  ]) {
    await t.test(name, async () => {
      const result = await prepareFormattedDocument(input, setup, engine);
      assert.equal(result.output, target);
      assert.equal(
        (await prepareFormattedDocument(result.output, setup, engine)).output,
        target,
      );
    });
  }
});
