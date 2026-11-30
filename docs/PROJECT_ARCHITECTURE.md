# SocialFlow AI — Project Architecture

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28. Versions and limits below were read from official documentation on that date.
> Updated 2026-11-30 to describe the application as built. The code is the source of truth; where the built behaviour differs from the original design, this document states the built behaviour and the reason. Nothing has been deployed yet (see `DEPLOYMENT_GUIDE.md`), so statements about Vercel and hosted Supabase describe the intended setup, not a running one.
> The project has no `src/` directory: `app/`, `components/`, `features/`, `lib/`, `config/`, `types/`, `proxy.ts` and `instrumentation.ts` are at the repository root.

## 1. Technology baseline

| Layer | Choice | Version on research date | Notes |
|---|---|---|---|
| Framework | Next.js App Router | 16.4 (pin **16.4.5 or later**; `package.json` pins 16.4.6) | 16.4.5 fixes a high-severity cross-tenant cache disclosure. Turbopack is the default bundler. `typedRoutes` is on, so every internal link goes through `lib/constants/routes.ts`. |
| UI runtime | React | 19.3 | Server Components, `useActionState`, `useOptimistic`, `useFormStatus`. |
| Language | TypeScript | 5.x, `strict` | Minimum for Next.js 16 is 5.1. |
| Node.js | 20.9 or later | Use the current LTS on Vercel. |
| Styling | Tailwind CSS | 4.3 | CSS-first config (`@theme` in `app/globals.css`). Wired through the `@tailwindcss/turbopack` loader in `next.config.ts`; there is no `postcss.config.mjs` and no `tailwind.config.*`. |
| Database, Auth, Storage, Realtime | Supabase Cloud | Postgres 15+ | `@supabase/supabase-js` + `@supabase/ssr`. The Supabase CLI configuration is `supabase/config.jsonc`. |
| Hosting | Vercel | Fluid compute | **Pro plan for production** (the Hobby plan is for non-commercial use only). |
| Validation | Zod | 4.x | Schema validation for every input. Small, TypeScript-only library. |
| Lint | ESLint flat config | `eslint.config.mjs` | `next lint` no longer exists; the script is `eslint`. |
| Tests | Vitest, Playwright, pgTAP (through `supabase test db`) | — | See `TESTING_STRATEGY.md`. |

Not used, by decision of the brief: Express, NestJS, Python, Redis, a separate backend service, a separate Vite app, UI component frameworks.

## 2. System overview

```mermaid
flowchart LR
    subgraph Browser
      UI[React Client Components]
    end

    subgraph Vercel["Vercel — Next.js 16"]
      PX[proxy.ts<br/>session refresh + optimistic redirect]
      RSC[Server Components<br/>read data]
      SA[Server Actions<br/>mutations]
      RH[Route Handlers<br/>OAuth callbacks, webhooks, cron]
      LIB[lib: DAL, social adapters, AI adapters,<br/>encryption, prediction]
    end

    subgraph Supabase["Supabase Cloud"]
      AUTH[Auth]
      DB[(PostgreSQL + RLS)]
      ST[Storage]
      RT[Realtime Broadcast]
      CRON[pg_cron + pg_net]
      VAULT[Vault<br/>cron secret only]
    end

    EXT[Social platform APIs]
    AI[AI provider API]

    UI -->|navigation| PX --> RSC
    UI -->|form actions| SA
    UI -->|direct upload, signed URL| ST
    RT -->|live updates| UI
    RSC --> LIB
    SA --> LIB
    RH --> LIB
    LIB -->|user session client: RLS applies| DB
    LIB -->|admin client: server-only jobs| DB
    LIB --> AUTH
    LIB --> EXT
    LIB --> AI
    EXT -->|webhooks| RH
    CRON -->|HTTPS + secret, every minute| RH
    VAULT --> CRON
```

**One codebase, three kinds of server entry points:**

| Entry point | Used for | Not used for |
|---|---|---|
| **Server Components** | Reading data for pages | Mutations |
| **Server Actions** (`'use server'`) | Every mutation started from our own UI | Anything called by a third party |
| **Route Handlers** (`route.ts`) | OAuth callbacks, platform webhooks, cron triggers, file export downloads, the health check | Normal UI mutations (use Server Actions) |

Route Handlers that exist: `/auth/callback`, `/auth/confirm`, `/api/social/[platform]/callback`, `/api/webhooks/[platform]`, `/api/webhooks/meta/data-deletion`, the seven `/api/cron/*` routes of section 6.5, `/api/exports/analytics`, and `/api/health` (answers `{ status: "ok" }` with no database call).

This split is the rule that prevents duplicate patterns: there is no internal REST API mirrored by Server Actions.

## 3. Request and data flow rules

### 3.1 Rendering and caching

- `cacheComponents: true`, `partialPrefetching: true` and `typedRoutes: true` in `next.config.ts`.
- With Cache Components **nothing is cached implicitly**. Runtime data must be read inside a `<Suspense>` boundary.
- **Tenant data is never cached with `'use cache'`.** All workspace data is read fresh on the server for each request. Reason: every byte is per-user and per-role, and a cache key mistake becomes a data leak between tenants.
- `'use cache'` is allowed only for public, non-tenant data. **As built, no file uses `'use cache'` at all**: the marketing pages take their text from `features/marketing/content.ts` and carry no cache directive.
- After a mutation, a Server Action calls `refresh()` or `revalidatePath()` for the affected route so the page shows the new state.
- `cookies()`, `headers()`, `params` and `searchParams` are async and must be awaited.
- **`connection()` in the server Supabase client.** `lib/supabase/server.ts` awaits `cookies()` and then `connection()` before it creates the client. Reason (from the code comment): reading the session uses the clock and the network, which Next.js does not allow while it prerenders a prefetch; cookies are available there, the rest is not. `connection()` defers everything that follows to the real request. `/api/health` calls `connection()` for a related reason: without it the handler would be prerendered at build time and a dead server could still look alive.
- **The root layout stays static.** The theme is not read from the cookie on the server. `app/layout.tsx` puts a small inline script (`THEME_INIT_SCRIPT` in `lib/utils/theme.ts`) in `<head>`; it reads the `theme` cookie in the browser and sets the `dark` class on `<html>` before first paint. `<html>` has `suppressHydrationWarning` because the server markup and the hydrated markup differ there by design. This script is a fixed string with no user input and is the one allowed use of `dangerouslySetInnerHTML`.
- **Skip link.** `components/layout/skip-link.tsx` is the first focusable element of every page. It is a Client Component: Next.js keeps the page it navigated away from in the document, hidden, so two elements can carry the `main-content` id at once and a plain `#main-content` link could go to the hidden one. The click handler moves focus to the main area that is actually visible. Without JavaScript the plain `href` still works for the single-page case.
- **Typed routes.** Because `typedRoutes` is on, hrefs are not written as strings. `lib/constants/routes.ts` exports `routes.*` (for example `routes.workspace(slug).post(id)`), and pages, actions, notifications and workers build every internal path with it.

### 3.2 Data Access Layer (DAL)

The official Next.js auth guide recommends a Data Access Layer. SocialFlow follows it.

```
lib/dal/
├── session.ts        # getSession(): verified claims (getClaims), cached per render with React cache(); requireSession()
├── workspace.ts      # lookupWorkspace(slug), requireWorkspace(slug), requireWorkspacePermission(slug, permission),
│                     # authorizeAction(slug, permission), requirePermission(ctx, permission)
└── permissions.ts    # Role, Permission, can(role, permission)
features/<feature>/queries.ts    # read functions, call the DAL first, return DTOs
features/<feature>/actions.ts    # Server Actions, call the DAL first
```

Rules:
1. Every file in `lib/dal`, `lib/social`, `lib/ai`, `lib/security`, and every `queries.ts` starts with `import 'server-only'`. (Exceptions as built: pure, client-safe modules such as `lib/prediction/**`, `lib/automations/definition.ts`, `conditions.ts`, `constants.ts` and `schedule.ts` have no server-only import, because the browser uses the same schemas and constants.)
2. Pages and queries begin with `requireWorkspace(slug)` (redirects to `/login` when signed out, `notFound()` when the caller is not an active member) or `requireWorkspacePermission(slug, permission)`. Server Actions begin with `authorizeAction(slug, permission)`, which does session → membership → permission and returns an `ActionResult` failure (`UNAUTHENTICATED`, `NOT_FOUND`, `FORBIDDEN`) instead of redirecting or throwing. `requirePermission(ctx, permission)` is the throwing variant for code that already holds a context.
3. Queries return plain DTO objects with only the fields the UI needs. Database rows are not passed to Client Components.
4. Authorization is checked close to the data, **not** in layouts (layouts do not re-run on navigation) and **not** only in `proxy.ts`.
5. React `cache()` de-duplicates inside one Server Component render. It does not de-duplicate inside Server Actions or Route Handlers, so those call `getSession()` once and pass the context down.
6. "Not a member" and "does not exist" give the same answer (`not_found`), so a response never reveals which workspaces exist.

### 3.3 Supabase clients

