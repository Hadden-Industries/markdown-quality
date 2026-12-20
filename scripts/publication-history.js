// SPDX-License-Identifier: AGPL-3.0-only
/** Read native provider history before granting any new staging effect. */
import { repository } from "./release-identity.js";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { native } from "./commands.js";
import { hash } from "./release-bytes.js";
import { inventoryIdentity } from "./github-job-execution.js";
import { releaseVersion } from "./release-coordinates.js";
import { validatePublicationOrigins } from "./publication-origins.js";
import {
  collectRetainedRunIds,
  publicationSummary,
  admissionMap,
  matchCompletedAttempt,
  matchCompletedPrefix,
  historySchema,
  uniqueSnapshot,
  verifyHistoryRefresh,
  verifyActiveAdmission,
  verifyRetainedHistoryChain,
} from "./publication-history-verifier.js";
import { stagingStepNames } from "./publication-steps.js";
import {
  publicationContext,
  validatePublicationContext,
} from "./publication-context.js";
import { preparePublicationEnvironment } from "./prepare-publication-environment.js";
import {
  attemptedPublicationJobs,
  authenticatePublicationAttempts,
  readPublicationAttempts,
  verifyPrewriteAttempt,
  verifyFirstStagingAttempt,
} from "./publication-attempts.js";
import {
  acquirePublicationArtifact,
  uploadReceipt,
} from "./publication-artifact.js";
import {
  mergeWriterAttempts,
  verifyStageArtifact,
  requestJournals,
  readSignedHistoryRefs,
} from "./release-history.js";
import {
  readScopedWriterRuns,
  verifyWriterInventory,
  sameWriterRun,
} from "./release-writer-inventory.js";

export { attemptedPublicationJobs } from "./publication-attempts.js";

export function verifyAcquiredInventory(entry, recovery, acquired) {
  const selected = entry.attempts.find(
    ({ run }) => String(run.run_attempt) === recovery.attempt,
  );
  assert.ok(selected, "Missing selected predecessor jobs");
  assert.deepEqual(
    inventoryIdentity(selected.jobs),
    inventoryIdentity(acquired),
    "Selected predecessor execution changed after acquisition",
  );
}

export { publicationSummary };

export function publicationSnapshot(map, history, originsBytes) {
  assert.deepEqual(JSON.parse(originsBytes), map);
  return {
    schemaVersion: historySchema(map.version),
    run: map.run,
    attempt: map.attempt,
    manifestSha256: map.manifestSha,
    originsSha256: hash(originsBytes),
    history: history.map(publicationSummary),
  };
}

