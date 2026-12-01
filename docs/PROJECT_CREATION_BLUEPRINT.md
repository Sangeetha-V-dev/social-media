# SocialFlow AI — Project Creation Blueprint

> **Start here.** This is the master document. It summarises the research, the final decisions, and where to find every detail.
> Research date: **2026-11-28**. Framework versions, plan limits, prices and platform rules were read from official documentation on that date. They change: re-check the linked page before relying on a number.
> Status (2026-11-30): **built, not deployed.** The application code for phases 1 to 11 exists and is tested against the local Supabase stack, a mock platform server and a fake AI provider. Nothing is deployed; no real social platform and no real AI provider has been called; the hosted Supabase project has no schema. The documents were first written as a plan and were corrected on 2026-11-30 to match the code. Where the code and a document still disagree, the code is right and the document must be fixed. Per-phase state: `PROGRESS.md`. Per-module state: `PROJECT_REQUIREMENTS.md` section 5.0. What a first deployment needs: `DEPLOYMENT_GUIDE.md` section 9.1.

## 1. What SocialFlow AI is

An all-in-one social media management SaaS. A team connects its social accounts and, from one dashboard, creates and schedules posts, publishes them automatically, answers comments and supported direct messages, gets AI help with writing, automates routine reactions, and reads analytics and honest performance estimates. It is multi-tenant: every piece of data belongs to a workspace, and users see only the workspaces they are members of.

## 2. Document map

| # | Document | Read it for |
|---|---|---|
| 1 | `PROJECT_CREATION_BLUEPRINT.md` (this file) | Overview, decisions, limits, open questions |
| 2 | `PROJECT_REQUIREMENTS.md` | Scope, assumptions, the 21 modules |
| 3 | `PROJECT_ARCHITECTURE.md` | System design, auth, scheduling, AI, predictions, decision log |
| 4 | `PROJECT_FOLDER_STRUCTURE.md` | Where every file goes and why |
| 5 | `DATABASE_SCHEMA.md` | Tables, ER diagram, RLS, token encryption, migrations |
| 6 | `API_DOCUMENTATION.md` | Route Handlers, Server Actions, database functions |
| 7 | `SOCIAL_API_INTEGRATIONS.md` | What each platform's official API can and cannot do |
| 8 | `SECURITY_ARCHITECTURE.md` | Security controls, permission matrix, performance rules |
| 9 | `UI_UX_GUIDELINES.md` | Design tokens, components, page layouts, journeys |
| 10 | `DEVELOPMENT_ROADMAP.md` | 12 phases with tasks and acceptance criteria |
| 11 | `TESTING_STRATEGY.md` | What is tested, how, and the release gate |
| 12 | `DEPLOYMENT_GUIDE.md` | Local setup, Supabase, Vercel, cron, rollback |
| — | `PROGRESS.md` | What is built, verified, open or blocked, per phase |

Also at the repository root: `CLAUDE.md` (rules for Claude Code sessions), `README.md` and `.env.example`. In `.claude/`: three project skills and three review agents, plus the general-purpose skills and agent listed in `CLAUDE.md`.

If two documents disagree, the more specific one wins (for example `DATABASE_SCHEMA.md` for a column), and the disagreement must be fixed in the same pull request.

## 3. Research summary

### 3.1 Framework and hosting findings that changed the design

