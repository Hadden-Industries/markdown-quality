// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import Ajv from "ajv";
import { consumer } from "./helpers.js";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { fixtureGit } from "./fixture-git.js";
import { eventState } from "../src/event-state.js";
import { executionFrame } from "../src/execution-frame.js";
import { rejectEvidence, renewedEvidence } from "./event-evidence.js";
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
  assert.throws(
    () =>
      validateMarkdownStream(encode([events[1]]), {
        complete: true,
        status: 2,
      }),
    { code: "INVALID_EVENT" },
  );
  assert.equal(events[0].operationScope.kind, "selected-files");
  rejectEvidence(events, 0, ([open]) => {
    open.stdinRequestBytes = "335";
  });
  assert.equal(events[0].completeRepositoryCheck, false);
  assert.equal(events[1].sha256, sha(original));
  assert.equal(events[1].byteLength, String(Buffer.byteLength(original)));
  assert.equal(events[2].sha256, sha(target));
  assert.equal(events[2].path, "b.md");
  for (const path of ["b.mdx", "b.MDX", "b.MdX"]) {
    rejectEvidence(events, 0, (stream) => {
      stream[2].path = path;
    });
  }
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
  // Both supplementary characters sort before U+E000 in UTF-16 but after it in UTF-8.
  const paths = [
    "docs/guide.md",
    "docs2.md",
    "\ue000.md",
    "\u{10000}.md",
    "\u{1f642}.md",
  ];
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
  assert.equal(last.writtenPathCount, "5");
  rejectEvidence(records, 0, (stream) => {
    stream[0].limits.find((item) => item.name === "maximumWritePaths").value =
      "4";
  });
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
  fixtureGit(root, "add", "--", "b.md");
  const records = receive(
    root,
    ["format", "--write", "--preflight=repository", "a.md"],
    1,
  );
  const last = records.at(-1);
  assert.equal(last.type, "write-failure");
  assert.equal(last.code, "REPAIR_REFUSED");
  assert.equal(last.writtenPathCount, "0");
  assert.ok(
    records.some((e) => e.type === "reconciliation" && e.path === "b.md"),
  );
  rejectEvidence(records, 1, (stream) => {
    stream.find((e) => e.type === "source" && e.path === "b.md").peerReason =
      "git-ignored";
  });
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
test("ordinary dependencies allow opted-in filenames and MDX directory names", (t) => {
  const root = consumer(
    t,
    {
      "a.md": "[Text](b.txt#other)\n\n[Other](folder.mdx/b.md#other)\n",
      "b.txt": "# Other\n",
      "folder.mdx/b.md": "# Other\n",
    },
    { include: ["**/*.md", "**/*.txt"] },
  );
  const records = receive(root, ["check", "a.md"], 0);
  assert.deepEqual(
    records.filter((e) => e.type === "dependency").map((e) => e.path),
    ["b.txt", "folder.mdx/b.md"],
  );
});
for (const stdin of [false, true]) {
  for (const type of ["source", "dependency"]) {
    test(`operational boundaries constrain ${stdin ? "policy stdin" : "physical"} ${type} events`, (t) => {
      // Equal lengths preserve the observed stdin frame size.
      const ordinary = "project_docs/b.md",
        boundary = "node_modules/b.md",
        target = "# Title\n",
        link = "[Title](project_docs/b.md#title)\n";
      const root = consumer(t, { [ordinary]: target, "a.md": link });
      const records = receive(
        root,
        [
          "check",
          ...(stdin ? ["--stdin", "--stdin-filepath"] : []),
          type === "source" ? ordinary : "a.md",
        ],
        0,
        stdin ? (type === "source" ? target : link) : undefined,
      );
      rejectEvidence(records, 0, (stream) => {
        const event = stream.find((e) => e.type === type);
        assert.equal(event.path, ordinary);
        event.path = boundary;
        if (!stdin && type === "source")
          stream.at(-1).checkedPhysicalSha256 = sha(
            [boundary, event.sha256, event.byteLength, ""].join("\0"),
          );
      });
    });
  }
}
test("operational paths remain valid raw identities and tracked omissions", (t) => {
  const path = "node_modules/b.md",
    input = "# Title\n";
  const root = consumer(t, { [path]: input, "a.md": input });
  const raw = receive(
    root,
    ["check", "--stdin", "--raw", "--stdin-filepath", path],
    0,
    input,
  );
  assert.equal(raw.find((e) => e.type === "source").path, path);
  fixtureGit(root, "init", "-q");
  fixtureGit(root, "add", "--force", "--", path);
  const records = receive(root, ["check", "--all"], 0);
  assert.equal(
    records.find((e) => e.type === "omission" && e.path === path).reason,
    "operational-boundary",
  );
  const windows = validateMarkdownStream(
    renewedEvidence(records, (stream) => {
      for (const event of stream) {
        if (event.path !== path) continue;
        event.path = "docs/venv./b.md";
        event.matchedPath = "docs/venv./";
      }
    }),
    { status: 0, complete: true },
  );
  for (const patch of [
    { matchedPath: "docs/" },
    { matchedPath: null },
    { pattern: "docs/**" },
  ])
    rejectEvidence(windows, 0, (stream) => {
      for (const event of stream)
        if (event.path === "docs/venv./b.md") Object.assign(event, patch);
    });
});
test("ordinary source events preserve the admitted document dialect", (t) => {
  const input = "Plain.\n";
  const root = consumer(t, { "a.txt": input, "a.mdx": input });
  for (const args of [
    ["check", "--stdin", "--raw", "--stdin-filepath"],
    ["check", "--stdin", "--stdin-filepath"],
    ["check"],
  ]) {
    const stdin = args.includes("--stdin");
    const records = receive(
      root,
      [...args, "a.txt"],
      0,
      stdin ? input : undefined,
    );
    for (const path of ["a.mdx", "a.MDX", "a.MdX"]) {
      rejectEvidence(records, 0, (stream) => {
        const source = stream.find((e) => e.type === "source");
        source.path = path;
        if (!stdin)
          stream.at(-1).checkedPhysicalSha256 = sha(
            [path, source.sha256, source.byteLength, ""].join("\0"),
          );
      });
    }
    const failure = receive(
      root,
      [...args, "a.mdx"],
      2,
      stdin ? input : undefined,
    );
    assert.equal(
      failure.at(-1).code,
      stdin ? "CLI_INPUT" : "UNSUPPORTED_DIALECT",
    );
  }
  receive(
    root,
    ["check", "--stdin", "--raw", "--stdin-filepath", "folder.mdx/a.md"],
    0,
    input,
  );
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
  for (const files of [["a.md"], ["b.md"]])
    assert.throws(
      () =>
        validateMarkdownStream(encode([failure]), {
          status: 2,
          complete: true,
          files,
        }),
      { code: "INVALID_EVENT" },
    );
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
  // Supply the literal POSIX profile observation on every host, including
  // Windows where a backslash in a filename cannot be created on disk.
  const { commandEvents } = await import("../src/cli-events.js");
  const { admitCli } = await import("../src/cli-admission.js");
  const admitted = admitCli([
    "format",
    "--write",
    "--ndjson",
    "--no-capacity-limits",
    "a.md",
  ]);
  const origin = { kind: "file", path: "p\\one.json", bytesSha256: sha("{}") };
  assert.throws(
    () =>
      commandEvents({
        requestId: "proof",
        admitted,
        result: frame.result,
        trusted: { ...internal, profileSnapshot: { origin } },
      }),
    { code: "INVALID_EVENT" },
  );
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
test("generated identities obey small ceilings on success and rejection, including human filters", (t) => {
  const cwd = consumer(t, { "a.md": "Fine.\n" });
  for (const [args, status] of [
    [["check", "--ndjson", "a.md"], 0],
    [["check", "--ndjson", "--unknown"], 2],
    [["check", "--ndjson", "--request-id", "long", "a.md"], 2],
    [["format", "--stdin"], 0],
    [["check", "--stdin", "--ndjson"], 0],
  ]) {
    const child = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      input: "Fine.\n",
      timeout: 30000,
      windowsHide: true,
      env: {
        ...process.env,
        MARKDOWN_QUALITY_CAPACITY_LIMITS: '{"maxRequestIdCodePoints":1}',
      },
    });
    assert.ifError(child.error);
    assert.equal(child.status, status, child.stderr + " " + child.stdout);
    if (args.includes("--ndjson")) {
      const [first] = validateMarkdownStream(child.stdout, {
        status,
        complete: true,
      });
      assert.equal(Array.from(first.requestId).length, 1);
    } else assert.equal(child.stdout.toString(), "Fine.\n");
  }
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
test("known failed selections require all named sources and explicit omissions", (t) => {
  const root = consumer(
    t,
    { "a.md": Buffer.of(255), "b.md": "Fine.\n" },
    { exclude: ["b.md"] },
  );
  for (const [args, files] of [
    [["check", "a.md"], ["a.md"]],
    [
      ["format", "--write", "a.md", "b.md"],
      ["a.md", "b.md"],
    ],
  ]) {
    const { stdout, status } = run(root, args);
    assert.equal(status, 2);
    const options = { status, complete: true, files };
    const records = validateMarkdownStream(stdout, options);
    assert.equal(records.at(-1).selectedPathCount, "1");
    assert.deepEqual(
      records.filter((e) => e.type === "omission").map((e) => e.path),
      files.slice(1),
    );
    for (const wrong of [
      [...files, "c.md"],
      files.slice(1),
      ["b.md"],
      ...(files.length > 1 ? [["a.md"]] : []),
    ])
      assert.throws(
        () => validateMarkdownStream(stdout, { ...options, files: wrong }),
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
for (const [flag, code] of [
  ["--max-source-bytes", "DOCUMENT_LIMIT"],
  ["--max-total-source-bytes", "BATCH_LIMIT"],
  ["--transform-controls", "TRANSFORM_LIMIT"],
])
  test("complete normalized candidates obey " + flag, (t) => {
    const original = "\uFEFF\u0958.\n",
      expected = "\uFEFF\u0915\u093C.\n";
    assert.equal(Buffer.byteLength(original), 8);
    assert.equal(Buffer.byteLength(expected), 11);
    const root = consumer(t, { "a.md": original, "b.md": "B.\n" });
    const exact = flag === "--max-total-source-bytes" ? 14 : 11;
    for (const limit of [exact - 1, exact]) {
      const refused = limit < exact;
      const args = [
        "normalize",
        "--write",
        flag,
        flag === "--transform-controls"
          ? JSON.stringify({ maximumOutputBytes: limit })
          : String(limit),
      ];
      if (flag === "--max-source-bytes")
        args.push("--transform-controls", '{"maximumOutputBytes":null}');
      const records = receive(root, [...args, "a.md", "b.md"], refused ? 2 : 0);
      if (refused) assert.equal(records.at(-1).code, code);
      assert.equal(
        readFileSync(join(root, "a.md"), "utf8"),
        refused ? original : expected,
      );
    }
  });
test("one NFC change budget covers headings, image alternatives, link and definition fragments", (t) => {
  const files = {
    "a.md": "# Cafe\u0301\n",
    "b.md":
      "![Cafe\u0301](https://example.com/image.png)\n\n[Go](a.md#cafe\u0301)\n\n[Again][x]\n\n[x]: a.md#cafe\u0301\n",
  };
  const root = consumer(t, files);
  for (const limit of [1, 2, 3, 4]) {
    const records = receive(
      root,
      [
        "normalize",
        "--write",
        "--update-links",
        "--transform-controls",
        JSON.stringify({ maximumNormalizationChanges: limit }),
        "a.md",
        "b.md",
      ],
      limit < 4 ? 2 : 0,
    );
    if (limit < 4) assert.equal(records.at(-1).code, "TRANSFORM_LIMIT");
    else assert.equal(records.at(-1).changeCount, "4");
    for (const [path, value] of Object.entries(files))
      assert.equal(
        readFileSync(join(root, path), "utf8"),
        limit < 4 ? value : value.normalize("NFC"),
      );
  }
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

test("compact failures keep operation scope and operational status consistent", (t) => {
  const root = consumer(t, { "a.md": "# A\n" });
  const records = receive(
    root,
    ["format", "--write", "--config", "missing.json", "a.md"],
    2,
  );
  assert.equal(records.length, 1);
  const [failure] = records;
  assert.equal(failure.type, "write-failure");
  for (const change of [
    { operationScope: { ...failure.operationScope, kind: "stdin" } },
    { operationScope: { ...failure.operationScope, selectionBasis: "all" } },
    { policyOrigin: "profile" },
    { policyOrigin: "intrinsic" },
    { code: "REPAIR_REFUSED" },
  ]) {
    const invalid = validateMarkdownEvent({ ...failure, ...change });
    assert.throws(
      () =>
        validateMarkdownStream(encode([invalid]), {
          status: 2,
          complete: true,
        }),
      { code: "INVALID_EVENT" },
    );
  }
});

test("completed analysis binds distinct input, dependency, diagnostic and delivery budgets", (t) => {
  const files = {
    "a.md": "_a_\n\n[First](c.md#missing)\n",
    "b.md": "_b_\n\n[Second](d.md#missing)\n",
    "c.md": "# First\n",
    "d.md": "# Second\n",
  };
  const root = consumer(t, files);
  const records = receive(
    root,
    ["check", "a.md", "b.md", "--max-document-diagnostics", "1"],
    1,
  );
  const final = records.at(-1);
  assert.equal(final.findingCount, "4");
  assert.equal(final.dependencyCount, "2");
  const sizes = Object.values(files).map((text) => Buffer.byteLength(text));
  const dependencyFailure = receive(
    root,
    [
      "check",
      "a.md",
      "--max-total-source-bytes",
      String(sizes[0] + sizes[2] - 1),
    ],
    2,
  );
  assert.equal(dependencyFailure.at(-1).code, "BATCH_LIMIT");
  assert.equal(dependencyFailure.at(-1).dependencyCount, "1");
  rejectEvidence(dependencyFailure, 2, (stream) => {
    stream[0].limits.find((x) => x.name === "maxTotalSourceBytes").value =
      String(sizes[0] - 1);
  });
  const failed = receive(
    root,
    [
      "check",
      "a.md",
      "b.md",
      "--max-total-source-bytes",
      String(sizes[0] + sizes[1] - 1),
    ],
    2,
  );
  assert.equal(failed.at(-1).code, "BATCH_LIMIT");
  assert.ok(
    failed.some((e) => e.type === "source" && e.path === "b.md" && e.sha256),
  );
  for (const [name, value] of Object.entries({
    maxSourceBytes: Math.max(...sizes) - 1,
    maxTotalSourceBytes: sizes.reduce((n, size) => n + size) - 1,
    maxReadDependencyDocuments: 1,
    maxPathsPerSelectionStage: 1,
    maxDiagnostics: 3,
    maxDiagnosticJsonBytes: 1,
    maxToolOutputBytes: 1,
  }))
    rejectEvidence(records, 1, (stream) => {
      stream[0].limits.find((item) => item.name === name).value = String(value);
    });
});

test("failed checks retain completed input charges and individual read ceilings", (t) => {
  const root = consumer(t, {
    "a.md": "Fine.\n",
    "b.md": Buffer.alloc(7, 255),
  });
  const records = receive(root, ["check", "a.md", "b.md"], 2);
  assert.deepEqual(
    records
      .filter((e) => e.type === "source")
      .map((e) => [e.analysisStatus, e.byteLength]),
    [
      ["completed", "6"],
      ["incomplete", "7"],
    ],
  );
  for (const [name, value] of [
    ["maxTotalSourceBytes", "5"],
    ["maxSourceBytes", "6"],
  ])
    rejectEvidence(records, 2, (stream) => {
      stream[0].limits.find((item) => item.name === name).value = value;
    });
});

test("fragment identities match raw and encoded spellings of a changed anchor", (t) => {
  const root = consumer(t, {
    "a.md": "# Cafe\u0301\n",
    "b.md": "[One](a.md#cafe\u0301)\n\n[Two](a.md#cafe%CC%81)\n",
  });
  const records = receive(
    root,
    [
      "normalize",
      "--dry-run",
      "--update-links",
      "--transform-controls",
      '{"maximumNormalizationChanges":3}',
      "a.md",
      "b.md",
    ],
    0,
  );
  const fragments = records.filter((e) => e.kind === "local-fragment");
  assert.deepEqual(
    fragments.map((e) => e.afterSha256),
    [sha("café"), sha("caf%C3%A9")],
  );
  rejectEvidence(records, 0, (stream) => {
    stream.find((e) => e.type === "anchor-change").path = "b.md";
  });
  for (const fragment of fragments)
    rejectEvidence(records, 0, (stream) => {
      stream[records.indexOf(fragment)].afterSha256 = sha("other");
    });
  rejectEvidence(records, 0, (stream) => {
    stream[records.indexOf(fragments[0])].afterSha256 = sha("other");
    const index = stream.findIndex((e) => e.type === "anchor-change");
    stream.splice(index + 1, 0, { ...stream[index], newAnchor: "other" });
  });
  rejectEvidence(records, 0, (stream) => {
    stream[0].limits.find(
      (item) => item.name === "maximumNormalizationChanges",
    ).value = "2";
  });
});

test("ordinary exclusions permit dependency reads but operational omissions forbid them", (t) => {
  const portable = "docs/venv./b.md";
  // Windows cannot create the literal trailing-dot directory used on Linux.
  const path = process.platform === "win32" ? "docs/venvx/b.md" : portable;
  const root = consumer(
    t,
    { "a.md": `# A\n\n[B](${path}#b)\n`, [path]: "# B\n" },
    { exclude: ["docs/**"] },
  );
  fixtureGit(root, "init", "-q");
  fixtureGit(root, "add", "--", "a.md", path);
  const records = receive(root, ["check", "--all"], 0);
  const omission = records.findIndex((e) => e.type === "omission");
  const decision = records.findIndex(
    (e) => e.type === "reconciliation" && e.path === path,
  );
  assert.equal(records[omission].path, path);
  assert.equal(records[omission].reason, "excluded");
  assert.equal(records[decision].decision, "excluded");
  assert.equal(records.find((e) => e.type === "dependency").path, path);
  const control = validateMarkdownStream(
    renewedEvidence(records, (stream) => {
      for (const event of stream) {
        if (event.path === path) event.path = portable;
        if (event.matchedPath === path) event.matchedPath = portable;
      }
    }),
    { status: 0, complete: true },
  );
  rejectEvidence(control, 0, (stream) => {
    stream[omission].reason = stream[decision].decision =
      "operational-boundary";
    for (const index of [omission, decision]) {
      stream[index].matchedPath = "docs/venv./";
      stream[index].pattern = null;
    }
  });
});

for (const role of ["source", "dependency"])
  test(`operational omissions must agree with sibling ${role} paths`, (t) => {
    const target = "docs/venvx/b.md",
      sibling = "docs/venvx/c.md";
    const root = consumer(
      t,
      {
        "a.md": `# A\n\n[B](${target}#b)\n`,
        [target]: "# B\n",
        [sibling]: "# C\n",
      },
      { exclude: [role === "dependency" ? "docs/**" : "docs/**/c.md"] },
    );
    fixtureGit(root, "init", "-q");
    fixtureGit(root, "add", "--", "a.md", sibling);
    for (const alias of ["venv ", "venv."]) {
      if (alias === "venv.") fixtureGit(root, "add", "--", target);
      const records = receive(root, ["check", "--all"], 0);
      assert.ok(records.some((e) => e.type === role && e.path === target));
      // Exercise literal Git spellings without creating Win32 aliases on disk.
      const control = validateMarkdownStream(
        renewedEvidence(records, (stream) => {
          const digest = createHash("sha256");
          for (const event of stream) {
            for (const field of ["path", "matchedPath"])
              if (event[field]?.startsWith("docs/venvx/"))
                event[field] = event[field].replace("venvx", alias);
            if (event.type === "source")
              digest.update(
                [event.path, event.sha256, event.byteLength, ""].join("\0"),
              );
          }
          stream.at(-1).checkedPhysicalSha256 = digest.digest("hex");
        }),
        { status: 0, complete: true },
      );
      assert.equal(control.at(-1).completeRepositoryCheck, true);
      rejectEvidence(control, 0, (stream) => {
        const pair = stream.filter((e) => e.path === `docs/${alias}/c.md`);
        assert.deepEqual(
          pair.map((e) => e.type),
          ["omission", "reconciliation"],
        );
        pair[0].reason = pair[1].decision = "operational-boundary";
        for (const event of pair) {
          event.pattern = null;
          event.matchedPath = `docs/${alias}/`;
        }
      });
    }
  });

for (const status of [0, 2])
  test(
    "tracked decisions require corresponding selection evidence at exit " +
      status,
    (t) => {
      const root = consumer(
        t,
        {
          "a.md": status ? Buffer.of(255) : "Fine.\n",
          "b.md": "Excluded.\n",
        },
        { exclude: ["b.md"] },
      );
      fixtureGit(root, "init", "-q");
      fixtureGit(root, "add", "--", "a.md", "b.md");
      const records = receive(root, ["check", "--all"], status);
      const omitted = records.findIndex((e) => e.type === "omission");
      assert.equal(records[omitted].path, "b.md");
      rejectEvidence(records, status, (stream) => {
        stream.splice(omitted, 1);
        stream.at(-1).omittedPathCount = "0";
      });
      for (const patch of [
        { reason: "not-included" },
        { pattern: "other" },
        { matchedPath: "other.md" },
      ])
        rejectEvidence(records, status, (stream) =>
          Object.assign(stream[omitted], patch),
        );
      rejectEvidence(records, status, (stream) => {
        stream.find(
          (e) => e.type === "reconciliation" && e.decision === "selected",
        ).path = "missing.md";
      });
    },
  );

// JSON Quality v2.0.0 tests/selected-rewrite.test.js counts eligible
// targets even if unchanged, and keeps their census on capacity failure.
test("transform limits bind every target and exclude repository peers", (t) => {
  const root = consumer(
    t,
    {
      "a.md": "_a_\n",
      "b.md": "Yes.\n",
      "peer.md": "Longer peer.\n",
      "ignored.md": "Excluded.\n",
    },
    { exclude: ["ignored.md"] },
  );
  fixtureGit(root, "init", "-q");
  const args = [
    "format",
    "--write",
    "--preflight=repository",
    "a.md",
    "b.md",
    "--transform-controls",
  ];
  const bounds = {
    maximumWritePaths: 2,
    maximumSourceBytes: 5,
    maximumOutputBytes: 5,
  };
  for (const name of Object.keys(bounds)) {
    const refused = receive(
      root,
      [...args, JSON.stringify({ ...bounds, [name]: bounds[name] - 1 })],
      2,
    );
    assert.equal(refused.at(-1).code, "TRANSFORM_LIMIT");
    assert.equal(refused.at(-1).selectedPathCount, "2");
  }
  const records = receive(root, [...args, JSON.stringify(bounds)], 0);
  assert.equal(records.at(-1).changedPathCount, "1");
  assert.equal(records.at(-1).skippedPathCount, "1");
  assert.equal(
    records.find((e) => e.path === "peer.md" && e.type === "source").peerReason,
    "preflight",
  );
  rejectEvidence(records, 0, (stream) => {
    for (const e of stream)
      if (e.operationScope) e.operationScope.selectionBasis = "all";
  });
  for (const name of Object.keys(bounds))
    rejectEvidence(records, 0, (stream) => {
      stream[0].limits.find((item) => item.name === name).value = String(
        bounds[name] - 1,
      );
    });
  receive(
    root,
    [
      ...args,
      JSON.stringify(
        Object.fromEntries(Object.keys(bounds).map((name) => [name, null])),
      ),
    ],
    0,
  );
});

for (const repository of [false, true])
  test(
    "backlink refusal binds an observed " +
      (repository ? "peer" : "dependency"),
    (t) => {
      const root = consumer(t, {
        "a.md": "# Cafe\u0301\n",
        "b.md": "[One](a.md#cafe\u0301)\n",
      });
      if (repository) fixtureGit(root, "init", "-q");
      const records = receive(
        root,
        [
          "normalize",
          "--dry-run",
          "--update-links",
          ...(repository ? ["--preflight=repository"] : []),
          "a.md",
        ],
        1,
      );
      const refusal = records.find((e) => e.type === "refusal");
      assert.equal(refusal.code, "OUT_OF_SCOPE_REFERENCE");
      assert.equal(refusal.path, "b.md");
      assert.ok(
        records.some(
          (e) =>
            e.path === "b.md" &&
            (repository
              ? e.peerReason === "preflight"
              : e.type === "dependency"),
        ),
      );
      for (const path of ["missing.md", "a.md", null])
        rejectEvidence(records, 1, (stream) => {
          stream[records.indexOf(refusal)].path = path;
        });
      for (const count of ["0", "1"])
        rejectEvidence(records, 1, (stream) => {
          stream.at(-1).backlinkCoverage.inventoriedDocuments = count;
        });
    },
  );

test("policy and prose refusals precede backlink inventory", (t) => {
  const files = { "a.md": "# Cafe\u0301\n", "b.md": "Cafe*\u0301*\n" };
  const args = ["normalize", "--dry-run", "--update-links", "a.md", "b.md"];
  const off = consumer(t, files, { lint: { "quality/non-nfc-prose": "off" } });
  const disabled = receive(off, args, 1);
  assert.equal(
    disabled.find((e) => e.type === "refusal").code,
    "NFC_RULE_DISABLED",
  );
  rejectEvidence(disabled, 1, (stream) => {
    stream.find((e) => e.type === "refusal").path = "a.md";
  });
  const prose = receive(consumer(t, files), args, 1);
  assert.equal(
    prose.find((e) => e.type === "refusal").code,
    "UNREPAIRABLE_NORMALIZATION_BOUNDARY",
  );
  assert.equal(prose.at(-1).backlinkCoverage.inventoriedDocuments, "0");
  for (const code of ["STRUCTURE_CHANGED", "OVERLAPPING_EDITS"])
    rejectEvidence(prose, 1, (stream) => {
      Object.assign(
        stream.find((e) => e.type === "refusal"),
        { code, path: "a.md" },
      );
    });
  rejectEvidence(prose, 1, (stream) => {
    stream.find((e) => e.type === "refusal").path = "a.md";
  });
  rejectEvidence(prose, 1, (stream) => {
    stream.at(-1).backlinkCoverage.inventoriedDocuments = "2";
  });
});

test("HTML reference refusals can identify selected or dependency documents", (t) => {
  const html = '<a href="a.md#cafe\u0301">menu</a>\n';
  const root = consumer(t, {
    "a.md": "# Cafe\u0301\n\n## Same\n\n## Cafe\u0301\n",
    "b.md": "# Cafe\u0301\n\n" + html,
    "c.md": html,
  });
  const records = receive(
    root,
    ["normalize", "--dry-run", "--update-links", "a.md", "b.md"],
    1,
  );
  assert.deepEqual(
    records
      .filter((e) => e.type === "anchor-change")
      .map((e) => [e.path, e.headingOrdinal]),
    [
      ["a.md", "1"],
      ["a.md", "3"],
      ["b.md", "1"],
    ],
  );
  assert.deepEqual(
    records
      .filter((e) => e.code === "PROTECTED_HTML_REFERENCE")
      .map((e) => e.path),
    ["b.md", "c.md"],
  );
  rejectEvidence(records, 1, (stream) => {
    stream.find((e) => e.type === "refusal").path = "missing.md";
  });
});

test("anchor changes without consent allow refusal but never write preflight", (t) => {
  const root = consumer(t, { "a.md": "# Cafe\u0301\n" });
  const stream = receive(root, ["normalize", "--write", "a.md"], 1);
  const ledger = eventState(stream[0]);
  const refusal = stream.find((e) => e.type === "refusal");
  assert.equal(refusal.code, "ANCHOR_CHANGE_REQUIRES_UPDATE_LINKS");
  rejectEvidence(stream, 1, (events) => {
    events[stream.indexOf(refusal)].path = "unrelated.md";
  });
  for (const event of stream.slice(1, stream.indexOf(refusal)))
    ledger.accept(event);
  assert.throws(() => ledger.accept(ledger.preflightEvent()), {
    code: "INVALID_EVENT",
  });
});
for (const updateLinks of [false, true])
  test(
    "fragment edits need consent and changed anchors, updateLinks=" +
      updateLinks,
    (t) => {
      const root = consumer(t, { "a.md": "Cafe\u0301.\n" });
      const stream = receive(
        root,
        [
          "normalize",
          "--dry-run",
          ...(updateLinks ? ["--update-links"] : []),
          "a.md",
        ],
        0,
      );
      const edit = stream.find(
        (e) => e.type === "normalization-preview-change",
      );
      edit.kind = "local-fragment";
      rejectEvidence(stream, 0);
      const preflight = stream.find((e) => e.type === "write-preflight");
      const producer = eventState(stream[0]);
      const invalid = updateLinks ? preflight : edit;
      for (const event of stream.slice(1, stream.indexOf(invalid)))
        producer.accept(event);
      assert.throws(() => producer.accept(invalid), { code: "INVALID_EVENT" });
    },
  );
test("sparse ordinary profiles enforce sample and timeout relationships before writes", (t) => {
  const original = "_text_\n";
  const root = consumer(t, {
    "a.md": original,
    "p.json": JSON.stringify({ requiredConsecutiveSamples: 2 }),
    "short.json": JSON.stringify({ sampleTimeoutMs: 10000 }),
  });
  const args = ["format", "--write", "--execution-profile", "p.json", "a.md"];
  for (const invalid of [
    [...args, "--max-qualification-samples", "1"],
    [
      "format",
      "--write",
      "--execution-profile",
      "short.json",
      "--max-check-time-ms",
      "30000",
      "a.md",
    ],
  ]) {
    assert.equal(receive(root, invalid, 2)[0].code, "INVALID_PROFILE");
    assert.equal(readFileSync(join(root, "a.md"), "utf8"), original);
  }
  receive(root, [...args, "--max-qualification-samples", "2"], 0);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*text*\n");
});
test("profile sample admission follows ordinary disabled and scalar capacity controls", (t) => {
  const root = consumer(t, {
    "p.json": JSON.stringify({ requiredConsecutiveSamples: 101 }),
  });
  const args = ["inspect-profile", "--execution-profile", "p.json"];
  assert.equal(receive(root, args, 2)[0].code, "INVALID_PROFILE");
  args.push("--no-capacity-limits");
  for (const limit of [null, "101", "100"]) {
    const records = receive(
      root,
      limit === null ? args : [...args, "--max-qualification-samples", limit],
      limit === "100" ? 2 : 0,
    );
    const [event] = records;
    if (limit === "100") assert.equal(event.code, "INVALID_PROFILE");
    else {
      assert.deepEqual(
        event.limits.find((item) => item.name === "maxQualificationSamples"),
        { name: "maxQualificationSamples", value: limit, origin: "invocation" },
      );
      rejectEvidence(records, 0, (stream) => {
        stream[0].limits.find(
          (item) => item.name === "maxQualificationSamples",
        ).value = "100";
      });
      for (const count of ["0", "9007199254740992"])
        rejectEvidence(records, 0, (stream) => {
          stream.find(
            (e) => e.type === "profile-inspection",
          ).requiredConsecutiveSamples = count;
        });
    }
  }
});

test("opening admission binds policy files, profile members and limits before preflight", (t) => {
  const root = consumer(t, { "a.md": "Fine.\n" });
  const stream = receive(
    root,
    ["format", "--dry-run", "--config", ".markdown-quality.json", "a.md"],
    0,
  );
  const opening = stream[0];
  assert.equal(
    opening.rootPolicy.configurationBytesSha256,
    sha(readFileSync(join(root, ".markdown-quality.json"))),
  );
  for (const change of [
    (open) => {
      open.rootPolicy.configurationBytesSha256 = sha("other");
    },
    (open) => {
      open.profile = {
        kind: "file",
        path: "p\\one.json",
        bytesSha256: sha("{}"),
      };
    },
    (open) => {
      open.limits.find((x) => x.name === "maxRequestIdCodePoints").value = "4";
    },
  ]) {
    rejectEvidence(stream, 0, ([open]) => change(open));
    const changed = structuredClone(opening);
    change(changed);
    assert.throws(() => eventState(changed), { code: "INVALID_EVENT" });
  }
});
test("CLI authority rejects inconsistent observed controls before write admission", async (t) => {
  const { bindCliScope, cliAuthority } = await import("../src/cli-scope.js");
  const { loadConfiguration } = await import("../src/configuration.js");
  const root = consumer(t, {
    "a.md": "_a_\n",
    "p/one.json": '{"schemaVersion":4}',
  });
  const options = {
    root,
    mode: "format",
    files: ["a.md"],
    executionProfile: "p/one.json",
  };
  const internal = {
    cliScope: bindCliScope(root, options.mode, options.files),
  };
  const context = loadConfiguration(options);
  assert.equal(context.profile.origin.path, "p/one.json");
  cliAuthority(context, options, internal);
  for (const mutate of [
    (c) => (c.profile.origin.path = "p\\one.json"),
    (c) => (c.profile.origin.path = "p/\ud800.json"),
    (c) => (c.observations[0].member = "p\\policy.json"),
    (c) => c.observations.push({ ...c.profile.observation, member: "p\\node" }),
    (c) => (c.profile.origin.bytesSha256 = sha("other")),
  ]) {
    const changed = structuredClone(context);
    mutate(changed);
    assert.throws(() => cliAuthority(changed, options, internal), {
      code: "UNSAFE_SELECTION",
    });
  }
});
test(
  "literal backslash controls cannot authorize a replacement in any output mode",
  { skip: process.platform === "win32" },
  (t) => {
    const root = consumer(t, {
      "a.md": "_a_\n",
      "p\\one.json": '{"schemaVersion":4}',
      "p\\policy.json": '{"include":["**/*.md"]}',
    });
    for (const control of [
      ["--execution-profile", "p\\one.json"],
      ["--config", "p\\policy.json"],
    ]) {
      for (const options of [[], ["--no-capacity-limits"]]) {
        const args = ["format", "--write", ...control, ...options, "a.md"];
        for (const mode of [[], ["--quiet"]]) {
          const child = spawnSync(process.execPath, [cli, ...args, ...mode], {
            cwd: root,
            windowsHide: true,
            timeout: 30000,
          });
          assert.ifError(child.error);
          assert.equal(child.status, 2);
          assert.match(child.stderr.toString(), /UNSAFE_SELECTION/);
          assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_a_\n");
        }
        const failure = receive(root, args, 2);
        assert.equal(failure.length, 1);
        assert.equal(failure[0].code, "UNSAFE_SELECTION");
        assert.equal(failure[0].writtenPathCount, "0");
        assert.equal(readFileSync(join(root, "a.md"), "utf8"), "_a_\n");
      }
    }
  },
);
test("native separators resolve to canonical control names before replacement", (t) => {
  const root = consumer(t, {
    "a.md": "_a_\n",
    "p/one.json": '{"schemaVersion":4}',
    "p/policy.json": '{"include":["**/*.md"]}',
  });
  const [opening] = receive(
    root,
    [
      "format",
      "--write",
      "--execution-profile",
      join("p", "one.json"),
      "--config",
      join("p", "policy.json"),
      "a.md",
    ],
    0,
  );
  assert.equal(opening.profile.path, "p/one.json");
  assert.equal(opening.configurationOrigin.path, "p/policy.json");
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*a*\n");
});
test("completed backlink inventory includes even unrelated Markdown reads", (t) => {
  const root = consumer(t, {
    "a.md": "# Cafe\u0301\n",
    "b.md": "Unrelated.\n",
  });
  const records = receive(
    root,
    ["normalize", "--dry-run", "--update-links", "a.md"],
    0,
  );
  assert.equal(records.find((e) => e.type === "dependency").path, "b.md");
  assert.equal(records.at(-1).backlinkCoverage.inventoriedDocuments, "2");
  rejectEvidence(records, 0, (stream) => {
    stream.at(-1).backlinkCoverage.inventoriedDocuments = "1";
  });
});
test("failed batch accounts for earlier incomplete sources before the crossing read", (t) => {
  const root = consumer(t, {
    "a.md": "Hello.\n",
    "b.md": Buffer.alloc(7, 255),
  });
  const args = ["normalize", "--dry-run", "a.md", "b.md"];
  const records = receive(root, args, 2);
  assert.deepEqual(
    records
      .filter((e) => e.type === "source")
      .map((e) => [e.analysisStatus, e.byteLength]),
    [
      ["incomplete", "7"],
      ["incomplete", "7"],
    ],
  );
  rejectEvidence(records, 2, (stream) => {
    stream[0].limits.find((x) => x.name === "maxTotalSourceBytes").value = "6";
  });
  const crossed = receive(root, [...args, "--max-total-source-bytes", "7"], 2);
  assert.equal(crossed.at(-1).code, "BATCH_LIMIT");
  assert.equal(
    crossed.find((e) => e.path === "b.md").sha256,
    sha(Buffer.alloc(7, 255)),
  );
});
test("whole-document NFC edit binds both byte identities", (t) => {
  const root = consumer(t, { "a.md": "e\u0301" });
  const records = receive(root, ["normalize", "--dry-run", "a.md"], 0);
  const edit = records.find((e) => e.type === "normalization-preview-change");
  assert.deepEqual(
    [edit.beforeSha256, edit.afterSha256],
    [sha("e\u0301"), sha("\u00e9")],
  );
  for (const key of ["beforeSha256", "afterSha256"])
    rejectEvidence(records, 0, (stream) => {
      stream[records.indexOf(edit)][key] = sha("other");
    });
});
test("failed stdin assessment still names only one input", (t) => {
  const root = consumer(t, { "z.md": Buffer.of(255) });
  const records = receive(
    root,
    ["check", "--stdin", "--stdin-filepath", "a.md"],
    2,
    "[Z](z.md#z)\n",
  );
  assert.equal(records.at(-1).selectedPathCount, "1");
  rejectEvidence(records, 2, (stream) => {
    const i = stream.findIndex((e) => e.type === "source");
    stream.splice(i + 1, 0, { ...stream[i], path: "b.md" });
    stream.at(-1).selectedPathCount = "2";
    stream.at(-1).assessedPathCount = String(
      2 * Number(stream.at(-1).assessedPathCount),
    );
  });
});
function requestLimit(open, bytes) {
  open.limits.find((x) => x.name === "maxRequestBytes").value = String(bytes);
}
const virtualCheck = [
  "check",
  "--stdin",
  "--stdin-filepath",
  "a.md",
  "--max-request-bytes",
  "9999",
];
test("unread stdin still requires the worker framing on a known failure", (t) => {
  const root = consumer(t, { "z.md": Buffer.of(255) });
  unlinkSync(join(root, ".markdown-quality.json"));
  const records = receive(root, virtualCheck, 2, "[Z](z.md#z)\n");
  rejectEvidence(records, 2, (stream) => {
    const source = stream.find((e) => e.type === "source");
    Object.assign(source, {
      analysisStatus: "not-requested",
      sha256: null,
      byteLength: null,
    });
    stream.splice(
      stream.findIndex((e) => e.type === "dependency"),
      1,
    );
    Object.assign(stream.at(-1), {
      assessedPathCount: "0",
      dependencyCount: "0",
    });
    requestLimit(stream[0], 500);
    stream[0].stdinRequestBytes = "500";
  });
});
test("implicit controls retain their default identities", (t) => {
  const root = consumer(t, { "other.json": "{}" });
  unlinkSync(join(root, ".markdown-quality.json"));
  const records = receive(root, virtualCheck, 0, "");
  rejectEvidence(records, 0, ([open]) => {
    open.profile.path = "p.json";
    requestLimit(open, 700);
    open.stdinRequestBytes = "700";
  });
  for (const kind of ["inline", "trusted-request"])
    rejectEvidence(records, 0, ([open]) => {
      open.profile = { kind, path: null, bytesSha256: null };
    });
  rejectEvidence(records, 0, ([open]) => {
    open.profile.path = "p.json";
  });
  rejectEvidence(records, 0, (stream) => {
    for (const e of [stream[0], stream.at(-1)])
      e.configurationOrigin.path = "c.json";
  });
  const override = receive(
    root,
    [...virtualCheck, "--config", "other.json"],
    0,
    "",
  );
  rejectEvidence(override, 0, ([open]) => {
    open.rootPolicy.configurationOrigin.path = "c.json";
  });
});
for (const analyzerLimits of [{ maxConfigurationBytes: 512 }, false])
  test(`virtual request counts every policy size, analyzerLimits=${JSON.stringify(analyzerLimits)}`, (t) => {
    const root = consumer(t, {}, { analyzerLimits });
    for (const config of [undefined, ".markdown-quality.json"]) {
      const records = receive(
        root,
        [...virtualCheck, ...(config ? ["--config", config] : [])],
        0,
        "",
      );
      const fixture = virtualFixture(records[0], "a.md");
      const minimum = virtualSize(fixture, "/", config);
      if (!config) assert.equal(minimum, 944);
      const open = structuredClone(records[0]);
      requestLimit(open, minimum);
      open.stdinRequestBytes = String(minimum);
      eventState(open).accept(records[1]);
      rejectEvidence(records, 0, ([opening]) => {
        requestLimit(opening, minimum - 1);
        opening.stdinRequestBytes = String(minimum - 1);
      });
    }
  });
test("unread sources cannot have layout findings", (t) => {
  const root = consumer(t, { "a.md": Buffer.of(255), "b.md": "_b_\n" });
  const diagnostic = receive(root, ["check", "b.md"], 1).find(
    (e) => e.type === "diagnostic" && e.rule === "layout",
  );
  const records = receive(root, ["check", "a.md", "b.md"], 2);
  assert.equal(records.find((e) => e.path === "b.md").sha256, null);
  rejectEvidence(records, 2, (stream) => {
    stream.splice(-1, 0, diagnostic);
    stream.at(-1).findingCount = "1";
  });
});

test("inventory counts opted-in documents regardless of suffix", (t) => {
  const root = consumer(
    t,
    { "a.md": "# Cafe\u0301\n", LICENSE: "Other.\n" },
    { include: ["**/*.md", "LICENSE"] },
  );
  const records = receive(
    root,
    ["normalize", "--dry-run", "--update-links", "a.md"],
    0,
  );
  assert.equal(records.find((e) => e.type === "dependency").path, "LICENSE");
  assert.equal(records.at(-1).backlinkCoverage.inventoriedDocuments, "2");
  rejectEvidence(records, 0, (stream) => {
    stream.at(-1).backlinkCoverage.inventoriedDocuments = "1";
  });
});
test("policy controls cannot authorize their own replacement", (t) => {
  const root = consumer(t, { "a.md": "_a_\n", "p.json": "{}" });
  const records = receive(
    root,
    ["format", "--write", "--execution-profile", "p.json", "a.md"],
    0,
  );
  for (const digest of [sha("{}"), sha("_a_\n")])
    rejectEvidence(records, 0, ([open]) => {
      open.profile.path = "a.md";
      open.profile.bytesSha256 = digest;
    });
});
test("a profile can be checked, shadowed by stdin or retained as a repair peer", (t) => {
  const root = consumer(t, { "a.md": "_a_\n", "p.md": "{}\n" });
  const profile = ["--execution-profile", "p.md"];
  const check = receive(root, ["check", ...profile, "p.md"], 0);
  rejectEvidence(check, 0, ([open]) => {
    open.profile.bytesSha256 = sha("other");
  });
  const virtual = receive(
    root,
    ["check", ...profile, "--stdin", "--stdin-filepath", "p.md"],
    0,
    "Plain.\n",
  );
  assert.equal(
    virtual.find((e) => e.type === "source").sha256,
    sha("Plain.\n"),
  );
  fixtureGit(root, "init", "-q");
  const peer = receive(
    root,
    ["format", "--dry-run", ...profile, "--preflight=repository", "a.md"],
    0,
  );
  assert.equal(
    peer.find((e) => e.path === "p.md" && e.type === "source").peerReason,
    "policy-protected",
  );
});
test("an incomplete source with findings has passed aggregate admission", (t) => {
  const content = "[One](missing) [Two](absent)\n";
  const root = consumer(t, { "a.md": content });
  const records = receive(root, ["check", "--max-diagnostics", "1", "a.md"], 2);
  assert.equal(
    records.find((e) => e.type === "source").analysisStatus,
    "incomplete",
  );
  assert.equal(records.at(-1).findingCount, "1");
  rejectEvidence(records, 2, ([open]) => {
    open.limits.find((x) => x.name === "maxTotalSourceBytes").value = String(
      content.length - 1,
    );
  });
});
function virtualFixture(open, path, root = "/", profile = {}) {
  const id = ({ dev, ino, birthtimeNs }) => [dev, ino, birthtimeNs].join(":");
  const measured = root !== "/";
  const identity = measured ? id(lstatSync(root, { bigint: true })) : "0:0:0";
  const fileMetadata = (member) => {
    if (!measured) return { identity, mode: "32768" };
    // Files use handle identities. On older Windows Node versions the
    // device number from lstat can differ from the one on the handle.
    const fd = openSync(join(root, member), "r");
    try {
      const stat = fstatSync(fd, { bigint: true });
      return { identity: id(stat), mode: String(stat.mode) };
    } finally {
      closeSync(fd);
    }
  };
  const observation = (role, member, sha256, maxBytes) => ({
    role,
    member,
    root,
    rootIdentity: identity,
    ...(sha256 === null
      ? { kind: "absent" }
      : {
          kind: "file",
          sha256,
          parentIdentity: identity,
          ...fileMetadata(member),
          linkCount: "1",
          // A quoted 16-character stand-in occupies the same 18 bytes
          // as the private JSON number, independently of its spelling.
          size: "0000000000000000",
          maxBytes,
          allowHardLinks: false,
          document: false,
        }),
  });
  return {
    cliScope: {
      virtual: path,
      full: false,
      repair: false,
      marker: null,
      // Only the CLI scope expands a short Windows temp path in the request.
      actual: measured ? realpathSync.native(root) : root,
      identity,
    },
    policyObservations: [
      open,
      ...(open.rootPolicy ? [open.rootPolicy] : []),
    ].map((policy) =>
      observation(
        "configuration",
        policy.configurationOrigin.path,
        policy.configurationBytesSha256,
        profile.analyzerLimits === false
          ? null
          : (profile.analyzerLimits?.maxConfigurationBytes ?? 262144),
      ),
    ),
    profileSnapshot: {
      origin: open.profile,
      value: profile,
      observation: observation(
        "profile",
        open.profile.path,
        open.profile.bytesSha256,
        65536,
      ),
      runtimeObservations: [],
    },
  };
}
for (const virtual of [false, true])
  for (const input of ["Plain.\n", ""])
    test(`stdin requires request capacity, virtual=${virtual}, bytes=${input.length}`, (t) => {
      const path = virtual ? "café.md" : null;
      const directory = consumer(t);
      const records = receive(
        directory,
        ["check", "--stdin", ...(virtual ? ["--stdin-filepath", path] : [])],
        0,
        input,
      );
      const source = records.find((e) => e.type === "source");
      assert.equal(source.byteLength, String(input.length));
      const contentBase64 = Buffer.from(input).toString("base64");
      // Measure the visible projection independently, using real Base64.
      const size = (root) =>
        Buffer.byteLength(
          JSON.stringify({
            request: {
              mode: "check",
              analyzerLimits: {},
              document: { path, requestId: null, contentBase64 },
              ...(virtual ? { root } : {}),
            },
            internal: {
              raw: !virtual,
              profileSnapshot: {
                origin: records[0].profile,
                value: {},
                observation: null,
                runtimeObservations: [],
              },
              ...(virtual ? virtualFixture(records[0], path, root) : {}),
              invocation: { executionLimits: {} },
            },
          }),
        );
      const minimum = size("/");
      assert.equal(records[0].stdinRequestBytes, String(size(directory)));
      rejectEvidence(records, 0, ([open]) => {
        open.stdinRequestBytes = String(minimum - 1);
        open.limits.find((x) => x.name === "maxRequestBytes").value = null;
      });
      const setLimit = (open, value) => {
        open.limits.find((x) => x.name === "maxRequestBytes").value = value;
      };
      for (const value of [null, String(minimum)]) {
        const open = structuredClone(records[0]);
        setLimit(open, value);
        open.stdinRequestBytes = String(minimum);
        eventState(open).accept(source);
      }
      for (const value of [
        input.length || 1,
        contentBase64.length || 1,
        minimum - 1,
      ])
        rejectEvidence(records, 0, ([open]) => setLimit(open, String(value)));
    });
function virtualSize(fixture, root, config, input = "") {
  let maxRequestBytes = 1;
  for (;;) {
    const frame = {
      request: {
        mode: "check",
        root,
        config,
        analyzerLimits: {},
        document: {
          path: "a.md",
          requestId: null,
          contentBase64: Buffer.from(input).toString("base64"),
        },
      },
      internal: {
        raw: false,
        ...fixture,
        invocation: { executionLimits: { maxRequestBytes } },
      },
    };
    const length = Buffer.byteLength(JSON.stringify(frame));
    if (length === maxRequestBytes) return length;
    maxRequestBytes = length;
  }
}
const policyName = ".markdown-quality.json";
const exponentPolicy =
  '{"analyzerLimits":{"maxConfigurationBytes":1e3,"maxTotalDiagnostics":9,"maxDocumentDiagnostics":9}}';
const sharedProfile = { analyzerLimits: false };
for (const [label, policy, config, profile, input = ""] of [
  [
    "numeric controls",
    '{"analyzerLimits":{"maxConfigurationBytes":512,"maxTotalDocumentBytes":9,"maxDocumentDiagnostics":9}}',
  ],
  ["shared profile", JSON.stringify(sharedProfile), policyName, sharedProfile],
  ...[99, 100].map((bytes) => [
    `dependency ${bytes}`,
    '{"analyzerLimits":{"maxConfigurationBytes":512}}'.padEnd(bytes),
    "policy.md",
    undefined,
    "[P](policy.md#x)",
  ]),
  ["exponent", exponentPolicy],
  ["decimal", JSON.stringify(JSON.parse(exponentPolicy))],
])
  test(`virtual observation width covers ${label}`, (t) => {
    const root = consumer(t, { [config ?? policyName]: policy });
    const args = [
      ...virtualCheck,
      ...(config ? ["--config", config] : []),
      ...(profile ? ["--execution-profile", config] : []),
    ];
    const status = input ? 1 : 0;
    const records = receive(root, args, status, input);
    if (input)
      assert.equal(
        records.find((e) => e.type === "dependency").byteLength,
        String(Buffer.byteLength(policy)),
      );
    const size = (dir) =>
      virtualSize(
        virtualFixture(records[0], "a.md", dir, profile),
        dir,
        config,
        input,
      );
    const minimum = size("/");
    if (!config) assert.equal(minimum, 944);
    const open = structuredClone(records[0]);
    requestLimit(open, minimum);
    open.stdinRequestBytes = String(minimum);
    const state = eventState(open);
    for (const record of records.slice(1, -1)) state.accept(record);
    rejectEvidence(records, status, ([opening]) => {
      requestLimit(opening, minimum - 1);
      opening.stdinRequestBytes = String(minimum - 1);
    });
    const actual = size(root);
    assert.equal(records[0].stdinRequestBytes, String(actual));
    const limited = (value) =>
      receive(
        root,
        args.map((arg) => (arg === "9999" ? String(value) : arg)),
        value === actual ? status : 2,
        input,
      );
    assert.equal(limited(actual)[0].stdinRequestBytes, String(actual));
    assert.equal(limited(actual - 1)[0].code, "REQUEST_LIMIT");
  });
test("virtual observation width round trips file sizes only for CLI documents", () => {
  const file = (size) => ({ kind: "file", size });
  const absent = { kind: "absent" };
  const internal = {
    cliScope: { virtual: "a.md" },
    policyObservations: [file(0), absent],
  };
  const snapshot = {
    observation: file(100),
    runtimeObservations: [file(Number.MAX_SAFE_INTEGER)],
  };
  const document = {};
  const check = { mode: "check", document };
  const frame = executionFrame(check, internal, snapshot, {});
  const encoded = JSON.stringify(frame);
  for (const size of [
    "0.0000000000000000",
    "100.00000000000000",
    "9007199254740991.0",
  ])
    assert.ok(encoded.includes('"size":' + size + "}"));
  assert.equal(snapshot.observation.size, 100);
  assert.equal(internal.policyObservations[0].size, 0);
  const decoded = JSON.parse(encoded).internal;
  assert.deepEqual(decoded.policyObservations, internal.policyObservations);
  assert.deepEqual(
    decoded.profileSnapshot.runtimeObservations,
    snapshot.runtimeObservations,
  );
  assert.deepEqual(decoded.profileSnapshot.observation, snapshot.observation);
  for (const size of [-1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(
      () =>
        executionFrame(
          check,
          internal,
          { ...snapshot, observation: file(size) },
          {},
        ),
      /observation size/u,
    );
  for (const [request, scope] of [
    [{ mode: "check" }, internal],
    [check, {}],
    [check, { raw: true }],
    [{ mode: "format", document }, internal],
  ]) {
    const direct = executionFrame(request, scope, snapshot, {});
    assert.equal(direct.internal.profileSnapshot.observation.size, 100);
  }
});
for (const [config, profile] of [
  [undefined, {}],
  [".markdown-quality.json", { analyzerLimits: false }],
  [
    "other.json",
    { analyzerLimits: { maxConfigurationBytes: 512 }, maxProfileBytes: 512 },
  ],
])
  test(`virtual request counts every policy and profile observation, config=${config}`, (t) => {
    const root = consumer(
      t,
      config
        ? {
            "other.json": "{}",
            ".markdown-quality-execution.json": JSON.stringify(profile),
          }
        : {},
    );
    if (!config) unlinkSync(join(root, ".markdown-quality.json"));
    const args = [
      "check",
      "--stdin",
      "--stdin-filepath",
      "a.md",
      ...(config ? ["--config", config] : []),
      "--max-request-bytes",
    ];
    const records = receive(root, [...args, "9999"], 0, "");
    const size = (root) =>
      virtualSize(
        virtualFixture(records[0], "a.md", root, profile),
        root,
        config,
      );
    const minimum = size("/");
    const open = structuredClone(records[0]);
    requestLimit(open, minimum);
    open.stdinRequestBytes = String(minimum);
    eventState(open).accept(records.find((e) => e.type === "source"));
    if (!config)
      rejectEvidence(records, 0, ([open]) => requestLimit(open, 500));
    rejectEvidence(records, 0, ([open]) => {
      open.stdinRequestBytes = String(minimum - 1);
    });
    const actual = size(root);
    const exact = receive(root, [...args, String(actual)], 0, "");
    assert.equal(exact[0].stdinRequestBytes, String(actual));
    rejectEvidence(exact, 0, ([open]) => requestLimit(open, actual - 1));
    assert.equal(
      receive(root, [...args, String(actual - 1)], 2, "")[0].code,
      "REQUEST_LIMIT",
    );
  });
test("raw stdin includes the request ceiling in its own frame", (t) => {
  const root = consumer(t);
  const args = ["check", "--stdin", "--max-request-bytes"];
  const records = receive(root, [...args, "335"], 0, "Plain.\n");
  assert.equal(records[0].stdinRequestBytes, "335");
  rejectEvidence(records, 0, ([open]) => {
    delete open.stdinRequestBytes;
  });
  for (const bytes of ["334", "336", "0", "9007199254740992"])
    rejectEvidence(records, 0, ([open]) => {
      open.stdinRequestBytes = bytes;
    });
  assert.equal(
    receive(root, [...args, "334"], 2, "Plain.\n")[0].code,
    "REQUEST_LIMIT",
  );
  rejectEvidence(records, 0, ([open]) => {
    open.limits.find((x) => x.name === "maxRequestBytes").value = "334";
  });
});
test("runtime pointers share a whole-file identity", (t) => {
  const file = "runtime.json";
  const root = consumer(t, {
    [file]: JSON.stringify({ node: process.versions.node, python: "3.15" }),
    "p.json": JSON.stringify({
      schemaVersion: 4,
      runtimes: {
        node: { file: "./runtime.json", pointer: "/node" },
        python: { file, pointer: "/python" },
      },
    }),
  });
  const records = receive(
    root,
    ["inspect-profile", "--execution-profile", "p.json"],
    0,
  );
  assert.equal(records[1].runtimes.length, 2);
  assert.deepEqual(
    records[1].runtimes.map((r) => r.file),
    [file, file],
  );
  rejectEvidence(records, 0, (stream) => {
    stream[1].runtimes[1].sha256 = sha("changed");
  });
  rejectEvidence(records, 0, (stream) => {
    stream[1].runtimes[1].file = "p.json";
  });
});
test("prose and edit refusals on different targets may coexist before inventory", (t) => {
  const root = consumer(
    t,
    {
      "a.md": "# Cafe\u0301\n\n[Link](LICENSE#other)\n",
      "b.md": "Cafe*\u0301*\n\nCafe*\u0301*\n",
      "c.md": "[e\u0301][]\n\n[e\u0301]: a.md\n",
      LICENSE: "# Other\n",
    },
    { include: ["**/*.md", "LICENSE"] },
  );
  const records = receive(
    root,
    ["normalize", "--dry-run", "--update-links", "a.md", "b.md", "c.md"],
    1,
  );
  assert.deepEqual(
    records.filter((e) => e.type === "refusal").map((e) => [e.path, e.code]),
    [
      ["b.md", "UNREPAIRABLE_NORMALIZATION_BOUNDARY"],
      ["b.md", "UNREPAIRABLE_NORMALIZATION_BOUNDARY"],
      ["c.md", "STRUCTURE_CHANGED"],
    ],
  );
  assert.equal(records.at(-1).dependencyCount, "1");
  assert.equal(records.at(-1).backlinkCoverage.inventoriedDocuments, "0");
  rejectEvidence(records, 1, (stream) => {
    const edit = stream.find((e) => e.code === "STRUCTURE_CHANGED");
    stream.splice(-1, 0, { ...edit, code: "OVERLAPPING_EDITS" });
  });
});
test("prose planning and edit verification cannot both refuse the same target", (t) => {
  const root = consumer(t, {
    "a.md": "# Cafe\u0301\n",
    "b.md": "Cafe*\u0301*\n",
  });
  const records = receive(
    root,
    ["normalize", "--dry-run", "--update-links", "a.md", "b.md"],
    1,
  );
  for (const code of ["STRUCTURE_CHANGED", "OVERLAPPING_EDITS"])
    rejectEvidence(records, 1, (stream) => {
      const refusal = stream.find((e) => e.type === "refusal");
      assert.equal(refusal.path, "b.md");
      stream.splice(-1, 0, { ...refusal, code });
    });
});
