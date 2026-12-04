// SPDX-License-Identifier: AGPL-3.0-only
/** Release decisions and stage requests use the owner's exact channel and coordinates. */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { stageReleaseArchive } from "../scripts/stage-release-package.js";
import {
  recordedReleaseChannel,
  releaseChannel,
  releaseStageChannel,
  verifyRecordedReleaseChannel,
} from "../scripts/release-coordinates.js";
import { readStagingJournal } from "../scripts/release-staging-evidence.js";
import {
  readDraftDecisions,
  verifyReleaseAcceptance,
  reviewDecisions,
} from "../scripts/release-acceptance.js";
import { hash } from "../scripts/release-bytes.js";
import { governance } from "../scripts/github-governance.js";
import { observeReleaseDefaults } from "../scripts/report-release-defaults.js";
import {
  verifyNoPendingStages,
  readStageInventory,
  verifyStageGuards,
} from "../scripts/release-stage-guards.js";
import { stageInventory } from "./release-fixture.js";
import {
  archivePreflight,
  verifyDispatchPayload,
} from "../scripts/release-decision-transport.js";

const packages = ["win32-x64", "linux-x64", "core"].map(
  (name) =>
    `@hadden-industries/markdown-quality${name === "core" ? "" : `-${name}`}`,
);

test("the actual dispatch envelope counts combined decisions, escaping and UTF-8 bytes", () => {
  const payload = {
    ref: "main",
    inputs: {
      "review-json": "a".repeat(24000),
      "acceptance-json": "b".repeat(24000),
      "preflight-json": "c".repeat(17000),
    },
  };
  assert.ok(verifyDispatchPayload(payload).inputBytes < 65535);
  payload.inputs["preflight-json"] += "c".repeat(1000);
  assert.throws(() => verifyDispatchPayload(payload), /Combined owner/u);
  assert.throws(
    () =>
      verifyDispatchPayload({
        ref: "main",
        inputs: { review: '"'.repeat(33000) },
      }),
    /Combined owner/u,
  );
  assert.throws(
    () =>
      verifyDispatchPayload({
        ref: "main",
        inputs: { review: "é".repeat(33000) },
      }),
    /Combined owner/u,
  );
  assert.throws(() => verifyDispatchPayload({ ...payload, ref: "other" }));
});

test("fresh owner stage inventories block old-version pending requests and intervening publications", () => {
  const fresh = stageInventory();
  verifyNoPendingStages(fresh);
  const pending = structuredClone(fresh),
    bytes = JSON.stringify([
      {
        id: "old",
        packageName: packages[0],
        version: "2.0.0",
        tag: "latest",
        status: "pending",
      },
    ]);
  pending.packages[packages[0]] = {
    responseBytes: bytes,
    sha256: hash(Buffer.from(bytes)),
  };
  assert.equal(readStageInventory(pending)[packages[0]][0].id, "old");
  assert.throws(() => verifyNoPendingStages(pending), /Another npm stage/u);
  assert.throws(
    () =>
      verifyNoPendingStages(fresh, {
        latestStageWriteAt: new Date(Date.now() + 1000).toISOString(),
      }),
    /last publication/u,
  );
  assert.throws(
    () =>
      verifyNoPendingStages({
        ...fresh,
        checkedAt: new Date(Date.now() - 3600001).toISOString(),
      }),
    /fresh/u,
  );
  assert.throws(() => verifyNoPendingStages({ ...fresh, command: "invented" }));
  assert.throws(
    () =>
      verifyNoPendingStages(fresh, {
        history: [
          {
            run: {
              path: ".github/workflows/publish.yml",
              id: 30,
              updated_at: new Date(Date.now() + 1000).toISOString(),
            },
            job: {},
          },
        ],
      }),
    /Another publication/u,
  );
});

