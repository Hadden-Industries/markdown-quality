// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { nodeSupport, qualificationMatrix } from "../scripts/node-matrix.js";
import { fixtureJobLabels, nodeMatrixFixture } from "./node-matrix-fixture.js";
import { publicationHistoryFixture } from "./publication-history-fixture.js";
import { reviewedChannelStagingSteps } from "../scripts/publication-steps.js";
import { verifyRetainedNativeOrigins } from "../scripts/release-continuation.js";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyPublication } from "../scripts/verify-publication.js";
import { verifyReleaseProvenance } from "../scripts/provenance.js";
import {
  legacyPublicationSteps,
  stagingSteps,
  validatePublicationOrigins,
  invocation,
} from "../scripts/publication-origins.js";
import {
  preparePublicationEnvironment,
  verifyCurrentPublicationRef,
  verifyPublicationArchiveBytes,
} from "../scripts/prepare-publication-environment.js";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const source = "a".repeat(40);
const repository = "Hadden-Industries/markdown-quality";
// Policy-derived fixture versions keep the independently authored gate-name oracle.
const runtimePolicy = structuredClone(nodeSupport);
const runtimeMatrix = nodeMatrixFixture(runtimePolicy);
const releaseJobNames = [
  "resolve",
  "dependencies",
  "native / Validate win32-x64",
  "native / Validate linux-x64",
  "product / Reference producer",
  ...runtimeMatrix.os.flatMap((os) =>
    runtimeMatrix.node.map((node) => `product / Qualify ${os} / Node ${node}`),
  ),
  "product / Complete runtime qualification",
  "scans / Scan actions",
  "scans / Validate Actions approval model",
  "scans / Scan javascript-typescript",
  "scans / Scan python",
  "security",
  "distribution",
  "qualified",
];
function fixture(t) {
  const temporary = mkdtempSync(join(tmpdir(), "publication-boundary-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const root = join(temporary, "source"),
    directory = join(temporary, "archives");
  mkdirSync(join(root, "assets"), { recursive: true });
  mkdirSync(directory);
  const metadata = {
    name: "@hadden-industries/markdown-quality",
    version: "1.0.0",
    license: "AGPL-3.0-only",
    publishConfig: { access: "public" },
  };
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  writeFileSync(join(root, "package-lock.json"), "{}\n");
  writeFileSync(
    join(root, "LICENSE"),
    readFileSync(new URL("../LICENSE", import.meta.url)),
  );
  const native = { fixture: "approved native identity" };
  writeFileSync(
    join(root, "assets/tool-manifest.json"),
    JSON.stringify(native),
  );
  writeFileSync(join(directory, "source-sbom.cdx.json"), "{}\n");
  const archives = ["win32-x64", "linux-x64", "core"].map((name) => {
    const packageName = metadata.name + (name === "core" ? "" : `-${name}`);
    const filename = packageName.slice(1).replace("/", "-") + "-1.0.0.tgz";
    const bytes = Buffer.from(`OPAQUE QUALIFIED ARCHIVE FIXTURE ${name}`);
    writeFileSync(join(directory, filename), bytes);
    const digest = sha(bytes);
    return {
      name,
      package: packageName,
      filename,
      version: "1.0.0",
      sha256: digest,
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      ...(name === "linux-x64"
        ? {
            executableMode: {
              mode: "0o755",
              allMemberBytesPreserved: true,
              sha256: digest,
            },
          }
        : {}),
    };
  });
  const manifest = {
    version: "1.0.0",
    qualificationMatrix: structuredClone(runtimeMatrix),
    runtimePolicy: structuredClone(runtimePolicy),
    source: {
      head: source,
      clean: true,
      lockSha256: sha(readFileSync(join(root, "package-lock.json"))),
    },
    sourcePackageDigest: sha(readFileSync(join(root, "package.json"))),
    native,
    build: { lifecycleScripts: "disabled" },
    sbom: {
      filename: "source-sbom.cdx.json",
      sha256: sha(readFileSync(join(directory, "source-sbom.cdx.json"))),
    },
    archives,
  };
  const serialize = () => {
    const bytes = Buffer.from(JSON.stringify(manifest));
    writeFileSync(join(directory, "release-manifest.json"), bytes);
    input.manifestSha = sha(bytes);
  };
  const run = {
    id: 123,
    run_attempt: 1,
    repository: { full_name: repository },
    event: "workflow_dispatch",
    path: ".github/workflows/release-qualification.yml",
    head_branch: "main",
    head_sha: source,
    status: "completed",
    conclusion: "success",
  };
  const input = {
    root,
    directory,
    run,
    jobs: {
      total_count: releaseJobNames.length,
      jobs: releaseJobNames.map((name) => ({
        name,
        head_sha: source,
        labels: fixtureJobLabels(name),
        status: "completed",
        conclusion: name === "candidate / shared" ? "skipped" : "success",
        steps: [],
        run_id: 123,
        run_attempt: 1,
      })),
    },
    currentRef: { ref: "refs/heads/main", object: { sha: source } },
    environment: {
      name: "npm-publication",
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
    },
    branches: {
      total_count: 1,
      branch_policies: [{ name: "main", type: "branch" }],
    },
    context: {
      repository,
      event: "workflow_dispatch",
      ref: "refs/heads/main",
      workflowRef: `${repository}/.github/workflows/publish.yml@refs/heads/main`,
      head: source,
      runId: "123",
      publicationRun: "456",
      publicationAttempt: "1",
      phase: "natives",
    },
  };
  serialize();
  return { input, manifest, serialize };
}
test("exact qualified opaque tuple is admitted without extraction or execution", (t) => {
  const { input } = fixture(t);
  assert.equal(verifyPublication(input).version, "1.0.0");
});

test("publication preserves PR-built bytes while admitting their landed release commit", (t) => {
  const { input, manifest, serialize } = fixture(t);
  const landed = "b".repeat(40);
  manifest.source.tree = "c".repeat(40);
  manifest.promotion = {
    schemaVersion: 1,
    buildCommit: source,
    releaseCommit: landed,
    tree: manifest.source.tree,
    parents: ["d".repeat(40), "e".repeat(40)],
    buildManifestSha256: "f".repeat(64),
    proofSha256: "1".repeat(64),
    run: 71,
    attempt: 1,
    pullRequest: 17,
  };
  input.run.head_sha = landed;
  input.currentRef.object.sha = landed;
  input.context.head = landed;
  input.context.decision = {
    channel: "pilot",
    operationId: "release-qualified-artifacts",
    reviewSha256: "9".repeat(64),
  };
  const names = ["resolve", "fresh", "security", "distribution", "qualified"];
  input.jobs = {
    total_count: names.length,
    jobs: names.map((name) => ({
      name,
      run_id: input.run.id,
      run_attempt: 1,
      head_sha: landed,
      status: "completed",
      conclusion: name === "fresh" ? "skipped" : "success",
      labels: [],
    })),
  };
  serialize();
  const admitted = verifyPublication(input);
  assert.equal(admitted.source, source);
  assert.equal(admitted.publicationOrigins.artifactSource, source);
  assert.ok(
    admitted.publicationOrigins.records.every(
      (record) => record.source === landed,
    ),
  );
  assert.doesNotThrow(() =>
    preparePublicationEnvironment(
      manifest,
      input.manifestSha,
      admitted.publicationOrigins,
      input.context,
    ),
  );
  input.jobs.jobs.find((job) => job.name === "security").conclusion = "skipped";
  assert.throws(() => verifyPublication(input));
});

test("the full fallback remains complete and cannot substitute skipped matrix jobs", (t) => {
  const { input } = fixture(t);
  const nested = input.jobs.jobs
    .filter((job) => !["security", "distribution"].includes(job.name))
    .map((job) => ({ ...job, name: `fresh / ${job.name}` }));
  const wrapper = ["resolve", "security", "distribution", "qualified"].map(
    (name) => ({ ...input.jobs.jobs[0], name }),
  );
  input.jobs.jobs = [...nested, ...wrapper];
  input.jobs.total_count = input.jobs.jobs.length;
  assert.equal(verifyPublication(input).source, source);
  nested.find((job) => job.name.includes(" / Qualify ")).conclusion = "skipped";
  assert.throws(() => verifyPublication(input));
});
test("the retired fixture branch cannot enter current release evidence", (t) => {
  const { input } = fixture(t);
  assert.equal(verifyPublication(input).version, "1.0.0");
  const job = { ...input.jobs.jobs[0], name: "candidate / shared" };
  input.jobs.jobs.push(job);
  input.jobs.total_count++;
  for (const conclusion of ["success", "failure", "cancelled", null]) {
    job.conclusion = conclusion;
    assert.throws(() => verifyPublication(input));
  }
  job.conclusion = "skipped";
  job.steps = [{ name: "Unexpected execution", conclusion: "success" }];
  assert.throws(() => verifyPublication(input));
  job.steps = [];
  job.run_attempt = 2;
  assert.throws(() => verifyPublication(input));
  job.run_attempt = 1;
  job.name = "candidate / unrelated";
  assert.throws(() => verifyPublication(input));
  input.jobs.jobs = input.jobs.jobs.filter((item) => item !== job);
  input.jobs.total_count--;
  assert.equal(verifyPublication(input).version, "1.0.0");
});
test("transported candidate success alone cannot authorize release effects", (t) => {
  const { input } = fixture(t);
  input.run.event = "push";
  input.run.path = ".github/workflows/candidate.yml";
  assert.equal(input.run.conclusion, "success");
  assert.equal(input.run.path, ".github/workflows/candidate.yml");
  assert.throws(
    () => verifyPublication(input),
    /manual release qualification/u,
    "Archive transport does not establish fresh product and security gates",
  );
});
test("release qualification requires every manifest-bound runtime job", (t) => {
  const { input, manifest, serialize } = fixture(t);
  writeFileSync(
    join(input.root, "assets/node-support.json"),
    readFileSync(new URL("../assets/node-support.json", import.meta.url)),
  );
  delete manifest.qualificationMatrix;
  serialize();
  assert.throws(
    () => verifyPublication(input),
    "New source cannot omit matrix evidence",
  );
  manifest.qualificationMatrix = qualificationMatrix(
    runtimeMatrix.node.map((version) => ({
      version: `v${version}`,
      lts: true,
    })),
  );
  manifest.runtimePolicy = JSON.parse(
    readFileSync(new URL("../assets/node-support.json", import.meta.url)),
  );
  serialize();
  assert.equal(verifyPublication(input).version, "1.0.0");
  const omitted = input.jobs.jobs.pop();
  input.jobs.total_count--;
  assert.throws(() => verifyPublication(input));
  input.jobs.jobs.push({ ...omitted, conclusion: "skipped" });
  input.jobs.total_count++;
  assert.throws(() => verifyPublication(input));
});
for (const gate of [
  "security",
  "distribution",
  "qualified",
  "product / Complete runtime qualification",
  "scans / Scan python",
  `product / Qualify ${runtimeMatrix.os[0]} / Node ${nodeSupport.minimum}`,
  "scans / Validate Actions approval model",
])
  test(`release admission rejects omitted, skipped or stale ${gate}`, (t) => {
    const { input } = fixture(t);
    const job = input.jobs.jobs.find((item) => item.name === gate);
    assert.ok(job, "The claimed gate exists in the valid fixture");
    assert.equal(verifyPublication(input).version, "1.0.0");
    job.conclusion = "skipped";
    assert.throws(() => verifyPublication(input));
    job.conclusion = "success";
    job.run_attempt = 2;
    assert.throws(() => verifyPublication(input));
    input.jobs.jobs = input.jobs.jobs.filter((item) => item !== job);
    input.jobs.total_count--;
    assert.throws(() => verifyPublication(input));
  });
const mutations = {
  "different repository": ({ input }) => {
    input.run.repository.full_name = "other/project";
  },
  "candidate PR event": ({ input }) => {
    input.run.event = "pull_request";
  },
  "different trusted workflow": ({ input }) => {
    input.run.path = ".github/workflows/other.yml";
  },
  "skipped platform job": ({ input }) => {
    input.jobs.jobs[1].conclusion = "skipped";
  },
  "omitted platform job": ({ input }) => {
    input.jobs.jobs.pop();
  },
  "duplicate platform job": ({ input }) => {
    input.jobs.jobs[1].name = input.jobs.jobs[2].name;
  },
  "job from old attempt": ({ input }) => {
    input.jobs.jobs[1].run_attempt = 2;
  },
  "candidate head mismatch": ({ input }) => {
    input.run.head_sha = "b".repeat(40);
  },
  "default branch advanced": ({ input }) => {
    input.currentRef.object.sha = "b".repeat(40);
  },
  "unrestricted environment": ({ input }) => {
    input.environment.deployment_branch_policy = null;
  },
  "same-named tag permitted": ({ input }) => {
    input.branches.branch_policies[0].type = "tag";
  },
  "extra branch permitted": ({ input }) => {
    input.branches.total_count = 2;
    input.branches.branch_policies.push({ name: "*", type: "branch" });
  },
  "publication from topic branch": ({ input }) => {
    input.context.ref = "refs/heads/topic";
  },
  "different manifest digest": ({ input }) => {
    input.manifestSha = "0".repeat(64);
  },
  "archive traversal": ({ manifest }) => {
    manifest.archives[0].filename = "../outside.tgz";
  },
  "archive replaced": ({ input, manifest }) => {
    writeFileSync(
      join(input.directory, manifest.archives[0].filename),
      "replacement",
    );
  },
  "uncoordinated core version": ({ manifest }) => {
    manifest.archives[2].version = "1.0.1";
  },
  "unclean packed source": ({ manifest }) => {
    manifest.source.clean = false;
  },
  "source lock drift": ({ input }) => {
    writeFileSync(join(input.root, "package-lock.json"), '{"drift":true}');
  },
  "native asset drift": ({ input }) => {
    writeFileSync(
      join(input.root, "assets/tool-manifest.json"),
      '{"changed":true}',
    );
  },
  "Linux executable mode lost": ({ manifest }) => {
    manifest.archives[1].executableMode.mode = "0o644";
  },
  "SBOM substituted": ({ input }) => {
    writeFileSync(
      join(input.directory, "source-sbom.cdx.json"),
      '{"changed":true}',
    );
  },
};
for (const [name, mutate] of Object.entries(mutations))
  test(`publication rejects ${name}`, (t) => {
    const data = fixture(t);
    mutate(data);
    data.serialize();
    if (name === "different manifest digest")
      data.input.manifestSha = "0".repeat(64);
    assert.throws(() => verifyPublication(data.input));
  });

// Structural fixtures represent native npm's verified output. They do not claim
// that their dummy envelopes have real signatures or execute the crypto verifier.
function provenanceFixture() {
  const expected = { version: "1.0.0", source, publicationRun: 456 };
  const archive = { package: "@hadden-industries/markdown-quality" };
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        buildType:
          "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
        externalParameters: {
          workflow: {
            ref: "refs/heads/main",
            repository: `https://github.com/${repository}`,
            path: ".github/workflows/publish.yml",
          },
        },
        resolvedDependencies: [
          {
            uri: `git+https://github.com/${repository}@refs/heads/main`,
            digest: { gitCommit: source },
          },
        ],
        internalParameters: { github: { event_name: "workflow_dispatch" } },
      },
      runDetails: {
        builder: { id: "https://github.com/actions/runner/github-hosted" },
        metadata: {
          invocationId: `https://github.com/${repository}/actions/runs/456/attempts/1`,
        },
      },
    },
  };
  const audit = {
    invalid: [],
    missing: [],
    verified: [
      {
        name: archive.package,
        version: "1.0.0",
        registry: "https://registry.npmjs.org/",
        attestationBundles: [],
      },
    ],
  };
  const serialize = () => {
    audit.verified[0].attestationBundles = [
      {
        predicateType: statement.predicateType,
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
          },
        },
      },
    ];
  };
  serialize();
  return { expected, archive, statement, audit, serialize };
}
test("prewrite controller continuation preserves the qualified tuple and plans only never-attempted requests", (t) => {
  const { input, manifest } = fixture(t);
  const original = verifyPublication(input).publicationOrigins;
  const prior = publicationHistoryFixture(1);
  Object.assign(prior.run, {
    id: Number(original.run),
    head_sha: source,
    status: "completed",
    conclusion: "failure",
  });
  prior.attempts[0].run = { ...prior.run };
  prior.set(1, [{ ...prior.job(1, "skipped"), steps: [] }]);
  const originsBytes = Buffer.from(JSON.stringify(original));
  Object.assign(input.context, {
    head: "b".repeat(40),
    publicationRun: "789",
    recoveryRun: original.run,
    recoveryAttempt: "1",
    recoveryOriginsSha: sha(originsBytes),
  });
  input.currentRef.object.sha = input.context.head;
  input.previous = {
    run: prior.run,
    jobs: prior.attempts[0].jobs,
    manifestBytes: readFileSync(join(input.directory, "release-manifest.json")),
    originsBytes,
    prewrite: prior,
  };
  const map = verifyPublication(input).publicationOrigins;
  assert.equal(map.artifactSource, source);
  assert.equal(map.manifestSha, input.manifestSha);
  assert.equal(map.version, manifest.version);
  const later = { ...prior.run, run_attempt: 2 };
  input.previous.prewrite = {
    run: later,
    attempts: [
      ...prior.attempts,
      { run: later, jobs: { total_count: 0, jobs: [] } },
    ],
  };
  assert.deepEqual(verifyPublication(input).publicationOrigins, map);
  input.previous.jobs = structuredClone(input.previous.jobs);
  input.previous.jobs.jobs[0].html_url = "https://example.test/updated";
  assert.deepEqual(verifyPublication(input).publicationOrigins, map);
  input.previous.jobs.jobs[0].id++;
  assert.throws(() => verifyPublication(input), assert.AssertionError);
  input.previous.jobs = prior.attempts[0].jobs;
  input.previous.prewrite.attempts[1].jobs = {
    total_count: 1,
    jobs: [prior.job(2, "failure")],
  };
  assert.throws(() => verifyPublication(input), /possible prior request/u);
  input.previous.prewrite = prior;
  assert.ok(
    map.records.every(
      (record) =>
        record.state === "planned" &&
        record.run === "789" &&
        record.source === input.context.head,
    ),
  );
  prior.set(1, [prior.job(1, "failure")]);
  input.previous.jobs = prior.attempts[0].jobs;
  assert.throws(() => verifyPublication(input), /possible prior request/u);
  assert.equal(JSON.parse(originsBytes).controlSource, source);
});

