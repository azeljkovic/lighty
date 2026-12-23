import {
  logRequestEnd,
  logRequestStart,
  logResponse,
  redactBody,
  redactHeaders,
  redactUrl,
  resolveLogger,
  toLogError,
} from "../utils/logger.js";
import {
  HttpRequestError,
  ResponseParserError,
  type HttpRequestErrorOptions,
} from "./errors.js";
import {
  applyCookies,
  resolveRedirectMode,
  storeCookies,
  validateCookieJar,
} from "./cookies.js";
import {
  mergeHooks,
  runAfterResponseHooks,
  runBeforeRequestHooks,
} from "./hooks.js";
import {
  buildRequestUrl,
  createRequestSignal,
  mergeHeaders,
} from "./internals.js";
import { rememberRedactionRules } from "./metadata.js";
import {
  applyResponseParser,
  decodeResponseBody,
  type DecodedResponseBody,
} from "./response.js";
import type {
  CookieJar,
  RequestConfig,
  RequestMetadata,
  RequestResult,
  ResponseParserScope,
  SuccessScopedRequestResult,
} from "./types.js";

/**
 * Sends a request and decodes its body once.
 *
 * With `throwOnHttpError: true`, a non-2xx response throws `HttpRequestError`
 * before `responseParser` runs. Otherwise `responseParserScope` decides
 * whether the parser runs on every returned result (`"all"`, the default) or
 * only on 2xx results (`"success"`), in which case the result is
 * discriminated on `ok`.
 *
 * `beforeRequest` hooks run before the request is logged and sent.
 * `afterResponse` hooks run once the body is decoded, before HTTP errors and
 * the parser. HTTP and parser errors take precedence over their failures.
 */
export function customRequest<TResponse = unknown, TBody = unknown>(
  config: RequestConfig<TBody, TResponse> & { responseParserScope: "success" },
): Promise<SuccessScopedRequestResult<TResponse>>;
export function customRequest<TResponse = unknown, TBody = unknown>(
  config: RequestConfig<TBody, TResponse>,
): Promise<RequestResult<TResponse>>;
export async function customRequest<TResponse = unknown, TBody = unknown>(
  config: RequestConfig<TBody, TResponse>,
): Promise<RequestResult<TResponse>> {
  return sendRequest(config);
}

