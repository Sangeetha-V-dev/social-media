# SocialFlow AI — Deployment Guide

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Limits and prices were read from official pages on 2026-11-28 and can change. Check the linked pages before you commit to a plan.

## 0. Current state (2026-11-30)

**Nothing has been deployed.** The application runs and is tested only on a developer machine, against the local Supabase stack and a mock platform server.

- No Vercel project exists for this code. No domain is attached.
- The hosted Supabase project has **no schema applied**: none of the 18 migrations has been pushed, no Vault secret exists there, and its Auth settings (SMTP, redirect URLs, templates) are not configured.
- `.github/workflows/ci.yml` exists but has never run on GitHub. `e2e.yml` and `db-migrate.yml` were **not created** (`db-migrate.yml` would deploy to the hosted project, which needs approval).
- No platform developer app, AI provider key, email provider or SMTP provider is configured.
- Monitoring, alerts and drills (sections 12 and 13.5) are not set up.

Section 2 describes local development as built. Sections 3 to 14 remain the **plan** for staging and production; section 9.1 lists what a first deployment still needs.

## 1. Environments

| Environment | Next.js | Supabase | Git | Purpose |
|---|---|---|---|---|
| Local | `npm run dev` on `localhost:3000` | Local stack through the Supabase CLI (Docker) | any branch | Daily development |
| Preview | Vercel preview deployment per branch or pull request | **Staging** project (or a Supabase preview branch if Branching is enabled) | feature branches | Review and E2E |
| Staging | Vercel preview deployment of the `develop` branch with a fixed domain | Staging project | `develop` | Manual platform checks, drills |
| Production | Vercel production deployment | Production project | `main` | Customers |

### Plans

| Service | Development | Production | Why |
|---|---|---|---|
| Vercel | Hobby is fine | **Pro** | Hobby is for personal, non-commercial use; Hobby cron runs at most once a day; Pro gives per-minute cron, rollback to any deployment, more WAF rules, Skew Protection |
| Supabase | Free is fine | **Pro** | Free projects pause after 1 week of inactivity, have no backups, 500 MB database, 1 GB storage and a 50 MB file limit |

## 2. Local development setup

This section describes what is built and used today.

Prerequisites: Node.js 24 (the version CI uses; Next.js 16 needs 20.9 or later), npm, Git, Docker Desktop (needed by the Supabase CLI).

```bash
# 1. Get the code and install
git clone <repository-url> socialflow-ai
cd socialflow-ai
npm install

# 2. Start the local Supabase stack (first run downloads images)
npx supabase start
#    API     http://127.0.0.1:54321
#    DB      postgresql://postgres:postgres@127.0.0.1:54322/postgres
#    Studio  http://127.0.0.1:54323
#    Mail    http://127.0.0.1:54324   (catches all auth emails)

# 3. Apply all migrations and the seed data
npm run db:reset

# 4. Generate the environment file from the running stack
npm run env:local

# 5. Run
npm run dev
```

