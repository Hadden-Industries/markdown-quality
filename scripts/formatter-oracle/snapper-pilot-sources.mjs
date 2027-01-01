// SPDX-License-Identifier: AGPL-3.0-only
// Verify the portable seed inputs against exact admitted upstream source bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expandSnapperPilot } from "./snapper-pilot.mjs";

const string = /"(?:[^"\\]|\\.)*"/gu;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function ordinaryStrings(source) {
  return [...source.matchAll(string)].map(([literal]) =>
    JSON.parse(
      literal.replace(/\\u\{([0-9a-f]+)\}/giu, (_, number) =>
        JSON.stringify(String.fromCodePoint(Number.parseInt(number, 16))).slice(
          1,
          -1,
        ),
      ),
    ),
  );
}

function arrayBody(source, name) {
  const match = new RegExp(
    "let " + name + "[^=]*= &?\\[([\\s\\S]*?)\\];",
    "u",
  ).exec(source);
  assert(match, "Missing pinned array " + name);
  return ordinaryStrings(match[1]);
}

function testBody(allLines, origin) {
  const [first, last] = origin.lines;
  const region = allLines.slice(first - 1, last).join("\n");
  const marker = "fn " + origin.test + "()";
  const start = region.indexOf(marker);
  assert(start >= 0, "Pinned test " + origin.test);
  return region.slice(start);
}

export async function verifySnapperPilotSources(data, readSource) {
  const expected = expandSnapperPilot(data);
  const files = new Map();
  for (const { revision, path, sha256 } of data.upstream.files) {
    const bytes = await readSource(revision, path);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      sha256,
      "Pinned source " + path,
    );
    files.set(revision + ":" + path, utf8.decode(bytes).split(/\r?\n/u));
  }
  const linesFor = ({ revision, path }) => files.get(revision + ":" + path);
  const matrix = testBody(linesFor(data.matrix.source), data.matrix.source);
  const marks = arrayBody(matrix, "wrappers");
  assert(marks.length % 2 === 0, "Complete wrapper pairs");
  const reconstructed = {
    ...data,
    matrix: {
      ...data.matrix,
      wrappers: marks.flatMap((open, i) =>
        i % 2 === 0 ? [[open, marks[i + 1]]] : [],
      ),
      interiors: arrayBody(matrix, "interiors"),
      prefixes: arrayBody(matrix, "prefixes"),
      suffixes: arrayBody(matrix, "suffixes"),
    },
  };
  const direct = [];
  for (const origin of data.direct.aliases) {
    const lines = linesFor({
      revision: data.direct.revision,
      path: origin.path,
    });
    assert.match(
      lines[origin.testLine - 1].trim(),
      /^fn \w+\s*\(/u,
      origin.path,
    );
    assert(
      lines[origin.testLine - 1].includes("fn " + origin.test + "("),
      origin.test,
    );
    const line = lines[origin.line - 1];
    const literal = /^\s*let input\s*=\s*("(?:[^"\\]|\\.)*")\s*;\s*$/u.exec(
      line,
    );
    assert(literal, "Pinned ordinary input " + origin.path + ":" + origin.line);
    const [input] = ordinaryStrings(literal[1]);
    const index = origin.input - 1;
    if (direct[index] !== undefined)
      assert.equal(direct[index], input, "Alias source bytes");
    direct[index] = input;
  }
  reconstructed.direct = { ...data.direct, inputs: direct };
  const later = testBody(linesFor(data.later.source), data.later.source);
  const tupleBody = /for \(input, expected\) in \[([\s\S]*?)\]\s*\{/u.exec(
    later,
  );
  assert(tupleBody, "Pinned later tuple array");
  const values = ordinaryStrings(tupleBody[1]);
  assert(values.length % 2 === 0, "Complete later pairs");
  reconstructed.later = {
    ...data.later,
    pairs: values.flatMap((input, i) =>
      i % 2 === 0 ? [[input, values[i + 1]]] : [],
    ),
  };
  for (const axis of ["wrappers", "interiors", "prefixes", "suffixes"])
    assert.deepEqual(
      reconstructed.matrix[axis],
      data.matrix[axis],
      "Decoded matrix " + axis,
    );
  assert.deepEqual(expandSnapperPilot(reconstructed), expected);
  return {
    files: files.size,
    cases: expected.allInputs.length,
    aliases: data.direct.aliases.length,
  };
}

if (
  import.meta.url.startsWith("file:") &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    assert.equal(
      process.argv.length,
      4,
      "Supply the pinned and later local Snapper source roots",
    );
    const data = JSON.parse(
      readFileSync(
        new URL(
          "../../test/fixtures/formatter-oracle/snapper-pilot.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const roots = new Map([
      [data.upstream.revisions.pinned, process.argv[2]],
      [data.upstream.revisions.later, process.argv[3]],
    ]);
    const verification = await verifySnapperPilotSources(
      data,
      (revision, path) => readFileSync(join(roots.get(revision), path)),
    );
    console.log(JSON.stringify({ complete: true, ...verification }));
  } catch (error) {
    console.log(JSON.stringify({ complete: false, error: error.message }));
    process.exitCode = 2;
  }
}
