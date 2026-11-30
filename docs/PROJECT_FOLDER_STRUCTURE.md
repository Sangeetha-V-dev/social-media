# SocialFlow AI — Project Folder Structure

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Based on the Next.js 16 App Router conventions read on 2026-11-28.
> Updated 2026-11-30 to the structure that was actually built. The main difference from the plan: **there is no `src/` directory**. `app/`, `components/`, `features/`, `lib/`, `config/`, `hooks/`, `types/`, `proxy.ts` and `instrumentation.ts` sit at the repository root, and the path alias `@/*` points at the root.

## 1. What changed from the starting proposal, and why

| Starting proposal | Final structure | Reason |
|---|---|---|
| Everything under `src/` | No `src/`; the folders are at the repository root | This is how the application was created. `tsconfig.json` maps `@/*` to `./*`. |
| `(dashboard)/dashboard`, `(dashboard)/posts`, … | `(app)/w/[workspaceSlug]/dashboard`, … | The active workspace is in the URL (decision D2). Tenant is explicit on every request. |
| `(auth)/callback/` | `app/auth/callback/route.ts` and `app/auth/confirm/route.ts` | These are Route Handlers, not pages. A `route.ts` cannot share a segment with a `page.tsx`. Supabase's current guide uses `/auth/confirm` for email links. |
| `actions/` (global) | `features/<feature>/actions.ts` | Actions live with their feature. One place to look; no second pattern. |
| `app/api/posts`, `api/comments`, `api/analytics`, `api/ai`, `api/automations`, `api/publishing` | Removed | UI mutations are Server Actions and reads are Server Components. A mirrored REST API would be a duplicate pattern. |
| `app/api/social/` | Kept: OAuth callback per platform (the start is a Server Action) | Called by the platform through a browser redirect. |
| — | `app/api/webhooks/[platform]/route.ts` | Platform webhooks. |
| `app/api/cron/` | Kept, one folder per job | Called by Supabase Cron and Vercel Cron. |
| `hooks/` | The folder exists but is **empty**; no shared client hook was needed | Feature hooks live in the feature (for example `features/auth/components/use-auth-form.ts`). |
| — | `proxy.ts` | Next.js 16 name for the former `middleware.ts`. |
| — | `lib/dal/` | Data Access Layer recommended by the Next.js auth guide. |
| `tailwind.config.ts` (not in proposal, often assumed) | Not created | Tailwind v4 is configured in `globals.css`. |
| `postcss.config.mjs` | Not created | Tailwind is wired through the `@tailwindcss/turbopack` loader in `next.config.ts` (`turbopack.rules["*.css"]`). |
| `supabase/config.toml` | `supabase/config.jsonc` | The format written by the Supabase CLI version in use. |
| `types/index.ts` (shared domain types) | Not created | Domain types live in each feature's `types.ts` and in `lib/*/types.ts`. |
| `.claude/rules/` | Not created | The rules are in `CLAUDE.md`. |
| `.github/workflows/e2e.yml`, `db-migrate.yml` | Not created; only `ci.yml` exists | Nothing has been deployed, so there is no preview to test and no hosted database to migrate. |
| `docs/` | Kept | Holds this blueprint. |

Empty folders are **not** created in advance. A folder appears when its first real file is written. (`hooks/` and `supabase/snippets/` are the two exceptions that exist empty today.)

## 2. Complete structure

Each route folder under `app/(app)/` also contains `loading.tsx` and `error.tsx`; they are left out of the tree to keep it readable. Unit tests (`*.test.ts(x)`) sit next to the code and are also left out.

