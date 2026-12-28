// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
  lstatSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { npmCommand } from "./commands.js";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { verifyReleaseProvenance } from "./provenance.js";
import { validatePublicationOrigins } from "./publication-origins.js";
import {
  readRegistryLatest,
  waitForRegistryIntegrity,
} from "./wait-registry-integrity.js";
import { validateMarkdownStream } from "../src/events.js";
import { qualifyRuntime } from "./qualify-runtime.js";
import { qualifyMinimalConsumer } from "./qualify-minimal-consumer.js";
import {
  createMeasuredCorpusEvidence,
  encodeConsumerLayoutReport,
} from "./ci-consumer.js";
import {
  installedLayoutContext,
  readInstalledLayoutEvidence,
} from "./installed-layout-evidence.js";
import { snapperEngineIdentityFor } from "../src/snapper-tool.js";
import { bindRecipientSbom } from "./distribution-sbom.js";
import { recipientOrigin } from "./distribution-recipient-origin.js";
import { reportCiResult } from "./ci-result.js";
import { repositoryPython, supportsPython } from "./python-target.js";
import { verifyReleaseManifestMembership } from "./release-coordinates.js";
import {
  assertFirstPartyDependencies,
  verifyWasmAssets,
} from "./core-package-stage.js";
import { verifyFirstPartyArchiveInventory } from "./bundled-dependencies.js";
import { verifyFirstPartyConsumerLock } from "./frozen-core-inputs.js";
import { corePackage, nativeReleasePlatforms } from "./release-identity.js";

const { values, positionals } = parseArgs({
  options: {
    manifest: { type: "string" },
    archives: { type: "string" },
    provenance: { type: "boolean", default: false },
    "publication-run": { type: "string" },
    "publication-attempt": { type: "string" },
    "publication-source": { type: "string" },
    "publication-origins": { type: "string" },
    "latest-origins-sha": { type: "string" },
    "recovery-run": { type: "string" },
    "recovery-attempt": { type: "string" },
    "recovery-origins-sha256": { type: "string" },
    "retained-only": { type: "boolean", default: false },
    "native-only": { type: "boolean", default: false },
    "performance-corpora": { type: "string" },
    "performance-output": { type: "string" },
    "corpus-check-only": { type: "boolean", default: false },
    "layout-output": { type: "string" },
    "installed-evidence": { type: "string" },
    "frozen-consumer": { type: "string" },
    "security-output": {
      type: "string",
      default: process.env.RELEASE_SECURITY_OUTPUT,
    },
  },
  allowPositionals: true,
});
assert.ok(positionals.length <= 1);
const corpusInput = values["performance-corpora"];
const corpusOutput = values["performance-output"];
const corpusCheckOnly = values["corpus-check-only"];
assert.equal(Boolean(corpusInput), Boolean(corpusOutput));
assert.ok(
  !corpusCheckOnly || corpusInput,
  "Corpus checks need an input and output directory",
);
assert.ok(
  !corpusInput || values.archives,
  "Corpus qualification requires frozen transported candidate archives",
);
const boundedFile = (path, maximum) => releaseBytes(path, maximum);
const manifestBytes = boundedFile(
  values.manifest
    ? resolve(values.manifest)
    : new URL("../test/registry-alpha.4.json", import.meta.url),
  1_048_576,
);
const expected = JSON.parse(manifestBytes);
const source =
  typeof expected.source === "string" ? expected.source : expected.source.head;
assert.match(source, /^[a-f0-9]{40}$/u);
const contract = verifyReleaseManifestMembership(expected, expected.version, {
  allowUnversionedNative: true,
});
const coreOnly = contract.kind === "core-only";
const wasm = contract.backend === "wasm";
const firstParty = contract.backend === "first-party";
const expectedEngine = wasm
  ? snapperEngineIdentityFor(expected.wasm)
  : firstParty
    ? expected.engine
    : undefined;
if (firstParty)
  verifyFirstPartyArchiveInventory(expected, expected.archives[0].files);
