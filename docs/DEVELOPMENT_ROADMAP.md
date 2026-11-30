# SocialFlow AI — Development Roadmap

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Twelve phases. Each phase ends in something that works and is tested. Do not start a phase before the one it depends on is accepted.
>
> **State on 2026-11-30.** The plan below is kept as written (paths corrected: there is no `src/` directory, the Supabase CLI config is `supabase/config.jsonc`, and there is no `postcss.config.mjs` because Tailwind is wired through `@tailwindcss/turbopack`). The acceptance criteria are marked against the code:
> - `[x]` — an automated test in the repository demonstrably covers it; the test is named. In the few places where the criterion is a fact about the repository rather than a behaviour, the tick says "checked by reading" or "code search" instead.
> - `[ ]` — not met, only partly covered, or could not be verified; the reason follows in italics.
>
> A tick says that the named test exists and asserts the behaviour. The suites were not run again during the documentation pass; the last recorded full run is in `PROGRESS.md`. Everything was built and tested against the local Supabase stack, a mock platform server and a fake AI provider. Nothing ran on staging, on a real platform or against a real AI provider, so every criterion that names those is unticked. The per-phase status is in `PROGRESS.md`.

## 1. How to use this roadmap

- Work one phase at a time, in small pull requests.
- Every phase follows the same loop: read the linked docs → write the migration (if any) → write tests → implement → run the full check (`npm run check`) → update docs → review.
- "Files to create" lists the important files, not every file. Paths follow `PROJECT_FOLDER_STRUCTURE.md`.
- "Acceptance criteria" are checked by a person or a test before the phase is closed.
- No estimates of calendar time are given here on purpose: the size of each phase depends on team size and on platform approval waiting times.

### Things that take calendar time — start them in parallel, early

| Item | Start during | Needed by |
|---|---|---|
| Register the business; privacy policy and terms pages | Phase 1 | Phase 4 |
| Meta: create app, Business Verification, then App Review per permission | Phase 2 | Phase 4 (own test accounts work earlier; real customers need review) |
| Google Cloud project, OAuth consent screen verification (YouTube scopes) | Phase 2 | Phase 4 |
| LinkedIn app with "Share on LinkedIn"; separate new app for the Community Management API request | Phase 2 | Phase 4 (member posting), Phase 8 (Pages comments) |
| Custom SMTP provider and sending domain (SPF, DKIM) | Phase 1 | Phase 2 |
| Production domain | Phase 1 | Phase 12 |
| Pinterest Standard access, X developer account and credits, Reddit approval request | Phase 7 | Tier 2 and 3 platform work after launch |

## 2. Phase overview

| # | Phase | Main result | Depends on |
|---|---|---|---|
| 1 | Project foundation and design system | Running app shell with tokens and UI components | — |
| 2 | Authentication and workspace management | Users, workspaces, team, roles | 1 |
| 3 | Supabase database and security | Hardened RLS, audit, notifications, limits, CI for migrations | 2 |
| 4 | Social account connections | Connect Tier 1 platforms with encrypted tokens | 3 |
| 5 | Dashboard and account management | Dashboard, account health, settings, audit viewer | 4 |
| 6 | Content creation and media library | Composer with variants, media uploads | 4 |
| 7 | Post scheduling and publishing | Calendar and reliable publisher | 6 |
| 8 | Comments and unified inbox | Engagement sync, replies, webhooks | 4 (7 recommended) |
| 9 | AI content studio | Captions, hashtags, rewrite, repurpose, ideas, reply drafts | 6, 8 |
| 10 | Automation workflows | Trigger → condition → action engine with approvals | 8, 9 |
| 11 | Analytics and prediction engine | Metrics sync, charts, baseline predictions | 7 |
| 12 | Testing and production deployment | Hardening, full test pass, launch | all |

---

## Phase 1 — Project foundation and design system

**Objectives**
- A clean Next.js 16 project with the exact stack and rules from the blueprint.
- The design system: tokens, themes, base components, application shell (with placeholder pages).
- Tooling: lint, typecheck, unit tests, CI.

