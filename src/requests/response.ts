import { InvalidJsonResponseError } from "./errors.js";
import type { RequestResponseType, ResponseParserHook } from "./types.js";

export type DecodedResponseBody =
  | { ok: true; body: unknown }
  | { ok: false; error: InvalidJsonResponseError; text: string };

/**
 * Reads the response body exactly once. A JSON decode failure is returned
 * rather than thrown so the caller can decide whether an HTTP error takes
 * precedence. Transport and abort failures while reading are thrown.
 */
export async function decodeResponseBody(
  response: Response,
  requestUrl: string,
  responseType?: RequestResponseType,
): Promise<DecodedResponseBody> {
  if (responseType === "none") {
    return { ok: true, body: undefined };
  }

  if (responseType === "stream") {
    return { ok: true, body: response.body };
  }

  if (responseType === "arrayBuffer") {
    return { ok: true, body: await response.arrayBuffer() };
  }

  if (responseType === "blob") {
    return { ok: true, body: await response.blob() };
  }

  if (responseType === "text") {
    return { ok: true, body: await response.text() };
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (
    responseType === undefined &&
    contentType.includes("application/octet-stream")
  ) {
    return { ok: true, body: await response.arrayBuffer() };
  }

  const text = await response.text();

  if (!text) {
    return { ok: true, body: undefined };
  }

  if (responseType === "json" || isJsonContentType(contentType)) {
    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch (error) {
      return {
        ok: false,
        text,
        error: new InvalidJsonResponseError({
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          body: text,
          url: response.url || requestUrl,
          cause: error,
        }),
      };
    }
  }

  return { ok: true, body: text };
}

export async function applyResponseParser<TResponse>(
  body: unknown,
  response: Response,
  parser: ResponseParserHook<TResponse>,
): Promise<TResponse> {
  return typeof parser === "function"
    ? parser(body, response)
    : parser.parse(body);
}

function isJsonContentType(contentType: string): boolean {
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();

  return mediaType === "application/json" || mediaType.endsWith("+json");
}
