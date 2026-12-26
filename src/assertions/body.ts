import * as assert from "node:assert";
import { isDeepStrictEqual } from "node:util";
import type { RequestResult, ResponseSchema } from "../requests/index.js";
import {
  check,
  describeMismatch,
  fail,
  findEqualityMismatch,
  findPartialMismatch,
  formatThrown,
  isThenable,
  type AssertionScope,
  type FailureDetail,
  type StackStartFn,
  type FailureFormatter,
} from "./format.js";
import { getBody, getResponse, type BodyAssertionTarget } from "./targets.js";

type PathPart = string | number;
type DeepPartial<T> =
  T extends Array<infer TItem>
    ? Array<DeepPartial<TItem>>
    : T extends object
      ? { [TKey in keyof T]?: DeepPartial<T[TKey]> }
      : T;

/*
 * Typing rules for body assertions:
 * - An untyped body (`unknown` or `any`) is accepted wherever the helper checks
 *   the shape at runtime; property keys and values are then unconstrained.
 * - A typed body must have the shape the helper needs. A mismatch is reported
 *   at compile time through the guard types below instead of falling back to a
 *   permissive signature.
 * - Expected values are wrapped in NoInfer so that an invalid value cannot
 *   widen the inferred body type to make the call compile.
 */
type BodyPropertyKey<TBody> = unknown extends TBody ? PropertyKey : keyof TBody;
type BodyPropertyValue<TBody, TKey> = unknown extends TBody
  ? unknown
  : TKey extends keyof TBody
    ? TBody[TKey]
    : never;
type BodyProperties<TBody> = unknown extends TBody
  ? Record<PropertyKey, unknown>
  : Partial<TBody>;
type ArrayItem<TBody> = unknown extends TBody
  ? unknown
  : TBody extends readonly (infer TItem)[]
    ? TItem
    : never;
type BodyShapeGuard<TBody, TShape, TError> = unknown extends TBody
  ? unknown
  : TBody extends TShape
    ? unknown
    : TError;

/** Compile-time error marker: the body type is not an object. */
interface ObjectBodyRequired {
  "Expected the response body type to be an object": never;
}
/** Compile-time error marker: the body type is not an array. */
interface ArrayBodyRequired {
  "Expected the response body type to be an array": never;
}
/** Compile-time error marker: the body type is not a string. */
interface TextBodyRequired {
  "Expected the response body type to be a string": never;
}
/** Compile-time error marker: the body type has no numeric length. */
interface LengthBodyRequired {
  "Expected the response body type to have a numeric length": never;
}
/** Compile-time error marker: the body type is not an ArrayBuffer. */
interface ArrayBufferBodyRequired {
  "Expected the response body type to be an ArrayBuffer": never;
}

type ObjectBodyGuard<TBody> = BodyShapeGuard<TBody, object, ObjectBodyRequired>;
type ArrayBodyGuard<TBody> = BodyShapeGuard<
  TBody,
  readonly unknown[],
  ArrayBodyRequired
>;
type TextBodyGuard<TBody> = BodyShapeGuard<TBody, string, TextBodyRequired>;
type LengthBodyGuard<TBody> = BodyShapeGuard<
  TBody,
  { length: number },
  LengthBodyRequired
>;
type ArrayBufferBodyGuard<TBody> = BodyShapeGuard<
  TBody,
  ArrayBuffer,
  ArrayBufferBodyRequired
>;

export function bodyEquals<TBody>(
  actualBody: BodyAssertionTarget<TBody>,
  expectedBody: NoInfer<TBody>,
) {
  const scope = scopeFor("bodyEquals", bodyEquals, actualBody);
  const body = getBody(actualBody);
  const mismatch = findEqualityMismatch(body, expectedBody);

  if (mismatch) {
    fail(scope, (format) => ({
      message: `Response body did not match the expected body\n${describeMismatch(mismatch, body, expectedBody, format)}`,
      actual: format.previewAt(body, mismatch.path),
      expected: format.previewAt(expectedBody, mismatch.path),
      operator: "deepStrictEqual",
    }));
  }
}

