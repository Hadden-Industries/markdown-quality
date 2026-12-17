// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import {
  oracleLogicalPath,
  oracleRequestId,
  oracleRunContext,
  projectLogicalObservation,
} from "../formatter-oracle-contract.mjs";
import { loadConfiguration } from "../../src/configuration.js";
import { resolveEngineTool } from "../../src/engine-identity.js";
import { prepareFormattedDocument } from "../../src/formatting.js";
import { processLogicalDocument } from "../../src/quality.js";
import { createSentenceRuntime } from "../../src/sentence-runtime.js";
import { decodeObservationLine } from "./observation-batch.mjs";

const passes = [
  ["check", "check"],
  ["format", "format"],
  ["repeat", "format"],
  ["recheck", "check"],
];

/** Source observer. An installed consumer needs its own independently admitted subject. */
export const probeConfiguration =
  "test/fixtures/formatter-oracle/probe-configuration.json";

export function sourceObservation(root) {
  const config = probeConfiguration;
  const configuration = loadConfiguration({ root, config });
  const context = oracleRunContext(configuration);
  const runtime = createSentenceRuntime(
    resolveEngineTool(),
    configuration.config,
  );
  const limits = configuration.config.analyzerLimits;
  const path = oracleLogicalPath;

  async function observeRaw(item) {
    const { observeFormatterStage } = await import("../compare-formatters.mjs");
    return observeFormatterStage(
      { ...item, stage: "sentence", expected: { output: item.target } },
      (input) => ({
        ...runtime.check(input, limits, limits.maxSentenceFormatterOutputBytes)
          .report,
        output: runtime.format(input, limits),
      }),
    );
  }

  async function observeCoordinator(input) {
    const observed = [];
    const instrumented = {
      identity: runtime.identity,
      admitsPrecheck: () => false,
      format(text, budget, memo, html, restore, endings) {
        const proposed = runtime.format(
          text,
          budget,
          memo,
          html,
          restore,
          endings,
        );
        observed.push({
          prepared: restore(text),
          masked: text,
          proposed,
          restored: restore(proposed),
        });
        return proposed;
      },
    };
    const { output } = await prepareFormattedDocument(
      input,
      configuration,
      instrumented,
    );
    return { input, output, observed };
  }

  async function observeLogical(item) {
    if (lstatSync(resolve(root, path), { throwIfNoEntry: false }))
      throw new Error(
        "Oracle logical input conflicts with a physical document",
      );
    const observations = {};
    for (const [pass, mode] of passes) {
      const input =
        pass === "check" || pass === "format"
          ? item.input
          : observations.format.output;
      if (typeof input !== "string") break;
      const requestId = oracleRequestId(item, pass);
      const report = await processLogicalDocument({
        root,
        config,
        path,
        mode,
        requestId,
        content: Buffer.from(input),
      });
      observations[pass] = projectLogicalObservation(report, {
        ...context,
        path,
        input,
        mode,
        requestId,
      });
      if (observations[pass].status !== "completed") break;
    }
    return observations;
  }

  return { context, observeRaw, observeCoordinator, observeLogical };
}

/** Observe the real CLI logical envelope without selecting or writing a file. */
export function observeLogicalCli({ executable, script, root, item }) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NODE_OPTIONS|NODE_TEST_CONTEXT)$/iu.test(name),
    ),
  );
  const path = oracleLogicalPath;
  const requestId = oracleRequestId(item, "format");
  const child = spawnSync(
    executable,
    [
      script,
      "format",
      "--root",
      root,
      "--config",
      probeConfiguration,
      "--json",
      "--stdin-request",
    ],
    {
      cwd: root,
      env,
      input: JSON.stringify({
        path,
        requestId,
        contentBase64: Buffer.from(item.input).toString("base64"),
      }),
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 8_388_608,
      windowsHide: true,
    },
  );
  if (child.error || (child.status !== 0 && child.status !== 1))
    return { status: "unavailable", exitCode: child.status };
  const report = decodeObservationLine(child.stdout);
  if (report?.exitCode !== child.status)
    return { status: "unavailable", exitCode: child.status };
  return { status: "completed", report, path, requestId };
}