```
socialflow-ai/
├── .claude/
│   ├── agents/                      # database-reviewer, security-reviewer, integration-researcher,
│   │                                # fullstack-developer
│   ├── skills/                      # supabase-database, social-api-integration, security-review,
│   │                                # senior-backend, senior-frontend, ui-ux-pro-max
│   └── settings.json
├── .github/
│   └── workflows/
│       └── ci.yml                   # job 1: lint, typecheck, unit tests, build
│                                    # job 2: migrations, pgTAP, generated-types check
├── docs/                            # this blueprint (12 documents) and PROGRESS.md
├── public/                          # only the create-next-app placeholder SVGs; no icons/, images/
│                                    # or logos/ folders were added
├── supabase/
│   ├── config.jsonc                 # local stack config (auth URLs, rate limits, email templates)
│   ├── migrations/                  # 17 timestamped SQL migrations (schema, RLS, functions, cron)
│   ├── seed.sql                     # local-only demo data
│   ├── templates/                   # auth email templates: confirmation, recovery, invite
│   └── tests/                       # pgTAP tests: 000_helpers.sql … 110_followups_posts_analytics.sql
├── tests/
│   ├── e2e/                         # Playwright specs (one per area) + engagement-helpers.ts
│   ├── integration/                 # Vitest tests against local Supabase + the mock platform server
│   ├── fixtures/                    # platform API responses per platform (facebook, instagram,
│   │                                # linkedin, youtube); no real tokens
│   └── helpers/
│       ├── local-supabase-env.mjs   # reads URL and keys from `supabase status`; never a hosted project
│       ├── write-local-env.mjs      # `npm run env:local` → writes .env.development.local
│       ├── mailpit.ts               # reads auth emails from the local mail catcher
│       ├── mock-platform/
│       │   ├── server.mjs           # mock of the four platforms' OAuth and publishing endpoints
│       │   ├── env.mjs              # its address and the environment the app needs to reach it
│       │   ├── global-setup.ts      # Playwright global setup: starts and stops the mock
│       │   └── start.mjs            # run the mock on its own
│       ├── server-only-stub.ts      # Vitest alias target for `server-only`
│       └── vitest-setup.ts          # jest-dom matchers, cleanup, <dialog> methods for jsdom
├── proxy.ts                         # session refresh + optimistic redirect (no CSP nonce)
├── instrumentation.ts               # register() validates the environment; onRequestError() logs
├── app/
│   ├── layout.tsx                   # <html>, fonts, inline theme script, SkipLink, ToastProvider
│   ├── globals.css                  # Tailwind import, @theme tokens, dark variant
│   ├── not-found.tsx
│   ├── error.tsx
│   ├── global-error.tsx
│   ├── (marketing)/
│   │   ├── layout.tsx               # public header and footer
│   │   ├── page.tsx                 # landing page
│   │   ├── features/page.tsx
│   │   ├── pricing/page.tsx
│   │   ├── privacy/page.tsx         # required by platform app reviews
│   │   ├── terms/page.tsx
│   │   └── data-deletion/page.tsx   # Meta data-deletion instructions
│   ├── (auth)/
│   │   ├── layout.tsx               # centred card layout
│   │   ├── login/page.tsx
│   │   ├── register/page.tsx
│   │   ├── forgot-password/page.tsx
│   │   ├── reset-password/page.tsx
│   │   └── verify-email/page.tsx    # "check your inbox" screen
│   ├── auth/
│   │   ├── confirm/route.ts         # verifyOtp(token_hash): email confirm + recovery + invite
│   │   └── callback/route.ts        # exchangeCodeForSession
│   ├── (app)/
│   │   ├── layout.tsx               # requires a session
│   │   ├── onboarding/page.tsx
│   │   ├── invite/[token]/page.tsx  # accept invitation
│   │   ├── workspaces/page.tsx      # pick or create a workspace
│   │   └── w/[workspaceSlug]/
│   │       ├── layout.tsx           # sidebar + header shell; loads membership and role
│   │       ├── loading.tsx
│   │       ├── error.tsx
│   │       ├── not-found.tsx
│   │       ├── dashboard/page.tsx
│   │       ├── accounts/
│   │       │   ├── page.tsx
│   │       │   └── select/page.tsx          # choose Pages/channels after OAuth
│   │       ├── create/page.tsx
│   │       ├── calendar/page.tsx
│   │       ├── posts/
│   │       │   ├── page.tsx
│   │       │   └── [postId]/
│   │       │       ├── page.tsx
│   │       │       └── edit/page.tsx
│   │       ├── inbox/
│   │       │   ├── page.tsx
│   │       │   └── [conversationId]/page.tsx
│   │       ├── comments/page.tsx
│   │       ├── ai-studio/page.tsx
│   │       ├── automations/
│   │       │   ├── page.tsx
│   │       │   ├── new/page.tsx
│   │       │   └── [workflowId]/page.tsx
│   │       ├── analytics/page.tsx
│   │       ├── predictions/page.tsx
│   │       ├── media/page.tsx
│   │       ├── team/page.tsx
│   │       ├── notifications/page.tsx
│   │       └── settings/
│   │           ├── layout.tsx               # settings sub-navigation
│   │           ├── profile/page.tsx
│   │           ├── workspace/page.tsx
│   │           ├── notifications/page.tsx
│   │           ├── billing/page.tsx
│   │           ├── security/page.tsx
│   │           └── audit-log/page.tsx
│   ├── dev/components/              # development-only showcase of every UI primitive
│   │                                # (page.tsx answers not-found in production)
│   └── api/
│       ├── social/[platform]/
│       │   └── callback/route.ts            # GET: OAuth callback (the flow is started
│       │                                    #      by a Server Action in features/accounts)
│       ├── webhooks/
│       │   ├── [platform]/route.ts          # GET verify + POST events
│       │   └── meta/data-deletion/route.ts  # Meta data-deletion callback
│       ├── cron/
│       │   ├── publish/route.ts
│       │   ├── run-automations/route.ts
│       │   ├── sync-engagement/route.ts
│       │   ├── refresh-tokens/route.ts
│       │   ├── sync-analytics/route.ts
│       │   ├── train-predictions/route.ts
│       │   └── cleanup/route.ts
│       ├── exports/analytics/route.ts       # CSV download (session + permission)
│       └── health/route.ts                  # liveness: { status: "ok" }, never cached
├── components/
│   ├── ui/                          # Button, IconButton, Input, Textarea, Select, Checkbox, Radio,
│   │                                # Switch, Field, Card, Badge, Avatar, Dialog, ConfirmDialog,
│   │                                # Drawer, DropdownMenu, Combobox, Tabs, Tooltip, Toast, Table,
│   │                                # DataTable, Pagination, Skeleton, Spinner, ProgressBar,
│   │                                # EmptyState, ErrorState, DateTimePicker; use-modal.ts, styles.ts
│   ├── layout/                      # Sidebar, Header, MobileNav, NavDrawer, NavList,
│   │                                # WorkspaceSwitcher, UserMenu, NotificationBell, SkipLink,
│   │                                # CurrentSectionTitle, ShellSkeleton, SectionPlaceholder,
│   │                                # sidebar-state.ts
│   ├── forms/                       # FormError, SubmitButton
│   ├── charts/                      # LineChart, BarChart, StackedBarChart, DonutChart, Heatmap,
│   │                                # Sparkline; chart-frame, chart-axes, chart-utils,
│   │                                # use-chart-marks
│   └── shared/                      # PageHeader, FilterBar, StatusBadge, PlatformIcon,
│                                    # AccountChip, PermissionGate, CommandPalette, ThemeToggle
├── features/
│   ├── auth/                        # sign-in, sign-up, password reset forms and actions
│   ├── profile/
│   ├── workspaces/                  # onboarding, workspace list and settings; action-helpers.ts
│   │                                # (shared session → membership → permission steps for actions)
│   ├── team/
│   ├── accounts/                    # connect, select, reconnect, disconnect; worker.ts = token refresh
│   ├── dashboard/
│   ├── shell/                       # queries for the workspace shell (switcher list)
│   ├── posts/                       # composer, post list, post detail, approval
│   ├── scheduler/                   # calendar, schedule dialog; worker.ts = the publisher
│   ├── media/
│   ├── engagement/                  # shared by comments and inbox: ingest (idempotent writes),
│   │                                # queries, capabilities, reply window; worker.ts = sync job
│   │                                # and webhook processing
│   ├── comments/
│   ├── inbox/
│   ├── ai-studio/
│   ├── ai-replies/                  # reply suggestions and the approval queue
│   ├── automations/                 # builder, engine.ts, executors.ts, dry-run.ts, worker.ts
│   ├── analytics/                   # worker.ts = sync-analytics job; csv.ts = export
│   ├── predictions/                 # worker.ts = train-predictions job
│   ├── notifications/
│   ├── billing/                     # limits.ts only: plan limits (assertWithinLimit). The billing
│   │                                # screen itself is in features/settings.
│   ├── settings/                    # billing overview, security, notification settings, job health
│   ├── audit/                       # audit log list (queries only; writing is lib/audit)
│   ├── maintenance/                 # worker.ts = the daily cleanup job
│   └── marketing/                   # content.ts: static copy of the public pages
├── lib/
│   ├── supabase/
│   │   ├── client.ts                # browser client
│   │   ├── server.ts                # server client (cookies)
│   │   ├── proxy.ts                 # updateSession()
│   │   └── admin.ts                 # secret-key client, server-only
│   ├── dal/
│   │   ├── session.ts
│   │   ├── workspace.ts
│   │   └── permissions.ts
│   ├── social/                      # adapters — see SOCIAL_API_INTEGRATIONS.md
│   │   ├── facebook/ instagram/ linkedin/ youtube/
│   │   │                            # each: client, constants, oauth, publish, comments, insights,
│   │   │                            # mappers, webhooks, index (+ messages for facebook, instagram)
│   │   ├── meta-shared/             # graph.ts, messaging.ts, webhooks.ts (Facebook + Instagram)
│   │   ├── oauth/                   # state.ts, pkce.ts, tokens.ts (the only place tokens are decrypted)
│   │   ├── testing/                 # fake-admin.ts, test-env.ts (test helpers only)
│   │   ├── http.ts                  # the only place adapters call fetch
│   │   ├── registry.ts, capabilities.ts, types.ts, errors.ts, parse.ts,
│   │   └── publish-outcome.ts, validation.ts
│   ├── ai/
│   │   ├── providers/               # anthropic.ts, fake.ts (deterministic test provider)
│   │   ├── prompts/                 # caption, hashtags, rewrite, repurpose, ideas, campaign,
│   │   │                            # reply, sentiment (each `.v1.ts`), shared.ts
│   │   └── registry.ts, features.ts, guardrails.ts, structured.ts, schemas.ts, usage.ts,
│   │       errors.ts, types.ts
│   ├── automations/                 # pure workflow logic: definition.ts, conditions.ts, events.ts,
│   │                                # schedule.ts, constants.ts, types.ts
│   ├── prediction/                  # features, baseline, train, evaluate, confidence, best-time,
│   │                                # stats, types, index; synthetic.fixture.ts for tests
│   ├── cron/
│   │   └── run-job.ts               # handleCronRequest(): secret check, 202, after(), heartbeat
│   ├── security/
│   │   ├── encryption.ts            # AES-256-GCM
│   │   ├── cron-auth.ts
│   │   ├── origin.ts                # Origin check helper
│   │   ├── rate-limit.ts
│   │   └── safe-redirect.ts
│   ├── notifications/               # notify.ts, preferences.ts, mailer.ts, provider.ts, resend.ts,
│   │                                # templates.ts
│   ├── audit/                       # log.ts: logActivity()
│   ├── validations/                 # common.ts: shared Zod schemas (ids, pagination, common fields)
│   ├── constants/
│   │   └── routes.ts                # every application path is built here (see section 3.1)
│   ├── logger.ts                    # structured, redacting logger
│   └── utils/                       # cn, format, result, retry, theme, timezone
├── hooks/                           # empty
├── config/
│   ├── env.ts                       # Zod-validated environment (server)
│   ├── env.client.ts                # Zod-validated NEXT_PUBLIC_* values
│   ├── site.ts                      # name and description
│   ├── navigation.ts                # the workspace navigation, with the permission per item
│   ├── platforms.ts                 # platform ids and feature flags per platform
│   └── limits.ts                    # rate limits, batch sizes
├── types/
│   └── database.types.ts            # generated by `npm run db:types` — never edited by hand
├── .env.example
├── .gitignore
├── AGENTS.md                        # the Next.js agent-rules block written by `next dev`
├── CLAUDE.md
├── README.md
├── eslint.config.mjs
├── next.config.ts
├── package.json
├── playwright.config.ts
├── tsconfig.json
├── vercel.json                      # safety-net cron for /api/cron/publish
├── vitest.config.mts                # unit and component tests
└── vitest.integration.config.mts    # integration tests (local Supabase + mock platform)
```

