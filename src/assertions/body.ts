import * as assert from "node:assert";
import { isDeepStrictEqual } from "node:util";
import type { RequestResult } from "../requests/index.js";
import {
  assertionErrorWithCause,
  formatThrown,
  formatValue,
  isThenable,
} from "./format.js";
import { getBody, getResponse, type BodyAssertionTarget } from "./targets.js";

type PathPart = string | number;
type DeepPartial<T> = T extends Array<infer TItem>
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
  const body = getBody(actualBody);

  assert.deepStrictEqual(
    body,
    expectedBody,
    `Response body did not match the expected body; expected ${formatValue(expectedBody)}, received ${formatValue(body)}`,
  );
}

export function bodyContains<TBody>(
  actualBody: BodyAssertionTarget<TBody>,
  expectedPartial: NoInfer<DeepPartial<TBody>>,
) {
  const body = getBody(actualBody);

  assert.ok(
    deepPartialMatches(body, expectedPartial),
    `Response body did not contain the expected partial body; expected partial ${formatValue(expectedPartial)}, received ${formatValue(body)}`,
  );
}

export function bodyTextContains<TBody>(
  actualBody: BodyAssertionTarget<TBody> & TextBodyGuard<TBody>,
  expectedText: string,
) {
  const body: unknown = getBody<TBody>(actualBody);

  assert.ok(
    typeof body === "string",
    `Expected response body to be text; received ${formatValue(body)}`,
  );
  assert.ok(
    body.includes(expectedText),
    `Expected response body text to contain ${formatValue(expectedText)}; received ${formatValue(body)}`,
  );
}

export function bodyTextMatches<TBody>(
  actualBody: BodyAssertionTarget<TBody> & TextBodyGuard<TBody>,
  expectedText: string,
) {
  const body: unknown = getBody<TBody>(actualBody);

  assert.ok(
    typeof body === "string",
    `Expected response body to be text; received ${formatValue(body)}`,
  );
  assert.strictEqual(
    body,
    expectedText,
    `Response body text did not match the expected text; expected ${formatValue(expectedText)}, received ${formatValue(body)}`,
  );
}