export function bodyContains<TBody>(
  actualBody: BodyAssertionTarget<TBody>,
  expectedPartial: NoInfer<DeepPartial<TBody>>,
) {
  const scope = scopeFor("bodyContains", bodyContains, actualBody);
  const body = getBody(actualBody);
  const mismatch = findPartialMismatch(body, expectedPartial);

  if (mismatch) {
    fail(scope, (format) => ({
      message: `Response body did not contain the expected partial body\n${describeMismatch(mismatch, body, expectedPartial, format)}`,
      actual: false,
      expected: true,
      operator: "==",
    }));
  }
}

export function bodyTextContains<TBody>(
  actualBody: BodyAssertionTarget<TBody> & TextBodyGuard<TBody>,
  expectedText: string,
) {
  const scope = scopeFor("bodyTextContains", bodyTextContains, actualBody);
  const body: unknown = getBody<TBody>(actualBody);

  assertBodyIsText(scope, body, "text");
  check(body.includes(expectedText), scope, (format) => ({
    message: `Expected response body text to contain ${format.value(expectedText)}; received ${format.value(body)}`,
  }));
}

export function bodyTextMatches<TBody>(
  actualBody: BodyAssertionTarget<TBody> & TextBodyGuard<TBody>,
  expectedText: string,
) {
  const scope = scopeFor("bodyTextMatches", bodyTextMatches, actualBody);
  const body: unknown = getBody<TBody>(actualBody);

  assertBodyIsText(scope, body, "text");
  check(body === expectedText, scope, (format) => ({
    message: `Response body text did not match the expected text; expected ${format.value(expectedText)}, received ${format.value(body)}`,
    actual: format.previewAt(body, []),
    expected: format.previewAt(expectedText, []),
    operator: "strictEqual",
  }));
}

/** Checks that the response is a PNG and the body starts with a PNG signature. */
export function bodyIsPng<TBody>(
  actualBody: RequestResult<TBody> & ArrayBufferBodyGuard<TBody>,
) {
  const scope = scopeFor("bodyIsPng", bodyIsPng, actualBody);
  assertImageContentType(scope, actualBody, "image/png");

  const body = getBody<unknown>(actualBody);
  const bytes = bytesFromArrayBuffer(scope, body);

  check(
    startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    scope,
    (format) => ({
      message: `Expected response body to be a PNG image; received ${format.value(body)}`,
    }),
  );
}

/** Checks that the response is a JPEG and the body has JPEG boundary markers. */
export function bodyIsJpeg<TBody>(
  actualBody: RequestResult<TBody> & ArrayBufferBodyGuard<TBody>,
) {
  const scope = scopeFor("bodyIsJpeg", bodyIsJpeg, actualBody);
  assertImageContentType(scope, actualBody, "image/jpeg");

  const body = getBody<unknown>(actualBody);
  const bytes = bytesFromArrayBuffer(scope, body);

  check(
    startsWithBytes(bytes, [0xff, 0xd8, 0xff]) &&
      isDeepStrictEqual(Array.from(bytes.slice(-2)), [0xff, 0xd9]),
    scope,
    (format) => ({
      message: `Expected response body to be a JPEG image; received ${format.value(body)}`,
    }),
  );
}

/** Checks that the response is a WEBP image inside a RIFF container. */
export function bodyIsWebp<TBody>(
  actualBody: RequestResult<TBody> & ArrayBufferBodyGuard<TBody>,
) {
  const scope = scopeFor("bodyIsWebp", bodyIsWebp, actualBody);
  assertImageContentType(scope, actualBody, "image/webp");

  const body = getBody<unknown>(actualBody);
  const bytes = bytesFromArrayBuffer(scope, body);
  const decoder = new TextDecoder();

  check(
    decoder.decode(bytes.slice(0, 4)) === "RIFF" &&
      decoder.decode(bytes.slice(8, 12)) === "WEBP",
    scope,
    (format) => ({
      message: `Expected response body to be a WEBP image; received ${format.value(body)}`,
    }),
  );
}

