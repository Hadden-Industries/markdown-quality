// SPDX-License-Identifier: AGPL-3.0-only
/** Temporary SLICE-002 diagnostic. Never produce a lane or release receipt. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { release as osRelease } from "node:os";
import { downloadEvidence } from "./download-evidence.js";
import { createRepositoryReader } from "./github-evidence.js";
import {
  frozenCoreConsumer,
  verifyInstalledDiagnosticArchives,
} from "./installed-diagnostic.js";
import { verifyCoreTree } from "./qualify-distribution-sbom.js";
import { projectGeneratedCorpusEvidence } from "./generated-corpus-evidence.js";
import { hash } from "./release-bytes.js";
import { nodeSupport } from "./node-matrix.js";
import { hostIdentity } from "./ci-host.js";
import { repositoryPython } from "./python-target.js";

const repository = "Hadden-Industries/markdown-quality";
// The authenticated FULL proof binds the branch head to a distinct merge build.
const proof = {
  runId: 51727044015,
  repositoryId: 1404913216,
  headSha: "a8b0486e28d36d0820b2ceec4215592d18029ad1",
};
const transports = {
  archives: {
    id: 17825109123,
    name: "qualified-producer-1.zip",
    size_in_bytes: 541649,
    digest:
      "sha256:7b837f656c56895497d4a886818580cdf43a1794109b7f35c06925248186535e",
  },
  frozen: {
    id: 17825917328,
    name: "qualified-consumer-1.zip",
    size_in_bytes: 589577,
    digest:
      "sha256:d7331a77c8f773c299db329d2e83001fe8ba31b3591ba7ae6b14354e17c89dc6",
  },
};
const env = process.env;
const python = repositoryPython();
const probe = (command, ...args) =>
  execFileSync(command, args, { encoding: "utf8", windowsHide: true }).trim();

async function download(root, token) {
  const read = createRepositoryReader({ repository, token });
  for (const [directory, expectedArtifact] of Object.entries(transports)) {
    await downloadEvidence({
      ...proof,
      read,
      id: expectedArtifact.id,
      expectedArtifact,
      destination: join(root, directory),
    });
  }
}

/** Admit the original package and consumer lock before probing the installed files. */
export function installSubject(root) {
  assert.ok(!env.GH_TOKEN && !env.GITHUB_TOKEN);
  const archives = join(root, "archives");
  const frozen = frozenCoreConsumer(archives, join(root, "frozen"));
  const { core, release, receipt } = frozen;
  verifyInstalledDiagnosticArchives(release, archives);
  assert.equal(
    receipt.manifestSha256,
    "8d9009aaab8ed44e6a32f0406ffa1faaee9ac3caa0ab97e87eb5564c8f7386e4",
  );
  assert.equal(
    receipt.lockSha256,
    "9d0d46d26617f5d77aaa5587c9c90542685c7d26fdf6c64fb557cd74e614d5bc",
  );
  assert.equal(release.source.head, "23a66485c2855faf91bcce7917a34ae8e70d7361");
  const { node, icu, unicode } = process.versions;
  assert.equal(node, nodeSupport.reference);
  const { installedCore } = frozen.install(join(root, "recipient"), "root");
  verifyCoreTree(installedCore, core, release);
  const subject = {
    mode: "measured",
    version: release.version,
    engine: release.engine,
    source: release.source,
    archiveSha256: core.sha256,
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    runtime: { node, icu: icu ?? null, unicode: unicode ?? null },
    python: probe(
      python,
      "-I",
      "-c",
      "import platform; print(platform.python_version())",
    ),
  };
  return { installedCore, subject, receipt };
}

// The generated owner deliberately has no public CLI. Supply its provenance
// from the authenticated installation, independently of the observer output.
const generatedOwner = `
import json, runpy, sys
from pathlib import Path
sys.path.insert(0,str(Path("scripts").resolve()))
owner=runpy.run_path("scripts/qualify-performance.py")
node,package,output,identity=sys.argv[1:]
subject=json.loads(identity)
owner["_qualify_generated"](node,package,output,engine=subject["engine"],source=subject["source"])
`;

function observe(kind, root, { installedCore, subject }) {
  const output = join(root, kind);
  const args =
    kind === "old"
      ? [
          "scripts/qualify-performance.py",
          "--node",
          process.execPath,
          "--cli",
          join(installedCore, "src/cli.js"),
          "--corpora",
          resolve("performance-corpora"),
          "--output",
          output,
        ]
      : [
          "-I",
          "-c",
          generatedOwner,
          process.execPath,
          installedCore,
          output,
          JSON.stringify(subject),
        ];
  const result = spawnSync(python, args, { windowsHide: true });
  // Keep owner failures alongside the raw driver streams, out of the job log.
  mkdirSync(output, { recursive: true });
  for (const stream of ["stdout", "stderr"])
    if (result[stream])
      writeFileSync(join(output, `owner.${stream}.txt`), result[stream], {
        flag: "wx",
      });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, kind + " observer failed");
  const bytes = readFileSync(join(output, "qualification.json"));
  if (kind === "generated") projectGeneratedCorpusEvidence(bytes, subject);
  const report = JSON.parse(bytes);
  assert.equal(report.node, subject.node);
  assert.equal(report.platform, process.platform);
  assert.equal(Object.keys(report.corpora).length, 2);
  for (const corpus of Object.values(report.corpora))
    assert.equal(corpus.observations.length, 6);
  return hash(bytes);
}

function measure(root) {
  const binding = {
    admission: "not-release-or-pr-qualification",
    repository,
    source: env.GITHUB_SHA,
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    job: env.GITHUB_JOB,
    checkRun: env.CALIBRATION_CHECK_RUN_ID,
    host: env.CALIBRATION_HOST,
    runner: env.RUNNER_NAME,
    ...hostIdentity({ ...env, CI_OS: env.CALIBRATION_HOST }),
    osRelease: osRelease(),
    proof,
    transports,
    setupSeconds: Date.now() / 1000 - Number(env.CALIBRATION_START),
    phases: {},
  };
  const save = () =>
    writeFileSync(
      join(root, "binding.json"),
      JSON.stringify(binding, null, 2) + "\n",
    );
  function phase(name, operation) {
    const entry = (binding.phases[name] = { status: "started" });
    save();
    const start = performance.now();
    try {
      const result = operation();
      entry.status = "completed";
      return result;
    } catch (error) {
      entry.status = "failed";
      throw error;
    } finally {
      entry.elapsedMs = performance.now() - start;
      save();
    }
  }
  const installation = phase("install", () => {
    const installed = installSubject(root);
    assert.equal(installed.subject.python, binding.python);
    return installed;
  });
  binding.subject = installation.subject;
  binding.receipt = installation.receipt;
  const failures = [];
  for (const kind of ["old", "generated"]) {
    try {
      phase(kind, () => {
        binding.phases[kind].reportSha256 = observe(kind, root, installation);
      });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "Calibration incomplete");
}

if (import.meta.main) {
  // Only the reader needs the credential. Git and the extractor run without it.
  const token = env.GH_TOKEN;
  delete env.GH_TOKEN;
  assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(env.GITHUB_REF, "refs/heads/three-oh-five");
  assert.equal(env.GITHUB_SHA, env.OBSERVATION_EXPECTED_SHA);
  assert.equal(probe("git", "rev-parse", "HEAD"), env.GITHUB_SHA);
  const root = join(
    env.RUNNER_TEMP,
    `calibration-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
  );
  if (process.argv[2] === "download") await download(root, token);
  else {
    assert.ok(!token);
    assert.equal(process.argv[2], "measure");
    measure(root);
  }
}
