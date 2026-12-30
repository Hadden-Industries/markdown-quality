// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { writeFileSync, readFileSync, readdirSync } from "node:fs";
import { fixtureGit } from "./fixture-git.js";
import { consumer } from "./helpers.js";
import { rejectEvidence } from "./event-evidence.js";
import { failureFacts } from "../src/event-contract.js";
import { validateMarkdownStream } from "@hadden-industries/markdown-quality/events";

const write = ["format", "--write", "a.md", "b.md"];
function driver(root, fault = "", args = write, setup = "") {
  const path = join(root, "driver.mjs");
  writeFileSync(
    path,
    `
 import fs from "node:fs";
 import cp from "node:child_process";
 import {syncBuiltinESMExports} from "node:module";
 const rename=fs.renameSync, spawn=cp.spawn;
 let writers=0;
 cp.spawn=(file,args,...rest)=>{
   if(args[0]?.endsWith("cli-output-worker.js"))writers++;
   return spawn(file,args,...rest);
 };
 fs.renameSync=(from,to)=>{
    rename(from,to);
    if(to.endsWith("a.md")){
     ${fault}
    }
 };
 syncBuiltinESMExports();
 ${setup}
 const {main}=await import(${JSON.stringify(new URL("../src/cli.js", import.meta.url).href)});
 process.on("message",m=>{if(m==="cancel")process.emit("SIGINT");}); await main(${JSON.stringify(["--ndjson", "--request-id", "delivery", ...args])});
 fs.writeFileSync("writers.txt",String(writers));
 process.disconnect?.();
 `,
  );
  return path;
}
function run(root, fault, args, setup) {
  const child = spawnSync(
    process.execPath,
    [driver(root, fault, args, setup)],
    {
      cwd: root,
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 8388608,
    },
  );
  assert.ifError(child.error);
  return child;
}
function receive({ status, stdout, stderr }, expected) {
  assert.equal(status, expected, stderr + " " + stdout);
  assert.equal(stderr.length, 0, stderr.toString());
  return validateMarkdownStream(stdout, {
    status,
    complete: true,
    requestId: "delivery",
  });
}
const original = { "a.md": "_a_\n", "b.md": "_b_\n" };
test("oversized settled failure reserves the complete report or sends only a compact failure", (t) => {
  const root = consumer(t, { "bad.md": Buffer.of(255) });
  const args = ["format", "--write", "bad.md"];
  const full = run(root, "", args);
  assert.ok(full.stdout.length > 1024);
  assert.equal(receive(full, 2).at(-1).selectedPathCount, "1");
  const limited = run(root, "", [...args, "--max-tool-output-bytes", "1024"]);
  const records = receive(limited, 2);
  assert.equal(records.length, 1);
  assert.equal(records[0].code, "OUTPUT_LIMIT");
  assert.ok(limited.stdout.length <= 1024);
  assert.deepEqual(readFileSync(join(root, "bad.md")), Buffer.of(255));
});

// Adapted from JSON Quality v2.0.0 tests/cli-failure-resources.test.js
// controlledDeadlineClock. Fire only the command timer after dispatch.
function controlledClock(cancel = false) {
  return `      const now = performance.now.bind(performance);
      const schedule = globalThis.setTimeout;
      let advance = 0, expire;
      Object.defineProperty(performance, "now", { value: () => now() + advance });
      globalThis.setTimeout = (tick, delay, ...args) => {
        const handle = schedule(tick, delay, ...args);
        if (delay > 900000 && !expire) expire = () => {
          if (${cancel}) return process.emit("SIGINT");
          advance = 1100000;
          globalThis.clearTimeout(handle);
          tick(...args);
        };
        return handle;
      };
`;
}
for (const mode of ["format", "normalize", "check"])
  for (const cause of ["EXECUTION_TIMEOUT", "CANCELLED"])
    test(`${mode} preserves ${cause} during an outstanding request`, (t) => {
      const root = consumer(t, original);
      const args = [
        mode,
        ...(mode === "check" ? [] : ["--write"]),
        "a.md",
        "--max-check-time-ms",
        "1000000",
      ];
      const path = driver(
        root,
        "",
        args,
        `
      import { Worker } from "node:worker_threads";
      ${controlledClock(cause === "CANCELLED")}
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(...args) {
        const sent = post.apply(this, args);
        queueMicrotask(expire);
        return sent;
      };
      const launch = cp.spawn;
      cp.spawn = (file,args,...rest) => {
        const child = launch(file,args,...rest);
        if(args.some(a=>a.endsWith("execution-worker.js"))) queueMicrotask(expire);
        return child;
      };
      syncBuiltinESMExports();
    `,
      );
      const child = spawnSync(process.execPath, [path], {
        cwd: root,
        windowsHide: true,
        timeout: 30000,
      });
      assert.ifError(child.error);
      const records = receive(child, 2);
      assert.equal(records.at(-1).code, cause);
      if (mode !== "check") assert.ok(records.some((e) => e.type === "source"));
      verify(root, original["a.md"]);
    });