export function verifyPublicationHistory(
  release,
  map,
  history,
  phase = "admit",
  snapshot,
) {
  assert.match(String(map.attempt), /^[1-9]\d{0,15}$/u);
  uniqueSnapshot({ history });
  const current = history.filter(
    ({ run }) => String(run.id) === String(map.run),
  );
  assert.equal(
    current.length,
    1,
    "Missing current publication attempt history",
  );
  const observed = verifyFirstStagingAttempt(current[0], {
    publicationRun: map.run,
    publicationAttempt: map.attempt,
    head: map.controlSource,
    job: phase,
  });
  if (
    map.schemaVersion === 2 &&
    map.records.length === 1 &&
    (map.records[0].state === "retained" ||
      historySchema(release.version) === 2)
  ) {
    if (phase === "admit") verifyActiveAdmission(current[0], observed);
    const [origin] = map.records;
    const summaries = history.map(publicationSummary);
    const verifyGraph = (rows) =>
      verifyRetainedHistoryChain({
        continuing: map,
        history: rows,
        currentRun: map.run,
        origin,
        recovery: map.recovery,
        version: release.version,
        manifestSha256: map.manifestSha,
      });
    if (phase === "stage") {
      verifyGraph(snapshot.history);
      verifyHistoryRefresh(snapshot, summaries, map);
      const admission = snapshot.history.find(
        (row) => String(row.run.id) === map.run,
      );
      assert.ok(admission, "Missing admission snapshot");
      const original = verifyFirstStagingAttempt(admission, {
        publicationRun: map.run,
        publicationAttempt: snapshot.attempt,
        head: map.controlSource,
      });
      const admit = observed.jobs.jobs.find((job) => job.name === "admit");
      assert.equal(admit?.status, "completed");
      assert.equal(admit.conclusion, "success");
      assert.equal(String(admit.run_attempt), snapshot.attempt);
      verifyActiveAdmission(admission, original, admit, observed.attempts);
    }
    verifyGraph(summaries);
    if (origin.state === "retained") {
      const writer = history.find(
        (entry) => String(entry.run.id) === String(origin.run),
      );
      const original = JSON.parse(writer.originsBytes);
      assert.equal(original?.schemaVersion, 2);
      validatePublicationOrigins(
        original,
        {
          version: release.version,
          artifactSource: release.source.head,
          manifestSha: map.manifestSha,
          candidateRun: map.candidateRun,
          controlSource: origin.source,
          run: origin.run,
          attempt: origin.attempt,
          recovery: original.recovery,
          decision: { ...map.decision, reviewSha256: origin.reviewSha256 },
        },
        release.archives,
      );
      assert.deepEqual(original.records[0], { ...origin, state: "planned" });
    }
  }
  for (const entry of history) {
    const { run, jobs, manifestBytes, originsBytes } = entry;
    if (String(run.id) === String(map.run)) continue;
    assert.ok(
      ["completed", "queued"].includes(run.status),
      "Another publication may still execute effects",
    );
    const effects = attemptedPublicationJobs(jobs);
    if (!effects.length) continue;
    assert.equal(run.repository.full_name, repository);
    assert.equal(run.path, ".github/workflows/publish.yml");
    assert.ok(
      ["workflow_dispatch", "push"].includes(run.event),
      "Unexpected historical publisher event",
    );
    assert.equal(run.head_branch, "main");
    assert.equal(
      run.status,
      "completed",
      "Prior publication must be quiescent",
    );
    assert.ok(
      manifestBytes,
      "Missing prior manifest; restore evidence before staging",
    );
    const previous = JSON.parse(manifestBytes);
    if (releaseVersion(previous.version) !== release.version) continue;
    const priorMap = originsBytes ? JSON.parse(originsBytes) : null;
    if (priorMap) {
      assert.equal(priorMap.manifestSha, hash(manifestBytes));
      assert.equal(priorMap.version, previous.version);
      assert.equal(String(priorMap.run), String(run.id));
    }
    for (const job of effects) {
      assert.equal(job.name, "stage");
      assert.equal(run.event, "workflow_dispatch");
      assert.equal(String(job.run_id), String(run.id));
      assert.equal(job.head_sha, run.head_sha);
      assert.equal(job.status, "completed");
      if (priorMap) {
        assert.equal(
          String(priorMap.attempt),
          String(job.run_attempt),
          "Ambiguous prior rerun requires preserved original evidence",
        );
        assert.equal(priorMap.controlSource, job.head_sha);
      }
      const names = stagingStepNames(job, release.version);
      for (let index = 0; index < release.archives.length; index++) {
        const steps = job.steps.filter((step) => step.name === names[index]);
        assert.equal(steps.length, 1, "Incomplete prior publication steps");
        const record = priorMap?.records[index];
        if (steps[0].conclusion === "skipped" && record?.state !== "retained")
          continue;
        const archive = release.archives[index];
        const previousArchive = previous.archives.find(
          (item) => item.package === archive.package,
        );
        assert.ok(previousArchive);
        for (const key of ["sha256", "integrity"])
          assert.equal(
            previousArchive[key],
            archive[key],
            "Previously attempted version cannot change bytes",
          );
        const original = record ?? {
          package: archive.package,
          source: run.head_sha,
          run: String(run.id),
          attempt: String(job.run_attempt),
        };
        assert.equal(original.package, archive.package);
        const current = map.records[index];
        assert.equal(
          current.state,
          "retained",
          "Prior stage attempt must be retained; omitting recovery cannot authorize replay",
        );
        for (const key of ["package", "source", "run", "attempt"])
          assert.equal(
            String(current[key]),
            String(original[key]),
            "Recovery omitted or replaced a prior stage origin",
          );
      }
    }
  }
}

