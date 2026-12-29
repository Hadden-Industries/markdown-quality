// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import {
  snapperEngineIdentityFor,
  snapperEngineIdentitySchema,
} from "../src/snapper-tool.js";
import { engineIdentitySchema } from "../src/engine-identity.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { nodeSupport } from "./node-matrix.js";
import { createHash } from "node:crypto";
import { supportsPython } from "./python-target.js";
import {
  releaseContract,
  requiresCorpusMeasurements,
  verifyReleaseManifestMembership,
} from "./release-coordinates.js";
import { validateInstalledLayoutEvidence } from "./installed-layout-contract.js";
import { sameJobExecution } from "./github-job-execution.js";
import {
  assertMatrixJobLabel,
  ubuntuRunner,
  windowsRunner,
} from "./runner-policy.js";
import { repository } from "./release-identity.js";
import { verifyGeneratedCorpusEvidence } from "./generated-corpus-evidence.js";
import corpusOracles from "../test/fixtures/performance-oracles.json" with { type: "json" };

function verifyPinnedCorpus(name, corpus, pinned, archivedIncumbent) {
  assert.equal(
    corpus.manifestSha256,
    pinned.manifestSha256,
    `${name} corpus manifest differs from the pinned identity`,
  );
  const incumbent = corpus.incumbentResultSha256WithoutVersion;
  assert.equal(
    incumbent === undefined ? archivedIncumbent : incumbent,
    pinned.resultSha256WithoutVersion,
    `${name} corpus incumbent differs from the pinned oracle`,
  );
}

function verifyReviewedDiagnosticAdditions(name, corpus, version, wasmSha256) {
  const digest = corpus.reviewedDiagnosticAdditionsSha256;
  const reviewed = corpusOracles.reviewedDiagnosticAdditions["4.0.1"];
  const reviewedWasm =
    version === "4.0.1" &&
    (wasmSha256 === undefined || wasmSha256 === reviewed.wasmSha256);
  if (reviewedWasm && (wasmSha256 !== undefined || digest !== undefined)) {
    assert.equal(
      digest,
      reviewed.corpora[name],
      `${name} reviewed diagnostic additions differ from the pinned oracle`,
    );
  } else {
    assert.equal(digest, undefined, `${name} unexpected diagnostic additions`);
  }
}

function verifyCorpusCorrectness(evidence, version, wasmSha256) {
  assert.equal(
    evidence?.schemaVersion,
    1,
    "Invalid corpus correctness evidence",
  );
  assert.ok(
    supportsPython(evidence.python),
    "Missing or unsupported corpus Python identity",
  );
  verifyCorpusNames(evidence.corpora ?? {});
  for (const [name, pinned] of Object.entries(corpusOracles.corpora)) {
    const corpus = evidence.corpora[name];
    assert.equal(corpus.completeDiagnosticAndSelectedSourceParity, true);
    verifyPinnedCorpus(name, corpus, pinned);
    verifyReviewedDiagnosticAdditions(name, corpus, version, wasmSha256);
    assert.match(
      corpus.resultSha256,
      /^[a-f0-9]{64}$/u,
      "Invalid corpus resultSha256",
    );
  }
}

/** Use the same projection when recording and reopening a measured original. */
function projectMeasuredCorpora(corpora) {
  return Object.fromEntries(
    Object.entries(corpora).map(([name, result]) => [
      name,
      {
        completeDiagnosticAndSelectedSourceParity:
          result.completeDiagnosticAndSelectedSourceParity,
        observedP95Ms: result.observedP95Ms,
        peakTreeBytes: result.peakTreeBytes,
        manifestSha256: result.manifest.sha256,
        incumbentResultSha256WithoutVersion:
          result.incumbentResultSha256WithoutVersion,
        ...(Object.hasOwn(result, "reviewedDiagnosticAdditionsSha256") && {
          reviewedDiagnosticAdditionsSha256:
            result.reviewedDiagnosticAdditionsSha256,
        }),
        observations: result.observations.map(
          ({ elapsedMs, peakTreeBytes, activeDescendants, resultSha256 }) => ({
            elapsedMs,
            peakTreeBytes,
            activeDescendants,
            resultSha256,
          }),
        ),
      },
    ]),
  );
}

