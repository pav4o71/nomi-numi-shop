# Nomi Numi Shop

Custom ecommerce platform for a multi-category gifting and merchandise
store.

This README is an operational guide. Command examples and safety summaries
refer to the canonical policies below; they do not authorize executing an
operation.

## Current phase

Phase 7 customer/account/cart + Phase 8 checkout/order closure

Phase 0 through Phase 3D are complete. The repository includes isolated
local PostgreSQL, Drizzle ORM, committed migrations, a guarded TEST-only
rebuild workflow, Better Auth (`better-auth@1.7.7` + matching Drizzle
adapter), server-owned `customer`/`admin` roles with exact-role
authorization primitives, the portable PR quality gate with SHA-pinned
actions and minimal permissions, CodeQL security analysis, Dependabot
configuration, the Phase 2C0 auth design lock, project-owned Mailpit with
a local email transport abstraction, the email/password backend lifecycle
(verification, reset, session policy), the Better Auth browser client
with customer auth UI, guarded DEV/TEST-only first-admin bootstrap,
minimal protected customer/admin surfaces, Phase 2C6 auth security + E2E
closure, the Phase 2D Store + Catalog blueprint
(`docs/STORE_CATALOG.md`), the Phase 3A foundational catalog schema
(migration `0003_phase3a_catalog_schema`), the Phase 3B catalog domain
under `src/catalog/`, Phase 3C deterministic DEV catalog fixtures
(`dev-fixture-*` / `DEVFIX-*`) and TEST builders/factories, and Phase 3D
public catalog reads with App Router pages.

Storefront presentation adds polished public catalog pages (`/products`,
`/categories`, `/collections` with detail routes), cozy homepage sections,
and static content pages (`/about`, `/faq`, `/shipping`, `/returns`,
`/contact`, `/legal/privacy`, `/legal/terms`, `/legal/imprint`, `/gifts`,
`/lookbook`, `/size-guide`) with placeholder/template content. Admin
catalog HTTP/UI and inventory tracking are implemented. Phase 7
customer/account/cart and Phase 8 checkout/order/payment runtime are implemented
and in closure.

## Homepage animation

The "Across every mile" section sits below the homepage hero. Its decorative
letter-to-gift animation is authored in `src/remotion/root.tsx` and embedded
with the Remotion Player through `src/components/home/`. Visitors who prefer
reduced motion see a still frame; the section's message and link remain normal
page content.

Preview and edit the `HomepageGifting` composition in Remotion Studio:

    pnpm remotion:studio

Studio starts a local preview server and opens the composition in a browser.
The homepage uses the same component without requiring a rendered video file.

Hardening progress includes SHA-pinned GitHub Actions (all third-party
actions pinned to full commit SHAs), minimal workflow permissions
(`permissions: {}` at workflow level; granular job permissions), CodeQL
security analysis for JavaScript/TypeScript and GitHub Actions workflows,
and Dependabot configuration for npm and github-actions dependencies.
Branch protection is live on `main` and requires the `PR Quality Gate`
check to pass before merge (strict, enforced for admins, no force push).
See `docs/GIT_WORKFLOW.md` for complete protection rules. Dependabot may
open major GitHub Actions version bumps; review SHA pins carefully before
merging major action updates.

