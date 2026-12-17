// SPDX-License-Identifier: AGPL-3.0-only
import { isEntrypoint } from "../../src/cli-admission.js";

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

/** Enter through the same physical file even when invoked via a link. */
export async function runOracleCli(url, observe) {
  if (!isEntrypoint(url)) return;
  try {
    const { report, exitCode } = await observe();
    console.log(JSON.stringify(report));
    process.exitCode = exitCode;
  } catch (error) {
    process.exitCode = 2;
    console.log(oracleCommandFailure(error));
  }
}
