# SocialFlow AI — Project Folder Structure

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Based on the Next.js 16 App Router conventions read on 2026-11-28.

## 1. What changed from the starting proposal, and why

| Starting proposal | Final structure | Reason |
|---|---|---|
| `(dashboard)/dashboard`, `(dashboard)/posts`, … | `(app)/w/[workspaceSlug]/dashboard`, … | The active workspace is in the URL (decision D2). Tenant is explicit on every request. |
| `(auth)/callback/` | `app/auth/callback/route.ts` and `app/auth/confirm/route.ts` | These are Route Handlers, not pages. A `route.ts` cannot share a segment with a `page.tsx`. Supabase's current guide uses `/auth/confirm` for email links. |
| `src/actions/` (global) | `src/features/<feature>/actions.ts` | Actions live with their feature. One place to look; no second pattern. |
| `src/app/api/posts`, `api/comments`, `api/analytics`, `api/ai`, `api/automations`, `api/publishing` | Removed | UI mutations are Server Actions and reads are Server Components. A mirrored REST API would be a duplicate pattern. |
| `src/app/api/social/` | Kept: OAuth callback per platform (the start is a Server Action) | Called by the platform through a browser redirect. |
| — | `src/app/api/webhooks/[platform]/route.ts` | Platform webhooks. |
| `src/app/api/cron/` | Kept, one folder per job | Called by Supabase Cron and Vercel Cron. |
| `src/hooks/` | Kept, small | Only truly shared client hooks. Feature hooks live in the feature. |
| — | `src/proxy.ts` | Next.js 16 name for the former `middleware.ts`. |
| — | `src/lib/dal/` | Data Access Layer recommended by the Next.js auth guide. |
| `tailwind.config.ts` (not in proposal, often assumed) | Not created | Tailwind v4 is configured in `globals.css`. |
| `docs/` | Kept | Holds this blueprint. |

Empty folders are **not** created in advance. A folder appears when its first real file is written.

## 2. Complete structure

