// Compile-only consumer fixtures for polling.
// Run with `pnpm run test:types` after building; nothing here is executed.
import {
  createClient,
  eventually,
  lightyAssert,
  type EventuallyOptions,
  type RequestResult,
} from "@azeljkovic/lighty";

interface Job {
  state: "running" | "done";
}

const client = createClient({ baseUrl: "https://example.test" });

// The return type is the callback's awaited value.
const job: RequestResult<Job> = await lightyAssert.eventually(
  async (signal) => {
    const result = await client.getRequest<Job>("/jobs/42", { signal });
    lightyAssert.bodyContains(result, { state: "done" });
    return result;
  },
  { timeoutMs: 5_000, intervalMs: 100 },
);
const count: number = await eventually(() => 1, { timeoutMs: 1_000 });
const mixed: number = await eventually(
  (signal) => (signal.aborted ? 1 : Promise.resolve(2)),
  { timeoutMs: 1_000 },
);
const nothing: void = await eventually(() => {}, { timeoutMs: 1_000 });
void [job, count, mixed, nothing];

const options: EventuallyOptions = {
  timeoutMs: 1_000,
  signal: AbortSignal.timeout(500),
};
await eventually(() => {}, options);

// @ts-expect-error -- timeoutMs is required
await eventually(() => {}, { intervalMs: 100 });

// @ts-expect-error -- the options are required
await eventually(() => {});

// @ts-expect-error -- a promise cannot be repeated; pass a function
await eventually(client.getRequest("/jobs/42"), { timeoutMs: 1_000 });

// @ts-expect-error -- pass the controller's signal, not the controller
await eventually(() => {}, { timeoutMs: 1, signal: new AbortController() });

// @ts-expect-error -- the promise must be awaited before using the value
const notAwaited: number = eventually(() => 1, { timeoutMs: 1_000 });
void notAwaited;