/** Checks that the response is a PNG and the body starts with a PNG signature. */
export function bodyIsPng<TBody>(
  actualBody: RequestResult<TBody> & ArrayBufferBodyGuard<TBody>,
) {
  assertImageContentType(actualBody, "image/png");

  const bytes = bytesFromArrayBuffer(getBody<TBody>(actualBody));

  assert.deepStrictEqual(
    Array.from(bytes.slice(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `Expected response body to be a PNG image; received ${formatValue(getBody<unknown>(actualBody))}`,
  );
}

/** Checks that the response is a JPEG and the body has JPEG boundary markers. */
export function bodyIsJpeg<TBody>(
  actualBody: RequestResult<TBody> & ArrayBufferBodyGuard<TBody>,
) {
  assertImageContentType(actualBody, "image/jpeg");

  const bytes = bytesFromArrayBuffer(getBody<TBody>(actualBody));

  assert.deepStrictEqual(
    Array.from(bytes.slice(0, 3)),
    [0xff, 0xd8, 0xff],
    `Expected response body to be a JPEG image; received ${formatValue(getBody<unknown>(actualBody))}`,
  );
  assert.deepStrictEqual(
    Array.from(bytes.slice(-2)),
    [0xff, 0xd9],
    `Expected response body to be a JPEG image; received ${formatValue(getBody<unknown>(actualBody))}`,
  );
}

/** Checks that the response is a WEBP image inside a RIFF container. */
export function bodyIsWebp<TBody>(
  actualBody: RequestResult<TBody> & ArrayBufferBodyGuard<TBody>,
) {
  assertImageContentType(actualBody, "image/webp");

  const bytes = bytesFromArrayBuffer(getBody<TBody>(actualBody));
  const decoder = new TextDecoder();

  assert.strictEqual(
    decoder.decode(bytes.slice(0, 4)),
    "RIFF",
    `Expected response body to be a WEBP image; received ${formatValue(getBody<unknown>(actualBody))}`,
  );
  assert.strictEqual(
    decoder.decode(bytes.slice(8, 12)),
    "WEBP",
    `Expected response body to be a WEBP image; received ${formatValue(getBody<unknown>(actualBody))}`,
  );
}

/** Checks that the response is an SVG and the body contains SVG markup. */
export function bodyIsSvg<TBody>(
  actualBody: RequestResult<TBody> & TextBodyGuard<TBody>,
) {
  assertImageContentType(actualBody, "image/svg+xml");

  const body: unknown = getBody<TBody>(actualBody);

  assert.ok(
    typeof body === "string",
    `Expected response body to be SVG text; received ${formatValue(body)}`,
  );
  assert.ok(
    body.includes("<svg") && body.includes("</svg>"),
    `Expected response body to be an SVG image; received ${formatValue(body)}`,
  );
}

export function bodyHasProperty<
  TBody,
  TKey extends BodyPropertyKey<TBody> = BodyPropertyKey<TBody>,
>(
  actualBody: BodyAssertionTarget<TBody> & ObjectBodyGuard<TBody>,
  propertyName: TKey,
  expectedValue?: NoInfer<BodyPropertyValue<TBody, TKey>>,
) {
  const body: unknown = getBody<TBody>(actualBody);
  assertBodyIsObject(body);

  assert.ok(
    Object.hasOwn(body, propertyName),
    `Expected response body to include property "${String(propertyName)}"; available properties: ${formatAvailablePropertyNames(body)}; received ${formatValue(body)}`,
  );

  if (arguments.length === 3) {
    const actualValue: unknown = body[propertyName];

    assert.deepStrictEqual(
      actualValue,
      expectedValue,
      `Response body property "${String(propertyName)}" did not match the expected value; expected ${formatValue(expectedValue)}, received ${formatValue(actualValue)}`,
    );
  }
}

export function bodyPathEquals<TExpected>(
  actualBody: BodyAssertionTarget<unknown>,
  path: string | readonly PathPart[],
  expectedValue: TExpected,
) {
  const actualValue = getValueAtPath(getBody(actualBody), parsePath(path));

  assert.deepStrictEqual(
    actualValue,
    expectedValue,
    `Response body path "${formatPath(path)}" did not match the expected value; expected ${formatValue(expectedValue)}, received ${formatValue(actualValue)}`,
  );
}

export function bodyIncludesProperties<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ObjectBodyGuard<TBody>,
  expectedProperties: NoInfer<BodyProperties<TBody>>,
) {
  const body: unknown = getBody<TBody>(actualBody);
  assertBodyIsObject(body);

  for (const [propertyName, expectedValue] of Object.entries(
    expectedProperties as object,
  )) {
    assert.ok(
      Object.hasOwn(body, propertyName),
      `Expected response body to include property "${propertyName}"; available properties: ${formatAvailablePropertyNames(body)}; received ${formatValue(body)}`,
    );

    const actualValue: unknown = body[propertyName];

    assert.deepStrictEqual(
      actualValue,
      expectedValue,
      `Response body property "${propertyName}" did not match the expected value; expected ${formatValue(expectedValue)}, received ${formatValue(actualValue)}`,
    );
  }
}

export function bodyIsArray<TItem = unknown>(
  actualBody: BodyAssertionTarget<unknown>,
): asserts actualBody is TItem[] | RequestResult<TItem[]> {
  assert.ok(
    Array.isArray(getBody(actualBody)),
    `Expected response body to be an array; received ${formatValue(getBody<unknown>(actualBody))}`,
  );
}

export function bodyArrayLengthIs<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
  expectedLength: number,
) {
  const body = getArrayBody(actualBody);

  assert.strictEqual(
    body.length,
    expectedLength,
    `Response body array length did not match ${expectedLength}; received length ${body.length}`,
  );
}

