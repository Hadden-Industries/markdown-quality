// SPDX-License-Identifier: AGPL-3.0-only
// Trusted reusable-workflow driver. Candidate input is never interpolated as code.
import { repository } from "./release-identity.js";
import { appendFileSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readExecutionProfile } from "../src/execution-profile.js";
import { contained } from "../src/path-containment.js";
import { digest, fail } from "../src/contracts.js";
import { bindGitExecutable, readGit } from "../src/host-git.js";
import { repositoryPython } from "./python-target.js";
import { admitSharedQualification } from "./shared-qualification-admission.js";
import { withTrustedQualificationInstall } from "./shared-qualification-install.js";

if (process.argv[2] === "run") {
  await admitSharedQualification();
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
}

const trustedRoot = resolve(process.env.MQ_TRUSTED_ROOT);
const profile = readExecutionProfile({
  root: trustedRoot,
  profile: process.env.MQ_PROFILE,
  purpose: "qualification",
});
const trustedCommit = process.env.MQ_TRUSTED_COMMIT_ID;
if (!/^[a-f0-9]{40}$/u.test(trustedCommit ?? ""))
  fail("REVISION_IDENTITY", "The trusted qualification commit is unavailable.");
const git = bindGitExecutable(trustedRoot);
const readApproved = (member) =>
  readGit(
    git,
    trustedRoot,
    ["cat-file", "blob", `${trustedCommit}:${member}`],
    {
      timeoutMs: profile.gitTimeoutMs,
      maxOutputBytes: profile.maxStagedDataBytes,
    },
  );
if (process.argv[2] === "bootstrap") {
  if (digest(readApproved(profile.profilePath)) !== profile.profileSha256)
    fail(
      "PRODUCER_IDENTITY",
      "The execution profile differs from the approved trusted commit.",
    );
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `node=${profile.runtimes.node}\npython=${profile.runtimes.python}\n`,
  );
} else if (process.argv[2] === "run") {
  const candidateRoot = resolve(process.env.MQ_CANDIDATE_ROOT);
  const python = resolve(repositoryPython());
  const interpreter = realpathSync(python);
  if (
    contained(candidateRoot, git) ||
    contained(candidateRoot, interpreter) ||
    contained(trustedRoot, interpreter)
  )
    fail(
      "INVALID_RUNTIME",
      "Qualification requires host executables outside both checkouts.",
    );
  if (
    !/^[a-f0-9]{40}$/u.test(process.env.MQ_WORKFLOW_COMMIT_ID ?? "") ||
    process.env.MQ_WORKFLOW_REPOSITORY !== repository
  )
    fail(
      "WORKFLOW_IDENTITY",
      "Producer workflow identity is unavailable or inconsistent.",
    );
  if (
    profile.trustedProducer.sourceCommitId !== process.env.MQ_WORKFLOW_COMMIT_ID
  )
    fail(
      "PRODUCER_IDENTITY",
      "The approved checker belongs to another producer revision.",
    );
  if (profile.runtimes.node !== process.versions.node)
    fail(
      "RUNTIME_MISMATCH",
      "Installed Node differs from the trusted runtime declaration.",
    );
  const report = await withTrustedQualificationInstall(
    {
      trustedRoot,
      profile,
      readApproved,
      python,
      temporaryRoot: process.env.RUNNER_TEMP,
    },
    async (entry) => {
      const { qualifyGitMarkdown } = await import(pathToFileURL(entry));
      return qualifyGitMarkdown({
        candidateRoot,
        trustedRoot,
        profile: process.env.MQ_PROFILE,
        candidateCommitId: process.env.MQ_CANDIDATE_COMMIT_ID,
        trustedCommitId: trustedCommit,
        gitExecutablePath: git,
        pythonExecutablePath: python,
        outputRoot: join(process.env.RUNNER_TEMP, "shared-markdown-evidence"),
        producer: {
          sourceCommitId: process.env.MQ_WORKFLOW_COMMIT_ID,
          coreArchiveSha256: profile.trustedProducer.coreArchiveSha256,
        },
        workflow: {
          producerCommitId: process.env.MQ_WORKFLOW_COMMIT_ID,
          producerRef: process.env.MQ_WORKFLOW_REF,
          producerRepository: process.env.MQ_WORKFLOW_REPOSITORY,
          callerRef: process.env.GITHUB_WORKFLOW_REF,
          runId: process.env.GITHUB_RUN_ID,
          attempt: process.env.GITHUB_RUN_ATTEMPT,
          job: process.env.GITHUB_JOB,
          checkRunId: process.env.MQ_CHECK_RUN_ID,
        },
      });
    },
  );
  process.stdout.write(
    JSON.stringify({ passed: report.passed, failure: report.failure }) + "\n",
  );
  process.exitCode = report.passed ? 0 : 1;
} else
  fail(
    "INVALID_OPERATION",
    "Shared driver operation must be bootstrap or run.",
  );
