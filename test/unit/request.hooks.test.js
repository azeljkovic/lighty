import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  HttpRequestError,
  InvalidJsonResponseError,
  ResponseParserError,
  createClient,
  customRequest,
  getRequest,
} from "../../dist/index.js";
import { assertRejectsWithError } from "../helpers/errors.js";
import { jsonResponse, textResponse } from "../helpers/responses.js";

const url = "https://api.example.test/users/1";

/** Mocks fetch and records the headers and URL of every call. */
function mockFetch(t, respond = () => jsonResponse({ id: 1 })) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (requestUrl, init) => {
    calls.push({ url: String(requestUrl), headers: new Headers(init.headers) });
    return respond();
  });

  return calls;
}

function rejectingHook(error) {
  return async () => {
    throw error;
  };
}

describe("beforeRequest hooks", () => {
  it("receives the resolved request and can change its headers", async (t) => {
    const calls = mockFetch(t);
    const { signal } = new AbortController();
    const contexts = [];

    await customRequest({
      method: "POST",
      url,
      params: { page: 2 },
      headers: { "X-Remove": "1", "X-Keep": "1" },
      body: { name: "Ada" },
      signal,
      beforeRequest: [
        (context) => {
          contexts.push(context);
          context.headers.set("Authorization", "Bearer fresh");
          context.headers.delete("x-remove");
        },
        ({ headers }) => {
          assert.equal(headers.get("authorization"), "Bearer fresh");
          headers.append("x-keep", "2");
        },
      ],
    });

    const [context] = contexts;
    assert.equal(context.method, "POST");
    assert.ok(context.url instanceof URL);
    assert.equal(context.url.href, `${url}?page=2`);
    assert.equal(context.signal, signal);
    assert.ok(context.headers instanceof Headers);

    assert.equal(calls.length, 1);
    assert.deepEqual(Object.fromEntries(calls[0].headers), {
      accept: "application/json",
      authorization: "Bearer fresh",
      "content-type": "application/json",
      "x-keep": "1, 2",
    });
  });

  it("limits changes to the headers", async (t) => {
    const calls = mockFetch(t);

    await getRequest(url, {
      beforeRequest: [
        (context) => {
          context.url.hostname = "attacker.example.test";
          assert.throws(() => {
            context.headers = new Headers();
          }, TypeError);
          assert.throws(() => {
            context.method = "DELETE";
          }, TypeError);
        },
        (context) => assert.equal(context.url.href, url),
      ],
    });

    assert.equal(calls[0].url, url);
  });

  it("ignores header changes made after the hook settled", async (t) => {
    const calls = mockFetch(t);
    let kept;

    await getRequest(url, {
      beforeRequest: [({ headers }) => void (kept = headers)],
      logger: {
        requestStart: () => kept.set("x-late", "1"),
      },
    });

    assert.equal(calls[0].headers.has("x-late"), false);
  });

  it("prevents the request and its log entries when a hook fails", async (t) => {
    const calls = mockFetch(t);
    const events = [];
    const failure = new Error("token endpoint unavailable");

    for (const hook of [
      rejectingHook(failure),
      () => {
        throw failure;
      },
    ]) {
      await assert.rejects(
        getRequest(url, {
          beforeRequest: [hook, () => events.push("second hook")],
          afterResponse: [() => events.push("afterResponse")],
          logger: {
            level: "verbose",
            requestStart: () => events.push("requestStart"),
            response: () => events.push("response"),
            requestEnd: () => events.push("requestEnd"),
          },
        }),
        (error) => error === failure,
      );
    }

    assert.equal(calls.length, 0);
    assert.deepEqual(events, []);
  });

  it("logs the final headers with credentials redacted", async (t) => {
    mockFetch(t);
    const entries = [];
    const record = (entry) => void entries.push(entry);

    await getRequest(url, {
      headers: { "X-Trace": "trace-1" },
      beforeRequest: [
        ({ headers }) => {
          headers.set("Authorization", "Bearer hook-secret");
          headers.set("X-Tenant", "tenant-1");
        },
      ],
      logger: {
        level: "verbose",
        requestStart: record,
        response: record,
        requestEnd: record,
      },
    });

    assert.equal(entries.length, 3);
    assert.deepEqual(entries[0].headers, {
      Accept: "application/json",
      authorization: "[REDACTED]",
      "x-tenant": "tenant-1",
      "X-Trace": "trace-1",
    });
    assert.doesNotMatch(JSON.stringify(entries), /hook-secret/);
  });

  it("keeps the headers of parallel requests apart", async (t) => {
    const calls = mockFetch(t);
    const defaults = new Headers({ "x-client": "shared" });
    let nextId = 0;
    const client = createClient({
      baseUrl: "https://api.example.test",
      headers: defaults,
      beforeRequest: [
        async ({ headers }) => {
          assert.equal(headers.has("x-request"), false);
          headers.set("x-request", String(nextId++));
          await nextTick();
          headers.append("x-client", headers.get("x-request"));
        },
      ],
    });

    await Promise.all([
      client.getRequest("/a"),
      client.getRequest("/b"),
      client.getRequest("/c"),
    ]);

    assert.deepEqual(
      calls.map(({ headers }) => headers.get("x-client")).sort(),
      ["shared, 0", "shared, 1", "shared, 2"],
    );
    assert.deepEqual(Object.fromEntries(defaults), { "x-client": "shared" });
  });

  it("does not run hooks when the signal is already aborted", async (t) => {
    const calls = mockFetch(t);
    const reason = new Error("cancelled");
    let hookCalls = 0;

    await assert.rejects(
      getRequest(url, {
        signal: AbortSignal.abort(reason),
        beforeRequest: [() => void hookCalls++],
      }),
      (error) => error === reason,
    );

    assert.equal(hookCalls, 0);
    assert.equal(calls.length, 0);
  });

  it("rejects on abort without waiting for a pending hook", async (t) => {
    const calls = mockFetch(t);
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const pending = Promise.withResolvers();
    let laterHookCalls = 0;

    const request = getRequest(url, {
      signal: controller.signal,
      beforeRequest: [() => pending.promise, () => void laterHookCalls++],
    });
    await nextTick();
    controller.abort(reason);
    await assert.rejects(request, (error) => error === reason);

    // A late failure must not surface as an unhandled rejection.
    pending.reject(new Error("too late"));
    await nextTick();

    assert.equal(laterHookCalls, 0);
    assert.equal(calls.length, 0);
  });

  it("does not send the request when a hook aborts it", async (t) => {
    const calls = mockFetch(t);
    const controller = new AbortController();
    const reason = new Error("cancelled");

    await assert.rejects(
      getRequest(url, {
        signal: controller.signal,
        beforeRequest: [() => controller.abort(reason)],
      }),
      (error) => error === reason,
    );

    assert.equal(calls.length, 0);
  });

  it("counts hooks towards timeoutMs", async (t) => {
    const calls = mockFetch(t);
    const pending = Promise.withResolvers();
    // AbortSignal.timeout() does not keep the process alive on its own.
    const keepAlive = setTimeout(pending.resolve, 5_000);

    try {
      await assert.rejects(
        getRequest(url, {
          timeoutMs: 5,
          beforeRequest: [() => pending.promise],
        }),
        { name: "TimeoutError" },
      );
    } finally {
      clearTimeout(keepAlive);
    }

    assert.equal(calls.length, 0);
  });

  it("leaves no abort listeners on the caller's signal", async (t) => {
    mockFetch(t);
    const { signal } = new AbortController();
    const added = t.mock.method(signal, "addEventListener");
    const removed = t.mock.method(signal, "removeEventListener");
    const failure = new Error("failed");

    await getRequest(url, { signal, beforeRequest: [() => {}, () => {}] });
    await assert.rejects(
      getRequest(url, { signal, beforeRequest: [rejectingHook(failure)] }),
      failure,
    );

    assert.equal(added.mock.callCount(), 3);
    assert.deepEqual(
      removed.mock.calls.map((call) => call.arguments[1]),
      added.mock.calls.map((call) => call.arguments[1]),
    );
  });
});

