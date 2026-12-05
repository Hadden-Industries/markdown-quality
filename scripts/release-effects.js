// SPDX-License-Identifier: AGPL-3.0-only
/** Durable provider-specific effects. Unknown requests require reconciliation, never replay. */
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, releaseBytes } from "./release-bytes.js";
import { releasePackages, repository } from "./release-identity.js";
import { releaseContract, releaseVersion } from "./release-coordinates.js";

/** Build the four native requests used by the archive writer. */
export function archiveRequestArgs(stage, version, path) {
  const operation = {
    create: "create",
    upload: "upload",
    publish: "edit",
    classify: "edit",
  }[stage];
  assert.equal(typeof operation, "string", "Unknown archive request stage");
  const args = ["release", operation, "v" + version];
  const repo = ["--repo", repository];
  if (stage === "create" || stage === "upload") {
    assert.ok(
      typeof path === "string" &&
        !path.startsWith("-") &&
        !/[\u0000\r\n]/u.test(path),
      "Invalid archive request path",
    );
    const filename = path.split(/[\\/]/u).at(-1);
    if (stage === "upload") {
      assert.match(
        filename,
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,240}$/u,
        "Invalid archive asset name",
      );
      return [...args, path, ...repo];
    }
    assert.equal(filename, "notes.md");
    return [
      ...args,
      ...repo,
      "--verify-tag",
      "--draft",
      "--prerelease",
      "--latest=false",
      "--title",
      "Markdown Quality " + version,
      "--notes-file",
      path,
    ];
  }
  if (stage === "publish")
    return [
      ...args,
      ...repo,
      "--draft=false",
      "--prerelease",
      "--latest=false",
    ];
  releaseVersion(version, { stable: true });
  return [...args, ...repo, "--prerelease=false", "--latest"];
}

function verifyArchiveRequest(context, effect) {
  const { operation, target } = effect;
  assert.equal(context.job, "archive");
  assert.equal(effect.provider, "github");
  assert.equal(effect.subject, "v" + context.version);
  assert.ok(
    ["create", "upload", "edit"].includes(operation),
    "Unknown native archive request",
  );
  assert.equal(effect.step, "archive/" + operation);
  assert.ok(Array.isArray(target));
  const stage =
    operation === "edit"
      ? target.includes("--draft=false")
        ? "publish"
        : "classify"
      : operation;
  const path =
    stage === "create"
      ? target.at(-1)
      : stage === "upload"
        ? target[1]
        : undefined;
  assert.deepEqual(
    target,
    archiveRequestArgs(stage, context.version, path).slice(2),
    "Original archive request differs from the native writer command",
  );
  if (stage === "create") {
    assert.equal(effect.prior, null);
    assert.equal(effect.releaseId, null);
  } else {
    assert.equal(effect.prior, "verified-draft");
    assert.ok(Number.isSafeInteger(effect.releaseId) && effect.releaseId > 0);
  }
}

function verifyEffectMembership(context, effect) {
  if (
    context.workflow === ".github/workflows/github-release.yml" &&
    context.version !== undefined &&
    releaseContract(context.version).kind === "core-only"
  ) {
    verifyArchiveRequest(context, effect);
    return;
  }
  if (effect.provider !== "npm") return;
  const { version, retiredVersion } = context;
  if (retiredVersion !== undefined) {
    assert.equal(context.workflow, ".github/workflows/promote-release.yml");
    assert.equal(context.job, "npm");
    assert.equal(releaseContract(version).kind, "core-only");
    assert.equal(releaseContract(retiredVersion).kind, "native");
    assert.equal(effect.operation, "delete-label");
    assert.equal(effect.prior, retiredVersion);
    assert.equal(effect.target, null);
  }
  const packages =
    version === undefined
      ? releasePackages
      : Object.values(releaseContract(retiredVersion ?? version).members);
  assert.ok(
    packages.includes(effect.subject),
    "Effect subject is outside the release family",
  );
}

