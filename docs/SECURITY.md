# Nomi Numi Shop — Security Baseline

Security is a design requirement from the first implementation phase.

## 1. Authentication

Authentication library:

- Better Auth `1.7.7`
- `@better-auth/drizzle-adapter` `1.7.7`

Phase 2A/2B foundation status:

- server instance and `/api/auth/*` route exist
- core auth tables are migrated through Drizzle
- Phase 2B adds server-owned `user.role` (`customer` | `admin`)
- local runtime requires ignored `.env.local` with
  `BETTER_AUTH_SECRET` (>= 32 chars), explicit `BETTER_AUTH_URL`
  (`http://127.0.0.1:3100`), and DEV-only `DATABASE_URL`
- Phase 2C2 enables email/password with required verification and
  password reset through local Mailpit (`src/email/`)
- Phase 2C3 adds `createAuthClient` and customer auth UI; client
  session/role visibility is never authorization; plugins and social
  providers remain deferred (see `docs/AUTH.md`)
- Phase 2C1 provides project-owned Mailpit + `src/email/` transport
- Phase 2C6 closes auth security with portable unit contracts and local
  Playwright/Mailpit evidence (CI skips live auth E2E; portable smoke
  remains)

Phase 2C0 lifecycle rules implemented by Phase 2C2:

- open email/password customer signup; role always server `customer`
- unverified users must not receive or use an authenticated session
- public auth responses must avoid account enumeration
- email verification required; token lifetime **24 hours**; safe resend
- password-reset request is generic; reset token lifetime **1 hour**;
  successful reset revokes all sessions and requires fresh auth
- authenticated change-password is deferred past Phase 2C
- no social providers in Phase 2C
- production session/cookie hardening remains deferred
- session policy: `expiresIn` 7 days, `updateAge` 1 day

See `docs/AUTH.md`.

## 2. Authorization

Sensitive actions require server-side authorization.

UI visibility is never sufficient access control.

Phase 2B primitives (`src/auth/authorization.ts`) authorize only from a
server-validated Better Auth session (`auth.api.getSession`) plus
runtime role validation. Cookie existence and client-visible role
claims are never authorization proof.

Application roles are mutually exclusive exact values:

- `customer` (default for new users)
- `admin`

There is no role hierarchy and no `OWNER` application role. Missing or
unknown role fails closed. "Owner" in product language means the human
shop owner, not an auth role.

Role is configured with Better Auth `input: false` so ordinary
user/API/provider input cannot choose `admin`. No Admin plugin.

Protected-surface rules (Phase 2C5 — implemented):

- customer surfaces: exact `customer`
- admin surfaces: exact `admin`
- admin is not implicitly a customer
- unauthenticated pages redirect safely to login
- unauthenticated APIs: `401` / `UNAUTHENTICATED`
- wrong-role APIs: `403` / `FORBIDDEN`
- prefer server-side guards; no client-only authorization

Authorization must protect (in later phases that wire richer routes):

- admin functions
- customer profiles
- addresses
- orders
- reviews
- wishlists
- private uploads
- custom videos

Cross-customer access must fail closed.

## 3. Admin role

Phase 2B defines the `admin` application role and server checks
(`requireAdmin`). Multiple admins are allowed.

Phase 2C4 first-admin provisioning (DEV/TEST only) is implemented via
`pnpm auth:bootstrap-first-admin`:

- promote an existing verified `customer`
- only while zero admins exist
- zero-admin check + promotion as one race-safe guarded operation
- no HTTP/self-promotion, env-email auto-promotion, or seed/migration
  admin creation
- no general promotion/demotion API in Phase 2C
- production admin bootstrap remains separately authorized later

There must be no public/customer-accessible mechanism for self-promotion
to `admin`.

## 4. Sessions

Local Phase 2C session policy (locked):

- `expiresIn`: 7 days
- `updateAge`: 1 day
- logout invalidates the current server session and clears auth state
- authorization path remains getSession → validated principal →
  exact-role decision

Production session configuration must use appropriate secure cookie and
transport settings when a production phase authorizes it.

Do not expose session tokens to client-side code unnecessarily.

Authentication and authorization failures fail closed.

## 5. Secrets

Never commit or expose:

- passwords
- database credentials
- authentication secrets
- API keys
- payment secrets
- provider tokens
- private keys
- webhook secrets

