/**
 * Rate-limit scopes and default policies (docs/CRM.md §8.3, D-09).
 * The TypeScript union is the authority; the DB only checks `^[a-z_]+$`.
 */

export const RATE_LIMIT_SCOPES = [
  "coupon_session",
  "coupon_ip",
  "review_customer",
  "newsletter_ip",
  "newsletter_email",
  "contact_ip",
  "contact_email",
  "confirm_ip",
  "attribution_ip",
  "public_global",
] as const;

export type RateLimitScope = (typeof RATE_LIMIT_SCOPES)[number];

export type RateLimitKeyKind = "ip" | "email" | "session" | "customer" | "endpoint";

export type RateLimitPolicy = {
  limit: number;
  windowSeconds: number;
  keyKind: RateLimitKeyKind;
};

/** Invariant (unit-tested): every policy window is an integer in [1, MAX_WINDOW_SECONDS]. */
export const MAX_WINDOW_SECONDS = 86_400;

function policy(limit: number, windowSeconds: number, keyKind: RateLimitKeyKind) {
  return Object.freeze({ limit, windowSeconds, keyKind }) satisfies RateLimitPolicy;
}

export const RATE_LIMIT_POLICIES: Readonly<Record<RateLimitScope, Readonly<RateLimitPolicy>>> =
  Object.freeze({
    newsletter_ip: policy(5, 600, "ip"),
    contact_ip: policy(5, 600, "ip"),
    confirm_ip: policy(5, 600, "ip"),
    attribution_ip: policy(5, 600, "ip"),
    newsletter_email: policy(3, 3600, "email"),
    contact_email: policy(3, 3600, "email"),
    coupon_session: policy(10, 600, "session"),
    // Uses the coupon-attempt budget (10 / 10 min), not the 5 / 10 min capture-form
    // IP default, so a shopper is never IP-limited below their session budget.
    coupon_ip: policy(10, 600, "ip"),
    review_customer: policy(5, 3600, "customer"),
    public_global: policy(300, 3600, "endpoint"),
  });
