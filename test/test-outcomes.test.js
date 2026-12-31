// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { consumer, fixtureCommandTimeoutMs } from "./helpers.js";

const runner = fileURLToPath(
  new URL("../scripts/test-outcomes.js", import.meta.url),
);

function dispatch(t, fixtures, entry = runner) {
  const cwd = consumer(t, { "package.json": '{"type":"module"}', ...fixtures });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [entry, ...Object.keys(fixtures)],
    {
      cwd,
      env,
      windowsHide: true,
      encoding: "utf8",
      timeout: fixtureCommandTimeoutMs,
    },
  );
  assert.ifError(result.error);
  return {
    ...result,
    events: result.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  };
}

const candidate = "test/candidate.test.js";
const privateDirectory = "test/private-directory.test.js";

test("dispatch isolates Windows PowerShell suites before prioritized work and preserves remaining order", (t) => {
  const files = [
    "test/z.test.js",
    privateDirectory,
    "test/a.test.js",
    "test/sentence-layout.test.js",
    candidate,
    "test/performance-observer.test.js",
    "test/sentence-visible-text.test.js",
  ];
  const result = dispatch(
    t,
    Object.fromEntries(
      files.map((file) => [
        file,
        `import test from "node:test"; test("inside ${file}", () => {});`,
      ]),
    ),
  );
  assert.equal(result.status, 0, result.stderr);
  const priority = [files[6], files[5], files[3]];
  const expected =
    process.platform === "win32"
      ? [privateDirectory, candidate, ...priority, files[0], files[2]]
      : [...priority, files[0], privateDirectory, files[2], candidate];
  assert.deepEqual(
    result.events
      .filter(
        (event) => event.type === "test:dequeue" && files.includes(event.name),
      )
      .map((event) => event.name),
    expected,
  );
  assert.deepEqual(
    result.events
      .filter((event) => event.type === "test:pass")
      .map((event) => event.name),
    expected.map((file) => "inside " + file),
  );
});

test("dispatch retains a failed suite despite a later pass and accepts a failing TODO", (t) => {
  const failing =
    'import test from "node:test"; test("failure", () => { throw Error("failed"); });';
  const result = dispatch(t, {
    [candidate]: failing,
    "test/b.test.js": 'import test from "node:test"; test("pass", () => {});',
  });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(
    result.events
      .filter((event) => ["test:pass", "test:fail"].includes(event.type))
      .map((event) => event.name),
    ["failure", "pass"],
  );
  const todo = dispatch(t, {
    "test/a.test.js": failing.replace("test(", "test.todo("),
  });
  assert.equal(todo.status, 0, todo.stderr);
  assert.ok(
    todo.events.some((event) => event.type === "test:fail" && event.todo),
  );
});

test("a failing TODO cannot hide a late uncaught exception in the file", (t) => {
  const result = dispatch(t, {
    "test/a.test.js": `import test from "node:test";
      await test.todo("known", () => { throw Error("todo"); });
      setImmediate(() => { throw Error("late"); });`,
    "test/b.test.js": 'import test from "node:test"; test("pass", () => {});',
  });
  assert.ok(result.events.some((event) => event.todo));
  assert.match(result.stdout + result.stderr, /late/u);
  assert.equal(result.status, 1, result.stderr);
});

test("dispatch requires a successful aggregate and bounds Windows concurrency", (t) => {
  const cwd = consumer(t, {
    "summaries.cjs": `const test = require("node:test");
      const os = require("node:os");
      const { Readable } = require("node:stream");
      os.availableParallelism = () => Number(process.env.CPUS);
      const groups = JSON.parse(process.env.SUMMARIES);
      let sharedSignal;
      test.run = ({ files, concurrency, isolation, signal }) => {
        sharedSignal ??= signal;
        if (!signal || sharedSignal !== signal || isolation !== "process") throw Error("run options");
        console.error(JSON.stringify([files, concurrency]));
        const events = new Readable({ objectMode: true, read() {} });
        queueMicrotask(() => {
          const summaries = groups.shift();
          if (summaries === "interrupt") process.emit("SIGINT");
          else for (const summary of summaries)
            events.emit("test:summary", summary);
          events.push(null);
        });
        return events;
      };`,
  });
  const pass = { file: "a.test.js", success: true };
  const complete = [pass, { success: true }];
  const failed = [pass, { success: false }];
  function check(files, summaries, calls, status, cpus = 12, frozen = "") {
    const env = {
      ...process.env,
      CPUS: String(cpus),
      MARKDOWN_QUALITY_FROZEN_ARCHIVES: frozen,
      SUMMARIES: JSON.stringify(summaries),
    };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(
      process.execPath,
      ["--require", "./summaries.cjs", runner, ...files],
      {
        cwd,
        env,
        windowsHide: true,
        encoding: "utf8",
        timeout: fixtureCommandTimeoutMs,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    assert.deepEqual(
      result.stderr
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line)),
      calls,
    );
  }
  const ordinary = [pass.file];
  for (const [cpus, frozen, summaries, ceiling, status] of [
    [12, "", [pass], 7, 2],
    [12, "archives", complete, 5, 0],
    [4, "", failed, 3, 1],
    [1, "archives", [{ ...pass, success: false }, { success: true }], 1, 1],
  ]) {
    check(
      ordinary,
      [summaries],
      [[ordinary, process.platform === "win32" ? ceiling : true]],
      status,
      cpus,
      frozen,
    );
  }
  const mixed = [candidate, pass.file, privateDirectory];
  if (process.platform !== "win32") {
    check(mixed, [complete], [[mixed, true]], 0);
    return;
  }
  const serial = [[candidate, privateDirectory], 1];
  const calls = [serial, [ordinary, 7]];
  check([candidate], [complete], [[[candidate], 1]], 0);
  check(
    [pass.file, privateDirectory],
    [complete, complete],
    [
      [[privateDirectory], 1],
      [ordinary, 5],
    ],
    0,
    12,
    "archives",
  );
  check(mixed, [failed, complete], calls, 1);
  check(mixed, [complete, failed], calls, 1);
  check(mixed, [[pass], complete], calls, 2);
  check(mixed, [complete, [pass]], calls, 2);
  check(mixed, ["interrupt"], [serial], 2);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  const windows = process.platform === "win32";
  test(`dispatch cancels active workers on ${windows ? "simulated " : ""}${signal}`, async (t) => {
    const cwd = consumer(t, {
      "waiting.test.mjs": `import test from "node:test";
        setTimeout(() => process.exit(9), 15000).unref();
        test("worker " + process.pid, () => new Promise(() => setInterval(() => {}, 1000)));`,
      // Windows kill() terminates the runner without delivering a JS signal.
      "interrupt.mjs": `if (process.argv[1] === ${JSON.stringify(runner)})
        process.stdin.once("data", () => {
          process.stdin.pause();
          if (!process.emit("${signal}")) process.exit(9);
        });`,
    });
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const args = windows ? ["--import", "./interrupt.mjs"] : [];
    const child = spawn(
      process.execPath,
      [...args, runner, "waiting.test.mjs"],
      {
        cwd,
        env,
        windowsHide: true,
        timeout: 10000,
        killSignal: "SIGKILL",
      },
    );
    const closed = new Promise((resolve) => child.once("close", resolve));
    let diagnostic = "";
    child.stderr.on("data", (bytes) => {
      diagnostic += bytes;
    });
    let worker;
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        const event = JSON.parse(line);
        if (event.type !== "test:dequeue" || !/^worker \d+$/u.test(event.name))
          continue;
        worker = Number(event.name.slice(7));
        if (windows) child.stdin.end("interrupt");
        else child.kill(signal);
      }
      const code = await closed;
      assert.ok(worker, diagnostic);
      assert.throws(() => process.kill(worker, 0), { code: "ESRCH" });
      assert.equal(code, 2, diagnostic);
    } finally {
      child.kill("SIGKILL");
      await closed;
    }
  });
}

