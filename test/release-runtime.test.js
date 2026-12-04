// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import { hash } from "../scripts/release-bytes.js";
import { npmCliPath } from "../scripts/commands.js";
import {
  inspectReleaseTag as inspectTag,
  verifyTagMetadata,
} from "../scripts/verify-release-tag.js";
// Isolated GitHub-provider fixtures model provider metadata; real OpenSSH/key
// admission is exercised independently in release-signing.test.js.
const inspectReleaseTag = (manifest, output, options) =>
  inspectTag(manifest, output, { verifyTag: verifyTagMetadata, ...options });
import { checkWorkflows } from "../scripts/check-workflows.js";
import { waitForReleaseAttestation } from "../scripts/release-attestation.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const repository = "Hadden-Industries/markdown-quality";
test("tag-only inspection reads the original signed source with no approval authority", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "mq-release-tag-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifestPath = join(directory, "release-manifest.json");
  const source = "a".repeat(40);
  const manifest = Buffer.from(
    JSON.stringify({ version: "2.0.0", source: { head: source } }),
  );
  writeFileSync(manifestPath, manifest);
  const calls = [];
  const reference = {
    ref: "refs/tags/v2.0.0",
    object: { type: "tag", sha: "d".repeat(40) },
  };
  const annotation = {
    sha: reference.object.sha,
    tag: "v2.0.0",
    object: { type: "commit", sha: source },
    verification: { verified: true, reason: "valid" },
  };
  const options = {
    env: { MANIFEST_SHA: hash(manifest) },
    gh(args) {
      calls.push(args);
      assert.equal(args[0], "api");
      return JSON.stringify(
        args[1].includes("git/ref/") ? reference : annotation,
      );
    },
  };
  inspectReleaseTag(manifestPath, directory, { ...options, tagOnly: true });
  assert.equal(calls.length, 2);
  assert.ok(existsSync(join(directory, "signed-tag.json")));
  assert.ok(!existsSync(join(directory, "release-review.json")));
  assert.throws(
    () => inspectReleaseTag(manifestPath, directory, options),
    /Choose explicit tag inspection/u,
  );
});

function attestationFixture() {
  const qualified = { version: "2.0.0", source: "a".repeat(40) };
  const tagSha = "b".repeat(40);
  const assets = [{ name: "candidate.tgz", size: 3, sha256: "c".repeat(64) }];
  const live = {
    id: 17,
    tag_name: "v2.0.0",
    immutable: true,
    draft: false,
    prerelease: true,
    assets: assets.map((asset) => ({
      ...asset,
      state: "uploaded",
      digest: `sha256:${asset.sha256}`,
    })),
  };
  const reference = {
    ref: "refs/tags/v2.0.0",
    object: { type: "tag", sha: tagSha },
  };
  const annotation = {
    sha: tagSha,
    tag: "v2.0.0",
    object: { type: "commit", sha: qualified.source },
    verification: { verified: true, reason: "valid" },
  };
  const calls = [];
  const read = (observe) => (args, options) => {
    assert.equal(
      args[0],
      "api",
      "Readiness must never publish or verify cryptographic claims",
    );
    assert.ok(options.timeout > 0 && options.timeout <= 120000);
    calls.push(args[1]);
    if (args[1].includes("/attestations/")) return JSON.stringify(observe());
    if (args[1].includes("git/ref/")) return JSON.stringify(reference);
    if (args[1].includes("git/tags/")) return JSON.stringify(annotation);
    return JSON.stringify(live);
  };
  return {
    qualified,
    tagSha,
    assets,
    live,
    reference,
    annotation,
    calls,
    read,
  };
}

test("immutable release indexing waits within one budget while native verification stays separate", async () => {
  const f = attestationFixture();
  let time = 0,
    observations = 0;
  const observed = await waitForReleaseAttestation(
    f.qualified,
    f.live,
    f.assets,
    f.tagSha,
    {
      verifyTag: verifyTagMetadata,
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
      gh: f.read(() => {
        if (++observations === 1)
          throw Object.assign(new Error("not indexed"), {
            stdout: '{"message":"Not Found","status":"404"}',
          });
        return { attestations: [{}] };
      }),
    },
  );
  assert.equal(observed.observations, 2);
  assert.equal(time, 30000);
  assert.equal(
    f.calls.filter((path) => path.includes("/attestations/")).length,
    2,
  );
});

test("indexing refusal, malformed evidence, identity drift and expiry remain terminal", async () => {
  for (const kind of [
    "denied",
    "malformed",
    "tag",
    "source",
    "asset",
    "release",
    "expired",
  ]) {
    const f = attestationFixture();
    const denied = Object.assign(new Error("HTTP403"), { httpStatus: 403 });
    let time = 0;
    const result = waitForReleaseAttestation(
      f.qualified,
      f.live,
      f.assets,
      f.tagSha,
      {
        verifyTag: verifyTagMetadata,
        deadline: 10000,
        now: () => time,
        sleep: async (ms) => {
          time += ms;
        },
        gh: f.read(() => {
          if (kind === "denied") throw denied;
          if (kind === "malformed") return { attestations: "invalid" };
          if (kind === "tag") f.reference.object.sha = "d".repeat(40);
          if (kind === "source") f.annotation.object.sha = "d".repeat(40);
          if (kind === "asset")
            f.live.assets[0].digest = "sha256:" + "d".repeat(64);
          if (kind === "release") f.live.id = 18;
          return { attestations: kind === "expired" ? [] : [{}] };
        }),
      },
    );
    await assert.rejects(
      result,
      kind === "denied" ? (error) => error === denied : undefined,
      kind,
    );
    assert.equal(
      f.calls.filter((path) => path.includes("/attestations/")).length,
      1,
    );
  }
});

