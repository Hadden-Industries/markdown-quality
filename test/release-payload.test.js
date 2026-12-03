// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { native } from "../scripts/commands.js";
import { gitSource } from "../scripts/github-release.js";
import {
  nodeSupport,
  resolveQualificationMatrix,
} from "../scripts/node-matrix.js";
import { prepareGithubRelease } from "../scripts/prepare-github-release.js";
import {
  hash,
  releaseMaterialPaths,
  releaseNames,
  repository,
  verifyBundle,
  verifyPayloads,
} from "../scripts/release-assets.js";
import {
  registryJobNames,
  releaseQualificationJobNames,
} from "../scripts/release-qualification.js";
import { bindStagingReconciliation } from "../scripts/release-staging-evidence.js";
import { consumer } from "./helpers.js";
import { fixtureJobLabels } from "./node-matrix-fixture.js";
import { releaseFixture } from "./release-fixture.js";
import { pythonVersion } from "./qualification-host.js";
import { repositoryPython } from "../scripts/python-target.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const archives = process.env.MARKDOWN_QUALITY_PAYLOAD_FIXTURE_ARCHIVES;
const upstream = process.env.MARKDOWN_QUALITY_SNAPPER_SOURCE_ARCHIVE;

test("the retained native payload still contains the original three members and source materials", (t) => {
  const { qualified } = releaseFixture(t, true, undefined, "3.0.4");
  const names = releaseNames(qualified);
  assert.equal(names.filter((name) => name.endsWith(".tgz")).length, 3);
  for (const name of [
    "native-build.json",
    "native-rights.json",
    "snapper-0.11.9-source.tar.gz",
  ])
    assert.ok(names.includes(name), name);
});