/** Context is frozen before startup; append and flush intent before entering native provider code. */
export function createEffectJournal(directory, context) {
  assert.equal(context.repository, repository);
  for (const name of ["controller", "source"])
    assert.match(context[name], /^[a-f0-9]{40}$/u);
  for (const name of ["manifestSha256", "decisionSha256"])
    assert.match(context[name], /^[a-f0-9]{64}$/u);
  for (const name of ["run", "attempt"])
    assert.match(String(context[name]), /^[1-9]\d{0,15}$/u);
  assert.ok(context.operationId && context.workflow && context.job);
  mkdirSync(directory);
  const path = join(directory, "effects.jsonl");
  const append = (value) =>
    appendFileSync(path, JSON.stringify(value) + "\n", { flush: true });
  writeFileSync(
    path,
    JSON.stringify({ schemaVersion: 2, state: "startup", context }) + "\n",
    { flag: "wx", flush: true },
  );
  let sequence = 0;
  return {
    path,
    read(provider, subject, request) {
      assert.ok(["npm", "github"].includes(provider));
      const result = request();
      append({
        state: "read",
        provider,
        subject,
        resultSha256: hash(Buffer.from(JSON.stringify(result) ?? "null")),
      });
      return result;
    },
    /**
     * Record intent, then make exactly one request. A failure appends an
     * outcome-unknown record; `diagnose(error)` may add a public-safe native
     * diagnostic, which never changes that outcome by itself.
     */
    write(effect, request, { diagnose } = {}) {
      assert.ok(["npm", "github"].includes(effect.provider));
      verifyEffectMembership(context, effect);
      assert.ok(
        Object.hasOwn(effect, "prior") &&
          Object.hasOwn(effect, "target") &&
          effect.operation &&
          effect.step,
      );
      const intent = {
        ...effect,
        schemaVersion: 2,
        state: "intent",
        sequence: ++sequence,
        context,
      };
      const intentBytes = Buffer.from(JSON.stringify(intent) + "\n");
      append(intent);
      try {
        const result = request();
        append({
          state: "acknowledged",
          sequence,
          intentSha256: hash(intentBytes),
          resultSha256: hash(Buffer.from(JSON.stringify(result) ?? "null")),
        });
        return result;
      } catch (error) {
        const diagnostic = diagnose?.(error);
        if (diagnostic)
          verifyRequestDiagnostic(
            diagnostic,
            effect.provider === "npm" ? effect.subject : undefined,
          );
        append({
          state: "outcome-unknown",
          sequence,
          intentSha256: hash(intentBytes),
          ...(diagnostic ? { diagnostic } : {}),
        });
        throw error;
      }
    },
    seal(service, result) {
      const bytes = releaseBytes(path, 16 * 1024 * 1024);
      assert.ok(
        verifyEffectJournal(bytes, context).every(
          (effect) => effect.outcome === "acknowledged",
        ),
        "Cannot seal unresolved effects",
      );
      const record = {
        ...result,
        schemaVersion: 1,
        state: `${service}-acknowledged`,
        context,
        journalSha256: hash(bytes),
      };
      writeFileSync(
        join(directory, `${service}-result.json`),
        JSON.stringify(record, null, 2) + "\n",
        { flag: "wx", flush: true },
      );
      return record;
    },
  };
}

/** Authenticate exact original bytes; a provider value alone is never an operation receipt. */
export function verifyEffectJournal(bytes, context) {
  assert.ok(bytes.length > 0 && bytes.length <= 16 * 1024 * 1024);
  assert.equal(bytes.at(-1), 10, "Incomplete effect journal");
  const lines = bytes.toString("utf8").slice(0, -1).split("\n");
  const records = lines.map((line) => JSON.parse(line));
  assert.equal(records[0].schemaVersion, 2);
  assert.equal(records[0].state, "startup");
  assert.deepEqual(records[0].context, context);
  const intents = new Map(),
    outcomes = new Map();
  for (let index = 1; index < records.length; index++) {
    const record = records[index];
    if (record.state === "read") continue;
    if (record.state === "intent") {
      assert.equal(record.schemaVersion, 2);
      assert.ok(["npm", "github"].includes(record.provider));
      verifyEffectMembership(context, record);
      assert.ok(
        record.operation &&
          record.step &&
          Object.hasOwn(record, "prior") &&
          Object.hasOwn(record, "target"),
      );
      assert.deepEqual(record.context, context);
      assert.equal(record.sequence, intents.size + 1);
      assert.ok(!intents.has(record.sequence));
      intents.set(record.sequence, {
        record,
        sha256: hash(Buffer.from(lines[index] + "\n")),
      });
    } else {
      assert.ok(["acknowledged", "outcome-unknown"].includes(record.state));
      assert.ok(intents.has(record.sequence) && !outcomes.has(record.sequence));
      assert.equal(record.intentSha256, intents.get(record.sequence).sha256);
      if (record.diagnostic !== undefined) {
        assert.equal(record.state, "outcome-unknown");
        const intent = intents.get(record.sequence).record;
        verifyRequestDiagnostic(
          record.diagnostic,
          intent.provider === "npm" ? intent.subject : undefined,
        );
      }
      outcomes.set(record.sequence, record);
    }
  }
  return [...intents.values()].map(({ record }) => {
    const outcome = outcomes.get(record.sequence);
    return {
      ...record,
      outcome: outcome?.state ?? "outcome-unknown",
      ...(outcome?.diagnostic ? { diagnostic: outcome.diagnostic } : {}),
    };
  });
}

