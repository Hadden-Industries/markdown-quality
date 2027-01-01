// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { consumer } from "./helpers.js";
import { npmCommand } from "../scripts/commands.js";
import { verifyPublicationArchiveBytes } from "../scripts/prepare-publication-environment.js";
import { digest, metadata } from "../src/contracts.js";
import { engineIdentity } from "../src/engine-identity.js";
import { packageQualificationEvidence } from "../src/qualification-evidence.js";
import {
  acceptanceLayouts,
  frozenCoreAvailable,
  historicalNativeAvailable,
  readAcceptanceCore,
  readHistoricalNative,
  retainedAcceptanceDirectory,
} from "./frozen-core-consumer.js";

import {
  git,
  python,
  pythonVersion,
  freezeFixture,
} from "./qualification-host.js";
const freeze = (root) =>
  freezeFixture(root, "Frozen package qualification fixture");

test(
  "the identical frozen core capability qualifies committed data through the installed SDK and CLI",
  {
    skip:
      !frozenCoreAvailable &&
      "Requires the frozen archive and prepared consumer lock inputs",
  },
  async (t) => {
    const frozen = readAcceptanceCore();
    const { release, core, receipt: input, env } = frozen;
    assert.equal(release.version, metadata.version);
    const engine = engineIdentity;
    const candidateRoot = consumer(t, {
      ".gitattributes": "* -text\n",
      "README.md": "Alpha.\n",
      "never-run.mjs": "throw new Error('Candidate code executed');",
    });
    const candidateCommitId = freeze(candidateRoot);
    for (const layout of acceptanceLayouts)
      await t.test(layout, async (t) => {
        const scratch = consumer(t);
        const trustedRoot = consumer(t, {
          ".gitattributes": "* -text\n",
          ".gitignore": "node_modules/\n",
          ".node-version": process.versions.node + "\n",
          ".python-version": pythonVersion + "\n",
        });
        const { install, installedCore, toolchain } = frozen.install(
          trustedRoot,
          layout,
        );
        const trustedProducer = {
          packageVersion: release.version,
          sourceCommitId: input.source.head,
          coreArchiveSha256: input.coreSha256,
          coreArchiveIntegrity: input.coreIntegrity,
          lockSha256: input.lockSha256,
          engine,
        };
        const profileName = ".markdown-quality-execution.json";
        const profileBytes = Buffer.from(
          JSON.stringify({
            schemaVersion: 4,
            engine,
            requiredConsecutiveSamples: 6,
            executionTimeoutMs: 30000,
            sampleTimeoutMs: 60000,
            maxObservedMemoryBytes: 536870912,
            maxNodeOldGenerationMiB: 256,
            maxOutputBytes: 8388608,
            maxRuntimeProbeOutputBytes: 1024,
            maxRequestBytes: 8388608,
            maxStagedDataBytes: 134217728,
            maxStagedEntries: 100000,
            analyzerLimits: {},
            runtimes: {
              node: { file: ".node-version" },
              python: { file: ".python-version" },
            },
            toolchain,
            trustedProducer,
          }) + "\n",
        );
        writeFileSync(join(trustedRoot, profileName), profileBytes, {
          flag: "wx",
        });
        const narrowProfile = "narrow-runtime-probe.json";
        writeFileSync(
          join(trustedRoot, narrowProfile),
          JSON.stringify({
            ...JSON.parse(profileBytes),
            maxRuntimeProbeOutputBytes: 128,
          }) + "\n",
          { flag: "wx" },
        );
        const trustedCommitId = freeze(trustedRoot);
        execFileSync(
          git,
          [
            "-C",
            trustedRoot,
            "ls-files",
            "--error-unmatch",
            profileName,
            toolchain.lockFile,
            toolchain.coreArchive,
          ],
          { windowsHide: true },
        );
        const fromInstall = createRequire(join(install, "package.json"));
        const entry = fromInstall.resolve(core.package);
        assert.equal(entry, join(installedCore, "src/quality.js"));
        const {
          qualifyGitMarkdown,
          readExecutionProfile,
          validateQualityResult,
        } = await import(pathToFileURL(entry));
        const profile = readExecutionProfile({
          root: trustedRoot,
          purpose: "qualification",
        });
        assert.deepEqual(profile.engine, engine);
        assert.deepEqual(profile.trustedProducer, trustedProducer);
        assert.equal(profile.profileSha256, digest(profileBytes));
        const inspectorOutputBytes = Buffer.byteLength(
          JSON.stringify({
            package: { name: core.package, version: release.version },
            source: release.source,
            sourceSha256: engine.sourceSha256,
          }) + "\n",
        );
        assert.ok(inspectorOutputBytes <= profile.maxRuntimeProbeOutputBytes);
        assert.ok(inspectorOutputBytes > 128);
        const request = {
          candidateRoot,
          trustedRoot,
          candidateCommitId,
          trustedCommitId,
          gitExecutablePath: git,
          pythonExecutablePath: python,
          outputRoot: join(scratch, "sdk"),
          producer: {
            sourceCommitId: trustedProducer.sourceCommitId,
            coreArchiveSha256: core.sha256,
          },
        };
        const readJson = (output, file) =>
          JSON.parse(readFileSync(join(output, file)));
        const expectedProducer = {
          ...trustedProducer,
          package: { name: core.package, version: release.version },
          source: release.source,
        };
        const observerSha256 = digest(
          readFileSync(join(installedCore, "assets/qualification/observe.py")),
        );
        function verifyWindow(output, workflowCommitId) {
          const observedRequest = readJson(output, "request.json");
          const window = readJson(output, "window.json");
          assert.equal(observedRequest.schemaVersion, 4);
          assert.deepEqual(observedRequest.engine, engine);
          assert.deepEqual(observedRequest.producer, expectedProducer);
          assert.equal(observedRequest.candidateCommitId, candidateCommitId);
          assert.equal(observedRequest.trustedCommitId, trustedCommitId);
          assert.equal(observedRequest.profile.executionTimeoutMs, 30000);
          assert.equal(observedRequest.profile.sampleTimeoutMs, 60000);
          assert.equal(
            observedRequest.profile.resourceOrigins.executionTimeoutMs,
            "execution-profile",
          );
          assert.equal(
            observedRequest.profile.resourceOrigins.sampleTimeoutMs,
            "execution-profile",
          );
          assert.equal(
            observedRequest.profile.profileSha256,
            digest(profileBytes),
          );
          assert.equal(
            observedRequest.workflow?.producerCommitId,
            workflowCommitId,
          );
          assert.equal(window.schemaVersion, 4);
          assert.equal(window.observerSha256, observerSha256);
          assert.deepEqual(window.engine, engine);
          assert.deepEqual(window.producer, expectedProducer);
          assert.equal(window.passed, true, JSON.stringify(window));
          assert.equal(window.samples.length, 6);
          for (const sample of window.samples) {
            const bytes = readFileSync(join(output, sample.receiptPath));
            assert.equal(digest(bytes), sample.receiptSha256);
            const receipt = JSON.parse(bytes);
            assert.equal(receipt.schemaVersion, 4);
            assert.equal(receipt.candidate.commitId, candidateCommitId);
            assert.equal(receipt.trusted.commitId, trustedCommitId);
            assert.deepEqual(receipt.producer, expectedProducer);
            assert.deepEqual(receipt.engine, engine);
            assert.deepEqual(receipt.result.engine, engine);
            assert.equal(receipt.host.node, process.version);
            assert.equal(sample.activeDescendants, 0);
            assert.ok(sample.peakObservedMemoryBytes > 0);
            assert.deepEqual(receipt.result.selection.files, ["README.md"]);
            assert.deepEqual(receipt.result.writtenPaths, []);
            assert.equal(receipt.result.operationStatus, "completed");
            assert.equal(receipt.result.qualityBasis, "input");
            validateQualityResult(receipt.result);
          }
          return window;
        }
        const sdk = await qualifyGitMarkdown(request);
        assert.deepEqual(sdk, verifyWindow(request.outputRoot));
        assert.equal(
          readJson(request.outputRoot, "request.json").workflow,
          undefined,
        );

        const metadataOutput = join(scratch, "sdk-workflow");
        const sdkWithWorkflow = await qualifyGitMarkdown({
          ...request,
          outputRoot: metadataOutput,
          workflow: { producerCommitId: release.source.head, job: undefined },
        });
        assert.deepEqual(
          sdkWithWorkflow,
          verifyWindow(metadataOutput, release.source.head),
        );
        assert.deepEqual(readJson(metadataOutput, "request.json").workflow, {
          producerCommitId: release.source.head,
        });
        const cliOutput = join(scratch, "cli");
        const { validateMarkdownStream } = await import(
          pathToFileURL(fromInstall.resolve(core.package + "/events"))
        );
        const requestId = "installed-observation";
        const bindings = [
          "--request-id",
          requestId,
          "--git-executable-path",
          git,
          "--python-executable-path",
          python,
          "--producer-commit-id",
          trustedProducer.sourceCommitId,
          "--core-archive-sha256",
          trustedProducer.coreArchiveSha256,
          "--workflow-commit-id",
          release.source.head,
        ];
        // Omitted --profile must use the committed default qualification profile.
        const flags = [
          "--candidate-root",
          candidateRoot,
          "--candidate-commit-id",
          candidateCommitId,
          "--trusted-root",
          trustedRoot,
          "--trusted-commit-id",
          trustedCommitId,
          ...bindings,
          "--output-root",
          cliOutput,
        ];
        const stdout = npmCommand(
          [
            "exec",
            "--offline",
            "--yes=false",
            "--",
            "markdown-quality-qualify-git",
            ...flags,
          ],
          { cwd: install, env, timeout: 180_000 },
        );
        const window = verifyWindow(cliOutput, release.source.head);
        const expected = {
          complete: true,
          requestId,
          operation: "qualify-git",
        };
        const events = validateMarkdownStream(Buffer.from(stdout), {
          ...expected,
          status: 0,
          qualification: {
            candidateCommitId,
            trustedCommitId,
            workflowCommitId: release.source.head,
            producerCommitId: trustedProducer.sourceCommitId,
            coreArchiveSha256: trustedProducer.coreArchiveSha256,
            profileSha256: digest(profileBytes),
            windowSha256: digest(readFileSync(join(cliOutput, "window.json"))),
            receiptSha256: window.samples.map((sample) => sample.receiptSha256),
          },
        });
        assert.deepEqual(
          events[0].limits.find(({ name }) => name === "maxCheckTimeMs"),
          {
            name: "maxCheckTimeMs",
            value: "180000",
            origin: "package-default",
          },
        );
        assert.equal(events.at(-1).type, "execution-terminal");
        assert.equal(events.at(-1).qualityPassed, true);
        assert.equal(events.at(-1).completeRepositoryCheck, false);
        const bin = join(installedCore, "src", "qualify-git-cli.js");
        if (layout === acceptanceLayouts[0]) {
          const failedRoot = consumer(t, {
            ".gitattributes": "* -text\n",
            "README.md": "# Heading\n\n# Heading\n",
          });
          const failedCommit = freeze(failedRoot);
          const failureRoot = join(scratch, "quality");
          const identities = {
            MARKDOWN_QUALITY_TRUSTED_ROOT: trustedRoot,
            MARKDOWN_QUALITY_TRUSTED_COMMIT_ID: trustedCommitId,
            MARKDOWN_QUALITY_CANDIDATE_ROOT: failedRoot,
            MARKDOWN_QUALITY_CANDIDATE_COMMIT_ID: failedCommit,
          };
          const options = {
            cwd: install,
            env: { ...env, ...identities },
            windowsHide: true,
            timeout: 180000,
          };
          const run = (root, extra = []) =>
            spawnSync(
              process.execPath,
              [bin, ...bindings, "--output-root", root, ...extra],
              options,
            );
          const longId = "x".repeat(20000);
          const limited = spawnSync(
            process.execPath,
            [
              bin,
              ...flags.map((arg) =>
                arg === requestId
                  ? longId
                  : arg === cliOutput
                    ? join(scratch, "limited")
                    : arg,
              ),
              "--max-request-id-code-points",
              "null",
              "--max-tool-output-bytes",
              "65536",
            ],
            options,
          );
          assert.ifError(limited.error);
          assert.equal(limited.status, 2);
          const [limitFailure] = validateMarkdownStream(limited.stdout, {
            ...expected,
            requestId: longId,
            status: 2,
          });
          assert.equal(limitFailure.code, "OUTPUT_LIMIT");
          assert.equal(limitFailure.stage, "analysis");
          const failed = run(failureRoot, ["--max-check-time-ms", "180000"]);
          assert.ifError(failed.error);
          assert.equal(failed.status, 1, failed.stderr + " " + failed.stdout);
          assert.equal(failed.stderr.length, 0);
          const refusal = validateMarkdownStream(failed.stdout, {
            ...expected,
            status: failed.status,
            qualification: { candidateCommitId: failedCommit, trustedCommitId },
          });
          assert.deepEqual(
            refusal[0].limits.find(({ name }) => name === "maxCheckTimeMs"),
            {
              name: "maxCheckTimeMs",
              value: "180000",
              origin: "invocation",
            },
          );
          const failedRequest = readJson(failureRoot, "request.json");
          assert.equal(failedRequest.profile.executionTimeoutMs, 30000);
          assert.equal(failedRequest.profile.sampleTimeoutMs, 60000);
          assert.equal(
            failedRequest.resourceInvocation.executionLimits.executionTimeoutMs,
            undefined,
          );
          assert.equal(refusal.at(-1).qualityPassed, false);
          assert.equal(refusal.at(-1).type, "execution-terminal");
          const failedWindow = readJson(failureRoot, "window.json");
          assert.equal(failedWindow.passed, false);
          assert.equal(failedWindow.samples.length, 6);
          for (const sample of failedWindow.samples) {
            assert.equal(sample.exitCode, 1);
            assert.equal(sample.activeDescendants, 0);
            assert.equal(
              sample.receiptSha256,
              digest(readFileSync(join(failureRoot, sample.receiptPath))),
            );
          }
          // Force a real pipe failure and cancellation of an active observer.
          const broken = spawn(
            process.execPath,
            [bin, ...bindings, "--output-root", join(scratch, "broken")],
            options,
          );
          const closed = once(broken, "close");
          broken.stdout.destroy();
          broken.stderr.resume();
          assert.deepEqual(await closed, [2, null]);
          const interrupted = join(scratch, "interrupted");
          const script =
            'import {existsSync} from "node:fs"; import {main} from ' +
            JSON.stringify(pathToFileURL(bin).href) +
            "; const timer=setInterval(()=>{if(existsSync(" +
            JSON.stringify(join(interrupted, "sample-1", "stderr.txt")) +
            ')){clearInterval(timer); process.emit("SIGINT");}},10); try{await main(process.argv.slice(1));}finally{clearInterval(timer);}';
          const cancelled = spawnSync(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              script,
              ...["--", ...bindings, "--output-root", interrupted],
            ],
            options,
          );
          assert.ifError(cancelled.error);
          assert.equal(
            cancelled.status,
            2,
            cancelled.stderr + " " + cancelled.stdout,
          );
          const [failure] = validateMarkdownStream(cancelled.stdout, {
            ...expected,
            status: cancelled.status,
          });
          assert.equal(failure.code, "CANCELLED");
          assert.equal(failure.stage, "analysis");
          assert.equal(failure.type, "failure");
        }
        assert.equal(
          readFileSync(join(candidateRoot, "README.md"), "utf8"),
          "Alpha.\n",
        );
        const output = retainedAcceptanceDirectory(layout, "git-qualification");
        if (output) {
          for (const [label, evidenceRoot] of [
            ["sdk", request.outputRoot],
            ["cli", cliOutput],
          ])
            assert.equal(
              packageQualificationEvidence({
                evidenceRoot,
                outputRoot: join(output, label),
              }).passed,
              true,
            );
          for (const [label, root] of [
            ["candidate", candidateRoot],
            ["trusted", trustedRoot],
          ])
            execFileSync(
              git,
              [
                "-C",
                root,
                "bundle",
                "create",
                join(output, `${label}.bundle`),
                "HEAD",
              ],
              { windowsHide: true },
            );
        }
        await assert.rejects(
          qualifyGitMarkdown({
            ...request,
            profile: narrowProfile,
            outputRoot: join(scratch, "probe-output-limit"),
          }),
          { code: "PRODUCER_IDENTITY" },
        );
        await assert.rejects(
          qualifyGitMarkdown({
            ...request,
            outputRoot: join(scratch, "rejected"),
            producer: {
              ...request.producer,
              coreArchiveSha256: "0".repeat(64),
            },
          }),
          { code: "PRODUCER_IDENTITY" },
        );
        const copy = join(trustedRoot, toolchain.coreArchive);
        const archive = readFileSync(copy);
        try {
          writeFileSync(
            copy,
            Buffer.concat([
              archive,
              Buffer.from("altered recipient transport"),
            ]),
          );
          await assert.rejects(
            qualifyGitMarkdown({
              ...request,
              outputRoot: join(scratch, "altered"),
            }),
            { code: "PRODUCER_IDENTITY" },
          );
        } finally {
          writeFileSync(copy, archive);
        }
        const candidate = consumer(t, { "README.md": "Alpha.\n" });
        const original = freeze(candidate);
        writeFileSync(join(candidate, "uncommitted.md"), "Added.\n");
        execFileSync(git, ["-C", candidate, "add", "uncommitted.md"], {
          windowsHide: true,
        });
        await assert.rejects(
          qualifyGitMarkdown({
            ...request,
            candidateRoot: candidate,
            candidateCommitId: original,
            outputRoot: join(scratch, "index-injection"),
          }),
          { code: "CHECKOUT_CHANGED" },
        );
      });
  },
);