## 3. Responsibility of each major folder

| Folder | Responsibility | Must not contain |
|---|---|---|
| `app/` | Routing only: pages, layouts, loading and error files, Route Handlers. Pages are thin: read params, call feature queries, render feature components. | Business logic, direct database calls, platform API calls |
| `app/(marketing)` | Public pages. Statically rendered. | Any tenant data |
| `app/(auth)` | Sign-in and sign-up screens (pages). | Route Handlers (those live in `app/auth/`) |
| `app/(app)` | Everything that needs a session. | — |
| `app/(app)/w/[workspaceSlug]` | Every workspace screen. Its `layout.tsx` renders the shell. Each page calls `requireWorkspace(slug)` again through its queries (layouts are not a security boundary). | — |
| `app/dev` | Development-only pages. They answer not-found in production. | Anything a user needs |
| `app/api/social` | OAuth callback for connecting social accounts. | UI mutations |
| `app/api/webhooks` | Inbound platform events. Verify, store, respond, process after. | Session-based logic |
| `app/api/cron` | Entry points for scheduled jobs. Each route is a few lines that hand the request to `handleCronRequest` in `lib/cron/run-job.ts` (verify secret, respond `202`, run the feature worker in `after()`). | Job logic itself (that is in `features/*/worker.ts` or `lib/`) |
| `components/ui` | Design-system primitives. No data fetching, no feature knowledge. | Imports from `features/` or `lib/supabase` |
| `components/layout` | App shell parts. | Feature logic |
| `components/shared` | Cross-feature composites. | Feature-specific business rules |
| `components/charts` | SVG chart components that take plain data props. | Data fetching |
| `features/<name>` | Everything specific to one module (see section 4). | Imports from another feature's internals |
| `lib/supabase` | The four client factories. Nothing else. | Queries |
| `lib/dal` | Session, workspace and permission checks. | Feature queries |
| `lib/social` | Platform adapters, OAuth helpers, token handling. | UI, React |
| `lib/ai` | AI provider adapters, prompts, guardrails. | UI, React |
| `lib/automations` | Pure workflow logic: the stored definition, condition matching, event mapping, time-based schedules. | Database access, platform calls (those are in `features/automations`) |
| `lib/prediction` | Pure functions: feature extraction, model fit, evaluation. | Database access (data is passed in) |
| `lib/cron` | The shared wrapper for cron Route Handlers. | Job logic |
| `lib/security` | Encryption, cron auth, origin check, rate limit, safe redirect. | — |
| `lib/validations` | Zod schemas shared by more than one feature. | Feature-only schemas (those live in the feature) |
| `lib/constants` | `routes.ts`, the route builders. | — |
| `config` | Typed configuration and environment validation. | Secrets in code |
| `types` | Generated database types. | Hand-edited database types |
| `supabase/` | Database as code. | Application code |
| `tests/` | End-to-end tests, integration tests, fixtures and shared test helpers. Unit tests sit next to the code as `*.test.ts`. | — |
| `docs/` | The blueprint. Updated in the same pull request as the change it describes. | — |

