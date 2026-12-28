// SPDX-License-Identifier: AGPL-3.0-only
import { readEvents } from "./cli-events.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  linkSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import {
  executeQualityRequest,
  processLogicalDocument,
  runQuality,
} from "../src/quality.js";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { consumer } from "./helpers.js";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";

test("escaped entity-like URL text survives real formatting and reaches a fixed point", async (t) => {
  // Prettier 3.10 repairs the former multi-pass &quot; link corruption.
  const input = "[Open](https://example.test/hello?foo&quot\\;bar)\n";
  const expected = "[Open](https://example.test/hello?foo\\&quot;bar)\n";
  const root = consumer(t, { "a.md": input });
  const formatted = await runQuality({ root, mode: "format" });
  assert.equal(formatted.exitCode, 0, JSON.stringify(formatted));
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), expected);
  assert.equal((await runQuality({ root })).exitCode, 0);
  assert.deepEqual(
    (await runQuality({ root, mode: "format" })).writtenPaths,
    [],
  );
});
test("opt-in concurrency preserves real native findings, exact formatted bytes and convergence", async (t) => {
  const files = {
    "a.md": "# Heading\n\nAlpha. Beta.\n",
    "b.md": "> 1. First.\n>    Continuation.\n> 2. Second.\n",
    "c.md": "```diff\n first  \n \n```\n",
    "d.md": "[Local](a.md)\n",
  };
  const serialRoot = consumer(t, files),
    parallelRoot = consumer(t, files);
  const serial = await runQuality({ root: serialRoot });
  const parallel = await runQuality({ root: parallelRoot, concurrency: 2 });
  assert.deepEqual(parallel, serial);
  for (const [file, bytes] of Object.entries(files))
    assert.equal(readFileSync(join(parallelRoot, file), "utf8"), bytes);
  const serialFormat = await runQuality({ root: serialRoot, mode: "format" });
  const parallelFormat = await runQuality({
    root: parallelRoot,
    mode: "format",
    concurrency: 2,
  });
  assert.equal(serialFormat.exitCode, 0, JSON.stringify(serialFormat));
  assert.deepEqual(parallelFormat, serialFormat);
  for (const file of Object.keys(files))
    assert.deepEqual(
      readFileSync(join(parallelRoot, file)),
      readFileSync(join(serialRoot, file)),
    );
  assert.deepEqual(
    (await runQuality({ root: parallelRoot, mode: "format", concurrency: 2 }))
      .writtenPaths,
    [],
  );
});