test("verified native provenance is bound to publication source and run", () => {
  const data = provenanceFixture();
  assert.equal(
    verifyReleaseProvenance(data.audit, [data.archive], data.expected)[0]
      .source,
    source,
  );
});
const provenanceMutations = {
  "missing native verification": (data) => {
    data.audit.verified = [];
  },
  "invalid native signature": (data) => {
    data.audit.invalid.push({ code: "EATTESTATIONVERIFY" });
  },
  "different source commit": (data) => {
    data.statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit =
      "b".repeat(40);
  },
  "different workflow": (data) => {
    data.statement.predicate.buildDefinition.externalParameters.workflow.path =
      ".github/workflows/evil.yml";
  },
  "topic workflow reference": (data) => {
    data.statement.predicate.buildDefinition.externalParameters.workflow.ref =
      "refs/heads/topic";
  },
  "different publication run": (data) => {
    data.expected.publicationRun = 457;
  },
  "unsupported provenance version": (data) => {
    data.statement.predicateType = "https://slsa.dev/provenance/v0.2";
  },
};
for (const [name, mutate] of Object.entries(provenanceMutations))
  test(`provenance rejects ${name}`, () => {
    const data = provenanceFixture();
    mutate(data);
    if (data.audit.verified.length) data.serialize();
    assert.throws(() =>
      verifyReleaseProvenance(data.audit, [data.archive], data.expected),
    );
  });