/** Checks that the response is an SVG and the body contains SVG markup. */
export function bodyIsSvg<TBody>(
  actualBody: RequestResult<TBody> & TextBodyGuard<TBody>,
) {
  const scope = scopeFor("bodyIsSvg", bodyIsSvg, actualBody);
  assertImageContentType(scope, actualBody, "image/svg+xml");

  const body: unknown = getBody<TBody>(actualBody);

  assertBodyIsText(scope, body, "SVG text");
  check(body.includes("<svg") && body.includes("</svg>"), scope, (format) => ({
    message: `Expected response body to be an SVG image; received ${format.value(body)}`,
  }));
}

export function bodyHasProperty<
  TBody,
  TKey extends BodyPropertyKey<TBody> = BodyPropertyKey<TBody>,
>(
  actualBody: BodyAssertionTarget<TBody> & ObjectBodyGuard<TBody>,
  propertyName: TKey,
  expectedValue?: NoInfer<BodyPropertyValue<TBody, TKey>>,
) {
  const scope = scopeFor("bodyHasProperty", bodyHasProperty, actualBody);
  const body: unknown = getBody<TBody>(actualBody);
  assertBodyIsObject(scope, body);

  check(Object.hasOwn(body, propertyName), scope, (format) => ({
    message: missingPropertyMessage(body, propertyName, format),
  }));

  if (arguments.length === 3) {
    expectPropertyValue(scope, body, propertyName, expectedValue);
  }
}

export function bodyPathEquals<TExpected>(
  actualBody: BodyAssertionTarget<unknown>,
  path: string | readonly PathPart[],
  expectedValue: TExpected,
) {
  const scope = scopeFor("bodyPathEquals", bodyPathEquals, actualBody);
  const body = getBody(actualBody);
  const pathParts = parsePath(path);
  const actualValue = getValueAtPath(body, pathParts);

  check(isDeepStrictEqual(actualValue, expectedValue), scope, (format) => ({
    message: `Response body path "${formatPath(path)}" did not match the expected value; expected ${format.value(expectedValue, pathParts)}, received ${format.valueAt(body, pathParts)}`,
    actual: format.previewAt(body, pathParts),
    expected: format.previewAt(expectedValue, []),
    operator: "deepStrictEqual",
  }));
}

export function bodyIncludesProperties<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ObjectBodyGuard<TBody>,
  expectedProperties: NoInfer<BodyProperties<TBody>>,
) {
  const scope = scopeFor(
    "bodyIncludesProperties",
    bodyIncludesProperties,
    actualBody,
  );
  const body: unknown = getBody<TBody>(actualBody);
  assertBodyIsObject(scope, body);

  for (const [propertyName, expectedValue] of Object.entries(
    expectedProperties as object,
  )) {
    check(Object.hasOwn(body, propertyName), scope, (format) => ({
      message: missingPropertyMessage(body, propertyName, format),
    }));

    expectPropertyValue(scope, body, propertyName, expectedValue);
  }
}

export function bodyIsArray<TItem = unknown>(
  actualBody: BodyAssertionTarget<unknown>,
): asserts actualBody is TItem[] | RequestResult<TItem[]> {
  getArrayBody(scopeFor("bodyIsArray", bodyIsArray, actualBody));
}

export function bodyArrayLengthIs<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
  expectedLength: number,
) {
  const scope = scopeFor("bodyArrayLengthIs", bodyArrayLengthIs, actualBody);
  const body = getArrayBody(scope);

  check(body.length === expectedLength, scope, () => ({
    message: `Response body array length did not match ${expectedLength}; received length ${body.length}`,
    actual: body.length,
    expected: expectedLength,
    operator: "strictEqual",
  }));
}

