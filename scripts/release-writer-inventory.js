// SPDX-License-Identifier: AGPL-3.0-only
/** Independent writer expectations from protected main and immutable owner-signed intent tags. */
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import { native } from "./commands.js";
import { verifyOwnerTagSignature } from "./release-signature.js";
import { releaseContract, releaseVersion } from "./release-coordinates.js";
import { attemptedPublicationJobs } from "./publication-attempts.js";

export const writerWorkflowIds = Object.freeze({
  publish: 375858484,
  "github-release": 387091669,
  "promote-release": 387091671,
});
export const writerJobs = {
  publish: ["stage"],
  "github-release": ["archive", "Read-only archive completion"],
  "promote-release": [
    "admit",
    "npm",
    "github",
    "Read-only release completion",
    "reconcile",
  ],
};
const intentPrefix = "refs/tags/release-history-intent-";
const positive = (n) => Number.isSafeInteger(n) && n > 0;

function workflowIdentity(run) {
  const name = /^\.github\/workflows\/([a-z-]+)\.yml$/u.exec(run.path)?.[1];
  assert.ok(Object.hasOwn(writerWorkflowIds, name), "Unknown release workflow");
  assert.equal(run.workflow_id, writerWorkflowIds[name]);
  assert.equal(run.repository.full_name, repository);
  assert.ok(positive(run.repository.id));
  assert.ok([run.id, run.run_number, run.run_attempt].every(positive));
  assert.match(run.head_sha, /^[0-9a-f]{40}$/u);
  return name;
}

export function outsideWriterRef(run) {
  workflowIdentity(run);
  assert.ok(typeof run.head_branch === "string" && run.head_branch.length);
  assert.ok(typeof run.head_repository?.full_name === "string");
  return (
    run.head_branch !== "main" || run.head_repository.full_name !== repository
  );
}

export function writerWorkflow(run) {
  const name = workflowIdentity(run);
  assert.equal(run.head_repository.full_name, repository);
  assert.equal(run.head_repository.id, run.repository.id);
  assert.equal(
    run.head_branch,
    "main",
    "Release evidence requires protected main",
  );
  assert.equal(run.event, "workflow_dispatch");
  return name;
}

export function sameWriterRun(left, right) {
  for (const key of [
    "id",
    "workflow_id",
    "run_number",
    "head_sha",
    "event",
    "path",
    "head_branch",
  ])
    assert.equal(
      left[key],
      right[key],
      "Original workflow run identity changed",
    );
  assert.equal(left.repository.id, right.repository.id);
  assert.equal(left.head_repository.id, right.head_repository.id);
}

/** Retain each native attempt of a consumed reservation and require consistent overlap. */
export function mergeNonWriterRuns(...inventories) {
  const runs = new Map(),
    attempts = new Map();
  for (const inventory of inventories)
    for (const run of inventory) {
      assert.ok(outsideWriterRef(run), "Expected a non-writer run");
      const knownRun = runs.get(run.id);
      if (knownRun) sameWriterRun(run, knownRun);
      else runs.set(run.id, run);
      const key = `${run.id}/${run.run_attempt}`;
      const prior = attempts.get(key);
      if (prior) {
        assert.equal(
          run.status,
          prior.status,
          "Conflicting non-writer run status",
        );
        assert.equal(
          run.conclusion,
          prior.conclusion,
          "Conflicting non-writer run outcomes",
        );
      } else attempts.set(key, run);
    }
  return [...attempts.values()];
}

