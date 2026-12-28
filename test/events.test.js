// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import Ajv from "ajv";
import { consumer } from "./helpers.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureGit } from "./fixture-git.js";
import {
  validateMarkdownEvent,
  validateMarkdownStream,
} from "@hadden-industries/markdown-quality/events";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const sha = (value) => createHash("sha256").update(value).digest("hex");
function run(root, args, input) {
  const child = spawnSync(
    process.execPath,
    [cli, "--ndjson", "--request-id", "proof", ...args],
    { cwd: root, input, windowsHide: true, timeout: 30000 },
  );
  assert.ifError(child.error);
  return child;
}
const encode = (events) =>
  Buffer.from(events.map((e) => JSON.stringify(e) + "\n").join(""));
test("the named check recipient binds observed source, dependency, request, EOF and producer exit", async (t) => {
  const original = "[Other](b.md#other)\n",
    target = "# Other\n";
  const root = consumer(t, { "a.md": original, "b.md": target });
  const { stdout, status, stderr } = run(root, ["check", "a.md"]);
  assert.equal(status, 0, stderr.toString() + stdout);
  const { default: schema } = await import(
    "@hadden-industries/markdown-quality/event-schema",
    { with: { type: "json" } }
  );
  const valid = new Ajv({ strict: true }).compile(schema);
  const options = {
    status,
    complete: true,
    requestId: "proof",
    operation: "check",
    files: ["a.md"],
  };
  const events = validateMarkdownStream(stdout, options);
  assert.deepEqual(
    events.map((e) => e.type),
    ["selection", "source", "dependency", "selection-terminal"],
  );
  assert.equal(events[0].operationScope.kind, "selected-files");
  assert.equal(events[0].completeRepositoryCheck, false);
  assert.equal(events[1].sha256, sha(original));
  assert.equal(events[1].byteLength, String(Buffer.byteLength(original)));
  assert.equal(events[2].sha256, sha(target));
  assert.equal(events[2].path, "b.md");
  assert.equal(
    events[3].checkedPhysicalSha256,
    sha(["a.md", sha(original), Buffer.byteLength(original), ""].join("\0")),
  );
  assert.equal(events[3].findingCount, "0");
  assert.equal(events[3].contractSatisfied, true);
  for (const e of events) {
    assert.ok(valid(e), JSON.stringify(valid.errors));
    assert.throws(() => validateMarkdownEvent({ ...e, unexpected: true }));
  }
  for (const mutate of [
    (e) => e.pop(),
    (e) => e.push(e.at(-1)),
    (e) => e.splice(1, 0, e.at(-1)),
    (e) => (e[1].sha256 = sha("wrong")),
    (e) => (e[2].sha256 = sha("wrong")),
    (e) => (e[1].requestId = "wrong"),
    (e) => (e[3].findingCount = "2"),
    (e) => (e[3].contractSatisfied = false),
    (e) => (e[3].checkedPhysicalSha256 = sha("wrong")),
    (e) => (e[1].path = "other.md"),
    (e) => e.splice(2, 1),
    (e) => e.reverse(),
  ]) {
    const changed = structuredClone(events);
    mutate(changed);
    for (const e of changed) assert.ok(valid(e));
    assert.throws(() => validateMarkdownStream(encode(changed), options));
  }
  for (const swap of [
    { complete: false },
    { status: 1 },
    { status: null },
    { files: ["b.md"] },
    { requestId: "wrong" },
    { operation: "format" },
  ])
    assert.throws(() =>
      validateMarkdownStream(stdout, { ...options, ...swap }),
    );
  for (const bytes of [
    stdout.subarray(0, -1),
    Buffer.concat([stdout, Buffer.from("\n")]),
    Buffer.concat([Buffer.of(255), stdout]),
  ])
    assert.throws(() => validateMarkdownStream(bytes, options));
});

