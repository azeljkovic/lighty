// Runs in a separate project that has the packed lighty and tough-cookie
// installed; see package-smoke.test.js. Neither is a dependency of this
// repository, so the file is not part of any tsconfig here.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient, lightyAssert, withServer } from "@azeljkovic/lighty";
import { CookieJar } from "tough-cookie";

// The documented login, authenticated request and logout.
const sessions = new Set<string>();
const server = createServer((req, res) => {
  const sid = /sid=(\w+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";

  if (req.url === "/login") {
    sessions.add("s1");
    res.setHeader("set-cookie", ["sid=s1; Path=/; HttpOnly", "theme=dark"]);
    res.writeHead(302, { location: "/me" });
  } else if (!sessions.has(sid)) {
    res.statusCode = 401;
  } else if (req.url === "/logout") {
    sessions.delete(sid);
    res.setHeader("set-cookie", "sid=; Path=/; Max-Age=0");
  }
  res.end();
});

await withServer(server, async (anonymous) => {
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookieJar = new CookieJar();
  const client = createClient({ baseUrl, cookieJar });
  const other = createClient({ baseUrl, cookieJar: new CookieJar() });

  const login = await client.postRequest("/login");
  lightyAssert.responseRedirectsTo(login, "/me");
  lightyAssert.cookieExists(login, "sid");

  lightyAssert.responseIsOk(await client.getRequest("/me"));
  lightyAssert.responseIsUnauthorized(await other.getRequest("/me"));
  lightyAssert.responseIsUnauthorized(await anonymous.getRequest("/me"));

  lightyAssert.responseIsOk(await client.postRequest("/logout"));
  assert.equal(await cookieJar.getCookieString(baseUrl), "theme=dark");
  lightyAssert.responseIsUnauthorized(await client.getRequest("/me"));
});

// Cookie policy, with fetch replaced so that any host can be used.
const originalFetch = globalThis.fetch;
let setCookies: string[] = [];
let sentCookie: string | null = null;
globalThis.fetch = async (_url, init) => {
  sentCookie = new Headers(init?.headers).get("cookie");
  return new Response(null, {
    headers: setCookies.map((cookie): [string, string] => [
      "set-cookie",
      cookie,
    ]),
  });
};

try {
  const origin = "https://app.example.com";
  const client = createClient({ cookieJar: new CookieJar() });
  const receive = async (...cookies: string[]) => {
    setCookies = cookies;
    await client.getRequest(`${origin}/`);
    setCookies = [];
  };
  const sentTo = async (url: string, headers?: Record<string, string>) => {
    await client.getRequest(url, { headers });
    return sentCookie;
  };

  await receive(
    "a=1; Path=/; Expires=Wed, 21 Oct 2099 07:28:00 GMT",
    "b=1; Path=/admin",
    "c=1; Path=/; Secure",
    "d=1; Path=/; Domain=example.com",
  );
  assert.equal(await sentTo(`${origin}/`), "a=1; c=1; d=1");
  assert.equal(await sentTo(`${origin}/admin/users`), "b=1; a=1; c=1; d=1");
  assert.equal(await sentTo("http://app.example.com/"), "a=1; d=1");
  assert.equal(await sentTo("https://other.example.com/"), "d=1");
  assert.equal(await sentTo("https://example.org/"), null);
  assert.equal(await sentTo(`${origin}/`, { cookie: "x=1" }), "x=1");

  await receive(
    "a=2; Path=/",
    "c=; Path=/; Secure; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  );
  assert.equal(await sentTo(`${origin}/`), "a=2; d=1");

  // A cookie for a foreign domain is reported, unless the jar ignores it.
  await assert.rejects(receive("e=1; Domain=example.org"), /domain/i);
  const jar = new CookieJar();
  setCookies = ["e=1; Domain=example.org", "f=1"];
  await createClient({
    cookieJar: {
      getCookieString: (url) => jar.getCookieString(url),
      setCookie: (cookie, url) =>
        jar.setCookie(cookie, url, { ignoreError: true }),
    },
  }).getRequest(`${origin}/`);
  assert.equal(await jar.getCookieString(origin), "f=1");
} finally {
  globalThis.fetch = originalFetch;
}
