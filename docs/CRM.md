# Nomi Numi Shop — Admin CRM & Procurement Contract

This document locks the design, delivery order, and coordination rules for
the admin CRM and procurement program (customer 360, leads, consent,
attribution, suppliers, purchase orders, fulfillment/dropship, segments,
dashboard, privacy tools) and for the prerequisite work that must land first.

It is **documentation only**. It creates no schema, migrations, runtime code,
or UI, and it grants no authorization to any agent session (§3). Implementation
steps must follow this contract; a step that needs to deviate updates this
document first, in a reviewed change, never silently in code.

Related contracts remain authoritative in their domains and win on conflict
until the step that amends them lands (§2.3):

- `docs/COMMERCE_RULES.md`, `docs/CHECKOUT.md` — commerce invariants, checkout
- `docs/STORE_CATALOG.md` — catalog, variants, inventory ledger
- `docs/DATABASE.md` — migrations, naming, historical integrity
- `docs/AUTH.md`, `docs/SECURITY.md` — exact-role authorization, secrets
- `docs/PROJECT_PLAN.md` — scope, phases, §17 non-goals, §18 open decisions
- `docs/PROTECTED_RESOURCES.md`, `.agents/rules/*` — resource and agent safety

Design inputs (2026-11-29): repository audit of `main` at `0c6006e`; review
and security audit of `origin/feature/cms-promotions` at `017d2e5`; proposals
from the project agents `nomi-crm-architect`, `nomi-compliance-advisor`,
`nomi-analytics-tracking` and `nomi-sourcing-analyst`; architecture review of
this document by `nomi-architect`. The coordinator reconciled these inputs;
recorded decisions are in §4.

---

## 1. Scope

In scope:

- prerequisites: split port of the unmerged promotions/reviews/CMS branch,
  shared admin foundations, test-support foundations, a rate-limiting
  foundation, an order recipient/shipping snapshot, admin order reads;
- CRM: audit + activity, customer 360, notes, tags, leads, marketing consent,
  first-party attribution + consent banner, segments + CSV export, dashboard,
  privacy export/erasure;
- procurement: suppliers, supplier-variant costs, purchase orders with
  idempotent receiving into the inventory ledger, order fulfillment and
  dropship forwarding.

Out of scope (§11): marketing email campaigns/automation, staff roles,
third-party pixels or analytics SDKs, supplier API automation, real payments,
couriers, tax, refunds/returns.

---

## 2. Delivery roadmap

### 2.1 Delivery order

Each row is one narrowly scoped branch and one PR, delivered in this order. A
row with a migration starts only after every earlier migration-bearing row is
merged into `main` (§3 rule 2). The human owner merges every PR.

| #   | Step   | Branch                                   | Migration | Section  | Depends on           |
| --- | ------ | ---------------------------------------- | --------- | -------- | -------------------- |
| 1   | S1-1   | `chore/ui-primitives-test-env`           | no        | §2.2     | —                    |
| 2   | F1     | `chore/shared-admin-foundation`          | no        | §8.1     | S1-1                 |
| 3   | F2     | `chore/test-support-foundation`          | no        | §8.2     | —                    |
| 4   | F3     | `feature/rate-limit-foundation`          | yes       | §8.3     | F1, F2               |
| 5   | S1-2   | `feature/client-api-layer`               | no        | §2.2     | S1-1                 |
| 6   | S1-3   | `feature/cart-account-ui-refactor`       | no        | §2.2     | S1-2                 |
| 7   | S1-4   | `feature/storefront-polish`              | no        | §2.2     | S1-1                 |
| 8   | S1-5   | `fix/cart-timestamptz`                   | yes       | §2.2     | F2                   |
| 9   | S1-6   | `docs/promotions-reviews-cms-contracts`  | no        | §2.2     | owner approval (O-2) |
| 10  | S1-7   | `feature/promotions-core`                | yes       | §2.2     | S1-6, F1, F3         |
| 11  | S1-8   | `feature/promotions-admin-ui`            | no        | §2.2     | S1-7, S1-3           |
| 12  | S1-9   | `feature/reviews-v1`                     | yes       | §2.2     | S1-6, F1, F3         |
| 13  | S1-10  | `feature/cms-content-v1`                 | yes       | §2.2     | S1-6, F1             |
| 14  | F4     | `feature/order-recipient-snapshot`       | yes       | §8.4     | S1-7                 |
| 15  | F5     | `feature/admin-orders`                   | no        | §8.5     | F4                   |
| 16  | CRM-A  | `feature/crm-a-audit-activity`           | yes       | §9.1     | F5                   |
| 17  | CRM-B  | `feature/crm-b-customer-360`             | yes       | §9.2     | CRM-A                |
| 18  | CRM-C  | `feature/crm-c-leads-capture`            | yes       | §9.3     | CRM-B, F3            |
| 19  | CRM-D  | `feature/crm-d-attribution`              | yes       | §9.4     | CRM-C, S1-7          |
| 20  | CRM-E  | `feature/crm-e-suppliers`                | yes       | §9.5     | CRM-A                |
| 21  | CRM-F  | `feature/crm-f-purchase-orders`          | yes       | §9.6     | CRM-E                |
| 22  | CRM-G  | `feature/crm-g-fulfillment-dropship`     | yes       | §9.7     | CRM-E, F4, F5        |
| 23  | CRM-G2 | `feature/crm-g2-fulfillment-transitions` | no        | §7, §9.7 | CRM-G, O-1 closed    |
| 24  | CRM-H  | `feature/crm-h-segments-export`          | yes       | §9.8     | CRM-B, CRM-C, CRM-D  |
| 25  | CRM-I  | `feature/crm-i-dashboard`                | no        | §9.9     | CRM-B … CRM-G        |
| 26  | CRM-J  | `feature/crm-j-privacy-tools`            | yes       | §9.10    | CRM-B, C, D, G2      |

CRM-G2 folds into CRM-G (one PR) if O-1 is closed before CRM-G starts.

Rows without a migration may be reordered by the coordinator when that removes
waiting time without creating rework; migration-bearing rows keep this order.

### 2.2 Stage 1 — Port of `origin/feature/cms-promotions`

The branch is not merged or rebased as a whole: its head does not typecheck,
mixes five scopes, and carries security and commerce defects (unauthenticated
CMS server actions, non-atomic coupon usage outside the order transaction,
inventory clamping, a pool-exhaustion deadlock). It stays untouched on the
remote as a reference. Each port regenerates its own migration from current
`main`.

- **S1-1 (port with fixes):** `src/components/ui/{badge,input,separator,sheet,
skeleton,sonner}.tsx`, Toaster, new dependencies exact-pinned (and `swr`/
  `zustand` pinned exactly), `tests/unit/**/*.test.tsx` include with per-file
  jsdom.
- **S1-2 (port with fixes):** `src/lib/api/*` without promo calls,
  `useCartApi`, tests; `import type` for DTOs; generic 409 conflict; encoded
  path ids.
- **S1-3 (port with fixes):** cart drawer, add-to-cart, account dashboard;
  keeps #70 line totals and the e2e contract (selectors/labels change only
  deliberately, with the e2e updated in the same PR).
- **S1-4 (port with fixes):** styles, home/catalog/auth/footer/nav,
  loading/error boundaries; keeps #72, `force-dynamic`, and asserted copy.
- **S1-5 (port with fixes):** carts/cart_items `timestamptz`; the generated
  `SET DATA TYPE` is hand-edited before first application to add `USING … AT
TIME ZONE 'UTC'` (documented in the PR); expiry regression test.
- **S1-6 (new, owner approves):** promotions v1 rules (scope, stacking,
  per-customer limits, when usage is claimed and when it is released on
  payment failure or expiry, zero-total policy), duplicate-review policy
  (including redaction for privacy erasure), typed CMS blocks.
- **S1-7 (rewrite):** promotions schema plus `promotion_redemptions` (unique
  `(order_id, promotion_id)`; a one-per-order constraint only if S1-6 forbids
  stacking), integer engine, atomic usage claim inside the order transaction,
  release on failure/expiry, cart PATCH, coupon rate limiting (F3). Introduces
  a single `CheckoutRequest` object for `createOrderFromCart` that later steps
  extend (D-29).
- **S1-8 (port with fixes):** admin promotions (create/edit/deactivate), money
  parsed to minor units without floats, drawer promo UI.
- **S1-9 (port with fixes):** reviews schema (default `published`),
  eligibility via the shared valid-order predicate (F1) and the purchased
  variant, review-creation rate limiting (F3), typed errors, routes, UI. The
  schema supports later erasure without loosening constraints: a
  `redacted_at` column, title/body that may be replaced by a fixed placeholder
  when redacted, and review images stored through the media storage
  abstraction so they can be deleted.
- **S1-10 (rewrite):** typed CMS blocks with CHECKs and `sort_order`,
  `requireAdmin` route handlers with Zod, URL allowlist, safe hero rendering
  with a fallback (no database access at build).

Not ported: branch migrations/snapshots/journal, branch lockfile,
`vitest.config.ts`, `.vscode/`, the CI `test:local` step, the cron route, the
`finalizeCheckoutInventory` clamp, the homepage ISR change, all `@/db` imports
and server-action CMS code, e2e-breaking copy changes,
`admin/{orders,customers,settings}` (rebuilt in F5 / CRM-B / a later settings
step).

### 2.3 Locked-document amendments by step

The PR of each step amends these documents; the owner approves the amendment
by merging that PR. Every migration-bearing step also updates the migration
list in `docs/DATABASE.md` §4.

| Step   | Amends                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| F1     | `COMMERCE_RULES.md` §14 (valid-order predicate, D-11); `AUTH.md` protected-surface notes (page-level admin guards, D-05)                      |
| F3     | `SECURITY.md` §11 (rate-limit implementation, D-13)                                                                                           |
| S1-6   | new promotions/reviews/CMS contract sections; `CHECKOUT.md` §1, §4, §6–7 (discount in totals, promo in fingerprint, redemption claim/release) |
| F4     | `CHECKOUT.md` §1, §3, §4 (recipient/shipping snapshot, fingerprint, retry comparison)                                                         |
| F5     | `CHECKOUT.md` §5 (admin order read access, admin overdue-reservation sweep)                                                                   |
| CRM-A  | `SECURITY.md` §12 (audit implementation)                                                                                                      |
| CRM-C  | `CHECKOUT.md` §1 (optional marketing opt-in recorded through a consent port after order creation)                                             |
| CRM-D  | `CHECKOUT.md` §3 (attribution write inside the order transaction, in a savepoint)                                                             |
| CRM-E  | `STORE_CATALOG.md` §7 and §16 (`fulfillment_mode`, dropship allocation, D-19)                                                                 |
| CRM-F  | `STORE_CATALOG.md` §7 (purchase-order receipt movements, D-27)                                                                                |
| CRM-G  | `STORE_CATALOG.md` §8 (shipments attached to orders and line items, dropship forwards)                                                        |
| CRM-G2 | `CHECKOUT.md` §7, `COMMERCE_RULES.md` §8 (the order/fulfillment state machine as approved under O-1)                                          |
| CRM-J  | `AUTH.md` (erasure modifies Better Auth `user`/`session`/`account`/`verification` rows outside Better Auth); `SECURITY.md` §12                |