test("concurrent validation still blocks all writes on a real missing local target", async (t) => {
  const files = {
    "a.md": "Alpha. Beta.\n",
    "b.md": "[Missing](missing.md)\n",
    "c.md": "Gamma.\n",
  };
  const root = consumer(t, files);
  const result = await runQuality({ root, mode: "format", concurrency: 2 });
  assert.equal(result.exitCode, 1, JSON.stringify(result));
  assert.ok(
    result.diagnostics.some((diagnostic) => diagnostic.path === "b.md"),
  );
  assert.deepEqual(result.writtenPaths, []);
  for (const [file, bytes] of Object.entries(files))
    assert.equal(readFileSync(join(root, file), "utf8"), bytes);
});
test("inline-code operators stay unchanged while exterior prose remains editable", async (t) => {
  const input =
    "> While `GameplayActivationState != Active`, every provisional or residual Temperature Limit gameplay patch is behaviorally neutral.\n";
  const multiline =
    "> While `GameplayActivationState !=\nActive`, every provisional or residual Temperature Limit gameplay patch is behaviorally neutral.\n";
  const files = { "a.md": input, "b.md": multiline };
  const root = consumer(t, files);
  for (const mode of ["check", "format", "format", "check"]) {
    const result = await runQuality({ root, mode });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.writtenPaths, []);
    for (const [name, source] of Object.entries(files))
      assert.equal(readFileSync(join(root, name), "utf8"), source);
  }
  const path = join(root, "a.md");
  const exterior = input.trimEnd() + " Next.\n";
  writeFileSync(path, exterior);
  const checked = await runQuality({ root });
  assert.equal(checked.exitCode, 1);
  assert.deepEqual(checked.writtenPaths, []);
  assert.equal(readFileSync(path, "utf8"), exterior);
  const formatted = await runQuality({ root, mode: "format" });
  assert.equal(formatted.exitCode, 0);
  assert.deepEqual(formatted.writtenPaths, ["a.md"]);
  assert.equal(readFileSync(path, "utf8"), input + "> Next.\n");
  assert.equal((await runQuality({ root })).exitCode, 0);
  assert.deepEqual(
    (await runQuality({ root, mode: "format" })).writtenPaths,
    [],
  );
});
test("wrapped paragraphs with inline-code link labels format regardless of destination length", async (t) => {
  const file = "src/App/Assets/README.md";
  const firstLine =
    "The generated PNGs preserve the repository's existing orange/white JPG Spinner";
  for (const [destination, target] of [
    ["../../../assets-source/README.md", "assets-source/README.md"],
    ["Help/README.md", "src/App/Assets/Help/README.md"],
  ]) {
    await t.test(destination, async (t) => {
      const link = "[`assets-source`](" + destination + ")";
      const input = `${firstLine}\nbrand. Generation inputs and exact provenance live in\n${link}, outside the shipping payload.\n`;
      const expected = `${firstLine} brand.\nGeneration inputs and exact provenance live in ${link}, outside the shipping payload.\n`;
      const root = consumer(t, { [file]: input, [target]: "# Source\n" });
      rmSync(join(root, ".markdown-quality.json"));
      const options = { root, files: [file] };
      const preview = await runQuality({
        ...options,
        mode: "format",
        dryRun: true,
      });
      assert.equal(preview.exitCode, 0, JSON.stringify(preview));
      assert.deepEqual(preview.writtenPaths, []);
      assert.equal(readFileSync(join(root, file), "utf8"), input);

      const formatted = await runQuality({ ...options, mode: "format" });
      assert.equal(formatted.exitCode, 0, JSON.stringify(formatted));
      assert.deepEqual(formatted.writtenPaths, [file]);
      assert.equal(readFileSync(join(root, file), "utf8"), expected);

      const checked = await runQuality(options);
      assert.equal(checked.exitCode, 0, JSON.stringify(checked));
      const second = await runQuality({ ...options, mode: "format" });
      assert.equal(second.exitCode, 0, JSON.stringify(second));
      assert.deepEqual(second.writtenPaths, []);
    });
  }
});
test("valid fenced examples retain whitespace-only lines and trailing literal spaces through real checks and formatting", async (t) => {
  for (const text of [
    "```diff\n first\n \n second  \n```\n",
    "```python\ndef sample():\n    pass\n    \n    return 1  \n```\n",
    "```diff\r\n first\r\n \r\n second  \r\n```\r\n",
    "> ```diff\n>  first\n>  \n>  second  \n> ```\n",
  ]) {
    const root = consumer(t, { "a.md": text });
    const checked = await runQuality({ root });
    assert.equal(
      checked.exitCode,
      text.includes("\r") ? 1 : 0,
      JSON.stringify(checked),
    );
    assert.equal(readFileSync(join(root, "a.md"), "utf8"), text);
    const formatted = await runQuality({ root, mode: "format" });
    assert.equal(formatted.exitCode, 0, JSON.stringify(formatted));
    assert.equal(
      readFileSync(join(root, "a.md"), "utf8"),
      text.replaceAll("\r\n", "\n"),
    );
    assert.deepEqual(
      (await runQuality({ root, mode: "format" })).writtenPaths,
      [],
    );
  }
});
test("real native chain checks read-only, formats independently chosen bytes and converges", async (t) => {
  const root = consumer(t, { "a.md": "# Heading\n\nAlpha. Beta.\n" });
  const result = await runQuality({ root });
  assert.equal(result.exitCode, 1, JSON.stringify(result));
  assert.equal(
    readFileSync(join(root, "a.md"), "utf8"),
    "# Heading\n\nAlpha. Beta.\n",
  );
  const formatted = await runQuality({ root, mode: "format" });
  assert.equal(formatted.exitCode, 0, JSON.stringify(formatted));
  assert.equal(
    readFileSync(join(root, "a.md"), "utf8"),
    "# Heading\n\nAlpha.\nBeta.\n",
  );
  const second = await runQuality({ root, mode: "format" });
  assert.equal(second.exitCode, 0);
  assert.deepEqual(second.writtenPaths, []);
  assert.equal((await runQuality({ root })).exitCode, 0);
});
test("selection uses root-policy exclusions while preserving Unicode and literal brackets", async (t) => {
  const root = consumer(
    t,
    {
      "a.md": "Alpha.\n",
      "ignored/no.md": "Alpha.\n",
      "ignored/yes.md": "Alpha.\n",
      "résumé [1].md": "Alpha.\n",
      "retained/a.md": "Alpha.\n",
      ".gitignore": "ignored/*.md\n!ignored/yes.md\n",
    },
    { exclude: ["retained/**", "ignored/no.md"] },
  );
  const result = await runQuality({ root, mode: "inspect" });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.deepEqual(result.selection.files, [
    "a.md",
    "ignored/yes.md",
    "résumé [1].md",
  ]);
  const literal = await runQuality({
    root,
    mode: "inspect",
    files: ["résumé [1].md"],
  });
  assert.deepEqual(literal.selection.files, ["résumé [1].md"]);
});
test("structure, fragments, labels, tables and local links use maintained analysis", async (t) => {
  const root = consumer(t, {
    "a.md":
      "# Heading\n\n### Jump\n\n[Missing](absent.md)\n\n[Bad](#absent)\n\n[Label][undefined]\n\n| A | B |\n| - | - |\n| 1 | 2 | 3 |\n",
  });
  // Drifting check inputs defer lint; format validates the canonical table.
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 1, JSON.stringify(result));
  for (const rule of [
    "markdown/heading-increment",
    // The package fragment rule owns same-document fragments by default.
    "quality/unresolved-local-fragment",
    "markdown/no-missing-label-refs",
    "markdown/table-column-count",
    "local-target",
  ])
    assert.ok(
      result.diagnostics.some((d) => d.rule === rule),
      rule + JSON.stringify(result),
    );
});
test("candidate validation blocks all writes when any local target is missing", async (t) => {
  const root = consumer(t, {
    "a.md": "Alpha. Beta.\n",
    "b.md": "[Missing](absent.md)\n",
  });
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.writtenPaths, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Alpha. Beta.\n");
});
test("links classify encoded filenames and schemes without fetching", async (t) => {
  const root = consumer(t, {
    "a.md":
      "[File](résumé%20%5B1%5D.txt)\n\n![Diagram of the layout](image.png)\n\n[Remote](https://example.invalid)\n\n[Email](mailto:author@example.invalid)\n",
    "résumé [1].txt": "literal",
    "image.png": "image",
  });
  const result = await runQuality({ root });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  writeFileSync(join(root, "a.md"), "[Escape](../outside.txt)\n");
  const bad = await runQuality({ root });
  assert.ok(bad.diagnostics.some((d) => d.rule === "local-target"));
});
test("hard links reject formatting; linked parents cannot become explicit input", async (t) => {
  const root = consumer(t, { "a.md": "Alpha. Beta.\n" });
  linkSync(join(root, "a.md"), join(root, "copy.md"));
  const result = await runQuality({ root, mode: "format", files: ["a.md"] });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "HARD_LINK");
  symlinkSync(root, join(root, "linked"), "junction");
  const link = await runQuality({ root, files: ["linked/a.md"] });
  assert.equal(link.exitCode, 2);
  assert.equal(link.errors[0].code, "UNSAFE_PATH");
});

