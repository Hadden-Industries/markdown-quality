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

test("dispatch starts long suites ahead of lexical predecessors and preserves remaining order", (t) => {
  const files = [
    "test/z.test.js",
    "test/a.test.js",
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
  const expected = [files[3], files[2], files[0], files[1]];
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
    "test/a.test.js": failing,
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