if (coreOnly) {
  assert.equal(
    values["native-only"],
    false,
    "A core-only release has no native-only lane",
  );
}
const archives = values.archives ? resolve(values.archives) : null;
assert.equal(
  Boolean(values["installed-evidence"]),
  Boolean(values["frozen-consumer"]),
);
const installedContext = values["installed-evidence"]
  ? installedLayoutContext(
      archives,
      resolve(values["frozen-consumer"]),
      resolve(values["installed-evidence"]),
    )
  : null;
if (installedContext)
  assert.equal(installedContext.release.version, expected.version);
const digest = (data) => createHash("sha256").update(data).digest("hex");

/** Reconcile actual installed file names as well as their individually observed bytes. */
function verifyInstalledFirstPartyMembers(directory, files) {
  assert.ok(
    lstatSync(directory).isDirectory(),
    "First-party installation requires a real core directory",
  );
  const relativePaths = [];
  const pending = [directory];
  while (pending.length) {
    const parent = pending.pop();
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const path = join(parent, entry.name);
      if (entry.isDirectory()) {
        assert.notEqual(
          entry.name.toLowerCase(),
          "node_modules",
          "First-party core has nested dependencies",
        );
        pending.push(path);
      } else {
        const name = relative(directory, path).split(sep).join("/");
        assert.ok(entry.isFile(), `Non-regular installed member: ${name}`);
        relativePaths.push(name);
      }
    }
  }
  assert.deepEqual(
    relativePaths.sort(),
    files.map(({ path }) => path).sort(),
    "Installed first-party inventory differs",
  );
}
const originBytes = values["publication-origins"]
  ? boundedFile(resolve(values["publication-origins"]), 1_048_576)
  : null;
const publicationOrigins = originBytes
  ? validatePublicationOrigins(
      JSON.parse(originBytes),
      {
        version: expected.version,
        artifactSource: source,
        manifestSha: digest(manifestBytes),
        candidateRun: String(process.env.CANDIDATE_RUN),
        controlSource: values["publication-source"],
        run: values["publication-run"],
        attempt: values["publication-attempt"],
        recovery: values["recovery-run"]
          ? {
              run: values["recovery-run"],
              attempt: values["recovery-attempt"],
              originsSha256: values["recovery-origins-sha256"] ?? "",
            }
          : null,
      },
      expected.archives,
    )
  : null;
assert.ok(
  !values["retained-only"] ||
    (values.provenance && publicationOrigins?.recovery),
);
assert.ok(!values["native-only"] || (values.provenance && publicationOrigins));
assert.ok(!(values["retained-only"] && values["native-only"]));
assert.ok(!corpusInput || (!values["retained-only"] && !values["native-only"]));
assert.ok(
  values["recovery-run"] ||
    (!values["recovery-attempt"] && !values["recovery-origins-sha256"]),
);
if (publicationOrigins) {
  assert.deepEqual(
    expected.archives.map((a) => a.name),
    Object.keys(contract.members),
  );
  assert.deepEqual(
    expected.archives.map((a) => a.package),
    Object.values(contract.members),
  );
}
const selectedArchives = values["retained-only"]
  ? expected.archives.filter(
      (archive) =>
        publicationOrigins.records.find(
          (record) => record.package === archive.package,
        ).state === "retained",
    )
  : values["native-only"]
    ? expected.archives.filter((a) => a.name !== "core")
    : expected.archives;
const temporary = mkdtempSync(join(tmpdir(), "markdown-quality-registry-"));
assert.ok(
  !values.provenance || !archives,
  "Transported archives have no registry attestations",
);
const records = [];
let performanceEvidence;
let corpusCorrectness;
const layoutOutput = values["layout-output"]
  ? resolve(values["layout-output"])
  : null;