// Resolve the exact no-write uploads before selecting runs across controller
// versions. The writer itself is always acquired from its actual staging job.
export function retainedUploads(map, carried, previous) {
  if (carried) uniqueSnapshot(carried);
  const uploads = new Map();
  const origin = map.records[0];
  let link = map.recovery;
  while (link && (origin.state === "planned" || link.run !== origin.run)) {
    assert.ok(
      link.run !== map.run && !uploads.has(link.run),
      "Cyclic recovery chain",
    );
    const prior = uploads.size === 0 ? previous : undefined;
    const row = prior
      ? undefined
      : carried?.history.find((entry) => String(entry.run.id) === link.run);
    assert.ok(
      prior || row?.originsBase64,
      "Unavailable authenticated predecessor map",
    );
    const bytes = prior ?? Buffer.from(row.originsBase64, "base64");
    assert.equal(hash(bytes), link.originsSha256);
    const uploaded = JSON.parse(bytes);
    assert.equal(uploaded.run, link.run);
    assert.equal(uploaded.attempt, link.attempt);
    assert.equal(uploaded.manifestSha, map.manifestSha);
    if (origin.state === "planned")
      assert.equal(uploaded.records[0].state, "planned");
    else {
      assert.deepEqual(uploaded.records, [origin]);
      assert.ok(uploaded.recovery, "Missing predecessor recovery link");
    }
    uploads.set(link.run, { bytes, uploaded, row });
    link = uploaded.recovery;
  }
  return uploads;
}

export function collectionInputs(map, snapshot, directory = process.cwd()) {
  const retainedRuns = collectRetainedRunIds(
    map,
    map.recovery?.run ?? process.env.RECOVERY_RUN,
  );
  const json = (name) => JSON.parse(readFileSync(join(directory, name)));
  const options = { directory, recovery: map.recovery, snapshot };
  if (map.recovery && historySchema(map.version) === 2) {
    const receipt = json("provider/previous-upload.json");
    options.acquisition = {
      receipt,
      run: json("provider/previous-run.json"),
      jobs: json("provider/previous-jobs.json"),
    };
    // The full acquisition observation exists only in admission's workspace.
    if (
      !snapshot &&
      receipt.name === "publication-admission-" + map.recovery.attempt
    ) {
      const proof = json("previous-publication/prewrite-provider.json");
      verifyPrewriteAttempt(proof, { ...map.recovery, source: receipt.source });
      options.acquisition.proof = proof;
    }
  }
  for (const row of snapshot?.history ?? []) {
    const id = String(row.run.id);
    if (id !== map.run && !retainedRuns.includes(id)) retainedRuns.push(id);
  }
  const recovery = map.recovery;
  const [origin] = map.records;
  if (
    !recovery ||
    (origin.state !== "retained" && historySchema(map.version) !== 2) ||
    recovery.run === origin.run
  )
    return { retainedRuns, ...options };
  verifyNoWriteMembers(join(directory, "previous-publication"));
  const previous = readFileSync(
    join(
      directory,
      "previous-publication/frozen-release/publication-origins.json",
    ),
  );
  const file = join(
    directory,
    "previous-publication/provider/publication-history.json",
  );
  const carried =
    snapshot ?? (existsSync(file) ? JSON.parse(readFileSync(file)) : undefined);
  const uploads = retainedUploads(map, carried, previous);
  const prior = JSON.parse(previous);
  if (
    !snapshot &&
    historySchema(map.version) === 2 &&
    (prior.recovery || carried)
  ) {
    assert.ok(carried, "Unavailable carried acquisition history");
    if (prior.recovery) {
      const priorReceipt = JSON.parse(
        readFileSync(
          join(directory, "previous-publication/provider/previous-upload.json"),
        ),
      );
      const parent = carried?.history.find(
        (item) => String(item.run.id) === prior.recovery.run,
      );
      assert.ok(parent, "Unavailable carried acquisition history");
      matchCompletedAttempt(
        {
          run: json("previous-publication/provider/previous-run.json"),
          jobs: json("previous-publication/provider/previous-jobs.json"),
        },
        parent.attempts[Number(prior.recovery.attempt) - 1],
      );
      assert.deepEqual(
        parent.uploadReceipt,
        priorReceipt,
        "Carried receipt conflicts with original acquisition",
      );
    }
    assert.ok(
      Number(carried.attempt) <= Number(prior.attempt),
      "Admission postdates the selected upload",
    );
    const admitted = admissionMap(prior, carried.attempt);
    assert.equal(
      hash(Buffer.from(JSON.stringify(admitted, null, 2) + "\n")),
      carried.originsSha256,
      "Carried admission map changed",
    );
    verifyRetainedHistoryChain({
      history: carried.history,
      continuing: admitted,
      currentRun: prior.run,
      origin: admitted.records[0],
      recovery: prior.recovery,
      version: prior.version,
      manifestSha256: prior.manifestSha,
    });
    options.predecessor = { map: admitted, snapshot: carried };
    for (const row of carried.history) retainedRuns.push(String(row.run.id));
  }
  return {
    ...options,
    retainedRuns: [...new Set([...retainedRuns, ...uploads.keys()])],
    uploads,
  };
}

