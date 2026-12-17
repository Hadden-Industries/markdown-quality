// SPDX-License-Identifier: AGPL-3.0-only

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
export function oracleCommandFailure(error) {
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
