# SocialFlow AI — Progress checklist

Tracks the twelve phases of `DEVELOPMENT_ROADMAP.md`. "Done" means written and covered by an automated check that is named in the note. "Blocked" names what is missing.

Legend: `[x]` done and verified · `[~]` written, not fully verified · `[ ]` not started · `[!]` blocked

State on 2026-11-30: **built, not deployed.** Everything runs against the local Supabase stack, a mock platform server (`tests/helpers/mock-platform/`) and a fake AI provider. No real social platform, no real AI provider and no hosted environment has been used. The hosted Supabase project has no schema.

Last full verification (2026-12-01, on the final code and a freshly reset local database):

| Suite | Result |
|---|---|
| Unit and component tests (`npm run test`) | 3,517 pass in 150 files |
| Database tests, pgTAP (`npm run test:db`) | 1,796 pass in 14 files |
| Integration tests (`npm run test:integration`) | 136 pass in 11 files |
| End-to-end, desktop Chromium (`npm run test:e2e`) | 134 pass in 18 spec files |
| End-to-end, phone size (Pixel 7 profile) | 134 pass in 18 spec files |
| Lint, typecheck, production build | clean |

The end-to-end suites were run one worker at a time, in groups of spec files, because of the memory available on the development machine. Two tests needed a second run to pass under load (a calendar keyboard step and "publish now"); both were then made robust (key press on the element, longer time limit) and passed in the final run. Database migration 18 (`20261130100200_security_hardening.sql`) was added after the documentation pass: see the addendum at the end of `SECURITY_ARCHITECTURE.md` and `DATABASE_SCHEMA.md`.

The acceptance criteria of each phase are marked one by one in `DEVELOPMENT_ROADMAP.md`.

## Phase 1 — Project foundation and design system

- [x] Next.js 16 app, strict TypeScript, `@/*` alias, no `src/` directory
- [x] `next.config.ts`: Cache Components, typed routes (all hrefs through `lib/constants/routes.ts`), static security headers, Tailwind through `@tailwindcss/turbopack`
- [x] Design tokens in `app/globals.css`; contrast measured for both themes (`lib/utils/contrast.test.ts`)
- [x] Fonts through `next/font`; theme class set before first paint by an inline script that reads the `theme` cookie (`public-pages.spec.ts`)
- [x] ESLint flat config with import-boundary rules; Vitest; Playwright
- [~] CI workflow `ci.yml` (lint, typecheck, unit tests, build; migrations, pgTAP, generated-types check) — written, never run on GitHub; it does not run the integration or end-to-end tests
- [x] `components/ui` primitives, shared composites and `/dev/components` showcase (unit tests)
- [x] `config/env.ts`, logger, security helpers, permission matrix, timezone and retry utilities (unit tests)
- [x] Application shell: sidebar, header, mobile navigation (`tests/e2e/shell.spec.ts`)
- [x] Public pages, not-found and error pages; accessibility scan (`tests/e2e/public-pages.spec.ts`)
- [ ] Known limits: popovers have no collision handling; toasts sit behind an open dialog; platform icons are text monograms; scroll containers must be `relative`; no test at 360 px width; the sidebar plan-usage bar is not built

## Phase 2 — Authentication and workspace management

- [x] Local Supabase stack; Supabase clients, `proxy.ts`, Data Access Layer
- [x] Auth pages and Server Actions; `/auth/confirm`, `/auth/callback` (`tests/e2e/auth.spec.ts`)
- [x] Migrations: profiles, plans, workspaces, members, invitations, RLS (pgTAP `020_core_rls_and_rpcs.sql`)
- [x] Onboarding, workspace switcher, team page, profile and workspace settings (`workspaces.spec.ts`, `team.spec.ts`)
- [~] OAuth login buttons and action — written; never tried with a real provider
- [~] Workspace logo — the action accepts a logo path; the settings form has no upload
- [ ] CAPTCHA on auth forms — no provider chosen, no widget. Do not enable CAPTCHA in Supabase until it exists
- [ ] Avatar upload, locale, delete account
- [ ] Invitation return path after **registering** from an invitation link (returning after sign-in is covered by `team.spec.ts`; the register form carries no `next` value)
- [!] Custom SMTP and hosted Supabase Auth settings — hosted project not configured (local only)

