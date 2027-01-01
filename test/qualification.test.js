// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import fs, {
  writeFileSync,
  readFileSync,
  mkdirSync,
  unlinkSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import {
  readExecutionProfile,
  qualifyGitMarkdown,
  validateQualityResult,
} from "../src/quality.js";
import { readObservedWindow, checkoutIdentity } from "../src/qualification.js";
import { directoryIdentity } from "../src/private-directory.js";
import { createDelivery } from "../src/cli-streams.js";
import { synchronousTimeout } from "../src/execution-deadline.js";
import { commandEvents } from "../src/cli-events.js";
import { rejectEvidence, renewedEvidence } from "./event-evidence.js";
import { validateMarkdownStream } from "../src/events.js";
import { consumer } from "./helpers.js";
import { packageQualificationEvidence } from "../src/qualification-evidence.js";
import { engineIdentity } from "../src/engine-identity.js";
import { effectiveConfigurationSha256 } from "../src/configuration.js";
import {
  stagedDataDigest,
  stagedPolicyPath,
} from "../src/candidate-staging.js";
import { canonicalJson, digest, metadata } from "../src/contracts.js";

import {
  git,
  python,
  pythonVersion as version,
  freezeFixture,
  coreQualificationFixture,
} from "./qualification-host.js";
const freeze = (root) => freezeFixture(root, "fixture");
const invalidDependencies = [
  stagedPolicyPath,
  "candidate.mjs",
  ".hi/omitted.md",
  "trusted.md",
  "README.md",
  "hidden/Target.md",
];

function fixtureProducer(root, { trustedProducer }) {
  return {
    ...trustedProducer,
    package: { name: metadata.name, version: trustedProducer.packageVersion },
    source: JSON.parse(
      readFileSync(
        join(
          root,
          "fixture-toolchain/node_modules/packed-core/assets/source-identity.json",
        ),
      ),
    ),
  };
}

test(
  "staging refuses literal backslash aliases before hashing",
  { skip: process.platform === "win32" },
  (t) => {
    const root = consumer(t, { "a/b/readme.md": "Text.\n" });
    mkdirSync(join(root, "a\\b"));
    assert.throws(
      () =>
        stagedDataDigest(root, {
          maxStagedEntries: 10,
          maxStagedDataBytes: 100,
        }),
      { code: "UNSAFE_STAGING" },
    );
  },
);

