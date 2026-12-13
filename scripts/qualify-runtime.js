// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

/** Exercise exact output, preservation and failure contracts with the selected Node. */
export function qualifyRuntime(cli, consumer, environment, engine) {
  // Only runtime qualification needs the comparison tool. Resolve it beside
  // this producer even when the candidate also installs another version.
  const schemaComparator = createRequire(import.meta.url).resolve("ajv");
  const root = mkdtempSync(join(consumer, "runtime-corpus-"));
  const formatted = [];
  const failures = [];
  writeFileSync(
    join(root, ".markdown-quality.json"),
    // Sparse input: package defaults own everything except the scope exception.
    JSON.stringify({ include: ["*.md"] }),
  );
  function run(operation, selection, status) {
    const result = spawnSync(
      process.execPath,
      [
        cli,
        operation,
        ...(["format", "normalize"].includes(operation) ? ["--write"] : []),
        "--root",
        root,
        "--json",
        "--",
        ...[selection].flat(),
      ],
      {
        cwd: consumer,
        env: environment,
        timeout: 30000,
        maxBuffer: 1048576,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, status, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.exitCode, status);
    if (engine) assert.deepEqual(report.engine, engine);
    return report;
  }
  try {
    const publicProbe = join(root, "public-contracts.mjs");
    writeFileSync(
      publicProbe,
      `import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
const require=createRequire(process.argv[2]);
const api=await import(pathToFileURL(require.resolve('@hadden-industries/markdown-quality')));
for(const name of ['runQuality','inspectSelection','processLogicalDocument','executeQualityRequest','validateQualityResult','readExecutionProfile','compareCheckReports','stageCandidateData','qualifyGitMarkdown']) assert.equal(typeof api[name],'function',name);
for(const name of ['processDocument','executeQuality','createResult','compareQualityReports','stageCandidate','qualifyCandidate']) assert.equal(api[name],undefined,name);
const Ajv=require(process.argv[4]);
for(const name of ['configuration-schema','effective-configuration-schema','result-schema','execution-schema','comparison-schema']) {
  const schema=JSON.parse(readFileSync(require.resolve('@hadden-industries/markdown-quality/'+name),'utf8'));
  new Ajv({strict:true}).compile(schema);
}
assert.ok(readFileSync(require.resolve('@hadden-industries/markdown-quality/qualification-observer')).length);
const removed=await api.runQuality({root:process.argv[3],inventory:'git'});
assert.equal(removed.exitCode,2);
assert.equal(removed.errors[0].code,'INVALID_OPTION');
const result=await api.executeQualityRequest({root:process.argv[3],mode:'format',document:{path:'logical.md',requestId:'packed',contentBase64:Buffer.from('Alpha. Beta.\\n').toString('base64')}});
api.validateQualityResult(result,{requestId:'packed',exitCode:0});
assert.equal(Buffer.from(result.document.contentBase64,'base64').toString(),'Alpha.\\nBeta.\\n');
assert.deepEqual(result.writtenPaths,[]);
assert.equal(result.operationStatus,'completed');
assert.equal(result.qualityBasis,'candidate');
const engine = ${JSON.stringify(engine ?? null)};
if (engine) {
  const firstParty = engine.backend === 'first-party';
  assert.equal(result.schemaVersion, firstParty ? 7 : 6);
  const profile = api.readExecutionProfile({root:process.argv[3]});
  assert.equal(profile.schemaVersion, firstParty ? 4 : 3);
  assert.deepEqual(profile.engine, engine);
  assert.deepEqual(result.engine, engine);
  console.log(JSON.stringify(result.engine));
}
`,
    );
    const publicExecution = spawnSync(
      process.execPath,
      [publicProbe, cli, root, schemaComparator],
      { env: environment, timeout: 30000, encoding: "utf8", windowsHide: true },
    );
    assert.equal(
      publicExecution.status,
      0,
      publicExecution.stdout + publicExecution.stderr,
    );
    const observedEngine = engine
      ? JSON.parse(publicExecution.stdout)
      : undefined;
    if (engine) assert.deepEqual(observedEngine, engine);
    // Authored expected bytes are independent of the formatter's returned output.
    const cases = [
      {
        name: "sentences.md",
        source: "# Heading\n\nAlpha. Beta.\n",
        expected: "# Heading\n\nAlpha.\nBeta.\n",
        status: 1,
      },
      {
        name: "breaks.md",
        source: "First line.  \nSecond line.\n",
        expected: "First line.\\\nSecond line.\n",
        status: 1,
      },
      {
        name: "literal.md",
        source: "```bbcode\n[b]Literal.[/b] Next.  \n   \n```\n",
        expected: "```bbcode\n[b]Literal.[/b] Next.  \n   \n```\n",
        status: 0,
      },
      {
        name: "defaults.md",
        source: "Title\r\n=====\r\n\r\n_text_\r\n\r\n7. Seven\r\n7. Eight\r\n",
        expected: "# Title\n\n*text*\n\n7. Seven\n8. Eight\n",
        status: 1,
      },
      {
        name: "yaml.md",
        source:
          "---\r\ntitle: A\r\nscalar: |\r\n  e\u0301  \r\n\r\n  \\r\\n\r\n---\r\n\r\n# A\r\n",
        expected:
          "---\ntitle: A\nscalar: |\n  e\u0301  \n\n  \\r\\n\n---\n\n# A\n",
        status: 1,
      },
    ];
    for (const fixture of cases) {
      const path = join(root, fixture.name);
      writeFileSync(path, fixture.source);
      run("check", fixture.name, fixture.status);
      assert.equal(
        readFileSync(path, "utf8"),
        fixture.source,
        "Check wrote input",
      );
      run("format", fixture.name, 0);
      assert.equal(
        readFileSync(path, "utf8"),
        fixture.expected,
        "Runtime formatting differs from oracle",
      );
      run("check", fixture.name, 0);
      assert.deepEqual(run("format", fixture.name, 0).writtenPaths, []);
      assert.equal(
        readFileSync(path, "utf8"),
        fixture.expected,
        "Formatting failed convergence",
      );
      formatted.push({
        path: fixture.name,
        sha256: createHash("sha256").update(fixture.expected).digest("hex"),
      });
    }
    for (const fixture of [
      {
        name: "missing-local-link",
        source: Buffer.from("See [missing](missing.md).\n"),
        status: 1,
      },
      { name: "invalid-utf8", source: Buffer.from([255]), status: 2 },
      {
        name: "missing-language",
        source: Buffer.from("```\nvalue\n```\n"),
        status: 1,
      },
    ]) {
      const name = fixture.name + ".md";
      const path = join(root, name);
      writeFileSync(path, fixture.source);
      const report = run("check", name, fixture.status);
      assert.equal(
        report.operationStatus,
        fixture.status === 1 ? "completed" : "failed",
      );
      assert.equal(
        report.qualityStatus,
        fixture.status === 1 ? "findings" : "incomplete",
      );
      assert.deepEqual(readFileSync(path), fixture.source);
      const refused = run("format", name, fixture.status);
      assert.deepEqual(refused.writtenPaths, []);
      assert.deepEqual(
        readFileSync(path),
        fixture.source,
        "Invalid input was overwritten",
      );
      failures.push(fixture.name);
    }
    // A multi-document selection exercises cross-document worker coordination.
    const grouped = [
      {
        name: "group-one.md",
        source: "# One\n\nAlpha. Beta.\n",
        expected: "# One\n\nAlpha.\nBeta.\n",
      },
      {
        name: "group-two.md",
        source: "# Two\n\nGamma. Delta.\n",
        expected: "# Two\n\nGamma.\nDelta.\n",
      },
    ];
    const names = grouped.map((fixture) => fixture.name);
    for (const fixture of grouped)
      writeFileSync(join(root, fixture.name), fixture.source);
    run("check", names, 1);
    for (const fixture of grouped)
      assert.equal(
        readFileSync(join(root, fixture.name), "utf8"),
        fixture.source,
      );
    run("format", names, 0);
    for (const fixture of grouped)
      assert.equal(
        readFileSync(join(root, fixture.name), "utf8"),
        fixture.expected,
      );
    run("check", names, 0);
    assert.deepEqual(run("format", names, 0).writtenPaths, []);
    return {
      node: process.version,
      ...(engine ? { engine: observedEngine } : {}),
      formatted,
      failures,
      groupedDocuments: grouped.map((fixture) => ({
        path: fixture.name,
        sha256: createHash("sha256").update(fixture.expected).digest("hex"),
      })),
      publicContracts:
        "Installed supported exports/schema/observer and bounded logical transport qualified",
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
