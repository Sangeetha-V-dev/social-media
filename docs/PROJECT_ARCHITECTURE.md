# SocialFlow AI — Project Architecture

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28. Versions and limits below were read from official documentation on that date.

## 1. Technology baseline

| Layer | Choice | Version on research date | Notes |
|---|---|---|---|
| Framework | Next.js App Router | 16.4 (pin **16.4.5 or later**) | 16.4.5 fixes a high-severity cross-tenant cache disclosure. Turbopack is the default bundler. |
| UI runtime | React | 19.3 | Server Components, `useActionState`, `useOptimistic`, `useFormStatus`. |
| Language | TypeScript | 5.x, `strict` | Minimum for Next.js 16 is 5.1. |
| Node.js | 20.9 or later | Use the current LTS on Vercel. |
| Styling | Tailwind CSS | 4.3 | CSS-first config (`@theme`), `@tailwindcss/postcss`. |
| Database, Auth, Storage, Realtime | Supabase Cloud | Postgres 15+ | `@supabase/supabase-js` + `@supabase/ssr`. |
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
| **Route Handlers** (`route.ts`) | OAuth callbacks, platform webhooks, cron triggers, file export downloads | Normal UI mutations (use Server Actions) |

This split is the rule that prevents duplicate patterns: there is no internal REST API mirrored by Server Actions.

## 3. Request and data flow rules

### 3.1 Rendering and caching

- `cacheComponents: true` and `partialPrefetching: true` in `next.config.ts` (the `create-next-app` default; it becomes the framework default in Next.js 17).
- With Cache Components **nothing is cached implicitly**. Runtime data must be read inside a `<Suspense>` boundary.
- **Tenant data is never cached with `'use cache'`.** All workspace data is read fresh on the server for each request. Reason: every byte is per-user and per-role, and a cache key mistake becomes a data leak between tenants.
- `'use cache'` is allowed only for public, non-tenant data: marketing page content and the plan catalogue.
- After a mutation, a Server Action calls `refresh()` or `revalidatePath()` for the affected route so the page shows the new state.
- `cookies()`, `headers()`, `params` and `searchParams` are async and must be awaited.

### 3.2 Data Access Layer (DAL)

The official Next.js auth guide recommends a Data Access Layer. SocialFlow follows it.

```
src/lib/dal/
├── session.ts        # getSession(): verified claims, cached per request with React cache()
├── workspace.ts      # requireWorkspace(slug): membership + role, or notFound()
├── permissions.ts    # can(role, permission), requirePermission(ctx, permission)
└── ...
src/features/<feature>/queries.ts    # read functions, call the DAL first, return DTOs
src/features/<feature>/actions.ts    # Server Actions, call the DAL first
```

Rules:
1. Every file in `lib/dal`, `lib/social`, `lib/ai`, `lib/security`, and every `queries.ts` starts with `import 'server-only'`.
2. Every query and every Server Action begins with `const ctx = await requireWorkspace(...)` and, for mutations, `requirePermission(ctx, '...')`.
3. Queries return plain DTO objects with only the fields the UI needs. Database rows are not passed to Client Components.
4. Authorization is checked close to the data, **not** in layouts (layouts do not re-run on navigation) and **not** only in `proxy.ts`.
5. React `cache()` de-duplicates inside one Server Component render. It does not de-duplicate inside Server Actions or Route Handlers, so those call `getSession()` once and pass the context down.

### 3.3 Supabase clients

| File | Function | Key | Used by | RLS |
|---|---|---|---|---|
| `src/lib/supabase/client.ts` | `createClient()` → `createBrowserClient` | Publishable | Client Components (Realtime, direct Storage upload) | Applies |
| `src/lib/supabase/server.ts` | `createClient()` → `createServerClient` with `cookies: { getAll, setAll }` | Publishable + user cookies | Server Components, Server Actions, user-facing Route Handlers | Applies |
| `src/lib/supabase/proxy.ts` | `updateSession(request)` | Publishable + user cookies | `src/proxy.ts` only | Applies |
| `src/lib/supabase/admin.ts` | `createAdminClient()` | **Secret** | Cron jobs, webhooks, OAuth token storage, audit logging | **Bypassed** |