/** Preserve exact same-subject stage attempts before any first or continued request. */
export async function readPublicationHistory(
  currentRun,
  gh = (args) => native("gh", args),
  download,
  {
    directory = process.cwd(),
    acquisition,
    snapshot,
    predecessor,
    env = process.env,
    retainedRuns = [],
    recovery,
    uploads,
    approvedControllers,
    command,
    checkpoints,
    intents,
    verifyIntent,
  } = {},
) {
  let signed = checkpoints;
  const originalCheckpoints = () =>
    (signed ??= readSignedHistoryRefs(
      JSON.parse(env.HISTORY_CHECKPOINT || "[]"),
      gh,
    ));
  const retainedAttempts = () =>
    originalCheckpoints().flatMap((record) => record.writerAttempts ?? []);
  const observed = readScopedWriterRuns(
    { ...env, GITHUB_RUN_ID: String(currentRun) },
    {
      gh,
      retainedRuns,
      retainedAttempts,
      retainedNonWriterRuns: () =>
        originalCheckpoints().flatMap((record) => record.nonWriterRuns ?? []),
      approvedControllers,
      command,
      intents,
      verifyIntent,
      workflows: ["publish"],
    },
  );
  const runs = observed.runs.get("publish");
  assert.ok(
    runs.some((run) => String(run.id) === String(currentRun)),
    "Current run absent from publication history",
  );
  const possiblyMissing = observed.intents.some(
    ({ number }) => !runs.some((run) => run.run_number === number),
  );
  verifyWriterInventory(
    "publish",
    runs,
    possiblyMissing ? originalCheckpoints() : [],
    observed.intents,
    env,
    false,
  );
  const scratch = mkdtempSync(join(tmpdir(), "publication-history-"));
  try {
    const history = [];
    for (const listed of runs) {
      if (
        listed.head_branch !== "main" ||
        listed.head_repository.full_name !== repository
      )
        continue;
      const current = String(listed.id) === String(currentRun);
      assert.ok(
        current || listed.status === "completed",
        "Another publication may still execute",
      );
      let observed;
      try {
        observed = readPublicationAttempts(listed.id, undefined, gh);
      } catch (error) {
        if (
          error.httpStatus !== 404 ||
          !retainedRuns.includes(String(listed.id))
        )
          throw error;
        observed = authenticatePublicationAttempts(
          listed,
          mergeWriterAttempts(
            retainedAttempts().filter(({ run }) => run.id === listed.id),
          )
            .map(({ run, inventory }) => ({ run, jobs: inventory }))
            .sort((a, b) => a.run.run_attempt - b.run.run_attempt),
        );
      }
      const { run } = observed;
      sameWriterRun(run, listed);
      assert.equal(
        run.status,
        listed.status,
        "Publication status changed during collection",
      );
      assert.equal(
        run.run_attempt,
        listed.run_attempt,
        "Publication history changed during collection",
      );
      if (current) {
        history.push(observed);
        continue;
      }
      const effects = observed.executions.filter(
        (job) =>
          attemptedPublicationJobs({ total_count: 1, jobs: [job] }).length,
      );
      assert.ok(
        effects.length <= 1,
        "Multiple publication executions require reconciliation",
      );
      const entry = {
        ...observed,
        jobs: { total_count: effects.length, jobs: effects },
      };
      if (recovery && String(run.id) === recovery.run) {
        const acquired =
          acquisition?.jobs ??
          JSON.parse(
            readFileSync(join(directory, "provider", "previous-jobs.json")),
          );
        verifyAcquiredInventory(entry, recovery, acquired);
        if (acquisition) {
          matchCompletedAttempt(
            acquisition,
            entry.attempts[Number(recovery.attempt) - 1],
          );
          if (acquisition.proof) matchCompletedPrefix(acquisition.proof, entry);
        }
      }
      if (effects.length) {
        const attempt = effects[0].run_attempt;
        const original = entry.attempts[attempt - 1];
        const destination = join(scratch, String(run.id));
        const acquired = download
          ? await download({ run, attempt, destination })
          : await acquirePublicationArtifact({
              runId: run.id,
              attempt,
              destination,
              observed: { run: original.run, inventory: original.jobs },
              checkpoints: originalCheckpoints,
            });
        entry.manifestBytes = readFileSync(
          join(destination, "frozen-release/release-manifest.json"),
        );
        entry.originsBytes = readFileSync(
          join(destination, "frozen-release/publication-origins.json"),
        );
        const journals = downloadedJournals(destination);
        entry.journalBytes = journals.core;
        const provider = (name) => {
          const path = join(destination, "provider", name);
          return existsSync(path) ? readFileSync(path) : undefined;
        };
        verifyStageArtifact(
          effects[0],
          entry.manifestBytes,
          entry.originsBytes,
          entry.journalBytes,
          provider("release-review.json"),
          provider("run.json"),
          provider("jobs.json"),
          journals,
        );
        if (
          acquired?.artifact &&
          (JSON.parse(entry.manifestBytes).version.startsWith("5.") ||
            (snapshot ?? predecessor?.snapshot)?.history.some(
              (row) => row.run.id === run.id && row.uploadReceipt,
            ))
        ) {
          entry.uploadReceipt = await uploadReceipt(
            acquired,
            entry.manifestBytes,
            entry.originsBytes,
          );
        }
      } else if (uploads?.has(String(run.id))) {
        const { bytes, uploaded, row } = uploads.get(String(run.id));
        if (historySchema(uploaded.version) === 2)
          entry.uploadReceipt = row ? row.uploadReceipt : acquisition.receipt;
        assert.equal(uploaded.controlSource, run.head_sha);
        if (row) matchCompletedPrefix(row, entry);
        entry.originsBytes = bytes;
        entry.manifestBytes = readFileSync(
          join(
            directory,
            "previous-publication/frozen-release/release-manifest.json",
          ),
        );
        assert.equal(hash(entry.manifestBytes), uploaded.manifestSha);
        const receipt = (
          row ?? snapshot?.history.find((item) => item.run.id === run.id)
        )?.uploadReceipt;
        if (historySchema(uploaded.version) === 1 && receipt !== undefined) {
          const attempt = Number(uploaded.attempt);
          const original = verifyPrewriteAttempt(entry, {
            run: run.id,
            attempt,
            source: run.head_sha,
          });
          const destination = join(scratch, String(run.id));
          const acquired = download
            ? await download({ run, attempt, destination })
            : await acquirePublicationArtifact({
                runId: run.id,
                attempt,
                destination,
                observed: { run: original.run, inventory: original.jobs },
                checkpoints: originalCheckpoints,
                prewrite: entry,
                selectedAdmission:
                  receipt.name === "publication-admission-" + attempt
                    ? receipt
                    : undefined,
              });
          const member = (name) =>
            readFileSync(join(destination, "frozen-release", name));
          verifyNoWriteMembers(destination);
          const manifest = member("release-manifest.json"),
            origins = member("publication-origins.json");
          assert.ok(
            manifest.equals(entry.manifestBytes) && origins.equals(bytes),
            "Reacquired historical upload members changed",
          );
          entry.uploadReceipt = await uploadReceipt(
            acquired,
            manifest,
            origins,
          );
          assert.deepEqual(
            entry.uploadReceipt,
            receipt,
            "Reacquired historical receipt changed",
          );
        }
      } else if (recovery && String(run.id) === recovery.run) {
        // Both admission and staging receive these exact files from the
        // independently selected upload. Bind its own attempt before reduction.
        const folder = join(
          directory,
          "previous-publication",
          "frozen-release",
        );
        entry.manifestBytes = readFileSync(
          join(folder, "release-manifest.json"),
        );
        entry.originsBytes = readFileSync(
          join(folder, "publication-origins.json"),
        );
        const uploaded = JSON.parse(entry.originsBytes);
        assert.equal(uploaded.run, recovery.run);
        assert.equal(uploaded.attempt, recovery.attempt);
        assert.equal(uploaded.controlSource, run.head_sha);
        assert.equal(uploaded.manifestSha, hash(entry.manifestBytes));
        assert.equal(hash(entry.originsBytes), recovery.originsSha256);
      }
      if (acquisition && recovery.run === String(run.id))
        assert.deepEqual(
          entry.uploadReceipt,
          acquisition.receipt,
          "Selected recovery receipt changed",
        );
      history.push(entry);
    }
    if (predecessor) {
      // The old publisher's admission was still running when it took its
      // snapshot. Bind that execution, not the later stage retry.
      const { map, snapshot } = predecessor;
      const self = snapshot.history.find(
        (row) => String(row.run.id) === map.run,
      );
      const completed = history.find((row) => String(row.run.id) === map.run);
      assert.ok(self && completed, "Missing carried admission");
      sameWriterRun(self.run, completed.run);
      const active = verifyFirstStagingAttempt(self, {
        publicationRun: map.run,
        publicationAttempt: map.attempt,
        head: map.controlSource,
      });
      const admit = completed.attempts[Number(map.attempt) - 1]?.jobs.jobs.find(
        (job) => job.name === "admit",
      );
      assert.equal(admit?.status, "completed", "Missing completed admission");
      const { receipt } = acquisition;
      if (receipt.name === "publication-admission-" + receipt.attempt) {
        assert.equal(receipt.attempt, map.attempt, "Stale admission snapshot");
        assert.equal(receipt.job, admit.id);
      } else {
        // Resolve copied jobs only through the selected stage, never a later retry.
        const selected = completed.attempts.slice(0, Number(receipt.attempt));
        const producer = authenticatePublicationAttempts(
          selected.at(-1).run,
          selected,
        ).jobs.jobs.find((job) => job.name === "admit");
        assert.equal(
          producer?.conclusion,
          "success",
          "Missing successful admission",
        );
        assert.equal(
          producer.run_attempt,
          Number(map.attempt),
          "Stage used a different admission",
        );
        assert.equal(producer.id, admit.id);
      }
      verifyActiveAdmission(self, active, admit, completed.attempts);
      verifyHistoryRefresh(
        predecessor.snapshot,
        history.map(publicationSummary),
        predecessor.map,
      );
    }
    return history;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function verifyNoWriteMembers(directory) {
  assert.equal(
    Object.keys(downloadedJournals(directory)).length,
    0,
    "Reacquired no-write upload contains a request journal",
  );
}

function downloadedJournals(directory) {
  return requestJournals((name) => {
    const path = join(directory, name);
    return existsSync(path) ? readFileSync(path) : undefined;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4);
  if (process.argv[2] === "--admit-attempt") {
    const directory = resolve(process.argv[3]);
    const bytes = readFileSync(join(directory, "release-manifest.json"));
    assert.equal(hash(bytes), process.env.MANIFEST_SHA);
    const release = JSON.parse(bytes);
    const originalBytes = readFileSync(
      join(directory, "publication-origins.json"),
    );
    assert.equal(process.env.GITHUB_JOB, "stage");
    const priorMap = JSON.parse(originalBytes);
    const snapshot = JSON.parse(
      readFileSync("provider/publication-history.json"),
    );
    assert.equal(snapshot.originsSha256, hash(originalBytes));
    const context = {
      ...publicationContext(process.env),
      job: process.env.GITHUB_JOB,
    };
    const history = await readPublicationHistory(
      context.publicationRun,
      undefined,
      undefined,
      collectionInputs(priorMap, snapshot),
    );
    const map = admitStagingAttempt({
      release,
      map: priorMap,
      snapshot,
      manifestSha: hash(bytes),
      context,
      history,
    });
    assert.deepEqual(
      readFileSync(join(directory, "publication-origins.json")),
      originalBytes,
    );
    writeFileSync(
      join(directory, "publication-origins.json"),
      JSON.stringify(map, null, 2) + "\n",
    );
    assert.ok(process.env.GITHUB_OUTPUT);
    appendFileSync(process.env.GITHUB_OUTPUT, "admitted=true\n");
  } else {
    const [directory, output] = process.argv
      .slice(2)
      .map((path) => resolve(path));
    const release = JSON.parse(
      readFileSync(join(directory, "release-manifest.json")),
    );
    const map = JSON.parse(
      readFileSync(join(directory, "publication-origins.json")),
    );
    assert.equal(map.run, process.env.GITHUB_RUN_ID);
    assert.equal(map.attempt, process.env.GITHUB_RUN_ATTEMPT);
    const history = await readPublicationHistory(
      map.run,
      undefined,
      undefined,
      collectionInputs(map),
    );
    assert.equal(
      map.manifestSha,
      hash(readFileSync(join(directory, "release-manifest.json"))),
    );
    verifyPublicationHistory(release, map, history);
    writeFileSync(
      output,
      JSON.stringify(
        publicationSnapshot(
          map,
          history,
          readFileSync(join(directory, "publication-origins.json")),
        ),
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
  }
}

/** Rebind only never-attempted requests; retained package origins stay immutable. */
export function admitStagingAttempt({
  release,
  map,
  manifestSha,
  context,
  history,
  snapshot,
}) {
  validatePublicationContext(context);
  const current = history.filter(
    ({ run }) => String(run.id) === String(context.publicationRun),
  );
  assert.equal(
    current.length,
    1,
    "Missing current publication attempt history",
  );
  verifyFirstStagingAttempt(current[0], context);
  assert.ok(Number(map.attempt) <= Number(context.publicationAttempt));
  preparePublicationEnvironment(release, manifestSha, map, {
    ...context,
    publicationAttempt: map.attempt,
  });
  const admitted = structuredClone(map);
  admitted.attempt = String(context.publicationAttempt);
  for (const record of admitted.records)
    if (record.state === "planned") record.attempt = admitted.attempt;
  preparePublicationEnvironment(release, manifestSha, admitted, context);
  // A retained admission can predate another dispatch: refresh cross-run history too.
  verifyPublicationHistory(release, admitted, history, "stage", snapshot);
  return admitted;
}