## Phase 3 — Database and security foundation

- [x] All 18 migrations: 29 tables in `public` plus `private.job_heartbeats`, RLS, RPCs, storage, realtime, cron (pgTAP files `000` to `120`)
- [x] Audit log, notifications, rate limit, usage counters: helpers wired into the actions (unit tests assert the calls)
- [x] Encryption module, cron auth, job heartbeats, shared cron route helper `lib/cron/run-job.ts` (unit tests)
- [~] Realtime notifications bell — unit test with mocked Realtime and pgTAP channel authorization; no end-to-end test of a live notification
- [x] Content-Security-Policy, static and without a nonce: inline scripts are allowed because nonces are incompatible with Cache Components (`lib/security/csp.test.ts`, `tests/e2e/security-headers.spec.ts`)
- [ ] MFA — not built (the security page says so)
- [ ] `e2e.yml` workflow
- [!] `db-migrate.yml` workflow — needs approval (it would deploy to the hosted project)
- [!] Vercel Firewall rules — nothing is deployed

## Phase 4 — Social account connections

- [x] Shared adapter layer, OAuth state, token store; Facebook, Instagram, LinkedIn member and YouTube adapters (unit tests with fixtures)
- [x] Connect, select, reconnect, rename, disconnect; plan limit; feature flags (`accounts.spec.ts` against the mock platform; `features/accounts/actions.test.ts`)
- [x] `refresh-tokens` cron with `needs_reauth` and notifications; weekly validity check of Facebook Page tokens (`tests/integration/accounts-refresh.test.ts`, unit tests)
- [x] Meta data-deletion callback and public data-deletion page
- [~] Revoke on disconnect — YouTube only; LinkedIn documents no revoke; Instagram webhooks are not unsubscribed
- [ ] LinkedIn Company Page connect; Telegram; every Tier 2 and Tier 3 platform; Meta deauthorize callback
- [!] Real connections — need platform developer apps and credentials
- [!] LinkedIn posting endpoint (`/rest/posts` in the adapter, `/v2/ugcPosts` in the self-serve documentation) is UNVERIFIED and must be tested on a real app; the other items to confirm are listed in `SOCIAL_API_INTEGRATIONS.md` section 10

## Phase 5 — Dashboard and account management

- [x] Dashboard: stat cards, upcoming posts, account health, needs attention, setup checklist (`dashboard.spec.ts`)
- [x] Settings: notification preferences, security, billing (plan and usage, no checkout), audit log viewer (`settings.spec.ts`)
- [x] Notifications page; command palette (unit test)
- [~] Reconnect banner — written; no test presses it or checks it on every page
- [~] Per-widget error boundary — written; no test makes a widget fail
- [ ] "Recent performance" widget

## Phase 6 — Content creation and media library

- [x] Media upload (direct to Storage), library with folders, tags, search, details drawer, delete protection (`media.spec.ts`, unit tests, pgTAP `050`)
- [x] Composer with variants, validation, previews, autosave of drafts; posts list and detail; duplicate; approvals (`posts.spec.ts`, pgTAP `060`, `110`)
- [~] Resumable upload — unit tests of the TUS client only; a large or interrupted upload was not tested

## Phase 7 — Post scheduling and publishing

- [x] Scheduling tables and functions (pgTAP `070_scheduling.sql`)
- [x] Schedule dialog, calendar (month, week, list), drag and keyboard reschedule, cancel (`scheduling.spec.ts`)
- [x] Publisher worker and `/api/cron/publish`: exactly once under 10 parallel invocations, retries, token failure, unknown outcome, killed worker, rate-limit reset, pause switch (`tests/integration/publisher-worker.test.ts`)
- [x] Publish now, manual retry, resolve verification, attempt history (`scheduling.spec.ts`, `features/scheduler/actions.test.ts`)
- [x] `publish()` per adapter, including multi-step flows, at adapter level against the mock platform (`publisher-mock-platform.test.ts`)
- [~] Media publishing through the whole stack — adapters require `https` media URLs, so it cannot be exercised against the local stack
- [~] Per-account rate budget — the publisher reads it; nothing writes it. No per-day quota counter exists (YouTube units, Facebook Reels, LinkedIn requests)
- [~] Workspace "missed window" setting — read by the database function; no screen or action sets it (effectively 24 hours)
- [ ] Publisher load test
- [!] A real post on each platform; the cron schedule on a hosted project (locally the cron jobs are no-ops without Vault secrets)

