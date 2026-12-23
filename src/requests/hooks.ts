import type { AfterResponseContext, BeforeRequestContext } from "./types.js";

type Hook<TContext> = (context: TContext) => void | Promise<void>;

/** The first `afterResponse` failure. Wrapped because hooks can throw any value. */
export interface HookFailure {
  error: unknown;
}

/**
 * Joins hook lists in order, skipping omitted ones. The copy keeps a running
 * request unaffected by later changes to the caller's arrays.
 */
export function mergeHooks<TContext>(
  name: "beforeRequest" | "afterResponse",
  ...lists: Array<readonly Hook<TContext>[] | undefined>
): Hook<TContext>[] {
  return lists.flatMap((hooks) => {
    if (hooks === undefined) {
      return [];
    }

    if (
      !Array.isArray(hooks) ||
      !hooks.every((hook) => typeof hook === "function")
    ) {
      throw new TypeError(`${name} must be an array of functions`);
    }

    return hooks as readonly Hook<TContext>[];
  });
}

/**
 * Runs the hooks one after another on a fresh `Headers` object and returns the
 * resulting headers. A failing hook or an abort rejects, and a hook that is
 * still pending when the signal aborts can no longer affect the request.
 */
export async function runBeforeRequestHooks(
  hooks: readonly Hook<BeforeRequestContext>[],
  request: Omit<BeforeRequestContext, "headers"> & {
    headers: Record<string, string>;
  },
): Promise<Record<string, string>> {
  if (hooks.length === 0) {
    return request.headers;
  }

  const { method, url, signal } = request;
  const headers = new Headers(request.headers);

  for (const hook of hooks) {
    await runUnlessAborted(
      // Each hook gets its own URL, so changing it has no effect.
      async () =>
        hook(Object.freeze({ method, url: new URL(url), headers, signal })),
      signal,
    );
  }

  return toHeaderRecord(headers, Object.keys(request.headers));
}

/**
 * Runs the hooks one after another and stops at the first failure. The failure
 * is returned rather than thrown so the caller can decide whether an HTTP or
 * parser error takes precedence.
 */
export async function runAfterResponseHooks(
  hooks: readonly Hook<AfterResponseContext>[],
  createContext: () => AfterResponseContext,
): Promise<HookFailure | undefined> {
  if (hooks.length === 0) {
    return undefined;
  }

  const { request, headers, ...rest } = createContext();
  const context = Object.freeze({
    ...rest,
    request: Object.freeze({ ...request }),
    headers: Object.freeze({ ...headers }),
  });

  try {
    for (const hook of hooks) {
      await hook(context);
    }
  } catch (error) {
    return { error };
  }

  return undefined;
}

async function runUnlessAborted(
  run: () => Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) {
    return run();
  }

  signal.throwIfAborted();

  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
  });
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    await Promise.race([run(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }

  signal.throwIfAborted();
}

/** Copies headers to a record, keeping the original casing of known names. */
function toHeaderRecord(
  headers: Headers,
  originalNames: readonly string[],
): Record<string, string> {
  const names = new Map(
    originalNames.map((name) => [name.toLowerCase(), name]),
  );

  return Object.fromEntries(
    Array.from(headers, ([name, value]) => [names.get(name) ?? name, value]),
  );
}
