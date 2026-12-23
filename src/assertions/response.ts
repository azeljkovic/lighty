import type { RequestResult } from "../requests/index.js";
import { check, type AssertionScope, type StackStartFn } from "./format.js";
import {
  describeExpectedRedirect,
  expectRedirectDestination,
  resolveRedirectMatch,
  type RedirectMatchOptions,
} from "./redirects.js";
import { getResponse, type ResponseAssertionTarget } from "./targets.js";

export function responseIsOk(response: ResponseAssertionTarget) {
  const scope = scopeFor("responseIsOk", responseIsOk, response);
  const actual = getResponse(response);

  check(actual.status >= 200 && actual.status <= 299, scope, () => ({
    message: `Response not ok (outside of range 200-299), received ${formatResponseStatus(actual)}`,
  }));
}

export function responseIsSuccessful(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("responseIsSuccessful", responseIsSuccessful, response),
    200,
    299,
  );
}

export function responseIsRedirect(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("responseIsRedirect", responseIsRedirect, response),
    300,
    399,
  );
}

/**
 * Checks that fetch followed a redirect and that the final response URL
 * matches `url`. Only the path is compared unless `options.match` says
 * otherwise, so by default a redirect to another origin or query passes.
 *
 * With `match: "url"`, a relative `url` is resolved against the original
 * request URL. The final URL never has a fragment, because fetch removes it.
 */
export function responseWasRedirectedTo(
  response: ResponseAssertionTarget,
  url: string | URL,
  options?: RedirectMatchOptions,
) {
  const match = resolveRedirectMatch(options);
  const scope = scopeFor(
    "responseWasRedirectedTo",
    responseWasRedirectedTo,
    response,
  );
  const actual = getResponse(response);

  check(actual.redirected === true, scope, (format) => ({
    message: `Response was not redirected to ${describeExpectedRedirect(url, match, format)}`,
    actual: actual.redirected,
    expected: true,
    operator: "strictEqual",
  }));

  check(actual.url, scope, (format) => ({
    message: `Response redirect target URL was empty; expected ${describeExpectedRedirect(url, match, format)}`,
  }));

  expectRedirectDestination(
    scope,
    {
      value: actual.url,
      label: "Response redirect target",
      response: actual,
    },
    url,
    match,
  );
}

/**
 * Checks for a 3xx status and a `Location` header that matches `url`. Only the
 * path is compared unless `options.match` says otherwise, so by default a
 * redirect to another origin or query passes.
 *
 * With `match: "url"`, a relative `Location` is resolved against the response
 * URL and a relative `url` against the original request URL.
 */
export function responseRedirectsTo(
  response: ResponseAssertionTarget,
  url: string | URL,
  options?: RedirectMatchOptions,
) {
  const match = resolveRedirectMatch(options);
  const scope = scopeFor("responseRedirectsTo", responseRedirectsTo, response);

  expectStatusInRange(scope, 300, 399);

  const actual = getResponse(response);
  const location = actual.headers.get("location");

  check(location, scope, (format) => ({
    message: `Response redirect location header was empty; expected ${describeExpectedRedirect(url, match, format)}`,
  }));

  expectRedirectDestination(
    scope,
    {
      value: location,
      label: "Response redirect location",
      response: actual,
    },
    url,
    match,
  );
}

export function responseIsClientError(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("responseIsClientError", responseIsClientError, response),
    400,
    499,
  );
}

export function responseIsCreated(response: ResponseAssertionTarget) {
  expectStatus(scopeFor("responseIsCreated", responseIsCreated, response), 201);
}

export function responseIsAccepted(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsAccepted", responseIsAccepted, response),
    202,
  );
}

export function responseIsNoContent(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsNoContent", responseIsNoContent, response),
    204,
  );
}

export function responseIsBadRequest(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsBadRequest", responseIsBadRequest, response),
    400,
  );
}

export function responseIsUnauthorized(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsUnauthorized", responseIsUnauthorized, response),
    401,
  );
}

export function responseIsForbidden(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsForbidden", responseIsForbidden, response),
    403,
  );
}

export function responseIsNotFound(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsNotFound", responseIsNotFound, response),
    404,
  );
}

export function responseIsConflict(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsConflict", responseIsConflict, response),
    409,
  );
}

export function responseIsUnprocessableEntity(
  response: ResponseAssertionTarget,
) {
  expectStatus(
    scopeFor(
      "responseIsUnprocessableEntity",
      responseIsUnprocessableEntity,
      response,
    ),
    422,
  );
}