| File | Function | Key | Used by | RLS |
|---|---|---|---|---|
| `lib/supabase/client.ts` | `createClient()` → `createBrowserClient` | Publishable | Client Components (Realtime, direct Storage upload) | Applies |
| `lib/supabase/server.ts` | `createClient()` → `await cookies()`, `await connection()`, then `createServerClient` with `cookies: { getAll, setAll }` | Publishable + user cookies | Server Components, Server Actions, user-facing Route Handlers | Applies |
| `lib/supabase/proxy.ts` | `updateSession(request)` → `{ response, userId }` | Publishable + user cookies | `proxy.ts` only | Applies |
| `lib/supabase/admin.ts` | `createAdminClient()` | **Secret** | Cron jobs, webhooks, OAuth token storage, audit logging, notifications, AI usage | **Bypassed** |

- A new client is created for every request. Never a module-level singleton on the server (Fluid compute shares instances between requests).
- `admin.ts` starts with `import 'server-only'`. An ESLint `no-restricted-imports` rule (`eslint.config.mjs`) allows it only inside `lib/**`, `app/api/**` and `features/**/worker.ts` (test files are exempt). The same file enforces the other import boundaries: `lib/` never imports `features/`, `components/` or `app/`; a feature imports another feature only through its `queries.ts`, `types.ts` or `components/`.
- Because the admin client bypasses RLS, every function that uses it takes an explicit `workspaceId` and filters by it.
- Supabase now issues `sb_publishable_…` and `sb_secret_…` keys. The legacy `anon` and `service_role` keys are being deprecated in early 2027, so this project uses only the new keys.

## 4. Authentication and authorization

### 4.1 Session handling (verified against the current Supabase guide)

- Next.js 16 renamed `middleware.ts` to **`proxy.ts`**. The project has no `src/` folder, so the file is `proxy.ts` at the repository root, exporting `proxy(request)` and a `config.matcher`. It runs on the Node.js runtime.
- `proxy.ts` calls `updateSession(request)`, which creates a server client bound to the request cookies and calls **`supabase.auth.getClaims()`**. This refreshes the token when needed and writes the new cookies (and the no-cache headers that come with them) to the response.
- Trust rule from Supabase: use `getClaims()` to protect pages and data. **Never trust `getSession()` in server code.** `getUser()` is used only when fresh user-record data is needed (it makes a network call to the Auth server).
- `proxy.ts` only does an **optimistic** redirect, in both directions: no valid claims on `/w/…`, `/onboarding`, `/workspaces` or `/invite/…` → redirect to `/login?next=<path>`; a signed-in user on `/login`, `/register` or `/forgot-password` → redirect to `/workspaces`. Refreshed auth cookies are copied onto the redirect. It never queries the database.
- The real check happens in the DAL on every read and every mutation.

Matcher: all paths except `_next/static`, `_next/image`, `favicon.ico`, static files (`svg`, `png`, `jpg`, `jpeg`, `gif`, `webp`, `ico`, `txt`, `xml`, `woff2`), `/api/webhooks/*`, `/api/cron/*` (those authenticate by signature or secret, not by cookie) and `/api/health`.

### 4.2 Flows

All of these are in `features/auth/actions.ts` (password change for a signed-in user is `changePasswordAction` in `features/settings/actions.ts`).

| Flow | Implementation |
|---|---|
| Sign-up | Server Action `signUpAction` → `supabase.auth.signUp({ email, password, options: { emailRedirectTo: '<app url>/auth/confirm', data: { full_name } } })`. Always ends on "check your inbox" (does not reveal whether the address exists). `resendVerificationAction` sends the email again. |
| Email verification | Email template link (`supabase/templates/confirmation.html`) → Route Handler `app/auth/confirm/route.ts` calls `verifyOtp({ type, token_hash })` then redirects. |
| Login | Server Action `signInAction` → `signInWithPassword`. Generic error message. |
| Forgot password | `requestPasswordResetAction` → `resetPasswordForEmail`. Link returns through `/auth/confirm?type=recovery` → `/reset-password` → `updatePasswordAction` → `updateUser({ password })`. |
| OAuth login (optional) | Shown only when `NEXT_PUBLIC_AUTH_PROVIDERS` lists the provider. `signInWithOAuthAction` → `signInWithOAuth` → `app/auth/callback/route.ts` calls `exchangeCodeForSession(code)`. Not verified against a real provider: no provider is configured in the local stack. |
| Sign-out | `signOutAction` → `signOut()` → redirect to `/login`. |
| MFA | **Not built.** `getSession()` already returns the `aal` claim, but nothing enrols a factor or enforces a level. |

Supabase project settings required for a hosted project: custom SMTP (the built-in sender is limited to 2 emails per hour and is not for production), redirect URL allow-list (`http://localhost:3000/**`, the production domain, and `https://*-<team-slug>.vercel.app/**` for previews), leaked-password protection. **CAPTCHA is not built:** the auth schemas accept an optional `captchaToken` and pass it through to Supabase Auth, but no page renders a CAPTCHA widget, so no token is ever sent.

`next` and `redirect_to` parameters are accepted only when they are relative paths starting with a single `/`.

### 4.3 Workspaces and roles

- A user can belong to many workspaces. The active workspace is part of the URL: `/w/[workspaceSlug]/...`. This makes links shareable, lets two tabs use two workspaces, and means the server never guesses the tenant from hidden state.
- Roles: `owner`, `admin`, `editor`, `contributor`, `viewer`. The permission matrix is in `SECURITY_ARCHITECTURE.md`.
- Three enforcement layers, from outside to inside:
  1. UI (`PermissionGate` in `components/shared`) hides what the role cannot do — convenience only.
  2. Server Actions call `authorizeAction(slug, permission)`; Route Handlers and workers that already hold a context call `can()` / `requirePermission()` — the main check.
  3. PostgreSQL RLS and `security definer` functions — the safety net that holds even if application code has a bug.

## 5. Module map

`features/<name>/` holds everything specific to one module. Shared building blocks are in `components/` and `lib/`. Full tree: `PROJECT_FOLDER_STRUCTURE.md`. Module requirements: `PROJECT_REQUIREMENTS.md`.

Feature folders that exist: `accounts`, `ai-replies`, `ai-studio`, `analytics`, `audit`, `auth`, `automations`, `billing`, `comments`, `dashboard`, `engagement` (shared ingest, sync and webhook processing for comments and inbox), `inbox`, `maintenance` (the cleanup job), `marketing`, `media`, `notifications`, `posts`, `predictions`, `profile`, `scheduler`, `settings`, `shell`, `team`, `workspaces`.

```mermaid
flowchart TD
    AUTHM[Auth + Profile] --> WS[Workspaces, Team, Roles]
    WS --> ACC[Social Accounts]
    WS --> MEDIA[Media Library]
    ACC --> COMP[Composer]
    MEDIA --> COMP
    COMP --> SCHED[Scheduler + Publishing]
    SCHED --> DASH[Dashboard]
    ACC --> ENG[Comments + Inbox]
    COMP --> AIS[AI Studio]
    ENG --> AIS
    ENG --> AUTO[Automations]
    AIS --> AUTO
    SCHED --> AN[Analytics]
    AN --> PRED[Predictions]
    WS --> SUB[Plans + Usage]
    ALL[All modules] --> NOTIF[Notifications]
    ALL --> AUDIT[Audit Logs]
```

## 6. Post scheduling and publishing

### 6.1 Constraints found in research

| Fact | Consequence |
|---|---|
| Vercel has no persistent process. | Work must be done in short function runs that are started from outside. |
| Vercel Cron on **Hobby** runs at most once per day, with up to 59 minutes of drift. On **Pro** it can run every minute. | Vercel Cron on Hobby cannot publish posts on time. |
| Vercel Cron is now called a **legacy feature** that will be migrated to "Schedules" (beta). | Do not make it the only trigger. |
| Vercel does not retry failed cron runs, and runs can be missed, duplicated or overlap. | The job must be idempotent and must reconcile. |
| Function duration with Fluid compute: 300 s (Hobby and Pro default), up to 800 s on Pro. | One run handles a small batch and stops before the limit. |
| Supabase Cron (`pg_cron`) can run every minute (even every few seconds) and `pg_net` can call an HTTPS URL. | The database can be the clock. |
| `pg_net` default timeout is 2 seconds and it only supports JSON POST. | The endpoint must answer quickly and do the work after responding. |

### 6.2 Alternatives compared

| Option | Good | Bad | Verdict |
|---|---|---|---|
| A. Vercel Cron only | Simplest setup | Hobby: once a day. Legacy feature. No retries | Rejected as the only trigger |
| B. Supabase Cron → `pg_net` → Next.js route | Every minute on any plan. Schedule lives in a migration. Database is the single source of truth | Shared secret is briefly visible in `net.http_request_queue` to database login roles | **Chosen as the primary trigger** |
| C. Supabase Edge Functions as workers | Runs near the database | Second runtime (Deno) and a second place for adapter code; breaks the "Next.js is the backend" rule | Rejected |
| D. Supabase Queues (`pgmq`) | Durable queue with visibility timeout | Extra concept; a status column with `for update skip locked` gives the same guarantee for this workload | Not needed in v1; noted as an option for automations at scale |
| E. Platform-native scheduling | Publishing survives our outage | Only Facebook Pages and YouTube support it; edits and cancellation become platform-specific | Not used in v1 |

