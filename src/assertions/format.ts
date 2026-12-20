import * as assert from "node:assert";
import { inspect, isDeepStrictEqual } from "node:util";
import { getRedactionRules } from "../requests/metadata.js";
import {
  DEFAULT_PREVIEW_LIMITS,
  redactedPreviewAt,
  redactHeaderValue,
  redactUrlString,
  type PreviewLimits,
  type RedactionRules,
} from "../utils/logger.js";
import { describeTarget, type TargetDescription } from "./targets.js";

export type PathPart = string | number | symbol;
/** The public assertion; stack frames above it are hidden from failures. */
export type StackStartFn = (...args: never[]) => unknown;

const MAX_VALUE_CHARS = 1_000;

/*
 * Reporters print `actual` and `expected` and Node appends a diff of them to
 * the message, so they get tighter limits than the previews in the message.
 */
const REPORTER_PREVIEW_LIMITS: PreviewLimits = {
  maxDepth: 4,
  maxArrayLength: 5,
  maxKeys: 15,
  maxStringLength: 120,
};
const MAX_MESSAGE_CHARS = 4_000;

/** The public assertion being evaluated and the value it was called with. */
export interface AssertionScope {
  assertion: string;
  stackStartFn: StackStartFn;
  target: unknown;
}

/** Formats values for a failure message using the target's redaction rules. */
export interface FailureFormatter {
  /** A redacted, bounded preview of `value`, the value found at `path` in its root. */
  value(value: unknown, path?: readonly PathPart[]): string;
  /** A redacted, bounded preview of the value at `path` inside `root`. */
  valueAt(root: unknown, path: readonly PathPart[]): string;
  /** A redacted, bounded copy of the value at `path` inside `root`. */
  previewAt(root: unknown, path: readonly PathPart[]): unknown;
  headerValue(name: string, value: string | null): string;
  /** A redacted, bounded copy of a header value, for `actual` and `expected`. */
  headerPreview(name: string, value: string): string;
  url(url: string): string;
  path(path: readonly PathPart[]): string;
}

export interface FailureDetail {
  message: string;
  operator?: string;
  /** Printed by test reporters; pass previews from the formatter, never raw payloads. */
  actual?: unknown;
  expected?: unknown;
  cause?: unknown;
}

/**
 * Asserts `condition`. The failure message is only built when it fails, so
 * passing assertions never format or redact payloads.
 */
export function check(
  condition: unknown,
  scope: AssertionScope,
  detail: (format: FailureFormatter) => FailureDetail,
): asserts condition {
  if (!condition) {
    fail(scope, (format) => ({
      actual: condition,
      expected: true,
      operator: "==",
      ...detail(format),
    }));
  }
}

export function fail(
  scope: AssertionScope,
  detail: (format: FailureFormatter) => FailureDetail,
): never {
  const description = describeTarget(scope.target);
  const rules = getRedactionRules(scope.target, description.response);
  const formatter = createFormatter(rules);
  const resolved = detail(formatter);
  const message = truncate(
    [formatHeadline(scope.assertion, description, formatter), resolved.message]
      .filter(Boolean)
      .join("\n"),
    MAX_MESSAGE_CHARS,
  );

  const options: assert.AssertionErrorOptions = {
    message,
    operator: resolved.operator ?? "fail",
    stackStartFn: scope.stackStartFn,
  };

  if ("actual" in resolved) {
    options.actual = resolved.actual;
  }
  if ("expected" in resolved) {
    options.expected = resolved.expected;
  }

  const error = new assert.AssertionError(options);

  if ("cause" in resolved) {
    // Non-enumerable so that reporters which print own properties do not
    // print the original error, which may contain unredacted values.
    Object.defineProperty(error, "cause", {
      configurable: true,
      value: resolved.cause,
      writable: true,
    });
  }

  throw error;
}

function formatHeadline(
  assertion: string,
  description: TargetDescription,
  format: FailureFormatter,
): string {
  const request = [
    description.method,
    description.url === undefined ? undefined : format.url(description.url),
  ]
    .filter(Boolean)
    .join(" ");

  if (description.status === undefined) {
    return request ? `${request} · ${assertion}` : assertion;
  }

  return request
    ? `${request} → ${description.status} · ${assertion}`
    : `status ${description.status} · ${assertion}`;
}