export function bodyArrayContains<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
  expectedItem: NoInfer<ArrayItem<TBody>>,
) {
  const body = getArrayBody(actualBody);

  assert.ok(
    body.some((item) => isDeepStrictEqual(item, expectedItem)),
    `Expected response body array to contain ${formatValue(expectedItem)}; received ${formatValue(body)}`,
  );
}

export function bodyArrayContainsItemMatching<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
  predicate: (item: NoInfer<ArrayItem<TBody>>) => boolean,
  message = "Expected response body array to contain an item matching the expected condition",
) {
  const body = getArrayBody(actualBody) as ArrayItem<TBody>[];

  for (const [index, item] of body.entries()) {
    let passed: boolean;
    try {
      passed = predicate(item);
    } catch (error) {
      throw assertionErrorWithCause({
        actual: item,
        cause: error,
        expected: true,
        message: `Response body array predicate threw at index ${index} while evaluating received item ${formatValue(item)}: ${formatThrown(error)}`,
        operator: "bodyArrayContainsItemMatching predicate",
        stackStartFn: bodyArrayContainsItemMatching,
      });
    }

    assert.ok(
      !isThenable(passed),
      `Response body array predicate must be synchronous; received a thenable at index ${index}`,
    );

    if (passed) {
      return;
    }
  }

  assert.fail(`${message}; received ${formatValue(body)}`);
}

export function bodyArrayIsNotEmpty<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
) {
  const body = getArrayBody(actualBody);

  assert.ok(
    body.length > 0,
    `Expected response body array to contain at least one item; received length ${body.length}`,
  );
}

export function bodyArrayIsEmpty<TBody>(
  actualBody: BodyAssertionTarget<TBody> & ArrayBodyGuard<TBody>,
) {
  const body = getArrayBody(actualBody);

  assert.strictEqual(
    body.length,
    0,
    `Expected response body array to be empty; received length ${body.length}`,
  );
}

export function bodyHasLength<TBody>(
  actualBody: BodyAssertionTarget<TBody> & LengthBodyGuard<TBody>,
  expectedLength: number,
) {
  const body: unknown = getBody<TBody>(actualBody);

  assertHasLength(body);
  assert.strictEqual(
    body.length,
    expectedLength,
    `Response body length did not match ${expectedLength}; received length ${body.length}`,
  );
}

export function bodyLengthIsGreaterThan<TBody>(
  actualBody: BodyAssertionTarget<TBody> & LengthBodyGuard<TBody>,
  expectedMinimumLength: number,
) {
  const body: unknown = getBody<TBody>(actualBody);

  assertHasLength(body);
  assert.ok(
    body.length > expectedMinimumLength,
    `Expected response body length to be greater than ${expectedMinimumLength}; received length ${body.length}`,
  );
}

export function bodyLengthIsAtLeast<TBody>(
  actualBody: BodyAssertionTarget<TBody> & LengthBodyGuard<TBody>,
  expectedMinimumLength: number,
) {
  const body: unknown = getBody<TBody>(actualBody);

  assertHasLength(body);
  assert.ok(
    body.length >= expectedMinimumLength,
    `Expected response body length to be at least ${expectedMinimumLength}; received length ${body.length}`,
  );
}

export function bodyObjectIsEmpty(
  actualBody: BodyAssertionTarget<unknown>,
): asserts actualBody is
  | Record<string, never>
  | RequestResult<Record<string, never>> {
  const body = getBody(actualBody);

  assert.ok(
    isObjectBody(body),
    `Expected response body to be a non-array object; received ${formatValue(body)}`,
  );
  assert.deepStrictEqual(
    Object.keys(body),
    [],
    `Expected response body object to be empty; received properties: ${formatAvailablePropertyNames(body)}`,
  );
}

/**
 * Passes for response bodies that represent no payload: null, undefined, or "".
 * Use responseIsNoContent to assert a 204 response status.
 */
