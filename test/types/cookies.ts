// Compile-only consumer fixtures for cookie types. Run with
// `pnpm run test:types` after building; nothing here is executed.
import {
  cookieExists,
  createClient,
  customRequest,
  getRequest,
  lightyAssert,
  type CookieJar,
} from "@azeljkovic/lighty";

const synchronousJar: CookieJar = {
  getCookieString: (url) => (url.startsWith("https:") ? "sid=1" : ""),
  setCookie: (cookie, url) => {
    console.log(cookie.length, url.length);
  },
};
const asynchronousJar: CookieJar = {
  getCookieString: async () => "sid=1",
  // The stored cookie that some jars return is ignored.
  setCookie: async (cookie) => ({ cookie }),
};

const client = createClient({ cookieJar: synchronousJar });
createClient({ cookieJar: asynchronousJar, responseParserScope: "success" });

const result = await client.getRequest<{ id: number }>("/me");
const id: number = result.data.id;
void id;

cookieExists(result, "sid");
lightyAssert.cookieExists(new Response(), "sid");

// @ts-expect-error -- the jar must be able to store cookies
createClient({ cookieJar: { getCookieString: () => "" } });
createClient({
  // @ts-expect-error -- the cookie header is a string
  cookieJar: { getCookieString: () => ["sid=1"], setCookie: () => {} },
});
// @ts-expect-error -- a jar belongs to a client, not to one request
await client.getRequest("/me", { cookieJar: synchronousJar });
// @ts-expect-error -- direct helpers have no session
await getRequest("https://api.example.test", { cookieJar: synchronousJar });
await customRequest({
  method: "GET",
  url: "https://api.example.test",
  // @ts-expect-error -- direct helpers have no session
  cookieJar: synchronousJar,
});
// @ts-expect-error -- a parsed body has no cookies
cookieExists({ id: 1 }, "sid");
