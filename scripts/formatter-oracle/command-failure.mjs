// SPDX-License-Identifier: AGPL-3.0-only
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const incomplete = '{"complete":false,"error":"Generator or replay failed"}';

function display(value) {
  const type = typeof value;
  if (["string", "number", "bigint", "boolean", "symbol"].includes(type))
    return String(value);
}

function describeCause(value) {
  if (value instanceof Error)
    return {
      type: display(value.name) ?? "Error",
      message: display(value.message),
    };
  if (value === null) return { type: "null", value: null };
  const type = typeof value;
  return {
    type,
    value: type === "boolean" ? value : display(value),
  };
}

/** Build the complete failure line before writing any stdout bytes. */
function oracleCommandFailure(error) {
  try {
    const failure = describeCause(error);
    let cause = failure.message === undefined ? failure : undefined;
    if (error instanceof Error && Object.hasOwn(error, "cause"))
      cause = describeCause(error.cause);
    return JSON.stringify({
      complete: false,
      error: failure.message ?? "Generator or replay failed",
      cause,
    });
  } catch {
    // Error fields can have getters. This fallback does not read the error.
    return incomplete;
  }
}

function deliverResult(line) {
  const output = process.stdout;
  return new Promise((resolve) => {
    const failed = () => resolve(false);
    output.once("error", failed);
    try {
      output.write(line + "\n", (error) => {
        if (!error) output.off("error", failed);
        resolve(!error);
      });
    } catch {
      output.off("error", failed);
      resolve(false);
    }
  });
}

const entryClaims = Symbol.for(
  "markdown-quality.formatter-oracle.entry-claims",
);

/** Claim a physical CLI once, even when Node preloads it under another URL. */
function claimEntrypoint({ main, url }) {
  if (
    !process.argv[1] ||
    process.execArgv.some((flag) => flag === "-c" || flag === "--check") ||
    hasEvaluatedSource(process.execArgv)
  )
    return false;
  try {
    const moduleUrl = new URL(url);
    if (moduleUrl.search || moduleUrl.hash) return false;
    // The native resolver removes Windows extended-path aliases.
    const executable = realpathSync.native(process.argv[1]);
    // Node can load a separate helper instance under another path spelling.
    const claimedEntries = (globalThis[entryClaims] ??= new Set());
    if (
      (!main && executable !== realpathSync.native(fileURLToPath(moduleUrl))) ||
      claimedEntries.has(executable)
    )
      return false;
    claimedEntries.add(executable);
    return true;
  } catch {
    return false;
  }
}

function hasEvaluatedSource(args) {
  return args.some((flag, index) => {
    if (/^(?:-[pe]*e[pe]*|--eval)(?:=|$)/u.test(flag)) return true;
    const operand = args[index + 1];
    return (
      (flag === "-p" || flag === "--print") &&
      operand !== undefined &&
      !operand.startsWith("-")
    );
  });
}

export async function runOracleCli(meta, observe) {
  if (!claimEntrypoint(meta)) return;
  process.exitCode = 2;
  let line, resultCode;
  try {
    const { report, exitCode } = await observe();
    line = JSON.stringify(report);
    resultCode = exitCode;
  } catch (error) {
    line = oracleCommandFailure(error);
    resultCode = 2;
  }
  if (await deliverResult(line)) process.exitCode = resultCode;
}