export function responseIsTooManyRequests(response: ResponseAssertionTarget) {
  expectStatus(
    scopeFor("responseIsTooManyRequests", responseIsTooManyRequests, response),
    429,
  );
}

export function responseIsServerError(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("responseIsServerError", responseIsServerError, response),
    500,
    599,
  );
}

export function statusCodeIs2xx(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("statusCodeIs2xx", statusCodeIs2xx, response),
    200,
    299,
  );
}

export function statusCodeIs3xx(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("statusCodeIs3xx", statusCodeIs3xx, response),
    300,
    399,
  );
}

export function statusCodeIs4xx(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("statusCodeIs4xx", statusCodeIs4xx, response),
    400,
    499,
  );
}

export function statusCodeIs5xx(response: ResponseAssertionTarget) {
  expectStatusInRange(
    scopeFor("statusCodeIs5xx", statusCodeIs5xx, response),
    500,
    599,
  );
}

export function statusCodeIs(
  response: ResponseAssertionTarget,
  statusCode: number,
) {
  expectStatus(scopeFor("statusCodeIs", statusCodeIs, response), statusCode);
}

export function statusCodeIsOneOf(
  response: ResponseAssertionTarget,
  statusCodes: number[],
) {
  const scope = scopeFor("statusCodeIsOneOf", statusCodeIsOneOf, response);
  const actual = getResponse(response);

  check(statusCodes.includes(actual.status), scope, () => ({
    message: `Response status ${formatResponseStatus(actual)} was not one of: ${statusCodes.join(", ")}`,
  }));
}

export function statusCodeIsInRange(
  response: ResponseAssertionTarget,
  minStatusCode: number,
  maxStatusCode: number,
) {
  expectStatusInRange(
    scopeFor("statusCodeIsInRange", statusCodeIsInRange, response),
    minStatusCode,
    maxStatusCode,
  );
}

/**
 * Checks that `result.durationMs` is strictly less than `limitMs`. The duration
 * covers fetch, followed redirects and the body read; see
 * `RequestResult.durationMs`. A native `Response` has no duration.
 */
export function responseTimeIsBelow(
  result: RequestResult<unknown>,
  limitMs: number,
) {
  if (!Number.isFinite(limitMs) || limitMs <= 0) {
    throw new TypeError("limitMs must be a finite, positive number");
  }

  const scope = scopeFor("responseTimeIsBelow", responseTimeIsBelow, result);
  getResponse(result);
  // Untyped callers can pass anything, including a native Response.
  const durationMs: unknown = result.durationMs;

  check(durationMs !== undefined, scope, () => ({
    message:
      "Response time is unknown because durationMs is missing; pass the complete result returned by a lighty request",
  }));

  check(isDuration(durationMs), scope, (format) => ({
    message: `Response durationMs must be a finite, nonnegative number; received ${format.value(durationMs)}`,
  }));

  check(durationMs < limitMs, scope, () => ({
    message: `Response took ${formatMs(durationMs)} ms; expected less than ${limitMs} ms`,
    actual: durationMs,
    expected: limitMs,
    operator: "<",
  }));
}

function isDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Rounds to microseconds for display only. */
function formatMs(durationMs: number): string {
  return String(Number(durationMs.toFixed(3)));
}

function scopeFor(
  assertion: string,
  stackStartFn: StackStartFn,
  target: ResponseAssertionTarget,
): AssertionScope {
  return { assertion, stackStartFn, target };
}

function expectStatus(scope: AssertionScope, statusCode: number) {
  const actual = getResponse(scope.target as ResponseAssertionTarget);

  check(actual.status === statusCode, scope, () => ({
    message: `Response status ${formatResponseStatus(actual)} does not match the expected status code ${statusCode}`,
    actual: actual.status,
    expected: statusCode,
    operator: "strictEqual",
  }));
}

function expectStatusInRange(
  scope: AssertionScope,
  minStatusCode: number,
  maxStatusCode: number,
) {
  const actual = getResponse(scope.target as ResponseAssertionTarget);

  check(
    actual.status >= minStatusCode && actual.status <= maxStatusCode,
    scope,
    () => ({
      message: `Response status ${formatResponseStatus(actual)} was not between ${minStatusCode} and ${maxStatusCode}`,
    }),
  );
}

/** The request URL is part of the failure headline, so it is not repeated here. */
function formatResponseStatus(response: Response): string {
  return response.statusText
    ? `${response.status} ${response.statusText}`
    : String(response.status);
}