```
socialflow-ai/
├── .claude/
│   ├── agents/                      # focused review subagents (see CLAUDE.md)
│   ├── skills/                      # project skills (see CLAUDE.md)
│   └── rules/                       # short path-scoped rule files
├── .github/
│   └── workflows/
│       ├── ci.yml                   # lint, typecheck, unit tests, db tests, build
│       ├── e2e.yml                  # Playwright against the preview deployment
│       └── db-migrate.yml           # supabase db push on merge to main / develop
├── docs/                            # this blueprint (12 documents)
├── public/
│   ├── icons/                       # favicon, app icons
│   ├── images/                      # marketing images
│   └── logos/                       # SocialFlow logo, platform logos (official brand assets)
├── supabase/
│   ├── config.toml                  # local stack config (auth URLs, email templates, buckets)
│   ├── migrations/                  # timestamped SQL migrations (schema, RLS, functions, cron)
│   ├── seed.sql                     # local-only demo data
│   ├── templates/                   # auth email templates (confirm, recovery, invite)
│   └── tests/                       # pgTAP tests for RLS and functions
├── tests/
│   ├── e2e/                         # Playwright specs
│   ├── integration/                 # Vitest tests against local Supabase + mock platforms
│   ├── fixtures/                    # recorded platform API responses (no real tokens)
│   └── helpers/                     # test users, db reset, factories
├── src/
│   ├── proxy.ts                     # session refresh + optimistic redirect + CSP nonce
│   ├── instrumentation.ts           # register(), onRequestError()
│   ├── app/
│   │   ├── layout.tsx               # <html>, fonts, theme class from cookie
│   │   ├── globals.css              # Tailwind import, @theme tokens, dark variant
│   │   ├── not-found.tsx
│   │   ├── error.tsx
│   │   ├── global-error.tsx
│   │   ├── (marketing)/
│   │   │   ├── layout.tsx           # public header and footer
│   │   │   ├── page.tsx             # landing page
│   │   │   ├── features/page.tsx
│   │   │   ├── pricing/page.tsx
│   │   │   ├── privacy/page.tsx     # required by platform app reviews
│   │   │   ├── terms/page.tsx
│   │   │   └── data-deletion/page.tsx   # Meta data-deletion instructions
│   │   ├── (auth)/
│   │   │   ├── layout.tsx           # centred card layout
│   │   │   ├── login/page.tsx
│   │   │   ├── register/page.tsx
│   │   │   ├── forgot-password/page.tsx
│   │   │   ├── reset-password/page.tsx
│   │   │   └── verify-email/page.tsx    # "check your inbox" screen
│   │   ├── auth/
│   │   │   ├── confirm/route.ts     # verifyOtp(token_hash): email confirm + recovery
│   │   │   └── callback/route.ts    # exchangeCodeForSession: OAuth login
│   │   ├── (app)/
│   │   │   ├── layout.tsx           # requires a session
│   │   │   ├── onboarding/page.tsx
│   │   │   ├── invite/[token]/page.tsx  # accept invitation
│   │   │   ├── workspaces/page.tsx  # pick or create a workspace; "/" after login lands here
│   │   │   └── w/[workspaceSlug]/
│   │   │       ├── layout.tsx       # sidebar + header shell; loads membership and role
│   │   │       ├── loading.tsx
│   │   │       ├── error.tsx
│   │   │       ├── not-found.tsx
│   │   │       ├── dashboard/page.tsx
│   │   │       ├── accounts/
│   │   │       │   ├── page.tsx
│   │   │       │   └── select/page.tsx          # choose Pages/channels after OAuth
│   │   │       ├── create/page.tsx
│   │   │       ├── calendar/page.tsx
│   │   │       ├── posts/
│   │   │       │   ├── page.tsx
│   │   │       │   └── [postId]/
│   │   │       │       ├── page.tsx
│   │   │       │       └── edit/page.tsx
│   │   │       ├── inbox/
│   │   │       │   ├── page.tsx
│   │   │       │   └── [conversationId]/page.tsx
│   │   │       ├── comments/page.tsx
│   │   │       ├── ai-studio/page.tsx
│   │   │       ├── automations/
│   │   │       │   ├── page.tsx
│   │   │       │   ├── new/page.tsx
│   │   │       │   └── [workflowId]/page.tsx
│   │   │       ├── analytics/page.tsx
│   │   │       ├── predictions/page.tsx
│   │   │       ├── media/page.tsx
│   │   │       ├── team/page.tsx
│   │   │       ├── notifications/page.tsx
│   │   │       └── settings/
│   │   │           ├── layout.tsx               # settings sub-navigation
│   │   │           ├── profile/page.tsx
│   │   │           ├── workspace/page.tsx
│   │   │           ├── notifications/page.tsx
│   │   │           ├── billing/page.tsx
│   │   │           ├── security/page.tsx
│   │   │           └── audit-log/page.tsx
│   │   └── api/
│   │       ├── social/[platform]/
│   │       │   └── callback/route.ts            # GET: OAuth callback (the flow is started
│   │       │                                    #      by the startConnectAction Server Action)
│   │       ├── webhooks/
│   │       │   ├── [platform]/route.ts          # GET verify + POST events
│   │       │   └── meta/data-deletion/route.ts  # Meta data-deletion callback
│   │       ├── cron/
│   │       │   ├── publish/route.ts
│   │       │   ├── run-automations/route.ts
│   │       │   ├── sync-engagement/route.ts
│   │       │   ├── refresh-tokens/route.ts
│   │       │   ├── sync-analytics/route.ts
│   │       │   ├── train-predictions/route.ts
│   │       │   └── cleanup/route.ts
│   │       ├── exports/analytics/route.ts       # CSV download (session + permission)
│   │       └── health/route.ts                  # liveness for uptime monitoring
│   ├── components/
│   │   ├── ui/                      # Button, Input, Dialog, DropdownMenu, Tabs, Table, Toast …
│   │   ├── layout/                  # Sidebar, Header, MobileNav, WorkspaceSwitcher, UserMenu
│   │   ├── forms/                   # Field, FormError, SubmitButton, form helpers
│   │   ├── charts/                  # LineChart, BarChart, DonutChart, Heatmap, Sparkline
│   │   └── shared/                  # PageHeader, FilterBar, StatusBadge, PlatformIcon,
│   │                                # AccountChip, PermissionGate, EmptyState, ErrorState
│   ├── features/
│   │   ├── auth/
│   │   ├── profile/
│   │   ├── workspaces/
│   │   ├── team/
│   │   ├── accounts/
│   │   ├── dashboard/
│   │   ├── posts/                   # composer, post list, post detail
│   │   ├── scheduler/               # calendar, schedule dialog, publisher worker logic
│   │   ├── media/
│   │   ├── comments/
│   │   ├── inbox/
│   │   ├── ai-studio/
│   │   ├── automations/
│   │   ├── analytics/
│   │   ├── predictions/
│   │   ├── notifications/
│   │   ├── billing/                 # plan display, usage, limits
│   │   ├── settings/
│   │   └── audit/
│   ├── lib/
│   │   ├── supabase/
│   │   │   ├── client.ts            # browser client
│   │   │   ├── server.ts            # server client (cookies)
│   │   │   ├── proxy.ts             # updateSession()
│   │   │   └── admin.ts             # secret-key client, server-only
│   │   ├── dal/
│   │   │   ├── session.ts
│   │   │   ├── workspace.ts
│   │   │   └── permissions.ts
│   │   ├── social/                  # adapters — see SOCIAL_API_INTEGRATIONS.md
│   │   ├── ai/                      # provider adapters, prompts, guardrails
│   │   ├── prediction/              # features.ts, baseline.ts, evaluate.ts, train.ts
│   │   ├── security/
│   │   │   ├── encryption.ts        # AES-256-GCM
│   │   │   ├── cron-auth.ts
│   │   │   ├── origin.ts            # Origin check helper
│   │   │   ├── rate-limit.ts
│   │   │   └── safe-redirect.ts
│   │   ├── notifications/           # notify(), mailer
│   │   ├── audit/                   # logActivity()
│   │   ├── validations/             # shared Zod schemas (ids, pagination, common fields)
│   │   ├── constants/               # platform limits, status lists, route builders
│   │   ├── logger.ts                # structured, redacting logger
│   │   └── utils/                   # cn(), dates (timezone), formatters, result helpers
│   ├── hooks/                       # shared client hooks: use-media-query, use-debounce …
│   ├── config/
│   │   ├── env.ts                   # Zod-validated environment (server)
│   │   ├── env.client.ts            # Zod-validated NEXT_PUBLIC_* values
│   │   ├── site.ts                  # name, URLs, navigation definition
│   │   ├── platforms.ts             # feature flags per platform
│   │   └── limits.ts                # rate limits, batch sizes
│   └── types/
│       ├── database.types.ts        # generated by `supabase gen types` — never edited by hand
│       └── index.ts                 # shared domain types
├── .env.example
├── .gitignore
├── AGENTS.md                        # points agents to CLAUDE.md (created by create-next-app)
├── CLAUDE.md
├── README.md
├── eslint.config.mjs
├── next.config.ts
├── package.json
├── playwright.config.ts
├── postcss.config.mjs
├── tsconfig.json
├── vercel.json                      # safety-net cron, function settings
└── vitest.config.mts
```