function recoveryFixture(t) {
  const data = fixture(t);
  const { input, manifest } = data;
  const control = "b".repeat(40);
  Object.assign(input.context, {
    head: control,
    publicationRun: "789",
    recoveryRun: "456",
    recoveryAttempt: "1",
  });
  input.currentRef.object.sha = control;
  input.previous = {
    run: {
      id: 456,
      run_attempt: 1,
      repository: { full_name: repository },
      path: ".github/workflows/publish.yml",
      event: "workflow_dispatch",
      head_branch: "main",
      head_sha: source,
      status: "completed",
      conclusion: "failure",
    },
    jobs: {
      total_count: 1,
      jobs: [
        {
          name: "publish",
          status: "completed",
          run_id: 456,
          run_attempt: 1,
          head_sha: source,
          steps: legacyPublicationSteps.map((name, index) => ({
            name,
            status: "completed",
            conclusion: index === 0 ? "failure" : "skipped",
          })),
        },
      ],
    },
    manifestBytes: readFileSync(join(input.directory, "release-manifest.json")),
    originsBytes: null,
  };
  return { ...data, control };
}

test("completed native receipts survive a later upload failure without replay or relabelled success", async (t) => {
  const { input, manifest } = fixture(t);
  input.context.decision = {
    channel: "latest",
    operationId: "release-native-upload-failure",
    reviewSha256: "e".repeat(64),
  };
  const original = verifyPublication(input).publicationOrigins;
  const originsBytes = Buffer.from(JSON.stringify(original));
  const stage = {
    name: "stage",
    run_id: 456,
    run_attempt: 1,
    head_sha: source,
    status: "completed",
    conclusion: "failure",
    steps: [
      ...reviewedChannelStagingSteps.map((name, index) => ({
        name,
        status: "completed",
        conclusion: index < 2 ? "success" : "skipped",
      })),
      {
        name: "Run actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
        status: "completed",
        conclusion: "failure",
      },
    ],
  };
  input.previous = {
    run: {
      id: 456,
      run_attempt: 1,
      repository: { full_name: repository },
      path: ".github/workflows/publish.yml",
      event: "workflow_dispatch",
      head_branch: "main",
      head_sha: source,
      status: "completed",
      conclusion: "failure",
    },
    jobs: {
      total_count: 4,
      jobs: [
        stage,
        { ...stage, name: "admit", conclusion: "success", steps: [] },
        { ...stage, name: "decision", conclusion: "success", steps: [] },
        { ...stage, name: "retained", conclusion: "skipped", steps: [] },
      ],
    },
    manifestBytes: readFileSync(join(input.directory, "release-manifest.json")),
    originsBytes,
  };
  input.context = {
    ...input.context,
    head: "b".repeat(40),
    publicationRun: "789",
    phase: "core",
    recoveryRun: "456",
    recoveryAttempt: "1",
    recoveryOriginsSha: sha(originsBytes),
  };
  input.currentRef.object.sha = input.context.head;
  assert.throws(
    () => verifyPublication(input),
    /Missing complete original native receipt/u,
  );
  const nativeJournals = new Map(
    manifest.archives.slice(0, 2).map((archive) => {
      const identity = {
        package: archive.package,
        version: manifest.version,
        sha256: archive.sha256,
        integrity: archive.integrity,
        tag: original.decision.channel,
        decision: original.decision,
        origin: { source, run: "456", attempt: "1" },
      };
      return [
        archive.name,
        Buffer.from(
          [
            { ...identity, state: "attempted" },
            {
              ...identity,
              state: "staged-awaiting-owner",
              stageId: `stage-${archive.name}`,
            },
          ]
            .map((record) => JSON.stringify(record) + "\n")
            .join(""),
        ),
      ];
    }),
  );
  const readJournal = (name) => nativeJournals.get(name);
  input.previous.journalFor = (name) => readJournal("win32-x64");
  assert.throws(
    () => verifyPublication(input),
    /Staging journal package mismatch/u,
  );
  input.previous.journalFor = readJournal;
  stage.steps[1].conclusion = "failure";
  assert.throws(() => verifyPublication(input));
  stage.steps[1].conclusion = "success";
  const continued = verifyPublication(input).publicationOrigins;
  assert.deepEqual(
    continued.records.map(({ state }) => state),
    ["retained", "retained", "planned"],
  );
  for (let index = 0; index < 2; index++)
    assert.deepEqual(continued.records[index], {
      ...original.records[index],
      state: "retained",
    });
  const env = preparePublicationEnvironment(
    manifest,
    input.manifestSha,
    continued,
    input.context,
  );
  assert.equal(env.STAGE_WIN32_X64, "false");
  assert.equal(env.STAGE_LINUX_X64, "false");
  assert.equal(env.STAGE_CORE, "true");
  assert.equal(input.previous.run.conclusion, "failure");
  assert.equal(stage.conclusion, "failure");
  let reads = 0;
  await verifyRetainedNativeOrigins({
    release: manifest,
    context: { manifestSha256: input.manifestSha, origins: continued },
    acquire: async () => {
      reads++;
      return {
        original: { run: input.previous.run, inventory: input.previous.jobs },
        file: (name) =>
          ({
            "frozen-release/release-manifest.json":
              input.previous.manifestBytes,
            "frozen-release/publication-origins.json": originsBytes,
            "staging-journal/linux-x64.jsonl": readJournal("linux-x64"),
            "staging-journal/win32-x64.jsonl": readJournal("win32-x64"),
          })[name],
      };
    },
  });
  assert.equal(reads, 1);
  input.previous.originsBytes = Buffer.from("{}");
  assert.throws(
    () => verifyPublication(input),
    "Substituted custody must remain a refusal",
  );
});

