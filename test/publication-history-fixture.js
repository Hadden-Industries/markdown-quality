// SPDX-License-Identifier: AGPL-3.0-only
import { stagingSteps } from "../scripts/publication-origins.js";
import { coreOnlyStagingSteps } from "../scripts/publication-steps.js";

const jobInventory = (...jobs) => ({ total_count: jobs.length, jobs });

export function stagedUpload(job, artifact, conclusion = "success") {
  const step = {
    name: "Run actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    status: "completed",
    conclusion,
    started_at: job.completed_at,
    completed_at: job.completed_at,
  };
  return {
    step,
    log: Buffer.from(
      [
        `##[group]${step.name}`,
        `SHA256 digest of uploaded artifact is ${artifact.digest.slice(7)}`,
        `Artifact ${artifact.name} successfully finalized. Artifact ID ${artifact.id}`,
        "Post job cleanup.",
      ]
        .map((line) => `${job.completed_at} ${line}\n`)
        .join(""),
    ),
  };
}

export function publicationHistoryFixture(attempt = 2) {
  const run = {
    id: 11,
    run_attempt: attempt,
    repository: { id: 3, full_name: "Hadden-Industries/markdown-quality" },
    head_repository: { id: 3, full_name: "Hadden-Industries/markdown-quality" },
    path: ".github/workflows/publish.yml",
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: "b".repeat(40),
    status: "in_progress",
    conclusion: null,
  };
  const job = (n, conclusion = "success", name = "stage") => ({
    id: n * 100,
    name,
    run_id: run.id,
    run_attempt: n,
    head_sha: run.head_sha,
    runner_id: n * 1000,
    started_at: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(),
    completed_at: new Date(Date.UTC(2026, 10, 1, 0, n, 30)).toISOString(),
    status: "completed",
    conclusion,
    steps: stagingSteps.map((step) => ({
      name: step,
      status: "completed",
      conclusion,
    })),
  });
  const attempts = Array.from({ length: attempt }, (_, index) => ({
    run: {
      ...run,
      run_attempt: index + 1,
      status: index + 1 === attempt ? run.status : "completed",
    },
    jobs: { total_count: 0, jobs: [] },
  }));
  const set = (n, jobs) => {
    attempts[n - 1].jobs = { total_count: jobs.length, jobs };
  };
  set(attempt, [
    {
      ...job(attempt),
      status: "in_progress",
      conclusion: null,
      completed_at: null,
      steps: [],
    },
  ]);
  return { run, attempts, job, set };
}

export function retainedCoreHistoryFixture(
  origins,
  originsSha256,
  priorOriginsSha256,
) {
  const current = publicationHistoryFixture(Number(origins.attempt));
  const currentRun = {
    ...current.run,
    id: Number(origins.run),
    head_sha: origins.controlSource,
  };
  const stage = {
    ...current.job(currentRun.run_attempt),
    run_id: currentRun.id,
    head_sha: currentRun.head_sha,
    steps: coreOnlyStagingSteps.map((name) => ({
      name,
      status: "completed",
      conclusion: "skipped",
    })),
  };
  const admit = { ...stage, id: stage.id + 1, name: "admit", steps: [] };
  const currentAttempts = (run, jobs) =>
    current.attempts.map(({ run: observed }, index) => {
      const last = index + 1 === run.run_attempt;
      return {
        run: {
          ...run,
          run_attempt: observed.run_attempt,
          status: last ? run.status : "completed",
        },
        jobs: last ? jobs : { total_count: 0, jobs: [] },
      };
    });
  const completed = {
    ...currentRun,
    status: "completed",
    conclusion: "success",
  };
  const completedJobs = jobInventory(admit, stage);
  const stagingProvider = {
    run: completed,
    jobs: completedJobs,
    attempts: currentAttempts(completed, completedJobs),
  };
  const effectAttempt = Number(origins.recovery.attempt);
  const prior = publicationHistoryFixture(effectAttempt + 1);
  const priorRun = {
    ...prior.run,
    id: Number(origins.recovery.run),
    head_sha: origins.records[0].source,
    status: "completed",
    conclusion: "success",
  };
  const effect = {
    ...prior.job(effectAttempt, "failure"),
    run_id: priorRun.id,
    head_sha: priorRun.head_sha,
    steps: coreOnlyStagingSteps.map((name) => ({
      name,
      status: "completed",
      conclusion: "failure",
    })),
  };
  const priorJobs = { total_count: 1, jobs: [effect] };
  const inProgressJobs = jobInventory({
    ...admit,
    status: "in_progress",
    conclusion: null,
    completed_at: null,
  });
  return {
    stagingProvider,
    publicationHistory: {
      schemaVersion: 1,
      run: origins.run,
      attempt: origins.attempt,
      manifestSha256: origins.manifestSha,
      originsSha256,
      history: [
        {
          run: currentRun,
          jobs: inProgressJobs,
          attempts: currentAttempts(currentRun, inProgressJobs),
          manifestSha256: null,
          originsSha256: null,
        },
        {
          run: priorRun,
          jobs: priorJobs,
          attempts: prior.attempts.map(({ run }) => ({
            run: { ...priorRun, run_attempt: run.run_attempt },
            jobs:
              run.run_attempt === effectAttempt
                ? priorJobs
                : { total_count: 0, jobs: [] },
          })),
          manifestSha256: origins.manifestSha,
          originsSha256: priorOriginsSha256,
        },
      ],
    },
  };
}

export function retainedStageRerunFixture({ stagingProvider }) {
  const { run, jobs } = stagingProvider;
  const [admit, firstStage] = jobs.jobs;
  const next = publicationHistoryFixture(2).job(2);
  const stage = {
    ...next,
    run_id: run.id,
    head_sha: run.head_sha,
    steps: firstStage.steps,
  };
  const first = {
    run: { ...run, conclusion: "failure" },
    jobs: jobInventory(admit, { ...firstStage, conclusion: "failure" }),
  };
  const secondRun = { ...run, run_attempt: 2 };
  const secondAdmit = { ...admit, id: admit.id + 100, run_attempt: 2 };
  return {
    running: {
      run: { ...secondRun, status: "in_progress", conclusion: null },
      attempts: [
        first,
        {
          run: { ...secondRun, status: "in_progress", conclusion: null },
          jobs: jobInventory(secondAdmit, {
            ...stage,
            status: "in_progress",
            conclusion: null,
            completed_at: null,
            steps: [],
          }),
        },
      ],
    },
    completed: {
      run: secondRun,
      attempts: [
        first,
        { run: secondRun, jobs: jobInventory(secondAdmit, stage) },
      ],
    },
  };
}