/** A retained native diagnostic may also bind an exact, one-shot pilot DELETE. */
export function verifyRequestDiagnostic(diagnostic, subject) {
  assert.deepEqual(Object.keys(diagnostic).sort(), [
    "exitStatus",
    "npmErrorCode",
    ...(Object.hasOwn(diagnostic, "refusal") ? ["refusal"] : []),
  ]);
  assert.ok(
    diagnostic.exitStatus === null ||
      Number.isSafeInteger(diagnostic.exitStatus),
  );
  assert.ok(
    diagnostic.npmErrorCode === null ||
      /^E[0-9A-Z]{2,16}$/u.test(diagnostic.npmErrorCode),
  );
  if (Object.hasOwn(diagnostic, "refusal")) {
    assert.equal(diagnostic.npmErrorCode, "E401");
    assert.ok(diagnostic.exitStatus > 0);
    assert.deepEqual(Object.keys(diagnostic.refusal).sort(), [
      "endpoint",
      "method",
      "status",
    ]);
    assert.equal(diagnostic.refusal.method, "DELETE");
    assert.equal(diagnostic.refusal.status, 401);
    assert.ok(
      (subject === undefined ? releasePackages : [subject]).some(
        (name) => diagnostic.refusal.endpoint === pilotTagDeleteEndpoint(name),
      ),
    );
  }
  return diagnostic;
}

/** The writer step whose failure accompanies a refused native label request. */
export const npmRequestStep = "Change only approved npm labels, natives first";

/** Canonicalize the fixed native endpoint for the reviewed package family. */
export function pilotTagDeleteEndpoint(name) {
  assert.ok(releasePackages.includes(name));
  return `https://registry.npmjs.org/-/package/${name.replaceAll("/", "%2f")}/dist-tags/pilot`;
}

/** Only the exact refused pilot removal can settle this effect. */
export function npmRequestRejected(effect) {
  const { diagnostic } = effect;
  return (
    effect.provider === "npm" &&
    effect.operation === "delete-label" &&
    effect.target === null &&
    diagnostic?.npmErrorCode === "E401" &&
    diagnostic.exitStatus > 0 &&
    diagnostic.refusal?.method === "DELETE" &&
    diagnostic.refusal.status === 401 &&
    diagnostic.refusal.endpoint === pilotTagDeleteEndpoint(effect.subject)
  );
}

/** A settlement binds the unknown original intent and independently retained provider observation. */
export function verifyEffectSettlement(settlement, journal, context) {
  assert.equal(settlement.schemaVersion, 1);
  assert.equal(settlement.owner, "maksymshostak");
  assert.equal(settlement.operationId, context.operationId);
  assert.equal(settlement.journalSha256, hash(journal));
  const effects = verifyEffectJournal(journal, context);
  const effect = effects.find(
    (value) => value.sequence === settlement.sequence,
  );
  assert.ok(effect && effect.outcome === "outcome-unknown");
  assert.ok(
    ["applied", "not-applied", "cancelled-before-request", "rejected"].includes(
      settlement.disposition,
    ),
  );
  if (settlement.disposition === "rejected") {
    // A refusal settles only the exact original request of the exact decision.
    assert.equal(settlement.decisionSha256, context.decisionSha256);
    assert.equal(effect.provider, "npm");
    assert.ok(
      npmRequestRejected(effect),
      "Only the exact native pilot DELETE 401 can settle a request as rejected",
    );
    assert.equal(effects.at(-1), effect, "The refused request must be last");
    assert.equal(
      effects.filter((record) => record.outcome === "outcome-unknown").length,
      1,
    );
  }
  assert.ok(settlement.rationale?.trim().length >= 20);
  assert.ok(settlement.providerEvidence?.length > 0);
  for (const entry of settlement.providerEvidence) {
    assert.match(entry.sha256, /^[a-f0-9]{64}$/u);
    assert.equal(new URL(entry.url).protocol, "https:");
  }
  return effect;
}