test("legacy partial publication preserves Windows origin and only plans unattempted Linux/core", (t) => {
  const { input, manifest, control } = recoveryFixture(t);
  const map = verifyPublication(input).publicationOrigins;
  assert.deepEqual(map.records, [
    {
      package: manifest.archives[0].package,
      source,
      run: "456",
      attempt: "1",
      state: "retained",
    },
    ...manifest.archives.slice(1).map((a) => ({
      package: a.package,
      source: control,
      run: "789",
      attempt: "1",
      state: "planned",
    })),
  ]);
  const env = preparePublicationEnvironment(
    manifest,
    input.manifestSha,
    map,
    input.context,
  );
  assert.equal(env.STAGE_WIN32_X64, "false");
  assert.equal(env.STAGE_LINUX_X64, "true");
  assert.equal(env.STAGE_CORE, "false");
  assert.equal(env.RELEASE_VERSION, "1.0.0");
});

for (const conclusion of ["success", "failure", "cancelled", "timed_out"])
  test(`an attempted ${conclusion} publication is always retained, never planned again`, (t) => {
    const { input } = recoveryFixture(t);
    input.previous.jobs.jobs[0].steps[1].conclusion = conclusion;
    const map = verifyPublication(input).publicationOrigins;
    assert.deepEqual(
      map.records.map((r) => r.state),
      ["retained", "retained", "planned"],
    );
    assert.equal(map.records[1].run, "456");
  });