function verify(root, a) {
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), a);
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), original["b.md"]);
  assert.ok(!readdirSync(root).some((p) => p.endsWith(".tmp")));
}
function atPreflight(change) {
  return `
    const launch=cp.spawn;
    cp.spawn=(file,args,...rest)=>{
      const child=launch(file,args,...rest);
      if(!args[0]?.endsWith("cli-output-worker.js"))return child;
      const send=child.send.bind(child);
      child.send=(message,...other)=>{
        const sent=send(message,...other);
        if(message.bytes?.includes("write-preflight")){ ${change} }
        return sent;
      };
      return child;
    };
    syncBuiltinESMExports();
  `;
}
for (const [scope, args] of [
  ["standalone", ["a.md"]],
  ["named Git", ["a.md"]],
  ["repository", ["--preflight=repository", "a.md"]],
  ["all", ["--all"]],
])
  for (const remove of [true, false])
    test(`${scope} selected metadata at preflight delivery, removed=${remove}`, (t) => {
      const source = "_a_ [Manual](manual.pdf)\n";
      const root = consumer(t, {
        "a.md": source,
        "manual.pdf": Buffer.of(255),
      });
      if (scope !== "standalone") fixtureGit(root, "init", "-q");
      const child = run(
        root,
        "",
        ["format", "--write", ...args],
        atPreflight(remove ? 'fs.unlinkSync("manual.pdf")' : ""),
      );
      assert.equal(readdirSync(root).includes("manual.pdf"), !remove);
      const events = receive(child, remove ? 2 : 0);
      assert.ok(events.some((e) => e.type === "write-preflight"));
      assert.ok(!events.some((e) => e.type === "dependency"));
      assert.equal(events.at(-1).writtenPathCount, remove ? "0" : "1");
      if (remove) assert.equal(events.at(-1).code, "DEPENDENCY_CHANGED");
      assert.equal(
        readFileSync(join(root, "a.md"), "utf8"),
        remove ? source : "*a* [Manual](manual.pdf)\n",
      );
    });
for (const [name, change, status, all] of [
  ["unchanged", "", 0],
  ["missing", 'fs.unlinkSync("manual.pdf")', 2],
  ["ignored under --all", 'fs.unlinkSync("manual.pdf")', 2, true],
  ["replaced", 'rename("other.pdf","manual.pdf")', 2],
  ["directory replaced", 'rename("docs","hold");fs.mkdirSync("docs")', 2],
  [
    "linked directory",
    'rename("docs","hold");fs.symlinkSync("hold","docs","junction")',
    2,
  ],
  ["case changed", 'rename("manual.pdf","Manual.pdf")', 2],
  ["unrelated addition", 'fs.writeFileSync("new.pdf","")', 0],
])
  test("repository peer metadata at preflight delivery: " + name, (t) => {
    const root = consumer(t, {
      "a.md": original["a.md"],
      "peer.md": "[Manual](manual.pdf) [Docs](docs/)\n",
      "manual.pdf": Buffer.of(255),
      "other.pdf": Buffer.of(255),
      "docs/file": "",
      ...(all ? { ".gitignore": "peer.md\n" } : {}),
    });
    fixtureGit(root, "init", "-q");
    const child = run(
      root,
      "",
      [
        "format",
        "--write",
        ...(all ? ["--all"] : ["--preflight=repository", "a.md"]),
      ],
      atPreflight(change),
    );
    const events = receive(child, status);
    assert.ok(events.some((e) => e.type === "write-preflight"));
    assert.ok(!events.some((e) => e.type === "dependency"));
    if (status === 2) assert.equal(events.at(-1).code, "DEPENDENCY_CHANGED");
    assert.equal(
      readFileSync(join(root, "a.md"), "utf8"),
      status === 2 ? original["a.md"] : "*a*\n",
    );
  });
