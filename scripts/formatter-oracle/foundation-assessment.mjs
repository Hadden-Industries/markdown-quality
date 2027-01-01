// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from "node:url";
import { isUtf8 } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { native } from "../commands.js";
import {
  foundationCases,
  gradePublicObservation,
  oracleLogicalPath,
} from "../formatter-oracle-contract.mjs";
import { assessOracleRun } from "./assessment.mjs";
import { sourceObservation } from "./consumer-observation.mjs";
import { foundationIdentity } from "./foundation-subject.mjs";
import { gradeRawMeasurement } from "./historical-sensitivity.mjs";
import {
  admitObservationBatch,
  decodeObservationLine,
} from "./observation-batch.mjs";
import { measureOracleRanges } from "./ranges.mjs";

const sourceWorker = fileURLToPath(
  new URL("./foundation-observation-worker.mjs", import.meta.url),
);
const rawObligations = [
  "exact-output",
  "convergence",
  "check-would-reformat",
  "check-format-agreement",
  "meaning",
  "check-diagnostics",
  "repeat-target",
  "repeat-would-reformat",
  "repeat-format-agreement",
  "repeat-diagnostics",
];
const sdkObligations = ["check", "format", "repeat", "recheck"]
  .flatMap((pass) =>
    ["bytes", "diagnostics", "exit", "errors", "writes"].map(
      (kind) => pass + "-" + kind,
    ),
  )
  .concat(["format-proposal", "repeat-proposal", "repeat-target"]);
const repeatFacts = new Set([
  "repeat-diagnostics",
  "repeat-exit",
  "repeat-target",
  "recheck-diagnostics",
  "recheck-exit",
]);

export function readFoundationSource(root, mode, item) {
  const { context } = sourceObservation(root);
  const expected = {
    identity: foundationIdentity(mode, item, context.configuration),
    keys: ["raw", "coordinator", "sdk", "cli"],
  };
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(name),
    ),
  );
  let response;
  try {
    response = decodeObservationLine(
      native(process.execPath, [sourceWorker, mode, item.id], {
        cwd: root,
        env,
        timeout: 30_000,
        maxBuffer: 8_388_608,
      }),
    );
  } catch (error) {
    return {
      status: "incomplete",
      reason: "worker-output",
      exitCode: error.status ?? null,
    };
  }
  const batch = admitObservationBatch(response?.batch, expected, 0);
  if (batch.status !== "complete") return batch;
  return {
    status: "complete",
    context,
    identity: expected.identity,
    measures: Object.fromEntries(
      batch.records.map(({ key, observation }) => [key, observation]),
    ),
  };
}

function measuredStatus(complete, correct) {
  if (!complete) return "unavailable";
  return correct ? "pass" : "fail";
}

function foundationRanges(item, measures) {
  const dollar = item.input.indexOf("$");
  if (item.id !== "E/01" || dollar < 0) return [];
  const end = item.input.lastIndexOf("$") + 1;
  const approved = item.target.slice(dollar, end);
  return [
    ["raw", measures.raw.first?.output],
    ["coordinator", measures.coordinator.output],
    ...measures.coordinator.observed.flatMap(
      ({ prepared, restored }, index) => [
        ["prepared-" + index, prepared],
        ["restored-" + index, restored],
      ],
    ),
    ["sdk", measures.sdk.format?.output],
  ].map(([stage, output]) => {
    const ranges =
      typeof output === "string"
        ? measureOracleRanges(item.input, output, [
            { id: "expression", kind: "literal", start: dollar, end },
          ])
        : { aligned: false };
    return {
      stage,
      aligns: ranges.aligned,
      preservesLiteral: ranges.ranges?.[0]?.bytes === approved,
    };
  });
}

