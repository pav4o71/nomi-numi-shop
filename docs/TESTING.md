# Nomi Numi Shop — Testing Foundation

## 1. Tooling

Vitest runs fast foundation and unit tests. The default environment is
`node`. Tests live under:

- `tests/unit/`

Component tests are `tests/unit/**/*.test.tsx`:

- They opt into jsdom per file with a first-line
  `// @vitest-environment jsdom` comment.
- Vitest globals are off, so they call `cleanup()` explicitly in `afterEach`.
- Browser-only APIs a library needs (for example `matchMedia` for Sonner) are
  stubbed inside the test file. There is no global setup file.
- They use `@testing-library/react` and `@testing-library/user-event`.

Playwright runs browser-level smoke tests against the application. E2E
tests live under:

- `tests/e2e/`

The current E2E scope uses Chromium only.

## 2. Commands

Install the project-local Chromium browser once:

    pnpm test:e2e:install

Run the available test commands:

    pnpm test           # Full suite (portable + local)
    pnpm test:ci        # Portable only (for GitHub Actions)
    pnpm test:local     # Local-only path-locked suites
    pnpm test:watch     # Watch mode
    pnpm test:e2e       # Playwright E2E tests
    pnpm test:all       # Full unit + E2E

### Portable vs Local Test Split

**Portable (`pnpm test:ci`)** — runs on GitHub-hosted runners:

- Uses `import.meta.url` for repo-relative paths
- No hardcoded workstation paths
- No local Docker/PostgreSQL dependencies
- Safe for CI without owned infrastructure
- `ui-primitives.test.tsx` (jsdom component tests) is portable: included in
  `pnpm test:ci`, DB-free
- `test-support-cleanup.test.ts` derives every table from `@/db/schema` and
  fails if `TEST_DB_TABLE_ORDER` misses a table or violates a foreign key
- `hmac.test.ts` and `rate-limit-foundation.test.ts` run without a database.
  They cover:
  - `NOMI_HASH_SECRET` validation: missing, whitespace, short, placeholder
    (including the tracked `.env.example` value), weak, and production test
    values;
  - namespace separation;
  - IP normalisation;
  - the frozen policy table;
  - the limiter's key, transaction and stop-at-first-exceeded rules.

  Unit tests set a fixed fake secret with `vi.stubEnv`.

- `client-api.test.ts`, `client-api-cart-hooks.test.tsx` (jsdom) and
  `client-api-static.test.ts` cover the browser fetch layer in `src/lib/api`:
  - request method, URL, headers and body, with every path id encoded;
  - normalisation of every server error body (route-local `{error}` and
    `{error, details}`, D-07 `{code, message, issues}`, auth `{code}`,
    empty or HTML), including a generic 409, 429 `Retry-After`, and a
    generic message for every 5xx;
  - malformed 2xx bodies (empty, non-JSON, array) rejected for cart calls;
  - a `successPath` open-redirect guard.
  - `useCartApi`:
    - sets the cache without a refetch;
    - failure and network errors revalidate;
    - with out-of-order responses, the later request wins;
    - `useCartData` exposes `isError`.
  - An import allowlist: `src/lib/api` may make only `./` runtime imports,
    and `src/cart/client.tsx` may import only react, zustand, swr and
    `@/lib/api`. No `..` segments are allowed, and `import type` may come
    from anywhere.
- `rate-limit-static.test.ts` fails if `src` outside `src/lib/rate-limit/`
  imports anything but the `@/lib/rate-limit` index, which keeps the
  test-only clock and randomness hooks internal
- `drizzle-migration-contract.test.ts` validates migration journal/file
  alignment, append-only lineage, and absence of workstation-specific
  targets

**Local-only (`pnpm test:local`)** — requires workstation canonical root:

- `database-safety.test.ts` — verifies `/home/pav4o71/Projects/nomi-numi-shop`
- `drizzle-foundation.test.ts` — path-locked workstation, tooling, and
  resource-boundary checks
