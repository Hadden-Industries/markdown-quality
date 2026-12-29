// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { consumer } from "./helpers.js";
import { observe, readObservations } from "../scripts/calibrate-workloads.mjs";
import { hash } from "../scripts/release-bytes.js";
import { defaultReconciliationInventory } from "../src/documents.js";
import { parse } from "yaml";
import { checkWorkflows } from "../scripts/check-workflows.js";
import { candidateJobNames } from "../scripts/node-matrix.js";
import { windowsRunner } from "../scripts/runner-policy.js";
import {
  qualificationTestPartitions,
  testFiles,
} from "../scripts/verification-suites.js";
import { nodeMatrixFixture } from "./node-matrix-fixture.js";
import corpusOracles from "./fixtures/performance-oracles.json" with { type: "json" };
const text = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workflow = (name) => parse(text(`.github/workflows/${name}.yml`));

test("the Ubuntu restore rehearsal dispatch only reads and retains scoped evidence", () => {
  const rehearsal = workflow("ubuntu-restore-rehearsal");
  assert.deepEqual(Object.keys(rehearsal.on), ["workflow_dispatch"]);
  const inputs = rehearsal.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), [
    "candidate-run",
    "candidate-attempt",
    "manifest-sha256",
  ]);
  for (const input of Object.values(inputs)) {
    assert.equal(input.required, true);
    assert.equal(input.type, "string");
  }
  assert.deepEqual(rehearsal.permissions, {
    contents: "read",
    actions: "read",
    checks: "read",
  });
  const { rehearse } = rehearsal.jobs;
  assert.equal(rehearse["runs-on"], "ubuntu-26.04");
  assert.equal(
    rehearse.if,
    "github.repository == 'Hadden-Industries/markdown-quality' && github.ref == 'refs/heads/main'",
  );
  assert.equal(rehearse.permissions, undefined);
  assert.equal(rehearse.environment, undefined);
  assert.equal(rehearse.steps[0].with["persist-credentials"], false);
  const [capture] = rehearse.steps.filter((step) => step.env?.GH_TOKEN);
  assert.deepEqual(
    rehearse.steps.filter((step) => step.env?.GH_TOKEN),
    [capture],
  );
  assert.deepEqual(capture.env, {
    CANDIDATE_RUN: "${{ inputs.candidate-run }}",
    CANDIDATE_ATTEMPT: "${{ inputs.candidate-attempt }}",
    CANDIDATE_MANIFEST_SHA256: "${{ inputs.manifest-sha256 }}",
    GH_TOKEN: "${{ github.token }}",
  });
  assert.match(
    capture.run,
    /^node scripts\/ubuntu-restore-rehearsal\.js capture /u,
  );
  assert.ok(!capture.run.includes("${{"));
  const [upload, bind] = rehearse.steps.slice(-2);
  assert.match(upload.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/u);
  assert.equal(upload.with.path, "${{ runner.temp }}/ubuntu-restore-evidence");
  assert.equal(
    upload.with.name,
    "ubuntu-restore-rehearsal-${{ github.run_attempt }}",
  );
  assert.equal(bind.run, "node scripts/artifact-upload-binding.js");
  assert.deepEqual(bind.env, {
    PRODUCER_ARTIFACT_ROLE: "ubuntu-restore-rehearsal",
    PRODUCER_WORKFLOW: ".github/workflows/ubuntu-restore-rehearsal.yml",
    PRODUCER_CHECK_RUN_ID: "${{ job.check_run_id }}",
    PRODUCER_ARTIFACT_ID: "${{ steps.evidence.outputs.artifact-id }}",
    PRODUCER_ARTIFACT_DIGEST: "${{ steps.evidence.outputs.artifact-digest }}",
  });
});

test("clean registry runners install the locked schema comparator before qualification", () => {
  for (const [name, provision, entry] of [
    [
      "registry",
      "node scripts/qualification-process.js producer-npm",
      "node scripts/qualify-public-registry.mjs",
    ],
    [
      "release-registry",
      "node scripts/publication-npm.js acquire",
      "node scripts/verify-public-tuple.js",
    ],
  ]) {
    const { steps } = workflow(name).jobs.registry;
    const npm = steps.findIndex((step) => step.run === provision);
    const install = steps.findIndex(
      (step) =>
        step.run ===
        "npm ci --include=dev --ignore-scripts --no-audit --no-fund",
    );
    const qualifier = steps.findIndex((step) => step.run?.startsWith(entry));
    assert.ok(npm >= 0 && npm < install && install < qualifier, name);
    for (const index of [npm, install]) {
      assert.equal(steps[index].if, undefined);
      assert.equal(steps[index]["continue-on-error"], undefined);
    }
    // Install developer dependencies under the reference runtime before
    // switching to a consumer Node version that can be below the tooling floor.
    const runtime = steps.findIndex(
      (step) => step.with?.["node-version"] === "${{ matrix.node }}",
    );
    if (name === "release-registry")
      assert.ok(install < runtime && runtime < qualifier);
  }
});