/** Separate the SDK-only historical error from the passing raw observation. */
export function assessFoundationCase(mode, item, historical, source) {
  if (source.status !== "complete")
    return { status: "incomplete", exitCode: 2, source };
  if (
    !historical.raw.complete ||
    !historical.sdk.complete ||
    !historical.reference.complete
  )
    return { status: "incomplete", exitCode: 2, reason: "historical-control" };
  if (!foundationCases.some((approved) => isDeepStrictEqual(approved, item)))
    return {
      status: "incomplete",
      exitCode: 2,
      reason: "unapproved-foundation-expectation",
    };
  const { context, measures } = source;
  const expected = foundationIdentity(mode, item, context.configuration);
  if (!isDeepStrictEqual(source.identity, expected))
    return { status: "incomplete", exitCode: 2, reason: "source-identity" };
  const observations = measures.coordinator?.observed;
  if (
    !observations?.length ||
    observations.some(({ prepared, masked, proposed, restored }) =>
      [prepared, masked, proposed, restored].some(
        (text) => typeof text !== "string",
      ),
    )
  )
    return {
      status: "incomplete",
      exitCode: 2,
      reason: "coordinator-observations",
    };
  const liveRaw = gradeRawMeasurement(item, measures.raw);
  const liveSdk = gradePublicObservation(item, measures.sdk, context);
  const liveCli = measures.cli;
  const sdkFormat = measures.sdk.format;
  const cliBytes =
    typeof liveCli?.outputBase64 === "string"
      ? Buffer.from(liveCli.outputBase64, "base64")
      : null;
  const cliComplete =
    liveCli?.status === "completed" &&
    [0, 1].includes(liveCli.exitCode) &&
    liveCli.path === oracleLogicalPath &&
    cliBytes !== null &&
    cliBytes.toString("base64") === liveCli.outputBase64 &&
    isUtf8(cliBytes) &&
    (liveCli.exitCode === 0 || cliBytes.length === 0);
  const checks = [
    {
      stage: "raw",
      properties: rawObligations,
      candidate: liveRaw,
      references: { "checkout-snapper": historical.reference },
    },
    {
      stage: "sdk",
      properties: sdkObligations,
      candidate: liveSdk,
      references: {},
    },
  ];
  const obligations = [];
  const records = [];
  // The archived failing SDK calibrates the sensitivity detector. The
  // approved current foundation cases protect the already achieved gains.
  for (const { stage, properties, candidate, references } of checks) {
    for (const property of properties) {
      const id = item.id + "/" + stage + "/" + property;
      obligations.push({
        id,
        prior: true,
        mandatory: true,
        references: Object.keys(references),
      });
      for (const [role, grade] of Object.entries({
        candidate,
        ...references,
      })) {
        records.push({
          id,
          role,
          status: measuredStatus(
            grade.complete &&
              (stage !== "sdk" ||
                grade.knownRepeatInput ||
                !repeatFacts.has(property)),
            !grade.failures.includes(property),
          ),
        });
      }
    }
  }
  const stageEvidence = {
    raw: liveRaw,
    sdk: liveSdk,
    coordinator: {
      matches: measures.coordinator.output === item.target,
      restored: measures.coordinator.observed.map(({ prepared, restored }) => ({
        prepared,
        restored,
      })),
    },
    cli: {
      complete: cliComplete,
      agreesWithSdk:
        cliComplete &&
        sdkFormat?.status === "completed" &&
        sdkFormat.exitCode === liveCli.exitCode &&
        sdkFormat.path === liveCli.path &&
        (liveCli.exitCode === 1 ||
          (typeof sdkFormat.output === "string" &&
            cliBytes.equals(Buffer.from(sdkFormat.output)))),
    },
    ranges: foundationRanges(item, measures),
  };
  const assessed = assessOracleRun({
    mode,
    obligations,
    records,
    parentObserved: false,
  });
  const missing = assessed.exitCode === 2 || !stageEvidence.cli.complete;
  const preserved =
    stageEvidence.coordinator.matches &&
    stageEvidence.cli.agreesWithSdk &&
    stageEvidence.ranges.every(({ preservesLiteral }) => preservesLiteral);
  const passing = assessed.exitCode === 0 && preserved;
  return {
    status: missing ? "incomplete" : passing ? "pass" : "adverse",
    exitCode: missing ? 2 : Number(!passing),
    assessment: assessed,
    parentComparison: "unavailable",
    historicalControl: {
      rawFailures: historical.raw.failures,
      sdkFailures: historical.sdk.failures,
      ungradedRepeat:
        historical.sdk.knownRepeatInput === false ? [...repeatFacts] : [],
    },
    stageEvidence,
  };
}