if (layoutOutput) mkdirSync(layoutOutput);
const provenanceRecords = [];
const platform = `${process.platform}-${process.arch}`;
assert.ok(nativeReleasePlatforms.includes(platform));
async function acquire(url, maximum) {
  assert.equal(new URL(url).origin, "https://registry.npmjs.org");
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  assert.equal(response.status, 200, url);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    assert.ok(total <= maximum, "Registry response exceeded bound");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
try {
  for (const archive of selectedArchives) {
    let bytes;
    if (archives)
      bytes = boundedFile(join(archives, archive.filename), 20_000_000);
    else {
      await waitForRegistryIntegrity(
        archive.package,
        expected.version,
        archive.integrity,
        { installMetadata: true },
      );
      const metadata = JSON.parse(
        await acquire(
          `https://registry.npmjs.org/${encodeURIComponent(archive.package)}/${expected.version}`,
          1048576,
        ),
      );
      assert.equal(metadata.name, archive.package);
      assert.equal(metadata.version, expected.version);
      assert.equal(metadata.publishConfig.access, "public");
      assert.equal(metadata.license, "AGPL-3.0-only");
      assert.equal(metadata.dist.integrity, archive.integrity);
      bytes = await acquire(metadata.dist.tarball, 20000000);
    }
    verifyArchiveBytes(bytes, archive);
    records.push({
      package: archive.package,
      version: expected.version,
      publicAnonymousAcquisition: !archives,
      frozenTransportedArchive: Boolean(archives),
      sha256: archive.sha256,
      integrity: archive.integrity,
      bytes: bytes.length,
    });
  }
  const active = selectedArchives.filter(
    (archive) => archive.name === "core" || archive.name === platform,
  );
  const includesCore = active.some((archive) => archive.name === "core");
  for (const layout of active.length ? ["root", "isolated"] : []) {
    const consumer = join(temporary, layout);
    const install =
      layout === "root" ? consumer : join(consumer, "tooling", "markdown");
    const home = join(temporary, `home-${layout}`);
    mkdirSync(install, { recursive: true });
    mkdirSync(home);
    const config = join(home, "npmrc");
    writeFileSync(
      config,
      "registry=https://registry.npmjs.org/\nignore-scripts=true\naudit=false\nfund=false\n",
    );
    const environment = {};
    for (const name of [
      "SystemRoot",
      "SYSTEMROOT",
      "WINDIR",
      "TEMP",
      "TMP",
      "PATH",
      "Path",
    ])
      if (process.env[name]) environment[name] = process.env[name];
    Object.assign(environment, {
      HOME: home,
      USERPROFILE: home,
      NPM_CONFIG_USERCONFIG: config,
      NPM_CONFIG_GLOBALCONFIG: join(home, "global-npmrc"),
      NPM_CONFIG_CACHE: join(home, "cache"),
      ...(coreOnly ? { NPM_CONFIG_OMIT: "optional" } : {}),
    });
    writeFileSync(environment.NPM_CONFIG_GLOBALCONFIG, "");
    writeFileSync(
      join(install, "package.json"),
      JSON.stringify({
        name: "registry-fixture",
        version: "1.0.0",
        private: true,
        devDependencies: !includesCore
          ? Object.fromEntries(
              active.map((archive) => [archive.package, expected.version]),
            )
          : {
              [corePackage]: archives
                ? "file:" +
                  join(
                    archives,
                    expected.archives.find((a) => a.name === "core").filename,
                  )
                : expected.version,
            },
        ...(archives && !coreOnly
          ? {
              optionalDependencies: Object.fromEntries(
                expected.archives
                  .filter((a) => a.name !== "core")
                  .map((a) => [
                    a.package,
                    "file:" + join(archives, a.filename),
                  ]),
              ),
            }
          : {}),
      }),
    );
    npmCommand(
      [
        "install",
        "--engine-strict",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
      ],
      {
        cwd: install,
        env: environment,
      },
    );
    const lockBytes = readFileSync(join(install, "package-lock.json"));
    const lock = JSON.parse(lockBytes);
    if (firstParty) verifyFirstPartyConsumerLock(lock, corePackage);
    if (values["security-output"]) {
      const security = resolve(values["security-output"]);
      mkdirSync(security, { recursive: true });
      // Audit this consumer's full graph: the tool is a devDependency of the
      // recipient fixture, so --omit=dev would silently exclude the product.
      const audit = npmCommand(["audit", "--json", "--audit-level=none"], {
        cwd: install,
        env: environment,
      });
      writeFileSync(join(security, `${layout}-audit.json`), audit, {
        flag: "wx",
      });
      // Preserve all native evidence even when findings exist. The separate
      // release security gate admits the audit; a consumer smoke test does not.
      const nativeSbom = npmCommand(["sbom", "--sbom-format=cyclonedx"], {
        cwd: install,
        env: environment,
      });
      if (archives)
        writeFileSync(
          join(security, `${layout}-native-sbom.cdx.json`),
          nativeSbom,
          {
            flag: "wx",
          },
        );
      writeFileSync(
        join(security, `${layout}-sbom.cdx.json`),
        archives
          ? JSON.stringify(
              bindRecipientSbom(
                JSON.parse(nativeSbom),
                expected,
                platform,
                archives,
              ),
            ) + "\n"
          : nativeSbom,
        { flag: "wx" },
      );
      writeFileSync(join(security, `${layout}-package-lock.json`), lockBytes, {
        flag: "wx",
      });
    }
    let toolManifestSha256, observedCoreFiles;
    const verifyFiles = () => {
      for (const archive of active) {
        const directory = join(install, "node_modules", archive.package);
        const metadata = JSON.parse(
          readFileSync(join(directory, "package.json"), "utf8"),
        );
        assert.equal(metadata.publishConfig.access, "public");
        assert.equal(metadata.license, "AGPL-3.0-only");
        assert.equal(metadata.version, expected.version);
        if (firstParty) {
          assertFirstPartyDependencies(metadata);
          verifyInstalledFirstPartyMembers(directory, archive.files);
        }
        if (wasm) {
          toolManifestSha256 = digest(
            readFileSync(join(directory, "assets/tool-manifest.json")),
          );
          assert.equal(toolManifestSha256, expected.toolManifestSha256);
          verifyWasmAssets(directory, expected.wasm);
        }
        if (archive.name === "linux-x64")
          assert.ok(
            statSync(join(directory, "bin/snapper-fmt")).mode & 0o111,
            "Installed native executable lacks execute permissions",
          );
        assert.equal(
          lock.packages[`node_modules/${archive.package}`].version,
          expected.version,
        );
        assert.equal(
          lock.packages[`node_modules/${archive.package}`].integrity,
          archive.integrity,
        );
        const observed = archive.files.map((file) => {
          const bytes = readFileSync(join(directory, file.path));
          const sha256 = digest(bytes);
          assert.equal(sha256, file.sha256, archive.package + "/" + file.path);
          if (coreOnly) assert.equal(bytes.length, file.size);
          return { path: file.path, size: bytes.length, sha256 };
        });
        if (firstParty) verifyFirstPartyArchiveInventory(expected, observed);
        if (coreOnly) observedCoreFiles = observed;
      }
    };
    verifyFiles();
    if (values.provenance) {
      const audit = JSON.parse(
        npmCommand(
          ["audit", "signatures", "--json", "--include-attestations"],
          { cwd: install, env: environment },
          process.env.PROVENANCE_NODE || process.execPath,
        ),
      );
      const verified = verifyReleaseProvenance(audit, active, {
        version: expected.version,
        source,
        publicationRun: values["publication-run"],
        ...(publicationOrigins ? { publicationOrigins } : {}),
      });
      provenanceRecords.push({
        layout,
        platform,
        records: verified,
        nativeAudit: audit,
      });
    }
    let checkSmokeDocument,
      runtimeQualification,
      dependencyOnlyConsumer,
      observedEngine;
    if (includesCore) {
      // Dependency-only consumer: no policy file, wrapper or script; package
      // defaults and hard operational boundaries own the scope.
      const document = join(consumer, "a.md");
      const original = "# Heading\n\nAlpha.\nBeta.\n\n`literal  value`\n";
      writeFileSync(document, original);
      const cli = join(
        install,
        "node_modules/@hadden-industries/markdown-quality/src/cli.js",
      );
      const runtimeEnvironment = {
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
      };
      for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"])
        if (process.env[name]) runtimeEnvironment[name] = process.env[name];
      const run = (mode) => {
        const result = spawnSync(
          process.execPath,
          [
            cli,
            mode,
            ...(mode === "format" ? ["--write"] : []),
            "--root",
            consumer,
            ...(firstParty
              ? ["--ndjson", "--request-id", "registry", "--", "a.md"]
              : ["--json"]),
          ],
          {
            cwd: temporary,
            env: runtimeEnvironment,
            timeout: 30000,
            maxBuffer: 1048576,
            encoding: "buffer",
            windowsHide: true,
          },
        );
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        if (firstParty) {
          const events = validateMarkdownStream(result.stdout, {
            status: result.status,
            complete: true,
            requestId: "registry",
            operation: mode,
            files: ["a.md"],
          });
          const opening = events[0];
          const final = events.at(-1);
          assert.equal(opening.engine.version, expected.version);
          assert.deepEqual(
            opening.engine,
            expectedEngine,
            "CLI engine differs from the transported manifest",
          );
          assert.equal(opening.configurationOrigin.kind, "default-absent");
          assert.equal(opening.completeRepositoryCheck, false);
          assert.deepEqual(
            events
              .filter((e) => e.type === "source")
              .map((e) => [e.path, e.sha256]),
            [["a.md", createHash("sha256").update(original).digest("hex")]],
          );
          assert.equal(
            final.type,
            mode === "format" ? "write-terminal" : "selection-terminal",
          );
          assert.equal(final.findingCount, "0");
          assert.equal(final.writtenPathCount, "0");
          assert.equal(final.qualityPassed, true);
          assert.equal(final.contractSatisfied, true);
          return opening.engine;
        }
        const report = JSON.parse(result.stdout);
        assert.equal(report.package.version, expected.version);
        assert.equal(report.operationStatus, "completed");
        assert.equal(report.qualityStatus, "clean");
        assert.equal(report.configurationOrigin.kind, "default-absent");
        if (coreOnly)
          assert.deepEqual(
            report.engine,
            expectedEngine,
            "CLI engine differs from the transported manifest",
          );
        if (mode === "check")
          assert.deepEqual(report.selection.files, ["a.md"]);
        else assert.deepEqual(report.writtenPaths, []);
        return report.engine;
      };
      checkSmokeDocument = () => {
        const observed = run("check");
        assert.deepEqual(readFileSync(document), Buffer.from(original));
        return observed;
      };
      observedEngine = checkSmokeDocument();
      run("format");
      assert.equal(readFileSync(document, "utf8"), original);
      run("format");
      assert.equal(readFileSync(document, "utf8"), original);
      runtimeQualification = qualifyRuntime(
        cli,
        consumer,
        runtimeEnvironment,
        expectedEngine,
      );
      // Exact public npm exec shapes from the real installation root, offline.
      dependencyOnlyConsumer = qualifyMinimalConsumer({
        install,
        root: consumer,
        environment: { ...process.env, ...runtimeEnvironment },
        expectedEngine,
      });
      // The corpus clears fixture inputs. Reinstall must preserve this document.
      writeFileSync(document, original, { flag: "wx" });
    }
    npmCommand(
      [
        "ci",
        "--engine-strict",
        "--ignore-scripts",
        "--offline",
        "--no-audit",
        "--no-fund",
      ],
      { cwd: install, env: environment },
    );
    assert.deepEqual(
      readFileSync(join(install, "package-lock.json")),
      lockBytes,
    );
    verifyFiles();
    if (includesCore) checkSmokeDocument();
    if (includesCore && layout === "root" && corpusInput) {
      const python = repositoryPython();
      const probe = spawnSync(
        python,
        ["-c", "import platform; print(platform.python_version())"],
        {
          encoding: "utf8",
          timeout: 30000,
          maxBuffer: 1024,
          windowsHide: true,
        },
      );
      assert.equal(probe.status, 0, "Corpus Python identity probe failed");
      const actualPython = probe.stdout.trim();
      assert.ok(
        supportsPython(actualPython),
        "Corpus Python is outside the approved stable policy",
      );
      const observed = spawnSync(
        python,
        [
          fileURLToPath(new URL("./qualify-performance.py", import.meta.url)),
          "--node",
          process.execPath,
          "--cli",
          join(
            install,
            "node_modules/@hadden-industries/markdown-quality/src/cli.js",
          ),
          "--corpora",
          resolve(corpusInput),
          "--output",
          resolve(corpusOutput),
          ...(corpusCheckOnly ? ["--correctness-only"] : []),
        ],
        { stdio: "inherit", timeout: 600000, windowsHide: true },
      );
      assert.equal(observed.status, 0, "Packed corpus qualification failed");
      const reportBytes = boundedFile(
        join(resolve(corpusOutput), "qualification.json"),
        64 * 1024 * 1024,
      );
      let corpusReport;
      if (corpusCheckOnly) {
        corpusReport = JSON.parse(reportBytes);
        assert.equal(corpusReport.mode, "correctness");
        corpusCorrectness = {
          schemaVersion: corpusReport.schemaVersion,
          python: actualPython,
          corpora: Object.fromEntries(
            Object.entries(corpusReport.corpora).map(([name, result]) => {
              assert.equal(result.observations.length, 1);
              const [observation] = result.observations;
              assert.equal(observation.timedOut, false);
              assert.equal(observation.activeDescendants, 0);
              return [
                name,
                {
                  completeDiagnosticAndSelectedSourceParity:
                    result.completeDiagnosticAndSelectedSourceParity,
                  manifestSha256: result.manifest.sha256,
                  incumbentResultSha256WithoutVersion:
                    result.incumbentResultSha256WithoutVersion,
                  ...(Object.hasOwn(
                    result,
                    "reviewedDiagnosticAdditionsSha256",
                  ) && {
                    reviewedDiagnosticAdditionsSha256:
                      result.reviewedDiagnosticAdditionsSha256,
                  }),
                  resultSha256: observation.resultSha256,
                },
              ];
            }),
          ),
        };
      } else {
        const subject = {
          version: expected.version,
          node: process.version,
          platform,
          wasmSha256: expectedEngine?.wasmSha256,
          engine: expectedEngine,
        };
        ({ performance: performanceEvidence, report: corpusReport } =
          createMeasuredCorpusEvidence(reportBytes, subject, actualPython));
      }
      for (const [corpus, result] of Object.entries(corpusReport.corpora))
        reportCiResult(
          corpusCheckOnly ? "Corpus correctness" : "Performance qualification",
          {
            Status: "passed",
            Corpus: corpus,
            Samples: result.observations.length,
            "Complete parity": result.completeDiagnosticAndSelectedSourceParity,
            ...(!corpusCheckOnly && {
              "Observed maximum (ms)": result.observedP95Ms,
              "Peak process tree (bytes)": result.peakTreeBytes,
            }),
          },
        );
    }
    if (coreOnly && values["security-output"]) {
      const directory = resolve(values["security-output"]);
      const basename = layout + "-sbom.cdx.json";
      const bomBytes = boundedFile(join(directory, basename), 8 * 1024 * 1024);
      const npm = npmCommand(["--version"], {
        cwd: install,
        env: environment,
      }).trim();
      writeFileSync(
        join(directory, layout + "-installation.json"),
        JSON.stringify(
          recipientOrigin({
            layout,
            release: expected,
            manifestSha256: digest(manifestBytes),
            platform,
            node: process.version,
            npm,
            installedFiles: observedCoreFiles,
            lockBytes,
            bomBytes,
          }),
          null,
          2,
        ) + "\n",
        { flag: "wx" },
      );
    }
    const layoutRecord = {
      layout,
      platform,
      installedVersion: expected.version,
      allInstalledFileHashesVerified: true,
      lockSha256: digest(lockBytes),
      lifecycleScripts: "disabled",
      ...(coreOnly && { engine: observedEngine }),
      ...(wasm && { toolManifestSha256 }),
      ...(installedContext && {
        installedQualification: readInstalledLayoutEvidence(
          layout,
          installedContext,
        ),
      }),
      anonymousFreshCacheInstall: !archives,
      frozenTransportedArchiveInstall: Boolean(archives),
      offlineFrozenLockReinstall: true,
      ...(includesCore
        ? {
            credentialFreeOfflineRuntime: true,
            unchangedDocumentAndConvergentFormatting: true,
            runtimeQualification,
            dependencyOnlyConsumer,
          }
        : { scope: "Retained native package only; no core CLI runtime claim" }),
    };
    if (layoutOutput) {
      const filename = `${layout}-qualification.json`;
      const bytes = encodeConsumerLayoutReport(layoutRecord, {
        version: expected.version,
        source,
        node: process.versions.node,
      });
      writeFileSync(join(layoutOutput, filename), bytes, { flag: "wx" });
      layoutRecord.evidence = { filename, sha256: digest(bytes) };
    }
    records.push(layoutRecord);
  }
  const report = {
    schemaVersion: contract.consumerReportSchemaVersion,
    candidate: source,
    qualification: archives
      ? "transported candidate archives"
      : "public registry",
    ...(values["retained-only"] || values["native-only"]
      ? {
          scope: values["retained-only"]
            ? "Retained packages before recovery publication"
            : "Native packages before core publication",
          acquiredPackages: selectedArchives.map((archive) => archive.package),
          installedPackages: active.map((archive) => archive.package),
          provenanceCoverage:
            "Installed packages on this supported platform; other native archives have raw-byte verification only",
        }
      : {}),
    version: expected.version,
    node: process.version,
    npm: npmCommand(["--version"]).trim(),
    manifestSha256: digest(manifestBytes),
    archives: expected.archives.map(({ package: packageName, sha256 }) => ({
      package: packageName,
      sha256,
    })),
    ...(performanceEvidence ? { performance: performanceEvidence } : {}),
    ...(corpusCorrectness ? { corpusCorrectness } : {}),
    platform,
    passed: true,
    observedAt: new Date().toISOString(),
    provenanceAttestation: values.provenance
      ? "verified by npm audit signatures and bound to approved source/workflow/run"
      : "not checked; no attestation claim",
    provenanceRecords,
    records,
  };
  if (values["latest-origins-sha"]) {
    assert.ok(
      coreOnly && values.provenance && !archives && !values["retained-only"],
    );
    assert.equal(publicationOrigins.decision.channel, "latest");
    assert.equal(report.manifestSha256, process.env.MANIFEST_SHA);
    assert.equal(digest(originBytes), values["latest-origins-sha"]);
    report.publicLatest = await readRegistryLatest(
      expected,
      values["latest-origins-sha"],
    );
  }
  if (positionals.length)
    writeFileSync(
      resolve(positionals[0]),
      JSON.stringify(report, null, 2) + "\n",
      { flag: "wx" },
    );
  reportCiResult(
    "Package qualification",
    {
      Status: "passed",
      Mode: report.qualification,
      Version: report.version,
      Node: report.node,
      Platform: report.platform,
      Source: report.candidate,
      Layouts: report.records.filter((record) =>
        Object.hasOwn(record, "layout"),
      ).length,
      Provenance: report.provenanceAttestation,
    },
    { log: false },
  );
  process.stdout.write(JSON.stringify(report) + "\n");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}

import { releaseBytes, verifyArchiveBytes } from "./release-bytes.js";