Notes:
- `npm run env:local` (`tests/helpers/write-local-env.mjs`) writes `.env.development.local`. It reads the URL, publishable key and secret key from `npx supabase status -o env`, and generates a token-encryption key and a `CRON_SECRET` once (later runs keep them, so stored ciphertext stays readable). It also sets `NEXT_PUBLIC_APP_URL=http://localhost:3000` and `ENABLED_PLATFORMS=facebook,instagram,linkedin,youtube`. Values are not printed. The file is loaded by `next dev` and takes priority over `.env.local`.
- The app starts with that file alone. `.env.local` (copied from `.env.example`) is only needed for optional values: platform app credentials, an AI key, an email provider.
- `npm run db:types` is needed only after a schema change; the generated `types/database.types.ts` is committed.
- The Supabase CLI configuration is `supabase/config.jsonc`. Email confirmation is **on** there, as in production: a new account must be confirmed from the local mail catcher. The minimum password length is 10.
- `supabase/config.jsonc` raises two Auth rate limits for the local stack only (`sign_in_sign_ups` and `token_verifications`, to 1,000 per 5 minutes) so the end-to-end suite is not throttled. A hosted project keeps Supabase's own limits.
- Seed data (`supabase/seed.sql`, local only): workspaces `acme` and `globex`, one user per role in each (for example `owner@acme.test`), all with the password written at the top of the seed file. The seeded social accounts have no credentials row, so nothing can be published from them.
- Local cron: the `pg_cron` jobs exist in the local database, but each one is a no-op until the Vault secrets `app_base_url` and `cron_secret` exist (see `private.invoke_cron_route`). A fresh local stack has neither, so no job calls the app. Trigger a job by hand (use the `CRON_SECRET` value from `.env.development.local`):
  `curl -X POST http://localhost:3000/api/cron/publish -H "Authorization: Bearer $CRON_SECRET"`.
  The route answers `202 {"accepted":true,"runId":"…"}` and does the work afterwards.
- Without `AI_API_KEY` and `AI_MODEL_DEFAULT`, the AI features are disabled and say that AI is not configured. `AI_PROVIDER=fake` selects the deterministic test provider (used by the end-to-end tests; its output is labelled as synthetic).
- Without `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM`, application emails (invitations, alerts) are not sent; the mailer logs a line and continues. Auth emails are sent by the local Supabase stack to the mail catcher.
- Social platforms need a public HTTPS redirect URL, and every adapter requires `https` media URLs, so real OAuth, webhooks and media publishing cannot be exercised against the local stack. Tests use the mock platform server (`tests/helpers/mock-platform/`, selected through `SOCIAL_API_BASE_URL_OVERRIDE`; see `SOCIAL_API_INTEGRATIONS.md` and `TESTING_STRATEGY.md`).

## 3. Supabase configuration (staging and production)

Do these steps once per project. **None of them has been done yet** (section 0).

1. **Create the project** in the region closest to most users. Save the database password in a password manager.
2. **API keys:** use the new keys. Copy the **publishable** key (`sb_publishable_…`) and create a **secret** key (`sb_secret_…`). Disable the legacy `anon` and `service_role` keys once nothing uses them (they are scheduled for deprecation in early 2027).
3. **Data API:** exposed schemas = `public` only. Keep `private` unexposed.
4. **Auth → URL configuration:**
   - Site URL: the environment's app URL.
   - Redirect URLs: production — exact URLs (`https://app.example.com/auth/confirm`, `/auth/callback`). Staging — add `https://*-<vercel-team-slug>.vercel.app/**` for previews. Local — `http://localhost:3000/**`.
5. **Auth → Email:** enable confirmation. Replace templates with the files in `supabase/templates/` (they use the `token_hash` link to `/auth/confirm`).
6. **Auth → SMTP:** configure a custom SMTP provider. The built-in sender allows 2 emails per hour to team addresses only and is not for production.
7. **Auth → Security:** leaked-password protection, minimum password length 10. Review rate limits. **Do not enable CAPTCHA yet:** the auth Server Actions pass a `captchaToken` through to Supabase when one is supplied, but no CAPTCHA widget is built, so with CAPTCHA enabled in Supabase every sign-up, sign-in and reset request would be refused. Choose a provider and build the widget first.
8. **Auth → Providers:** enable only the OAuth login providers you will list in `NEXT_PUBLIC_AUTH_PROVIDERS`.
9. **Storage:** buckets are created by migration (`media` private, `avatars` public). The `media` bucket's own limit is 500 MB (set in the media migration); set the project's global file size limit at least that high (locally `supabase/config.jsonc` sets 500 MiB).
10. **Extensions:** `pg_cron` and `pg_net` are enabled by the first migration. `pgtap` is not in a migration; `supabase test db` provides it for the test run.
11. **Vault secrets** (SQL editor, run once per environment; never commit real values):
    ```sql
    select vault.create_secret('https://app.example.com', 'app_base_url', 'Base URL the cron jobs call');
    select vault.create_secret('<same value as CRON_SECRET in Vercel>', 'cron_secret', 'Shared secret for /api/cron/*');
    ```
