# ⚡ lighty

`lighty` is a small ESM HTTP testing library for Node.js. It wraps `fetch` with typed request helpers and pairs the response with assertion helpers for status codes, headers, JSON/text bodies, redirects, and common image payloads.

The library is designed for integration tests written with `node:test`, but the request and assertion helpers can be used from any JavaScript or TypeScript test runner.

## Requirements

- Node.js 24 or newer
- An ESM project, or files that can use `import`

## Installation

```sh
pnpm add @azeljkovic/lighty
```

Use your package manager's equivalent command if you are not using pnpm.

## Quick Start

```js
import { describe, it } from "node:test";
import { createClient, lightyAssert } from "@azeljkovic/lighty";

const client = createClient({
  baseUrl: "https://api.example.test",
  timeoutMs: 5_000,
});

describe("users API", () => {
  it("creates a user", async () => {
    const result = await client.postRequest("/users", {
      params: {
        source: "test",
      },
      body: {
        name: "Ada Lovelace",
        active: true,
      },
    });

    lightyAssert.statusCodeIs(result, 201);
    lightyAssert.headerIncludes(result, "content-type", "application/json");
    lightyAssert.bodyContains(result, {
      name: "Ada Lovelace",
      active: true,
    });
  });
});
```

The request result has this shape:

```ts
interface RequestResult<TResponse = unknown> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  data: TResponse;
  response: Response;
  request?: RequestMetadata; // set by lighty requests
  durationMs?: number; // set by lighty requests
}

interface RequestMetadata {
  method: HttpMethod;
  url: string; // credentials, fragments and sensitive query values removed
}
```

Most assertion helpers accept either the full `RequestResult` or the raw value they assert against. For example, response and header assertions can use a `RequestResult` or a `Response`; body assertions can use a `RequestResult` or the parsed body directly.

The response generic, such as `getRequest<User>()`, is a compile-time type assertion only; it does not validate the server response. Use the optional `responseParser` hook with a parser or a schema-like `{parse(value)}` object when you need runtime validation.

## Exports

```js
import {
  createClient,
  customRequest,
  getRequest,
  postRequest,
  putRequest,
  patchRequest,
  deleteRequest,
  headRequest,
  optionsRequest,
  withServer,
  lightyRequest,
  lightyAssert,
  HttpRequestError,
  InvalidJsonResponseError,
  ResponseParserError,
} from "@azeljkovic/lighty";
```

Request helpers are exported directly and under `lightyRequest`. Assertion helpers are exported directly and under `lightyAssert`.

## Requests

### `createClient(config)`

Creates a client with shared defaults:

```js
import { createClient } from "@azeljkovic/lighty";

const client = createClient({
  baseUrl: "https://api.example.test/v1",
  headers: {
    Authorization: "Bearer test-token",
  },
  timeoutMs: 5_000,
  responseType: "json",
  redirect: "follow",
  logger: "basic",
});

const result = await client.getRequest("/users", {
  params: {
    active: true,
  },
});
```

Client methods:

- `client.customRequest(config)`
- `client.getRequest(url, config?)`
- `client.postRequest(url, config?)`
- `client.putRequest(url, config?)`
- `client.patchRequest(url, config?)`
- `client.deleteRequest(url, config?)`
- `client.headRequest(url, config?)`
- `client.optionsRequest(url, config?)`