function readMeasuredCorpusOriginal(bytes, { version, node, platform }) {
  assert.notEqual(
    releaseContract(version).backend,
    "first-party",
    "Schema 1 is historical evidence only",
  );
  const original = JSON.parse(bytes);
  assert.equal(original.schemaVersion, 1, "Invalid measured original schema");
  assert.equal(
    original.platform,
    platform.split("-")[0],
    "Measured original belongs to another platform",
  );
  assert.equal(
    original.node,
    node,
    "Measured original belongs to another Node version",
  );
  assert.equal(
    original.mode,
    undefined,
    "Measured receipt requires a measured original",
  );
  verifyCorpusNames(original.corpora);
  for (const [name, pinned] of Object.entries(corpusOracles.corpora)) {
    const corpus = original.corpora[name];
    const hasFindings = pinned.diagnosticCount > 0;
    assert.ok(Array.isArray(corpus.observations));
    for (const sample of corpus.observations) {
      assert.equal(
        sample.version,
        version,
        `${name} measured original belongs to another package version`,
      );
      assert.equal(sample.timedOut, false, `${name} measured sample timed out`);
      assert.equal(
        sample.exitCode,
        hasFindings ? 1 : 0,
        `${name} measured sample exit code differs from the corpus oracle`,
      );
      assert.equal(
        sample.outcome,
        hasFindings ? "findings" : "clean",
        `${name} measured sample outcome differs from the corpus oracle`,
      );
      assert.deepEqual(sample.errors, [], `${name} measured sample has errors`);
    }
  }
  return original;
}

/** CI stores the original candidate report with one added archive digest alias. */
export function verifyCandidateReportAgainstCiLane(report, consumer) {
  const original = { ...consumer };
  delete original.archiveSha256;
  assert.deepEqual(
    report,
    original,
    "Candidate qualification report differs from the original CI lane",
  );
}

/** Project an original archived schema 1 measurement under its historical contract. */
export function createMeasuredCorpusEvidence(bytes, subject, python) {
  const report = readMeasuredCorpusOriginal(bytes, subject);
  const performance = {
    schemaVersion: report.schemaVersion,
    python,
    reportSha256: createHash("sha256").update(bytes).digest("hex"),
    corpora: projectMeasuredCorpora(report.corpora),
  };
  verifyMeasuredCorpusEvidence(performance, subject);
  return { performance, report };
}

function verifyCorpusNames(corpora) {
  assert.deepEqual(
    Object.keys(corpora).sort(),
    Object.keys(corpusOracles.corpora).sort(),
    "Corpus evidence must cover both OwlAPI and WebVOWL",
  );
}

function verifyMeasuredHeader(performance) {
  assert.equal(
    performance?.schemaVersion,
    1,
    "Invalid measured corpus evidence",
  );
  assert.ok(
    supportsPython(performance.python),
    "Missing or unsupported corpus Python identity",
  );
  verifyCorpusNames(performance.corpora);
}

function verifyMeasuredBounds(corpus) {
  assert.equal(corpus.completeDiagnosticAndSelectedSourceParity, true);
  assert.ok(Array.isArray(corpus.observations));
  assert.equal(corpus.observations.length, 6);
  assert.ok(
    Number.isFinite(corpus.observedP95Ms) &&
      corpus.observedP95Ms > 0 &&
      corpus.observedP95Ms <= 30000,
  );
  assert.ok(
    Number.isSafeInteger(corpus.peakTreeBytes) &&
      corpus.peakTreeBytes > 0 &&
      corpus.peakTreeBytes <= 536870912,
  );
  for (const sample of corpus.observations)
    assert.equal(sample.activeDescendants, 0);
}