test("bundled Windows/Linux observer runs real full trusted staging and detects blockers", async (t) => {
  const policy = JSON.stringify({
    include: ["**/*.md", "guide.markdown"],
    exclude: ["hidden/"],
    analyzerLimits: { maxDocumentBytes: 123456 },
  });
  const trustedRoot = consumer(t, {
    ".markdown-quality.json": policy,
    "trusted.md": "Policy.\n",
    ".gitignore": "node_modules/\n",
    ".node-version": process.versions.node,
    ".python-version": version,
  });
  const capability = coreQualificationFixture(trustedRoot);
  writeFileSync(
    join(trustedRoot, ".markdown-quality-execution.json"),
    JSON.stringify({
      schemaVersion: 4,
      ...capability,
      requiredConsecutiveSamples: 2,
      executionTimeoutMs: 30000,
      sampleTimeoutMs: 60000,
      maxObservedMemoryBytes: 536870912,
      maxNodeOldGenerationMiB: 256,
      maxOutputBytes: 8388608,
      maxRequestBytes: 8388608,
      maxStagedDataBytes: 134217728,
      maxStagedEntries: 100000,
      maxGitInventoryOutputBytes: 123456,
      analyzerLimits: {},
      runtimes: {
        node: { file: ".node-version" },
        python: { file: ".python-version" },
      },
    }),
  );
  const trustedCommitId = freeze(trustedRoot);
  const candidateRoot = consumer(t, {
    "README.md": "# Heading\n\n" + "Word ".repeat(25).trim() + "\n",
    "guide.markdown": "[Guide](hidden/target.md#target)\n",
    "hidden/target.md": "# Target\n",
    "second.md": "Alpha.\n",
    ".markdown-quality.json": "Candidate policy is data.\n",
    ".hi/omitted.md": "Skipped.\n",
    ".hi/\u{10000}.md": "Skipped.\n",
    ".hi/\u{1f642}.md": "Skipped.\n",
    ".hi/\ue000.md": "Skipped.\n",
    "candidate.mjs": "throw new Error('Never execute this');",
    "nested/.hi/stripped.bin": "Excluded.\n",
    "empty/.hi/stripped.bin": "Excluded.\n",
    "nested/venv": "Ordinary file.\n",
  });
  const candidateCommitId = freeze(candidateRoot);
  const resourceInvocation = {
    origin: "invocation",
    executionLimits: { maxRequestBytes: 8388607 },
    analyzerLimits: {
      maxRuleOverrideCount: 1,
      maxPatternsPerList: 2,
      maxPatternCodePoints: 14,
    },
  };
  const profile = readExecutionProfile({
    root: trustedRoot,
    purpose: "qualification",
    invocation: resourceInvocation,
  });
  const scratch = consumer(t);
  const request = {
    schemaVersion: 4,
    engine: engineIdentity,
    candidateRoot,
    trustedRoot,
    candidateCommitId,
    trustedCommitId,
    gitExecutablePath: git,
    resourceInvocation,
    profile,
    producer: fixtureProducer(trustedRoot, capability),
    workflow: { producerCommitId: capability.trustedProducer.sourceCommitId },
  };
  for (const [name, mutation] of [
    ["passing", false],
    ["quality", "quality"],
    ["modified", true],
    ["replaced-object", "replacement"],
  ]) {
    if (mutation === true)
      writeFileSync(join(candidateRoot, "README.md"), "Alpha. Beta.\n");
    if (mutation === "replacement") {
      writeFileSync(join(candidateRoot, "README.md"), "Replacement.\n");
      const replacement = freeze(candidateRoot);
      execFileSync(git, [
        "-C",
        candidateRoot,
        "update-ref",
        "HEAD",
        candidateCommitId,
      ]);
      execFileSync(git, [
        "-C",
        candidateRoot,
        "replace",
        candidateCommitId,
        replacement,
      ]);
    }
    const output = join(scratch, name);
    mkdirSync(output, { mode: 0o700 });
    const requestPath = join(output, "request.json");
    const input = { ...request };
    if (mutation === "quality") {
      input.candidateRoot = consumer(t, {
        "README.md": "# Heading\n\n# Heading\n",
      });
      input.candidateCommitId = freeze(input.candidateRoot);
    }
    writeFileSync(requestPath, JSON.stringify(input));
    const execution = spawnSync(
      python,
      [
        "-I",
        "-B",
        "assets/qualification/observe.py",
        process.execPath,
        fileURLToPath(
          new URL("../src/qualification-runner.js", import.meta.url),
        ),
        requestPath,
        output,
      ],
      { timeout: 120000, encoding: "utf8", windowsHide: true },
    );
    const report = JSON.parse(
      readFileSync(join(output, "window.json"), "utf8"),
    );
    assert.equal(
      report.passed,
      !mutation,
      execution.stderr +
        readFileSync(join(output, "sample-1", "stderr.txt"), "utf8") +
        (report.failure ?? ""),
    );
    if (!mutation || mutation === "quality") {
      const expectedStatus = mutation ? 1 : 0;
      const observation = {
        outputRoot: output,
        outputIdentity: directoryIdentity(output),
        status: execution.status,
        profile,
        verifiedProducer: request.producer,
        trustedRoot,
        resourceInvocation,
        workflow: input.workflow,
        candidate: checkoutIdentity(
          input.candidateRoot,
          git,
          input.candidateCommitId,
          profile,
        ),
        trusted: checkoutIdentity(trustedRoot, git, trustedCommitId, profile),
        observer: "assets/qualification/observe.py",
        gitExecutablePath: git,
      };
      let observed;
      const read = (overrides = {}) =>
        readObservedWindow({ ...observation, ...overrides }, (value) => {
          observed = value;
        });
      assert.deepEqual(read(), report);
      if (!mutation) {
        const window = join(output, "window.json");
        const originals = new Map(
          [
            window,
            ...report.samples.map((sample) => join(output, sample.receiptPath)),
          ].map((path) => [path, readFileSync(path)]),
        );
        assert.deepEqual(readObservedWindow(observation), report);
        for (const member of [stagedPolicyPath, "README.md"])
          await t.test("later sample changed " + member, () => {
            const path = join(output, "sample-2/data", member);
            const bytes = readFileSync(path);
            try {
              writeFileSync(path, Buffer.concat([bytes, Buffer.from(" ")]));
              for (const publish of [
                undefined,
                () => assert.fail("published changed sample"),
              ])
                assert.throws(() => readObservedWindow(observation, publish), {
                  code: "STAGED_DATA_CHANGED",
                });
            } finally {
              writeFileSync(path, bytes);
            }
          });
        const source = join(trustedRoot, ".markdown-quality.json");
        try {
          writeFileSync(source, policy + " ");
          assert.throws(() => read(), { code: "CHECKOUT_CHANGED" });
        } finally {
          writeFileSync(source, policy);
        }
        function rejectReceipts(change, code = "INVALID_RESULT") {
          const altered = structuredClone(report);
          try {
            for (const sample of altered.samples) {
              const path = join(output, sample.receiptPath);
              const receipt = JSON.parse(originals.get(path));
              change(receipt, join(output, sample.receiptPath, "../data"));
              const bytes = Buffer.from(JSON.stringify(receipt));
              writeFileSync(path, bytes);
              sample.receiptSha256 = digest(bytes);
            }
            writeFileSync(window, JSON.stringify(altered));
            assert.throws(() => readObservedWindow(observation), { code });
            assert.throws(
              () =>
                readObservedWindow(observation, () =>
                  assert.fail("published altered evidence"),
                ),
              { code },
            );
          } finally {
            for (const [path, bytes] of originals) writeFileSync(path, bytes);
          }
        }
        for (const [section, field, value] of [
          ["runtime", "node", "0.0.1"],
          ["runtime", "icu", "0.1"],
          ["runtime", "unicode", "0.1"],
          ["host", "node", process.versions.node],
          [
            "host",
            "platform",
            process.platform === "win32" ? "linux" : "win32",
          ],
          ["host", "architecture", process.arch === "x64" ? "arm64" : "x64"],
        ])
          await t.test(`reject repeated false ${section}.${field}`, () =>
            rejectReceipts(({ result, host }) => {
              const identity = section === "runtime" ? result.runtime : host;
              identity[field] = value;
            }),
          );
        await t.test(
          "reject matching false host and result Node versions",
          () =>
            rejectReceipts(({ result, host }) => {
              host.node = "v0.0.1";
              result.runtime.node = "0.0.1";
            }),
        );
        await t.test(
          "a duplicate directory cannot stand in for a missing file",
          () => {
            const original = fs.opendirSync;
            const roots = new Set();
            try {
              fs.opendirSync = (root, ...args) => {
                const directory = original(root, ...args);
                if (!roots.has(root)) return directory;
                const read = directory.readSync.bind(directory);
                directory.readSync = () => {
                  const entry = read();
                  if (entry?.name === "candidate.mjs") entry.name = "empty";
                  return entry;
                };
                return directory;
              };
              syncBuiltinESMExports();
              rejectReceipts(({ staging }, data) => {
                roots.add(data);
                staging.stagedDataSha256 = stagedDataDigest(data, profile);
              }, "STAGED_DATA_CHANGED");
            } finally {
              fs.opendirSync = original;
              syncBuiltinESMExports();
            }
          },
        );
        for (const path of invalidDependencies)
          await t.test("reject private dependency " + path, () =>
            rejectReceipts(({ result }) => {
              result.selection.readDependencies = [path];
            }),
          );
        for (const [member, replacement] of [
          ["second.md", "Bravo.\n"],
          ["candidate.mjs", "Different length.\n"],
          ["nested/venv", null],
          ["extra.bin", "Added.\n"],
        ]) {
          await t.test("recommitted staged change to " + member, () => {
            const restore = new Map();
            try {
              rejectReceipts(({ staging }, data) => {
                const path = join(data, member);
                const before =
                  member === "extra.bin" ? null : readFileSync(path);
                restore.set(path, before);
                if (replacement === null) unlinkSync(path);
                else writeFileSync(path, replacement);
                staging.candidateFileBytes +=
                  (replacement?.length ?? 0) - (before?.length ?? 0);
                if (before === null) staging.candidateEntryCount++;
                if (replacement === null) staging.candidateEntryCount--;
                staging.stagedDataSha256 = stagedDataDigest(data, profile);
              }, "STAGED_DATA_CHANGED");
            } finally {
              for (const [path, bytes] of restore)
                if (bytes === null) unlinkSync(path);
                else writeFileSync(path, bytes);
            }
          });
        }
        for (const [field, alter] of [
          [
            "rules",
            (result) => {
              result.policy.markdownRules = {};
            },
          ],
          [
            "limit",
            (result) => {
              result.resourcePolicy.executionLimits.maxRequestBytes = 1;
            },
          ],
          [
            "origin",
            (result) => {
              result.resourcePolicy.origins.maxRequestBytes = "package-default";
            },
          ],
          [
            "configuration origin",
            (result) => {
              result.resourcePolicy.origins["analyzerLimits.maxDocumentBytes"] =
                "package-default";
            },
          ],
        ])
          await t.test("recommitted checker " + field, () =>
            rejectReceipts(({ result }) => {
              alter(result);
              validateQualityResult(result);
            }),
          );
        await t.test(
          "recommitted snapshots cannot remove a trusted opt-in",
          () => {
            for (const sample of report.samples) {
              const path = join(
                output,
                sample.receiptPath,
                "../data",
                stagedPolicyPath,
              );
              originals.set(path, readFileSync(path));
            }
            rejectReceipts(({ candidate, result, staging }, data) => {
              result.configuration.include = ["**/*.md"];
              const bytes = Buffer.from(
                canonicalJson(result.configuration) + "\n",
              );
              writeFileSync(join(data, stagedPolicyPath), bytes);
              staging.stagedDataSha256 = stagedDataDigest(data, profile);
              staging.trustedConfigurationSnapshotSha256 =
                result.configurationBytesSha256 = digest(bytes);
              result.effectiveConfigurationSha256 =
                effectiveConfigurationSha256(result.configuration);
              const keep = (path) => path !== "guide.markdown";
              candidate.markdownPaths = candidate.markdownPaths.filter(keep);
              result.selection.files = result.selection.files.filter(keep);
              result.documentResults = result.documentResults.filter((item) =>
                keep(item.path),
              );
              result.selection.reconciliationDecisions =
                result.selection.reconciliationDecisions.filter((item) =>
                  keep(item.path),
                );
              validateQualityResult(result);
            });
          },
        );
        for (const prune of [false, true])
          rejectReceipts(({ candidate, result }) => {
            const keep = ({ path }) => path !== "second.md";
            if (prune)
              candidate.markdownPaths = candidate.markdownPaths.filter(
                (path) => path !== "second.md",
              );
            result.selection.files = result.selection.files.filter(
              (path) => path !== "second.md",
            );
            result.documentResults = result.documentResults.filter(keep);
            result.selection.reconciliationDecisions =
              result.selection.reconciliationDecisions.filter(keep);
          });
        rejectReceipts(({ result }) => {
          result.resourcePolicy.executionLimits.maxGitTreeOutputBytes = 123456;
        });
        rejectReceipts(({ trusted }) => {
          trusted.markdownPaths = [];
        });
        rejectReceipts(({ result }) => {
          result.selection.omissions = [];
        });
        rejectReceipts(({ result, staging }) => {
          staging.configurationSource.bytesSha256 =
            result.configurationOrigin.source.bytesSha256 = digest(
              "Candidate policy is data.\n",
            );
        });
        rejectReceipts(({ result, staging }) => {
          staging.configurationSource = result.configurationOrigin.source = {
            kind: "default-absent",
            path: ".markdown-quality.json",
            bytesSha256: null,
          };
        });
        rejectReceipts(({ result, staging }) => {
          result.configurationBytesSha256 =
            staging.trustedConfigurationSnapshotSha256 = "0".repeat(64);
        });
        assert.deepEqual(read(), report);
      }
      assert.throws(() => read({ status: 2 }), { code: "INVALID_RESULT" });
      const requestId = "observed";
      const operation = "qualify-git";
      const events = [
        ...commandEvents({
          requestId,
          admitted: {
            command: operation,
            values: {},
            admission: { maxRequestIdCodePoints: 1024 },
            controlOrigins: {},
          },
          ...observed,
        }),
      ];
      const encode = (items) =>
        Buffer.from(items.map((item) => JSON.stringify(item) + "\n").join(""));
      const qualification = {
        candidateCommitId: input.candidateCommitId,
        trustedCommitId,
      };
      const expected = {
        status: expectedStatus,
        complete: true,
        requestId,
        operation,
        qualification,
      };
      validateMarkdownStream(encode(events), expected);
      const open = events[0],
        final = events.at(-1);
      assert.equal(open.operationScope.kind, "immutable-git-markdown");
      assert.equal(open.policyOrigin, "trusted-git");
      assert.deepEqual(
        open.limits.find(({ name }) => name === "maxGitOutputBytes"),
        {
          name: "maxGitOutputBytes",
          value: String(profile.maxGitTreeOutputBytes),
          origin: profile.resourceOrigins.maxGitTreeOutputBytes,
        },
      );
      for (const path of mutation
        ? ["README.md"]
        : ["README.md", ".hi/omitted.md"])
        rejectEvidence(events, expectedStatus, (stream) => {
          const index = stream.findIndex(
            (event) => event.type === "reconciliation" && event.path === path,
          );
          assert.notEqual(index, -1);
          stream.splice(index, 1);
        });
      if (!mutation) {
        assert.deepEqual(
          events.filter((e) => e.type === "dependency").map((e) => e.path),
          ["hidden/target.md"],
        );
        for (const path of invalidDependencies)
          await t.test("reject public dependency " + path, () =>
            rejectEvidence(events, expectedStatus, (stream) => {
              stream.find((e) => e.type === "dependency").path = path;
            }),
          );
        const dependency =
          (path, pattern = "hidden/", matchedPath = "hidden/") =>
          (stream) => {
            for (const event of stream) {
              if (event.path !== "hidden/target.md") continue;
              event.path = path;
              if (event.type === "dependency") continue;
              event[event.type === "omission" ? "reason" : "decision"] =
                pattern === null ? "not-included" : "excluded";
              Object.assign(event, { pattern, matchedPath });
            }
          };
        for (const args of [
          ["hidden/.markdown-quality-trusted-inputs/policy.md"],
          ["hidden/target.mdx"],
          ["other/target.txt"],
          ["other/target.txt", null, null],
          ["hidden/target.MD", null, null],
          ["hidden/venv/target.md"],
          ["hidden/target.md", null, "hidden/"],
          ["hidden/target.md", "other/"],
          ["hidden/target.md", "../"],
          ["hidden/target.md", "**", "hidden/"],
          ["hidden/target.md", "hidden/", "Hidden/"],
          ["hidden/target.md", "**/*.md", "hidden/target.md"],
          ["hidden/target.md", "hidden/target.md", "hidden/target.md"],
        ])
          await t.test(
            "reject impossible omission " + JSON.stringify(args),
            () => rejectEvidence(events, expectedStatus, dependency(...args)),
          );
        for (const args of [
          ["hidden/venv./target.md"],
          ["hidden/node_modules. ./target.md"],
          ["hidden/target.txt"],
          ["other/target.md", null, null],
          ["hidden/target.md", "hidden/*.md", "hidden/target.md"],
          ["hidden/target.md", "hidden/target*", "hidden/target.md"],
        ])
          await t.test("allow possible omission " + JSON.stringify(args), () =>
            validateMarkdownStream(
              renewedEvidence(events, dependency(...args)),
              expected,
            ),
          );
        const withSibling =
          (pattern, maximum = "2") =>
          (stream) => {
            stream[0].limits.find(
              (item) => item.name === "maxPatternsPerList",
            ).value = maximum;
            for (const type of ["omission", "reconciliation"]) {
              const index = stream.findIndex(
                (e) => e.type === type && e.path === "hidden/target.md",
              );
              const path = "hidden/also.md";
              stream.splice(index, 0, {
                ...stream[index],
                path,
                [type === "omission" ? "reason" : "decision"]: pattern
                  ? "excluded"
                  : "not-included",
                pattern,
                matchedPath: pattern ? path : null,
              });
            }
            stream.at(-1).omittedPathCount = String(
              Number(stream.at(-1).omittedPathCount) + 1,
            );
          };
        for (const [reason, mutate] of [
          ["not-included sibling matched by hidden/", withSibling(null)],
          ["mutually shadowing exclusions", withSibling("hidden/*.md")],
          ["too many authored exclusions", withSibling("hidden/also.md", "1")],
        ])
          await t.test("reject " + reason, () =>
            rejectEvidence(events, expectedStatus, mutate),
          );
        validateMarkdownStream(
          renewedEvidence(events, withSibling("hidden/also.md")),
          expected,
        );

        const vendor = (extension, absent) => (stream) => {
          const path = "hidden/vendor/target." + extension;
          dependency(path, "**/vendor/**", path)(stream);
          if (absent)
            for (const event of [stream[0], stream.at(-1)])
              Object.assign(event.configurationOrigin.source, {
                kind: "default-absent",
                bytesSha256: null,
              });
          // A package-only census must also use the default include for the source.
          for (const event of stream)
            if (event.path === "guide.markdown") event.path = "guide.md";
          stream.at(-1).checkedPhysicalSha256 = digest(
            stream
              .filter((e) => e.type === "source")
              .map((e) => [e.path, e.sha256, e.byteLength, ""].join("\0"))
              .join(""),
          );
        };
        await t.test("reject a default-absent non-Markdown exclusion", () =>
          rejectEvidence(events, expectedStatus, vendor("txt", true)),
        );
        for (const absent of [true, false])
          validateMarkdownStream(
            renewedEvidence(events, (stream) => {
              vendor(absent ? "md" : "txt", absent)(stream);
              stream[0].limits.find(
                (item) => item.name === "maxPatternCodePoints",
              ).value = "11";
            }),
            expected,
          );
        await t.test(
          "charge default spellings in an authored replacement",
          () =>
            rejectEvidence(events, expectedStatus, (stream) => {
              withSibling("hidden/a*")(stream);
              vendor("md", false)(stream);
              stream[0].limits.find(
                (item) => item.name === "maxPatternCodePoints",
              ).value = "11";
            }),
        );
        for (const [path, patch] of [
          ["README.md", { pattern: "README.md" }],
          [".hi/omitted.md", { matchedPath: "other/" }],
          ["hidden/target.md", { pattern: null, matchedPath: null }],
        ])
          await t.test("reject impossible decision fields " + path, () =>
            rejectEvidence(events, expectedStatus, (stream) => {
              for (const event of stream)
                if (
                  event.path === path &&
                  ["omission", "reconciliation"].includes(event.type)
                )
                  Object.assign(event, patch);
            }),
          );
        for (const type of ["omission", "reconciliation"]) {
          const paths = events
            .filter((event) => event.type === type)
            .map((event) => event.path);
          assert.deepEqual(paths.slice(0, 4), [
            ".hi/omitted.md",
            ".hi/\ue000.md",
            ".hi/\u{10000}.md",
            ".hi/\u{1f642}.md",
          ]);
          rejectEvidence(events, expectedStatus, (stream) => {
            const index = stream.findIndex((event) => event.type === type);
            [stream[index + 1], stream[index + 2]] = [
              stream[index + 2],
              stream[index + 1],
            ];
          });
        }
      }
      const size = encode(events).length;
      createDelivery({ maxOutputBytes: size }).reserve(events);
      assert.throws(
        () => createDelivery({ maxOutputBytes: size - 1 }).reserve(events),
        { code: "OUTPUT_LIMIT" },
      );
      assert.equal(open.profile.kind, "trusted-request");
      assert.equal(
        open.qualification.windowSha256,
        digest(readFileSync(join(output, "window.json"))),
      );
      assert.deepEqual(
        open.qualification.receiptSha256,
        report.samples.map((sample) => sample.receiptSha256),
      );
      assert.equal(
        events.find((record) => record.type === "source").sha256,
        digest(readFileSync(join(input.candidateRoot, "README.md"))),
      );
      assert.equal(final.type, "execution-terminal");
      assert.equal(final.completeRepositoryCheck, false);
      assert.equal(final.qualityPassed, !mutation);
      for (const patch of [
        { workflowCommitId: "0".repeat(40) },
        { profileSha256: "0".repeat(64) },
        { engineSha256: "0".repeat(64) },
        { requiredConsecutiveSamples: "1" },
        { exitCode: 1 - expectedStatus },
      ])
        rejectEvidence(events, expectedStatus, (stream) => {
          for (const record of [stream[0], stream.at(-1)])
            Object.assign(record.qualification, patch);
        });
      rejectEvidence(events, expectedStatus, (stream) => {
        stream.at(-1).qualification = {
          ...stream.at(-1).qualification,
          candidateCommitId: trustedCommitId,
        };
      });
      rejectEvidence(events, expectedStatus, (stream) => {
        stream[0].completeRepositoryCheck = true;
        stream.at(-1).completeRepositoryCheck = true;
      });
      assert.throws(
        () =>
          validateMarkdownStream(encode(events), {
            ...expected,
            qualification: {
              candidateCommitId: trustedCommitId,
              trustedCommitId: input.candidateCommitId,
            },
          }),
        { code: "INVALID_EVENT" },
      );
      assert.throws(
        () => validateMarkdownStream(encode(events.slice(0, -1)), expected),
        { code: "INVALID_EVENT" },
      );
      if (mutation) {
        const receipt = join(output, report.samples[1].receiptPath);
        const original = readFileSync(receipt);
        writeFileSync(receipt, "{}");
        assert.throws(() => read(), { code: "INVALID_RESULT" });
        writeFileSync(receipt, original);
      }
    }
    if (mutation === "quality") {
      assert.equal(execution.status, 1, report.failure);
      assert.equal(report.failure, null);
      assert.equal(report.samples.length, 2);
      for (const sample of report.samples) {
        const { result } = JSON.parse(
          readFileSync(join(output, sample.receiptPath)),
        );
        assert.equal(result.operationStatus, "completed");
        assert.equal(result.exitCode, 1);
        assert.equal(sample.exitCode, 1);
        assert.equal(sample.activeDescendants, 0);
        validateQualityResult(result);
      }
    } else if (!mutation) {
      assert.equal(execution.status, 0);
      assert.equal(report.schemaVersion, 4);
      assert.deepEqual(report.engine, engineIdentity);
      assert.deepEqual(report.producer, request.producer);
      assert.equal(report.samples.length, 2);
      assert.equal(
        report.maxObservedCheckDurationMs,
        Math.max(...report.samples.map((sample) => sample.checkerElapsedMs)),
      );
      for (const sample of report.samples) {
        const receipt = JSON.parse(
          readFileSync(join(output, sample.receiptPath), "utf8"),
        );
        assert.equal(sample.activeDescendants, 0);
        assert.ok(sample.peakObservedMemoryBytes > 0);
        assert.deepEqual(receipt.result.selection.files, [
          "README.md",
          "guide.markdown",
          "second.md",
        ]);
        assert.equal(receipt.schemaVersion, 4);
        assert.deepEqual(receipt.engine, engineIdentity);
        assert.deepEqual(receipt.result.engine, engineIdentity);
        assert.deepEqual(receipt.producer, request.producer);
        assert.equal(receipt.candidate.commitId, candidateCommitId);
        assert.equal(receipt.trusted.commitId, trustedCommitId);
        assert.equal(receipt.result.operationStatus, "completed");
        assert.ok(Object.keys(receipt.result.configuration.lint).length > 1);
        assert.equal(
          receipt.result.configurationBytesSha256,
          receipt.staging.trustedConfigurationSnapshotSha256,
        );
        assert.equal(
          receipt.result.configurationOrigin.source.bytesSha256,
          digest(policy),
        );
        assert.equal(
          receipt.result.resourcePolicy.origins[
            "analyzerLimits.maxRuleOverrideCount"
          ],
          "invocation",
        );
        assert.equal(
          receipt.result.resourcePolicy.origins[
            "analyzerLimits.maxDocumentBytes"
          ],
          "configuration",
        );
        assert.equal(
          receipt.result.resourcePolicy.origins.maxRequestBytes,
          "invocation",
        );
        assert.equal(
          receipt.result.resourcePolicy.executionLimits.maxRequestBytes,
          8388607,
        );
        assert.equal(receipt.result.qualityStatus, "findings");
        assert.equal(receipt.result.qualityBasis, "input");
        assert.equal(
          receipt.result.configurationOrigin.kind,
          "trusted-snapshot",
        );
        assert.ok(
          receipt.result.diagnostics.every((item) => item.severity === "info"),
        );
        assert.deepEqual(
          receipt.result.selection.reconciliationDecisions.map(
            (item) => item.path,
          ),
          [
            ".hi/omitted.md",
            ".hi/\u{10000}.md",
            ".hi/\u{1f642}.md",
            ".hi/\ue000.md",
            "README.md",
            "guide.markdown",
            "hidden/target.md",
            "second.md",
          ],
        );
        validateQualityResult(receipt.result);
      }
      const compact = join(scratch, "compact-real-window");
      const packaged = packageQualificationEvidence({
        evidenceRoot: output,
        outputRoot: compact,
      });
      assert.equal(packaged.passed, true);
      assert.equal(packaged.samples.length, 2);
      assert.equal(
        packaged.samples[0].manifestPath,
        packaged.samples[1].manifestPath,
      );
      assert.equal(packaged.producerBinding, "trusted-profile");

      // The window and sample copies corroborate a different producer using
      // the same formatter. The independent profile still selects the original.
      const alternative = join(scratch, "alternative-producer");
      mkdirSync(alternative);
      const switched = {
        ...request.producer,
        sourceCommitId: "f".repeat(40),
        coreArchiveSha256: "f".repeat(64),
        source: { ...request.producer.source, head: "f".repeat(40) },
      };
      const modifiedRequest = join(alternative, "request.json");
      writeFileSync(
        modifiedRequest,
        JSON.stringify({ ...request, producer: switched }),
      );
      const switchedWindow = { ...structuredClone(report), producer: switched };
      for (const sample of switchedWindow.samples) {
        const receipt = JSON.parse(
          readFileSync(join(output, sample.receiptPath)),
        );
        const bytes = Buffer.from(
          JSON.stringify({ ...receipt, producer: switched }),
        );
        mkdirSync(join(alternative, `sample-${sample.index}`));
        writeFileSync(join(alternative, sample.receiptPath), bytes);
        sample.receiptSha256 = digest(bytes);
      }
      writeFileSync(
        join(alternative, "window.json"),
        JSON.stringify(switchedWindow),
      );
      assert.throws(
        () =>
          packageQualificationEvidence({
            evidenceRoot: alternative,
            outputRoot: join(scratch, "forged"),
          }),
        { code: "EVIDENCE_CHANGED" },
      );
      const attempt = spawnSync(
        python,
        [
          "-I",
          "-B",
          "assets/qualification/observe.py",
          process.execPath,
          "src/qualification-runner.js",
          modifiedRequest,
          alternative,
        ],
        { timeout: 10000, encoding: "utf8", windowsHide: true },
      );
      assert.equal(attempt.status, 2);
      assert.match(attempt.stderr, /Observation producer identity differs/u);
      const runner = spawnSync(
        process.execPath,
        [
          "src/qualification-runner.js",
          modifiedRequest,
          join(alternative, "data"),
          join(alternative, "receipt.json"),
        ],
        { timeout: 10000, encoding: "utf8", windowsHide: true },
      );
      assert.equal(runner.status, 1);
      assert.match(runner.stderr, /PRODUCER_IDENTITY/u);

      // The exact same HEAD and installed tuple cannot turn a dirty capture into
      // a passing qualification. An explicitly failed window retains its logs.
      const dirty = {
        ...request.producer,
        source: { ...request.producer.source, clean: false },
      };
      const dirtyRequest = { ...request, producer: dirty };
      writeFileSync(modifiedRequest, JSON.stringify(dirtyRequest));
      const dirtyWindow = { ...structuredClone(report), producer: dirty };
      for (const sample of dirtyWindow.samples) {
        const receipt = JSON.parse(
          readFileSync(join(output, sample.receiptPath)),
        );
        const bytes = Buffer.from(
          JSON.stringify({ ...receipt, producer: dirty }),
        );
        writeFileSync(join(alternative, sample.receiptPath), bytes);
        sample.receiptSha256 = digest(bytes);
      }
      writeFileSync(
        join(alternative, "window.json"),
        JSON.stringify(dirtyWindow),
      );
      assert.throws(
        () =>
          packageQualificationEvidence({
            evidenceRoot: alternative,
            outputRoot: join(scratch, "dirty-passed"),
          }),
        { code: "EVIDENCE_CHANGED", message: /producer evidence formats/u },
      );
      const dirtyRunner = spawnSync(
        process.execPath,
        [
          "src/qualification-runner.js",
          modifiedRequest,
          join(alternative, "data"),
          join(alternative, "receipt.json"),
        ],
        { timeout: 10000, encoding: "utf8", windowsHide: true },
      );
      assert.equal(dirtyRunner.status, 1);
      assert.match(dirtyRunner.stderr, /PRODUCER_IDENTITY/u);
      const dirtyObserver = spawnSync(
        python,
        [
          "-I",
          "-B",
          "assets/qualification/observe.py",
          process.execPath,
          "src/qualification-runner.js",
          modifiedRequest,
          alternative,
        ],
        { timeout: 10000, encoding: "utf8", windowsHide: true },
      );
      assert.equal(dirtyObserver.status, 2);
      assert.match(
        dirtyObserver.stderr,
        /Observation producer identity differs/u,
      );
      writeFileSync(
        join(alternative, "window.json"),
        JSON.stringify({ ...dirtyWindow, passed: false }),
      );
      const dirtyOutput = join(scratch, "dirty-diagnostics");
      const dirtyDiagnostic = packageQualificationEvidence({
        evidenceRoot: alternative,
        outputRoot: dirtyOutput,
      });
      assert.equal(dirtyDiagnostic.passed, false);
      assert.equal(dirtyDiagnostic.producerBinding, "unbound");

      for (const [label, schemaVersion] of [
        ["omitted", undefined],
        ["null", null],
        ["wasm-generation", 3],
      ]) {
        writeFileSync(
          modifiedRequest,
          JSON.stringify({ ...request, schemaVersion }),
        );
        writeFileSync(join(alternative, "window.json"), JSON.stringify(report));
        assert.throws(
          () =>
            packageQualificationEvidence({
              evidenceRoot: alternative,
              outputRoot: join(scratch, `request-version-${label}`),
            }),
          { code: "EVIDENCE_CHANGED", message: /producer evidence formats/u },
        );
      }
    } else {
      assert.equal(execution.status, 2);
      const diagnostic = {
        outputRoot: output,
        outputIdentity: directoryIdentity(output),
        status: execution.status,
        profile,
        verifiedProducer: request.producer,
        observer: "assets/qualification/observe.py",
        gitExecutablePath: git,
      };
      assert.deepEqual(
        readObservedWindow({
          ...diagnostic,
          gitExecutablePath: join(output, "missing-git"),
        }),
        report,
      );
      assert.throws(
        () =>
          readObservedWindow(diagnostic, () =>
            assert.fail("incomplete sample reached CLI"),
          ),
        { code: "INVALID_RESULT" },
      );
      assert.match(
        readFileSync(join(output, "sample-1", "stderr.txt"), "utf8"),
        /CHECKOUT_CHANGED/u,
      );
      assert.equal(report.failureCleanup, "quiescent");
    }
  }
});
test("qualification samples the aggregate deadline between unbounded Git reads and during the inventory", (t) => {
  assert.equal(
    synchronousTimeout(null, () => 100),
    100,
  );
  assert.equal(
    synchronousTimeout(50, () => 100),
    50,
  );
  assert.equal(
    synchronousTimeout(null, () => null),
    0,
  );
  const root = consumer(t, { "source.md": "a".repeat(200000) });
  const head = freeze(root);
  const limits = {
    gitTimeoutMs: null,
    maxGitTreeOutputBytes: null,
    maxStagedEntries: null,
    maxStagedDataBytes: null,
  };
  for (const stop of [2, 12]) {
    let calls = 0;
    const checkpoint = () => {
      if (++calls === stop)
        throw Object.assign(new Error("expired"), {
          code: "EXECUTION_TIMEOUT",
        });
      return 30000;
    };
    assert.throws(() => checkoutIdentity(root, git, head, limits, checkpoint), {
      code: "EXECUTION_TIMEOUT",
    });
  }
});

