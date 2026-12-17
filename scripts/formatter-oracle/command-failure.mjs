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

/** Enter through the same physical file even when invoked via a link. */
function isEntrypoint({ main, url }) {
  if (main === true) return true;
  if (!process.argv[1] || hasEvaluatedSource(process.execArgv)) return false;
  try {
    // The native resolver removes Windows extended-path aliases.
    return (
      realpathSync.native(process.argv[1]) ===
      realpathSync.native(fileURLToPath(url))
    );
  } catch {
    return false;
  }
}

function hasEvaluatedSource(args) {
  return args.some((flag, index) => {
    if (
      /^(?:-[pe]*e[pe]*|--eval)(?:=|$)/u.test(flag) ||
      /^(?:-p|--print)=/u.test(flag)
    )
      return true;
    const operand = args[index + 1];
    return (
      (flag === "-p" || flag === "--print") &&
      operand !== undefined &&
      !operand.startsWith("-")
    );
  });
}

export async function runOracleCli(meta, observe) {
  if (!isEntrypoint(meta)) return;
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
