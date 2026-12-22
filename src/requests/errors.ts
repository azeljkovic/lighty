import type { RequestMetadata } from "./types.js";

export interface HttpRequestErrorOptions<TBody = unknown> {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: TBody;
  url: string;
  /** Set when the error body could not be decoded, for example malformed JSON. */
  cause?: unknown;
}

export interface InvalidJsonResponseErrorOptions {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  url: string;
  cause: unknown;
}

export interface ResponseParserErrorOptions {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** The decoded body that the parser rejected. */
  body: unknown;
  /** The request, with its URL sanitized by the logger's redaction rules. */
  request: RequestMetadata;
  /** The error thrown or rejected by the parser. */
  cause: unknown;
}

/**
 * Thrown for a non-2xx response when `throwOnHttpError` is enabled. `body` is
 * the decoded response body; `responseParser` never runs on it. If the body
 * could not be decoded, `body` is the raw text and `cause` is the decode error.
 */
export class HttpRequestError<TBody = unknown> extends Error {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: TBody;
  url: string;

  constructor(options: HttpRequestErrorOptions<TBody>) {
    super(
      `Request failed with status ${options.status}`,
      "cause" in options ? { cause: options.cause } : undefined,
    );
    this.name = "HttpRequestError";
    this.status = options.status;
    this.statusText = options.statusText;
    this.headers = options.headers;
    this.body = options.body;
    this.url = options.url;
  }
}

export class InvalidJsonResponseError extends Error {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  url: string;

  constructor(options: InvalidJsonResponseErrorOptions) {
    super(
      `Failed to parse JSON response from ${options.url} (status ${options.status})`,
      { cause: options.cause },
    );
    this.name = "InvalidJsonResponseError";
    this.status = options.status;
    this.statusText = options.statusText;
    this.headers = options.headers;
    this.body = options.body;
    this.url = options.url;
  }
}

/**
 * Thrown when `responseParser` throws or rejects. The original error is kept
 * as `cause`; the message names only the method, sanitized URL and status.
 */
export class ResponseParserError extends Error {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: unknown;
  request: RequestMetadata;

  constructor(options: ResponseParserErrorOptions) {
    super(
      `Response parser rejected ${options.request.method} ${options.request.url} (status ${options.status})`,
      { cause: options.cause },
    );
    this.name = "ResponseParserError";
    this.status = options.status;
    this.statusText = options.statusText;
    this.headers = options.headers;
    this.body = options.body;
    this.request = options.request;
  }
}
