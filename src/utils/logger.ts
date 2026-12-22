import type { HttpMethod } from "../types.js";

const REDACTED = "[REDACTED]";
const SENSITIVE_KEY_PARTS = [
  "authorization",
  "apikey",
  "cookie",
  "credential",
  "passwd",
  "password",
  "privatekey",
  "pwd",
  "secret",
  "session",
  "token",
];
const NON_SENSITIVE_HEADER_KEYS = new Set(["accesscontrolallowcredentials"]);

type MaybePromise<T> = T | Promise<T>;

export type RequestLoggerLevel = "off" | "basic" | "verbose";
export type RequestLoggerConfig = RequestLoggerLevel | false | RequestLogger;

export type RequestLoggerRedactionSource = "body" | "header" | "query";

/** Context provided to a custom logger redaction rule. */
export interface RequestLoggerRedactionContext {
  source: RequestLoggerRedactionSource;
  key?: string;
  path: readonly string[];
  value: unknown;
}

/** Return `true` to replace a value with `[REDACTED]` before it is logged. */
export type RequestLoggerRedactionCallback = (
  context: RequestLoggerRedactionContext,
) => boolean;

export interface RequestLogger {
  level?: RequestLoggerLevel;
  /** Additional key names to redact, matched case-insensitively. */
  redactKeys?: readonly string[];
  /** Adds application-specific redaction rules to the built-in heuristics. */
  shouldRedact?: RequestLoggerRedactionCallback;
  requestStart?: (entry: RequestStartLogEntry) => MaybePromise<void>;
  response?: (entry: ResponseLogEntry) => MaybePromise<void>;
  requestEnd?: (entry: RequestEndLogEntry) => MaybePromise<void>;
}

export interface RequestStartLogEntry<TBody = unknown> {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body?: TBody;
}

export interface ResponseLogEntry<TBody = unknown> {
  method: HttpMethod;
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  redirected: boolean;
  type: ResponseType;
  headers: Record<string, string>;
  body: TBody;
}

export interface RequestEndLogEntry {
  method: HttpMethod;
  url: string;
  durationMs: number;
  status?: number;
  ok?: boolean;
  error?: {
    name?: string;
    message: string;
  };
}

const DEFAULT_LOGGER_HOOKS: Omit<RequestLogger, "level"> = {
  requestStart: (entry) => {
    console.log(`[⚡️lighty] ${entry.method} ${entry.url} started`);
  },
  response: (entry) => {
    console.log("[⚡️lighty] response", entry);
  },
  requestEnd: (entry) => {
    const status =
      entry.status == null
        ? "no response"
        : `${entry.status} ${entry.ok ? "ok" : "not ok"}`;
    const error = entry.error ? `; ${entry.error.message}` : "";

    console.log(
      `[⚡️lighty] ${entry.method} ${entry.url} completed in ${entry.durationMs}ms (${status}${error})`,
    );
  },
};

export function redactHeaders(
  headers: Record<string, string>,
  logger?: RequestLogger,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      shouldRedact(key, value, "header", [key], logger) ? REDACTED : value,
    ]),
  );
}

export function redactBody<TBody>(body: TBody, logger?: RequestLogger): TBody {
  return redactValue(body, new WeakSet<object>(), logger, []) as TBody;
}

export function redactUrl(url: URL, logger?: RedactionRules): string {
  const redactedUrl = new URL(url);

  redactedUrl.username = "";
  redactedUrl.password = "";
  redactedUrl.hash = "";

  for (const key of redactedUrl.searchParams.keys()) {
    if (
      shouldRedact(
        key,
        redactedUrl.searchParams.get(key),
        "query",
        [key],
        logger,
      )
    ) {
      redactedUrl.searchParams.set(key, REDACTED);
    }
  }

  return redactedUrl.toString();
}

export async function logRequestStart(
  logger: RequestLogger | undefined,
  createEntry: () => RequestStartLogEntry,
) {
  if (!logger || !shouldLogBasic(logger) || !logger.requestStart) {
    return;
  }

  await logger.requestStart(createEntry());
}