test("qualification samples the aggregate clock inside both bootstrap reads", async (t) => {
  const { runGitQualification } = await import("../src/qualification.js");
  const trustedRoot = consumer(t),
    candidateRoot = consumer(t),
    outputRoot = join(consumer(t), "out");
  const capability = coreQualificationFixture(trustedRoot);
  const profile = {
    schemaVersion: 4,
    ...capability,
    requiredConsecutiveSamples: 1,
    sampleTimeoutMs: null,
    maxObservedMemoryBytes: null,
    maxStagedDataBytes: null,
    maxStagedEntries: null,
    runtimes: {
      node: { file: ".node-version" },
      python: { file: ".python-version" },
    },
  };
  for (const runtime of [false, true]) {
    const padding = " ".repeat(65536 * 20);
    writeFileSync(
      join(trustedRoot, ".markdown-quality-execution.json"),
      runtime ? JSON.stringify(profile) : padding + "!",
    );
    writeFileSync(join(trustedRoot, ".node-version"), padding + "!");
    let calls = 0;
    await assert.rejects(
      runGitQualification(
        {
          trustedRoot,
          candidateRoot,
          outputRoot,
          executionLimits: {
            maxProfileBytes: null,
            maxRuntimeDeclarationBytes: null,
          },
        },
        {
          checkpoint() {
            if (++calls === 12)
              throw Object.assign(new Error("expired"), {
                code: "EXECUTION_TIMEOUT",
              });
          },
          profileObserved() {
            assert.fail("expired profile was admitted");
          },
        },
      ),
      { code: "EXECUTION_TIMEOUT" },
    );
  }
});