test("dispatch via a linked directory propagates a child exiting before completion", (t) => {
  const alias = join(consumer(t), "scripts");
  symlinkSync(
    dirname(runner),
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const result = dispatch(
    t,
    { "test/a.test.js": "process.exit(7);" },
    join(alias, "test-outcomes.js"),
  );
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.events.some((event) => event.type === "test:fail"));
});

test("native test progress is observable before a test can finish", async (t) => {
  const root = consumer(t);
  const fixture = join(root, "waiting.test.mjs");
  const unlock = join(root, "continue");
  writeFileSync(
    fixture,
    `import test from "node:test";
    import { existsSync } from "node:fs";
    import { setTimeout } from "node:timers/promises";
    test("waiting for parent", { timeout: 4000 }, async (t) => {
      while (!existsSync(${JSON.stringify(unlock)}))
        await setTimeout(10, undefined, { signal: t.signal });
    });`,
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(
    process.execPath,
    [
      "--test",
      "--test-reporter=" +
        new URL("../scripts/test-outcomes.js", import.meta.url).href,
      fixture,
    ],
    { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], timeout: 5000 },
  );
  const closed = new Promise((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );
  let diagnostic = "";
  child.stderr.on("data", (bytes) => {
    diagnostic = (diagnostic + bytes).slice(-2000);
  });
  const events = [];
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const event = JSON.parse(line);
      events.push(event);
      if (
        event.type === "test:dequeue" &&
        event.name === "waiting for parent"
      ) {
        // This marker unlocks completion. Buffered outcome-only reporting cannot
        // reach it, and the diagnostic subprocess deadline fails the test.
        writeFileSync(unlock, "continue\n");
      }
    }
    const result = await closed;
    assert.equal(result.code, 0, diagnostic + JSON.stringify(events));
    assert.ok(
      events.some(
        (event) =>
          event.type === "test:dequeue" && event.name === "waiting for parent",
      ),
    );
    assert.ok(
      events.some(
        (event) =>
          event.type === "test:pass" && event.name === "waiting for parent",
      ),
    );
  } finally {
    child.kill();
    await closed;
  }
});

test("native failure diagnostics retain throwing frames and error metadata", (t) => {
  const root = consumer(t);
  const fixture = join(root, "failure.test.mjs");
  writeFileSync(
    fixture,
    `import test from "node:test";
    function innerFailure() {
      throw Object.assign(new Error("outer diagnostic", { cause: new Error("inner cause") }), {
        code: "FIXTURE_FAILURE", actual: 7, expected: 8,
      });
    }
    test("throws inside helper", () => innerFailure());`,
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=" +
        new URL("../scripts/test-outcomes.js", import.meta.url).href,
      fixture,
    ],
    { env, windowsHide: true, encoding: "utf8", timeout: 5000 },
  );
  assert.equal(result.status, 1, result.stderr);
  const events = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const failure = events.find((event) => event.type === "test:fail");
  assert.equal(failure.failure, "outer diagnostic");
  assert.equal(
    Object.hasOwn(failure, "stack"),
    false,
    "Compared outcomes must stay independent of call stacks",
  );
  const diagnostic = events
    .filter((event) => event.type === "test:diagnostic")
    .map((event) => event.message)
    .join("\n");
  for (const expected of [
    /innerFailure/u,
    /failure\.test\.mjs:\d+:\d+/u,
    /FIXTURE_FAILURE/u,
    /inner cause/u,
    /actual: 7/u,
    /expected: 8/u,
  ])
    assert.match(diagnostic, expected);
});