function createFormatter(rules: RedactionRules | undefined): FailureFormatter {
  const valuePreviewAt = (root: unknown, path: readonly PathPart[]) =>
    redactedPreviewAt(root, path, rules, DEFAULT_PREVIEW_LIMITS);
  const previewAt = (root: unknown, path: readonly PathPart[]) =>
    redactedPreviewAt(root, path, rules, REPORTER_PREVIEW_LIMITS);
  const headerPreview = (name: string, value: string) =>
    redactedPreviewAt(
      redactHeaderValue(name, value, rules),
      [],
      rules,
      REPORTER_PREVIEW_LIMITS,
    ) as string;

  return {
    value: (value, path = []) =>
      formatPreview(
        path.length === 0
          ? valuePreviewAt(value, [])
          : valuePreviewAt(nestAtPath(value, path), path),
      ),
    valueAt: (root, path) => formatPreview(valuePreviewAt(root, path)),
    previewAt,
    headerValue: (name, value) =>
      value == null ? "missing" : formatPreview(headerPreview(name, value)),
    headerPreview,
    url: (url) => redactUrlString(url, rules),
    path: formatPath,
  };
}

/** Rebuilds the ancestors of a value so path-based redaction rules apply to it. */
function nestAtPath(value: unknown, path: readonly PathPart[]): unknown {
  return path.reduceRight<unknown>(
    (child, key) =>
      typeof key === "number"
        ? Object.assign([], { [key]: child })
        : { [key]: child },
    value,
  );
}

export function formatPreview(preview: unknown): string {
  return truncate(
    inspect(preview, {
      breakLength: 100,
      depth: 8,
      maxArrayLength: 25,
      maxStringLength: 600,
      sorted: true,
    }),
    MAX_VALUE_CHARS,
  );
}

/** Formats a body path such as `$.profile.roles[0]`. */
export function formatPath(path: readonly PathPart[]): string {
  return path.reduce<string>((formatted, part) => {
    if (typeof part === "number") {
      return `${formatted}[${part}]`;
    }

    if (typeof part === "symbol") {
      return `${formatted}[${part.toString()}]`;
    }

    return /^[A-Za-z_$][\w$]*$/.test(part)
      ? `${formatted}.${part}`
      : `${formatted}[${JSON.stringify(part)}]`;
  }, "$");
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars
    ? `${text.slice(0, maxChars)}… [truncated ${text.length - maxChars} chars]`
    : text;
}

