import {
  check,
  fail,
  type AssertionScope,
  type FailureFormatter,
} from "./format.js";
import { getRequestUrl } from "./targets.js";

/**
 * How much of a redirect destination is compared.
 *
 * - `"path"` (default): the path only. The origin and query are not checked.
 * - `"pathAndQuery"`: the path and the exact query, including parameter order
 *   and repeated keys. The origin is not checked.
 * - `"url"`: the origin, path, exact query and fragment.
 */
export type RedirectMatch = "path" | "pathAndQuery" | "url";

export interface RedirectMatchOptions {
  match?: RedirectMatch;
}

/** The destination a response reports, and how failures refer to it. */
interface RedirectDestination {
  value: string;
  /** For example `Response redirect location`. */
  label: string;
  response: Response;
}

// Only lets relative URLs be parsed; its origin is never compared or printed.
const PLACEHOLDER_BASE = "http://lighty.local";

const MATCH_LABELS: Record<RedirectMatch, string> = {
  path: "path",
  pathAndQuery: "path and query",
  url: "URL",
};

export function resolveRedirectMatch(
  options: RedirectMatchOptions | undefined,
): RedirectMatch {
  const match = options?.match;

  if (match === undefined) {
    return "path";
  }

  if (match !== "path" && match !== "pathAndQuery" && match !== "url") {
    throw new TypeError('match must be "path", "pathAndQuery" or "url"');
  }

  return match;
}

/** Previews an expectation before there is a destination to compare it with. */
export function describeExpectedRedirect(
  expected: string | URL,
  match: RedirectMatch,
  format: FailureFormatter,
): string {
  const value = String(expected);

  return format.value(
    match === "path" && URL.canParse(value, PLACEHOLDER_BASE)
      ? printable(new URL(value, PLACEHOLDER_BASE), match, format)
      : format.url(value),
  );
}

export function expectRedirectDestination(
  scope: AssertionScope,
  destination: RedirectDestination,
  expected: string | URL,
  match: RedirectMatch,
) {
  const { label, response } = destination;
  const expectedValue = String(expected);

  const actualUrl = parseUrl(
    scope,
    destination.value,
    label,
    match,
    responseBaseUrl(scope.target, response, destination.value),
    "the response URL is unknown",
  );
  // Resolved against the request, never the destination: a relative
  // expectation must not adopt the origin it is meant to check.
  const expectedUrl = parseUrl(
    scope,
    expectedValue,
    "Expected redirect URL",
    match,
    requestBaseUrl(scope.target, response, expectedValue),
    `the original request URL is unknown; pass an absolute URL to use match: "${match}"`,
  );
  const differences = findDifferences(actualUrl, expectedUrl, match);

  check(differences.length === 0, scope, (format) => {
    const received =
      match === "path"
        ? format.url(destination.value)
        : printable(actualUrl, match, format);
    const expectedText = printable(expectedUrl, match, format);

    return {
      message: [
        `${label} ${format.value(received)} does not match the expected ${MATCH_LABELS[match]} ${format.value(expectedText)}`,
        ...(match === "path"
          ? []
          : [describeDifferences(differences, response.redirected === true)]),
      ].join("; "),
      actual: printable(actualUrl, match, format),
      expected: expectedText,
      operator: "strictEqual",
    };
  });
}

function parseUrl(
  scope: AssertionScope,
  value: string,
  label: string,
  match: RedirectMatch,
  baseUrl: string | undefined,
  missingBaseReason: string,
): URL {
  // Path matching treats every relative URL as rooted at "/".
  const base = match === "path" ? undefined : baseUrl;

  if (!URL.canParse(value, base ?? PLACEHOLDER_BASE)) {
    fail(scope, (format) => ({
      message: `${label} ${format.value(format.url(value))} is not valid`,
    }));
  }

  const needsBase =
    match !== "path" &&
    base === undefined &&
    !URL.canParse(value) &&
    !(match === "pathAndQuery" && /^\s*[/\\]/.test(value));

  if (needsBase) {
    fail(scope, (format) => ({
      message: `${label} ${format.value(format.url(value))} is relative and ${missingBaseReason}`,
    }));
  }

  return new URL(value, base ?? PLACEHOLDER_BASE);
}

function responseBaseUrl(
  target: unknown,
  response: Response,
  value: string,
): string | undefined {
  if (response.url) {
    return absoluteUrl(response.url);
  }

  return response.redirected === true
    ? undefined
    : recordedRequestUrl(target, value);
}

function requestBaseUrl(
  target: unknown,
  response: Response,
  value: string,
): string | undefined {
  // Without a followed redirect, the response URL is the request URL.
  return response.redirected === true
    ? recordedRequestUrl(target, value)
    : responseBaseUrl(target, response, value);
}

/**
 * The request URL recorded on a result. Its query is redacted, so it cannot be
 * the base for an empty or fragment-only URL, which would inherit that query.
 */
function recordedRequestUrl(
  target: unknown,
  value: string,
): string | undefined {
  return /^\s*(#|$)/.test(value)
    ? undefined
    : absoluteUrl(getRequestUrl(target));
}

function absoluteUrl(url: string | undefined): string | undefined {
  return url !== undefined && URL.canParse(url) ? url : undefined;
}

type UrlPart = "origin" | "path" | "query" | "fragment";

function findDifferences(
  actual: URL,
  expected: URL,
  match: RedirectMatch,
): UrlPart[] {
  const differences: UrlPart[] = [];

  // `URL.origin` is "null" for every custom scheme, so compare its parts.
  if (
    match === "url" &&
    (actual.protocol !== expected.protocol || actual.host !== expected.host)
  ) {
    differences.push("origin");
  }
  if (actual.pathname !== expected.pathname) {
    differences.push("path");
  }
  if (match !== "path" && actual.search !== expected.search) {
    differences.push("query");
  }
  if (match === "url" && actual.hash !== expected.hash) {
    differences.push("fragment");
  }

  return differences;
}

/**
 * Names what differs, because redacted query values and fragments, which are
 * never printed, can make two different URLs look the same.
 */
function describeDifferences(
  differences: readonly UrlPart[],
  followed: boolean,
): string {
  const description = `differs in ${differences
    .map((part) => (part === "fragment" ? "fragment (value not shown)" : part))
    .join(", ")}`;

  return followed && differences.includes("fragment")
    ? `${description}. fetch removes fragments from the URL of a followed response; expect a URL without one, or check the Location header with redirect: "manual"`
    : description;
}

/** The compared part of a URL, redacted. */
function printable(
  url: URL,
  match: RedirectMatch,
  format: FailureFormatter,
): string {
  const redacted = new URL(format.url(url.href));

  switch (match) {
    case "path":
      return redacted.pathname;
    case "pathAndQuery":
      return `${redacted.pathname}${redacted.search}`;
    case "url":
      return redacted.href;
  }
}