### 3.1 Links go through `routes.*`

`typedRoutes` is on in `next.config.ts`, so `<Link href>` and `redirect()` only accept paths the compiler can prove exist. Dynamic paths (workspace slug, ids, query strings) cannot be proven, so every application path is built in `lib/constants/routes.ts` and cast to `Route` there, once:

```ts
routes.login({ next })                       // "/login?next=…"
routes.workspace(slug).post(postId)          // "/w/<slug>/posts/<id>"
routes.workspace(slug).settings.auditLog()   // "/w/<slug>/settings/audit-log"
```

Rule: no hand-built dynamic href strings and no `as Route` casts outside that file (test files are the only other place that cast). A new page gets a builder there in the same change. A few static literals that the compiler can check on its own (`href="/"`, `"/features"`, `"/login"` in the marketing layout and `not-found.tsx`) are written directly.

## 4. Inside a feature folder

Every feature uses the same file names. Only the files that are needed exist.

```
features/posts/
├── components/              # React components for this feature
│   ├── composer.tsx                 # 'use client'
│   ├── posts-table.tsx
│   ├── post-detail.tsx
│   └── post-preview.tsx
├── actions.ts               # 'use server' — Server Actions (mutations)
├── queries.ts               # 'server-only' — read functions returning DTOs
├── schemas.ts               # Zod schemas for this feature's inputs
├── types.ts                 # DTO and view types
├── permissions.ts           # optional: feature-specific permission helpers
├── worker.ts                # optional: server-only logic that needs the secret key
├── <name>.ts                # optional: pure helpers (validation.ts, cursor.ts, composer-state.ts …)
└── *.test.ts                # unit tests next to the code
```