test("public qualifier ignores private controls passed as an extra argument", async (t) => {
  const root = consumer(t);
  const options = {
    candidateRoot: root,
    trustedRoot: root,
    outputRoot: join(root, "out"),
  };
  await assert.rejects(
    qualifyGitMarkdown(options, {
      get analyzerLimits() {
        assert.fail("public invocation consulted a private override");
      },
    }),
    { code: "UNSAFE_STAGING" },
  );
  await assert.rejects(qualifyGitMarkdown(options, null), {
    code: "UNSAFE_STAGING",
  });
});
test("public qualifier rejects overlapping trusted/candidate/output roots before acceptance", async (t) => {
  const root = consumer(t);
  await assert.rejects(
    qualifyGitMarkdown({
      candidateRoot: root,
      trustedRoot: root,
      outputRoot: join(root, "out"),
    }),
    { code: "UNSAFE_STAGING" },
  );
});

function cleanupObservationRequest(t, cleanupTimeoutMs) {
  const root = consumer(t);
  const capability = coreQualificationFixture(root);
  const engine = engineIdentity;
  return {
    schemaVersion: 4,
    engine,
    producer: fixtureProducer(root, capability),
    profile: {
      schemaVersion: 4,
      engine,
      trustedProducer: capability.trustedProducer,
      requiredConsecutiveSamples: 1,
      sampleTimeoutMs: 15000,
      maxObservedMemoryBytes: 536870912,
      maxNodeOldGenerationMiB: 256,
      maxOutputBytes: 8388608,
      executionTimeoutMs: 10000,
      cleanupTimeoutMs,
      resourceLimitMode: "configured",
      profileSha256: "a".repeat(64),
    },
  };
}