test("ordinary hard-linked reads retain their default and admit a trusted single-link policy", async (t) => {
  const root = consumer(t, {
    "a.md": "# Guide\n\n[Usage](usage.md#usage).\n",
    "usage.md": "# Usage\n",
  });
  linkSync(join(root, "usage.md"), join(root, "usage-copy.md"));
  const request = { root, files: ["a.md"] };
  const current = await runQuality(request);
  const permissive = await runQuality({
    ...request,
    allowHardLinkedDocumentReads: true,
  });
  assert.equal(current.exitCode, 0, JSON.stringify(current.errors));
  assert.deepEqual(permissive.diagnostics, current.diagnostics);
  assert.deepEqual(permissive.selection.readDependencies, ["usage.md"]);
  const strict = await executeQualityRequest(request, {
    allowHardLinkedDocumentReads: false,
  });
  assert.equal(strict.exitCode, 2);
  assert.equal(strict.errors[0].code, "HARD_LINK");
  const strictMember = await runQuality({
    root,
    files: ["usage.md"],
    allowHardLinkedDocumentReads: false,
  });
  assert.equal(strictMember.errors[0].code, "HARD_LINK");
  const logical = await processLogicalDocument({
    root,
    mode: "check",
    path: "virtual.md",
    content: Buffer.from("# Guide\n\n[Usage](usage.md#usage).\n"),
    allowHardLinkedDocumentReads: false,
  });
  assert.equal(logical.errors[0].code, "HARD_LINK");
  await assert.rejects(
    () =>
      executeQualityRequest(
        {
          ...request,
          allowHardLinkedDocumentReads: true,
        },
        { allowHardLinkedDocumentReads: false },
      ),
    { code: "INVALID_EXECUTION" },
  );
  assert.equal(readFileSync(join(root, "usage-copy.md"), "utf8"), "# Usage\n");
});

