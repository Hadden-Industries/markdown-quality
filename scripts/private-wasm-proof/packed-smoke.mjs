// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  inspectSelection,
  processLogicalDocument,
  runQuality,
  validateQualityResult,
} from "@hadden-industries/markdown-quality";

const root = realpathSync(process.cwd());
const scope = join(root, "node_modules", "@hadden-industries");
const installed = join(scope, "markdown-quality");
const cli = join(installed, "src", "cli.js");
assert.ok(!existsSync(join(scope, "markdown-quality-win32-x64")));
assert.ok(!existsSync(join(scope, "markdown-quality-linux-x64")));
const sample = Buffer.from("# Heading\n\nOne sentence. Another sentence.\n");
const formatted = Buffer.from(
  "# Heading\n\nOne sentence.\nAnother sentence.\n",
);
const evidence = { node: process.version, installed };
const documents = join(root, "acceptance-" + process.version.slice(1));
mkdirSync(documents);
const samplePath = join(documents, "sample.md");
const cliDocument = (args, status) => {
  const started = performance.now();
  const outcome = spawnSync(
    process.execPath,
    [
      "--import",
      "./deny-fetch.mjs",
      cli,
      ...args,
      "--root",
      documents,
      "--json",
      "--",
      "sample.md",
    ],
    {
      windowsHide: true,
      encoding: "utf8",
      timeout: 45_000,
    },
  );
  assert.ifError(outcome.error);
  assert.equal(outcome.status, status, outcome.stderr || outcome.stdout);
  const report = JSON.parse(outcome.stdout);
  assert.equal(report.exitCode, status);
  assert.equal(report.package.version, "4.0.0");
  assert.doesNotThrow(() => validateQualityResult(report));
  return { pid: outcome.pid, elapsedMs: performance.now() - started, report };
};

writeFileSync(samplePath, sample);
evidence.cliCheck = cliDocument(["check"], 1);
assert.deepEqual(readFileSync(samplePath), sample);
evidence.cliWrite = cliDocument(["format", "--write"], 0);
assert.deepEqual(evidence.cliWrite.report.writtenPaths, ["sample.md"]);
assert.deepEqual(readFileSync(samplePath), formatted);
evidence.cliRecheck = cliDocument(["check"], 0);
assert.deepEqual(readFileSync(samplePath), formatted);

writeFileSync(samplePath, sample);
const options = { root: documents, files: ["sample.md"] };
evidence.sdkCheck = await runQuality({ ...options, mode: "check" });
assert.equal(evidence.sdkCheck.exitCode, 1);
assert.deepEqual(readFileSync(samplePath), sample);
evidence.sdkInspect = await inspectSelection(options);
assert.equal(evidence.sdkInspect.exitCode, 0);
assert.equal(evidence.sdkInspect.qualityStatus, "not-checked");
evidence.logical = await processLogicalDocument({
  root: documents,
  path: "sample.md",
  content: sample,
  mode: "format",
});
assert.equal(evidence.logical.exitCode, 0);
assert.deepEqual(evidence.logical.writtenPaths, []);
assert.deepEqual(readFileSync(samplePath), sample);
evidence.sdkWrite = await runQuality({ ...options, mode: "format" });
assert.equal(evidence.sdkWrite.exitCode, 0);
assert.deepEqual(evidence.sdkWrite.writtenPaths, ["sample.md"]);
assert.deepEqual(readFileSync(samplePath), formatted);
evidence.sdkRecheck = await runQuality({ ...options, mode: "check" });
assert.equal(evidence.sdkRecheck.exitCode, 0);
for (const stage of [
  "sdkCheck",
  "sdkInspect",
  "logical",
  "sdkWrite",
  "sdkRecheck",
])
  assert.doesNotThrow(() => validateQualityResult(evidence[stage]));

