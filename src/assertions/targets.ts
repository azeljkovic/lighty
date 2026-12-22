import * as assert from "node:assert";
import type { RequestResult } from "../requests/index.js";

export type ResponseAssertionTarget = Response | RequestResult<unknown>;
export type BodyAssertionTarget<TBody = unknown> = TBody | RequestResult<TBody>;

/** What a failure message can say about an assertion target. */
export interface TargetDescription {
  method?: string;
  url?: string;
  status?: number;
  response?: Response;
}

export function getResponse(response: ResponseAssertionTarget): Response {
  assert.ok(
    isObjectLike(response),
    "Expected response assertion target to be a Response or a request result",
  );

  const actual = isRequestResult(response) ? response.response : response;

  assert.ok(
    isResponseLike(actual),
    "Expected response assertion target to be a Response or a request result",
  );

  return actual;
}

export function getBody<TBody>(body: BodyAssertionTarget<TBody>): TBody {
  return isRequestResult(body) ? body.data : body;
}

/**
 * Describes the request behind a target without reading its body. Raw bodies
 * have no description; plain responses only have their status and URL.
 */
export function describeTarget(target: unknown): TargetDescription {
  if (isRequestResult(target)) {
    const request = readRequestMetadata(target);

    return {
      ...(request?.method === undefined ? {} : { method: request.method }),
      ...optionalUrl(request?.url ?? target.response.url),
      status: target.status,
      response: target.response,
    };
  }

  if (isResponseLike(target)) {
    return {
      ...optionalUrl(readString(target, "url")),
      status: target.status,
      response: target,
    };
  }

  return {};
}

/** The sanitized request URL recorded on a request result, if any. */
export function getRequestUrl(target: unknown): string | undefined {
  return isRequestResult(target) ? readRequestMetadata(target)?.url : undefined;
}

function optionalUrl(url: string | undefined): { url?: string } {
  return url ? { url } : {};
}

function readRequestMetadata(
  result: RequestResult<unknown>,
): { method?: string; url?: string } | undefined {
  const request: unknown = (result as { request?: unknown }).request;

  if (!isObjectLike(request)) {
    return undefined;
  }

  return {
    ...(readString(request, "method") === undefined
      ? {}
      : { method: readString(request, "method") }),
    ...optionalUrl(readString(request, "url")),
  };
}

function readString(value: object, key: string): string | undefined {
  const property: unknown = (value as Record<string, unknown>)[key];
  return typeof property === "string" ? property : undefined;
}

function isRequestResult<TBody>(value: unknown): value is RequestResult<TBody> {
  return (
    isObjectLike(value) &&
    "response" in value &&
    isResponseLike(value.response) &&
    "data" in value &&
    "status" in value &&
    typeof value.status === "number" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    "headers" in value &&
    isHeadersRecord(value.headers)
  );
}

function isObjectLike(value: unknown): value is object {
  return (
    (typeof value === "object" || typeof value === "function") && value !== null
  );
}

function isResponseLike(value: unknown): value is Response {
  if (!isObjectLike(value)) {
    return false;
  }

  return (
    "status" in value &&
    typeof value.status === "number" &&
    "headers" in value &&
    isHeadersLike(value.headers)
  );
}

function isHeadersLike(value: unknown): value is Headers {
  return (
    isObjectLike(value) &&
    "has" in value &&
    typeof value.has === "function" &&
    "get" in value &&
    typeof value.get === "function"
  );
}

function isHeadersRecord(value: unknown): value is Record<string, string> {
  return (
    isObjectLike(value) &&
    !Array.isArray(value) &&
    Object.values(value).every((header) => typeof header === "string")
  );
}
