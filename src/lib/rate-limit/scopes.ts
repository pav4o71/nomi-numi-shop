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

/** Upper bound so `date_bin` never sees month-length intervals. */
export const MAX_WINDOW_SECONDS = 86_400;

export const RATE_LIMIT_POLICIES: Record<RateLimitScope, RateLimitPolicy> = {
  newsletter_ip: { limit: 5, windowSeconds: 600, keyKind: "ip" },
  contact_ip: { limit: 5, windowSeconds: 600, keyKind: "ip" },
  confirm_ip: { limit: 5, windowSeconds: 600, keyKind: "ip" },
  attribution_ip: { limit: 5, windowSeconds: 600, keyKind: "ip" },
  newsletter_email: { limit: 3, windowSeconds: 3600, keyKind: "email" },
  contact_email: { limit: 3, windowSeconds: 3600, keyKind: "email" },
  coupon_session: { limit: 10, windowSeconds: 600, keyKind: "session" },
  // Uses the coupon-attempt budget (10 / 10 min), not the 5 / 10 min capture-form
  // IP default, so a shopper is never IP-limited below their session budget.
  coupon_ip: { limit: 10, windowSeconds: 600, keyKind: "ip" },
  review_customer: { limit: 5, windowSeconds: 3600, keyKind: "customer" },
  public_global: { limit: 300, windowSeconds: 3600, keyKind: "endpoint" },
};