for (const scope of ["--preflight=repository", "--all", "named"]) {
  const selected = scope === "named";
  const flags = selected ? [] : [scope];
  const subject = selected ? "selected" : "peer";
  const all = scope === "--all";
  const ignore = all ? { ".gitignore": "peer.md\n" } : {};
  for (const remove of [true, false]) {
    test(`${scope} ${subject} metadata at preview shutdown, removed=${remove}`, (t) => {
      const source = selected
        ? "Cafe\u0301 [Manual](manual.pdf)\n"
        : "Cafe\u0301.\n";
      const root = consumer(t, {
        ...ignore,
        "a.md": source,
        ...(selected ? {} : { "peer.md": "[Manual](manual.pdf)\n" }),
        "manual.pdf": Buffer.of(255),
      });
      fixtureGit(root, "init", "-q");
      // Preview runs in a supervised checker. Change the asset as its
      // document workers shut down, before final input verification.
      const hook = `
        import {Worker} from "node:worker_threads";
        import {unlinkSync} from "node:fs";
        const terminate = Worker.prototype.terminate;
        Worker.prototype.terminate = function(...args) {
          Worker.prototype.terminate = terminate;
          unlinkSync("manual.pdf");
          return terminate.apply(this, args);
        };
      `;
      const child = run(
        root,
        "",
        ["normalize", "--dry-run", ...flags, ...(all ? [] : ["a.md"])],
        remove
          ? `
        const launch=cp.spawn;
        cp.spawn=(file,args,...rest)=>{
          if(args[0]?.endsWith("execution-worker.js"))
            args.unshift("--import", "data:text/javascript,${encodeURIComponent(hook)}");
          return launch(file,args,...rest);
        };
        syncBuiltinESMExports();
      `
          : "",
      );
      assert.equal(readdirSync(root).includes("manual.pdf"), !remove);
      const events = receive(child, remove ? 2 : 0);
      assert.equal(
        events.find((e) => e.type === "source" && e.path === "peer.md")
          ?.peerReason,
        selected ? undefined : all ? "git-ignored" : "preflight",
      );
      if (remove) assert.equal(events.at(-1).code, "DEPENDENCY_CHANGED");
      assert.equal(readFileSync(join(root, "a.md"), "utf8"), source);
    });
    test(`${scope} ${subject} metadata after first publication, removed=${remove}`, (t) => {
      const links = "[A](a.md) [Manual](manual.pdf)\n";
      const root = consumer(t, {
        ...original,
        ...ignore,
        ...(selected ? { "b.md": "_b_ " + links } : { "peer.md": links }),
        "manual.pdf": Buffer.of(255),
      });
      fixtureGit(root, "init", "-q");
      // Count the driver and Git metadata, including any ignore file.
      const events = receive(
        run(root, remove ? 'fs.unlinkSync("manual.pdf");' : "", [
          ...(all ? ["format", "--write"] : write),
          ...flags,
          "--max-enumerated-entries",
          all ? "8" : "7",
          "--max-read-dependency-documents",
          "1",
        ]),
        remove ? 2 : 0,
      );
      assert.deepEqual(
        events.filter((e) => e.type === "written").map((e) => e.path),
        remove ? ["a.md"] : ["a.md", "b.md"],
      );
      if (remove) {
        assert.equal(events.at(-1).code, "DEPENDENCY_CHANGED");
        assert.equal(events.at(-1).pendingPathCount, "1");
      }
      assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*a*\n");
      assert.equal(
        readFileSync(join(root, "b.md"), "utf8"),
        (remove ? "_b_" : "*b*") + (selected ? " " + links : "\n"),
      );
      assert.ok(!readdirSync(root).some((p) => p.endsWith(".tmp")));
    });
  }
}
test("a missing peer asset blocks repository preflight only", (t) => {
  const root = consumer(t, {
    "a.md": original["a.md"],
    "peer.md": "[Manual](manual.pdf)\n",
  });
  fixtureGit(root, "init", "-q");
  const args = ["format", "--write", "a.md"];
  const events = receive(run(root, "", [...args, "--preflight=repository"]), 1);
  assert.ok(
    events.some((e) => e.type === "diagnostic" && e.rule === "local-target"),
  );
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), original["a.md"]);
  receive(run(root, "", args), 0);
  assert.equal(readFileSync(join(root, "a.md"), "utf8"), "*a*\n");
});
test("reserve the complete UTF-8 write receipt including the last LF before publication", (t) => {
  const execute = (limit) => {
    const root = consumer(t, original);
    const child = run(root, "", [
      ...write,
      "--max-tool-output-bytes",
      String(limit),
    ]);
    return { root, child };
  };
  let size = 99999;
  for (let i = 0; i < 3; i++) {
    const { child } = execute(size);
    receive(child, 0);
    if (size === child.stdout.length) break;
    size = child.stdout.length;
  }
  const exact = execute(size);
  receive(exact.child, 0);
  assert.equal(exact.child.stdout.length, size);
  // Whitespace leaves both commitments intact but consumes delivery bytes.
  assert.throws(
    () =>
      validateMarkdownStream(
        Buffer.concat([Buffer.from(" "), exact.child.stdout]),
        {
          complete: true,
          status: 0,
        },
      ),
    { code: "INVALID_EVENT" },
  );
  const short = execute(size - 1);
  verify(short.root, original["a.md"]);
  assert.equal(receive(short.child, 2).at(-1).code, "OUTPUT_LIMIT");
});
for (const [name, fault, confirmed] of [
  [
    "ambiguous rename",
    'throw Object.assign(new Error("lost"),{code:"EIO"});',
    false,
  ],
  [
    "post-rename fstat",
    'fs.fstatSync=()=>{throw new Error("failed stat")}; syncBuiltinESMExports();',
    true,
  ],
  [
    "post-rename close",
    'const close=fs.closeSync;fs.closeSync=(fd)=>{close(fd);fs.closeSync=close;syncBuiltinESMExports();throw new Error("failed close")}; syncBuiltinESMExports();',
    true,
  ],
])
  test(name + " separates confirmed, uncertain and pending writes", (t) => {
    const root = consumer(t, original);
    const events = receive(run(root, fault), 2);
    verify(root, "*a*\n");
    const final = events.at(-1);
    assert.equal(final.type, "write-failure");
    assert.equal(final.uncertainPath, confirmed ? null : "a.md");
    assert.equal(final.pendingPathCount, "1");
    // As in JSON Quality v2.0.0 tests/cli-delivery.test.js, replay
    // each observed prefix with recovery for an earlier stage.
    rejectEvidence(events, 2, (stream) => {
      Object.assign(stream.at(-1), failureFacts(final.code, "analysis"));
    });
    assert.deepEqual(
      events.filter((e) => e.type === "written").map((e) => e.path),
      confirmed ? ["a.md"] : [],
    );
    if (confirmed) {
      rejectEvidence(
        events,
        2,
        (stream) => {
          stream.splice(1, 0, {
            schemaVersion: 1,
            requestId: stream[0].requestId,
            type: "omission",
            path: "c.md",
            reason: "excluded",
            pattern: "c.md",
            matchedPath: "c.md",
          });
          stream.find((e) => e.type === "write-preflight").omittedPathCount =
            stream.at(-1).omittedPathCount = "1";
        },
        ["a.md", "b.md", "c.md"],
      );
      rejectEvidence(events, 2, (stream) => {
        stream[0].limits.find(
          (item) => item.name === "maximumWritePaths",
        ).value = "1";
      });
    }
  });
