import type { HttpMethod } from "../types.js";
import type { RequestLoggerConfig } from "../utils/logger.js";

export type RequestParamValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Array<string | number | boolean>;
export type RequestParams = Record<string, RequestParamValue>;
export type RequestResponseType =
  | "json"
  | "text"
  | "arrayBuffer"
  | "blob"
  | "stream"
  | "none";
export type RequestRedirectMode = "error" | "follow" | "manual";

/**
 * Converts a parsed response body to the type used by the request result.
 * Use this for runtime validation as well as transformation.
 */
export type ResponseParser<TResponse> = (
  body: unknown,
  response: Response,
) => TResponse | Promise<TResponse>;

/**
 * The shape implemented by schema libraries such as Zod. Wrap a standalone
 * parse function, such as Valibot's, in an object with a `parse` method.
 */
export interface ResponseSchema<TResponse> {
  parse(body: unknown): TResponse | Promise<TResponse>;
}

export type ResponseParserHook<TResponse> =
  | ResponseParser<TResponse>
  | ResponseSchema<TResponse>;

/**
 * Which returned results `responseParser` runs on.
 *
 * - `"all"` (default): every returned result, including non-2xx responses.
 * - `"success"`: 2xx results only. Non-2xx results keep the decoded body as
 *   `unknown`, and the result type is discriminated on `ok`.
 *
 * With `throwOnHttpError: true`, a non-2xx response throws `HttpRequestError`
 * before the parser runs, whatever the scope.
 */
export type ResponseParserScope = "success" | "all";

/**
 * The request that produced a result. `url` is sanitized with the logger's
 * redaction rules: credentials and fragments are removed and sensitive query
 * parameters are replaced with `[REDACTED]`.
 */
export interface RequestMetadata {
  method: HttpMethod;
  url: string;
}

/** The request a `beforeRequest` hook runs for. Only `headers` can be changed. */
export interface BeforeRequestContext {
  readonly method: HttpMethod;
  /**
   * The resolved URL, including `params`. It is not redacted. Check its origin
   * before adding credentials, because a client also accepts absolute URLs.
   */
  readonly url: URL;
  /** The outgoing headers. Change them in place. */
  readonly headers: Headers;
  /** Aborts with the caller's `signal` or `timeoutMs`, if either is set. */
  readonly signal: AbortSignal | undefined;
}

/**
 * Runs before a request is sent. If it throws or rejects, the request is not
 * sent and rejects with the same error.
 */
export type BeforeRequestHook = (
  context: BeforeRequestContext,
) => void | Promise<void>;

/** A read-only snapshot of a response. The body is not exposed. */
export interface AfterResponseContext {
  /** The request, with its URL sanitized by the logger's redaction rules. */
  readonly request: Readonly<RequestMetadata>;
  readonly status: number;
  readonly ok: boolean;
  /** The response headers. They are not redacted. */
  readonly headers: Readonly<Record<string, string>>;
  /** The same measurement as `RequestResult.durationMs`. */
  readonly durationMs: number;
}

/**
 * Runs after a response body was decoded, whatever the status, and before HTTP
 * errors are thrown and `responseParser` runs. If it throws or rejects, an
 * otherwise successful request rejects with the same error.
 */
export type AfterResponseHook = (
  context: AfterResponseContext,
) => void | Promise<void>;

/**
 * Stores cookies between a client's requests. The jar decides which cookies to
 * keep and which ones apply to a URL. A `CookieJar` from `tough-cookie` can be
 * passed as it is.
 */
export interface CookieJar {
  /**
   * Returns the value of the `Cookie` header for a request to `url`, or an
   * empty string if no cookie applies.
   */
  getCookieString(url: string): string | Promise<string>;
  /**
   * Stores one `Set-Cookie` header value received from `url`. A returned
   * promise is awaited; its value is ignored.
   */
  setCookie(cookie: string, url: string): unknown;
}

export interface RequestResult<TResponse = unknown> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  data: TResponse;
  response: Response;
  /** Set on results returned by Lighty requests; optional for hand-built results. */
  request?: RequestMetadata;
  /**
   * Milliseconds from calling fetch until lighty had read the body, including
   * followed redirects. With `responseType` `"stream"` or `"none"` it ends when
   * the response is available. Request setup, hooks, logging and
   * `responseParser` are not included.
   *
   * Set on results returned by Lighty requests; optional for hand-built results.
   */
  durationMs?: number;
}

/** A 2xx result whose body passed `responseParser`. */
export interface SuccessRequestResult<
  TResponse = unknown,
> extends RequestResult<TResponse> {
  ok: true;
}

/** A non-2xx result whose body was not parsed. Narrow `data` before use. */
export interface FailureRequestResult extends RequestResult<unknown> {
  ok: false;
}

/** The result of a request with `responseParserScope: "success"`. */
export type SuccessScopedRequestResult<TResponse = unknown> =
  | SuccessRequestResult<TResponse>
  | FailureRequestResult;

export type RequestResultForScope<
  TResponse,
  TScope extends ResponseParserScope,
> = TScope extends "success"
  ? SuccessScopedRequestResult<TResponse>
  : RequestResult<TResponse>;