test("publication commands load without project-installed packages while retaining native npm", () => {
  const npmRoot =
    pathToFileURL(resolve(dirname(npmCliPath()), "..")).href.toLowerCase() +
    "/";
  const hook = `import {registerHooks, isBuiltin} from "node:module"; registerHooks({resolve(specifier, context, next) { const resolved = next(specifier, context); if (resolved.url.toLowerCase().includes("/node_modules/") && !resolved.url.toLowerCase().startsWith(${JSON.stringify(npmRoot)})) throw new Error("Project package leaked into release runtime: " + specifier); if (!isBuiltin(specifier) && !/^(?:file:|data:|[./]|[A-Za-z]:)/u.test(specifier) && !context.parentURL?.toLowerCase().startsWith(${JSON.stringify(npmRoot)})) throw new Error("Project dependency: " + specifier); return resolved; }});`;
  const modules = [
    "stage-release-package",
    "github-release",
    "promote-release",
    "verify-release-tag",
    "prepare-publication-environment",
    "verify-publication",
    "github-evidence",
    "collect-release-evidence",
    "publication-history",
    "publication-attempts",
    "publication-artifact",
  ];
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(hook)}`,
      "--input-type=module",
      "--eval",
      `for (const name of ${JSON.stringify(modules)}) { try { await import("./scripts/" + name + ".js"); } catch (error) { if (name !== "collect-release-evidence" || !error.message.includes("Usage: collect-release-evidence.js")) throw error; } }`,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: 10000 },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

test("workflow contracts reject draft-permission, dependency-order and snapshot regressions", () => {
  const cases = [
    [
      "publish.yml",
      (doc) => {
        doc.jobs.admit.steps.find((step) =>
          step.run?.includes("verify-release-tag.js"),
        ).run =
          "node scripts/verify-release-tag.js frozen-release/release-manifest.json provider";
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.admit.permissions.contents = "write";
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.admit.permissions["id-token"] = "write";
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.admit.environment = "npm-publication";
      },
    ],
    [
      "publish.yml",
      (doc) => {
        delete doc.on.workflow_dispatch.inputs["history-checkpoints"].default;
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.admit.steps = doc.jobs.admit.steps.filter(
          (step) => step.id !== "prior_effects",
        );
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.admit.steps.find((step) => step.id === "prior_effects")[
          "continue-on-error"
        ] = true;
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.stage.needs = ["admit", "retained"];
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.stage.if = doc.jobs.stage.if.replace(
          "needs.admit.result == 'success'",
          "true",
        );
      },
    ],
    [
      "publish.yml",
      (doc) => {
        doc.jobs.stage.steps.find(
          (step) =>
            step.with?.["artifact-ids"] ===
            "${{ needs.admit.outputs.artifact-id }}",
        ).with["digest-mismatch"] = "warn";
      },
    ],
    [
      "github-release.yml",
      (doc) => {
        doc.jobs.prepare.permissions.contents = "write";
      },
    ],
    [
      "github-release.yml",
      (doc) => {
        doc.on.workflow_dispatch.inputs["acceptance-json"].required = false;
      },
    ],
    [
      "github-release.yml",
      (doc) => {
        doc.on.workflow_dispatch.inputs["review-json"] = { type: "string" };
      },
    ],
    [
      "github-release.yml",
      (doc) => {
        doc.jobs.prepare.outputs["artifact-id"] = "${{ github.run_attempt }}";
      },
    ],
    [
      "github-release.yml",
      (doc) => {
        doc.jobs.archive.steps.find((step) => step.with?.["artifact-ids"]).with[
          "artifact-ids"
        ] = "${{ github.run_attempt }}";
      },
    ],
    [
      "promote-release.yml",
      (doc) => {
        doc.jobs.npm.steps = doc.jobs.npm.steps.filter(
          (step) => !step.uses?.startsWith("actions/setup-node@"),
        );
      },
    ],
  ];
  for (const [name, mutate] of cases) {
    const path = `.github/workflows/${name}`;
    const doc = parse(readFileSync(join(root, path), "utf8"));
    mutate(doc);
    assert.throws(
      () => checkWorkflows({ overrides: { [path]: JSON.stringify(doc) } }),
      undefined,
      name,
    );
  }
});

test("archival gates cannot inherit a skipped decision branch or report a skipped writer as success", () => {
  const path = ".github/workflows/github-release.yml";
  const original = parse(readFileSync(join(root, path), "utf8"));
  for (const [reason, mutate] of [
    ["implicit writer success", (doc) => delete doc.jobs.archive.if],
    [
      "implicit completion success",
      (doc) => (doc.jobs.complete.if = "needs.archive.result == 'success'"),
    ],
    ["ungated writer", (doc) => (doc.jobs.archive.if = "${{ !cancelled() }}")],
    [
      "missing completion assertion",
      (doc) => {
        doc.jobs.complete.steps = doc.jobs.complete.steps.filter(
          (step) => step.name !== "Require a successful archival writer",
        );
      },
    ],
    [
      "disabled completion assertion",
      (doc) => {
        doc.jobs.complete.steps.find(
          (step) => step.name === "Require a successful archival writer",
        ).if = false;
      },
    ],
    [
      "unbound writer result",
      (doc) => {
        delete doc.jobs.complete.steps.find(
          (step) => step.name === "Require a successful archival writer",
        ).env.NEEDS_JSON;
      },
    ],
  ]) {
    const doc = structuredClone(original);
    mutate(doc);
    assert.throws(
      () => checkWorkflows({ overrides: { [path]: JSON.stringify(doc) } }),
      /archival (?:writer|completion)/u,
      reason,
    );
  }
});

test("the actual archival completion command refuses a skipped, failed or cancelled writer", () => {
  const document = parse(
    readFileSync(join(root, ".github/workflows/github-release.yml"), "utf8"),
  );
  const gate = document.jobs.complete.steps.find(
    (step) => step.name === "Require a successful archival writer",
  );
  assert.ok(
    gate,
    "Completion must verify the writer before downloading its evidence",
  );
  const command = /^node --input-type=module -e '([^']+)'\s*$/u.exec(gate.run);
  assert.ok(command, "Exercise the exact declared native Node command");
  for (const result of ["success", "skipped", "failure", "cancelled"]) {
    const observed = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", command[1]],
      {
        cwd: root,
        env: {
          ...process.env,
          NEEDS_JSON: JSON.stringify({
            prepare: { result: "success" },
            archive: { result },
          }),
        },
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
      },
    );
    assert.ifError(observed.error);
    assert.equal(observed.signal, null);
    assert.equal(observed.status, result === "success" ? 0 : 1, result);
    if (result !== "success")
      assert.match(observed.stderr, /Archival writer did not succeed/u);
  }
});

test("release jobs cannot inherit an unqualified hosted npm before registry reads", () => {
  for (const [name, role] of [
    ["release-registry.yml", "admit"],
    ["release-registry.yml", "security"],
    ["release-registry.yml", "qualified"],
    ["github-release.yml", "prepare"],
    ["github-release.yml", "archive"],
    ["release-history.yml", "prepare"],
  ]) {
    const path = `.github/workflows/${name}`;
    const original = parse(readFileSync(join(root, path), "utf8"));
    for (const mutation of [
      "missing acquisition",
      "disabled acquisition",
      "late acquisition",
      "missing isolation",
    ]) {
      const doc = structuredClone(original);
      const steps = doc.jobs[role].steps;
      const acquire = steps.findIndex(
        (step) => step.run === "node scripts/publication-npm.js acquire",
      );
      if (mutation === "missing acquisition") {
        doc.jobs[role].steps = steps.filter(
          (step) => step.run !== "node scripts/publication-npm.js acquire",
        );
      } else if (mutation === "disabled acquisition" && acquire >= 0) {
        steps[acquire].if = false;
      } else if (mutation === "late acquisition" && acquire >= 0) {
        steps.push(...steps.splice(acquire, 1));
      } else if (mutation === "missing isolation") {
        doc.jobs[role].steps = steps.filter(
          (step) => step.run !== "node scripts/publication-npm.js isolate",
        );
      }
      assert.throws(
        () => checkWorkflows({ overrides: { [path]: JSON.stringify(doc) } }),
        /hosted npm must/u,
        `${name}/${role}: ${mutation}`,
      );
    }
  }
});

test("an npm-only family operation skips the GitHub writer only by its authenticated admission output", () => {
  const path = ".github/workflows/promote-release.yml";
  const original = parse(readFileSync(join(root, path), "utf8"));
  checkWorkflows({ overrides: { [path]: JSON.stringify(original) } });
  for (const [reason, mutate] of [
    ["ungated GitHub writer", (doc) => delete doc.jobs.github.if],
    [
      "caller-selected GitHub skip",
      (doc) =>
        (doc.jobs.github.if =
          "fromJSON(inputs.operation-json).scope.github == true"),
    ],
    [
      "unconditional skipped writer at completion",
      (doc) =>
        (doc.jobs.complete.if = doc.jobs.complete.if.replace(
          " && needs.admit.outputs.github-writer == 'false'",
          "",
        )),
    ],
    [
      "unbound admission output",
      (doc) =>
        (doc.jobs.admit.outputs["github-writer"] =
          "${{ inputs.operation-json }}"),
    ],
  ]) {
    const doc = structuredClone(original);
    mutate(doc);
    assert.throws(
      () => checkWorkflows({ overrides: { [path]: JSON.stringify(doc) } }),
      undefined,
      reason,
    );
  }
});