test("a failed anchor publication retains the completed backlink inventory", (t) => {
  const root = consumer(t, { "a.md": "# Cafe\u0301\n" });
  const events = receive(
    run(
      root,
      'fs.fstatSync=()=>{throw new Error("failed stat")}; syncBuiltinESMExports();',
      ["normalize", "--write", "--update-links", "a.md"],
    ),
    2,
  );
  assert.equal(events.at(-1).writtenPathCount, "1");
  assert.equal(events.at(-1).backlinkCoverage.inventoriedDocuments, "1");
  rejectEvidence(events, 2, (stream) => {
    stream.at(-1).backlinkCoverage = null;
  });
});
for (const after of [false, true])
  test(
    "a broken sink stops publication " +
      (after ? "after one rename" : "before preflight"),
    async (t) => {
      const root = consumer(t, original);
      const fault = after
        ? `
 process.send("renamed");
 const until=Date.now()+10000;
 while(!fs.existsSync("release")&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
 `
        : "";
      const child = spawn(process.execPath, [driver(root, fault)], {
        cwd: root,
        windowsHide: true,
        timeout: 30000,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      const closed = once(child, "close");
      let prefix = "",
        error = "";
      child.stderr.on("data", (chunk) => (error += chunk));
      if (after) {
        child.stdout.on("data", (chunk) => (prefix += chunk));
        await once(child, "message");
      }
      child.stdout.destroy();
      if (after) writeFileSync(join(root, "release"), "");
      const [status] = await closed;
      assert.equal(status, 2, error);
      verify(root, after ? "*a*\n" : original["a.md"]);
      if (after) {
        assert.match(prefix, /write-preflight/u);
        assert.match(error, /a\.md/u);
        assert.match(error, /pending.*1/iu);
        assert.ok(!error.includes(root));
      }
      assert.equal(readFileSync(join(root, "writers.txt"), "utf8"), "2");
    },
  );
test("many records share one supervised output worker", (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 400 }, (_, i) => [`source${i}.md`, "# Heading\n"]),
  );
  const root = consumer(t, files);
  const child = run(root, "", ["inspect", ...Object.keys(files)]);
  const events = receive(child, 0);
  assert.equal(events.filter((e) => e.type === "source").length, 400);
  assert.ok(child.stdout.length > 65536);
  assert.equal(readFileSync(join(root, "writers.txt"), "utf8"), "1");
});