`worker.ts` has two uses as built. In `scheduler`, `accounts`, `engagement`, `automations`, `analytics`, `predictions`, `maintenance` and `ai-replies` it holds the logic a cron route runs. In `comments`, `inbox` and `media` it holds the server-side writes that need the secret key and are called by that feature's own actions after the action has checked session, membership, permission and input. Both are allowed to import the admin client (rule 6 below).

Import rules (enforced with ESLint `no-restricted-imports` in `eslint.config.mjs`):

1. `app/` → may import from `features/`, `components/`, `lib/`, `config/`.
2. `features/A` → may import from `components/`, `lib/`, `config/`, `types/`, and from **another feature only through that feature's `queries.ts`, `types.ts` or `components/`** — never its `actions.ts`, `schemas.ts`, `hooks/` or `worker.ts`. (`worker.ts` files and tests are exempt from this rule in the ESLint configuration.)
3. `components/` → may import from `lib/utils`, `config/`, `types/`. Never from `features/`, `lib/supabase` or `app/`.
4. `lib/` → never imports from `features/`, `components/` or `app/`.
5. Client Components never import a module marked `server-only` (the build fails if they do).
6. `lib/supabase/admin.ts` → importable only from `lib/**`, `app/api/**` and `features/**/worker.ts`.

ESLint also enforces: no `dangerouslySetInnerHTML` (`react/no-danger`), no `any`, no `@ts-ignore`, and no direct `process.env` outside `config/env.ts`, `config/env.client.ts`, the root config files, `instrumentation.ts` and tests.