export function readWriterIntents(
  gh,
  version,
  verify = verifyOwnerTagSignature,
  { workflows = Object.keys(writerJobs), number } = {},
) {
  assert.equal(releaseContract(version).kind, "core-only");
  const prefix = intentPrefix + version + "_";
  const query =
    number === undefined ? prefix : prefix + workflows[0] + "-" + number + "-";
  const pages = JSON.parse(
    gh([
      "api",
      `repos/${repository}/git/matching-refs/${query.slice(5)}?per_page=100`,
      "--paginate",
      "--slurp",
    ]),
  );
  assert.ok(
    Array.isArray(pages) && pages.length > 0 && pages.every(Array.isArray),
    "Missing protected intent ref inventory",
  );
  const intents = [];
  for (const reference of pages.flat()) {
    assert.ok(
      reference.ref.startsWith(query),
      "Unexpected release intent scope",
    );
    const fields = /^([a-z-]+)-([1-9]\d*)-([1-9]\d*)-([0-9a-f]{64})$/u.exec(
      reference.ref.slice(prefix.length),
    );
    assert.ok(fields, "Malformed protected release intent");
    const [, workflow, number, attempt, decision] = fields;
    assert.ok(Object.hasOwn(writerWorkflowIds, workflow));
    assert.ok([Number(number), Number(attempt)].every(positive));
    if (!workflows.includes(workflow)) continue;
    assert.equal(reference.object.type, "tag");
    assert.match(reference.object.sha, /^[0-9a-f]{40}$/u);
    const tag = JSON.parse(
      gh(["api", `repos/${repository}/git/tags/${reference.object.sha}`]),
    );
    assert.equal(tag.sha, reference.object.sha);
    assert.equal(tag.tag, reference.ref.slice("refs/tags/".length));
    assert.equal(tag.object.type, "commit");
    assert.match(tag.object.sha, /^[0-9a-f]{40}$/u);
    verify(tag);
    const notes = [
      ...(tag.verification?.payload ?? "").matchAll(
        /^Consumed release run: (.*)$/gmu,
      ),
    ];
    assert.ok(notes.length <= 1, "Ambiguous consumed release run");
    const consumedRun = notes[0]?.[1].trim();
    if (notes.length) assert.match(consumedRun, /^[1-9]\d{0,15}$/u);
    intents.push({
      workflow,
      number: Number(number),
      attempt: Number(attempt),
      decision,
      controller: tag.object.sha,
      ...(consumedRun && { consumedRun }),
    });
  }
  return intents;
}

export function protectedControllerHistory(sha, command = native) {
  assert.match(sha, /^[0-9a-f]{40}$/u);
  return new Set(
    command("git", ["--no-replace-objects", "rev-list", "--first-parent", sha])
      .trim()
      .split(/\s+/u),
  );
}

export function controllerVersion(commit, command = native) {
  assert.match(commit, /^[0-9a-f]{40}$/u);
  const metadata = JSON.parse(
    command("git", ["--no-replace-objects", "show", `${commit}:package.json`], {
      maxBuffer: 1_048_576,
    }),
  );
  return releaseVersion(metadata.version);
}

