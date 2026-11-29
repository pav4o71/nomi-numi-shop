/**
 * Shared API error type and HTTP mapping (docs/CRM.md D-07).
 * Body shape for every mapped error: `{ code, message, issues }`.
 */

export type ApiErrorCode =
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_TRANSITION"
  | "IDEMPOTENCY_CONFLICT"
  | "PRECONDITION_FAILED"
  | "GONE"
  | "EXPORT_TOO_LARGE"
  | "RATE_LIMITED";

export type ApiErrorIssue = {
  path?: Array<string | number>;
  message: string;
  code?: string;
};

export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  IDEMPOTENCY_CONFLICT: 409,
  PRECONDITION_FAILED: 409,
  GONE: 410,
  EXPORT_TOO_LARGE: 422,
  RATE_LIMITED: 429,
};

export type ApiErrorOptions = {
  issues?: ApiErrorIssue[];
  /** Seconds until retry; used for `Retry-After` on RATE_LIMITED. */
  retryAfterSeconds?: number;
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly issues: ApiErrorIssue[];
  readonly retryAfterSeconds?: number;

  constructor(code: ApiErrorCode, message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.issues = options.issues ?? [];
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Returns a JSON response for ApiError, or null for any other error. */
export function apiErrorResponse(error: unknown): Response | null {
  if (!isApiError(error)) return null;

  const headers = new Headers();
  if (error.code === "RATE_LIMITED") {
    const seconds = Math.max(1, Math.ceil(error.retryAfterSeconds ?? 1));
    headers.set("Retry-After", String(seconds));
  }

  return Response.json(
    { code: error.code, message: error.message, issues: error.issues },
    { status: API_ERROR_STATUS[error.code], headers },
  );
}