function receive(root, args, expected, input) {
  const { status, stdout, stderr } = run(root, args, input);
  assert.equal(status, expected, stderr.toString() + stdout);
  assert.equal(stderr.length, 0, stderr.toString());
  assert.ok(!stdout.includes(JSON.stringify(root).slice(1, -1)));
  return validateMarkdownStream(stdout, {
    status,
    complete: true,
    requestId: "proof",
    operation: args[0],
  });
}
test("a write commits ordered originals, candidates, and only confirmed effects", (t) => {
  const paths = ["docs/guide.md", "docs2.md", "\ue000.md", "\u{10000}.md"];
  const root = consumer(
    t,
    Object.fromEntries(paths.map((path) => [path, "_test_\n"])),
  );
  const records = receive(
    root,
    ["format", "--write", ...paths.toReversed()],
    0,
  );
  const originals = records.filter((e) => e.type === "source");
  const effects = records.filter((e) => e.type === "written");
  assert.deepEqual(
    originals.map((e) => e.path),
    paths,
  );
  assert.deepEqual(
    effects.map((e) => e.path),
    paths,
  );
  for (const e of effects) {
    assert.equal(e.sha256, sha("*test*\n"));
    assert.equal(e.byteLength, "7");
    assert.equal(readFileSync(join(root, e.path), "utf8"), "*test*\n");
  }
  const last = records.at(-1);
  assert.equal(last.type, "write-terminal");
  assert.equal(
    last.selectedPhysicalSha256,
    sha(
      paths.map((path) => [path, sha("_test_\n"), "7", ""].join("\0")).join(""),
    ),
  );
  assert.equal(last.writtenPathCount, "4");
  for (const mutate of [
    (r) => r.splice(-2, 1),
    (r) => (r.at(-2).path = "invented.md"),
    (r) => (r.at(-2).sha256 = sha("forged")),
    (r) => (r.at(-1).selectedPhysicalSha256 = sha("wrong")),
    (r) => (r.at(-1).writtenPathCount = "0"),
  ]) {
    const changed = structuredClone(records);
    mutate(changed);
    assert.throws(() =>
      validateMarkdownStream(encode(changed), { status: 0, complete: true }),
    );
  }
});
test("NFC preview records original byte spans, replacement hashes, and residual layout without writing", (t) => {
  const original = "_Cafe\u0301_\n";
  const root = consumer(t, { "a.md": original });
  const records = receive(root, ["normalize", "--dry-run", "a.md"], 0);
  const change = records.find((e) => e.type === "normalization-preview-change");
  assert.equal(change.sourceSha256, sha(original));
  assert.equal(
    change.beforeSha256,
    sha(
      Buffer.from(original).subarray(
        Number(change.sourceByteStart),
        Number(change.sourceByteEndExclusive),
      ),
    ),
  );
  assert.equal(
    change.afterSha256,
    sha(
      Buffer.from(original)
        .subarray(
          Number(change.sourceByteStart),
          Number(change.sourceByteEndExclusive),
        )
        .toString()
        .normalize("NFC"),
    ),
  );
  assert.equal(
    records.find((e) => e.type === "candidate").candidateSha256,
    sha(original.normalize("NFC")),
  );
  assert.ok(
    records.some((e) => e.type === "diagnostic" && e.rule === "layout"),
  );
  assert.equal(records.at(-1).type, "normalization-preview-terminal");
  assert.equal(records.at(-1).writtenPathCount, "0");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  change.afterSha256 = sha("invented");
  assert.throws(() =>
    validateMarkdownStream(encode(records), { status: 0, complete: true }),
  );
});
test("repository preflight binds peers separately and refuses an untouched failing document", (t) => {
  const root = consumer(t, { "a.md": "_text_\n", "b.md": "_peer_\n" });
  fixtureGit(root, "init", "-q");
  const records = receive(
    root,
    ["format", "--write", "--preflight=repository", "a.md"],
    1,
  );
  const last = records.at(-1);
  assert.equal(last.type, "write-failure");
  assert.equal(last.code, "REPAIR_REFUSED");
  assert.equal(last.writtenPathCount, "0");
  assert.equal(last.skippedPathCount, "1");
  assert.equal(last.selectedPathCount, "1");
  assert.equal(last.assessedPathCount, "2");
  const expected = { status: 1, complete: true, files: ["a.md"] };
  validateMarkdownStream(encode(records), expected);
  assert.throws(() =>
    validateMarkdownStream(encode(records), { ...expected, files: ["b.md"] }),
  );
  assert.notEqual(last.checkedPhysicalSha256, last.selectedPhysicalSha256);
  assert.equal(
    records.find((e) => e.path === "b.md" && e.type === "source").peerReason,
    "preflight",
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_text_\n");
  assert.equal(
    receive(root, ["check", "--all"], 1).at(-1).type,
    "execution-terminal",
  );
});
test("raw, virtual and inspection outcomes do not claim repository acceptance", async (t) => {
  const root = consumer(t, { "a.md": "Plain.\n" });
  const { default: schema } = await import(
    "@hadden-industries/markdown-quality/raw-contract-schema",
    { with: { type: "json" } }
  );
  const valid = new Ajv({ strict: true }).compile(schema);
  assert.ok(valid({ path: "a.md", format: "gfm" }));
  for (const bad of [
    { path: "../a.md" },
    { content: "x" },
    { format: "mdx" },
    { path: "dir//file" },
  ])
    assert.ok(!valid(bad));
  for (const [args, type] of [
    [["check", "--stdin"], "terminal"],
    [
      [
        "check",
        "--stdin",
        "--raw",
        "--contract",
        '{"path":"a.md","format":"gfm"}',
      ],
      "terminal",
    ],
    [["check", "--stdin", "--stdin-filepath", "a.md"], "selection-terminal"],
    [["inspect", "a.md"], "inspection-terminal"],
    [["inspect-profile"], "inspection-terminal"],
  ]) {
    const records = receive(root, args, 0, "Other.\n");
    assert.equal(records.at(-1).type, type);
    assert.equal(records.at(-1).completeRepositoryCheck, false);
    if (type === "inspection-terminal")
      assert.equal(records.at(-1).qualityPassed, null);
    else
      assert.equal(
        records.find((e) => e.type === "source").sha256,
        sha("Other.\n"),
      );
  }
});
test("admission preserves a single request identity and never treats failed assessment as a quality verdict", (t) => {
  const root = consumer(t, { "a.md": Buffer.of(255) });
  for (const args of [
    ["check", "--quiet"],
    ["check", "--diagnostic-display-level", "info"],
    ["check", "--unknown"],
    ["check", "--json"],
    ["check", "--max-source-bytes", "secret"],
  ]) {
    const records = receive(root, args, 2);
    assert.equal(records.length, 1);
    assert.equal(records[0].code, "CLI_INPUT");
    assert.ok(!JSON.stringify(records).includes("secret"));
  }
  const duplicate = run(root, ["check", "--request-id", "again"]);
  const [failure] = validateMarkdownStream(duplicate.stdout, {
    status: duplicate.status,
    complete: true,
  });
  assert.ok(!["proof", "again"].includes(failure.requestId));
  const records = receive(root, ["format", "--write", "a.md"], 2);
  assert.equal(records.at(-1).type, "write-failure");
  assert.equal(records.at(-1).code, "INVALID_UTF8");
  assert.equal(records.at(-1).writtenPathCount, "0");
  assert.equal(records.at(-1).contractSatisfied, null);
  assert.equal(
    records.find((e) => e.type === "source").sha256,
    sha(Buffer.of(255)),
  );
});

test("configuration failure keeps admitted scope without inventing a policy identity", (t) => {
  const root = consumer(t, { "a.md": "# A\n" }, { bogus: true });
  const [failure] = receive(root, ["check", "--strict", "a.md"], 2);
  assert.equal(failure.type, "failure");
  assert.equal(failure.code, "INVALID_CONFIG");
  assert.equal(failure.strict, true);
  assert.equal(failure.operationScope.kind, "selected-files");
  assert.equal(failure.selectedPathCount, null);
});
test("the private CLI reader refuses missing or contradictory observations", async (t) => {
  const { analyzeOperation } = await import("../src/operation.js");
  const { bindCliScope, cliOutcome } = await import("../src/cli-scope.js");
  const { validateCliOutcome } = await import("../src/result-validation.js");
  const { loadConfiguration } = await import("../src/configuration.js");
  const root = consumer(t, {
    "a.md": "[Other](b.md#other)\n",
    "b.md": "# Other\n",
  });
  const request = { root, files: ["a.md"], mode: "format", dryRun: true };
  const policy = loadConfiguration(request).observations.filter(
    (item) => item.role === "configuration",
  );
  const internal = {
    cliScope: bindCliScope(root, "format", request.files),
    peers: [],
    policyObservations: policy,
  };
  const frame = cliOutcome(
    await analyzeOperation(request, null, internal),
    internal,
  );
  assert.equal(frame.result.exitCode, 0);
  assert.deepEqual(
    frame.inputs.map((i) => i.path),
    ["a.md", "b.md"],
  );
  validateCliOutcome(frame, request, 0, policy);
  for (const mutate of [
    (f) => (f.selectionComplete = false),
    (f) => f.inputs.pop(),
    (f) => f.inputs.shift(),
    (f) => (f.inputs[0].sha256 = sha("wrong")),
    (f) => (f.inputs[1].byteLength = -1),
    (f) => (f.inputs[1].path = "a.md"),
    (f) => (f.inputs[0].absolutePath = root),
  ]) {
    const forged = structuredClone(frame);
    mutate(forged);
    assert.throws(() => validateCliOutcome(forged, request, 0, policy), {
      code: "INVALID_RESULT",
    });
  }
});

test("request identity capacity counts Unicode scalars, respects overrides and never echoes a rejected ID", (t) => {
  const cwd = consumer(t, { "a.md": "Plain.\n" });
  function invoke(id, flags, status, ambient) {
    const child = spawnSync(
      process.execPath,
      [cli, "check", "--ndjson", "--request-id", id, ...flags, "a.md"],
      {
        cwd,
        env: {
          ...process.env,
          ...(ambient
            ? { MARKDOWN_QUALITY_CAPACITY_LIMITS: JSON.stringify(ambient) }
            : {}),
        },
        timeout: 30000,
        windowsHide: true,
      },
    );
    assert.equal(child.status, status, child.stderr.toString() + child.stdout);
    const [first] = validateMarkdownStream(child.stdout, {
      status,
      complete: true,
    });
    if (!status) assert.equal(first.requestId, id);
    else assert.ok(!child.stdout.includes(id));
    return first.limits?.find((e) => e.name === "maxRequestIdCodePoints");
  }
  const id = "\u{1f642}".repeat(1024);
  assert.equal(invoke(id, [], 0).value, "1024");
  invoke(id + "a", [], 2);
  invoke(id + "a", ["--unknown"], 2);
  invoke(id + "a", ["--no-capacity-limits"], 0);
  invoke(id + "a", ["--max-request-id-code-points", "null"], 0);
  invoke(
    "long",
    ["--no-capacity-limits", "--max-request-id-code-points", "3"],
    2,
  );
  assert.equal(
    invoke("abc", [], 0, { maxRequestIdCodePoints: 3 }).origin,
    "environment",
  );
  invoke("long", ["--max-request-id-code-points", "4"], 0, {
    maxRequestIdCodePoints: 3,
  });
});
test("physical file expectations reject virtual and contradictory failed observations", (t) => {
  const root = consumer(t, { "a.md": "Fine.\n", "b.md": Buffer.of(255) });
  fixtureGit(root, "init", "-q");
  for (const [args, input, expected] of [
    [["check", "--stdin", "--stdin-filepath", "a.md"], "Fine.\n", 0],
    [["check", "b.md"], undefined, 2],
    [["check", "--all"], undefined, 2],
  ]) {
    const { stdout, status } = run(root, args, input);
    assert.equal(status, expected);
    const options = { status, complete: true };
    const stream = validateMarkdownStream(stdout, options);
    const paths = stream.filter((e) => e.type === "source").map((e) => e.path);
    assert.ok(paths.length);
    if (args[1] === "b.md")
      validateMarkdownStream(stdout, { ...options, files: ["b.md"] });
    assert.throws(
      () =>
        validateMarkdownStream(stdout, {
          ...options,
          files: args[1] === "--all" ? paths : ["a.md"],
        }),
      { code: "INVALID_EVENT" },
    );
  }
});
test("failed discovery reports an unknown population", (t) => {
  const root = consumer(t, { "a.md": "Hi.\n", "b.md": "Hi.\n" });
  fixtureGit(root, "init", "-q");
  const stream = receive(
    root,
    ["check", "--all", "--max-enumerated-entries", "1"],
    2,
  );
  assert.equal(stream.at(-1).code, "SELECTION_LIMIT");
  assert.equal(stream.at(-1).selectedPathCount, null);
  assert.equal(stream.length, 1);
});
test("profile inspection uses canonical runtime members", async (t) => {
  const root = consumer(t, {
    ".node-version": process.versions.node,
    "sub/py": "3.15",
    "p.json": JSON.stringify({
      schemaVersion: 4,
      runtimes: {
        node: { file: "./.node-version" },
        python: { file: join("sub", "py") },
      },
    }),
  });
  const { readExecutionProfile } = await import("../src/execution-profile.js");
  assert.equal(
    readExecutionProfile({ root, profile: "p.json" }).declarations.node.file,
    "./.node-version",
  );
  const stream = receive(
    root,
    ["inspect-profile", "--execution-profile", "p.json"],
    0,
  );
  assert.deepEqual(
    stream[1].runtimes.map((r) => r.file),
    [".node-version", "sub/py"],
  );
});
for (const original of ["\uFEFFFine.\n", "\uFEFFCafe\u0301.\n"])
  test(
    "normalize preserves a BOM across preview and write for " +
      JSON.stringify(original),
    (t) => {
      const root = consumer(t, { "a.md": original });
      const expected = original.normalize("NFC");
      for (const mode of ["--dry-run", "--write"]) {
        const stream = receive(root, ["normalize", mode, "a.md"], 0);
        const candidate = stream.find((e) => e.type === "candidate");
        assert.equal(candidate.sourceSha256, sha(original));
        assert.equal(candidate.candidateSha256, sha(expected));
        assert.equal(candidate.changed, original !== expected);
        const changes = stream.filter(
          (e) => e.type === "normalization-preview-change",
        );
        assert.equal(changes.length, Number(original !== expected));
        for (const change of changes) {
          assert.ok(Number(change.sourceByteStart) >= 3);
          assert.equal(
            change.beforeSha256,
            sha(
              Buffer.from(original).subarray(
                Number(change.sourceByteStart),
                Number(change.sourceByteEndExclusive),
              ),
            ),
          );
        }
        assert.equal(
          stream.at(-1).writtenPathCount,
          String(Number(mode === "--write" && original !== expected)),
        );
        assert.equal(
          readFileSync(join(root, "a.md"), "utf8"),
          mode === "--write" ? expected : original,
        );
      }
    },
  );
