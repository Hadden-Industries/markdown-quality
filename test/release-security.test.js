// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import {
  katexNoticePath,
  verifyCodeqlAnalyses,
  verifyRecipientAudit,
  verifyCodeqlSarif,
  refreshReleaseSecurity,
  qualifiedProducerLock,
} from "../scripts/qualify-release-security.js";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "../scripts/release-bytes.js";

const source = "a".repeat(40);
const katexAdvisory = "GHSA-238p-pmpm-9mq7";
const product = "@hadden-industries/markdown-quality";

function katexRecipient() {
  const productPath = `node_modules/${product}`;
  const core = {
    name: "core",
    package: product,
    integrity: "sha512-example",
    files: [{ path: katexNoticePath }],
  };
  const release = { version: "3.0.4", archives: [core] };
  const producer = JSON.parse(
    readFileSync(new URL("../package-lock.json", import.meta.url)),
  );
  const lock = {
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { [product]: release.version } },
      [productPath]: {
        version: release.version,
        integrity: core.integrity,
        dependencies: {
          // The historical native release used this range, regardless of
          // which version supplies the producer's development comparisons.
          "@eslint/markdown": "^9.0.0",
        },
      },
      "node_modules/@eslint/markdown":
        producer.packages["node_modules/@eslint/markdown"],
      "node_modules/micromark-extension-math":
        producer.packages["node_modules/micromark-extension-math"],
      "node_modules/katex": {
        version: "0.16.47",
        integrity:
          "sha512-Eeo8Ys1doU1z+x8AZsPpQu+p/QcZBI5PeOo7QGQdy2x2m0MU/hYagBbGOmXwr5KVbEfVuWv9LpnQWeehogurjg==",
      },
    },
  };
  const causes = [
    [product, "@eslint/markdown"],
    ["@eslint/markdown", "micromark-extension-math"],
    ["micromark-extension-math", "katex"],
    [
      "katex",
      {
        name: "katex",
        dependency: "katex",
        severity: "low",
        url: `https://github.com/advisories/${katexAdvisory}`,
      },
    ],
  ];
  const audit = {
    auditReportVersion: 2,
    metadata: {
      vulnerabilities: {
        info: 0,
        low: 4,
        moderate: 0,
        high: 0,
        critical: 0,
        total: 4,
      },
    },
    vulnerabilities: Object.fromEntries(
      causes.map(([name, cause]) => [
        name,
        {
          name,
          severity: "low",
          nodes: [`node_modules/${name}`],
          via: [cause],
        },
      ]),
    ),
  };
  return { audit, lock, release };
}

test("recipient audits retain the original report and record only the scoped KaTeX disposition", () => {
  const { audit, lock, release } = katexRecipient();
  const original = structuredClone(audit);
  assert.deepEqual(verifyRecipientAudit(audit, { lock, release }), {
    advisory: katexAdvisory,
    package: "katex",
    version: "0.16.47",
    notice: katexNoticePath,
  });
  assert.deepEqual(audit, original);
});

test("the lean core disposition verifies the archived README and versioned advisory link", () => {
  const { audit, lock, release } = katexRecipient();
  const [core] = release.archives;
  release.version = "4.0.0";
  lock.packages[`node_modules/${product}`].version = release.version;
  const notice =
    "https://github.com/Hadden-Industries/markdown-quality/blob/v4.0.0/docs/katex-advisory.md";
  const readme = Buffer.from(
    `Read the [KaTeX audit notice](${notice}) for details.\n`,
  );
  core.files = [
    { path: "README.md", size: readme.length, sha256: hash(readme) },
  ];
  const verify = (bytes) =>
    verifyRecipientAudit(audit, { lock, release, readme: bytes });
  assert.equal(verify(readme).notice, notice);
  assert.throws(() => verify(undefined), /README/u);
  const wrongVersion = Buffer.from(
    readme.toString().replace("v4.0.0", "v4.0.1"),
  );
  assert.throws(() => verify(wrongVersion), /README/u);
  core.files[0].sha256 = hash(wrongVersion);
  assert.throws(() => verify(wrongVersion), /versioned KaTeX advisory/u);
});