export async function logResponse(
  logger: RequestLogger | undefined,
  createEntry: () => ResponseLogEntry,
) {
  if (!logger || !shouldLogFull(logger) || !logger.response) {
    return;
  }

  await logger.response(createEntry());
}

export async function logRequestEnd(
  logger: RequestLogger | undefined,
  createEntry: () => RequestEndLogEntry,
) {
  if (!logger || !shouldLogBasic(logger) || !logger.requestEnd) {
    return;
  }

  await logger.requestEnd(createEntry());
}

/**
 * Summarizes a request error for log entries without copying its message.
 * Arbitrary error messages can embed URLs, credentials or response data, so
 * only messages that Lighty or the runtime are known to build safely are kept.
 */
const STATUS_ERROR_SUMMARIES: Record<string, string> = {
  InvalidJsonResponseError: "Failed to parse JSON response",
  ResponseParserError: "Response parser rejected the response",
};

export function toLogError(error: unknown): RequestEndLogEntry["error"] {
  if (!(error instanceof Error)) {
    return { message: `Non-error value thrown (${describeType(error)})` };
  }

  const name = error.name;
  const status = (error as { status?: unknown }).status;

  if (typeof status === "number" && name === "HttpRequestError") {
    return { name, message: `Request failed with status ${status}` };
  }

  if (typeof status === "number" && name in STATUS_ERROR_SUMMARIES) {
    return {
      name,
      message: `${STATUS_ERROR_SUMMARIES[name]} (status ${status})`,
    };
  }

  if (name === "AbortError" || name === "TimeoutError") {
    return { name, message: `Request aborted (${name})` };
  }

  if (error instanceof TypeError && error.message === "fetch failed") {
    const code = (error.cause as { code?: unknown } | undefined)?.code;
    return {
      name,
      message:
        typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
          ? `fetch failed (${code})`
          : "fetch failed",
    };
  }

  return { name, message: `${name} thrown; message omitted from logs` };
}

function describeType(value: unknown): string {
  if (value === null) {
    return "null";
  }

  return typeof value;
}

/** Redaction settings shared by logger entries and assertion failures. */
export type RedactionRules = Pick<RequestLogger, "redactKeys" | "shouldRedact">;

export const REDACTED_VALUE = REDACTED;

/** Size limits for a printable preview of a value. */
export interface PreviewLimits {
  maxDepth: number;
  maxArrayLength: number;
  maxKeys: number;
  maxStringLength: number;
}

export const DEFAULT_PREVIEW_LIMITS: PreviewLimits = {
  maxDepth: 6,
  maxArrayLength: 20,
  maxKeys: 30,
  maxStringLength: 200,
};

/** Returns a header value safe to print, keeping its name visible. */
export function redactHeaderValue(
  name: string,
  value: string,
  rules?: RedactionRules,
): string {
  return shouldRedact(name, value, "header", [name], rules) ? REDACTED : value;
}

/**
 * Sanitizes an absolute or relative URL string the same way as logged request
 * URLs. Relative inputs stay relative. Unparseable inputs are summarized.
 */
export function redactUrlString(url: string, rules?: RedactionRules): string {
  const base = "http://lighty.invalid";
  let parsed: URL;

  try {
    parsed = new URL(url, base);
  } catch {
    return `[unparseable URL, ${url.length} chars]`;
  }

  const redacted = redactUrl(parsed, rules);
  const isRelative = !/^[a-z][a-z\d+\-.]*:/i.test(url.trim());

  return isRelative && redacted.startsWith(base)
    ? redacted.slice(base.length)
    : redacted;
}

/**
 * Follows `path` from `root`, applying the same key rules as a full body
 * redaction. Returns `[REDACTED]` when the value or any ancestor is sensitive,
 * otherwise a redacted, size-bounded copy of the value suitable for printing.
 */
