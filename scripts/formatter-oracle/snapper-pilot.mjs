// SPDX-License-Identifier: AGPL-3.0-only
// Test-only expansion of the pinned Snapper pilot recipe.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const payloads = {
  markdownMatrix: [
    864,
    "52b9e8141c7300ad0cb3794049fa694fd5a6bbe4ef12d84bb649a54951b4f2d9",
  ],
  directInputs: [
    24,
    "c4a6134e34dac99c656bd2d9482654acb815304146de3bd91fe89fe4cd8a5c91",
  ],
  laterPairs: [
    7,
    "c68644df198c9e493a3f70e0f9be6127d546e221063bd34f15c20beb68a237de",
  ],
  allInputs: [
    895,
    "516d32988eeb73f943006ae9455d34a7bfc7423f3017ad1bf1f081e64f517bec",
  ],
  quotationPairs: [
    96,
    "5ce6ad22374cb30aea8b361547538153a8f0c9219147291ba1cc95c4d4cdbc44",
  ],
  authoredQuotationInputs: [
    60,
    "29c9eb52deba29a53acd05cbe01942adb4f210b56e9f1e285feaae9abe00bd65",
  ],
};
function identity(value) {
  // json-identity-contract: digest; owner: formatter oracle; reason: The approved pilot fingerprints encode the exact ordered arrays.
  const encoded = JSON.stringify(value);
  return createHash("sha256").update(encoded).digest("hex");
}

function verifyOrigins(data) {
  const { aliases, inputs, inputIndexBase } = data.direct;
  assert.equal(inputIndexBase, 1);
  assert.equal(aliases.length, 26);
  assert.deepEqual(
    [...new Set(aliases.map(({ input }) => input))],
    inputs.map((_, i) => i + 1),
    "Every direct input retains its source aliases in first-observed order",
  );
  const sourceTuples = data.upstream.files.map(
    ({ revision, path, sha256, gitBlob, bytes }) => [
      revision,
      path,
      sha256,
      gitBlob ?? null,
      bytes ?? null,
    ],
  );
  const aliasTuples = aliases.map(({ input, path, line, test, testLine }) => [
    input,
    path,
    line,
    test,
    testLine,
  ]);
  const originTuple = ({ revision, path, lines, test }) => [
    revision,
    path,
    lines,
    test,
  ];
  assert.equal(
    identity([
      ["source", ...sourceTuples],
      ["alias", ...aliasTuples],
      ["matrix-origin", ...originTuple(data.matrix.source)],
      ["later-origin", ...originTuple(data.later.source)],
    ]),
    "10677ca0dc855d7b15c4175326f29f019c3ae03e8c612deac594b521d2a42724",
    "Pinned provenance and alias identity",
  );
}

export function expandSnapperPilot(data) {
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(
    data.verification?.payloads,
    Object.fromEntries(
      Object.entries(payloads).map(([name, [count, sha256]]) => [
        name,
        { count, sha256 },
      ]),
    ),
    "Declared pilot fingerprints",
  );
  assert.equal(
    identity([
      data.upstream.repository,
      data.later.profile,
      data.nativeExtraction.pinnedMarkdownFiles,
      data.nativeExtraction.textualTestDeclarations,
      data.nativeExtraction.limits,
      data.matrix.quotation.edit,
      data.verification.encoding,
    ]),
    "3532e4d184027938ecdbc95636a4d6947d48d7a6c76b9c2954431e97a2335139",
    "Pinned upstream execution scope",
  );
  assert.equal(data.upstream.revisions.pinned, data.matrix.source.revision);
  assert.equal(data.upstream.revisions.pinned, data.direct.revision);
  assert.equal(data.upstream.revisions.later, data.later.source.revision);
  assert.deepEqual(data.upstream.license, {
    spdx: "MIT",
    notice: "assets/wasm/LICENSE.snapper",
  });
  verifyOrigins(data);
  const { wrappers, interiors, prefixes, suffixes, quotation } = data.matrix;
  assert(
    Array.isArray(wrappers) &&
      wrappers.length === 9 &&
      wrappers.every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          pair.every((mark) => typeof mark === "string"),
      ),
    "Expected nine two-string delimiter pairs",
  );
  for (const [axis, count] of [
    [interiors, 6],
    [prefixes, 4],
    [suffixes, 4],
  ])
    assert(
      Array.isArray(axis) &&
        axis.length === count &&
        axis.every((entry) => typeof entry === "string"),
      "Expected a complete string-valued matrix axis",
    );
  assert.deepEqual(data.matrix.order, [
    "wrapper",
    "interior",
    "prefix",
    "suffix",
  ]);
  assert.equal(data.matrix.nativePlainTextHelperAddsFinalLf, true);
  assert.equal(data.matrix.markdownTrailingLf, false);
  assert.equal(quotation.indexBase, 1);
  assert.deepEqual(quotation.terminatingInteriorIndices, [1, 2, 4, 5, 6]);
  const markdownMatrix = [],
    quotationPairs = [];
  for (const [w, [open, close]] of wrappers.entries()) {
    for (const [i, interior] of interiors.entries()) {
      for (const prefix of prefixes) {
        for (const suffix of suffixes) {
          const quoted = prefix + open + interior + close;
          const source = quoted + suffix;
          markdownMatrix.push(source);
          if (w + 1 === quotation.wrapperIndex) {
            assert(
              !suffix || suffix.startsWith(" "),
              "Expected the original ASCII gap",
            );
            const split =
              suffix && quotation.terminatingInteriorIndices.includes(i + 1);
            quotationPairs.push([
              source,
              split ? quoted + "\n" + suffix.slice(1) : source,
            ]);
          }
        }
      }
    }
  }
  const directInputs = data.direct.inputs;
  const laterPairs = data.later.pairs;
  const allInputs = markdownMatrix.concat(
    directInputs,
    laterPairs.map(([input]) => input),
  );
  const authoredQuotationInputs = quotationPairs
    .filter(([source, target]) => source !== target)
    .map(([, target]) => target);
  const expanded = {
    markdownMatrix,
    directInputs,
    laterPairs,
    allInputs,
    quotationPairs,
    authoredQuotationInputs,
  };
  for (const [name, [count, digest]] of Object.entries(payloads)) {
    assert.equal(expanded[name].length, count, name);
    assert.equal(identity(expanded[name]), digest, name + " identity");
  }
  const pilotInputs = new Set(allInputs);
  assert.equal(pilotInputs.size, allInputs.length, "Distinct pilot inputs");
  assert.equal(
    new Set(authoredQuotationInputs).size,
    authoredQuotationInputs.length,
    "Distinct authored controls",
  );
  assert(
    authoredQuotationInputs.every((input) => !pilotInputs.has(input)),
    "Authored controls are independent inputs",
  );
  return expanded;
}

export function readSnapperPilot(
  path = new URL(
    "../../test/fixtures/formatter-oracle/snapper-pilot.json",
    import.meta.url,
  ),
) {
  return expandSnapperPilot(JSON.parse(readFileSync(path, "utf8")));
}

if (
  import.meta.url.startsWith("file:") &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    assert(
      process.argv.length <= 3,
      "Supply at most one portable fixture path",
    );
    const result = readSnapperPilot(process.argv[2]);
    console.log(
      JSON.stringify({
        complete: true,
        counts: Object.fromEntries(
          Object.entries(result).map(([name, rows]) => [name, rows.length]),
        ),
      }),
    );
  } catch (error) {
    console.log(JSON.stringify({ complete: false, error: error.message }));
    process.exitCode = 2;
  }
}