/** Only older contracts use the pinned incumbent and its narrow archived exception. */
export function verifyMeasuredCorpusEvidence(
  performance,
  {
    version,
    platform,
    node,
    readMeasuredCorpusEvidence,
    allowsArchivedIncumbent,
    wasmSha256,
  },
) {
  assert.notEqual(
    releaseContract(version).backend,
    "first-party",
    "Schema 1 is historical evidence only",
  );
  verifyMeasuredHeader(performance);
  assert.match(
    performance.reportSha256,
    /^[a-f0-9]{64}$/u,
    "Invalid measured reportSha256",
  );
  let originalCorpora;
  let recoverIncumbent = false;
  if (readMeasuredCorpusEvidence) {
    const bytes = readMeasuredCorpusEvidence();
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      performance.reportSha256,
      "Measured receipt differs from the original runner report digest",
    );
    originalCorpora = projectMeasuredCorpora(
      readMeasuredCorpusOriginal(bytes, { version, platform, node }).corpora,
    );
    recoverIncumbent =
      Object.values(performance.corpora).some(
        (corpus) => corpus.incumbentResultSha256WithoutVersion === undefined,
      ) && allowsArchivedIncumbent?.(performance.reportSha256);
  }
  for (const [name, pinned] of Object.entries(corpusOracles.corpora)) {
    const corpus = performance.corpora[name];
    const original = originalCorpora?.[name];
    const incumbent = corpus.incumbentResultSha256WithoutVersion;
    const archivedIncumbent =
      recoverIncumbent && incumbent === undefined
        ? original?.incumbentResultSha256WithoutVersion
        : undefined;
    verifyPinnedCorpus(name, corpus, pinned, archivedIncumbent);
    verifyReviewedDiagnosticAdditions(name, corpus, version, wasmSha256);
    verifyMeasuredBounds(corpus);
    const [first] = corpus.observations;
    assert.match(
      first.resultSha256,
      /^[a-f0-9]{64}$/u,
      `Invalid ${name} measured resultSha256`,
    );
    for (const sample of corpus.observations) {
      assert.ok(
        Number.isFinite(sample.elapsedMs) && sample.elapsedMs > 0,
        `Invalid ${name} measured elapsedMs`,
      );
      assert.ok(
        Number.isSafeInteger(sample.peakTreeBytes) && sample.peakTreeBytes > 0,
        `Invalid ${name} measured peakTreeBytes`,
      );
      assert.equal(
        sample.resultSha256,
        first.resultSha256,
        `${name} measured result digests differ`,
      );
    }
    assert.equal(
      corpus.observedP95Ms,
      Math.max(...corpus.observations.map(({ elapsedMs }) => elapsedMs)),
      `${name} observed p95 differs from the maximum sample`,
    );
    assert.equal(
      corpus.peakTreeBytes,
      Math.max(
        ...corpus.observations.map(({ peakTreeBytes }) => peakTreeBytes),
      ),
      `${name} peak memory differs from the maximum sample`,
    );
    if (original)
      assert.deepEqual(
        {
          ...corpus,
          incumbentResultSha256WithoutVersion: incumbent ?? archivedIncumbent,
        },
        original,
        `${name} measured receipt differs from the original runner report`,
      );
  }
}

/** Read the shared closed identity contract in jobs with only the Node toolchain. */
function matchesEngineSchema(value, schema = snapperEngineIdentitySchema) {
  const keywords = Object.keys(schema).sort();
  if (Object.hasOwn(schema, "const")) {
    assert.deepEqual(keywords, ["const"]);
    return isDeepStrictEqual(value, schema.const);
  }
  if (schema.type === "string") {
    assert.deepEqual(keywords, ["pattern", "type"]);
    return (
      typeof value === "string" && new RegExp(schema.pattern, "u").test(value)
    );
  }
  if (schema.type === "array") {
    assert.deepEqual(keywords, ["items", "maxItems", "minItems", "type"]);
    if (
      !Array.isArray(value) ||
      value.length < schema.minItems ||
      value.length > schema.maxItems
    )
      return false;
    for (let index = 0; index < value.length; index++)
      if (
        !Object.hasOwn(value, index) ||
        !matchesEngineSchema(value[index], schema.items)
      )
        return false;
    return true;
  }
  assert.deepEqual(keywords, [
    "additionalProperties",
    "properties",
    "required",
    "type",
  ]);
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties), schema.required);
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === schema.required.length &&
    schema.required.every(
      (name) =>
        Object.hasOwn(value, name) &&
        matchesEngineSchema(value[name], schema.properties[name]),
    )
  );
}

/** Serialize the exact LF envelope and property order shared across independent uploads and readers. */
export function encodeConsumerLayoutReport(record, { version, source, node }) {
  for (const field of ["schemaVersion", "candidate", "node"])
    assert.ok(
      !Object.hasOwn(record, field),
      "Unexpected layout envelope field: " + field,
    );
  return Buffer.from(
    JSON.stringify({
      schemaVersion: releaseContract(version).consumerReportSchemaVersion,
      candidate: source,
      node: "v" + node,
      ...record,
    }) + "\n",
  );
}

