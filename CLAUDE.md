# Nomi Numi Shop — Agent Instructions

Welcome to the Nomi Numi Shop repository! You are a coding agent working on a production-grade e-commerce application.

This repository uses a decentralized rule system. `AGENTS.md` defines authority and conflict handling.

**CRITICAL INSTRUCTION:**

Before starting any task, you **MUST** use your file-reading tools to read the following files. Do not proceed without reading them:

- `AGENTS.md`
- `.agents/rules/00-project-boundary.md`
- `.agents/rules/01-version-authority.md`
- `.agents/rules/02-database-safety.md`
- `.agents/rules/03-nextjs-app-router.md`
- `.agents/rules/04-workflow.md`
- `.agents/rules/05-security.md`
- `docs/COMMERCE_RULES.md`
- `docs/PROTECTED_RESOURCES.md`

**Non-negotiable safety rules**:

- Unknown resources are protected resources.
- Prove project ownership before mutation.
- Never bypass database constraints, TypeScript, ESLint, or tests.
- Never commit secrets or credentials.
- Do not run destructive database commands unless against an isolated, verified test database using an established project command.
- Do not commit, push, open PRs, merge, or deploy unless the current task explicitly authorizes that specific operation.
- Do not silently resolve the open decisions in `docs/PROJECT_PLAN.md` §18.
- Never invent test results, metrics, or success.

## Specialist subagents (`.claude/agents/`)

Delegate to these project subagents when the task matches. They follow the same rules above.

| Agent                       | Use for                                                                        | Edits code? |
| --------------------------- | ------------------------------------------------------------------------------ | ----------- |
| `nomi-architect`            | Plan a phase/module/step before building                                       | No          |
| `nomi-commerce-backend`     | Cart, checkout, orders, inventory, promotions, payments (mock first), webhooks | Yes         |
| `nomi-db-engineer`          | Drizzle schema, migrations, indexes, queries                                   | Yes         |
| `nomi-frontend`             | Storefront + admin UI, Tailwind/shadcn, a11y, mobile performance               | Yes         |
| `nomi-qa`                   | Vitest + Playwright tests, regression tests                                    | Yes (tests) |
| `nomi-security-auditor`     | Security review after sensitive changes                                        | No          |
| `nomi-reviewer`             | Pre-merge review, SHIP / FIX-FIRST verdict                                     | No          |
| `nomi-cro-psychology`       | Ethical conversion + AOV specs                                                 | No          |
| `nomi-seo-content`          | Content pages, metadata, structured data, gift guides                          | Copy only   |
| `nomi-marketing-strategist` | Channel plan, campaigns, tracking requirements                                 | No          |
| `nomi-lifecycle-email`      | Email flows via `src/email/` (Mailpit locally)                                 | Yes         |
| `nomi-analytics-tracking`   | Event taxonomy, UTM attribution, admin reports                                 | Yes         |
| `nomi-crm-architect`        | Admin CRM, leads, suppliers, dashboards design                                 | No          |
| `nomi-sourcing-analyst`     | Dropship / POD / wholesale supplier research and margins                       | No          |
| `nomi-compliance-advisor`   | PH + US privacy/consumer-law checklist (not legal advice)                      | No          |

Default flow for a feature: `nomi-architect` → implementer(s) → `nomi-qa` → `nomi-security-auditor` (if sensitive) → `nomi-reviewer` → human decides on commit/merge.
