@AGENTS.md

# Fairback

Payment API and dashboard with an AI refund agent. Stripe test mode only, USD only.
`SPEC.md` is the source of truth. `project-phases.md` shows what is done. `design/DESIGN.md` says how the dashboard looks.

## Commands

- `docker compose up -d postgres`: database for development
- `pnpm dev`: API (4000), worker and `web`, the dashboard (3000)
- `pnpm check`: typecheck, lint and tests. Run it after every change.
- `pnpm db:generate`, then `pnpm db:migrate`: after a schema change
- `pnpm apikey:create <name>`: makes an API key and shows it once
- `pnpm user:create <email>`: makes a dashboard account. The worker emails the link to set a password, and prints it in development if `RESEND_API_KEY` is empty.
- `pnpm seed`: adds 200 example orders with fake payments. Needs `ENABLE_FAKE_PROVIDER=true` in `.env`.
- `pnpm test:e2e`: builds the dashboard and runs the browser test (T15), with its own Postgres
- `pnpm test:stripe`: runs the provider tests against Stripe test mode too. Run it after a change in `providers/`. It pays with the Stripe CLI, so `stripe whoami` must show the sandbox of the key in `.env`.
- `stripe listen --all-snapshot --forward-to localhost:4000/webhooks/stripe`: sends Stripe's webhooks to the local API
- `pnpm eval:list`: prints the eval cases and their labels, to review them
- `pnpm eval`: scores the refund agent with the real model, and writes `packages/evals/results/latest.json`. Add case IDs to only try those, without a report.

## Money rules (never break these)

1. All money rules live in `packages/core`. Routes, pages and jobs only call it.
2. Save to the database before calling Stripe.
3. Save data and its job in the same transaction.
4. After an unclear refund answer, look at Stripe before trying again.
5. The AI model never gets a tool that moves money.
6. Money is a whole number of cents. No floats.
7. Only `packages/core` changes a status, with `UPDATE ... WHERE status IN (...)`.

## Boundaries

- Only `packages/core/src/providers/` uses the Stripe SDK.
- Only `packages/core/src/jobs.ts` imports pg-boss.
- `packages/core` never imports Hono, Next.js or React.
- `packages/ui` holds shadcn components and the theme only. Fairback's own components go in `apps/web`.
- All shadcn components are already installed. Run every shadcn command with `--cwd apps/web`, also the ones the shadcn skill suggests, because the root has no `components.json`. Never overwrite alert, badge, button, card or input.
- Forms use React Hook Form, `zodResolver` and shadcn's `Field`. Schemas come from `packages/db/src/validation.ts`, always with `.pick()` and `.strict()`.
- Toasts come from `@workspace/ui/components/toast`, never `sonner`.
- The agent's steps use shadcn's `Trace`. Don't install the retired `ai-elements` package.
- Dashboard reads go in server components. Writes go in server actions with `safeAction()`.
- Every dashboard page and action checks the session on the server. Only the landing, sign-in and password pages are public. `proxy.ts` is not a security check.

## Don't

- Don't commit, branch or push unless asked.
- Don't edit an applied migration.
- Don't mock the database in tests. Use the real Postgres from Testcontainers.
- Don't weaken a required test (T1 to T22) to make it pass.
- Don't use raw colours in the dashboard. Use the theme's token classes and the status badge component.
- Don't put a number or claim on the landing page that doesn't come from the eval report or a test.
- Don't log keys, tokens, customer messages or full Stripe responses, and don't send them to Sentry. Every Sentry event goes through `scrubEvent()`.
- Don't add a library without a reason.
