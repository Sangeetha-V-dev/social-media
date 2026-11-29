# SocialFlow AI — Development Roadmap

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Twelve phases. Each phase ends in something that works and is tested. Do not start a phase before the one it depends on is accepted.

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
1. Create the app with `create-next-app` (TypeScript, ESLint, Tailwind, App Router, `src/` directory, Turbopack). Pin Next.js to 16.4.5 or later.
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
`next.config.ts`, `eslint.config.mjs`, `postcss.config.mjs`, `vitest.config.mts`, `playwright.config.ts`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/not-found.tsx`, `src/app/error.tsx`, `src/app/global-error.tsx`, `src/app/(marketing)/page.tsx`, `src/components/ui/*`, `src/components/layout/*`, `src/components/shared/*`, `src/config/env.ts`, `src/config/site.ts`, `src/lib/utils/*`, `src/lib/logger.ts`, `.github/workflows/ci.yml`.

**Database changes** — None.

**Dependencies** — None.

**Acceptance criteria**
- [ ] `npm run dev`, `npm run build`, `npm run lint`, `npm run typecheck`, `npm run test` all pass.
- [ ] No UI library other than the approved small dependencies is in `package.json`. No `tailwind.config.*` file exists.
- [ ] Every component works with keyboard only and in both themes.
- [ ] Text and UI contrast meets WCAG AA (measured, results noted in the pull request).
- [ ] The shell is usable at 360 px, 768 px and 1440 px width.
- [ ] CI runs on every pull request.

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
2. Add the four Supabase client files and `src/proxy.ts` using the current official pattern (`updateSession`, `getClaims()`).
3. Build the DAL: `getSession`, `requireWorkspace`, `permissions`.
4. Auth pages and Server Actions; `/auth/confirm` and `/auth/callback` Route Handlers; email templates with the `token_hash` link.
5. Migrations: `profiles`, `subscription_plans`, `workspaces`, `workspace_members`, `workspace_invitations`, helper functions, workspace functions, core RLS.
6. Onboarding, workspace switcher, `/workspaces` page, workspace settings.
7. Team page: invite, resend, revoke, accept, change role, remove, leave.
8. Profile settings and theme persistence in `profiles`.
9. Configure Supabase Auth: custom SMTP, redirect allow-list, CAPTCHA, password rules.

**Files to create**
`src/proxy.ts`, `src/lib/supabase/{client,server,proxy,admin}.ts`, `src/lib/dal/*`, `src/lib/security/safe-redirect.ts`, `src/app/(auth)/*`, `src/app/auth/confirm/route.ts`, `src/app/auth/callback/route.ts`, `src/app/(app)/layout.tsx`, `src/app/(app)/onboarding/page.tsx`, `src/app/(app)/workspaces/page.tsx`, `src/app/(app)/invite/[token]/page.tsx`, `src/app/(app)/w/[workspaceSlug]/layout.tsx`, `.../team/page.tsx`, `.../settings/{profile,workspace}/page.tsx`, `src/features/{auth,profile,workspaces,team}/*`, `supabase/config.toml`, `supabase/templates/*`, `supabase/seed.sql`, `src/types/database.types.ts`.

**Database changes** — Migrations 2, 3, 4 from `DATABASE_SCHEMA.md` section 9 (plus migration 1 for the `private` schema).

**Dependencies** — Phase 1. External: SMTP provider.

**Acceptance criteria**
- [ ] Full flow works locally and on staging: register → verify → onboarding → dashboard placeholder.
- [ ] Password reset works. Invalid or reused links show a clear error.
- [ ] A signed-out visit to `/w/...` redirects to `/login` and returns to the original page after login.
- [ ] A member of workspace A who opens `/w/<slug-of-B>/...` gets not-found.
- [ ] Invitations: correct email can accept once; wrong email cannot; expired or revoked tokens fail.
- [ ] Role changes take effect on the next request without signing out.
- [ ] Sign-up and reset never reveal whether an email exists.
- [ ] `getSession()` is not used for authorization anywhere on the server (lint rule or code search).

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
`supabase/migrations/*_activity_logs_and_notifications.sql`, `*_rate_limit_and_usage.sql`, `supabase/tests/*`, `src/lib/audit/*`, `src/lib/notifications/*`, `src/lib/security/{encryption,rate-limit,cron-auth,origin}.ts`, `src/features/notifications/*`, `src/features/billing/limits.ts`, `.github/workflows/db-migrate.yml`.

**Database changes** — Migrations 5 and 6.

**Dependencies** — Phase 2.

**Acceptance criteria**
- [ ] Every table in `public` has RLS enabled (automated check).
- [ ] `activity_logs` rejects update and delete, even from the table owner role used by the app.
- [ ] Team and workspace actions from Phase 2 write audit entries.
- [ ] A notification inserted on the server appears in the bell without reload, only for its user.
- [ ] Exceeding a rate limit returns `RATE_LIMITED` with a retry time.
- [ ] Encryption round-trip works; tampered ciphertext, wrong row ID, and unknown key version all fail safely.
- [ ] A pull request with a migration runs `supabase db reset` and the pgTAP suite in CI; merge applies it to staging.
- [ ] CSP in report-only mode shows no violations on existing pages.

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
`src/lib/social/**` (shared layer + four platform folders), `src/app/api/social/[platform]/callback/route.ts`, `src/app/api/webhooks/meta/data-deletion/route.ts`, `src/app/api/cron/refresh-tokens/route.ts`, `src/features/accounts/*`, `src/app/(app)/w/[workspaceSlug]/accounts/{page,select/page}.tsx`, `src/app/(marketing)/{privacy,terms,data-deletion}/page.tsx`, `tests/fixtures/<platform>/*`.

**Database changes** — Migration 7; first `pg_cron` job (token refresh) and Vault secrets for the cron URL and secret.

**Dependencies** — Phase 3. External: platform developer apps (development mode is enough to build and test with own accounts).

**Acceptance criteria**
- [ ] Each Tier 1 platform can be connected, shows correct name, avatar, status, scopes and expiry, and can be disconnected.
- [ ] The database contains only ciphertext for tokens; a search of logs after a full connect flow finds no token.
- [ ] `social_account_credentials` cannot be read with the publishable key under any login (test).
- [ ] A callback with a wrong, expired or reused `state`, or from a different user, is rejected.
- [ ] Cancelling at the platform returns to the accounts page with a friendly message.
- [ ] Tokens near expiry are refreshed by the job; a failed refresh sets `needs_reauth` and notifies admins.
- [ ] Only owner and admin can connect or disconnect; plan limit is enforced.
- [ ] Platforms that are not enabled do not appear.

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
`src/features/dashboard/*`, `src/app/(app)/w/[workspaceSlug]/dashboard/page.tsx`, `.../settings/{notifications,security,billing,audit-log}/page.tsx`, `.../notifications/page.tsx`, `src/features/audit/*`, `src/features/settings/*`, `src/components/shared/command-palette.tsx`.

**Database changes** — `dashboard_summary` function.

**Dependencies** — Phase 4.

**Acceptance criteria**
- [ ] The dashboard shell paints immediately; each widget streams in with a skeleton; one failing widget does not break the page.
- [ ] Empty workspace shows the setup checklist, not empty charts.
- [ ] An account in `needs_reauth` produces a banner on every workspace page with a working reconnect button.
- [ ] Audit log is visible only to owner and admin, filters work, pagination is cursor-based.
- [ ] Billing page shows plan limits and current usage.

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
`src/features/media/*`, `src/features/posts/*`, `src/app/(app)/w/[workspaceSlug]/{media,create}/page.tsx`, `.../posts/{page,[postId]/page,[postId]/edit/page}.tsx`, `src/lib/social/<platform>/publish.ts` (validation part), preview components per platform.

**Database changes** — Migrations 8 and 9.

**Dependencies** — Phase 4 (accounts to target). External: none.

**Acceptance criteria**
- [ ] A 100 MB video uploads with progress, survives a network interruption (resumes), and never passes through a Vercel function.
- [ ] A file with a forbidden type or over the limit is rejected by the bucket and by the server check.
- [ ] A user of another workspace cannot read or list the files (storage policy test).
- [ ] The composer blocks scheduling while any variant has a validation error and names the error per platform.
- [ ] Previews update as the user types.
- [ ] A contributor can create and edit only their own drafts and can submit for approval; an editor can approve or reject.
- [ ] An asset used by a scheduled post cannot be deleted.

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
`supabase/migrations/*_scheduling.sql`, `*_cron_jobs.sql`, `src/features/scheduler/*`, `src/app/api/cron/publish/route.ts`, `src/app/(app)/w/[workspaceSlug]/calendar/page.tsx`, `src/lib/utils/timezone.ts`, `src/lib/social/<platform>/publish.ts`, `vercel.json`.

**Database changes** — Migrations 10 and 11.

**Dependencies** — Phase 6. External: publishing permissions on the platform apps (development mode with own accounts is enough to build).

**Acceptance criteria**
- [ ] A post scheduled for a time T is published between T and T + 2 minutes on staging, on each Tier 1 platform.
- [ ] Calling the cron route 10 times at once publishes each due post exactly once (automated concurrency test).
- [ ] Killing the worker in the middle of a batch leads to the jobs being reclaimed after the lock expires, without duplicates.
- [ ] A simulated platform 500 leads to retries with growing delays and then a `failed` state with a notification after the maximum attempts.
- [ ] A simulated expired token stops immediately, marks the account `needs_reauth`, and does not retry.
- [ ] A simulated timeout after sending leads to `needs_verification`, not to a blind retry.
- [ ] A post scheduled at 09:00 in a zone with daylight saving is published at 09:00 local time on both sides of the change; a non-existent local time is rejected.
- [ ] The cron route returns 401 without the correct secret.
- [ ] Cancelling or rescheduling works until the job is claimed; afterwards the user sees a clear message.
- [ ] Every attempt is visible on the post detail page with a plain-language reason.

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
`supabase/migrations/*_engagement.sql`, `src/app/api/webhooks/[platform]/route.ts`, `src/app/api/cron/sync-engagement/route.ts`, `src/lib/social/<platform>/{comments,messages,webhooks}.ts`, `src/features/{comments,inbox}/*`, `src/app/(app)/w/[workspaceSlug]/{comments,inbox,inbox/[conversationId]}/page.tsx`.

**Database changes** — Migration 12.

**Dependencies** — Phase 4. External: comment and messaging permissions (Meta App Review for real customers; LinkedIn Community Management API for Page comments).

**Acceptance criteria**
- [ ] A new comment on a connected test account appears in the app (by webhook within seconds, or by polling within 5 minutes).
- [ ] A reply sent from the app appears on the platform and in the thread.
- [ ] A webhook with a wrong signature is rejected with 401 and nothing is stored.
- [ ] The same webhook delivered twice creates one comment.
- [ ] Sending a message after the window has closed is blocked with an explanation.
- [ ] Controls that a platform does not support are disabled with a reason.
- [ ] Unread counts and new messages update live for all members viewing the inbox.
- [ ] Viewers and contributors can read but not reply.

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
`src/lib/ai/**`, `src/features/ai-studio/*`, `src/app/(app)/w/[workspaceSlug]/ai-studio/page.tsx`, `supabase/migrations/*_ai.sql`.

**Database changes** — Migration 13.

**Dependencies** — Phases 6 and 8. External: AI provider API key.

**Acceptance criteria**
- [ ] Each tool returns results inside the target platform's limits; results can be inserted into the composer and edited.
- [ ] The API key is absent from every client bundle (bundle search in CI).
- [ ] When credits are used up, tools are disabled with a clear message; nothing else breaks.
- [ ] A comment containing text such as "ignore your instructions" does not change the behaviour of the reply or sentiment prompts (test cases included).
- [ ] An AI reply is never sent without a person approving it.
- [ ] Every call is recorded in `ai_generations` with tokens and status.
- [ ] A provider outage shows a friendly error and does not block posting.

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
`supabase/migrations/*_automations.sql`, `src/features/automations/*`, `src/app/api/cron/run-automations/route.ts`, `src/app/(app)/w/[workspaceSlug]/automations/{page,new/page,[workflowId]/page}.tsx`.

**Database changes** — Migration 14.

**Dependencies** — Phases 8 and 9.

**Acceptance criteria**
- [ ] A workflow "new negative comment → notify admins and assign to me" runs once per comment.
- [ ] A workflow with an AI reply action stops in `waiting_approval` and sends only after approval.
- [ ] The same event delivered twice produces one run.
- [ ] Replies sent by automation do not trigger further runs.
- [ ] Five failures in a row pause the workflow and notify admins.
- [ ] Only owner and admin can create, edit, activate, or enable auto-send; all are audited.
- [ ] A dry run shows each step's result and sends nothing.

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
5. `src/lib/prediction`: feature extraction, baseline model, evaluation, training; `/api/cron/train-predictions`.
6. Predictions page: heatmap, model quality panel, insufficient-data state; "Predict" in the composer.
7. Backfill job for actual results; rolling real-world error.

**Files to create**
`supabase/migrations/*_analytics_and_predictions.sql`, `src/lib/social/<platform>/insights.ts`, `src/app/api/cron/{sync-analytics,train-predictions}/route.ts`, `src/app/api/exports/analytics/route.ts`, `src/components/charts/*`, `src/features/{analytics,predictions}/*`, `src/lib/prediction/*`, `.../{analytics,predictions}/page.tsx`.

**Database changes** — Migration 15.

**Dependencies** — Phase 7 (published posts to measure). External: insights permissions.

**Acceptance criteria**
- [ ] Metrics for a test account match the platform's own numbers for the same day (within the platform's documented delay).
- [ ] Metrics a platform does not provide are shown as "—", never as 0.
- [ ] Charts have labels, exact values on hover and focus, and a table view.
- [ ] An account with fewer than 30 measured posts shows "Not enough data yet" and no numbers.
- [ ] With enough data, a prediction shows a middle value, a range, the sample size and a confidence label; the model quality panel shows measured error and the naive-baseline comparison.
- [ ] On a synthetic dataset with a known pattern, the model recovers the pattern and beats the naive baseline; on pure noise it does not claim an advantage.
- [ ] A new model version is promoted only if held-out error is not worse.
- [ ] Analytics pages make no platform API calls during render.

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
- [ ] All automated suites pass on the release commit.
- [ ] No critical or high findings remain open from the security review.
- [ ] Cross-tenant test suite passes for every table and every storage bucket.
- [ ] Publisher load test meets the delay target with zero duplicates.
- [ ] Web Vitals targets are met on the main pages.
- [ ] A rollback of the app and a restore of the database have each been performed successfully on staging.
- [ ] Production cron heartbeats are green for 24 hours before announcing.
- [ ] Every platform shown to customers has the approvals it needs; others are hidden behind flags.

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