Per-request options override client defaults. Headers are merged case-insensitively, and request-level headers win over client-level headers. [Hooks](#request-and-response-hooks) add up: client hooks run first, followed by request hooks. A [cookie jar](#cookies-and-sessions) can only be set on a client.

### Direct Request Helpers

Use direct helpers when you do not need shared defaults:

```js
import { customRequest, getRequest, postRequest } from "@azeljkovic/lighty";

const getResult = await getRequest("https://api.example.test/users", {
  params: {
    active: true,
  },
});

const postResult = await postRequest("https://api.example.test/users", {
  body: {
    name: "Grace Hopper",
  },
});

const customResult = await customRequest({
  method: "PATCH",
  url: "https://api.example.test/users/1",
  body: {
    active: false,
  },
});
```

### Local Servers

`withServer` tests a Node request listener or `node:http` server without managing ports or teardown:

```js
import { lightyAssert, withServer } from "@azeljkovic/lighty";

await withServer(app, async (client) => {
  const result = await client.getRequest("/health");
  lightyAssert.responseIsOk(result);
});
```

It starts the server on a free loopback port, returns the callback's awaited result, and stops the server even if the callback fails. A server that is already listening on a TCP port is used as is and left running.

Await requests and consume or cancel streams inside the callback. Requests that are still open when it settles get 500 ms to finish before their connections are destroyed.

### Request Configuration

```ts
interface RequestConfig<TBody = unknown, TResponse = unknown> {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD";
  url: string;
  headers?: HeadersInit;
  params?: Record<
    string,
    | string
    | number
    | boolean
    | null
    | undefined
    | Array<string | number | boolean>
  >;
  body?: TBody;
  signal?: AbortSignal;
  timeoutMs?: number;
  throwOnHttpError?: boolean;
  responseType?: "json" | "text" | "arrayBuffer" | "blob" | "stream" | "none";
  responseParser?: ResponseParserHook<TResponse>;
  responseParserScope?: "success" | "all"; // default "all"
  redirect?: "error" | "follow" | "manual";
  beforeRequest?: readonly BeforeRequestHook[];
  afterResponse?: readonly AfterResponseHook[];
  logger?: "off" | "basic" | "verbose" | false | RequestLogger;
}
```

For method-specific helpers, `method` and `url` are supplied by the helper. `GET`, `DELETE`, `HEAD`, and `OPTIONS` configs do not accept `body`.

### Query Parameters

`params` are appended to the URL:

```js
await client.getRequest("/anything", {
  params: {
    color: "ultraviolet",
    page: 2,
    tags: ["api", "test"],
    includeDrafts: false,
    ignored: undefined,
  },
});
```

`null` and `undefined` values are skipped. Array values are appended as repeated query parameters.

### Request Bodies

Objects are JSON-stringified and receive `Content-Type: application/json` unless you override that header. Native `fetch` bodies—raw strings, `FormData`, `Blob`, `ArrayBuffer` and typed arrays, `URLSearchParams`, and `ReadableStream`—are passed through unchanged.
Every request also sends `Accept: application/json` unless you override it.

```js
await client.postRequest("/anything", {
  body: {
    color: "green",
    transparent: false,
  },
});

const form = new FormData();
form.append("name", "Ada");
await client.postRequest("/users", { body: form });
```

### Response Parsing

By default, lighty parses responses based on the `content-type` header:

- `application/json` is parsed as JSON.
- `application/octet-stream` is parsed as an `ArrayBuffer`.
- Empty responses return `undefined`.
- Other payloads are returned as text.

You can force a parser with `responseType`:

```js
const textResult = await client.getRequest("/robots.txt", {
  responseType: "text",
});

const imageResult = await client.getRequest("/image/png", {
  responseType: "arrayBuffer",
});

const streamResult = await client.getRequest("/events", {
  responseType: "stream",
});
```

Supported response types are:

- `json`
- `text`
- `arrayBuffer`
- `blob`
- `stream`
- `none`

### HTTP Errors

By default, non-2xx responses are returned as normal `RequestResult` values, so tests can assert their status and body:

```js
const result = await client.getRequest("/missing");

lightyAssert.statusCodeIs(result, 404);
lightyAssert.bodyContains(result, {
  code: "not_found",
});
```

Set `throwOnHttpError: true` when non-2xx responses should throw `HttpRequestError`. The error body is decoded, but `responseParser` never runs on it:

```js
import { HttpRequestError, patchRequest } from "@azeljkovic/lighty";

try {
  await patchRequest("https://api.example.test/users/1", {
    body: {
      email: "",
    },
    throwOnHttpError: true,
  });
} catch (error) {
  if (error instanceof HttpRequestError) {
    console.log(error.status);
    console.log(error.statusText);
    console.log(error.headers);
    console.log(error.body);
    console.log(error.url);
  }
}
```

Invalid JSON responses throw `InvalidJsonResponseError` with status, headers, raw body text, URL, and the original parsing error as `cause`. With `throwOnHttpError: true`, a non-2xx response with malformed JSON throws `HttpRequestError` instead, with the raw text as `body` and the decode error as `cause`.

A `responseParser` that throws or rejects makes the request reject with `ResponseParserError`. It keeps the parser's error as `cause` and names the method, sanitized URL and status.

By default `responseParser` runs on every returned result, including non-2xx ones. Set `responseParserScope: "success"` to parse only 2xx results; TypeScript then discriminates the result on `ok`, and error bodies stay `unknown`:

```ts
const result = await client.getRequest("/users/42", {
  responseParser: userSchema,
  responseParserScope: "success",
});

if (result.ok) {
  bodyHasProperty(result, "id");
} else {
  lightyAssert.responseIsNotFound(result);
  lightyAssert.bodyContains(result, { code: "not_found" });
}
```

A future breaking release will make `"success"` the default.

### Request and Response Hooks

`beforeRequest` hooks can change the outgoing headers, for example to add a fresh token. `afterResponse` hooks receive a read-only snapshot of each decoded response:

```js
const apiOrigin = "https://api.example.test";

const client = createClient({
  baseUrl: apiOrigin,
  beforeRequest: [
    async ({ url, headers, signal }) => {
      if (url.origin === apiOrigin) {
        headers.set("authorization", `Bearer ${await getToken({ signal })}`);
      }
    },
  ],
  afterResponse: [
    ({ request, status, durationMs }) => {
      console.log(request.method, request.url, status, durationMs);
    },
  ],
});
```

Hooks can be asynchronous and run one at a time, client hooks first. Check `url.origin` before adding credentials, because a client also accepts absolute URLs.

- If a `beforeRequest` hook fails, the request isn't sent and rejects with the hook's error. `timeoutMs` and `signal` cover these hooks.
- `afterResponse` hooks run for every status, before `throwOnHttpError` and `responseParser` take effect. A failure rejects an otherwise successful request. If the request also fails with `HttpRequestError` or `ResponseParserError`, that error is thrown and the hook's error is kept as `afterResponseError`.

### Cookies and Sessions

A client with a `cookieJar` stores the cookies it receives and sends them with later requests. lighty doesn't include a jar; one from [tough-cookie](https://github.com/salesforce/tough-cookie) can be passed as it is:

```js
import { CookieJar } from "tough-cookie";

const client = createClient({
  baseUrl: "https://app.example.test",
  cookieJar: new CookieJar(),
});

const login = await client.postRequest("/login", { body: credentials });
lightyAssert.responseRedirectsTo(login, "/me");
lightyAssert.cookieExists(login, "sid");

lightyAssert.responseIsOk(await client.getRequest("/me"));
```

- Use one jar per client for isolated sessions, or share a jar on purpose.
- Redirects aren't followed, because fetch would hide cookies set along the way. Request the next URL yourself. `redirect: "follow"` is rejected.
- An explicit `Cookie` header replaces the jar's cookies for that request.
- Any object with `getCookieString(url)` and `setCookie(cookie, url)` works as a jar. If it fails to store a cookie, the request rejects with the jar's error.

### Timeouts and Abort Signals

Use `timeoutMs` for request timeouts:

```js
await client.getRequest("/slow", {
  timeoutMs: 1_000,
});
```

You can also pass an `AbortSignal`. If both `signal` and `timeoutMs` are provided, the request aborts when either one aborts.

`timeoutMs` cancels a slow request. To let it finish and then check how long it took, use [`responseTimeIsBelow`](#status-and-response-assertions).

### Redirects

`redirect` is passed to `fetch` and supports `follow`, `manual`, and `error`. Clients with a [cookie jar](#cookies-and-sessions) default to `manual`:

```js
const result = await client.getRequest("/redirect-to", {
  redirect: "manual",
  responseType: "text",
  params: {
    url: "/get",
    status_code: 302,
  },
});

lightyAssert.responseRedirectsTo(result, "/get");
```

`responseRedirectsTo` checks the `Location` header of a manual response, and `responseWasRedirectedTo` checks the final URL after fetch followed a redirect. Both compare **only the path** by default, so a redirect to the wrong host or with the wrong query passes. Pass `match` to check more:

| `match`            | Compares                                  |
| ------------------ | ----------------------------------------- |
| `"path"` (default) | Path only.                                |
| `"pathAndQuery"`   | Path and exact query. Ignores the origin. |
| `"url"`            | Origin, path, exact query and fragment.   |

```js
// Require a specific destination, including its origin and query.
lightyAssert.responseRedirectsTo(
  result,
  "https://app.example.test/login?from=home",
  { match: "url" },
);

// A relative URL is resolved against the original request URL, so this also
// fails when the redirect leaves the origin that was requested.
lightyAssert.responseRedirectsTo(result, "/login?from=home", { match: "url" });

// State that a variable query string is ignored on purpose.
lightyAssert.responseRedirectsTo(result, "/login", { match: "path" });
```

An exact query includes parameter order and repeated keys. Fetch removes the fragment from the final URL of a followed redirect, so check fragments with `redirect: "manual"`.

## Assertions

All assertion helpers use Node's `node:assert` module and throw `AssertionError` with detailed failure messages.

### Failure Messages

Failures name the request and the assertion on the first line, then say what
differed. Partial and exact body assertions point at the first mismatched field,
and distinguish a missing key from an unequal value:

```text
GET https://api.example.test/users/42 → 200 · bodyContains
Response body did not contain the expected partial body
$.profile.role expected 'admin', received 'viewer'
```

The request line comes from `result.request`, which lighty requests record. Raw
bodies and hand-built results without it still work; their failures just omit
the request. Failure output uses the same redaction as the logger, including
custom `redactKeys` and `shouldRedact` rules from the request's `logger` option
(even when logging is off). URLs lose credentials and fragments, sensitive
query parameters, header values and body fields become `[REDACTED]`, and
previews are limited in depth, items and length. Cycles print as `[Circular]`,
and binary and stream bodies are summarized without being read.

The thrown `AssertionError` keeps its operator, and its stack starts at your
test. Its `actual` and `expected` fields, which test reporters print, hold the
same redacted previews rather than the original payloads. An error thrown by a
predicate is available as `error.cause`, unredacted.

Redaction is heuristic: it matches key names and your rules, not values. A secret
under an innocuous key, or inside a text body, is printed as-is. Add
`redactKeys` or `shouldRedact` for project-specific fields.

### Status and Response Assertions

```js
lightyAssert.responseIsOk(result);
lightyAssert.responseIsSuccessful(result);
lightyAssert.responseIsCreated(result);
lightyAssert.responseIsAccepted(result);
lightyAssert.responseIsNoContent(result);
lightyAssert.responseIsRedirect(result);
lightyAssert.responseRedirectsTo(result, "/login");
lightyAssert.responseWasRedirectedTo(result, "/dashboard");
lightyAssert.responseWasRedirectedTo(result, "/dashboard?tab=1", {
  match: "url",
});
lightyAssert.responseIsClientError(result);
lightyAssert.responseIsBadRequest(result);
lightyAssert.responseIsUnauthorized(result);
lightyAssert.responseIsForbidden(result);
lightyAssert.responseIsNotFound(result);
lightyAssert.responseIsConflict(result);
lightyAssert.responseIsUnprocessableEntity(result);
lightyAssert.responseIsTooManyRequests(result);
lightyAssert.responseIsServerError(result);
lightyAssert.statusCodeIs(result, 200);
lightyAssert.statusCodeIsOneOf(result, [200, 201, 204]);
lightyAssert.statusCodeIsInRange(result, 200, 299);
lightyAssert.statusCodeIs2xx(result);
lightyAssert.statusCodeIs3xx(result);
lightyAssert.statusCodeIs4xx(result);
lightyAssert.statusCodeIs5xx(result);
lightyAssert.responseTimeIsBelow(result, 500);
```

`responseTimeIsBelow` checks that `result.durationMs` is strictly less than a limit in milliseconds. The duration runs from calling fetch until the body has been read, including followed redirects. With `responseType: "stream"` or `"none"` it ends when the response is available. It excludes request setup, hooks, logging and `responseParser`. This assertion needs the complete result, because a native `Response` has no duration.

### Header Assertions

```js
lightyAssert.headerExists(result, "server");
lightyAssert.headerIsAbsent(result, "x-debug-token");
lightyAssert.headerIs(result, "content-type", "application/json");
lightyAssert.headerIncludes(result, "content-type", "application/json");
lightyAssert.headerMatches(result, "x-request-id", /^request-\d+$/);
lightyAssert.headerSatisfies(result, "cache-control", (value) =>
  value.includes("max-age"),
);
lightyAssert.headerContentTypeIs(result, "application/json");
lightyAssert.cookieExists(result, "sid");
```

`cookieExists` checks that this response sets a cookie with that exact name. It doesn't look in a cookie jar, and a `Set-Cookie` header that expires the cookie also counts. Failures list cookie names, never values.

### Body Assertions

Object and partial matching:

```js
lightyAssert.bodyEquals(result, {
  id: 1,
  name: "Ada",
});

lightyAssert.bodyContains(result, {
  profile: {
    settings: {
      theme: "dark",
    },
  },
});

lightyAssert.bodyHasProperty(result, "id");
lightyAssert.bodyHasProperty(result, "name", "Ada");
lightyAssert.bodyIncludesProperties(result, {
  id: 1,
  active: true,
});
lightyAssert.bodyPathEquals(result, "$.accounts[0].id", "primary");
lightyAssert.bodyMatches(result, (body) => body.roles.includes("admin"));
```

In TypeScript, a typed result such as `getRequest<User>()` constrains property names, expected values and predicate arguments. An untyped result accepts any property name, and predicate arguments stay `unknown` until narrowed, so the `bodyMatches` and `bodyArrayContainsItemMatching` examples here need a typed result.

Schema validation, with any object that has a `parse(value)` method, such as a Zod schema:

```js
const result = await client.getRequest("/users/missing");

lightyAssert.responseIsNotFound(result);
const problem = await lightyAssert.bodyMatchesSchema(result, problemSchema);
```

Always await `bodyMatchesSchema`. It resolves with the schema's return value, typed from the schema, and leaves `result.data` unchanged. A mismatch rejects with an `AssertionError` that names the first issue's path, when the validator reports one, and keeps the validator's error as `cause`. Use it to check one response in a test, including an expected error body. Use `responseParser` when every caller needs validated or transformed `result.data`. Wrap a standalone parse function in an object: `{ parse: (body) => v.parse(UserSchema, body) }`.

Text matching:

```js
lightyAssert.bodyTextContains(result, "Unicode Demo");
lightyAssert.bodyTextMatches(result, "User-agent: *\nDisallow: /deny\n");
```

Array matching:

```js
lightyAssert.bodyIsArray(result);
lightyAssert.bodyArrayLengthIs(result, 2);
lightyAssert.bodyArrayContains(result, {
  id: 1,
});
lightyAssert.bodyArrayContainsItemMatching(result, (item) => item.id === 2);
lightyAssert.bodyArrayIsNotEmpty(result);
lightyAssert.bodyArrayIsEmpty([]);
```

Length and empty-body helpers:

```js
lightyAssert.bodyHasLength(result, 3);
lightyAssert.bodyLengthIsGreaterThan(result, 2);
lightyAssert.bodyLengthIsAtLeast(result, 3);
lightyAssert.bodyObjectIsEmpty(result);
lightyAssert.bodyIsNoContent(result);
```

Image helpers:

```js
const pngResult = await client.getRequest("/image/png", {
  responseType: "arrayBuffer",
});

lightyAssert.bodyIsPng(pngResult);
lightyAssert.bodyIsJpeg(jpegResult);
lightyAssert.bodyIsWebp(webpResult);
lightyAssert.bodyIsSvg(svgResult);
```

### Polling

`eventually` repeats a callback until its assertions pass, for state that changes after a response:

```js
const job = await lightyAssert.eventually(
  async (signal) => {
    const result = await client.getRequest("/jobs/42", { signal });
    lightyAssert.bodyContains(result, { state: "done" });
    return result;
  },
  { timeoutMs: 5_000, intervalMs: 100 },
);
```

- It resolves with the callback's first successful value. `timeoutMs` is required and covers all attempts and pauses. `intervalMs` is the pause after a failed attempt and defaults to 100.
- Only Node assertion errors are retried. Request, parser and programming errors reject immediately, and so do failures of Jest's or Vitest's `expect`. To wait for a status, assert it in the callback and leave `throwOnHttpError` off.
- The callback can run many times. Create or change state before calling `eventually`.
- Pass `signal` to each request so it is cancelled at the deadline. Work that ignores the signal is abandoned, not stopped.
- On timeout it rejects with an `AssertionError` that reports the attempts, the elapsed time and the last failed assertion, which is also its `cause`. If you pass your own `signal` in the options and it aborts, `eventually` rejects with its reason.

## Logging

Requests do not log by default. Set `logger` to `"basic"` or `"verbose"` to enable the built-in console logger.

```js
await client.getRequest("/users", {
  logger: "basic",
});
```

Built-in logger levels:

- `basic`: logs request start and request completion.
- `verbose`: logs request start, response details, and request completion.
- `off`: disables logs.

You can provide custom hooks:

```js
const events = [];

await client.postRequest("/users", {
  body: {
    username: "ada",
    password: "secret",
  },
  logger: {
    level: "verbose",
    requestStart: (entry) => events.push(["requestStart", entry]),
    response: (entry) => events.push(["response", entry]),
    requestEnd: (entry) => events.push(["requestEnd", entry]),
  },
});
```

Logger entries redact sensitive header names, query parameters, and body keys
containing words such as `authorization`, `cookie`, `password`, `secret`,
`session`, `token`, and `apiKey`. They also remove URL credentials and fragments
and summarize opaque bodies such as strings and form data. Add project-specific
rules with `redactKeys` or `shouldRedact`. This heuristic redaction is not a
security boundary; use an appropriately secured logging destination.

The `requestEnd` error summary never copies arbitrary error messages, which can
contain URLs or response data. Lighty's own errors, timeouts and network
failures are summarized; other errors are logged by name only. The original
error is still thrown to your code.

## Example: Asserting Request Data

This is a common pattern for asserting a response that echoes request params and a JSON body:

```js
import { describe, it } from "node:test";
import { createClient, lightyAssert } from "@azeljkovic/lighty";

const client = createClient({
  baseUrl: "https://api.example.test",
});

const params = {
  color: "ultraviolet",
  instrument: "violin",
};

const body = {
  color: "green",
  transparent: false,
};

describe("returns anything passed in request data", () => {
  it("echoes a POST request made to /anything", async () => {
    const result = await client.postRequest("/anything", {
      params,
      body,
    });

    lightyAssert.statusCodeIs(result, 200);
    lightyAssert.headerContentTypeIs(result, "application/json");
    lightyAssert.bodyContains(result, {
      args: params,
    });
    lightyAssert.bodyContains(result, {
      json: body,
    });
  });
});
```

## Development

Install dependencies:

```sh
pnpm install
```

Build:

```sh
pnpm run build
```

Run tests:

```sh
pnpm test
pnpm run test:unit
pnpm run test:integration
pnpm run test:package
```

Format and lint:

```sh
pnpm run format
pnpm run format:check
pnpm run lint
```

## Project Layout

- `src/requests`: request helpers, client factory, local server lifecycle, response parsing, and request errors
- `src/assertions`: response, header, and body assertions, and polling
- `src/utils/logger.ts`: built-in and custom request logging support
- `test`: unit, integration, and package smoke tests