**Final design: B as the primary trigger, plus A as a safety net on the Pro plan.** Both call the same idempotent endpoint, so double triggering is harmless.

### 6.3 Flow

```mermaid
sequenceDiagram
    participant PG as Supabase pg_cron (every minute)
    participant RH as /api/cron/publish (Vercel)
    participant DB as PostgreSQL
    participant AD as Social adapter
    participant PF as Platform API

    PG->>RH: POST + Authorization: Bearer CRON_SECRET (pg_net)
    RH->>RH: verify secret (constant-time)
    RH-->>PG: 202 { accepted: true, runId } (immediately)
    Note over RH: work continues inside after(), with a heartbeat row
    RH->>DB: fail_missed_publish_jobs (reconciliation)
    RH->>DB: claim_due_publish_jobs(batch, worker_id, lock_seconds)
    DB-->>RH: jobs now 'processing', locked
    loop each job, until time budget is used
        RH->>DB: insert publishing_attempts (status 'started') BEFORE the platform call
        RH->>AD: publish(ctx, input, platform_state)
        AD->>PF: API calls
        PF-->>AD: result
        alt done
            RH->>DB: complete_publish_job → variant 'published', external id saved
        else continue (multi-step)
            RH->>DB: continue_publish_job → platform_state saved, 'retry_wait', next_attempt_at soon
        else retryable error
            RH->>DB: fail_publish_job → 'retry_wait', next_attempt_at = backoff
        else permanent error or attempts used up
            RH->>DB: fail_publish_job → 'failed' + notification
        else no answer after sending (unknown outcome)
            RH->>AD: findRecentPost (verify at once)
            RH->>DB: found → complete_publish_job; not found → mark_publish_job_needs_verification
        end
        RH->>DB: finish the publishing_attempts row (written last)
    end
```

The publisher is `features/scheduler/worker.ts` (`runPublishDuePosts`). The Route Handler `app/api/cron/publish/route.ts` is three lines around `handleCronRequest` from `lib/cron/run-job.ts`, which every cron route shares: verify the secret → answer `202` → run the job in `after()` → write a `private.job_heartbeats` row at start and finish.

### 6.4 Design details

**Scheduled records.** Scheduling a post calls the database function `schedule_post`, which creates one `scheduled_posts` row per variant with `status = 'pending'` and `next_attempt_at = scheduled_at`. "Publish now" (`publishNowAction`) is the same path with `scheduled_at = now()`; it then calls `schedulePublishRun()`, which starts the same `runPublishDuePosts` in `after()` once the response is sent. "Retry" and "Retry" after verification do the same. So there is one publishing code path, and the action answers before publishing has finished; the page follows the status over Realtime.

**What may be scheduled (as built).** `schedulePostAction` and `publishNowAction` accept a post only in status `draft` or `approved`. In a workspace with `approval_required`, a `draft` is refused (`FORBIDDEN`): only an approved post can be scheduled or published. The stored post is validated against every target platform's limits first, and a post with validation errors is never queued. The plan limit `max_scheduled_posts_per_month` is checked in the action and again inside `schedule_post`; one call counts as one scheduled post, and cancelling before any attempt gives the allowance back.

**Timezone management.**
- Stored: `scheduled_at timestamptz` (UTC instant) plus `timezone text` (IANA name the user chose).
- Conversion from "local date + time + zone" to the UTC instant happens on the **server** with the built-in `Intl` API (and `Temporal` where the runtime provides it). No date library is installed for this.
- Daylight-saving edge cases: a local time that does not exist (spring forward) is rejected with a message; a local time that happens twice (fall back) uses the first occurrence and the confirmation screen shows the exact UTC offset.
- The calendar always renders in the workspace timezone and shows the zone name.
- Scheduling in the past is rejected. The minimum lead time is 2 minutes.

**Due-job selection (atomic claim).** The core of `private.claim_due_publish_jobs` as built (migration `20261129101000_scheduling.sql`; the full function also validates its arguments, moves the claimed variants to `publishing` and recomputes `posts.status`):

```sql
  with due as (
    select sp.id
    from public.scheduled_posts sp
    join public.social_accounts sa on sa.id = sp.social_account_id
    where (
            (sp.status in ('pending', 'retry_wait') and sp.next_attempt_at <= now())
            or (sp.status = 'processing' and sp.lock_expires_at < now())   -- reclaim stuck jobs
          )
      and sa.status not in ('needs_reauth', 'disconnected')                -- account pause
    order by sp.next_attempt_at
    limit p_batch_size
    for update of sp skip locked
  ),
  claimed as (
    update public.scheduled_posts sp
    set status = 'processing',
        locked_by = p_worker_id,
        locked_at = now(),
        lock_expires_at = now() + make_interval(secs => p_lock_seconds),
        attempt_count = sp.attempt_count + 1
    from due
    where sp.id = due.id
    returning sp.id
  )
```

`for update of sp skip locked` means two runs that overlap never receive the same job. The partial index on (`next_attempt_at`) for due statuses keeps this query fast. The worker functions live in the `private` schema; the secret-key client calls them through `public` wrappers of the same name that only `service_role` may execute. The other worker functions are `complete_publish_job`, `fail_publish_job`, `continue_publish_job`, `mark_publish_job_needs_verification`, `release_publish_jobs` and `fail_missed_publish_jobs`.

**Cron invocation and authentication.**
- `pg_cron` jobs (migration `20261129101100_cron_jobs.sql`) call `private.invoke_cron_route('/api/cron/…')`, which does `net.http_post(url, headers, body, timeout_milliseconds := 5000)`. The base URL and the secret are read from Supabase Vault (`app_base_url`, `cron_secret`) each time a job runs, so they are not written in the migration file. **Until both Vault secrets exist, every job is a no-op** — this is the state of a fresh local stack, so locally the cron routes run only when something calls them (the tests call the job functions directly).
- The header is `Authorization: Bearer <CRON_SECRET>` — the same format Vercel Cron uses, so the route has one check for both triggers.
- `lib/security/cron-auth.ts` compares the secret in constant time (both sides are reduced to a fixed-length HMAC, then `crypto.timingSafeEqual`), accepts `CRON_SECRET_PREVIOUS` during rotation, and rejects everything when no secret is configured. Anything else gets `401 { error: "unauthorized" }`. Each route exports `POST` (pg_net) and `GET` (Vercel Cron).
- Known limitation from the Supabase docs: the secret is readable in `net.http_request_queue` by roles that can log in to the database while the request waits. Mitigation: this secret is used for nothing else, database login is limited to the project owners, and it is rotated on a schedule.
- Safety net on Vercel Pro: `vercel.json` cron `*/5 * * * *` → `GET /api/cron/publish`. This is the only Vercel cron entry.