- `email-local-safety.test.ts` — path-locked Mailpit helper checks
- `auth-first-admin-bootstrap-local.test.ts` — DEV/TEST promotion via owned DB
- `catalog-schema-local.test.ts` — TEST DB constraint enforcement
- `catalog-domain-local.test.ts` — TEST DB repository/service integration
- `catalog-fixtures-local.test.ts` — TEST DB fixture preflight/install
- `catalog-factories-local.test.ts` — TEST DB factory persistence
- `catalog-public-local.test.ts` — TEST DB public reads
- `catalog-search-local.test.ts` — TEST DB escaped `ILIKE` admin search
  (`%`, `_`, `\` match literally)
- `list-query-local.test.ts` — TEST DB `dateRangeCondition` across an
  Asia/Manila day boundary (bound ISO parameters, exclusive `to`)
- `cart-service-local.test.ts` — TEST DB cart ownership, concurrency,
  sellability, and mutation isolation
- `checkout-service-local.test.ts` — TEST DB order snapshots,
  idempotency, inventory races, guest access, and reservation expiry
- `checkout-webhook-local.test.ts` — TEST DB payment replay and terminal
  reservation transitions
- `customer-service-local.test.ts` — TEST DB address/default ownership and
  wishlist isolation
- `admin-catalog-{categories,collections,organization,products,variants}-local.test.ts`
  — TEST DB admin catalog route handler + service + repository integration
- `admin-inventory-local.test.ts` — TEST DB inventory ledger integrity and
  last-unit oversell prevention
- `inventory-ledger-backfill-local.test.ts` — migration 0005 reason-aware
  backfill against a temporary table
- `test-support-factories-local.test.ts` — TEST DB commerce factories, the
  shared reset helper and its target guard, and the D-11 valid-order
  predicate against real Postgres
- `rate-limit-local.test.ts` covers the rate-limit buckets on the TEST
  database (`docs/SECURITY.md` §11.1):
  - exact counts under parallel hits;
  - the limit boundary and `Retry-After`;
  - window rollover and per-scope window binning;
  - null IP keys skipped, blank or invalid keys refused;
  - IPv4-mapped and IPv6 /64 bucketing;
  - stopping at the first exceeded bucket;
  - bounded cleanup;
  - HMAC-only keys;
  - the table's `CHECK` and primary-key constraints;
  - fail-closed secret handling;
  - refusal inside a real transaction, and attempts that survive a business
    rollback;
  - the production database-clock path through the public API.

### Test support (TEST DB)

- `tests/support/test-db-cleanup.ts` holds the single foreign-key-ordered
  table list (`TEST_DB_TABLE_ORDER`) and `resetTestDatabase(sql, options)`.
  The reset refuses any target other than
  `127.0.0.1:55433/nomi_numi_shop_test` before writing. Auth tables are
  reset only with `includeAuth: true`; the default removes factory users
  (`@nomi-numi.test`) only. The E2E global setup and every `*-local` suite
  that resets tables use it. **Each schema step appends its new tables to
  this list in foreign-key order**; `test-support-cleanup.test.ts` fails CI
  otherwise.
- Scoped exceptions (a full reset would destroy the state they test):
  `auth-first-admin-bootstrap-local` deletes only admin users to reach
  "zero admins"; `catalog-search-local` and `list-query-local` delete only
  rows with their own slug prefix; `customer-service-local` deletes only its
  own customers' rows and creates fixtures once; and
  `inventory-ledger-backfill-local` writes only to a temporary table. A new
  local suite uses the shared reset unless it is added to this list with a
  reason (`docs/CRM.md` §8.2).
- `tests/support/commerce-factories.ts` creates verified customer/admin
  users, addresses, carts and orders (USD by default, PHP selectable; every
  payment state, with items and payment events) that satisfy the real
  constraints. Factory orders have no inventory reservations, ledger
  movements or guest access capabilities, so payment-webhook flows must go
  through `CheckoutService`; refunded orders use a placeholder status
  mapping until refund rules exist.
- `tests/support/catalog-factories.ts` and `catalog-builders.ts` create
  catalog data; `tests/support/http.ts` builds same-origin mutation requests.

These path locks are **intentional safety guards** preventing accidental
mutation of external projects or databases. Local full coverage remains
`pnpm test` (portable + local).

### Isolated migration integration in GitHub Actions

GitHub Actions runs `pnpm db:migrate:ci` only inside the unconditional
**PostgreSQL migration integration** job. That job creates a disposable
PostgreSQL 16 service on the hosted runner, applies every committed Drizzle
migration to a database proven empty, and verifies the final schemas,
relations, and exact Drizzle bookkeeping rows against committed metadata.

The CI-only command refuses local execution. It requires the exact
GitHub-hosted job identity and a fixed runner-local target at
`127.0.0.1:55433` / `nomi_numi_shop_test`. It accepts no connection URL or
ambient PostgreSQL configuration and never uses protected workstation port
`5433`. This is separate from the guarded DEV/TEST wrappers, which remain the
only supported local migration interface.

The service is ephemeral, has no persistent volume, and uses no production
secrets or resources. `pnpm health` remains portable and database-free; it
checks migration history but never runs `pnpm db:migrate:ci`.

This one disposable, runner-local service uses
`POSTGRES_HOST_AUTH_METHOD=trust`, so it requires no database password or
repository secret. That exception is limited to the fresh, short-lived
GitHub-hosted service. Never use trust authentication for local DEV/TEST,
staging, production, persistent, shared, or externally reachable PostgreSQL.
The guarded workstation wrappers and their authentication policies are
unchanged.

Playwright browser binaries are stored under the ignored
`var/playwright-browsers/` directory. Playwright temporary files use the
ignored `var/tmp/` directory.

## 3. Environment isolation

Development application:

- 127.0.0.1:3100

E2E application:

- 127.0.0.1:3101

Development PostgreSQL:

- 127.0.0.1:55432
- nomi_numi_shop_dev

Test PostgreSQL:

- 127.0.0.1:55433
- nomi_numi_shop_test

Data-mutating automated tests must use the test database.

They must never reset or truncate the development database.

The TEST database is disposable. Recreate it only through the guarded
Phase 1F workflow:

    pnpm db:test:rebuild -- --confirm RESET-NOMI-TEST-DATABASE

That command requires the exact confirmation token, drops/recreates only
`nomi_numi_shop_test`, refuses unexpected active sessions without
terminating them, and reapplies committed migrations. After Phase 2B,
a fresh TEST rebuild includes Drizzle bookkeeping plus Better Auth core
tables and `user.role` derived from committed migrations. DEV has no
rebuild command. There is no generic `db:reset` / `db:drop` / raw SQL
console.

Auth foundation unit coverage lives in:

- `tests/unit/auth-foundation.test.ts`
- `tests/unit/auth-authorization.test.ts`
- `tests/unit/auth-lifecycle.test.ts` (Phase 2C2 email/password,
  verification/reset policy, and email-callback wiring)
- `tests/unit/auth-ui.test.ts` (Phase 2C3 auth client, safe copy,
  no role inputs, no client authorization assumptions)
- `tests/unit/auth-first-admin-bootstrap.test.ts` (Phase 2C4 portable
  CLI surface, confirmation/production refusals, no HTTP role mutation)
- `tests/unit/auth-first-admin-bootstrap-local.test.ts` (Phase 2C4
  path-locked DEV/TEST promotion, race-safety, wrapper smoke; local
  `pnpm test` only)
- `tests/unit/catalog-schema.test.ts` (Phase 3A portable schema/migration
  contract checks)
- `tests/unit/catalog-schema-local.test.ts` (Phase 3A path-locked TEST DB
  constraint enforcement; local `pnpm test` only)
- `tests/unit/catalog-domain.test.ts` (Phase 3B portable slug/money/
  combination/error-boundary unit coverage)
- `tests/unit/catalog-domain-local.test.ts` (Phase 3B path-locked TEST DB
  repository/service integration; local `pnpm test` only)
- `tests/unit/catalog-fixtures.test.ts` (Phase 3C portable fixture
  manifest + DEV seed CLI surface + pure builders)
- `tests/unit/catalog-fixtures-local.test.ts` (Phase 3C path-locked TEST
  DB preflight/install/conflict/idempotency; local `pnpm test` only)
- `tests/unit/catalog-factories-local.test.ts` (Phase 3C path-locked TEST
  factories; local `pnpm test` only)
- `tests/unit/catalog-public.test.ts` (Phase 3D portable eligibility,
  listing From/exact, initial-variant tie-break, money display)
- `tests/unit/catalog-public-local.test.ts` (Phase 3D path-locked TEST DB
  public reads; local `pnpm test` only)
- `tests/support/catalog-builders.ts` / `catalog-factories.ts` (Phase 3C
  pure builders + persisted TEST factories using CatalogService)
- `tests/unit/database-runtime-env.test.ts` (portable DATABASE_URL-only
  runtime env validation; no Better Auth secrets)
- `tests/e2e/catalog-public.spec.ts` (Phase 3D public catalog smoke;
  skipped when `CI=true`; reads deterministic Phase 3C fixtures installed
  into TEST by guarded Playwright global setup)
- `tests/e2e/cart-checkout.spec.ts` (Phase 7/8 guest cart and deterministic
  mock-payment checkout; skipped when `CI=true`)
- `tests/e2e/storefront.spec.ts` (portable homepage smoke; asserts
  Products/`/#` hrefs; must not navigate to catalog routes in CI)
- `tests/unit/auth-protected-surfaces.test.ts` (Phase 2C5 page guards,
  API 401/403 mapping, safe next paths / open-redirect refusals,
  client UX is not authorization; portable)
- `tests/unit/auth-security-closure.test.ts` (Phase 2C6 portable
  contracts: origins, revocation policy, enumeration copy, open-redirect,
  test-hook removal, E2E wiring)
- `tests/unit/admin-catalog-api.test.ts` (Phase 4A portable admin API helpers)
- `tests/unit/admin-catalog-categories.test.ts` (Phase 4A portable authorization contracts)
- `tests/unit/admin-catalog-categories-local.test.ts` (Phase 4A path-locked TEST DB category integration; local `pnpm test` only)
- `tests/unit/admin-catalog-collections.test.ts` (Phase 4B portable authorization contracts)
- `tests/unit/admin-catalog-collections-local.test.ts` (Phase 4B path-locked TEST DB collection integration; local `pnpm test` only)
- `tests/unit/admin-catalog-products.test.ts` (Phase 4C portable authorization contracts)
- `tests/unit/admin-catalog-products-local.test.ts` (Phase 4C path-locked TEST DB product integration; local `pnpm test` only)
- `tests/unit/admin-catalog-variants.test.ts` (Phase 4D portable authorization contracts)
- `tests/unit/admin-catalog-variants-local.test.ts` (Phase 4D path-locked TEST DB variant integration; local `pnpm test` only)
- `tests/unit/admin-catalog-organization.test.ts` (Phase 4E portable authorization contracts)
- `tests/unit/admin-catalog-organization-local.test.ts` (Phase 4E path-locked TEST DB organization integration; local `pnpm test` only)
- `tests/e2e/auth-ui.spec.ts` (Phase 2C3 public auth page smoke +
  Phase 2C5 `/forbidden` landing; portable CI)
- `tests/e2e/auth-security.spec.ts` (Phase 2C6 live lifecycle/security
  evidence via browser + Mailpit + TEST Postgres; skipped when `CI=true`;
  required for local `pnpm test:e2e` closure)

Local email / Mailpit coverage lives in:

- `tests/unit/email-foundation.test.ts` (portable)
- `tests/unit/email-local-safety.test.ts` (path-locked helper/ownership)

Playwright starts the application through `pnpm dev:e2e` on
`127.0.0.1:3101`. It must never reuse an unknown process already
listening on port 3101. Local E2E overrides
`BETTER_AUTH_URL=http://127.0.0.1:3101` and `DATABASE_URL` for the owned
TEST database (`55433` / `nomi_numi_shop_test`). The guarded global setup
verifies that identity, clears TEST rows through the shared reset
(commerce, catalog, customer addresses, wishlists and factory users; not
other auth rows), installs
deterministic catalog fixtures, and stocks variants through the inventory
ledger service. It never mutates DEV.

### Live auth E2E vs portable CI

`pnpm test:e2e` in GitHub Actions runs portable Chromium smoke
(`auth-ui`, storefront). Live `auth-security`, `catalog-public`, and
`cart-checkout` cases detect `CI` and skip. Full local closure requires
owned TEST Postgres, Mailpit (for auth), and `.env.local`, then
`pnpm test:e2e` without `CI`; catalog fixtures are installed automatically
into TEST.

`pnpm test:ci` still excludes path-locked suites
(`database-safety`, `drizzle-foundation`, `email-local-safety`,
`auth-first-admin-bootstrap-local`, `catalog-schema-local`,
`catalog-domain-local`, `catalog-fixtures-local`,
`catalog-factories-local`, `catalog-public-local`). Local full unit
coverage remains `pnpm test` (includes first-admin, Phase 3A–3D catalog
TEST DB regression).

## 4. Determinism

Automated tests should avoid unnecessary reliance on:

- wall-clock timing
- uncontrolled random data
- live external APIs
- another project
- undocumented machine-local state

`pnpm test` runs unit files sequentially (`fileParallelism: false`) so
path-locked suites that share the owned TEST database do not race.
Portable `pnpm test:ci` remains independent of workstation PostgreSQL.

## 5. Quality gate

For a beginner-friendly overview of the CI workflows and review process,
see:

`docs/WORKFLOWS.md`

### Portable GitHub Actions gate

From Phase 2C onward, every Pull Request and every push to `main` runs
the portable workflow:

`.github/workflows/pr-quality.yml`

Stable check name:

`PR Quality Gate`

The workflow is split into parallel jobs for faster feedback:

1. **static** — format check, lint, typecheck, and migration history check
   (`pnpm db:check:portable`)
2. **unit-build** — `pnpm test:ci` (portable unit tests excluding
   path-locked `database-safety`, `drizzle-foundation`,
   `email-local-safety`, `auth-first-admin-bootstrap-local`,
   `catalog-schema-local`, `catalog-domain-local`,
   `catalog-fixtures-local`, `catalog-factories-local`, and
   `catalog-public-local` suites) + `pnpm build`
3. **postgres-integration** — creates a fresh disposable PostgreSQL 16
   service and runs `pnpm db:migrate:ci` to apply and exactly verify every
   committed migration
4. **e2e** — Chromium Playwright tests (`pnpm test:e2e`)
5. **quality-gate** — aggregator job named exactly `PR Quality Gate`
   that depends on all other jobs

The **quality-gate** job is the required status check for branch
protection on `main`.

The **e2e** job uses a positive `code` path filter and runs when changes
affect `src/**`, `tests/**`, `package.json`, `pnpm-lock.yaml`,
`playwright.config.ts`, `next.config.ts`, `tsconfig.json`,
`.github/workflows/pr-quality.yml`, or `scripts/**`. E2E is skipped when
only non-code paths change (e.g., docs, markdown files). The aggregator
treats skipped e2e jobs as success.

On E2E test failure, Playwright traces, screenshots, and failure reports
are automatically uploaded as workflow artifacts (retained for 7 days).

The workflow uses minimal permissions (workflow-level `permissions: {}`;
job-level `contents: read` only). Third-party actions are pinned to full
commit SHAs for supply-chain security. The workflow does not use
production secrets, production resources, `pull_request_target`, write
permissions, automatic merge, or protected workstation Docker resources
such as `beautybook3-pg` / host port `5433`. Its PostgreSQL service is
runner-local and disposable.

### CodeQL security scanning

`.github/workflows/codeql.yml` runs CodeQL analysis on:

- JavaScript/TypeScript application code (`security-extended` query suite)
- GitHub Actions workflows

CodeQL runs on schedule (weekly), pull requests, pushes to `main`, and
manual dispatch. It uses minimal permissions plus `security-events: write`
for uploading results.

Workstation-specific checks that require the local canonical root,
protected Docker state, reserved host ports, or owned Compose PostgreSQL
remain local-only (`./scripts/preflight.sh`, `pnpm test`, `pnpm db:*`).
Do not duplicate those in GitHub Actions. Full local unit coverage is
still `pnpm test`.

### Local validation

As implementation develops, the standard local validation pipeline
should include:

1. formatting
2. lint
3. TypeScript
4. unit tests
5. integration tests where applicable (local only when they need owned
   Docker/database resources)
6. Playwright E2E where applicable
7. production build
8. Git diff/status review

Never report a validation as passing unless it actually ran.

Any new commit on a Pull Request invalidates the previous reviewed HEAD.
Re-run relevant CI and review on the new HEAD before merge.

## 6. Health check scripts

### Portable health gate

`pnpm health` mirrors the portable static and unit-build jobs from CI:

1. `pnpm format:check`
2. `pnpm lint`
3. `pnpm typecheck`
4. `pnpm db:check:portable`
5. `pnpm test:ci` (portable unit tests, including
   `tests/unit/drizzle-migration-contract.test.ts`)
6. `pnpm build`

The production build runs `next build --webpack`. Next.js 16 supports this
explicit opt-out from its default Turbopack builder; development remains on
Turbopack. The explicit production builder keeps local and CI health checks
consistent in restricted environments where Turbopack cannot bind its
internal CSS worker transport.

`pnpm typecheck` first regenerates production route types with
`next typegen`, then checks current source, tests, root TypeScript files, and
`.next/types` through `tsconfig.typecheck.json`. It excludes only
`.next/dev`, so stale development route validators left by branch switches
cannot affect the result.

This script is portable and does not require local Docker resources,
workstation canonical root, or owned PostgreSQL. It matches the GitHub
Actions static and unit-build jobs but does not include E2E tests (which
require a separate `pnpm test:e2e:install` step and are run separately
via `pnpm test:e2e`).

`pnpm db:check:portable` is the credential-free migration-history
consistency command. It does not apply migrations or contact PostgreSQL.
The GitHub **Static checks** job runs the same command. The portable
`drizzle-migration-contract.test.ts` runs in `pnpm test:ci`, while
`drizzle-foundation.test.ts` remains local/path-locked to protect
workstation, tooling, and resource boundaries.

### Local health with path-locked tests

`pnpm health:local` runs the portable health gate plus local-only tests:

    pnpm health:local

Expands to:

    pnpm health && pnpm test

This includes path-locked tests requiring the workstation canonical root
and/or owned local PostgreSQL (`database-safety`, `drizzle-foundation`,
`email-local-safety`, `auth-first-admin-bootstrap-local`,
`catalog-schema-local`, `catalog-domain-local`, `catalog-fixtures-local`,
`catalog-factories-local`, `catalog-public-local`). Customer, cart, and
checkout local suites are included as well, including
`customer-service-local`, `cart-service-local`, `checkout-service-local`,
and `checkout-webhook-local`.

Use `pnpm health:local` for comprehensive local validation before
requesting review. Use `pnpm health` for quick portable checks.

### Preflight validation

Development branches should pass preflight before implementation:

    pnpm preflight

Expands to:

    ./scripts/preflight.sh phase1

This inspects project identity, Git state, runtime versions, Docker ownership,
reserved ports, safety documentation, and prerequisite readiness. It does not
replace the executable `pnpm health` quality gate. A failed preflight is
evidence to investigate, not bypass.

On synchronized `main`:

    git fetch --prune origin
    ./scripts/preflight.sh integration

See `docs/ENVIRONMENTS.md` for historical Phase 0 preflight modes.

### Wait for PR checks

After pushing a PR, wait for required checks to complete:

    ./scripts/wait-quality-and-nomi.sh <pr-number>

This script:

1. Captures the current PR HEAD SHA
2. Fails closed if the HEAD SHA changes during the wait
3. Waits for the `PR Quality Gate` check to succeed
4. Verifies the latest `Nomi PR Verifier` issue comment is for the exact
   SHA and shows `PASS` verdict
5. Exits with success when both checks are ready

Use this to confirm readiness before manual merge. The script never
auto-merges. It requires the GitHub CLI (`gh`) to be installed and
authenticated.

**Expected Nomi PR Verifier comment format:**

```
## Nomi PR Verifier
**HEAD reviewed:** `<40-hex-sha>`
...
### Verdict
**PASS** at `<sha>` ...
```

The script parses `**HEAD reviewed:** \`<sha>\``(primary) or`**PASS/BLOCK/HOLD** at \`<sha>\`` (fallback) and validates the verdict
matches the exact PR HEAD SHA. If Nomi posts multiple comments, only the
latest one is considered.

## 7. Critical commerce coverage

High-risk behavior requiring strong coverage includes:

- integer money calculations
- currency selection
- cart repricing
- immutable order snapshots
- inventory reservation
- concurrent last-item checkout
- stock deduction
- cancellation release/restoration
- promotion stacking
- coupon usage limits
- negative-total prevention
- duplicate checkout/idempotency
- duplicate provider/webhook handling
- order-state transitions
- payment-state transitions
- fulfillment-state transitions

## 8. Authorization coverage

Test:

- admin-only routes/actions
- customer ownership
- cross-account access attempts
- order access
- address access
- wishlist access
- review mutation
- custom-video access

## 9. Review coverage

Test:

- verified-purchase eligibility
- unpurchased-product rejection
- duplicate-review policy
- review ownership
- image validation
- moderation authorization

## 10. Upload coverage

Test:

- invalid MIME type
- oversized files
- unsafe filenames
- path traversal attempts
- unauthorized private-media access
- cross-customer custom-video access

## 11. E2E application identity

Before stateful E2E execution, the test harness should eventually verify
that port 3101 is actually serving nomi-numi-shop.

Never silently fall back to port 3000 or another running project.

## 12. Regression policy

Reproducible defects should receive regression coverage where practical.

Do not weaken correct assertions merely to make an incorrect
implementation pass.
