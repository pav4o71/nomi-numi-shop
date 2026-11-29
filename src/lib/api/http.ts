/**
 * Shared client-side fetch helper for same-origin `/api/*` calls.
 *
 * Browser-only code: it must never import server modules at runtime (only
 * `import type`). The server decides every price, stock level and permission;
 * this layer only transports requests and normalises error responses.
 *
 * Error bodies on the server are mixed, and all of them are handled:
 * - route-local `{ error: string }` / `{ error, details: <zod flatten> }`
 * - D-07 `{ code, message, issues }` (+ `Retry-After` on 429)
 * - auth `{ code }` for 401/403
 * - empty or non-JSON bodies
 */

export type ClientApiErrorKind =
  | "invalid_input"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "server";

export type ClientApiError = {
  ok: false;
  status: number;
  kind: ClientApiErrorKind;
  message: string;
  /** D-07 `issues` or zod `details`, passed through untouched. Never render as HTML. */
  issues?: unknown;
  retryAfterSeconds?: number;
};

export type ApiResult<T> = { ok: true; data: T } | ClientApiError;

/** JSON turns `Date` into ISO strings; this mirrors what arrives over the wire. */
export type Serialized<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;

const GENERIC_MESSAGES: Record<ClientApiErrorKind, string> = {
  invalid_input: "The request was invalid. Please check your input and try again.",
  unauthenticated: "Please sign in to continue.",
  forbidden: "You do not have permission to do that.",
  not_found: "We could not find what you were looking for.",
  conflict: "That change conflicts with the current state. Please refresh and try again.",
  rate_limited: "Too many requests. Please wait a moment and try again.",
  server: "Something went wrong. Please try again.",
};

export function kindForStatus(status: number): ClientApiErrorKind {
  switch (status) {
    case 400:
      return "invalid_input";
    case 401:
      return "unauthenticated";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 429:
      return "rate_limited";
    default:
      return "server";
  }
}

/** Builds `/api/...` from static and dynamic segments; every segment is URL-encoded. */
export function apiPath(...segments: string[]): string {
  return "/api/" + segments.map((segment) => encodeURIComponent(segment)).join("/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    if (!text) return undefined;
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function parseRetryAfter(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After");
  if (raw === null || !/^\d+$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
}

function toClientError(response: Response, body: unknown): ClientApiError {
  const kind = kindForStatus(response.status);
  let message = GENERIC_MESSAGES[kind];
  let issues: unknown;

  // 5xx: never surface server text (e.g. "Internal Server Error"); no issues either.
  if (response.status < 500 && isRecord(body)) {
    if (typeof body.message === "string" && body.message) message = body.message;
    else if (typeof body.error === "string" && body.error) message = body.error;
    if (body.issues !== undefined) issues = body.issues;
    else if (body.details !== undefined) issues = body.details;
  }

  const error: ClientApiError = { ok: false, status: response.status, kind, message };
  if (issues !== undefined) error.issues = issues;
  const retryAfterSeconds = parseRetryAfter(response);
  if (retryAfterSeconds !== undefined) error.retryAfterSeconds = retryAfterSeconds;
  return error;
}

/** A 2xx response whose body was not the expected JSON object. */
export function malformedResponseError(status: number): ClientApiError {
  return { ok: false, status, kind: "server", message: GENERIC_MESSAGES.server };
}

export type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  /** Treat a 2xx whose body is not a JSON object as a `server` error. */
  expectObject?: boolean;
};

/**
 * Same-origin JSON request. Network failures (fetch rejects) are re-thrown so
 * SWR / error boundaries see them. `data` is `undefined` for empty/204/non-JSON
 * success bodies.
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const { method = "GET", body, expectObject = false } = options;
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }

  const response = await fetch(path, init);
  const parsed = await readJson(response);

  if (!response.ok) return toClientError(response, parsed);
  if (expectObject && !isRecord(parsed)) return malformedResponseError(response.status);
  return { ok: true, data: parsed as T };
}