describe("afterResponse hooks", () => {
  it("receives a read-only snapshot without the body", async (t) => {
    mockFetch(t, () =>
      jsonResponse({ id: 1 }, { status: 201, headers: { "x-trace": "1" } }),
    );
    const snapshots = [];

    const result = await getRequest(`${url}?token=query-secret`, {
      afterResponse: [(response) => void snapshots.push(response)],
    });

    const [snapshot] = snapshots;
    assert.deepEqual(snapshot, {
      request: result.request,
      status: 201,
      ok: true,
      headers: { "content-type": "application/json", "x-trace": "1" },
      durationMs: result.durationMs,
    });
    assert.doesNotMatch(snapshot.request.url, /query-secret/);

    for (const target of [snapshot, snapshot.headers, snapshot.request]) {
      assert.ok(Object.isFrozen(target));
    }
    result.headers["x-trace"] = "changed";
    assert.equal(snapshot.headers["x-trace"], "1");
  });

  it("runs for returned and thrown non-2xx responses", async (t) => {
    mockFetch(t, () => jsonResponse({ code: "not_found" }, { status: 404 }));
    const statuses = [];
    const afterResponse = [({ status }) => void statuses.push(status)];

    const result = await getRequest(url, { afterResponse });
    assert.equal(result.status, 404);
    await assert.rejects(
      getRequest(url, { afterResponse, throwOnHttpError: true }),
      HttpRequestError,
    );

    assert.deepEqual(statuses, [404, 404]);
  });

  it("does not run without a decoded response", async (t) => {
    let hookCalls = 0;
    const config = { afterResponse: [() => void hookCalls++] };
    const malformed = (status) => () =>
      textResponse("{oops", {
        status,
        headers: { "content-type": "application/json" },
      });

    mockFetch(t, malformed(200));
    await assert.rejects(getRequest(url, config), InvalidJsonResponseError);

    mockFetch(t, malformed(502));
    await assert.rejects(
      getRequest(url, { ...config, throwOnHttpError: true }),
      HttpRequestError,
    );

    mockFetch(t, () => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(getRequest(url, config), TypeError);

    assert.equal(hookCalls, 0);
  });

  it("fails an otherwise successful request with the hook's error", async (t) => {
    mockFetch(t);
    const failure = new Error("secret hook payload");
    const events = [];

    await assert.rejects(
      getRequest(url, {
        afterResponse: [
          rejectingHook(failure),
          () => void events.push("second hook"),
        ],
        logger: {
          level: "verbose",
          requestStart: () => events.push("requestStart"),
          response: () => events.push("response"),
          requestEnd: ({ status, error }) => events.push({ status, error }),
        },
      }),
      (error) => error === failure,
    );

    assert.deepEqual(events, [
      "requestStart",
      "response",
      {
        status: 200,
        error: {
          name: "Error",
          message: "Error thrown; message omitted from logs",
        },
      },
    ]);
  });

  it("keeps HTTP and parser errors primary when a hook also fails", async (t) => {
    const hookError = new Error("hook failed");
    const parserError = new Error("id required");
    const afterResponse = [rejectingHook(hookError)];

    mockFetch(t, () => jsonResponse({ code: "conflict" }, { status: 409 }));
    await assertRejectsWithError(
      getRequest(url, { afterResponse, throwOnHttpError: true }),
      HttpRequestError,
      (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.cause, undefined);
        assert.equal(error.afterResponseError, hookError);
      },
    );

    mockFetch(t);
    await assertRejectsWithError(
      getRequest(url, {
        afterResponse,
        responseParser: rejectingHook(parserError),
      }),
      ResponseParserError,
      (error) => {
        assert.equal(error.cause, parserError);
        assert.equal(error.afterResponseError, hookError);
      },
    );
  });

  it("adds afterResponseError only when a hook failed", async (t) => {
    mockFetch(t, () => jsonResponse({}, { status: 500 }));

    await assertRejectsWithError(
      getRequest(url, { afterResponse: [() => {}], throwOnHttpError: true }),
      HttpRequestError,
      (error) =>
        assert.equal(Object.hasOwn(error, "afterResponseError"), false),
    );
  });

  it("leaves streams unread, and cancels one the caller will not receive", async (t) => {
    let cancelled = 0;
    mockFetch(
      t,
      () =>
        new Response(new ReadableStream({ cancel: () => void cancelled++ })),
    );

    const result = await getRequest(url, {
      responseType: "stream",
      afterResponse: [() => {}],
    });
    assert.equal(result.response.bodyUsed, false);
    assert.equal(cancelled, 0);

    const failure = new Error("hook failed");
    for (const responseType of ["stream", "none"]) {
      cancelled = 0;
      await assert.rejects(
        getRequest(url, {
          responseType,
          afterResponse: [rejectingHook(failure)],
        }),
        (error) => error === failure,
      );
      assert.equal(cancelled, 1, responseType);
    }
  });
});

describe("hook configuration", () => {
  it("rejects invalid hooks before sending the request", async (t) => {
    const calls = mockFetch(t);
    const client = createClient();

    for (const name of ["beforeRequest", "afterResponse"]) {
      for (const invalid of [() => {}, ["not a function"], {}, null]) {
        const expected = {
          name: "TypeError",
          message: `${name} must be an array of functions`,
        };

        await assert.rejects(getRequest(url, { [name]: invalid }), expected);
        await assert.rejects(
          client.getRequest(url, { [name]: invalid }),
          expected,
        );
        await assert.rejects(
          createClient({ [name]: invalid }).getRequest(url),
          expected,
        );
      }
    }

    assert.equal(calls.length, 0);
  });

  it("excludes hooks from the measured duration", async (t) => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    t.mock.method(globalThis, "fetch", async () => {
      now += 100;
      return jsonResponse({});
    });
    const slow = async () => void (now += 10_000);

    const result = await getRequest(url, {
      beforeRequest: [slow],
      afterResponse: [slow],
    });

    assert.equal(result.durationMs, 100);
  });
});