test("release transfers bind the producing job outputs across partial reruns", () => {
  const registry = workflow("release-registry").jobs;
  const inputs = registry.admit.steps.find((step) => step.id === "inputs");
  assert.ok(inputs.uses.startsWith("actions/upload-artifact@"));
  assert.equal(
    registry.admit.outputs["artifact-id"],
    "${{ steps.inputs.outputs.artifact-id }}",
  );
  for (const job of [registry.registry, registry.security]) {
    const transfer = job.steps.find(
      (step) =>
        step.with?.path === "frozen-release" &&
        step.uses?.startsWith("actions/download-artifact@"),
    );
    assert.equal(
      transfer.with["artifact-ids"],
      "${{ needs.admit.outputs.artifact-id }}",
    );
    assert.equal(transfer.with["digest-mismatch"], "error");
  }
  const readback = registry.registry.steps.find(({ run }) =>
    run?.startsWith("node scripts/verify-public-tuple.js"),
  );
  for (const [name, expression] of Object.entries({
    REGISTRY_OS: "${{ matrix.os }}",
    REGISTRY_CHECK_RUN_ID: "${{ job.check_run_id }}",
  }))
    assert.equal(readback.env[name], expression);
  const promotion = workflow("promote-release").jobs;
  for (const role of ["admit", "npm", "github"])
    assert.equal(
      promotion[role].outputs["producer-attempt"],
      "${{ github.run_attempt }}",
    );
});

test("native Python provisioning preserves the minimum selector and isolated hosted environment", () => {
  const action = parse(text(".github/actions/setup-python/action.yml"));
  const [target, provider, environment] = action.runs.steps;
  assert.equal(target.run, "bash .github/actions/setup-python/read-target.sh");
  assert.match(provider.uses, /^actions\/setup-python@[a-f0-9]{40}$/u);
  assert.deepEqual(provider.with, {
    "python-version": "${{ steps.python-target.outputs.version }}",
  });
  assert.equal(environment.shell, "bash");
  assert.match(environment.run, /python -m venv "\$RUNNER_TEMP\/python"/u);
  assert.match(environment.run, /VIRTUAL_ENV=\$RUNNER_TEMP\/python/u);
  assert.match(environment.run, /\$RUNNER_TEMP\/python\/Scripts/u);
  assert.match(environment.run, /\$RUNNER_TEMP\/python\/bin/u);
});

test("protected dispatches need no historical checkpoint default or previous qualification export", () => {
  for (const name of [
    "publish",
    "release-registry",
    "github-release",
    "promote-release",
    "release-history",
  ]) {
    const input =
      workflow(name).on.workflow_dispatch.inputs["history-checkpoints"];
    assert.equal(input.required, false);
    assert.ok(!Object.hasOwn(input, "default"));
  }
  const history = workflow("release-history");
  assert.ok(
    !Object.hasOwn(
      history.on.workflow_dispatch.inputs,
      "retained-qualifications",
    ),
  );
  assert.ok(!Object.hasOwn(history.env, "RETAINED_QUALIFICATIONS"));
});

test("read-only release preparation cannot depend on draft visibility", () => {
  const publish = workflow("publish");
  const tag = publish.jobs.admit.steps.find((step) =>
    step.run?.startsWith("node scripts/verify-release-tag.js"),
  );
  assert.ok(
    tag.run.endsWith("--owner-decision"),
    "Read-only admission must authenticate the current owner review",
  );
  assert.equal(publish.jobs.admit.permissions.contents, "read");
  assert.equal(publish.jobs.admit.environment, undefined);
  assert.equal(publish.jobs.admit.permissions["id-token"], undefined);
  assert.equal(publish.jobs.stage.needs, "admit");
  assert.equal(
    publish.on.workflow_dispatch.inputs["review-json"].required,
    true,
  );
  const archive = workflow("github-release");
  assert.equal(
    archive.jobs.complete.if,
    "${{ !cancelled() && needs.prepare.result == 'success' }}",
  );
  assert.equal(archive.jobs.prepare.permissions.contents, "read");
  assert.equal(archive.jobs.prepare.environment, undefined);
  assert.equal(
    archive.on.workflow_dispatch.inputs["acceptance-json"].required,
    true,
  );
  assert.equal(archive.on.workflow_dispatch.inputs["review-json"], undefined);
  assert.equal(archive.jobs["legacy-decisions"], undefined);
});

test("release credentials stay separated from qualification and each other", () => {
  const oidc = [],
    writes = [];
  for (const name of [
    "release-qualification",
    "publish",
    "release-registry",
    "github-release",
    "promote-release",
  ]) {
    const value = workflow(name);
    assert.deepEqual(Object.keys(value.on), ["workflow_dispatch"]);
    assert.equal(value.permissions.contents, "read");
    for (const [key, job] of Object.entries(value.jobs)) {
      if (job.permissions?.["id-token"] === "write")
        oidc.push(`${name}.${key}`);
      if (job.permissions?.contents === "write") writes.push(`${name}.${key}`);
    }
  }
  assert.deepEqual(oidc.sort(), ["promote-release.npm", "publish.stage"]);
  assert.deepEqual(writes.sort(), [
    "github-release.archive",
    "promote-release.github",
  ]);
  assert.equal(workflow("publish").jobs.stage.environment, "npm-publication");
  assert.notEqual(
    workflow("github-release").jobs.archive.environment,
    "npm-publication",
  );
});