test(
  "the offline one-core payload preserves actual archive and extractor bytes",
  {
    skip:
      !(archives && upstream) &&
      "Supply the frozen core tuple and checksum-pinned corresponding source",
  },
  (t) => {
    const scratch = consumer(t);
    const input = join(scratch, "input");
    const bundle = join(scratch, "bundle");
    mkdirSync(input);
    const put = (name, value) => {
      const bytes = Buffer.isBuffer(value) ? value : json(value);
      writeFileSync(join(input, name), bytes);
      return hash(bytes);
    };
    const manifest = JSON.parse(
      readFileSync(join(archives, "release-manifest.json")),
    );
    const [core] = manifest.archives;
    assert.equal(
      put(core.filename, readFileSync(join(archives, core.filename))),
      core.sha256,
    );
    assert.equal(
      put(
        "source-sbom.cdx.json",
        readFileSync(join(archives, "source-sbom.cdx.json")),
      ),
      manifest.sbom.sha256,
    );
    const matrix = resolveQualificationMatrix();
    manifest.qualificationMatrix = matrix;
    manifest.runtimePolicy = nodeSupport;
    const manifestSha256 = put("release-manifest.json", manifest);
    const {
      version,
      source: { head: source },
      wasm,
      toolManifestSha256,
    } = manifest;
    const fixtureDigest = hash(Buffer.from("independent fixture statement"));
    const evidence = {};
    for (const [name, expected] of Object.entries(manifest.wasmEvidence)) {
      evidence[name] = put(name, readFileSync(join(archives, name)));
      assert.equal(evidence[name], expected);
    }
    const { packages } = JSON.parse(
      gunzipSync(readFileSync(join(input, "wasm-embedded-rust-audit.json.gz"))),
    );
    const rustRef = (index) => `fixture-crate-${index}`;
    const rust = packages.flatMap((item, index) =>
      item.kind === "build"
        ? []
        : [
            {
              "bom-ref": rustRef(index),
              type: "library",
              name: item.name,
              version: item.version,
              purl: `pkg:cargo/${item.name}@${item.version}`,
            },
          ],
    );
    const coreRoot = {
      "bom-ref": "fixture-core",
      type: "application",
      name: core.package,
      version,
      hashes: [{ alg: "SHA-256", content: core.sha256 }],
    };
    const coreBom = {
      bomFormat: "CycloneDX",
      specVersion: "1.7",
      metadata: { component: coreRoot },
      components: rust,
      dependencies: packages.flatMap((item, index) =>
        item.kind === "build"
          ? []
          : [
              {
                ref: rustRef(index),
                dependsOn: (item.dependencies ?? [])
                  .filter((target) => packages[target].kind !== "build")
                  .map(rustRef),
              },
            ],
      ),
    };
    const formatter = packages.findIndex(({ root }) => root);
    assert.equal(
      coreBom.dependencies.find(({ ref }) => ref === rustRef(formatter))
        .dependsOn.length,
      14,
    );
    const distribution = {
      bomFormat: "CycloneDX",
      specVersion: "1.7",
      metadata: { component: { "bom-ref": "fixture-distribution" } },
      components: [{ ...coreRoot, components: rust }],
      dependencies: coreBom.dependencies,
    };
    const payloads = {
      "core-distribution.cdx.json": coreBom,
      "distribution-sbom.cdx.json": distribution,
      "recipient-rust-audit.json.gz": readFileSync(
        join(input, "wasm-embedded-rust-audit.json.gz"),
      ),
    };
    for (const runner of matrix.os)
      for (const layout of ["root", "isolated"])
        payloads[`consumer-${runner}-${layout}.cdx.json`] = {
          bomFormat: "CycloneDX",
          specVersion: "1.5",
          components: [
            {
              ...coreRoot,
              hashes: [
                {
                  alg: "SHA-512",
                  content: Buffer.from(
                    core.integrity.slice(7),
                    "base64",
                  ).toString("hex"),
                },
              ],
            },
          ],
        };
    const completeDistribution = {
      schemaVersion: 2,
      source,
      version,
      manifestSha256,
      payloads: Object.entries(payloads).map(([name, value]) => ({
        name,
        sha256: (evidence[name] = put(name, value)),
      })),
    };
    evidence["distribution-evidence.json"] = put(
      "distribution-evidence.json",
      completeDistribution,
    );
    for (const name of [
      "security-evidence.json",
      "public-security-evidence.json",
    ])
      evidence[name] = put(name, { source, manifestSha256 });
    for (const name of [
      "staging-provider.json",
      "publication-history.json",
      "signed-tag.json",
    ])
      evidence[name] = put(name, { fixture: true });

    const provider = (run, workflow, jobs) => {
      put(`${run === "10" ? "candidate" : "publication"}-provider.json`, {
        run: {
          id: +run,
          run_attempt: 1,
          repo: repository,
          repository: { full_name: repository },
          path: workflow,
          head_branch: "main",
          head_sha: source,
          event: "workflow_dispatch",
          status: "completed",
          conclusion: "success",
        },
        jobs: {
          total_count: jobs.length,
          jobs: jobs.map((name) => ({
            name,
            run_id: +run,
            run_attempt: 1,
            head_sha: source,
            labels: fixtureJobLabels(name),
            status: "completed",
            conclusion: "success",
          })),
        },
      });
      return {
        run,
        attempt: "1",
        source,
        workflow,
        jobs,
        event: "workflow_dispatch",
      };
    };
    const candidate = {
      ...provider(
        "10",
        ".github/workflows/release-qualification.yml",
        releaseQualificationJobNames(matrix, nodeSupport),
      ),
      matrix,
      runtimePolicy: nodeSupport,
    };
    const publication = provider(
      "11",
      ".github/workflows/release-registry.yml",
      registryJobNames(matrix),
    );
    const reports = {};
    const engine = {
      wasmSha256: wasm.engine.wasm.sha256,
      glueSha256: wasm.engine.glue.sha256,
      toolManifestSha256,
    };
    for (const kind of ["candidate", "registry"])
      for (const os of matrix.os)
        for (const node of matrix.node) {
          const platform = os.startsWith("windows") ? "win32-x64" : "linux-x64";
          const qualification =
            kind === "candidate"
              ? "transported candidate archives"
              : "public registry";
          const header = {
            schemaVersion: 2,
            candidate: source,
            node: `v${node}`,
          };
          const records = [
            core,
            ...["root", "isolated"].map((layout) => {
              const observation = {
                layout,
                platform,
                installedVersion: version,
                engine,
                allInstalledFileHashesVerified: true,
                offlineFrozenLockReinstall: true,
                credentialFreeOfflineRuntime: true,
                unchangedDocumentAndConvergentFormatting: true,
                frozenTransportedArchiveInstall: kind === "candidate",
                lifecycleScripts: "disabled",
                lockSha256: fixtureDigest,
                runtimeQualification: { fixture: true },
              };
              return {
                ...observation,
                evidence: {
                  filename: `${layout}-qualification.json`,
                  sha256: hash(jsonLfn({ ...header, ...observation })),
                },
              };
            }),
          ];
          const performance =
            kind === "candidate" && node === nodeSupport.reference
              ? {
                  schemaVersion: 1,
                  python: pythonVersion,
                  corpora: Object.fromEntries(
                    ["owlapi", "webvowl"].map((name) => [
                      name,
                      {
                        observations: Array.from({ length: 6 }, () => ({
                          activeDescendants: 0,
                        })),
                        completeDiagnosticAndSelectedSourceParity: true,
                        observedP95Ms: 1000,
                        peakTreeBytes: 1200,
                      },
                    ]),
                  ),
                }
              : undefined;
          const name = `${kind}-${os}-${node}.json`;
          reports[name] = {
            platform,
            node,
            qualification,
            sha256: put(name, {
              ...header,
              version,
              npm: nodeSupport.consumerNpm,
              manifestSha256,
              passed: true,
              archives: [
                {
                  package: core.package,
                  sha256: core.sha256,
                  integrity: core.integrity,
                },
              ],
              records,
              platform,
              qualification,
              performance,
            }),
          };
        }

    const performanceAdmission = JSON.stringify({
      schemaVersion: 1,
      passed: true,
      candidateCommit: source,
      candidateManifestSha256: manifestSha256,
      laneEvidenceSha256: {
        "windows-x64": fixtureDigest,
        "ubuntu-26.04-x64": hash(Buffer.from("separate fixture")),
      },
      workloads: Object.fromEntries(
        ["windows-x64", "ubuntu-26.04-x64"].map((lane) => [
          lane,
          {
            "sdk-dirty-check-32": { status: "passed" },
            "sdk-dirty-preview-32": { status: "passed" },
          },
        ]),
      ),
    });
    const approval = {
      schemaVersion: 3,
      version,
      source,
      manifestSha256,
      repository,
      owner: "maksymshostak",
      acceptedAt: "2026-12-03T00:00:00Z",
      operationId: "offline-core-fixture",
      controller: source,
      controllerDeltaSha256: fixtureDigest,
      candidate: { run: "10", attempt: "1" },
      channel: "pilot",
      guards: {
        selectedLabels: { [core.package]: null },
        defaults: { [core.package]: "3.0.4" },
        githubLatest: 99,
      },
    };
    evidence["release-review.json"] = put("release-review.json", {
      ...approval,
      phase: "review",
      decisions: Object.fromEntries(
        ["semver", "security", "wasmRights", "retention"].map((name) => [
          name,
          {
            outcome: "accepted",
            reviewer: "Offline fixture reviewer",
            rationale: "An explicit structurally complete offline fixture.",
            independent: true,
            evidence: [
              { url: "https://example.test/fixture", sha256: fixtureDigest },
            ],
          },
        ]),
      ),
      readiness: {
        artifact: {
          version,
          source,
          manifestSha256,
          coreSha256: core.sha256,
          coreIntegrity: core.integrity,
        },
        performanceAdmission,
        performanceAdmissionSha256: hash(Buffer.from(performanceAdmission)),
        restore: {
          version: "3.0.4",
          originalIntegrities: {
            [core.package]:
              "sha512-2YVWxoVT08deFuheG4GvmGPZYNs88sKl3cCarFYRHCEinvAM+KckfttubbMEN3plLzJJuTJ55MHy/nakHlytcg==",
            [`${core.package}-win32-x64`]:
              "sha512-/+fATMKrmf4guf5GAKEsL6Cs+swwn1UP4DzSHw6ojiYbcUrCmaBCE2iF+Tf66uyUPimQQY5T0C1sCfiKq34bgA==",
            [`${core.package}-linux-x64`]:
              "sha512-v/B5yLiMVhBSGBoUV5Y+xyOB7LY6BhZyeYRO08/NUPwDXcyMs0oJuCMUKLKtkbZGsyf/wrHz62DwiJO/30TkkQ==",
          },
          observedAssignmentsSha256: fixtureDigest,
          platforms: Object.fromEntries(
            ["win32-x64", "linux-x64"].map((platform) => [
              platform,
              {
                freshInstall: true,
                offlineLockReplay: true,
                checkAndFormat: true,
                originalsSha256: fixtureDigest,
              },
            ]),
          ),
        },
      },
    });
    const reviewSha256 = evidence["release-review.json"];
    evidence["release-acceptance.json"] = put("release-acceptance.json", {
      ...approval,
      phase: "acceptance",
      reviewSha256,
      publicQualificationRun: "11",
      publicQualificationAttempt: "1",
      immutabilityObservation: {},
    });
    const origin = {
      package: core.package,
      source,
      run: "12",
      attempt: "1",
      state: "planned",
      reviewSha256,
    };
    const decision = {
      channel: "pilot",
      operationId: approval.operationId,
      reviewSha256,
    };
    const originsSha256 = put("publication-origins.json", {
      version,
      artifactSource: source,
      manifestSha: manifestSha256,
      candidateRun: "10",
      records: [origin],
    });
    const qualified = {
      schemaVersion: 3,
      version,
      source,
      channel: "pilot",
      decision,
      manifestSha256,
      wasm,
      toolManifestSha256,
      origins: [origin],
      originsSha256,
      archives: [core],
      candidate,
      publication,
      reports,
      evidence,
      materials: {},
    };
    const journal = Buffer.from(
      JSON.stringify({
        state: "attempted",
        package: core.package,
        version,
        sha256: core.sha256,
        integrity: core.integrity,
        tag: "pilot",
        origin,
        decision,
      }) + "\n",
    );
    evidence["stage-core.jsonl"] = put("stage-core.jsonl", journal);
    evidence["stage-core-reconciliation.json"] = put(
      "stage-core-reconciliation.json",
      bindStagingReconciliation(journal, core, origin, qualified),
    );
    qualified.materials["snapper-source.tar.gz"] = put(
      "snapper-source.tar.gz",
      readFileSync(upstream),
    );
    for (const [name, path] of Object.entries(releaseMaterialPaths(version)))
      qualified.materials[name] = hash(
        native("git", ["show", `${source}:${path}`], {
          cwd: root,
          encoding: null,
        }),
      );

    prepareGithubRelease(qualified, input, bundle, root);
    const sourceArchive = gitSource(qualified, root);
    assert.ok(
      verifyBundle(qualified, bundle, sourceArchive).some(
        ({ name }) => name === "snapper-wasm.patch",
      ),
    );
    const names = releaseNames(qualified);
    assert.equal(names.filter((name) => name.endsWith(".tgz")).length, 1);
    assert.ok(names.includes("NOTICE"));
    assert.ok(!names.includes("native-rights.json"));
    assert.throws(
      () =>
        releaseNames({
          ...qualified,
          archives: [core, { ...core, package: `${core.package}-win32-x64` }],
        }),
      /release family/u,
    );
    assert.throws(() =>
      releaseNames({
        ...qualified,
        materials: {
          ...qualified.materials,
          "native-build.json": fixtureDigest,
        },
      }),
    );

    // A flat writer uses the same logical payload reader. Reopen the compact
    // container to change only the selected evidence in each negative fixture.
    const logical = join(scratch, "logical");
    mkdirSync(logical);
    native(repositoryPython(root), [
      "-I",
      "-B",
      join(root, "scripts/extract-artifact.py"),
      join(bundle, "release-evidence.zip"),
      logical,
      "64000000",
    ]);
    for (const name of readdirSync(bundle).filter(
      (name) =>
        name !== "release-evidence.zip" &&
        name !== "release-evidence-manifest.json",
    ))
      writeFileSync(join(logical, name), readFileSync(join(bundle, name)), {
        flag: "wx",
      });
    assert.equal(
      verifyPayloads(qualified, logical, sourceArchive).length,
      names.length,
    );
    for (const changed of [
      { ...completeDistribution, releaseQualification: "incomplete" },
      {
        ...completeDistribution,
        payloads: completeDistribution.payloads.filter(
          ({ name }) => !name.includes("ubuntu"),
        ),
      },
    ]) {
      const bytes = json(changed);
      writeFileSync(join(logical, "distribution-evidence.json"), bytes);
      assert.throws(() =>
        verifyPayloads(
          {
            ...qualified,
            evidence: {
              ...evidence,
              "distribution-evidence.json": hash(bytes),
            },
          },
          logical,
          sourceArchive,
        ),
      );
    }
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      json(completeDistribution),
    );
    const withoutProof = { ...evidence };
    delete withoutProof["wasm-embedded-rust-audit.json.gz"];
    assert.throws(() =>
      verifyPayloads(
        { ...qualified, evidence: withoutProof },
        logical,
        sourceArchive,
      ),
    );
    const missingEdges = json({ ...coreBom, dependencies: [] });
    const coreName = "core-distribution.cdx.json";
    writeFileSync(join(logical, coreName), missingEdges);
    const modifiedDistribution = json({
      ...completeDistribution,
      payloads: completeDistribution.payloads.map((entry) =>
        entry.name === coreName
          ? { ...entry, sha256: hash(missingEdges) }
          : entry,
      ),
    });
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      modifiedDistribution,
    );
    assert.throws(
      () =>
        verifyPayloads(
          {
            ...qualified,
            evidence: {
              ...evidence,
              [coreName]: hash(missingEdges),
              "distribution-evidence.json": hash(modifiedDistribution),
            },
          },
          logical,
          sourceArchive,
        ),
      /dependency relationships differ/u,
    );
    writeFileSync(join(logical, coreName), json(coreBom));
    writeFileSync(
      join(logical, "distribution-evidence.json"),
      json(completeDistribution),
    );
    unlinkSync(join(logical, "recipient-rust-audit.json.gz"));
    assert.throws(() => verifyPayloads(qualified, logical, sourceArchive), {
      code: "ENOENT",
    });
  },
);

const jsonLfn = (value) => Buffer.from(JSON.stringify(value) + "\n");