test(
  "historical clean native archives qualify through their installed public boundary",
  {
    skip:
      !historicalNativeAvailable &&
      "Requires a historical native archive tuple",
  },
  async (t) => {
    const scratch = consumer(t);
    const { directory, release: tuple } = readHistoricalNative();
    const sourceCommitId = tuple.source.head;
    const trustedRoot = consumer(t, {
      ".gitignore": "node_modules/\n",
      ".node-version": process.versions.node,
      ".python-version": pythonVersion,
    });
    const archives = join(trustedRoot, "archives");
    mkdirSync(archives);
    for (const { filename } of tuple.archives)
      copyFileSync(join(directory, filename), join(archives, filename));
    const core = tuple.archives.find((item) => item.name === "core");
    verifyPublicationArchiveBytes(archives, tuple);
    const packedPath = join(archives, core.filename),
      originalBytes = readFileSync(packedPath);
    writeFileSync(
      packedPath,
      Buffer.concat([originalBytes, Buffer.from("altered package transport")]),
    );
    try {
      assert.notDeepEqual(readFileSync(packedPath), originalBytes);
      assert.throws(() => verifyPublicationArchiveBytes(archives, tuple), {
        code: "ERR_ASSERTION",
      });
    } finally {
      writeFileSync(packedPath, originalBytes);
    }
    writeFileSync(
      join(trustedRoot, "package.json"),
      JSON.stringify({
        name: "trusted-fixture",
        version: "1.0.0",
        private: true,
        dependencies: { [core.package]: "file:archives/" + core.filename },
        optionalDependencies: Object.fromEntries(
          tuple.archives
            .filter((item) => item.name !== "core")
            .map((item) => [item.package, "file:archives/" + item.filename]),
        ),
      }),
    );
    npmCommand(["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: trustedRoot,
    });
    const nativeArchives = Object.fromEntries(
      tuple.archives
        .filter((item) => item.name !== "core")
        .map((item) => [item.name, "archives/" + item.filename]),
    );
    writeFileSync(
      join(trustedRoot, ".markdown-quality-execution.json"),
      JSON.stringify({
        schemaVersion: 2,
        requiredConsecutiveSamples: 6,
        executionTimeoutMs: 30000,
        sampleTimeoutMs: 60000,
        maxObservedMemoryBytes: 536870912,
        maxNodeOldGenerationMiB: 256,
        maxOutputBytes: 8388608,
        maxRequestBytes: 8388608,
        maxStagedDataBytes: 134217728,
        maxStagedEntries: 100000,
        analyzerLimits: {},
        runtimes: {
          node: { file: ".node-version" },
          python: { file: ".python-version" },
        },
        toolchain: {
          lockFile: "package-lock.json",
          coreArchive: "archives/" + core.filename,
          nativeArchives,
        },
      }),
    );
    const trustedCommitId = freeze(trustedRoot);
    const candidateRoot = consumer(t, {
      "README.md": "Alpha.\n",
      "never-run.mjs": "throw new Error('Candidate code executed');",
    });
    const candidateCommitId = freeze(candidateRoot);
    const require = createRequire(join(trustedRoot, "package.json"));
    const { qualifyGitMarkdown } = await import(
      pathToFileURL(require.resolve("@hadden-industries/markdown-quality"))
    );
    const native = tuple.archives.find(
      (item) => item.name === `${process.platform}-${process.arch}`,
    );
    const request = {
      candidateRoot,
      trustedRoot,
      candidateCommitId,
      trustedCommitId,
      gitExecutablePath: git,
      pythonExecutablePath: python,
      outputRoot: join(scratch, "evidence"),
      producer: {
        sourceCommitId,
        coreArchiveSha256: core.sha256,
        nativeArchiveSha256: native.sha256,
      },
    };
    const result = await qualifyGitMarkdown(request);
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.equal(result.samples.length, 6);
    const receipt = JSON.parse(
      readFileSync(
        join(request.outputRoot, result.samples[0].receiptPath),
        "utf8",
      ),
    );
    assert.equal(receipt.producer.source.head, sourceCommitId);
    assert.equal(receipt.producer.coreArchiveSha256, core.sha256);
    assert.equal(receipt.schemaVersion, 2);
    assert.equal(receipt.candidate.commitId, candidateCommitId);
    assert.equal(receipt.trusted.commitId, trustedCommitId);
    assert.deepEqual(receipt.result.writtenPaths, []);
    assert.equal(receipt.result.operationStatus, "completed");
    assert.equal(receipt.result.qualityBasis, "input");
    assert.equal(
      readFileSync(join(candidateRoot, "README.md"), "utf8"),
      "Alpha.\n",
    );
    await assert.rejects(
      qualifyGitMarkdown({
        ...request,
        outputRoot: join(scratch, "rejected"),
        producer: { ...request.producer, coreArchiveSha256: "0".repeat(64) },
      }),
      { code: "PRODUCER_IDENTITY" },
    );
    writeFileSync(join(candidateRoot, "uncommitted.md"), "Added.\n");
    execFileSync(git, ["-C", candidateRoot, "add", "uncommitted.md"]);
    await assert.rejects(
      qualifyGitMarkdown({
        ...request,
        outputRoot: join(scratch, "index-injection"),
      }),
      { code: "CHECKOUT_CHANGED" },
    );
  },
);