12. **Backups:** Pro includes daily backups kept 7 days. Consider Point-in-Time Recovery before launch.
13. **Advisors:** open Security Advisor and Performance Advisor; resolve every warning.
14. **Link the CLI** for migrations: `npx supabase link --project-ref <ref>`.

## 4. Environment variables

The full list with comments is in the root `.env.example`. Summary:

| Variable | Scope | Environments | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_APP_URL` | public | all | Canonical origin, no trailing slash |
| `NEXT_PUBLIC_SUPABASE_URL` | public | all | |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | public | all | Safe in the browser |
| `NEXT_PUBLIC_AUTH_PROVIDERS` | public | all | Comma list, may be empty |
| `SUPABASE_SECRET_KEY` | **secret** | all | Bypasses RLS. Server only |
| `TOKEN_ENCRYPTION_KEYS` | **secret** | all | JSON map of version → base64 32-byte key. Different per environment |
| `TOKEN_ENCRYPTION_ACTIVE_VERSION` | server | all | |
| `CRON_SECRET`, `CRON_SECRET_PREVIOUS` | **secret** | production, staging | Same value as Vault `cron_secret` |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL_DEFAULT`, `AI_MODEL_FAST` | **secret** / server | all | Providers built: `anthropic` (default; needs `AI_API_KEY` and `AI_MODEL_DEFAULT`; `AI_MODEL_FAST` falls back to the default model) and `fake` (tests and local only; refused when `VERCEL_ENV=production`) |
| `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `META_GRAPH_VERSION` | **secret** / server | per environment | One Meta app per environment is recommended. `META_GRAPH_VERSION` must look like `v27.0` |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | **secret** | per environment | Instagram Login |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_API_VERSION` | **secret** / server | per environment | `LINKEDIN_API_VERSION` format `YYYYMM` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | **secret** | per environment | YouTube |
| `YOUTUBE_PUSH_SECRET` | **secret** | per environment | Optional, at least 32 characters. The `hub.secret` of YouTube push subscriptions. When empty it is derived from `GOOGLE_CLIENT_SECRET`; set it so that rotating the Google secret does not invalidate subscriptions |
| `ENABLED_PLATFORMS` | server | all | Comma list; controls feature flags. Missing means no platform is enabled; an unknown name fails validation |
| `PUBLISH_BATCH_SIZE`, `PUBLISH_TIME_BUDGET_SECONDS` | server | all | Optional tuning (defaults 10 and 240) |
| `PUBLISHING_PAUSED` | server | all | Incident switch (section 13.3). Only `true` or `false` is accepted |
| `EMAIL_FROM`, `EMAIL_PROVIDER`, `EMAIL_API_KEY` | **secret** / server | all | App emails (invitations, alerts) through the provider's HTTPS API. The only adapter built is `resend`. When any of the three is missing nothing is sent |
| `THREADS_*`, `X_*`, `PINTEREST_*`, `REDDIT_*`, `WHATSAPP_CONFIG_ID`, `LINKEDIN_PAGES_CLIENT_ID`, `LINKEDIN_PAGES_CLIENT_SECRET` | **secret** / server | — | Accepted by `config/env.ts` but **used by no code**: these platforms have no adapter. Leave them empty |
| `SOCIAL_API_BASE_URL_OVERRIDE` | server | tests only | Sends every adapter call to the mock platform server. Validation refuses it when `VERCEL_ENV=production` |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | **secret** | — | Accepted by `config/env.ts`; not used by any code yet (see section 11) |