test("one producer owns packing and both ordinary and release qualification use its immutable ID", () => {
  const q = workflow("qualification");
  assert.deepEqual(Object.keys(q.on), ["workflow_call"]);
  assert.equal(q.jobs.producer.name, "Reference producer");
  assert.ok(
    q.jobs.producer.steps.some(
      (s) => s.run === "node scripts/verify.js --ci-producer-qualification",
    ),
  );
  assert.equal(
    q.jobs.qualification.strategy.matrix,
    "${{ fromJSON(inputs.matrix) }}",
  );
  const download = q.jobs.qualification.steps.find(
    (s) => s.uses === "./.github/actions/download-evidence",
  );
  assert.equal(
    download.with["artifact-id"],
    "${{ needs.producer.outputs.archive-id }}",
  );
  const steps = q.jobs.qualification.steps;
  const runtime = steps.find(
    (s) => s.run === "node scripts/verify.js --runtime",
  );
  assert.ok(runtime);
  assert.equal(
    runtime.env.MARKDOWN_QUALITY_CONSUMER_NPM,
    "${{ runner.temp }}/consumer-npm/node_modules/npm/bin/npm-cli.js",
  );
  const acquireNpm = steps.find(
    (s) => s.name === "Provision floor-compatible consumer npm",
  );
  assert.equal(
    acquireNpm.env.CONSUMER_NPM,
    "${{ needs.producer.outputs.consumer-npm }}",
  );
  const consumer = steps.find(
    (s) => s.name === "Qualify original archives in root and isolated layouts",
  );
  assert.match(consumer.run, /qualify-public-registry\.mjs/u);
  assert.match(consumer.run, /--archives transported-release/u);
  assert.match(
    consumer.run,
    /correctness\)[^\n]+--performance-corpora performance-corpora[^\n]+--corpus-check-only/u,
  );
  assert.match(
    consumer.run,
    /performance\)[^\n]+--performance-output performance-observations/u,
  );
  assert.equal(
    consumer.env.CORPUS_MODE,
    "${{ matrix.node != needs.producer.outputs.reference && 'off' || needs.producer.outputs.corpus-mode }}",
  );
  assert.equal(q.jobs.complete.if, "always()");
  assert.deepEqual(q.jobs.complete.needs, ["producer", "qualification"]);
  const release = workflow("release-qualification");
  const fresh = workflow("release-fresh-qualification");
  assert.equal(
    fresh.jobs.product.uses,
    "./.github/workflows/qualification.yml",
  );
  assert.equal(fresh.jobs.product.with["release-mode"], true);
  assert.equal(workflow("ci").jobs.product.with["release-mode"], true);
  assert.equal(
    release.jobs.fresh.uses,
    "./.github/workflows/release-fresh-qualification.yml",
  );
  assert.equal(release.jobs.fresh.needs, "resolve");
  assert.deepEqual(release.jobs.distribution.needs, ["resolve", "fresh"]);
  assert.equal(workflow("ci").jobs.product.needs, "policy");
  assert.deepEqual(workflow("ci").jobs.distribution.needs, [
    "policy",
    "product",
  ]);
  assert.match(release.jobs.fresh.if, /needs\.resolve\.result == 'success'/u);
  assert.match(
    release.jobs.fresh.if,
    /needs\.resolve\.outputs\.reused != 'true'/u,
  );
  assert.ok(!Object.hasOwn(release.jobs, "candidate"));
  for (const key of ["security", "distribution"])
    assert.ok(
      release.jobs[key].steps.some(
        (s) =>
          s.with?.["artifact-id"] ===
          "${{ needs.resolve.outputs.archive-id || needs.fresh.outputs.archive-id }}",
      ),
    );
});

test("both platform corpus checkouts retain the frozen complete data sources", () => {
  const { producer, qualification } = workflow("qualification").jobs;
  assert.equal(
    producer.outputs["corpus-mode"],
    "${{ steps.corpus-policy.outputs.corpus-mode }}",
  );
  assert.equal(
    producer.steps.find(({ id }) => id === "corpus-policy").run,
    "node scripts/performance-reuse.js dist/json-qualification-v5",
  );
  const steps = qualification.steps;
  const reference = "matrix.node == needs.producer.outputs.reference";
  const whenMeasured = "needs.producer.outputs.corpus-mode == 'performance'";
  const whenCorrectness = "needs.producer.outputs.corpus-mode == 'correctness'";
  const corpora = steps.filter((s) =>
    s.with?.path?.startsWith("performance-corpora/"),
  );
  assert.deepEqual(
    corpora.map((s) => [s.with.repository, s.with.ref]),
    Object.entries(corpusOracles.corpora).map(([name, { revision }]) => [
      `Hadden-Industries/${name}`,
      revision,
    ]),
  );
  for (const s of corpora) {
    assert.equal(
      s.if,
      `${reference} && (${whenCorrectness} || ${whenMeasured})`,
    );
    assert.equal(s.with["persist-credentials"], false);
  }
  assert.equal(
    steps.find(({ id }) => id === "performance-upload").if,
    `always() && ${reference} && ${whenMeasured}`,
  );
});