---

## 3. Coordination protocol

The program is run by a coordinating agent that delegates to the project
agents in `.claude/agents/`. These rules prevent conflicting edits, migration
collisions, and unverified claims. **This document never authorizes an action
by itself**: commits, pushes, pull requests, DEV/TEST migrations, container
lifecycle operations and the TEST rebuild require the owner's instruction in
the current task (`.agents/rules/04-workflow.md`,
`.agents/rules/02-database-safety.md`).

### Write lanes

| Lane                | Writer                                                                                                         | Paths                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Schema / migrations | `nomi-db-engineer`                                                                                             | `src/db/schema/**`, `drizzle/**`, migration list in `docs/DATABASE.md`                |
| Domain + API        | `nomi-commerce-backend` (`nomi-analytics-tracking` for attribution, `nomi-lifecycle-email` for `src/email/**`) | `src/crm/**`, `src/procurement/**`, `src/<module>/**`, `src/lib/**`, `src/app/api/**` |
| UI                  | `nomi-frontend`                                                                                                | `src/app/**` pages/layouts, `src/components/**`                                       |
| Tests               | `nomi-qa` (implementers may first add tests for their own new files)                                           | `tests/**`                                                                            |
| Contracts / docs    | coordinator                                                                                                    | `docs/CRM.md`, `docs/PROJECT_PLAN.md`, amendments listed in §2.3                      |

Read-only agents (`nomi-architect`, `nomi-crm-architect`, `nomi-reviewer`,
`nomi-security-auditor`, `nomi-compliance-advisor`, `nomi-sourcing-analyst`)
may run in parallel at any time.

### Rules

1. **One writer at a time** in the working tree. Writers within a step run
   sequentially; the coordinator verifies each result before starting the
   next. No parallel writers in separate worktrees.
2. **Schema lock.** At most one migration per branch, generated only by
   `nomi-db-engineer` with `corepack pnpm db:generate`. A schema step starts
   only after the previous schema PR is merged, local `main` is
   fast-forwarded, the branch is cut from it, and the next journal index is
   confirmed.
3. **Contract first.** Agents implement the section of this document for their
   step. Backend publishes service signatures, routes, and DTO shapes before
   UI work starts. Deviations are reported to the coordinator, not improvised.
4. **Briefs** name: goal and section, branch, the allowlist of editable paths,
   forbidden actions (commit/push, `drizzle-kit push`, DEV reset, port 5433,
   new dependencies without approval), the previous agent's report with the
   coordinator's diff summary, and the required Definition-of-Done report.
5. **Verification after every agent:** `git status` / `git diff --stat`
   against the allowlist; out-of-allowlist edits are undone by the agent that
   made them (no `reset`/`clean`); migration SQL is reviewed by the
   coordinator.
6. **Fix loop.** Blocking reviewer/security findings return to the same agent;
   checks and review are rerun on the new SHA. Two failed loops escalate to
   the owner.
7. **Gates** (run by the coordinator, real output only, within the current
   authorization): `corepack pnpm preflight`, `db:check:portable`,
   `db:test:migrate`, `health`, `test`, `test:e2e` (with `email:up`) when UI
   flows change, `db:dev:migrate`. Reviewer verdicts are bound to the exact
   SHA.
8. **Publishing** happens only when the owner's current instruction authorizes
   it: commit (explicit paths only), push, open the PR with the
   Definition-of-Done report, wait for `PR Quality Gate` and Nomi PR Verifier,
   then hand to the owner. Only the owner merges. While a PR waits, the
   coordinator only does read-only preparation.
9. **Escalate to the owner only for:** `PROJECT_PLAN.md` §18 decisions, role
   model changes, locked-document changes beyond §2.3, new security-sensitive
   dependencies, legal/retention wording, destructive operations, agent
   disagreements the documents do not settle, failures that cannot be fixed
   within scope.

Environment note: on the development workstation `pnpm` is invoked as
`corepack pnpm` (pinned 11.26.0).

---

## 4. Decision log

Decisions taken by the coordinator under the owner's delegation. Each may be
overridden by the owner; an override updates this list in a reviewed change.
Entries marked _provisional_ await the owner decision named in them.

- **D-01 — Owner intent of 2026-11-29.** Per-step PRs opened by the
  coordinator and merged by the owner; `feature/cms-promotions` split and
  landed before CRM work; local TEST/DEV migrations and tests used for
  evidence (DEV never reset, port 5433 never used); recipient/shipping
  snapshot as a prerequisite. This record does not authorize any agent session
  (§3). _Reason:_ traceability without standing permission.
- **D-02 — Modules.** `src/crm/` and `src/procurement/`, each following the
  `src/catalog/` pattern (`db`, `errors`, `validators`, `repository`,
  `service`, `admin/api-helpers`, `index`). Admin order reads, shipments and
  fulfillment transitions live in `src/checkout/`. _Reason:_ domain ownership;
  reuse of the most mature pattern.
- **D-03 — Roles.** Exact `admin` role only; no staff/support role in this
  program. _Reason:_ `docs/AUTH.md` locks two roles.
- **D-04 — No server actions.** Admin mutations use route handlers plus client
  `fetch`. _Reason:_ server actions are public POST endpoints the layout guard
  does not protect (security audit).
- **D-05 — Page-level guards.** Every admin page calls
  `requireAdminPage(await headers(), path)` itself; F1 retrofits existing
  catalog admin pages and adds a static test. _Reason:_ layout-only guards can
  be skipped by partial rendering (security audit; not runtime-reproduced).
- **D-06 — Executors.** Reads and writes that must join the caller's
  transaction (audit, activity, attribution, consent and source lookups and
  similar helpers) take a required executor (`db` or `tx`) as their first
  argument; other repository and service methods accept
  an optional executor as their last argument. Code running inside a
  transaction never calls `getRuntimeDb()`. _Reason:_ `src/db/runtime.ts` uses `max: 1`; a
  nested acquisition deadlocks the pool (security audit).
- **D-07 — Errors.** Body `{code, message, issues}`; codes `INVALID_INPUT` 400,
  `FORBIDDEN` 403 (cross-origin rejection, D-14; wrong-role responses keep the
  authorization body `{code}`), `NOT_FOUND` 404, `CONFLICT` / `INVALID_TRANSITION` / `IDEMPOTENCY_CONFLICT` /
  `PRECONDITION_FAILED` 409, `GONE` 410, `EXPORT_TOO_LARGE` 422,
  `RATE_LIMITED` 429 with `Retry-After`; anything else is a generic 500.
  Services validate with Zod. APIs reject unknown query parameters (400);
  pages ignore them. _Reason:_ matches `src/catalog/admin/api-helpers.ts`.
- **D-08 — Shared ids and types.** Text IDs `prefix_<uuid>` from
  `src/lib/ids.ts`; `src/db/types.ts` exports `AppDb`, `AppTx`,
  `AppExecutor`. _Reason:_ removes helper reach-ins and `as unknown as` casts.
- **D-09 — Schema conventions.** `timestamptz`, text enums with named `CHECK`,
  snake_case named constraints (`docs/DATABASE.md` §8), exported `Relations`.
  Open-ended vocabularies (audit actions and subject types, rate-limit scopes)
  use a format `CHECK` with the TypeScript union as the authority. _Reason:_
  repository convention; no migration per new vocabulary value.
- **D-10 — Append-only history.** Audit, activity and consent tables are
  append-only, enforced by insert-only repositories and tests (no triggers);
  history FKs use `RESTRICT` or `SET NULL`. _Reason:_ `docs/DATABASE.md` §15;
  no custom-migration tooling exists for triggers.
- **D-11 — Money, valid orders, revenue.** Integer minor units plus currency;
  aggregates per currency, never converted, never summed across currencies. A
  **valid order** is `payment_status = 'paid' AND order_status <>
'cancelled'`, implemented once as a shared predicate (F1) and used by
  reviews, CRM and reports. **Revenue** is `orders.total_amount` (net of
  discounts once S1-7 lands). _Reason:_ `COMMERCE_RULES.md` §1–2, §14.