Rules:
- In Vercel, add every secret with type **Secret** (write-only). Set separate values for **Production** and **Preview**.
- Environment variable changes apply only to **new** deployments: redeploy after changing one.
- Total size limit is 64 KB per deployment.
- `npx vercel env pull .env.local` can fetch Development values for local work. Never commit `.env.local`.
- `config/env.ts` is the only server module that reads `process.env`. `instrumentation.ts` validates it when a server instance starts (not during `next build`): a malformed variable stops the server with a message that names the variable and never shows its value. Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are required to start; every secret is optional at start and the code that needs it fails with an error naming the variable (`requireEnv`). In production the server logs a warning at start when `SUPABASE_SECRET_KEY`, `TOKEN_ENCRYPTION_KEYS` or `CRON_SECRET` is missing, or `NEXT_PUBLIC_APP_URL` is not set.
- `CRON_SECRET` must be at least 32 characters. `TOKEN_ENCRYPTION_ACTIVE_VERSION` must name a key present in `TOKEN_ENCRYPTION_KEYS`.

## 5. GitHub integration

1. Create the repository. Default branch `main`; integration branch `develop`.
2. Branch protection on `main` and `develop`: pull request required, CI must pass, no force pushes.
3. Enable secret scanning and push protection.
4. Repository secrets for the migration workflow:

| Secret | Use |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | CLI authentication |
| `STAGING_PROJECT_ID`, `STAGING_DB_PASSWORD` | `supabase link` + `db push` on `develop` |
| `PRODUCTION_PROJECT_ID`, `PRODUCTION_DB_PASSWORD` | `supabase link` + `db push` on `main` |

5. Workflows:
   - `ci.yml` — **exists** (never run on GitHub yet). On every pull request and on pushes to `main` and `develop` it runs two jobs: (a) lint, typecheck, unit tests, build; (b) start the local database, `supabase db reset`, the pgTAP suite, and a check that `types/database.types.ts` matches the schema. It does **not** run the integration tests or the end-to-end tests.
   - `e2e.yml` — **not created**. End-to-end and integration tests run only on a developer machine today.
   - `db-migrate.yml` — **not created**. It would run `supabase link` + `supabase db push` against the hosted projects, which needs approval. Until it exists, migrations reach a hosted project only by a person running `npx supabase db push`.

Branch flow: `feature/*` → pull request → `develop` (staging) → pull request → `main` (production).

## 6. Vercel project setup

1. Import the GitHub repository in Vercel. Framework preset: Next.js. Root directory: repository root. Build and install commands: defaults.
2. Production branch: `main`.
3. Node.js version: current LTS (20.9 or later).
4. Fluid compute: on (default). Function maximum duration on Pro: leave the project default; cron routes set `maxDuration = 300` in code.
5. Function region: the same region as the Supabase project, to keep database round trips short.
6. Add environment variables (section 4) for Production and Preview.
7. Assign a fixed domain to the `develop` branch for staging (for example `staging.example.com`).
8. Deployment Protection: keep Standard Protection so preview URLs need Vercel login. Webhooks and OAuth callbacks from platforms cannot pass that login, so register **staging's fixed domain** (which you exclude from protection or protect by other means) with the platforms, not random preview URLs.
9. Skew Protection (Pro): enable. It keeps open browser tabs working across a deploy, which matters because Server Action IDs change with each build.
10. Firewall: add rate-limit rules for `/login`, `/register`, `/forgot-password`. Do **not** apply challenge actions to `/api/cron/*` or `/api/webhooks/*`.

## 7. Database migration workflow

Built today: the developer steps and the pull-request check (`ci.yml`). Not built: the two `supabase db push` steps (`db-migrate.yml`, section 5).

```
developer                       CI                              Supabase
────────                        ──                              ────────
supabase migration new x
edit SQL (table + RLS + tests)
supabase db reset   (local)
npm run test:db
npm run db:types   → commit
open pull request  ───────────► db reset + pgTAP + types check
merge to develop   ───────────► supabase db push ─────────────► staging
verify on staging
merge to main      ───────────► supabase db push ─────────────► production
                                then Vercel deploys the app
```