Safe environment templates contain placeholders only.

## 6. Input validation

Untrusted input is validated server-side.

Examples:

- account forms
- admin forms
- route parameters
- query parameters
- reviews
- checkout
- coupons
- uploads
- APIs
- webhooks

## 7. Commerce authority

Never trust client-provided authoritative:

- price
- discount
- inventory
- shipping cost
- order total
- payment state

Server-side commerce logic recalculates authoritative values.

## 8. Idempotency

Financial and inventory-sensitive actions must support idempotency where
duplicate execution could cause damage.

Duplicate requests must not cause duplicate:

- orders
- inventory deductions
- charges
- refunds
- webhook processing

## 9. Upload security

Uploads must validate:

- authorization
- MIME type
- file size
- allowed formats
- server-generated filename
- ownership
- destination

Do not trust client filenames.

Prevent path traversal.

Private custom videos must not be stored in public static storage.

## 10. Web security

Production-readiness should include appropriate:

- HTTPS
- secure cookies
- origin/CSRF protections appropriate to the chosen auth/framework flow
- Content Security Policy
- security headers
- rate limiting
- authorization checks

Do not disable security controls merely to bypass an integration issue.

## 11. Rate limiting

Sensitive flows requiring protection include:

- login
- registration
- password reset
- review creation
- upload operations
- checkout
- coupon attempts
- provider/webhook endpoints where relevant

### 11.1 Implementation (F3, `docs/CRM.md` D-13 and §8.3)

Rate limiting uses a Postgres fixed-window counter. Redis is a
`PROJECT_PLAN.md` §17 non-goal.

- **Storage.** Counters live in `rate_limit_buckets`, keyed by
  `(scope, key_hash, window_start)`. Each bucket checked runs one atomic
  `INSERT … ON CONFLICT DO UPDATE SET hits = hits + 1 RETURNING hits`, so
  parallel requests are counted exactly. Buckets are checked in the order the
  caller lists them, and checking stops at the first bucket over its limit.
  That bucket has already counted the attempt, and no rows are created for
  the remaining keys. Callers list coarse buckets (`public_global`, IP) first.
- **Keys.** A key is `HMAC-SHA256(NOMI_HASH_SECRET, "rate_limit_<scope>:<value>")`
  in lowercase hex (`src/lib/hmac.ts`). Raw IPs, emails, session ids and
  customer ids are never stored. A database `CHECK` accepts only a 64-character
  hex digest.
- **Normalisation.** Email keys are trimmed and lowercased.
  - IP keys must be valid addresses (`node:net` `isIP`); anything else
    throws.
  - An IPv4-mapped IPv6 address shares the IPv4 bucket.
  - Other IPv6 addresses are bucketed by their /64 prefix.
  - A blank key throws for every scope.
- **Secret.** `NOMI_HASH_SECRET` is server-only. It is read at call time,
  never at build time. The helper throws, and the request is refused, if the
  secret is any of these:
  - missing
  - containing whitespace
  - shorter than 32 characters
  - a placeholder
  - made of fewer than 10 distinct characters
  - in production, a value containing a committed test-value marker
    (`not-for-production`, `local-e2e-`, `-fake-`)

  The production check is a denylist, so every new committed stub value must
  carry one of those markers. It keys on `NODE_ENV`, which Next.js fixes at
  build time, so production builds always enforce it. The limiter checks the
  secret before anything else, so it fails closed and never falls back to a
  default. Rotating the secret resets every bucket and, from CRM-C on, breaks
  consent lookups.

- **Unknown client IP.** Until `docs/CRM.md` O-9 decides the trusted-proxy
  client-IP source, an IP check with an explicit `null` key is skipped.
  Session, email, customer and global buckets still apply. A null key for a
  non-IP scope is a programming error and throws.
- **Transactions.** The limiter runs on the runtime database handle **before
  and outside** the business transaction, so a rejected or rolled-back
  operation still counts. Its parameter type `RateLimitDb` is `AppDb` with
  transactions excluded. A runtime guard also throws when it receives a
  transaction. Never call `getRuntimeDb()` inside a transaction: the pool
  has one connection and would deadlock (D-06).
- **Public API.** `@/lib/rate-limit` exports `enforceRateLimits(db, checks)`
  and `deleteExpiredRateLimitBuckets(db, { limit })`. The clock and
  randomness hooks are internal and only tests use them. A static test
  forbids importing the internals from the rest of `src`.