export function redactedPreviewAt(
  root: unknown,
  path: readonly PropertyKey[],
  rules?: RedactionRules,
  limits: PreviewLimits = DEFAULT_PREVIEW_LIMITS,
): unknown {
  let current = root;
  const visited: string[] = [];

  for (const key of path) {
    if (current == null || typeof current !== "object") {
      return undefined;
    }

    const child: unknown = (current as Record<PropertyKey, unknown>)[key];
    const keyName = String(key);
    visited.push(keyName);

    if (
      typeof key !== "symbol" &&
      !Array.isArray(current) &&
      shouldRedact(keyName, child, "body", visited, rules)
    ) {
      return REDACTED;
    }

    current = child;
  }

  return previewValue(
    current,
    new WeakSet<object>(),
    rules,
    visited,
    0,
    limits,
  );
}

function previewValue(
  value: unknown,
  seen: WeakSet<object>,
  rules: RedactionRules | undefined,
  path: readonly string[],
  depth: number,
  limits: PreviewLimits,
): unknown {
  if (typeof value === "string") {
    return value.length > limits.maxStringLength
      ? `${value.slice(0, limits.maxStringLength)}… [${value.length - limits.maxStringLength} more chars]`
      : value;
  }

  if (value == null || typeof value !== "object") {
    return value;
  }

  const summary = summarizeOpaqueValue(value);
  if (summary !== undefined) {
    return summary;
  }

  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Error
  ) {
    return value;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }

  if (depth >= limits.maxDepth) {
    return Array.isArray(value)
      ? `[Array(${value.length})]`
      : `[${value.constructor?.name ?? "Object"}]`;
  }

  seen.add(value);

  try {
    if (Array.isArray(value)) {
      const items = value
        .slice(0, limits.maxArrayLength)
        .map((item, index) =>
          previewValue(
            item,
            seen,
            rules,
            [...path, String(index)],
            depth + 1,
            limits,
          ),
        );

      if (value.length > limits.maxArrayLength) {
        items.push(`… ${value.length - limits.maxArrayLength} more items`);
      }

      return items;
    }

    if (value instanceof Map) {
      const entries = Array.from(value.entries())
        .slice(0, limits.maxKeys)
        .map(([key, item]): [unknown, unknown] => {
          const keyPath = [...path, String(key)];
          return [
            key,
            typeof key === "string" &&
            shouldRedact(key, item, "body", keyPath, rules)
              ? REDACTED
              : previewValue(item, seen, rules, keyPath, depth + 1, limits),
          ];
        });
      return new Map(entries);
    }

    if (value instanceof Set) {
      return new Set(
        Array.from(value)
          .slice(0, limits.maxArrayLength)
          .map((item) =>
            previewValue(item, seen, rules, path, depth + 1, limits),
          ),
      );
    }

    const keys = Reflect.ownKeys(value).filter((key) =>
      Object.prototype.propertyIsEnumerable.call(value, key),
    );
    const copy = Object.create(
      Object.getPrototypeOf(value) as object | null,
    ) as Record<PropertyKey, unknown>;

    for (const key of keys.slice(0, limits.maxKeys)) {
      const child = (value as Record<PropertyKey, unknown>)[key];
      const keyPath = [...path, String(key)];

      copy[key] =
        typeof key !== "symbol" &&
        shouldRedact(key, child, "body", keyPath, rules)
          ? REDACTED
          : previewValue(child, seen, rules, keyPath, depth + 1, limits);
    }

    if (keys.length > limits.maxKeys) {
      copy["…"] = `${keys.length - limits.maxKeys} more properties`;
    }

    return copy;
  } finally {
    seen.delete(value);
  }
}

