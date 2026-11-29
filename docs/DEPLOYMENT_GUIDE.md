# SocialFlow AI — Deployment Guide

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Limits and prices were read from official pages on 2026-11-28 and can change. Check the linked pages before you commit to a plan.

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

Prerequisites: Node.js 20.9 or later (current LTS recommended), npm, Git, Docker Desktop (needed by the Supabase CLI).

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

# 3. Apply migrations and seed data
npx supabase db reset

# 4. Environment file
cp .env.example .env.local
#    Fill NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY
#    from the output of `npx supabase status`.
#    Generate local secrets:
#      node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

# 5. Generate database types and run
npm run db:types
npm run dev
```

Notes:
- Email confirmation is off by default in the local stack; turn it on in `supabase/config.toml` so local behaviour matches production.
- Local cron: `pg_cron` runs in the local database, but it cannot reach `localhost:3000` from inside Docker without `host.docker.internal`. For daily work, trigger jobs by hand:
  `curl -X POST http://localhost:3000/api/cron/publish -H "Authorization: Bearer $CRON_SECRET"`.
- Social platforms need a public HTTPS redirect URL. Test OAuth and webhooks on a preview deployment, or through a tunnel to `localhost` registered as a development redirect URI.

## 3. Supabase configuration (staging and production)

Do these steps once per project.

1. **Create the project** in the region closest to most users. Save the database password in a password manager.
2. **API keys:** use the new keys. Copy the **publishable** key (`sb_publishable_…`) and create a **secret** key (`sb_secret_…`). Disable the legacy `anon` and `service_role` keys once nothing uses them (they are scheduled for deprecation in early 2027).
3. **Data API:** exposed schemas = `public` only. Keep `private` unexposed.
4. **Auth → URL configuration:**
   - Site URL: the environment's app URL.
   - Redirect URLs: production — exact URLs (`https://app.example.com/auth/confirm`, `/auth/callback`). Staging — add `https://*-<vercel-team-slug>.vercel.app/**` for previews. Local — `http://localhost:3000/**`.
5. **Auth → Email:** enable confirmation. Replace templates with the files in `supabase/templates/` (they use the `token_hash` link to `/auth/confirm`).
6. **Auth → SMTP:** configure a custom SMTP provider. The built-in sender allows 2 emails per hour to team addresses only and is not for production.
7. **Auth → Security:** enable CAPTCHA, leaked-password protection, minimum password length 10. Review rate limits.
8. **Auth → Providers:** enable only the OAuth login providers you will list in `NEXT_PUBLIC_AUTH_PROVIDERS`.
9. **Storage:** buckets are created by migration (`media` private, `avatars` public). Set the global file size limit to match the largest plan.
10. **Extensions:** `pg_cron`, `pg_net`, `pgtap` (tests) are enabled by migration.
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
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL_DEFAULT`, `AI_MODEL_FAST` | **secret** / server | all | |
| `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `META_GRAPH_VERSION` | **secret** / server | per environment | One Meta app per environment is recommended |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | **secret** | per environment | Instagram Login |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | **secret** | per environment | Tier 2 |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_API_VERSION` | **secret** / server | per environment | |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | **secret** | per environment | YouTube |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | **secret** | per environment | Tier 2 |
| `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET` | **secret** | per environment | Tier 2 |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USER_AGENT` | **secret** / server | per environment | Tier 3 |
| `ENABLED_PLATFORMS` | server | all | Comma list; controls feature flags |
| `PUBLISH_BATCH_SIZE`, `PUBLISH_TIME_BUDGET_SECONDS` | server | all | Optional tuning |
| `PUBLISHING_PAUSED` | server | all | Incident switch (section 13.3) |
| `EMAIL_FROM`, `EMAIL_PROVIDER`, `EMAIL_API_KEY` | **secret** / server | all | App emails (invitations, alerts) through the provider's HTTPS API |
| `WHATSAPP_CONFIG_ID`, `LINKEDIN_PAGES_CLIENT_ID`, `LINKEDIN_PAGES_CLIENT_SECRET` | **secret** / server | per environment | Later tiers |

Rules:
- In Vercel, add every secret with type **Secret** (write-only). Set separate values for **Production** and **Preview**.
- Environment variable changes apply only to **new** deployments: redeploy after changing one.
- Total size limit is 64 KB per deployment.
- `npx vercel env pull .env.local` can fetch Development values for local work. Never commit `.env.local`.
- `src/config/env.ts` validates everything at startup. A missing or malformed variable fails the build or the first request with a clear message, not a mystery later.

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

5. Workflows (see `PROJECT_FOLDER_STRUCTURE.md`): `ci.yml`, `e2e.yml`, `db-migrate.yml`.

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

Created by the migration `cron_jobs.sql`. Shape of each job:

```sql
select cron.schedule(
  'publish-due-posts',
  '* * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'app_base_url')
               || '/api/cron/publish',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' ||
                   (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
               ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 5000
  );
  $$
);
```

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
- `cron.job_run_details` is not cleaned automatically; the `cleanup` route deletes old rows.
- `pg_net` is asynchronous. A timeout in `net._http_response` does not mean the app failed; the route answers `202` quickly and works afterwards. Use the app's own heartbeat table to judge job health.
- The staging project's Vault points at the staging domain. Preview deployments never receive cron calls.
- The decrypted secret is visible in `net.http_request_queue` to roles that can log in to the database while a request waits. Limit database logins to project owners and use this secret for nothing else.

### 8.2 Safety net: Vercel Cron (Pro)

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

1. Supabase production project configured (section 3).
2. `main` contains the release commit; CI is green.
3. Migrations applied by `db-migrate.yml`; confirm with `npx supabase migration list`.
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
- E2E runs against the preview URL using Vercel's automation bypass secret to pass Deployment Protection.

## 12. Production monitoring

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

- An environment flag `PUBLISHING_PAUSED=true` makes `/api/cron/publish` claim nothing. Use it when a platform incident or a bug could cause wrong posts. Jobs stay `pending` and run after the flag is removed (subject to the missed-window rule).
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