/** Discover live conflicts and current reservations without paging through retired runs. */
export function readScopedWriterRuns(
  env,
  {
    gh,
    retainedRuns = [],
    retainedAttempts = () => [],
    retainedNonWriterRuns = () => [],
    currentRetainedOnly = false,
    approvedControllers,
    command = native,
    intents,
    verifyIntent,
    admitSubject,
    workflows = Object.keys(writerJobs),
  },
) {
  const version = controllerVersion(env.GITHUB_SHA, command);
  assert.equal(releaseContract(version).kind, "core-only");
  admitSubject?.(version);
  const protectedControllers =
    approvedControllers ?? protectedControllerHistory(env.GITHUB_SHA, command);
  const selectedIntents =
    intents ?? readWriterIntents(gh, version, verifyIntent, { workflows });
  const controllers = new Set([
    env.GITHUB_SHA,
    ...selectedIntents.map(({ controller }) => controller),
  ]);
  for (const sha of controllers) {
    assert.ok(
      protectedControllers.has(sha),
      "Release intent is outside protected main",
    );
    if (sha !== env.GITHUB_SHA)
      assert.equal(
        controllerVersion(sha, command),
        version,
        "Release intent is for another controller version",
      );
  }
  const runs = new Map(workflows.map((name) => [name, new Map()]));
  const explicit = new Set(retainedRuns.filter(Boolean).map(String));
  const read = (suffix, options = []) =>
    JSON.parse(
      gh(["api", `repos/${repository}/actions/runs${suffix}`, ...options]),
    );
  const add = (value) => {
    const name = /^\.github\/workflows\/([a-z-]+)\.yml$/u.exec(value.path)?.[1];
    if (!runs.has(name)) return;
    workflowIdentity(value);
    const entries = runs.get(name);
    const previous = entries.get(value.id);
    if (previous) {
      sameWriterRun(previous, value);
      for (const field of ["status", "conclusion", "run_attempt"])
        assert.equal(
          previous[field],
          value[field],
          "Release run changed during observation",
        );
    } else entries.set(value.id, value);
  };
  const discover = (filter, match) => {
    const pages = read(`?per_page=100&${filter}`, ["--paginate", "--slurp"]);
    const rows = pages.flatMap((page) => page.workflow_runs);
    // Filtered Actions searches are capped by the provider at 1,000 matches.
    assert.ok(
      pages.length &&
        rows.length < 1000 &&
        pages.every((page) => page.total_count === rows.length) &&
        new Set(rows.map(({ id }) => id)).size === rows.length &&
        rows.every(match),
      "Incomplete or changed scoped workflow inventory",
    );
    for (const run of rows) add(run);
  };
  for (const sha of controllers)
    discover(`head_sha=${sha}`, (run) => run.head_sha === sha);
  for (const status of [
    "queued",
    "in_progress",
    "requested",
    "waiting",
    "pending",
  ])
    discover(
      `branch=main&status=${status}`,
      (run) => run.head_branch === "main" && run.status === status,
    );
  for (const intent of selectedIntents.filter(
    ({ consumedRun }) => consumedRun,
  )) {
    let run;
    try {
      run = read("/" + intent.consumedRun);
    } catch (error) {
      if (error.httpStatus !== 404) throw error;
      const matching = retainedNonWriterRuns().filter(
        ({ id }) => String(id) === intent.consumedRun,
      );
      assert.ok(
        matching.length,
        "Missing exact retained consumed reservation run",
      );
      [run] = mergeNonWriterRuns(matching).sort(
        (a, b) => b.run_attempt - a.run_attempt,
      );
    }
    assert.equal(String(run.id), intent.consumedRun);
    assert.equal(workflowIdentity(run), intent.workflow);
    assert.ok(
      run.status === "completed" &&
        outsideWriterRef(run) &&
        run.run_number < intent.number &&
        selectedIntents.some(
          (prior) =>
            prior.workflow === intent.workflow &&
            prior.number === run.run_number &&
            prior.attempt <= run.run_attempt,
        ),
      "Consumed reservation must be an earlier completed non-writer for this workflow",
    );
    add(run);
  }
  const admittedIntents = [...selectedIntents];
  for (const id of explicit) {
    assert.match(id, /^[1-9]\d{0,15}$/u);
    let original = [...runs.values()]
      .map((entries) => entries.get(Number(id)))
      .find(Boolean);
    if (!original) {
      try {
        original = read(`/${id}`);
      } catch (error) {
        if (error.httpStatus !== 404) throw error;
        original = retainedAttempts()
          .filter(({ run }) => String(run.id) === id)
          .map(({ run }) => run)
          .sort((a, b) => b.run_attempt - a.run_attempt)[0];
        assert.ok(
          original,
          "Missing current retained writer and signed attempt inventory",
        );
      }
      assert.equal(String(original.id), id);
      add(original);
    }
    const workflow = writerWorkflow(original);
    assert.ok(runs.has(workflow), "Unexpected retained writer workflow");
    assert.ok(
      protectedControllers.has(original.head_sha),
      "Retained writer is outside protected main",
    );
    if (controllers.has(original.head_sha)) continue;
    const originalVersion = controllerVersion(original.head_sha, command);
    assert.ok(
      !currentRetainedOnly || version === originalVersion,
      "Hosted export requires the current writer version",
    );
    assert.equal(releaseContract(originalVersion).kind, "core-only");
    const declarations =
      intents ??
      readWriterIntents(gh, originalVersion, verifyIntent, {
        workflows: [workflow],
        number: original.run_number,
      });
    const admitted = declarations.filter(
      (entry) =>
        entry.workflow === workflow &&
        entry.number === original.run_number &&
        entry.controller === original.head_sha,
    );
    assert.ok(
      admitted.length,
      "Missing protected reservation for retained writer",
    );
    admittedIntents.push(...admitted);
  }
  return {
    runs: new Map(
      [...runs].map(([name, entries]) => [name, [...entries.values()]]),
    ),
    intents: admittedIntents,
    approvedControllers: protectedControllers,
    version,
    retains: (run) =>
      controllers.has(run.head_sha) || explicit.has(String(run.id)),
  };
}

