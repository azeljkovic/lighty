import {
  check,
  fail,
  formatThrown,
  isThenable,
  type AssertionScope,
  type StackStartFn,
  type FailureFormatter,
} from "./format.js";
import { getResponse, type ResponseAssertionTarget } from "./targets.js";

export function headerExists(
  response: ResponseAssertionTarget,
  headerName: string,
) {
  const scope = scopeFor("headerExists", headerExists, response);
  const actual = getResponse(response);

  check(actual.headers.has(headerName), scope, (format) => ({
    message: missingHeaderMessage(actual.headers, headerName, format),
  }));
}

/**
 * Checks that the response has no header named `headerName`, compared
 * case-insensitively. A header with an empty value counts as present. The
 * failure message names the header but never prints its value.
 */
export function headerIsAbsent(
  response: ResponseAssertionTarget,
  headerName: string,
) {
  const scope = scopeFor("headerIsAbsent", headerIsAbsent, response);
  const actual = getResponse(response);

  check(!actual.headers.has(headerName), scope, (format) => ({
    message: `Expected response header ${format.value(headerName)} to be absent; it was present (value not shown)`,
  }));
}

export function headerIs(
  response: ResponseAssertionTarget,
  headerName: string,
  expectedValue: string,
) {
  expectHeaderValue(
    scopeFor("headerIs", headerIs, response),
    headerName,
    expectedValue,
  );
}

export function headerIncludes(
  response: ResponseAssertionTarget,
  headerName: string,
  expectedValue: string,
) {
  const scope = scopeFor("headerIncludes", headerIncludes, response);
  const actual = getResponse(response);
  const headerValue = actual.headers.get(headerName);

  check(headerValue?.includes(expectedValue), scope, (format) => ({
    message: `Response header "${headerName}" did not include ${format.headerValue(headerName, expectedValue)}; received ${format.headerValue(headerName, headerValue)}${formatAvailableHeadersSuffix(actual.headers, format)}`,
  }));
}

export function headerMatches(
  response: ResponseAssertionTarget,
  headerName: string,
  expectedPattern: RegExp,
) {
  const scope = scopeFor("headerMatches", headerMatches, response);
  const actual = getResponse(response);
  const headerValue = actual.headers.get(headerName);

  expectedPattern.lastIndex = 0;

  check(
    headerValue != null && expectedPattern.test(headerValue),
    scope,
    (format) => ({
      message: `Response header "${headerName}" did not match ${String(expectedPattern)}; received ${format.headerValue(headerName, headerValue)}${formatAvailableHeadersSuffix(actual.headers, format)}`,
    }),
  );
}

export function headerSatisfies(
  response: ResponseAssertionTarget,
  headerName: string,
  predicate: (headerValue: string) => boolean,
  message = `Response header "${headerName}" did not match the expected condition`,
) {
  const scope = scopeFor("headerSatisfies", headerSatisfies, response);
  const actual = getResponse(response);
  const headerValue = actual.headers.get(headerName);

  check(headerValue != null, scope, (format) => ({
    message: missingHeaderMessage(actual.headers, headerName, format),
  }));

  let passed: boolean;
  try {
    passed = predicate(headerValue);
  } catch (error) {
    fail(scope, (format) => ({
      message: `Response header "${headerName}" predicate threw while evaluating received value ${format.headerValue(headerName, headerValue)}: ${formatThrown(error)}`,
      actual: format.headerValue(headerName, headerValue),
      expected: true,
      operator: "headerSatisfies predicate",
      cause: error,
    }));
  }

  check(!isThenable(passed), scope, () => ({
    message: `Response header "${headerName}" predicate must be synchronous; received a thenable`,
  }));

  check(passed, scope, (format) => ({
    message: `${message}; received ${format.headerValue(headerName, headerValue)} for response header "${headerName}"`,
  }));
}

export function headerContentTypeIs(
  response: ResponseAssertionTarget,
  expectedValue: string,
) {
  expectHeaderValue(
    scopeFor("headerContentTypeIs", headerContentTypeIs, response),
    "content-type",
    expectedValue,
  );
}

function scopeFor(
  assertion: string,
  stackStartFn: StackStartFn,
  target: ResponseAssertionTarget,
): AssertionScope {
  return { assertion, stackStartFn, target };
}

function expectHeaderValue(
  scope: AssertionScope,
  headerName: string,
  expectedValue: string,
) {
  const actual = getResponse(scope.target as ResponseAssertionTarget);
  const headerValue = actual.headers.get(headerName);

  check(headerValue === expectedValue, scope, (format) => ({
    message: `Response header "${headerName}" did not match the expected value; expected ${format.headerValue(headerName, expectedValue)}, received ${format.headerValue(headerName, headerValue)}${formatAvailableHeadersSuffix(actual.headers, format)}`,
    actual:
      headerValue == null
        ? null
        : format.headerPreview(headerName, headerValue),
    expected: format.headerPreview(headerName, expectedValue),
    operator: "strictEqual",
  }));
}

function missingHeaderMessage(
  headers: Headers,
  headerName: string,
  format: FailureFormatter,
): string {
  return `Expected response header "${headerName}" to exist; available headers: ${formatAvailableHeaderNames(headers, format)}`;
}

function formatAvailableHeadersSuffix(
  headers: Headers,
  format: FailureFormatter,
): string {
  return `; available headers: ${formatAvailableHeaderNames(headers, format)}`;
}

function formatAvailableHeaderNames(
  headers: Headers,
  format: FailureFormatter,
): string {
  if (typeof headers.keys !== "function") {
    return "unknown";
  }

  const headerNames = Array.from(headers.keys());

  if (headerNames.length === 0) {
    return "none";
  }

  return headerNames.map((headerName) => format.value(headerName)).join(", ");
}