const recoveryMutations = {
  "missing prior evidence": (d) => {
    d.input.previous = undefined;
  },
  "live prior publication": (d) => {
    d.input.previous.run.status = "in_progress";
  },
  "foreign prior repository": (d) => {
    d.input.previous.run.repository.full_name = "other/repository";
  },
  "different prior workflow": (d) => {
    d.input.previous.run.path = ".github/workflows/other.yml";
  },
  "different prior branch": (d) => {
    d.input.previous.run.head_branch = "topic";
  },
  "prior attempt substituted": (d) => {
    d.input.previous.run.run_attempt = 2;
  },
  "prior job attempt substituted": (d) => {
    d.input.previous.jobs.jobs[0].run_attempt = 2;
  },
  "prior job source substituted": (d) => {
    d.input.previous.jobs.jobs[0].head_sha = "c".repeat(40);
  },
  "truncated prior jobs": (d) => {
    d.input.previous.jobs.total_count = 2;
  },
  "missing effect step": (d) => {
    d.input.previous.jobs.jobs[0].steps.pop();
  },
  "duplicate effect step": (d) => {
    d.input.previous.jobs.jobs[0].steps.push({
      ...d.input.previous.jobs.jobs[0].steps[0],
    });
  },
  "unknown prior effect": (d) => {
    d.input.previous.jobs.jobs[0].steps[0].conclusion = "unknown";
  },
  "nonterminal prior effect": (d) => {
    d.input.previous.jobs.jobs[0].steps[0].status = "in_progress";
  },
  "different prior manifest": (d) => {
    d.input.previous.manifestBytes = Buffer.from("{}");
  },
  "legacy publisher at changed control source": (d) => {
    d.input.previous.run.head_sha = d.control;
    d.input.previous.jobs.jobs[0].head_sha = d.control;
  },
  "recovery of this same run": (d) => {
    d.input.context.publicationRun = "456";
  },
};
for (const [name, mutate] of Object.entries(recoveryMutations))
  test(`recovery rejects ${name}`, (t) => {
    const d = recoveryFixture(t);
    mutate(d);
    assert.throws(() => verifyPublication(d.input));
  });

