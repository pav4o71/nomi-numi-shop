/**
 * State-changing request guards (docs/CRM.md D-14).
 *
 * Call `assertSameOrigin` first in every POST/PUT/PATCH/DELETE handler, before
 * authentication or any database access. Not for provider webhooks (own
 * authentication) or the Better Auth handler.
 */

import { LOCAL_AUTH_ORIGINS } from "@/auth/env";
import { ApiError } from "@/lib/http/api-error";

const CROSS_ORIGIN_MESSAGE = "Cross-origin request rejected.";

function isLoopbackOriginAllowed(origin: string): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    (LOCAL_AUTH_ORIGINS as readonly string[]).includes(origin)
  );
}

function requestOrigin(request: Request): string | null {
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}

/**
 * With an `Origin` header: it must equal the request origin or, outside
 * production only, a loopback `LOCAL_AUTH_ORIGINS` entry. Without it: only
 * `Sec-Fetch-Site: same-origin` is accepted. `Origin: null` and everything else
 * fail closed with FORBIDDEN (403).
 *
 * Production deployment requirement (Phase 13 / O-9): compare against a
 * canonical public origin from configuration instead of the origin derived from
 * `request.url`. In self-hosted Next 16.4.5, `request.url` comes from the server's
 * listen address (`--hostname` / `--port`), not the Host header, which is used only
 * with `experimental.trustHostHeader`. Do not trust Host here.
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");

  if (origin !== null) {
    const self = requestOrigin(request);
    if ((self !== null && origin === self) || isLoopbackOriginAllowed(origin)) {
      return;
    }
    throw new ApiError("FORBIDDEN", CROSS_ORIGIN_MESSAGE);
  }

  if (request.headers.get("sec-fetch-site")?.trim().toLowerCase() === "same-origin") {
    return;
  }

  throw new ApiError("FORBIDDEN", CROSS_ORIGIN_MESSAGE);
}

/** Requires `Content-Type: application/json` (parameters such as charset allowed). */
export function assertJsonContentType(request: Request): void {
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new ApiError("INVALID_INPUT", "Content-Type must be application/json.");
  }
}