function summarizeOpaqueValue(value: object): string | undefined {
  if (value instanceof ArrayBuffer) {
    return `[ArrayBuffer ${value.byteLength} bytes]`;
  }

  if (ArrayBuffer.isView(value)) {
    return `[${value.constructor.name} ${value.byteLength} bytes]`;
  }

  if (value instanceof Blob) {
    return `[Blob ${value.size} bytes${value.type ? ` ${value.type}` : ""}]`;
  }

  if (value instanceof FormData) {
    return `[FormData ${Array.from(value.keys()).length} entries]`;
  }

  if (value instanceof URLSearchParams) {
    return `[URLSearchParams ${Array.from(value.keys()).length} entries]`;
  }

  if (isReadableStream(value)) {
    return "[ReadableStream]";
  }

  if (typeof Response !== "undefined" && value instanceof Response) {
    return `[Response ${value.status}]`;
  }

  if (typeof Headers !== "undefined" && value instanceof Headers) {
    return "[Headers]";
  }

  return undefined;
}

function redactValue(
  value: unknown,
  seen: WeakSet<object>,
  logger: RequestLogger | undefined,
  path: readonly string[],
): unknown {
  if (typeof value === "string" && path.length === 0) {
    return `[String ${value.length} chars]`;
  }

  if (value == null || typeof value !== "object") {
    return value;
  }

  if (value instanceof ArrayBuffer) {
    return `[ArrayBuffer ${value.byteLength} bytes]`;
  }

  if (ArrayBuffer.isView(value)) {
    return `[${value.constructor.name} ${value.byteLength} bytes]`;
  }

  if (value instanceof Blob) {
    return `[Blob ${value.size} bytes${value.type ? ` ${value.type}` : ""}]`;
  }

  if (value instanceof FormData) {
    return `[FormData ${Array.from(value.keys()).length} entries]`;
  }

  if (value instanceof URLSearchParams) {
    return `[URLSearchParams ${Array.from(value.keys()).length} entries]`;
  }

  if (isReadableStream(value)) {
    return "[ReadableStream]";
  }

  if (value instanceof Date) {
    return value;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((childValue, index) =>
      redactValue(childValue, seen, logger, [...path, String(index)]),
    );
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, childValue]) => [
      key,
      shouldRedact(key, childValue, "body", [...path, key], logger)
        ? REDACTED
        : redactValue(childValue, seen, logger, [...path, key]),
    ]),
  );
}

function isReadableStream(value: object): value is ReadableStream {
  return (
    typeof ReadableStream !== "undefined" && value instanceof ReadableStream
  );
}

function shouldRedact(
  key: string,
  value: unknown,
  source: RequestLoggerRedactionSource,
  path: readonly string[],
  logger: RedactionRules | undefined,
) {
  const normalizedKey = normalizeKey(key);

  return (
    hasCustomRedactKey(normalizedKey, logger) ||
    ((source !== "header" || !NON_SENSITIVE_HEADER_KEYS.has(normalizedKey)) &&
      isSensitiveKey(normalizedKey)) ||
    logger?.shouldRedact?.({ source, key, path, value }) === true
  );
}

function isSensitiveKey(normalizedKey: string) {
  return SENSITIVE_KEY_PARTS.some((part) => normalizedKey.includes(part));
}

function hasCustomRedactKey(
  normalizedKey: string,
  logger: RedactionRules | undefined,
) {
  return (
    logger?.redactKeys?.some((redactKey) => {
      const normalizedRedactKey = normalizeKey(redactKey);
      return (
        normalizedRedactKey.length > 0 &&
        normalizedKey.includes(normalizedRedactKey)
      );
    }) === true
  );
}

function normalizeKey(key: string) {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function resolveLogger(
  logger: RequestLoggerConfig | undefined,
): RequestLogger | undefined {
  if (logger === undefined || logger === false || logger === "off") {
    return undefined;
  }

  if (logger === "basic" || logger === "verbose") {
    return {
      level: logger,
      ...DEFAULT_LOGGER_HOOKS,
    };
  }

  return logger;
}

function shouldLogBasic(logger: RequestLogger) {
  return (logger.level ?? "basic") !== "off";
}

function shouldLogFull(logger: RequestLogger) {
  return logger.level === "verbose";
}