- **D-12 — Search.** `ILIKE` with `escapeLike` (escapes `\`, `%`, `_`) plus
  indexes; `pg_trgm` only after a measured need. F1 fixes the unescaped catalog
  searches. _Reason:_ §17 non-goals; current catalog search is unescaped.
- **D-13 — Rate limiting.** A Postgres table (`rate_limit_buckets`, §8.3),
  built before its first consumer (coupons, S1-7). _Reason:_ Redis is a §17
  non-goal; `SECURITY.md` §11 lists coupons and reviews.
- **D-14 — Same-origin.** State-changing routes call
  `assertSameOrigin(request)` and require `content-type: application/json`.
  Exempt: payment/provider webhooks (own authentication) and the one-click
  unsubscribe endpoint (RFC 8058 form POST, token-verified). _Reason:_ CSRF
  defense in depth beyond SameSite=Lax.
- **D-15 — Attribution.** First-party only and **consent-gated** (no
  attribution cookie before the visitor grants the analytics category). Raw
  click IDs are never stored, only the derived platform. Capture uses a
  consent-aware client beacon plus a route handler; no `proxy.ts`. _Reason:_
  most conservative option from the compliance review; no code on every
  request.
- **D-16 — Customer source.** No `customer_attributions` table; a customer's
  source is derived from the earliest valid order attribution, else the
  earliest lead. Leads carry their own first-touch columns. _Reason:_ fewer
  tables; signups without orders or leads have little CRM value.
- **D-17 — Double opt-in** _(provisional, O-4)_. Newsletter uses double opt-in
  in both markets. Contact-form submitters are never auto-subscribed.
  Marketing sending is deferred until the §18 email-provider decision;
  production double opt-in is blocked until then (Mailpit locally). _Reason:_
  best evidence of consent; §18 must not be resolved silently.
- **D-18 — Consent evidence.** Append-only `marketing_consents` keyed by
  `email_hash = HMAC(NOMI_HASH_SECRET, email)` (introduced in F3), with policy version,
  consent-text key, method and `ip_hash` only. After erasure the hash remains
  as proof and suppression. _Reason:_ evidence without excess PII.
- **D-19 — Dropship stock.** Supplier-allocated stock lives in the existing
  ledger: the admin records an allocation as an inventory adjustment with
  reason `restock` and source `supplier:<supplierId>:allocation` (CRM-E).
  Checkout reservation/commit stays unchanged. _Reason:_ checkout requires
  on-hand stock (`src/checkout/service.ts`); preserves `STORE_CATALOG.md` §7.
- **D-20 — Supplier costs and margin.** Supplier cost currencies are `PHP`,
  `USD`, `CNY` (procurement only; selling currencies stay PHP/USD). An optional
  owner-entered landed-cost estimate in PHP or USD is used for margin. Margin
  uses current costs (not cost at the time of sale), is computed only when
  currencies match, never uses FX, and is labelled an estimate. _Reason:_
  suppliers commonly quote in CNY/USD; no live FX.
- **D-21 — Guest merge.** Guest orders whose email matches a **verified**
  customer email count in that customer's lifetime value, shown as a separate
  figure. Unverified matches are never merged. _Reason:_ accurate 360 without
  account-takeover risk.
- **D-22 — Reporting time zone.** `Asia/Manila`. Columns stored as `timestamp`
  without time zone (`user.*`, `wishlists.created_at`) are interpreted as UTC
  and converted explicitly. _Reason:_ PH-first business; one day boundary.
- **D-23 — Lean procurement v1.** No supplier payment tracking, price tiers or
  inventory valuation. Only good units are received into stock; damage is
  noted on the receipt. _Reason:_ owner time is the constraint at ~500
  orders/month.
- **D-24 — Fulfillment transitions.** Ship in CRM-G2, only after O-1 is closed
  (approval of §7). Cancelling paid orders stays disabled until refund rules exist
  (`COMMERCE_RULES.md` §15). Order status never changes automatically from
  shipment data. _Reason:_ `COMMERCE_RULES.md` §8 requires an approved state
  machine.
- **D-25 — Cart `timestamptz`.** S1-5 is included. _Reason:_
  `docs/DATABASE.md` §9 requires UTC.
- **D-26 — Privacy request deadline** _(provisional, O-4)_. Internal 30-day
  deadline (configurable). _Reason:_ compliance review; lawyer to confirm.
- **D-27 — Receipt movements.** Purchase-order receipts write inventory
  movements with reason `restock` and source reference
  `po:<poId>:receipt:<receiptId>`. _Reason:_ existing ledger vocabulary
  (`STORE_CATALOG.md` §7).
- **D-28 — Foundations first.** F1–F3 land right after S1-1 and before the
  remaining Stage 1 ports, so promotions, reviews and CMS are built on them
  instead of being retrofitted. _Reason:_ owner goal that nothing built now
  must change again later.
- **D-29 — Checkout request object.** `createOrderFromCart` receives a single
  `CheckoutRequest` object (introduced in S1-7); F4 and CRM-D add fields to it
  instead of changing the signature. _Reason:_ avoids three successive
  signature changes.

---

## 5. Owner decisions (open)

| ID   | Decision                                                                                                                                                                   | Needed before                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| O-1  | Approve the order/fulfillment state machine in §7                                                                                                                          | CRM-G2; CRM-J                                                                                    |
| O-2  | Approve promotions v1 rules, duplicate-review policy, typed CMS blocks (S1-6)                                                                                              | S1-7, S1-9, S1-10                                                                                |
| O-3  | Retention periods: unconfirmed leads, inactive leads, contact messages, inactive customers, audit events, consent IP data, attribution (nothing auto-purges until decided) | automatic purge jobs                                                                             |
| O-4  | Privacy policy rewrite, consent wording and `policy_version` (with a lawyer); engineering uses placeholders marked `NEEDS LEGAL REVIEW`                                    | production launch of CRM-C/CRM-D                                                                 |
| O-5  | Sharing customer addresses with suppliers (policy disclosure, supplier agreements)                                                                                         | production use of dropship forwarding                                                            |
| O-6  | Transactional/marketing email provider (`PROJECT_PLAN.md` §18)                                                                                                             | production double opt-in; CRM-H campaign export                                                  |
| O-7  | Designated privacy contact / DPO and monitored privacy mailbox                                                                                                             | production launch                                                                                |
| O-8  | Admin MFA before launch                                                                                                                                                    | Phase 12 hardening                                                                               |
| O-9  | Trusted proxy / client-IP source and the canonical public origin that `assertSameOrigin` compares against (Phase 13 topology); until decided, IP buckets are skipped       | IP-based rate limiting; production launch of public capture endpoints; any production deployment |
| O-10 | Whether erasure may proceed for valid orders stuck undelivered (e.g. after a fixed number of days), keeping the order as an accounting record                              | CRM-J                                                                                            |

An O-item is closed only by a reviewed docs change, merged by the owner, that
records the decision in §4 and removes the item from this table. Steps gated
on an O-item start only after that merge; informal statements do not close an
item.

Production launch of the public capture forms (CRM-C) and attribution (CRM-D)
also requires either CRM-J or a documented manual data-subject-request
procedure, so that access and erasure requests can be honoured from day one.
Until O-9 is closed, a single client could exhaust the per-endpoint global
bucket and block the public forms for everyone; this is accepted for local
and pre-launch use only.

Questions for a lawyer are listed in §10.3.

---

## 6. Conventions

### 6.1 Modules and boundaries

- `src/crm/{audit,activity,customers,notes,tags,leads,consent,attribution,segments,dashboard,privacy}`
- `src/procurement/{suppliers,purchase-orders,dropship}`
- `src/checkout/{admin,fulfillment}` for admin order reads, shipments and
  fulfillment transitions (customers read their own shipments through
  checkout)
- shared: `src/lib/{ids,list-query,hmac,csv}.ts`, `src/lib/rate-limit/`,
  `src/lib/http/`, `src/db/types.ts`, the valid-order predicate in
  `src/checkout/valid-order.ts`
- Dependency direction: `procurement` and `crm` may import checkout and
  catalog services; `src/catalog/public/**`, storefront pages and checkout
  never import `src/crm` or `src/procurement`. Exceptions are injected ports
  owned by checkout: `OrderAttributionWriter` (CRM-D) and
  `CheckoutConsentWriter` (CRM-C). A unit test enforces the boundary.
- Domain services take `actor: AuthorizationPrincipal` and re-assert
  `role === 'admin'`; handlers start with
  `const actor = await requireAdmin(await headers())`.

### 6.2 Notation used in §8–§9

`NN` NOT NULL · `=x` default · `→t R/N/C` FK on delete RESTRICT / SET NULL /
CASCADE · `ts` `created_at` + `updated_at` timestamptz helper · append-only
tables carry only `created_at` or `occurred_at` · enums are text with
`<table>_<col>_chk` · money is integer minor units plus currency.

### 6.3 ID prefixes

| Table                           | Prefix | Table                        | Prefix |
| ------------------------------- | ------ | ---------------------------- | ------ |
| admin_audit_events              | `aud`  | suppliers                    | `sup`  |
| crm_activity_events             | `act`  | supplier_variants            | `supv` |
| crm_notes                       | `note` | purchase_orders              | `po`   |
| crm_tags                        | `tag`  | purchase_order_lines         | `pol`  |
| leads                           | `lead` | purchase_order_receipts      | `porc` |
| lead_messages                   | `lmsg` | purchase_order_receipt_lines | `porl` |
| marketing_consents              | `mcon` | order_shipments              | `shp`  |
| marketing_consent_confirmations | `mcc`  | order_shipment_items         | `shpi` |
| tracking_campaigns              | `tcmp` | dropship_forwards            | `dsf`  |
| order_attributions              | `oatt` | dropship_forward_lines       | `dsfl` |
| privacy_requests                | `prq`  | crm_segments                 | `seg`  |

`crm_customer_tags` and `rate_limit_buckets` use composite primary keys.

### 6.4 PII rules

- PII lives only in `user`, `session.ip_address`/`session.user_agent`,
  `verification`, `customer_addresses`, `orders` (including the F4 snapshot),
  `order_shipments.tracking_number`/`tracking_url`, reviews (S1-9: title,
  body, images), `leads`, `lead_messages`, `crm_notes`,
  `dropship_forwards.issue_notes`, the `email_normalized` columns of the
  consent tables, and supplier contact fields.
- Audit and activity `metadata` may contain only ids, enum values, counts,
  money with currency and field names — never names, emails, phones,
  addresses, message bodies or search terms. Typed per-action metadata
  builders plus a unit test scanning for email/phone patterns enforce this.
- `NOMI_HASH_SECRET` (introduced in F3; server-only, ≥ 32 chars, stable;
  rotation breaks consent lookups and rate-limit keys) feeds
  `hmacHex(namespace, value)` for `email_hash`, `ip_hash` and rate-limit keys.
  Only the variable name with a placeholder is added to `.env.example`.
- Logs never contain query strings, emails, or message bodies.
- Emails never appear in admin URLs; guest buyers are addressed by an anchor
  order id.

### 6.5 Admin list contract (`src/lib/list-query.ts`, F1)

- **Offset lists** (admin tables): `page` ≥ 1 (=1), `pageSize` 1–100 (=25),
  `sort` = `field` | `-field` from a per-list allowlist (default `-created_at`,
  `id` always appended as tiebreaker), `q` trimmed 0–100 chars, typed filters
  (`status=a,b`, ids, ISO `from`/`to`). `q` →
  `col ILIKE '%' || escapeLike(q) || '%' ESCAPE '\'` over an allowlisted column
  set. Response `{items, page, pageSize, total, totalPages}`. One parser serves
  page `searchParams` and GET APIs.
- **Date filters** use the D-22 reporting day: a date-only `from` is 00:00
  Asia/Manila; a date-only `to` includes that whole Manila day and is returned
  as an exclusive bound (00:00 Manila of the next day); datetimes with `Z` or
  an offset are taken as given. Queries use `col >= from AND col < to`
  (`dateRangeCondition`); a resolved range must satisfy `from < to`.
- **Keyset lists** (timelines, audit): `cursor` = base64url `{t, id}`, `limit`
  1–100 (=50), order `(occurred_at DESC, id DESC)`, response
  `{items, nextCursor}`. Keyset timestamp columns use millisecond precision
  (`timestamp({ withTimezone: true, precision: 3 })`) so a `Date` cursor
  round-trips exactly and no row at a page boundary is skipped.

### 6.6 Transactions and idempotency

- Mutations write their audit row in the same transaction.
- "Viewed" audits are written before data is returned; if the audit insert
  fails, the request fails (fail closed).
- Idempotent operations use a unique key plus request fingerprint; same key
  with a different fingerprint → `IDEMPOTENCY_CONFLICT`. Concurrent duplicates
  catch the unique violation, re-read, and replay (checkout pattern).
- Optimistic status changes carry `expectedStatus`; mismatch →
  `INVALID_TRANSITION`.
- Optional side writes inside a commerce transaction (e.g. attribution) are
  validated before the transaction and executed in a savepoint whose failure
  is caught, so they can never abort the order.

---

## 7. Order and fulfillment state machine — PROPOSAL (requires owner approval, O-1)

Existing transitions from `docs/CHECKOUT.md` §7 are unchanged:

| Event                  | order_status | payment_status | fulfillment_status |
| ---------------------- | ------------ | -------------- | ------------------ |
| created                | pending      | pending        | unfulfilled        |
| payment succeeded      | confirmed    | paid           | unfulfilled        |
| payment failed         | cancelled    | failed         | cancelled          |
| expired before payment | cancelled    | failed         | cancelled          |

Proposed admin transitions (CRM-G2), allowed only when `order_status =
'confirmed'` and `payment_status = 'paid'`:

| From fulfillment | To         | Requirements                                                                   | Side effects                                             |
| ---------------- | ---------- | ------------------------------------------------------------------------------ | -------------------------------------------------------- |
| unfulfilled      | processing | none                                                                           | activity `order.fulfillment_processing`                  |
| processing       | shipped    | every order item is covered by `order_shipment_items` (owned or dropship)      | activity `order.shipped`                                 |
| shipped          | delivered  | every shipment of the order has `delivered_at` (set by the admin per shipment) | `order_status` → `completed`; activity `order.delivered` |

Rules:

- Every transition and every shipment write locks the order row; transitions
  require `expectedStatus`; audit and activity events are written in the same
  transaction.
- Order and fulfillment status never change automatically from shipment or
  forward data; the admin performs each transition.
- No admin transition into `cancelled` for paid orders until refund rules are
  approved (`COMMERCE_RULES.md` §15).
- No backward transitions in v1; corrections are recorded in a note.
- `completed` does not close return or refund eligibility; the refund policy
  remains open (`PROJECT_PLAN.md` §18).
- Payment and order states set by checkout/webhooks are never changed by these
  admin transitions, except `completed` on delivery.

---

## 8. Foundations

### 8.1 F1 — Shared admin foundation (`chore/shared-admin-foundation`)

Agents: `nomi-commerce-backend` → `nomi-frontend` → `nomi-qa` →
`nomi-security-auditor` → `nomi-reviewer`.

- `src/lib/ids.ts` (`createId(prefix)`); `src/catalog/ids.ts` delegates to it.
- `src/db/types.ts` (`AppDb`, `AppTx`, `AppExecutor`).
- `src/lib/list-query.ts` (§6.5) including `escapeLike`; applied to the catalog
  admin searches in `src/catalog/repository.ts`.
- `src/lib/http/` — `assertSameOrigin`, a generic admin error responder that
  composes the authorization mapper with domain mappers.
- `src/checkout/valid-order.ts` — the D-11 predicate as a reusable SQL
  fragment and TS helper; amends `COMMERCE_RULES.md` §14.
- Admin layout: navigation from a config array (`src/app/admin/nav.ts`),
  active state, mobile navigation (Sheet from S1-1), admin `loading`/`error`
  boundaries.
- Page guards: every existing admin page calls `requireAdminPage` (D-05);
  `AUTH.md` protected-surface notes updated.
- shadcn primitives still missing after S1-1 (table, select, textarea, label,
  dialog). Select and label are styled native elements and dialog reuses
  `@radix-ui/react-dialog`, so F1 adds no dependency.
- D-14 retrofit: every existing state-changing route under `src/app/api/`
  (admin, cart, checkout, account; not webhooks or the Better Auth handler)
  calls `assertSameOrigin` first, and body-reading routes call
  `assertJsonContentType`.
- Tests: list-query parser and `escapeLike`, valid-order predicate, a static
  test that every `src/app/admin/**/page.tsx` calls `requireAdminPage`,
  customer denied on admin pages and APIs.

### 8.2 F2 — Test-support foundation (`chore/test-support-foundation`)

Agents: `nomi-qa` → `nomi-reviewer`.

- TEST factories under `tests/support/`: users (customer/admin, verified),
  addresses, carts, orders with items and payment states (PHP and USD).
- One shared TEST cleanup helper with a single foreign-key-ordered table list,
  adopted by every `*-local.test.ts` suite that resets tables; each later
  schema step appends its tables there. Suites whose cleanup is deliberately
  scoped keep it, because a full reset would destroy the state they test:
  `auth-first-admin-bootstrap-local` (admin users only),
  `catalog-search-local` and `list-query-local` (own slug prefix),
  `customer-service-local` (own customer ids, fixtures created once), and
  `inventory-ledger-backfill-local` (temporary table only). A new local suite
  uses the shared reset unless it documents a scoped exception in
  `docs/TESTING.md`.
- The coordinator updates the stale suite lists in `docs/TESTING.md` and
  `docs/WORKFLOWS.md` in the same PR (docs lane).

### 8.3 F3 — Rate-limiting foundation (`feature/rate-limit-foundation`)

Agents: `nomi-db-engineer` → `nomi-commerce-backend` → `nomi-qa` →
`nomi-security-auditor` → `nomi-reviewer`. Amends `SECURITY.md` §11.

`rate_limit_buckets`: `scope` text NN `_scope_format_chk` `~ '^[a-z_]+$'`
(scopes are a TS union: `coupon_session`, `coupon_ip`, `review_customer`,
`newsletter_ip`, `newsletter_email`, `contact_ip`, `contact_email`,
`confirm_ip`, `attribution_ip`, `public_global`, …) · `key_hash` text NN ·
`window_start` timestamptz NN · `hits` int NN =1 `_hits_chk` ≥ 1 ·
`expires_at` timestamptz NN · PK `(scope, key_hash, window_start)` ·
`_expires_idx (expires_at)`.

- Hashing: `src/lib/hmac.ts` exports `hmacHex(namespace, value)`. Server-only
  env parsing validates `NOMI_HASH_SECRET`; if it is missing or shorter than 32
  characters the helper throws and callers fail closed (the request is
  refused) — never a default value, never a skipped limiter. `.env.example`
  gets the variable name with a placeholder only, and the parser rejects that
  placeholder value (as `BETTER_AUTH_SECRET` does in
  `tests/unit/auth-foundation.test.ts`). Unit tests use a fixed, clearly fake
  value set in the test setup; `playwright.config.ts` `webServer.env` gets a
  CI stub and a local fallback following the existing `BETTER_AUTH_SECRET` /
  `MOCK_PAYMENT_WEBHOOK_SECRET` pattern; the README gets a `.env.local` setup
  note so DEV works.
- Increment (valid candidate row per `02-database-safety.md`; over limit →
  `RATE_LIMITED`):

  ```sql
  INSERT INTO rate_limit_buckets (scope, key_hash, window_start, hits, expires_at)
  VALUES ($scope, $key, date_bin($window, now(), 'epoch'), 1, $expires)
  ON CONFLICT (scope, key_hash, window_start)
  DO UPDATE SET hits = rate_limit_buckets.hits + 1
  RETURNING hits;
  ```

- Keys are `hmacHex` values (§6.4); raw IPs and emails are never stored.
- When the client IP is unknown (until O-9), IP buckets are skipped; session,
  email, customer and global buckets still apply.
- About 1% of calls delete up to 500 expired rows.
- Defaults (configurable per scope): IP 5 / 10 min, email 3 / h, coupon
  attempts 10 / 10 min per session, review creation 5 / h per customer,
  global 300 / h per endpoint.
- Tests: N parallel hits counted exactly, window rollover, skip-IP behaviour,
  bounded cleanup, keys contain no raw values, missing/short/placeholder
  secret fails closed.
- **As built (F3):**
  - Migration `0009` adds `rate_limit_buckets_key_hash_format_chk`
    (`^[0-9a-f]{64}$`), so the database rejects a raw value. Changing the
    HMAC algorithm needs a migration.
  - The PK is named `rate_limit_buckets_pkey`.
  - Keys are `hmacHex("rate_limit_<scope>", value)`. Email keys are trimmed
    and lowercased. IP keys must be valid addresses: IPv4-mapped IPv6 maps to
    IPv4, and other IPv6 addresses map to their /64.
  - A blank key throws. Only an explicit `null` IP key is skipped (O-9).
  - The secret is validated before any check runs. In production, committed
    test and stub values are rejected.
  - `enforceRateLimits` accepts `RateLimitDb` (`AppDb & { rollback?: never }`)
    and also has a runtime guard against transactions. `PgTransaction` extends
    `PgDatabase`, so a plain `AppDb` parameter would not stop a caller passing
    `tx`.
  - Checks run in order and stop at the first exceeded bucket.
  - Windows are fixed per scope. Only the limit can be overridden per call;
    with mixed windows, cleanup could reset a live counter.
  - The clock and randomness hooks are internal and used only by tests.
  - `coupon_ip` uses the coupon budget (10 / 10 min).
  - The policy table and the consumer requirements are in `SECURITY.md`
    §11.1. Every consumer step (S1-7, S1-9, CRM-C, CRM-D) must meet those
    requirements.

### 8.4 F4 — Order recipient and shipping snapshot (`feature/order-recipient-snapshot`)

Agents: coordinator (amends `CHECKOUT.md` §1, §3, §4 in the same PR) →
`nomi-db-engineer` → `nomi-commerce-backend` → `nomi-frontend` → `nomi-qa` →
`nomi-security-auditor` → `nomi-reviewer`.

- `orders` gains nullable snapshot columns: `recipient_name` (≤ 120),
  `recipient_phone` (≤ 32), `ship_line1` (≤ 200), `ship_line2` (≤ 200),
  `ship_city` (≤ 100), `ship_region` (≤ 100), `ship_postal_code` (≤ 20),
  `ship_country` (`^[A-Z]{2}$`), `pii_erased_at` timestamptz. Nullable at the
  database level (legacy rows, erasure); required by validation for new
  orders.
- `CheckoutRequest` (D-29) gains either a full recipient + shipping payload or
  a saved `addressId`. Saved addresses must be `type = 'shipping'` and owned by
  the customer; mapping `name → recipient_name`, `street → ship_line1`,
  `city`, `postal_code`, `country` (uppercased; must be ISO2 in the allowlist,
  otherwise 400); phone, line 2 and region are taken from the request. The
  address API is tightened in the same step to validate `country` as ISO2.
- Shipping countries are validated against an allowlist (`PH`, `US`).
- The idempotency fingerprint uses the resolved snapshot values, never
  `addressId`. The retry branch (cart already cleared) compares the normalized
  snapshot directly with the stored columns, so a retry with a different
  address is an `IDEMPOTENCY_CONFLICT`, never a silent replay.
- Shipping and tax stay zero.
- Checkout notice: data used to fulfil and deliver the order; phone for
  delivery only. The optional marketing opt-in arrives in CRM-C.
- Tests: validation boundaries, saved-address ownership and type, country
  normalization, fingerprint conflict on a changed address including the
  cleared-cart retry path, e2e checkout with address, customer order view
  shows the snapshot.

### 8.5 F5 — Admin orders (`feature/admin-orders`)

Agents: `nomi-commerce-backend` → `nomi-frontend` → `nomi-qa` →
`nomi-security-auditor` → `nomi-reviewer`. Amends `CHECKOUT.md` §5.

- Read model in `src/checkout/admin/`: list with filters (order, payment and
  fulfillment status; currency; date range; email search) using §6.5; detail
  with items snapshot, payment events, reservations, recipient/shipping
  snapshot.
- Pages `/admin/orders`, `/admin/orders/[id]`; API `GET /api/admin/orders`,
  `GET /api/admin/orders/[id]`.
- The only mutation: `POST /api/admin/orders/expire-overdue` calls the existing
  `CheckoutService.expireReservations()` (today it runs only at checkout
  start), so admin lists do not show stale pending orders. Pending orders older
  than the reservation lifetime are labelled stale until swept.
- CRM-A later adds `order.viewed` auditing.

---

## 9. CRM and procurement steps

Default agent chain per step: `nomi-db-engineer` → `nomi-commerce-backend` →
`nomi-frontend` → `nomi-qa` → `nomi-security-auditor` → `nomi-reviewer`.
`nomi-compliance-advisor` additionally reviews CRM-C, CRM-D, CRM-H, CRM-J.

### 9.1 CRM-A — Audit and activity

**`admin_audit_events`** (append-only): `id` · `occurred_at` NN =now() ·
`actor_user_id` NN →user R · `action` NN `_action_format_chk`
`~ '^[a-z_]+\.[a-z_]+$'` · `subject_type` NN `_subject_type_format_chk`
`~ '^[a-z_]+$'` (TS unions are authoritative) · `subject_id` text NULL (no FK;
survives anonymisation) · `metadata` jsonb NN ='{}' `_metadata_object_chk` ·
`ip_hash` NULL. Indexes `_subject_idx (subject_type, subject_id, occurred_at
DESC)`, `_actor_idx (actor_user_id, occurred_at DESC)`, `_action_idx (action,
occurred_at DESC)`.

**`crm_activity_events`** (append-only): `id` · `occurred_at` NN =now() ·
`customer_user_id` →user R NULL · `order_id` →orders R NULL · `event_type` NN
(format check as for actions) · `actor_type` NN IN (`admin`, `customer`,
`system`, `public`) · `actor_user_id` →user R NULL · `_actor_chk`
`(actor_type IN ('admin','customer')) = (actor_user_id IS NOT NULL)` ·
`metadata` jsonb NN · `dedupe_key` NULL `_dedupe_uidx` UNIQUE WHERE NOT NULL ·
`_subject_chk` `num_nonnulls(customer_user_id, order_id) >= 1`. Partial
indexes on `(customer_user_id, occurred_at DESC, id DESC)` and `(order_id, …)`.

Catalog prerequisite in this step: `CatalogService.adjustVariantInventory(
variantId, input, sourceReference?, executor?) → {movementId}` (executor last
and optional, following `finalizeCheckoutInventory`); `recordInventoryMovement`
returns the movement id. Existing callers keep their behaviour. The admin
inventory route then writes the movement and the `variant.inventory_adjusted`
audit row in one transaction.

Services: `AuditService.record(executor, actor, {action, subjectType,
subjectId?, metadata})`, `AuditService.list(actor, keysetQuery & filters)`,
`ActivityService.record(executor, input)`, `ActivityService.getTimeline(actor,
{customerUserId} | {orderId}, cursor)` (leads added in CRM-C). The timeline
merges stored events with events derived at read time from
`orders.created_at` and `payment_events`, so checkout is untouched. Metadata
≤ 4 KB.

Routes: `/admin/audit`; `GET /api/admin/crm/audit`. F5 order detail emits
`order.viewed`; the overdue sweep emits `order.overdue_expired {count}`.

Amends `SECURITY.md` §12.

Tests: PII scanner, format checks, timeline merge ordering and cursor
stability with equal timestamps, insert-only repositories, RESTRICT on user
delete, inventory adjustment and audit atomic (injected failure rolls back
both), customer receives `/forbidden`.

### 9.2 CRM-B — Customer 360

Tables:

- **`crm_notes`**: `id` · `customer_user_id` →user R NULL · `order_id` →orders
  R NULL · `author_user_id` NN →user R · `body` NN 1–5000 · `pinned` NN =false
  · `deleted_at` · `redacted_at` · ts · `_one_subject_chk`
  `num_nonnulls(…) = 1` · partial indexes per subject on `(…, created_at DESC)
WHERE deleted_at IS NULL`.
- **`crm_tags`**: `id` · `name` NN 1–40 · `slug` NN `_slug_uidx` · `color` NN
  ='slate' (8-colour palette check) · ts.
- **`crm_customer_tags`**: `customer_user_id` →user R · `tag_id` →crm_tags C
  (an assignment is not history; tag deletion is audited with a count) ·
  `created_by_user_id` NN →user R · `created_at` · PK `(customer_user_id,
tag_id)` · `_tag_idx (tag_id)`.
- Index `orders_email_created_idx (email, created_at DESC)` (`orders.email` is
  already normalized on write) for guest matching, lead linking and privacy
  lookups; queries compare `orders.email = lower(user.email)`.

Lifetime value per currency `{currency, orderCount, totalMinor, avgMinor,
firstOrderAt, lastOrderAt}` over valid orders (D-11) where `customer_id =
user.id`, plus guest orders with `customer_id IS NULL AND orders.email =
lower(user.email) AND user.email_verified` (shown separately, D-21).

Services: `listCustomers(actor, ListQuery<'created_at'|'name'|'last_order_at'|
'order_count', {hasOrders?, tagId?}>)` (role `customer` only),
`getCustomer360(actor, userId)` (profile, addresses, LTV, last 20 orders,
cart, wishlist, reviews, tags, notes, consent once CRM-C exists, source once
CRM-D exists, first timeline page), `listGuestBuyers(actor, q)`,
`getGuestBuyer360(actor, anchorOrderId)`, notes add/update/softDelete, tags
create/update/delete/assign (idempotent)/unassign.

Routes: `/admin/customers`, `/admin/customers/[userId]` (tabbed like the
product admin layout), `/admin/customers/guests`,
`/admin/customers/guests/[orderId]`, `/admin/customers/tags`. API under
`/api/admin/crm`: `customers`, `customers/[userId]`,
`customers/[userId]/timeline`, `guest-buyers`, `guest-buyers/[orderId]`,
`notes`, `notes/[id]`, `tags`, `tags/[id]`, `customers/[userId]/tags/[tagId]`.

Audit: `customer.viewed {sections}`, `guest_buyer.viewed`,
`customer.list_viewed {page, resultCount, qPresent}`, `note.*`,
`tag.deleted {assignmentCount}`. Activity: `note.*`, `tag.added|removed`.

Edge cases: admins and invalid-role users excluded; unverified matches not
merged; guest orders from admin sessions appear as guest buyers; anonymised
customers are read-only.

Tests: LTV per currency excludes pending/failed/cancelled/refunded and never
sums currencies; verified-only merge; audit written and fail-closed; PHP and
USD shown separately; customer gets 403 on the API.

### 9.3 CRM-C — Leads, consent, public capture

- **`leads`**: `id` · `email_normalized` NN (`= lower(btrim(…))`, contains
  `@`) · `name` ≤ 120 · `source` NN IN (`newsletter`, `contact_form`,
  `custom_video_enquiry`, `abandoned_checkout`, `checkout_opt_in`, `manual`) ·
  `status` NN ='new' IN (`new`, `contacted`, `qualified`, `converted`, `lost`)
  · `lost_reason` (only when lost) · `country` ISO2 · `customer_user_id` →user
  R · `source_order_id`, `converted_order_id` →orders R · `converted_at`
  (`_converted_chk`: converted ⇔ `converted_at` set, and a converted lead is
  linked) · `assigned_admin_user_id` →user R · first-touch attribution columns
  `utm_source`, `utm_medium`, `utm_campaign`, `referrer_host`, `landing_path`,
  `click_platform` (populated once CRM-D exists) · `last_activity_at` NN
  =now() · `anonymised_at` · ts. Indexes: `leads_open_email_source_uidx`
  UNIQUE `(email_normalized, source) WHERE status IN
('new','contacted','qualified')`, `leads_source_order_uidx` UNIQUE WHERE NOT
  NULL, `(status, last_activity_at DESC)`, `(email_normalized)`, partial
  `(customer_user_id)`.
- **`lead_messages`** (insert-only except privacy redaction): `id` ·
  `lead_id` NN →leads R · `channel` NN IN (`contact_form`,
  `custom_video_enquiry`) · `topic` IN (`order`, `product`, `custom_video`,
  `wholesale`, `other`) · `subject` ≤ 200 · `body` NN 1–5000 ·
  `order_reference` ≤ 40 (unverified) · `redacted_at` · `created_at`.
- **`marketing_consents`** (append-only; only erasure may null
  `email_normalized`): `id` · `email_hash` NN · `email_normalized` ·
  `customer_user_id` →user R · `lead_id` →leads R · `channel` NN IN (`email`)
  · `purpose` NN IN (`marketing`) · `status` NN IN (`pending`, `granted`,
  `withdrawn`) · `method` NN IN (`newsletter_form`, `contact_form_opt_in`,
  `checkout_opt_in`, `account_opt_in`, `double_opt_in_confirmation`,
  `unsubscribe_link`, `admin_recorded_withdrawal`, `privacy_erasure`) ·
  `policy_version` NN · `consent_text_key` NN · `ip_hash` ·
  `recorded_by_user_id` →user R · `occurred_at` NN. Checks: `granted` only via
  `double_opt_in_confirmation`; admin method requires `recorded_by_user_id`
  and `withdrawn`. Index `(email_hash, channel, purpose, occurred_at DESC, id
DESC)` — the latest row is the current state; only `granted` counts.
- **`marketing_consent_confirmations`**: `id` · `email_hash` NN ·
  `email_normalized` · `lead_id` →leads R · `token_digest` NN `_token_uidx`
  (SHA-256 of a 32-byte token; raw token only in the email) ·
  `policy_version` NN · `expires_at` NN (48 h) · `consumed_at` · `created_at`.
- Adds `lead_id` →leads R to `crm_activity_events` and `crm_notes` (subject
  checks updated); `ActivityService.getTimeline` accepts `{leadId}`.

Public endpoints (no auth; JSON; same-origin; honeypot field `website`
returns the same 202 and stores nothing; rate limited via F3):

- `POST /api/crm/newsletter {email, country?, policyVersion, website}` →
  202 `{status: 'check_email'}` for every accepted submission, whether or not
  the email is already known (no enumeration). The server records its
  own current policy version and consent-text key; a client `policyVersion`
  that differs is rejected with `INVALID_INPUT` (stale form). One transaction:
  upsert open lead, insert `pending` consent and confirmation unless already
  granted. After commit, send the double opt-in email through `EmailProvider`;
  failure is logged without PII.
- `/newsletter/confirm?token=` renders a confirm button only (mail scanners
  prefetch); `POST /api/crm/newsletter/confirm {token}` consumes atomically
  (`… WHERE consumed_at IS NULL AND expires_at > now() RETURNING`) then
  inserts `granted`; 200 or generic `GONE`.
- `POST /api/crm/newsletter/unsubscribe` — accepts JSON and RFC 8058 one-click
  form POSTs (D-14 exemption); stateless HMAC token over `(email_hash,
purpose)`; appends `withdrawn`.
- `POST /api/crm/contact {name, email, topic, subject?, message,
orderReference?, marketingOptIn?, website}` → 202; upserts an open lead
  (`custom_video_enquiry` for that topic) and inserts a message; opt-in starts
  double opt-in; optional owner notification contains only an admin link.
- Checkout opt-in: an unticked box at checkout. Checkout passes the choice to
  the injected `CheckoutConsentWriter` only after the order transaction
  commits and only when the order was newly created (never on an idempotent
  replay); it creates a `checkout_opt_in` lead (if none is open) and starts
  double opt-in. A failure never affects the order. Amends `CHECKOUT.md` §1.
- `/contact` gets a client form; the footer gets a newsletter form. All forms
  show a just-in-time notice (§10.1).

Linking: on capture, link to a verified `customer` with the same email.
`reconcileConversions` (idempotent admin POST) converts open leads with a
later valid order from the same email; lead detail shows suggested matches.
Abandoned checkouts are a read-only query (cancelled/failed orders without a
valid order from the same email within 14 days); an admin may create a lead
from one (idempotent via `source_order_id`). No automatic emailing.

Transitions (with `expectedStatus`): new → contacted | qualified | lost;
contacted → qualified | lost; qualified → lost; open → converted (requires a
link); lost → contacted (rejected if another open lead for the same email and
source exists); converted is terminal.

Routes: `/admin/leads`, `/admin/leads/[id]`,
`/admin/leads/abandoned-checkouts`. API under `/api/admin/crm`: `leads`,
`leads/[id]`, `leads/[id]/status`, `leads/[id]/assignee`, `leads/[id]/link`,
`leads/reconcile`, `abandoned-checkouts`, `abandoned-checkouts/[orderId]/lead`,
`consents/withdrawals`.

Agents: chain plus `nomi-lifecycle-email` (double opt-in template via
`src/email`) after backend.

Tests: validators, honeypot stores nothing, tampered HMAC rejected, one-click
unsubscribe form POST, transition matrix, concurrent dedupe, single-use token
under concurrency, consent latest-state, idempotent reconcile, checkout
succeeds when the consent writer fails, e2e signup → Mailpit confirm → admin
sees `granted`, contact creates a lead, fourth rapid submission for the same
email → 429 (email bucket; IP buckets are skipped until O-9), stale
`policyVersion` rejected.

### 9.4 CRM-D — Attribution and consent banner

Consent banner (root layout, client component rendered when no current
choice): categories `necessary` (always), `analytics` (attribution),
`marketing` (reserved, off). Accept all, Reject non-essential (equal
prominence), Customise. Cookie `nomi_consent` (first-party, SameSite=Lax,
Secure in production, 180 days, readable by the banner) `{v, a, m, t}`.
`CONSENT_POLICY_VERSION` constant; a version mismatch re-prompts and stops
non-essential capture. Footer "Cookie settings" link; withdrawing deletes
`nomi_attr`. Server helper `readConsent()` treats missing/invalid/outdated as
all-off.

Capture (only with analytics consent): a client beacon fires when `utm_*` or a
click ID is present or the referrer is external, and on consent acceptance
with the current landing data. It POSTs to `/api/attribution/touch`
(rate-limited, same-origin). The server normalises (lowercase, trim, allowed
characters, caps: 64 chars per utm field, 100 for campaign, host only for the
referrer, path without query ≤ 200), derives `click_platform` (`google`,
`meta`, `tiktok`, `microsoft`) without storing raw click IDs, and sets
`nomi_attr` (HttpOnly, SameSite=Lax, Secure in production, 90 days, base64url
JSON `{v:1, ft, lt}`, ≤ 1 KB). First touch is written once; last touch is
replaced only by a non-direct touch. No ids or PII in the cookie.

- **`tracking_campaigns`**: `id` · `name` NN · `utm_campaign` NN
  `_utm_campaign_uidx` (lowercase) · `channel` NN IN (`email`, `social`,
  `paid_social`, `paid_search`, `influencer`, `affiliate`, `offline`,
  `other`) · `promotion_id` →promotions N · `starts_at`, `ends_at`
  (`_window_chk`) · `notes` · `archived_at` · `created_by_user_id` NN →user R
  · ts. (Named to avoid confusion with deferred email campaigns.)
- **`order_attributions`**: `id` · `order_id` NN →orders R `_order_uidx` ·
  `first_` and `last_` × (`touch_at`, `utm_source`, `utm_medium`,
  `utm_campaign`, `utm_content`, `utm_term`, `referrer_host`, `landing_path`,
  `click_platform`) · `channel` NN IN (`direct`, `organic_search`,
  `paid_search`, `organic_social`, `paid_social`, `email`, `referral`,
  `affiliate`, `other`) · `consent_policy_version` NN · `created_at`. Indexes
  `(channel, created_at)`, partial `(last_utm_campaign)`, `(first_utm_source,
created_at)`. Campaign and promotion are derived at report time (campaign by
  `lower(last_utm_campaign)` join, promotion via `promotion_redemptions`), so
  campaigns created after an order still match it.

Write path: the checkout route reads and validates the cookie and consent
before the transaction and passes `attribution?` in `CheckoutRequest`; the
injected `OrderAttributionWriter` inserts inside the order transaction, in a
savepoint, only when the order is newly created, `ON CONFLICT (order_id) DO
NOTHING`; savepoint errors are caught (§6.6). Missing/invalid cookie or no
consent → no row (reported as direct/unknown). The last touch counts only if
≤ 30 days old. Lead capture copies the first touch into the lead columns.
Amends `CHECKOUT.md` §3.

Classification (pure `classifyChannel`): `utm_medium` first (cpc/ppc/paid →
paid_search; paid_social; email; affiliate), then click platform, then the
referrer host table (search engines → organic_search, social networks →
organic_social), else referral; no signal → direct.

Services: `parseCookie`, `classifyChannel`, campaign CRUD/archive,
`revenueBy(actor, {from, to, groupBy: channel|first_source|campaign|
promotion})` (rows per currency, valid orders, revenue per D-11, unattributed
labelled "direct / unknown"), `customerSource(executor, userId | email)`
(D-16).

Routes: `/admin/campaigns`, `/admin/campaigns/new`, `/admin/campaigns/[id]`.
API: `/api/admin/crm/campaigns`, `/campaigns/[id]`, `/campaigns/[id]/archive`,
`/api/admin/crm/attribution/report`.

Agents: `nomi-analytics-tracking` (attribution module) with
`nomi-db-engineer` (migration) → `nomi-commerce-backend` (checkout port) →
`nomi-frontend` (banner) → `nomi-qa` → `nomi-security-auditor` →
`nomi-compliance-advisor` → `nomi-reviewer`.

Tests: normalisation and hostile values, click IDs never stored, classifier
table, first/last-touch rules, cookie size trimming and tamper rejection,
`readConsent` cases, no cookie without consent, exactly one attribution row
per order and none on idempotent replay, checkout succeeds when the
attribution insert fails (savepoint), report per currency, e2e UTM landing →
accept → paid order appears under the campaign; reject → no cookie.

### 9.5 CRM-E — Suppliers

- `product_variants` gains `fulfillment_mode` text NN ='owned'
  `product_variants_fulfillment_mode_chk` IN (`owned`, `dropship`, `hybrid`).
  `fulfillment_hint` is untouched. The mode is excluded from public read
  models. Amends `STORE_CATALOG.md` §7 and §16.
- **`suppliers`**: `id` · `code` NN `_code_uidx` · `name` NN · `kind` NN IN
  (`wholesale`, `local_wholesale`, `manufacturer`, `dropship`,
  `print_on_demand`, `mixed`) · `status` NN ='active' IN (`active`, `paused`,
  `archived`) · `country` ISO2 · `contact_name`, `contact_email`,
  `contact_phone`, `contact_channel` IN (`email`, `whatsapp`, `wechat`,
  `telegram`, `platform_chat`, `phone`), `contact_handle`, `website` (https) ·
  `default_currency` NN IN (`PHP`, `USD`, `CNY`) · `default_lead_time_days`
  0–365 · `payment_terms` · `notes` · `archived_at` · ts. Index `(status,
name)`.
- **`supplier_variants`**: `id` · `supplier_id` NN →suppliers R ·
  `variant_id` NN →product_variants R · `supplier_sku` · `supplier_url` ·
  `cost_amount_minor` NN ≥ 0 · `cost_currency` NN IN (`PHP`, `USD`, `CNY`) ·
  `landed_cost_amount_minor` ≥ 0, `landed_cost_currency` IN (`PHP`, `USD`)
  (both or neither) · `moq` NN =1 ≥ 1 · `lead_time_days` · `is_preferred` NN
  =false · `status` NN ='active' IN (`active`, `discontinued`) ·
  `cost_updated_at` NN · ts. Indexes `_supplier_variant_uidx`,
  `_one_preferred_uidx (variant_id) WHERE is_preferred AND status = 'active'`,
  `_variant_idx`.

Margin per variant and selling currency: `price − cost`, where cost is the
landed estimate if its currency matches, else the supplier cost if its
currency matches; `margin_bps = margin × 10000 / price`; otherwise
`currency_mismatch` or `no_cost` (D-20).

Supplier allocation (D-19): on a dropship/hybrid variant's sourcing screen the
admin records units allocated by a supplier; this calls
`adjustVariantInventory(variantId, {deltaOnHand: +n, deltaReserved: 0,
reason: 'restock'}, 'supplier:<supplierId>:allocation', tx)` together with an
audit row.

Services: supplier list/get/create/update/archive (CRM-F and CRM-G add
"no open purchase orders / forwards" checks to archiving), supplier-variant
upsert/update/discontinue, `setPreferred` (transactional, guarded by the
partial unique index), `recordAllocation`, `getVariantSourcing`,
`searchVariants`; the catalog variant validator accepts `fulfillmentMode`.

Routes: `/admin/suppliers`, `/admin/suppliers/new`, `/admin/suppliers/[id]`,
`/admin/products/[id]/variants/[variantId]/sourcing`. API under
`/api/admin/procurement`: `suppliers`, `suppliers/[id]`,
`suppliers/[id]/archive`, `supplier-variants`, `supplier-variants/[id]`,
`supplier-variants/[id]/preferred`, `variants/[id]/sourcing`,
`variants/[id]/allocations`, `variant-search`.

Audit: `supplier.*`, `supplier_variant.cost_changed {from, to, currency}`,
`supplier_variant.preferred_set`, `variant.fulfillment_mode_changed`,
`variant.supplier_allocation {units}`.

Tests: margin cases, concurrent `setPreferred`, allocation writes one movement
and one audit row atomically, import-boundary test, snapshot test that public
read-model keys contain no cost/supplier/fulfillment-mode fields, e2e margin
shown for matching currency and "currency mismatch" otherwise.

### 9.6 CRM-F — Purchase orders

- **`purchase_orders`**: `id` · `number` bigint generated always as identity
  `_number_uidx` (displayed `PO-00001`; gaps acceptable) · `supplier_id` NN
  →suppliers R · `status` NN ='draft' IN (`draft`, `ordered`,
  `partially_received`, `received`, `cancelled`) · `currency` NN IN (`PHP`,
  `USD`, `CNY`) · `subtotal_amount_minor`, `shipping_amount_minor`,
  `other_costs_amount_minor` NN =0 ≥ 0 · `total_amount_minor` NN
  `_total_sum_chk` · `closed_short` NN =false · `supplier_reference` ·
  `expected_on` date · `ordered_at`, `received_at`, `cancelled_at` ·
  `cancel_reason` · `notes` · `created_by_user_id` NN →user R · ts. Coherence
  checks between status and timestamps; `closed_short` implies `received`.
  Indexes `(status, created_at DESC)`, `(supplier_id, created_at DESC)`.
- **`purchase_order_lines`**: `id` · `purchase_order_id` NN R · `variant_id`
  NN R · `supplier_variant_id` R · `sku_snapshot` NN · `title_snapshot` NN ·
  `supplier_sku_snapshot` · `quantity_ordered` NN > 0 · `quantity_received` NN
  =0 (0..ordered) · `unit_cost_amount_minor` NN ≥ 0 ·
  `line_total_amount_minor` NN `_line_total_chk` · ts. Indexes
  `_po_variant_uidx`, `_variant_idx`.
- **`purchase_order_receipts`**: `id` · `purchase_order_id` NN R ·
  `idempotency_key` NN (8–100) · `request_fingerprint` NN ·
  `received_by_user_id` NN R · `note` · `received_at` NN · `_po_key_uidx
(purchase_order_id, idempotency_key)`.
- **`purchase_order_receipt_lines`**: `id` · `receipt_id` NN R ·
  `purchase_order_line_id` NN R · `quantity` NN > 0 ·
  `inventory_movement_id` NN →inventory_movements R `_movement_uidx` ·
  `_receipt_line_uidx`.

State machine: draft → ordered (≥ 1 line); draft | ordered → cancelled (no
receipts); ordered | partially_received → partially_received | received;
partially_received → received via close-short. Lines editable only in draft;
header costs editable until terminal.

Receiving (one transaction): lock PO `FOR UPDATE`; look up `(po, key)` —
same fingerprint replays, different → `IDEMPOTENCY_CONFLICT`; lock lines,
check quantity ≤ remaining; insert receipt; per line call
`adjustVariantInventory(variantId, {deltaOnHand: +qty, deltaReserved: 0,
reason: 'restock'}, 'po:<poId>:receipt:<receiptId>', tx)` (D-27), insert the
receipt line, increment received; recompute status. Concurrent same-key
requests replay. Amends `STORE_CATALOG.md` §7.

Services: list/get/createDraft/updateHeader, addLine (cost prefilled when
currencies match; MOQ shortfall warns), updateLine/removeLine,
submit/cancel/closeShort, `receive(actor, id, {idempotencyKey, lines,
note?}) → {receipt, replayed}`, `incomingForVariant`; supplier archive check
for open purchase orders.

Routes: `/admin/purchase-orders`, `/new`, `/[id]`. API under
`/api/admin/procurement/purchase-orders`: collection, `[id]`, `[id]/lines`,
`[id]/lines/[lineId]`, `[id]/submit|cancel|close|receipts`.

Audit: `purchase_order.*` including `received {receiptId, lineCount, units,
replayed}`.

Tests: transitions, totals, replay creates one movement, same key different
payload → 409, concurrent receipts on the last remaining units, injected
mid-transaction failure rolls back everything, ledger/balance/counters
consistent, e2e partial then full receipt raises on-hand.

### 9.7 CRM-G — Fulfillment and dropship

CRM-G ships shipments, dropship forwards and the queue without changing
`orders.fulfillment_status`; the admin sees a derived status. The §7
transitions (`transitionFulfillment`) ship in **CRM-G2** after O-1 is closed,
together with the `CHECKOUT.md` §7 / `COMMERCE_RULES.md` §8 amendments. If O-1
is closed before CRM-G starts, CRM-G2 folds into CRM-G.

Checkout module (`src/checkout/fulfillment/`, schema in the checkout schema
file):

- **`order_shipments`**: `id` · `order_id` NN →orders R · `source` NN IN
  (`owned`, `dropship`) · `dropship_forward_id` →dropship_forwards R ·
  `carrier` NN ≤ 60 · `tracking_number` ≤ 100 · `tracking_url` (https) ·
  `shipped_at` NN · `delivered_at` (set by the admin) · `created_by_user_id`
  NN →user R · ts · `_dropship_chk` (`source = 'dropship'`) ⇔ forward set.
  Index `(order_id)`.
- **`order_shipment_items`**: `id` · `shipment_id` NN →order_shipments R ·
  `order_item_id` NN →order_items R · `quantity` NN > 0 (whole line in v1) ·
  `_item_uidx (order_item_id)` (an item ships once in v1).
- Customers see carrier and tracking for their own orders through the existing
  order-access rules.

Procurement module (`src/procurement/dropship/`):

- **`dropship_forwards`**: `id` · `order_id` NN R · `supplier_id` NN R ·
  `status` NN ='pending' IN (`pending`, `sent`, `acknowledged`, `shipped`,
  `cancelled`) · `cost_currency` IN (`PHP`, `USD`, `CNY`) ·
  `cost_total_amount_minor` ≥ 0 · `supplier_order_reference` · `sent_at`,
  `acknowledged_at`, `shipped_at`, `cancelled_at` · `cancel_reason` ·
  `issue_type` IN (`out_of_stock`, `address_issue`, `defect`, `lost`,
  `returned`) · `issue_notes` · `created_by_user_id` NN R · ts · timestamp
  coherence checks. Indexes `(status, created_at)`, `(order_id)`.
- **`dropship_forward_lines`**: `id` · `forward_id` NN R · `order_item_id` NN
  →order_items R · `supplier_variant_id` R · `supplier_sku_snapshot` ·
  `quantity` NN > 0 (whole line in v1) · `unit_cost_amount_minor` · `active`
  NN =true · `created_at` · `_active_item_uidx (order_item_id) WHERE active`.

Queue: items on valid orders with fulfillment `unfulfilled`/`processing`,
whose variant mode is dropship or hybrid, without an active forward line;
grouped by order and preferred supplier; hybrid lines need an explicit admin
choice. No inventory movements (stock committed at payment, D-19). Viewing a
forward shows the F4 shipping snapshot and audits `order.pii_viewed
{purpose: 'dropship'}`.

Services: dropship `getQueue`, `createForward(actor, {orderId, supplierId,
orderItemIds})` (409 on duplicates or foreign items), `getForward`,
`markSent`, `markAcknowledged`, `markShipped(actor, id, {carrier,
trackingNumber, trackingUrl?})` (calls the checkout shipment service),
`cancel` (deactivates lines), `recordIssue`; checkout fulfillment
`addOwnedShipment(actor, orderId, {orderItemIds, carrier, …})`,
`markShipmentDelivered(actor, shipmentId)`; in CRM-G2
`transitionFulfillment(actor, orderId, {to, expectedStatus})`. Shipment writes
lock the order row. Supplier archive check for open forwards.

Routes: `/admin/fulfillment` (queue), `/admin/fulfillment/forwards/[id]`
(copyable/printable packing sheet), order detail fulfillment panel. API:
`/api/admin/procurement/dropship/{queue,forwards,forwards/[id],forwards/[id]/sent|acknowledged|shipped|cancel|issue}`
and
`/api/admin/orders/[id]/{shipments,shipments/[shipmentId]/delivered}`; CRM-G2
adds `/api/admin/orders/[id]/fulfillment`.

Audit: `dropship_forward.*`, `shipment.created`, `shipment.delivered`, and in
CRM-G2 `order.fulfillment_changed {from, to}`. Activity on order and
customer: `dropship.forwarded`, `shipment.created {carrier}`, and in CRM-G2
`order.shipped`, `order.delivered`.

CRM-G amends `STORE_CATALOG.md` §8; CRM-G2 amends `CHECKOUT.md` §7 and
`COMMERCE_RULES.md` §8.

Edge cases: an order cancelled after forwarding is flagged for manual
supplier action; variant mode changes after the sale are not snapshotted;
split quantities, replacement shipments and supplier email automation are
deferred.

Tests (CRM-G): concurrent `createForward` yields one forward; cancel
re-queues; unpaid/cancelled orders excluded; one shipment per order item;
order status never changes from shipment data; customer sees own tracking
only; e2e queue → forward → sent → shipped. Tests (CRM-G2): transition matrix
and `expectedStatus`; shipment coverage rule for `shipped`; all shipments
delivered for `delivered`, which sets `completed`; e2e through `delivered`.

### 9.8 CRM-H — Segments and CSV export

- **`crm_segments`**: `id` · `name` NN · `_name_uidx (lower(name)) WHERE
archived_at IS NULL` · `description` · `subject` NN IN (`customer`,
  `guest_buyer`, `lead`) · `filter` jsonb NN (object) · `filter_version` NN
  =1 · `last_count`, `last_counted_at` · `created_by_user_id` NN R ·
  `archived_at` · ts.

Filter DSL v1 (strict Zod in `src/crm/segments/dsl.ts`, re-validated on every
load): `{version: 1, match: 'all'|'any', conditions: [1..20]}` with fields
`country` (ISO2 ×1–10; latest valid order shipping country, else default
address; lead country), `ltv {currency, op, amountMinor}`, `order_count`,
`last_order` / `first_order` (`within_days` / `not_within_days`; the latter
requires ≥ 1 valid order), `purchased_product`, `tag` (has / not_has),
`marketing_consent` (granted / not_granted), `acquisition_channel`,
`lead_status`, `lead_source`, `created`. Example: `country in [PH]`, `ltv PHP
gt 300000`, `last_order not_within_days 90`.

Compiler: each condition → a Drizzle `sql` fragment with bound parameters only
over a per-subject statistics CTE (valid orders with per-currency `FILTER`).
Anonymised subjects are always excluded. No raw SQL from clients.

Export `POST …/export {purpose, reason}` streams `text/csv`; nothing is stored:

- `analysis` purpose: pseudonymous rows (id, country, counts, LTV per
  currency); available in this step.
- `campaign` purpose (email, name, country, forced `marketing_consent =
granted`, suppressed hashes excluded): **disabled until O-6**, because it is
  marketing sending through an unchosen tool.
- ≤ 10,000 rows (`EXPORT_TOO_LARGE`), RFC 4180 quoting, formula-injection
  escaping (cells starting, after optional whitespace, with `= + - @ \t \r`
  get a `'` prefix), money as decimal strings with a currency column, UTF-8
  BOM, mandatory reason.

Routes: `/admin/customers/segments`, `/new`, `/[id]`. API under
`/api/admin/crm/segments`: collection, `[id]`, `preview`, `[id]/members`,
`[id]/export`. Audit `segment.*` including `exported {segmentId, purpose,
rowCount, columns, filterHash, reason}`.

Tests: DSL rejections, compiler snapshots, CSV escaping table, each condition
against fixtures with PHP/USD separated, export excludes anonymised subjects,
campaign purpose rejected while O-6 is open, export audit contains no email,
e2e build the example segment and download an analysis export.

### 9.9 CRM-I — Dashboard

No new tables and no migration (at ~6k orders a year the existing indexes
suffice; an index is added only after a measured need).
`DashboardService.getSummary(actor, {range: 7|30|90})` returns aggregates only
(no audit). The page is `force-dynamic`; days are bucketed in `Asia/Manila`
(D-22).

Widgets: sales per currency (count, revenue per D-11, average order value,
daily series); estimated margin (line revenue minus current cost where
currencies match, minus order-level discounts, with a cost-coverage %; D-20);
order funnel (created → paid → cancelled/failed, stale pending flagged); lead
funnel and new leads older than 48 h; top channels/sources/campaigns per
currency; top products by units; low stock (owned/hybrid with available ≤ 5,
with incoming PO quantity); procurement (fulfillment queue size, forwards sent
more than 3 days ago without acknowledgement, POs past expected date).
Sessions are not tracked: no conversion rates by source.

Agents: `nomi-commerce-backend` → `nomi-frontend` → `nomi-qa` →
`nomi-reviewer`.

Tests: time-zone bucketing including `timestamp` columns; mixed
paid/cancelled/refunded/failed orders across PHP and USD give exact numbers;
e2e dashboard renders.

### 9.10 CRM-J — Privacy tools

Depends on CRM-G2 (O-1 closed), so orders can reach `delivered`.

- **`privacy_requests`**: `id` · `type` NN IN (`export`, `erasure`) · `status`
  NN ='received' IN (`received`, `verified`, `completed`, `rejected`) ·
  `subject_user_id` →user R · `subject_email_hash` NN · `received_via` NN IN
  (`email`, `contact_form`, `account`, `other`) · `jurisdiction` IN (`PH`,
  `US`, `other`) · `due_at` NN (D-26) · `verified_by_user_id`,
  `completed_by_user_id` R · `verified_at`, `completed_at` ·
  `rejection_reason` · `result` jsonb NN ='{}' (counts only) · ts. Indexes
  `(status, due_at)`, `(subject_email_hash)`.

Export (after verification): JSON generated on demand — profile, addresses,
orders with items, snapshots, shipments and attributions, cart, wishlist,
reviews, leads and messages, consent history, notes about the subject,
activity. Excludes the admin audit log, supplier internals, secrets, password
hashes, tokens. Audits `privacy.exported`.

Erasure (verified request, one idempotent transaction):

1. `PRECONDITION_FAILED` if any matched order has `payment_status =
'pending'`, or is a valid order (D-11) with `fulfillment_status <>
'delivered'`, or has an active dropship forward — unless O-10 allows it.
2. User: name `Deleted customer`, email `erased+<userId>@invalid.invalid`,
   `image` NULL, `email_verified` false; delete `session`, `account` and
   `verification` rows for the user/email.
3. Delete addresses, wishlists, carts, tag assignments, pending confirmations.
4. Orders kept for accounting: email → `erased+<orderId>@invalid.invalid`,
   recipient/shipping snapshot cleared except country, `pii_erased_at` set,
   guest capabilities deleted; items and amounts untouched; shipment
   `tracking_number` and `tracking_url` cleared, carriers kept; dropship
   `issue_notes` cleared (`supplier_order_reference` kept as an accounting
   reference).
5. Leads: `name` NULL, `email_normalized` → `erased+<leadId>@invalid.invalid`,
   `anonymised_at` set; messages redacted; notes redacted.
6. Consents: `email_normalized` nulled, hash kept, `withdrawn` row appended
   with method `privacy_erasure` (suppression).
7. Reviews unpublished and redacted (`redacted_at` set, title/body replaced by
   the placeholder defined in S1-9, images deleted through the media storage
   abstraction).
8. Activity and audit untouched (no PII); append `privacy.anonymised` and
   `privacy.erasure_completed {counts}`; mark the request completed with a
   conditional update. The result lists manual follow-ups (e.g. supplier
   copies of addresses).

Automatic retention purges are not built until O-3 is decided.

Routes: `/admin/privacy`, `/admin/privacy/[id]`. API under
`/api/admin/crm/privacy/requests`: collection, `[id]`,
`[id]/verify|reject|erase`, `[id]/export`.

Amends `AUTH.md` (Better Auth rows changed outside Better Auth) and
`SECURITY.md` §12.

Agents: `nomi-compliance-advisor` (requirements check) → default chain.

Tests: every listed PII column cleared (queried individually), order totals
and LTV preserved, erased user cannot log in, second run is a no-op, open
order blocks erasure, audit/activity contain no erased email, e2e customer 360
shows "Deleted customer".

---

## 10. Privacy and compliance requirements

Summary of the compliance review (not legal advice; items marked unverified
in that review must be confirmed by a lawyer).

### 10.1 Collection notices

Every collection point shows a short notice: controller and contact, purpose,
optional vs required fields, link to the versioned privacy policy, how to
withdraw.

- Newsletter: unticked box or explicit button text, then double opt-in.
- Contact form: message used only to reply; separate unticked marketing box;
  never auto-subscribe.
- Checkout: recipient/shipping data used to fulfil and deliver; recipients
  (payment processor, courier, suppliers for dropship once O-5 is decided);
  phone for delivery only; separate unticked marketing opt-in.
- Account signup: what is collected and why; verification emails are
  transactional; any marketing box separate from terms acceptance.

### 10.2 Obligations reflected in the design

- Consent freely given, specific, informed, evidenced; separate per purpose;
  no pre-ticked boxes; withdrawal as easy as granting (RA 10173 §3(b)).
- CAN-SPAM once sending begins: physical address, accurate headers, working
  unsubscribe honoured promptly (built as immediate, RFC 8058 one-click).
- Data subject rights: access/export, correction, erasure with retention of
  accounting records, objection (RA 10173 §16, §18).
- Access logging of PII views and exports; export safeguards (row cap,
  reason, formula-injection defence).
- Breach readiness: audit logs answer who accessed what, when and how much;
  an incident register is a later operational task.
- Children: do not target under-13s; keep the existing statement accurate.
- The privacy policy page (`src/app/legal/privacy/page.tsx`) is a generic
  template and must be rewritten before the CRM is used in production (O-4).

### 10.3 Questions for a lawyer

1. Which entity is the PH personal information controller and the US seller;
   cross-applicability of PH and US law.
2. Whether first-party attribution needs prior consent in PH (the design
   assumes yes, D-15).
3. Double opt-in advisability and soft opt-in for existing customers in PH.
4. PH response period for access and erasure requests.
5. Retention periods for PH (BIR) and US tax/accounting records; whether the
   shipping address may remain on anonymised orders.
6. Scope of the NPC 72-hour breach notification rule.
7. NPC registration and DPO requirements at this scale.
8. US state breach and privacy thresholds for the states shipped to.
9. Proportionality of consent-time IP hashing.
10. Cross-border transfer disclosures and processor contracts.
11. Acceptability of a hashed-email suppression list after erasure.
12. Whether internal customer notes are disclosable on an access request.

---

## 11. Deferred (recorded, not built in this program)

- Marketing campaigns, lifecycle automation, campaign CSV export and any
  marketing sending (needs O-6).
- Staff/support roles and per-permission admin access.
- Third-party analytics SDKs, ad pixels, server-side conversion APIs.
- Funnel event tracking tables (event taxonomy recorded by
  `nomi-analytics-tracking` for later).
- Supplier API automation, supplier payment tracking, price tiers, inventory
  valuation.
- Paid-order cancellation, refunds, returns, partial and replacement
  shipments.
- Automatic retention purges (needs O-3).
- Admin store settings (rebuilt later with route handlers and `requireAdmin`).
- Moving the guest-cart merge out of `GET /api/cart` (a state change on a
  GET, outside D-14) to login or a POST; candidate for S1-3.