export function bodyArrayContains<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
  expectedItem: NoInfer<ArrayItem<TBody>>,
) {
  const scope = scopeFor("bodyArrayContains", bodyArrayContains, actualBody);
  const body = getArrayBody(scope);

  check(
    body.some((item) => isDeepStrictEqual(item, expectedItem)),
    scope,
    (format) => ({
      message: `Expected response body array to contain ${format.value(expectedItem, [0])}; received ${format.value(body)}`,
    }),
  );
}

export function bodyArrayContainsItemMatching<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
  predicate: (item: NoInfer<ArrayItem<TBody>>) => boolean,
  message = "Expected response body array to contain an item matching the expected condition",
) {
  const scope = scopeFor(
    "bodyArrayContainsItemMatching",
    bodyArrayContainsItemMatching,
    actualBody,
  );
  const body = getArrayBody(scope) as ArrayItem<TBody>[];

  for (const [index, item] of body.entries()) {
    let passed: boolean;
    try {
      passed = predicate(item);
    } catch (error) {
      fail(scope, (format) => ({
        message: `Response body array predicate threw at index ${index} while evaluating received item ${format.valueAt(body, [index])}: ${formatThrown(error)}`,
        actual: format.previewAt(body, [index]),
        expected: true,
        operator: "bodyArrayContainsItemMatching predicate",
        cause: error,
      }));
    }

    check(!isThenable(passed), scope, () => ({
      message: `Response body array predicate must be synchronous; received a thenable at index ${index}`,
    }));

    if (passed) {
      return;
    }
  }

  fail(scope, (format) => ({
    message: `${message}; received ${format.value(body)}`,
  }));
}

export function bodyArrayIsNotEmpty<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
) {
  const scope = scopeFor(
    "bodyArrayIsNotEmpty",
    bodyArrayIsNotEmpty,
    actualBody,
  );
  const body = getArrayBody(scope);

  check(body.length > 0, scope, () => ({
    message: `Expected response body array to contain at least one item; received length ${body.length}`,
  }));
}

export function bodyArrayIsEmpty<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
) {
  const scope = scopeFor("bodyArrayIsEmpty", bodyArrayIsEmpty, actualBody);
  const body = getArrayBody(scope);

  check(body.length === 0, scope, () => ({
    message: `Expected response body array to be empty; received length ${body.length}`,
    actual: body.length,
    expected: 0,
    operator: "strictEqual",
  }));
}

export function bodyHasLength<TBody>(
  actualBody: BodyAssertionTarget<TBody> & LengthBodyGuard<TBody>,
  expectedLength: number,
) {
  const scope = scopeFor("bodyHasLength", bodyHasLength, actualBody);
  const body: unknown = getBody<TBody>(actualBody);

  assertHasLength(scope, body);
  check(body.length === expectedLength, scope, () => ({
    message: `Response body length did not match ${expectedLength}; received length ${body.length}`,
    actual: body.length,
    expected: expectedLength,
    operator: "strictEqual",
  }));
}

export function bodyLengthIsGreaterThan<TBody>(
  actualBody: BodyAssertionTarget<TBody> & LengthBodyGuard<TBody>,
  expectedMinimumLength: number,
) {
  const scope = scopeFor(
    "bodyLengthIsGreaterThan",
    bodyLengthIsGreaterThan,
    actualBody,
  );
  const body: unknown = getBody<TBody>(actualBody);

  assertHasLength(scope, body);
  check(body.length > expectedMinimumLength, scope, () => ({
    message: `Expected response body length to be greater than ${expectedMinimumLength}; received length ${body.length}`,
  }));
}

export function bodyLengthIsAtLeast<TBody>(
  actualBody: BodyAssertionTarget<TBody> & LengthBodyGuard<TBody>,
  expectedMinimumLength: number,
) {
  const scope = scopeFor(
    "bodyLengthIsAtLeast",
    bodyLengthIsAtLeast,
    actualBody,
  );
  const body: unknown = getBody<TBody>(actualBody);

  assertHasLength(scope, body);
  check(body.length >= expectedMinimumLength, scope, () => ({
    message: `Expected response body length to be at least ${expectedMinimumLength}; received length ${body.length}`,
  }));
}