- A new client is created for every request. Never a module-level singleton on the server (Fluid compute shares instances between requests).
- `admin.ts` starts with `import 'server-only'`. An ESLint `no-restricted-imports` rule allows it only inside `src/lib/**`, `src/app/api/**` and `*.server.ts` files.
- Because the admin client bypasses RLS, every function that uses it takes an explicit `workspaceId` and filters by it.
- Supabase now issues `sb_publishable_…` and `sb_secret_…` keys. The legacy `anon` and `service_role` keys are being deprecated in early 2027, so this project uses only the new keys.

## 4. Authentication and authorization

### 4.1 Session handling (verified against the current Supabase guide)

- Next.js 16 renamed `middleware.ts` to **`proxy.ts`**. With a `src/` folder the file is `src/proxy.ts`, exporting `proxy(request)` and a `config.matcher`. It runs on the Node.js runtime.
- `proxy.ts` calls `updateSession(request)`, which creates a server client bound to the request cookies and calls **`supabase.auth.getClaims()`**. This refreshes the token when needed and writes the new cookies to the response.
- Trust rule from Supabase: use `getClaims()` to protect pages and data. **Never trust `getSession()` in server code.** `getUser()` is used only when fresh user-record data is needed (it makes a network call to the Auth server).
- `proxy.ts` only does an **optimistic** redirect: no valid claims on a dashboard route → redirect to `/login`. It never queries the database.
- The real check happens in the DAL on every read and every mutation.

Matcher: all paths except `_next/static`, `_next/image`, favicon, image files, `/api/webhooks/*` and `/api/cron/*` (those authenticate by signature or secret, not by cookie).

### 4.2 Flows

| Flow | Implementation |
|---|---|
| Sign-up | Server Action `signUp` → `supabase.auth.signUp({ email, password, options: { emailRedirectTo } })`. Always answers "Check your email" (does not reveal whether the address exists). |
| Email verification | Email template link: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=…` → Route Handler `app/auth/confirm/route.ts` calls `verifyOtp({ type, token_hash })` then redirects. |
| Login | Server Action `signIn` → `signInWithPassword`. Generic error message. |
| Forgot password | Server Action → `resetPasswordForEmail(email, { redirectTo })`. Link returns through `/auth/confirm?type=recovery` → `/reset-password` → `updateUser({ password })`. |
| OAuth login (optional) | Shown only when `NEXT_PUBLIC_AUTH_PROVIDERS` lists the provider. `signInWithOAuth({ provider, options: { redirectTo: '<origin>/auth/callback' } })` → `app/auth/callback/route.ts` calls `exchangeCodeForSession(code)`. |
| Sign-out | Server Action → `signOut()` → redirect to `/login`. |
| MFA (later phase) | Supabase TOTP; enforce with the `aal` claim for owner and admin roles. |

Supabase project settings required: custom SMTP (the built-in sender is limited to 2 emails per hour and is not for production), redirect URL allow-list (`http://localhost:3000/**`, the production domain, and `https://*-<team-slug>.vercel.app/**` for previews), CAPTCHA on sign-up, sign-in and reset, leaked-password protection.

`next` and `redirect_to` parameters are accepted only when they are relative paths starting with a single `/`.

### 4.3 Workspaces and roles

- A user can belong to many workspaces. The active workspace is part of the URL: `/w/[workspaceSlug]/...`. This makes links shareable, lets two tabs use two workspaces, and means the server never guesses the tenant from hidden state.
- Roles: `owner`, `admin`, `editor`, `contributor`, `viewer`. The permission matrix is in `SECURITY_ARCHITECTURE.md`.
- Three enforcement layers, from outside to inside:
  1. UI (`PermissionGate`) hides what the role cannot do — convenience only.
  2. Server Actions and Route Handlers call `requirePermission()` — the main check.
  3. PostgreSQL RLS and `security definer` functions — the safety net that holds even if application code has a bug.

## 5. Module map

