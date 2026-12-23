import type { AfterResponseFailure } from "./hooks.js";
import { runUnlessAborted } from "./internals.js";
import type { CookieJar, RequestRedirectMode } from "./types.js";

export function validateCookieJar(
  cookieJar: CookieJar | undefined,
): CookieJar | undefined {
  if (
    cookieJar !== undefined &&
    (typeof cookieJar?.getCookieString !== "function" ||
      typeof cookieJar.setCookie !== "function")
  ) {
    throw new TypeError(
      "cookieJar must have getCookieString and setCookie methods",
    );
  }

  return cookieJar;
}

/**
 * Fetch hides the responses it follows, so their cookies would be lost. A
 * request with a jar therefore returns redirects unless told to reject them.
 */
export function resolveRedirectMode(
  redirect: RequestRedirectMode | undefined,
  cookieJar: CookieJar | undefined,
): RequestRedirectMode | undefined {
  if (!cookieJar) {
    return redirect;
  }

  if (redirect === "follow") {
    throw new TypeError(
      'redirect: "follow" cannot be used with a cookieJar, because cookies set by the intermediate responses would be lost. Omit redirect and request the location header\'s URL yourself, or use a client without a cookieJar',
    );
  }

  return redirect ?? "manual";
}

/**
 * Adds the jar's cookies for `url`. A `Cookie` header that is already present
 * wins, even if it is empty, and is never combined with the jar's cookies.
 */
export async function applyCookies(
  cookieJar: CookieJar | undefined,
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<Record<string, string>> {
  if (
    !cookieJar ||
    Object.keys(headers).some((name) => name.toLowerCase() === "cookie")
  ) {
    return headers;
  }

  const cookies: unknown = await runUnlessAborted(
    async () => cookieJar.getCookieString(url.href),
    signal,
  );

  if (typeof cookies !== "string") {
    throw new TypeError(
      "cookieJar.getCookieString must return a string or a promise of one",
    );
  }

  return cookies === "" ? headers : { ...headers, Cookie: cookies };
}

/**
 * Stores cookies one at a time, because a later one can replace an earlier
 * one. A rejected cookie does not stop the others from being stored. The first
 * failure is returned so that HTTP and decode errors can take precedence.
 */
export async function storeCookies(
  cookieJar: CookieJar | undefined,
  cookies: readonly string[],
  url: string,
): Promise<AfterResponseFailure | undefined> {
  let failure: AfterResponseFailure | undefined;

  if (cookieJar) {
    for (const cookie of cookies) {
      try {
        await cookieJar.setCookie(cookie, url);
      } catch (error) {
        failure ??= { error };
      }
    }
  }

  return failure;
}