test("main observation never invokes a product suite or silently requests full qualification", () => {
  const main = workflow("main-qualification");
  assert.equal(
    main.jobs.full.if,
    "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.qualification != 'installed-only'",
  );
  assert.equal(main.jobs.full.uses, "./.github/workflows/ci.yml");
  for (const key of ["host", "observe"])
    for (const s of main.jobs[key].steps)
      assert.doesNotMatch(
        s.run ?? "",
        /check:full|check:product|qualify-public|workflow run/u,
      );
  assert.equal(main.jobs.observe.if, "always() && github.event_name == 'push'");
  assert.match(
    main.jobs["diagnostic-matrix"].if,
    /workflow_dispatch.*installed-only/u,
  );
  assert.equal(
    main.jobs["installed-diagnostic"].uses,
    "./.github/workflows/installed-qualification.yml",
  );
  assert.ok(
    !workflow("ci").jobs.acceptance.needs.includes("installed-diagnostic"),
  );
});

test("Actions, JavaScript and Python scans share the explicit source-bound identity", () => {
  const security = workflow("security");
  assert.deepEqual(Object.keys(security.on).sort(), [
    "schedule",
    "workflow_call",
    "workflow_dispatch",
  ]);
  assert.deepEqual(security.jobs.codeql.strategy.matrix.language, [
    "actions",
    "javascript-typescript",
    "python",
  ]);
  assert.ok(
    security.jobs.codeql.steps.some(
      (s) => s.with?.category === "/language:${{ matrix.language }}",
    ),
  );
  assert.equal(
    workflow("ci").jobs.dependencies.steps.find((s) =>
      s.uses?.startsWith("actions/dependency-review-action@"),
    ).with["fail-on-severity"],
    "moderate",
  );
});

test("runtime inventory retains source behavior and unknown tests while avoiding reference-only ownership", () => {
  const runtime = testFiles(true);
  for (const path of [
    "test/contracts.test.js",
    "test/private-directory.test.js",
    "test/resource-limits.test.js",
    "test/qualification.test.js",
  ])
    assert.ok(runtime.includes(path), path);
  for (const path of [
    "test/node-support.test.js",
    "test/packed-qualification.test.js",
    "test/python-runtime.test.js",
    "test/rehearse-markdown-consumer.test.js",
  ]) {
    assert.ok(!runtime.includes(path), path);
    assert.ok(testFiles().includes(path), path);
  }
  assert.ok(testFiles().length > runtime.length);
  const verify = text("scripts/verify.js");
  assert.ok(
    verify.lastIndexOf("scripts/runRepositoryJsonQuality.mjs") >
      verify.indexOf("scripts/qualify-json-packages.mjs"),
  );
  assert.ok(verify.includes("scripts/check-architecture.js"));
});

test("core-only CI partitions the complete JavaScript inventory without dropping installed or newly authored tests", () => {
  const full = testFiles();
  const { producer, runtime, installed } = qualificationTestPartitions();
  assert.deepEqual(
    [...producer, ...runtime, ...installed].sort(),
    [...full].sort(),
  );
  assert.equal(
    new Set([...producer, ...runtime, ...installed]).size,
    full.length,
  );
  assert.deepEqual(runtime, testFiles(true));
  assert.ok(producer.includes("test/rehearse-markdown-consumer.test.js"));
  const impactPolicy = JSON.parse(text(".test-impact.json"));
  assert.ok(
    impactPolicy.fullFiles.includes("test/rehearse-markdown-consumer.py"),
  );
  assert.deepEqual([...installed].sort(), [
    "test/packaging.test.js",
    "test/packed-qualification.test.js",
  ]);
  const added = "test/new-unclassified-coverage.test.js";
  assert.deepEqual(qualificationTestPartitions([...full, added]).runtime, [
    ...runtime,
    added,
  ]);
  const producerSteps = workflow("qualification").jobs.producer.steps;
  const producerCheck = producerSteps.find(
    ({ run }) => run === "node scripts/verify.js --ci-producer-qualification",
  );
  assert.ok(!Object.hasOwn(producerCheck, "if"));
  assert.ok(
    producerCheck.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES ===
      "dist/json-qualification-v5" &&
      producerCheck.env.MARKDOWN_QUALITY_FROZEN_CONSUMER,
  );
  assert.ok(
    producerSteps.some(
      ({ run }) => run === "node scripts/qualify-json-packages.mjs",
    ),
  );
});

