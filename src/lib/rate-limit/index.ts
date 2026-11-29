/**
 * Public rate-limit API (docs/CRM.md §8.3). Server-only.
 *
 * - Keys are HMAC values: raw IP or email is never stored.
 * - O-9: until the client-IP source is decided, pass `key: null` for `ip`
 *   scopes and that check is skipped; non-ip scopes never skip (null throws).
 * - Run on the runtime DB handle before and outside business transactions.
 */

export {
  MAX_WINDOW_SECONDS,
  RATE_LIMIT_POLICIES,
  RATE_LIMIT_SCOPES,
  type RateLimitKeyKind,
  type RateLimitPolicy,
  type RateLimitScope,
} from "@/lib/rate-limit/scopes";
export {
  deleteExpiredRateLimitBuckets,
  enforceRateLimits,
  type RateLimitCheck,
  type RateLimitDb,
  type RateLimitOptions,
  type RateLimitResult,
} from "@/lib/rate-limit/service";