| Finding | Effect on the design |
|---|---|
| Next.js is at 16.4. `middleware.ts` is now **`proxy.ts`** and runs on Node.js only. | Session refresh lives in `proxy.ts` at the repository root. Old middleware examples must not be copied. |
| Next.js 16.4.5 fixed a high-severity **cross-tenant cache disclosure**. | Pin 16.4.5 or later. Never use `'use cache'` on workspace data. |
| Cache Components is the default for new apps; nothing is cached implicitly; request APIs are async. | Runtime data sits in `<Suspense>`; `cookies()`, `params` and friends are awaited. |
| Next.js docs: Server Actions are public POST endpoints; layouts and the proxy are not security boundaries. | Every action and handler checks session, permission and input itself, through a Data Access Layer. |
| `next lint` was removed. | Lint runs with `eslint` and a flat config. |
| Tailwind CSS v4 is configured in CSS (`@theme`), with renamed utilities. | No `tailwind.config.*`. Tokens in `globals.css`. |
| Supabase's Next.js guide now uses `proxy.ts` + `updateSession()` + **`getClaims()`**; `getSession()` must not be trusted on the server. | Auth follows exactly this pattern. |
| Supabase has new `sb_publishable_` / `sb_secret_` keys; legacy keys are deprecated in early 2027. | Only the new keys are used. |
| Supabase recommends Vault over pgsodium (being deprecated); Vault keeps the key beside the data. | Social tokens use app-layer AES-256-GCM. Vault holds only the cron secret. |
| **Vercel Cron on Hobby runs once a day** (±59 min); per-minute needs Pro; Vercel now calls Cron a legacy feature; no retries; runs can duplicate. | Supabase Cron (`pg_cron` + `pg_net`) is the clock. Vercel Cron is only a safety net. Jobs are idempotent. |
| Vercel functions: 300 s by default, 4.5 MB request body. | Small batches with a time budget; resumable uploads; browsers upload straight to Supabase Storage. |
| Vercel Hobby is for non-commercial use; Supabase Free pauses after a week and has no backups. | Production needs Vercel Pro and Supabase Pro. |

### 3.2 Social platform findings

Full detail and links: `SOCIAL_API_INTEGRATIONS.md`.

| Platform | Publishing | Comments | Messaging | Analytics | Main condition |
|---|---|---|---|---|---|
| Instagram | Yes | Yes | Limited (24h window) | Yes | Business or Creator accounts only; Meta App Review + Business Verification |
| Facebook | Pages only | Yes | Limited (24h window) | Yes | No Groups, no personal timelines; App Review |
| LinkedIn | Member: yes. Pages: after approval | Pages only, after approval | No | Limited | Community Management API review; no refresh tokens for normal apps |
| YouTube | Video upload | Yes | No | Yes | Daily quota; Google OAuth verification; no community posts |
| X | Yes | Limited | Limited | Limited | Every request costs money (pay-per-usage) |
| Threads | Yes | Yes | No | Yes | Meta App Review |
| Pinterest | Yes | No | No | Yes | Standard access needs a demo review |
| WhatsApp Business | **No** (messaging only) | No | Yes (templates, fees) | Delivery only | Not a publishing platform |
| Telegram | Yes (bot as admin) | Limited | Limited | No | Bot token, no OAuth |
| Reddit | Blocked until approved | Unverified | Unverified | Minimal | Written approval for commercial use |

No platform except Facebook Pages and YouTube offers native scheduling, so SocialFlow schedules everything itself.

### 3.3 What could not be verified

The four Tier 1 adapters (Facebook Pages, Instagram, LinkedIn member, YouTube) are now built. What that work found against the official documentation, and what is still UNVERIFIED because it needs a real platform app, is recorded in `SOCIAL_API_INTEGRATIONS.md`. No adapter exists for the other six platforms in the table above; their rows are research only.

The original list, marked UNVERIFIED in the documents, to be checked when the related adapter is built: most Reddit details (official pages blocked automated reading), LinkedIn Videos API flow and PKCE support, Pinterest multi-image pins and analytics scopes, Facebook Page polls, the exact Meta deauthorize payload, and explicit "no DM API" statements for LinkedIn and YouTube. Instagram's publishing limit is stated as both 50 and 100 per 24 hours in Meta's own pages, so the app reads the limit endpoint at run time.

## 4. Final technology architecture