test("the historical Windows WASM verifier retains its bounded children and upload settings", () => {
  const job = workflow("wasm-distribution-verifiers").jobs.verifiers;
  assert.equal(job["runs-on"], windowsRunner());
  assert.equal(job["timeout-minutes"], 120);
  const upload = job.steps.find((step) => step.id === "upload");
  assert.equal(upload["timeout-minutes"], 5);
  const source = text("scripts/prepare-linux-wasm-verifiers.py");
  const childLimits = [
    ...source.matchAll(/subprocess\.run\([\s\S]*?timeout=(\d+)\)/gu),
  ].map((match) => Number(match[1]));
  assert.deepEqual(childLimits, [2400, 900, 1200]);
  assert.match(source, /urlopen\(request, timeout=90\)/u);
  assert.ok(
    job["timeout-minutes"] -
      upload["timeout-minutes"] -
      childLimits.reduce((total, seconds) => total + seconds, 0) / 60 >=
      40,
  );
});

test("temporary workload calibration is opt-in, read-only and retains only observer outputs", () => {
  const { on, permissions, jobs } = workflow("windows-observation");
  const inputs = on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ["expected-sha", "calibrate"]);
  assert.equal(inputs["expected-sha"].required, true);
  assert.equal(inputs.calibrate.type, "boolean");
  assert.equal(inputs.calibrate.default, false);
  assert.deepEqual(permissions, { contents: "read", actions: "read" });
  assert.equal(jobs.observe.if, "${{ !inputs.calibrate }}");
  const job = jobs.calibrate;
  assert.equal(
    job.if,
    "inputs.calibrate && github.repository == 'Hadden-Industries/markdown-quality' && github.ref == 'refs/heads/three-oh-five'",
  );
  assert.equal(job.permissions, undefined);
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.strategy, {
    "fail-fast": false,
    matrix: { os: [windowsRunner(), "ubuntu-26.04"] },
  });
  assert.equal(job["runs-on"], "${{ matrix.os }}");
  assert.equal(job.env.OBSERVATION_EXPECTED_SHA, "${{ inputs.expected-sha }}");
  const { qualification } = workflow("qualification").jobs;
  const [
    guard,
    checkout,
    setup,
    npm,
    download,
    owlapi,
    webvowl,
    measure,
    upload,
  ] = job.steps;
  assert.equal(job.steps.length, 9);
  assert.match(guard.run, /\$GITHUB_SHA" == "\$OBSERVATION_EXPECTED_SHA/u);
  assert.match(guard.run, /binding\.json/u);
  assert.deepEqual(checkout, qualification.steps[0]);
  assert.equal(setup.uses, "./.github/actions/setup-producer");
  assert.equal(
    npm.run,
    qualification.steps.find((s) => s.env?.CONSUMER_NPM).run,
  );
  for (const [key, value] of Object.entries(qualification.env))
    assert.equal(job.env[key], value);
  assert.deepEqual(
    [owlapi, webvowl],
    qualification.steps
      .filter((s) => s.with?.path?.startsWith("performance-corpora/"))
      .map((s) => ({ name: s.name, uses: s.uses, with: s.with })),
  );
  assert.deepEqual(download.env, { GH_TOKEN: "${{ github.token }}" });
  assert.equal(download.run, "node scripts/calibrate-workloads.mjs download");
  assert.equal(
    JSON.stringify(job).match(/github\.token|secrets\./gu)?.length,
    1,
  );
  assert.equal(measure.run, "node scripts/calibrate-workloads.mjs measure");
  assert.equal(measure.env.CALIBRATION_CHECK_RUN_ID, "${{ job.check_run_id }}");
  assert.equal(
    measure.env.MARKDOWN_QUALITY_CONSUMER_NPM,
    "${{ runner.temp }}/consumer-npm/node_modules/npm/bin/npm-cli.js",
  );
  assert.equal(upload.if, "always()");
  assert.equal(
    upload.uses,
    qualification.steps.find((s) => s.id === "performance-upload").uses,
  );
  const root =
    "${{ runner.temp }}/calibration-${{ github.run_id }}-${{ github.run_attempt }}";
  assert.deepEqual(upload.with.path.trim().split("\n"), [
    `${root}/binding.json`,
    ...["old", "generated"].flatMap((kind) =>
      ["json", "txt"].map((ext) => `${root}/${kind}/*.${ext}`),
    ),
  ]);
  assert.equal(upload.with["if-no-files-found"], "error");
});

test("legacy calibration stages under checkout Git and retains only observer files on failure", (t) => {
  const root = consumer(t);
  const workspace = consumer(t);
  mkdirSync(join(workspace, ".git"));
  let staged;
  const run = (args) => {
    const output = args.at(-1);
    staged = join(output, "owlapi-data");
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, "input.json"), "{}");
    writeFileSync(join(output, "extra.txt"), "unrelated");
    writeFileSync(join(output, "owlapi-1.stdout.json"), "partial");
    return {
      status: 1,
      stderr: Buffer.from("failed"),
      stdout: Buffer.alloc(0),
    };
  };
  assert.throws(
    () => observe("old", root, { installedCore: root }, run, workspace),
    /observer failed/u,
  );
  assert.equal(staged, join(workspace, basename(root), "old", "owlapi-data"));
  assert.equal(defaultReconciliationInventory(staged), "git");
  assert.deepEqual(readdirSync(join(root, "old")).sort(), [
    "owlapi-1.stdout.json",
    "owner.stderr.txt",
    "owner.stdout.txt",
  ]);
});