const { validateSentenceReport } = await import(
  pathToFileURL(join(installed, "src", "sentence-checks.js"))
);
const admitted = {
  wouldReformat: true,
  diagnostics: [
    { line: 3, kind: "fused", excerpt: "One sentence. Another sentence." },
  ],
};
assert.equal(
  validateSentenceReport(JSON.stringify(admitted), sample.toString())
    .diagnostics[0].line,
  3,
);
const fixtures = [
  { ...admitted, diagnostics: [{ ...admitted.diagnostics[0], line: 4 }] },
  {
    ...admitted,
    diagnostics: [admitted.diagnostics[0], admitted.diagnostics[0]],
  },
  {
    ...admitted,
    diagnostics: [{ ...admitted.diagnostics[0], kind: "invented" }],
  },
  { ...admitted, missingMember: true },
];
for (const invalid of fixtures)
  assert.throws(
    () => validateSentenceReport(JSON.stringify(invalid), sample.toString()),
    { code: "NATIVE_REPORT" },
  );
assert.deepEqual(
  validateSentenceReport('{"wouldReformat":false,"diagnostics":[]}', ""),
  { wouldReformat: false, diagnostics: [] },
);
evidence.reportBoundary = {
  validPhysicalLine: 3,
  extraTrailingLineRejected: true,
  rejectedFixtures: fixtures.length,
};

const peerPath = join(documents, "peer.md");
writeFileSync(samplePath, sample);
writeFileSync(peerPath, sample);
evidence.timeout = await runQuality({
  root: documents,
  mode: "format",
  files: ["sample.md", "peer.md"],
  concurrency: 4,
  analyzerLimits: { nativeInvocationTimeoutMs: 1 },
});
assert.equal(evidence.timeout.exitCode, 2);
assert.equal(evidence.timeout.errors[0].code, "NATIVE_FAILURE");
assert.equal(evidence.timeout.operationStatus, "failed");
assert.equal(evidence.timeout.qualityStatus, "incomplete");
assert.deepEqual(evidence.timeout.writtenPaths, []);
assert.ok(
  evidence.timeout.documentResults.every(
    (record) =>
      record.analysisStatus === "incomplete" &&
      record.writeStatus === "refused",
  ),
);
assert.deepEqual(readFileSync(samplePath), sample);
assert.deepEqual(readFileSync(peerPath), sample);
evidence.retry = await runQuality({ ...options, mode: "check" });
assert.equal(evidence.retry.exitCode, 1);
assert.deepEqual(evidence.retry.errors, []);
assert.deepEqual(readFileSync(samplePath), sample);

const quota = join(root, "quota");
mkdirSync(quota);
for (const name of ["a.md", "b.md"]) writeFileSync(join(quota, name), sample);
const overBudget = await runQuality({
  root: quota,
  mode: "format",
  analyzerLimits: { maxNativeOutputBytes: 120 },
});
assert.equal(overBudget.exitCode, 2);
assert.equal(overBudget.errors[0].code, "NATIVE_FAILURE");
assert.deepEqual(overBudget.writtenPaths, []);
assert.ok(
  overBudget.documentResults.every(
    (record) => record.writeStatus === "refused",
  ),
);
for (const name of ["a.md", "b.md"])
  assert.deepEqual(readFileSync(join(quota, name)), sample);
const enoughBudget = await runQuality({
  root: quota,
  mode: "check",
  analyzerLimits: { maxNativeOutputBytes: 219 },
});
assert.equal(enoughBudget.exitCode, 1, JSON.stringify(enoughBudget.errors));
assert.deepEqual(enoughBudget.errors, []);
evidence.groupBudget = { overBudget, enoughBudget };

const comment = Buffer.from(
  "# Title\n\n<!-- note -->\n\nOne sentence. Another sentence.\n",
);
const expectedComment = Buffer.from(
  "# Title\n\n<!-- note -->\n\nOne sentence.\nAnother sentence.\n",
);
assert.equal(comment.length, 56);
assert.equal(expectedComment.length, 56);
const commentPath = join(documents, "comment.md");
writeFileSync(commentPath, comment);
evidence.restoredLiteral = await runQuality({
  root: documents,
  mode: "format",
  files: ["comment.md"],
  analyzerLimits: { maxDocumentBytes: comment.length },
});
assert.equal(
  evidence.restoredLiteral.exitCode,
  0,
  JSON.stringify(evidence.restoredLiteral.errors),
);
assert.deepEqual(readFileSync(commentPath), expectedComment);
writeFileSync(commentPath, comment);
evidence.sourceTooLarge = await runQuality({
  root: documents,
  mode: "format",
  files: ["comment.md"],
  analyzerLimits: { maxDocumentBytes: comment.length - 1 },
});
assert.equal(evidence.sourceTooLarge.errors[0].code, "DOCUMENT_LIMIT");
assert.deepEqual(readFileSync(commentPath), comment);