const archiveSummary = (archives) =>
  archives
    .map(({ package: name, sha256 }) => ({ package: name, sha256 }))
    .sort((a, b) => a.package.localeCompare(b.package));

/** Derive expected consumer identities from the authenticated producer manifest. */
export function consumerReleaseIdentity(
  manifest,
  manifestSha256,
  { admittedMembership = false } = {},
) {
  const contract = admittedMembership
    ? releaseContract(manifest.version)
    : verifyReleaseManifestMembership(manifest, manifest.version);
  assert.match(manifestSha256, /^[a-f0-9]{64}$/u);
  const source =
    typeof manifest.source === "string"
      ? manifest.source
      : manifest.source.head;
  assert.match(source, /^[a-f0-9]{40}$/u);
  const core = manifest.archives.find(({ name }) => name === "core");
  if (contract.backend === "first-party")
    verifyFirstPartyArchiveInventory(manifest, core.files);
  return {
    version: manifest.version,
    source,
    manifestSha256,
    archives: archiveSummary(manifest.archives),
    core,
    ...(contract.backend === "first-party" && {
      engine: manifest.engine,
      buildSource: manifest.source,
    }),
    ...(contract.backend === "wasm" && {
      engine: snapperEngineIdentityFor(manifest.wasm),
      toolManifestSha256: manifest.toolManifestSha256,
    }),
  };
}

/**
 * Admission requires both actual installations regardless of presentation.
 * Optional measurements must reproduce the untimed result for each workload.
 */