test("KaTeX disposition refuses unreviewed archives, graphs and findings", () => {
  const changes = [
    ({ release }) => {
      release.archives[0].files = [];
    },
    ({ release }) => {
      release.archives[0].integrity = "sha512-other";
    },
    ({ lock }) => {
      lock.packages["node_modules/katex"].version = "0.16.46";
    },
    ({ lock }) => {
      lock.packages["node_modules/katex"].integrity = "sha512-other";
    },
    ({ lock }) => {
      lock.packages["node_modules/micromark-extension-math"].integrity =
        "sha512-other";
    },
    ({ lock }) => {
      lock.packages[""].dependencies.katex = "0.16.47";
    },
    ({ lock }) => {
      lock.packages["node_modules/other/node_modules/katex"] =
        lock.packages["node_modules/katex"];
    },
    ({ audit }) => {
      audit.vulnerabilities.katex.via[0].url =
        "https://github.com/advisories/another";
    },
    ({ audit }) => {
      audit.vulnerabilities.katex.nodes.push("node_modules/another");
    },
    ({ audit }) => {
      audit.vulnerabilities[product].via.push("picomatch");
    },
    ({ audit }) => {
      audit.vulnerabilities.picomatch = { name: "picomatch", severity: "high" };
    },
    ({ audit }) => {
      audit.metadata.vulnerabilities.high = 1;
    },
  ];
  for (const change of changes) {
    const input = katexRecipient();
    change(input);
    assert.throws(() => verifyRecipientAudit(input.audit, input));
  }
});

const analyses = () =>
  ["actions", "javascript-typescript", "python"].map((language, index) => ({
    id: 100 + index,
    ref: "refs/heads/main",
    commit_sha: source,
    analysis_key: ".github/workflows/release-qualification.yml:codeql",
    category: `/language:${language}`,
    tool: { name: "CodeQL", version: "2.27.2" },
    error: "",
    warning: "",
    rules_count: 43,
    results_count: 0,
    environment: JSON.stringify({ language, "build-mode": "none" }),
  }));

test("fresh admission audits retained original locks, preserves native audit outputs and refuses a substituted lock", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "release-security-refresh-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const qualified = {
    source,
    manifestSha256: "a".repeat(64),
    candidate: { matrix: { os: ["windows-2025", "ubuntu-26.04"] } },
    evidence: {},
  };
  writeFileSync(
    join(directory, "codeql-analyses.json"),
    JSON.stringify(analyses()),
  );
  for (const platform of qualified.candidate.matrix.os)
    for (const layout of ["root", "isolated"]) {
      const name = `public-recipient-${platform}-${layout}-package-lock.json`,
        bytes = Buffer.from(
          JSON.stringify({
            lockfileVersion: 3,
            packages: { "": { name: "original-recipient", version: "1.0.0" } },
          }),
        );
      writeFileSync(join(directory, name), bytes);
      qualified.evidence[name] = hash(bytes);
    }
  let calls = 0;
  const options = {
    gh: () => "[[]]",
    command: (args) => {
      calls++;
      assert.ok(
        args.includes("--package-lock-only") &&
          args.includes("--ignore-scripts"),
      );
      return JSON.stringify({
        auditReportVersion: 2,
        metadata: { vulnerabilities: { total: 0 } },
        vulnerabilities: {},
      });
    },
  };
  const refreshed = refreshReleaseSecurity(qualified, directory, options);
  assert.equal(calls, 4);
  assert.equal(refreshed.audits.length, 4);
  for (const record of refreshed.audits)
    assert.equal(record.audit.metadata.vulnerabilities.total, 0);
  writeFileSync(
    join(directory, Object.keys(qualified.evidence)[0]),
    "substituted",
  );
  calls = 0;
  assert.throws(
    () => refreshReleaseSecurity(qualified, directory, options),
    /lock changed/u,
  );
  assert.equal(calls, 0);
});

test("fresh candidates retain their producer lock across a changed controller", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "release-source-lock-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const original = Buffer.from('{"lockfileVersion":3,"packages":{"":{}}}\n');
  const release = { source: { head: source, lockSha256: hash(original) } };
  writeFileSync(join(directory, "build-package-lock.json"), original);
  assert.deepEqual(
    qualifiedProducerLock(release, directory, {
      readSourceLock: () => {
        throw new Error("Controller source must not be audited");
      },
    }),
    original,
  );
  writeFileSync(join(directory, "build-package-lock.json"), "substituted");
  assert.throws(
    () =>
      qualifiedProducerLock(release, directory, {
        readSourceLock: () => original,
      }),
    /producer lock/u,
  );
});