/** Summarizes an error thrown by a caller-provided predicate. */
export function formatThrown(error: unknown): string {
  if (error instanceof Error) {
    return truncate(`${error.name}: ${error.message}`, 300);
  }

  return `${error === null ? "null" : typeof error} value thrown (see error.cause)`;
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export type MismatchKind =
  | "missing"
  | "unequal"
  | "length"
  | "tooShort"
  | "unexpected";

export interface Mismatch {
  kind: MismatchKind;
  path: PathPart[];
  actual: unknown;
  expected: unknown;
}

/**
 * Finds the first place where `actual` does not contain `expectedPartial`.
 * Plain objects match when every expected own key matches; arrays match when
 * every expected index matches the same index in a long-enough actual array.
 * Everything else is compared with deep strict equality.
 */
export function findPartialMismatch(
  actual: unknown,
  expectedPartial: unknown,
  path: PathPart[] = [],
  visiting = new WeakSet<object>(),
): Mismatch | undefined {
  if (Array.isArray(expectedPartial)) {
    if (!Array.isArray(actual)) {
      return { kind: "unequal", path, actual, expected: expectedPartial };
    }

    if (actual.length < expectedPartial.length) {
      return { kind: "tooShort", path, actual, expected: expectedPartial };
    }

    return findInKeys(
      actual,
      expectedPartial,
      Reflect.ownKeys(expectedPartial).filter((key) => key !== "length"),
      path,
      visiting,
      findPartialMismatch,
    );
  }

  if (isPlainObject(expectedPartial)) {
    if (!isPlainObject(actual)) {
      return { kind: "unequal", path, actual, expected: expectedPartial };
    }

    return findInKeys(
      actual,
      expectedPartial,
      Reflect.ownKeys(expectedPartial),
      path,
      visiting,
      findPartialMismatch,
    );
  }

  return isDeepStrictEqual(actual, expectedPartial)
    ? undefined
    : { kind: "unequal", path, actual, expected: expectedPartial };
}

/**
 * Finds the first difference that makes `actual` and `expected` not deeply and
 * strictly equal, descending into plain objects and arrays to locate it.
 */
export function findEqualityMismatch(
  actual: unknown,
  expected: unknown,
  path: PathPart[] = [],
  visiting = new WeakSet<object>(),
): Mismatch | undefined {
  if (isDeepStrictEqual(actual, expected)) {
    return undefined;
  }

  const bothArrays = Array.isArray(actual) && Array.isArray(expected);
  const bothPlain = isPlainObject(actual) && isPlainObject(expected);

  if (!bothArrays && !bothPlain) {
    return { kind: "unequal", path, actual, expected };
  }

  const actualObject = actual as object;
  const expectedObject = expected as object;
  const expectedKeys = Reflect.ownKeys(expectedObject).filter(
    (key) => !bothArrays || key !== "length",
  );
  const nested = findInKeys(
    actualObject,
    expectedObject,
    expectedKeys,
    path,
    visiting,
    findEqualityMismatch,
  );

  if (nested) {
    return nested;
  }

  if (bothArrays) {
    const actualArray = actual as unknown[];
    const expectedArray = expected as unknown[];

    if (actualArray.length !== expectedArray.length) {
      return { kind: "length", path, actual, expected };
    }
  }

  const unexpectedKey = Reflect.ownKeys(actualObject).find(
    (key) =>
      (!bothArrays || key !== "length") && !Object.hasOwn(expectedObject, key),
  );

  if (unexpectedKey !== undefined) {
    return {
      kind: "unexpected",
      path: [...path, arrayKey(bothArrays, unexpectedKey)],
      actual: (actualObject as Record<PropertyKey, unknown>)[unexpectedKey],
      expected: undefined,
    };
  }

  // Same keys and equal children, but not deeply equal: for example a
  // difference in property enumerability or prototype.
  return { kind: "unequal", path, actual, expected };
}

function findInKeys(
  actual: object,
  expected: object,
  keys: readonly PropertyKey[],
  path: PathPart[],
  visiting: WeakSet<object>,
  compare: (
    actual: unknown,
    expected: unknown,
    path: PathPart[],
    visiting: WeakSet<object>,
  ) => Mismatch | undefined,
): Mismatch | undefined {
  if (visiting.has(expected)) {
    return isDeepStrictEqual(actual, expected)
      ? undefined
      : { kind: "unequal", path, actual, expected };
  }

  visiting.add(expected);

  try {
    const isArray = Array.isArray(actual) && Array.isArray(expected);

    for (const key of keys) {
      const childPath = [...path, arrayKey(isArray, key)];
      const expectedChild = (expected as Record<PropertyKey, unknown>)[key];

      if (!Object.hasOwn(actual, key)) {
        return {
          kind: "missing",
          path: childPath,
          actual: undefined,
          expected: expectedChild,
        };
      }

      const mismatch = compare(
        (actual as Record<PropertyKey, unknown>)[key],
        expectedChild,
        childPath,
        visiting,
      );

      if (mismatch) {
        return mismatch;
      }
    }

    return undefined;
  } finally {
    visiting.delete(expected);
  }
}

function arrayKey(isArray: boolean, key: PropertyKey): PathPart {
  return isArray && typeof key === "string" && /^\d+$/.test(key)
    ? Number(key)
    : key;
}

/** Describes a mismatch as one line, e.g. `$.role expected "admin", received "viewer"`. */
export function describeMismatch(
  mismatch: Mismatch,
  actualRoot: unknown,
  expectedRoot: unknown,
  format: FailureFormatter,
): string {
  const at = format.path(mismatch.path);
  const expected = () => format.valueAt(expectedRoot, mismatch.path);
  const actual = () => format.valueAt(actualRoot, mismatch.path);

  switch (mismatch.kind) {
    case "missing":
      return `${at} is missing; expected ${expected()}`;
    case "unexpected":
      return `${at} was not expected; received ${actual()}`;
    case "length":
    case "tooShort": {
      const actualLength = (mismatch.actual as unknown[]).length;
      const expectedLength = (mismatch.expected as unknown[]).length;
      const quantity = mismatch.kind === "tooShort" ? "at least " : "";
      return `${at} expected an array of ${quantity}${expectedLength} items, received ${actualLength} items`;
    }
    case "unequal":
      return `${at} expected ${expected()}, received ${actual()}`;
  }
}

export function isPlainObject(
  value: unknown,
): value is Record<PropertyKey, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