test("repeated recovery keeps old retained origin and binds newly attempted package to its actual prior control", (t) => {
  const d = recoveryFixture(t);
  const prior = verifyPublication(d.input).publicationOrigins;
  const originsBytes = Buffer.from(JSON.stringify(prior));
  Object.assign(d.input.context, {
    head: "c".repeat(40),
    publicationRun: "900",
    recoveryRun: "789",
    recoveryAttempt: "1",
    recoveryOriginsSha: sha(originsBytes),
  });
  d.input.currentRef.object.sha = d.input.context.head;
  Object.assign(d.input.previous.run, { id: 789, head_sha: d.control });
  Object.assign(d.input.previous.jobs.jobs[0], {
    run_id: 789,
    head_sha: d.control,
  });
  d.input.previous.jobs.jobs[0].steps[0].conclusion = "skipped";
  d.input.previous.jobs.jobs[0].steps[1].conclusion = "failure";
  d.input.previous.originsBytes = originsBytes;
  const map = verifyPublication(d.input).publicationOrigins;
  assert.deepEqual(map.records[0], prior.records[0]);
  assert.deepEqual(map.records[1], { ...prior.records[1], state: "retained" });
  assert.equal(map.records[2].run, "900");
  assert.equal(map.records[2].source, d.input.context.head);
  d.input.context.recoveryOriginsSha = "";
  assert.throws(() => verifyPublication(d.input), /digest/u);
  d.input.context.recoveryOriginsSha = "f".repeat(64);
  assert.throws(() => verifyPublication(d.input));
});