test("an unconsumed preflight is cancelled under its deadline before editing", async (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 220 }, (_, i) => [`source${i}.md`, "_a_\n"]),
  );
  const root = consumer(t, files);
  const path = driver(root, "", [
    "format",
    "--write",
    ...Object.keys(files),
    "--max-check-time-ms",
    "30000",
  ]);
  // Enlarge every event independently of the source and filesystem limits.
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      '"delivery"',
      JSON.stringify("é".repeat(1000)),
    ),
  );
  const child = spawn(process.execPath, [path], {
    cwd: root,
    windowsHide: true,
    timeout: 40000,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let error = "";
  child.stderr.on("data", (chunk) => (error += chunk));
  const exited = once(child, "exit");
  await once(child.stdout, "readable");
  // A full pipe must not keep the parent from handling cancellation on Windows.
  child.send("cancel");
  const [status] = await exited;
  child.stdout.destroy();
  assert.equal(status, 2, error);
  assert.match(error, /CANCELLED/u);
  for (const file of Object.keys(files))
    assert.equal(readFileSync(join(root, file), "utf8"), files[file]);
});
for (const fault of ["stall", "exit"])
  test(
    "a writer " + fault + " after its last ack fails the invocation",
    (t) => {
      const root = consumer(t, original);
      const path = driver(root, "", [
        "inspect",
        "a.md",
        "--cleanup-timeout-ms",
        "500",
      ]);
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          "return spawn(file,args,...rest);",
          `
 const child=spawn(file,args,...rest);
 if(!args[0]?.endsWith("cli-output-worker.js"))return child;
 const send=child.send.bind(child);
 child.send=(message,...other)=>{
 if(message.end){
 if("${fault}"==="stall")return true;
 child.kill();
 return true;
 }
 return send(message,...other);
 };
 return child;`,
        ),
      );
      const child = spawnSync(process.execPath, [path], {
        cwd: root,
        windowsHide: true,
        timeout: 4000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 2, child.stderr.toString());
      assert.ok(child.stdout.toString().includes("inspection-terminal"));
    },
  );