export function bodyObjectIsEmpty(
  actualBody: BodyAssertionTarget<unknown>,
): asserts actualBody is
  | Record<string, never>
  | RequestResult<Record<string, never>> {
  const scope = scopeFor("bodyObjectIsEmpty", bodyObjectIsEmpty, actualBody);
  const body = getBody(actualBody);

  check(isObjectBody(body), scope, (format) => ({
    message: `Expected response body to be a non-array object; received ${format.value(body)}`,
  }));
  check(Object.keys(body).length === 0, scope, (format) => ({
    message: `Expected response body object to be empty; received properties: ${formatAvailablePropertyNames(body, format)}`,
  }));
}

/**
 * Passes for response bodies that represent no payload: null, undefined, or "".
 * Use responseIsNoContent to assert a 204 response status.
 */
export function bodyIsNoContent(actualBody: BodyAssertionTarget<unknown>) {
  const scope = scopeFor("bodyIsNoContent", bodyIsNoContent, actualBody);
  const body = getBody(actualBody);

  check(body == null || body === "", scope, (format) => ({
    message: `Expected response body to have no content; received ${format.value(body)}`,
  }));
}

export function bodyMatches<TBody>(
  actualBody: BodyAssertionTarget<TBody>,
  predicate: (body: NoInfer<TBody>) => boolean,
  message = "Response body did not match the expected condition",
) {
  const scope = scopeFor("bodyMatches", bodyMatches, actualBody);
  const body = getBody(actualBody);

  let passed: boolean;
  try {
    passed = predicate(body);
  } catch (error) {
    fail(scope, (format) => ({
      message: `Response body predicate threw while evaluating received body ${format.value(body)}: ${formatThrown(error)}`,
      actual: format.previewAt(body, []),
      expected: true,
      operator: "bodyMatches predicate",
      cause: error,
    }));
  }

  check(!isThenable(passed), scope, () => ({
    message: "Response body predicate must be synchronous; received a thenable",
  }));

  check(passed, scope, (format) => ({
    message: `${message}; received ${format.value(body)}`,
  }));
}

/**
 * Checks the body with a schema and resolves with the value it returns, which
 * may be a transformed copy. The result's own `data` is not replaced.
 *
 * Always await the call: a mismatch rejects with an AssertionError whose
 * `cause` is the schema's own error.
 */
export async function bodyMatchesSchema<TParsed>(
  actualBody: BodyAssertionTarget<unknown>,
  schema: ResponseSchema<TParsed>,
): Promise<TParsed> {
  // A misused helper is a programming error, not a mismatched body.
  if (typeof (schema as Partial<typeof schema> | null)?.parse !== "function") {
    throw new TypeError(
      "bodyMatchesSchema expects a schema with a parse(body) method",
    );
  }

  const scope = scopeFor("bodyMatchesSchema", bodyMatchesSchema, actualBody);
  const body = getBody(actualBody);

  try {
    return await schema.parse(body);
  } catch (error) {
    fail(scope, (format) => describeSchemaFailure(error, body, format));
  }
}

function scopeFor(
  assertion: string,
  stackStartFn: StackStartFn,
  target: unknown,
): AssertionScope {
  return { assertion, stackStartFn, target };
}

/**
 * Names the schema's error and its first issue. The error's messages are left
 * out because validators may quote unredacted body values in them.
 */
function describeSchemaFailure(
  error: unknown,
  body: unknown,
  format: FailureFormatter,
): FailureDetail {
  const issues = readIssues(error);
  const path = readIssuePath(issues[0]);
  const count =
    issues.length === 0
      ? ""
      : ` with ${issues.length} ${issues.length === 1 ? "issue" : "issues"}`;
  const detail = {
    message: `Response body did not match the schema: ${nameThrown(error)}${count} (see error.cause)`,
    operator: "bodyMatchesSchema",
    cause: error,
  };

  if (!path) {
    return detail;
  }

  const location = `${detail.message}\nFirst issue at ${format.path(path)}`;

  // A schema that transforms its input may report a path the body lacks.
  return hasPath(body, path)
    ? {
        ...detail,
        message: `${location}; received ${format.valueAt(body, path)}`,
        actual: format.previewAt(body, path),
      }
    : { ...detail, message: `${location}, which is not in the response body` };
}