test("origin map rejects extra, duplicate, missing and unknown fields and context drift", (t) => {
  const { input, manifest } = recoveryFixture(t);
  const map = verifyPublication(input).publicationOrigins;
  const expected = { ...map };
  delete expected.schemaVersion;
  delete expected.records;
  const bad = [
    { ...map, extra: true },
    { ...map, records: [map.records[0], map.records[0], map.records[2]] },
    { ...map, records: map.records.slice(1) },
    {
      ...map,
      records: map.records.map((r, i) => (i === 0 ? { ...r, extra: true } : r)),
    },
    { ...map, run: "999" },
    { ...map, controlSource: "d".repeat(40) },
    {
      ...map,
      records: map.records.map((r, i) =>
        i === 1 ? { ...r, state: "retained", run: map.run } : r,
      ),
    },
  ];
  for (const candidate of bad)
    assert.throws(() =>
      validatePublicationOrigins(candidate, expected, manifest.archives),
    );
  assert.throws(() =>
    preparePublicationEnvironment(manifest, input.manifestSha, map, {
      ...input.context,
      publicationAttempt: "2",
    }),
  );
  assert.throws(() =>
    preparePublicationEnvironment(manifest, input.manifestSha, map, {
      ...input.context,
      head: "d".repeat(40),
    }),
  );
});

test("publication stops if main advances after admission", () => {
  const context = {
    repository,
    event: "workflow_dispatch",
    ref: "refs/heads/main",
    workflowRef: `${repository}/.github/workflows/publish.yml@refs/heads/main`,
    head: source,
    phase: "natives",
  };
  verifyCurrentPublicationRef(
    { ref: "refs/heads/main", object: { sha: source } },
    context,
  );
  assert.throws(() =>
    verifyCurrentPublicationRef(
      { ref: "refs/heads/main", object: { sha: "b".repeat(40) } },
      context,
    ),
  );
});

test("downstream archive admission rejects replacement, integrity drift and escaping filenames", (t) => {
  const { input, manifest } = fixture(t);
  verifyPublicationArchiveBytes(input.directory, manifest);
  const archive = manifest.archives[0];
  const original = readFileSync(join(input.directory, archive.filename));
  writeFileSync(join(input.directory, archive.filename), "replaced");
  assert.throws(() => verifyPublicationArchiveBytes(input.directory, manifest));
  writeFileSync(join(input.directory, archive.filename), original);
  const originalIntegrity = archive.integrity;
  archive.integrity = `sha512-${"A".repeat(86)}==`;
  assert.throws(() => verifyPublicationArchiveBytes(input.directory, manifest));
  archive.integrity = originalIntegrity;
  archive.filename = "../outside.tgz";
  assert.throws(() => verifyPublicationArchiveBytes(input.directory, manifest));
});