for (const timeout of ["500", "5000", "null"])
  test("physical shutdown recovery shares cleanup " + timeout, (t) => {
    const root = consumer(t, original);
    const stall = timeout === "500";
    const path = driver(
      root,
      "",
      [
        ...write,
        "--cleanup-timeout-ms",
        timeout,
        "--max-tool-output-bytes",
        "null",
      ],
      `
      const launch = cp.spawn;
      cp.spawn = (file,args,...rest) => {
        const child = launch(file,args,...rest);
        if (!args[0]?.endsWith("cli-output-worker.js") || args[1] !== "stdout") return child;
        const send = child.send.bind(child);
        child.send = (message,...other) => {
          if (!message.end) return send(message,...other);
          if (!${stall}) child.kill();
          return true;
        };
        return child;
      };
      syncBuiltinESMExports();
    `,
    );
    const child = spawnSync(process.execPath, [path], {
      cwd: root,
      windowsHide: true,
      timeout: 30000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 2, child.stderr.toString());
    const records = validateMarkdownStream(child.stdout, {
      status: 0,
      complete: true,
      requestId: "delivery",
    });
    assert.equal(records.at(-1).writtenPathCount, "2");
    for (const file of Object.keys(original))
      assert.notEqual(readFileSync(join(root, file), "utf8"), original[file]);
    assert.equal(
      readFileSync(join(root, "writers.txt"), "utf8"),
      stall ? "1" : "2",
    );
    if (stall) assert.equal(child.stderr.length, 0);
    else assert.match(child.stderr.toString(), /Confirmed: \["a.md","b.md"\]/u);
  });
test("stdout and stderr share actual UTF-8 bytes through failure delivery", (t) => {
  const root = consumer(t);
  const path = join(root, "both.mjs");
  writeFileSync(
    path,
    `
 import {createDelivery} from ${JSON.stringify(new URL("../src/cli-streams.js", import.meta.url).href)};
 const output=createDelivery({maxOutputBytes:5});
 try{
   await output.write(process.stderr,"é");
   await output.write(process.stdout,"ok\\n");
   await output.write(process.stderr,"!",true);
 }catch(error){if(error.code!=="OUTPUT_LIMIT")throw error;process.exitCode=2;}
 finally{await output.close();}
 `,
  );
  const child = spawnSync(process.execPath, [path], {
    cwd: root,
    windowsHide: true,
    timeout: 10000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 2);
  assert.equal(child.stdout.toString(), "ok\n");
  assert.equal(child.stderr.toString(), "é");
});
for (const ack of [1, 2])
  test(
    "a concurrent target edit at acknowledgement " +
      ack +
      " stops the next write",
    (t) => {
      const root = consumer(t, original);
      const path = driver(root);
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          "return spawn(file,args,...rest);",
          `
 const child=spawn(file,args,...rest);
 if(args[0]?.endsWith("cli-output-worker.js"))
 child.on("message",m=>{if(m.id===${ack})fs.writeFileSync("b.md","Concurrent.\\n");});
 return child;`,
        ),
      );
      const events = receive(
        spawnSync(process.execPath, [path], {
          cwd: root,
          windowsHide: true,
          timeout: 30000,
        }),
        2,
      );
      assert.equal(events.at(-1).writtenPathCount, String(ack - 1));
      assert.equal(events.at(-1).pendingPathCount, String(3 - ack));
      assert.equal(
        readFileSync(join(root, "a.md"), "utf8"),
        ack === 1 ? original["a.md"] : "*a*\n",
      );
      assert.equal(readFileSync(join(root, "b.md"), "utf8"), "Concurrent.\n");
    },
  );
for (const ack of [1, 2])
  test(
    "unexpected worker close at acknowledgement " + ack + " stops publication",
    (t) => {
      const root = consumer(t, original);
      const path = driver(root);
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          "return spawn(file,args,...rest);",
          `
 const child=spawn(file,args,...rest);
 if(args[0]?.endsWith("cli-output-worker.js")&&args[1]==="stdout"){
 // Deliver the last acknowledgement immediately before the real close.
 const emit=child.emit.bind(child);
 child.emit=(name,...args)=>{
 if(name==="message"&&args[0]?.id===${ack}){
 child.prependOnceListener("close",()=>emit(name,...args));
 child.kill();
 return true;
 }
 return emit(name,...args);
 };
 }
 return child;`,
        ),
      );
      const child = spawnSync(process.execPath, [path], {
        cwd: root,
        windowsHide: true,
        timeout: 10000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 2);
      assert.match(
        child.stdout.toString(),
        ack === 1 ? /write-preflight/u : /"written"/u,
      );
      verify(root, ack === 1 ? original["a.md"] : "*a*\n");
    },
  );