Rules:
- **Migrations run before the new application code goes live.** Therefore every migration must be backward compatible with the code that is currently running (expand first, contract later):
  1. Release 1: add the new column or table (nullable or with default). Old code ignores it.
  2. Release 2: code starts using it; backfill if needed.
  3. Release 3: remove the old column.
- Never edit an applied migration. Never change the production schema in the dashboard. If an emergency fix was made by hand, capture it at once with `supabase db diff` into a migration.
- Long operations on big tables (index creation) use `create index concurrently` in their own migration.
- Destructive migrations need a second reviewer and a fresh backup.
- If Supabase Branching is enabled (paid, per branch-hour), each pull request gets its own database branch and the Vercel integration points that preview deployment at it. This is optional; the default is a shared staging project.

## 8. Cron configuration

### 8.1 Primary: Supabase Cron

Created by the migration `20261129101100_cron_jobs.sql`. Each job calls one helper function:

```sql
select cron.schedule('publish-due-posts', '* * * * *',
  $$select private.invoke_cron_route('/api/cron/publish')$$);
```

`private.invoke_cron_route(path)` reads `app_base_url` and `cron_secret` from Vault each time, and sends `net.http_post` to `<app_base_url><path>` with `Authorization: Bearer <cron_secret>`, an empty JSON body and a 5-second timeout. When either secret is missing or empty, or the base URL is not `http(s)`, it sends nothing and returns null: on a database without the Vault secrets every job is a no-op. It accepts only paths of the form `/api/cron/<name>`.

All seven routes exist. Each verifies the bearer secret in constant time (401 otherwise), answers `202 {"accepted":true,"runId":"<uuid>"}` at once, runs the job in `after()` and records a heartbeat (`lib/cron/run-job.ts`). Each exports `maxDuration = 300` and accepts both `POST` (Supabase Cron) and `GET` (Vercel Cron).

| Job name | Schedule (UTC) | Route |
|---|---|---|
| `publish-due-posts` | `* * * * *` | `/api/cron/publish` |
| `run-automations` | `* * * * *` | `/api/cron/run-automations` |
| `sync-engagement` | `*/5 * * * *` | `/api/cron/sync-engagement` |
| `refresh-tokens` | `7 * * * *` | `/api/cron/refresh-tokens` |
| `sync-analytics` | `23 * * * *` | `/api/cron/sync-analytics` |
| `train-predictions` | `0 3 * * *` | `/api/cron/train-predictions` |
| `cleanup` | `0 4 * * *` | `/api/cron/cleanup` |

Facts to keep in mind:
- Supabase recommends at most 8 jobs running at the same time and each under 10 minutes. These jobs only send an HTTP request, so each finishes in milliseconds.
- `cron.job_run_details` is not cleaned automatically; the `cleanup` job deletes rows older than 7 days (and old `net._http_response` rows) through `run_retention_cleanup`.
- `pg_net` is asynchronous. A timeout in `net._http_response` does not mean the app failed; the route answers `202` quickly and works afterwards. Use the app's own heartbeat table (`private.job_heartbeats`, read by owners and admins through the `get_job_health` function) to judge job health.
- The staging project's Vault points at the staging domain. Preview deployments never receive cron calls.
- The decrypted secret is visible in `net.http_request_queue` to roles that can log in to the database while a request waits. Limit database logins to project owners and use this secret for nothing else.

### 8.2 Safety net: Vercel Cron (Pro)