const importInstalled = (path) =>
  import(pathToFileURL(join(installed, "src", path)));
const [
  { createDocumentAnalyzer },
  { loadConfiguration },
  { resolveSnapperTool },
] = await Promise.all(
  ["document-analysis.js", "configuration.js", "snapper-tool.js"].map(
    importInstalled,
  ),
);
const actual = resolveSnapperTool();
for (const [claim, code] of [
  [
    { ...actual, wasmSha256: "0".repeat(64), glueSha256: "1".repeat(64) },
    "TOOL_IDENTITY",
  ],
  [{ ...actual, version: "0.0.0" }, "TOOL_VERSION"],
  [{ ...actual, sentencePolicySha256: "0".repeat(64) }, "TOOL_IDENTITY"],
  [{ ...actual, target: "wrong" }, "TOOL_IDENTITY"],
]) {
  const stale = createDocumentAnalyzer(
    loadConfiguration({ root: documents }),
    claim,
  );
  try {
    await assert.rejects(stale.precheck([sample.toString()]), { code });
  } finally {
    await stale.close();
  }
}

const live = createDocumentAnalyzer(
  loadConfiguration({ root: documents }),
  actual,
);
try {
  const {
    checks: [precheck],
  } = await live.precheck([formatted.toString()]);
  const stale = structuredClone(precheck);
  stale.toolIdentity.glueSha256 = "0".repeat(64);
  await assert.rejects(
    live.prepare({
      text: formatted.toString(),
      file: "sample.md",
      mode: "check",
      precheck: stale,
    }),
    { code: "TOOL_IDENTITY" },
  );
} finally {
  await live.close();
}
function fetchTrace() {
  const directory = join(root, "fetch-probe");
  return readdirSync(directory).flatMap((name) =>
    readFileSync(join(directory, name), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse),
  );
}
const trace = fetchTrace();
assert.ok(
  trace.every((entry) => entry.outcome === "probe-denied"),
  JSON.stringify(trace),
);
for (const stage of ["cliCheck", "cliRecheck"]) {
  const cliPid = evidence[stage].pid;
  const supervised = trace.find(
    (entry) => entry.parentPid === cliPid && entry.role === "supervised",
  );
  assert.ok(supervised, "No denied fetch probe from the supervised child");
  assert.ok(
    trace.some(
      (entry) =>
        entry.pid === supervised.pid &&
        entry.threadId > 0 &&
        entry.role === "document-worker",
    ),
    "No denied fetch probe from the supervised document worker",
  );
}
assert.ok(
  trace.some(
    (entry) => entry.pid === process.pid && entry.role === "document-worker",
  ),
);
assert.ok(
  trace.some(
    (entry) =>
      entry.pid === evidence.cliWrite.pid && entry.role === "document-worker",
  ),
);
evidence.fetchTrace = trace;
writeFileSync(
  join(root, "acceptance-" + process.version.slice(1) + ".json"),
  JSON.stringify(evidence, null, 2) + "\n",
);
console.log(
  JSON.stringify({
    node: process.version,
    cli: [
      evidence.cliCheck.report.exitCode,
      evidence.cliWrite.report.exitCode,
      evidence.cliRecheck.report.exitCode,
    ],
    sdk: [
      evidence.sdkCheck.exitCode,
      evidence.sdkWrite.exitCode,
      evidence.sdkRecheck.exitCode,
    ],
    logical: evidence.logical.exitCode,
    inspect: evidence.sdkInspect.exitCode,
    timeout: evidence.timeout.errors[0].code,
    retry: evidence.retry.exitCode,
  }),
);