`src/features/<name>/` holds everything specific to one module. Shared building blocks are in `src/components` and `src/lib`. Full tree: `PROJECT_FOLDER_STRUCTURE.md`. Module requirements: `PROJECT_REQUIREMENTS.md`.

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
    RH-->>PG: 202 Accepted (immediately)
    Note over RH: work continues inside after()
    RH->>DB: claim_due_publish_jobs(batch, worker_id, lock_seconds)
    DB-->>RH: jobs now 'processing', locked
    loop each job, until time budget is used
        RH->>DB: insert publishing_attempts (status 'started')
        RH->>AD: publish(ctx, input, platform_state)
        AD->>PF: API calls
        PF-->>AD: result
        alt done
            RH->>DB: complete_publish_job → variant 'published', external id saved
        else continue (multi-step)
            RH->>DB: save platform_state, status 'retry_wait', next_attempt_at soon
        else retryable error
            RH->>DB: fail_publish_job → 'retry_wait', next_attempt_at = backoff
        else permanent error or attempts used up
            RH->>DB: fail_publish_job → 'failed' + notification
        end
    end
```

### 6.4 Design details

**Scheduled records.** Scheduling a post calls the database function `schedule_post`, which creates one `scheduled_posts` row per variant with `status = 'pending'` and `next_attempt_at = scheduled_at`. "Publish now" is the same path with `scheduled_at = now()` followed by a direct call to the publisher for that post, so there is one publishing code path.

**Timezone management.**
- Stored: `scheduled_at timestamptz` (UTC instant) plus `timezone text` (IANA name the user chose).
- Conversion from "local date + time + zone" to the UTC instant happens on the **server** with the built-in `Intl` API (and `Temporal` where the runtime provides it). No date library is installed for this.
- Daylight-saving edge cases: a local time that does not exist (spring forward) is rejected with a message; a local time that happens twice (fall back) uses the first occurrence and the confirmation screen shows the exact UTC offset.
- The calendar always renders in the workspace timezone and shows the zone name.
- Scheduling in the past is rejected. The minimum lead time is 2 minutes.

**Due-job selection (atomic claim).**

```sql
create or replace function private.claim_due_publish_jobs(
  p_batch_size int, p_worker_id text, p_lock_seconds int
) returns setof public.scheduled_posts
language plpgsql security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select sp.id
    from public.scheduled_posts sp
    where (
            sp.status in ('pending', 'retry_wait')
            and sp.next_attempt_at <= now()
          )
       or (
            sp.status = 'processing'
            and sp.lock_expires_at < now()          -- reclaim stuck jobs
          )
    order by sp.next_attempt_at
    limit p_batch_size
    for update skip locked
  )
  update public.scheduled_posts sp
  set status = 'processing',
      locked_by = p_worker_id,
      locked_at = now(),
      lock_expires_at = now() + make_interval(secs => p_lock_seconds),
      attempt_count = sp.attempt_count + 1
  from due
  where sp.id = due.id
  returning sp.*;