```
Browser (React 19 client components, Tailwind v4)
   │  navigation            │ Server Actions        │ direct upload
   ▼                        ▼                       ▼
Next.js 16 on Vercel ──────────────────────────► Supabase Storage (private bucket)
   proxy.ts  → session refresh (getClaims)
   Server Components → features/*/queries.ts ─┐
   Server Actions    → features/*/actions.ts ─┼─► lib/dal (session, workspace, permission)
   Route Handlers    → OAuth callbacks,       │        │
                       webhooks, cron         │        ▼
   lib/social/<platform> adapters ────────────┘   Supabase Postgres (RLS on every table)
   lib/ai provider adapters                        Supabase Auth · Realtime Broadcast
   lib/prediction (TypeScript)                     pg_cron + pg_net ──► /api/cron/* every minute
```

| Concern | Decision |
|---|---|
| Stack | Next.js 16 App Router, React 19, TypeScript strict, Tailwind v4, Supabase, Vercel. Nothing else on the server side. |
| Mutations and reads | Server Actions for UI mutations; Server Components for reads; Route Handlers only for third-party callers. |
| Tenancy | Workspace slug in the URL (`/w/[workspaceSlug]/…`); `workspace_id` on every table; RLS with set-based membership helpers. |
| Roles | owner, admin, editor, contributor, viewer. Checked in UI, server, and database. |
| Auth | Supabase Auth, `@supabase/ssr`, `proxy.ts`, `getClaims()`; PKCE email links through `/auth/confirm`. |
| Social tokens | AES-256-GCM in the app, ciphertext in a table no browser session can read. |
| Scheduling | Job table + atomic claim (`for update skip locked`) + Supabase Cron trigger + idempotent worker with retries, verification state, and visible failures. |
| Integrations | One adapter folder per platform behind one interface; capabilities declared as data; feature flags per platform. |
| AI | Server-side provider adapter; credits and rate limits; human approval for public replies and messages. |
| Predictions | Baseline statistical model in TypeScript on the workspace's own data; measured on held-out data; "not enough data" instead of guesses. |
| UI | In-house Tailwind components and SVG charts; light and dark themes through tokens. |
| Rate limiting | Vercel WAF + Supabase Auth limits + a Postgres counter. No Redis. Built: the Postgres counter. The WAF rules are not configured (nothing is deployed). |

The reasons and the alternatives considered are in the decision log (`PROJECT_ARCHITECTURE.md`, section 14).

## 5. Folder structure (summary)

There is no `src/` directory: the code folders are at the repository root.

```
socialflow-ai/
├── proxy.ts  instrumentation.ts
├── app/                (marketing)/  (auth)/  auth/  (app)/w/[workspaceSlug]/…  api/{social,webhooks,cron,exports,health}  dev/
├── components/         ui/  layout/  forms/  charts/  shared/
├── features/           <module>/{components, actions.ts, queries.ts, schemas.ts, types.ts, worker.ts}
├── lib/                supabase/  dal/  social/  ai/  prediction/  automations/  security/  notifications/  audit/  cron/  constants/  validations/  utils/
├── config/  hooks/ (empty)  types/
├── supabase/           migrations/  tests/  templates/  seed.sql  config.jsonc
├── tests/              e2e/  integration/  fixtures/  helpers/
├── docs/               this blueprint
├── .claude/            skills/  agents/
└── CLAUDE.md  .env.example  next.config.ts  eslint.config.mjs  vercel.json
    vitest.config.mts  vitest.integration.config.mts  playwright.config.ts
```

Tailwind is wired through `@tailwindcss/turbopack` in `next.config.ts`; there is no `postcss.config.mjs`.

Complete tree, responsibilities and import rules: `PROJECT_FOLDER_STRUCTURE.md`.

## 6. Database design summary