/** Account for every reserved attempt, even if its run is absent from all live workflow pages. */
export function verifyWriterInventory(
  workflow,
  runs,
  checkpoints,
  intents,
  env,
  requireIntent,
) {
  const visible = new Map();
  for (const run of runs) {
    assert.ok(
      positive(run.run_number) && !visible.has(run.run_number),
      "Ambiguous workflow run number",
    );
    visible.set(run.run_number, run);
  }
  const observations = checkpoints.flatMap(
    (checkpoint) => checkpoint.writerAttempts ?? [],
  );
  const reservations = intents.filter((entry) => entry.workflow === workflow);
  const current = runs.find((run) => String(run.id) === env.GITHUB_RUN_ID);
  for (const entry of reservations) {
    const run = visible.get(entry.number);
    if (run) {
      assert.ok(
        run.run_attempt >= entry.attempt,
        "Reserved release attempt has not run",
      );
      assert.equal(run.workflow_id, writerWorkflowIds[workflow]);
      // A dispatch on another ref can consume a reserved number. Its actual
      // producer is still checked by the collector and it cannot use this intent.
      continue;
    }
    if (
      checkpoints.some((checkpoint) =>
        (checkpoint.nonWriterRuns ?? []).some(
          (run) =>
            outsideWriterRef(run) &&
            run.path === `.github/workflows/${workflow}.yml` &&
            run.run_number === entry.number,
        ),
      )
    )
      continue;
    const proof = observations.filter(
      ({ run }) =>
        run.path === `.github/workflows/${workflow}.yml` &&
        run.run_number === entry.number &&
        run.run_attempt === entry.attempt,
    );
    assert.ok(
      proof.length,
      "Expected release run is missing; supply its complete signed attempt inventory",
    );
    for (const { run: original } of proof) {
      writerWorkflow(original);
      assert.equal(original.head_sha, entry.controller);
      sameWriterRun(original, proof[0].run);
    }
    if (
      workflow === "publish" &&
      env.GITHUB_WORKFLOW_REF ===
        `${repository}/.github/workflows/publish.yml@refs/heads/main`
    )
      assert.ok(
        proof.every(
          ({ inventory }) => attemptedPublicationJobs(inventory).length === 0,
        ),
        "An unavailable reserved stage may have written; name its exact original recovery run",
      );
  }
  if (
    requireIntent &&
    env.GITHUB_WORKFLOW_REF ===
      `${repository}/.github/workflows/${workflow}.yml@refs/heads/main`
  ) {
    assert.ok(
      current &&
        current.head_sha === env.GITHUB_SHA &&
        current.run_attempt === Number(env.GITHUB_RUN_ATTEMPT) &&
        current.run_number === Number(env.GITHUB_RUN_NUMBER),
      "Missing current protected writer attempt",
    );
    writerWorkflow(current);
    assert.ok(
      reservations.some(
        (intent) =>
          intent.number === current.run_number &&
          intent.attempt === current.run_attempt &&
          intent.controller === current.head_sha &&
          intent.decision === env.OPERATION_SHA,
      ),
      "Writer requires an owner-signed intent for this controller, decision and attempt",
    );
  }
}
