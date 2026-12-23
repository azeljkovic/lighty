import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClient, lightyAssert } from "../../dist/index.js";
import { createCookieJar } from "../helpers/cookieJar.js";
import { sendEmpty, sendJson, withLocalHttpServer } from "../helpers/server.js";

/** An app with cookie sessions. Logging in redirects to the profile. */
function createSessionApp() {
  const sessions = new Set();

  return (req, res) => {
    const sid = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];

    if (req.url === "/login") {
      const id = `session-${sessions.size + 1}`;
      sessions.add(id);
      return sendEmpty(res, 302, {
        location: "/me",
        "set-cookie": [
          `sid=${id}; Path=/; HttpOnly; Expires=Wed, 21 Oct 2099 07:28:00 GMT`,
          "theme=dark; Path=/",
        ],
      });
    }

    if (!sessions.has(sid)) {
      return sendJson(
        res,
        401,
        { code: "signed_out" },
        { "set-cookie": "denied=1; Path=/" },
      );
    }

    if (req.url === "/logout") {
      sessions.delete(sid);
      return sendEmpty(res, 204, { "set-cookie": "sid=; Path=/; Max-Age=0" });
    }

    return sendJson(res, 200, { sid });
  };
}

describe("cookie sessions over HTTP", () => {
  it("logs in through a redirect, stays signed in and logs out", async () => {
    await withLocalHttpServer(createSessionApp(), async (baseUrl) => {
      const cookieJar = createCookieJar();
      const client = createClient({ baseUrl, cookieJar });

      const login = await client.postRequest("/login");
      lightyAssert.responseRedirectsTo(login, "/me");
      lightyAssert.cookieExists(login, "sid");
      lightyAssert.cookieExists(login, "theme");

      const me = await client.getRequest(login.headers.location);
      lightyAssert.bodyEquals(me, { sid: "session-1" });
      assert.throws(
        () => lightyAssert.cookieExists(me, "sid"),
        /it set no cookies/,
      );
      lightyAssert.responseIsOk(await client.getRequest("/me"));

      const logout = await client.postRequest("/logout");
      lightyAssert.responseIsNoContent(logout);
      lightyAssert.cookieExists(logout, "sid");
      assert.deepEqual(cookieJar.stored(), { theme: "dark" });

      lightyAssert.responseIsUnauthorized(await client.getRequest("/me"));
      assert.deepEqual(cookieJar.stored(), { theme: "dark", denied: "1" });
    });
  });

  it("isolates simultaneous clients unless they share a jar", async () => {
    await withLocalHttpServer(createSessionApp(), async (baseUrl) => {
      const shared = createCookieJar();
      const ada = createClient({ baseUrl, cookieJar: shared });
      const adaToo = createClient({ baseUrl, cookieJar: shared });
      const grace = createClient({ baseUrl, cookieJar: createCookieJar() });
      const anonymous = createClient({ baseUrl, cookieJar: createCookieJar() });

      await ada.postRequest("/login");
      await grace.postRequest("/login");

      const results = await Promise.all(
        [ada, adaToo, grace, anonymous].map((client) =>
          client.getRequest("/me"),
        ),
      );

      assert.deepEqual(
        results.map(({ data }) => data),
        [
          { sid: "session-1" },
          { sid: "session-1" },
          { sid: "session-2" },
          { code: "signed_out" },
        ],
      );
    });
  });

  it("stores cookies without reading a streamed body", async () => {
    await withLocalHttpServer(
      (_req, res) => sendJson(res, 200, { id: 1 }, { "set-cookie": "sid=1" }),
      async (baseUrl) => {
        const cookieJar = createCookieJar();
        const result = await createClient({ baseUrl, cookieJar }).getRequest(
          "/",
          { responseType: "stream" },
        );

        assert.deepEqual(cookieJar.stored(), { sid: "1" });
        assert.equal(result.response.bodyUsed, false);
        assert.deepEqual(await result.response.json(), { id: 1 });
      },
    );
  });

  it("stores cookies when the body times out", async () => {
    await withLocalHttpServer(
      (_req, res) => {
        res.writeHead(200, { "set-cookie": "sid=1" });
        res.write("partial");
      },
      async (baseUrl) => {
        const cookieJar = createCookieJar();

        await assert.rejects(
          createClient({ baseUrl, cookieJar }).getRequest("/", {
            timeoutMs: 250,
          }),
          { name: "TimeoutError" },
        );
        assert.deepEqual(cookieJar.stored(), { sid: "1" });
      },
    );
  });

  it("keeps jar values out of log entries", async () => {
    const entries = [];
    const record = (entry) => void entries.push(entry);

    await withLocalHttpServer(createSessionApp(), async (baseUrl) => {
      const client = createClient({
        baseUrl,
        cookieJar: createCookieJar({ sid: "jar-secret" }),
        logger: {
          level: "verbose",
          requestStart: record,
          response: record,
          requestEnd: record,
        },
      });
      await client.getRequest("/me");
      await client.postRequest("/login");
    });

    assert.equal(entries.length, 6);
    assert.equal(entries[0].headers.Cookie, "[REDACTED]");
    assert.doesNotMatch(
      JSON.stringify(entries),
      /jar-secret|session-|denied=|theme=/,
    );
  });
});