for (const [family, version, members] of [
  ["historical native", "3.0.4", ["win32-x64", "linux-x64", "core"]],
  ["standalone WASM", "4.0.0", ["core"]],
])
  test(`${family} staging uses the authenticated admission timestamp and only its member labels`, (t) => {
    const directory = mkdtempSync(join(tmpdir(), "release-guard-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const names = members.map((name) =>
      name === "core"
        ? packages[2]
        : packages.find((pkg) => pkg.endsWith(`-${name}`)),
    );
    const inventory = stageInventory();
    inventory.packages = Object.fromEntries(
      names.map((name) => [name, inventory.packages[name]]),
    );
    const latest = Object.fromEntries(names.map((name) => [name, "3.0.1"]));
    const review = {
      stageInventory: inventory,
      guards: {
        selectedLabels: latest,
        defaults: latest,
        githubLatest: 70,
      },
    };
    const release = {
      version,
      archives: members.map((name, index) => ({
        name,
        package: names[index],
        version,
      })),
    };
    const map = {
      run: "20",
      records: names.map((name) => ({ package: name, state: "planned" })),
    };
    const observations = [];
    const options = {
      tags: (name) => {
        observations.push(name);
        return { latest: "3.0.1", pilot: "3.0.2" };
      },
      gh: () => JSON.stringify({ id: 70 }),
      command: () => {
        throw new Error("No npm effect or integrity request expected");
      },
      latestStageWriteAt: new Date(
        Date.parse(inventory.checkedAt) + 1000,
      ).toISOString(),
    };
    const verify = () =>
      verifyStageGuards(
        review,
        release,
        release.archives[0],
        map,
        directory,
        options,
      );
    assert.throws(verify, /last publication/u);
    assert.deepEqual(
      observations,
      [],
      "Stale inventory is refused before provider observations",
    );
    options.latestStageWriteAt = new Date(
      Date.parse(inventory.checkedAt) - 1000,
    ).toISOString();
    verify();
    assert.deepEqual(observations, names);

    map.decision = { channel: "latest" };
    verify();
    map.decision = {};
    assert.throws(verify, /Unknown release channel/u);
    map.decision = { channel: "pilot" };
    assert.throws(verify, /Unexpected pilot/u);
    review.guards.selectedLabels = Object.fromEntries(
      names.map((name) => [name, "3.0.2"]),
    );
    verify();
  });

test("only historical records can inherit a pilot channel", () => {
  assert.throws(() => releaseChannel(), /Unknown release channel/u);
  assert.throws(
    () => verifyRecordedReleaseChannel(),
    /Unknown release channel/u,
  );
  assert.equal(releaseStageChannel("3.0.4"), "latest");
  assert.equal(releaseStageChannel("4.0.0"), "latest");
  assert.equal(recordedReleaseChannel(), "pilot");

  const archive = {
    package: packages[0],
    version: "3.0.4",
    sha256: hash("historical archive"),
    integrity: "historical integrity",
  };
  const origin = { source: "a".repeat(40), run: "31", attempt: "1" };
  const journal = Buffer.from(
    JSON.stringify({
      state: "attempted",
      ...archive,
      origin,
      tag: "pilot",
    }) + "\n",
  );
  assert.equal(
    readStagingJournal(journal, archive, origin, {})[0].tag,
    "pilot",
  );
  assert.throws(() =>
    readStagingJournal(journal, archive, origin, { channel: "latest" }),
  );
  const modern = { ...archive, package: packages[2], version: "4.0.0" };
  assert.throws(
    () => readStagingJournal(journal, modern, origin, {}),
    /Unknown release channel/u,
  );
});

test("core-only stage inventory accepts the package-filtered native command", () => {
  const name = packages[2];
  const inventory = stageInventory();
  inventory.packages = { [name]: inventory.packages[name] };
  inventory.command =
    "npm stage list " + name + " --json --registry=https://registry.npmjs.org/";
  assert.deepEqual(readStageInventory(inventory, { version: "4.0.0" }), {
    [name]: [],
  });
  inventory.command = inventory.command.replace(name, packages[0]);
  assert.throws(
    () => readStageInventory(inventory, { version: "4.0.0" }),
    /inventory command/u,
  );
});

test("fresh archive observations retain the original decision digests and exact owner bytes", () => {
  const qualified = {
    version: "4.0.0",
    source: "a".repeat(40),
    manifestSha256: "b".repeat(64),
    evidence: {
      "release-review.json": "c".repeat(64),
      "release-acceptance.json": "d".repeat(64),
    },
  };
  const inventory = stageInventory();
  inventory.packages = { [packages[2]]: inventory.packages[packages[2]] };
  const record = {
    schemaVersion: 1,
    repository: "Hadden-Industries/markdown-quality",
    owner: "maksymshostak",
    version: qualified.version,
    source: qualified.source,
    manifestSha256: qualified.manifestSha256,
    reviewSha256: qualified.evidence["release-review.json"],
    acceptanceSha256: qualified.evidence["release-acceptance.json"],
    stageInventory: inventory,
    immutabilityObservation: { fresh: true },
  };
  // json-identity-contract: bytes; owner: archive-preflight dispatch; reason: Preserve the exact owner wire bytes for the independently supplied digest.
  const raw = JSON.stringify(record),
    env = {
      GITHUB_ACTOR: "maksymshostak",
      PREFLIGHT_JSON: raw,
      PREFLIGHT_SHA: hash(Buffer.from(raw)),
    };
  assert.equal(
    archivePreflight(env, qualified, { original: true }).original,
    true,
  );
  assert.equal(
    archivePreflight(env, qualified, {}).preflightBytes.toString(),
    raw,
  );
  assert.throws(() =>
    archivePreflight({ ...env, GITHUB_ACTOR: "stranger" }, qualified, {}),
  );
  assert.throws(() =>
    archivePreflight(env, { ...qualified, version: "4.0.1" }, {}),
  );
});

for (const [version, name, packageName] of [
  ["3.0.4", "win32-x64", packages[0]],
  ["3.0.4-rc.1", "win32-x64", packages[0]],
  ["4.0.0", "core", packages[2]],
  ["4.0.0-rc.1", "core", packages[2]],
])
  for (const channel of [undefined, "latest", "pilot"])
    test(`${name} stage preserves ${version} on ${channel ?? "default latest"}`, (t) => {
      const directory = mkdtempSync(join(tmpdir(), "release-channel-"));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      const bytes = Buffer.from(`frozen ${name} fixture bytes`);
      const path = join(directory, `${name}-${version}.tgz`);
      writeFileSync(path, bytes);
      const archive = {
        name,
        package: packageName,
        version,
        sha256: hash(bytes),
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      };
      const calls = [];
      const attempt = () =>
        stageReleaseArchive({
          archive,
          path,
          channel,
          journalDirectory: join(directory, "journal"),
          origin: { source: "a".repeat(40), run: "12", attempt: "1" },
          command(args) {
            calls.push(args);
            return JSON.stringify({
              [archive.package]: {
                ...archive,
                name: archive.package,
                stageId: "original-stage",
              },
            });
          },
        });
      const result = attempt();
      assert.equal(calls.length, 1);
      assert.ok(calls[0].includes(`--tag=${channel ?? "latest"}`));
      assert.equal(result.tag, channel ?? "latest");
      const journal = readFileSync(
        join(directory, "journal", `${name}.jsonl`),
        "utf8",
      );
      assert.equal(JSON.parse(journal.split("\n")[0]).tag, channel ?? "latest");
    });

test("historical native acceptance permits omitted trials while retaining exact qualification and independent review", () => {
  const release = { version: "3.0.4-rc.1", source: { head: "a".repeat(40) } };
  const common = {
    schemaVersion: 2,
    repository: "Hadden-Industries/markdown-quality",
    operationId: `release-${release.version}`,
    owner: "maksymshostak",
    version: release.version,
    source: release.source.head,
    controller: "b".repeat(40),
    controllerDeltaSha256: "c".repeat(64),
    candidate: { run: "12", attempt: "1" },
    manifestSha256: "d".repeat(64),
    acceptedAt: "2026-11-13T00:00:00Z",
    channel: "latest",
    guards: {
      selectedLabels: Object.fromEntries(
        packages.map((name) => [name, "3.0.1"]),
      ),
      defaults: Object.fromEntries(packages.map((name) => [name, "3.0.1"])),
      githubLatest: 438708271,
    },
  };
  const review = {
    ...common,
    phase: "review",
    decisions: Object.fromEntries(
      reviewDecisions.map((name) => [
        name,
        {
          outcome: "accepted",
          independent: true,
          reviewer: "independent fixture reviewer",
          rationale:
            "Accepted exact source evidence under the declared release contract.",
          evidence: [
            {
              url: "https://example.test/exact-evidence",
              sha256: "e".repeat(64),
            },
          ],
        },
      ]),
    ),
  };
  const reviewBytes = Buffer.from(JSON.stringify(review));
  verifyReleaseAcceptance(
    reviewBytes,
    hash(reviewBytes),
    release,
    common.manifestSha256,
    "review",
  );
  const acceptance = {
    ...common,
    phase: "acceptance",
    reviewSha256: hash(reviewBytes),
    publicQualificationRun: "13",
    publicQualificationAttempt: "2",
    immutabilityObservation: {
      repository: "https://github.com/Hadden-Industries/markdown-quality",
      endpoint:
        "https://api.github.com/repos/Hadden-Industries/markdown-quality/immutable-releases",
      checkedAt: common.acceptedAt,
      candidate: {
        version: release.version,
        source: release.source.head,
        manifestSha256: common.manifestSha256,
      },
      responseBytes: '{"enabled":true}',
      sha256: hash(Buffer.from('{"enabled":true}')),
    },
  };
  const check = (record, phase = "acceptance") => {
    const bytes = Buffer.from(JSON.stringify(record));
    return verifyReleaseAcceptance(
      bytes,
      hash(bytes),
      release,
      common.manifestSha256,
      phase,
    );
  };
  assert.equal(check(acceptance).channel, "latest");
  const acceptanceBytes = Buffer.from(JSON.stringify(acceptance));
  const records = new Map([
    ["release-review.json", reviewBytes],
    ["release-acceptance.json", acceptanceBytes],
  ]);
  for (const isDraft of [true, false]) {
    const gh = (args) => {
      if (args[0] === "api")
        return JSON.stringify({
          tag_name: `v${release.version}`,
          draft: false,
          immutable: true,
          prerelease: true,
        });
      if (args[1] === "view")
        return JSON.stringify({
          tagName: `v${release.version}`,
          isDraft,
          isPrerelease: true,
        });
      const name = args[args.indexOf("--pattern") + 1];
      writeFileSync(join(args.at(-1), name), records.get(name));
    };
    for (const [name, bytes] of records) {
      const read = () =>
        readDraftDecisions(
          release,
          common.manifestSha256,
          [
            {
              name,
              digest: hash(bytes),
              phase: name === "release-review.json" ? "review" : "acceptance",
            },
          ],
          { repository: common.repository, gh, allowImmutableRelease: true },
        );
      if (isDraft) assert.throws(read, /historical schema-1/u);
      else assert.deepEqual(read().get(name), bytes);
    }
  }
  const { immutabilityObservation, ...missingObservation } = acceptance;
  for (const misplaced of [
    missingObservation,
    { ...missingObservation, pilot: { immutabilityObservation } },
  ])
    assert.throws(() => check(misplaced), /top-level immutabilityObservation/u);
  for (const invalid of [null, [], "observation"])
    assert.throws(
      () => check({ ...acceptance, immutabilityObservation: invalid }),
      /top-level immutabilityObservation/u,
    );
  assert.equal(
    check({
      ...acceptance,
      trials: {
        owlapi: {
          outcome: "skipped",
          reason: "Maintainer did not elect a live trial.",
        },
      },
    }).channel,
    "latest",
  );
  const rejected = structuredClone(review);
  rejected.decisions.security.independent = false;
  assert.throws(() => check(rejected, "review"), /independent/iu);
});

test("failed admission still captures the shared core default without guessing the family", () => {
  for (const version of [undefined, "4.0.0", "3.0.4"]) {
    const reads = [];
    const result = observeReleaseDefaults({
      version,
      needs: { admit: { result: "failure" } },
      readTags(name) {
        reads.push(name);
        return { latest: "9.0.0" };
      },
      readGithub: () => ({ id: 70 }),
    });
    assert.deepEqual(reads, version === "3.0.4" ? packages : [packages[2]]);
    assert.equal(result.npm[packages[2]].latest, "9.0.0");
    assert.equal(result.subjectVersion, version);
    assert.equal(result.qualified, false);
    if (!version)
      assert.match(result.npmObservation, /Release family unknown/u);
  }
});

test("tag creation authority cannot bypass separately managed tag update and deletion rules", () => {
  assert.equal(governance.tagRulesets.length, 2);
  const creation = governance.tagRulesets.find((rule) =>
    rule.rules.some((item) => item.type === "creation"),
  );
  const immutable = governance.tagRulesets.find((rule) =>
    rule.rules.some((item) => item.type === "update"),
  );
  assert.deepEqual(creation.bypass_actors, [
    { actor_id: 6131830, actor_type: "User", bypass_mode: "always" },
  ]);
  assert.deepEqual(immutable.bypass_actors, []);
  assert.deepEqual(immutable.rules.map((rule) => rule.type).sort(), [
    "deletion",
    "update",
  ]);
  for (const rule of governance.tagRulesets) {
    assert.equal(rule.target, "tag");
    assert.deepEqual(rule.conditions.ref_name.include, [
      "refs/tags/v*",
      "refs/tags/release-history-*",
    ]);
  }
});