- **Response.** Over the limit, the request gets `RATE_LIMITED` (HTTP 429)
  with `Retry-After` set to the seconds left in the window. The message is
  generic and never echoes the key or the limit. `Retry-After` covers only
  the first exceeded bucket. A later bucket that is also over its limit can
  still reject the retry.
- **Cleanup.** About 1% of calls delete up to 500 expired rows, using
  `rate_limit_buckets_expires_idx`. A cleanup failure is logged with a fixed
  message and never changes the limiter's result.

Default policies (`src/lib/rate-limit`). The window is fixed per scope; a call
may override only the limit:

| Scope                                                         | Limit | Window | Key      |
| ------------------------------------------------------------- | ----- | ------ | -------- |
| `newsletter_ip`, `contact_ip`, `confirm_ip`, `attribution_ip` | 5     | 10 min | IP       |
| `newsletter_email`, `contact_email`                           | 3     | 1 h    | email    |
| `coupon_session`                                              | 10    | 10 min | session  |
| `coupon_ip`                                                   | 10    | 10 min | IP       |
| `review_customer`                                             | 5     | 1 h    | customer |
| `public_global`                                               | 300   | 1 h    | endpoint |

`coupon_ip` deliberately uses the coupon-attempt budget instead of the
capture-form IP default, so a shopper is never IP-limited below their own
session budget.

**Consumer requirements.** Each step that adopts the limiter must meet these:

- **No limiter inside a transaction (S1-7 entry criterion).** The runtime
  guard cannot see `getRuntimeDb()` acquired inside a `.transaction(`
  callback, which would deadlock the single-connection pool (D-06). S1-7
  adds either a static test that fails on that pattern in `src`, or one
  route-level helper that calls the limiter before any service code runs.
- **Client IP (the step that decides O-9).**
  - Parse proxy formats (`[v6]:port`, `v4:port`, comma-separated
    `X-Forwarded-For`) before calling the limiter. An unparsed value throws
    and refuses the request.
  - Stop treating a missing IP as `null`. `headers.get()` returns `null`
    for a missing header, which would silently skip the IP bucket. Either
    throw or use a shared "unknown IP" bucket.
  - NAT64 (`64:ff9b::/96`) and Teredo clients share one /64 bucket. That
    over-limits them but never lets anyone bypass the limit.

- **Global bucket.** Every public endpoint also checks `public_global`.
  Until O-9 is decided, IP buckets are skipped, so an endpoint whose only
  other bucket is IP-based (confirmation, attribution) would otherwise have
  no limit at all.
- **Burst allowance.** Windows are fixed and aligned to the epoch, so a
  client can make up to twice the limit across a window boundary. Coupon
  codes need enough entropy to survive that rate.
- **Coupon session key.** `coupon_session` must be keyed by a
  server-validated session or cart id, never by a raw cookie value the
  client can mint again.
- **Email buckets (CRM-C).** A 429 on an email bucket tells the caller that
  the address was already submitted. Because rejected attempts count, an
  attacker can also exhaust a victim's budget. CRM-C decides whether an
  email-bucket rejection returns the same silent 202 as any other
  submission.
- **MAC checks.** Anything that verifies a MAC built from `NOMI_HASH_SECRET`
  compares it with `timingSafeEqual`. The `rate_limit_` namespace prefix is
  reserved for this limiter.

**Coverage.** F3 builds only the foundation; no route consumes it yet.
Consumers adopt it in their own steps: coupons (S1-7), review creation (S1-9),
and newsletter, contact and confirmation capture (CRM-C). Login,
registration, password reset, checkout, uploads and webhooks are **not**
covered by this limiter yet. Better Auth's own limiter is not configured.
Covering those flows is still required before production, and the step that
adopts each one decides how.

## 12. Auditability

Important security and commerce actions should eventually create
auditable events where useful.

Examples:

- human shop-owner / admin actions
- inventory adjustments
- order-state changes
- refund actions
- sensitive account changes

Audit logs must not contain secrets.

## 13. Dependencies

Security-sensitive dependencies require justification.

Do not introduce packages merely because an implementation agent is
familiar with them.

Use maintained dependencies compatible with the approved architecture.
