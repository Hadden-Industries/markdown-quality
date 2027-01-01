// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import { compareCheckReports } from "../src/quality.js";
import {
  capturedInputManifest,
  createPublishedCheckReport,
  readPublishedResultSchema,
} from "./published-check-fixture.js";

const packageName = "@hadden-industries/markdown-quality";
const inputs = capturedInputManifest("guide.md", "# Guide\n");

const releases = [
  [
    "1.0.3",
    1,
    [
      "0.1.0-alpha.2",
      "0.1.0-alpha.3",
      "0.1.0-alpha.4",
      "1.0.0",
      "1.0.1",
      "1.0.2",
      "1.0.3",
    ],
  ],
  ["2.0.0", 4, ["2.0.0"]],
  ["3.0.0", 5, ["3.0.0"]],
  ["3.0.1", 5, ["3.0.1", "3.0.3", "3.0.4"]],
  ["4.0.0", 6, ["4.0.0"]],
  ["4.0.1", 6, ["4.0.1"]],
];

function assertSchemaAccepts(schema, report) {
  const validate = new Ajv({ strict: true, allErrors: true }).compile(schema);
  assert.equal(validate(report), true, JSON.stringify(validate.errors));
}

function comparisonWith(candidate, candidateSchema) {
  return {
    incumbent: createPublishedCheckReport("1.0.3", 1),
    incumbentSchema: readPublishedResultSchema("1.0.3"),
    incumbentInputs: inputs,
    candidate,
    candidateSchema,
    candidateInputs: inputs,
  };
}

for (const [file, generation, versions] of releases) {
  for (const version of versions) {
    test(`published ${version} admits its schema ${generation} check`, () => {
      const report = createPublishedCheckReport(version, generation);
      const schema = readPublishedResultSchema(file);
      assertSchemaAccepts(schema, report);
      const result = compareCheckReports(comparisonWith(report, schema));
      assert.deepEqual(result.candidate.package, {
        name: packageName,
        version,
      });
      assert.equal(result.candidate.reportSchemaVersion, generation);
      assert.deepEqual(result.added, []);
      assert.deepEqual(result.resolved, []);
    });
  }
}

for (const [generation, pair] of [
  [5, ["3.0.0", "3.0.1"]],
  [6, ["4.0.0", "4.0.1"]],
]) {
  for (const [index, version] of pair.entries()) {
    const other = pair[1 - index];
    test(`release ${version} rejects the structurally compatible ${other} snapshot`, () => {
      const report = createPublishedCheckReport(version, generation);
      const schema = readPublishedResultSchema(other);
      assertSchemaAccepts(schema, report);
      assert.throws(() => compareCheckReports(comparisonWith(report, schema)), {
        code: "INVALID_REPORT",
      });
    });
  }
}

test("published shape alone does not admit a wrong package name or an unpublished release", () => {
  const schema = readPublishedResultSchema("3.0.1");
  const wrongName = createPublishedCheckReport("3.0.1", 5);
  wrongName.package.name = "other-markdown-quality";
  for (const report of [wrongName, createPublishedCheckReport("3.0.2", 5)]) {
    assertSchemaAccepts(schema, report);
    assert.throws(() => compareCheckReports(comparisonWith(report, schema)), {
      code: "INVALID_REPORT",
    });
  }
});

test("historical schema versions 2 and 3 cannot be substituted for a published snapshot", () => {
  for (const version of [2, 3]) {
    const schema = readPublishedResultSchema("1.0.3");
    const report = createPublishedCheckReport("1.0.3", 1);
    schema.properties.schemaVersion.const = version;
    report.schemaVersion = version;
    assertSchemaAccepts(schema, report);
    assert.throws(() => compareCheckReports(comparisonWith(report, schema)), {
      code: "INVALID_REPORT",
    });
  }
});

test("a caller cannot reuse a previously accepted schema object after changing its value", () => {
  const schema = readPublishedResultSchema("1.0.3");
  const report = createPublishedCheckReport("1.0.3", 1);
  const request = comparisonWith(report, schema);
  assert.equal(compareCheckReports(request).candidate.reportSchemaVersion, 1);

  schema.required.reverse();
  assertSchemaAccepts(schema, report);
  assert.throws(() => compareCheckReports(request), { code: "INVALID_REPORT" });

  schema.required.reverse();
  assert.equal(compareCheckReports(request).candidate.reportSchemaVersion, 1);
});