- 21 tables from the brief plus 9 supporting tables (invitations, OAuth states, webhook inbox, AI generations, AI reply approvals, prediction models, usage counters, rate-limit counters, job heartbeats).
- Core chain: `workspaces` → `social_accounts` → `posts` → `post_variants` (one per account) → `scheduled_posts` (job) → `publishing_attempts` (log).
- Engagement: `comments`, `conversations`, `messages`, fed by `webhook_events` and polling.
- Insight: `analytics_snapshots` (daily rows) → `prediction_models` → `prediction_results`.
- Governance: `workspace_members`, `activity_logs` (append-only), `notifications`, `subscription_plans`, `usage_counters`.
- RLS on every table. Four server-only tables have no policies at all.
- Critical state changes go through database functions; schema changes go through versioned migrations. As built: 18 migrations in `supabase/migrations/` (15 were planned; a retention-cleanup migration, `20261130100100_followups.sql` and `20261130100200_security_hardening.sql` were added), creating 29 tables in `public` and `private.job_heartbeats`. They are applied only to the local stack; the hosted project has no schema.

Detail: `DATABASE_SCHEMA.md`.

## 7. Development roadmap summary

| Phase | Result |
|---|---|
| 1 | Project foundation and design system |
| 2 | Authentication, workspaces, team, roles |
| 3 | Database security foundation: audit, notifications, limits, encryption, CI |
| 4 | Social account connections (Facebook, Instagram, LinkedIn, YouTube) |
| 5 | Dashboard, account health, settings |
| 6 | Composer and media library |
| 7 | Scheduling and publishing |
| 8 | Comments and unified inbox |
| 9 | AI content studio |
| 10 | Automation workflows |
| 11 | Analytics and prediction engine |
| 12 | Testing, hardening, production launch |

State on 2026-11-30: phases 1 to 11 are built and tested locally, each with open items listed in `PROGRESS.md`; phase 12 (regression on a release commit, security review, production setup) is open and its deployment part is blocked on approval, real platform apps and credentials, and an AI provider key. The acceptance criteria are marked one by one in `DEVELOPMENT_ROADMAP.md`.

After launch: more platforms by tier, billing provider, MFA enforcement, better prediction models.

**Recommended first implementation phase: Phase 1**, and on the same day start the slow external tasks: business registration documents, Meta Business Verification, Google OAuth consent screen, LinkedIn apps, SMTP provider and domain. Platform approvals take the longest and block real customers, not the code.

## 8. Open questions for the product owner

These do not block Phase 1–3. Each has a default that the documents already use.

| # | Question | Default used |
|---|---|---|
| Q1 | Is the operating company able to pass Meta Business Verification and LinkedIn's organisation checks? | Yes (assumption A2). If not, the first release is limited to own test accounts on those platforms. |
| Q2 | Which platforms must be in the first release? | Facebook Pages, Instagram, LinkedIn member, YouTube |
| Q3 | Is X required, given every API request is paid? Who pays: you or each customer through plan pricing? | Tier 2, with a per-workspace spend cap |
| Q4 | Which payment provider, and when? | Not chosen; plans and limits exist without checkout |
| Q5 | Which AI provider and models? | Anthropic adapter; model IDs set by environment variable |
| Q6 | Which email provider? | Not chosen; any provider with SMTP (for Supabase) and an HTTPS API |
| Q7 | Plan names, prices and limits? | Free, Pro, Business placeholders in seed data |
| Q8 | Is English-only acceptable at launch? | Yes |
| Q9 | Maximum video size per plan? | 200 MB |
| Q10 | Should late posts be published or failed after a long outage? | Fail after 24 hours late (workspace setting) |

## 9. Rules that hold for the whole project

1. Official APIs only. Unsupported means not offered.
2. Every server entry point authenticates, authorises and validates.
3. Every table has RLS and a cross-tenant test.
4. Tokens are encrypted and never logged.
5. Publishing is idempotent; unknown outcomes are verified, not retried blindly.
6. AI drafts; people approve what goes public.
7. No invented numbers: metrics, predictions and accuracy are measured or shown as missing.
8. One pattern per need. No new dependency without a written reason.
9. Documentation changes in the same pull request as the code.