export function validateConsumer(
  report,
  {
    source,
    node,
    os,
    qualification = "transported candidate archives",
    policy = nodeSupport,
    archived = false,
    release,
    readLayout,
    readInstallation,
    readRetainedPerformance,
    readMeasuredCorpusEvidence,
    readMeasuredCorpusSampleBytes,
    allowsArchivedIncumbent,
    lockSha256,
    requireInstalled = false,
    host,
  },
) {
  const { version, engine, toolManifestSha256 } = release;
  const contract = releaseContract(version);
  const coreOnly = contract.kind === "core-only";
  const firstParty = contract.backend === "first-party";
  const wasm = contract.backend === "wasm";
  assert.equal(
    release.source,
    source,
    "Consumer release identifies another source",
  );
  assert.equal(
    report.version,
    version,
    "Consumer version differs from the transported manifest",
  );
  assert.equal(report.schemaVersion, contract.consumerReportSchemaVersion);
  assert.equal(report.passed, true);
  assert.equal(report.candidate, source);
  assert.equal(report.node, `v${node}`);
  assert.equal(report.npm, policy.consumerNpm);
  assert.equal(report.qualification, qualification);
  assert.equal(
    report.platform,
    os.startsWith("windows") ? "win32-x64" : "linux-x64",
  );
  assert.equal(
    report.manifestSha256,
    release.manifestSha256,
    "Consumer manifest digest differs",
  );
  assert.deepEqual(
    archiveSummary(report.archives),
    release.archives,
    "Consumer archive summary differs from the transported manifest",
  );
  for (const archive of report.archives)
    assert.match(archive.sha256, /^[a-f0-9]{64}$/u);
  const layouts = report.records.filter((record) =>
    Object.hasOwn(record, "layout"),
  );
  assert.deepEqual(layouts.map((record) => record.layout).sort(), [
    "isolated",
    "root",
  ]);
  for (const layout of layouts) {
    assert.equal(layout.platform, report.platform);
    assert.equal(layout.installedVersion, report.version);
    for (const key of [
      "allInstalledFileHashesVerified",
      "offlineFrozenLockReinstall",
      "credentialFreeOfflineRuntime",
      "unchangedDocumentAndConvergentFormatting",
    ])
      assert.equal(layout[key], true, `Missing ${layout.layout} ${key}`);
    assert.equal(
      layout.frozenTransportedArchiveInstall,
      qualification === "transported candidate archives",
    );
    assert.equal(layout.lifecycleScripts, "disabled");
    if (coreOnly) {
      assert.ok(
        matchesEngineSchema(
          layout.engine,
          firstParty ? engineIdentitySchema : snapperEngineIdentitySchema,
        ),
        "Missing or invalid observed layout engine",
      );
      assert.deepEqual(
        layout.runtimeQualification?.engine,
        layout.engine,
        "Installed CLI and SDK engine reports differ",
      );
      assert.ok(engine, "Expected trusted manifest engine identity");
      assert.deepEqual(
        layout.engine,
        engine,
        "Engine differs from the trusted release manifest",
      );
      if (wasm) {
        assert.match(layout.toolManifestSha256, /^[a-f0-9]{64}$/u);
        assert.equal(
          layout.toolManifestSha256,
          toolManifestSha256,
          "Layout tool manifest differs from the trusted release",
        );
      } else {
        assert.ok(
          !Object.hasOwn(layout, "toolManifestSha256"),
          "First-party layout cannot carry a Wasm tool manifest",
        );
      }
      if (requireInstalled || layout.installedQualification) {
        assert.ok(
          layout.installedQualification,
          "Missing installed package and Git SDK/bin proof",
        );
        validateInstalledLayoutEvidence(layout.installedQualification, {
          layout: layout.layout,
          platform: layout.platform,
          node,
          release,
          lockSha256,
        });
        if (readInstallation)
          assert.deepEqual(
            layout.installedQualification,
            readInstallation(layout.layout),
            "Installed observations differ from their admitted originals",
          );
      }
    }
    assert.match(layout.lockSha256, /^[a-f0-9]{64}$/u);
    assert.ok(layout.runtimeQualification);
    assert.equal(
      layout.evidence.filename,
      `${layout.layout}-qualification.json`,
    );
    assert.match(layout.evidence.sha256, /^[a-f0-9]{64}$/u);
    const { evidence, ...record } = layout;
    const bytes = encodeConsumerLayoutReport(record, { version, source, node });
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      evidence.sha256,
      "Layout evidence does not bind its own attributed result",
    );
    if (readLayout)
      assert.ok(
        readLayout(evidence.filename).equals(bytes),
        "Layout original differs from its admitted receipt",
      );
  }
  if (firstParty) {
    if (
      node !== policy.reference ||
      qualification !== "transported candidate archives"
    ) {
      assert.equal(report.performance, undefined);
      assert.equal(report.corpusCorrectness, undefined);
      return report;
    }
    const root = layouts.find(({ layout }) => layout === "root");
    if (host) {
      assert.deepEqual(
        root.runtime,
        host.runtime,
        "Generated runtime differs from original lane",
      );
      assert.equal(
        root.python,
        host.python,
        "Generated Python differs from original lane",
      );
    }
    const archive = archived
      ? { reference: policy.reference, files: release.core.files }
      : undefined;
    const measured = requiresCorpusMeasurements(version);
    const subject = {
      version,
      engine,
      source: release.buildSource,
      archiveSha256: release.core.sha256,
      node: report.node,
      platform: report.platform,
      runtime: root.runtime,
      python: root.python,
    };
    assert.equal(subject.source.head, source);
    if (measured) {
      assert.ok(
        report.performance,
        "Reference lane needs measured performance",
      );
      assert.equal(
        report.corpusCorrectness,
        undefined,
        "Unexpected correctness projection for measured release",
      );
    } else {
      assert.ok(
        report.corpusCorrectness,
        "Reference lane needs corpus correctness evidence",
      );
      verifyGeneratedCorpusEvidence(
        report.corpusCorrectness,
        {
          ...subject,
          mode: "correctness",
        },
        undefined,
        undefined,
        archive,
      );
    }
    // A later release may attach measurements in addition to its mandatory untimed check.
    if (report.performance !== undefined) {
      assert.equal(
        typeof readMeasuredCorpusEvidence,
        "function",
        "Missing original generated measurements",
      );
      verifyGeneratedCorpusEvidence(
        report.performance,
        { ...subject, mode: "measured" },
        readMeasuredCorpusEvidence(),
        readMeasuredCorpusSampleBytes,
        archive,
      );
      if (!measured) {
        // The measured validator already requires all six observations to agree.
        for (const [name, corpus] of Object.entries(
          report.performance.corpora,
        )) {
          const [sample] = corpus.observations;
          const [untimed] = report.corpusCorrectness.corpora[name].observations;
          assert.equal(
            untimed.resultSha256,
            sample.resultSha256,
            `${name} untimed and measured result digests differ`,
          );
          assert.equal(
            untimed.resultBytes,
            sample.resultBytes,
            `${name} untimed and measured result lengths differ`,
          );
        }
      }
    }
    return report;
  }
  if (
    node === policy.reference &&
    qualification === "transported candidate archives"
  ) {
    const { corpusCorrectness, performance } = report;
    const performanceRequired = coreOnly && requiresCorpusMeasurements(version);
    if (coreOnly && corpusCorrectness !== undefined)
      verifyCorpusCorrectness(corpusCorrectness, version, engine?.wasmSha256);
    if (coreOnly && performance === undefined) {
      if (performanceRequired)
        assert.ok(
          wasm && readRetainedPerformance?.(),
          "Reference lane needs measured performance or a matching retained comparison",
        );
      else
        assert.ok(
          corpusCorrectness,
          "Reference lane needs corpus correctness evidence",
        );
      return report;
    }
    if (coreOnly)
      verifyMeasuredCorpusEvidence(performance, {
        version,
        platform: report.platform,
        node: report.node,
        readMeasuredCorpusEvidence,
        allowsArchivedIncumbent,
        wasmSha256: engine?.wasmSha256,
        engine,
      });
    else {
      verifyMeasuredHeader(performance);
      for (const corpus of Object.values(performance.corpora))
        verifyMeasuredBounds(corpus);
    }
  }
  return report;
}