test("mixed provenance needs the admitted per-package source and complete invocation including attempt", () => {
  const first = provenanceFixture(),
    second = provenanceFixture();
  second.archive.package = "@hadden-industries/markdown-quality-linux-x64";
  second.audit.verified[0].name = second.archive.package;
  second.statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit =
    "b".repeat(40);
  second.statement.predicate.runDetails.metadata.invocationId = `https://github.com/${repository}/actions/runs/789/attempts/2`;
  second.serialize();
  const archives = [first.archive, second.archive];
  const audit = {
    invalid: [],
    missing: [],
    verified: [...first.audit.verified, ...second.audit.verified],
  };
  assert.throws(() => verifyReleaseProvenance(audit, archives, first.expected));
  const expected = {
    ...first.expected,
    publicationOrigins: {
      records: [
        { package: first.archive.package, source, run: "456", attempt: "1" },
        {
          package: second.archive.package,
          source: "b".repeat(40),
          run: "789",
          attempt: "2",
        },
      ],
    },
  };
  assert.deepEqual(
    verifyReleaseProvenance(audit, archives, expected).map((r) => r.invocation),
    expected.publicationOrigins.records.map(invocation),
  );
  expected.publicationOrigins.records[1].attempt = "1";
  assert.throws(() => verifyReleaseProvenance(audit, archives, expected));
});

test("ordinary releases retain strict same-source and common invocation admission", (t) => {
  const { input } = fixture(t);
  const map = verifyPublication(input).publicationOrigins;
  assert.equal(map.recovery, null);
  assert.ok(
    map.records.every(
      (r) =>
        r.source === source &&
        r.run === "456" &&
        r.attempt === "1" &&
        r.state === "planned",
    ),
  );
  input.context.recoveryAttempt = "1";
  assert.throws(() => verifyPublication(input));
});

test("only staging has OIDC; pilot approval and stable promotion remain separate", () => {
  const text = readFileSync(
    new URL("../.github/workflows/publish.yml", import.meta.url),
    "utf8",
  );
  const publisher = text.slice(text.indexOf("  stage:\n"));
  assert.equal((text.match(/id-token: write/gu) || []).length, 1);
  assert.match(publisher, /id-token: write/u);
  assert.equal(
    (publisher.match(/stage-release-package.js /gu) || []).length,
    1,
  );
  assert.equal(
    (publisher.match(/wait-registry-integrity.js --absent/gu) || []).length,
    1,
  );
  assert.equal(
    (publisher.match(/--current-ref provider\/current-ref.json/gu) || [])
      .length,
    1,
  );
  assert.match(
    publisher,
    /name: Stage core-only archive under reviewed channel\s+if: steps\.staging_history\.outputs\.admitted == 'true' && env\.STAGE_CORE == 'true'/u,
  );
  assert.ok(!publisher.includes("--native-only"));
  assert.ok(!text.includes("--tag latest"));
  assert.ok(!text.includes("distribution-tag:"));
  assert.ok(!text.includes("STAGING_PHASE"));
  assert.ok(!text.includes("npm publish "));
  assert.ok(!text.includes("npm stage approve"));
  assert.ok(!text.includes("npm dist-tag"));
  assert.ok(!text.includes("npm pack"));
  assert.ok(
    !text.includes("  registry:\n"),
    "Public qualification requires an explicit continuation after owner approval",
  );
});

test("core staging requires retained native requests and a deliberate continuation", (t) => {
  const { input, manifest } = recoveryFixture(t);
  input.context.phase = "core";
  input.previous.jobs.jobs[0].name = "stage";
  input.previous.jobs.jobs[0].steps.forEach((step, index) => {
    step.name = stagingSteps[index];
  });
  let map = verifyPublication(input).publicationOrigins;
  assert.throws(
    () =>
      preparePublicationEnvironment(
        manifest,
        input.manifestSha,
        map,
        input.context,
      ),
    /Both native/u,
  );
  input.previous.jobs.jobs[0].steps[1].conclusion = "success";
  map = verifyPublication(input).publicationOrigins;
  const environment = preparePublicationEnvironment(
    manifest,
    input.manifestSha,
    map,
    input.context,
  );
  assert.equal(environment.STAGE_CORE, "true");
  assert.equal(environment.STAGE_WIN32_X64, "false");
  assert.equal(environment.STAGE_LINUX_X64, "false");
});