**Tasks**
1. Create the app with `create-next-app` (TypeScript, ESLint, Tailwind, App Router, Turbopack; built **without** a source directory — `app/`, `components/`, `features/`, `lib/`, `config/`, `types/` are at the repository root). Pin Next.js to 16.4.5 or later.
2. Configure `next.config.ts` (`cacheComponents`, `partialPrefetching`, `typedRoutes`, security headers), `tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `@/*` alias).
3. Write `globals.css` with the tokens and dark variant from `UI_UX_GUIDELINES.md`. Measure contrast and adjust.
4. Add fonts with `next/font`. Implement theme switching (cookie + class on `<html>`).
5. Build `components/ui` primitives: Button, IconButton, Input, Textarea, Select, Checkbox, Switch, Field, Card, Badge, Avatar, Dialog, ConfirmDialog, Drawer, DropdownMenu, Tabs, Tooltip, Toast, Table, Pagination, Skeleton, EmptyState, ErrorState, Spinner.
6. Build the shell: Sidebar, Header, MobileNav, with static navigation and placeholder pages.
7. Add `config/env.ts` (Zod validation), `lib/utils/cn.ts`, `lib/logger.ts`.
8. Set up ESLint flat config with import-boundary rules; Vitest; Playwright; GitHub Actions `ci.yml`.
9. Add `CLAUDE.md`, `AGENTS.md`, `.env.example`, `README.md`, and copy `docs/`.
10. Create a `/dev/components` page (development only) that shows every component in both themes.

**Files to create**
`next.config.ts`, `eslint.config.mjs`, `vitest.config.mts`, `playwright.config.ts`, `app/layout.tsx`, `app/globals.css`, `app/not-found.tsx`, `app/error.tsx`, `app/global-error.tsx`, `app/(marketing)/page.tsx`, `components/ui/*`, `components/layout/*`, `components/shared/*`, `config/env.ts`, `config/site.ts`, `lib/utils/*`, `lib/logger.ts`, `.github/workflows/ci.yml`.

**Database changes** — None.

**Dependencies** — None.

**Acceptance criteria**
- [ ] `npm run dev`, `npm run build`, `npm run lint`, `npm run typecheck`, `npm run test` all pass. — *Recorded as passing locally on 2026-11-30 (`PROGRESS.md`); not run again in the documentation pass.*
- [x] No UI library other than the approved small dependencies is in `package.json`. No `tailwind.config.*` file exists. — *Checked by reading `package.json` and the repository root on 2026-11-30; no automated test.*
- [ ] Every component works with keyboard only and in both themes. — *Partly covered: unit tests for Button, Combobox, DataTable, DateTimePicker, Dialog, DropdownMenu, Field, Tabs, Toast and the charts; axe scan of the dashboard in both themes (`shell.spec.ts`). Not every component has a keyboard test.*
- [x] Text and UI contrast meets WCAG AA (measured, results noted in the pull request). — *`lib/utils/contrast.test.ts`: text pairs at least 4.5:1 and UI pairs at least 3:1, both themes.*
- [ ] The shell is usable at 360 px, 768 px and 1440 px width. — *`shell.spec.ts` checks 768 and 1440 px and a phone layout (Playwright's Pixel 7 device, wider than 360 px). 360 px is not tested.*
- [ ] CI runs on every pull request. — *`ci.yml` is written for pull requests; it has never run on GitHub.*

**Testing requirements**
- Unit tests for `cn`, env validation, and interactive primitives (Dialog focus handling, DropdownMenu and Tabs keyboard behaviour).
- One Playwright smoke test: landing page loads, theme toggle works.
- Automated accessibility scan (axe) on the components page.

---

## Phase 2 — Authentication and workspace management

**Objectives**
- People can register, verify email, sign in, reset a password and sign out.
- Workspaces, membership, invitations and roles work end to end.

**Tasks**
1. Create Supabase projects (staging and production) and set up the local stack with the Supabase CLI.
2. Add the four Supabase client files and `proxy.ts` using the current official pattern (`updateSession`, `getClaims()`).
3. Build the DAL: `getSession`, `requireWorkspace`, `permissions`.
4. Auth pages and Server Actions; `/auth/confirm` and `/auth/callback` Route Handlers; email templates with the `token_hash` link.
5. Migrations: `profiles`, `subscription_plans`, `workspaces`, `workspace_members`, `workspace_invitations`, helper functions, workspace functions, core RLS.
6. Onboarding, workspace switcher, `/workspaces` page, workspace settings.
7. Team page: invite, resend, revoke, accept, change role, remove, leave.
8. Profile settings and theme persistence in `profiles`.
9. Configure Supabase Auth: custom SMTP, redirect allow-list, CAPTCHA, password rules.

**Files to create**
`proxy.ts`, `lib/supabase/{client,server,proxy,admin}.ts`, `lib/dal/*`, `lib/security/safe-redirect.ts`, `app/(auth)/*`, `app/auth/confirm/route.ts`, `app/auth/callback/route.ts`, `app/(app)/layout.tsx`, `app/(app)/onboarding/page.tsx`, `app/(app)/workspaces/page.tsx`, `app/(app)/invite/[token]/page.tsx`, `app/(app)/w/[workspaceSlug]/layout.tsx`, `.../team/page.tsx`, `.../settings/{profile,workspace}/page.tsx`, `features/{auth,profile,workspaces,team}/*`, `supabase/config.jsonc`, `supabase/templates/*`, `supabase/seed.sql`, `types/database.types.ts`.

**Database changes** — Migrations 2, 3, 4 from `DATABASE_SCHEMA.md` section 9 (plus migration 1 for the `private` schema).

**Dependencies** — Phase 1. External: SMTP provider.

**Acceptance criteria**
- [ ] Full flow works locally and on staging: register → verify → onboarding → dashboard placeholder. — *Locally covered (`auth.spec.ts` registers and confirms from the local mail catcher; `workspaces.spec.ts` creates a workspace from onboarding). There is no staging.*
- [ ] Password reset works. Invalid or reused links show a clear error. — *Reset and an invalid confirmation link are covered (`auth.spec.ts`). A reused link has no test.*
- [x] A signed-out visit to `/w/...` redirects to `/login` and returns to the original page after login. — *`auth.spec.ts`.*
- [x] A member of workspace A who opens `/w/<slug-of-B>/...` gets not-found. — *`workspaces.spec.ts`, `shell.spec.ts`.*
- [x] Invitations: correct email can accept once; wrong email cannot; expired or revoked tokens fail. — *`team.spec.ts`; `accept_invitation` in pgTAP `020_core_rls_and_rpcs.sql`.*
- [x] Role changes take effect on the next request without signing out. — *`team.spec.ts`.*
- [x] Sign-up and reset never reveal whether an email exists. — *`auth.spec.ts` (same screen for an existing address; same answer for an unknown address).*
- [x] `getSession()` is not used for authorization anywhere on the server (lint rule or code search). — *Code search on 2026-11-30: the only `auth.getSession()` call is in the browser upload client (`features/media/upload-client.ts`). There is no lint rule.*

**Testing requirements**
- pgTAP: RLS for the five tables, per role and cross-tenant; `create_workspace`, `accept_invitation`, `set_member_role`.
- Unit: permission matrix, safe redirect, Zod schemas.
- E2E: registration and verification (using the local mail catcher), login, reset, invite and accept, role change, workspace isolation.

---

## Phase 3 — Supabase database and security

**Objectives**
- The security foundation every later feature builds on: audit log, notifications, rate limiting, plan limits, security headers, migration pipeline.

**Tasks**
1. Migrations for `activity_logs` (immutable), `notifications`, `rate_limit_counters`, `usage_counters`, and their functions.
2. `logActivity()`, `notify()`, `rateLimit()`, `assertWithinLimit()` helpers; wire them into Phase 2 actions.
3. Realtime Broadcast for notifications (private channel, trigger, RLS on `realtime.messages`); header bell.
4. Security headers and CSP with nonce (report-only first).
5. Encryption module (`encryption.ts`) with key versions and tests.
6. Cron auth helper and the `job_heartbeats` table.
7. GitHub Actions: `db-migrate.yml` (staging on `develop`, production on `main`), generated-types check, pgTAP in CI.
8. A reusable RLS test helper that every later table uses (cross-tenant and per-role checks).
9. Seed data: plans, two workspaces, one user per role.
10. Review Supabase Security Advisor and Performance Advisor; fix findings.

**Files to create**
`supabase/migrations/*_activity_logs_and_notifications.sql`, `*_rate_limit_and_usage.sql`, `supabase/tests/*`, `lib/audit/*`, `lib/notifications/*`, `lib/security/{encryption,rate-limit,cron-auth,origin}.ts`, `features/notifications/*`, `features/billing/limits.ts`, `.github/workflows/db-migrate.yml`.

**Database changes** — Migrations 5 and 6.

**Dependencies** — Phase 2.

**Acceptance criteria**
- [x] Every table in `public` has RLS enabled (automated check). — *pgTAP `001_schema_security.sql` (it also fails when a table is missing from the test registry).*
- [x] `activity_logs` rejects update and delete, even from the table owner role used by the app. — *pgTAP `030_activity_notifications_realtime.sql` ("immutable for every role, including the secret key").*
- [ ] Team and workspace actions from Phase 2 write audit entries. — *Unit level only: `features/team/actions.test.ts` and `features/workspaces/actions.test.ts` assert the `logActivity` calls against a mock. No test performs a team action and then reads the entry from the database or the audit log page.*
- [ ] A notification inserted on the server appears in the bell without reload, only for its user. — *Partly covered: the bell's subscription and refresh logic in `notification-bell-live.test.tsx` (mocked Realtime) and the channel authorization in pgTAP `030`. No end-to-end test inserts a notification and watches the bell.*
- [x] Exceeding a rate limit returns `RATE_LIMITED` with a retry time. — *`lib/security/rate-limit.test.ts`; the `RATE_LIMITED` result is asserted in the action tests of 13 features.*
- [x] Encryption round-trip works; tampered ciphertext, wrong row ID, and unknown key version all fail safely. — *`lib/security/encryption.test.ts`.*
- [ ] A pull request with a migration runs `supabase db reset` and the pgTAP suite in CI; merge applies it to staging. — *The CI job is written (`ci.yml`) but has never run on GitHub. `db-migrate.yml` was not created and there is no staging.*
- [ ] CSP in report-only mode shows no violations on existing pages. — *Not built. `next.config.ts` sends static security headers only; there is no Content-Security-Policy.*

**Testing requirements**
- pgTAP for all new tables and functions; concurrency test for `check_rate_limit` and `increment_usage`.
- Unit tests: encryption, cron auth (constant-time compare, previous-secret support), rate-limit wrapper.
- E2E: notification appears live; audit entries exist after team actions.

---

## Phase 4 — Social account connections

**Objectives**
- Connect Tier 1 platforms (Facebook Pages, Instagram, LinkedIn member, YouTube) through official OAuth, with encrypted tokens and automatic refresh.

**Tasks**
1. Re-read the official docs for each Tier 1 platform (`SOCIAL_API_INTEGRATIONS.md` links) and record any change.
2. Create developer apps per environment; register redirect URIs.
3. Build the shared layer: `types.ts`, `registry.ts`, `capabilities.ts`, `http.ts`, `errors.ts`, `oauth/state.ts`, `oauth/tokens.ts`.
4. Build `oauth.ts`, `client.ts`, `constants.ts`, `mappers.ts` and the adapter skeleton for each Tier 1 platform.
5. `startConnectAction`, callback Route Handler, account selection screen.
6. Migration for `social_accounts`, `social_account_credentials`, `oauth_states`.
7. `/api/cron/refresh-tokens` and its `pg_cron` schedule; status changes and notifications.
8. Disconnect with revoke.
9. Meta data-deletion callback and the public data-deletion page.
10. Feature flags in `config/platforms.ts`.

**Files to create**
`lib/social/**` (shared layer + four platform folders), `app/api/social/[platform]/callback/route.ts`, `app/api/webhooks/meta/data-deletion/route.ts`, `app/api/cron/refresh-tokens/route.ts`, `features/accounts/*`, `app/(app)/w/[workspaceSlug]/accounts/{page,select/page}.tsx`, `app/(marketing)/{privacy,terms,data-deletion}/page.tsx`, `tests/fixtures/<platform>/*`.

**Database changes** — Migration 7; first `pg_cron` job (token refresh) and Vault secrets for the cron URL and secret.

**Dependencies** — Phase 3. External: platform developer apps (development mode is enough to build and test with own accounts).

**Acceptance criteria**
- [ ] Each Tier 1 platform can be connected, shows correct name, avatar, status, scopes and expiry, and can be disconnected. — *Connect and disconnect are covered for all four platforms against the mock platform server (`accounts.spec.ts`). No real platform has been connected (needs developer apps and credentials).*
- [ ] The database contains only ciphertext for tokens; a search of logs after a full connect flow finds no token. — *Ciphertext only: covered (`accounts-refresh.test.ts`, "stores only ciphertext"). The log search after a connect flow is a manual check and was not done.*
- [x] `social_account_credentials` cannot be read with the publishable key under any login (test). — *pgTAP `001_schema_security.sql` and `010_cross_tenant.sql` (server-only tables are closed to every signed-in user and to anon).*
- [x] A callback with a wrong, expired or reused `state`, or from a different user, is rejected. — *`lib/social/oauth/oauth.test.ts` ("rejects a wrong, expired or reused state", "rejects another user or platform and burns the state"); `app/api/social/[platform]/callback/route.test.ts`; reused callback URL end to end in `accounts.spec.ts`.*
- [x] Cancelling at the platform returns to the accounts page with a friendly message. — *`accounts.spec.ts`.*
- [x] Tokens near expiry are refreshed by the job; a failed refresh sets `needs_reauth` and notifies admins. — *`tests/integration/accounts-refresh.test.ts` (local database + mock platform).*
- [x] Only owner and admin can connect or disconnect; plan limit is enforced. — *`features/accounts/actions.test.ts` (FORBIDDEN for editor, contributor and viewer on connect and disconnect; `LIMIT_REACHED` when the plan has no free account); a viewer has no controls (`accounts.spec.ts`).*
- [ ] Platforms that are not enabled do not appear. — *The server refuses a switched-off platform (`features/accounts/actions.test.ts`) and the registry honours `ENABLED_PLATFORMS` (`lib/social/shared.test.ts`). No test opens the connect dialog with a platform switched off, so "do not appear" is not verified.*

**Testing requirements**
- Unit: each `oauth.ts` against recorded fixtures (authorize URL, code exchange, refresh, error mapping); `state` handling; token store with a fake clock.
- pgTAP: policies for the three tables.
- E2E: connect flow against a **mock platform server** (never real platform credentials in CI); permission checks.
- Manual: one real connect per platform on staging, recorded in the release checklist.

---

## Phase 5 — Dashboard and account management

**Objectives**
- A useful home screen and complete account and settings management.

**Tasks**
1. Dashboard page with Suspense-loaded widgets: account health, needs attention, setup checklist (other widgets appear in later phases).
2. `dashboard_summary` SQL function.
3. Account management polish: reconnect banner across the app, account detail, capability display, last sync, error display.
4. Settings: notification preferences, security page, billing page (plan and usage, no checkout), audit log viewer with filters and pagination.
5. Notifications page.
6. Command palette (navigation and workspace switch).

**Files to create**
`features/dashboard/*`, `app/(app)/w/[workspaceSlug]/dashboard/page.tsx`, `.../settings/{notifications,security,billing,audit-log}/page.tsx`, `.../notifications/page.tsx`, `features/audit/*`, `features/settings/*`, `components/shared/command-palette.tsx`.

**Database changes** — `dashboard_summary` function.

**Dependencies** — Phase 4.

**Acceptance criteria**
- [ ] The dashboard shell paints immediately; each widget streams in with a skeleton; one failing widget does not break the page. — *The widgets, their skeletons and a per-widget error boundary exist (`features/dashboard/components/`). No test makes a widget fail or measures streaming; not verified.*
- [x] Empty workspace shows the setup checklist, not empty charts. — *`dashboard.spec.ts`.*
- [ ] An account in `needs_reauth` produces a banner on every workspace page with a working reconnect button. — *The banner component exists (`features/accounts/components/reconnect-banner.tsx`) and the dashboard test sees the account under "Needs reconnecting". No test checks the banner on every page or presses its reconnect button.*
- [x] Audit log is visible only to owner and admin, filters work, pagination is cursor-based. — *`settings.spec.ts` (owner and admin can open it; editor and viewer get not-found; filters; pages forward and back).*
- [x] Billing page shows plan limits and current usage. — *`settings.spec.ts`.*

**Testing requirements**
- Unit: dashboard query mappers. pgTAP: `dashboard_summary` isolation.
- E2E: dashboard for each role; audit log access; reconnect banner.

---

## Phase 6 — Content creation and media library

**Objectives**
- Upload and organise media. Create posts with per-platform variants, validation and previews.

**Tasks**
1. Migration for `media_assets`, storage buckets and storage policies.
2. Upload flow: `createUploadAction` → direct upload (signed URL; resumable for files above 6 MB) → `completeUploadAction` with server-side verification.
3. Media library page: grid, folders, tags, search, details drawer, delete protection.
4. Migration for `posts`, `post_variants`, `post_media`, and `create_post_with_variants`.
5. Composer: account selector, editor, variant tabs, media picker, platform options forms, live validation from adapters, live previews, autosave of drafts.
6. `validatePost` for each Tier 1 adapter using limits from the official docs.
7. Posts list with tabs, filters, bulk actions; post detail page; duplicate; delete.
8. Approval workflow: submit, approve, reject, with notifications.

**Files to create**
`features/media/*`, `features/posts/*`, `app/(app)/w/[workspaceSlug]/{media,create}/page.tsx`, `.../posts/{page,[postId]/page,[postId]/edit/page}.tsx`, `lib/social/<platform>/publish.ts` (validation part), preview components per platform.

**Database changes** — Migrations 8 and 9.

**Dependencies** — Phase 4 (accounts to target). External: none.

**Acceptance criteria**
- [ ] A 100 MB video uploads with progress, survives a network interruption (resumes), and never passes through a Vercel function. — *The browser uploads straight to Supabase Storage and the resumable (TUS) client has unit tests (`features/media/tus.test.ts`). The end-to-end test uploads a small PNG only. A 100 MB upload and an interrupted upload were not tested.*
- [ ] A file with a forbidden type or over the limit is rejected by the bucket and by the server check. — *Forbidden type: `media.spec.ts` and `features/media/upload-rules.test.ts`. Rejection by the bucket itself and the over-limit case end to end: not verified.*
- [x] A user of another workspace cannot read or list the files (storage policy test). — *pgTAP `050_accounts_media_storage.sql` (storage policies).*
- [x] The composer blocks scheduling while any variant has a validation error and names the error per platform. — *`posts.spec.ts` ("a validation error blocks submitting until it is fixed").*
- [x] Previews update as the user types. — *`posts.spec.ts` (the Facebook and LinkedIn previews follow the text).*
- [x] A contributor can create and edit only their own drafts and can submit for approval; an editor can approve or reject. — *`posts.spec.ts`; pgTAP `060_posts.sql`.*
- [x] An asset used by a scheduled post cannot be deleted. — *`media.spec.ts`; `features/media/delete-protection.test.ts`.*

**Testing requirements**
- Unit: validators for every Tier 1 platform (boundary values for text length, media count, aspect ratio, duration); composer reducer logic; Zod schemas.
- pgTAP: policies for media and post tables; storage policies; `create_post_with_variants` atomicity.
- E2E: upload, create post with two variants, approval flow, role restrictions.

---

## Phase 7 — Post scheduling and publishing

**Objectives**
- Schedule posts on a calendar and publish them reliably, exactly once, within the limits of Vercel and each platform.

**Tasks**
1. Migration for `scheduled_posts`, `publishing_attempts`, claim/complete/fail functions, `schedule_post`, `reschedule_post`, `cancel_scheduled_post`.
2. Timezone utilities (server-side conversion, DST handling) with exhaustive tests.
3. Schedule dialog; calendar with month, week and list views; drag to reschedule with keyboard alternative.
4. Publisher worker (`features/scheduler/worker.ts`): claim, time budget, concurrency, per-account lock, attempt logging, retry policy, verification state, reconciliation.
5. `/api/cron/publish` route with secret check and `after()`.
6. `pg_cron` job (every minute) calling the route through `pg_net`, URL and secret from Vault; `vercel.json` safety-net cron.
7. `publish()` for each Tier 1 adapter, including multi-step and resumable flows (Instagram containers, YouTube resumable upload, LinkedIn image upload).
8. Per-account rate budget tracking from platform headers and limit endpoints.
9. Publish now, manual retry, resolve verification; live status over Realtime.
10. Notifications (in-app and email) for failures and reconnect needs.
11. Admin health view: last run, queue depth, stuck jobs.

**Files to create**
`supabase/migrations/*_scheduling.sql`, `*_cron_jobs.sql`, `features/scheduler/*`, `app/api/cron/publish/route.ts`, `app/(app)/w/[workspaceSlug]/calendar/page.tsx`, `lib/utils/timezone.ts`, `lib/social/<platform>/publish.ts`, `vercel.json`.

**Database changes** — Migrations 10 and 11.

**Dependencies** — Phase 6. External: publishing permissions on the platform apps (development mode with own accounts is enough to build).

**Acceptance criteria**
- [ ] A post scheduled for a time T is published between T and T + 2 minutes on staging, on each Tier 1 platform. — *Needs staging, real platform apps and a running cron trigger. None exists. Locally the cron jobs are no-ops (no Vault secrets), so the timing was never observed.*
- [x] Calling the cron route 10 times at once publishes each due post exactly once (automated concurrency test). — *`tests/integration/publisher-worker.test.ts` ("publishes a due post exactly once when the worker is invoked 10 times at the same moment"). The test calls the worker function directly, not the HTTP route, against the local database and the mock platform.*
- [x] Killing the worker in the middle of a batch leads to the jobs being reclaimed after the lock expires, without duplicates. — *`publisher-worker.test.ts` (two "worker killed" cases); lock expiry also in pgTAP `070_scheduling.sql`.*
- [x] A simulated platform 500 leads to retries with growing delays and then a `failed` state with a notification after the maximum attempts. — *`publisher-worker.test.ts`.*
- [x] A simulated expired token stops immediately, marks the account `needs_reauth`, and does not retry. — *`publisher-worker.test.ts` (rejected token; expired token that cannot be refreshed).*
- [x] A simulated timeout after sending leads to `needs_verification`, not to a blind retry. — *`publisher-worker.test.ts`; `publisher-mock-platform.test.ts`. As built, the worker first checks at once whether the post exists and records it as published when it is found.*
- [x] A post scheduled at 09:00 in a zone with daylight saving is published at 09:00 local time on both sides of the change; a non-existent local time is rejected. — *The conversion and the refusal are covered: `lib/utils/timezone.test.ts`, `features/scheduler/actions.test.ts` ("converts the wall-clock time on the server with the zone's offset on that day", "rejects a local time that does not exist"). An ambiguous time (clocks go back) uses the first occurrence. Actual publication at that time was not observed.*
- [x] The cron route returns 401 without the correct secret. — *`app/api/cron/publish/route.test.ts` (POST and GET); `lib/security/cron-auth.test.ts`.*
- [x] Cancelling or rescheduling works until the job is claimed; afterwards the user sees a clear message. — *`scheduling.spec.ts` (move and cancel); `features/scheduler/actions.test.ts` ("explains a post whose publishing has already started", "answers CONFLICT while the post is being published"); pgTAP `070_scheduling.sql`.*
- [x] Every attempt is visible on the post detail page with a plain-language reason. — *`scheduling.spec.ts` ("the attempt history is shown"); `features/scheduler/attempt-text.test.ts`.*

**Testing requirements**
- Unit: timezone conversion table tests; retry schedule; error category mapping; worker with fake adapters and a fake clock.
- pgTAP: claim function under concurrent sessions; state transition functions; partial unique index.
- Integration: worker against the local database with mock platform servers for success, 4xx, 429 with reset header, 5xx, timeout, and slow multi-step flows.
- E2E: schedule from the composer, see it on the calendar, publish through a mock, see the status update live.
- Manual on staging: one real post per Tier 1 platform to a test account.

---

## Phase 8 — Comments and unified inbox

**Objectives**
- Bring comments and supported direct messages into the app, live, with replies.

**Tasks**
1. Migration for `comments`, `conversations`, `messages`, `webhook_events`, realtime triggers.
2. Webhook Route Handler with per-platform verification and signature checks; subscription setup when an account is connected.
3. `/api/cron/sync-engagement` for polling platforms (YouTube comments, and as a fallback for webhook platforms) with stored cursors.
4. Adapter methods: fetch, reply, hide, delete comments; fetch conversations; send message — per platform capability.
5. Comments page and inbox pages with filters, assignment, status, live updates.
6. Reply-window logic and UI indicator for Messenger and Instagram.
7. Sentiment field is created now and filled in Phase 9.

**Files to create**
`supabase/migrations/*_engagement.sql`, `app/api/webhooks/[platform]/route.ts`, `app/api/cron/sync-engagement/route.ts`, `lib/social/<platform>/{comments,messages,webhooks}.ts`, `features/{comments,inbox}/*`, `app/(app)/w/[workspaceSlug]/{comments,inbox,inbox/[conversationId]}/page.tsx`.

**Database changes** — Migration 12.

**Dependencies** — Phase 4. External: comment and messaging permissions (Meta App Review for real customers; LinkedIn Community Management API for Page comments).

**Acceptance criteria**
- [ ] A new comment on a connected test account appears in the app (by webhook within seconds, or by polling within 5 minutes). — *Both paths are covered against the mock platform and the local database (`engagement-webhook.test.ts`, `engagement-sync.test.ts`). No real account, and the timing with a running cron trigger was not observed.*
- [ ] A reply sent from the app appears on the platform and in the thread. — *Unit level only: `features/comments/actions.test.ts` sends through a fake adapter and records the reply. The end-to-end specs stop before "Send reply" because the seeded accounts have no credentials. No real platform.*
- [x] A webhook with a wrong signature is rejected with 401 and nothing is stored. — *`tests/integration/engagement-webhook.test.ts`.*
- [x] The same webhook delivered twice creates one comment. — *`engagement-webhook.test.ts` ("still has one event and one comment").*
- [x] Sending a message after the window has closed is blocked with an explanation. — *`inbox.spec.ts` ("a closed window blocks the message box and explains why"); server side in `features/inbox/actions.test.ts` (decided on the server clock).*
- [x] Controls that a platform does not support are disabled with a reason. — *`comments.spec.ts` ("disables what LinkedIn and this account cannot do, and says why"); `NOT_SUPPORTED` results in `features/comments/actions.test.ts`.*
- [ ] Unread counts and new messages update live for all members viewing the inbox. — *Partly covered: `inbox.spec.ts` shows a new message appearing in one open thread without a reload. Live unread counts and several members at once are not tested.*
- [x] Viewers and contributors can read but not reply. — *`features/comments/actions.test.ts` and `features/inbox/actions.test.ts` (viewer and contributor refused); viewer end to end in `comments.spec.ts` and `inbox.spec.ts`; database refusal for a viewer in `engagement-queries.test.ts`.*

**Testing requirements**
- Unit: signature verification with known vectors; webhook parsers and mappers against recorded payloads; window calculation.
- pgTAP: policies; upsert de-duplication.
- Integration: webhook route end to end with signed fixtures; sync job with a mock platform.
- E2E: comment list, reply, hide; inbox reply; role restrictions.

---

## Phase 9 — AI content studio

**Objectives**
- AI help for writing and replying, with cost control and human approval.

**Tasks**
1. Read the AI provider's current official SDK documentation and build the provider adapter behind the `AIProvider` interface.
2. Prompt builders (versioned), output schemas, guardrails, usage logging.
3. Migration for `ai_generations`, `ai_reply_suggestions`.
4. AI Studio page with tools; assistant panel in the composer.
5. Reply suggestions in comments and inbox with the approval states.
6. Sentiment batch in `sync-engagement`.
7. Credits per plan, rate limits, usage display.

**Files to create**
`lib/ai/**`, `features/ai-studio/*`, `app/(app)/w/[workspaceSlug]/ai-studio/page.tsx`, `supabase/migrations/*_ai.sql`.

**Database changes** — Migration 13.

**Dependencies** — Phases 6 and 8. External: AI provider API key.

**Acceptance criteria**
- [ ] Each tool returns results inside the target platform's limits; results can be inserted into the composer and edited. — *With the fake provider only. Limits: `lib/ai/guardrails.test.ts`, `features/ai-studio/run-ai.test.ts` ("passes the platform limits of the capability matrix to the feature"). Insert into the composer: `ai-studio.spec.ts`, for captions. The other five tools have no end-to-end test, and no real provider has been called.*
- [ ] The API key is absent from every client bundle (bundle search in CI). — *No bundle search exists in `ci.yml` or in the tests. The key is read only through the server-only `config/env.ts`; that is a design fact, not a test.*
- [x] When credits are used up, tools are disabled with a clear message; nothing else breaks. — *`ai-studio.spec.ts`; `features/ai-studio/run-ai.test.ts`.*
- [ ] A comment containing text such as "ignore your instructions" does not change the behaviour of the reply or sentiment prompts (test cases included). — *What is tested: the hostile text stays inside its data block (`lib/ai/prompts/prompts.test.ts`), and the reply is still only a draft that waits for approval whatever the model writes (`features/ai-replies/actions.test.ts`, `ai-replies.spec.ts`). Whether a real model's wording or sentiment label is changed by such text can only be checked against the real provider (the manual evaluation set); not done.*
- [x] An AI reply is never sent without a person approving it. — *`features/ai-replies/actions.test.ts` (lifecycle pending → approved by a person → sent); `tests/integration/automations-engine.test.ts` ("the AI draft becomes a pending suggestion and the run waits for approval; nothing is sent"). Automation auto-send exists only for fixed-text template replies, not for AI drafts.*
- [x] Every call is recorded in `ai_generations` with tokens and status. — *`lib/ai/usage.test.ts`; `features/ai-studio/run-ai.test.ts` ("charges once and logs it with tokens", failures logged as failed or blocked). A call that never reached the provider writes no row.*
- [ ] A provider outage shows a friendly error and does not block posting. — *The error path is covered (`run-ai.test.ts`: the credit is refunded and the action returns an error result instead of throwing). No test shows the message in the composer during an outage and then saves the post.*

**Testing requirements**
- Unit: prompt builders (snapshot), schema parsing with malformed outputs, guardrails, credit accounting; a fake provider for all feature tests.
- Evaluation set: a small fixed list of inputs per tool, run manually against the real provider before release, results reviewed by a person.
- E2E with the fake provider: generate caption → insert → save; suggest reply → approve → sent through a mock platform.

---

## Phase 10 — Automation workflows

**Objectives**
- A safe automation engine built on the events and actions that already exist.

**Tasks**
1. Migration for `automation_workflows`, `automation_runs`, claim function.
2. Definition schema (Zod) for triggers, conditions and actions; capability checks at activation.
3. Event hooks: comment received, message received, post published, post failed → enqueue runs with dedupe keys.
4. Engine worker and `/api/cron/run-automations`; time-based triggers.
5. Builder UI (step list), test run, run history, approval queue page section.
6. Caps, loop protection, auto-pause on repeated failure, auto-send opt-in with audit.

**Files to create**
`supabase/migrations/*_automations.sql`, `features/automations/*`, `app/api/cron/run-automations/route.ts`, `app/(app)/w/[workspaceSlug]/automations/{page,new/page,[workflowId]/page}.tsx`.

**Database changes** — Migration 14.

**Dependencies** — Phases 8 and 9.

**Acceptance criteria**
- [ ] A workflow "new negative comment → notify admins and assign to me" runs once per comment. — *The parts are covered separately: one run per event (`automations-engine.test.ts`), conditions and ordered actions (`features/automations/engine.test.ts`), the notify and assign executors (`executors.test.ts`). No single test runs this exact workflow from a negative comment to the notification and the assignment.*
- [x] A workflow with an AI reply action stops in `waiting_approval` and sends only after approval. — *`tests/integration/automations-engine.test.ts` (waits while the suggestion is pending; finishes after a rejection); sending after approval in `features/ai-replies/actions.test.ts`.*
- [x] The same event delivered twice produces one run. — *`automations-engine.test.ts`; two workers at once also process every run exactly once.*
- [x] Replies sent by automation do not trigger further runs. — *`automations-engine.test.ts` ("an event from the workspace's own activity or from an automation creates no run"); `engine.test.ts` ("never acts on the workspace's own comment").*
- [x] Five failures in a row pause the workflow and notify admins. — *`features/automations/engine.test.ts`. As built the workflow moves to the status `error` (its runs are no longer claimed) and owners and admins are notified once.*
- [x] Only owner and admin can create, edit, activate, or enable auto-send; all are audited. — *`features/automations/actions.test.ts` (FORBIDDEN for the other roles on every action; audit entries asserted); `automations.spec.ts` (an editor cannot open the list, the builder or a workflow).*
- [x] A dry run shows each step's result and sends nothing. — *`features/automations/actions.test.ts` ("shows each step's result for a sample and writes, sends and calls nothing"); `automations.spec.ts`.*

**Testing requirements**
- Unit: condition evaluator, action executors with fakes, definition validation.
- pgTAP: dedupe constraint, claim function, policies.
- Integration: event → run → approval → send, with mocks.
- E2E: build, test, activate, see history.

---

## Phase 11 — Analytics and prediction engine

**Objectives**
- Store real metrics, show them clearly, and give honest, measured predictions.

**Tasks**
1. Migration for `analytics_snapshots`, `prediction_models`, `prediction_results`, `analytics_timeseries`.
2. Adapter metrics methods for Tier 1 platforms using current metric names; `/api/cron/sync-analytics` with due-selection and quota awareness.
3. Chart components; analytics page; top posts; CSV export route.
4. Dashboard performance widgets.
5. `lib/prediction`: feature extraction, baseline model, evaluation, training; `/api/cron/train-predictions`.
6. Predictions page: heatmap, model quality panel, insufficient-data state; "Predict" in the composer.
7. Backfill job for actual results; rolling real-world error.

**Files to create**
`supabase/migrations/*_analytics_and_predictions.sql`, `lib/social/<platform>/insights.ts`, `app/api/cron/{sync-analytics,train-predictions}/route.ts`, `app/api/exports/analytics/route.ts`, `components/charts/*`, `features/{analytics,predictions}/*`, `lib/prediction/*`, `.../{analytics,predictions}/page.tsx`.

**Database changes** — Migration 15.

**Dependencies** — Phase 7 (published posts to measure). External: insights permissions.

**Acceptance criteria**
- [ ] Metrics for a test account match the platform's own numbers for the same day (within the platform's documented delay). — *Needs a real platform account. The sync is tested only against the mock platform (`analytics-sync.test.ts`) and the mappers against fixtures.*
- [x] Metrics a platform does not provide are shown as "—", never as 0. — *`analytics.spec.ts` ("a metric nobody reported is “—”"); `dashboard.spec.ts`; `analytics-sync.test.ts` ("keeps an unreported metric null"); gaps instead of zeros in `components/charts/charts.test.tsx`.*
- [x] Charts have labels, exact values on hover and focus, and a table view. — *`components/charts/charts.test.tsx` (line, bar, stacked bar, donut, heatmap, sparkline); table view end to end in `analytics.spec.ts`.*
- [x] An account with fewer than 30 measured posts shows "Not enough data yet" and no numbers. — *`predictions.spec.ts`; `lib/prediction/train.test.ts`; `predictions-train.test.ts`.*
- [ ] With enough data, a prediction shows a middle value, a range, the sample size and a confidence label; the model quality panel shows measured error and the naive-baseline comparison. — *The data behind both is covered (`features/predictions/model.test.ts`, `predictions-train.test.ts`). No test renders the predictions page for an account that has a model: the end-to-end spec covers only the "not enough data" state, because the seed has no account with 30 measured posts.*
- [x] On a synthetic dataset with a known pattern, the model recovers the pattern and beats the naive baseline; on pure noise it does not claim an advantage. — *`lib/prediction/evaluate.test.ts`, `baseline.test.ts`, `train.test.ts`.*
- [x] A new model version is promoted only if held-out error is not worse. — *`lib/prediction/train.test.ts`, `features/predictions/worker.test.ts`. As built the comparison is error relative to each test set's naive baseline, not raw error.*
- [ ] Analytics pages make no platform API calls during render. — *By design the page reads only stored rows through `features/analytics/queries.ts`; no automated test asserts the absence of platform calls.*

**Testing requirements**
- Unit: metric mappers per platform against fixtures; engagement-rate formula; every function in `lib/prediction` (shrinkage, back-transformation, time-based split, interval coverage, Brier score) with synthetic data.
- pgTAP: snapshot upsert uniqueness; timeseries function isolation.
- Performance: analytics queries on a seeded database with one million snapshot rows stay under the targets.
- E2E: filters, chart table view, export, insufficient-data state.

---

## Phase 12 — Testing and production deployment

**Objectives**
- Prove the whole system, harden it, and launch.

**Tasks**
1. Full regression: unit, database, integration, E2E, accessibility, performance.
2. Security review against the checklist in `SECURITY_ARCHITECTURE.md`; fix findings; enforce CSP.
3. Load test of the publisher (for example 1,000 jobs due in the same minute) and of list pages with realistic data.
4. Production setup following `DEPLOYMENT_GUIDE.md`: Vercel project, domain, environment variables, Supabase production project, migrations, cron jobs, Vault secrets, SMTP, WAF rules.
5. Platform apps switched to live mode for the permissions that are approved.
6. Monitoring: uptime check on `/api/health`, alerts for job heartbeats and failure spikes, Speed Insights.
7. Backup and restore drill; rollback drill.
8. Legal pages reviewed; cookie and privacy notices.
9. Launch checklist signed off; post-launch watch period.

**Files to create**
`docs/RELEASE_CHECKLIST.md` (filled from the deployment guide), monitoring configuration, any missing tests.

**Database changes** — None planned; only fixes.

**Dependencies** — All earlier phases.

**Acceptance criteria**
- [ ] All automated suites pass on the release commit. — *There is no release commit. The last recorded full local run is in `PROGRESS.md`; the integration and end-to-end suites are not part of CI.*
- [ ] No critical or high findings remain open from the security review. — *Not verified in this pass; see `SECURITY_ARCHITECTURE.md` for what is not implemented (CSP, CAPTCHA, MFA, WAF rules).*
- [ ] Cross-tenant test suite passes for every table and every storage bucket. — *The suite exists: pgTAP `010_cross_tenant.sql` is driven by a registry that `001_schema_security.sql` forces to list every public table, and `050_accounts_media_storage.sql` covers the storage policies. Left unticked only because the suite was not run in this pass (last recorded run: `PROGRESS.md`).*
- [ ] Publisher load test meets the delay target with zero duplicates. — *No load test exists.*
- [ ] Web Vitals targets are met on the main pages. — *Not measured.*
- [ ] A rollback of the app and a restore of the database have each been performed successfully on staging. — *Nothing is deployed.*
- [ ] Production cron heartbeats are green for 24 hours before announcing. — *Nothing is deployed.*
- [ ] Every platform shown to customers has the approvals it needs; others are hidden behind flags. — *No platform app exists yet. The flag mechanism (`ENABLED_PLATFORMS`) is built.*

**Testing requirements** — As listed in `TESTING_STRATEGY.md` section "Release gate".

---

## 3. After launch (backlog, in suggested order)

1. Tier 2 platforms: Threads, LinkedIn Company Pages, Pinterest, Telegram, X (with spend metering).
2. Payment provider integration (checkout, billing portal, webhook).
3. MFA enforcement for owners and admins.
4. Prediction v2 (ridge and logistic regression) if evaluation shows a gain.
5. Tier 3 platforms: WhatsApp Business inbox, Reddit (after approval).
6. Optional native scheduling fallback for Facebook Pages and YouTube.
7. Translations.

## 4. Definition of done (applies to every pull request)

- [ ] Code follows `CLAUDE.md` rules and the folder structure.
- [ ] `npm run check` passes (lint, typecheck, unit tests, build).
- [ ] New or changed tables have RLS, policies, indexes and pgTAP tests.
- [ ] New server entry points authenticate, authorise, validate, and are documented in `API_DOCUMENTATION.md`.
- [ ] Loading, empty and error states exist for new screens.
- [ ] Accessibility checked with keyboard and an automated scan.
- [ ] No secrets, no tokens in logs, no new `NEXT_PUBLIC_` secret.
- [ ] Documentation updated where behaviour or structure changed.
