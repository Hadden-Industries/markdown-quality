// SPDX-License-Identifier: AGPL-3.0-only
/** Always-run read-only observations after public qualification, including a failed direct-latest matrix. */
import { appendFileSync, writeFileSync } from "node:fs";
import { native } from "./commands.js";
import { corePackage, repository } from "./release-identity.js";
import { fileURLToPath } from "node:url";
import { releaseContract } from "./release-coordinates.js";
import { readPackageTags } from "./release-labels.js";

export function observeReleaseDefaults({
  version,
  needs,
  readTags = readPackageTags,
  readGithub = (deadline) =>
    JSON.parse(
      native("gh", ["api", `repos/${repository}/releases/latest`], {
        timeout: Math.max(1, deadline - performance.now()),
      }),
    ),
}) {
  const packages = version
    ? Object.values(releaseContract(version).members)
    : [corePackage];
  const report = {
    kind: "observed-defaults-only",
    qualified: false,
    qualificationJobs: needs,
    observedAt: new Date().toISOString(),
    npm: {},
    ...(version
      ? { subjectVersion: version }
      : {
          npmObservation:
            "Release family unknown. Observed the shared core only.",
        }),
  };
  const deadline = performance.now() + 120000;
  for (const name of packages) {
    try {
      report.npm[name] = readTags(name, { deadline, allowAbsentPackage: true });
    } catch (error) {
      report.npm[name] = {
        observation: "unconfirmed",
        code: error.code ?? null,
        httpStatus: error.httpStatus ?? null,
      };
    }
  }
  try {
    report.githubLatest = readGithub(deadline);
  } catch (error) {
    report.githubLatest = {
      observation: "unconfirmed",
      httpStatus: error.httpStatus ?? null,
    };
  }
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = observeReleaseDefaults({
    version: process.env.QUALIFIED_RELEASE_VERSION,
    needs: JSON.parse(process.env.NEEDS_JSON),
  });
  writeFileSync(
    "observed-defaults.json",
    JSON.stringify(report, null, 2) + "\n",
    { flag: "wx" },
  );
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Observed public defaults after qualification\n\nThese read-only observations do not establish release qualification. A historical native approval may have moved defaults. Check the original stage journals and this attempt's results before recovery.\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`,
  );
}
