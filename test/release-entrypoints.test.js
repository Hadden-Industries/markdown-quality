// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { entryWorld } from "./release-entry-fixture.mjs";
import { budgets } from "../scripts/qualification-budgets.js";
import { collectWriterHistory } from "../scripts/release-history.js";
import { verifyOwnerTagSignature } from "../scripts/release-signature.js";

const passed = (result) => assert.equal(result.status, 0, result.stderr);

test("cold current staging refuses a historical native candidate before contacting npm", (t) => {
  const f = entryWorld(t, "stage");
  const result = f.entry("stage-release-package.js", [
    "core",
    f.bundle,
    join(f.job, "staging-journal"),
  ]);
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /Current staging requires the core-only release/u,
  );
  assert.deepEqual(f.state().requests, []);
});

for (const advanced of [false, true])
  test(`cold v4 staging ${advanced ? "refuses when main advances during registry checks" : "stages after validating current main"}`, (t) => {
    const f = entryWorld(t, "stage", undefined, { coreStage: true });
    const stagingJournal = join(f.job, "staging-journal");
    const main = "git/ref/heads/main";
    assert.equal(f.state().routes[main].object.sha, f.env.GITHUB_SHA);
    if (advanced)
      f.change((state) => {
        state.advanceMainAtRegistryRead = "f".repeat(40);
      });
    const result = f.entry("stage-release-package.js", [
      "core",
      f.bundle,
      stagingJournal,
    ]);
    if (advanced) {
      assert.notEqual(result.status, 0, result.stderr);
      assert.match(result.stderr, /Default branch advanced after admission/u);
      assert.deepEqual(f.state().requests, []);
      assert.equal(existsSync(stagingJournal), false);
    } else {
      passed(result);
      assert.deepEqual(
        f.state().requests.map(({ operation }) => operation),
        ["stage"],
      );
    }
    const { calls } = f.state();
    const refRead = calls.findIndex(({ args }) =>
      args[1]?.endsWith(`/${main}`),
    );
    const registryRead = calls.findIndex(({ args }) => args[3] === "dist-tags");
    const githubRead = calls.findIndex(({ args }) =>
      args[1]?.endsWith("/releases/latest"),
    );
    assert.ok(
      registryRead >= 0 && githubRead > registryRead && refRead > githubRead,
    );
    if (!advanced) {
      const stage = calls.findIndex(({ args }) => args[1] === "stage");
      assert.equal(stage, refRead + 1);
    }
  });

test("cold v4 staging refuses a different protected controller version", (t) => {
  const f = entryWorld(t, "stage", undefined, { coreStage: true });
  f.change((state) => {
    state.historicalController.version = "5.0.0";
  });
  const result = f.entry("stage-release-package.js", [
    "core",
    f.bundle,
    join(f.job, "staging-journal"),
  ]);
  assert.notEqual(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /Fresh release subject must match the protected controller version/u,
  );
  assert.deepEqual(f.state().requests, []);
});

test("cold current archival keeps historical releases read-only", (t) => {
  const f = entryWorld(t, "archive");
  const qualification = join(f.job, "qualification.json");
  writeFileSync(qualification, JSON.stringify(f.qualified, null, 2) + "\n");
  const observed = f.entry("github-release.js", [
    qualification,
    f.bundle,
    join(f.job, "archive-journal"),
  ]);
  assert.notEqual(observed.status, 0);
  assert.match(
    observed.stderr,
    /Current archival requires the core-only release/u,
  );
  assert.deepEqual(f.state().requests, []);
});

test("current writer admission verifies the exact signed owner intent", async (t) => {
  const f = entryWorld(t, "stage");
  const { signerPolicy } = f.state();
  const observe = (policy) => {
    const { routes } = f.state();
    return collectWriterHistory({
      env: { ...f.env, OPERATION_SHA: f.env.REVIEW_SHA },
      requireIntent: true,
      ...(policy && {
        verifyIntent: (tag) => verifyOwnerTagSignature(tag, policy),
      }),
      gh: ([command, endpoint]) => {
        assert.equal(command, "api");
        const route = endpoint.slice(
          `repos/${f.env.GITHUB_REPOSITORY}/`.length,
        );
        assert.ok(
          Object.hasOwn(routes, route),
          "Unexpected provider route " + route,
        );
        return JSON.stringify(routes[route]);
      },
    });
  };
  assert.deepEqual((await observe(signerPolicy)).writers, []);
  await assert.rejects(observe(), /ssh-keygen failed/u);
  f.change((state) => {
    state.routes[`git/tags/${"e".repeat(40)}`].verification.payload +=
      "tampered";
  });
  await assert.rejects(observe(signerPolicy), /ssh-keygen failed/u);
  assert.deepEqual(f.state().requests, []);
});

test("public tuple wrapper hands retained origins to its native qualifier under the registry deadline", (t) => {
  const f = entryWorld(t, "archive");
  const origins = JSON.parse(
    readFileSync(join(f.input, "publication-origins.json")),
  );
  Object.assign(origins, {
    schemaVersion: 2,
    controlSource: f.qualified.source,
    run: "901",
    attempt: "2",
  });
  origins.recovery = {
    run: "900",
    attempt: "1",
    originsSha256: "b".repeat(64),
  };
  writeFileSync(
    join(f.input, "continuation.json"),
    JSON.stringify({ schemaVersion: 2, origins }),
  );
  passed(
    f.entry("verify-public-tuple.js", [f.input, join(f.job, "report.json")]),
  );
  const handoff = f.state().qualifierHandoff;
  assert.equal(handoff.timeout, budgets.registry);
  assert.equal(handoff.candidate, String(origins.candidateRun));
  for (const [flag, value] of [
    ["--publication-source", origins.controlSource],
    ["--publication-run", origins.run],
    ["--publication-attempt", origins.attempt],
    ["--recovery-run", "900"],
    ["--recovery-origins-sha256", "b".repeat(64)],
  ])
    assert.equal(handoff.args[handoff.args.indexOf(flag) + 1], value);
  assert.equal(f.state().requests.length, 0);
});

test("local dispatch CLI checks the exact request before a workflow can be dispatched", (t) => {
  const f = entryWorld(t, "archive");
  const path = join(f.job, "dispatch.json");
  const request = {
    ref: "main",
    inputs: {
      "review-json": f.env.REVIEW_JSON,
      "acceptance-json": f.env.ACCEPTANCE_JSON,
      "preflight-json": "",
    },
  };
  writeFileSync(path, JSON.stringify(request));
  passed(f.entry("release-decision-transport.js", [path]));
  request.inputs["preflight-json"] = '"'.repeat(33000);
  writeFileSync(path, JSON.stringify(request));
  const rejected = f.entry("release-decision-transport.js", [path]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Combined owner inputs/u);
  assert.equal(f.state().requests.length, 0);
});
