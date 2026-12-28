// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from Hadden Industries JSON Quality v2.0.0 src/execution-deadline.js.
// Keep this independent of operational imports: failure delivery also uses it.

/** Own an admitted duration from its original start. Timers interrupt waits,
 * while synchronous producers sample the same elapsed clock before effects. */
export function createDeadline(
  maximum,
  failure,
  began = performance.now(),
  controller = new AbortController(),
) {
  const { signal } = controller;
  let timer;
  const dispose = () => clearTimeout(timer);
  function abort(reason) {
    dispose();
    controller.abort(reason);
  }
  function sample() {
    const left = maximum - (performance.now() - began);
    if (left <= 0) abort(failure());
    return Math.ceil(left);
  }
  function remaining() {
    signal.throwIfAborted();
    if (maximum === null) return null;
    const left = sample();
    signal.throwIfAborted();
    return left;
  }
  // Long finite durations need multiple slices to avoid Node's 1 ms fallback.
  function tick() {
    const left = sample();
    if (!signal.aborted) timer = setTimeout(tick, Math.min(left, 2147483647));
  }
  if (maximum !== null) tick();
  return { signal, abort, remaining, dispose };
}

/** Synchronous subprocesses block timers. Cap the local wait by the
 * invocation's remaining budget, including when the local limit is null. */
export function synchronousTimeout(timeout, checkpoint) {
  const remaining = checkpoint?.();
  return remaining == null
    ? (timeout ?? 0)
    : Math.min(remaining, timeout ?? Infinity);
}

/** Restore only cancellation owned by this invocation, never an unrelated fault. */
export function cancellationCause(signal, error) {
  return signal?.aborted && error?.code === "CANCELLED" ? signal.reason : error;
}