## 3. Responsibility of each major folder

| Folder | Responsibility | Must not contain |
|---|---|---|
| `src/app/` | Routing only: pages, layouts, loading and error files, Route Handlers. Pages are thin: read params, call feature queries, render feature components. | Business logic, direct database calls, platform API calls |
| `src/app/(marketing)` | Public pages. Statically rendered. | Any tenant data |
| `src/app/(auth)` | Sign-in and sign-up screens (pages). | Route Handlers (those live in `app/auth/`) |
| `src/app/(app)` | Everything that needs a session. | — |
| `src/app/(app)/w/[workspaceSlug]` | Every workspace screen. Its `layout.tsx` renders the shell. Each page calls `requireWorkspace(slug)` again through its queries (layouts are not a security boundary). | — |
| `src/app/api/social` | OAuth callback for connecting social accounts. | UI mutations |
| `src/app/api/webhooks` | Inbound platform events. Verify, store, respond, process after. | Session-based logic |
| `src/app/api/cron` | Entry points for scheduled jobs. Verify secret, respond `202`, run feature worker in `after()`. | Job logic itself (that is in `features/*/worker.ts` or `lib/`) |
| `src/components/ui` | Design-system primitives. No data fetching, no feature knowledge. | Imports from `features/` or `lib/supabase` |
| `src/components/layout` | App shell parts. | Feature logic |
| `src/components/shared` | Cross-feature composites. | Feature-specific business rules |
| `src/components/charts` | SVG chart components that take plain data props. | Data fetching |
| `src/features/<name>` | Everything specific to one module (see section 4). | Imports from another feature's internals |
| `src/lib/supabase` | The four client factories. Nothing else. | Queries |
| `src/lib/dal` | Session, workspace and permission checks. | Feature queries |
| `src/lib/social` | Platform adapters, OAuth helpers, token handling. | UI, React |
| `src/lib/ai` | AI provider adapters, prompts, guardrails. | UI, React |
| `src/lib/prediction` | Pure functions: feature extraction, model fit, evaluation. | Database access (data is passed in) |
| `src/lib/security` | Encryption, cron auth, origin check, rate limit, safe redirect. | — |
| `src/lib/validations` | Zod schemas shared by more than one feature. | Feature-only schemas (those live in the feature) |
| `src/config` | Typed configuration and environment validation. | Secrets in code |
| `src/types` | Generated database types and shared domain types. | Hand-edited database types |
| `supabase/` | Database as code. | Application code |
| `tests/` | End-to-end tests and shared test helpers. Unit tests sit next to the code as `*.test.ts`. | — |
| `docs/` | The blueprint. Updated in the same pull request as the change it describes. | — |