test("calibration reopens both phases and rejects missing, exchanged or modified originals", (t) => {
  const root = consumer(t);
  const subject = { node: process.version };
  for (const [kind, names] of Object.entries({
    old: ["owlapi", "webvowl"],
    generated: ["large-document", "linked-tree"],
  })) {
    const dir = join(root, kind);
    mkdirSync(dir);
    const put = (name, data) => writeFileSync(join(dir, name), data);
    put(
      "owner.stdout.txt",
      kind === "old"
        ? JSON.stringify({
            passed: true,
            output: join(process.cwd(), basename(root), kind),
          })
        : "",
    );
    put("owner.stderr.txt", "");
    const corpora = {};
    for (const name of names) {
      const observations = [];
      corpora[name] = { observations };
      for (let i = 1; i <= 6; i++) {
        const prefix = name + "-" + i + ".";
        const raw = JSON.stringify({ name });
        const workers = '{"workers":1}\n';
        const timing = {
          elapsedMs: i,
          peakTreeBytes: 100,
          activeDescendants: 0,
          timedOut: false,
          exitCode: 1,
          memoryMetric: "fixture",
          cpuIncludesUnreapedDescendants: process.platform === "win32",
          userCpuMsIncludingDriver: 1,
          kernelCpuMsIncludingDriver: 0,
          ...(process.platform === "win32"
            ? { processesIncludingDriver: 2 }
            : { sampledProcessesIncludingDriver: 2, memorySamples: 1 }),
          resultSha256: hash(raw),
          stderrSha256: hash(""),
        };
        const receipt = {
          ...timing,
          workerCount: 1,
          workerCountSha256: hash(workers),
        };
        observations.push(
          kind === "old"
            ? receipt
            : { ...receipt, semanticResultSha256: hash(raw) },
        );
        for (const [suffix, data] of Object.entries({
          "stdout.json": raw,
          "stderr.txt": "",
          "process.json": JSON.stringify(timing),
          "resources.json": JSON.stringify(receipt),
          "workers.json": workers,
          "driver.stdout.txt": JSON.stringify(receipt),
          "driver.stderr.txt": "",
        }))
          put(prefix + suffix, data);
      }
    }
    put(
      "qualification.json",
      JSON.stringify({ ...subject, platform: process.platform, corpora }),
    );
    const read = () => readObservations(kind, root, subject);
    const original = read();
    const first = names[0] + "-1.";
    for (const name of ["qualification.json", first + "driver.stdout.txt"]) {
      const saved = readFileSync(join(dir, name));
      put(name, saved.toString() + "\n");
      assert.throws(() => readObservations(kind, root, subject, original), {
        message: new RegExp(name, "u"),
      });
      put(name, saved);
    }
    for (const [name, replacement] of [
      [first + "stdout.json", null],
      [first + "stderr.txt", "changed"],
      [first + "workers.json", "{"],
      [first + "process.json", "{}"],
      [first + "resources.json", "{}"],
      [
        first + "driver.stdout.txt",
        readFileSync(join(dir, names[0] + "-2.driver.stdout.txt")),
      ],
      [first + "driver.stderr.txt", "changed"],
      ["qualification.json", "{}"],
    ]) {
      const path = join(dir, name);
      const saved = readFileSync(path);
      if (replacement === null) rmSync(path);
      else put(name, replacement);
      assert.throws(read, undefined, name);
      put(name, saved);
    }
    assert.deepEqual(read(), original);
  }
});

test("manual diagnostics and fixture qualification cannot masquerade as full CI", () => {
  for (const name of [
    "qualification-fixture",
    "windows-observation",
    "registry",
    "native",
  ])
    assert.deepEqual(Object.keys(workflow(name).on), ["workflow_dispatch"]);
  assert.equal(
    workflow("qualification-fixture").jobs.shared.uses,
    "./.github/workflows/markdown-quality.yml",
  );
  assert.ok(
    !readdirSync(new URL("../.github/workflows/", import.meta.url)).includes(
      "candidate.yml",
    ),
  );
  const matrix = nodeMatrixFixture();
  assert.deepEqual(candidateJobNames(matrix), [
    "Reference producer",
    ...matrix.os.flatMap((os) =>
      matrix.node.map((node) => `Qualify ${os} / Node ${node}`),
    ),
    "Complete runtime qualification",
  ]);
});