## Phase 8 — Comments and unified inbox

- [x] Webhook route with signature checks and de-duplication (`tests/integration/engagement-webhook.test.ts`)
- [x] Engagement sync by polling with cursors and webhook retries (`engagement-sync.test.ts`)
- [x] Comments page: filters, reply drawer, hide, delete, assign, status (`comments.spec.ts`, `features/comments/actions.test.ts`)
- [x] Inbox: list, thread, reply window, assign, status, live update of an open thread (`inbox.spec.ts`, `features/inbox/actions.test.ts`)
- [~] Sending a reply or a message — covered with fake adapters in unit tests; no end-to-end or integration test sends one
- [~] YouTube push notifications — the endpoint verifies and accepts them; nothing subscribes a channel, so YouTube comments arrive by polling only
- [~] LinkedIn comments and webhooks — code exists, unreachable without Company Pages
- [ ] Message attachments; manual "sync now"
- [!] Real webhooks and replies — need platform apps and permissions

## Phase 9 — AI content studio

- [x] Provider adapter, prompts, guardrails, usage tracking, fake provider (unit tests)
- [x] AI Studio page with six tools, composer assistant, credits and rate limits (`ai-studio.spec.ts` with the fake provider, `features/ai-studio/run-ai.test.ts`)
- [x] Reply suggestions with human approval; expiry; sentiment batch at zero credits (`ai-replies.spec.ts`, `features/ai-replies/*.test.ts`)
- [ ] Bundle search for the API key in CI; manual evaluation set
- [!] Real AI calls — need an AI provider API key (the Anthropic adapter is tested with a mocked `fetch` only)

## Phase 10 — Automation workflows

- [x] Tables and claim functions (pgTAP `080`)
- [x] Definition schema, conditions, engine worker, executors, `/api/cron/run-automations` (`lib/automations/*.test.ts`, `features/automations/*.test.ts`, `tests/integration/automations-engine.test.ts`)
- [x] Builder UI, dry run, activate and pause, run history, approval queue, audited auto-send opt-in (`automations.spec.ts`)
- [~] Auto-send — fixed-text replies on Facebook and Instagram only, covered by unit tests with fakes; never confirmed end to end. AI drafts always go to approval
- [ ] Tag action

## Phase 11 — Analytics and prediction engine

- [x] Prediction library and SVG charts (unit tests; synthetic-pattern and pure-noise tests)
- [x] Metrics sync job (`tests/integration/analytics-sync.test.ts`), analytics page, filters, CSV export (`analytics.spec.ts`)
- [x] Training job, promotion, stale-model retirement, real 7-day results (`tests/integration/predictions-train.test.ts`, `features/predictions/worker.test.ts`)
- [~] Predictions page — only the "not enough data" state has an end-to-end test (`predictions.spec.ts`); the page with a trained model is covered at data level only
- [ ] "Predict" panel inside the composer (it is on the predictions page); best-time hint in the schedule dialog; performance test with one million snapshot rows
- [!] Metrics compared with a real platform; a model trained on real data

## Phase 12 — Testing and production deployment

- [x] Documentation pass (2026-11-30): the documents in `docs/` now describe the built code
- [ ] Full regression on a release commit; security review; load test; Web Vitals; `docs/RELEASE_CHECKLIST.md`
- [ ] Monitoring, alerts, backup and rollback drills
- [!] Production setup — needs approval for hosted deployment (Vercel, applying migrations to the hosted Supabase project, paid plans) and platform app review. What a first deployment needs: `DEPLOYMENT_GUIDE.md` section 9.1

## Blocked — what is missing

| Blocked item | Needs |
|---|---|
| Real connections, publishing, comments, messages, webhooks, metrics | Platform developer apps and credentials (Meta for Facebook and Instagram, LinkedIn, Google for YouTube) and their reviews |
| Real AI output, evaluation set | An AI provider API key and model IDs |
| Hosted Supabase schema, Vault secrets, cron, SMTP, `db-migrate.yml`, Vercel project, domain, Firewall rules | Approval for hosted deployment |