## 5. Important root files

| File | Purpose |
|---|---|
| `proxy.ts` | Next.js 16 request interceptor (formerly `middleware.ts`). Calls `updateSession`, redirects signed-out users from `/w/*`, `/onboarding`, `/workspaces` and `/invite/*` to `/login?next=…`, and sends signed-in users away from `/login`, `/register` and `/forgot-password`. Exports `config.matcher` that skips static files, `/api/webhooks/*`, `/api/cron/*` and `/api/health`. It does **not** set a CSP nonce: no Content-Security-Policy is implemented (see `SECURITY_ARCHITECTURE.md`). |
| `instrumentation.ts` | `register()` for startup checks (environment validation; skipped during `next build`) and `onRequestError()` for server error logging without the query string or headers. |
| `next.config.ts` | `cacheComponents: true`, `partialPrefetching: true`, `typedRoutes: true`, the Tailwind loader (`turbopack.rules["*.css"]` → `@tailwindcss/turbopack`), `images.remotePatterns` for Supabase Storage, static security `headers()`. `reactCompiler` is not enabled. `experimental.serverActions.bodySizeLimit` is left at the default (files go straight to Storage). |
| `app/globals.css` | `@import "tailwindcss"`, `@custom-variant dark`, design tokens in `@theme`. The only CSS file. |
| `eslint.config.mjs` | Flat config: `eslint-config-next/core-web-vitals`, `eslint-config-next/typescript`, import-boundary rules, ban on `dangerouslySetInnerHTML`. |
| `tsconfig.json` | `strict: true`, `noUncheckedIndexedAccess: true`, path alias `@/*` → `./*`. |
| `vercel.json` | Safety-net cron entry for `/api/cron/publish` every five minutes, nothing else. |
| `vitest.config.mts` | Unit and component tests: `jsdom` environment, `resolve.tsconfigPaths`, React plugin, `server-only` aliased to a stub. Includes `{app,components,config,features,hooks,lib}/**/*.test.{ts,tsx}` and `instrumentation.test.ts`. |
| `vitest.integration.config.mts` | Integration tests in `tests/integration/`: Node environment, environment taken from the running local Supabase stack and the mock platform server, files run one after another. |
| `playwright.config.ts` | Builds and starts a production build against the local Supabase stack and the mock platform server with `AI_PROVIDER=fake`, or uses `PLAYWRIGHT_BASE_URL` when it is set. Two projects: `chromium` and `mobile` (Pixel 7). |
| `supabase/config.jsonc` | Local auth site URL and redirect URLs, auth rate limits (raised for the local stack), email template paths. The storage buckets are created by a migration, not here. |
| `.env.example` | Every environment variable with a comment and no real value. |
| `CLAUDE.md` | Rules for Claude Code sessions working in this repository. |
| `AGENTS.md` | Contains only the Next.js agent-rules block that `next dev` writes. It does not point to `CLAUDE.md`. |