test("public trusted workflow retains its data-only inputs and evidence retention", () => {
  const shared = workflow("markdown-quality");
  for (const input of [
    "trusted-repository",
    "trusted-commit-id",
    "candidate-repository",
    "candidate-commit-id",
    "profile",
  ])
    assert.ok(shared.on.workflow_call.inputs[input]);
  const steps = shared.jobs.qualify.steps;
  const bootstrap = steps.find((step) =>
    step.uses?.startsWith("actions/setup-node@"),
  );
  assert.equal(bootstrap.with["node-version-file"], "producer/.node-version");
  assert.equal(bootstrap.with["node-version"], undefined);
  assert.ok(
    steps.some(
      (s) => s.run === "node producer/scripts/shared-qualification.mjs run",
    ),
  );
  const upload = steps.find((s) =>
    s.with?.name?.startsWith("shared-markdown-"),
  );
  assert.equal(upload.if, "always()");
  assert.equal(
    upload.with["retention-days"],
    "${{ inputs.retain-qualification-evidence && 30 || (job.status != 'success' && 14 || 7) }}",
  );
  assert.ok(
    steps
      .filter((s) => s.uses?.startsWith("actions/checkout@"))
      .every((s) => s.with["persist-credentials"] === false),
  );
});

test("clean release runners install their interpreters and default observations survive a failed public matrix", () => {
  const archive = workflow("github-release");
  for (const name of ["prepare", "archive"])
    assert.ok(
      archive.jobs[name].steps.some(
        (step) => step.uses === "./.github/actions/setup-python",
      ),
    );
  assert.equal(archive.env.NPM_CONFIG_IGNORE_SCRIPTS, "true");
  assert.equal(
    workflow("promote-release").jobs.admit.permissions["security-events"],
    "read",
  );
  const qualified = workflow("release-registry").jobs.qualified;
  assert.equal(qualified.if, "always()");
  assert.ok(
    qualified.steps.some(
      (step) => step.run === "node scripts/report-release-defaults.js",
    ),
  );
  assert.equal(
    qualified.steps.find(
      (step) =>
        step.name === "Require the complete public tuple and security gate",
    ).if,
    "always()",
  );
  const reconciliation = workflow("promote-release").jobs.reconcile;
  assert.deepEqual(reconciliation.permissions, {
    contents: "read",
    actions: "read",
  });
});

test("native upload admission has check read access at every caller boundary", () => {
  for (const [file, command, expectedJobs] of [
    ["release-registry", "node scripts/release-continuation.js ", ["admit"]],
    [
      "publish",
      "node scripts/download-release-archive.js ",
      ["admit", "stage"],
    ],
    ["release-qualification", "node scripts/release-reuse.js ", ["resolve"]],
    ["ci", "node scripts/ci-command.js record", ["acceptance"]],
    ["main-qualification", "node scripts/ci-command.js observe", ["observe"]],
  ]) {
    const source = workflow(file);
    const jobs = Object.entries(source.jobs).filter(([, job]) =>
      job.steps?.some(({ run }) => run?.startsWith(command)),
    );
    assert.deepEqual(
      jobs.map(([name]) => name).sort(),
      [...expectedJobs].sort(),
    );
    for (const [, job] of jobs) {
      const permissions = job.permissions ?? source.permissions;
      assert.equal(permissions.checks, "read");
      assert.equal(permissions.actions, "read");
      assert.ok(
        job.steps.some(
          ({ run, env }) =>
            run?.startsWith(command) && env?.GH_TOKEN === "${{ github.token }}",
        ),
      );
    }
  }
  const reusable = workflow("main-qualification").jobs.full;
  assert.equal(reusable.uses, "./.github/workflows/ci.yml");
  assert.equal(reusable.permissions.checks, "read");
});

test("both publication jobs download the same resolved candidate attempt", () => {
  const { admit, stage } = workflow("publish").jobs;
  const acquire = (job) =>
    job.steps.find(({ run }) =>
      run?.startsWith("node scripts/download-release-archive.js "),
    );
  const candidateAttempt = "${{ steps.candidate.outputs.candidate-attempt }}";
  assert.equal(admit.outputs["candidate-attempt"], candidateAttempt);
  assert.equal(acquire(admit).env.CANDIDATE_ATTEMPT, candidateAttempt);
  assert.equal(
    acquire(stage).env.CANDIDATE_ATTEMPT,
    "${{ needs.admit.outputs.candidate-attempt }}",
  );
  for (const job of [admit, stage])
    assert.match(acquire(job).run, /"\$CANDIDATE_ATTEMPT"$/u);
});