test("historical fresh candidates acquire the exact qualified source lock and reject substitutions", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "release-historical-lock-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const original = Buffer.from('{"lockfileVersion":3,"packages":{"":{}}}\n');
  const release = { source: { head: source, lockSha256: hash(original) } };
  let selected;
  assert.deepEqual(
    qualifiedProducerLock(release, directory, {
      readSourceLock: (commit) => {
        selected = commit;
        return original;
      },
    }),
    original,
  );
  assert.equal(selected, source);
  assert.throws(
    () =>
      qualifiedProducerLock(release, directory, {
        readSourceLock: () => Buffer.from("controller lock"),
      }),
    /producer lock/u,
  );
});

test("a prior source's successful CodeQL analysis cannot qualify this release", () => {
  const provider = analyses();
  assert.equal(verifyCodeqlAnalyses(provider, source).length, 3);
  provider[1].commit_sha = "b".repeat(40);
  assert.throws(() => verifyCodeqlAnalyses(provider, source), /CodeQL/u);
});

test("reused CodeQL keeps the original PR ref, CI workflow and producing execution", () => {
  const provider = analyses().map((analysis) => ({
    ...analysis,
    ref: "refs/pull/17/merge",
    analysis_key: ".github/workflows/ci.yml:codeql",
    created_at: "2026-11-16T10:02:00Z",
  }));
  const authority = {
    ref: "refs/pull/17/merge",
    workflow: ".github/workflows/ci.yml",
    executions: ["actions", "javascript-typescript", "python"].map(
      (language) => ({
        job: {
          name: `CodeQL / Scan ${language}`,
          started_at: "2026-11-16T10:00:00Z",
          completed_at: "2026-11-16T10:05:00Z",
        },
      }),
    ),
  };
  assert.equal(verifyCodeqlAnalyses(provider, source, authority).length, 3);
  assert.throws(() => verifyCodeqlAnalyses(provider, source));
  provider[0].created_at = "2026-11-16T10:06:00Z";
  assert.throws(
    () => verifyCodeqlAnalyses(provider, source, authority),
    /producing execution/u,
  );
});

test("failed newer exact-source scans cannot be hidden by successful older analyses", () => {
  const provider = analyses();
  provider.unshift({
    ...provider[0],
    id: 200,
    error: "query execution failed",
  });
  assert.throws(() => verifyCodeqlAnalyses(provider, source), /failed/u);
});

test("recipient audits fail closed on low-severity findings, incomplete output and misleading totals", () => {
  const clean = {
    auditReportVersion: 2,
    metadata: { vulnerabilities: { total: 0 } },
    vulnerabilities: {},
  };
  verifyRecipientAudit(clean);
  for (const changed of [
    { ...clean, error: { code: "ENOAUDIT" } },
    { ...clean, metadata: { vulnerabilities: { total: 1 } } },
    { ...clean, vulnerabilities: { katex: { severity: "low" } } },
    { ...clean, auditReportVersion: undefined },
  ])
    assert.throws(() => verifyRecipientAudit(changed));
});

test("CodeQL query provenance must agree with native analysis and contain an exact query pack", () => {
  const analysis = {
    category: "/language:python",
    tool: { version: "2.27.2" },
    rules_count: 1,
    results_count: 0,
  };
  const sarif = {
    version: "2.1.0",
    runs: [
      {
        automationDetails: { id: "/language:python/" },
        tool: {
          driver: { name: "CodeQL", semanticVersion: "2.27.2", rules: [] },
          extensions: [
            {
              name: "codeql/python-queries",
              semanticVersion: "1.8.12+source",
              rules: [{ id: "py/path-injection" }],
            },
          ],
        },
      },
    ],
  };
  assert.deepEqual(verifyCodeqlSarif(sarif, analysis).rules, [
    "py/path-injection",
  ]);
  // Current-main alert state is irrelevant, including later fixes or dismissals.
  sarif.runs[0].results = [
    { ruleId: "py/path-injection", suppressions: [{ kind: "external" }] },
  ];
  assert.throws(
    () => verifyCodeqlSarif(sarif, analysis),
    /findings block release/u,
  );
  sarif.runs[0].results = [];
  for (const results_count of [1, undefined, -1, "0"])
    assert.throws(() =>
      verifyCodeqlSarif(sarif, { ...analysis, results_count }),
    );
  sarif.runs[0].tool.extensions[0].rules = [];
  assert.throws(() => verifyCodeqlSarif(sarif, analysis), /inventory/u);
});

test("exact-source result counts block release even when later main is clean", () => {
  for (const count of [1, undefined, -1, "0"]) {
    const provider = analyses();
    provider[0].results_count = count;
    assert.throws(
      () => verifyCodeqlAnalyses(provider, source),
      /findings block release/u,
    );
  }
});