/** Only an independent native read-only reconciliation supports an explicit applied or rejected disposition. */
export function verifySettlementObservation(
  settlement,
  effect,
  context,
  observation,
  producer,
) {
  assert.ok(
    ["applied", "rejected"].includes(settlement.disposition),
    "A prior value or public absence cannot prove that an unknown request was not applied",
  );
  assert.equal(producer.run.path, ".github/workflows/promote-release.yml");
  assert.equal(producer.run.event, "workflow_dispatch");
  assert.equal(producer.run.head_branch, "main");
  assert.equal(producer.job.name, "reconcile");
  assert.equal(producer.job.status, "completed");
  assert.equal(producer.job.conclusion, "success");
  assert.equal(observation.schemaVersion, 1);
  assert.equal(observation.kind, "release-effect-observation");
  assert.equal(observation.readerController, producer.run.head_sha);
  assert.deepEqual(observation.originalContext, context);
  assert.equal(observation.journalSha256, settlement.journalSha256);
  assert.equal(observation.sequence, effect.sequence);
  assert.ok(
    Number.isFinite(Date.parse(observation.observedAt)) &&
      Date.parse(observation.observedAt) <= Date.now(),
  );
  for (const name of [
    "provider",
    "operation",
    "subject",
    "prior",
    "target",
    "step",
    "integrity",
  ])
    assert.deepEqual(
      observation.effect[name],
      effect[name],
      "Settlement observation belongs to another effect",
    );
  if (settlement.disposition === "rejected") {
    verifyRejectionObservation(settlement, effect, context, observation);
    return;
  }
  assert.equal(observation.observedState, "target-visible");
  if (effect.provider === "npm")
    assert.equal(observation.observation.npm[effect.subject], effect.target);
  else {
    assert.equal(observation.observation.github.release.id, effect.subject);
    assert.equal(
      observation.observation.github.release.prerelease,
      effect.target.prerelease,
    );
    assert.equal(
      observation.observation.github.latest?.id ?? null,
      effect.target.latest,
    );
  }
}

/**
 * Bind an owner's rejection settlement to the read-only rejection observation:
 * the same package/label endpoint, protected source and controller, original
 * run/attempt/job/step and step completion time, native log digest and the
 * journal's structured npm refusal, with the prior still publicly visible.
 */
function verifyRejectionObservation(settlement, effect, context, observation) {
  assert.equal(observation.observedState, "rejected");
  const observed = observation.rejection;
  assert.deepEqual(observed.diagnostic, effect.diagnostic);
  assert.ok(npmRequestRejected(effect));
  assert.equal(observed.package, effect.subject);
  assert.equal(observed.label, "pilot");
  assert.equal(observation.observation.npm[effect.subject], effect.prior);
  assert.equal(observed.observedPrior, effect.prior);
  assert.equal(observed.step, npmRequestStep);
  assert.ok(
    Date.parse(observed.stepCompletedAt) <= Date.parse(observation.observedAt),
    "A rejection must be observed after its native step completed",
  );
  assert.deepEqual(
    settlement.rejection,
    {
      package: effect.subject,
      label: observed.label,
      source: context.source,
      controller: context.controller,
      run: context.run,
      attempt: context.attempt,
      job: observed.job,
      step: observed.step,
      stepCompletedAt: observed.stepCompletedAt,
      logSha256: observed.logSha256,
      npmErrorCode: observed.diagnostic.npmErrorCode,
      refusal: effect.diagnostic.refusal,
    },
    "Rejection settlement differs from its exact native observation",
  );
}

function archiveEffectMatches(effect, context, proof) {
  if (
    !proof?.qualified ||
    effect.provider !== "github" ||
    context.workflow !== ".github/workflows/github-release.yml"
  )
    return false;
  const tag = `v${proof.qualified.version}`,
    release = proof.archive;
  return (
    context.source === proof.qualified.source &&
    context.manifestSha256 === proof.qualified.manifestSha256 &&
    effect.subject === tag &&
    effect.releaseId === release?.id &&
    effect.target?.[0] === tag &&
    release?.tag_name === tag &&
    Number.isSafeInteger(release.id)
  );
}

function archiveUploadAsset(effect, proof) {
  const name = effect.target[1]?.split(/[\\/]/u).at(-1);
  return proof.expectedAssets?.find((asset) => asset.name === name);
}

/** An acknowledged upload must target a member of its authenticated bundle when available. */
export function verifyArchiveUploadMembership(effect, context, proofs) {
  if (
    context.version === undefined ||
    releaseContract(context.version).kind !== "core-only"
  )
    return;
  const proof = proofs.find(
    (candidate) =>
      candidate?.expectedAssets &&
      archiveEffectMatches(effect, context, candidate),
  );
  if (proof)
    assert.ok(
      archiveUploadAsset(effect, proof),
      "Original archive upload is outside the qualified bundle",
    );
}

/** Independently verified draft/immutable state may settle only the exact matching archive effect. */
export function archiveEffectObserved(effect, context, proof) {
  if (!archiveEffectMatches(effect, context, proof)) return false;
  const release = proof.archive;
  if (effect.operation === "create") return true;
  if (effect.operation === "upload") {
    const expected = archiveUploadAsset(effect, proof);
    return (
      !!expected &&
      release.assets.some(
        (asset) =>
          asset.name === expected.name &&
          asset.size === expected.size &&
          asset.digest === (expected.digest ?? `sha256:${expected.sha256}`),
      )
    );
  }
  if (effect.operation !== "edit" || !release.immutable || release.draft)
    return false;
  if (effect.target.includes("--draft=false")) return true;
  return (
    effect.target.includes("--prerelease=false") &&
    effect.target.includes("--latest") &&
    release.prerelease === false &&
    proof.latestId === release.id
  );
}