test("current qualification graphs have artifact-read access and exclude historical builds", () => {
  const release = workflow("release-qualification");
  for (const name of ["security", "distribution"])
    assert.equal(
      (release.jobs[name].permissions ?? release.permissions).actions,
      "read",
    );

  for (const name of [
    "ci",
    "qualification",
    "release-qualification",
    "release-fresh-qualification",
    "installed-qualification",
    "windows-observation",
  ]) {
    assert.doesNotMatch(
      JSON.stringify(workflow(name)),
      /wasm-(?:distribution-)?verifiers|wasm-producer|MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY|native-qualification\.yml|scripts\/(?:acquire-native|prepare-linux-wasm-verifiers)\.py/u,
      name,
    );
  }
  const native = workflow("native-qualification").jobs.validate;
  assert.ok(
    native.strategy.matrix.include.some((lane) => lane.os === windowsRunner()),
  );
  assert.ok(
    native.steps.some((step) =>
      step.run?.includes("python test/text-output.py"),
    ),
  );
  for (const step of native.steps.filter((step) =>
    step.run?.startsWith("python "),
  ))
    assert.equal(
      step.run.trim().split(/\r?\n/u).length,
      1,
      "Every native exit must reach the Actions step boundary",
    );
  const windowsObservation = workflow("windows-observation");
  assert.equal(windowsObservation.permissions.actions, "read");
  const observation = workflow("windows-observation").jobs.observe;
  assert.equal(observation["runs-on"], windowsRunner());
  assert.ok(
    observation.steps.some(
      (step) => step.uses === "./.github/actions/setup-producer",
    ),
  );
  assert.ok(!observation.steps.some((step) => step.with?.["node-version"]));
});

test("the v5 workflow gate refuses reintroduced formatter acquisition", () => {
  const name = ".github/workflows/ci.yml";
  for (const introduceHistoricalInput of [
    (ci) =>
      ci.jobs.distribution.steps.push({
        run: "python scripts/acquire-native.py",
      }),
    (ci) => {
      ci.jobs.distribution.env = {
        MARKDOWN_QUALITY_WASM_BUILD_DIRECTORY: "legacy",
      };
    },
    (ci) => {
      ci.jobs.historical = {
        needs: "policy",
        uses: "./.github/workflows/wasm-distribution-verifiers.yml",
        permissions: { contents: "read", actions: "read" },
      };
    },
    (ci) => {
      ci.jobs.distribution.steps.find(
        ({ with: input }) => input?.path === "frozen-release",
      ).with["artifact-id"] = "${{ needs.wasm-verifiers.outputs.artifact-id }}";
    },
  ]) {
    const ci = workflow("ci");
    introduceHistoricalInput(ci);
    assert.throws(
      () => checkWorkflows({ overrides: { [name]: JSON.stringify(ci) } }),
      /current v5 workflow depends on historical formatter acquisition/u,
    );
  }
});

test("core-only qualification repeats the Windows-specific rehearsal witness only on the Windows reference lane", () => {
  const { producer, qualification } = workflow("qualification").jobs;
  const selector =
    "ConsumerRehearsalTest.test_timeout_keeps_partial_streams_and_terminates_nested_command";
  const steps = qualification.steps.filter((step) =>
    step.run?.includes(selector),
  );
  assert.equal(steps.length, 1);
  assert.equal(
    steps[0].run,
    `python -I -B test/rehearse-markdown-consumer.py ${selector}`,
  );
  assert.equal(
    steps[0].if,
    "startsWith(matrix.os, 'windows') && matrix.node == needs.producer.outputs.reference",
  );
  assert.equal(steps[0]["timeout-minutes"], 1);
  assert.ok(!producer.steps.some((step) => step.run?.includes(selector)));
  assert.ok(
    qualificationTestPartitions().producer.includes(
      "test/rehearse-markdown-consumer.test.js",
    ),
  );
  assert.ok(
    !testFiles(true).includes("test/rehearse-markdown-consumer.test.js"),
  );
});

test("normal qualification carries one installed archive and lock through every matrix lane", () => {
  const { producer, qualification } = workflow("qualification").jobs;
  assert.match(
    producer.outputs["consumer-id"],
    /steps\.consumer\.outputs\.artifact-id/u,
  );
  const downloads = qualification.steps.filter(
    (step) => step.uses === "./.github/actions/download-evidence",
  );
  assert.ok(
    downloads.some(
      ({ with: value }) =>
        value.path === "transported-release" &&
        /archive-id/u.test(value["artifact-id"]),
    ),
  );
  assert.ok(
    downloads.some(
      ({ with: value }) =>
        value.path === "transported-consumer" &&
        /consumer-id/u.test(value["artifact-id"]),
    ),
  );
  const installed = qualification.steps.find(
    (step) =>
      step.run === "node scripts/verify.js --ci-installed-qualification",
  );
  assert.ok(installed);
  assert.equal(
    installed.env.MARKDOWN_QUALITY_FROZEN_ARCHIVES,
    "transported-release",
  );
  assert.equal(
    installed.env.MARKDOWN_QUALITY_FROZEN_CONSUMER,
    "transported-consumer",
  );
  assert.equal(
    installed.env.MARKDOWN_QUALITY_ACCEPTANCE_EVIDENCE,
    "installed-evidence",
  );
  assert.ok(!Object.hasOwn(installed, "if"));
  const receipt = qualification.steps.find((step) => step.id === "receipt");
  assert.equal(
    receipt.env.CI_RELEASE_MANIFEST,
    "transported-release/release-manifest.json",
  );
  assert.match(
    receipt.env.CI_INSTALLED_EVIDENCE_ID,
    /steps\.installed\.outputs\.artifact-id/u,
  );
});