Local auth runtime uses ignored `.env.local`
(`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, plus Mailpit
email transport keys), `/api/auth/*`, public UI routes under
`/signup`, `/login`, `/logout`, `/check-email`, `/email-verified`,
`/forgot-password`, and `/reset-password`, plus protected
`/account` and `/admin`. Social login is not enabled yet. Public catalog
pages use the lazy runtime DB client (`DATABASE_URL` only; no Better Auth
secrets required for browsing); auth connects lazily when auth routes
are invoked and still validates Better Auth secrets separately.

First-admin bootstrap (DEV/TEST only; confirmation required):

    pnpm auth:bootstrap-first-admin -- \
      --env <dev|test> --email <email> --confirm PROMOTE-FIRST-NOMI-ADMIN

## Initial business scope

Initial markets:

- Philippines
- United States

Initial currencies:

- PHP
- USD

Initial language:

- English

Expected initial scale:

- approximately 500 orders per month

## Planned technology stack

- Next.js 16 App Router
- TypeScript
- Tailwind CSS
- shadcn/ui
- PostgreSQL 16
- Drizzle ORM
- Better Auth
- Zod
- pnpm
- Docker Compose
- Mailpit
- Vitest
- Playwright

Architecture style:

- modular monolith

Exact application dependency versions are pinned in package.json and
pnpm-lock.yaml.

## Development principles

- one canonical repository
- stable main branch
- narrowly scoped feature/fix branches
- small validated implementation steps
- isolated development and test environments
- server-authoritative commerce logic
- explicit money and currency handling
- no cross-project mutation
- mock payment and shipping integrations first
- production selected only after a separate infrastructure audit

## Authoritative project documentation

Before beginning a repository task, read `AGENTS.md` and all shared rules
in `.agents/rules/`. These apply to every coding agent, including Codex
and Cursor. `AGENTS.md` defines authority and conflict handling.

`docs/PROTECTED_RESOURCES.md` owns resource identities and resource-specific
restrictions. `docs/COMMERCE_RULES.md` and its referenced contracts own
commerce behavior. Shared agent procedures live in `.agents/rules/`.

Read the relevant domain documentation:

- AGENTS.md
- .agents/rules/
- docs/PROJECT_PLAN.md
- docs/ARCHITECTURE.md
- docs/COMMERCE_RULES.md
- docs/CHECKOUT.md
- docs/STORE_CATALOG.md
- docs/DATABASE.md
- docs/AUTH.md
- docs/SECURITY.md
- docs/TESTING.md
- docs/ENVIRONMENTS.md
- docs/PROTECTED_RESOURCES.md

Cursor loading adapters live in `.cursor/rules/`. They retain their
always-on metadata and explicitly direct Cursor to read the canonical
files; they do not define alternative shared policies.

## Local PostgreSQL and Drizzle

The endpoints and command examples below summarize
`docs/PROTECTED_RESOURCES.md` and `.agents/rules/02-database-safety.md`.
Read and follow those files before database operations. Migration and
validation command details are documented in `docs/TESTING.md`.

Development:

- Compose project: `nomi-numi-shop-dev`
- Host: `127.0.0.1:55432`
- Database: `nomi_numi_shop_dev`

Test:

- Compose project: `nomi-numi-shop-test`
- Host: `127.0.0.1:55433`
- Database: `nomi_numi_shop_test`

Lifecycle:

    pnpm db:dev:up
    pnpm db:dev:status
    pnpm db:dev:stop
    pnpm db:test:up
    pnpm db:test:status
    pnpm db:test:stop

Migrations (migration-first; no `drizzle-kit push`):

    pnpm db:generate
    pnpm db:check
    pnpm db:dev:migrate
    pnpm db:test:migrate

Canonical schema path: `src/db/schema/`
Committed migrations: `drizzle/`

Catalog tables live in `src/db/schema/catalog.ts` (Phase 3A).
Catalog domain services live in `src/catalog/` (Phase 3B).
DEV catalog fixtures + seed live under `src/catalog/fixtures/` (Phase 3C).
Public catalog reads live under `src/catalog/public/` (Phase 3D).
Better Auth tables live in `src/db/schema/auth.ts`:

- `drizzle/0001_phase2a_better_auth.sql` — core auth tables
- `drizzle/0002_phase2b_auth_role.sql` — server-owned `user.role`
- `drizzle/0003_phase3a_catalog_schema.sql` — foundational catalog schema
- `drizzle/0004_tiny_slipstream.sql` — initial inventory balance and movement tables
- `drizzle/0005_inventory_ledger_contract.sql` — finalized inventory ledger deltas and constraints
- `drizzle/0006_acoustic_valkyrie.sql` — customer addresses, wishlists, carts, and order snapshots
- `drizzle/0007_romantic_ender_wiggin.sql` — checkout reservations, payment events, and commerce constraints
- `drizzle/0008_elite_yellowjacket.sql` — multiple guest order access capabilities

Migrations remain Drizzle-managed (do not run Better Auth migrate).
Application roles are `customer` (default) and `admin`. See `docs/AUTH.md`.

Local auth environment template (placeholders only): `.env.example`
Runtime secrets belong in ignored `.env.local` only.

`NOMI_HASH_SECRET` (keyed hashing for rate-limit keys and later consent
lookups) must be set in `.env.local`. Generate it with
`openssl rand -base64 48`. Keep it stable: rotating it resets rate-limit
buckets and, later, breaks consent lookups. Never commit it.

TEST rebuild (destructive, TEST only; DEV is never reset by this command):

    pnpm db:test:rebuild -- --confirm RESET-NOMI-TEST-DATABASE

Read `.agents/rules/02-database-safety.md` for authorization, the exact
TEST identity, confirmation requirements, active-session refusal, and
wrapper-only rebuild behavior. The command example does not authorize a
rebuild.

DEV catalog fixtures (Phase 3C; development data only):

    pnpm catalog:seed:dev -- --confirm SEED-NOMI-DEV-CATALOG

Read `.agents/rules/02-database-safety.md` for the DEV fixture target,
preflight, conflict handling, and production seed/import prohibition.
Public catalog pages
(`/products`, `/categories`, `/collections`) read published data via
`PublicCatalogReads` with temporary USD.

Local credentials remain under ignored `var/docker/` and must never be
committed. Start the matching PostgreSQL environment before migrate or
TEST rebuild. Stopping containers preserves named volumes. Host port
`5433` belongs to another project and must not be used.

## Local Mailpit (Phase 2C1)

Compose project: `nomi-numi-shop-dev` (same owned DEV namespace as
PostgreSQL; separate compose file and project-owned `mailpit_net`)

- SMTP: `127.0.0.1:11025`
- UI: `http://127.0.0.1:18025`

Lifecycle (only through project wrappers):

    pnpm email:up
    pnpm email:status
    pnpm email:stop

Local email transport placeholders live in `.env.example`
(`EMAIL_PROVIDER=mailpit`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`).
Runtime values belong in ignored `.env.local`. The Mailpit provider
abstraction lives under `src/email/` and is wired into Better Auth
verification and password-reset in Phase 2C2. Do not start Mailpit with
raw `docker compose` outside `scripts/email-local.sh`.

## CI and review workflow

Every Pull Request runs automated quality checks and receives an automated
code review.

For a beginner-friendly overview, see:

`docs/WORKFLOWS.md`

## Preflight

On approved `feature/*`, `fix/*`, `chore/*`, or `docs/*` development
branches, run from the canonical repository root:

    ./scripts/preflight.sh phase1

On synchronized stable `main`, after refreshing remotes:

    git fetch --prune origin
    ./scripts/preflight.sh integration

Historical Phase 0 preflight modes remain documented in:

`docs/ENVIRONMENTS.md`

A failed preflight is evidence to investigate.

Do not modify or bypass a safety guard merely to make it pass.

## Production

Production infrastructure and the public domain are currently undecided.

A later dedicated phase will inspect the available Hetzner
infrastructure before any production deployment decision is made.