/** Sends a request, with the cookies of the client's jar if it has one. */
export async function sendRequest<TResponse = unknown, TBody = unknown>(
  config: RequestConfig<TBody, TResponse>,
  clientCookieJar?: CookieJar,
): Promise<RequestResult<TResponse>> {
  const cookieJar = validateCookieJar(clientCookieJar);
  const redirect = resolveRedirectMode(config.redirect, cookieJar);
  const parserScope = resolveResponseParserScope(config.responseParserScope);
  const beforeRequest = mergeHooks("beforeRequest", config.beforeRequest);
  const afterResponse = mergeHooks("afterResponse", config.afterResponse);
  const logger = resolveLogger(config.logger);
  const url = buildRequestUrl(config.url, config.params);
  const requestBody = serializeRequestBody(config.body);
  const defaultedHeaders = mergeHeaders(
    {
      Accept: "application/json",
      ...(requestBody.isJson ? { "Content-Type": "application/json" } : {}),
    },
    config.headers,
  );
  const requestMetadata = (): RequestMetadata => ({
    method: config.method,
    url: redactUrl(url, logger),
  });
  const signal = createRequestSignal(config.signal, config.timeoutMs);
  const hookedHeaders = await runBeforeRequestHooks(beforeRequest, {
    method: config.method,
    url,
    headers: defaultedHeaders,
    signal,
  });
  const headers = await applyCookies(cookieJar, url, hookedHeaders, signal);

  const startedAt = Date.now();
  let response: Response | undefined;
  let requestError: unknown;

  await logRequestStart(logger, () => ({
    method: config.method,
    url: redactUrl(url, logger),
    headers: redactHeaders(headers, logger),
    ...(config.body == null ? {} : { body: redactBody(config.body, logger) }),
  }));

  try {
    const init: RequestInit = {
      method: config.method,
      headers,
      body: requestBody.body,
      ...(isReadableStream(requestBody.body) ? { duplex: "half" } : {}),
      redirect,
      signal,
    };

    const fetchStartedAt = performance.now();
    const fetchedResponse = await fetch(url, init);
    response = fetchedResponse;

    const storeResponseCookies = () =>
      storeCookies(
        cookieJar,
        fetchedResponse.headers.getSetCookie(),
        fetchedResponse.url || url.toString(),
      );

    let decoded: DecodedResponseBody;
    try {
      decoded = await decodeResponseBody(
        fetchedResponse,
        url.toString(),
        config.responseType,
      );
    } catch (error) {
      // The cookies arrived with the headers, so an unreadable body, for
      // example after a timeout, does not discard them.
      await storeResponseCookies();
      throw error;
    }
    const durationMs = performance.now() - fetchStartedAt;
    const cookieFailure = await storeResponseCookies();
    const logDecodedResponse = (body: unknown) =>
      logResponse(logger, () => ({
        method: config.method,
        url: redactUrl(url, logger),
        status: fetchedResponse.status,
        statusText: fetchedResponse.statusText,
        ok: fetchedResponse.ok,
        redirected: fetchedResponse.redirected,
        type: fetchedResponse.type,
        headers: redactHeaders(
          Object.fromEntries(fetchedResponse.headers.entries()),
          logger,
        ),
        body: redactBody(body, logger),
      }));

    const afterResponseFailure =
      cookieFailure ??
      (decoded.ok
        ? await runAfterResponseHooks(afterResponse, () => ({
            request: requestMetadata(),
            status: fetchedResponse.status,
            ok: fetchedResponse.ok,
            headers: Object.fromEntries(fetchedResponse.headers.entries()),
            durationMs,
          }))
        : undefined);
    const secondaryError = afterResponseFailure && {
      afterResponseError: afterResponseFailure.error,
    };

    // HTTP failures take precedence over decode, cookie, hook and parser
    // failures.
    if (!fetchedResponse.ok && config.throwOnHttpError === true) {
      const errorBody = decoded.ok ? decoded.body : decoded.text;
      await logDecodedResponse(errorBody);

      const options: HttpRequestErrorOptions<unknown> = {
        status: fetchedResponse.status,
        statusText: fetchedResponse.statusText,
        headers: Object.fromEntries(fetchedResponse.headers.entries()),
        body: errorBody,
        url: fetchedResponse.url || url.toString(),
        ...secondaryError,
      };
      if (!decoded.ok) {
        options.cause = decoded.error;
      }
      throw new HttpRequestError(options);
    }

    if (!decoded.ok) {
      throw Object.assign(decoded.error, secondaryError);
    }

    const parser = config.responseParser;
    let responseBody: unknown = decoded.body;

    if (parser && (fetchedResponse.ok || parserScope === "all")) {
      try {
        responseBody = await applyResponseParser(
          decoded.body,
          fetchedResponse,
          parser,
        );
      } catch (error) {
        throw new ResponseParserError({
          status: fetchedResponse.status,
          statusText: fetchedResponse.statusText,
          headers: Object.fromEntries(fetchedResponse.headers.entries()),
          body: decoded.body,
          request: requestMetadata(),
          cause: error,
          ...secondaryError,
        });
      }
    }

    await logDecodedResponse(responseBody);

    if (afterResponseFailure) {
      cancelUnreadBody(fetchedResponse);
      throw afterResponseFailure.error;
    }

    const result: RequestResult<TResponse> = {
      status: fetchedResponse.status,
      ok: fetchedResponse.ok,
      headers: Object.fromEntries(fetchedResponse.headers.entries()),
      data: responseBody as TResponse,
      response: fetchedResponse,
      request: requestMetadata(),
      durationMs,
    };
    rememberRedactionRules(
      typeof responseBody === "object" && responseBody !== null
        ? [result, fetchedResponse, responseBody]
        : [result, fetchedResponse],
      logger,
    );

    return result;
  } catch (error) {
    requestError = error;
    throw error;
  } finally {
    await logRequestEnd(logger, () => ({
      method: config.method,
      url: redactUrl(url, logger),
      durationMs: Date.now() - startedAt,
      status: response?.status,
      ok: response?.ok,
      ...(requestError === undefined
        ? {}
        : { error: toLogError(requestError) }),
    }));
  }
}

/** Releases the connection of a response that the caller will not receive. */
function cancelUnreadBody(response: Response) {
  if (response.body && !response.bodyUsed && !response.body.locked) {
    response.body.cancel().catch(() => {});
  }
}

function resolveResponseParserScope(
  scope: ResponseParserScope | undefined,
): ResponseParserScope {
  if (scope === undefined) {
    return "all";
  }

  if (scope !== "success" && scope !== "all") {
    throw new TypeError('responseParserScope must be "success" or "all"');
  }

  return scope;
}

function serializeRequestBody(body: unknown): {
  body: BodyInit | undefined;
  isJson: boolean;
} {
  if (body == null) {
    return { body: undefined, isJson: false };
  }

  if (isNativeRequestBody(body)) {
    return { body, isJson: false };
  }

  return { body: JSON.stringify(body), isJson: true };
}

function isNativeRequestBody(value: unknown): value is BodyInit {
  return (
    typeof value === "string" ||
    value instanceof Blob ||
    value instanceof FormData ||
    value instanceof URLSearchParams ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    isReadableStream(value)
  );
}

function isReadableStream(value: unknown): value is ReadableStream {
  return (
    typeof ReadableStream !== "undefined" && value instanceof ReadableStream
  );
}
