import type { HttpMethod } from "../types.js";
import { sendRequest } from "./customRequest.js";
import { mergeHooks } from "./hooks.js";
import { mergeHeaders, resolveClientUrl } from "./internals.js";
import type {
  BodylessMethodConfig,
  Client,
  ClientConfig,
  MethodConfig,
  RequestConfig,
  RequestResult,
} from "./types.js";

/**
 * Creates a client with shared defaults. Request settings override client
 * settings, except that headers are merged and client hooks run before request
 * hooks. With `responseParserScope: "success"`, results from the client are
 * discriminated on `ok` unless a request selects `"all"`.
 */
export function createClient<TDefaultResponse = unknown>(
  config: ClientConfig<TDefaultResponse> & { responseParserScope: "success" },
): Client<TDefaultResponse, "success">;
export function createClient<TDefaultResponse = unknown>(
  config?: ClientConfig<TDefaultResponse>,
): Client<TDefaultResponse>;
export function createClient(
  config: ClientConfig = {},
): Client | Client<unknown, "success"> {
  // Async so that an invalid config rejects, as it does for direct requests.
  const clientRequest = async (
    requestConfig: RequestConfig,
  ): Promise<RequestResult> =>
    sendRequest(mergeClientConfig(config, requestConfig), config.cookieJar);
  const bodyless =
    (method: HttpMethod) =>
    (url: string, requestConfig: BodylessMethodConfig = {}) =>
      clientRequest({ ...requestConfig, method, url });
  const withBody =
    (method: HttpMethod) =>
    (url: string, requestConfig: MethodConfig = {}) =>
      clientRequest({ ...requestConfig, method, url });

  return {
    customRequest: clientRequest,
    getRequest: bodyless("GET"),
    postRequest: withBody("POST"),
    putRequest: withBody("PUT"),
    patchRequest: withBody("PATCH"),
    deleteRequest: bodyless("DELETE"),
    headRequest: bodyless("HEAD"),
    optionsRequest: bodyless("OPTIONS"),
  } as Client;
}

function mergeClientConfig(
  clientConfig: ClientConfig,
  requestConfig: RequestConfig,
): RequestConfig {
  return {
    ...requestConfig,
    url: resolveClientUrl(requestConfig.url, clientConfig.baseUrl),
    headers: mergeHeaders(clientConfig.headers, requestConfig.headers),
    timeoutMs: requestConfig.timeoutMs ?? clientConfig.timeoutMs,
    throwOnHttpError:
      requestConfig.throwOnHttpError ?? clientConfig.throwOnHttpError,
    responseType: requestConfig.responseType ?? clientConfig.responseType,
    responseParser: requestConfig.responseParser ?? clientConfig.responseParser,
    responseParserScope:
      requestConfig.responseParserScope ?? clientConfig.responseParserScope,
    redirect: requestConfig.redirect ?? clientConfig.redirect,
    beforeRequest: mergeHooks(
      "beforeRequest",
      clientConfig.beforeRequest,
      requestConfig.beforeRequest,
    ),
    afterResponse: mergeHooks(
      "afterResponse",
      clientConfig.afterResponse,
      requestConfig.afterResponse,
    ),
    logger: requestConfig.logger ?? clientConfig.logger,
  };
}