This is the content of the committed `vercel.json`:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "crons": [
    { "path": "/api/cron/publish", "schedule": "*/5 * * * *" }
  ]
}
```

- Vercel calls the path with `GET` on the **production** deployment only, with `Authorization: Bearer <CRON_SECRET>`, in UTC, with user agent `vercel-cron/1.0`.
- Vercel does not retry failed runs, and runs can be missed or duplicated. The route is idempotent, so this is safe.
- Vercel labels Cron Jobs a legacy feature that will move to "Schedules" (beta on research date). When that migration is announced, move this single entry; the primary trigger is unaffected.
- On Hobby, a schedule more frequent than once a day fails the deployment: remove this block when deploying to a Hobby account for testing.

### 8.3 Rotating `CRON_SECRET`

1. Set `CRON_SECRET_PREVIOUS` = current value, `CRON_SECRET` = new value in Vercel. Redeploy.
2. Update the Vault secret: `select vault.update_secret(<id>, '<new value>');`
3. After one hour, remove `CRON_SECRET_PREVIOUS` and redeploy.

## 9. Production deployment (first launch)

### 9.1 What a first deployment still needs

Nothing below has been done. Items marked (approval) need a decision by the product owner before anyone starts.

| # | Needed | Notes |
|---|---|---|
| 1 | Approval to deploy and to pay for Vercel Pro and Supabase Pro (approval) | Section 1 |
| 2 | Apply the 18 migrations to the hosted Supabase project | It has no schema today. By hand with `npx supabase link` + `npx supabase db push`, or create `db-migrate.yml` first (approval) |
| 3 | Hosted Supabase configuration | All of section 3: keys, URL allow-list, email templates, custom SMTP, Vault secrets `app_base_url` and `cron_secret` |
| 4 | Vercel project, environment variables, domain | Sections 4, 6 and 10 |
| 5 | Platform developer apps and credentials: Meta (Facebook, Instagram), LinkedIn, Google (YouTube) | No adapter has been run against a real platform. The differences found against the official documentation, and the items still marked UNVERIFIED, are in `SOCIAL_API_INTEGRATIONS.md`; each must be tested with a real app on staging before customers use it |
| 6 | AI provider API key and model IDs | The Anthropic adapter is covered by unit tests in which `fetch` is always a mock; no real call has been made |
| 7 | Email provider (`resend` is the only adapter) and sending domain | Invitations and alert emails are not sent without it |
| 8 | CAPTCHA provider and widget | Not built (section 3, step 7) |
| 9 | Content-Security-Policy | Built (static, no nonce; allows inline scripts). Nothing to configure: it reads `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_APP_URL` at build time. See `SECURITY_ARCHITECTURE.md` section 9 |
| 10 | Vercel Firewall rate-limit rules | Not configured (section 6, step 10) |
| 11 | Run CI on GitHub for the first time; create `e2e.yml` | `ci.yml` has never run there |
| 12 | Monitoring, alerts, drills | Sections 12 and 13.5 |
| 13 | Legal review of the privacy, terms and data-deletion pages | The pages exist; their text has not been reviewed |

### 9.2 Launch steps

1. Supabase production project configured (section 3).
2. `main` contains the release commit; CI is green.
3. Migrations applied (by `db-migrate.yml` once it exists, otherwise by hand with `npx supabase db push`); confirm with `npx supabase migration list`.
4. Seed production data that is part of the product (plans) through its data migration.
5. Vercel production environment variables set; production deployment built.
6. Custom domain attached and verified (section 10).
7. Vault secrets created with the production domain; cron jobs present (`select jobname, schedule, active from cron.job;`).
8. Platform developer apps: production redirect URIs, webhook URLs, data-deletion URL, privacy and terms URLs; switch approved permissions to live.
9. Smoke test on production with an internal workspace: register → workspace → connect one account → schedule a post two minutes ahead → confirm it is published once → comment sync → disconnect.
10. Check job heartbeats for all seven jobs.
11. Enable monitoring and alerts (section 12).
12. Announce.

## 10. Domain configuration

1. In Vercel → Project → Domains, add the domain (for example `app.example.com`).
2. DNS: subdomain → CNAME to the value Vercel shows; apex domain → the A record Vercel shows, or use Vercel nameservers. Add `www` and redirect it if you serve the apex.
3. Wait for the certificate (automatic).
4. Update `NEXT_PUBLIC_APP_URL`, Supabase Site URL and redirect URLs, the Vault `app_base_url`, and every platform app's redirect, webhook and policy URLs. Redeploy.
5. Email: set SPF and DKIM records for the SMTP provider's sending domain.

Changing the domain later means repeating step 4 everywhere. Keep the list of platform apps in the release checklist.

## 11. Preview deployments

- Every push to a branch creates a preview with its own URL. Pull requests get a comment with the link.
- Previews use Preview environment variables → the staging Supabase project and non-production platform apps.
- Because OAuth providers require exact redirect URIs, social connection flows are tested on the fixed staging domain. Feature previews are for everything else.
- Supabase Auth email links work on previews because the wildcard redirect URL is on the staging allow-list.
- Preview data is shared staging data: do not put real customer data there.
- E2E against a preview URL is **not built**. `playwright.config.ts` accepts `PLAYWRIGHT_BASE_URL`, but the specs depend on the local seed data and the mock platform server, and nothing sends Vercel's automation bypass secret. Today the end-to-end tests run only against a local production build.

## 12. Production monitoring

Plan only: no monitoring or alert is configured. What exists in the code: `GET /api/health` (answers `{"status":"ok"}` with `Cache-Control: no-store`, no database call), job heartbeats with a job health panel (on the audit-log settings page) and a publisher health panel (on the calendar page), the attempt history in `publishing_attempts`, and `onRequestError` logging in `instrumentation.ts`. There is no cron route that checks heartbeats and emails admins about a missed job (the seven routes are listed in section 8.1). Platform quota counters and alerts: not verified in this pass. The rows below are the plan.

| Signal | Tool | Alert when |
|---|---|---|
| Uptime | External uptime check on `GET /api/health` | Down for 2 checks |
| Job heartbeats | App table + a small admin view; optional scheduled check that emails admins | `publish` has no successful run for 5 minutes; any other job misses 2 scheduled runs |
| Publishing failures | Query on `publishing_attempts` | Failure rate above a threshold in 15 minutes; any `needs_verification` older than 1 hour |
| Queue depth | Count of due jobs not yet claimed | More than a threshold for 5 minutes |
| Server errors | Vercel Observability; `onRequestError` logs | Error rate spike after a deploy |
| Web Vitals | Vercel Speed Insights | LCP or INP regress beyond targets |
| Database | Supabase reports: CPU, connections, slow queries, disk | Sustained high usage; disk above 80% |
| Auth | Supabase Auth logs | Spike in failed sign-ins |
| Platform quotas | Counters in the app (YouTube units, X spend) | 80% of a daily quota or of a workspace spend cap |
| Token health | Count of accounts in `needs_reauth` | Sudden jump (may mean a platform app problem) |
| Platform version sunsets | Unit test + calendar reminder | 60 days before a version end date |

Log retention is short on Vercel (Pro: 1 day for runtime logs; 30 days with Observability Plus) and 7 days on Supabase Pro. Anything needed for support lives in database tables. For longer log history, configure a log drain (Vercel Pro and above).

## 13. Rollback strategy

### 13.1 Application

- **Vercel Instant Rollback** points production back to an earlier deployment without rebuilding. On Pro, any earlier production deployment can be chosen (Hobby: only the previous one).
- A rollback also restores that deployment's environment variable values and cron definitions, and turns off automatic domain assignment for new pushes. After fixing the problem, re-enable by promoting the new deployment (`vercel promote` or the dashboard).
- Because migrations are backward compatible (section 7), the previous application version keeps working with the current schema. This is the reason for the expand-and-contract rule.

### 13.2 Database

- Prefer a **forward fix**: a new migration that corrects the problem.
- A bad migration that only added objects can be reverted by a new migration that drops them.
- Data damage: restore from the daily backup or Point-in-Time Recovery to a **new** project or branch, verify, then copy the needed rows back. A full in-place restore loses everything written after the backup and is the last resort.
- Before any risky migration: confirm a recent backup exists and note the time.

### 13.3 Publishing safety switch

- An environment flag `PUBLISHING_PAUSED=true` makes `/api/cron/publish` claim nothing (built; covered by an integration test). Use it when a platform incident or a bug could cause wrong posts. Jobs stay `pending` and run after the flag is removed (subject to the missed-window rule). Like every environment variable it takes effect only on a new deployment.
- A single platform can be switched off with `ENABLED_PLATFORMS`.

### 13.4 Secrets

- Suspected leak of a platform app secret: rotate at the platform, update Vercel, redeploy.
- Suspected leak of the encryption key or database contents: add a new key version, re-encrypt, and if tokens themselves may be exposed, force reconnect for all accounts and revoke at the platforms.
- Suspected leak of the Supabase secret key: create a new secret key, update Vercel, redeploy, delete the old key.

### 13.5 Drills

Run on staging before launch and once per quarter: application rollback and promote; restore a backup to a new project; rotate `CRON_SECRET`; rotate an encryption key version.

## 14. Release checklist (short form)

- [ ] CI green on the release commit; release gate in `TESTING_STRATEGY.md` passed.
- [ ] Migrations reviewed for backward compatibility; backup time noted.
- [ ] New environment variables added in Vercel (Production and Preview) and in `.env.example`.
- [ ] Platform app settings updated if URLs or permissions changed.
- [ ] Deployed to staging; manual platform checks done.
- [ ] Merged to `main`; migrations applied; deployment healthy.
- [ ] Smoke test on production.
- [ ] Heartbeats green; error rate normal for 30 minutes.
- [ ] Release notes written.

## 15. Official references used

| Topic | URL |
|---|---|
| Vercel Cron Jobs | https://vercel.com/docs/cron-jobs |
| Vercel Cron usage and pricing | https://vercel.com/docs/cron-jobs/usage-and-pricing |
| Managing Vercel cron jobs | https://vercel.com/docs/cron-jobs/manage-cron-jobs |
| Vercel Schedules | https://vercel.com/docs/schedules |
| Vercel function limits | https://vercel.com/docs/functions/limitations |
| Vercel function duration | https://vercel.com/docs/functions/configuring-functions/duration |
| Vercel environment variables | https://vercel.com/docs/environment-variables |
| Vercel Git integration | https://vercel.com/docs/git |
| Vercel Instant Rollback | https://vercel.com/docs/instant-rollback |
| Promoting a deployment | https://vercel.com/docs/deployments/promoting-a-deployment |
| Skew Protection | https://vercel.com/docs/skew-protection |
| Deployment Protection | https://vercel.com/docs/deployment-protection |
| Adding a domain | https://vercel.com/docs/domains/working-with-domains/add-a-domain |
| Runtime logs | https://vercel.com/docs/logs/runtime |
| Vercel WAF pricing and limits | https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing |
| Vercel terms | https://vercel.com/legal/terms |
| Supabase pricing and plan limits | https://supabase.com/pricing |
| Supabase CLI getting started | https://supabase.com/docs/guides/local-development/cli/getting-started |
| Supabase managing environments | https://supabase.com/docs/guides/deployment/managing-environments |
| Supabase Branching | https://supabase.com/docs/guides/deployment/branching |
| Supabase production checklist | https://supabase.com/docs/guides/deployment/going-into-prod |
| Supabase redirect URLs | https://supabase.com/docs/guides/auth/redirect-urls |
| Supabase SMTP | https://supabase.com/docs/guides/auth/auth-smtp |
| Supabase Cron | https://supabase.com/docs/guides/cron |
| Supabase Vault | https://supabase.com/docs/guides/database/vault |
| Supabase file limits | https://supabase.com/docs/guides/storage/uploads/file-limits |
