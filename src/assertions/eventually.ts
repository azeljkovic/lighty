import { AssertionError } from "node:assert";
import { runUnlessAborted } from "../requests/internals.js";
import { fail, type FailureDetail } from "./format.js";

const DEFAULT_INTERVAL_MS = 100;
/** Node fires timers with a longer delay immediately. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface EventuallyOptions {
  /** Limit in milliseconds for all attempts and the pauses between them. */
  timeoutMs: number;
  /** Pause in milliseconds after a failed attempt. Defaults to 100. */
  intervalMs?: number;
  /** Stops polling when aborted; `eventually` then rejects with its reason. */
  signal?: AbortSignal;
}

/**
 * Calls `run` until it stops failing assertions and returns its first
 * successful value.
 *
 * Only Node assertion errors are retried. Any other error, such as a failed
 * request or a rejecting parser, is thrown immediately. Attempts never
 * overlap, and each one receives a signal that aborts at the deadline or when
 * the caller aborts. Work that ignores the signal is abandoned, not stopped.
 *
 * `run` is repeated, so create or change state before calling `eventually`.
 */
export async function eventually<TValue>(
  run: (signal: AbortSignal) => TValue | Promise<TValue>,
  options: EventuallyOptions,
): Promise<TValue> {
  if (typeof run !== "function") {
    throw new TypeError("eventually expects a function to call repeatedly");
  }

  // Untyped callers may leave out the options.
  const {
    timeoutMs,
    intervalMs = DEFAULT_INTERVAL_MS,
    signal: callerSignal,
  } = (options ?? {}) as EventuallyOptions;
  validateDelay("timeoutMs", timeoutMs);
  validateDelay("intervalMs", intervalMs);
  callerSignal?.throwIfAborted();

  const startedAt = performance.now();
  const elapsedMs = () => performance.now() - startedAt;
  const timeout = new DOMException(
    `eventually timed out after ${timeoutMs} ms`,
    "TimeoutError",
  );
  const controller = new AbortController();
  const { signal } = controller;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  const deadline = setTimeout(() => controller.abort(timeout), timeoutMs);

  let attempts = 0;
  let isRunning = false;
  let lastFailure: AssertionError | undefined;

  try {
    for (;;) {
      attempts += 1;
      isRunning = true;

      try {
        return await runUnlessAborted(async () => run(signal), signal);
      } catch (error) {
        if (!(error instanceof AssertionError)) {
          throw error;
        }
        lastFailure = error;
      }

      isRunning = false;
      await pause(intervalMs, signal);

      // The pause can end at the deadline, or after it if the event loop was
      // blocked, before the deadline's own timer has fired.
      if (elapsedMs() >= timeoutMs) {
        throw timeout;
      }
    }
  } catch (error) {
    if (error !== timeout) {
      throw error;
    }

    return fail(
      { assertion: "eventually", stackStartFn: eventually, target: undefined },
      () =>
        describeTimeout({
          timeoutMs,
          elapsedMs: elapsedMs(),
          attempts,
          isRunning,
          lastFailure,
        }),
    );
  } finally {
    clearTimeout(deadline);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

function validateDelay(name: string, value: unknown) {
  if (typeof value !== "number" || !(value > 0 && value <= MAX_TIMER_MS)) {
    throw new TypeError(
      `${name} must be a positive number of milliseconds, at most ${MAX_TIMER_MS}`,
    );
  }
}

/** Waits for `delayMs`, or rejects as soon as the signal aborts. */
async function pause(delayMs: number, signal: AbortSignal) {
  let timer: NodeJS.Timeout | undefined;

  try {
    await runUnlessAborted(
      () =>
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, delayMs);
        }),
      signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

function describeTimeout(state: {
  timeoutMs: number;
  elapsedMs: number;
  attempts: number;
  isRunning: boolean;
  lastFailure: AssertionError | undefined;
}): FailureDetail {
  const attempts = `${state.attempts} ${state.attempts === 1 ? "attempt" : "attempts"}`;
  const running = state.isRunning ? ", the last still running" : "";
  const message = `No attempt succeeded within ${state.timeoutMs} ms; made ${attempts} in ${Math.round(state.elapsedMs)} ms${running}`;

  if (!state.lastFailure) {
    return { message, operator: "eventually" };
  }

  return {
    message: `${message}\nLast failed assertion:\n${state.lastFailure.message}`,
    operator: "eventually",
    cause: state.lastFailure,
  };
}
