import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  HttpRequestError,
  InvalidJsonResponseError,
  ResponseParserError,
  createClient,
} from "../../dist/index.js";
import { createCookieJar } from "../helpers/cookieJar.js";
import { assertRejectsWithError } from "../helpers/errors.js";
import { jsonResponse } from "../helpers/responses.js";

const baseUrl = "https://api.example.test";

/** Mocks fetch and records the headers and init of every call. */
function mockFetch(t, respond = () => jsonResponse({ id: 1 })) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), init });
    return respond(init);
  });

  return calls;
}

function responseWithCookies(cookies, { body = "{}", status = 200 } = {}) {
  return new Response(body, {
    status,
    headers: [
      ["content-type", "application/json"],
      ...cookies.map((cookie) => ["set-cookie", cookie]),
    ],
  });
}

describe("sending cookies", () => {
  it("asks the jar for the resolved URL after the before hooks", async (t) => {
    const calls = mockFetch(t);
    const events = [];
    const client = createClient({
      baseUrl,
      cookieJar: {
        getCookieString: (url) => {
          events.push(url);
          return "sid=1; theme=dark";
        },
        setCookie: () => {},
      },
      beforeRequest: [
        ({ headers }) => {
          events.push("hook");
          assert.equal(headers.has("cookie"), false);
        },
      ],
    });

    await client.getRequest("/users", { params: { page: 2 } });

    assert.deepEqual(events, ["hook", `${baseUrl}/users?page=2`]);
    assert.equal(calls[0].headers.get("cookie"), "sid=1; theme=dark");
  });

  it("sends no cookie header when no cookie applies", async (t) => {
    const calls = mockFetch(t);
    const client = createClient({ baseUrl, cookieJar: createCookieJar() });

    await client.getRequest("/");

    assert.equal(calls[0].headers.has("cookie"), false);
  });

  it("lets an explicit cookie header win without reading the jar", async (t) => {
    const calls = mockFetch(t);
    const cookieJar = createCookieJar({ sid: "jar" });
    const client = createClient({ baseUrl, cookieJar });

    await client.getRequest("/", { headers: { cookie: "sid=request" } });
    await client.getRequest("/", {
      beforeRequest: [({ headers }) => headers.set("Cookie", "sid=hook")],
    });
    await client.getRequest("/", { headers: { COOKIE: "" } });
    await createClient({
      baseUrl,
      cookieJar,
      headers: { Cookie: "sid=client" },
    }).getRequest("/");

    assert.deepEqual(
      calls.map(({ headers }) => headers.get("cookie")),
      ["sid=request", "sid=hook", "", "sid=client"],
    );
    assert.deepEqual(cookieJar.calls, []);
  });

  it("sends nothing if the jar fails or returns no string", async (t) => {
    const calls = mockFetch(t);
    const jarError = new Error("jar unavailable");
    const events = [];
    const send = (getCookieString) =>
      createClient({
        baseUrl,
        cookieJar: { getCookieString, setCookie: () => {} },
        logger: {
          requestStart: () => void events.push("start"),
          requestEnd: () => void events.push("end"),
        },
      }).getRequest("/");

    await assert.rejects(
      send(() => {
        throw jarError;
      }),
      (error) => error === jarError,
    );
    await assert.rejects(
      send(async () => undefined),
      /getCookieString must return a string/,
    );
    assert.equal(calls.length, 0);
    assert.deepEqual(events, []);
  });

  it("does not send a request that aborts while the jar is pending", async (t) => {
    const calls = mockFetch(t);
    const controller = new AbortController();
    const reason = new Error("stopped");
    let finishRead;
    const client = createClient({
      baseUrl,
      cookieJar: {
        getCookieString: () =>
          new Promise((resolve) => {
            finishRead = resolve;
            controller.abort(reason);
          }),
        setCookie: () => {},
      },
    });

    await assert.rejects(
      client.getRequest("/", { signal: controller.signal }),
      (error) => error === reason,
    );
    finishRead("sid=late");
    await nextTick();
    assert.equal(calls.length, 0);
  });
});

