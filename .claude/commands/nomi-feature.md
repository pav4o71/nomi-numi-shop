---
description: Run a Nomi Numi feature through the agent team (plan → build → test → review) without committing
argument-hint: <feature goal, e.g. "add leads table and admin leads list">
---

Feature goal: $ARGUMENTS

Run this as a safe, step-by-step workflow for Nomi Numi Shop:

1. Read `CLAUDE.md`, `AGENTS.md` and all `.agents/rules/` files.
2. Use the `nomi-architect` subagent to produce a step plan for the goal. Show me the plan and any OWNER DECISION items, then STOP and wait for my approval before building.
3. After I approve, check out (or ask me to confirm) a scoped `feature/...` branch for step 1 only.
4. Delegate implementation to the right subagents (`nomi-db-engineer` for schema, `nomi-commerce-backend` for server logic, `nomi-frontend` for UI, `nomi-lifecycle-email` / `nomi-analytics-tracking` where relevant).
5. Use `nomi-qa` to add/extend tests and run the relevant checks from `docs/TESTING.md` against TEST only.
6. If auth, checkout, payments, uploads, admin or personal data were touched, run `nomi-security-auditor`.
7. Run `nomi-reviewer` on the branch diff.
8. Report using the Definition-of-Done format from `.agents/rules/04-workflow.md`.

Do NOT commit, push, open a PR, merge or deploy unless I explicitly say so in this conversation.