test("the CLI admits one explicit hard-link policy on checks", (t) => {
  const root = consumer(t, { "a.md": "# Guide\n" });
  linkSync(join(root, "a.md"), join(root, "copy.md"));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const allow = "--allow-hard-linked-document-reads";
  const reject = "--reject-hard-linked-document-reads";
  for (const [flags, status, code] of [
    [[], 0],
    [[allow], 0],
    [[reject], 2, "HARD_LINK"],
    [[allow, reject], 2, "CLI_INPUT"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [cli, "check", "--root", root, "--ndjson", ...flags, "--", "a.md"],
      { encoding: "buffer", timeout: 20000, windowsHide: true },
    );
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.equal(readEvents(result).at(-1).code, code ?? null);
  }
});
test("literal code, explicit hard breaks, HTML, tasks and nested quotes remain exact", async (t) => {
  const text =
    '# Heading\n\n```js\nconst text = "Alpha. Beta.";\n```\n\n`Alpha. Beta.`\n\nAlpha.\\\nBeta.\n\n<div>Alpha. Beta.</div>\n\n- [x] Task.\n\n> Quote.\n>\n> > Nested.\n';
  const root = consumer(t, { "a.md": text });
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), text);
});
test("consumer JS and native configs cannot execute or change policy", async (t) => {
  const root = consumer(t, {
    "a.md": "Alpha. Beta.\n",
    "prettier.config.js": 'throw new Error("consumer JS executed")',
    "eslint.config.js": 'throw new Error("consumer JS executed")',
    ".snapperrc.toml": "clause_breaks = true\nmax_width = 8\n",
  });
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Alpha.\nBeta.\n");
});
test("single-star selection stays at root while globstar includes only the configured subtree", async (t) => {
  const root = consumer(
    t,
    {
      "a.md": "Alpha.\n",
      "docs/deep/a.md": "Alpha.\n",
      "retained/a.md": "Alpha. Beta.\n",
    },
    { include: ["*.md", "docs/**/*.md"] },
  );
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.deepEqual(result.selection.files, ["a.md", "docs/deep/a.md"]);
  assert.equal(
    readFileSync(join(root, "retained/a.md"), "utf8"),
    "Alpha. Beta.\n",
  );
});
test("check detects BOM removal and agrees with subsequent formatting bytes", async (t) => {
  const bytes = Buffer.from("\uFEFFAlpha.\n");
  const root = consumer(t, { "a.md": bytes });
  const check = await runQuality({ root });
  assert.equal(check.exitCode, 1, JSON.stringify(check));
  assert.deepEqual(readFileSync(join(root, "a.md")), bytes);
  const formatted = await runQuality({ root, mode: "format" });
  assert.equal(formatted.exitCode, 0, JSON.stringify(formatted));
  assert.deepEqual(formatted.writtenPaths, ["a.md"]);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "Alpha.\n");
  assert.equal((await runQuality({ root })).exitCode, 0);
});
test("severity-only overrides preserve the preset's allowed alert labels", async (t) => {
  const root = consumer(
    t,
    { "a.md": "> [!NOTE]\n> Alpha.\n" },
    { lint: { "markdown/no-missing-label-refs": "warn" } },
  );
  const result = await runQuality({ root });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
});
test("excessive local-link diagnostics fail within the output budget without writes", async (t) => {
  const text =
    Array.from(
      { length: limits.maxDocumentDiagnostics + 1 },
      () => "[x](missing)",
    ).join("\n\n") + "\n";
  const root = consumer(t, { "a.md": text });
  const result = await runQuality({ root, mode: "format" });
  assert.equal(result.exitCode, 2, JSON.stringify(result).slice(0, 500));
  assert.equal(result.errors[0].code, "DIAGNOSTIC_LIMIT");
  assert.deepEqual(result.writtenPaths, []);
  assert.ok(
    Buffer.byteLength(JSON.stringify(result)) < limits.maxDiagnosticJsonBytes,
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), text);
});
test("individually bounded documents cannot overflow the aggregate finding budget", async (t) => {
  const text =
    Array.from(
      { length: limits.maxDocumentDiagnostics },
      () => "[x](missing)",
    ).join("\n\n") + "\n";
  const files = Object.fromEntries(
    Array.from({ length: 11 }, (_, index) => [`${index}.md`, text]),
  );
  const root = consumer(t, files);
  const result = await runQuality({ root });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "DIAGNOSTIC_LIMIT");
  assert.equal(result.diagnostics.length, limits.maxTotalDiagnostics);
  assert.ok(
    Buffer.byteLength(JSON.stringify(result)) < limits.maxDiagnosticJsonBytes,
  );
});
test("layout findings count toward the complete document diagnostic budget", async (t) => {
  const text = Array.from(
    { length: limits.maxDocumentDiagnostics },
    () => "[x](missing)",
  ).join("\n\n");
  const root = consumer(t, { "a.md": text });
  const result = await runQuality({ root });
  assert.equal(result.exitCode, 2);
  assert.equal(result.errors[0].code, "DIAGNOSTIC_LIMIT");
  assert.deepEqual(result.diagnostics, []);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), text);
});