## 6. Naming conventions

| Item | Convention | Example |
|---|---|---|
| Folders and files | `kebab-case` | `post-status-tabs.tsx` |
| React components | `PascalCase` named exports | `export function PostsTable()` |
| Hooks | `use-*.ts` file, `useX` function | `use-modal.ts` → `useModal` |
| Server Actions | verb + noun, `camelCase`, suffix `Action` | `schedulePostAction` |
| Query functions | `get*`, `list*`, `count*` | `listPosts` |
| Zod schemas | `camelCase` + `Schema` | `createPostSchema` |
| Types | `PascalCase`; DTOs end in `Dto` | `PostListItemDto` |
| Database | `snake_case` | `scheduled_posts.next_attempt_at` |
| Environment variables | `SCREAMING_SNAKE_CASE` | `TOKEN_ENCRYPTION_KEYS` |
| Route segments | lower-case, hyphenated | `/w/acme/ai-studio` |
| Tests | same name + `.test.ts(x)`; E2E `*.spec.ts` | `baseline.test.ts`, `scheduling.spec.ts` |
| Migrations | timestamp + snake_case purpose | `20261129100900_posts.sql` |

Default exports are used only where Next.js requires them (`page.tsx`, `layout.tsx`, `error.tsx`, and similar special files).

## 7. Official references used

| Topic | URL |
|---|---|
| Project structure | https://nextjs.org/docs/app/getting-started/project-structure |
| Proxy | https://nextjs.org/docs/app/api-reference/file-conventions/proxy |
| Route Handlers | https://nextjs.org/docs/app/api-reference/file-conventions/route |
| Instrumentation | https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation |
| ESLint configuration | https://nextjs.org/docs/app/api-reference/config/eslint |
| Tailwind with Next.js | https://tailwindcss.com/docs/installation/framework-guides/nextjs |
| Supabase client setup | https://supabase.com/docs/guides/auth/server-side/creating-a-client |
| Supabase local development | https://supabase.com/docs/guides/local-development/overview |