/** Match the selected default in every public report to its original native job. */
export function verifyRegistryLatest(
  release,
  originsSha256,
  provider,
  reports,
) {
  const { os, node } = release.qualificationMatrix;
  assert.deepEqual(
    os.toSorted(),
    [
      ubuntuRunner(release.runtimePolicy),
      windowsRunner(release.runtimePolicy),
    ].sort(),
  );
  const version = release.runtimePolicy.reference;
  assert.ok(node.includes(version));
  const files = os.map(
    (runner) => "registry-" + runner + "-" + version + ".json",
  );
  const { registryLatestJobs, run } = provider;
  assert.deepEqual(
    Object.keys(registryLatestJobs ?? {}).sort(),
    files.sort(),
    "Missing or unexpected authenticated registry latest jobs",
  );
  for (const runner of os) {
    const file = "registry-" + runner + "-" + version + ".json";
    const job = registryLatestJobs[file];
    const name = "registry (" + runner + ", " + version + ")";
    const current = provider.jobs.jobs.find((entry) => entry.name === name);
    assert.equal(job.name, name);
    assertMatrixJobLabel(job);
    assert.ok(
      sameJobExecution(job, current),
      "Registry latest report uses a stale job execution",
    );
    assert.equal(job.status, "completed");
    assert.equal(job.conclusion, "success");
    assert.equal(job.run_id, run.id);
    assert.equal(job.head_sha, run.head_sha);
    assert.ok(
      Number.isSafeInteger(job.run_attempt) &&
        job.run_attempt >= 1 &&
        job.run_attempt <= run.run_attempt,
    );
    if (job.run_attempt === current.run_attempt) assert.deepEqual(job, current);
    const report = reports.get(file);
    const readback = report?.publicLatest;
    assert.ok(readback, "Missing public latest observation for " + name);
    assert.equal(
      report.platform,
      runner.startsWith("windows") ? "win32-x64" : "linux-x64",
    );
    assert.equal(report.node, "v" + version);
    assert.equal(
      readback.version,
      release.version,
      "Public npm latest differs from the approved version",
    );
    assert.equal(
      readback.originsSha256,
      originsSha256,
      "Public latest observation belongs to another approved stage",
    );
    assert.match(readback.checkRunId, /^[1-9]\d{0,15}$/u);
    assert.equal(
      job.check_run_url,
      "https://api.github.com/repos/" +
        repository +
        "/check-runs/" +
        readback.checkRunId,
      "Public latest observation belongs to another producing job",
    );
    const observed = Date.parse(readback.observedAt);
    assert.ok(
      Date.parse(job.started_at) <= Date.parse(report.observedAt) &&
        Date.parse(report.observedAt) <= observed &&
        observed < Date.parse(job.completed_at) + 1000,
      "Public npm latest observation falls outside the original registry job",
    );
  }
}