function ambiguousRename(t, flags) {
  const root = consumer(t, {
    "0\u2028.md": "_first_\n",
    "1\u202ea.md": "_a_\n",
    "b.md": "_b_\n",
  });
  const path = driver(
    root,
    'throw Object.assign(new Error("lost"),{code:"EIO"});',
    ["format", "--write", ...flags, "0\u2028.md", "1\u202ea.md", "b.md"],
  );
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      '"--ndjson","--request-id","delivery",',
      "",
    ),
  );
  return { root, path };
}
for (const limit of [null, 4096, 96, 85, 84, 52, 51, 40, 39])
  test("human ambiguous rename with output allowance " + limit, (t) => {
    const { root, path } = ambiguousRename(
      t,
      limit === null
        ? []
        : ["--quiet", "--max-tool-output-bytes", String(limit)],
    );
    const child = spawnSync(process.execPath, [path], {
      cwd: root,
      windowsHide: true,
      timeout: 10000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 2);
    assert.equal(readFileSync(join(root, "0\u2028.md"), "utf8"), "*first*\n");
    assert.equal(readFileSync(join(root, "1\u202ea.md"), "utf8"), "*a*\n");
    assert.equal(readFileSync(join(root, "b.md"), "utf8"), "_b_\n");
    assert.equal(child.stdout.length, 0);
    const effects =
      'Filesystem effects. Pending: 1. Uncertain: "1\\u202ea.md". Confirmed: ["0\\u2028.md"].\n';
    if (limit !== null) assert.ok(child.stderr.length <= limit);
    const named = 'Confirmed: 1. Pending: 1. Uncertain: "1\\u202ea.md".\n';
    const counts = "Confirmed: 1. Pending: 1. Uncertain: 1.\n";
    if (limit === null || limit === 4096) {
      assert.ok(child.stderr.length > Buffer.byteLength(effects));
      assert.ok(child.stderr.toString().endsWith(effects));
    } else
      assert.equal(
        child.stderr.toString(),
        limit >= 85 ? effects : limit >= 52 ? named : limit >= 40 ? counts : "",
      );
    assert.equal(
      readFileSync(join(root, "writers.txt"), "utf8"),
      limit === 39 ? "0" : "1",
    );
    assert.doesNotMatch(child.stderr.toString(), /[\u2028\u202e]/u);
  });
test("a broken recovery pipe never starts a second writer", async (t) => {
  const { root, path } = ambiguousRename(t, [
    "--quiet",
    "--max-tool-output-bytes",
    "96",
  ]);
  const child = spawn(process.execPath, [path], {
    cwd: root,
    windowsHide: true,
    timeout: 10000,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = once(child, "close");
  child.stderr.destroy();
  assert.deepEqual(await closed, [2, null]);
  assert.equal(readFileSync(join(root, "writers.txt"), "utf8"), "1");
  assert.equal(readFileSync(join(root, "b.md"), "utf8"), "_b_\n");
});
// Adapted from JSON Quality v2.0.0 tests/cli-failure-resources.test.js.
// Markdown's settled failures use cleanupTimeoutMs even with unlimited analysis.
for (const args of [
  ["format", "--write"],
  ["check"],
  ["normalize", "--dry-run"],
])
  for (const duration of ["500", "null"])
    test(
      "unread settled failure for " +
        args.join(" ") +
        " honors cleanup " +
        duration,
      async (t) => {
        const files = Object.fromEntries(
          Array.from({ length: 400 }, (_, i) => [
            "f" + i + ".md",
            i ? "_a_\n" : Buffer.of(255),
          ]),
        );
        const root = consumer(t, files);
        const path = driver(root, "", [
          ...args,
          ...Object.keys(files),
          "--max-check-time-ms",
          "null",
          "--cleanup-timeout-ms",
          duration,
        ]);
        writeFileSync(
          path,
          readFileSync(path, "utf8").replace(
            '"delivery"',
            JSON.stringify("\u754C".repeat(1000)),
          ),
        );
        // Finite cleanup can expire before the output worker writes a byte.
        const began = performance.now();
        const child = spawn(process.execPath, [path], {
          cwd: root,
          windowsHide: true,
          timeout: 10000,
          stdio: ["ignore", "pipe", "pipe"],
        });
        child.stderr.resume();
        const exited = once(child, "exit");
        const closed = once(child, "close");
        try {
          if (duration === "null") {
            await once(child.stdout, "readable");
            const chunk = child.stdout.read();
            assert.match(String(chunk), /"selection"/u);
            await new Promise((done) => setTimeout(done, 1500));
            assert.equal(child.exitCode, null);
            const chunks = [chunk];
            for await (const bytes of child.stdout) chunks.push(bytes);
            const records = validateMarkdownStream(Buffer.concat(chunks), {
              status: 2,
              complete: true,
              requestId: "\u754C".repeat(1000),
            });
            assert.equal(records.at(-1).code, "INVALID_UTF8");
          } else child.stdout.pause();
          const [status, signal] = await exited;
          if (duration !== "null") {
            child.stdout.resume();
            assert.ok(
              performance.now() - began < 4000,
              "settled delivery did not stop on its finite cleanup budget",
            );
            await closed;
          }
          assert.equal(signal, null);
          assert.equal(status, 2);
        } finally {
          child.stdout.destroy();
          if (child.exitCode === null) child.kill();
          await closed;
        }
        assert.equal(readFileSync(join(root, "f1.md"), "utf8"), "_a_\n");
      },
    );

// Synchronous faults starve the timer deliberately. Count forbidden work
// separately because even a late timeout can leave the destination unchanged.
function expireDuringProse(first, later) {
  return `
 const normalize=String.prototype.normalize;
 String.prototype.normalize=function(...args){
 if(this===${JSON.stringify(first)})advance=1100000;
 if(this===${JSON.stringify(later)}&&advance)late++;
 return normalize.apply(this,args);
 };`;
}
const expireDuringRead = `
 const open=fs.openSync;
 fs.openSync=(file,...args)=>{
 if(String(file).endsWith("a.md"))advance=1100000;
 if(String(file).endsWith("b.md")&&advance)late++;
 return open(file,...args);
 };`;

for (const [phase, args, setup, git] of [
  [
    "NFC planning",
    ["normalize", "--write", "a.md", "b.md"],
    expireDuringProse("a", "b"),
  ],
  [
    "NFC units",
    ["normalize", "--write", "units.md"],
    expireDuringProse("first", "later"),
  ],
  [
    "replacement staging",
    write,
    `
 const sync=fs.fsyncSync;
 fs.fsyncSync=(...args)=>{sync(...args);queueMicrotask(expire);};`,
  ],
  [
    "directory inventory",
    ["format", "--write", "--all"],
    `
 const open=fs.opendirSync;
 fs.opendirSync=(...args)=>{
 const dir=open(...args);
 const close=dir.closeSync.bind(dir);
 dir.closeSync=()=>{close();advance=1100000};
 return dir;
 };
 const git=cp.spawnSync;
 cp.spawnSync=(...args)=>{if(advance)late++;return git(...args)};`,
    true,
  ],
  [
    "Git boundary timeout",
    write,
    `
 const git=cp.spawnSync;
 cp.spawnSync=(...args)=>{
 if(!args[1].includes("rev-parse"))return git(...args);
 if(args[2].timeout<=0||args[2].timeout>1000000)throw Error("missing aggregate timeout");
 advance=1100000;
 return {error:{code:"ETIMEDOUT"}};
 };`,
    true,
  ],
  ["forward reads", ["format", "--write", "links.md"], expireDuringRead],
  [
    "reverse reads",
    ["normalize", "--write", "--update-links", "heading.md"],
    expireDuringRead,
  ],
])
  test("aggregate expiry stops " + phase, (t) => {
    const data = {
      ...original,
      "heading.md": "# Cafe\u0301\n",
      "units.md": "first\n\nlater\n",
      "links.md": "[A](a.md#a) [B](b.md#b)\n",
    };
    const root = consumer(t, data);
    if (git) fixtureGit(root, "init", "-q");
    const path = driver(
      root,
      "",
      [...args, "--max-check-time-ms", "1000000", "--max-git-time-ms", "null"],
      `
 ${controlledClock()}
 let late=0;
 ${setup}
 syncBuiltinESMExports();
 process.on("exit",()=>fs.writeFileSync("late.txt",String(late)));
 `,
    );
    const child = spawnSync(process.execPath, [path], {
      cwd: root,
      windowsHide: true,
      timeout: 30000,
    });
    assert.ifError(child.error);
    const events = receive(child, 2);
    assert.equal(events.at(-1).code, "EXECUTION_TIMEOUT");
    if (phase === "replacement staging") {
      assert.equal(events.at(-1).pendingPathCount, "2");
      assert.equal(events.at(-1).writtenPathCount, "0");
    }
    assert.equal(readFileSync(join(root, "late.txt"), "utf8"), "0");
    verify(root, original["a.md"]);
    for (const [member, source] of Object.entries(data))
      assert.equal(readFileSync(join(root, member), "utf8"), source);
  });