## 4. Inside a feature folder

Every feature uses the same file names. Only the files that are needed exist.

```
src/features/posts/
├── components/              # React components for this feature
│   ├── composer.tsx                 # 'use client'
│   ├── post-list.tsx                # Server Component
│   ├── post-preview.tsx
│   └── post-status-timeline.tsx
├── actions.ts               # 'use server' — Server Actions (mutations)
├── queries.ts               # 'server-only' — read functions returning DTOs
├── schemas.ts               # Zod schemas for this feature's inputs
├── types.ts                 # DTO and view types
├── permissions.ts           # optional: feature-specific permission helpers
├── worker.ts                # optional: logic run by cron routes (server-only)
├── hooks/                   # optional: client hooks used only here
└── *.test.ts                # unit tests next to the code
```

Import rules (enforced with ESLint `no-restricted-imports`):

1. `app/` → may import from `features/`, `components/`, `lib/`, `config/`.
2. `features/A` → may import from `components/`, `lib/`, `config/`, `types/`, and from **another feature only through that feature's `queries.ts`, `types.ts` or `components/`** — never its `actions.ts` internals or `worker.ts`.
3. `components/` → may import from `lib/utils`, `config/`, `types/`. Never from `features/` or `lib/supabase`.
4. `lib/` → never imports from `features/`, `components/` or `app/`.
5. Client Components never import a module marked `server-only` (the build fails if they do).
6. `lib/supabase/admin.ts` → importable only from `lib/**`, `app/api/**` and `features/**/worker.ts`.

## 5. Important root files

| File | Purpose |
|---|---|
| `src/proxy.ts` | Next.js 16 request interceptor (formerly `middleware.ts`). Calls `updateSession`, redirects signed-out users from `/w/*`, sets the CSP nonce. Exports `config.matcher` that skips static files, `/api/webhooks/*`, `/api/cron/*`. |
| `src/instrumentation.ts` | `register()` for startup checks (environment validation) and `onRequestError()` for server error logging. |
| `next.config.ts` | `cacheComponents: true`, `partialPrefetching: true`, `typedRoutes: true`, `reactCompiler` (after validation), `images.remotePatterns`, security `headers()`, `experimental.serverActions.bodySizeLimit` left at the 1 MB default (files go straight to Storage). |
| `src/app/globals.css` | `@import "tailwindcss"`, `@custom-variant dark`, design tokens in `@theme`. The only CSS file. |
| `postcss.config.mjs` | `{ plugins: { "@tailwindcss/postcss": {} } }` |
| `eslint.config.mjs` | Flat config: `eslint-config-next/core-web-vitals`, `eslint-config-next/typescript`, import-boundary rules, ban on `dangerouslySetInnerHTML`. |
| `tsconfig.json` | `strict: true`, `noUncheckedIndexedAccess: true`, path alias `@/*` → `src/*`. |
| `vercel.json` | Safety-net cron entry for `/api/cron/publish` (Pro plan), nothing else unless needed. |
| `vitest.config.mts` | `jsdom` environment, `tsconfigPaths()`, React plugin. |
| `playwright.config.ts` | Runs against a production build or the preview URL. |
| `supabase/config.toml` | Local auth site URL and redirect URLs, email template paths, storage buckets. |
| `.env.example` | Every environment variable with a comment and no real value. |
| `CLAUDE.md` | Rules for Claude Code sessions working in this repository. |
| `AGENTS.md` | One line pointing other agents to `CLAUDE.md`, so there is a single source of rules. |

## 6. Naming conventions

| Item | Convention | Example |
|---|---|---|
| Folders and files | `kebab-case` | `post-status-timeline.tsx` |
| React components | `PascalCase` named exports | `export function PostList()` |
| Hooks | `use-*.ts` file, `useX` function | `use-debounce.ts` → `useDebounce` |
| Server Actions | verb + noun, `camelCase`, suffix `Action` | `schedulePostAction` |
| Query functions | `get*`, `list*`, `count*` | `listPosts`, `getPostById` |
| Zod schemas | `camelCase` + `Schema` | `createPostSchema` |
| Types | `PascalCase`; DTOs end in `Dto` | `PostListItemDto` |
| Database | `snake_case` | `scheduled_posts.next_attempt_at` |
| Environment variables | `SCREAMING_SNAKE_CASE` | `TOKEN_ENCRYPTION_KEYS` |
| Route segments | lower-case, hyphenated | `/w/acme/ai-studio` |
| Tests | same name + `.test.ts(x)`; E2E `*.spec.ts` | `baseline.test.ts`, `schedule-post.spec.ts` |
| Migrations | timestamp + snake_case purpose | `20261201093000_posts.sql` |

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