function nameThrown(error: unknown): string {
  return error instanceof Error
    ? error.name
    : `${error === null ? "null" : typeof error} value thrown`;
}

function readIssues(error: unknown): readonly unknown[] {
  const issues = (error as { issues?: unknown } | null | undefined)?.issues;
  return Array.isArray(issues) ? issues : [];
}

/**
 * Reads the path of a validator issue: a list of keys, or of objects with a
 * `key`. Returns undefined for the root and for any other shape.
 */
function readIssuePath(issue: unknown): PropertyKey[] | undefined {
  const path = (issue as { path?: unknown } | null | undefined)?.path;

  if (!Array.isArray(path) || path.length === 0) {
    return undefined;
  }

  const keys = path.map((segment: unknown) =>
    typeof segment === "object" && segment !== null && "key" in segment
      ? segment.key
      : segment,
  );

  return keys.every(isPropertyKey) ? keys : undefined;
}

function isPropertyKey(value: unknown): value is PropertyKey {
  return ["string", "number", "symbol"].includes(typeof value);
}

function hasPath(body: unknown, path: readonly PropertyKey[]): boolean {
  let current = body;

  for (const key of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      !Object.hasOwn(current, key)
    ) {
      return false;
    }

    current = (current as Record<PropertyKey, unknown>)[key];
  }

  return true;
}

function expectPropertyValue(
  scope: AssertionScope,
  body: Record<PropertyKey, unknown>,
  propertyName: PropertyKey,
  expectedValue: unknown,
) {
  const actualValue: unknown = body[propertyName];

  check(isDeepStrictEqual(actualValue, expectedValue), scope, (format) => ({
    message: `Response body property "${String(propertyName)}" did not match the expected value; expected ${format.value(expectedValue, [propertyName])}, received ${format.valueAt(body, [propertyName])}`,
    actual: format.previewAt(body, [propertyName]),
    expected: format.previewAt({ [propertyName]: expectedValue }, [
      propertyName,
    ]),
    operator: "deepStrictEqual",
  }));
}

function missingPropertyMessage(
  body: Record<PropertyKey, unknown>,
  propertyName: PropertyKey,
  format: FailureFormatter,
): string {
  return `Expected response body to include property "${String(propertyName)}"; available properties: ${formatAvailablePropertyNames(body, format)}; received ${format.value(body)}`;
}

function assertBodyIsText(
  scope: AssertionScope,
  body: unknown,
  description: string,
): asserts body is string {
  check(typeof body === "string", scope, (format) => ({
    message: `Expected response body to be ${description}; received ${format.value(body)}`,
  }));
}

function assertBodyIsObject(
  scope: AssertionScope,
  body: unknown,
): asserts body is Record<PropertyKey, unknown> {
  check(typeof body === "object" && body !== null, scope, (format) => ({
    message: `Expected response body to be a non-null object; received ${format.value(body)}`,
  }));
}

function getArrayBody(scope: AssertionScope): unknown[] {
  const body = getBody(scope.target);

  check(Array.isArray(body), scope, (format) => ({
    message: `Expected response body to be an array; received ${format.value(body)}`,
  }));

  return body;
}

function assertHasLength(
  scope: AssertionScope,
  body: unknown,
): asserts body is { length: number } {
  check(hasLength(body), scope, (format) => ({
    message: `Expected response body to have a numeric length property; received ${format.value(body)}`,
  }));
}

function assertImageContentType(
  scope: AssertionScope,
  actualBody: RequestResult<unknown>,
  expectedContentType: string,
) {
  const response = getResponse(actualBody);
  const contentType = response.headers.get("content-type");
  const actualContentType = contentType?.split(";")[0]?.trim().toLowerCase();

  check(actualContentType === expectedContentType, scope, (format) => ({
    message: `Expected response content-type to be ${format.value(expectedContentType)}; received ${format.headerValue("content-type", contentType)}`,
    actual: actualContentType,
    expected: expectedContentType,
    operator: "strictEqual",
  }));
}