end;
$$;
```

`for update skip locked` means two runs that overlap never receive the same job. The partial index on (`next_attempt_at`) for due statuses keeps this query fast.

**Cron invocation and authentication.**
- `pg_cron` job (in migration `cron_jobs.sql`): every minute, `net.http_post(url, headers, body, timeout_milliseconds := 5000)`. The URL and the secret are read from `vault.decrypted_secrets` at run time, so they are not written in the migration file.
- The header is `Authorization: Bearer <CRON_SECRET>` — the same format Vercel Cron uses, so the route has one check for both triggers.
- The route compares the secret with `crypto.timingSafeEqual`, rejects anything else with `401`, and accepts only `POST` (pg_net) and `GET` (Vercel Cron).
- Known limitation from the Supabase docs: the secret is readable in `net.http_request_queue` by roles that can log in to the database while the request waits. Mitigation: this secret is used for nothing else, database login is limited to the project owners, and it is rotated on a schedule.
- Safety net on Vercel Pro: `vercel.json` cron `*/5 * * * *` → `GET /api/cron/publish`.

**Execution inside function limits.**
- The route returns `202` at once and runs the batch in `after()` (stable in Next.js; it shares the function's time limit).
- `export const maxDuration = 300`.
- Time budget: the worker stops taking new jobs after 240 seconds. Unstarted jobs are released back to `pending`.
- Batch size 10 per run by default (`PUBLISH_BATCH_SIZE`), processed with a small concurrency limit (3) and never two jobs for the same social account at the same time.
- Lock length 360 seconds (longer than `maxDuration`), so a job is reclaimed only when its worker is certainly dead.
- Long uploads (YouTube, large videos) are **resumable**: the adapter returns `{ kind: 'continue', state }`, the state is saved in `platform_state`, and the next run continues. Instagram and Threads containers that are still processing use the same mechanism.

**Idempotency and duplicate prevention.**
1. One active job per variant (partial unique index).
2. Atomic claim with `skip locked`.
3. `post_variants.external_post_id` is checked first: if it is already set, the job is closed as completed without calling the platform.
4. Multi-step state is saved after every step, so a retry continues instead of starting again (no second container, no second upload).
5. **Unknown outcome rule:** if the worker died or the network failed *after* the publish request was sent and *before* the result was saved, the outcome is unknown. On reclaim, the job goes to `needs_verification`: the adapter's `findRecentPost()` looks for a matching post on the platform. If found, it is recorded as published. If the platform cannot be queried, or nothing is found for a platform where creation is not idempotent, the job stops and the user is asked to check and choose "Mark as published" or "Retry". The system does not guess, because a duplicate public post is worse than a late one.
6. Platforms' own idempotency features are used where they exist.

**Retry handling.**

| Error category | Retry? | Delay |
|---|---|---|
| `network`, `platform` | Yes | 1 min, 5 min, 15 min, 60 min (with ±20% jitter) |
| `rate_limit`, `quota` | Yes | Until the reset time reported by the platform (minimum 1 min) |
| `media` | Yes, up to 3 | 2 min, 10 min, 30 min |
| `auth` | No | Account → `needs_reauth`; job → `failed`; user notified |
| `validation` | No | Job → `failed` with the reason |
| `unknown` | Once | 5 min |

`max_attempts` defaults to 5. Resuming a multi-step publish (`continue`) does not count as a failed attempt.

**Failed publishing logs.** Every try writes one `publishing_attempts` row: category, platform error code, HTTP status, duration, and a redacted request and response summary. The post detail page shows this history in plain language.

**Terminal failure (dead-letter) handling.** There is no separate dead-letter table. A job with `status = 'failed'` *is* the dead letter: it is never picked up again automatically, it is listed under Posts → Failed, it carries its full attempt history, and the user can press "Retry" (which creates a fresh job with a new idempotency key after the cause is fixed). Jobs waiting in `needs_verification` are listed the same way.

**Reconciliation.** Each run also (a) reclaims stuck `processing` jobs and (b) marks jobs whose `scheduled_at` is more than 24 hours in the past and still `pending` as `failed` with reason "missed window", instead of publishing very late without asking. The threshold is a workspace setting.

**Account pause.** When an account moves to `needs_reauth`, its pending jobs are not attempted (the claim function skips them through a join on account status in the final SQL). They resume after reconnect if still inside the window.

**User notifications.** A notification row (and optional email) is created for: published (optional, per user setting), partially published, failed, needs verification, account needs reconnect, and job missed its window. Notifications use `dedupe_key` so a retry storm produces one notification.

**External rate limits.** Before publishing, the worker checks the per-account budget kept in `social_accounts.metadata.rate` (updated from platform headers such as `X-Business-Use-Case-Usage` and `x-rate-limit-remaining`, and from the Instagram and Threads publishing-limit endpoints). If the budget is exhausted, the job is moved to `retry_wait` until the reset time without calling the platform.

### 6.5 All scheduled jobs

All are `pg_cron` → `pg_net` → Route Handler, all use the same secret check, all return `202` and work in `after()`, all are safe to run twice.

| Route | Schedule | Purpose |
|---|---|---|
| `/api/cron/publish` | every minute | Publish due posts |
| `/api/cron/run-automations` | every minute | Run queued automation runs and time-based triggers |
| `/api/cron/sync-engagement` | every 5 minutes | Poll comments and messages for platforms without webhooks; process stored `webhook_events` that failed |
| `/api/cron/refresh-tokens` | hourly | Refresh tokens that expire soon; flag accounts that need reconnect |
| `/api/cron/sync-analytics` | hourly | Pull metrics for accounts and recent posts that are due |
| `/api/cron/train-predictions` | daily 03:00 UTC | Retrain models, fill in actual results, evaluate |
| `/api/cron/cleanup` | daily 04:00 UTC | Retention rules from `DATABASE_SCHEMA.md` |

Seven jobs stays inside Supabase's guidance of at most 8 concurrent cron jobs.

## 7. Social integration layer

Described in `SOCIAL_API_INTEGRATIONS.md`. Summary of the architectural rules:

- One folder per platform under `src/lib/social/<platform>/`, each implementing the `SocialAdapter` interface.
- The rest of the app reaches adapters only through `getAdapter(platform)` from `registry.ts`.
- Capabilities are declared by each adapter and drive both UI and validation.
- Tokens are loaded and decrypted in exactly one module (`oauth/tokens.ts`).
- Each platform is behind a feature flag in `src/config/platforms.ts` and is enabled per environment.

**Connect flow (OAuth platforms):**
1. Server Action `startConnect(platform)` checks `accounts.connect` permission and the plan limit, creates a random `state` (and PKCE verifier when supported), stores their hash/ciphertext in `oauth_states` with a 10-minute expiry, and redirects to the platform.
2. Platform redirects to `/api/social/[platform]/callback?code&state`.
3. The Route Handler verifies the session, looks up and consumes the `state` (single use, not expired, same user), exchanges the code, upgrades to a long-lived token where the platform has one, lists connectable accounts, encrypts and stores tokens, writes `activity_logs`, and redirects to `/w/[slug]/accounts`.
4. When the platform returns several Pages or channels, the user picks which ones to add on a selection screen before anything is saved.

**Webhooks:** `/api/webhooks/[platform]` reads the raw body with `await request.text()`, verifies the signature, stores the event in `webhook_events` (unique on the dedupe key), returns `200`, and processes it in `after()`. Failed events are retried by `sync-engagement`.

## 8. AI architecture

### 8.1 Provider adapter

```
src/lib/ai/
├── types.ts            # AIProvider interface, GenerateInput/Output
├── registry.ts         # getAIProvider() from AI_PROVIDER env
├── providers/
│   └── anthropic.ts    # default adapter; others can be added without touching features
├── prompts/            # versioned prompt builders: caption.v1.ts, hashtags.v1.ts, reply.v1.ts …
├── schemas.ts          # Zod schemas for structured outputs
├── guardrails.ts       # input limits, output checks, platform length checks
└── usage.ts            # credits, rate limit, ai_generations logging
```

```ts
export interface AIProvider {
  name: string;
  generateText(input: { system: string; prompt: string; maxOutputTokens: number; temperature?: number }): Promise<AITextResult>;
  generateObject<T>(input: { system: string; prompt: string; schema: ZodType<T>; maxOutputTokens: number }): Promise<AIObjectResult<T>>;
}
```

- The provider and model come from server environment variables (`AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL_DEFAULT`, `AI_MODEL_FAST`). The key is never sent to the browser and never has a `NEXT_PUBLIC_` prefix.
- The default adapter targets the Anthropic API. Model IDs are configuration, not code, so they can be updated without a code change. The adapter is written against the provider's current official SDK documentation at build time (Phase 9), not from memory.
- Features call `getAIProvider()`; they never import a provider SDK directly.

### 8.2 AI features

| Feature | Model tier | Output | Notes |
|---|---|---|---|
| Caption generation | default | 3 variants, each within the target platform's length limit | Inputs: topic, tone, platform, optional brand voice notes |
| Hashtag suggestions | fast | List of hashtags with a short reason | Respects platform limits (for example Instagram 30). No claims about hashtag "reach" — the model has no such data |
| Content rewriting | fast | Rewritten text | Modes: shorter, longer, more formal, friendlier, fix grammar |
| Content repurposing | default | One variant per chosen platform | Uses each platform's limits from the capability matrix |
| Comment sentiment analysis | fast | `positive` / `neutral` / `negative` + score | Runs in batches during engagement sync; stored on `comments` |
| AI reply suggestions | default | Draft reply | Always a suggestion; see approval workflow |
| Content idea generation | default | List of ideas with format and angle | Can use the workspace's top-performing posts as context |
| AI campaign generation | default | A dated series of **draft** posts | Creates drafts only. Nothing is scheduled without a person confirming |
| Performance prediction | — | — | Not an LLM feature. See section 9 |

### 8.3 Safety and cost controls

- Every AI call goes through one Server Action wrapper: check session and permission → check plan credits (`usage_counters`) → check rate limit → validate input with Zod (length caps) → call the provider → validate the output against its schema → log to `ai_generations` → return.
- User content and fetched comments are passed as clearly delimited **data**, and the system prompt tells the model that text inside those blocks is not instructions. Output is always treated as untrusted text: it is rendered as plain text (never as HTML) and length-checked.
- AI output is never published by the AI call itself. It lands in the composer or in the approval queue.
- Timeouts and one retry on transient provider errors. A provider outage disables AI buttons with a message; the rest of the app is unaffected.
- No customer content is sent to the AI provider except what the user submits for that request. This is stated in the privacy policy.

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

- Default for every workspace and every automation: **approval required**. An automation that replies publicly or sends a direct message creates an `ai_reply_suggestions` row and stops in `waiting_approval`.
- Reviewers are roles with the `engagement.reply` permission. Approval records who approved and the final text.
- Auto-send without approval is an explicit, per-workflow opt-in available only to owners and admins, only for platforms whose policies allow automated replies, with a per-day cap, a confirmation dialog that states the risk, and an audit log entry. It is never available for X direct messages or replies without recorded consent (X policy), and it follows each platform's messaging window.
- Suggestions expire when the platform's reply window closes.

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
| Expected impressions (or views) | Metric value 7 days after publishing. Uses `views` where the platform has replaced `impressions`. |
| Expected likes, expected comments | Same 7-day point |
| Expected engagement rate | (likes + comments + shares + saves) ÷ impressions or views, formula stored with each snapshot |
| High-engagement probability | Chance that the post lands in the top 25% of that account's last 90 days |
| Best posting time | Weekday × hour cells ranked by typical engagement rate |

### 9.3 Version 1: baseline bucket model

Features, all known before publishing: weekday, hour bucket (in workspace timezone), media type (none, image, video, carousel), text-length bucket, has link, hashtag-count bucket, platform.

Method per social account:
1. Take posts from the last 180 days that have a 7-day metric.
2. Work on `log(1 + metric)` because social metrics are heavily skewed.
3. Account baseline = median of the transformed values.
4. For each feature value, compute its average difference from the baseline, **shrunk toward zero** when the bucket has few posts: `effect = n / (n + k) × raw_effect` with `k = 10`. Small buckets therefore change the estimate very little.
5. Prediction = baseline + sum of the effects for the post's features, converted back from log scale.
6. Range = the 10th and 90th percentile of the model's own held-out residuals, applied around the prediction.
7. High-engagement probability = smoothed share of similar historical posts that reached the account's top quartile (Beta prior from the account-wide rate).
8. Best time = the same shrunk estimate per weekday × hour cell. Cells with fewer than 3 posts are shown as "no data", not as zero.

Minimum data: **30 published posts with 7-day metrics** on that account. Below that, `prediction_models.status = 'insufficient_data'`.

Confidence label (derived, not invented): `high` when the training sample is at least 150 and the model beats the naive baseline by at least 15%; `medium` when the sample is at least 60 and it beats the baseline; otherwise `low`.

### 9.4 Evaluation

Run by `/api/cron/train-predictions` each night:

1. **Time-based split:** train on the oldest 80% of posts, test on the newest 20%. No random shuffling (that would leak the future into the past).
2. Metrics stored in `prediction_models.evaluation`:
   - MAE and median absolute percentage error per target,
   - the same for the **naive baseline** ("always predict the account median"),
   - interval coverage (how often the real value fell inside the 10–90% range; target about 80%),
   - Brier score for the high-engagement probability.
3. **Promotion rule:** a new model version becomes `active` only if it is not worse than the current one on held-out error. If it does not beat the naive baseline, the UI states that timing and format show no reliable effect for this account yet.
4. **Live tracking:** seven days after a predicted post is published, the job writes the real numbers into `prediction_results.actual`. The Predictions page shows rolling real-world error from these rows.

### 9.5 Improvement path inside the stack

| Step | What | Still TypeScript? |
|---|---|---|
| v1 | Baseline bucket model (above) | Yes, plain arithmetic |
| v2 | Ridge regression on one-hot features (closed-form solution on small matrices) and logistic regression for the probability | Yes, a small in-house linear algebra module with unit tests |
| v3 | Add text features derived by the AI adapter (topic label, hook type) as extra categorical features | Yes |
| v4 | Pooled model across a workspace's accounts for cold start | Yes |

Each step ships only if the nightly evaluation shows it beats the previous version on held-out data.

## 10. Automation workflows

- A workflow is **trigger → conditions → actions**, stored as validated JSON (`automation_workflows`). The builder is a form-based step list, not a free-form canvas.
- Triggers: comment received, message received, post published, post failed, schedule.
- Conditions: platform, account, keyword contains, sentiment, author is new, time of day.
- Actions: create notification, assign to member, tag or archive, generate AI reply draft (→ approval queue), send approved template reply, create draft post, call nothing external beyond the connected platforms.
- Execution: an event inserts an `automation_runs` row with a `dedupe_key` (unique per workflow + event), so the same event never runs twice. `/api/cron/run-automations` claims queued runs with `for update skip locked`, executes steps, and records each step's result.
- Loop protection: actions performed by automation are marked (`sender_type = 'automation'`), and events caused by the workspace's own outbound activity never trigger workflows.
- Limits: runs per workflow per hour and per workspace per day. Five consecutive failures move the workflow to `error` and notify admins.
- The engine only calls adapter methods, so it cannot do anything the platform API does not officially allow.

## 11. Notifications and audit logging

- `notify(userIds, payload)` in `src/lib/notifications` inserts rows; a database trigger broadcasts them over Realtime to `user:<id>:notifications`. Email for important types (and for team invitations) is sent by a server-only mailer module that calls the chosen email provider's HTTPS API with `fetch` (no SMTP library), and respects `profiles.notification_settings`. Auth emails (verification, password reset) are sent by Supabase itself through the custom SMTP settings of the project.
- `logActivity(ctx, action, entity, metadata)` in `src/lib/audit` writes `activity_logs` with the admin client. It is called from Server Actions and workers for every security-relevant or data-changing action listed in `SECURITY_ARCHITECTURE.md`.

## 12. Subscription-ready design

Billing is **not** implemented in the first release, but nothing needs to be redesigned later:

- `subscription_plans` defines limits and feature flags. Every workspace has a `plan_id` (default: free).
- One function, `assertWithinLimit(ctx, metric)`, is called before creating a social account, a member, a scheduled post, an automation, or an AI generation.
- `usage_counters` tracks monthly usage.
- `workspaces` already has `billing_customer_id`, `billing_subscription_id`, `subscription_status`, `current_period_end`.
- When a payment provider is chosen, the only new parts are a checkout Server Action, a billing portal link, and one webhook route that updates those columns. The provider is an open decision (see the blueprint's open questions).

## 13. Error handling and observability

- Server Actions return a typed result, never throw to the client for expected problems:
  `type ActionResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } }`.
- Unexpected errors are caught by `error.tsx` boundaries; users see a short message and an error digest, never a stack trace.
- `src/instrumentation.ts` exports `onRequestError` to log server errors with route and digest.
- Structured JSON logs through one `logger` module that redacts tokens, authorization headers, cookies and email addresses.
- Every worker run logs: run ID, jobs claimed, succeeded, failed, duration.
- Health signals shown to admins in the app: last successful run time of each cron job (stored in a small `private.job_heartbeats` table), count of failed and stuck jobs.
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
| D9 | In-house UI components and SVG charts | Headless UI library, chart library | Brief forbids unnecessary UI libraries; Recharts is the single pre-approved exception if needed |
| D10 | Realtime Broadcast with private channels | Postgres Changes | Recommended by Supabase for scale and security |
| D11 | Baseline statistical prediction in TypeScript | Python service, hosted ML | Brief forbids a Python service; honest, measurable, improvable |
| D12 | New Supabase publishable/secret keys | Legacy anon/service_role keys | Legacy keys are deprecated in early 2027 |
| D13 | Browser uploads directly to Supabase Storage | Upload through a Route Handler | Vercel request body limit is 4.5 MB |
| D14 | Direct database access only through supabase-js (Data API) | Postgres driver + ORM | Works well on serverless with no connection pool to manage; RLS applies naturally |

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
