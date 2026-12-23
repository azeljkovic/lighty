import { setImmediate as nextTick } from "node:timers/promises";

/**
 * A cookie jar double that records its calls. It keeps names and values and
 * drops cookies with Max-Age=0, but ignores every other attribute.
 */
export function createCookieJar(initial = {}) {
  const cookies = new Map(Object.entries(initial));
  const calls = [];

  return {
    calls,
    stored: () => Object.fromEntries(cookies),
    getCookieString: async (url) => {
      await nextTick();
      calls.push(["get", url]);
      return Array.from(cookies, ([name, value]) => `${name}=${value}`).join(
        "; ",
      );
    },
    setCookie: async (cookie, url) => {
      await nextTick();
      calls.push(["set", cookie, url]);
      const [, name, value] = /^([^=;]+)=([^;]*)/.exec(cookie);
      if (/;\s*max-age=0/i.test(cookie)) {
        cookies.delete(name);
      } else {
        cookies.set(name, value);
      }
    },
  };
}