**Execution inside function limits.**
- The route returns `202` at once and runs the batch in `after()` (stable in Next.js; it shares the function's time limit).
- `export const maxDuration = 300`.
- Time budget: the worker stops taking new jobs after 240 seconds (`PUBLISH_TIME_BUDGET_SECONDS`). Unstarted jobs are released with `release_publish_jobs` (back to `pending`, or `retry_wait` when they had been tried before; the claim's attempt count is taken back).
- **"Publish now" and "Retry" use a shorter budget:** they run in `after()` of a user's request, so they take new jobs for at most 45 seconds (`INTERACTIVE_TIME_BUDGET_MS`). Anything left is picked up by the next cron run.
- Batch size 10 per run by default (`PUBLISH_BATCH_SIZE`), processed with a small concurrency limit (3) and never two jobs for the same social account at the same time (`runJobPool`).
- Lock length 360 seconds (longer than `maxDuration`), so a job is reclaimed only when its worker is certainly dead.
- `PUBLISHING_PAUSED` stops the whole publisher: a run does nothing and reports `paused: true`.
- Multi-step publishes are **resumable**: the adapter returns `{ kind: 'continue', state, retryAfterSeconds }`, the state is saved in `platform_state`, and a later run continues. Resuming does not count as an attempt. A publish that is still not finished after 120 steps (`MAX_CONTINUE_STEPS`) is stopped and sent to `needs_verification`, because the platform holds something half-made and a retry could duplicate it.
- Media is handed to adapters as signed Storage URLs created by the worker for paths under `<workspace id>/` only. All adapters require `https` media URLs, so media publishing cannot be exercised against the local stack (see `SOCIAL_API_INTEGRATIONS.md`).

**Idempotency and duplicate prevention.** Checked for every job in this order (`publishJob` in `features/scheduler/worker.ts`):
1. One active job per variant (partial unique index) and atomic claim with `skip locked`.
2. `post_variants.external_post_id` is already set → the job is closed as completed without calling the platform.
3. An earlier attempt row recorded an external post id but the job row was not closed → the job is closed from that row, without publishing again.
4. An earlier attempt has no recorded outcome (the worker died after it may have sent) → verification, never a blind retry.
5. The adapter reports `unknown_outcome` (the request was sent and no answer arrived) → verification, never a blind retry.
6. Multi-step state is saved after every step, so a retry continues instead of starting again (no second container, no second upload).
7. Platforms' own idempotency features are used where they exist.

**The ordering rule that makes this crash-safe.** The `publishing_attempts` row is inserted with status `started` directly **before** the platform call; after the call the job state is written first and the attempt row is finished last. An attempt without an outcome therefore always means "may have been sent". If the `started` row cannot be written, the worker does not publish at all and tries again a minute later.

**Unknown outcome rule (as built).** The outcome is unknown when (a) a reclaimed job has an unfinished attempt, or (b) a request that creates something public got no answer (network failure or timeout), or (c) such a request was answered with **HTTP 502 or 504**. A gateway answered in case (c), so the platform itself may have processed the request; it is treated like "no answer" instead of a retryable server error. In cases (b) and (c) verification happens **immediately in the same run**, not on a later reclaim: the adapter's `findRecentPost()` looks for a matching post created since the first attempt (minus two minutes for clock differences). If found, it is recorded as published. If the adapter has no `findRecentPost`, the platform cannot be queried, or nothing is found, the job stops in `needs_verification` and the user is asked to check and choose "Mark as published" or "Retry" (`resolveVerificationAction` → `resolve_variant_verification`). The system does not guess, because a duplicate public post is worse than a late one.

**Retry handling.**

| Error category | Retry? | Delay |
|---|---|---|
| `network`, `platform` | Yes | 1 min, 5 min, 15 min, 60 min (with ±20% jitter) |
| `rate_limit`, `quota` | Yes | Until the reset time reported by the platform (minimum 1 min; 15 min when the platform reported none) |
| `media` | Yes, up to 3 | 2 min, 10 min, 30 min |
| `auth` | No | Account → `needs_reauth`; job → `failed`; user notified |
| `validation` | No | Job → `failed` with the reason |
| `unknown` | Once | 5 min |

`max_attempts` defaults to 5; no category retries once it is reached. Resuming a multi-step publish (`continue`) does not count as a failed attempt. When the platform's own wait (`Retry-After`, reset time) is longer than the schedule above, the platform's wait is used. The schedule is `lib/utils/retry.ts`; `lib/social/publish-outcome.ts` turns an adapter error into `retryable`, `permanent` or `unknown_outcome`. A failure during preparation (token, input, media URL) can never be "unknown", because nothing was sent.

**Failed publishing logs.** Every try writes one `publishing_attempts` row: trigger (`cron`, `publish_now`, `manual_retry`), category, platform error code, HTTP status, duration, and a redacted request and response summary. A verification writes its own row. A finished row cannot be updated (database trigger). The post detail page shows this history in plain language.

**Terminal failure (dead-letter) handling.** There is no separate dead-letter table. A job with `status = 'failed'` *is* the dead letter: it is never picked up again automatically, it carries its full attempt history, and the user can press "Retry" (`retryVariantAction` → `retry_post_variant`, which creates a fresh job with a new idempotency key). Jobs waiting in `needs_verification` are shown the same way on the post.

**Reconciliation.** Each run first calls `fail_missed_publish_jobs`: jobs still `pending` whose `scheduled_at` is more than 24 hours in the past are marked `failed` with category `missed_window`, instead of being published very late without asking. Only `pending` jobs are affected; a job in `retry_wait` keeps its retries. The threshold is read from `workspaces.settings.missed_window_hours` when that key holds a number, else 24 hours. Nothing in the application writes that key (no action or screen sets it), so in practice the threshold is 24 hours. Stuck `processing` jobs are reclaimed by the claim itself.

**Account pause.** When an account is `needs_reauth` or `disconnected`, its jobs are not claimed (join on account status in the claim function). They resume after reconnect if still inside the window.

**User notifications.** A notification row is created for: published (in-app only, follows the user's setting), partially published, failed, needs verification, account needs reconnect, and job missed its window (the last five also ask for an email). Recipients are the job's creator and the post's author, plus owners and admins for everything except "published". Notifications use `dedupe_key` so a retry storm produces one notification; "needs reconnect" uses the same key as the token-refresh job, so one reconnect episode gives one notification. Each outcome is also written to `activity_logs` and handed to the automation engine (`post_published` / `post_failed`).

**External rate limits (partly built).** Before publishing, the worker reads `social_accounts.metadata.rate` (`{ remaining, resetAt }`); when `remaining` is 0 and the reset is still ahead, the job waits until the reset without calling the platform. **Nothing in the built code writes `metadata.rate`.** `parseMetaUsageHeaders` in `lib/social/meta-shared/graph.ts` reads Meta's usage headers but has no caller outside tests. So in practice the pre-check never triggers, and a rate limit is handled only after the platform answers with one (`rate_limit` / `quota` in the retry table).

### 6.5 All scheduled jobs

All are `pg_cron` → `pg_net` → Route Handler, all go through `handleCronRequest` (same secret check, `202 { accepted: true, runId }`, work in `after()`, heartbeat row), all have `maxDuration = 300`, all are safe to run twice.

| Route | pg_cron job name | Schedule (UTC) | Purpose |
|---|---|---|---|
| `/api/cron/publish` | `publish-due-posts` | every minute | Publish due posts |
| `/api/cron/run-automations` | `run-automations` | every minute | Enqueue due schedule triggers, close interrupted runs, finish runs whose approval was decided, run queued automation runs |
| `/api/cron/sync-engagement` | `sync-engagement` | every 5 minutes | Retry stored `webhook_events`, poll comments and conversations, label comment sentiment, expire AI reply suggestions that can no longer be approved |
| `/api/cron/refresh-tokens` | `refresh-tokens` | hourly at :07 | Refresh tokens that expire soon; flag accounts that need reconnect |
| `/api/cron/sync-analytics` | `sync-analytics` | hourly at :23 | Pull metrics for accounts and recent posts that are due |
| `/api/cron/train-predictions` | `train-predictions` | daily 03:00 | Fill in actual results, retrain and evaluate models |
| `/api/cron/cleanup` | `cleanup` | daily 04:00 | Retention rules from `DATABASE_SCHEMA.md`, files of deleted media, abandoned uploads |

Seven jobs stays inside Supabase's guidance of at most 8 concurrent cron jobs. The cleanup job does **not** hard-delete workspaces 30 days after they were deleted (stated in `features/maintenance/worker.ts`).

## 7. Social integration layer

Described in `SOCIAL_API_INTEGRATIONS.md`. Summary of the architectural rules:

- One folder per platform under `lib/social/<platform>/`, each implementing the `SocialAdapter` interface. Built: `facebook`, `instagram`, `linkedin`, `youtube` (plus `meta-shared` for the Graph API code the two Meta adapters share). No other platform has an adapter.
- The rest of the app reaches adapters only through `getAdapter(platform)` from `registry.ts`.
- Capabilities are declared by each adapter (`lib/social/capabilities.ts`) and drive both UI and validation.
- Tokens are loaded and decrypted in exactly one module (`oauth/tokens.ts`).
- Each platform is behind a feature flag in `config/platforms.ts` and is enabled per environment.
- `lib/social/http.ts` is the only place adapters call `fetch`. It never retries (the scheduler owns retries) and, when `SOCIAL_API_BASE_URL_OVERRIDE` is set (tests only), sends every call to the mock platform server in `tests/helpers/mock-platform/`.

**Connect flow (OAuth platforms):**
1. Server Action `startConnectAction` checks the `accounts.connect` permission, the rate limit (10 starts per hour per user) and the plan limit, creates a random `state`, stores its hash in `oauth_states` with a 10-minute expiry, and redirects to the platform. PKCE is supported by the state code but **used by none of the four platforms** (`PLATFORM_USES_PKCE` is `false` for all): it is not documented for their server-side web flows. See `SOCIAL_API_INTEGRATIONS.md`.
2. Platform redirects to `/api/social/[platform]/callback?code&state`.
3. The Route Handler checks, in this order: the platform is enabled → session → the single-use `state` bound to this user and platform → membership and permission in the workspace the state was created for (the workspace comes only from the consumed state row) → code exchange → save. With one connectable account it is saved at once (`connectAccounts`: plan limit, then encrypt and store). Redirects carry a short result code only.
4. When the platform returns several Pages or channels, nothing is saved yet: the token set waits encrypted on the `oauth_states` row and the user picks accounts on a selection screen. `completeAccountSelectionAction` saves the chosen ones; `cancelAccountSelectionAction` throws the pending tokens away.

**Webhooks:** `/api/webhooks/[platform]` (`POST`) reads the raw body with `await request.text()` (bodies over 2,000,000 characters get `413`), verifies the signature in the adapter (wrong signature → `401`, nothing stored), parses, stores the events in `webhook_events` (duplicates store nothing), returns `200 { received: true }`, and processes them in `after()`. If storing fails it answers `503` so the platform delivers again. Failed events are retried by `sync-engagement` with a back-off. `GET` answers each platform's subscription handshake. `/api/webhooks/meta/data-deletion` is a separate route for Meta's data-deletion callback. No webhook has been received from a real platform (no platform app exists yet); the routes are covered by unit and integration tests with the mock platform.

## 8. AI architecture

### 8.1 Provider adapter

```
lib/ai/
├── types.ts            # AIProvider interface, result types, AI_GENERATION_KINDS, AI_CREDIT_COSTS
├── registry.ts         # getAIProvider() from AI_PROVIDER env; getAIAvailability() (never throws)
├── providers/
│   ├── anthropic.ts    # default adapter (plain fetch, no SDK dependency)
│   └── fake.ts         # synthetic provider for tests and local development
├── prompts/            # versioned prompt builders: caption.v1, hashtags.v1, rewrite.v1, repurpose.v1,
│                       # ideas.v1, campaign.v1, reply.v1, sentiment.v1 (+ shared.ts)
├── features.ts         # one function per AI feature: validate → prompt → provider → schema → guardrails
├── schemas.ts          # Zod schemas for inputs and structured outputs
├── structured.ts       # Zod → JSON Schema for the provider, parsing of structured output
├── guardrails.ts       # input limits, output checks, platform length and hashtag checks
├── errors.ts           # AIError (codes), AINotConfiguredError
└── usage.ts            # credits (atomic consume / refund), ai_generations logging
```

```ts
export interface AIProvider {
  readonly name: string;
  /** The configured model ID for a tier. Used to log a call that failed before it answered. */
  modelFor(tier: AIModelTier): string;                       // tier: "default" | "fast"
  generateText(input: AITextInput): Promise<AITextResult>;   // { system, prompt, maxOutputTokens, temperature?, tier? }
  generateObject<T>(input: AIObjectInput<T>): Promise<AIObjectResult<T>>; // { system, prompt, schema, maxOutputTokens, tier? }
}
```

Additions to the interface compared with the original design:
- `modelFor(tier)` and a `tier` field on both inputs (`default` reads `AI_MODEL_DEFAULT`, `fast` reads `AI_MODEL_FAST`, which falls back to the default model).
- Every result carries `provider`, `model` (as reported by the provider), `usage` (`inputTokens` / `outputTokens`, `null` when not reported, never estimated), `latencyMs`, `finishReason` (`stop`, `length`, `other`) and the provider's `requestId`. Object results also carry `repaired` (the first output was malformed and one repair request fixed it). These are stored on `ai_generations` (`latency_ms`, `finish_reason`, `provider_request_id`, `repaired`).
- A refusal is not a finish reason: providers throw `AIError('refused')`.

Other facts as built:
- The provider and model come from server environment variables (`AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL_DEFAULT`, `AI_MODEL_FAST`). The key is never sent to the browser and never has a `NEXT_PUBLIC_` prefix. A new provider object is built per call; the key is not kept in module state.
- The default adapter targets the Anthropic Messages API with plain `fetch` (**no SDK was added**, so there is no new dependency). Model IDs are configuration, not code. It sends no sampling parameters: `temperature` stays in the interface but the adapter does not send it, because the current API version rejects sampling parameters (comment in `providers/anthropic.ts`). Structured output uses a JSON Schema format and is validated again with Zod.
- **Fake provider** (`AI_PROVIDER=fake`): calls no model and no network; fills the requested shape with deterministic placeholder text marked `FAKE AI OUTPUT`. `getAIProvider()` refuses it when `VERCEL_ENV` is `production`. Pages label its results as placeholder output (`synthetic: true`). All automated tests of AI features use it. **The Anthropic adapter has not been called against the real API** (no key is configured); it is covered only by unit tests with a stubbed `fetch`.
- Features call `getAIProvider()`; nothing outside `providers/` knows which provider is behind it.

### 8.2 AI features

| Feature | Model tier | Output | Notes |
|---|---|---|---|
| Caption generation | default | 3 variants, each within the target platform's length limit | Inputs: topic, tone, platform, optional brand voice notes |
| Hashtag suggestions | fast | List of hashtags with a short reason | Respects platform limits (for example Instagram 30). No claims about hashtag "reach" — the model has no such data |
| Content rewriting | fast | Rewritten text | Modes: shorter, longer, more formal, friendlier, fix grammar |
| Content repurposing | default | One variant per chosen platform | Uses each platform's limits from the capability matrix |
| Comment sentiment analysis | fast | `positive` / `neutral` / `negative` + score from −1 to 1 | Runs at the end of the `sync-engagement` job, up to 25 comments of one workspace per call; stored on `comments`. A comment the model left out stays unlabelled (never stored as neutral) |
| AI reply suggestions | default | Draft reply | Always a suggestion; see approval workflow |
| Content idea generation | default | List of ideas with format and angle | Optionally uses the texts (no metrics) of the workspace's five best posts of the last 90 days as background, only when the caller also holds `analytics.read` |
| AI campaign generation | default | A dated series of **draft** post texts | Two steps: `generateCampaignAction` returns a plan and creates no post; after the user confirms, `createCampaignDraftsAction` stores the drafts as posts in status `draft`. The posting dates are computed in code (`planCampaignDates`), never by the model. Nothing is scheduled |
| Performance prediction | — | — | Not an LLM feature. See section 9 |

The model tier of each feature is the `tier` field its prompt builder returns (`lib/ai/prompts/*.v1.ts`); the table matches the code.

Server Actions as built (`features/ai-studio/actions.ts`): `generateCaptionsAction`, `suggestHashtagsAction`, `rewriteContentAction`, `repurposeContentAction`, `generateIdeasAction`, `generateCampaignAction`, `createDraftFromAiAction`, `createCampaignDraftsAction`. Reply drafts are in `features/ai-replies/actions.ts`.

**Credits.** `AI_CREDIT_COSTS` in `lib/ai/types.ts`: every user-requested kind (`caption`, `hashtags`, `rewrite`, `repurpose`, `ideas`, `campaign`, `reply`) costs 1 credit. **`sentiment` costs 0**: it runs in the background during engagement sync, not on a user's request. Sentiment calls are still logged in `ai_generations`. The monthly limit is `ai_credits_per_month` in the plan; a plan whose limits cannot be read gives 0 credits, never unlimited AI.

### 8.3 Safety and cost controls

- Every user-requested AI call goes through one wrapper, `runAi` in `features/ai-studio/run-ai.ts`, in this order: session → membership → `ai.use` (+ extra permissions of the action) → Zod validation (length caps) → rate limit (20 per minute per user) → availability check (no credit is touched when AI is switched off) → server-side reads the call needs → **credits checked and taken in one database transaction** (`consume_ai_credits` locks the workspace's counter, so parallel requests cannot spend past the limit) → feature function → `ai_generations` row (`succeeded`, `blocked` or `failed`) → **refund when the call failed**. Nothing is charged unless a result is returned.
- User content and fetched comments are passed as clearly delimited **data**, and the system prompt tells the model that text inside those blocks is not instructions. Output is always treated as untrusted text: it is rendered as plain text (never as HTML) and checked by the guardrails (length, hashtag count, HTML). Output cut off at the token limit is reported as `truncated`, not shown.
- AI output is never published by the AI call itself. It lands in the composer, in draft posts, or in the approval queue.
- Timeouts (60 seconds per attempt) and one retry on transient provider errors (network, 408, 409, 429, 5xx); a timeout is not retried because the user is already waiting. A provider outage gives a friendly error for that one request; the rest of the app is unaffected. When AI is not configured, pages disable the AI buttons with a message.
- No customer content is sent to the AI provider except what the user submits for that request. This is stated in the privacy policy.
- The workspace and user that are charged and logged come from the verified membership, never from the request input.

### 8.4 Human approval workflow for public replies and messages

```mermaid
stateDiagram-v2
    [*] --> pending_approval: AI draft created (manual or automation)
    pending_approval --> approved: reviewer approves (may edit)
    pending_approval --> rejected: reviewer rejects
    pending_approval --> expired: reply window closed
    approved --> sent: adapter sends
    approved --> failed: platform error
    sent --> [*]
    rejected --> [*]
    expired --> [*]
    failed --> [*]
```

Lifecycle as built (`features/ai-replies/actions.ts` and `worker.ts`):

- **Create.** `suggestReplyAction` goes through `runAi` (needs `ai.use` and `engagement.read`), reads the comment or the last inbound message of the conversation under RLS, and stores the draft in `ai_reply_suggestions` as `pending_approval`. It sends nothing. For a conversation whose reply window is already closed no draft is made (a draft that could never be sent is not worth a credit). A new draft for the same target closes an older waiting one as `expired`: only the newest draft can be approved.
- **Approve.** `approveSuggestionAction` needs the **`engagement.approve_ai_reply`** permission (not `engagement.reply`). The reviewer may edit the text (`final_text`). The status moves to `approved` through an update with the reviewer's own session, only from `pending_approval`; the database guard stamps `reviewed_by`. The approval is audited (`ai_reply.approved`, without the text), then `sendApprovedSuggestion` sends through the platform adapter and the row ends as `sent` or `failed`. If two reviewers act at once, the second gets `CONFLICT` and nothing is sent twice.
- **Reject.** `rejectSuggestionAction` (same permission) closes the draft as `rejected`. Audited.
- **Send rule.** `sendApprovedSuggestion` is the only place an AI-written reply reaches a platform, and it refuses any row that is not `approved` with a reviewer. There is no auto-send path for AI drafts.
- **Expire.** A suggestion for a direct message carries `expires_at` = the end of the platform's reply window; a comment suggestion has none. The `sync-engagement` job (`expireSuggestions`) closes waiting suggestions whose window passed, whose comment was deleted, or whose target was answered by hand after the draft was written — all end as `expired`. Approval also checks the expiry and the comment at that moment.
- **`failed` is final.** A failed suggestion is not retried; the reviewer asks for a new draft.

Automations:
- Default for every workspace and every automation: **approval required**. An automation step that would reply publicly or send a direct message creates an `ai_reply_suggestions` row (linked by `automation_run_id`) and the run stops in `waiting_approval`; the engine finishes the run after a person decided.
- **AI drafts made by an automation always go to approval**, even when the workflow has the auto-send opt-in.
- Auto-send without approval is an explicit, per-workflow opt-in (`automations.enable_auto_send`, owners and admins) with a required per-day cap and an audit log entry written by the database function. As built it applies **only to fixed-text reply steps** and **only on Facebook and Instagram** (`AUTO_SEND_PLATFORMS`); LinkedIn and YouTube are left out until their policies are re-checked, and X has no adapter at all. It follows each platform's messaging window. Details in section 10.

## 9. Prediction engine

### 9.1 Principles

1. Predictions use only the workspace's **own historical data** from `analytics_snapshots`.
2. Everything is TypeScript running in a Route Handler. No Python, no external ML service.
3. If there is not enough data, the product says "Not enough data yet" and shows no numbers.
4. Every prediction shows a range, the sample size behind it, and the measured error of the model. Quality numbers are **measured** on held-out data, never estimated or invented.
5. Predictions are estimates of correlation, not promises. The UI says "Estimate".

### 9.2 Targets

| Target | Definition |
|---|---|
| Expected impressions (or views) | Metric value 7 days after publishing. Uses `views` where the snapshot has no `impressions`. |
| Expected likes, expected comments | Same 7-day point |
| Expected engagement rate | The `engagement_rate` stored with the 7-day snapshot (computed by the analytics sync, `features/analytics/engagement-rate.ts`) |
| High-engagement probability | Chance that the post lands above the 75th percentile of that account's engagement rate over the last 90 days |
| Best posting time | Weekday × hour cells ranked by typical engagement rate |

**The "7-day point" as built:** the first post snapshot in `analytics_snapshots` dated from day 7 to day 10 after publishing (the sync measures older posts once a day, so a 3-day grace is allowed). A post without such a snapshot is left out of training; nothing is filled in. A metric the platform did not report is `null`, never 0.

### 9.3 Version 1: baseline bucket model

The arithmetic is `lib/prediction/**` (pure functions: no I/O, no clock, no randomness; the clock is passed in). `features/predictions/worker.ts` reads rows, calls it and stores the result.

Features, all known before publishing: weekday, hour bucket (eight 3-hour buckets, in the workspace timezone), media type (none, image, video, carousel), text-length bucket (none, up to 80, up to 280, longer), has link, hashtag-count bucket (0, 1–3, 4–10, 11+), platform.

Method per social account:
1. Take posts from the last 180 days that have a 7-day metric.
2. Work on `log(1 + metric)` because social metrics are heavily skewed.
3. Account baseline = median of the transformed values.
4. For each feature value, compute the difference between the **median of that bucket** and the baseline, **shrunk toward zero** when the bucket has few posts: `effect = n / (n + k) × (bucket median − baseline)` with `k = 10`. Small buckets therefore change the estimate very little.
   *Changed from the original design, which used the bucket mean.* Reason (comment in `baseline.ts`): comparing a bucket **mean** with the account **median** gives every bucket of a skewed account the same spurious positive effect, and seven features would add it seven times.
5. Prediction = baseline + sum of the effects for the post's features, converted back from log scale. A feature value never seen in training adds 0.
6. Range = the 10th and 90th percentile of held-out residuals, applied around the prediction. **The residuals come from rolling-origin fits inside the training data**: the oldest 40% is the first training set and the rest is predicted in four blocks, each by a model fitted only on the posts before it, so no post is predicted by a model that saw it or anything published after it. With fewer than 10 held-out residuals there is no range (`null`), and the range is widened to include the estimate if all residuals fall on one side.
7. High-engagement probability = for each feature value, the share of historical posts with that value that were above the threshold, smoothed with a Beta prior centred on the account-wide rate; the per-feature shares are combined as log-odds differences from that rate. It needs at least 8 rated posts in the last 90 days to measure the threshold.
8. Best time = a 7 × 24 grid using the same shrunk median estimate per weekday × hour cell. Cells with fewer than 3 posts are "no data" (`null`), not zero.

Minimum data: **30 published posts with 7-day metrics** on that account (and 30 per target: a target that fewer than 30 posts reported has no model). Below that, `prediction_models.status = 'insufficient_data'` with empty parameters and evaluation, and `predictDraftAction` answers `{ status: "insufficient_data", required, available }` with no other number.

Confidence label (derived, not invented): `high` when the training sample is at least 150 and the model beats the naive baseline by at least 15%; `medium` when the sample is at least 60 and it beats the baseline; otherwise `low`. "Beats the baseline" has the strict meaning defined in 9.4, so a model that is ahead only by chance is always `low`.

### 9.4 Evaluation

Run by `/api/cron/train-predictions` each night (`runTrainPredictions`):

1. **Time-based split:** train on the oldest 80% of posts, test on the newest 20%. No random shuffling (that would leak the future into the past).
2. Metrics stored in `prediction_models.evaluation`, per target and summarised for the primary target (the first of impressions, likes, comments, engagement rate that could be evaluated):
   - MAE and **median** absolute percentage error (posts whose real value is 0 are left out of the percentage),
   - the same for the **naive baseline** ("always predict the account median"),
   - interval coverage (how often the real value fell inside the 10–90% range; target about 80%),
   - `improvement` = `1 − mae / baseline_mae`, and the paired t statistic `improvement_t`,
   - Brier score for the high-engagement probability, and the Brier score of always answering the account-wide rate.
3. **"Beats the baseline" needs two things:** a positive improvement **and** a one-sided paired t-test at 95% on the per-post reduction in absolute error. Reason (comment in `evaluate.ts`): on pure noise the model is ahead by luck about half of the time, so a smaller error alone is not enough. If the model does not beat the baseline, `shows_reliable_effect` is false and the UI states that timing and format show no reliable effect for this account yet.
4. **Promotion rule:** a new version becomes `active` only if it is not worse than the current one on held-out error. The two versions were tested on different posts, so the comparison uses the error **relative to the naive baseline of each test set (`mae / baseline_mae`)**, which stays comparable when the account grows; the absolute MAE is used only when a relative error is undefined. A first model, or one whose primary target differs from the previous one, is promoted. Every new version is first stored as `retired`; the database function `promote_prediction_model` then retires the active version and activates the new one in one transaction, so an account never has two active versions and never none. A version that is not promoted stays `retired`.
5. **Stale models are retired.** When an account drops below 30 measured posts inside the 180-day window (its data aged out), its active model is retired and an `insufficient_data` row is written (or the existing one refreshed, so no new version is added every night). A model is not left answering from data that no longer exists.
6. **No copy when nothing changed:** if the training sample size and date range equal the newest stored version, the run stores nothing for that account.
7. **Live tracking:** each successful `predictDraftAction` stores a `prediction_results` row. From seven days after a predicted post is published, the job writes the real numbers into `prediction_results.actual` (it stops waiting after 30 days). The Predictions page reads these rows.

A failure of one account is logged and counted; the other accounts go on. The job stops starting new accounts after 240 seconds.

**Verified with:** unit tests on synthetic data (`lib/prediction/*.test.ts`, `features/predictions/*.test.ts`) and an integration test against the local database (`tests/integration/predictions-train.test.ts`). No model has been trained on real platform data, because no real account has been connected.

### 9.5 Improvement path inside the stack

| Step | What | Still TypeScript? |
|---|---|---|
| v1 | Baseline bucket model (above) | Yes, plain arithmetic |
| v2 | Ridge regression on one-hot features (closed-form solution on small matrices) and logistic regression for the probability | Yes, a small in-house linear algebra module with unit tests |
| v3 | Add text features derived by the AI adapter (topic label, hook type) as extra categorical features | Yes |
| v4 | Pooled model across a workspace's accounts for cold start | Yes |

Each step ships only if the nightly evaluation shows it beats the previous version on held-out data.

**Only v1 is built.** v2, v3 and v4 are plans; `model_type` is always `baseline_bucket`.

## 10. Automation workflows

Code: `lib/automations/**` (definition schema, condition evaluator, schedule, event hook, limits — mostly pure) and `features/automations/**` (`engine.ts` decisions without I/O, `executors.ts` one function per action, `worker.ts` Supabase and platform side, `capability.ts`, `dry-run.ts`, `actions.ts`).

**Storage (changed from the original design).** A workflow is **trigger → conditions → actions**, but it is not one `definition` jsonb. `automation_workflows` keeps it in four columns: `trigger_type`, `trigger_config`, `conditions`, `actions`, plus `definition_version` (incremented on every change of the steps). `definitionToColumns` / `definitionFromColumns` convert. What the columns are used for: the event hook finds matching workflows with a plain filter on `trigger_type`, and the database inspects `actions` (the function `private.actions_send_externally` looks for the outbound action types). The code does not state a reason for the change. Stored JSON is validated with the same strict Zod schema as input: an unknown key or step type is rejected, and a stored row that does not parse is reported and never run. The builder is a form-based step list, not a free-form canvas.

**Triggers:** `comment_received`, `message_received`, `post_published`, `post_failed`, `schedule` (daily or weekly at a local time in the workspace timezone).

**Conditions** (all must match; at most 10, each type once): `platform`, `account`, `keyword` (text contains any keyword, ignoring case), `sentiment`, `author_is_new`, `time_of_day`. Each trigger offers only the conditions it has the facts for: `sentiment` only for comments (message sentiment is not stored), post triggers only `platform`, `account`, `time_of_day`, and a schedule none. A fact that is not known (for example a comment not yet classified) makes its condition fail with a reason; nothing is guessed.

**Actions** (run in order, at most 10; a failed step stops the later ones):

| Action | What it does |
|---|---|
| `create_notification` | Notifies owners and admins, or every member |
| `assign_to_member` | Assigns the comment or conversation |
| `archive` | Archives the comment / closes the conversation |
| `draft_ai_reply` | Drafts a reply with AI (1 credit, taken and refunded like any AI call) → **always** the approval queue |
| `send_reply`, `send_message`, `send_template_reply` | A **fixed text** written in the workflow. Goes to the approval queue unless the workflow has the auto-send opt-in |
| `create_draft_post` | Creates a post in status `draft` with source `automation`. Nothing is scheduled or published |

**There is no tag action.** The original design listed "tag or archive"; only archive is built (there is no tag column on comments or conversations to write to). Post and schedule triggers offer only `create_notification` and `create_draft_post`.

**Execution.**
- `enqueueAutomationEvent` (`lib/automations/events.ts`) is called by the engagement ingest and by the publisher. It inserts one `automation_runs` row per **active** workflow with that trigger, with `dedupe_key` = `<event type>:<entity id>` (unique per workflow), so the same event never runs twice. It never throws: a failure must not break the ingest or the publisher.
- `/api/cron/run-automations` runs one pass every minute: (1) enqueue due schedule slots (a slot is due from its time until 30 minutes later; missed slots are not replayed; the dedupe key is the local day and time), (2) close runs still `running` after 15 minutes as failed — they are **not** repeated, because a step may already have happened, (3) finish runs whose approval was decided, (4) claim queued runs with `claim_automation_runs` (`for update skip locked`) in batches of 5 until the queue is empty or 240 seconds have passed. An error in one run never stops the pass.
- Each run records one result per step (`succeeded`, `skipped`, `failed`, `waiting_approval`) with a plain-language message that never contains comment or message text.
- A workflow can be activated only when every step is possible for the targeted accounts (`checkWorkflowCapabilities`, from the platform capability matrix); otherwise `activateWorkflowAction` answers `NOT_SUPPORTED` with the reasons. `testWorkflowAction` is a dry run that calls nothing and changes nothing.

**Approval and auto-send (as built).**
- `requires_approval` is never taken from the browser. It stays true until the audited database function `enable_workflow_auto_send(workflow, daily_cap)` switches it; `disable_workflow_auto_send` switches it back. Both need `automations.enable_auto_send` (owners and admins) and write the audit entry themselves.
- Auto-send applies only to the **fixed-text** actions. A reply is sent without approval only when all of these hold: the opt-in is on, the account's platform is **Facebook or Instagram** (`AUTO_SEND_PLATFORMS`), the platform's reply window is open (for messages), and today's cap is not reached. Otherwise it falls back to the approval queue (or is skipped when the reply window is closed).
- The opt-in is refused when any targeted account is on another platform, and saving a change to the steps of a workflow with auto-send on is refused if the new steps would not qualify.
- **AI drafts always go to approval**, whatever the opt-in says.
- The per-day cap (1 to 10,000) is counted per workflow in a 24-hour window with the database rate-limit counter; when the cap cannot be checked, the reply goes to approval instead of out.

**Loop protection (two lines).** The event hook ignores any event whose origin is not the one that may trigger it (`contact` for comments and messages, `publisher` for post events), so the workspace's own outbound activity never creates a run. The worker checks again from the stored row (`direction = 'inbound'`, and for messages `sender_type = 'contact'`). Replies sent by an automation are stored as the account's own (`sender_type = 'automation'` for messages), so the platform's echo starts no run.

**Caps.** 60 runs per workflow per hour and 1,000 runs per workspace per 24 hours (`AUTOMATION_LIMITS`); further events are recorded as `skipped` with the reason, not run. Five consecutive failed runs move the workflow to `error` (done by `finish_automation_run` in the database), which is audited (`automation.auto_paused`) and announced to owners and admins once per workflow and day. The plan limit `max_automations` counts all workflows of the workspace.

The engine only calls adapter methods, so it cannot do anything the platform API does not officially allow.

**Verified with:** unit tests (`lib/automations/*.test.ts`, `features/automations/engine.test.ts`, `executors.test.ts`, `actions.test.ts`), an integration test against the local database and the mock platform (`tests/integration/automations-engine.test.ts`) and a Playwright spec (`tests/e2e/automations.spec.ts`). Auto-send has not been exercised against a real platform.

## 11. Notifications and audit logging

- `notify(userIds, payload)` in `lib/notifications/notify.ts` inserts rows with the admin client; a database trigger broadcasts them over Realtime to the private channel `user:<id>:notifications`. It never throws into the caller.
- Each recipient's `profiles.notification_settings` is applied per channel with the rules of `lib/notifications/preferences.ts`, including the types that can never be switched off (listed in `SECURITY_ARCHITECTURE.md`): no in-app row for a user who switched that category's in-app channel off; an email only when the caller asks for one (`email: true`) and the user's email channel is on. A settings read that fails delivers with the defaults (delivering too much is the safe failure).
- `dedupeKey` gives a user at most one notification per key (upsert on `(user_id, dedupe_key)`). With a dedupe key, the email goes only to users whose in-app row was created by that call, so a repeated job run does not send the email again.
- Email is sent by `lib/notifications/mailer.ts`, which calls the provider's HTTPS API with `fetch` (no SMTP library). **One provider is implemented: Resend** (`EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM`). Without those three values nothing is sent: the mailer logs a redacted line and reports `not_configured`. No email provider is configured yet, so application email has not been sent to a real inbox. Auth emails (verification, password reset) are sent by Supabase itself (locally they land in the local mail catcher; a hosted project needs custom SMTP).
- `logActivity(ctx, action, entity, metadata)` in `lib/audit/log.ts` writes `activity_logs` with the admin client. It never throws; it removes secrets and user-written content (keys such as `body`, `text`, `message`) from the metadata before the insert. It is called from Server Actions and workers for every security-relevant or data-changing action listed in `SECURITY_ARCHITECTURE.md`. A few audit entries are written by database functions instead (auto-send opt-in).

## 12. Subscription-ready design

Billing is **not** implemented in the first release, but nothing needs to be redesigned later:

- `subscription_plans` defines limits and feature flags. Every workspace has a `plan_id` (default: free).
- One function, `assertWithinLimit(ctx, metric, amount = 1)` in `features/billing/limits.ts`, is called before creating a social account, a member (pending invitations hold a seat too), a scheduled post or an automation. Metrics: `members`, `social_accounts`, `automations`, `scheduled_posts`, `ai_credits`, `storage_bytes`. It reads the plan and the usage with the caller's session (RLS applies) and **fails closed**: when the plan or the usage cannot be read the answer is an `INTERNAL` failure, not "allowed". A limit that is missing or null in the plan means "no limit".
- AI generations do not use `assertWithinLimit`: their credits are checked and taken atomically by `consume_ai_credits` (section 8.3). The scheduled-post limit is also enforced inside `schedule_post`.
- `usage_counters` tracks monthly usage (`scheduled_posts`, `ai_credits`) and the running storage total (`storage_bytes`, kept under a fixed period).
- `workspaces` already has `billing_customer_id`, `billing_subscription_id`, `subscription_status`, `current_period_end`.
- When a payment provider is chosen, the only new parts are a checkout Server Action, a billing portal link, and one webhook route that updates those columns. The provider is an open decision (see the blueprint's open questions).

## 13. Error handling and observability

- Server Actions return a typed result, never throw to the client for expected problems:
  `type ActionResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } }`.
- Unexpected errors are caught by `error.tsx` boundaries; users see a short message and an error digest, never a stack trace.
- `instrumentation.ts` (repository root) exports `register`, which validates the environment when a server instance starts so a bad configuration fails at start, and `onRequestError`, which logs server errors with route and digest. The path is logged without its query string (queries can carry OAuth codes and confirmation tokens) and request headers are never read.
- Structured JSON logs through one `logger` module (`lib/logger.ts`) that redacts sensitive keys (tokens, authorization headers, cookies) and masks email addresses inside strings.
- Every cron run goes through `runCronJob` (`lib/cron/run-job.ts`): it logs the run ID, the job's counters and the duration, and writes a `private.job_heartbeats` row at start (`running`) and finish (`succeeded` with the counters, or `failed` with only the error name; details stay in the server log).
- Health signals for owners and admins come from the database function `get_job_health` (latest run of each job and when it last succeeded), read by `features/settings/queries.ts` and `features/scheduler/queries.ts`.
- Vercel runtime logs are kept 1 day on Pro (30 days with Observability Plus). Because of that, anything needed for support is stored in the database (`publishing_attempts`, `automation_runs`, `activity_logs`), not only in logs.

## 14. Decision log

| # | Decision | Alternatives considered | Reason |
|---|---|---|---|
| D1 | Server Actions for UI mutations; Route Handlers only for third-party callers | REST API for everything | One pattern per need; less code; type-safe end to end |
| D2 | Workspace slug in the URL (`/w/[workspaceSlug]`) | Cookie-based active workspace | Shareable links, multi-tab safe, explicit tenant on every request |
| D3 | Roles read from `workspace_members` in RLS helpers | Roles in JWT custom claims (Auth Hook) | Role changes apply at once; claims stay stale until token refresh |
| D4 | App-layer AES-256-GCM for social tokens | Supabase Vault, pgsodium | Key is separate from the data; pgsodium is being deprecated |
| D5 | Supabase Cron + pg_net as the scheduler clock, Vercel Cron as safety net | Vercel Cron only, Edge Functions, pgmq | Per-minute on any plan; Vercel Cron is legacy; one runtime |
| D6 | Job queue as a table with status + `skip locked` | Supabase Queues (pgmq) | Fewer moving parts; job state is also the user-visible state |
| D7 | App-side scheduling for all platforms | Native scheduling for Facebook and YouTube | Uniform behaviour, easy edit and cancel |
| D8 | No `'use cache'` on tenant data | Per-user cached reads | Removes a whole class of cross-tenant leak; revisit only with measurements |
| D9 | In-house UI components and SVG charts | Headless UI library, chart library | Brief forbids unnecessary UI libraries. The Recharts exception was not needed: the charts in `components/charts` are in-house SVG and no chart library is installed |
| D10 | Realtime Broadcast with private channels | Postgres Changes | Recommended by Supabase for scale and security |
| D11 | Baseline statistical prediction in TypeScript | Python service, hosted ML | Brief forbids a Python service; honest, measurable, improvable |
| D12 | New Supabase publishable/secret keys | Legacy anon/service_role keys | Legacy keys are deprecated in early 2027 |
| D13 | Browser uploads directly to Supabase Storage | Upload through a Route Handler | Vercel request body limit is 4.5 MB |
| D14 | Direct database access only through supabase-js (Data API) | Postgres driver + ORM | Works well on serverless with no connection pool to manage; RLS applies naturally |

Decisions made while building (the "Reason" is the one stated in the code; where the code states none, that is said):

| # | Decision | Alternatives considered | Reason |
|---|---|---|---|
| D15 | No `src/` directory; `app/`, `features/`, `lib/` etc. at the repository root | `src/` layout of the blueprint | Not stated in the code. All documents now use root paths |
| D16 | `await connection()` in the server Supabase client | Client created right after `cookies()` | Session reads use the clock and the network, which Next.js does not allow while it prerenders a prefetch |
| D17 | Theme class set by an inline script that reads the cookie in the browser | Read the cookie in the root layout | Keeps the root layout static under Cache Components; no flash of the wrong theme |
| D18 | `typedRoutes` on, every href built by `lib/constants/routes.ts` | String paths | The compiler rejects a link to a route that does not exist |
| D19 | Server Actions authorise with `authorizeAction()`, which returns an `ActionResult` failure | `requireWorkspace()` + throwing `requirePermission()` in actions | Actions must not throw or redirect for expected problems |
| D20 | Publisher: attempt row written `started` before the platform call and finished last | Log the attempt after the call | An attempt without an outcome then always means "may have been sent", so a crash can never lead to a blind retry |
| D21 | Unknown outcome is verified immediately with `findRecentPost`; HTTP 502/504 on a publishing request counts as unknown outcome | Verify only on reclaim; treat 502/504 as a retryable platform error | A gateway answered, so the platform itself may have processed the request; a duplicate public post is worse than a late one |
| D22 | In a workspace with `approval_required`, only an `approved` post can be scheduled or published | Let publishers schedule their own drafts | The code states the rule, not a reason (`checkSchedulable` in `features/scheduler/actions.ts`) |
| D23 | "Publish now" and "Retry" run the publisher in `after()` with a 45-second budget | Publish inside the request; full 240-second budget | They run inside a user's request lifetime; one publishing code path is kept |
| D24 | Anthropic adapter with plain `fetch`, no SDK; no sampling parameters sent | Provider SDK | No new dependency; the current Messages API version rejects sampling parameters |
| D25 | Fake AI provider (`AI_PROVIDER=fake`), refused in production | Mock the provider in every test | Tests and local development need no API key; its output is marked so it cannot be mistaken for real output |
| D26 | AI credits taken atomically before the provider call and refunded on failure; sentiment costs 0 | Check, call, then increment | Parallel requests cannot spend past the limit; sentiment runs in the background, not on a user's request |
| D27 | Approving an AI reply needs `engagement.approve_ai_reply`; the approval is a guarded update with the reviewer's session | Any role with `engagement.reply` | The database stamps who approved; only an approved row with a reviewer can be sent |
| D28 | Prediction bucket effects use the bucket **median** | Bucket mean (original design) | A bucket mean compared with the account median gives every bucket of a skewed account the same spurious positive effect |
| D29 | "Beats the baseline" also needs a one-sided paired t-test at 95% | Smaller held-out error only | On pure noise the model is ahead by luck about half of the time |
| D30 | Prediction range from rolling-origin residuals inside the training data | Residuals of one 80/20 split | No post is predicted by a model that saw it or anything published after it |
| D31 | Promotion compares `mae / baseline_mae`; promotion is one database transaction | Compare absolute MAE; two separate updates | The two versions were tested on different posts; an account never has two active versions and never none |
| D32 | A model whose account dropped below 30 measured posts is retired | Keep the last active model | A model whose data has aged out of the window is not left answering |
| D33 | Workflow stored as `trigger_type`, `trigger_config`, `conditions`, `actions` columns | One `definition` jsonb | Not stated in the code. The event hook filters on `trigger_type`; a database function inspects `actions` |
| D34 | Auto-send limited to fixed-text replies on Facebook and Instagram; AI drafts always go to approval | Auto-send for every platform and for AI drafts | A platform is listed only when its messaging product is built for automated replies inside the reply window; LinkedIn and YouTube wait for a policy re-check |
| D35 | No tag action in automations | "Tag or archive" of the original design | Not stated in the code. Comments and conversations have no tags column |
| D36 | Interrupted automation runs are closed as failed, not repeated | Re-queue stale runs | A step may already have happened |
| D37 | One shared cron entry point (`handleCronRequest`) with heartbeat rows; answers `202 { accepted: true, runId }` | Each route implements auth, `after()` and logging | Not stated in the code. The shared function holds the secret check, the `202` answer, `after()` and the heartbeat for all seven jobs |

## 15. Official references used

| Topic | URL |
|---|---|
| Next.js 16.4 release | https://nextjs.org/blog/next-16-4 |
| Next.js November 2026 security release | https://nextjs.org/blog/november-2026-security-release |
| Proxy file convention | https://nextjs.org/docs/app/api-reference/file-conventions/proxy |
| Next.js authentication guide | https://nextjs.org/docs/app/guides/authentication |
| Next.js data security | https://nextjs.org/docs/app/guides/data-security |
| Caching (Cache Components) | https://nextjs.org/docs/app/getting-started/caching |
| Upgrading to version 16 | https://nextjs.org/docs/app/guides/upgrading/version-16 |
| Server Actions | https://nextjs.org/docs/app/guides/server-actions |
| Route Handlers | https://nextjs.org/docs/app/api-reference/file-conventions/route |
| `after()` | https://nextjs.org/docs/app/api-reference/functions/after |
| Project structure | https://nextjs.org/docs/app/getting-started/project-structure |
| React versions | https://react.dev/versions |
| `useActionState` | https://react.dev/reference/react/useActionState |
| Tailwind + Next.js install | https://tailwindcss.com/docs/installation/framework-guides/nextjs |
| Tailwind theme variables | https://tailwindcss.com/docs/theme |
| Supabase Next.js server-side auth | https://supabase.com/docs/guides/auth/server-side/nextjs |
| Supabase API keys | https://supabase.com/docs/guides/api/api-keys |
| Supabase Cron | https://supabase.com/docs/guides/cron |
| Supabase pg_net | https://supabase.com/docs/guides/database/extensions/pg_net |
| Scheduling functions (cron + pg_net + Vault pattern) | https://supabase.com/docs/guides/functions/schedule-functions |
| Supabase Queues | https://supabase.com/docs/guides/queues/quickstart |
| Vercel Cron Jobs | https://vercel.com/docs/cron-jobs |
| Vercel Cron usage and pricing | https://vercel.com/docs/cron-jobs/usage-and-pricing |
| Vercel Schedules (beta) | https://vercel.com/docs/schedules |
| Vercel function limits | https://vercel.com/docs/functions/limitations |
| Vercel terms (Hobby is non-commercial) | https://vercel.com/legal/terms |