export function bodyIsNoContent(actualBody: BodyAssertionTarget<unknown>) {
  const body = getBody(actualBody);

  assert.ok(
    body == null || body === "",
    `Expected response body to have no content; received ${formatValue(body)}`,
  );
}

export function bodyMatches<TBody>(
  actualBody: BodyAssertionTarget<TBody>,
  predicate: (body: NoInfer<TBody>) => boolean,
  message = "Response body did not match the expected condition",
) {
  const body = getBody(actualBody);

  let passed: boolean;
  try {
    passed = predicate(body);
  } catch (error) {
    throw assertionErrorWithCause({
      actual: body,
      cause: error,
      expected: true,
      message: `Response body predicate threw while evaluating received body ${formatValue(body)}: ${formatThrown(error)}`,
      operator: "bodyMatches predicate",
      stackStartFn: bodyMatches,
    });
  }

  assert.ok(
    !isThenable(passed),
    "Response body predicate must be synchronous; received a thenable",
  );

  assert.ok(passed, `${message}; received ${formatValue(body)}`);
}

function assertBodyIsObject(
  body: unknown,
): asserts body is Record<PropertyKey, unknown> {
  assert.ok(
    typeof body === "object" && body !== null,
    `Expected response body to be a non-null object; received ${formatValue(body)}`,
  );
}

function getArrayBody(actualBody: BodyAssertionTarget<unknown>): unknown[] {
  const body = getBody(actualBody);

  assert.ok(
    Array.isArray(body),
    `Expected response body to be an array; received ${formatValue(body)}`,
  );

  return body;
}

function assertHasLength(body: unknown): asserts body is { length: number } {
  assert.ok(
    hasLength(body),
    `Expected response body to have a numeric length property; received ${formatValue(body)}`,
  );
}

function assertImageContentType(
  actualBody: RequestResult<unknown>,
  expectedContentType: string,
) {
  const response = getResponse(actualBody);
  const contentType = response.headers.get("content-type");
  const actualContentType = contentType?.split(";")[0]?.trim().toLowerCase();

  assert.strictEqual(
    actualContentType,
    expectedContentType,
    `Expected response content-type to be ${formatValue(expectedContentType)}; received ${formatValue(contentType)}`,
  );
}

function bytesFromArrayBuffer(body: unknown): Uint8Array {
  assert.ok(
    body instanceof ArrayBuffer,
    `Expected response body to be an ArrayBuffer; received ${formatValue(body)}`,
  );

  return new Uint8Array(body);
}

function deepPartialMatches(
  actual: unknown,
  expectedPartial: unknown,
): boolean {
  if (Array.isArray(expectedPartial)) {
    if (!Array.isArray(actual) || actual.length < expectedPartial.length) {
      return false;
    }

    const actualArray = actual as unknown as Record<PropertyKey, unknown>;
    const expectedArray = expectedPartial as unknown as Record<
      PropertyKey,
      unknown
    >;
    return Reflect.ownKeys(expectedPartial)
      .filter((key) => key !== "length")
      .every(
        (key) =>
          Object.hasOwn(actual, key) &&
          deepPartialMatches(actualArray[key], expectedArray[key]),
      );
  }

  if (isPlainObject(expectedPartial)) {
    if (!isPlainObject(actual)) {
      return false;
    }

    return Reflect.ownKeys(expectedPartial).every(
      (key) =>
        Object.hasOwn(actual, key) &&
        deepPartialMatches(actual[key], expectedPartial[key]),
    );
  }

  return isDeepStrictEqual(actual, expectedPartial);
}

function isPlainObject(value: unknown): value is Record<PropertyKey, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function getValueAtPath(body: unknown, pathParts: readonly PathPart[]): unknown {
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
): string {
  const propertyNames = Reflect.ownKeys(body);

  if (propertyNames.length === 0) {
    return "none";
  }

  return propertyNames.map((propertyName) => formatValue(propertyName)).join(", ");
}