test("simulated process-group observation retains failed qualification while waiting for descendant cleanup", (t) => {
  const result = spawnSync(
    python,
    [
      "-I",
      "-B",
      "test/qualification-observer.py",
      JSON.stringify(cleanupObservationRequest(t, 5000)),
    ],
    { timeout: 30000, encoding: "utf8", windowsHide: true },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("observer refuses delayed descendants and retains attributable cleanup failure evidence", (t) => {
  const scratch = consumer(t);
  const output = join(scratch, "observation");
  mkdirSync(output);
  const requestPath = join(output, "request.json");
  writeFileSync(
    requestPath,
    JSON.stringify(cleanupObservationRequest(t, null)),
  );
  const script = join(scratch, "delayed.mjs");
  // Windows libuv normally kills its non-detached children with the parent;
  // detachment proves the outer native Job still observes the delayed process.
  writeFileSync(
    script,
    "import {spawn} from 'node:child_process'; const child=spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:'ignore',windowsHide:true,detached:process.platform==='win32'}); child.unref(); setTimeout(()=>process.exit(0),150);",
  );
  const execution = spawnSync(
    python,
    [
      "-I",
      "-B",
      "assets/qualification/observe.py",
      process.execPath,
      script,
      requestPath,
      output,
    ],
    { timeout: 30000, encoding: "utf8", windowsHide: true },
  );
  const report = JSON.parse(readFileSync(join(output, "window.json"), "utf8"));
  assert.equal(report.schemaVersion, 4);
  assert.deepEqual(report.engine, engineIdentity);
  assert.equal(execution.status, 2);
  assert.equal(report.passed, false);
  assert.match(
    report.failure,
    /Descendants did not quiesce/u,
    readFileSync(join(output, "sample-1/stderr.txt"), "utf8"),
  );
  assert.ok(
    ["quiescent", "pending-job-abort"].includes(report.failureCleanup),
    JSON.stringify(report),
  );
  assert.equal(report.samples.length, 0);
});

function discoveryEnvironment() {
  const env = {
    ...process.env,
    markdown_quality_candidate_root: "ambient",
    Markdown_Quality_Trusted_SHA: "obsolete",
  };
  for (const name of Object.keys(env))
    if (
      /^MARKDOWN_QUALITY_(?:TRUSTED|CANDIDATE)_(?:ROOT|COMMIT_ID|SHA)$/iu.test(
        name,
      )
    )
      delete env[name];
  assert.equal(env.markdown_quality_candidate_root, undefined);
  assert.equal(env.Markdown_Quality_Trusted_SHA, undefined);
  return env;
}

// Adapted from JSON Quality v2.0.0 tests/cli-entry.test.js.
for (const filename of ["qualify-git-cli.js"]) {
  test(`discovery ${filename} works outside Git with invalid resource environment`, (t) => {
    const cwd = consumer(t),
      entry = fileURLToPath(new URL(`../src/${filename}`, import.meta.url)),
      version = JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ).version,
      env = {
        ...discoveryEnvironment(),
        MARKDOWN_QUALITY_LIMITS: "obsolete",
        MARKDOWN_QUALITY_CAPACITY_LIMITS: "invalid",
      };
    const run = (args) =>
      spawnSync(process.execPath, [entry, ...args], {
        cwd,
        env,
        encoding: "utf8",
        windowsHide: true,
        timeout: 30000,
      });
    for (const flag of ["--version", "-v"]) {
      const result = run([flag]);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.equal(result.stdout, version + "\n");
      assert.equal(result.stderr, "");
    }
    for (const args of [[], ["--help"], ["-h"]]) {
      const result = run(args);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /Usage:/u);
      assert.equal(result.stderr, "");
    }
    for (const args of [
      ["--version", "--help"],
      ["-vh"],
      ["-hv"],
      ["--help", "--no-runtime-controls"],
      ["--no-help"],
      ["--no-version"],
      ["--max-check-time-ms", "bad", "--help"],
      ["--help", "--unknown-option"],
      ["--ndjson"],
      ["--"],
      ["file.md"],
      ["--transform-controls", "{}"],
    ]) {
      const result = run(args);
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.equal(result.stdout, "");
    }
  });
}

test("qualification partial and obsolete environment do not become no-operation help", (t) => {
  const cwd = consumer(t),
    entry = fileURLToPath(
      new URL("../src/qualify-git-cli.js", import.meta.url),
    );
  for (const supplied of [
    { MARKDOWN_QUALITY_TRUSTED_ROOT: cwd },
    { MARKDOWN_QUALITY_TRUSTED_SHA: "obsolete" },
  ]) {
    const env = discoveryEnvironment();
    const result = spawnSync(process.execPath, [entry], {
      cwd,
      env: { ...env, ...supplied },
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /^Usage:/u);
  }
});

test("observer launch failure stays at input and cancellation of a spawned process reports analysis", async (t) => {
  const { observeQualification } = await import("../src/qualification.js");
  let stage = "input";
  const controller = new AbortController();
  const internal = {
    signal: controller.signal,
    analysisStarted() {
      stage = "analysis";
      controller.abort();
    },
  };
  await assert.rejects(
    observeQualification(
      join(consumer(t), "missing-python.exe"),
      [],
      null,
      internal,
    ),
    { code: "ENOENT" },
  );
  assert.equal(stage, "input");
  const status = await observeQualification(
    process.execPath,
    ["-e", "setTimeout(()=>{},10000)"],
    null,
    internal,
  );
  assert.equal(stage, "analysis");
  assert.notEqual(status, 0);
});