export interface RequestConfig<TBody = unknown, TResponse = unknown> {
  method: HttpMethod;
  url: string;
  headers?: HeadersInit;
  params?: RequestParams;
  body?: TBody;
  signal?: AbortSignal;
  timeoutMs?: number;
  throwOnHttpError?: boolean;
  responseType?: RequestResponseType;
  responseParser?: ResponseParserHook<TResponse>;
  responseParserScope?: ResponseParserScope;
  redirect?: RequestRedirectMode;
  /** Run in order before the request is sent, after any client hooks. */
  beforeRequest?: readonly BeforeRequestHook[];
  /** Run in order once the response is decoded, after any client hooks. */
  afterResponse?: readonly AfterResponseHook[];
  logger?: RequestLoggerConfig;
}

export interface MethodConfig<TBody = unknown, TResponse = unknown> {
  headers?: HeadersInit;
  params?: RequestParams;
  body?: TBody;
  signal?: AbortSignal;
  timeoutMs?: number;
  throwOnHttpError?: boolean;
  responseType?: RequestResponseType;
  responseParser?: ResponseParserHook<TResponse>;
  responseParserScope?: ResponseParserScope;
  redirect?: RequestRedirectMode;
  /** Run in order before the request is sent, after any client hooks. */
  beforeRequest?: readonly BeforeRequestHook[];
  /** Run in order once the response is decoded, after any client hooks. */
  afterResponse?: readonly AfterResponseHook[];
  logger?: RequestLoggerConfig;
}

export type BodylessMethodConfig<TResponse = unknown> = Omit<
  MethodConfig<never, TResponse>,
  "body"
>;

export interface ClientConfig<TResponse = unknown> {
  baseUrl?: string;
  headers?: HeadersInit;
  timeoutMs?: number;
  throwOnHttpError?: boolean;
  responseType?: RequestResponseType;
  responseParser?: ResponseParserHook<TResponse>;
  responseParserScope?: ResponseParserScope;
  redirect?: RequestRedirectMode;
  /** Run in order before every request. A request's own hooks run after them. */
  beforeRequest?: readonly BeforeRequestHook[];
  /** Run in order after every decoded response. A request's own hooks run after them. */
  afterResponse?: readonly AfterResponseHook[];
  /**
   * Sends and stores cookies for every request of the client. Redirects are
   * then returned instead of followed, and `redirect: "follow"` is rejected.
   */
  cookieJar?: CookieJar;
  logger?: RequestLoggerConfig;
}

export interface CustomRequestFunction<
  TDefaultResponse = unknown,
  TScope extends ResponseParserScope = "all",
> {
  <TResponse = TDefaultResponse, TBody = unknown>(
    config: RequestConfig<TBody, TResponse> & {
      responseParserScope: "success";
    },
  ): Promise<SuccessScopedRequestResult<TResponse>>;
  <TResponse = TDefaultResponse, TBody = unknown>(
    config: RequestConfig<TBody, TResponse> & { responseParserScope: "all" },
  ): Promise<RequestResult<TResponse>>;
  <TResponse = TDefaultResponse, TBody = unknown>(
    config: RequestConfig<TBody, TResponse>,
  ): Promise<RequestResultForScope<TResponse, TScope>>;
}

export interface BodylessRequestFunction<
  TDefaultResponse = unknown,
  TScope extends ResponseParserScope = "all",
> {
  <TResponse = TDefaultResponse>(
    url: string,
    config: BodylessMethodConfig<TResponse> & {
      responseParserScope: "success";
    },
  ): Promise<SuccessScopedRequestResult<TResponse>>;
  <TResponse = TDefaultResponse>(
    url: string,
    config: BodylessMethodConfig<TResponse> & { responseParserScope: "all" },
  ): Promise<RequestResult<TResponse>>;
  <TResponse = TDefaultResponse>(
    url: string,
    config?: BodylessMethodConfig<TResponse>,
  ): Promise<RequestResultForScope<TResponse, TScope>>;
}

export interface BodyRequestFunction<
  TDefaultResponse = unknown,
  TScope extends ResponseParserScope = "all",
> {
  <TResponse = TDefaultResponse, TBody = unknown>(
    url: string,
    config: MethodConfig<TBody, TResponse> & {
      responseParserScope: "success";
    },
  ): Promise<SuccessScopedRequestResult<TResponse>>;
  <TResponse = TDefaultResponse, TBody = unknown>(
    url: string,
    config: MethodConfig<TBody, TResponse> & { responseParserScope: "all" },
  ): Promise<RequestResult<TResponse>>;
  <TResponse = TDefaultResponse, TBody = unknown>(
    url: string,
    config?: MethodConfig<TBody, TResponse>,
  ): Promise<RequestResultForScope<TResponse, TScope>>;
}

/**
 * A client's request methods. `TScope` is the client's default
 * `responseParserScope`; a request's own `responseParserScope` overrides it.
 */
export interface Client<
  TDefaultResponse = unknown,
  TScope extends ResponseParserScope = "all",
> {
  customRequest: CustomRequestFunction<TDefaultResponse, TScope>;
  getRequest: BodylessRequestFunction<TDefaultResponse, TScope>;
  postRequest: BodyRequestFunction<TDefaultResponse, TScope>;
  putRequest: BodyRequestFunction<TDefaultResponse, TScope>;
  patchRequest: BodyRequestFunction<TDefaultResponse, TScope>;
  deleteRequest: BodylessRequestFunction<TDefaultResponse, TScope>;
  headRequest: BodylessRequestFunction<TDefaultResponse, TScope>;
  optionsRequest: BodylessRequestFunction<TDefaultResponse, TScope>;
}