describe("storing cookies", () => {
  const first = "sid=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; HttpOnly";
  const second = "theme=dark; Path=/";

  it("stores each cookie in order and before the after hooks", async (t) => {
    mockFetch(t, () => responseWithCookies([first, second]));
    const cookieJar = createCookieJar();
    const client = createClient({ baseUrl, cookieJar });

    const result = await client.getRequest("/login", {
      afterResponse: [() => void cookieJar.calls.push("hook")],
    });

    assert.deepEqual(cookieJar.calls, [
      ["get", `${baseUrl}/login`],
      ["set", first, `${baseUrl}/login`],
      ["set", second, `${baseUrl}/login`],
      "hook",
    ]);
    assert.equal(typeof result.headers["set-cookie"], "string");
  });

  it("uses the response URL when fetch reports one", async (t) => {
    const responseUrl = `${baseUrl}/actual`;
    mockFetch(t, () =>
      Object.defineProperty(responseWithCookies([second]), "url", {
        value: responseUrl,
      }),
    );
    const cookieJar = createCookieJar();

    await createClient({ baseUrl, cookieJar }).getRequest("/requested");

    assert.deepEqual(cookieJar.calls[1], ["set", second, responseUrl]);
  });

  it("stores cookies of requests that fail after the headers arrive", async (t) => {
    const cases = [
      [{ status: 401 }, { throwOnHttpError: true }, HttpRequestError],
      [{ body: "{" }, {}, InvalidJsonResponseError],
      [
        {},
        {
          responseParser: () => {
            throw new Error("invalid");
          },
        },
        ResponseParserError,
      ],
    ];

    for (const [response, config, ErrorClass] of cases) {
      mockFetch(t, () => responseWithCookies([second], response));
      const cookieJar = createCookieJar();

      await assertRejectsWithError(
        createClient({ baseUrl, cookieJar }).getRequest("/", config),
        ErrorClass,
        (error) => assert.equal("afterResponseError" in error, false),
      );
      assert.deepEqual(cookieJar.stored(), { theme: "dark" });
      t.mock.restoreAll();
    }
  });

  it("stores cookies when the body cannot be read", async (t) => {
    const bodyError = new Error("connection lost");
    mockFetch(t, () =>
      responseWithCookies([second], {
        body: new ReadableStream({
          start: (controller) => controller.error(bodyError),
        }),
      }),
    );
    const cookieJar = createCookieJar();

    await assert.rejects(
      createClient({ baseUrl, cookieJar }).getRequest("/"),
      (error) => error === bodyError,
    );
    assert.deepEqual(cookieJar.stored(), { theme: "dark" });
  });
});

describe("a jar that fails to store a cookie", () => {
  const jarError = new Error("rejected sid=secret-value");

  function rejectingJar() {
    const attempts = [];
    return {
      attempts,
      getCookieString: () => "",
      setCookie: async (cookie) => {
        attempts.push(cookie);
        if (cookie.startsWith("bad")) throw jarError;
      },
    };
  }

  it("rejects a successful request after trying every cookie", async (t) => {
    const cookies = ["bad=1", "good=1", "bad=2"];
    mockFetch(t, () => responseWithCookies(cookies));
    const cookieJar = rejectingJar();
    const logged = [];
    let hookCalls = 0;

    await assert.rejects(
      createClient({
        baseUrl,
        cookieJar,
        afterResponse: [() => void hookCalls++],
        logger: {
          level: "verbose",
          response: (entry) => void logged.push(entry),
          requestEnd: (entry) => void logged.push(entry),
        },
      }).getRequest("/"),
      (error) => error === jarError,
    );

    assert.deepEqual(cookieJar.attempts, cookies);
    assert.equal(hookCalls, 0);
    assert.equal(logged.length, 2);
    assert.doesNotMatch(JSON.stringify(logged), /secret-value|bad=/);
  });

  it("keeps HTTP, decode and parser errors primary", async (t) => {
    const cases = [
      [{ status: 500 }, { throwOnHttpError: true }, HttpRequestError],
      [{ body: "{" }, {}, InvalidJsonResponseError],
      [
        {},
        {
          responseParser: () => {
            throw new Error("invalid");
          },
        },
        ResponseParserError,
      ],
    ];

    for (const [response, config, ErrorClass] of cases) {
      mockFetch(t, () => responseWithCookies(["bad=1"], response));

      await assertRejectsWithError(
        createClient({ baseUrl, cookieJar: rejectingJar() }).getRequest(
          "/",
          config,
        ),
        ErrorClass,
        (error) => assert.equal(error.afterResponseError, jarError),
      );
      t.mock.restoreAll();
    }
  });
});

describe("cookie jar configuration", () => {
  it("returns redirects by default and rejects following them", async (t) => {
    const calls = mockFetch(t);
    const cookieJar = createCookieJar();
    const client = createClient({ baseUrl, cookieJar });

    await client.getRequest("/");
    await client.getRequest("/", { redirect: "error" });
    await createClient({ baseUrl }).getRequest("/");
    assert.deepEqual(
      calls.map(({ init }) => init.redirect),
      ["manual", "error", undefined],
    );

    const explained = { name: "TypeError", message: /intermediate responses/ };
    await assert.rejects(
      client.getRequest("/", { redirect: "follow" }),
      explained,
    );
    const following = createClient({ baseUrl, cookieJar, redirect: "follow" });
    await assert.rejects(following.getRequest("/"), explained);
    await following.getRequest("/", { redirect: "manual" });
    assert.equal(calls.length, 4);
  });

  it("rejects a jar without the required methods", async (t) => {
    const calls = mockFetch(t);

    for (const cookieJar of [null, {}, "sid=1", { getCookieString() {} }]) {
      await assert.rejects(
        createClient({ baseUrl, cookieJar }).getRequest("/"),
        /cookieJar must have getCookieString and setCookie methods/,
      );
    }
    assert.equal(calls.length, 0);
  });
});