function bytesFromArrayBuffer(
  scope: AssertionScope,
  body: unknown,
): Uint8Array {
  check(body instanceof ArrayBuffer, scope, (format) => ({
    message: `Expected response body to be an ArrayBuffer; received ${format.value(body)}`,
  }));

  return new Uint8Array(body);
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]) {
  return prefix.every((byte, index) => bytes[index] === byte);
}

function getValueAtPath(
  body: unknown,
  pathParts: readonly PathPart[],
): unknown {
  return pathParts.reduce<unknown>((currentValue, pathPart) => {
    if (currentValue == null) {
      return undefined;
    }

    if (typeof pathPart === "number") {
      return Array.isArray(currentValue) ? currentValue[pathPart] : undefined;
    }

    if (typeof currentValue !== "object") {
      return undefined;
    }

    return (currentValue as Record<string, unknown>)[pathPart];
  }, body);
}

function parsePath(path: string | readonly PathPart[]): PathPart[] {
  if (typeof path !== "string") {
    assert.ok(path.length > 0, "Expected response body path to be non-empty");
    return [...path];
  }

  assert.ok(path.length > 0, "Expected response body path to be non-empty");

  const parts: PathPart[] = [];
  let index = path.startsWith("$") ? 1 : 0;

  while (index < path.length) {
    const char = path[index];

    if (char === ".") {
      index += 1;
      continue;
    }

    if (char === "[") {
      const result = parseBracketPathPart(path, index);
      parts.push(result.part);
      index = result.endIndex;
      continue;
    }

    const startIndex = index;
    while (index < path.length && path[index] !== "." && path[index] !== "[") {
      index += 1;
    }
    const part = path.slice(startIndex, index);
    assert.ok(part.length > 0, `Invalid response body path "${path}"`);
    parts.push(part);
  }

  assert.ok(parts.length > 0, "Expected response body path to be non-empty");

  return parts;
}

function parseBracketPathPart(
  path: string,
  startIndex: number,
): { part: PathPart; endIndex: number } {
  const closeIndex = path.indexOf("]", startIndex + 1);

  assert.ok(closeIndex > startIndex, `Invalid response body path "${path}"`);

  const rawPart = path.slice(startIndex + 1, closeIndex).trim();

  assert.ok(rawPart.length > 0, `Invalid response body path "${path}"`);

  if (/^\d+$/.test(rawPart)) {
    return { part: Number(rawPart), endIndex: closeIndex + 1 };
  }

  const quote = rawPart[0];
  if (
    (quote === `"` || quote === `'`) &&
    rawPart.endsWith(quote) &&
    rawPart.length >= 2
  ) {
    return { part: rawPart.slice(1, -1), endIndex: closeIndex + 1 };
  }

  return { part: rawPart, endIndex: closeIndex + 1 };
}

function formatPath(path: string | readonly PathPart[]): string {
  return typeof path === "string" ? path : path.join(".");
}

function hasLength(body: unknown): body is { length: number } {
  if (typeof body === "string" || Array.isArray(body)) {
    return true;
  }

  return (
    typeof body === "object" &&
    body !== null &&
    "length" in body &&
    typeof body.length === "number"
  );
}

function isObjectBody(body: unknown): body is Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body);
}

function formatAvailablePropertyNames(
  body: Record<PropertyKey, unknown>,
  format: FailureFormatter,
): string {
  const propertyNames = Reflect.ownKeys(body);

  if (propertyNames.length === 0) {
    return "none";
  }

  const shown = propertyNames
    .slice(0, 30)
    .map((propertyName) => format.value(propertyName))
    .join(", ");

  return propertyNames.length > 30
    ? `${shown}, … ${propertyNames.length - 30} more`
    : shown;
}
