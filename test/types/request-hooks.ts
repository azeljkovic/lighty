// Compile-only consumer fixtures for request hook types. Run with
// `pnpm run test:types` after building; nothing here is executed.
import {
  HttpRequestError,
  ResponseParserError,
  createClient,
  customRequest,
  getRequest,
  postRequest,
  type AfterResponseContext,
  type AfterResponseHook,
  type BeforeRequestContext,
  type BeforeRequestHook,
} from "@azeljkovic/lighty";

interface User {
  id: number;
}

declare function fetchToken(signal: AbortSignal | undefined): Promise<string>;

const authenticate: BeforeRequestHook = async ({ url, headers, signal }) => {
  if (url.origin === "https://api.example.test") {
    headers.set("authorization", `Bearer ${await fetchToken(signal)}`);
  }
};
const timings: number[] = [];
const recordTiming: AfterResponseHook = ({ request, status, durationMs }) => {
  timings.push(durationMs);
  console.log(request.method, request.url, status);
};

const client = createClient({
  beforeRequest: [authenticate],
  afterResponse: [recordTiming],
});

// Hooks do not affect the inferred response types.
const user = await client.getRequest<User>("/users/1", {
  beforeRequest: [({ headers }) => headers.set("x-trace", "1")],
  afterResponse: [async ({ headers }) => console.log(headers["x-trace"])],
});
const id: number = user.data.id;
void id;

// Read-only arrays are accepted.
const shared = [authenticate] as const;
await postRequest("https://api.example.test/users", { beforeRequest: shared });
await customRequest({
  method: "GET",
  url: "https://api.example.test/users",
  beforeRequest: shared,
});

declare const before: BeforeRequestContext;
declare const after: AfterResponseContext;
declare const error: unknown;

if (error instanceof HttpRequestError || error instanceof ResponseParserError) {
  const hookError: unknown = error.afterResponseError;
  void hookError;
}

// @ts-expect-error -- only the headers can be changed, not replaced
before.headers = new Headers();
// @ts-expect-error -- the method is read-only
before.method = "DELETE";
// @ts-expect-error -- response headers are read-only
after.headers["x-trace"] = "2";
// @ts-expect-error -- the status is read-only
after.status = 200;
// @ts-expect-error -- the body is not exposed
void after.body;
// @ts-expect-error -- the raw response is not exposed
void after.response;

await getRequest("https://api.example.test/users", {
  // @ts-expect-error -- hooks are passed as an array
  beforeRequest: authenticate,
});
await getRequest("https://api.example.test/users", {
  // @ts-expect-error -- returned headers would be ignored, so change them in place
  beforeRequest: [() => new Headers()],
});
